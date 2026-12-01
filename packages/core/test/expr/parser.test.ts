// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError, ParseError } from '../../src/errors'; // TypeScript-only: not on the package root
import { QsType } from '../../src/types';
import {
  Call,
  ComparisonMode,
  DatePart,
  ExpressionValidator,
  Expressions,
  Field,
  FieldList,
  Keyword,
  Level,
  Lit,
  LitList,
  LitType,
  Period,
  Raw,
  SortDirection,
  TypeInference,
  UnaryOp,
  UnknownCall,
} from '../../src/expr';
import { blankComments } from '../../src/expr/parser'; // module-internal: the validator reaches it by path
import { CPU_CEILING_SECONDS, LINEAR_RATIO_LIMIT, cpuTimed, leastCpuSeconds } from './cpu-time';
import { thrownBy } from './thrown-by';

const roundTrip = (text: string): string => Expressions.parse(text).render();
const messages = (text: string): string[] =>
  Expressions.parseWithDiagnostics(text).errors.map((e) => e.message);

describe('Expressions.parse builds the same tree the builders do', () => {
  it.each([
    ['sum({Sales})', 'sum({Sales})'],
    ['sumOver(sum({Sales}), [{City}, {State}])', 'sumOver(sum({Sales}), [{City}, {State}])'],
    [
      'lag(sum({Sales}), [{Order Date} ASC], 1, [{Segment}])',
      'lag(sum({Sales}), [{Order Date} ASC], 1, [{Segment}])',
    ],
    ['rank([max({Sales}) DESC], [{State}])', 'rank([max({Sales}) DESC], [{State}])'],
    ["ifelse({a} > 0, 'yes', 'no')", "ifelse({a} > 0, 'yes', 'no')"],
    [
      "ifelse(in({country}, ['US', 'CA']), 'NA', 'Other')",
      "ifelse(in({country}, ['US', 'CA']), 'NA', 'Other')",
    ],
    ['({a} + {b}) * {c}', '(({a} + {b}) * {c})'],
    ['{a} + {b} * {c}', '({a} + ({b} * {c}))'],
    ['{a} > 0 AND {b} > 0 OR {c} > 0', '({a} > 0 AND {b} > 0 OR {c} > 0)'],
    // NOT is a prefix on a primary in the service grammar, so this reads (NOT {a}) > 0.
    ['NOT {a} > 0', '(NOT ({a})) > 0'],
    ['-{a}', '-{a}'],
    ['-1', '-1'],
    ['{a} - -1', '({a} - -1)'],
    ["extract('MM', {d})", "extract('MM', {d})"],
    ['periodToDateSum({x}, {d}, WEEK)', 'periodToDateSum({x}, {d}, WEEK)'],
    ['distinctCountOver({x}, [{City}], PRE_AGG)', 'distinctCountOver({x}, [{City}], PRE_AGG)'],
    ['truncDate("MM", {Date})', "truncDate('MM', {Date})"],
    ["concat({Brand}, 'it\\'s')", "concat({Brand}, 'it\\'s')"],
    ['sum(Sales)', 'sum({Sales})'],
    ['1.5 / 2', '(1.5 / 2)'],
    ['null', 'NULL'],
    ['TRUE', 'true'],
    ['ifelse( /* a comment */ {a} = 1, 1, 0)', 'ifelse({a} = 1, 1, 0)'],
    // A comment marker inside a literal or a reference is text, and a quote inside a comment opens no literal.
    ["concat({a}, '/* kept */')", "concat({a}, '/* kept */')"],
    ['isNotNull({a /* b */})', 'isNotNull({a /* b */})'],
    ["ifelse(/* it's */ {a} = 1, 1, 0)", 'ifelse({a} = 1, 1, 0)'],
    // The // of a URL inside a literal, and a // or a $ inside braces, start no comment and read no parameter.
    [
      "concat('https://example.com/?r=', ${Region}, {id})",
      "concat('https://example.com/?r=', ${Region}, {id})",
    ],
    ['{a//b} + {Cost $USD}', '({a//b} + {Cost $USD})'],
    ["concat('price in $USD', {Cost})", "concat('price in $USD', {Cost})"],
    // A line break between a function name and its parenthesis is whitespace, as everywhere else.
    ['sum\n({Sales})', 'sum({Sales})'],
    // A number keeps the text it was written with: its dot, its zeros, every digit.
    ['1.0', '1.0'],
    ['0.0000001', '0.0000001'],
    ['9'.repeat(20), '9'.repeat(20)],
  ])('%s', (text, rendered) => {
    expect(roundTrip(text)).toBe(rendered);
  });

  it('maps a known name to a Call with its spec, case-insensitively, and an unknown one to UnknownCall', () => {
    const call = Expressions.parse('SUMOVER(sum({x}), [{y}])') as Call;
    expect(call).toBeInstanceOf(Call);
    expect(call.spec.name).toBe('sumOver');
    const unknown = Expressions.parse('frobnicate({x})') as UnknownCall;
    expect(unknown).toBeInstanceOf(UnknownCall);
    expect(unknown.name).toBe('frobnicate');
    expect(unknown.render()).toBe('frobnicate({x})');
  });

  it('reads no Object.prototype member as a catalog function', () => {
    for (const name of ['valueOf', 'constructor', '__proto__', 'hasOwnProperty']) {
      const call = Expressions.parse(`${name}({x})`);
      expect(call).toBeInstanceOf(UnknownCall);
      expect((call as UnknownCall).arityError).toBeUndefined();
    }
    expect((Expressions.parse('TOSTRING({x})') as Call).spec.name).toBe('toString');
  });

  it("carries a catalog function's wrong argument count on an UnknownCall, never as a syntax error", () => {
    for (const [text, arityError] of [
      ['abs({a}, {b})', "Function 'abs' expects exactly 1 argument(s) but got 2"],
      [
        'ifelse({a} > 0, 1)',
        "Function 'ifelse' expects an odd number of arguments, at least 3, but got 2",
      ],
    ]) {
      expect(Expressions.parseWithDiagnostics(text).errors).toEqual([]);
      const call = Expressions.parse(text) as UnknownCall;
      expect(call).toBeInstanceOf(UnknownCall);
      expect([call.arityError, call.render()]).toEqual([arityError, text]);
    }
  });

  it('reads a bare upper-case word as a keyword and a bare mixed-case word as a field', () => {
    const call = Expressions.parse('periodToDateSum({x}, pickUpDateTime, WEEK)') as Call;
    expect(call.args[1]).toBeInstanceOf(Field);
    expect(call.args[2]).toBeInstanceOf(Keyword);
  });

  it('types a number literal by its text and folds a leading minus onto the number', () => {
    expect((Expressions.parse('12') as Lit).litType).toBe(LitType.INTEGER);
    expect((Expressions.parse('12.5') as Lit).litType).toBe(LitType.DECIMAL);
    expect((Expressions.parse('1.0') as Lit).litType).toBe(LitType.DECIMAL); // a dot makes a decimal, whatever the value
    // The fold is what lets a negative percentile reach CFQ-EXPR-012 as a Lit (percentileOver(sum({x}), -1, [...])).
    expect(Expressions.parse('-12')).toBeInstanceOf(Lit);
    expect((Expressions.parse('-12') as Lit).value).toBe(-12);
    expect((Expressions.parse('-1.5') as Lit).litType).toBe(LitType.DECIMAL);
    // -0 keeps its UnaryOp and its text. --3 keeps its UnaryOp over the folded -3, and the renderer closes a negated negative number.
    expect(Expressions.parse('-0')).toBeInstanceOf(UnaryOp);
    expect(Expressions.parse('-0').render()).toBe('-0');
    const doubled = Expressions.parse('--3') as UnaryOp;
    expect([doubled.render(), doubled.x.render()]).toEqual(['-(-3)', '-3']);
    expect(roundTrip('-(-3)')).toBe('-(-3)');
    expect(Expressions.parse('-{a}')).toBeInstanceOf(UnaryOp);
  });

  it('is a static-only class: its own members are the two statics, and the type check refuses to construct it', () => {
    const statics = Object.getOwnPropertyNames(Expressions)
      .filter((n) => !['length', 'name', 'prototype'].includes(n))
      .sort();
    expect(statics).toEqual(['parse', 'parseWithDiagnostics']);
    expect([typeof Expressions.parse, typeof Expressions.parseWithDiagnostics]).toEqual([
      'function',
      'function',
    ]);
    expect(Object.getOwnPropertyNames(Expressions.prototype)).toEqual(['constructor']);
    expect(typeof newExpressions).toBe('function');
  });
});

// Never called. The constructor is private, so lint's type check refuses this `new`; were the constructor public, the
// directive below would be unused and lint would fail with TS2578.
function newExpressions(): unknown {
  // @ts-expect-error: the constructor is private, Expressions only holds statics
  return new Expressions();
}

