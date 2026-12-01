// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError, ExpressionTypeError } from '../errors';
import { QsType, RuleSeverity } from '../types';
import type { ColumnSchema, RuleFinding } from '../types';
import { AggregationClass, PAIRS, aggregationClassOf, allowedOf, levelsOf } from './catalog';
import type { FunctionArgSpec } from './catalog';
import { ArgKind, ComparisonMode, DatePart, LitType, Period } from './enums';
import { LEVEL_WORDS, levelOf, levelWrittenAsLiteral } from './level';
import {
  BinaryOp,
  Call,
  Expr,
  Field,
  FieldList,
  Keyword,
  Lit,
  LitList,
  Param,
  Raw,
  SortKey,
  UnaryOp,
  UnknownCall,
} from './nodes';
import { Expressions } from './parser';
import type { ParameterSchema } from './structs';
import { ExpressionTokens, awsNameNote, openBraceNote } from './tokens';
import {
  SiblingScope,
  TypeInference,
  nestingVerdict,
  parsedTreeOf,
  tooDeepIfOverflow,
} from './type-inference';
import type { SiblingTrees } from './type-inference';

/** What an expression is validated against. */
export interface ExpressionContext {
  readonly schema: ColumnSchema[];
  readonly parameters: ParameterSchema[];
  readonly aggregationAllowed: boolean;
  /** Sibling calculated fields of the same dataset, keyed by name; a {Field} may resolve to one, and the type check types it into the schema. */
  readonly calculatedFields?: { [name: string]: Expr };
  /**
   * The name of the calculated field this expression is the body of, when it is one. The field is left out of `calculatedFields`
   * (it is not its own sibling), so the name says which field is being validated: the type pass then counts its levels as it
   * does when another expression names the field, and the field alone and a reference to it get one verdict.
   */
  readonly field?: string;
  /** True for a dashboard or analysis calculated field, where data-preparation-only functions are refused. */
  readonly analysisContext?: boolean;
}

/**
 * The validator's rule table: every id it can report and the severity the catalog gives it. CFQ-EXPR-009 (unverified Raw text) is
 * the one WARNING; every other id is an ERROR, CFQ-EXPR-010 (a call the catalog does not know) being fail-closed. The validator
 * takes the severity of each finding from this table, `ExprRules.IDS` is its ids, and the rule engine checks a forwarded finding
 * against it, so the three cannot drift apart.
 */
const VALIDATOR_TABLE: ReadonlyArray<readonly [string, RuleSeverity]> = [
  ['CFQ-EXPR-000', RuleSeverity.ERROR],
  ['CFQ-EXPR-001', RuleSeverity.ERROR],
  ['CFQ-EXPR-002', RuleSeverity.ERROR],
  ['CFQ-EXPR-003', RuleSeverity.ERROR],
  ['CFQ-EXPR-004', RuleSeverity.ERROR],
  ['CFQ-EXPR-005', RuleSeverity.ERROR],
  ['CFQ-EXPR-006', RuleSeverity.ERROR],
  ['CFQ-EXPR-007', RuleSeverity.ERROR],
  ['CFQ-EXPR-008', RuleSeverity.ERROR],
  ['CFQ-EXPR-009', RuleSeverity.WARNING],
  ['CFQ-EXPR-010', RuleSeverity.ERROR],
  ['CFQ-EXPR-011', RuleSeverity.ERROR],
  ['CFQ-EXPR-012', RuleSeverity.ERROR],
  ['CFQ-EXPR-013', RuleSeverity.ERROR],
  ['CFQ-EXPR-014', RuleSeverity.ERROR],
];
const SEVERITY_BY_ID: ReadonlyMap<string, RuleSeverity> = new Map(VALIDATOR_TABLE);

/**
 * The severity the catalog gives a validator rule id; an id the validator does not make is an ERROR (fail closed). Internal:
 * `expr/index.ts` does not re-export it, so it is not in the `.jsii` assembly.
 */
