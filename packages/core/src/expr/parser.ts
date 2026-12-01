// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError, ParseError, UnknownFunctionError } from '../errors';
import { FunctionCatalog } from './catalog';
import {
  BinaryOperator,
  ComparisonMode,
  DatePart,
  Level,
  Period,
  SortDirection,
  UnaryOperator,
} from './enums';
import {
  BinaryOp,
  Call,
  Field,
  FieldList,
  Keyword,
  Lit,
  LitList,
  Param,
  SortKey,
  UnaryOp,
  UnknownCall,
} from './nodes';
import type { Expr } from './nodes';
import {
  ESCAPED_BRACE_HINT,
  LITERAL_PLACEHOLDER,
  REFERENCE_PLACEHOLDER,
  TOKEN,
  blankComments,
  emptyReferenceMessage,
  escapeName,
  maskReferencesAndLiterals,
  referenceName,
  strayBraces,
  tokenMatches,
  unterminatedComment,
} from './tokens';

// The comment scan lives in tokens.ts, where every reader of expression text shares it; this module still exports it by path.
export { blankComments };

/** One syntax error as a struct: ParseResult carries no error class, so it crosses the jsii boundary. */
export interface ParseDiagnostic {
  readonly message: string;
  readonly position: number;
}

/** The parser's result: the tree when the text parsed, and every syntax error when it did not. A named struct: jsii has no inline object type. */
export interface ParseResult {
  readonly expr?: Expr;
  readonly errors: ParseDiagnostic[];
}

const MAX_LENGTH = 250_000;
/**
 * The deepest nesting the parser reads: a parenthesis, a call, a list, NOT and a minus sign (unless it folds into the number
 * after it) each add a level. A parenthesis, a call or a list costs about twenty stack frames in the descent, NOT or a minus sign
 * about five, whichever operand it sits in. An operator chain is a loop and adds none.
 */
export const MAX_DEPTH = 256;
/**
 * The tallest tree the parser builds, whatever made it tall: a chain of operators, nesting, or the two together (a parenthesized
 * chain is the first operand of an outer chain, so their heights add). Render, `toString` and the validator walk a tree
 * recursively, and a left-deep chain of 2,000 operators already overflows the validator's walk on a default stack, so the limit
 * is the height the walks are measured to survive, well above any hand-written condition (a 257-term OR is 257 levels).
 */
const MAX_HEIGHT = 1_000;
/** The one wording of the height refusal: the node constructors (nodes.ts, MAX_TREE_HEIGHT) throw the same text. */
const TALL_MESSAGE = `Expression tree is taller than ${MAX_HEIGHT.toLocaleString('en-US')} levels`;

const diagnostic = (e: ParseError): ParseDiagnostic => ({
  message: e.message,
  position: e.position,
});

/** An empty reference, `{}` or `${}`. */
const EMPTY_REFERENCE = /\$?\{\}/g;

/** For each index of maskReferencesAndLiterals(text), the index in text that character came from (a masked token maps to its first character). */
function rawIndexMap(text: string): number[] {
  const map: number[] = [];
  let last = 0;
  for (const t of tokenMatches(text)) {
    for (let i = last; i < t.index; i++) map.push(i);
    map.push(t.index);
    last = t.index + t.text.length;
  }
  for (let i = last; i <= text.length; i++) map.push(i);
  return map;
}

type At = (maskedIndex: number) => number;
const KEYWORD_OPERATORS: ReadonlySet<string> = new Set(['and', 'or', 'not']);
const WORDS_AFTER_A_LITERAL: ReadonlySet<string> = new Set(['and', 'or']);
const WORDS_BEFORE_A_LITERAL: ReadonlySet<string> = new Set(['and', 'or', 'not']);
const PREVIOUS_WORD_SPAN = 4; // the longest keyword plus one, so "brand" is not read as "and"
/** The two comparison levels of the service grammar; equality binds looser than relational. */
const EQUALITY: ReadonlySet<string> = new Set(['=', '<>']);
const RELATIONAL: ReadonlySet<string> = new Set(['<', '<=', '>', '>=']);
/**
 * The bare words the service reads as keywords, taken from the enums that hold them (a level, a period, a date part, a
 * comparison mode, a sort direction). Case matters: `WEEK` is a keyword and `week` is a field. Every other bare word is a
 * field, whatever its capitalization, so an upper-case column such as `SALES` stays a field. The words NULL, true and false
 * are literals, read before this set is asked.
 */