describe('UnknownCall', () => {
  it('keeps its own frozen copy of its arguments and refuses a name the parser could not read back', () => {
    const args = [new Field('a')];
    const call = new UnknownCall('frob', args);
    args.push(new Field('b'));
    expect(call.render()).toBe('frob({a})');
    expect(Object.isFrozen(call.args)).toBe(true);
    expect(call.children()).toBe(call.args);
    expect(call.arityError).toBeUndefined();
    expect(() => new UnknownCall('two words', [])).toThrow(ExpressionError);
  });
});

// The syntax messages, byte for byte.
const NO_PARTNER = (q: string): string =>
  `Unterminated string literal: a ${q} has no partner; close the literal, or write a ${q} inside it as \\${q}`;
// Its example holds two backslashes before the closing quote.
const ESCAPED_QUOTE = (q: string): string =>
  `Unterminated string literal: a backslash before ${q} escapes it; write ${q}a\\\\${q} for a literal ending in a backslash`;
// The usual reason always stands. A case note, written out whole by the caller, follows it where the word's one-case spelling would
// pass the check.
const NEXT_TO = (n: string, note?: string): string =>
  `String literal next to ${n}: a missing operator or comma, or an unescaped quote${note === undefined ? '' : `; ${note}`}`;
// What a refusal says of a keyword word in a spelling the grammar does not take, byte for byte: the spellings that count, quoted,
// and how a column of that name is written.
const AND_IN_ONE_CASE =
  "'And' is a keyword only as 'AND' or 'and'; a column named And is written {And}";
const OR_IN_ONE_CASE = "'Or' is a keyword only as 'OR' or 'or'; a column named Or is written {Or}";
const NOT_IN_ONE_CASE =
  "'Not' is a keyword only as 'NOT' or 'not'; a column named Not is written {Not}";
const ESCAPED_BRACE =
  'Brace outside any reference or literal: a backslash before } escapes it; write {a\\\\} for a name ending in a backslash';