export function catalogSeverity(id: string): RuleSeverity {
  return SEVERITY_BY_ID.get(id) ?? RuleSeverity.ERROR;
}

/** The expression rule ids, as a static: the rule engine registers them from here. */
export class ExprRules {
  public static readonly IDS: string[] = Object.freeze(
    VALIDATOR_TABLE.map(([id]) => id),
  ) as string[];

  private constructor() {}
}

const AGGREGATE_LIKE = new Set<AggregationClass>([
  AggregationClass.AGGREGATE,
  AggregationClass.CONDITIONAL_AGGREGATE,
  AggregationClass.LAC_A,
  AggregationClass.LAC_W,
  AggregationClass.TABLE_CALCULATION,
]);
const DATA_PREP_ONLY = new Set(['split', 'parsejson']);
/** The type pass's refusal of a keyword used as a value, the text a bare word that spells a keyword draws (MONTH, month). */
const KEYWORD_AS_VALUE = 'A keyword is not a value expression';
const PERCENTILE_FUNCTIONS =
  /^(percentile|percentileCont|percentileDisc|percentileOver|percentileContOver|percentileDiscOver|periodToDatePercentile|periodToDatePercentileCont)$/;
const ENUM_MEMBERS: { [argType: string]: string[] } = {
  PERIOD: Object.values(Period),
  DATEPART: Object.values(DatePart),
  COMPARISON_MODE: Object.values(ComparisonMode),
  LEVEL: LEVEL_WORDS,
};
/** How a literal slot spells its word: a date part is quoted ('MM'); a period, a comparison mode and a level are bare (MONTH). */
const SLOT_SPELLING: { [argType: string]: { quoted: boolean; noun: string } } = {
  DATEPART: { quoted: true, noun: 'date part' },
  PERIOD: { quoted: false, noun: 'period' },
  COMPARISON_MODE: { quoted: false, noun: 'comparison mode' },
  LEVEL: { quoted: false, noun: 'level' },
};

/** A literal node of the given kinds; a bare word (a Keyword) is never one. */
const isLitOf =
  (...kinds: LitType[]) =>
  (node: Expr): boolean =>
    node instanceof Lit && kinds.includes(node.litType);

/**
 * What a literal slot with no member list takes, by its argument type: the kind of literal, as a noun phrase, and an example
 * for the text. A bare word, a literal of another kind and a fraction in a whole-number slot are refused; a parameter is judged
 * before this table and passes. Argument types not listed (ANY) take any literal.
 */
const VALUE_SPELLING: {
  [argType: string]: { admits: (node: Expr) => boolean; noun: string; example: string };
} = {
  STRING: { admits: isLitOf(LitType.STRING), noun: 'a string', example: "'text'" },
  INTEGER: { admits: isLitOf(LitType.INTEGER), noun: 'a whole number', example: '1' },
  NUMERIC: {
    admits: isLitOf(LitType.INTEGER, LitType.DECIMAL),
    noun: 'a number',
    example: '1.5',
  },
  DECIMAL: {
    admits: isLitOf(LitType.INTEGER, LitType.DECIMAL),
    noun: 'a number',
    example: '1.5',
  },
  BOOLEAN: { admits: isLitOf(LitType.BOOLEAN), noun: 'a boolean', example: 'true' },
};

/**
 * Whether `e` holds an aggregate or window call. A {Field} that names a sibling calculated field (`siblings`) is read as that
 * sibling's tree, and a Raw that parses as the tree it parses to, so a sibling that is an aggregate counts as one, as its inlined
 * text would. `read` holds the siblings already read, which ends a cycle. The walk keeps its own stack, so a chain of sibling
 * references is no recursion depth.
 */
