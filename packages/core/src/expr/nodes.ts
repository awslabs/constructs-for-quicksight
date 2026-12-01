// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError, UnknownFunctionError } from '../errors';
import type { ColumnSchema, QsType } from '../types';
import { PAIRS, arity, copyOf, entryOf } from './catalog';
import type { FunctionSpec } from './catalog';
import { BinaryOperator, LitType, SortDirection, UnaryOperator } from './enums';
import type { ParameterSchema } from './structs';
import { endsInLineComment, escapeName } from './tokens';

/**
 * @internal Module-level by design and never re-exported from the package (index.ts re-exports by name). The type checker sets
 * it when its module loads, so Expr.inferType can delegate without an import cycle.
 */
export let typeInferenceHook:
  ((e: Expr, s: ColumnSchema[], p: ParameterSchema[]) => QsType) | undefined;
/** @internal */
export function setTypeInferenceHook(hook: typeof typeInferenceHook): void {
  typeInferenceHook = hook;
}

export abstract class Expr {
  public abstract readonly nodeKind: string;
  public abstract render(): string;
  public abstract children(): Expr[];
  public inferType(schema: ColumnSchema[], parameters: ParameterSchema[]): QsType {
    if (!typeInferenceHook) {
      throw new ExpressionError('type inference is not installed');
    }
    return typeInferenceHook(this, schema, parameters);
  }
  /** A plain-language description for the formula widget; undefined when the node has none. */
  public explain(): string | undefined {
    return undefined;
  }
  /** A KaTeX rendering for the formula widget; undefined when the node has none. */
  public latex(): string | undefined {
    return undefined;
  }
  public toString(): string {
    return this.render();
  }
}

/**
 * The text of `child` as a parent writes it inside its own. A Raw whose text ends inside a line comment gets one line feed after
 * it, so the comment cannot swallow the closing parenthesis, the operator or the next argument the parent writes next; every other
 * child is its own render(). A Raw rendered on its own, at the top of an expression, is its text alone, so a text at a length
 * limit gains no byte. Module-private.
 */
function embedded(child: Expr): string {
  return child instanceof Raw && child.text.includes('//') && endsInLineComment(child.text)
    ? `${child.text}\n`
    : child.render();
}

/**
 * The tallest tree a node constructor admits, the same bound the parser applies to the text it reads (MAX_HEIGHT in parser.ts).
 * Render, toString and the validator walk a tree recursively, so a chain built through the catalog past this height would end
 * in a bare RangeError; it is refused by name when the node is built instead. Module-private: not part of the package surface.
 */
const MAX_TREE_HEIGHT = 1_000;

/** The height of each node that has children; a node absent here is a leaf, one level. A WeakMap keeps the class surface as it was. */
const HEIGHTS = new WeakMap<Expr, number>();

/** Records `node` as one level above its tallest child and refuses a tree taller than MAX_TREE_HEIGHT. O(children), no recursion. */
function trackHeight(node: Expr, children: readonly Expr[]): void {
  let height = 1;
  for (const child of children) height = Math.max(height, 1 + (HEIGHTS.get(child) ?? 1));
  if (height > MAX_TREE_HEIGHT) {
    throw new ExpressionError(
      `Expression tree is taller than ${MAX_TREE_HEIGHT.toLocaleString('en-US')} levels`,
    );
  }
  HEIGHTS.set(node, height);
}

const TEX_SPECIALS: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '%': '\\%',
  '#': '\\#',
  '&': '\\&',
  _: '\\_',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
};

/** @internal A child's LaTeX: its own latex() when it has one, else its rendered text as \text{...} with the TeX specials escaped. */
export function latexOf(e: Expr): string {
  return (
    e.latex() ?? `\\text{${e.render().replace(/[\\{}$%#&_^~]/g, (c) => TEX_SPECIALS[c] ?? c)}}`
  );
}

/**
 * A name is refused when it is empty. Every other character is a name character: an opening brace is written as it is, and a
 * closing brace and a backslash are written escaped (escapeName in tokens.ts), so the parser reads every name back.
 */
function checkName(kind: string, name: string): void {
  if (name.length === 0) throw new ExpressionError(`A ${kind} name may not be empty`);
}

