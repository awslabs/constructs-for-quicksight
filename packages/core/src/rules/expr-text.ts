// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The references and string literals of an expression, found in one left-to-right pass (a brace
 * inside a literal and a quote inside a reference are text), and the aggregate-call detection every
 * expression-reading rule shares. The pass itself is the package's one tokenizer, `tokenMatches` and
 * `maskReferencesAndLiterals` in `../expr/tokens`; this file adds the rule-side readers on top of it.
 */
import {
  blankComments,
  maskReferencesAndLiterals,
  referenceName,
  textParameterNames,
  tokenMatches,
} from '../expr/tokens';

export { maskReferencesAndLiterals };

interface Token {
  kind: 'reference' | 'literal';
  text: string;
  start: number;
  end: number;
}

/** The references and literals outside every comment, each with its index in `expression` (the blanked text keeps every index). */
function tokens(expression: string): Token[] {
  return tokenMatches(blankComments(expression)).map((t) => ({
    kind: t.reference ? 'reference' : 'literal',
    text: t.text,
    start: t.index,
    end: t.index + t.text.length,
  }));
}

/** The {name} references of an expression, each name with its escapes read. */
export function columnReferences(expression: string): string[] {
  return tokens(expression)
    .filter((t) => t.kind === 'reference' && t.text[0] === '{')
    .map((t) => referenceName(t.text));
}

/** The ${name}, $name and $aws:name references of an expression, each name with its escapes read. */
export function parameterReferences(expression: string): string[] {
  return tokens(expression)
    .filter((t) => t.kind === 'reference' && t.text[0] === '$')
    .map((t) => referenceName(t.text));
}

/**
 * The ${name} references of a text that is not an expression (a title, a URL, an action's text), each name with its escapes read.
 * Only the braced form reads a parameter there: a bare `$word` is ordinary text ("Sales ($K)", a `$filter` query), and a `//`
 * is text too (a URL), so nothing is left out as a comment. A brace or a quote is text as well, so a `${name}` is read wherever
 * it stands: `{"region": ${p}}` and `div { width: ${w}px }` read p and w.
 */
export function textParameterReferences(text: string): string[] {
  return textParameterNames(text);
}

/**
 * The parameter names a piece of dynamic text reads through the `<<$name>>` form QuickSight uses in titles, descriptions
 * and action text. This is the one place that form is recognized, so the rules that read parameters agree on it. The
 * expression tokenizer is not involved: the form is plain text, not part of an expression. Only the alphabet a parameter
 * name may use (CFQ-PARAMS-002) counts, so a built-in variable such as `<<$aws:subtotalDimension>>` is not a parameter read.
 */
export function dynamicTextParameterReferences(text: string): string[] {
  return [...text.matchAll(/<<\$([a-zA-Z0-9]+)>>/g)].map((m) => m[1]);
}

/** Public functions-by-category aggregate list plus each conditional *If form. */
export const AGGREGATE_FUNCTION_NAMES: readonly string[] = [
  'avg',
  'avgIf',
  'count',
  'countIf',
  'distinct_count',
  'distinct_countIf',
  'distinctCount',
  'distinctCountIf',
  'max',
  'maxIf',
  'median',
  'medianIf',
  'min',
  'minIf',
  'percentile',
  'percentileCont',
  'percentileDisc',
  'stdev',
  'stdevIf',
  'stdevp',
  'stdevpIf',
  'sum',
  'sumIf',
  'var',
  'varIf',
  'varp',
  'varpIf',
];
const ALTERNATION =
  [...AGGREGATE_FUNCTION_NAMES].sort((a, b) => b.length - a.length).join('|') +
  '|periodToDate\\w+|periodOverPeriod\\w+';
/** The start of a call that may aggregate, in MASKED text. */
export const AGGREGATING_CALL = new RegExp(`\\b(?:${ALTERNATION})\\s*\\(`, 'gi');
export const NESTED_AGG = new RegExp(`\\b(?:${ALTERNATION})\\s*\\(`, 'gi');
/**
 * For each "(" of a masked text: the index of the ")" that closes it, or -1 when none does, and whether a "[" stands directly
 * inside it, outside every nested pair of parentheses. One pass with a stack. A call that is read by scanning on from its own
 * parenthesis to the one that closes it costs the text's length each, so a text of nested or unclosed calls would be read in
 * quadratic time; every reader below takes its calls from this map instead.
 */
interface ParenMap {
  readonly close: Int32Array;
  readonly bracket: Uint8Array;
}

function parenMap(masked: string): ParenMap {
  const close = new Int32Array(masked.length).fill(-1);
  const bracket = new Uint8Array(masked.length);
  const open: number[] = [];
  for (let i = 0; i < masked.length; i++) {
    const ch = masked.charCodeAt(i);
    if (ch === 40) {
      open.push(i); // (
    } else if (ch === 41) {
      const start = open.pop(); // ), which closes the innermost "(" still open; with none open it closes nothing
      if (start !== undefined) close[start] = i;
    } else if (ch === 91) {
      const inner = open[open.length - 1]; // [
      if (inner !== undefined) bracket[inner] = 1;
    }
  }
  return { close, bracket };
}

/** Spans of the calls in `masked` that aggregate for the visual; level-aware (a `[` at depth 1) and unclosed calls are excluded. */
export function aggregatingCallSpans(masked: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let parens: ParenMap | undefined;
  for (const call of masked.matchAll(AGGREGATING_CALL)) {
    if (!parens) parens = parenMap(masked);
    const open = call.index! + call[0].length - 1;
    const close = parens.close[open] ?? -1;
    if (close >= 0 && parens.bracket[open] === 0) spans.push([call.index!, close + 1]);
  }
  return spans;
}

