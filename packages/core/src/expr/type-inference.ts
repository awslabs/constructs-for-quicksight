// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError, ExpressionTypeError } from '../errors';
import { QsType } from '../types';
import type { ColumnSchema } from '../types';
import { AggregationClass, aggregationClassOf } from './catalog';
import type { FunctionSpec } from './catalog';
import { ArgKind, BinaryOperator, Level, LitType, UnaryOperator } from './enums';
import { levelOf } from './level';
import {
  BinaryOp,
  Call,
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
  setTypeInferenceHook,
} from './nodes';
import type { Expr } from './nodes';
import { Expressions, MAX_DEPTH } from './parser';
import type { ParameterSchema } from './structs';
import { awsNameNote } from './tokens';

/** Module-internal: a QsType, or the typed null that propagates until a sibling fixes it. Never exported from the package. */
type InferredType = QsType | 'NULL';

const NUMERIC = new Set<InferredType>([QsType.INTEGER, QsType.DECIMAL]);
const SUM_FAMILY = new Set([
  'sum',
  'sumif',
  'sumover',
  'runningsum',
  'windowsum',
  'periodtodatesum',
  'periodtodatesumovertime',
]);
// The numeric INHERIT function of the catalog that takes its argument's type; round returns DECIMAL in the catalog, so it never
// reaches INHERIT, and mod is typed like the % operator (see modType).
const NUMERIC_INHERIT = new Set(['abs']);
const CONVERSION_INPUTS: Record<string, QsType[]> = {
  parseint: [QsType.STRING],
  parsedecimal: [QsType.STRING],
  parsedate: [QsType.STRING],
  // toString takes a value of any type (the catalog's `ANY`); a string argument is a no-op the service accepts.
  tostring: [QsType.BOOLEAN, QsType.DATETIME, QsType.DECIMAL, QsType.INTEGER, QsType.STRING],
  decimaltoint: [QsType.DECIMAL],
  inttodecimal: [QsType.INTEGER],
};
const WINDOW_LIKE = new Set<AggregationClass>([
  AggregationClass.LAC_W,
  AggregationClass.TABLE_CALCULATION,
]);
// The argument kinds that take a list, a sort list or a keyword; a node without a value type of its own is refused anywhere else.
const NON_VALUE_SLOTS = new Set<ArgKind>([ArgKind.FIELD_LIST, ArgKind.SORT_LIST, ArgKind.LITERAL]);
// The nodes a caller has given a type to; none, unless `_inferPinned` is walking.
const NO_PINS: ReadonlyMap<Expr, InferredType> = new Map();

/** A node path, built only when a refusal needs its text, so a chain of thousands of operands builds no growing strings. */
class Path {
  public static readonly ROOT = new Path(undefined, '$');

  private constructor(
    private readonly parent: Path | undefined,
    private readonly segment: string,
  ) {}

  public child(segment: string): Path {
    return new Path(this, segment);
  }

  public toString(): string {
    const parts: string[] = [this.segment];
    for (let p = this.parent; p !== undefined; p = p.parent) parts.push(p.segment);
    return parts.reverse().join('');
  }
}

function refuse(message: string, at: Path): never {
  throw new ExpressionTypeError(message, at.toString());
}

/**
 * A refusal for depth: a chain of sibling names, or the levels of sibling bodies, past the tool's bound. Whether a chain is too
 * deep depends on where the walk started, so the refusal is passed on and never kept as a sibling's outcome. Module-internal.
 */
export class DepthRefusal extends ExpressionTypeError {}

function refuseDepth(message: string, at: Path): never {
  throw new DepthRefusal(message, at.toString());
}

/**
 * A stack overflow raised while typing becomes the too-deep finding; any other error is returned as it came. The overflow is
 * recognized by its message, because the engine gives it no distinct class: V8 raises a RangeError with the text "Maximum call
 * stack size exceeded", and other engines word it differently, so the test is on "call stack". A RangeError with any other text
 * is not ours and passes through. This is the last resort: the root cap and the walk cap end a deep tree by count first.
 */
export function tooDeepIfOverflow(err: unknown): unknown {
  if (err instanceof RangeError && /call stack/i.test(err.message)) {
    return new DepthRefusal(TOO_DEEP_TO_TYPE, Path.ROOT.toString());
  }
  return err;
}

/** What a Raw's text parses to: the tree, or the refusal the parser raised. */
type RawParse = { readonly tree: Expr } | { readonly failure: ExpressionError };

const rawParses = new WeakMap<Raw, RawParse>();

/**
 * The parse of a Raw node, made once per node and shared by the type walk and the nesting walk, so both read the same tree. Any
 * ExpressionError the parser raises is kept as the Raw's failure; an error of another kind is not ours and passes through.
 */
function parseRaw(raw: Raw): RawParse {
  let parsed = rawParses.get(raw);
  if (parsed === undefined) {
    try {
      parsed = { tree: Expressions.parse(raw.text) };
    } catch (err) {
      if (!ExpressionError.isExpressionError(err) || ExpressionTypeError.isExpressionTypeError(err))
        throw err;
      parsed = { failure: err as ExpressionError };
    }
    rawParses.set(raw, parsed);
  }
  return parsed;
}

/** The tree a Raw's text parses to, or undefined when it does not parse. Module-internal: the validator's sibling reads use it. */
export function parsedTreeOf(raw: Raw): Expr | undefined {
  const parsed = parseRaw(raw);
  return 'tree' in parsed ? parsed.tree : undefined;
}