function isAggregateLike(e: Expr, siblings: SiblingTrees, read = new Set<string>()): boolean {
  const pending: Expr[] = [e];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node instanceof Call && AGGREGATE_LIKE.has(aggregationClassOf(node._entry))) return true;
    const through = throughOf(node, siblings, read);
    if (through !== undefined) pending.push(through);
    else {
      const children = node.children();
      for (let i = children.length - 1; i >= 0; i -= 1) pending.push(children[i]!);
    }
  }
  return false;
}

/** The tree `e` stands for: a sibling's, for a {Field} naming one not read yet, or a Raw's parse; otherwise undefined. */
function throughOf(e: Expr, siblings: SiblingTrees, read: Set<string>): Expr | undefined {
  if (e instanceof Raw) return parsedTreeOf(e);
  if (!(e instanceof Field)) return undefined;
  const sibling = siblings.get(e.name);
  if (sibling === undefined || read.has(e.name)) return undefined;
  read.add(e.name);
  return sibling;
}

function firstAggregateLike(e: Expr): Call | undefined {
  if (e instanceof Call && AGGREGATE_LIKE.has(aggregationClassOf(e._entry))) return e;
  for (const c of e.children()) {
    const found = firstAggregateLike(c);
    if (found) return found;
  }
  return undefined;
}

function isScalarCall(e: Expr): boolean {
  return e instanceof Call && aggregationClassOf(e._entry) === AggregationClass.SCALAR;
}

function referencesField(e: Expr): boolean {
  return e instanceof Field || e.children().some(referencesField);
}

/** A partition item: a field or a scalar expression over fields; a bare literal or parameter groups by nothing. */
function isPartitionItem(e: Expr, siblings: SiblingTrees): boolean {
  return !(e instanceof Lit || e instanceof Param) && isScalarOverFields(e, siblings);
}

/**
 * Whether `e` is fields, literals and scalar calls only. A {Field} that names a sibling calculated field is as scalar as the
 * sibling's tree (a sibling met a second time, a cycle, is left to the type pass and reads as scalar here). The walk keeps its own
 * stack, so a chain of sibling references is no recursion depth.
 */
function isScalarOverFields(e: Expr, siblings: SiblingTrees, read = new Set<string>()): boolean {
  const pending: Expr[] = [e];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node instanceof Field) {
      const sibling = siblings.get(node.name);
      if (sibling !== undefined && !read.has(node.name)) {
        read.add(node.name);
        pending.push(sibling);
      }
    } else if (node instanceof Keyword || node instanceof Param || node instanceof Lit) {
      continue;
    } else if (node instanceof Raw) {
      const tree = parsedTreeOf(node);
      if (tree === undefined) return false;
      pending.push(tree);
    } else if (
      (node instanceof Call && isScalarCall(node)) ||
      node instanceof BinaryOp ||
      node instanceof UnaryOp
    ) {
      const children = node.children();
      for (let i = children.length - 1; i >= 0; i -= 1) pending.push(children[i]!);
    } else return false;
  }
  return true;
}

/** The JSONPath of child `index` of `e` under `path`. */
function childPath(e: Expr, path: string, index: number): string {
  if (e instanceof Call || e instanceof UnknownCall) return `${path}.args[${index}]`;
  if (e instanceof BinaryOp) return index === 0 ? `${path}.left` : `${path}.right`;
  if (e instanceof UnaryOp) return `${path}.x`;
  if (e instanceof SortKey) return `${path}.expr`;
  return `${path}.items[${index}]`;
}

/**
 * The node of `tree` that stands at `path`, by the paths `childPath` gives; undefined when none does. The walk keeps its own
 * stack, so a deep tree is no recursion depth.
 */
function nodeAtPath(tree: Expr, path: string): Expr | undefined {
  const pending: { node: Expr; at: string }[] = [{ node: tree, at: '$' }];
  while (pending.length > 0) {
    const { node, at } = pending.pop()!;
    if (at === path) return node;
    const kids = node.children();
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      pending.push({ node: kids[i]!, at: childPath(node, at, i) });
    }
  }
  return undefined;
}

