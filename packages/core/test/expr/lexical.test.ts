// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError, ExpressionTypeError, ParseError } from '../../src/errors'; // TypeScript-only: not on the package root
import { QsType } from '../../src/types';
import {
  ComparisonMode,
  DatePart,
  Expressions,
  Field,
  Keyword,
  Level,
  Lit,
  LitType,
  Param,
  Period,
  SortDirection,
  TypeInference,
  UnaryOp,
} from '../../src/expr';
import * as tokens from '../../src/expr/tokens'; // the module-internal helpers
import { CPU_CEILING_SECONDS, LINEAR_RATIO_LIMIT, cpuTimed, leastCpuSeconds } from './cpu-time';
import { thrownBy } from './thrown-by';

// The lexical items of QuickSight's expression grammar: number exponents and suffixes, line comments and the block comment that
// is never closed, the two escapes of a string literal, the two escapes of a name inside braces and the opening brace a name may
// hold, and the parameter forms $name and $aws:name. What a text parses to, its tree or its first diagnostic, is pinned in
// grammar-corpus.json; this file pins what a corpus cannot say: the nodes' types, values and rendered text, the token and
// comment helpers, the cost of a long text, the type check's reading of a parameter, and, in one describe of their own, the
// readings not confirmed against the service.

// Unicode's line breaks other than a carriage return and a line feed, none of which ends a line comment: a vertical tab, a form
// feed, the next-line character U+0085, the line separator and the paragraph separator.
const VT = String.fromCodePoint(0x0b);
const FF = String.fromCodePoint(0x0c);
const NEL = String.fromCodePoint(0x85);
const LS = String.fromCodePoint(0x2028);
const PS = String.fromCodePoint(0x2029);

// What the note of a refused keyword word says, written out whole: for a date-part token, that it is written quoted; for a sort
// direction, where it counts, which is only after an item of a list in square brackets; for every other word, the spellings that
// count, quoted; and for each, how a column of that name is written.
const SORT_WORDS: string[] = Object.values(SortDirection);
const DATE_PART_WORDS: string[] = Object.values(DatePart);
const noteOf = (spelled: string, word: string): string => {
  const braced = `a column named ${spelled} is written {${spelled}}`;
  if (DATE_PART_WORDS.includes(word)) return `a date part is written quoted, '${word}'; ${braced}`;
  if (SORT_WORDS.includes(word)) {
    return `'${spelled}' is a keyword only as '${word}', after an item of a list in square brackets; ${braced}`;
  }
  return `'${spelled}' is a keyword only as '${word}' or '${word.toLowerCase()}'; ${braced}`;
};

