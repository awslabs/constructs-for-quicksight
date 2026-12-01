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
  it('reads an opening brace inside a name as part of the name', () => {
    // This library reads a braced name to the first closing brace that no backslash escapes.
    expect(ExpressionTokens.columnReferences("concat({a + {Lost}, 'x')")).toEqual(['a + {Lost']);
  });
  it('does not read a ${parameter} as a column', () => {
    expect(ExpressionTokens.columnReferences('concat({Brand}, ${Region})')).toEqual(['Brand']);
    expect(ExpressionTokens.parameterReferences('concat({Brand}, ${Region})')).toEqual(['Region']);
  });
  it('keeps a quote inside a reference as part of the name', () => {
    expect(ExpressionTokens.columnReferences("{Brand's Line} = 'x'")).toEqual(["Brand's Line"]);
  });
  // This library writes a closing brace inside a name as \} and a backslash before a backslash, a
  // closing brace or the end of the name as \\; any other backslash is itself.
  it('reads an escaped name decoded', () => {
    expect(ExpressionTokens.columnReferences('{a\\}b} * {c\\\\} * {C:\\temp}')).toEqual([
      'a}b',
      'c\\',
      'C:\\temp',
    ]);
  });
  it('reads $name and $aws:name as parameters, never as columns', () => {
    const text = '$Region + ${Year} + $aws:user + {Units}';
    expect(ExpressionTokens.columnReferences(text)).toEqual(['Units']);
    expect(ExpressionTokens.parameterReferences(text)).toEqual(['Region', 'Year', 'aws:user']);
  });
  // In QuickSight's expression grammar // starts a comment that runs to the end of its line and /* one that runs to */;
  // the readers skip both.
  it('reads no reference inside a comment', () => {
    expect(ExpressionTokens.columnReferences('{a} // {b}')).toEqual(['a']);
    expect(ExpressionTokens.parameterReferences('${p} /* ${q} */ + $r')).toEqual(['p', 'r']);
  });
  it('pairs no apostrophe inside a comment with a later quote', () => {
    const text = "{a} // it's\n+ {flag} + 'x'";
    expect(ExpressionTokens.columnReferences(text)).toEqual(['a', 'flag']);
    expect(ExpressionTokens.maskStringLiterals(text)).toBe(`{a}${' '.repeat(8)}\n+ {flag} + @`);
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
  // In this library a backslash inside a literal escapes only a backslash and the literal's own quote; the first expect is a control.
  it('ends a literal after an escaped backslash and keeps any other backslash inside it', () => {
    expect(maskReferencesAndLiterals("concat('a\\\\', {b}, 'c\\d')")).toBe('concat(@, #, @)');
    expect(maskReferencesAndLiterals("concat('a\\\nb', {x})")).toBe('concat(@, #)');
  });
  it('masks an escaped name, $name and $aws:name as one reference each', () => {
    expect(maskReferencesAndLiterals('{a\\}b} + $Region + $aws:user + $1')).toBe('# + # + # + $1');
  });
  it('blanks a comment, so a brace inside it reads as no brace at all', () => {
    const text = '{a} + 1 // see {notes';
    expect(ExpressionTokens.columnReferences(text)).toEqual(['a']);
    expect(maskReferencesAndLiterals(text)).toBe(`# + 1${' '.repeat(14)}`);
    expect(strayBraces(maskReferencesAndLiterals(text))).toEqual({
      empty: [],
      leftover: undefined,
    });
  });
});

describe('maskStringLiterals', () => {
  it('keeps references and masks literals', () => {
    const masked = ExpressionTokens.maskStringLiterals("concat({Brand}, '{x}')");
    expect(masked).toBe('concat({Brand}, @)');
  });
  it('blanks a comment to spaces of its own length', () => {
    const text = "{a} // it's {b}";
    expect(ExpressionTokens.maskStringLiterals(text)).toBe(`{a}${' '.repeat(12)}`);
    expect(ExpressionTokens.maskStringLiterals(text)).toHaveLength(text.length);
  });
});

describe('strayBraces', () => {
  it('names an empty reference', () => {
    const stray = strayBraces(maskReferencesAndLiterals('{} + ${}'));
    expect(stray).toEqual({ empty: ['{}', '${}'], leftover: undefined });
  });
  it('reports unbalanced braces', () => {
    expect(strayBraces(maskReferencesAndLiterals('{a} + {b')).leftover).toBe('unbalanced');
  });
  it('reads an opening brace before a closing brace as part of one reference', () => {
    // QuickSight's expression grammar reads {a + {b} as one reference, named "a + {b".
    expect(strayBraces(maskReferencesAndLiterals('{a + {b}'))).toEqual({
      empty: [],
      leftover: undefined,
    });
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
  it('reports the braces of a reference whose closing brace an escape took as escaped', () => {
    // A backslash before a closing brace is that brace in this library, so {a\} never closes; the leftover
    // names the escape rather than a misplaced brace.
    expect(strayBraces(maskReferencesAndLiterals('{a\\} + 1'))).toEqual({
      empty: [],
      leftover: 'escaped',
    });
  });
});

describe('renameReferences', () => {
  it('renames only {name} references, in one pass', () => {
    const text = "concat({brand}, ${brand}, '{brand}', {other})";
    const renamed = ExpressionTokens.renameReferences(text, { brand: 'Brand', Brand: 'X' });
    expect(renamed).toBe("concat({Brand}, ${brand}, '{brand}', {other})");
  });
  it('matches a reference by its decoded name and writes the new name escaped', () => {
    const renamed = ExpressionTokens.renameReferences('{a\\}b} + {c} + $c', {
      'a}b': 'x\\',
      c: 'd}e',
    });
    expect(renamed).toBe('{x\\\\} + {d\\}e} + $c');
  });
  it('renames the references outside a comment and copies the comment as written', () => {
    expect(ExpressionTokens.renameReferences('{a} // {a}\n+ {a}', { a: 'b' })).toBe(
      '{b} // {a}\n+ {b}',
    );
    // an apostrophe inside the comment opens no literal, so the reference after it is renamed
    expect(ExpressionTokens.renameReferences("{a} // it's\n+ {a} + 'x'", { a: 'b' })).toBe(
      "{b} // it's\n+ {b} + 'x'",
    );
  });
});