/** {Column Name}, always braced: one spelling for every field name. An opening brace in the name is written as it is, a closing brace is written \} and a backslash that a single one would leave ambiguous is doubled. The two escapes are this library's choice, not confirmed against the service. */
export class Field extends Expr {
  public readonly nodeKind: string = 'field';
  constructor(public readonly name: string) {
    super();
    checkName('field', name);
  }
  public render(): string {
    return `{${escapeName(this.name)}}`;
  }
  public children(): Expr[] {
    return [];
  }
}

/**
 * ${Parameter}, always braced, whichever of ${name}, $name and $aws:name the text used; a name is escaped as Field's is. A name
 * with the `aws:` prefix is read like any other parameter name, so it is reported undeclared unless the dashboard declares it, and
 * a declaration cannot carry a colon: the public parameter pages (for example
 * https://docs.aws.amazon.com/quicksight/latest/user/parameters-calculated-fields.html) describe parameters you declare and list
 * no `aws:` name that a calculated field can read.
 */
export class Param extends Expr {
  public readonly nodeKind: string = 'param';
  constructor(public readonly name: string) {
    super();
    checkName('parameter', name);
  }
  public render(): string {
    return '${' + escapeName(this.name) + '}';
  }
  public children(): Expr[] {
    return [];
  }
}

/** One code point of a string literal that has no documented spelling: a backslash and a quote are written escaped, so the rest are the control characters, the separators and a lone surrogate. */
function isUnwritable(c: string): boolean {
  const cp = c.codePointAt(0) ?? 0;
  return /^\p{Cc}$/u.test(c) || cp === 0x2028 || cp === 0x2029 || (cp >= 0xd800 && cp <= 0xdfff);
}

export class Lit extends Expr {
  public readonly nodeKind: string = 'lit';
  private constructor(
    public readonly litType: LitType,
    public readonly value: string | number | boolean | undefined,
    private readonly text: string,
  ) {
    super();
  }
  /** Single-quoted, with a backslash written \\ and a single quote written \'. The parser reads those two escapes in a string
   *  literal and no other. That is this library's choice, not confirmed against the service: the public formatDate page documents
   *  the quote escape alone. So any Unicode control character (category Cc: C0, DEL and C1), the line and paragraph separators
   *  U+2028 and U+2029, and a lone surrogate have no spelling and are refused rather than written as something the service might
   *  read differently. */
  public static strValue(v: string): Lit {
    const bad = [...new Set([...v].filter(isUnwritable))];
    if (bad.length) {
      throw new ExpressionError(
        `${JSON.stringify(v)} cannot be written as a QuickSight string literal: it contains ${JSON.stringify(bad)}, for which no escape is documented.`,
      );
    }
    return new Lit(LitType.STRING, v, `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`);
  }
  public static numValue(v: number): Lit {
    if (!Number.isFinite(v)) throw new ExpressionError(`A number literal must be finite, got ${v}`);
    const text = String(v);
    // JavaScript writes 0 < |v| < 1e-6 with an exponent and no plus sign (`1e-7`), which the grammar reads as a DECIMAL, so it is
    // written as it is. It writes |v| >= 1e21 with a plus sign (`1e+21`), which the exponent grammar has no place for, so that is
    // refused here.
    if (/e\+/i.test(text)) {
      throw new ExpressionError(`A number literal must have a plain decimal form, got ${text}`);
    }
    if (Number.isInteger(v) && Math.abs(v) > Number.MAX_SAFE_INTEGER) {
      throw new ExpressionError(
        `An integer literal may not exceed ${Number.MAX_SAFE_INTEGER} in magnitude, got ${text}`,
      );
    }
    return new Lit(Number.isInteger(v) ? LitType.INTEGER : LitType.DECIMAL, v, text);
  }
  public static boolValue(v: boolean): Lit {
    return new Lit(LitType.BOOLEAN, v, v ? 'true' : 'false');
  }
  public static nullValue(): Lit {
    return new Lit(LitType.NULL, undefined, 'NULL');
  }
  /**
   * @internal `_`-prefixed, so the jsii assembly leaves it out. A number the parser read from expression text: DECIMAL when the
   * text has a dot, an exponent or the suffix d, and INTEGER otherwise (so `5u` is an INTEGER), rendered as written, so `1.0`,
   * `0.0000001`, `1E5` and a twenty-digit integer keep their type and their digits. The text is digits with at most one dot, or a
   * dot and digits; a form that starts with a digit may carry an exponent (`e` or `E`, an optional minus, digits); either form may
   * end in the suffix d or u; an optional minus comes first.
   */
  public static _fromNumberText(text: string): Lit {
    if (!/^-?(?:\d+\.?\d*(?:[eE]-?\d+)?|\.\d+)[dDuU]?$/.test(text)) {
      throw new ExpressionError(`'${text}' is not a number literal`);
    }
    const v = Lit._numberValue(text);
    if (!Number.isFinite(v)) {
      throw new ExpressionError(`A number literal must be finite, got ${text}`);
    }
    return new Lit(/[.eE]|[dD]$/.test(text) ? LitType.DECIMAL : LitType.INTEGER, v, text);
  }
  /**
   * @internal `_`-prefixed, so the jsii assembly leaves it out. The value of number text without its suffix letter, read with
   * `Number`: it means something only for text the number pattern accepted, and it is infinite for one too large to hold. The
   * parser asks it whether a number is zero before it folds a minus sign onto it.
   */
  public static _numberValue(text: string): number {
    return Number(text.replace(/[dDuU]$/, ''));
  }
  public render(): string {
    return this.text;
  }
  public children(): Expr[] {
    return [];
  }
}