/**
 * The column a refused keyword most likely stands for: the first schema column whose upper-cased name is the keyword's word,
 * named as the schema writes it (a column named `month` for `MONTH`), because column names are case-sensitive and `{MONTH}`
 * would name another column. Undefined when `node` is no keyword or the schema holds no such column.
 */
function columnNamedLike(
  node: Expr | undefined,
  schema: readonly { readonly name: string }[],
): string | undefined {
  if (!(node instanceof Keyword)) return undefined;
  return schema.find((c) => c.name.toUpperCase() === node.word)?.name;
}

/**
 * The braces hint of a keyword that stands where a column belongs: the column that the keyword's word names, as `columns` write it,
 * and a fixed example when none does. CFQ-EXPR-014 appends it to its message, and the ON-clause check of CFQ-DATASET-006 gives the
 * same hint, so both say the same thing about the same bare word. Module-internal: the package root does not export it.
 */
export function keywordBracesHint(
  node: Expr | undefined,
  columns: readonly { readonly name: string }[],
): string {
  return `(a column is written in braces: {${columnNamedLike(node, columns) ?? 'SALES'}})`;
}

/** Whether a name is written as a bare keyword is: upper-case letters, digits and underscores, led by a letter. */
const BARE_WORD = /^[A-Z][A-Z0-9_]*$/;

/** The call's arguments with a Field whose name is a bare word, in a literal slot (an enum word, a number, a string), read as that word. */
function wordsInLiteralSlots(call: Call, args: Expr[]): Expr[] {
  return args.map((a, i) => {
    const slot = call._entry.args[i];
    return a instanceof Field &&
      BARE_WORD.test(a.name) &&
      slot !== undefined &&
      slot.kind === ArgKind.LITERAL
      ? new Keyword(a.name)
      : a;
  });
}

/** `e` with its children replaced by `next`; the node itself when none changed. */
function withChildren(e: Expr, next: Expr[]): Expr {
  const kids = e.children();
  if (next.every((c, i) => c === kids[i])) return e;
  if (e instanceof Call) return new Call(e._entry, next);
  if (e instanceof UnknownCall) return new UnknownCall(e.name, next, e.arityError);
  const [first, second] = next;
  if (e instanceof BinaryOp && first !== undefined && second !== undefined) {
    return new BinaryOp(e.op, first, second);
  }
  if (e instanceof UnaryOp && first !== undefined) return new UnaryOp(e.op, first);
  if (e instanceof SortKey && first !== undefined) return new SortKey(first, e.direction);
  if (e instanceof FieldList) return new FieldList(next);
  return e;
}

/**
 * @internal `ExpressionValidator.validate` over a scope from `createSiblingScope`. The scope was built for `ctx.schema` and
 * `ctx.calculatedFields`. Module-internal and TypeScript-only; never exported from the package.
 */
export function validateInScope(
  validator: ExpressionValidator,
  expr: Expr,
  ctx: ExpressionContext,
  scope: SiblingScope,
): RuleFinding[] {
  return validator._validateInScope(expr, ctx, scope);
}

export class ExpressionValidator {
  private readonly types = new TypeInference();
  /** The sibling calculated fields of the validation under way: read by the nesting and measure checks, typed once for every inference. */
  private siblings = new SiblingScope([]);

  /** Every finding for `expr` in `ctx`: syntax, then references, then structure, then one type pass. A new array on every call. */
  public validate(expr: Expr, ctx: ExpressionContext): RuleFinding[] {
    return this._validateInScope(expr, ctx, new SiblingScope(ctx.schema, ctx.calculatedFields));
  }