/** Sibling calculated fields by name: the tree each was written as. A name that is a schema column is not in it. */
export type SiblingTrees = ReadonlyMap<string, Expr>;

/**
 * How far typing one sibling reached, kept with its outcome so a later read of the same sibling meets the depth limits as the
 * first read would have: `height` is the most sibling names on a chain that starts at it (itself included), and `weight` the
 * most expression levels its typing nested below the point that named it.
 */
interface SiblingReach {
  readonly height: number;
  readonly weight: number;
}

/**
 * What typing one sibling found: its type, or the message it was refused with (a cycle's message is kept as it is). A refusal for
 * depth is never kept, because whether a chain is too deep depends on where it is read from.
 */
type SiblingOutcome = SiblingReach &
  ({ readonly type: QsType } | { readonly failure: string; readonly verbatim: boolean });

const CYCLE = 'Calculated fields form a cycle: ';
const DEEP = 'Calculated fields nest deeper than ';
const WALK = 'Expressions nest deeper than ';
const ROOT = 'Expression nests deeper than ';
const TOO_DEEP_TO_TYPE = 'Expression nests too deeply to be typed';
/**
 * The most levels a root expression nests when it names no calculated field on the way down. A parsed expression is held to the
 * parser's MAX_DEPTH long before this; the cap is for a tree built without the parser, and it is a count, so the verdict is the
 * same on every host whatever its stack size. The stack the root uses is bounded by it, and the sibling walk below adds at most
 * MAX_WALK_DEPTH levels more.
 */
export const MAX_ROOT_DEPTH = 512;
/** The most siblings one reference chain may pass through: the parser's nesting limit, so the two cannot drift apart. */
export const MAX_SIBLING_DEPTH = MAX_DEPTH;
/**
 * The most expression levels a walk through sibling bodies nests, counting the levels of every body on the chain it passes
 * through and none of the expression that first names a sibling. A calculated field typed as a root is the exception: its own
 * body is counted here, as it is when another expression names it.
 *
 * This is the tool's own stack bound and a number of its own, not a function of the parser's nesting limit or of the chain
 * length: the chain limit is about how many names are followed, this is about how many frames are live at once. Each level is
 * several stack frames (the node, the call, the argument map and back), and the deepest recursion is the root's
 * MAX_ROOT_DEPTH levels with the walk's MAX_WALK_DEPTH levels below them, so about 1,024 levels in all. That is far inside the
 * default stack of a Node host, with room left for the host's own frames above the call. Raising the figure raises the deepest
 * recursion by the same amount; whoever does so re-checks it against a host with a small stack (the overflow conversion in
 * tooDeepIfOverflow is the net, not the bound). docs/limitations.md states the number and a test pins the two together.
 */
export const MAX_WALK_DEPTH = 512;

/**
 * The sibling calculated fields of one dataset as one expression (or one validation) sees them, and what typing them has found
 * so far. A sibling is typed the first time a {Field} names it, against the schema and the other siblings, and the outcome is
 * kept, so a name used by a thousand conditions is typed once. Module-internal; never exported from the package.
 */
export class SiblingScope {
  public readonly trees: SiblingTrees;
  /** What typing each sibling found, by name. */
  public readonly outcomes = new Map<string, SiblingOutcome>();
  /**
   * The names being typed now, outermost first; a name met again while it is being typed is a cycle, and a chain of
   * MAX_SIBLING_DEPTH names is the deepest one that is typed.
   */
  public readonly typing: string[] = [];
  /** The same names as a set, so the cycle probe is constant time. */
  public readonly typingSet = new Set<string>();
  /** For each name in `typing`, the most names on a chain found below it so far. */
  public readonly below: { height: number }[] = [];

  /** A schema column of the same name wins over a sibling, as it does for the type, so that sibling is left out. */
  constructor(schema: ColumnSchema[], calculatedFields?: { [name: string]: Expr }) {
    const trees = new Map<string, Expr>();
    for (const [name, tree] of Object.entries(calculatedFields ?? {})) {
      if (!schema.some((c) => c.name === name)) trees.set(name, tree);
    }
    this.trees = trees;
  }
}

/**
 * Whether the node has no value of its own: a list, a sort key, a keyword or a list of literals. The pass types such a node by what
 * it holds. The family builder reads it too; expr/index.ts does not export it, so it is not on the jsii surface.
 */
export function hasNoValueType(e: Expr): boolean {
  return (
    e instanceof FieldList || e instanceof SortKey || e instanceof Keyword || e instanceof LitList
  );
}

/** Whether argument `i` of the function is a slot that takes a list, a sort list or a keyword (a variadic tail inherits its kind). */
function admitsNoValueType(spec: FunctionSpec, i: number): boolean {
  const last = spec.args[spec.args.length - 1];
  const slot = spec.args[i] ?? (last?.variadic ? last : undefined);
  return slot !== undefined && NON_VALUE_SLOTS.has(slot.kind);
}

function isLacWAtPreLevel(call: Call): boolean {
  if (aggregationClassOf(call._entry) !== AggregationClass.LAC_W) return false;
  const level = levelOf(call);
  return level === Level.PRE_AGG || level === Level.PRE_FILTER;
}

/** A lac_a-classed call WITH its partition list is the LAC-A call of the matrix. Without the list, sum(x) is a plain Aggregate. */
export function isLacACall(call: Call): boolean {
  return (
    aggregationClassOf(call._entry) === AggregationClass.LAC_A &&
    call.args.some((a) => a instanceof FieldList)
  );
}