describe('Expressions.parseWithDiagnostics reports every syntax error', () => {
  it.each<[string, string[]]>([
    ["ifelse(isNull({Brand}), 'x', {Brand}", ['Unbalanced parentheses']],
    ["concat({Brand}}, 'x')", ['Unbalanced braces']],
    ["concat({Brand, 'x')", ['Unbalanced braces']],
    ["concat('{', {Brand)", ['Unbalanced braces']],
    // This library ends a braced name at its first unescaped closing brace, so {a + {b} is the one name
    // "a + {b"; an opening brace with no closing brace after it is still unbalanced.
    ['{b} + {a', ['Unbalanced braces']],
    ['isNotNull({})', ["Empty reference '{}' names no column or calculated field"]],
    ['concat({Brand}, ${})', ["Empty parameter reference '${}' names no parameter"]],
    ['isNotNull({Brand}) }{', ['Brace outside any reference or literal']],
    ["concat({Brand}, 'abc)", [NO_PARTNER("'")]],
    ['concat({Brand}, "abc)', [NO_PARTNER('"')]],
    ['concat({Brand}, \'a, "b)', [NO_PARTNER("'"), NO_PARTNER('"')]],
    [
      "concat({Brand}, 'Seller's ', frobnicate({Brand}), ' pick')",
      [NO_PARTNER("'"), NEXT_TO("'s'")],
    ],
    ["concat('Seller's', frobnicate({Brand}), 'Buyer's')", [NEXT_TO("'s'")]],
    ["concat('Brand: ' ' pick', {Brand})", [NEXT_TO('another string literal')]],
    ["concat('Brand: ' {Brand})", [NEXT_TO('a reference')]],
    ["concat({Brand} ' pick')", [NEXT_TO('a reference')]],
    ["ifelse({Brand} = 'x' NOT {Brand} = 'y', 1, 0)", [NEXT_TO("'NOT'")]],
    [
      "ifelse(AND({Units} > 0, {Brand} = 'x'), 1, 0)",
      ["Function 'and' is not supported: AND is an operator, so write x AND y"],
    ],
    [
      "ifelse(OR({Units} > 0, {Brand} = 'x'), 1, 0)",
      ["Function 'or' is not supported: OR is an operator, so write x OR y"],
    ],
    [
      "NOT({Units} > 0, {Brand} = 'x')",
      ["Function 'not' is not supported: NOT is an operator, so write NOT x"],
    ],
    // Controls: a call name has no case rule, so the operator words in call position draw the same refusal in a mixed
    // spelling, with or without the case rule that makes a mixed spelling a word.
    [
      "ifelse(And({Units} > 0, {Brand} = 'x'), 1, 0)",
      ["Function 'and' is not supported: AND is an operator, so write x AND y"],
    ],
    [
      "Not({Units} > 0, {Brand} = 'x')",
      ["Function 'not' is not supported: NOT is an operator, so write NOT x"],
    ],
    [
      'ifelse(AND({Units} > 0), 1, 0)',
      ["Function 'and' is not supported: AND needs an operand on its left, as in x AND y"],
    ],
    [
      "{Units} > 0 NOT ({Brand} = 'x')",
      ["Function 'not' is not supported: NOT takes no operand on its left; write x AND NOT y"],
    ],
    [
      "{Brand}NOT({Line} = 'y')",
      ["Function 'not' is not supported: NOT takes no operand on its left; write x AND NOT y"],
    ],
    // Controls: the call shapes that draw a hint for the upper-case word draw it in every spelling, with or without the case
    // rule: And( and Or( with no operand on their left, and Not( after an operand.
    [
      'ifelse(And({Units} > 0), 1, 0)',
      ["Function 'and' is not supported: AND needs an operand on its left, as in x AND y"],
    ],
    [
      'ifelse(Or({Units} > 0), 1, 0)',
      ["Function 'or' is not supported: OR needs an operand on its left, as in x OR y"],
    ],
    [
      "{Units} > 0 Not ({Brand} = 'x')",
      ["Function 'not' is not supported: NOT takes no operand on its left; write x AND NOT y"],
    ],
    [
      "ifelse({Brand} = 'x' Not({Brand} = 'y'), 1, 0)",
      ["Function 'not' is not supported: NOT takes no operand on its left; write x AND NOT y"],
    ],
    // A mixed-case And or Or beside a string literal is a word next to a literal, with or without a parenthesis after it; the
    // refusal names the spellings that count, because the word is what the writer meant as an operator.
    ["ifelse({Brand} = 'x' And({Units} > 0), 1, 0)", [NEXT_TO("'And'", AND_IN_ONE_CASE)]],
    ["ifelse({Brand} = 'x' Or({Units} > 0), 1, 0)", [NEXT_TO("'Or'", OR_IN_ONE_CASE)]],
    // After an operand, a mixed-case And before a parenthesis is a name where the operator would stand, and it is refused as a
    // keyword in a spelling the grammar does not take, not read as a call of a function.
    ['{a} And ({b})', [`Unexpected function And at position 4: ${AND_IN_ONE_CASE}`]],
    // A mixed-case Not before a parenthesis with nothing on its left is refused where it stands too: it is no operator, and it is
    // no call of a function the catalog lacks. The text is a NOT over a parenthesized OR with the operator in a mixed spelling.
    [
      "ifelse(( (Not({Brand} = 'WA' OR {Brand} = 'OR')) AND {Units} > 10), 'Special Promotion XYZ', 'n/a')",
      [`Unexpected function Not at position 10: ${NOT_IN_ONE_CASE}`],
    ],
    // The word before not( is an operator in one case only. In a mix of the two it is no operator, so the refusal blames the word and
    // names the case; it gives no advice about the not, because `write x AND NOT y` would turn the OR of `x Or not(y)` into an AND.
    ["{Units} > 0 And not({Brand} = 'x')", [`Unexpected 'And' at position 12: ${AND_IN_ONE_CASE}`]],
    ["{Units} > 0 Or not({Brand} = 'x')", [`Unexpected 'Or' at position 12: ${OR_IN_ONE_CASE}`]],
    [
      "ifelse({Units}AND({Brand} = 'x', {Line} = 'y'), 1, 0)",
      ["Function 'and' is not supported: AND is an operator, so write x AND y"],
    ],
    [
      "ifelse({Brand}='x'NOT({Brand} = 'y'), 1, 0)",
      ["Function 'not' is not supported: NOT takes no operand on its left; write x AND NOT y"],
    ],
  ])('%s', (text, errors) => {
    expect(messages(text)).toEqual(errors);
    expect(() => Expressions.parse(text)).toThrow(ParseError);
  });

  it.each<[string, string]>([
    ['', 'Unexpected end of expression at position 0'],
    ['{a} {b}', 'Unexpected field reference {b} at position 4'],
    ['sum({a},)', "Unexpected ')' at position 8"],
    ['[{a} {b}]', "Expected ']' at position 5, got field reference {b}"],
    ['[, {a}]', "Unexpected ',' at position 1"],
  ])('names what it found: %s', (text, message) => {
    expect(messages(text)).toEqual([message]);
  });

  it("carries the position of the problem in the caller's text as a ParseDiagnostic struct; parse() throws the first one as a ParseError", () => {
    const [unterminated] = Expressions.parseWithDiagnostics("concat({Brand}, 'abc)").errors;
    expect(unterminated).toEqual({ message: NO_PARTNER("'"), position: 16 }); // a plain struct; 16 is the index of the quote with no partner
    expect(Expressions.parseWithDiagnostics('isNotNull({})').errors[0].position).toBe(10); // the index of the empty reference
    expect(
      Expressions.parseWithDiagnostics("ifelse(AND({Units} > 0, {Brand} = 'x'), 1, 0)").errors[0]
        .position,
    ).toBe(7); // the keyword written as a function
    expect(
      Expressions.parseWithDiagnostics('concat({}, {a)').errors.map((e) => e.position),
    ).toEqual([7, 11]); // the empty reference, then the brace with no partner
    const thrown = thrownBy(() => Expressions.parse("concat({Brand}, 'abc)"));
    expect(thrown).toBeInstanceOf(ParseError);
    expect(ParseError.isParseError(thrown)).toBe(true);
    expect((thrown as ParseError).position).toBe(16);
    expect((thrown as ParseError).name).toBe('ParseError');
    expect((thrown as ParseError).message).toBe(NO_PARTNER("'")); // the detail alone, no class-name prefix
    expect(ParseError.isParseError(new Error('x'))).toBe(false);
    expect(ParseError.isParseError(undefined)).toBe(false);
  });

  it('reports a refused literal at the token that wrote it', () => {
    // This library reads a backslash inside a literal as an escape or as itself, and has no spelling for a
    // tab, so the node refuses the literal that holds one.
    const [tab] = Expressions.parseWithDiagnostics("concat({a}, 'x\ty')").errors;
    expect(tab.position).toBe(12);
    expect(tab.message).toMatch(/cannot be written as a QuickSight string literal/);
    const [huge] = Expressions.parseWithDiagnostics(`{a} + ${'9'.repeat(400)}`).errors;
    expect(huge.position).toBe(6);
    expect(huge.message).toMatch(/^A number literal must be finite/);
  });

  it('reads 256 levels of nesting and refuses a 257th at its opening token', () => {
    expect(roundTrip(`${'('.repeat(256)}1${')'.repeat(256)}`)).toBe('1');
    const deep = 'Expression nests deeper than 256 levels';
    expect(
      Expressions.parseWithDiagnostics(`${'('.repeat(257)}1${')'.repeat(257)}`).errors,
    ).toEqual([{ message: deep, position: 256 }]);
    expect(Expressions.parseWithDiagnostics(`${'-'.repeat(257)}{a}`).errors).toEqual([
      { message: deep, position: 256 },
    ]);
    expect(Expressions.parseWithDiagnostics(`${'NOT '.repeat(257)}true`).errors).toEqual([
      { message: deep, position: 1024 },
    ]);
    expect(
      Expressions.parseWithDiagnostics(`${'abs('.repeat(300)}{a}${')'.repeat(300)}`).errors,
    ).toEqual([{ message: deep, position: 1024 }]);
  });

  it.each([
    "ifelse(isNull({Brand}), 'Gross (net)', {Brand})",
    'ifelse(isNull({Brand}), "Gross (net)", {Brand})',
    "ifelse(isNull({Brand}), 'NOT (yet) shipped (beta)', {Brand})",
    "ifelse(isNull({Brand}), 'Brand\\'s gross (net)', {Brand})",
    "formatDate({Order Date}, 'dd, MMM yyyy')",
    "ifelse(isNull({Brand}), 'Gross (net', {Brand})",
    "formatDate({Order Date}, 'dd\\'s, (MMM')",
    'isNotNull({Gross, net})',
    'isNotNull({Net (est})',
    "replace({Brand}, '{', '')",
    "concat('}{', {Brand})",
    "concat({Brand}, '{}')",
    "{Order Date} >= truncDate('MM', now()) AND (isNotNull({Brand}) OR isNotNull({Line}))",
    'isNull({Brand}) or(isNotNull({Line}) AND {Units} > 0)',
    "ifelse(( (NOT({Brand} = 'WA' OR {Brand} = 'OR')) AND {Units} > 10), 'Special Promotion XYZ', 'n/a')",
    "{Units} > 0 AND NOT ({Brand} = 'x')",
    // A control: the lower-case operators read as operators with or without the case rule.
    "{Units} > 0 and not({Brand} = 'x')",
    // Controls: an operator word beside a literal is read in lower case as in upper case, on either side of the literal, with
    // or without the case rule.
    "ifelse({Brand} = 'x' and {Units} > 0, 1, 0)",
    "ifelse({Units} > 0 or 'y' = {Brand}, 1, 0)",
    "{Units}AND({Brand} = 'x')",
    "{Brand}='x'AND({Units} > 0)",
    'isNotNull({Brand AND (Line)})',
    'ifelse(brand OR ({Units} > 0), 1, 0)',
    'ifelse(cannot AND ({Units} > 0), 1, 0)',
    "ifelse({Brand} = 'x' AND {Brand} <> 'y', 1, 0)",
    "ifelse(NOT 'x' = {Brand}, 1, 0)",
  ])('%s has no syntax error', (text) => {
    expect(messages(text)).toEqual([]);
  });

  it('reads a 249,995-character expression in linear time, and refuses one over 250,000 characters', () => {
    const head = 'ifelse(({Units} > 0)';
    const unit = ' OR ({Units} > 0)';
    const tail = ', 1, 0)';
    const chain =
      head + unit.repeat(Math.floor((250_000 - head.length - tail.length) / unit.length)) + tail;
    // The chain is far taller than the height limit, so the descent refuses it at the 999th OR, after one pass over the text.
    const tall = ['Expression tree is taller than 1,000 levels'];
    expect(messages(chain)).toEqual(tall);
    // Linear time is a ratio of CPU time, not a wall-clock budget: a shared runner can be slow, and its scheduler can hold
    // a worker off the CPU, which adds far less to the CPU time a call consumes than to its wall time; the cache misses a call
    // pays after it was held off are what the margin of LINEAR_RATIO_LIMIT above 4 is for. The full input and a quarter of it
    // are parsed in this process, the quarter then the full in each of five rounds, and the least round of each is kept. The
    // sizes differ by 4x, so linear work costs about 4 times as much and quadratic work about 16 times; the full input may cost
    // at most LINEAR_RATIO_LIMIT times the quarter. The absolute ceiling is checked once the parses return, so it reports a
    // parse that finished too slowly and cannot stop one that never does.
    const chainOf = (units: number) => head + unit.repeat(units) + tail;
    const fullUnits = Math.floor((250_000 - head.length - tail.length) / unit.length);
    expect(chainOf(fullUnits)).toBe(chain);
    const quarterChain = chainOf(Math.floor(fullUnits / 4));
    const [quarter, full] = leastCpuSeconds([() => messages(quarterChain), () => messages(chain)]);
    expect(full).toBeLessThan(30);
    expect(full / Math.max(quarter, 0.001)).toBeLessThanOrEqual(LINEAR_RATIO_LIMIT);
    expect(messages(chain + ' ')).toEqual(tall);
    expect(messages('x'.repeat(250_000))).toEqual([]);
    expect(messages('x'.repeat(250_001))[0]).toBe('Expression exceeds 250,000 character limit');
  });

  it('the ratio check tells linear work from quadratic work', () => {
    // A planted control at the same 4x size ratio, through the same CPU-time helper: a scan that compares every position
    // with every other one costs about 16 times as much, which the bound used above must refuse; a single pass costs about
    // 4 times as much and passes it. Both add into a variable the assertions read, so the optimizer cannot drop the work.
    let planted = 0;
    const quadratic = (n: number): void => {
      let sum = 0;
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) sum += i ^ j;
      planted += sum;
    };
    const linear = (n: number): void => {
      let sum = 0;
      for (let i = 0; i < n * 4_000; i++) sum += i ^ n;
      planted += sum;
    };
    const ratio = (work: (n: number) => void): number => {
      const [small, large] = leastCpuSeconds([() => work(3_000), () => work(12_000)]);
      return large / Math.max(small, 0.001);
    };
    expect(ratio(quadratic)).toBeGreaterThan(LINEAR_RATIO_LIMIT);
    expect(ratio(linear)).toBeLessThanOrEqual(LINEAR_RATIO_LIMIT);
    expect(planted).not.toBe(0);
  });

  it('checks the length first: a text over the limit is one diagnostic, whatever else is wrong with it', () => {
    const tooLong = { message: 'Expression exceeds 250,000 character limit', position: 250_000 };
    const { result, seconds } = cpuTimed(() => [
      Expressions.parseWithDiagnostics('('.repeat(3_000_000)).errors,
      Expressions.parseWithDiagnostics("{}'".repeat(100_000)).errors,
    ]);
    expect(result).toEqual([[tooLong], [tooLong]]);
    // CPU time, which a loaded runner moves far less than wall time. The bound is checked once both parses return, so it
    // reports a slow finish and cannot stop a parse that never returns.
    expect(seconds).toBeLessThan(CPU_CEILING_SECONDS);
  });

  it('reports many block comment openers with no closer as one unterminated comment, in linear time', () => {
    const openers = '/* '.repeat(83_333); // 249,999 characters, inside the limit
    // QuickSight's expression grammar refuses a block comment that is never closed, and the parser reports that refusal as the
    // one diagnostic.
    expect(messages(openers)).toEqual([
      'Unterminated comment: a /* has no closing */; close the comment, or remove the /*',
    ]);
    // The whole text may cost at most LINEAR_RATIO_LIMIT times a quarter of it in CPU time, and less than CPU_CEILING_SECONDS,
    // a bound checked once the parses return: it reports a slow finish and cannot stop a parse that never returns.
    const quarter = '/* '.repeat(20_833);
    const [small, large] = leastCpuSeconds([() => messages(quarter), () => messages(openers)]);
    expect(large).toBeLessThan(CPU_CEILING_SECONDS);
    expect(large / Math.max(small, 0.001)).toBeLessThanOrEqual(LINEAR_RATIO_LIMIT);
  });
});

