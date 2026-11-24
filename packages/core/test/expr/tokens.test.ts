// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpressionError } from '../../src/errors';
import { ExpressionTokens } from '../../src/expr'; // the four public statics, through the barrel
import * as tokens from '../../src/expr/tokens'; // the module-internal helpers

const R = tokens.REFERENCE_PLACEHOLDER;
const L = tokens.LITERAL_PLACEHOLDER;
// One supplementary-plane character: one code point, two UTF-16 units.
const SMILE = String.fromCodePoint(0x1f600);

describe('masks: each token becomes its placeholder', () => {
  it.each<[string, string, string, string]>([
    [
      'brace-in-a-literal',
      "replace({x}, '{', '')",
      `replace(${R}, ${L}, ${L})`,
      `replace({x}, ${L}, ${L})`,
    ],
    [
      'braces-around-a-reference',
      "concat('{', {Brand}, '}')",
      `concat(${L}, ${R}, ${L})`,
      `concat(${L}, {Brand}, ${L})`,
    ],
    [
      'double-quoted-and-a-parameter',
      'concat("{", ${P})',
      `concat(${L}, ${R})`,
      `concat(${L}, \${P})`,
    ],
    [
      'reference-shaped-text',
      "concat({Brand}, '{not a column}')",
      `concat(${R}, ${L})`,
      `concat({Brand}, ${L})`,
    ],
    [
      'quote-in-a-reference',
      "isNotNull({Brand's Line})",
      `isNotNull(${R})`,
      "isNotNull({Brand's Line})",
    ],
    [
      'quote-in-a-reference-before-a-literal',
      "concat({Brand's Line}, 'x')",
      `concat(${R}, ${L})`,
      `concat({Brand's Line}, ${L})`,
    ],
    ['escaped-quote', "concat('it\\'s {', {x})", `concat(${L}, ${R})`, `concat(${L}, {x})`],
    [
      'a-brace-in-each-of-two-literals',
      "replace({x}, '{', '}')",
      `replace(${R}, ${L}, ${L})`,
      `replace({x}, ${L}, ${L})`,
    ],
    [
      'braces-in-two-literals-and-no-reference',
      "concat('{', '}')",
      `concat(${L}, ${L})`,
      `concat(${L}, ${L})`,
    ],
    ['unclosed-brace-before-a-reference', '{a + {b}', `{a + ${R}`, '{a + {b}'],
    ['reference-left-open', "concat({Brand, 'x')", `concat({Brand, ${L})`, `concat({Brand, ${L})`],
    ['quote-with-no-partner', "concat('x)", "concat('x)", "concat('x)"],
    ['quote-right-after-a-backslash-opens-no-literal', "x \\'a'", "x \\'a'", "x \\'a'"],
    [
      'backslash-before-a-carriage-return-escapes-it',
      "concat('a\\\rb', {x})",
      `concat(${L}, ${R})`,
      `concat(${L}, {x})`,
    ],
  ])('%s', (_id, expression, both, literalsOnly) => {
    expect(tokens.maskReferencesAndLiterals(expression)).toBe(both);
    expect(ExpressionTokens.maskStringLiterals(expression)).toBe(literalsOnly);
  });
});

describe('ExpressionTokens is the whole public tokenizer surface', () => {
  it('has the four statics as its only own members and no instance members', () => {
    const statics = Object.getOwnPropertyNames(ExpressionTokens)
      .filter((n) => !['length', 'name', 'prototype'].includes(n))
      .sort();
    expect(statics).toEqual([
      'columnReferences',
      'maskStringLiterals',
      'parameterReferences',
      'renameReferences',
    ]);
    const members = ExpressionTokens as unknown as { [name: string]: unknown };
    expect(statics.filter((n) => typeof members[n] !== 'function')).toEqual([]);
    expect(Object.getOwnPropertyNames(ExpressionTokens.prototype)).toEqual(['constructor']);
    expect(typeof newExpressionTokens).toBe('function');
  });
});

// Never called. The constructor is private, so lint's type check refuses this `new`; were the
// constructor public, the directive below would be unused and lint would fail with TS2578.
function newExpressionTokens(): unknown {
  // @ts-expect-error: the constructor is private, ExpressionTokens only holds statics
  return new ExpressionTokens();
}