/** ['a', 'b']: the literal list in() and notIn() take. */
export class LitList extends Expr {
  public readonly nodeKind: string = 'litlist';
  public readonly items: Lit[];
  constructor(items: Lit[]) {
    super();
    if (items.length === 0) throw new ExpressionError('A literal list needs at least one item');
    this.items = Object.freeze([...items]) as Lit[];
    trackHeight(this, this.items);
  }
  public render(): string {
    return `[${this.items.map((i) => i.render()).join(', ')}]`;
  }
  public children(): Expr[] {
    return this.items;
  }
}

const ARITHMETIC = new Set<string>(['+', '-', '*', '/', '%', '^']);
const COMPARISON = new Set<string>(['=', '<>', '<', '<=', '>', '>=']);

const BINARY_OPERATORS: readonly string[] = Object.values(BinaryOperator);
const UNARY_OPERATORS: readonly string[] = Object.values(UnaryOperator);
const SORT_DIRECTIONS: readonly string[] = Object.values(SortDirection);

/** Arithmetic and OR close themselves and NOT closes itself and its operand; a comparison, AND and a negation are written bare. */
function rendersBare(e: Expr): boolean {
  if (e instanceof BinaryOp) return e.isComparison || e.op === BinaryOperator.AND;
  return e instanceof UnaryOp && e.op === UnaryOperator.NEG;
}

/** How tightly an operator binds: OR (which closes itself) loosest, then AND, then a comparison, then arithmetic. */
function bindingOf(e: BinaryOp): number {
  if (e.op === BinaryOperator.OR) return 0;
  if (e.op === BinaryOperator.AND) return 1;
  return e.isComparison ? 2 : 3;
}

/** A negation, or a number literal written with a leading minus sign. */
function isNegative(e: Expr): boolean {
  if (e instanceof UnaryOp) return e.op === UnaryOperator.NEG;
  return e instanceof Lit && e.render().startsWith('-');
}

/**
 * Whether the LaTeX of a power closes its base in parentheses. The exponent attaches to the whole base, so the base is closed
 * first when it is an operation other than + and - (those write parentheses of their own), a negation or a negative literal
 * (TeX reads -2^2 as -(2^2), QuickSight's expression grammar as (-2)^2), or a Raw, which is opaque text that may hold any
 * operator.
 */
function closesPowerBase(e: Expr): boolean {
  if (e instanceof BinaryOp) return e.op !== BinaryOperator.ADD && e.op !== BinaryOperator.SUB;
  return isNegative(e) || e instanceof Raw;
}