describe('blankComments', () => {
  it.each([
    ['a /* x */ b', 'a ' + ' '.repeat(7) + ' b'],
    ['/* a *//* b */', ' '.repeat(14)],
    ['/*/ x */y', ' '.repeat(8) + 'y'],
    ["'/* kept */' /* gone */", "'/* kept */' " + ' '.repeat(10)],
    ['{a /* kept */}', '{a /* kept */}'],
    ["/* it's */ 'x'", ' '.repeat(10) + " 'x'"],
    ['/*/', ' '.repeat(3)],
    ['no comment', 'no comment'],
  ])('%j', (text, blanked) => {
    expect(blankComments(text)).toBe(blanked);
    expect(blankComments(text)).toHaveLength(text.length);
  });
});

describe('empty references are reported where they stand', () => {
  it('points each at its own token, whichever comes first', () => {
    const empties = (text: string) =>
      Expressions.parseWithDiagnostics(text).errors.map((e) => [e.message, e.position]);
    const param = "Empty parameter reference '${}' names no parameter";
    const column = "Empty reference '{}' names no column or calculated field";
    expect(empties('concat(${}, {})')).toEqual([
      [param, 7],
      [column, 12],
    ]);
    expect(empties('concat({}, ${})')).toEqual([
      [column, 7],
      [param, 11],
    ]);
    expect(empties('concat({}, ${}, {}, ${})')).toEqual([
      [column, 7],
      [param, 11],
    ]);
  });
});

describe('a closing brace that a backslash escapes is refused with the spelling of a name that ends in a backslash', () => {
  // This library reads a backslash before a closing brace as that brace, so the reference in {a\} never
  // closes. The message is the one for a brace outside any reference, at the same position, and says how to write the name.
  const diagnostics = (text: string) =>
    Expressions.parseWithDiagnostics(text).errors.map((e) => [e.message, e.position]);

  // The grammar corpus holds {a\} and {a\}b, the shapes this message is for; these rows hold the other places the brace stands.
  it.each<[string, [string, number][]]>([
    ['1 + {a\\}', [[ESCAPED_BRACE, 4]]],
    // by count alone these braces are unbalanced
    ['{a\\} + {b', [[ESCAPED_BRACE, 0]]],
    // three backslashes: the first two are one backslash and the third escapes the brace
    ['{a\\\\\\}', [[ESCAPED_BRACE, 0]]],
    // the brace error blames the first brace outside the empty reference, as it does for any other brace error
    [
      '{} + {a\\}',
      [
        ["Empty reference '{}' names no column or calculated field", 0],
        [ESCAPED_BRACE, 5],
      ],
    ],
  ])('%s: every diagnostic, and parse() throws the first', (text, errors) => {
    expect(diagnostics(text)).toEqual(errors);
    const thrown = thrownBy(() => Expressions.parse(text));
    expect(ParseError.isParseError(thrown)).toBe(true);
    expect([(thrown as ParseError).message, (thrown as ParseError).position]).toEqual(errors[0]);
  });

  it.each<[string, string, number]>([
    ['{a', 'Unbalanced braces', 0],
    ['}{', 'Brace outside any reference or literal', 0],
    // with no opening brace before them, the backslash and the brace are in no name, so the brace is a plain leftover
    ['1 + \\}', 'Unbalanced braces', 5],
    // two backslashes are one backslash, so they escape nothing; as in the row before, no opening brace is left open before them
    ['1 + \\\\}', 'Unbalanced braces', 6],
    // {a\\} is the reference to a\, and the brace after it is left over
    ['{a\\\\} }', 'Unbalanced braces', 6],
  ])(
    'keeps the plain message for %s: no brace that a backslash escapes follows an opening brace left open',
    (text, message, position) => {
      expect(diagnostics(text)).toEqual([[message, position]]);
    },
  );
});

describe('a byte order mark is a character the parser refuses, not white space', () => {
  // 1.0.0 read U+FEFF as white space, as JavaScript does, so a text that started with a byte order mark parsed. The parser
  // reads only a space, tab, carriage return and line feed as white space, and names U+FEFF, a format character, by its
  // code point.
  const bom = String.fromCodePoint(0xfeff);
  it.each<[string, string]>([
    ['{a} + 1', `${bom}{a} + 1`],
    ['sum({a})', `${bom}sum({a})`],
  ])(
    'refuses a byte order mark before %s at position 0, with no separator hint',
    (_after, text) => {
      const refusal = 'Unexpected character U+FEFF at position 0';
      expect(Expressions.parseWithDiagnostics(text).errors).toEqual([
        { message: refusal, position: 0 },
      ]);
      const thrown = thrownBy(() => Expressions.parse(text));
      expect(ParseError.isParseError(thrown)).toBe(true);
      expect([(thrown as ParseError).message, (thrown as ParseError).position]).toEqual([
        refusal,
        0,
      ]);
    },
  );
});

describe('the height of the tree is bounded, whatever made it tall', () => {
  const tall = 'Expression tree is taller than 1,000 levels';
  it.each([
    ['+', '{a} + '],
    ['-', '{a} - '],
    ['*', '{a} * '],
    ['/', '{a} / '],
    // In the service grammar % joins the multiplicative level and ^ has its own; both chain left to right.
    ['%', '{a} % '],
    ['^', '{a} ^ '],
    ['AND', '{a} AND '],
    ['OR', '{a} OR '],
  ])(
    '%s: 999 operators parse and render, the 1,000th is a diagnostic at its operator',
    (op, unit) => {
      const within = unit.repeat(999) + '{a}';
      const tree = Expressions.parse(within);
      expect(tree.render()).toContain(`{a} ${op} {a}`);
      expect(String(tree)).toBe(tree.render());
      const beyond = unit.repeat(1000) + '{a}';
      const position = unit.length * 999 + unit.indexOf(op);
      expect(Expressions.parseWithDiagnostics(beyond).errors).toEqual([
        { message: tall, position },
      ]);
    },
  );

  it('parses and renders a flat 300-term OR, AND and sum, which a nesting budget of 256 would have refused', () => {
    for (const unit of ['{a} OR ', '{a} AND ', '{a} + ']) {
      const text = unit.repeat(299) + '{a}';
      const tree = Expressions.parse(text);
      expect(Expressions.parseWithDiagnostics(text).errors).toEqual([]);
      expect(tree.render().length).toBeGreaterThanOrEqual(text.length);
    }
  });

  it('turns a 40,000-operator chain into the diagnostic, never a tree that overflows the stack', () => {
    const chain = '{a} + '.repeat(40_000) + '{a}';
    const result = Expressions.parseWithDiagnostics(chain);
    expect(result.expr).toBeUndefined();
    expect(result.errors).toEqual([{ message: tall, position: 6 * 999 + 4 }]);
    const thrown = thrownBy(() => Expressions.parse(chain));
    expect(ParseError.isParseError(thrown)).toBe(true);
  });

  it('renders a tree with every chain kind on one left spine, 200 operators of each', () => {
    const text =
      '{a}' +
      ' * {a}'.repeat(200) +
      ' + {a}'.repeat(200) +
      ' = {a}' +
      ' AND {a}'.repeat(200) +
      ' OR {a}'.repeat(200);
    const tree = Expressions.parse(text);
    expect(typeof tree.render()).toBe('string');
    expect(tree.render().length).toBeGreaterThan(text.length);
  });

  it('adds the height of a parenthesized chain to the chain around it', () => {
    // A parenthesis adds no node, so 450 operators inside and 450 outside are one spine of about 900 and parse; 600 and 600 are one
    // spine of about 1,200 and are refused.
    const nest = (inside: number, outside: number): string =>
      `(${'{a} + '.repeat(inside)}{a})${' + {a}'.repeat(outside)}`;
    expect(Expressions.parseWithDiagnostics(nest(450, 450)).errors).toEqual([]);
    const [refused, ...others] = Expressions.parseWithDiagnostics(nest(600, 600)).errors;
    expect(others).toEqual([]);
    expect(refused.message).toBe(tall);
  });

  it('refuses nested parenthesized chains that add up to a tall left spine, with no stack overflow in parse, render, validate or infer', () => {
    // Each level passes a per-rule budget of 256 (the nesting depth plus the operators of its chain), yet the chains are the first
    // operand of one another, so the tree is one left spine of 32,640 nodes.
    let text = '{a}';
    for (let d = 255; d >= 1; d--) text = `(${text}${'+{a}'.repeat(256 - d)})`;
    expect(text.length).toBeLessThan(250_000);
    const result = Expressions.parseWithDiagnostics(text);
    expect(result.expr).toBeUndefined();
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toBe(tall);
    expect(ParseError.isParseError(thrownBy(() => Expressions.parse(text)))).toBe(true);
    // The validator and the type pass reach the text through a Raw, which parses it again: a finding, never a RangeError.
    const schema = [{ name: 'a', qsType: QsType.DECIMAL }];
    const findings = new ExpressionValidator().validate(new Raw(text), {
      schema,
      parameters: [],
      aggregationAllowed: true,
    });
    expect(findings.map((f) => f.ruleId)).toContain('CFQ-EXPR-000');
    expect(() => new TypeInference().infer(new Raw(text), schema, [])).toThrow(/taller than/);
  });
});

