// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpressionError } from '../../src/errors';
import { ExpressionTokens } from '../../src/expr'; // the four public statics, through the barrel
import * as tokens from '../../src/expr/tokens'; // the module-internal helpers
import { CPU_CEILING_SECONDS, LINEAR_RATIO_LIMIT, cpuSeconds, leastCpuSeconds } from './cpu-time';

const R = tokens.REFERENCE_PLACEHOLDER;
const L = tokens.LITERAL_PLACEHOLDER;
// One supplementary-plane character: one code point, two UTF-16 units.
const SMILE = String.fromCodePoint(0x1f600);
// Unicode's line breaks other than a carriage return and a line feed, none of which ends a line comment: a vertical tab, a form
// feed, the next-line character U+0085, the line separator and the paragraph separator.
const VT = String.fromCodePoint(0x0b);
const FF = String.fromCodePoint(0x0c);
const NEL = String.fromCodePoint(0x85);
const LS = String.fromCodePoint(0x2028);
const PS = String.fromCodePoint(0x2029);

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
    // This library reads a braced name to the first closing brace that no backslash escapes, an opening
    // brace included; an opening brace after the last such closing brace opens nothing.
    ['opening-brace-inside-a-name', '{a + {b}', R, '{a + {b}'],
    ['opening-brace-opening-a-name', '{{a} + {b}', `${R} + ${R}`, '{{a} + {b}'],
    ['opening-brace-after-the-last-closing-brace', '{a} + {b', `${R} + {b`, '{a} + {b'],
    ['reference-left-open', "concat({Brand, 'x')", `concat({Brand, ${L})`, `concat({Brand, ${L})`],
    ['quote-with-no-partner', "concat('x)", "concat('x)", "concat('x)"],
    ['quote-right-after-a-backslash-opens-no-literal', "x \\'a'", "x \\'a'", "x \\'a'"],
    // In this library a backslash escapes only a backslash and the literal's own quote; before any other
    // character it is an ordinary character of the literal, a carriage return or a line feed included.
    [
      'control-backslash-before-a-carriage-return-stays-in-the-literal',
      "concat('a\\\rb', {x})",
      `concat(${L}, ${R})`,
      `concat(${L}, {x})`,
    ],
    [
      'backslash-before-a-line-feed-stays-in-the-literal',
      "concat('a\\\nb', {x})",
      `concat(${L}, ${R})`,
      `concat(${L}, {x})`,
    ],
    [
      'backslash-pair-before-the-closing-quote',
      "concat('a\\\\', 'b')",
      `concat(${L}, ${L})`,
      `concat(${L}, ${L})`,
    ],
    [
      'control-backslash-before-another-quote-is-ordinary',
      '\'say \\"hi\\"\' = {x}',
      `${L} = ${R}`,
      `${L} = {x}`,
    ],
    // Inside braces a backslash escapes a closing brace or a backslash.
    ['escaped-brace-in-a-name', '{a\\}b} + {c}', `${R} + ${R}`, '{a\\}b} + {c}'],
    ['backslash-pair-ending-a-name', '{a\\\\} + {c}', `${R} + ${R}`, '{a\\\\} + {c}'],
    ['escape-that-eats-the-closing-brace', '{a\\} + 1', '{a\\} + 1', '{a\\} + 1'],
    ['escape-then-a-later-closing-brace', '{a\\} + {b}', R, '{a\\} + {b}'],
    // $name and $aws:name are parameter references; a dollar sign with no name is none.
    ['dollar-name-parameters', '$name + $aws:user', `${R} + ${R}`, '$name + $aws:user'],
    ['dollar-name-inside-a-literal', "concat('$x', $y)", `concat(${L}, ${R})`, `concat(${L}, $y)`],
    ['dollar-sign-with-no-name', '$ + $1', '$ + $1', '$ + $1'],
    // A comment is blanked to spaces of its own length; a comment marker inside a literal or a name is text.
    [
      'block-comment',
      "{a} /* 'x' {b} */ + 'y'",
      `${R} ${' '.repeat(13)} + ${L}`,
      `{a} ${' '.repeat(13)} + ${L}`,
    ],
    [
      'line-comment-ends-at-a-line-feed',
      '{a} // x\n+ {b}',
      `${R}${' '.repeat(5)}\n+ ${R}`,
      `{a}${' '.repeat(5)}\n+ {b}`,
    ],
    [
      'comment-markers-inside-a-literal-and-a-name',
      "'a//b' + {c//d} + '/*'",
      `${L} + ${R} + ${L}`,
      `${L} + {c//d} + ${L}`,
    ],
    // A line comment also ends at a lone carriage return and at the first character of a CR LF pair; the carriage return
    // stays, as a line feed does. Unicode's other line breaks, a vertical tab, a form feed, U+0085, U+2028 and U+2029, end no
    // line comment and are blanked with it. That the service ends a line comment at the same characters is not confirmed.
    [
      'line-comment-ends-at-a-carriage-return',
      '{a} // x\r+ {b}',
      `${R}${' '.repeat(5)}\r+ ${R}`,
      `{a}${' '.repeat(5)}\r+ {b}`,
    ],
    [
      'line-comment-ends-at-the-carriage-return-of-a-cr-lf-pair',
      '{a} // x\r\n+ {b}',
      `${R}${' '.repeat(5)}\r\n+ ${R}`,
      `{a}${' '.repeat(5)}\r\n+ {b}`,
    ],
    [
      'line-comment-runs-on-past-a-vertical-tab',
      `{a} // x${VT}+ {b}`,
      `${R}${' '.repeat(11)}`,
      `{a}${' '.repeat(11)}`,
    ],
    [
      'line-comment-runs-on-past-a-form-feed',
      `{a} // x${FF}+ {b}`,
      `${R}${' '.repeat(11)}`,
      `{a}${' '.repeat(11)}`,
    ],
    [
      'line-comment-runs-on-past-a-next-line-character',
      `{a} // x${NEL}+ {b}`,
      `${R}${' '.repeat(11)}`,
      `{a}${' '.repeat(11)}`,
    ],
    [
      'line-comment-runs-on-past-a-line-separator',
      `{a} // x${LS}+ {b}`,
      `${R}${' '.repeat(11)}`,
      `{a}${' '.repeat(11)}`,
    ],
    [
      'line-comment-runs-on-past-a-paragraph-separator',
      `{a} // x${PS}+ {b}`,
      `${R}${' '.repeat(11)}`,
      `{a}${' '.repeat(11)}`,
    ],
    // A block comment that is never closed is read to the end of the text, as the parser reads it, so everything from its
    // opener on is blanked; an opener inside a name or a line comment opens nothing.
    ['block-comment-never-closed', '{a} /* {b}', `${R}${' '.repeat(7)}`, `{a}${' '.repeat(7)}`],
    [
      'block-comment-never-closed-after-a-closed-one',
      '{a} /* x */ + {b} /* {c}',
      `${R} ${' '.repeat(7)} + ${R} ${' '.repeat(6)}`,
      `{a} ${' '.repeat(7)} + {b} ${' '.repeat(6)}`,
    ],
    [
      'block-comment-opener-ending-the-text',
      "'x' + /*",
      `${L} +${' '.repeat(3)}`,
      `${L} +${' '.repeat(3)}`,
    ],
    ['block-comment-opener-inside-a-name', '{a/*} + {b}', `${R} + ${R}`, '{a/*} + {b}'],
    [
      'block-comment-opener-inside-a-line-comment',
      '{a} // /* x\n+ {b}',
      `${R}${' '.repeat(8)}\n+ ${R}`,
      `{a}${' '.repeat(8)}\n+ {b}`,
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
    // QuickSight's expression grammar reads {a + {brand} as one reference, named "a + {brand", which is not renamed.
    ['{units} + {a + {brand}', '{units} + {a + {brand}'],
    // A reference is matched by its decoded name, and one that is not renamed keeps its text as written.
    ['{brand\\}x} + {brand}', '{brand\\}x} + {Brand}'],
    ['$brand + {brand}', '$brand + {Brand}'],
    ['{a\\\\b} + {brand}', '{a\\\\b} + {Brand}'],
    // A reference inside a comment is not renamed, and the comment is copied as written.
    ['{brand} /* {brand} */ + {brand}', '{Brand} /* {brand} */ + {Brand}'],
    // A block comment that is never closed is read to the end of the text: no reference after its opener is renamed.
    ['{brand} /* {brand}', '{Brand} /* {brand}'],
  ])('%s -> %s', (expression, renamed) => {
    expect(ExpressionTokens.renameReferences(expression, RENAMES)).toBe(renamed);
  });

  it('reads the table by its own keys, so an inherited name such as toString is not renamed', () => {
    expect(ExpressionTokens.renameReferences('{toString} + {constructor}', {})).toBe(
      '{toString} + {constructor}',
    );
  });

  // This library writes a closing brace inside a name as \} and a backslash before a backslash, a closing
  // brace or the end of the name as \\, so a new name may hold either; an opening brace is written as it is.
  it.each<[string, { [from: string]: string }, string]>([
    ['{a} + {b}', { a: 'x}y', b: 'c\\' }, '{x\\}y} + {c\\\\}'],
    ['{brand} + ${brand}', { brand: 'b}' }, '{b\\}} + ${brand}'],
    ['{a}', { a: 'x\\y' }, '{x\\y}'],
    ['{a\\}b} + {c}', { 'a}b': 'x' }, '{x} + {c}'],
    ['{a\\\\} * 2', { 'a\\': 'b\\' }, '{b\\\\} * 2'],
    ['{a}', { a: 'x{y' }, '{x{y}'],
    ['{a} + {b}', { a: '{x', b: 'y{' }, '{{x} + {y{}'],
  ])('%s with %j -> %s', (expression, renames, renamed) => {
    expect(ExpressionTokens.renameReferences(expression, renames)).toBe(renamed);
    for (const to of Object.values(renames)) {
      expect(ExpressionTokens.columnReferences(renamed)).toContain(to);
    }
  });

  it('refuses a new name that is empty, before it rewrites anything, naming the old name as a reference writes it', () => {
    // toThrow with an error object whose class is not Error itself checks that the thrown value is an instance of that class, as
    // well as its message; the check by class alone stays for its failure report, which names both classes. Callers catch by type.
    for (const [from, message] of [
      ['a', 'Cannot rename {a}: a field name may not be empty'],
      ['a}b', 'Cannot rename {a\\}b}: a field name may not be empty'],
    ]) {
      const rename = () => ExpressionTokens.renameReferences('{b}', { [from]: '' });
      expect(rename).toThrow(ExpressionError);
      expect(rename).toThrow(new ExpressionError(message));
    }
  });
});