const KEYWORD_WORDS: ReadonlySet<string> = new Set<string>([
  ...Object.values(Level),
  ...Object.values(Period),
  ...Object.values(DatePart),
  ...Object.values(ComparisonMode),
  ...Object.values(SortDirection),
]);

/** For each "(" index: the index of its ")" (or -1) and the commas at its own level. One pass. */
function parenthesisGroups(text: string): Map<number, [number, number]> {
  const open: number[] = [];
  const groups = new Map<number, [number, number]>();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') {
      open.push(i);
      groups.set(i, [-1, 0]);
    } else if (ch === ')') {
      const o = open.pop();
      if (o !== undefined) groups.get(o)![0] = i;
    } else if (ch === ',' && open.length) {
      groups.get(open[open.length - 1])![1]++;
    }
  }
  return groups;
}

function keywordOperatorErrors(masked: string, at: At): ParseError[] {
  // ASCII-only fold: toLowerCase would change the length of a text holding U+0130 and shift every index below.
  const code = masked.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const errors: ParseError[] = [];
  const operandEnds = ')]' + REFERENCE_PLACEHOLDER + LITERAL_PLACEHOLDER;
  const groups = parenthesisGroups(code);
  for (const m of code.matchAll(/\b(and|or|not)\s*\(/g)) {
    const word = m[1];
    const keyword = word.toUpperCase();
    let end = m.index;
    while (end && /\s/.test(code[end - 1])) end--;
    const last = end ? code[end - 1] : '';
    let hasLeft = last !== '' && (operandEnds.includes(last) || /\w/.test(last));
    const prev = /\w+$/.exec(code.slice(Math.max(0, end - PREVIOUS_WORD_SPAN), end));
    if (prev && KEYWORD_OPERATORS.has(prev[0])) hasLeft = false;
    const topLevelComma = groups.get(m.index + m[0].length - 1)![1] > 0;
    let problem: string | undefined;
    if (topLevelComma) {
      problem = `${keyword} is an operator, so write ${word === 'not' ? 'NOT x' : `x ${keyword} y`}`;
    } else if (word === 'not' && hasLeft) {
      problem = 'NOT takes no operand on its left; write x AND NOT y';
    } else if (word !== 'not' && !hasLeft) {
      problem = `${keyword} needs an operand on its left, as in x ${keyword} y`;
    }
    if (problem) {
      errors.push(new ParseError(`Function '${word}' is not supported: ${problem}`, at(m.index)));
    }
  }
  return errors;
}

/**
 * Whether the last `q` of the masked text stands after an odd run of backslashes, past the `q` that opens the literal that never
 * closed: the backslash escaped that quote, so the literal did not close. For `'a\'` and `'C:\temp\'` it is the quote the writer
 * meant to close the literal with. A text such as `'it\'s` gets the same answer although its writer more likely meant an
 * apostrophe and left the closing quote out; the message says what the backslash did, which is true of both.
 */
function lastQuoteEscaped(masked: string, q: string): boolean {
  const last = masked.lastIndexOf(q);
  if (last <= masked.indexOf(q)) return false;
  let run = 0;
  while (masked[last - 1 - run] === '\\') run += 1;
  return run % 2 === 1;
}

function literalPairingErrors(masked: string, at: At): ParseError[] {
  const errors: ParseError[] = [];
  const quotes = ["'", '"']
    .filter((q) => masked.includes(q))
    .sort((a, b) => masked.indexOf(a) - masked.indexOf(b));
  for (const q of quotes) {
    // Told apart because the writer of `'a\'` meant the text `a\` and needs to hear that the backslash took the closing quote;
    // the advice to write a quote as `\'` is what kept the literal open.
    const reason = lastQuoteEscaped(masked, q)
      ? `a backslash before ${q} escapes it; write ${q}a\\\\${q} for a literal ending in a backslash`
      : `a ${q} has no partner; close the literal, or write a ${q} inside it as \\${q}`;
    errors.push(new ParseError(`Unterminated string literal: ${reason}`, at(masked.indexOf(q))));
  }
  const L = LITERAL_PLACEHOLDER;
  const R = REFERENCE_PLACEHOLDER;
  const operand = `(\\b\\w+|[${R}${L}])`;
  const sides: [RegExp, ReadonlySet<string>, boolean][] = [
    [new RegExp(`${L}\\s*${operand}`, 'g'), WORDS_AFTER_A_LITERAL, true],
    [new RegExp(`${operand}\\s*${L}`, 'g'), WORDS_BEFORE_A_LITERAL, false],
  ];
  for (const [pattern, allowed, after] of sides) {
    for (const m of masked.matchAll(pattern)) {
      const neighbor = m[1];
      if (allowed.has(neighbor.toLowerCase())) continue;
      if (
        after &&
        neighbor.toLowerCase() === 'not' &&
        /^\s*\(/.test(masked.slice(m.index + m[0].length))
      ) {
        continue;
      }
      const described =
        neighbor === L
          ? 'another string literal'
          : neighbor === R
            ? 'a reference'
            : `'${neighbor}'`;
      errors.push(
        new ParseError(
          `String literal next to ${described}: a missing operator or comma, or an unescaped quote`,
          at(m.index),
        ),
      );
      return errors;
    }
  }
  return errors;
}

/** The syntax checks over the masked text, in order; each error carries a position in the caller's text. */
function syntaxErrors(text: string): ParseError[] {
  const errors: ParseError[] = [];
  const masked = maskReferencesAndLiterals(text);
  const map = rawIndexMap(text);
  const at: At = (i) => map[Math.max(0, i)] ?? 0;
  if ((masked.match(/\(/g) ?? []).length !== (masked.match(/\)/g) ?? []).length) {
    errors.push(new ParseError('Unbalanced parentheses', at(masked.search(/[()]/))));
  }
  const { empty, leftover } = strayBraces(masked);
  // Each distinct empty reference is blamed where its first occurrence stands; indexOf would find the "{}" inside an earlier "${}".
  const firstAt = new Map<string, number>();
  for (const m of masked.matchAll(EMPTY_REFERENCE)) {
    if (!firstAt.has(m[0])) firstAt.set(m[0], m.index);
  }
  for (const t of empty) {
    errors.push(new ParseError(emptyReferenceMessage(t), at(firstAt.get(t) ?? 0)));
  }
  // A brace error blames the first brace outside every empty reference; blanking those to spaces keeps every index.
  const stray = masked.replace(EMPTY_REFERENCE, (e: string) => ' '.repeat(e.length)).search(/[{}]/);
  if (leftover === 'unbalanced') errors.push(new ParseError('Unbalanced braces', at(stray)));
  else if (leftover === 'misplaced') {
    errors.push(new ParseError('Brace outside any reference or literal', at(stray)));
  } else if (leftover === 'escaped') {
    errors.push(
      new ParseError(`Brace outside any reference or literal: ${ESCAPED_BRACE_HINT}`, at(stray)),
    );
  }
  errors.push(...literalPairingErrors(masked, at));
  errors.push(...keywordOperatorErrors(masked, at));
  return errors;
}

// ---- The descent over the caller's text, run only when syntaxErrors found nothing ----
type TokKind =
  | 'col'
  | 'param'
  | 'str'
  | 'num'
  | 'bool'
  | 'null'
  | 'fn'
  | 'ident'
  | 'lp'
  | 'rp'
  | 'lb'
  | 'rb'
  | 'comma'
  | 'op'
  | 'eof';

interface Tok {
  readonly t: TokKind;
  readonly v: string;
  readonly pos: number;
}

/** A token as a message names it. */
function tokenText(tok: Tok): string {
  switch (tok.t) {
    case 'col':
      return `field reference {${escapeName(tok.v)}}`;
    case 'param':
      return `parameter reference \${${escapeName(tok.v)}}`;
    case 'str':
      return 'string literal';
    case 'num':
      return `number ${tok.v}`;
    case 'fn':
      return `function ${tok.v}`;
    case 'eof':
      return 'end of expression';
    case 'op':
      return `'${KEYWORD_OPERATORS.has(tok.v) ? tok.v.toUpperCase() : tok.v}'`;
    default:
      return `'${tok.v}'`; // a bracket, a comma, a bare word, true, false or null as written
  }
}

const SINGLE: Readonly<Record<string, TokKind>> = {
  '(': 'lp',
  ')': 'rp',
  '[': 'lb',
  ']': 'rb',
  ',': 'comma',
};

/** The four characters that separate tokens. Any other whitespace-like character, a no-break space included, starts no token. */
function isSpace(c: string | undefined): boolean {
  return c === ' ' || c === '\t' || c === '\r' || c === '\n';
}

/**
 * The refusal of a character that starts no token. A printable ASCII character is quoted. Every other character is named by its
 * code point, because what a reader sees is not enough to tell it: a letter that looks like an ASCII one, a combining mark that
 * would print fused to the quote, a filler or blank symbol that prints as nothing. A space, a separator or a control or format
 * character is named by the code point alone, since written out it would read as a space or as nothing, or could act on the
 * terminal that shows the message. A character Unicode counts as white space looks like a token separator on screen, so its
 * message also says what separates tokens.
 */
function unexpectedCharacter(src: string, i: number): ParseError {
  const code = src.codePointAt(i) ?? 0;
  const ch = String.fromCodePoint(code);
  if (code >= 0x21 && code <= 0x7e) {
    return new ParseError(`Unexpected character '${ch}' at position ${i}`, i);
  }
  const named = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
  const shown = /^[\p{Z}\p{C}]$/u.test(ch) ? named : `'${ch}' (${named})`;
  const hint = /^\p{White_Space}$/u.test(ch)
    ? ': only a space, tab, carriage return or line feed separates tokens'
    : '';
  return new ParseError(`Unexpected character ${shown} at position ${i}${hint}`, i);
}

/**
 * A number as the tokenizer reads it, at the index its sticky flag is set to: digits with at most one dot, or a dot and digits.
 * A form that starts with a digit may carry an exponent (`e` or `E`, an optional minus sign, digits: there is no plus sign), and
 * either form may end in the suffix letter `d` or `u`, in either case, when no word character follows it, so `5desc` is the
 * number 5 and the word `desc`. `.5e3` is `.5` and the word `e3`; `1e+5` is `1`, the word `e` and `+5`.
 */
const NUMBER = /(?:\d+\.?\d*(?:[eE]-?\d+)?|\.\d+)(?:[dDuU](?!\w))?/y;

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const n = src.length;
  const token = new RegExp(TOKEN.source, 'y');
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (isSpace(c)) {
      i++;
      continue;
    }
    // A reference starts with a brace, or with a dollar sign before a brace, a letter or an underscore; any other dollar sign
    // starts no token and is refused at the bottom of the loop.
    const startsReference =
      c === '{' || (c === '$' && (src[i + 1] === '{' || /[A-Za-z_]/.test(src[i + 1] ?? '')));
    if (startsReference || c === "'" || c === '"') {
      // The span is whatever TOKEN matches at this index, the pattern the masking pass used, so both passes agree by construction.
      token.lastIndex = i;
      const m = token.exec(src);
      if (m === null) {
        // syntaxErrors refuses an unclosed brace or an unpaired quote before this runs; the throw keeps the loop finite if a caller skips it.
        if (c === "'" || c === '"') {
          throw new ParseError(
            `Unterminated string literal: a ${c} has no partner; close the literal, or write a ${c} inside it as \\${c}`,
            i,
          );
        }
        throw new ParseError('Unbalanced braces', i);
      }
      const reference = m[1];
      const literal = m[2];
      if (reference !== undefined) {
        const isParam = reference.startsWith('$');
        out.push({ t: isParam ? 'param' : 'col', v: referenceName(reference), pos: i });
      } else if (literal !== undefined) {
        // Two escapes are read inside a literal: a backslash before a backslash is one backslash, and a backslash before the
        // literal's own quote is that quote. Every other backslash, and a quote of the other kind, is an ordinary character.
        const own = literal.startsWith("'") ? /\\(['\\])/g : /\\(["\\])/g;
        out.push({ t: 'str', v: literal.slice(1, -1).replace(own, '$1'), pos: i });
      }
      i += m[0].length;
      continue;
    }
    if (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1] ?? ''))) {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(src);
      if (m === null) throw unexpectedCharacter(src, i); // not reached: a digit, or a dot and a digit, starts a number
      out.push({ t: 'num', v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    if (c in SINGLE) {
      out.push({ t: SINGLE[c], v: c, pos: i });
      i++;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '<>' || two === '<=' || two === '>=') {
      out.push({ t: 'op', v: two, pos: i });
      i += 2;
      continue;
    }
    if ('+-*/%^=<>'.includes(c)) {
      out.push({ t: 'op', v: c, pos: i });
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /\w/.test(src[j])) j++;
      const word = src.slice(i, j);
      const lower = word.toLowerCase();
      if (lower === 'true' || lower === 'false') out.push({ t: 'bool', v: word, pos: i });
      else if (lower === 'null') out.push({ t: 'null', v: word, pos: i });
      else if (KEYWORD_OPERATORS.has(lower)) out.push({ t: 'op', v: lower, pos: i });
      else {
        let k = j;
        while (k < n && isSpace(src[k])) k++; // a function name and its parenthesis may stand apart by the separators
        out.push({ t: src[k] === '(' ? 'fn' : 'ident', v: word, pos: i });
      }
      i = j;
      continue;
    }
    throw unexpectedCharacter(src, i);
  }
  out.push({ t: 'eof', v: '', pos: n });
  return out;
}

class Parser {
  private pos = 0;
  private depth = 0;
  private readonly heights = new WeakMap<Expr, number>();
  private readonly toks: Tok[];

  constructor(toks: Tok[]) {
    this.toks = toks;
  }

  private peek(): Tok {
    return this.toks[this.pos];
  }

  private next(): Tok {
    const t = this.toks[this.pos];
    if (t.t !== 'eof') this.pos++;
    return t;
  }

  private isOp(v: string): boolean {
    const t = this.peek();
    return t.t === 'op' && t.v === v;
  }

  private expect(kind: 'lp' | 'rp' | 'rb'): Tok {
    const tok = this.next();
    const want = kind === 'lp' ? '(' : kind === 'rp' ? ')' : ']';
    if (tok.t !== kind) {
      throw new ParseError(
        `Expected '${want}' at position ${tok.pos}, got ${tokenText(tok)}`,
        tok.pos,
      );
    }
    return tok;
  }

  private unexpected(tok: Tok): ParseError {
    return new ParseError(`Unexpected ${tokenText(tok)} at position ${tok.pos}`, tok.pos);
  }

  /** One more level, refused past MAX_DEPTH so a deep text is a diagnostic and never a stack overflow. */
  private deepen(pos: number): void {
    if (this.depth >= MAX_DEPTH) {
      throw new ParseError(`Expression nests deeper than ${MAX_DEPTH} levels`, pos);
    }
    this.depth++;
  }

  /** One nested rule, one level deeper while it runs. */
  private nested<T>(pos: number, rule: () => T): T {
    this.deepen(pos);
    try {
      return rule();
    } finally {
      this.depth--;
    }
  }

  /** The height of a node this parser built: a leaf is one level. */
  private heightOf(e: Expr): number {
    return this.heights.get(e) ?? 1;
  }

  /**
   * Records the height of a node as it is built (one more than its tallest child) and refuses one taller than MAX_HEIGHT, at
   * `pos`, so a tree that render or a walk would overflow on is a diagnostic. O(children) per node, no recursion.
   */
  private built<T extends Expr>(build: () => T, pos: number): T {
    let node: T;
    try {
      node = build();
    } catch (e) {
      // The node constructors refuse a tree past the same bound by name; the parser keeps its positional refusal.
      // A ParseError from an operand parsed inside the thunk already blames its own position, so it passes through unchanged.
      if (
        ExpressionError.isExpressionError(e) &&
        !ParseError.isParseError(e) &&
        (e as Error).message === TALL_MESSAGE
      ) {
        throw new ParseError(TALL_MESSAGE, pos);
      }
      throw e;
    }
    let height = 1;
    for (const child of node.children()) height = Math.max(height, 1 + this.heightOf(child));
    if (height > MAX_HEIGHT) throw new ParseError(TALL_MESSAGE, pos);
    this.heights.set(node, height);
    return node;
  }

  /**
   * A left-associative chain of binary operators. It is a loop, so it adds no parser recursion; each operator adds a level to the
   * tree it builds (the left operand becomes the left child of the next node), and `built` counts that against MAX_HEIGHT. The
   * right operand is read before `built`, so a nested text does not pay the frames of `built` and its thunk for it.
   */
  private chain(operand: () => Expr, operators: readonly string[]): Expr {
    let l = operand();
    while (operators.some((o) => this.isOp(o))) {
      const op = this.next();
      const kind =
        op.v === 'or'
          ? BinaryOperator.OR
          : op.v === 'and'
            ? BinaryOperator.AND
            : (op.v as BinaryOperator);
      const left = l;
      const right = operand();
      l = this.built(() => new BinaryOp(kind, left, right), op.pos);
    }
    return l;
  }

  /** A leaf node; a node constructor's refusal (a literal with no documented spelling, say) becomes a ParseError at the leaf's token. */
  private leaf(pos: number, build: () => Expr): Expr {
    try {
      return build();
    } catch (e) {
      if (ExpressionError.isExpressionError(e)) throw new ParseError((e as Error).message, pos);
      throw e;
    }
  }

  public parse(): Expr {
    const e = this.or();
    if (this.peek().t !== 'eof') throw this.unexpected(this.peek());
    return e;
  }

  private or(): Expr {
    return this.chain(() => this.and(), ['or']);
  }

  private and(): Expr {
    return this.chain(() => this.equality(), ['and']);
  }

  /** The next token, consumed, when it is an operator of `operators`. */
  private take(operators: ReadonlySet<string>): Tok | undefined {
    const t = this.peek();
    return t.t === 'op' && operators.has(t.v) ? this.next() : undefined;
  }

  /**
   * `=` and `<>`, which bind looser than the relational operators: `a < b = c` is `(a < b) = c`. A comparison level takes one
   * operator: a second operator of the same level is left unread, so no rule consumes it and `a = b = c` is no expression.
   * Each comparison level reads both operands in its own frame, which keeps the frames a nested text pays per level down.
   */
  private equality(): Expr {
    const l = this.relational();
    const op = this.take(EQUALITY);
    if (op === undefined) return l;
    const r = this.relational();
    return this.built(() => new BinaryOp(op.v as BinaryOperator, l, r), op.pos);
  }

  private relational(): Expr {
    const l = this.additive();
    const op = this.take(RELATIONAL);
    if (op === undefined) return l;
    const r = this.additive();
    return this.built(() => new BinaryOp(op.v as BinaryOperator, l, r), op.pos);
  }

  private additive(): Expr {
    return this.chain(() => this.multiplicative(), ['+', '-']);
  }

  private multiplicative(): Expr {
    return this.chain(() => this.power(), ['*', '/', '%']);
  }

  /**
   * `^` is left-associative and binds tighter than every other binary operator, but looser than a prefix. It is a loop of its
   * own rather than a chain(), which would put two more frames on the stack for every level of a nested text.
   */
  private power(): Expr {
    let l = this.prefixed();
    while (this.isOp('^')) {
      const op = this.next();
      const left = l;
      const right = this.prefixed();
      l = this.built(() => new BinaryOp(BinaryOperator.POW, left, right), op.pos);
    }
    return l;
  }

  /**
   * NOT and a minus sign are prefixes on a primary, so `NOT a = b` is `(NOT a) = b` and `-2 ^ 2` is `(-2) ^ 2`. A plus sign is
   * no prefix: it reaches primary(), which refuses it.
   */
  private prefixed(): Expr {
    if (this.isOp('not')) {
      const tok = this.next();
      return this.nested(tok.pos, () =>
        this.built(() => new UnaryOp(UnaryOperator.NOT, this.prefixed()), tok.pos),
      );
    }
    if (this.isOp('-')) {
      const minus = this.next();
      // A leading minus folds onto the number right after it, so -1 is the literal -1 and reaches the percentile range rule
      // (CFQ-EXPR-012) as a Lit; -{x}, -(...), --3, -0 and -0e5 keep their UnaryOp.
      const t = this.peek();
      if (t.t === 'num' && Lit._numberValue(t.v) !== 0) {
        this.next();
        return this.leaf(minus.pos, () => Lit._fromNumberText(`-${t.v}`));
      }
      return this.nested(minus.pos, () =>
        this.built(() => new UnaryOp(UnaryOperator.NEG, this.prefixed()), minus.pos),
      );
    }
    return this.primary();
  }

  private primary(): Expr {
    const t = this.next();
    switch (t.t) {
      case 'col':
        return this.leaf(t.pos, () => new Field(t.v));
      case 'param':
        return this.leaf(t.pos, () => new Param(t.v));
      case 'str':
        return this.leaf(t.pos, () => Lit.strValue(t.v));
      case 'num':
        return this.leaf(t.pos, () => Lit._fromNumberText(t.v));
      case 'bool':
        return Lit.boolValue(t.v.toLowerCase() === 'true');
      case 'null':
        return Lit.nullValue();
      case 'ident':
        return this.leaf(t.pos, () => (KEYWORD_WORDS.has(t.v) ? new Keyword(t.v) : new Field(t.v)));
      case 'fn':
        return this.nested(t.pos, () => this.call(t.v, t.pos));
      case 'lp':
        return this.nested(t.pos, () => {
          const inner = this.or();
          this.expect('rp');
          return inner;
        });
      case 'lb':
        return this.nested(t.pos, () => this.list(t.pos));
      default:
        if (t.t === 'op' && t.v === '+') {
          // A plus sign is no prefix, and nothing else in the text says what it was meant to do.
          throw new ParseError(
            `${this.unexpected(t).message}: a unary plus is not supported; write the operand alone`,
            t.pos,
          );
        }
        throw this.unexpected(t);
    }
  }

  private call(name: string, pos: number): Expr {
    this.expect('lp');
    const args: Expr[] = [];
    if (this.peek().t !== 'rp') {
      args.push(this.or());
      while (this.peek().t === 'comma') {
        this.next();
        args.push(this.or());
      }
    }
    this.expect('rp');
    let node: Expr;
    try {
      node = new Call(FunctionCatalog.spec(name), args);
    } catch (e) {
      // The height refusal is positional, never an UnknownCall.
      if (ExpressionError.isExpressionError(e) && (e as Error).message === TALL_MESSAGE) {
        throw new ParseError(TALL_MESSAGE, pos);
      }
      // A name the catalog lacks: an UnknownCall with no arity text.
      if (UnknownFunctionError.isUnknownFunctionError(e)) {
        return this.built(() => new UnknownCall(name, args), pos);
      }
      // A catalog function given an argument count its spec does not admit: the Call constructor's one arity message rides on the
      // UnknownCall, so the rest of the tree still parses and the validator reports CFQ-EXPR-010, never a syntax error.
      else if (ExpressionError.isExpressionError(e)) {
        return this.built(() => new UnknownCall(name, args, (e as Error).message), pos);
      } else throw e;
    }
    // Outside the try: the height refusal is a ParseError, an ExpressionError the catch above would turn into an UnknownCall.
    return this.built(() => node, pos);
  }

  private list(pos: number): Expr {
    const items: Expr[] = [];
    if (this.peek().t !== 'rb') {
      items.push(this.item());
      while (this.peek().t === 'comma') {
        this.next();
        items.push(this.item());
      }
    }
    this.expect('rb');
    // A non-empty list of literals alone is the literal list in() and notIn() take; a partition or sort list never holds only
    // literals, so it stays a FieldList. Both render the same text, so the node kind is the only thing this decides.
    if (items.length > 0 && items.every((i): i is Lit => i instanceof Lit)) {
      return this.built(() => new LitList(items), pos);
    }
    return this.built(() => new FieldList(items), pos);
  }

  /** One list item: an expression, and a SortKey when ASC or DESC follows it. */
  private item(): Expr {
    const e = this.or();
    const t = this.peek();
    if (t.t === 'ident' && (t.v.toUpperCase() === 'ASC' || t.v.toUpperCase() === 'DESC')) {
      this.next();
      return this.built(() => new SortKey(e, t.v.toUpperCase() as SortDirection), t.pos);
    }
    return e;
  }
}

/** The parser's entry points, as statics: core exports no module-level function. */
export class Expressions {
  /** Every syntax error, in the order the checks run, then the tree when one could be built. */
  public static parseWithDiagnostics(text: string): ParseResult {
    // First of all, before any pass over the text or any array sized by it: a text over the limit is this one diagnostic.
    if (text.length > MAX_LENGTH) {
      const tooLong = new ParseError('Expression exceeds 250,000 character limit', MAX_LENGTH);
      return { errors: [diagnostic(tooLong)] };
    }
    // A block comment that is never closed is the one diagnostic: the text after its opener is not code, and no other check can
    // say what the text means.
    const open = unterminatedComment(text);
    if (open >= 0) {
      const unclosed = new ParseError(
        'Unterminated comment: a /* has no closing */; close the comment, or remove the /*',
        open,
      );
      return { errors: [diagnostic(unclosed)] };
    }
    const stripped = blankComments(text);
    const errors = syntaxErrors(stripped);
    if (errors.length > 0) return { errors: errors.map(diagnostic) };
    try {
      return { expr: new Parser(tokenize(stripped)).parse(), errors: [] };
    } catch (e) {
      if (ParseError.isParseError(e)) return { errors: [diagnostic(e as ParseError)] };
      // A node constructor's refusal the descent did not place: blamed on the whole text.
      if (ExpressionError.isExpressionError(e)) {
        return { errors: [{ message: (e as Error).message, position: 0 }] };
      }
      throw e;
    }
  }

  /** The tree, or a ParseError (TypeScript-only, from @cfq/core/errors) built from the first diagnostic. */
  public static parse(text: string): Expr {
    const r = Expressions.parseWithDiagnostics(text);
    if (r.expr === undefined) {
      const first = r.errors[0];
      throw new ParseError(first.message, first.position);
    }
    return r.expr;
  }

  private constructor() {}
}