describe('number literals', () => {
  it.each<[string, LitType, number]>([
    ['1e5', LitType.DECIMAL, 100000],
    ['1.5e-3', LitType.DECIMAL, 0.0015],
    ['12e0', LitType.DECIMAL, 12],
    ['5d', LitType.DECIMAL, 5],
    ['5u', LitType.INTEGER, 5],
    ['.5', LitType.DECIMAL, 0.5],
    ['1.', LitType.DECIMAL, 1],
    ['1.5d', LitType.DECIMAL, 1.5],
    ['.5d', LitType.DECIMAL, 0.5],
    ['-1e5', LitType.DECIMAL, -100000],
    ['-5d', LitType.DECIMAL, -5],
    ['12', LitType.INTEGER, 12],
    ['1.0', LitType.DECIMAL, 1],
  ])('reads %s as a %s of value %s, rendered as written', (text, litType, value) => {
    // A dot, an exponent or a d suffix makes a decimal; a u suffix, like no suffix, leaves an integer.
    const lit = Lit._fromNumberText(text);
    expect([lit.litType, lit.value, lit.render()]).toEqual([litType, value, text]);
  });

  it.each<[string, number]>([
    ['1e5', 100000],
    ['1.5e-3', 0.0015],
    ['5d', 5],
    ['5u', 5],
    ['.5d', 0.5],
    ['-5d', -5],
    ['0e5', 0],
    ['0d', 0],
  ])('takes the value of %s without its suffix letter: %s', (text, value) => {
    expect(Lit._numberValue(text)).toBe(value);
  });

  // toThrow with an error object whose class is not Error itself checks that the thrown value is an instance of that class, as
  // well as its message; the check by class alone stays for its failure report, which names both classes. Callers catch by type.
  it.each(['1e+5', '.5e3', '5x', '1e', '1e-', '5dx', '5ud', 'e5', '1e5e5', '1e5.5', '1.5.5', ''])(
    'refuses %j as a number text, with an ExpressionError',
    (text) => {
      const read = () => Lit._fromNumberText(text);
      expect(read).toThrow(ExpressionError);
      expect(read).toThrow(new ExpressionError(`'${text}' is not a number literal`));
    },
  );

  it('refuses a number text past the finite range, with an ExpressionError', () => {
    for (const text of ['1e999', '-1e999']) {
      const read = () => Lit._fromNumberText(text);
      expect(read).toThrow(ExpressionError);
      expect(read).toThrow(new ExpressionError(`A number literal must be finite, got ${text}`));
    }
  });

  it('builds a number from a JavaScript value in the text JavaScript writes, an exponent with a minus sign included, and refuses an exponent with a plus sign', () => {
    // JavaScript writes 1e-7 with an exponent, a number text the grammar reads as a decimal, and 1e21 as 1e+21, which the
    // exponent grammar has no place for.
    const small = Lit.numValue(1e-7);
    expect([small.litType, small.render()]).toEqual([LitType.DECIMAL, '1e-7']);
    expect(Lit.numValue(1e5).render()).toBe('100000');
    expect(() => Lit.numValue(1e21)).toThrow(ExpressionError);
    expect(() => Lit.numValue(1e21)).toThrow(/plain decimal form/);
  });

  // The grammar corpus holds the trees of four of these texts: -1e5 and -5d, each the folded literal's own text, and -0e5 and
  // -0d, each a negation kept over a zero. The rows below hold the rest: each folded literal's type and value, the text of the
  // three folds the corpus has no case for, and, for -0u as well, the value under the kept negation and the text it renders.
  it.each<[string, LitType, number]>([
    ['-1e5', LitType.DECIMAL, -100000],
    ['-1.5e-3', LitType.DECIMAL, -0.0015],
    ['-5d', LitType.DECIMAL, -5],
    ['-5u', LitType.INTEGER, -5],
    ['- 5d', LitType.DECIMAL, -5],
  ])(
    'gives the literal that %s folds into the type %s and the value %s',
    (text, litType, value) => {
      const lit = Expressions.parse(text) as Lit;
      expect([lit.litType, lit.value]).toEqual([litType, value]);
    },
  );

  // The minus is part of the folded literal's text, and a space between the minus and the number is not.
  it.each<[string, string]>([
    ['-1.5e-3', '-1.5e-3'],
    ['-5u', '-5u'],
    ['- 5d', '-5d'],
  ])('renders the literal that %s folds into as %s', (text, rendered) => {
    expect(Expressions.parse(text).render()).toBe(rendered);
  });

  it.each(['-0e5', '-0d', '-0u'])(
    'reads the number under the negation in %s as the value 0, and renders the negation as written',
    (text) => {
      const negation = Expressions.parse(text) as UnaryOp;
      expect((negation.x as Lit).value).toBe(0);
      expect(negation.render()).toBe(text);
    },
  );

  it('renders a parsed number as written', () => {
    expect(Expressions.parse('{a} * 1e5 + 5d').render()).toBe('(({a} * 1e5) + 5d)');
  });

  it.each<[string, QsType]>([
    ['5u', QsType.INTEGER],
    ['-5u', QsType.INTEGER],
    ['5d', QsType.DECIMAL],
    ['1e5', QsType.DECIMAL],
  ])('types %s as %s', (text, type) => {
    expect(new TypeInference().infer(Expressions.parse(text), [], [])).toBe(type);
  });
});

describe('string literals', () => {
  // The two escapes of a string literal, a backslash before a backslash and a backslash before the literal's own quote, and the
  // reading of any other backslash as an ordinary character are this library's choice, not confirmed against the service.
  it.each<[string, string]>([
    ['a\\b', "'a\\\\b'"],
    ["it's", "'it\\'s'"],
    ["\\'", "'\\\\\\''"],
    ['\\', "'\\\\'"],
    ['C:\\temp', "'C:\\\\temp'"],
    ['say \\"hi\\"', '\'say \\\\"hi\\\\"\''],
    ['say "hi"', `'say "hi"'`],
    ['', "''"],
  ])(
    'Lit.strValue(%j) writes %s, a backslash doubled and a quote after a backslash, and reads back',
    (value, rendered) => {
      expect(Lit.strValue(value).render()).toBe(rendered);
      const read = Expressions.parse(rendered) as Lit;
      expect([read.litType, read.value]).toEqual([LitType.STRING, value]);
    },
  );

  it('refuses a control character, and lists only it, not the backslash before it, as having no documented escape', () => {
    const tab = String.fromCharCode(0x09);
    const write = () => Lit.strValue(`a\\${tab}b`);
    expect(write).toThrow(ExpressionError);
    expect(write).toThrow(
      new ExpressionError(
        '"a\\\\\\tb" cannot be written as a QuickSight string literal: it contains ["\\t"], for which no escape is documented.',
      ),
    );
  });

  // The node tests hold the other refused characters (a line feed, DEL, a C1 control, the two separators and a lone
  // surrogate); these are the two they do not cover.
  it.each<[string, number]>([
    ['a tab', 0x09],
    ['a carriage return', 0x0d],
  ])('refuses %s, for which no escape is documented, with an ExpressionError', (_what, code) => {
    const write = () => Lit.strValue(`a${String.fromCharCode(code)}b`);
    expect(write).toThrow(ExpressionError);
    expect(write).toThrow(/cannot be written as a QuickSight string literal/);
  });
});