describe('a true, false or null in a message is named as written', () => {
  it.each([
    ['{a} TRUE', "Unexpected 'TRUE' at position 4"],
    [
      '{a} False',
      "Unexpected 'False' at position 4: 'False' is a keyword only as 'FALSE' or 'false'; a column named False is written {False}",
    ],
    [
      '{a} Null',
      "Unexpected 'Null' at position 4: 'Null' is a keyword only as 'NULL' or 'null'; a column named Null is written {Null}",
    ],
    ['{a} true', "Unexpected 'true' at position 4"],
  ])('%s', (text, message) => {
    expect(messages(text)).toEqual([message]);
  });

  it('still reads the upper-case and the lower-case spelling as the same literal', () => {
    for (const text of ['TRUE', 'true']) expect(roundTrip(text)).toBe('true');
    for (const text of ['FALSE', 'false']) expect(roundTrip(text)).toBe('false');
    for (const text of ['NULL', 'null']) expect(roundTrip(text)).toBe('NULL');
  });
});

describe('the tokenizer reads references and literals as the masking pattern does', () => {
  it('keeps a backslash before a line separator inside its literal, which the node then refuses at the literal', () => {
    // In this library a backslash escapes only a backslash and the literal's own quote, so the pair
    // stays in the literal and the character after the backslash, which has no spelling, is refused by the node. The
    // same text with a carriage return or a line feed in place of the separator is a grammar corpus case.
    const separator = String.fromCharCode(0x2028);
    const [refused] = Expressions.parseWithDiagnostics(`{a} = 'x\\${separator}y'`).errors;
    expect(refused.position).toBe(6);
    // The whole message, which shows the literal's value with its backslash kept (JSON.stringify writes that as two) and
    // names the separator: a reader that dropped the backslash would show "x", the separator and "y" instead.
    expect(refused.message).toBe(
      `"x\\\\${separator}y" cannot be written as a QuickSight string literal: it contains ["${separator}"], for which no escape is documented.`,
    );
  });

  // A brace and the comment markers inside a literal are part of it; a quote inside one is pinned with the escapes below.
  it.each<[string, string | number | boolean | undefined]>([
    ["'{ }'", '{ }'],
    ["'/* kept */'", '/* kept */'],
    ["'x' /* gone */", 'x'],
  ])('literal %j', (text, value) => {
    expect((Expressions.parse(text) as Lit).value).toBe(value);
  });

  it("keeps a quote inside a reference's name and a brace inside a literal", () => {
    expect((Expressions.parse("{Brand's Line}") as Field).name).toBe("Brand's Line");
    expect(roundTrip("concat({Brand's Line}, '}{')")).toBe("concat({Brand's Line}, '}{')");
    expect(roundTrip('concat(${p q}, {r s})')).toBe('concat(${p q}, {r s})');
  });
});

describe('a string literal escapes only a backslash and its own quote character', () => {
  // In this library a backslash before a backslash is one backslash and a backslash before the literal's
  // own quote is that quote; any other backslash is an ordinary character of the literal and is kept.
  it.each(["'\\t'", "'C:\\Users'", "concat({a}, '\\n')"])('refuses no escape in %s', (text) => {
    expect(messages(text)).toEqual([]);
  });

  // The value of each literal Lit.strValue never writes: a lone backslash, kept as it is, and the double-quoted forms.
  // lexical.test.ts reads back the literals Lit.strValue writes, and a grammar corpus tree records how a literal renders.
  it.each<[string, string]>([
    ["'C:\\temp'", 'C:\\temp'],
    ["'\\t'", '\\t'],
    ["'a\\nb'", 'a\\nb'],
    ['"a\\\\b"', 'a\\b'],
    ['"say \\"hi\\""', 'say "hi"'],
    ['\'say \\"hi\\"\'', 'say \\"hi\\"'],
    ['"it\\\'s"', "it\\'s"],
  ])('reads the literal %s as the value %j', (text, value) => {
    expect((Expressions.parse(text) as Lit).value).toBe(value);
  });

  it('doubles a kept backslash when it renders a literal argument', () => {
    expect(roundTrip("concat({a}, '\\n')")).toBe("concat({a}, '\\\\n')");
  });

  it('keeps an escaped quote beside a plain backslash-free body', () => {
    expect(roundTrip("concat('a\\'b', 'c')")).toBe("concat('a\\'b', 'c')");
  });

  // When the last quote of a kind that no literal took stands after an odd run of backslashes, past the quote that opens the
  // literal, the backslash took the quote that was to close it, and the message says how to write a literal that ends in a
  // backslash; any other unpaired quote keeps the plain message. A diagnostic stands at the first quote of its kind that no
  // literal took. The grammar corpus holds 'a\', "a\" and 'C:\temp\'; these rows hold the other shapes.
  it.each<[string, [string, number][]]>([
    // the escaped quote stands inside the text, not at its end
    ["'it\\'s", [[ESCAPED_QUOTE("'"), 0]]],
    // the literal is an argument, so its opening quote stands after other tokens
    ["concat({a}, 'x\\')", [[ESCAPED_QUOTE("'"), 12]]],
    // each kind of quote is read on its own
    [
      "'a\\' + \"b",
      [
        [ESCAPED_QUOTE("'"), 0],
        [NO_PARTNER('"'), 7],
      ],
    ],
    // the first literal closes, so the one quote left opens the second
    ["'a' + 'b", [[NO_PARTNER("'"), 6]]],
    // a quote right after a backslash opens no literal, and it is the only quote left
    ["x \\'a", [[NO_PARTNER("'"), 3]]],
    // the last quote left follows a letter, so no backslash took it
    ["x \\'a'", [[NO_PARTNER("'"), 3]]],
    // a quote inside a name is part of the name, so the opening quote is the only one left
    ["'b + {x\\'}", [[NO_PARTNER("'"), 0]]],
  ])('%s: every diagnostic, and parse() throws the first', (text, errors) => {
    expect(
      Expressions.parseWithDiagnostics(text).errors.map((e) => [e.message, e.position]),
    ).toEqual(errors);
    const thrown = thrownBy(() => Expressions.parse(text));
    expect(ParseError.isParseError(thrown)).toBe(true);
    expect([(thrown as ParseError).message, (thrown as ParseError).position]).toEqual(errors[0]);
  });

  it('reads the literal each message advises, a backslash written twice before the closing quote, as text ending in a backslash', () => {
    for (const text of ["'a\\\\'", '"a\\\\"']) {
      expect(messages(text)).toEqual([]);
      expect((Expressions.parse(text) as Lit).value).toBe('a\\');
    }
  });
});