describe('quoteMayHaveShifted: a quote no literal took, or a literal holding a brace', () => {
  it.each([
    ["concat('Seller's ', {Brand's Line})", true],
    ["concat({a}, 'x)", true],
    ['concat({a}, "x)', true],
    ["concat({Brand's Line}, 'x')", false],
    ['concat({a}, "it\'s")', false],
    // A comment is white space to the parser, so a quote or a brace inside one is no sign of a shift, even when the quote
    // would pair with one after the comment.
    ["{a} + 1 /* '}' */", false],
    ["/* ' */ {a} + 'b'", false],
    ["{a} // it's\n+ {b} + 'c'", false],
  ])('%s -> %s', (expression, shifted) => {
    expect(tokens.quoteMayHaveShifted(expression)).toBe(shifted);
  });
});

describe('codeIndex: the UTF-16 index of the first text outside every token and every comment', () => {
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

  // A comment is white space to the parser: a text inside one, the comment's own slash included, is not found, and a quote
  // inside one opens no literal that could hide the code after the comment.
  it.each<[string, string, number]>([
    ["/* ' */ {a} + 'b' / 2", '/', 18],
    ['{a} // x', '/', -1],
    ["/* ' */ {a} + 'b'", '+', 12],
  ])('%s, %s -> %i', (expression, text, index) => {
    expect(tokens.codeIndex(expression, text)).toBe(index);
    if (index !== -1) expect(expression[index]).toBe(text);
  });
});