/** Every string of length 0 to 5 over the characters a, a backslash, a closing brace and an opening brace: 1,365 strings. */
function shortStrings(): string[] {
  const alphabet = ['a', '\\', '}', '{'];
  const all = [''];
  let frontier = [''];
  for (let length = 1; length <= 5; length++) {
    frontier = frontier.flatMap((s) => alphabet.map((c) => s + c));
    all.push(...frontier);
  }
  return all;
}

describe('names inside braces', () => {
  // QuickSight's expression grammar ends a braced name at the first closing brace that no backslash escapes: a backslash before
  // a closing brace or before a backslash is an escape, and any other backslash, like an opening brace, is a name character.
  // That those two are the escapes is this library's choice, not confirmed against the service.
  // What escapeName writes for a name is pinned in its own table below; these rows pin that every name reads back.
  const NAMES: string[] = [
    'Sales',
    "Brand's Line",
    'a}b',
    'a\\b',
    'a\\',
    'a\\\\b',
    'a\\}b',
    '\\\\',
    '}',
    '\\',
    'a{b',
    '{',
    '{}',
    '\\{',
    '{\\',
    '{a',
    'a{',
    '{{',
    '}}',
    '\\}',
    'a\\{b',
    'C:\\temp',
    'x\\',
    'a b, \'c\' "d" (e)',
    'x\\y\\}z\\',
    ' \\ } ',
    "Brand's \\ Line",
    '$x',
    'aws:user',
  ];

  it.each(NAMES)(
    'Field(%j) writes its escaped name in braces, which reads back as one reference to the same field',
    (name) => {
      const rendered = new Field(name).render();
      expect(rendered).toBe(`{${tokens.escapeName(name)}}`);
      const read = Expressions.parse(rendered) as Field;
      expect(read).toBeInstanceOf(Field);
      expect([read.name, read.render()]).toEqual([name, rendered]);
      expect(tokens.referenceName(rendered)).toBe(name);
      expect(tokens.maskReferencesAndLiterals(`${rendered} + 1`)).toBe(
        `${tokens.REFERENCE_PLACEHOLDER} + 1`,
      );
    },
  );

  // A dollar-braced name that needs an escape is a reading not confirmed against the service, pinned once below; every other name
  // reads back as a parameter the way it does as a field.
  it.each(NAMES.filter((name) => tokens.escapeName(name) === name))(
    'Param(%j) writes the name dollar-braced as it is, which reads back to the same parameter',
    (name) => {
      const rendered = new Param(name).render();
      expect(rendered).toBe('${' + name + '}');
      const read = Expressions.parse(rendered) as Param;
      expect(read).toBeInstanceOf(Param);
      expect([read.name, read.render()]).toEqual([name, rendered]);
      expect(tokens.referenceName(rendered)).toBe(name);
    },
  );

  it('reads back every name it escapes: the names above, and each of the 1,365 strings of length 0 to 5 over a, a backslash and the two braces', () => {
    expect(NAMES.filter((name) => tokens.unescapeName(tokens.escapeName(name)) !== name)).toEqual(
      [],
    );
    const strings = shortStrings();
    expect([strings.length, new Set(strings).size]).toEqual([1365, 1365]);
    expect(strings.filter((s) => tokens.unescapeName(tokens.escapeName(s)) !== s)).toEqual([]);
    // The parser reads each non-empty one back as the field it names.
    const unread = strings
      .filter((s) => s.length > 0)
      .filter((s) => {
        const { expr } = Expressions.parseWithDiagnostics(new Field(s).render());
        return !(expr instanceof Field) || expr.name !== s;
      });
    expect(unread).toEqual([]);
  });

  it('renders a parsed tree with each reference spelled the way it reads back', () => {
    expect(Expressions.parse('{a\\}b} = $c').render()).toBe('{a\\}b} = ${c}');
    expect(Expressions.parse('{a\\\\b} + {c\\\\}').render()).toBe('({a\\b} + {c\\\\})');
    expect(Expressions.parse('{a{b} + {c}').render()).toBe('({a{b} + {c})');
  });
});

