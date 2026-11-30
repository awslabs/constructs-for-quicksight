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

const roundTrip = (text: string): string => Expressions.parse(text).render();
const messages = (text: string): string[] =>
  Expressions.parseWithDiagnostics(text).errors.map((e) => e.message);
/**
 * The CPU time one call took, in seconds: the user and system time of this process while it ran (process.cpuUsage). The
 * call is synchronous and the jest worker runs nothing else meanwhile, so the figure is the call's own work. Wall time
 * is not: the CI test job runs four jest workers under a one-CPU quota, so a short call can finish inside one scheduler
 * slice while a long one waits between slices, and best-of-five wall ratios of 9 to 16 were read at a 4x size span for
 * the same linear work that reads about 4 when the runner is quiet.
 */
const cpuSeconds = (run: () => unknown): number => {
  const started = process.cpuUsage();
  run();
  const used = process.cpuUsage(started);
  return (used.user + used.system) / 1e6;
};
/**
 * The least CPU time each of the calls took over five rounds. The calls run in turn within a round, so a slow phase of the
 * process (a garbage collection, a cache left cold by a descheduling) touches each of them alike, and the least round of a
 * call is the one that disturbed it least.
 */
const leastCpuSeconds = (runs: readonly (() => unknown)[]): number[] => {
  const best = runs.map(() => Infinity);
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < runs.length; i++) best[i] = Math.min(best[i], cpuSeconds(runs[i]));
  }
  return best;
};
/**
 * The most a 4x larger input may cost, relative to the smaller one, and still count as linear. In CPU time, linear work
 * costs about 4 times as much and quadratic work about 16; the margin above 4 covers the cache misses a descheduled run
 * pays, which cost the longer run more, and stays a factor of two under the quadratic reading.
 */
const LINEAR_RATIO_LIMIT = 8;
/** What a call throws, or undefined when it returns. */
const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (e) {
    return e;
  }
  return undefined;
};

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
    // The text reader refuses anything but digits with at most one dot.
    expect(() => Lit._fromNumberText('1e5')).toThrow(ExpressionError);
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
const NEXT_TO = (n: string): string =>
  `String literal next to ${n}: a missing operator or comma, or an unescaped quote`;

describe('Expressions.parseWithDiagnostics reports every syntax error', () => {
  it.each<[string, string[]]>([
    ["ifelse(isNull({Brand}), 'x', {Brand}", ['Unbalanced parentheses']],
    ["concat({Brand}}, 'x')", ['Unbalanced braces']],
    ["concat({Brand, 'x')", ['Unbalanced braces']],
    ["concat('{', {Brand)", ['Unbalanced braces']],
    ['{a + {b}', ['Unbalanced braces']],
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
    const tilde = thrownBy(() => Expressions.parse('sum({a}) ~ 1'));
    expect(ParseError.isParseError(tilde)).toBe(true);
    expect([(tilde as ParseError).position, (tilde as ParseError).message]).toEqual([
      9,
      "Unexpected character '~' at position 9",
    ]);
  });

  it('reports a refused literal at the token that wrote it', () => {
    const [backslash] = Expressions.parseWithDiagnostics("concat({a}, 'x\\\\y')").errors;
    expect(backslash.position).toBe(12);
    expect(backslash.message).toMatch(/no escape is documented/);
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
    "ifelse(( (Not({Brand} = 'WA' OR {Brand} = 'OR')) AND {Units} > 10), 'Special Promotion XYZ', 'n/a')",
    "{Units} > 0 AND NOT ({Brand} = 'x')",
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
    // The chain is far taller than the height limit, so the descent refuses it at the 1,000th OR, after one pass over the text.
    const tall = ['Expression tree is taller than 1,000 levels'];
    expect(messages(chain)).toEqual(tall);
    // Linear time is a ratio of CPU time, not a wall-clock budget: a shared runner can be slow, and its scheduler can hold
    // a worker off the CPU, but neither adds to the CPU time a call consumes. The full input and a quarter of it are parsed
    // in this process, the quarter then the full in each of five rounds, and the least round of each is kept. The sizes
    // differ by 4x, so linear work costs about 4 times as much and quadratic work about 16 times; the full input may cost
    // at most LINEAR_RATIO_LIMIT times the quarter. The absolute ceiling only stops a hang (a busy loop is CPU time too).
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
    const started = process.hrtime.bigint();
    expect(Expressions.parseWithDiagnostics('('.repeat(3_000_000)).errors).toEqual([tooLong]);
    expect(Expressions.parseWithDiagnostics("{}'".repeat(100_000)).errors).toEqual([tooLong]);
    expect(Number(process.hrtime.bigint() - started) / 1e9).toBeLessThan(2.0);
  });

  it('blanks comments in linear time: many openers and no closer cost one pass', () => {
    const openers = '/* '.repeat(83_333); // 249,999 characters, inside the limit
    const started = process.hrtime.bigint();
    expect(messages(openers)).toEqual(["Unexpected '/' at position 0"]);
    expect(Number(process.hrtime.bigint() - started) / 1e9).toBeLessThan(2.0);
  });
});