describe('withoutWhiteSpaceBetweenTokens: white space between tokens goes, white space inside a literal or a reference stays', () => {
  // The parser's white space is a space, a tab, a carriage return and a line feed, and inside a string literal or a reference
  // it is part of the token. A no-break space is not white space, and a quote that no literal takes opens nothing.
  const NBSP = String.fromCodePoint(0xa0);
  it.each<[string, string, string]>([
    ['white-space-between-and-around-tokens', "truncDate( 'MM' , now() )", "truncDate('MM',now())"],
    [
      'a-tab-a-carriage-return-and-a-line-feed-between-tokens',
      "addDateTime(\n\t-1,\r\n 'DD', now())",
      "addDateTime(-1,'DD',now())",
    ],
    [
      'white-space-inside-a-single-quoted-literal',
      "truncDate(' MM', now())",
      "truncDate(' MM',now())",
    ],
    [
      'white-space-inside-a-double-quoted-literal',
      'truncDate(" MM", now())',
      'truncDate(" MM",now())',
    ],
    [
      'a-tab-a-carriage-return-and-a-line-feed-inside-a-literal',
      "concat('a\tb\r\nc', {d})",
      "concat('a\tb\r\nc',{d})",
    ],
    ['white-space-inside-braced-references', '{a b} + {c d}', '{a b}+{c d}'],
    ['a-no-break-space-stays', `{a} +${NBSP}{b}`, `{a}+${NBSP}{b}`],
    ['an-unclosed-quote-opens-no-literal', "concat('a b, c)", "concat('ab,c)"],
    ['the-empty-text', '', ''],
    // The next two rows pin what the helper does with a comment, not a reading of the grammar, since its only caller hands it
    // its text with the comments blanked and refuses a text that held one: the white space inside a comment goes like any
    // other, and a quote inside one pairs with a later quote and keeps the white space between them.
    ['white-space-inside-a-comment-goes', 'now() /* a b */', 'now()/*ab*/'],
    [
      'a-quote-inside-a-comment-pairs-with-a-later-quote',
      "now() /* it's */ + 'x'",
      "now()/*it's */ + 'x'",
    ],
  ])('%s', (_id, text, compact) => {
    expect(tokens.withoutWhiteSpaceBetweenTokens(text)).toBe(compact);
  });
});