export class BinaryOp extends Expr {
  public readonly nodeKind: string = 'binary';
  constructor(
    public readonly op: BinaryOperator,
    public readonly left: Expr,
    public readonly right: Expr,
  ) {
    super();
    if (!BINARY_OPERATORS.includes(op)) {
      throw new ExpressionError(`'${String(op)}' is not a binary operator`);
    }
    trackHeight(this, [left, right]);
  }
  /**
   * A child written bare that binds less tightly than this operator, or as tightly as this comparison (a comparison is not
   * associative), is wrapped in parentheses, so the text reads as the tree is built. A tree whose children already bind at
   * least as tightly renders as it always did, apart from the negative base of a power (below). A Raw is opaque text that the
   * checkers read as the tree it parses to, so it is always wrapped: the text that ships groups it the way it was judged,
   * whatever operators the text holds. The base of a power that is negative (a negation, or a number literal written with a
   * leading minus sign) is wrapped too. QuickSight's expression grammar takes a prefix minus on a primary, so the minus binds
   * tighter than `^` and `-2 ^ 2` is `(-2) ^ 2`; the tree is written `((-2) ^ 2)`, so a reader who knows the usual convention,
   * `-(2 ^ 2)`, reads the tree the way the grammar does.
   */
  private operand(child: Expr, isPowerBase = false): string {
    const text = embedded(child);
    if (child instanceof Raw || (isPowerBase && isNegative(child))) return `(${text})`;
    if (!(child instanceof BinaryOp) || !rendersBare(child)) return text;
    const looser = bindingOf(child) < bindingOf(this);
    const sameComparison = this.isComparison && child.isComparison;
    return looser || sameComparison ? `(${text})` : text;
  }
  public render(): string {
    const l = this.operand(this.left, this.op === BinaryOperator.POW);
    const r = this.operand(this.right);
    if (ARITHMETIC.has(this.op)) return `(${l} ${this.op} ${r})`; // its own parentheses, always
    if (COMPARISON.has(this.op)) {
      // A comparison of comparisons closes itself too, so the nesting cannot be read two ways.
      const nested = this.left instanceof BinaryOp && this.left.isComparison;
      const nestedRight = this.right instanceof BinaryOp && this.right.isComparison;
      const text = `${l} ${this.op} ${r}`;
      return nested || nestedRight ? `(${text})` : text;
    }
    if (this.op === BinaryOperator.AND) return `${l} AND ${r}`; // AND bare, OR in its own parentheses
    if (this.op === BinaryOperator.OR) return `(${l} OR ${r})`;
    throw new ExpressionError(`'${String(this.op)}' is not a binary operator`);
  }
  public children(): Expr[] {
    return [this.left, this.right];
  }
  /** LaTeX for the arithmetic operators; a comparison or a logical operator has no LaTeX form here. */
  public override latex(): string | undefined {
    if (!this.isArithmetic) return undefined;
    const l = latexOf(this.left);
    const r = latexOf(this.right);
    if (this.op === BinaryOperator.DIV) return `\\frac{${l}}{${r}}`;
    if (this.op === BinaryOperator.MUL) return `${l} \\times ${r}`;
    // A bare % starts a TeX comment, so the remainder is written as the function it stands for.
    if (this.op === BinaryOperator.MOD) return `\\operatorname{mod}\\left(${l}, ${r}\\right)`;
    if (this.op === BinaryOperator.POW) {
      const base = closesPowerBase(this.left) ? `\\left(${l}\\right)` : l;
      return `${base}^{${r}}`;
    }
    return `\\left(${l} ${this.op} ${r}\\right)`;
  }
  public get isArithmetic(): boolean {
    return ARITHMETIC.has(this.op);
  }
  public get isComparison(): boolean {
    return COMPARISON.has(this.op);
  }
  public get isLogical(): boolean {
    return this.op === BinaryOperator.AND || this.op === BinaryOperator.OR;
  }
}