/** An aggregate call of an expression with the `{name}` references inside its parentheses, each listed once. */
export interface AggregateCall {
  func: string;
  references: string[];
}

/**
 * `expression` with its comments blanked and every reference and literal replaced by one placeholder character, and the
 * `{name}` references read out of it: `refs[k]` is the k-th name, decoded, and `at[k]` the index of its placeholder in `masked`.
 * The readers find a reference by that index and never by counting placeholder characters, so a character of the expression that
 * equals a placeholder (a control character in a definition's text) is an ordinary character and takes no reference's place.
 */
function maskedWithReferences(expression: string): {
  masked: string;
  refs: string[];
  at: number[];
} {
  const refs: string[] = [];
  const at: number[] = [];
  const source = blankComments(expression);
  let masked = '';
  let pos = 0;
  for (const t of tokens(source)) {
    masked += source.slice(pos, t.start);
    if (t.kind === 'reference' && t.text[0] === '{') {
      at.push(masked.length);
      refs.push(referenceName(t.text));
      masked += '\u0001';
    } else masked += '\u0002';
    pos = t.end;
  }
  return { masked: masked + source.slice(pos), refs, at };
}

/** How many of the ascending `positions` lie below `index`. */
function countBelow(positions: readonly number[], index: number): number {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (positions[mid]! < index) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * The outermost aggregate calls of `expression`, found on the masked text so that a string literal or a reference
 * spelling a call is text. Level-aware calls are included, because their arguments are still arguments of an
 * aggregate; an unclosed call is not. A call nested in another adds no reference the outer call lacks.
 */
export function aggregateCalls(expression: string): AggregateCall[] {
  const { masked, refs, at } = maskedWithReferences(expression);
  const calls: AggregateCall[] = [];
  let parens: ParenMap | undefined;
  let covered = 0;
  for (const m of masked.matchAll(AGGREGATING_CALL)) {
    if (m.index! < covered) continue;
    if (!parens) parens = parenMap(masked);
    const open = m.index! + m[0].length - 1;
    const close = parens.close[open] ?? -1;
    if (close < 0) continue;
    const end = close + 1;
    covered = end;
    calls.push({
      func: m[0].replace(/[(\s]+$/, ''),
      references: [...new Set(refs.slice(countBelow(at, open), countBelow(at, end)))],
    });
  }
  return calls;
}

/** The expression of calculated field `name`: undefined unless `fields` holds an own string entry of that name. */
function fieldText(fields: Record<string, string>, name: string): string | undefined {
  if (!Object.hasOwn(fields, name)) return undefined;
  const text: unknown = fields[name];
  return typeof text === 'string' ? text : undefined;
}

/**
 * Whether a dashboard expression aggregates for the visual, directly or through a calculated field it reads.
 * `seen` is shared by the whole walk, so a field that several fields read is read once and the cost is linear in
 * the number of fields however the references fan out; a reference cycle ends the same way.
 */
export function expressionAggregates(
  expression: string,
  fields: Record<string, string>,
  seen: Set<string> = new Set(),
): boolean {
  const pending = [expression ?? ''];
  while (pending.length > 0) {
    const text = pending.pop()!;
    if (aggregatingCallSpans(maskReferencesAndLiterals(text)).length > 0) return true;
    for (const ref of new Set(columnReferences(text))) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      const next = fieldText(fields, ref);
      if (next !== undefined) pending.push(next);
    }
  }
  return false;
}

/** The `{name}` references of `expression` outside every call that aggregates for the visual. */
export function referencesOutsideAggregates(expression: string): string[] {
  const { masked, refs, at } = maskedWithReferences(expression);
  const spans = aggregatingCallSpans(masked);
  const outside: string[] = [];
  // The spans are in order of their start. A reference is inside an aggregate when some span that starts at or before it ends
  // after it, so the furthest end of the spans passed so far is all one reference needs.
  let next = 0;
  let reach = 0;
  for (let k = 0; k < refs.length; k++) {
    const index = at[k]!;
    for (let span = spans[next]; span !== undefined && span[0] <= index; span = spans[next]) {
      reach = Math.max(reach, span[1]);
      next += 1;
    }
    if (index >= reach) outside.push(refs[k]!);
  }
  return outside;
}

/** The first aggregate call in MASKED text that is not level-aware; an unbalanced call counts. */
export function firstNestedAggregate(masked: string): string | undefined {
  let parens: ParenMap | undefined;
  for (const m of masked.matchAll(NESTED_AGG)) {
    if (!parens) parens = parenMap(masked);
    const open = m.index! + m[0].length - 1;
    if (parens.bracket[open] === 0) return m[0].replace(/[(\s]+$/, '');
  }
  return undefined;
}

/** `{owner, call}` that makes field `name` aggregate, following `{references}` through `fields`, or undefined. */
export function fieldAggregates(
  name: string,
  fields: Record<string, string>,
  visited: Set<string> = new Set(),
): { owner: string; call: string } | undefined {
  if (visited.has(name)) return undefined;
  visited.add(name);
  const expression = fieldText(fields, name);
  if (!expression) return undefined;
  const call = firstNestedAggregate(maskReferencesAndLiterals(expression));
  if (call) return { owner: name, call };
  for (const ref of columnReferences(expression)) {
    const found = fieldAggregates(ref, fields, visited);
    if (found) return found;
  }
  return undefined;
}

/** Every `Expression` string under `node`, however deep. */
export function expressionStrings(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(expressionStrings);
  if (node !== null && typeof node === 'object') {
    return Object.entries(node as { [key: string]: unknown }).flatMap(([k, v]) =>
      k === 'Expression' && typeof v === 'string' ? [v] : expressionStrings(v),
    );
  }
  return [];
}