/**
 * EVERY first-level non-scalar descendant of `e` (not `e` itself), in source order: a scalar call, an operator or a list
 * between the outer call and an inner one hides nothing, so sum(abs(max(x))) finds max; a non-scalar call is itself the inner
 * call and the descent stops there, so sum(max(sumOver(sum(x), [r]))) finds max alone (max's own inner call is judged when max
 * is the outer). For max(sum(x, [s]) + sum(y)) both sum calls, so a sibling the matrix refuses is never hidden behind one it
 * allows. A {Field} that names a sibling calculated field (`siblings`, by name) is read as that sibling's tree, so a sibling that is
 * itself an aggregate is the inner call the inlined text would show; each sibling is read once per walk, which also ends a cycle.
 * What one sibling tree holds is listed once per tree object (siblingItems) and read from that list, so many calls over a large
 * sibling cost the size of the calls, not of the sibling. The walk keeps its own stacks, so a chain of thousands of operators or
 * of sibling references is no recursion depth. Module-internal.
 */
export function innerAggregate(e: Expr, siblings?: SiblingTrees): Call[] {
  const found: Call[] = [];
  const pending: Expr[] = [];
  const read = new Set<string>();
  // the sibling lists being read, innermost last; each is read to its end before the walk goes on, which keeps source order
  const frames: { readonly items: readonly SiblingItem[]; next: number }[] = [];
  const stackChildren = (of: Expr): void => {
    const children = of.children();
    for (let i = children.length - 1; i >= 0; i -= 1) pending.push(children[i]!);
  };
  const enter = (name: string): void => {
    const sibling = siblings?.get(name);
    if (sibling === undefined || read.has(name)) return;
    read.add(name);
    frames.push({ items: summaryOf(sibling), next: 0 });
  };
  stackChildren(e);
  while (frames.length > 0 || pending.length > 0) {
    const frame = frames[frames.length - 1];
    if (frame !== undefined) {
      if (frame.next >= frame.items.length) frames.pop();
      else {
        const item = frame.items[frame.next++]!;
        if (typeof item === 'string') enter(item);
        else found.push(item);
      }
      continue;
    }
    const c = pending.pop()!;
    if (c instanceof Raw) {
      // a Raw is read as the tree its text parses to; one that does not parse contributes nothing
      const parsed = parseRaw(c);
      if ('tree' in parsed) pending.push(parsed.tree);
    } else if (c instanceof Field) enter(c.name);
    else if (c instanceof Call && aggregationClassOf(c._entry) !== AggregationClass.SCALAR)
      found.push(c);
    else stackChildren(c);
  }
  return found;
}

/** What one sibling tree holds to the nesting walk: a non-scalar call, or the name of a field it reads (never resolved here). */
type SiblingItem = Call | string;

const siblingItems = new WeakMap<Expr, readonly SiblingItem[]>();

/**
 * The items of one sibling tree in the order the nesting walk meets them, made once per tree object. A field is kept as its
 * name and not resolved, so what is listed never depends on which names the caller has already read (a cycle ends in the
 * caller's `read`, never in this list).
 */
function summaryOf(tree: Expr): readonly SiblingItem[] {
  let items = siblingItems.get(tree);
  if (items === undefined) {
    const list: SiblingItem[] = [];
    const pending: Expr[] = [tree];
    while (pending.length > 0) {
      const c = pending.pop()!;
      if (c instanceof Raw) {
        const parsed = parseRaw(c);
        if ('tree' in parsed) pending.push(parsed.tree);
      } else if (c instanceof Field) list.push(c.name);
      else if (c instanceof Call && aggregationClassOf(c._entry) !== AggregationClass.SCALAR)
        list.push(c);
      else {
        const children = c.children();
        for (let i = children.length - 1; i >= 0; i -= 1) pending.push(children[i]!);
      }
    }
    items = list;
    siblingItems.set(tree, items);
  }
  return items;
}

/**
 * The nesting matrix, outer call by inner call, all sixteen cells, as ONE function for the type checker and the validator:
 * the rule id the FIRST refused pair breaks, with that inner call, or undefined when every inner call's cell is allowed. Every
 * first-level inner call is judged (innerAggregate), so an allowed call beside a forbidden sibling is still refused. The
 * classes come from the catalog's aggregation class and nothing else; a call is LAC-A only with its partition list present.
 */
export function nestingVerdict(
  outer: Call,
  siblings?: SiblingTrees,
): { readonly rule: 'CFQ-EXPR-004' | 'CFQ-EXPR-005'; readonly inner: Call } | undefined {
  const outerClass = aggregationClassOf(outer._entry);
  if (outerClass === AggregationClass.SCALAR) return undefined;
  for (const inner of innerAggregate(outer, siblings)) {
    const rule = cellVerdict(outerClass, outer, inner);
    if (rule) return { rule, inner };
  }
  return undefined;
}