describe('escapeName and referenceName', () => {
  it.each<[string, string]>([
    ['Sales', 'Sales'],
    ['a}b', 'a\\}b'],
    ['a\\b', 'a\\b'],
    ['a\\', 'a\\\\'],
    ['a\\\\b', 'a\\\\\\b'],
    ['a\\}b', 'a\\\\\\}b'],
    ['\\\\', '\\\\\\\\'],
    ['}', '\\}'],
    ['\\', '\\\\'],
    ['a{b', 'a{b'],
    ['{', '{'],
    ['{}', '{\\}'],
    ['\\{', '\\{'],
    ['{\\', '{\\\\'],
  ])('escapeName(%j) is %j', (name, escaped) => {
    expect(tokens.escapeName(name)).toBe(escaped);
  });

  it.each<[string, string]>([
    ['{Sales}', 'Sales'],
    ['{a\\}b}', 'a}b'],
    ['{a\\\\b}', 'a\\b'],
    ['{a\\b}', 'a\\b'],
    ['{a\\\\}', 'a\\'],
    ['{\\}}', '}'],
    ['{\\\\}', '\\'],
    ['{a\\\\\\}b}', 'a\\}b'],
    ['{a{b}', 'a{b'],
    ['{{}', '{'],
    ['${a{b}', 'a{b'],
    ['$name', 'name'],
    ['$aws:user', 'aws:user'],
  ])('referenceName(%j) is %j', (token, name) => {
    expect(tokens.referenceName(token)).toBe(name);
  });

  it.each(['Sales', 'Order Date', "Brand's Line", 'a\\b', 'C:\\x\\y', 'a/*b*/c', 'a{b'])(
    'writes %j, which needs no escape, as the plain braced name',
    (name) => {
      expect(tokens.escapeName(name)).toBe(name);
      expect(new Field(name).render()).toBe(`{${name}}`);
    },
  );
});

describe('the parameter forms $name and $aws:name', () => {
  // A parameter declaration's name is alphanumeric (CFQ-PARAMS-002), so no declaration can hold an aws: name: the refusal says
  // so and names nothing to declare.
  it('refuses an undeclared $aws:name or ${aws:name} with the note that no declaration can hold it, and no remedy; any other undeclared name with the plain refusal', () => {
    const schema = [{ name: 'a', qsType: QsType.STRING }];
    const awsNote = ' (an aws: name; no parameter declaration can hold it)';
    for (const [text, message] of [
      ['$aws:user', "Parameter '${aws:user}' not declared" + awsNote],
      ['${aws:user}', "Parameter '${aws:user}' not declared" + awsNote],
      ['$user', "Parameter '${user}' not declared"],
    ]) {
      const thrown = thrownBy(() => new TypeInference().infer(Expressions.parse(text), schema, []));
      expect(ExpressionTypeError.isExpressionTypeError(thrown)).toBe(true);
      expect((thrown as ExpressionTypeError).message).toBe(message);
    }
  });
});

describe('blankComments: line comments', () => {
  it.each<[string, string]>([
    ['a // x\nb', 'a ' + ' '.repeat(4) + '\nb'],
    ['a // x', 'a ' + ' '.repeat(4)],
    ["'a // b' // c", "'a // b' " + ' '.repeat(4)],
    ['{a // b} // c', '{a // b} ' + ' '.repeat(4)],
    ['a // /* x\nb */', 'a ' + ' '.repeat(7) + '\nb */'],
    ['a /* // */ b', 'a ' + ' '.repeat(8) + ' b'],
    ["a // it's\nb", 'a ' + ' '.repeat(7) + '\nb'],
    ['a /// x', 'a ' + ' '.repeat(5)],
    ['// a\n/* b */c', ' '.repeat(4) + '\n' + ' '.repeat(7) + 'c'],
    ['a/b//c', 'a/b' + ' '.repeat(3)],
    ['//\nx', '  \nx'],
    ['a -- b', 'a -- b'],
    // A line comment ends before a line feed or a carriage return, the two line breaks among the four characters the parser
    // reads as white space, so a lone carriage return ends one and so does the first character of a CR LF pair; the character
    // that ends it stays. Unicode's other line breaks, a vertical tab, a form feed, U+0085, U+2028 and U+2029, which the parser
    // does not read as white space, end no line comment and are blanked with it. This is the library's own rule: that the
    // service ends a line comment at the same characters is not confirmed.
    ['a // x\rb', 'a ' + ' '.repeat(4) + '\rb'],
    ['a // x\r\nb', 'a ' + ' '.repeat(4) + '\r\nb'],
    [`a // x${VT}b`, 'a ' + ' '.repeat(6)],
    [`a // x${FF}b`, 'a ' + ' '.repeat(6)],
    [`a // x${NEL}b`, 'a ' + ' '.repeat(6)],
    [`a // x${LS}b`, 'a ' + ' '.repeat(6)],
    [`a // x${PS}b`, 'a ' + ' '.repeat(6)],
  ])('%j', (text, blanked) => {
    expect(tokens.blankComments(text)).toBe(blanked);
    expect(tokens.blankComments(text)).toHaveLength(text.length);
  });
});

