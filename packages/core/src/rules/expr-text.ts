// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The references and string literals of an expression, found in one left-to-right pass (a brace
 * inside a literal and a quote inside a reference are text), and the aggregate-call detection every
 * expression-reading rule shares. The pass itself is the package's one tokenizer, `TOKEN` and
 * `maskReferencesAndLiterals` in `../expr/tokens`; this file adds the rule-side readers on top of it.
 */
import { TOKEN, maskReferencesAndLiterals } from '../expr/tokens';

export { maskReferencesAndLiterals };

interface Token {
  kind: 'reference' | 'literal';
  text: string;
  start: number;
  end: number;
}

function tokens(expression: string): Token[] {
  const out: Token[] = [];
  for (const m of expression.matchAll(TOKEN)) {
    out.push({
      kind: m[1] ? 'reference' : 'literal',
      text: m[0],
      start: m.index!,
      end: m.index! + m[0].length,
    });
  }
  return out;
}

export function columnReferences(expression: string): string[] {
  return tokens(expression)
    .filter((t) => t.kind === 'reference' && t.text[0] === '{')
    .map((t) => t.text.slice(1, -1));
}

export function parameterReferences(expression: string): string[] {
  return tokens(expression)
    .filter((t) => t.kind === 'reference' && t.text[0] === '$')
    .map((t) => t.text.slice(2, -1));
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
/** Spans of the calls in `masked` that aggregate for the visual; level-aware (a `[` at depth 1) and unclosed calls are excluded. */
export function aggregatingCallSpans(masked: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const call of masked.matchAll(AGGREGATING_CALL)) {
    let depth = 0;
    let end: number | undefined;
    let levelAware = false;
    for (let i = call.index! + call[0].length - 1; i < masked.length; i++) {
      const ch = masked[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      } else if (ch === '[' && depth === 1) levelAware = true;
    }
    if (end !== undefined && !levelAware) spans.push([call.index!, end]);
  }
  return spans;
}

/** An aggregate call of an expression with the `{name}` references inside its parentheses, each listed once. */
export interface AggregateCall {
  func: string;
  references: string[];
}

/**
 * The outermost aggregate calls of `expression`, found on the masked text so that a string literal or a reference
 * spelling a call is text. Level-aware calls are included, because their arguments are still arguments of an
 * aggregate; an unclosed call is not. A call nested in another adds no reference the outer call lacks.
 */
export function aggregateCalls(expression: string): AggregateCall[] {
  const refs: string[] = [];
  let masked = '';
  let pos = 0;
  for (const t of tokens(expression)) {
    masked += expression.slice(pos, t.start);
    if (t.kind === 'reference' && t.text[0] === '{') {
      masked += '\x01';
      refs.push(t.text.slice(1, -1));
    } else masked += '\x02';
    pos = t.end;
  }
  masked += expression.slice(pos);
  // before[i]: how many references the masked text holds ahead of index i.
  const before: number[] = [];
  let count = 0;
  for (let i = 0; i <= masked.length; i++) {
    before.push(count);
    if (masked[i] === '\x01') count += 1;
  }
  const calls: AggregateCall[] = [];
  let covered = 0;
  for (const m of masked.matchAll(AGGREGATING_CALL)) {
    if (m.index! < covered) continue;
    const open = m.index! + m[0].length - 1;
    let depth = 0;
    let end = -1;
    for (let i = open; i < masked.length; i++) {
      if (masked[i] === '(') depth += 1;
      else if (masked[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end < 0) continue;
    covered = end;
    calls.push({
      func: m[0].replace(/[(\s]+$/, ''),
      references: [...new Set(refs.slice(before[open], before[end]))],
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
  const refs: string[] = [];
  let masked = '';
  let pos = 0;
  for (const t of tokens(expression)) {
    masked += expression.slice(pos, t.start);
    if (t.kind === 'reference' && t.text[0] === '{') {
      masked += '\u0001';
      refs.push(t.text.slice(1, -1));
    } else masked += '\u0002';
    pos = t.end;
  }
  masked += expression.slice(pos);
  const spans = aggregatingCallSpans(masked);
  const outside: string[] = [];
  let seen = -1;
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] === '\u0001') {
      seen += 1;
      if (!spans.some(([s, e]) => s <= i && i < e)) outside.push(refs[seen]);
    }
  }
  return outside;
}

/** The first aggregate call in MASKED text that is not level-aware; an unbalanced call counts. */
export function firstNestedAggregate(masked: string): string | undefined {
  for (const m of masked.matchAll(NESTED_AGG)) {
    let depth = 1;
    let hasLevelList = false;
    for (const ch of masked.slice(m.index! + m[0].length)) {
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) break;
      } else if (ch === '[' && depth === 1) {
        hasLevelList = true;
        break;
      }
    }
    if (!hasLevelList) return m[0].replace(/[(\s]+$/, '');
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