/** One cell of the matrix: the rule the (outer, inner) pair breaks, or undefined when it is allowed. */
function cellVerdict(
  outerClass: AggregationClass,
  outer: Call,
  inner: Call,
): 'CFQ-EXPR-004' | 'CFQ-EXPR-005' | undefined {
  const innerClass = aggregationClassOf(inner._entry);
  if (outerClass === AggregationClass.TABLE_CALCULATION) {
    // table calculation(LAC-W or table calculation), lag(sumOver(sum(x), [r]), [d ASC], 1), lag(lag(sum(x), [d ASC], 1), [d ASC], 1): 005;
    // table calculation(Aggregate or LAC-A), lag(sum(x), [d ASC], 1), percentOfTotal(sum(x)): allowed, the outer inferring the inner type.
    return WINDOW_LIKE.has(innerClass) ? 'CFQ-EXPR-005' : undefined;
  }
  if (outerClass === AggregationClass.LAC_W) {
    // LAC-W(LAC-W or table calculation): sumOver(sumOver(sum(x), [r]), [s]), sumOver(lag(sum(x), [d ASC], 1), [r])
    if (WINDOW_LIKE.has(innerClass)) return 'CFQ-EXPR-005';
    // LAC-W(LAC-A), sumOver(sum(x, [r]), [s]): 005 at every level; the service refused it at the default level and at both pre
    // levels with CONTEXTUAL_INVALID_ARGUMENT_COUNT (docs/measurements/MEAS-13.md).
    if (isLacACall(inner)) return 'CFQ-EXPR-005';
    // LAC-W(Aggregate), sumOver(sum(x), [r]): allowed at the default level only; at PRE_AGG or PRE_FILTER the service refused
    // it with AGGREGATIONS_NOT_ALLOWED_IN_PRE_AGG_CALCULATION (measured (MEAS-13)), so it is 005 and only 005 (007 does not refuse it).
    return isLacWAtPreLevel(outer) ? 'CFQ-EXPR-005' : undefined;
  }
  // The outer is an Aggregate (sum(x), sumIf(x, c)) or a LAC-A call (sum(x, [r])).
  // Aggregate(LAC-W or table calculation): sum(sumOver(sum(x), [r])), sum(lag(sum(x), [d ASC], 1)). No level clause, so a
  // pre-level LAC-W inside is 005 too.
  if (WINDOW_LIKE.has(innerClass)) return 'CFQ-EXPR-005';
  // LAC-A(Aggregate), sum(max(x), [r]), and LAC-A(LAC-A), sum(sum(x, [r]), [s]): 004
  if (isLacACall(outer)) return 'CFQ-EXPR-004';
  // Aggregate(LAC-A), max(sum(x, [r])): allowed
  if (isLacACall(inner)) return undefined;
  // Aggregate(Aggregate): sum(sum(x)), sum(max(x)), max(sumIf(x, c))
  return 'CFQ-EXPR-004';
}

/**
 * @internal A sibling scope a caller keeps across several inferences over one dataset, so each sibling is typed once between
 * them. Module-internal and TypeScript-only; never exported from the package.
 */
export function createSiblingScope(
  schema: ColumnSchema[],
  calculatedFields?: { [name: string]: Expr },
): SiblingScope {
  return new SiblingScope(schema, calculatedFields);
}

/**
 * @internal `TypeInference.infer` over a scope from `createSiblingScope`. The scope was built for this `schema`. Module-internal
 * and TypeScript-only; never exported from the package.
 */
export function inferInScope(
  ti: TypeInference,
  expr: Expr,
  schema: ColumnSchema[],
  parameters: ParameterSchema[],
  scope: SiblingScope,
): QsType {
  return ti._inferIn(expr, schema, parameters, scope);
}

/**
 * What a refusal adds when a NOT opens the left side of a comparison with operator `op`. `NOT x > y` reads `(NOT x) > y` where
 * 1.0.0 read `NOT (x > y)`, so a refusal that follows from the new reading says how to write the old one, with the operator the
 * text used.
 */
function notHint(op: BinaryOperator): string {
  return `: NOT applies to its operand alone; write NOT (x ${op} y)`;
}

export class TypeInference {
  /** The sibling calculated fields of the expression being typed; set only while `infer` walks one. */
  private siblings: SiblingScope = new SiblingScope([]);

  /** The nodes that `_inferPinned` reads at a type a caller gave them; none while any other entry walks. */
  private pinned: ReadonlyMap<Expr, InferredType> = NO_PINS;

  /**
   * The result type of `expr`; calculatedFields are the sibling calculated fields a Field may name. A sibling may name other
   * siblings: each is typed once, in dependency order. Throws ExpressionTypeError.
   */
  public infer(
    expr: Expr,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    calculatedFields?: { [name: string]: Expr },
  ): QsType {
    return this._inferIn(expr, schema, parameters, new SiblingScope(schema, calculatedFields));
  }

  /**
   * @internal `infer` over a scope the caller keeps, so several inferences over one dataset (the validator's condition checks and
   * its final pass) type each sibling once between them. The scope was built for this `schema`. Not part of the jsii surface.
   */
  public _inferIn(
    expr: Expr,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    scope: SiblingScope,
    rootField?: string,
  ): QsType {
    const t = this.typeRoot(expr, schema, parameters, scope, rootField);
    // an all-NULL expression reads as STRING
    return t === 'NULL' ? QsType.STRING : t;
  }

  /**
   * @internal The type of `expr` as the pass holds it, the typed null included, with each node in `pinned` read at the type it is
   * given and not walked. A caller that types one node of a tree gives each child of the node that has a value its type here, so the
   * pass applies its rule to that node alone. Everything else runs on the real tree: the nesting and level checks read the real
   * arguments, a list slot walks the items it holds, and a sibling that a node names, and that is not pinned, is typed as `_inferIn`
   * types it. With nothing pinned the result is `_inferIn`'s but for the root, which is not read as STRING when it is all NULL. The
   * scope was built for this `schema`. Not part of the jsii surface.
   */
  public _inferPinned(
    expr: Expr,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    scope: SiblingScope,
    pinned: ReadonlyMap<Expr, QsType | 'NULL'>,
  ): QsType | 'NULL' {
    const outer = this.pinned;
    this.pinned = pinned;
    try {
      return this.typeRoot(expr, schema, parameters, scope);
    } finally {
      this.pinned = outer;
    }
  }