export class UnaryOp extends Expr {
  public readonly nodeKind: string = 'unary';
  constructor(
    public readonly op: UnaryOperator,
    public readonly x: Expr,
  ) {
    super();
    if (!UNARY_OPERATORS.includes(op)) {
      throw new ExpressionError(`'${String(op)}' is not a unary operator`);
    }
    trackHeight(this, [x]);
  }
  public render(): string {
    // NOT is written closed on both sides, so no operator in the text can attach to it or to its operand.
    if (this.op === UnaryOperator.NOT) return `(NOT (${embedded(this.x)}))`;
    // A negation closes an operand that is written bare (a comparison, AND, another negation), starts with a minus sign, or is a
    // Raw (opaque text the checkers read as a tree of its own).
    const text = embedded(this.x);
    const signed = this.x instanceof Lit && text.startsWith('-');
    return rendersBare(this.x) || signed || this.x instanceof Raw ? `-(${text})` : `-${text}`;
  }
  public children(): Expr[] {
    return [this.x];
  }
}

/** A call to a documented function: built only for a catalog function, and checked for its argument count when it is built. */
export class Call extends Expr {
  public readonly nodeKind: string = 'call';
  /**
   * The catalog's own entry, kept so every read of `spec` copies from the catalog and never from a caller's object. Defined
   * non-enumerable in the constructor, so Object.keys, a spread and JSON.stringify of a Call show only nodeKind and args.
   */
  private readonly entry!: FunctionSpec;
  public readonly args: Expr[];
  constructor(spec: FunctionSpec, args: Expr[]) {
    super();
    // An exact-name read of a Map: only a catalog name resolves, never an Object.prototype member.
    const known: FunctionSpec | undefined = entryOf(spec.name);
    if (known === undefined) {
      throw new UnknownFunctionError(`Function '${spec.name}' is not supported`);
    }
    Object.defineProperty(this, 'entry', { value: known, enumerable: false });
    this.args = Object.freeze([...args]) as Expr[];
    checkArity(known, this.args.length);
    trackHeight(this, this.args);
  }
  /** The catalog's entry for the function, whichever copy of it the caller passed: a new, unfrozen copy on every read. */
  public get spec(): FunctionSpec {
    return copyOf(this.entry);
  }
  /**
   * @internal The catalog's own frozen entry for the function: the same object on every read and for every call of that
   * function, never a copy. Readers inside the package (the type checker, the validator, the simulator) use this, never
   * `spec`; a jsii consumer reads `spec`. Not part of the jsii surface.
   */
  public get _entry(): FunctionSpec {
    return this.entry;
  }
  public render(): string {
    return `${this.entry.name}(${this.args.map((a) => embedded(a)).join(', ')})`;
  }
  public children(): Expr[] {
    return this.args;
  }
  /** The catalog's summary of the function: name, category, result type and documentation page. */
  public override explain(): string | undefined {
    return `${this.entry.name}: ${this.entry.category} function, returns ${this.entry.returns} (${this.entry.doc})`;
  }
  public override latex(): string | undefined {
    return `\\operatorname{${this.entry.name.replace(/_/g, '\\_')}}\\left(${this.args.map(latexOf).join(', ')}\\right)`;
  }
}

// checkArity below knows the two shapes by hand; a catalog that grew a third `pairs` function must not load silently.
if (PAIRS.size !== 2 || !PAIRS.has('ifelse') || !PAIRS.has('switch')) {
  throw new Error(
    "The catalog's pairs functions are not exactly ifelse and switch: checkArity counts those two by hand; a data-driven pairs rule has to be built first",
  );
}

/**
 * The one spelling of the arity message: the validator's CFQ-EXPR-010 reuses it verbatim, so the nodes test, the rule table and
 * the messages test match one string. ifelse and switch take repeated pairs (the catalog's `shape: pairs`) and are counted here.
 */