  /**
   * @internal `validate` over a scope the caller keeps, so several validations over one dataset type each sibling once between
   * them. The scope was built for `ctx.schema` and `ctx.calculatedFields`. Not part of the jsii surface.
   */
  public _validateInScope(expr: Expr, ctx: ExpressionContext, scope: SiblingScope): RuleFinding[] {
    const outer = this.siblings;
    this.siblings = scope;
    try {
      return this.validateIn(expr, ctx);
    } catch (e) {
      // A tree built without the parser can be deep enough to end the stack in expand, references, structure or the type pass.
      // That is one refusal at the root, like the type pass's own depth refusals, and the findings gathered so far are dropped
      // because the walk that made them did not finish. Any other error is not ours.
      const refusal = tooDeepIfOverflow(e);
      if (!ExpressionTypeError.isExpressionTypeError(refusal)) throw e;
      const failure = refusal as ExpressionTypeError;
      return [this.finding('CFQ-EXPR-014', failure.path, failure.message)];
    } finally {
      this.siblings = outer;
    }
  }

  private validateIn(expr: Expr, ctx: ExpressionContext): RuleFinding[] {
    const out: RuleFinding[] = [];
    const tree = this.expand(expr, ctx, out, '$');
    this.references(tree, ctx, out, '$');
    this.structure(tree, ctx, out, '$');
    // The type pass runs once, over the whole tree, and only when no ERROR was reported above: an unknown column, parameter or
    // function, a wrong argument count or a refused nesting would only repeat as a type error, and a kind, level or range
    // finding already says what is wrong. The unverified-text warning skips nothing.
    if (!out.some((f) => f.severity === RuleSeverity.ERROR)) {
      try {
        this.types._inferIn(tree, ctx.schema, ctx.parameters, this.siblings, ctx.field);
      } catch (e) {
        if (!ExpressionTypeError.isExpressionTypeError(e)) throw e;
        const failure = e as ExpressionTypeError;
        let message = failure.message;
        if (message === KEYWORD_AS_VALUE) {
          // A bare word that spells a keyword (MONTH, or month) parses as one; the person most likely meant a column. The hint names
          // the schema's own column of that name, as the schema writes it, and a fixed example when the schema holds none.
          message = `${message} ${keywordBracesHint(nodeAtPath(tree, failure.path), ctx.schema)}`;
        }
        out.push(this.finding('CFQ-EXPR-014', failure.path, message));
      }
    }
    return out;
  }

  /** A finding at the severity the rule table gives its id. */
  private finding(ruleId: string, path: string, message: string): RuleFinding {
    return { ruleId, severity: catalogSeverity(ruleId), path, message };
  }

  private knowsField(ctx: ExpressionContext, name: string): boolean {
    return (
      ctx.schema.some((c) => c.name === name) ||
      Object.prototype.hasOwnProperty.call(ctx.calculatedFields ?? {}, name)
    );
  }

  /**
   * The tree with every Raw replaced by the tree its text parses to; a Raw that does not parse stays in place, with its findings
   * reported. In a literal slot (a level, period, date part, comparison mode, number or string) a bare upper-case word the parser
   * read as a field is read as the word it is, so the slot decides and the literal-slot check refuses it, whichever node the
   * parser made.
   */
  private expand(e: Expr, ctx: ExpressionContext, out: RuleFinding[], path: string): Expr {
    if (e instanceof Raw) return this.parseRaw(e, ctx, out, path) ?? e;
    const kids = e.children();
    if (kids.length === 0) return e;
    const next = kids.map((c, i) => this.expand(c, ctx, out, childPath(e, path, i)));
    return withChildren(e, e instanceof Call ? wordsInLiteralSlots(e, next) : next);
  }