describe('blankComments', () => {
  it.each([
    ['a /* x */ b', 'a ' + ' '.repeat(7) + ' b'],
    ['/* a *//* b */', ' '.repeat(14)],
    ['/*/ x */y', ' '.repeat(8) + 'y'],
    ['a /* unclosed', 'a /* unclosed'],
    ['/* one */ /* unclosed', ' '.repeat(9) + ' /* unclosed'],
    ["'/* kept */' /* gone */", "'/* kept */' " + ' '.repeat(10)],
    ['{a /* kept */}', '{a /* kept */}'],
    ["/* it's */ 'x'", ' '.repeat(10) + " 'x'"],
    ['/*/', '/*/'],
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
    ['{a} False', "Unexpected 'False' at position 4"],
    ['{a} Null', "Unexpected 'Null' at position 4"],
    ['{a} true', "Unexpected 'true' at position 4"],
  ])('%s', (text, message) => {
    expect(messages(text)).toEqual([message]);
  });

  it('still reads every spelling as the same literal', () => {
    for (const text of ['TRUE', 'True', 'true']) expect(roundTrip(text)).toBe('true');
    for (const text of ['FALSE', 'False', 'false']) expect(roundTrip(text)).toBe('false');
    for (const text of ['NULL', 'Null', 'null']) expect(roundTrip(text)).toBe('NULL');
  });
});

describe('the tokenizer reads references and literals as the masking pattern does', () => {
  it.each([
    ['carriage return', '\r'],
    ['line separator', String.fromCharCode(0x2028)],
  ])(
    'an escaped %s stays inside its literal, which the node then refuses at the literal',
    (_n, ch) => {
      const [refused] = Expressions.parseWithDiagnostics(`{a} = 'x\\${ch}y'`).errors;
      expect(refused.position).toBe(6);
      expect(refused.message).toMatch(/no escape is documented/);
    },
  );

  it.each<[string, string | number | boolean | undefined]>([
    ["'it\\'s'", "it's"],
    ['"say \\"hi\\""', 'say "hi"'],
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

describe('a string literal may escape only its own quote character', () => {
  it.each([
    ["'\\t'", '\\t', 0],
    ["'C:\\Users'", '\\U', 0],
    ["concat({a}, '\\n')", '\\n', 12],
    ["'a\\\\b'", '\\\\', 0],
    ['\'say \\"hi\\"\'', '\\"', 0],
    ['"it\\\'s"', "\\'", 0],
  ])('refuses the escape in %s, naming %s', (text, escape, position) => {
    const [refused, ...others] = Expressions.parseWithDiagnostics(text).errors;
    expect(others).toEqual([]);
    expect(refused.position).toBe(position);
    expect(refused.message).toContain(`The escape ${escape} `);
    expect(refused.message).toMatch(/no escape is documented/);
    expect(() => Expressions.parse(text)).toThrow(ParseError);
  });

  it.each([
    ["'it\\'s'", "it's", "'it\\'s'"],
    ['"say \\"hi\\""', 'say "hi"', '\'say "hi"\''],
  ])('reads %s and renders it as written', (text, value, rendered) => {
    expect((Expressions.parse(text) as Lit).value).toBe(value);
    expect(roundTrip(text)).toBe(rendered);
  });

  it('keeps an escaped quote beside a plain backslash-free body', () => {
    expect(roundTrip("concat('a\\'b', 'c')")).toBe("concat('a\\'b', 'c')");
  });

  it('tells the author that a backslash cannot be written at all, not to write the character itself', () => {
    const [refused] = Expressions.parseWithDiagnostics("'a\\\\b'").errors;
    expect(refused.message).toContain(
      'a backslash cannot be written in a QuickSight string literal',
    );
    expect(refused.message).not.toContain('write the character itself');
    // Any other escape still gets the remedy that is possible.
    const [other] = Expressions.parseWithDiagnostics("'a\\tb'").errors;
    expect(other.message).toContain('write the character itself');
  });

  it("refuses a backslash path and reads the literal's own escaped quote", () => {
    // A backslash before anything but the literal's own quote is refused, so no text loses a backslash on the way through.
    const [refused, ...others] = Expressions.parseWithDiagnostics("'C:\\temp'").errors;
    expect(others).toEqual([]);
    expect(refused.message).toContain('The escape \\t ');
    expect((Expressions.parse("'it\\'s'") as Lit).value).toBe("it's");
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

  it.each(closedSet)('reads %s as a keyword, and its lower-case spelling as a field', (word) => {
    expect(Expressions.parse(word)).toBeInstanceOf(Keyword);
    const lower = Expressions.parse(word.toLowerCase());
    expect(lower).toBeInstanceOf(Field);
    expect((lower as Field).name).toBe(word.toLowerCase());
  });

  it('reads an upper-case column name as a field, so sum(SALES) is sum({SALES})', () => {
    const call = Expressions.parse('sum(SALES)') as Call;
    expect(call.args[0]).toBeInstanceOf(Field);
    expect((call.args[0] as Field).name).toBe('SALES');
    expect(call.render()).toBe('sum({SALES})');
  });

  it('reads a lower-case word that looks like a keyword as a field, which renders as a reference', () => {
    const field = Expressions.parse('pre_agg');
    expect(field).toBeInstanceOf(Field);
    expect(field.render()).toBe('{pre_agg}');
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
    const chain = '{a} + '.repeat(1000) + '{a}';
    const innerStart = (prefix: string): number => prefix.length;
    for (const prefix of ['NOT ', '-', '{a} = ', '{a} OR ']) {
      const { errors } = Expressions.parseWithDiagnostics(prefix + chain);
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toMatch(/taller than 1,000 levels/);
      // Blamed where the bound was crossed inside the chain, not at the enclosing operator token.
      expect(errors[0].position).toBeGreaterThan(innerStart(prefix));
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

  it('still reads any other unknown character as the generic text', () => {
    expect(messages('{a} # 1')).toEqual(["Unexpected character '#' at position 4"]);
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