describe('unterminatedComment and endsInLineComment', () => {
  it.each<[string, number]>([
    ['/*', 0],
    ['{a} /* x', 4],
    ['{a} /* x */ /* y', 12],
    ['/*/', 0],
    ['{a} /* x */', -1],
    ['{a} // x', -1],
    ['{a/*}', -1],
    ["'/*'", -1],
    ['// /* x', -1],
    ['no comment', -1],
  ])('unterminatedComment(%j) is %s', (text, index) => {
    // A /* inside a reference, a literal or a line comment opens nothing; a */ that overlaps the opener closes nothing.
    expect(tokens.unterminatedComment(text)).toBe(index);
  });

  it('blanks a block comment that is never closed from its opener to the end of the text, and the closed ones before it', () => {
    // QuickSight's expression grammar refuses a block comment that is never closed. Blanking it to the end of the text is this
    // library's own rule, so every reader of the text sees what the parser sees.
    expect(tokens.blankComments('{a} /* x')).toBe('{a} ' + ' '.repeat(4));
    expect(tokens.blankComments('{a} /* x */ /* y')).toBe(
      '{a} ' + ' '.repeat(7) + ' ' + ' '.repeat(4),
    );
  });

  it.each<[string, boolean]>([
    ['{a} // x', true],
    ['{a} //', true],
    ['{a} // x\n+ {b} // y', true],
    ['{a} // x /* y', true],
    ['{a} // x\n', false],
    ['{a} /* x */', false],
    ["'//'", false],
    ['{a//b}', false],
    ['{a}', false],
    // A carriage return ends a line comment as a line feed does, and U+2028 and U+2029 do not (the rule of the
    // blankComments rows above, not confirmed against the service), so text after them is still the comment.
    ['{a} // x\r', false],
    ['{a} // x\r\n', false],
    [`{a} // x${LS}`, true],
    [`{a} // x${PS}+ {b}`, true],
  ])('endsInLineComment(%j) is %s', (text, ends) => {
    // True only when the text's last comment is a line comment that runs to the end of the text.
    expect(tokens.endsInLineComment(text)).toBe(ends);
  });
});

/** The diagnostic of a block comment that is never closed. */
const UNCLOSED =
  'Unterminated comment: a /* has no closing */; close the comment, or remove the /*';
/** The diagnostic of a closing brace that a backslash escapes, left outside every reference. */
const ESCAPED_BRACE =
  'Brace outside any reference or literal: a backslash before } escapes it; write {a\\\\} for a name ending in a backslash';

describe('a block comment that is never closed', () => {
  it.each<[string, number]>([
    ['concat({a}, /* x', 12],
    ['{} /* x', 3],
  ])('is the one diagnostic of %j, whatever else the text holds', (text, position) => {
    // Read as code, the first text would also report its unclosed parenthesis and the second its empty reference.
    expect(Expressions.parseWithDiagnostics(text).errors).toEqual([
      { message: UNCLOSED, position },
    ]);
    const thrown = thrownBy(() => Expressions.parse(text));
    expect(ParseError.isParseError(thrown)).toBe(true);
    expect([(thrown as ParseError).message, (thrown as ParseError).position]).toEqual([
      UNCLOSED,
      position,
    ]);
  });
});