describe('a bare word is a keyword only when an enum holds it', () => {
  const closedSet = [
    ...Object.values(Level),
    ...Object.values(Period),
    ...Object.values(DatePart),
    ...Object.values(ComparisonMode),
    ...Object.values(SortDirection),
  ];

  // The words of the enums that are keywords in upper case and in lower case: a level, a period and a comparison mode. ASC and
  // DESC are keywords in upper case only, and the date-part tokens are written quoted.
  const readInBothCases = [
    ...Object.values(Level),
    ...Object.values(Period),
    ...Object.values(ComparisonMode),
  ];

  // The grammar corpus holds WEEK and week, pre_agg and case_insensitive, an upper-case word outside the enums and calls over
  // bare words; these tables hold the other words of the five enums. The rows that read a lower-case word as its keyword, here and
  // in the corpus (keyword-023 to keyword-027), rest on the grammar's part of the case rule, as the differences between this
  // parser and QuickSight's expression grammar were measured by a consumer of this library: a keyword is written in one case, all
  // upper or all lower, and ASC, DESC and the date-part tokens in upper case only. The corpus pins what the rule refuses
  // (keyword-028 to keyword-034, among them a lower-case desc in a sort slot), and that is this library's choice: that a bare word
  // that is a keyword in any other spelling is refused wherever it stands has not been confirmed against the service.
  // lexical.test.ts and the describe after this one pin it.
  it.each(closedSet.filter((word) => word !== Period.WEEK))(
    'reads %s, a word of the five keyword enums, as the keyword it spells',
    (word) => {
      const read = Expressions.parse(word);
      expect(read).toBeInstanceOf(Keyword);
      expect((read as Keyword).word).toBe(word);
    },
  );

  it.each(
    readInBothCases.filter(
      (word) =>
        word !== Period.WEEK && word !== Level.PRE_AGG && word !== ComparisonMode.CASE_INSENSITIVE,
    ),
  )('reads %s spelled all in lower case as the same keyword', (word) => {
    const read = Expressions.parse(word.toLowerCase());
    expect(read).toBeInstanceOf(Keyword);
    expect((read as Keyword).word).toBe(word);
  });

  // A control: a braced name is a field whatever it spells, with or without the case rule.
  it('reads the braced form of a keyword word, in upper case or in lower case, as the field with that name', () => {
    for (const word of closedSet) {
      for (const name of [word, word.toLowerCase()]) {
        const read = Expressions.parse(`{${name}}`);
        expect(read).toBeInstanceOf(Field);
        expect((read as Field).name).toBe(name);
      }
    }
  });

  it('still reads PRE_AGG in the level slot as a keyword', () => {
    const call = Expressions.parse('sumOver({x}, [{r}], PRE_AGG)') as Call;
    expect(call.args[2]).toBeInstanceOf(Keyword);
    expect(call.render()).toBe('sumOver({x}, [{r}], PRE_AGG)');
  });

  it('leaves a bare upper-case word that is not a level in the level slot to the literal-slot refusal', () => {
    const schema = [
      { name: 'x', qsType: QsType.DECIMAL },
      { name: 'r', qsType: QsType.STRING },
      { name: 'SALES', qsType: QsType.DECIMAL },
    ];
    const tree = Expressions.parse('sumOver(sum({x}), [{r}], SALES)');
    expect((tree as Call).args[2]).toBeInstanceOf(Field);
    const ruleIds = new ExpressionValidator()
      .validate(tree, { schema, parameters: [], aggregationAllowed: true })
      .map((f) => f.ruleId);
    expect(ruleIds).toEqual(['CFQ-EXPR-011']);
  });
});

