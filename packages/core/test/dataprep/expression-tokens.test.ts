// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionTokens, maskReferencesAndLiterals, strayBraces } from '../../src/expr/tokens';

describe('columnReferences', () => {
  it('reads {name} references in order', () => {
    expect(ExpressionTokens.columnReferences('{Units} * {Price}')).toEqual(['Units', 'Price']);
  });
  it('reads no reference inside a string literal', () => {
    expect(ExpressionTokens.columnReferences("concat({Brand}, '{not a column}')")).toEqual([
      'Brand',
    ]);
  });
  it('reads a reference written after a literal holding a brace', () => {
    expect(ExpressionTokens.columnReferences("concat('{', {Lost}, '}')")).toEqual(['Lost']);
  });
  it('reads a reference after a stray brace by its own name', () => {
    expect(ExpressionTokens.columnReferences("concat({a + {Lost}, 'x')")).toEqual(['Lost']);
  });
  it('does not read a ${parameter} as a column', () => {
    expect(ExpressionTokens.columnReferences('concat({Brand}, ${Region})')).toEqual(['Brand']);
    expect(ExpressionTokens.parameterReferences('concat({Brand}, ${Region})')).toEqual(['Region']);
  });
  it('keeps a quote inside a reference as part of the name', () => {
    expect(ExpressionTokens.columnReferences("{Brand's Line} = 'x'")).toEqual(["Brand's Line"]);
  });
});

describe('maskReferencesAndLiterals', () => {
  it('hides a call name inside a literal', () => {
    const masked = maskReferencesAndLiterals("ifelse(isNull({Brand}), 'sum (net)', {Brand})");
    expect(masked).toBe('ifelse(isNull(#), @, #)');
    expect(/\bsum\s*\(/.test(masked)).toBe(false);
  });
  it('keeps a real call after a brace literal', () => {
    const masked = maskReferencesAndLiterals("concat('{', toString(sum({Units})), '}')");
    expect(/\bsum\s*\(/.test(masked)).toBe(true);
  });
  it('handles double-quoted literals and backslash escapes', () => {
    const expression = `formatDate({d}, "yyyy-MM-dd") = 'it\\'s'`;
    expect(maskReferencesAndLiterals(expression)).toBe('formatDate(#, @) = @');
  });
});

describe('maskStringLiterals', () => {
  it('keeps references and masks literals', () => {
    const masked = ExpressionTokens.maskStringLiterals("concat({Brand}, '{x}')");
    expect(masked).toBe('concat({Brand}, @)');
  });
});

describe('strayBraces', () => {
  it('names an empty reference', () => {
    const stray = strayBraces(maskReferencesAndLiterals('{} + ${}'));
    expect(stray).toEqual({ empty: ['{}', '${}'], leftover: undefined });
  });
  it('reports unbalanced braces', () => {
    expect(strayBraces(maskReferencesAndLiterals('{a + {b}')).leftover).toBe('unbalanced');
  });
  it('reports misplaced braces that pair by count', () => {
    expect(strayBraces(maskReferencesAndLiterals('}{')).leftover).toBe('misplaced');
  });
  it('reports nothing for a clean expression', () => {
    expect(strayBraces(maskReferencesAndLiterals('{a} + 1'))).toEqual({
      empty: [],
      leftover: undefined,
    });
  });
});

describe('renameReferences', () => {
  it('renames only {name} references, in one pass', () => {
    const text = "concat({brand}, ${brand}, '{brand}', {other})";
    const renamed = ExpressionTokens.renameReferences(text, { brand: 'Brand', Brand: 'X' });
    expect(renamed).toBe("concat({Brand}, ${brand}, '{brand}', {other})");
  });
});