describe('placeholders: single characters that no syntax check counts', () => {
  it('are single non-word characters, neither a parenthesis, comma, brace, quote nor $, and differ', () => {
    for (const p of [R, L]) {
      expect(p).toHaveLength(1);
      expect(/[\w(),{}'"$]/.test(p)).toBe(false);
    }
    expect(R).not.toBe(L);
  });
});

describe('renameReferences: each given reference is renamed once', () => {
  const RENAMES = { brand: 'Brand', Brand: 'Brand Name' };
  it.each([
    ["concat({brand}, 'x')", "concat({Brand}, 'x')"],
    ["concat({brand}, '{brand}')", "concat({Brand}, '{brand}')"],
    ["concat('{', {brand}, '}')", "concat('{', {Brand}, '}')"],
    ['concat({brand}, ${brand})', 'concat({Brand}, ${brand})'],
    ['{brand} + {Brand}', '{Brand} + {Brand Name}'],
    ['{units} + {a + {brand}', '{units} + {a + {Brand}'],
  ])('%s -> %s', (expression, renamed) => {
    expect(ExpressionTokens.renameReferences(expression, RENAMES)).toBe(renamed);
  });

  it('reads the table by its own keys, so an inherited name such as toString is not renamed', () => {
    expect(ExpressionTokens.renameReferences('{toString} + {constructor}', {})).toBe(
      '{toString} + {constructor}',
    );
  });

  it('refuses a new name that is empty or holds a brace, before it rewrites anything', () => {
    expect(() => ExpressionTokens.renameReferences('{a}', { a: 'x}y' })).toThrow(
      new ExpressionError(
        "Cannot rename {a} to 'x}y': a field name may not hold a brace (the tokenizer ends a name at the first })",
      ),
    );
    expect(() => ExpressionTokens.renameReferences('{a}', { a: '{x' })).toThrow(ExpressionError);
    expect(() => ExpressionTokens.renameReferences('{b}', { a: '' })).toThrow(
      new ExpressionError('Cannot rename {a}: a field name may not be empty'),
    );
  });
});

describe('quoteMayHaveShifted: a quote no literal took, or a literal holding a brace', () => {
  it.each([
    ["concat('Seller's ', {Brand's Line})", true],
    ["concat({a}, 'x)", true],
    ['concat({a}, "x)', true],
    ["concat({Brand's Line}, 'x')", false],
    ['concat({a}, "it\'s")', false],
  ])('%s -> %s', (expression, shifted) => {
    expect(tokens.quoteMayHaveShifted(expression)).toBe(shifted);
  });
});

describe('codeIndex: the UTF-16 index of the first text outside every token', () => {
  it.each([
    ['{Units} / {Cost}', 8],
    ["concat('a/b', {Very Long Name}) / {Cost}", 32],
    ["concat({Cost/Unit}, ' / ')", -1],
    ['{Cost} / 2', 7],
    [`{${SMILE}} / {Cost}`, 5],
  ])('%s -> %i', (expression, index) => {
    expect(tokens.codeIndex(expression, '/')).toBe(index);
    if (index !== -1) expect(expression[index]).toBe('/');
  });
});

describe('reference readers: names as the token reads them', () => {
  it.each<[string, string[], string[]]>([
    ['concat({Brand}, ${Region}, {Brand})', ['Brand', 'Brand'], ['Region']],
    ["concat({Brand}, '{x}', '${y}')", ['Brand'], []],
    ["concat('{', {Brand's Line}, '}')", ["Brand's Line"], []],
    ['concat({a + {Brand}, ${a + ${Region})', ['Brand'], ['Region']],
    ['concat({}, ${})', [], []],
  ])('%s', (expression, columns, parameters) => {
    expect(ExpressionTokens.columnReferences(expression)).toEqual(columns);
    expect(ExpressionTokens.parameterReferences(expression)).toEqual(parameters);
    const masked = ExpressionTokens.maskStringLiterals(expression);
    expect([
      ExpressionTokens.columnReferences(masked),
      ExpressionTokens.parameterReferences(masked),
    ]).toEqual([columns, parameters]);
  });
});

describe('strayBraces', () => {
  const stray = (expression: string) =>
    tokens.strayBraces(tokens.maskReferencesAndLiterals(expression));

  it('tells an empty reference, unbalanced braces and misplaced braces apart', () => {
    expect(stray('isNotNull({})')).toEqual({ empty: ['{}'], leftover: undefined });
    expect(stray('{} + {}')).toEqual({ empty: ['{}'], leftover: undefined });
    expect(stray('concat({Brand}, ${})')).toEqual({ empty: ['${}'], leftover: undefined });
    expect(stray("concat({Brand}}, 'x')").leftover).toBe('unbalanced');
    expect(stray('isNotNull({Brand}) }{').leftover).toBe('misplaced');
    expect(stray("concat({Brand}, '{}')")).toEqual({ empty: [], leftover: undefined });
  });

  it('words the empty-reference message by kind', () => {
    expect(tokens.emptyReferenceMessage('{}')).toBe(
      "Empty reference '{}' names no column or calculated field",
    );
    expect(tokens.emptyReferenceMessage('${}')).toBe(
      "Empty parameter reference '${}' names no parameter",
    );
  });
});

describe('tokens.ts source', () => {
  const bytes = readFileSync(join(__dirname, '..', '..', 'src', 'expr', 'tokens.ts'));

  it('holds no control byte other than newline and tab', () => {
    const bad = [...bytes].filter((b) => b < 0x20 && b !== 0x0a && b !== 0x09);
    expect(bad).toEqual([]);
  });

  it('holds no private-use code point', () => {
    expect(/[\uE000-\uF8FF]/.test(bytes.toString('utf8'))).toBe(false);
  });

  it('exports the literal mask character the dataprep tokenizer tests read', () => {
    expect(tokens.PUBLIC_LITERAL_MASK).toBe('@');
    expect(tokens.PUBLIC_LITERAL_MASK).toBe(tokens.LITERAL_PLACEHOLDER);
  });
});