  /**
   * The walk that `_inferIn` and `_inferPinned` share: the type of the root as the pass holds it, before an all-NULL root
   * reads as STRING.
   */
  private typeRoot(
    expr: Expr,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    scope: SiblingScope,
    rootField?: string,
  ): InferredType {
    const outer = this.siblings;
    const outerDepth = this.depth;
    const outerPeak = this.peak;
    this.siblings = scope;
    this.depth = 0;
    this.peak = 0;
    // A calculated field typed as a root is counted as it is when another expression names it: its name is on the chain and its
    // body's levels count against the sibling cap, so R and {R} get one verdict. The field is the one `rootField` names, or the
    // one whose tree `expr` is. A plain expression is held to MAX_ROOT_DEPTH instead. A name the caller gives is taken as it is,
    // even when the scope does not hold the field: the validator leaves the field under validation out of its own siblings.
    const field = rootField ?? this.fieldOf(expr, scope);
    const marked =
      field !== undefined &&
      (rootField !== undefined || scope.trees.has(field)) &&
      scope.typing.length === 0;
    const mark = scope.typing.length;
    const belowMark = scope.below.length;
    try {
      if (marked) {
        scope.typing.push(field);
        scope.typingSet.add(field);
        scope.below.push({ height: 0 });
      }
      return this.node(expr, schema, parameters, Path.ROOT);
    } catch (err) {
      // A tree built without the parser has no nesting limit of its own, and one deep enough ends the host's stack: that is a
      // finding about the expression, not a crash of the tool.
      throw tooDeepIfOverflow(err);
    } finally {
      // cut the shared scope back to what it held on entry, whatever the walk left on it, so a caught overflow leaves nothing stale
      for (const name of scope.typing.splice(mark)) scope.typingSet.delete(name);
      if (marked) scope.typingSet.delete(field);
      scope.below.length = belowMark;
      this.siblings = outer;
      this.depth = outerDepth;
      this.peak = outerPeak;
    }
  }

  /** The name of the sibling whose tree is `expr` itself, when the scope holds one. */
  private fieldOf(expr: Expr, scope: SiblingScope): string | undefined {
    for (const [name, tree] of scope.trees) if (tree === expr) return name;
    return undefined;
  }

  /** The depth of the node walk now, and the deepest it has been since the sibling read that is being measured began. */
  private depth = 0;
  private peak = 0;

  /**
   * The type of the sibling named `name`, typing it now when no one has. A name met again while it is being typed is a cycle, and
   * the refusal names the path of fields it went through; a sibling that does not type is refused wherever it is named, with its own
   * message after "calculated field '<name>' does not type" (a cycle's message and the depth refusal are passed on as they are).
   * A chain of MAX_SIBLING_DEPTH names is the longest that is typed; the next link is refused, so the recursion has a bound.
   */
  private siblingType(
    name: string,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    at: Path,
  ): InferredType {
    const scope = this.siblings;
    let outcome = scope.outcomes.get(name);
    // The walk depth is counted inside sibling bodies only: the first sibling a root expression names starts the count at zero.
    const first = scope.typing.length === 0;
    const here = first ? 0 : this.depth;
    // A kept outcome is used only where the first read would have gone through: the chain it ends and the levels its typing
    // nested must still fit below where this read is. Where they do not, the sibling is typed again from here, which finds
    // the same refusal the first read would have, so what is refused never depends on which expression was typed first.
    if (
      outcome !== undefined &&
      (scope.typing.length + outcome.height > MAX_SIBLING_DEPTH ||
        here + outcome.weight > MAX_WALK_DEPTH)
    ) {
      outcome = undefined;
    }
    if (outcome === undefined) {
      if (scope.typingSet.has(name)) {
        const loopAt = scope.typing.indexOf(name);
        return refuse(`${CYCLE}${[...scope.typing.slice(loopAt), name].join(' -> ')}`, at);
      }
      if (scope.typing.length >= MAX_SIBLING_DEPTH) {
        return refuseDepth(
          `${DEEP}${MAX_SIBLING_DEPTH} levels: ${scope.typing[0]} -> ... -> ${name}`,
          at,
        );
      }
      const outerDepth = this.depth;
      if (first) this.depth = 0;
      const base = this.depth;
      const outerPeak = this.peak;
      this.peak = base;
      const reach = { height: 0 };
      // the scope is cut back to these lengths on every way out, so an overflow that lands between two of the pushes below
      // leaves no stale entry for the next inference on the same scope
      const typingMark = scope.typing.length;
      const belowMark = scope.below.length;
      let typed:
        { readonly type: QsType } | { readonly failure: string; readonly verbatim: boolean };
      let weight = 0;
      try {
        scope.typing.push(name);
        scope.typingSet.add(name);
        scope.below.push(reach);
        const t = this.node(scope.trees.get(name)!, schema, parameters, Path.ROOT);
        // a sibling that holds only NULL reads as STRING, as `infer` reads the expression
        typed = { type: t === 'NULL' ? QsType.STRING : t };
      } catch (err) {
        if (!ExpressionTypeError.isExpressionTypeError(err)) throw err;
        const message = (err as Error).message;
        // A depth refusal depends on where the walk began, so it is passed on and the sibling is typed again from elsewhere.
        if (err instanceof DepthRefusal) return refuseDepth(message, at);
        typed = { failure: message, verbatim: message.startsWith(CYCLE) };
      } finally {
        for (const stale of scope.typing.splice(typingMark)) scope.typingSet.delete(stale);
        scope.typingSet.delete(name);
        scope.below.length = belowMark;
        weight = this.peak - base;
        // the first sibling counts from zero, so its peak is in units nothing above it reads
        this.peak = first ? outerPeak : Math.max(outerPeak, this.peak);
        this.depth = outerDepth;
      }
      outcome = { ...typed, height: reach.height + 1, weight };
      scope.outcomes.set(name, outcome);
    } else if (!first) {
      this.peak = Math.max(this.peak, here + outcome.weight);
    }
    // the sibling above this read learns how tall the chain it is part of has become
    const above = scope.below[scope.below.length - 1];
    if (above !== undefined && outcome.height > above.height) above.height = outcome.height;
    if ('type' in outcome) return outcome.type;
    return refuse(
      outcome.verbatim
        ? outcome.failure
        : `calculated field '${name}' does not type: ${outcome.failure}`,
      at,
    );
  }