describe('the spellings of a word that read as a keyword, an operator or a literal', () => {
  // Every way to write a word with each of its letters in upper or in lower case: 2 ** n spellings for n letters, the
  // all-upper and the all-lower spelling among them. A character with no case, such as the underscore, stays as it is.
  const spellings = (word: string): string[] => {
    const letters = [...word].filter((c) => c.toLowerCase() !== c.toUpperCase()).length;
    const all: string[] = [];
    for (let mask = 0; mask < 2 ** letters; mask++) {
      let letter = 0;
      let spelled = '';
      for (const c of word) {
        if (c.toLowerCase() === c.toUpperCase()) {
          spelled += c;
        } else {
          spelled += Math.floor(mask / 2 ** letter) % 2 === 1 ? c.toUpperCase() : c.toLowerCase();
          letter += 1;
        }
      }
      all.push(spelled);
    }
    return all;
  };

  // What a text parses to: the kind of its root node, or 'refused' when the parser refuses it.
  const kindOf = (text: string): string => {
    const { expr, errors } = Expressions.parseWithDiagnostics(text);
    return errors.length > 0 || expr === undefined ? 'refused' : expr.nodeKind;
  };

  // A fixed sample of the spellings of a long word, for the words of a level, a period and a comparison mode, whose 2 ** n
  // spellings run to 32,768 for CASE_INSENSITIVE: all upper case, all lower case, a capital with lower case after it, and each
  // single-letter flip of the upper-case and of the lower-case spelling. The case rule asks two string comparisons of a word, so
  // the sample reaches every branch of it. The short operator and literal words keep the full sweep, where the CHANGELOG's counts
  // come from.
  const sampled = (word: string): string[] => {
    const lower = word.toLowerCase();
    const flipped = (base: string, change: (letter: string) => string): string[] =>
      [...base].flatMap((letter, at) =>
        change(letter) === letter ? [] : [base.slice(0, at) + change(letter) + base.slice(at + 1)],
      );
    return [
      ...new Set([
        word,
        lower,
        word.charAt(0) + lower.slice(1),
        ...flipped(word, (letter) => letter.toLowerCase()),
        ...flipped(lower, (letter) => letter.toUpperCase()),
      ]),
    ];
  };

  // The spellings of a word that parse to a root node of the given kind once the text around them is written, sorted, among all
  // of its spellings unless the caller names a sample.
  const spelledAs = (
    word: string,
    kind: string,
    into = (spelling: string) => spelling,
    among: string[] = spellings(word),
  ): string[] => among.filter((spelling) => kindOf(into(spelling)) === kind).sort();

  // The operators and the literals are read in upper case and in lower case, in no mix of the two. A mixed spelling is refused
  // wherever it stands, which is this library's choice and is not confirmed against the service; the rows below and
  // lexical.test.ts pin it.
  it.each<[string, string, (spelling: string) => string]>([
    ['AND', 'binary', (spelling) => `{a} ${spelling} {b}`],
    ['OR', 'binary', (spelling) => `{a} ${spelling} {b}`],
    ['NOT', 'unary', (spelling) => `${spelling} {a}`],
    ['TRUE', 'lit', (spelling) => spelling],
    ['FALSE', 'lit', (spelling) => spelling],
    ['NULL', 'lit', (spelling) => spelling],
  ])(
    'reads %s as the operator or the literal in upper case and in lower case only',
    (word, kind, into) => {
      expect(spelledAs(word, kind, into)).toEqual([word, word.toLowerCase()].sort());
    },
  );

  // The words of a level, a period and a comparison mode are keywords in upper case and in lower case, in no mix of the two. Each
  // word is read in its sample, not in its 2 ** n spellings.
  it.each([...Object.values(Level), ...Object.values(Period), ...Object.values(ComparisonMode)])(
    'reads %s as a keyword in upper case and in lower case only',
    (word) => {
      expect(spelledAs(word, 'keyword', undefined, sampled(word))).toEqual(
        [word, word.toLowerCase()].sort(),
      );
    },
  );

  // The date-part tokens and the sort directions are keywords in upper case only: no other spelling parses to a keyword.
  it.each([...Object.values(DatePart), ...Object.values(SortDirection)])(
    'reads %s as a keyword in upper case only',
    (word) => {
      expect(spelledAs(word, 'keyword')).toEqual([word]);
    },
  );

  it.each(Object.values(SortDirection))(
    'reads %s after a list item as a sort key in upper case only',
    (word) => {
      expect(spelledAs(word, 'call', (spelling) => `rank([{a} ${spelling}])`)).toEqual([word]);
    },
  );

  // A refusal at a bare word that is a keyword in a spelling the grammar does not take says which spellings count and how a
  // column of that name is written. The tests below read every such spelling: a mix of upper and lower case for an operator or a
  // literal word, and any spelling but the upper-case one for a sort direction. Each message is written out whole, so a refusal
  // that advises a rewrite, such as `write x AND NOT y` for `{a} Or not({b})`, which turns the OR into an AND, fails them.
  const notRead = (word: string): string[] =>
    spellings(word).filter((spelling) => spelling !== word && spelling !== word.toLowerCase());
  const OPERATOR_WORDS = ['AND', 'OR', 'NOT'];
  const LITERAL_WORDS = ['TRUE', 'FALSE', 'NULL'];
  // The note a refusal carries, written out whole: the spellings that count, quoted (upper case and lower case, or upper case only
  // with where a sort direction counts), or, for a date-part token, the quoted form it is written in, and the braced form.
  const DATE_PARTS: string[] = Object.values(DatePart);
  const SORT_DIRECTIONS: string[] = Object.values(SortDirection);
  const saying = (spelling: string, word: string): string => {
    const braced = `a column named ${spelling} is written {${spelling}}`;
    if (DATE_PARTS.includes(word)) return `a date part is written quoted, '${word}'; ${braced}`;
    if (SORT_DIRECTIONS.includes(word)) {
      return `'${spelling}' is a keyword only as '${word}', after an item of a list in square brackets; ${braced}`;
    }
    return `'${spelling}' is a keyword only as '${word}' or '${word.toLowerCase()}'; ${braced}`;
  };

  it.each(OPERATOR_WORDS)(
    'refuses a mixed spelling of %s before not( at the word, and names the case',
    (word) => {
      expect(notRead(word).length).toBeGreaterThan(0);
      for (const spelling of notRead(word)) {
        expect(messages(`{a} > 0 ${spelling} not({b} = 1)`)).toEqual([
          `Unexpected '${spelling}' at position 8: ${saying(spelling, word)}`,
        ]);
      }
    },
  );

  it.each(['AND', 'OR'])(
    'refuses a mixed spelling of %s between two operands at the word, and names the case',
    (word) => {
      for (const spelling of notRead(word)) {
        expect(messages(`{a} ${spelling} {b}`)).toEqual([
          `Unexpected '${spelling}' at position 4: ${saying(spelling, word)}`,
        ]);
      }
    },
  );

  it('refuses a mixed spelling of NOT before an operand at the word, and names the case', () => {
    for (const spelling of notRead('NOT')) {
      expect(messages(`${spelling} {a}`)).toEqual([
        `Unexpected '${spelling}' at position 0: ${saying(spelling, 'NOT')}`,
      ]);
    }
  });

  it.each(LITERAL_WORDS)(
    'refuses a mixed spelling of %s after an operand, and names the case',
    (word) => {
      for (const spelling of notRead(word)) {
        expect(messages(`{a} ${spelling}`)).toEqual([
          `Unexpected '${spelling}' at position 4: ${saying(spelling, word)}`,
        ]);
      }
    },
  );

  // Beside a string literal the usual reason stands, an unescaped quote being a likelier cause than a letter case, and the case note
  // follows it, but only where the one-case spelling would pass the check: AND and OR may stand between two literals, and NOT may
  // stand before one, so their notes name a spelling that works. NOT may not follow a literal in any case, so a mixed Not there draws
  // the usual reason alone, and the writer who switches to NOT reads the same reason.
  it.each(['AND', 'OR'])(
    'refuses a mixed spelling of %s between two string literals, and adds the case note after the usual reason',
    (word) => {
      for (const spelling of notRead(word)) {
        expect(messages(`'x' ${spelling} 'y'`)).toEqual([
          NEXT_TO(`'${spelling}'`, saying(spelling, word)),
        ]);
      }
    },
  );

  it('refuses a mixed spelling of NOT before a string literal with the usual reason and the case note, because NOT may stand there', () => {
    for (const spelling of notRead('NOT')) {
      expect(messages(`${spelling} 'y'`)).toEqual([
        NEXT_TO(`'${spelling}'`, saying(spelling, 'NOT')),
      ]);
    }
  });

  it('refuses every spelling of NOT after a string literal with the usual reason alone, because NOT may not follow a literal', () => {
    for (const spelling of spellings('NOT')) {
      expect(messages(`'x' ${spelling} 'y'`)).toEqual([NEXT_TO(`'${spelling}'`)]);
    }
  });

  // The causes the case note must not hide or replace: a word that may not stand beside a literal in any case keeps the usual
  // reason alone, and an unescaped quote stays the reason when the word between two literals is a mixed And.
  it.each<[string, string[]]>([
    ["'x' True", [NEXT_TO("'True'")]],
    ["'x' true", [NEXT_TO("'true'")]],
    ["concat('x' desc)", [NEXT_TO("'desc'")]],
    ["concat('x' DESC)", [NEXT_TO("'DESC'")]],
    ["'x' Not {b}", [NEXT_TO("'Not'")]],
    ["coalesce({a}, 'n/a' Null)", [NEXT_TO("'Null'")]],
    ["'Salt 'And' Pepper'", [NEXT_TO("'And'", AND_IN_ONE_CASE)]],
  ])('%s keeps the usual reason of a string literal next to a word', (text, errors) => {
    expect(messages(text)).toEqual(errors);
  });

  it.each(Object.values(SortDirection))(
    'refuses every spelling of %s but the upper-case one after a list item, and names the case',
    (word) => {
      const others = spellings(word).filter((spelling) => spelling !== word);
      expect(others.length).toBe(2 ** word.length - 1);
      for (const spelling of others) {
        expect(messages(`rank([{a} ${spelling}])`)).toEqual([
          `Unexpected '${spelling}' at position 10: ${saying(spelling, word)}`,
        ]);
      }
    },
  );

  // A sort direction counts only after an item of a list in square brackets, so the note of a refused asc or desc says where. A
  // writer who put desc after an argument reads the missing brackets there, not a case that the same text would refuse again, and a
  // writer whose column is named desc reads the braced form.
  it.each<[string, number]>([
    ['rank({Sales} desc)', 13],
    ['desc {b}', 0],
    ['rank([{Sales} desc])', 14],
  ])(
    'refuses the desc of %s at its own position and says where a sort direction counts',
    (text, at) => {
      expect(text.indexOf('desc')).toBe(at);
      expect(messages(text)).toEqual([
        `Unexpected 'desc' at position ${at}: ${saying('desc', 'DESC')}`,
      ]);
      expect(messages(text)[0]).toContain('after an item of a list in square brackets');
    },
  );

  // The commonest capitalized spellings: a writer who capitalizes function names, literals, or the word of a period or a level.
  // Each is refused at the word in the one diagnostic of the text, with the case named, so none reaches the validator as an unknown
  // function or an unknown column.
  it.each<[string, string, boolean]>([
    ['IfElse(Not(IsNull({x})), 1, 0)', 'Not', true],
    ['{a} = True', 'True', false],
    ['{a} = Null', 'Null', false],
    ['periodToDateSum({Units}, {Order Date}, Week)', 'Week', false],
    ['sumOver(sum({Units}), [{Region}], Pre_Agg)', 'Pre_Agg', false],
  ])('%s is refused at its capitalized word %s, with the case named', (text, word, isCall) => {
    const at = text.indexOf(word);
    expect(messages(text)).toEqual([
      `Unexpected ${isCall ? `function ${word}` : `'${word}'`} at position ${at}: ${saying(word, word.toUpperCase())}`,
    ]);
  });

  // One row per class of keyword word that the rows above do not read: the words of a level, a period and a comparison mode,
  // which count in upper case and in lower case, and the date-part tokens, which count in upper case only. Each spelling in the
  // sample of a long word, and every spelling of a date-part token, that the grammar does not take is refused as the whole
  // expression, and the message is written out whole.
  it.each<[string, string[], boolean, (word: string) => string[]]>([
    ['a level word', Object.values(Level), false, sampled],
    ['a period word', Object.values(Period), false, sampled],
    ['a comparison mode', Object.values(ComparisonMode), false, sampled],
    ['a date-part token', Object.values(DatePart), true, spellings],
  ])(
    'refuses %s in the spellings the grammar does not take, as the whole expression, and names the case',
    (_class, words, upperOnly, among) => {
      for (const word of words) {
        const refused = among(word).filter(
          (spelling) => spelling !== word && (upperOnly || spelling !== word.toLowerCase()),
        );
        expect(refused.length).toBeGreaterThan(0);
        for (const spelling of refused) {
          expect(Expressions.parseWithDiagnostics(spelling).errors).toEqual([
            {
              message: `Unexpected '${spelling}' at position 0: ${saying(spelling, word)}`,
              position: 0,
            },
          ]);
        }
      }
    },
  );

  // A keyword word in a spelling the grammar does not take is refused at its own position wherever a bare word can stand: as the
  // whole expression, as an operand, as an argument, in the level slot, as a list item, and as a name before a parenthesis. It is
  // never read as a field or as a call name, and the braced form that the note names reads as the field. A call name is left out
  // for AND and OR, which a call-shape check refuses first, with its own message that the rows above pin.
  it.each<[string, string]>([
    ['And', 'AND'],
    ['Or', 'OR'],
    ['Not', 'NOT'],
    ['True', 'TRUE'],
    ['False', 'FALSE'],
    ['Null', 'NULL'],
    ['Pre_agg', 'PRE_AGG'],
    ['Week', 'WEEK'],
    ['Case_insensitive', 'CASE_INSENSITIVE'],
    ['mm', 'MM'],
    ['asc', 'ASC'],
    ['Desc', 'DESC'],
  ])('refuses %s at its own position wherever a bare word stands', (spelling, word) => {
    const refusedAt = (text: string, name = `'${spelling}'`): void => {
      const position = text.indexOf(spelling);
      expect(Expressions.parseWithDiagnostics(text).errors).toEqual([
        {
          message: `Unexpected ${name} at position ${position}: ${saying(spelling, word)}`,
          position,
        },
      ]);
    };
    refusedAt(spelling);
    refusedAt(`{a} = ${spelling}`);
    refusedAt(`coalesce({a}, ${spelling})`);
    refusedAt(`sumOver({a}, [{b}], ${spelling})`);
    refusedAt(`rank([${spelling}])`);
    if (word !== 'AND' && word !== 'OR') refusedAt(`${spelling}({a})`, `function ${spelling}`);
    const braced = Expressions.parse(`{${spelling}}`);
    expect(braced).toBeInstanceOf(Field);
    expect((braced as Field).name).toBe(spelling);
    expect(Expressions.parse(`coalesce({a}, {${spelling}})`).render()).toBe(
      `coalesce({a}, {${spelling}})`,
    );
  });

  // The advice of a note, followed, reads clean: a writer who meant the keyword writes a spelling the note names, a writer who meant
  // a date part writes it quoted, and a writer who meant a column writes it in braces. Each row is a refused text, the quoted
  // spellings its note names, and the texts that follow its advice. A bare date-part token is no advice, since the validator
  // refuses it too (CFQ-EXPR-011); validator.test.ts reads the quoted form through the validator.
  it.each<[string, string[], string[]]>([
    ['{a} > 0 And {b} > 1', ['AND', 'and'], ['{a} > 0 AND {b} > 1', '{a} > 0 and {b} > 1']],
    ['Not {a}', ['NOT', 'not'], ['NOT {a}', 'not {a}']],
    ['{a} = Null', ['NULL', 'null'], ['{a} = NULL', '{a} = null', '{a} = {Null}']],
    ['{a} = True', ['TRUE', 'true'], ['{a} = TRUE', '{a} = true', '{a} = {True}']],
    [
      'coalesce({a}, Week)',
      ['WEEK', 'week'],
      ['coalesce({a}, WEEK)', 'coalesce({a}, week)', 'coalesce({a}, {Week})'],
    ],
    ['rank([{a} desc])', ['DESC'], ['rank([{a} DESC])', 'rank([{desc}])']],
    ['rank({a} desc)', ['DESC'], ['rank([{a} DESC])']],
    ...Object.values(DatePart).map((word): [string, string[], string[]] => [
      `extract(${word.toLowerCase()}, {d})`,
      [word],
      [`extract('${word}', {d})`, `extract({${word.toLowerCase()}}, {d})`],
    ]),
  ])('%s is refused with a note whose advice reads clean', (text, named, advised) => {
    const refused = Expressions.parseWithDiagnostics(text).errors;
    expect(refused).toHaveLength(1);
    for (const spelling of named) expect(refused[0].message).toContain(`'${spelling}'`);
    for (const advice of advised) {
      expect(Expressions.parseWithDiagnostics(advice).errors).toEqual([]);
    }
  });

  // A control: the spellings the parser reads as an operator, a literal or a sort direction draw no case note in any refusal.
  it('names no case in a refusal at a spelling the parser does read', () => {
    for (const text of ["'x' AND 'y' 'z'", '{a} AND AND {b}', 'rank([{a} DESC {b}])', '{a} TRUE']) {
      const [first] = messages(text);
      expect(first).toBeDefined();
      expect(first).not.toMatch(/is a keyword only as/);
    }
  });
});