function checkArity(spec: FunctionSpec, n: number): void {
  if (PAIRS.has(spec.name) && spec.name === 'ifelse') {
    if (n < 3 || n % 2 === 0) {
      throw new ExpressionError(
        `Function '${spec.name}' expects an odd number of arguments, at least 3, but got ${n}`,
      );
    }
    return;
  }
  if (PAIRS.has(spec.name) && spec.name === 'switch') {
    if (n < 4 || n % 2 === 1) {
      throw new ExpressionError(
        `Function '${spec.name}' expects an even number of arguments, at least 4, but got ${n}`,
      );
    }
    return;
  }
  const [min, max] = arity(spec);
  if (n < min || n > max) {
    const expected =
      max === Infinity ? `at least ${min}` : min === max ? `exactly ${min}` : `${min}-${max}`;
    throw new ExpressionError(
      `Function '${spec.name}' expects ${expected} argument(s) but got ${n}`,
    );
  }
}

/** A function name as the parser reads one: a letter or an underscore, then word characters. */
const FUNCTION_NAME = /^[A-Za-z_]\w*$/;

/**
 * A parsed call the catalog cannot build: a name the catalog lacks, or a catalog function given an argument count its spec does not
 * admit, whose one arity message (the Call constructor's) is `arityError`. Both shapes are rule CFQ-EXPR-010, an ERROR, so synth
 * refuses the tree while the rest of it is still read. The parser builds it, Fn never does; the third constructor parameter is
 * public, so the parser, in another module, and a jsii consumer set it without a cast. It is not an unverified expression: that is
 * Raw's treatment alone.
 */
export class UnknownCall extends Expr {
  public readonly nodeKind: string = 'unknowncall';
  public readonly name: string;
  public readonly args: Expr[];
  public readonly arityError?: string;
  constructor(name: string, args: Expr[], arityError?: string) {
    super();
    if (!FUNCTION_NAME.test(name)) {
      throw new ExpressionError(`A function name must be an identifier, got '${name}'`);
    }
    this.name = name;
    this.args = Object.freeze([...args]) as Expr[];
    this.arityError = arityError;
    trackHeight(this, this.args);
  }
  public render(): string {
    return `${this.name}(${this.args.map((a) => embedded(a)).join(', ')})`;
  }
  public children(): Expr[] {
    return this.args;
  }
}

/** [{a}, {b}] or [{a} ASC, {b} DESC]: the bracketed list of partitions or sort keys. */
export class FieldList extends Expr {
  public readonly nodeKind: string = 'fieldlist';
  public readonly items: Expr[];
  constructor(items: Expr[]) {
    super();
    this.items = Object.freeze([...items]) as Expr[];
    trackHeight(this, this.items);
  }
  public render(): string {
    return `[${this.items.map((i) => embedded(i)).join(', ')}]`;
  }
  public children(): Expr[] {
    return this.items;
  }
}

export class SortKey extends Expr {
  public readonly nodeKind: string = 'sortkey';
  constructor(
    public readonly expr: Expr,
    public readonly direction: SortDirection,
  ) {
    super();
    if (!SORT_DIRECTIONS.includes(direction)) {
      throw new ExpressionError(`'${String(direction)}' is not a sort direction`);
    }
    trackHeight(this, [expr]);
  }
  public render(): string {
    return `${embedded(this.expr)} ${this.direction}`;
  }
  public children(): Expr[] {
    return [this.expr];
  }
}

/** A bare word the service reads as a keyword: PRE_AGG, MONTH, CASE_INSENSITIVE. */
export class Keyword extends Expr {
  public readonly nodeKind: string = 'keyword';
  constructor(public readonly word: string) {
    super();
    if (!/^[A-Z][A-Z0-9_]*$/.test(word)) {
      throw new ExpressionError(`A keyword must be an upper-case identifier, got '${word}'`);
    }
  }
  public render(): string {
    return this.word;
  }
  public children(): Expr[] {
    return [];
  }
}

/**
 * The escape hatch. Rendered on its own it is its text, byte for byte. Written inside a parent (an operand, an argument, a list
 * item or a sort key), text that ends inside a line comment gets one line feed after it: a line comment runs to the end of its
 * line, so without the line feed it would swallow whatever the parent writes next (a closing parenthesis, an operator, the next
 * argument). The validator reports it as unverified (warning) and parses it for the rest.
 */
export class Raw extends Expr {
  public readonly nodeKind: string = 'raw';
  constructor(public readonly text: string) {
    super();
  }
  public render(): string {
    return this.text;
  }
  public children(): Expr[] {
    return [];
  }
}