describe('the lexical forms on texts near the length limit', () => {
  // The costly shape is an opening brace with no closing brace after it: a reference may hold an opening brace, so the plain
  // pattern would scan from each such brace to the end of the text, and a text of many of them would cost time quadratic in its
  // length. tokenMatches looks for each closing brace only forward from the last one it found, and the comment scan reads a copy
  // in which no such brace can open a reference, so tokenMatches, the comment scan and the parse each take time linear in the
  // length of the text. Each text of that shape, and each of block comment openers, also reads a quarter of itself: the whole may
  // cost at most LINEAR_RATIO_LIMIT times as much CPU time as the quarter, which is what shows the
  // work is linear. Every read is held to CPU_CEILING_SECONDS, which is checked once the read returns: it reports a
  // read that finished too slowly and cannot stop one that never does. The time is CPU time, which a loaded runner moves far
  // less than wall time; what it still moves, the cache misses of a read the scheduler held off the CPU, is what the margin
  // LINEAR_RATIO_LIMIT leaves above 4 is for.
  /** What `run` returns, after asserting that it took less than CPU_CEILING_SECONDS of CPU time. */
  const withinCeiling = <T>(run: () => T): T => {
    const { result, seconds } = cpuTimed(run);
    expect(seconds).toBeLessThan(CPU_CEILING_SECONDS);
    return result;
  };
  const read = (text: string) => ({
    found: withinCeiling(() => tokens.tokenMatches(text)),
    blanked: withinCeiling(() => tokens.blankComments(text)),
    result: withinCeiling(() => Expressions.parseWithDiagnostics(text)),
  });
  /** The reads over `text` cost at most LINEAR_RATIO_LIMIT times what they cost over `quarter`, and less than the ceiling. */
  const expectOnePass = (quarter: string, text: string): void => {
    const readAll = (t: string): void => {
      tokens.tokenMatches(t);
      tokens.blankComments(t);
      Expressions.parseWithDiagnostics(t);
    };
    const [small, large] = leastCpuSeconds([() => readAll(quarter), () => readAll(text)]);
    expect(large).toBeLessThan(CPU_CEILING_SECONDS);
    expect(large / Math.max(small, 0.001)).toBeLessThanOrEqual(LINEAR_RATIO_LIMIT);
  };

  it('blanks 83,333 line comment openers with no line break as one comment', () => {
    const openers = '// '.repeat(83_333); // 249,999 characters, inside the limit
    const { found, blanked, result } = read(openers);
    expect(found).toEqual([]);
    expect(blanked).toBe(' '.repeat(openers.length));
    expect(result.errors).toEqual([
      { message: 'Unexpected end of expression at position 249999', position: 249_999 },
    ]);
  });

  it('reads a reference left open after 124,999 lone backslashes in one pass', () => {
    const text = '{' + 'a\\'.repeat(124_999); // 249,999 characters
    const { found, blanked, result } = read(text);
    expect([found, blanked === text]).toEqual([[], true]);
    expect(result.errors).toEqual([{ message: 'Unbalanced braces', position: 0 }]);
    // The text holds one opening brace, so a scan from each opening brace to the end, the cost named above, would run once at
    // most here and this ratio cannot catch it: it shows that the lone backslashes are read in time linear in their number.
    expectOnePass('{' + 'a\\'.repeat(31_249), text);
  });

  // [what the text is, the text, a quarter of it, the one diagnostic, its position]
  it.each<[string, string, string, string, number]>([
    ['250,000 opening braces', '{'.repeat(250_000), '{'.repeat(62_500), 'Unbalanced braces', 0],
    [
      '83,333 opening braces, each before an escaped closing brace',
      '{\\}'.repeat(83_333),
      '{\\}'.repeat(20_833),
      ESCAPED_BRACE,
      0,
    ],
    [
      '125,000 dollar signs, each before an opening brace',
      '${'.repeat(125_000),
      '${'.repeat(31_250),
      'Unbalanced braces',
      1,
    ],
    [
      'a closing brace, then 249,999 opening braces',
      '}' + '{'.repeat(249_999),
      '}' + '{'.repeat(62_499),
      'Unbalanced braces',
      0,
    ],
  ])('reads %s as no reference at all, in one pass', (_label, text, quarter, message, position) => {
    const { found, blanked, result } = read(text);
    expect([found, blanked === text]).toEqual([[], true]);
    expect(result.errors).toEqual([{ message, position }]);
    expectOnePass(quarter, text);
  });

  it('reads 249,999 opening braces and one closing brace as the one reference they make', () => {
    const text = '{'.repeat(249_999) + '}';
    const { found, blanked, result } = read(text);
    expect(found).toEqual([{ index: 0, text, reference: true }]);
    expect(blanked === text).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.expr).toBeInstanceOf(Field);
    expect((result.expr as Field).name).toBe('{'.repeat(249_998));
  });

  it('reads 250,000 single quotes as 125,000 empty literals', () => {
    const text = "'".repeat(250_000);
    const { found, blanked, result } = read(text);
    expect(found).toHaveLength(125_000);
    expect(found.every((t, i) => t.index === 2 * i && t.text === "''" && !t.reference)).toBe(true);
    expect(blanked === text).toBe(true);
    expect(result.errors).toEqual([
      {
        message:
          'String literal next to another string literal: a missing operator or comma, or an unescaped quote',
        position: 0,
      },
    ]);
  });

  it('reads 125,000 block comment openers, which leave a block comment open, in one pass', () => {
    // Openers stand inside open block comments here, so where the comment that is never closed starts, and what is blanked
    // before it, depend on whether a block comment nests, a reading pinned once below; that it is the one diagnostic does not.
    const text = '/*'.repeat(125_000);
    const { found, result } = read(text);
    expect(found).toEqual([]);
    expect(result.errors.map((e) => e.message)).toEqual([UNCLOSED]);
    expectOnePass('/*'.repeat(31_250), text);
  });

  it('reads 83,333 block comment openers with no closer anywhere as one comment, open from the first, in one pass', () => {
    // In the text above an overlapping closer closes every opener but the last, so the comment scan meets an opener it cannot
    // close only at the end. Here no closer stands anywhere: the comment the first opener starts runs to the end of the text and
    // the scan stops there, where a scan that went on to the next opener would search the rest of the text again from each one.
    const text = '/* '.repeat(83_333); // 249,999 characters
    const { found, blanked, result } = read(text);
    expect(found).toEqual([]);
    expect(blanked).toBe(' '.repeat(text.length));
    expect(result.errors).toEqual([{ message: UNCLOSED, position: 0 }]);
    expectOnePass('/* '.repeat(20_833), text);
  });

  it('reads 41,667 references in a sum of 41,666 operators, each where it stands', () => {
    // The parse, held to the ceiling here, refuses the sum at the height limit, a diagnostic parser.test.ts pins; this row holds
    // what the token and comment reads make of the text.
    const text = '{a} + '.repeat(41_666) + '{a}'; // 249,999 characters
    const { found, blanked } = read(text);
    expect(found).toHaveLength(41_667);
    expect(found.every((t, i) => t.index === 6 * i && t.text === '{a}' && t.reference)).toBe(true);
    expect(blanked === text).toBe(true);
  });
});