  /**
   * A Raw that parses is reported as unverified. One that does not is a syntax error, and the references the tokenizer still reads
   * from its text (the statics blank comments first, as the parser does) are reported too; nothing else runs on it.
   */
  private parseRaw(
    raw: Raw,
    ctx: ExpressionContext,
    out: RuleFinding[],
    path: string,
  ): Expr | undefined {
    const parsed = Expressions.parseWithDiagnostics(raw.text);
    if (parsed.expr) {
      out.push(
        this.finding(
          'CFQ-EXPR-009',
          path,
          'Raw expression text is not verified against the function catalog',
        ),
      );
      return parsed.expr;
    }
    for (const err of parsed.errors) {
      out.push(this.finding('CFQ-EXPR-000', path, err.message));
    }
    const unquoted = ExpressionTokens.maskStringLiterals(raw.text);
    for (const column of ExpressionTokens.columnReferences(unquoted)) {
      if (!this.knowsField(ctx, column)) out.push(this.unknownColumn(path, column));
    }
    const declared = new Set(ctx.parameters.map((p) => p.name));
    for (const name of ExpressionTokens.parameterReferences(unquoted)) {
      if (!declared.has(name)) out.push(this.unknownParameter(path, name));
    }
    return undefined;
  }

  private unknownColumn(path: string, name: string): RuleFinding {
    const note = openBraceNote(name);
    return this.finding(
      'CFQ-EXPR-001',
      path,
      `Column '${name}' not found in any dataset schema or calculated fields${note ? ` (${note})` : ''}`,
    );
  }

  private unknownParameter(path: string, name: string): RuleFinding {
    const notes = [awsNameNote(name), openBraceNote(name)].filter(
      (n): n is string => n !== undefined,
    );
    return this.finding(
      'CFQ-EXPR-002',
      path,
      `Parameter '\${${name}}' not declared in dashboard${notes.map((n) => ` (${n})`).join('')}`,
    );
  }

  private references(e: Expr, ctx: ExpressionContext, out: RuleFinding[], path: string): void {
    if (e instanceof Field && !this.knowsField(ctx, e.name))
      out.push(this.unknownColumn(path, e.name));
    if (e instanceof Param && !ctx.parameters.some((p) => p.name === e.name)) {
      out.push(this.unknownParameter(path, e.name));
    }
    e.children().forEach((c, i) => this.references(c, ctx, out, childPath(e, path, i)));
  }

  private structure(e: Expr, ctx: ExpressionContext, out: RuleFinding[], path: string): void {
    if (e instanceof UnknownCall) {
      // The one owner of arity errors: a known function with the wrong argument count rides on an UnknownCall that carries the
      // Call constructor's message, and the finding's message is that text, the same one the type pass throws.
      out.push(
        this.finding('CFQ-EXPR-010', path, e.arityError ?? `Function '${e.name}' is not supported`),
      );
    }
    if (e instanceof Call) this.call(e, ctx, out, path);
    if (path === '$' && !ctx.aggregationAllowed) {
      const found = firstAggregateLike(e);
      if (found) {
        out.push(
          this.finding(
            'CFQ-EXPR-003',
            path,
            `Aggregate or window function '${found._entry.name}(' is not allowed in a row-level expression`,
          ),
        );
      }
    }
    e.children().forEach((c, i) => this.structure(c, ctx, out, childPath(e, path, i)));
  }