  /** Numeric types interchange, BOOLEAN passes for INTEGER, a NULL expression passes; any other difference throws. */
  public checkDeclared(
    expr: Expr,
    declared: QsType,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
  ): void {
    let inferred: InferredType;
    try {
      inferred = this.node(expr, schema, parameters, Path.ROOT);
    } catch (err) {
      // the root cap ends nearly every tree before the stack does; this is the last resort for a host with a very small stack
      throw tooDeepIfOverflow(err);
    }
    if (inferred === 'NULL') return;
    if (NUMERIC.has(inferred) && NUMERIC.has(declared)) return;
    if (inferred === QsType.BOOLEAN && declared === QsType.INTEGER) return;
    if (inferred !== declared) {
      throw new ExpressionTypeError(
        `Type mismatch: expression infers as ${inferred} but declared as ${declared}`,
        '$',
      );
    }
  }

  /**
   * The type of one node. The levels of nodes being typed inside sibling bodies are counted across the bodies a walk passes
   * through, and a walk past MAX_WALK_DEPTH is refused, so the sibling part of the stack is bounded by that count and not by the
   * names it passes through. The levels of a root expression that names no sibling on the way down are held to MAX_ROOT_DEPTH
   * instead.
   *
   * `readBy` is the comparison that reads `e` as the opening of its left side: `e` is a NOT, and the left side is the NOT itself
   * (`NOT x > y`) or arithmetic whose leftmost operand is the NOT (`NOT x + 1 > y`). Both texts read `(NOT x) ...` where 1.0.0 read
   * `NOT (x ... y)`, so a refused NOT says how to write the other reading, with the operator of that comparison. Only `binary`
   * passes it, only for the leftmost operand of the comparison, and nothing passes it on, so it reaches the one NOT it names and
   * no other node: a NOT on the right of a comparison (`1 = NOT x`), or one below another node, gets the plain message.
   */
  private node(
    e: Expr,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    at: Path,
    readBy?: BinaryOp,
  ): InferredType {
    this.depth += 1;
    try {
      if (this.siblings.typing.length > 0) {
        if (this.depth > MAX_WALK_DEPTH) {
          return refuseDepth(
            `${WALK}${MAX_WALK_DEPTH} levels through calculated field ${this.siblings.typing[0]}`,
            at,
          );
        }
      } else if (this.depth > MAX_ROOT_DEPTH) {
        // the levels of a root expression have a cap of their own, so the verdict never waits for the host's stack to run out
        return refuseDepth(`${ROOT}${MAX_ROOT_DEPTH} levels`, at);
      }
      if (this.depth > this.peak) this.peak = this.depth;
      // a node that a caller gave a type is read at that type; it is not walked
      const given = this.pinned.get(e);
      if (given !== undefined) return given;
      return this.nodeOf(e, schema, parameters, at, readBy);
    } finally {
      this.depth -= 1;
    }
  }

  private nodeOf(
    e: Expr,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    at: Path,
    readBy?: BinaryOp,
  ): InferredType {
    if (e instanceof Field) {
      const col = schema.find((c) => c.name === e.name);
      if (col) return col.qsType;
      if (this.siblings.trees.has(e.name)) return this.siblingType(e.name, schema, parameters, at);
      return refuse(`Column '${e.name}' not found in schema`, at);
    }
    if (e instanceof Param) {
      const p = parameters.find((x) => x.name === e.name);
      if (!p) {
        const note = awsNameNote(e.name);
        return refuse(`Parameter '\${${e.name}}' not declared${note ? ` (${note})` : ''}`, at);
      }
      return p.qsType;
    }
    // the four value members of LitType spell their QsType
    if (e instanceof Lit)
      return e.litType === LitType.NULL ? 'NULL' : (e.litType as string as QsType);
    if (e instanceof Raw) {
      const parsed = parseRaw(e);
      if ('failure' in parsed) return refuse(parsed.failure.message, at);
      return this.node(parsed.tree, schema, parameters, at);
    }
    if (e instanceof BinaryOp) return this.binary(e, schema, parameters, at);
    if (e instanceof UnaryOp) {
      // `readBy` belongs to this node alone: the operand below is typed without it, so no NOT under this one can find it.
      const t = this.node(e.x, schema, parameters, at.child('.x'));
      if (e.op === UnaryOperator.NOT) {
        // Only a BOOLEAN or NULL operand is a truth value; an INTEGER, DECIMAL, STRING or DATETIME operand is refused.
        if (t === 'NULL' || t === QsType.BOOLEAN) return QsType.BOOLEAN;
        return refuse(`NOT on ${t}${readBy ? notHint(readBy.op) : ''}`, at.child('.x'));
      }
      if (t === 'NULL') return QsType.INTEGER;
      if (NUMERIC.has(t)) return t;
      if (t === QsType.BOOLEAN) return QsType.INTEGER;
      return refuse(`Unary minus on ${t}`, at);
    }
    if (e instanceof Call) return this.call(e, schema, parameters, at);
    // An UnknownCall is a name the catalog lacks, or a known name whose argument count the Call constructor refused; the
    // refusal carries whichever is true, so a wrong arity is never reported as unsupported.
    if (e instanceof UnknownCall) {
      return refuse(e.arityError ?? `Function '${e.name}' is not supported`, at);
    }
    if (hasNoValueType(e)) return refuse(`A ${e.nodeKind} is not a value expression`, at);
    return refuse(`Unknown node ${e.nodeKind}`, at);
  }

