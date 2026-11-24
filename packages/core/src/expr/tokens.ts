// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError } from '../errors';

/**
 * The references and string literals of a QuickSight expression, found in one left-to-right pass.
 * A brace, comma, parenthesis, quote or word inside a column name or a string literal is text, not
 * code. TOKEN takes whichever token starts first, as a lexer does, so a quote inside {Brand's Line}
 * is part of the name and a brace inside '{' is text. A reference's name holds no brace, so
 * "{a + {b}" is an unclosed "{" followed by the reference "{b}".
 *
 * String literals are single- or double-quoted, and a backslash escapes the character after it
 * (any character but a line feed). A quote directly after a backslash opens no literal: the
 * renderer never writes one there, and every quote inside a literal that never closes is such a
 * quote, so no stretch of text is scanned twice and the pass stays linear in the text's length.
 *
 * Read TOKEN with matchAll or replace only: both leave its lastIndex at 0, and exec or test on this
 * shared global expression would not.
 */
export const TOKEN = /(\$?\{[^{}]+\})|((?<!\\)'(?:\\[^\n]|[^'\\])*'|(?<!\\)"(?:\\[^\n]|[^"\\])*")/g;

export const REFERENCE_PLACEHOLDER = '#';
export const LITERAL_PLACEHOLDER = '@';
/** The character a string literal masks to in the text the dataprep tokenizer reads; the same character as LITERAL_PLACEHOLDER, exported by path for tests. */
export const PUBLIC_LITERAL_MASK = LITERAL_PLACEHOLDER;

/** Every reference and literal replaced by its placeholder: for checks that read syntax. Module-internal. */
export function maskReferencesAndLiterals(expression: string): string {
  return expression.replace(TOKEN, (_m: string, ref: string | undefined) =>
    ref ? REFERENCE_PLACEHOLDER : LITERAL_PLACEHOLDER,
  );
}

function references(expression: string, prefix: '{' | '$'): string[] {
  const out: string[] = [];
  for (const m of expression.matchAll(TOKEN)) {
    if (m[1] && m[1][0] === prefix)
      out.push(prefix === '$' ? m[1].slice(2, -1) : m[1].slice(1, -1));
  }
  return out;
}

/** The four tokenizer helpers the package exports, as statics so they reach every jsii target. */
export class ExpressionTokens {
  /** Every literal replaced, every reference kept: for checks that read references. */
  public static maskStringLiterals(text: string): string {
    return text.replace(TOKEN, (m: string, ref: string | undefined) =>
      ref ? m : LITERAL_PLACEHOLDER,
    );
  }

  /** The {name} references in order, with repeats; none inside a literal, none of a ${parameter}. */
  public static columnReferences(text: string): string[] {
    return references(text, '{');
  }

  /** The ${name} parameter references in order, with repeats; none inside a literal. */
  public static parameterReferences(text: string): string[] {
    return references(text, '$');
  }

  /**
   * Each {name} whose name is a key of renames becomes {renames[name]}, once, in one pass; literals
   * and ${parameters} stay. Throws before rewriting anything when a new name is empty or holds a
   * brace, which no reference can carry.
   */
  public static renameReferences(text: string, renames: { [from: string]: string }): string {
    for (const [from, to] of Object.entries(renames)) {
      if (to.length === 0) {
        throw new ExpressionError(`Cannot rename {${from}}: a field name may not be empty`);
      }
      if (to.includes('{') || to.includes('}')) {
        throw new ExpressionError(
          `Cannot rename {${from}} to '${to}': a field name may not hold a brace (the tokenizer ends a name at the first })`,
        );
      }
    }
    return text.replace(TOKEN, (m: string, ref: string | undefined) => {
      if (ref === undefined || ref[0] !== '{') return m;
      const name = ref.slice(1, -1);
      return Object.prototype.hasOwnProperty.call(renames, name) ? `{${renames[name]}}` : m;
    });
  }

  private constructor() {}
}

const EMPTY_REFERENCE = /\$?\{\}/g;

export interface StrayBraces {
  readonly empty: string[];
  readonly leftover: 'unbalanced' | 'misplaced' | undefined;
}

/** What the braces left in a masked expression are: empty references, braces that do not pair, or braces that pair by count but enclose no reference (}{). */
export function strayBraces(masked: string): StrayBraces {
  const empty = [...new Set([...masked.matchAll(EMPTY_REFERENCE)].map((m) => m[0]))];
  const rest = masked.replace(EMPTY_REFERENCE, REFERENCE_PLACEHOLDER);
  const opens = (rest.match(/\{/g) ?? []).length;
  const closes = (rest.match(/\}/g) ?? []).length;
  if (opens !== closes) return { empty, leftover: 'unbalanced' };
  if (opens > 0) return { empty, leftover: 'misplaced' };
  return { empty, leftover: undefined };
}

export function emptyReferenceMessage(token: string): string {
  return token.startsWith('$')
    ? `Empty parameter reference '${token}' names no parameter`
    : `Empty reference '${token}' names no column or calculated field`;
}

/** The UTF-16 index in the raw expression of the first `text` outside every token, or -1. */
export function codeIndex(expression: string, text: string): number {
  let start = 0;
  for (const m of expression.matchAll(TOKEN)) {
    const found = expression.slice(0, m.index).indexOf(text, start);
    if (found !== -1) return found;
    start = m.index + m[0].length;
  }
  return expression.indexOf(text, start);
}

/** A quote no literal took, or a literal holding a brace: either is a sign an unescaped quote shifted the pairing. */
export function quoteMayHaveShifted(expression: string): boolean {
  const masked = maskReferencesAndLiterals(expression);
  if (masked.includes("'") || masked.includes('"')) return true;
  return [...expression.matchAll(TOKEN)].some(
    (m) => m[2] !== undefined && (m[2].includes('{') || m[2].includes('}')),
  );
}