  private call(e: Call, ctx: ExpressionContext, out: RuleFinding[], path: string): void {
    const spec = e._entry;
    const name = spec.name;
    const cls = aggregationClassOf(spec);
    // Nesting: the same matrix the type pass throws on, so the two never disagree.
    const siblings = this.siblings.trees;
    const nested = nestingVerdict(e, siblings);
    if (nested?.rule === 'CFQ-EXPR-004') {
      out.push(
        this.finding(
          'CFQ-EXPR-004',
          path,
          `Nested aggregation detected: ${nested.inner._entry.name}`,
        ),
      );
    }
    // A level written as a literal is read as a level by both checkers; the literal-slot check refuses the spelling, and that
    // finding is the one the person fixes first, so the nesting finding it implies waits for the corrected spelling.
    if (nested?.rule === 'CFQ-EXPR-005' && !levelWrittenAsLiteral(e)) {
      out.push(
        this.finding(
          'CFQ-EXPR-005',
          path,
          `Nested table calculation: ${name}(${nested.inner._entry.name}(...))`,
        ),
      );
    }
    const level = levelOf(e);
    // A level written as something other than a level word is the literal-slot check's finding (CFQ-EXPR-011), not this one's.
    const levelIsWord = level === undefined || LEVEL_WORDS.includes(level);
    if (cls === AggregationClass.LAC_W && levelIsWord) {
      const accepted = levelsOf(spec)?.levels ?? [];
      if (level === undefined || !accepted.includes(level)) {
        out.push(
          this.finding(
            'CFQ-EXPR-008',
            path,
            `Function '${name}' does not accept level ${level ?? '(default)'}; allowed: ${accepted.join(', ')}`,
          ),
        );
      }
    }
    if (ctx.analysisContext && DATA_PREP_ONLY.has(name.toLowerCase())) {
      out.push(
        this.finding(
          'CFQ-EXPR-013',
          path,
          `Function '${name}' is available in data preparation only, not in an analysis calculated field`,
        ),
      );
    }
    // A window over an aggregate at a pre level is the nesting matrix's finding; the measure check covers the default level alone.
    const preLevel =
      cls === AggregationClass.LAC_W && (level === 'PRE_AGG' || level === 'PRE_FILTER');
    this.boundArgs(e).forEach(([arg, node, i]) => {
      const argPath = `${path}.args[${i}]`;
      const bad = (what: string): void => {
        out.push(
          this.finding(
            'CFQ-EXPR-007',
            argPath,
            `Function '${name}' argument ${arg.name} must be ${what}`,
          ),
        );
      };
      switch (arg.kind) {
        case ArgKind.MEASURE:
          // At a pre level the measure is a field or a scalar expression over fields; an aggregate there is the matrix's finding.
          if (preLevel) {
            if (!isAggregateLike(node, siblings) && !isScalarOverFields(node, siblings)) {
              bad(
                'a field or a scalar expression over fields (an aggregate is refused at this level)',
              );
            }
          } else if (!isAggregateLike(node, siblings)) {
            bad('an aggregate (for example sum({field}))');
          }
          break;
        case ArgKind.MEASURE_OR_DIMENSION:
          if (!(
            isAggregateLike(node, siblings) ||
            node instanceof Field ||
            node instanceof Keyword ||
            (isScalarOverFields(node, siblings) && referencesField(node))
          )) {
            bad('an aggregate, a field or a scalar call');
          }
          break;
        case ArgKind.FIELD_LIST:
          if (!(node instanceof FieldList)) bad('a list of fields in square brackets');
          else if (!node.items.every((x) => isPartitionItem(x, siblings))) {
            bad('a list of dimensions (fields or scalar expressions over fields)');
          }
          break;
        case ArgKind.SORT_LIST:
          if (!(node instanceof FieldList) || !node.items.every((x) => x instanceof SortKey)) {
            bad('a list of sort keys ([{field} ASC, ...])');
          }
          break;
        case ArgKind.CONDITION:
          try {
            const inferred = this.types._inferIn(node, ctx.schema, ctx.parameters, this.siblings);
            if (inferred !== QsType.BOOLEAN) bad('a condition (a BOOLEAN expression)');
          } catch (err) {
            // A type or syntax refusal inside the condition is reported by its own rule; anything else is a defect and surfaces.
            if (!ExpressionError.isExpressionError(err)) throw err;
          }
          break;
        case ArgKind.LITERAL:
          this.literal(name, arg, node, argPath, out, bad);
          break;
        default:
          break; // expression, dimension, datetime, parameter: typed by the type pass
      }
    });
  }