  /**
   * An operator node. A left-deep chain of operators (a long AND or OR) is walked down its left spine and typed from the
   * bottom up, in the order the recursive walk would have typed it, so its depth costs no stack.
   */
  private binary(
    top: BinaryOp,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    at: Path,
  ): InferredType {
    const spine: BinaryOp[] = [];
    const spineAt: Path[] = [];
    let operand: Expr = top;
    let here = at;
    // the walk stops above an operator that a caller gave a type: node() reads it at that type
    while (operand instanceof BinaryOp && !this.pinned.has(operand)) {
      spine.push(operand);
      spineAt.push(here);
      here = here.child('.left');
      operand = operand.left;
    }
    // The leftmost operand is the left operand of the innermost operator of the spine. When it is a NOT, the comparison that reads it
    // as the opening of its left side is the first one going up the spine from the innermost operator, reached through arithmetic
    // only (a logical operator between them means the text grouped the NOT with other conditions on purpose). That comparison goes
    // down with the NOT as `readBy`, and its own refusal says how to write the other reading too.
    let readBy: BinaryOp | undefined;
    if (operand instanceof UnaryOp && operand.op === UnaryOperator.NOT) {
      for (let k = spine.length - 1; k >= 0 && !spine[k]!.isLogical; k -= 1) {
        if (spine[k]!.isComparison) {
          readBy = spine[k];
          break;
        }
      }
    }
    let l: InferredType = this.node(operand, schema, parameters, here, readBy);
    for (let k = spine.length - 1; k >= 0; k -= 1) {
      const op = spine[k]!;
      const r = this.node(op.right, schema, parameters, spineAt[k]!.child('.right'));
      l = this.combine(op, l, r, spineAt[k]!, op === readBy);
    }
    return l;
  }

  /**
   * The type of one operator over two typed operands. `readsNot` is set for the comparison that read a NOT as the opening of its
   * left side: when its operand types disagree, its refusal says how to write the other reading, as the NOT's own does.
   */
  private combine(
    e: BinaryOp,
    l: InferredType,
    r: InferredType,
    at: Path,
    readsNot = false,
  ): InferredType {
    if (e.isLogical) return QsType.BOOLEAN;
    if (e.isComparison) {
      const lNum = NUMERIC.has(l) || l === QsType.BOOLEAN;
      const rNum = NUMERIC.has(r) || r === QsType.BOOLEAN;
      if (l !== 'NULL' && r !== 'NULL' && l !== r && !(lNum && rNum)) {
        return refuse(
          `Incompatible types in comparison: ${l} ${e.op} ${r}${readsNot ? notHint(e.op) : ''}`,
          at,
        );
      }
      return QsType.BOOLEAN;
    }
    // arithmetic: a NULL operand takes the other operand's type (both NULL read as INTEGER) and meets every check below
    let left = l === 'NULL' ? (r === 'NULL' ? QsType.INTEGER : r) : l;
    let right = r === 'NULL' ? left : r;
    if (!NUMERIC.has(left) && left !== QsType.BOOLEAN) {
      return refuse(`Incompatible type for arithmetic: left operand is ${left}`, at);
    }
    if (!NUMERIC.has(right) && right !== QsType.BOOLEAN) {
      return refuse(`Incompatible type for arithmetic: right operand is ${right}`, at);
    }
    if (left === QsType.BOOLEAN) left = QsType.INTEGER;
    if (right === QsType.BOOLEAN) right = QsType.INTEGER;
    if (left === QsType.DECIMAL || right === QsType.DECIMAL) return QsType.DECIMAL;
    // A quotient and a power are not whole numbers in general, so they type DECIMAL even when both operands are INTEGER.
    if (e.op === BinaryOperator.DIV || e.op === BinaryOperator.POW) return QsType.DECIMAL;
    return QsType.INTEGER;
  }