describe('a list of literals is a LitList and every other list is a FieldList', () => {
  it('builds a LitList for the second argument of notIn and in, with the same text', () => {
    for (const text of ["notIn({x}, ['a', 'b'])", 'in({x}, [1, 2.5])']) {
      const call = Expressions.parse(text) as Call;
      expect(call.args[1]).toBeInstanceOf(LitList);
      expect(call.args[1].nodeKind).toBe('litlist');
      expect(call.render()).toBe(text);
    }
  });

  it('keeps a list of references, a sort list and an empty list as a FieldList', () => {
    for (const text of [
      'sumOver({x}, [{a}, {b}])',
      'rank([{x} DESC], [{a}])',
      'sumOver({x}, [])',
      'sumOver({x}, [{a}, 1])',
    ]) {
      const call = Expressions.parse(text) as Call;
      const lists = call.args.filter((a) => a.nodeKind === 'litlist' || a.nodeKind === 'fieldlist');
      expect(lists.length).toBeGreaterThan(0);
      for (const list of lists) {
        expect(list).toBeInstanceOf(FieldList);
      }
      expect(call.render()).toBe(text);
    }
  });
});

describe('an operator chain is bounded like any other nesting', () => {
  const schema = [{ name: 'a', qsType: QsType.BOOLEAN }];
  const readsOneDepthError = (text: string): void => {
    const { expr, errors } = Expressions.parseWithDiagnostics(text);
    expect(expr).toBeUndefined();
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toMatch(/taller than 1,000 levels/);
    expect(errors[0].position).toBeGreaterThan(256);
    expect(() => Expressions.parse(text)).toThrow(ParseError);
  };

  it('refuses a 100,000-operator sum with one ParseError and no stack overflow', () => {
    const text = '1' + '+1'.repeat(100_000);
    expect(text.length).toBeLessThan(250_000);
    readsOneDepthError(text);
  });

  it('keeps the inner position when the tall subtree sits under NOT, minus, a comparison or a lower-precedence operator', () => {
    // A thousand operators make the chain one level too tall at its last operator, which stands at 6 * 999 + 4 in the chain.
    const chain = '{a} + '.repeat(1000) + '{a}';
    const lastOperator = 6 * 999 + 4;
    // NOT and minus are prefixes on a primary, so each takes a parenthesized chain as its operand and reads it inside its own
    // node's build: the height refusal thrown there is a ParseError the build must pass on with its position, not replace
    // with the position of the NOT or the minus. The comparison and OR read their right operand before they build.
    for (const [prefix, suffix] of [
      ['NOT (', ')'],
      ['-(', ')'],
      ['{a} = ', ''],
      ['{a} OR ', ''],
    ]) {
      expect(Expressions.parseWithDiagnostics(prefix + chain + suffix).errors).toEqual([
        {
          message: 'Expression tree is taller than 1,000 levels',
          position: prefix.length + lastOperator,
        },
      ]);
    }
  });

  it('refuses a long AND chain, an OR chain and a product chain the same way', () => {
    readsOneDepthError('{a}' + ' AND {a}'.repeat(20_000));
    readsOneDepthError('{a}' + ' OR {a}'.repeat(20_000));
    readsOneDepthError('1' + ' * 2'.repeat(20_000));
  });

  it('parses, renders, validates and types a chain 50 and 200 operators long', () => {
    for (const length of [50, 200]) {
      const tree = Expressions.parse('1' + '+1'.repeat(length));
      expect(tree.nodeKind).toBe('binary');
      expect(() => tree.render()).not.toThrow();
      const ctx = { schema, parameters: [], aggregationAllowed: true };
      expect(() => new ExpressionValidator().validate(tree, ctx)).not.toThrow();
      expect(() => new TypeInference().infer(tree, schema, [])).not.toThrow();
    }
  });
});

describe('a text over the length limit is one diagnostic before any pass over it', () => {
  it('returns the length diagnostic alone', () => {
    const text = '{a} + '.repeat(50_000);
    expect(text.length).toBe(300_000);
    const result = Expressions.parseWithDiagnostics(text);
    expect(result.expr).toBeUndefined();
    expect(result.errors).toEqual([
      { message: 'Expression exceeds 250,000 character limit', position: 250_000 },
    ]);
  });

  it('reads nothing of the text but its length', () => {
    // Any pass over the text calls a string method, and this stand-in has none: it would throw a TypeError. The check
    // does not depend on a clock, so a loaded runner cannot move it.
    const lengthOnly = { length: 250_001 } as unknown as string;
    expect(Expressions.parseWithDiagnostics(lengthOnly).errors).toEqual([
      { message: 'Expression exceeds 250,000 character limit', position: 250_000 },
    ]);
    // The planted control: the same stand-in at the limit is read, so the first string method it meets throws.
    const atLimit = { length: 250_000 } as unknown as string;
    expect(() => Expressions.parseWithDiagnostics(atLimit)).toThrow(TypeError);
  });
});

describe('the modulo and power operators are arithmetic', () => {
  // % and ^ are binary operators in the service grammar, so both texts parse and render in parentheses.
  it.each([
    ['{qty} % 2 = 0', '({qty} % 2) = 0'],
    ['{x} ^ 2', '({x} ^ 2)'],
  ])('%s', (text, rendered) => {
    expect(Expressions.parseWithDiagnostics(text).errors).toEqual([]);
    expect(roundTrip(text)).toBe(rendered);
  });

  it('keeps a percent sign and a caret inside a literal or a reference', () => {
    expect((Expressions.parse("'50%'") as Lit).value).toBe('50%');
    expect(roundTrip("concat({x^2}, '^')")).toBe("concat({x^2}, '^')");
  });
});

describe('function names fold with ASCII case only', () => {
  it('reads COUNT and Count as count', () => {
    expect((Expressions.parse('COUNT({x})') as Call).spec.name).toBe('count');
    expect((Expressions.parse('Count({x})') as Call).spec.name).toBe('count');
  });

  it('reads every A-Z as its lower-case letter (the planted control for the fold)', () => {
    const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    expect(upper.replace(/[A-Z]/g, (c) => c.toLowerCase())).toBe('abcdefghijklmnopqrstuvwxyz');
    expect(roundTrip('SUM({x})')).toBe('sum({x})');
  });

  it.each([
    ['the Kelvin sign', 0x212a],
    ['a Turkish dotted capital I', 0x130],
    ['a dotless i', 0x131],
    ['a Cherokee look-alike letter', 0x13e6],
    ['a Lisu look-alike letter', 0xa4da],
  ])('refuses %s in a function name', (_label, code) => {
    const name = `coun${String.fromCodePoint(code)}`;
    expect(() => Expressions.parse(`${name}({x})`)).toThrow(ParseError);
    expect(() => Expressions.parse(`${String.fromCodePoint(code)}ount({x})`)).toThrow(ParseError);
  });
});