  private literal(
    name: string,
    arg: FunctionArgSpec,
    node: Expr,
    argPath: string,
    out: RuleFinding[],
    bad: (what: string) => void,
  ): void {
    if (name === 'in' || name === 'notIn') {
      const ok =
        node instanceof LitList ||
        node instanceof Param ||
        (node instanceof FieldList &&
          node.items.length > 0 &&
          node.items.every((x) => x instanceof Lit));
      if (!ok) bad('a literal list in square brackets or a multi-value parameter');
      return;
    }
    if (!(node instanceof Lit || node instanceof Keyword || node instanceof Param)) {
      bad('a literal');
      return;
    }
    // A parameter's value is not known here, so it is never read as an enum member.
    const members: readonly string[] | undefined =
      allowedOf(name, arg.name) ?? ENUM_MEMBERS[arg.argType];
    if (members && !(node instanceof Param)) {
      const slot = SLOT_SPELLING[arg.argType];
      const text =
        node instanceof Keyword
          ? node.word
          : node.litType === LitType.STRING
            ? String(node.value)
            : undefined;
      // The spelling is judged before the member list: the builders write a date part quoted and the rest bare, and the service
      // takes no other form.
      if (slot?.quoted && node instanceof Keyword) {
        out.push(
          this.finding(
            'CFQ-EXPR-011',
            argPath,
            `Function '${name}' argument ${arg.name}: the ${slot.noun} is written quoted, '${node.word}'`,
          ),
        );
      } else if (slot && !slot.quoted && node instanceof Lit && text !== undefined) {
        out.push(
          this.finding(
            'CFQ-EXPR-011',
            argPath,
            `Function '${name}' argument ${arg.name}: the ${slot.noun} is written bare, ${text}`,
          ),
        );
      } else if (text === undefined || !members.includes(text)) {
        out.push(
          this.finding(
            'CFQ-EXPR-011',
            argPath,
            `Function '${name}' argument ${arg.name} must be one of ${members.join(', ')}`,
          ),
        );
      }
    }
    if (!members && !(node instanceof Param)) {
      const kind = VALUE_SPELLING[arg.argType];
      if (kind && !kind.admits(node)) {
        out.push(
          this.finding(
            'CFQ-EXPR-011',
            argPath,
            `Function '${name}' argument ${arg.name}: the ${arg.name} is written as ${kind.noun}: ${kind.example}`,
          ),
        );
      }
    }
    if (
      arg.name === 'percentile' &&
      PERCENTILE_FUNCTIONS.test(name) &&
      node instanceof Lit &&
      typeof node.value === 'number' &&
      (node.value < 0 || node.value > 100)
    ) {
      out.push(
        this.finding(
          'CFQ-EXPR-012',
          argPath,
          `Percentile must be between 0 and 100, got ${node.value}`,
        ),
      );
    }
  }

  /** Pair each positional argument with its FunctionArgSpec; a variadic spec absorbs the rest; ifelse binds its conditions alone and switch binds nothing (the Call constructor counts them). */
  private boundArgs(e: Call): [FunctionArgSpec, Expr, number][] {
    if (e._entry.name === 'ifelse') {
      // The pairs shape: every argument before the last that sits at an even index is a condition.
      const condition = e._entry.args[0];
      if (condition === undefined) return [];
      return e.args.flatMap((node, i): [FunctionArgSpec, Expr, number][] =>
        i < e.args.length - 1 && i % 2 === 0 && !(node instanceof Raw)
          ? [[condition, node, i]]
          : [],
      );
    }
    if (PAIRS.has(e._entry.name)) return [];
    const bound: [FunctionArgSpec, Expr, number][] = [];
    let slot = 0;
    e.args.forEach((node, i) => {
      const spec = e._entry.args[Math.min(slot, e._entry.args.length - 1)];
      if (spec === undefined) return; // an entry with no argument spec has no argument to bind
      // A Raw that did not parse has its syntax finding already; no other rule speaks about it.
      if (!(node instanceof Raw)) bound.push([spec, node, i]);
      if (!spec.variadic) slot++;
    });
    return bound;
  }
}