describe('reference readers: names as the token reads them', () => {
  it.each<[string, string[], string[]]>([
    ['concat({Brand}, ${Region}, {Brand})', ['Brand', 'Brand'], ['Region']],
    ["concat({Brand}, '{x}', '${y}')", ['Brand'], []],
    ["concat('{', {Brand's Line}, '}')", ["Brand's Line"], []],
    // This library reads a braced name to the first closing brace that no backslash escapes, an opening
    // brace included.
    ['concat({a + {Brand}, ${a + ${Region})', ['a + {Brand'], ['a + ${Region']],
    ['concat({}, ${})', [], []],
    // Names come back decoded: \} is a closing brace and \\ one backslash; any other backslash is itself.
    ['{a\\}b} + ${p}', ['a}b'], ['p']],
    ['concat({a\\\\}, {a\\b})', ['a\\', 'a\\b'], []],
    // The escape takes the first closing brace, so the name runs to the next one.
    ['{a\\} + {b}', ['a} + {b'], []],
    // $name and $aws:name are parameter references too.
    ['$name + {b} + $aws:user', ['b'], ['name', 'aws:user']],
    ["concat('$x', {y}, $z)", ['y'], ['z']],
    // No reference inside a comment is read.
    ['{a} /* {b} */ + {c}', ['a', 'c'], []],
    ['concat({a}, // {b}\n{c})', ['a', 'c'], []],
    ['${p} // ${q} $r', [], ['p']],
    // Not confirmed against the service: a carriage return ends a line comment as a line feed does, U+2028 and U+2029 do not.
    ['concat({a}, // {b}\r{c})', ['a', 'c'], []],
    ['concat({a}, // {b}\r\n{c})', ['a', 'c'], []],
    [`concat({a}, // {b}${LS}{c})`, ['a'], []],
    ['${p} // ${q}' + PS + '$r', [], ['p']],
    // A block comment that is never closed is read to the end of the text, so no reference after its opener is read.
    ['{a} /* {b}', ['a'], []],
    ['${p} + {a} /* ${q} {b}', ['a'], ['p']],
    ['{a} /* {b} */ + {c} /* {d}', ['a', 'c'], []],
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

describe('a comment opener, a quote or a dollar sign is part of the literal, name or comment it stands in', () => {
  // TOKEN takes whichever token starts first, so the // of a URL inside a string literal, and a // or a $ inside braces, are
  // part of the literal or the name: no comment starts there and no parameter is read. A $name outside braces is a parameter.
  const url = "concat('https://example.com/?r=', ${Region}, {id})";
  it.each<[string, string[], string[], string, string]>([
    [url, ['id'], ['Region'], `concat(${L}, \${Region}, {id})`, `concat(${L}, ${R}, ${R})`],
    ["concat('https://x/', {id})", ['id'], [], `concat(${L}, {id})`, `concat(${L}, ${R})`],
    ['{a//b} + {c}', ['a//b', 'c'], [], '{a//b} + {c}', `${R} + ${R}`],
    ['{a // b} + {c}', ['a // b', 'c'], [], '{a // b} + {c}', `${R} + ${R}`],
    ['{Cost $USD} * $rate', ['Cost $USD'], ['rate'], '{Cost $USD} * $rate', `${R} * ${R}`],
    ["concat('price in $USD', {Cost})", ['Cost'], [], `concat(${L}, {Cost})`, `concat(${L}, ${R})`],
  ])('%s', (text, columns, parameters, literalsMasked, masked) => {
    expect(tokens.blankComments(text)).toBe(text);
    expect(ExpressionTokens.columnReferences(text)).toEqual(columns);
    expect(ExpressionTokens.parameterReferences(text)).toEqual(parameters);
    expect(ExpressionTokens.maskStringLiterals(text)).toBe(literalsMasked);
    expect(tokens.maskReferencesAndLiterals(text)).toBe(masked);
  });

  // Whichever comment opens first owns the text up to its end, so an apostrophe, a // or a /* inside it is comment text and
  // the code after the comment is read.
  it.each<[string, string, string]>([
    [
      "{a} // it's\n+ {b} + 'x'",
      `{a}${' '.repeat(8)}\n+ {b} + 'x'`,
      `{a}${' '.repeat(8)}\n+ {b} + ${L}`,
    ],
    ['{a} /* // */ + {b}', `{a}${' '.repeat(10)}+ {b}`, `{a}${' '.repeat(10)}+ {b}`],
    ['{a} // /*\n+ {b}', `{a}${' '.repeat(6)}\n+ {b}`, `{a}${' '.repeat(6)}\n+ {b}`],
  ])('%j', (text, blanked, literalsMasked) => {
    expect(tokens.blankComments(text)).toBe(blanked);
    expect(ExpressionTokens.columnReferences(text)).toEqual(['a', 'b']);
    expect(ExpressionTokens.parameterReferences(text)).toEqual([]);
    expect(ExpressionTokens.maskStringLiterals(text)).toBe(literalsMasked);
  });

  // The same shapes with a dollar sign before each brace: each reference is a parameter, and a rename leaves it as it is.
  it.each<[string, string[]]>([
    ["concat('https://x/', ${id})", ['id']],
    ['${a // b} + ${c}', ['a // b', 'c']],
    ["${a} // it's\n+ ${b} + 'x'", ['a', 'b']],
    ['${a} /* // */ + ${b}', ['a', 'b']],
    ['${a} // /*\n+ ${b}', ['a', 'b']],
  ])('%j as parameters', (text, parameters) => {
    expect(ExpressionTokens.parameterReferences(text)).toEqual(parameters);
    expect(ExpressionTokens.columnReferences(text)).toEqual([]);
    expect(ExpressionTokens.parameterReferences(ExpressionTokens.maskStringLiterals(text))).toEqual(
      parameters,
    );
    const renames = { id: 'ID', 'a // b': 'x', a: 'A', b: 'B', c: 'C' };
    expect(ExpressionTokens.renameReferences(text, renames)).toBe(text);
  });

  // renameReferences renames the {name} references alone: a parameter and a literal keep their text, whatever the table holds.
  it.each<[string, { [from: string]: string }, string]>([
    [url, { id: 'ID', Region: 'Area' }, "concat('https://example.com/?r=', ${Region}, {ID})"],
    ["concat('https://x/', {id})", { id: 'ID' }, "concat('https://x/', {ID})"],
    ['{a//b} + {c}', { 'a//b': 'x//y', c: 'd' }, '{x//y} + {d}'],
    ['{a // b} + {c}', { 'a // b': 'x', c: 'd' }, '{x} + {d}'],
    ['{Cost $USD} * $rate', { 'Cost $USD': 'Cost $EUR', rate: 'r' }, '{Cost $EUR} * $rate'],
    [
      "concat('price in $USD', {Cost})",
      { Cost: 'Price', USD: 'x' },
      "concat('price in $USD', {Price})",
    ],
    // a comment is copied as written, and the references after it are renamed
    ["{a} // it's\n+ {b} + 'x'", { a: 'A', b: 'B' }, "{A} // it's\n+ {B} + 'x'"],
    ['{a} /* // */ + {b}', { a: 'A', b: 'B' }, '{A} /* // */ + {B}'],
    ['{a} // /*\n+ {b}', { a: 'A', b: 'B' }, '{A} // /*\n+ {B}'],
  ])('renameReferences(%s, %j) is %s', (text, renames, renamed) => {
    expect(ExpressionTokens.renameReferences(text, renames)).toBe(renamed);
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

  it('counts an opening brace that no closing brace follows as stray, and one before a closing brace as part of a name', () => {
    expect(stray('{a')).toEqual({ empty: [], leftover: 'unbalanced' });
    expect(stray('{a{')).toEqual({ empty: [], leftover: 'unbalanced' });
    expect(stray('}{')).toEqual({ empty: [], leftover: 'misplaced' });
    expect(stray('{a} }')).toEqual({ empty: [], leftover: 'unbalanced' });
    // {{} is one reference, named "{", and the last closing brace is left over
    expect(stray('{{}}')).toEqual({ empty: [], leftover: 'unbalanced' });
  });

  it('counts no brace inside a comment', () => {
    expect(stray('{a} /* } */')).toEqual({ empty: [], leftover: undefined });
    // a block comment that is never closed is read to the end of the text
    expect(stray('{a} /* }')).toEqual({ empty: [], leftover: undefined });
  });

  it('names a leftover closing brace that a backslash escapes, whatever the brace count would say', () => {
    // This library reads a backslash before a closing brace as that brace, so in {a\} no brace closes the
    // name. The leftover names the escape when a closing brace after an odd run of backslashes follows an opening brace that
    // is left open.
    expect(stray('{a\\}')).toEqual({ empty: [], leftover: 'escaped' });
    expect(stray('{a\\}b')).toEqual({ empty: [], leftover: 'escaped' });
    expect(stray('1 + {a\\}')).toEqual({ empty: [], leftover: 'escaped' });
    // by count alone this text has unbalanced braces
    expect(stray('{a\\} + {b')).toEqual({ empty: [], leftover: 'escaped' });
    // three backslashes: the first two are one backslash and the third escapes the brace
    expect(stray('{a\\\\\\}')).toEqual({ empty: [], leftover: 'escaped' });
    expect(stray('{} + {a\\}')).toEqual({ empty: ['{}'], leftover: 'escaped' });
  });

  it('keeps unbalanced and misplaced where no brace that a backslash escapes follows an opening brace left open', () => {
    // the escape takes the first closing brace, and the next one closes the one reference, named "a} + {b"
    expect(stray('{a\\} + {b}')).toEqual({ empty: [], leftover: undefined });
    // With no opening brace in the text, strayBraces never runs its escape test, so a closing brace is a plain leftover whether
    // one backslash or two stand before it: these two rows pin the missing opening brace, not a reading of the backslashes.
    expect(stray('1 + \\}')).toEqual({ empty: [], leftover: 'unbalanced' });
    expect(stray('1 + \\\\}')).toEqual({ empty: [], leftover: 'unbalanced' });
    // With an opening brace before them, two backslashes are one backslash and leave the closing brace after them unescaped,
    // so the tokenizer closes the reference {a\\}, named a\, there, and the brace after the reference is left over.
    expect(stray('{a\\\\} }')).toEqual({ empty: [], leftover: 'unbalanced' });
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

describe('the reference readers on texts near the length limit', () => {
  // A plain read with the reference pattern would scan from every opening brace that no closing brace follows to the end of
  // the text, so a text full of such braces would cost the square of its length; every reader goes through tokenMatches,
  // which reads the text in linear time. The texts of that shape and the texts of comment openers are also read at a quarter of their
  // length: the whole may cost at most LINEAR_RATIO_LIMIT times as much CPU time as the quarter, which is what shows the work
  // is linear. Every row is held under CPU_CEILING_SECONDS, checked once the readers return: Jest cannot interrupt a
  // synchronous call, so the ceiling reports a slow finish and does not stop a hang. The bounds are read in CPU time, which a
  // loaded runner moves far less than wall time; the margin of LINEAR_RATIO_LIMIT above 4 covers what still moves it, such as
  // the cache misses of a descheduled run.
  interface Row {
    readonly what: string;
    readonly text: string;
    readonly columns: string[];
    readonly masked: string;
    readonly literalsMasked: string;
    readonly renamed: string;
  }
  /** Every reader, once, over `text`. */
  const readAll = (text: string): void => {
    ExpressionTokens.columnReferences(text);
    ExpressionTokens.parameterReferences(text);
    ExpressionTokens.maskStringLiterals(text);
    ExpressionTokens.renameReferences(text, { a: 'b' });
    tokens.maskReferencesAndLiterals(text);
  };
  /** What each reader gives for the row's text. */
  const expectReads = ({ text, columns, masked, literalsMasked, renamed }: Row): void => {
    expect(ExpressionTokens.columnReferences(text)).toEqual(columns);
    expect(ExpressionTokens.parameterReferences(text)).toEqual([]);
    expect(ExpressionTokens.maskStringLiterals(text)).toBe(literalsMasked);
    expect(ExpressionTokens.renameReferences(text, { a: 'b' })).toBe(renamed);
    expect(tokens.maskReferencesAndLiterals(text)).toBe(masked);
  };
  /** The readers over `text` cost at most LINEAR_RATIO_LIMIT times what they cost over `quarter`, and less than the ceiling. */
  const expectLinear = (quarter: string, text: string): void => {
    const [small, large] = leastCpuSeconds([() => readAll(quarter), () => readAll(text)]);
    expect(large).toBeLessThan(CPU_CEILING_SECONDS);
    expect(large / Math.max(small, 0.001)).toBeLessThanOrEqual(LINEAR_RATIO_LIMIT);
  };
  /** `count` repeats of `unit`, which hold no reference, no literal and no comment: every mask and the rename give it back. */
  const noTokens = (what: string, unit: string, count: number) => {
    const text = unit.repeat(count);
    const row: Row = { what, text, columns: [], masked: text, literalsMasked: text, renamed: text };
    return { ...row, quarter: unit.repeat(Math.floor(count / 4)) };
  };

  it.each([
    noTokens('an opening brace, 250,000 times', '{', 250_000),
    noTokens('an opening brace, a letter and a backslash, 83,333 times', '{a\\', 83_333),
    noTokens('a dollar sign and an opening brace, 125,000 times', '${', 125_000),
    noTokens('an opening brace and an escaped closing brace, 83,333 times', '{\\}', 83_333),
  ])('$what, in linear time', (row) => {
    expectReads(row);
    expectLinear(row.quarter, row.text);
  });

  it.each<Row>([
    {
      // one reference: its name is every opening brace but the first
      what: 'an opening brace, 249,999 times, and one closing brace',
      text: '{'.repeat(249_999) + '}',
      columns: ['{'.repeat(249_998)],
      masked: R,
      literalsMasked: '{'.repeat(249_999) + '}',
      renamed: '{'.repeat(249_999) + '}',
    },
    {
      what: 'a reference and a plus sign, 41,666 times',
      text: '{a} + '.repeat(41_666),
      columns: Array.from({ length: 41_666 }, () => 'a'),
      masked: `${R} + `.repeat(41_666),
      literalsMasked: '{a} + '.repeat(41_666),
      renamed: '{b} + '.repeat(41_666),
    },
  ])('$what, within the CPU ceiling', (row) => {
    expectReads(row);
    expect(cpuSeconds(() => readAll(row.text))).toBeLessThan(CPU_CEILING_SECONDS);
  });

  it('a slash and a star, 125,000 times, in linear time', () => {
    const text = '/*'.repeat(125_000);
    expect(ExpressionTokens.columnReferences(text)).toEqual([]);
    expect(ExpressionTokens.parameterReferences(text)).toEqual([]);
    expect(ExpressionTokens.renameReferences(text, { a: 'b' })).toBe(text);
    // the text holds no reference and no literal, and a comment is blanked to spaces of its own length
    expect(ExpressionTokens.maskStringLiterals(text)).toHaveLength(text.length);
    expect(tokens.maskReferencesAndLiterals(text)).toHaveLength(text.length);
    expectLinear('/*'.repeat(31_250), text);
  });

  it('a slash, a star and a space, 83,333 times, one block comment that never closes, in linear time', () => {
    // No star is followed by a slash, so the first opener never closes: the comment scan stops there and reads the rest of the
    // text as that comment. A scan that went on to each later opener would search to the end of the text from every one.
    const text = '/* '.repeat(83_333);
    expect(tokens.unterminatedComment(text)).toBe(0);
    expect(ExpressionTokens.columnReferences(text)).toEqual([]);
    expect(ExpressionTokens.parameterReferences(text)).toEqual([]);
    expect(ExpressionTokens.renameReferences(text, { a: 'b' })).toBe(text);
    // the whole text is the one comment, blanked to spaces of its own length
    expect(ExpressionTokens.maskStringLiterals(text)).toBe(' '.repeat(text.length));
    expect(tokens.maskReferencesAndLiterals(text)).toBe(' '.repeat(text.length));
    expectLinear('/* '.repeat(20_833), text);
  });
});

describe('tokenMatches reads what TOKEN matches', () => {
  // tokenMatches runs no pattern: a scan of its own finds the tokens, and for every text it must give the list that TOKEN gives.
  // The oracle is TOKEN itself, run straight on the text, which costs little on the short texts of this block. Each case collects
  // the texts on which the two lists differ, five at most, so that a failure prints the first of them.
  const byPattern = (text: string): tokens.TokenMatch[] =>
    Array.from(text.matchAll(tokens.TOKEN), (m) => ({
      index: m.index,
      text: m[0],
      reference: m[1] !== undefined,
    }));
  /** The first five of `texts` on which the scan and the pattern give different lists, compared as JSON. */
  const firstMismatches = (texts: readonly string[]): string[] => {
    const out: string[] = [];
    for (const text of texts) {
      if (JSON.stringify(tokens.tokenMatches(text)) !== JSON.stringify(byPattern(text))) {
        out.push(text);
        if (out.length === 5) break;
      }
    }
    return out;
  };
  // The 13 characters that every token and every near miss is made of: the two braces, a backslash, a dollar sign, both quotes,
  // the letters of "aws", a colon, an underscore, a digit and a space.
  const ALPHABET = ['{', '}', '\\', '$', "'", '"', 'a', 'w', 's', ':', '_', '1', ' '];
  /** Every string of length 0 to `maxLength` over ALPHABET. */
  const everyString = (maxLength: number): string[] => {
    const out: string[] = [];
    for (let length = 0; length <= maxLength; length++) {
      for (let n = 0; n < ALPHABET.length ** length; n++) {
        let text = '';
        let rest = n;
        for (let k = 0; k < length; k++) {
          text += ALPHABET[rest % ALPHABET.length];
          rest = Math.floor(rest / ALPHABET.length);
        }
        out.push(text);
      }
    }
    return out;
  };
  /** A seeded generator of numbers from 0 up to but not including 1 (mulberry32), so that every run reads the same texts. */
  const mulberry32 = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), state | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  it('reads every text of the grammar corpus, as written and with its markers read', () => {
    const source = readFileSync(join(__dirname, 'grammar-corpus.json'), 'utf8');
    const { cases } = JSON.parse(source) as { cases: { text: string }[] };
    // a marker is <U+, four to six upper-case hexadecimal digits and >, and stands for that code point
    const marker = /<U\+([0-9A-F]{4,6})>/g;
    const markersRead = (text: string): string =>
      text.replace(marker, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)));
    const texts = cases.flatMap(({ text }) => [text, markersRead(text)]);
    // the corpus holds 363 cases: a corpus that failed to load would read no text and pass
    expect(texts).toHaveLength(363 * 2);
    expect(firstMismatches(texts)).toEqual([]);
  });

  it('reads every string of up to four of those characters', () => {
    const texts = everyString(4);
    expect(texts).toHaveLength(30_941);
    expect(firstMismatches(texts)).toEqual([]);
  });

  it('reads 20,000 seeded random texts made of those characters and of longer pieces of tokens', () => {
    const pieces = [...ALPHABET, 'aws:', '$aws:', '${', '{{', '\\}', '\\\\', "\\'", '\\"'];
    const random = mulberry32(20261211);
    const texts = Array.from({ length: 20_000 }, () => {
      let text = '';
      for (let count = 1 + Math.floor(random() * 48); count > 0; count--) {
        text += pieces[Math.floor(random() * pieces.length)];
      }
      return text;
    });
    expect(firstMismatches(texts)).toEqual([]);
  });
});

describe('tokenMatches on long texts of the shapes a pattern would scan again, in linear time', () => {
  // A pattern run on a text goes to the end of the text from every opening brace that no closing brace follows, so a text of such
  // braces costs the square of its length. tokenMatches looks for each closing brace and each closing quote only forward from the
  // last one it found, so it reads each stretch of the text once. The rows are texts of the shapes where that matters: an opening
  // brace that no closing brace follows, a closing brace that a backslash escapes, a quote that never closes, braces and quotes
  // that follow one another, and each of them with one closing brace or quote at the end, which makes the whole text one token.
  // The tokens of each shape are written out from the shape; no pattern is run on a long text. Each text is also read at a
  // quarter of its length: the whole may cost at most LINEAR_RATIO_LIMIT times as much CPU time as the quarter, which is what
  // shows the work is linear, and less than CPU_CEILING_SECONDS, as in the block above.
  interface LongRow {
    readonly what: string;
    /** What the text starts with before the repeated unit: the opening quote of the rows with a quote that may never close. */
    readonly head?: string;
    readonly unit: string;
    readonly count: number;
    readonly tail?: string;
    /** The tokens the shape gives for the whole text. */
    readonly expected: (whole: string) => tokens.TokenMatch[];
  }
  const none = (): tokens.TokenMatch[] => [];
  const wholeReference = (whole: string): tokens.TokenMatch[] => [
    { index: 0, text: whole, reference: true },
  ];
  const wholeLiteral = (whole: string): tokens.TokenMatch[] => [
    { index: 0, text: whole, reference: false },
  ];
  const rows: LongRow[] = [
    // No closing brace: nothing is read. With one at the end, the name is everything between the first opening brace and it.
    {
      what: 'two opening braces, 125,000 times',
      unit: '{{',
      count: 125_000,
      expected: none,
    },
    {
      what: 'two opening braces, 124,999 times, and a closing brace',
      unit: '{{',
      count: 124_999,
      tail: '}',
      expected: wholeReference,
    },
    {
      what: 'a dollar sign and an opening brace, 125,000 times',
      unit: '${',
      count: 125_000,
      expected: none,
    },
    {
      what: 'a dollar sign and an opening brace, 124,999 times, and a closing brace',
      unit: '${',
      count: 124_999,
      tail: '}',
      expected: wholeReference,
    },
    // Each closing brace inside a unit is escaped by the backslash before it, so only a closing brace at the end can close a name.
    {
      what: 'an opening brace and an escaped closing brace, 83,333 times',
      unit: '{\\}',
      count: 83_333,
      expected: none,
    },
    {
      what: 'an opening brace and an escaped closing brace, 83,332 times, and a closing brace',
      unit: '{\\}',
      count: 83_332,
      tail: '}',
      expected: wholeReference,
    },
    // A backslash before an opening brace escapes nothing: with a closing brace at the end, the reference starts at the first
    // opening brace, at index 1.
    {
      what: 'a backslash and an opening brace, 125,000 times',
      unit: '\\{',
      count: 125_000,
      expected: none,
    },
    {
      what: 'a backslash and an opening brace, 124,999 times, and a closing brace',
      unit: '\\{',
      count: 124_999,
      tail: '}',
      expected: (whole) => [{ index: 1, text: whole.slice(1), reference: true }],
    },
    // The opening quote is the one quote no backslash precedes, and every quote after it is escaped: a literal that never
    // closes. With an unescaped quote at the end the whole text is one literal.
    {
      what: 'a single quote and 124,999 escaped single quotes',
      head: "'",
      unit: "\\'",
      count: 124_999,
      expected: none,
    },
    {
      what: 'a single quote, 124,998 escaped single quotes, and a closing single quote',
      head: "'",
      unit: "\\'",
      count: 124_998,
      tail: "'",
      expected: wholeLiteral,
    },
    {
      what: 'a double quote and 124,999 escaped double quotes',
      head: '"',
      unit: '\\"',
      count: 124_999,
      expected: none,
    },
    {
      what: 'a double quote, 124,998 escaped double quotes, and a closing double quote',
      head: '"',
      unit: '\\"',
      count: 124_998,
      tail: '"',
      expected: wholeLiteral,
    },
    // No closing brace: each pair of quotes is a literal that holds one opening brace, the k-th at index 1 + 4k. With one at the
    // end the first opening brace reads the whole text as one name.
    {
      what: 'an opening brace and a single quote, 125,000 times',
      unit: "{'",
      count: 125_000,
      expected: () =>
        Array.from({ length: 62_500 }, (_, k) => ({
          index: 1 + 4 * k,
          text: "'{'",
          reference: false,
        })),
    },
    {
      what: 'an opening brace and a single quote, 124,999 times, and a closing brace',
      unit: "{'",
      count: 124_999,
      tail: '}',
      expected: wholeReference,
    },
  ];

  it.each(rows)('$what, in linear time', ({ head = '', unit, count, tail = '', expected }) => {
    const text = head + unit.repeat(count) + tail;
    const quarter = head + unit.repeat(Math.floor(count / 4)) + tail;
    expect(tokens.tokenMatches(text)).toEqual(expected(text));
    const [small, large] = leastCpuSeconds([
      () => tokens.tokenMatches(quarter),
      () => tokens.tokenMatches(text),
    ]);
    expect(large).toBeLessThan(CPU_CEILING_SECONDS);
    expect(large / Math.max(small, 0.001)).toBeLessThanOrEqual(LINEAR_RATIO_LIMIT);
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