  /**
   * The type of mod(a, b) for number, BOOLEAN and NULL operands: the type the % operator gives the same two operands, so the two
   * spellings of one operation type alike. It is DECIMAL when either operand is (5 mod 1.5 is 0.5) and INTEGER otherwise; a BOOLEAN
   * operand reads as INTEGER, a NULL takes the other operand's type, and two NULLs read as INTEGER. When an operand is no number
   * (a STRING or a DATETIME) the result is what it was before this rule, the first operand's type when that is a number and
   * DECIMAL otherwise. This pass does not type-check mod's arguments, so such an operand is neither refused nor typed any
   * differently here, where the % operator refuses it.
   */
  private modType(first: InferredType, second: InferredType): InferredType {
    const left = first === 'NULL' ? (second === 'NULL' ? QsType.INTEGER : second) : first;
    const right = second === 'NULL' ? left : second;
    const readsAsNumber = (t: InferredType): boolean => NUMERIC.has(t) || t === QsType.BOOLEAN;
    if (!readsAsNumber(left) || !readsAsNumber(right)) {
      return NUMERIC.has(first) ? first : QsType.DECIMAL;
    }
    return left === QsType.DECIMAL || right === QsType.DECIMAL ? QsType.DECIMAL : QsType.INTEGER;
  }

  private widen(types: InferredType[], what: string, at: Path): InferredType {
    const nonNull = types.filter((t) => t !== 'NULL');
    if (nonNull.length === 0) return 'NULL';
    if (nonNull.every((t) => NUMERIC.has(t))) {
      return nonNull.includes(QsType.DECIMAL) ? QsType.DECIMAL : QsType.INTEGER;
    }
    if (new Set(nonNull).size === 1) return nonNull[0]!;
    return refuse(`${what} disagree: ${[...new Set(nonNull)].join(', ')}`, at);
  }

  /** Types the expressions a list-slot argument holds and discards the results: each list item, each literal in a literal list, a sort key's expression. */
  private walkListSlot(
    a: Expr,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    at: Path,
  ): void {
    if (a instanceof SortKey) {
      this.node(a.expr, schema, parameters, at.child('.expr'));
    } else if (a instanceof FieldList || a instanceof LitList) {
      a.children().forEach((item, j) => {
        const itemAt = at.child(`.items[${j}]`);
        if (item instanceof SortKey)
          this.node(item.expr, schema, parameters, itemAt.child('.expr'));
        else this.node(item, schema, parameters, itemAt);
      });
    }
  }

  private call(
    e: Call,
    schema: ColumnSchema[],
    parameters: ParameterSchema[],
    at: Path,
  ): InferredType {
    const spec = e._entry;
    const lower = spec.name.toLowerCase();
    const args = e.args;
    // An argument without a value type of its own (a list, a sort list, a keyword) has no type in a slot that takes one, but
    // what it holds is walked, so a missing column, a type refusal or a nested call inside a list is judged like any other;
    // anywhere else it is typed, and refused.
    const argTypes = args.map((a, i) => {
      const here = at.child(`.args[${i}]`);
      if (!(hasNoValueType(a) && admitsNoValueType(spec, i))) {
        return this.node(a, schema, parameters, here);
      }
      this.walkListSlot(a, schema, parameters, here);
      return undefined;
    });
    // the nesting matrix, shared with the validator through nestingVerdict
    const nested = nestingVerdict(e, this.siblings.trees);
    if (nested) {
      const what =
        nested.rule === 'CFQ-EXPR-004' ? 'Nested aggregation' : 'Nested table calculation';
      return refuse(`${what}: ${spec.name}(${nested.inner._entry.name}(...))`, at);
    }
    // datetime arguments, then conversion inputs
    spec.args.forEach((a, i) => {
      if (a.variadic) return;
      const t = argTypes[i];
      if (t === undefined || t === 'NULL') return;
      if (a.kind === ArgKind.DATETIME && t !== QsType.DATETIME) {
        refuse(
          `${spec.name} argument ${a.name} must be DATETIME, got ${t}`,
          at.child(`.args[${i}]`),
        );
      }
    });
    const accepted = CONVERSION_INPUTS[lower];
    const first = argTypes[0];
    if (accepted && first !== undefined && first !== 'NULL' && !accepted.includes(first)) {
      return refuse(
        `Function '${spec.name}' expects [${accepted.join(', ')}] but argument is ${first}`,
        at.child('.args[0]'),
      );
    }
    if (spec.returns !== 'INHERIT') return spec.returns as QsType;
    // INHERIT resolution
    const firstOrNull = first ?? 'NULL';
    if (lower === 'ifelse') {
      const values: InferredType[] = [];
      for (let i = 1; i < args.length; i += 2) values.push(argTypes[i]!);
      values.push(argTypes[args.length - 1]!);
      return this.widen(values, 'ifelse branches', at);
    }
    if (lower === 'switch') {
      const results: InferredType[] = [];
      for (let i = 2; i < args.length - 1; i += 2) results.push(argTypes[i]!);
      results.push(argTypes[args.length - 1]!);
      return this.widen(results, 'switch results', at);
    }
    if (lower === 'coalesce')
      return argTypes.find((t) => t !== undefined && t !== 'NULL') ?? 'NULL';
    if (lower === 'nullif') return firstOrNull;
    if (lower === 'mod') return this.modType(firstOrNull, argTypes[1] ?? 'NULL');
    if (NUMERIC_INHERIT.has(lower)) return NUMERIC.has(firstOrNull) ? firstOrNull : QsType.DECIMAL;
    if (SUM_FAMILY.has(lower))
      return firstOrNull === QsType.INTEGER ? QsType.INTEGER : QsType.DECIMAL;
    // the min/max family, the lookup family and any other INHERIT: the first argument's type
    return firstOrNull;
  }
}

setTypeInferenceHook((e, s, p) => new TypeInference().infer(e, s, p));