describe('readings not confirmed against the service', () => {
  // Each reading follows the same rules as the other rows of this file, and each is pinned in its one row here, except which
  // characters end a line comment, a rule the library chose on purpose that the line comment rows above pin as well. The last
  // three rows pin a refusal: a bare word that is a keyword in a spelling the grammar does not take is refused where it stands.
  it('reads an upper-case exponent letter: 1E5 is the decimal 100000, rendered as written', () => {
    const lit = Lit._fromNumberText('1E5');
    expect([lit.litType, lit.value, lit.render()]).toEqual([LitType.DECIMAL, 100000, '1E5']);
    expect(Expressions.parse('{a} * 1E5').render()).toBe('({a} * 1E5)');
  });

  it('reads 1.e5, an exponent right after the dot, as the decimal 100000', () => {
    const lit = Expressions.parse('1.e5') as Lit;
    expect([lit.litType, lit.value, lit.render()]).toEqual([LitType.DECIMAL, 100000, '1.e5']);
  });

  it('reads an upper-case suffix letter: 5D is a decimal and 5U an integer, each rendered as written', () => {
    const d = Expressions.parse('5D') as Lit;
    const u = Expressions.parse('5U') as Lit;
    expect([d.litType, d.value, d.render(), u.litType, u.value, u.render()]).toEqual([
      LitType.DECIMAL,
      5,
      '5D',
      LitType.INTEGER,
      5,
      '5U',
    ]);
  });

  it('reads 5.5u, a u suffix on a number with a dot, as the decimal 5.5', () => {
    const lit = Expressions.parse('5.5u') as Lit;
    expect([lit.litType, lit.value, lit.render()]).toEqual([LitType.DECIMAL, 5.5, '5.5u']);
  });

  it('reads 1e5d, an exponent and a suffix together, as the decimal 100000', () => {
    const lit = Expressions.parse('1e5d') as Lit;
    expect([lit.litType, lit.value, lit.render()]).toEqual([LitType.DECIMAL, 100000, '1e5d']);
  });

  it('ends a line comment at a lone carriage return, which stays in the text, and so at the first character of a CR LF pair', () => {
    // The parser separates tokens with a carriage return as it does with a line feed, and the library ends a line comment
    // at a lone carriage return on purpose, reading it as the end of a line the way it reads a line feed. U+2028 and U+2029
    // separate no tokens and end no line comment.
    const text = '{a} // x\r+ {b}';
    expect(tokens.blankComments(text)).toBe('{a} ' + ' '.repeat(4) + '\r+ {b}');
    expect(tokens.endsInLineComment('{a} // x\r')).toBe(false);
    expect(Expressions.parse(text).render()).toBe('({a} + {b})');
    expect(tokens.blankComments('a // x\r\nb')).toBe('a ' + ' '.repeat(4) + '\r\nb');
  });

  it('reads U+2028 inside a line comment as comment text, so the code after it is comment too, and refuses it between two tokens', () => {
    // A line comment runs to the next carriage return or line feed, so "+ {b}" after the line separator is part of the
    // comment and the text reads as {a}; with the comment taken out, the parser refuses the same character with the separator
    // hint. That the service reads the character this way inside a comment is not confirmed, and refusing it there would be a
    // new rule of the grammar this library reads.
    const commented = Expressions.parseWithDiagnostics(`{a} // x${LS}+ {b}`);
    expect(commented.errors).toEqual([]);
    expect(commented.expr?.render()).toBe('{a}');
    expect(Expressions.parseWithDiagnostics(`{a} ${LS}+ {b}`).errors).toEqual([
      {
        message:
          'Unexpected character U+2028 at position 4: only a space, tab, carriage return or line feed separates tokens',
        position: 4,
      },
    ]);
  });

  it('closes a block comment at its first closer, so a comment inside a comment does not nest', () => {
    const text = '/* a /* b */ c */';
    expect(tokens.unterminatedComment(text)).toBe(-1);
    expect(tokens.blankComments(text)).toBe(' '.repeat(12) + ' c */');
    expect(Expressions.parseWithDiagnostics(text).errors).toEqual([
      { message: "Unexpected '/' at position 16", position: 16 },
    ]);
  });

  it('reads the two name escapes inside a dollar-braced reference as inside braces: ${a\\}b} is the parameter a}b, ${a\\\\} the parameter a\\', () => {
    for (const [text, name] of [
      ['${a\\}b}', 'a}b'],
      ['${a\\\\}', 'a\\'],
    ]) {
      const read = Expressions.parse(text);
      expect(read).toBeInstanceOf(Param);
      expect([(read as Param).name, read.render()]).toEqual([name, text]);
      expect(tokens.referenceName(text)).toBe(name);
      expect(new Param(name).render()).toBe(text);
    }
  });

  it('reads $_x, a bare parameter name that starts with an underscore, as the parameter _x', () => {
    expect(Expressions.parse('$_x').render()).toBe('${_x}');
  });

  it('refuses a keyword word spelled in a mix of upper and lower case, Week for WEEK, and reads its braced form as the field', () => {
    // The operator and literal words and the words of a level, a period or a comparison mode are read all in upper case or all
    // in lower case, and ASC, DESC and the date-part tokens in upper case only. What the service makes of any other spelling is
    // not confirmed. A validator may refuse a text that the service accepts, provided the refusal names the fix, and it may never
    // silently change what an accepted text means: reading `Week` as a column would do that wherever the service reads the
    // keyword. So this library refuses the bare word where it stands and names the braced form of a column of that name.
    const bothCases: string[] = [
      ...Object.values(Level),
      ...Object.values(Period),
      ...Object.values(ComparisonMode),
    ];
    const upperOnly: string[] = [...Object.values(DatePart), ...Object.values(SortDirection)];
    // Q is one letter, so every spelling of it is in one case.
    const mixed = (words: string[]): string[][] =>
      words
        .filter((word) => word.length > 1)
        .map((word) => [word, word.charAt(0) + word.slice(1).toLowerCase()]);
    // Each row is a keyword word and its spelling with a capital first and lower case after it.
    const rows: string[][] = [...mixed(bothCases), ...mixed(upperOnly)];
    expect(rows.map(([, spelled]) => spelled)).toEqual(
      expect.arrayContaining(['Week', 'Pre_agg', 'Asc', 'Mm']),
    );
    for (const [word, spelled] of rows) {
      expect(Expressions.parseWithDiagnostics(spelled).errors).toEqual([
        {
          message: `Unexpected '${spelled}' at position 0: ${noteOf(spelled, word)}`,
          position: 0,
        },
      ]);
      const braced = Expressions.parse(`{${spelled}}`);
      expect(braced).toBeInstanceOf(Field);
      expect((braced as Field).name).toBe(spelled);
    }
  });

  it('refuses asc, desc and the date-part tokens spelled in lower case, and reads the date-part tokens in upper case as keywords', () => {
    // ASC, DESC and the date-part tokens are keywords in upper case only. The date-part tokens are written quoted wherever a
    // function takes one, so a bare one is rare: a bare upper-case token is a keyword, and a bare token in lower case is refused
    // like any other keyword in a spelling the grammar does not take, with the braced form named. What the service makes of a
    // bare lower-case asc, desc or date-part token is not confirmed.
    const upperOnly: string[] = [...Object.values(SortDirection), ...Object.values(DatePart)];
    for (const word of upperOnly) {
      const lower = word.toLowerCase();
      expect(Expressions.parseWithDiagnostics(lower).errors).toEqual([
        {
          message: `Unexpected '${lower}' at position 0: ${noteOf(lower, word)}`,
          position: 0,
        },
      ]);
      const braced = Expressions.parse(`{${lower}}`);
      expect(braced).toBeInstanceOf(Field);
      expect((braced as Field).name).toBe(lower);
    }
    const notKeywords = Object.values(DatePart).filter((word) => {
      const read = Expressions.parse(word);
      return !(read instanceof Keyword) || read.word !== word;
    });
    expect(notKeywords).toEqual([]);
  });

  it('refuses Not, And, Or, True, False and Null, the operator and literal words in a mixed spelling, wherever they stand', () => {
    // AND, OR, NOT, TRUE, FALSE and NULL are read all in upper case or all in lower case. What the service makes of a mixed
    // spelling is not confirmed. If it reads `True` as the literal, a text such as `{a} = True` is accepted there, and a library
    // that read the word as a column would answer another question than the service does, so this library refuses the word and
    // names the fix: a column named True is written {True}. A word before a parenthesis is refused the same way, not read as
    // the name of a function.
    for (const word of ['Not', 'And', 'Or', 'True', 'False', 'Null', 'nOt', 'tRUE']) {
      expect(Expressions.parseWithDiagnostics(word).errors).toEqual([
        {
          message: `Unexpected '${word}' at position 0: ${noteOf(word, word.toUpperCase())}`,
          position: 0,
        },
      ]);
      const braced = Expressions.parse(`{${word}}`);
      expect(braced).toBeInstanceOf(Field);
      expect([(braced as Field).name, braced.render()]).toEqual([word, `{${word}}`]);
    }
    expect(Expressions.parseWithDiagnostics('{a} = True').errors).toEqual([
      {
        message:
          "Unexpected 'True' at position 6: 'True' is a keyword only as 'TRUE' or 'true'; a column named True is written {True}",
        position: 6,
      },
    ]);
    expect(Expressions.parse('{a} = {True}').render()).toBe('{a} = {True}');
    expect(Expressions.parseWithDiagnostics('Not({a})').errors).toEqual([
      {
        message:
          "Unexpected function Not at position 0: 'Not' is a keyword only as 'NOT' or 'not'; a column named Not is written {Not}",
        position: 0,
      },
    ]);
  });
});
