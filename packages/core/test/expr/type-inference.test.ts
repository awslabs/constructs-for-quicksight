// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpressionError, ExpressionTypeError, ParseError } from '../../src/errors';
import {
  BinaryOp,
  BinaryOperator,
  DatePart,
  Expr,
  Expressions,
  Field,
  Fn,
  Level,
  Lit,
  Raw,
  TypeInference,
} from '../../src/expr';
import { MAX_DEPTH } from '../../src/expr/parser';
import {
  DepthRefusal,
  MAX_ROOT_DEPTH,
  MAX_SIBLING_DEPTH,
  MAX_WALK_DEPTH,
  SiblingScope,
  createSiblingScope,
  inferInScope,
  innerAggregate,
  nestingVerdict,
} from '../../src/expr/type-inference';
import { QsType } from '../../src/types';

const schema = [
  { name: 'X', qsType: QsType.INTEGER },
  { name: 'Y', qsType: QsType.DECIMAL },
  { name: 'S', qsType: QsType.STRING },
  { name: 'D', qsType: QsType.DATETIME },
  { name: 'B', qsType: QsType.BOOLEAN },
];
const parameters = [
  { name: 'P', qsType: QsType.STRING },
  { name: 'N', qsType: QsType.INTEGER },
];
const ti = new TypeInference();
const infer = (text: string) => ti.infer(Expressions.parse(text), schema, parameters);

/** The value `run` throws; fails the row when it does not throw. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (e) {
    return e;
  }
  throw new Error('expected a throw');
}

describe('TypeInference.infer: the result type of each node kind and function', () => {
  it.each<[string, QsType]>([
    ['{X}', QsType.INTEGER],
    ['{Y}', QsType.DECIMAL],
    ['{S}', QsType.STRING],
    ['{D}', QsType.DATETIME],
    ['{B}', QsType.BOOLEAN],
    ['${P}', QsType.STRING],
    ['${N}', QsType.INTEGER],
    ["'x'", QsType.STRING],
    ['12', QsType.INTEGER],
    ['12.5', QsType.DECIMAL],
    ['true', QsType.BOOLEAN],
    ['NULL', QsType.STRING],
    ['{X} + {Y}', QsType.DECIMAL],
    ['{X} + {X}', QsType.INTEGER],
    ['{X} / {X}', QsType.DECIMAL],
    ['{X} * 2', QsType.INTEGER],
    // the parser reads a dotted number through Lit._fromNumberText, which types it DECIMAL (pinned in the next test)
    ['{X} * 1.0', QsType.DECIMAL],
    ['{X} + NULL', QsType.INTEGER],
    ['NULL + NULL', QsType.INTEGER],
    // a NULL operand takes the other operand's type and then meets every arithmetic check
    ['{B} + NULL', QsType.INTEGER],
    ['{B} * NULL', QsType.INTEGER],
    ['NULL - {B}', QsType.INTEGER],
    ['{X} / NULL', QsType.DECIMAL],
    ['NULL / {X}', QsType.DECIMAL],
    ['NULL / NULL', QsType.DECIMAL],
    ['{Y} + NULL', QsType.DECIMAL],
    ['{B} + 1', QsType.INTEGER],
    ['-{X}', QsType.INTEGER],
    ['-{Y}', QsType.DECIMAL],
    ['-{B}', QsType.INTEGER],
    ['{X} > 1', QsType.BOOLEAN],
    ["{S} = 'a'", QsType.BOOLEAN],
    ['NULL = 1', QsType.BOOLEAN],
    ['{X} = {B}', QsType.BOOLEAN],
    ['{X} > 1 AND {B}', QsType.BOOLEAN],
    ['NOT {B}', QsType.BOOLEAN],
    ['ifelse({B}, 1, 2)', QsType.INTEGER],
    ['ifelse({B}, 1, 2.5)', QsType.DECIMAL],
    ["ifelse({B}, 'a', 'b')", QsType.STRING],
    ['ifelse({B}, 1, NULL)', QsType.INTEGER],
    ['ifelse({B}, 1, {B}, 2, 3)', QsType.INTEGER],
    ['ifelse({B}, NULL, NULL)', QsType.STRING],
    ['coalesce(NULL, {Y}, {X})', QsType.DECIMAL],
    ['coalesce(NULL, NULL)', QsType.STRING],
    ['nullIf({X}, 0)', QsType.INTEGER],
    ["switch({S}, 'a', 1, 'b', 2, 0)", QsType.INTEGER],
    ['abs({X})', QsType.INTEGER],
    ['abs({Y})', QsType.DECIMAL],
    ['round({Y}, 2)', QsType.DECIMAL],
    ['round({X})', QsType.DECIMAL],
    ['mod({X}, 3)', QsType.INTEGER],
    ['ceil({Y})', QsType.INTEGER],
    ['sqrt({X})', QsType.DECIMAL],
    ['sum({X})', QsType.INTEGER],
    ['sum({Y})', QsType.DECIMAL],
    ['sum({B})', QsType.DECIMAL],
    ['sumIf({X}, {B})', QsType.INTEGER],
    ['avg({X})', QsType.DECIMAL],
    ['count({S})', QsType.INTEGER],
    ['distinct_count({S})', QsType.INTEGER],
    ['min({D})', QsType.DATETIME],
    ['max({S})', QsType.STRING],
    ['minIf({X}, {B})', QsType.INTEGER],
    ['sumOver(sum({X}), [{S}])', QsType.INTEGER],
    ['sumOver({Y}, [{S}], PRE_AGG)', QsType.DECIMAL],
    ['avgOver(sum({X}), [{S}])', QsType.DECIMAL],
    ['countOver({S}, [{D}], PRE_AGG)', QsType.INTEGER],
    ['lag(sum({X}), [{D} ASC], 1)', QsType.INTEGER],
    ['firstValue({S}, [{D} ASC], [{X}])', QsType.STRING],
    ['difference(sum({Y}), [{D} ASC], 1)', QsType.DECIMAL],
    ['runningSum(sum({X}), [{D} ASC])', QsType.INTEGER],
    ['windowSum(sum({Y}), [{D} ASC], 2, 1)', QsType.DECIMAL],
    ['rank([sum({X}) DESC])', QsType.INTEGER],
    ['percentileRank([sum({X}) DESC])', QsType.DECIMAL],
    ['percentOfTotal(sum({X}))', QsType.DECIMAL],
    ['periodToDateSum({X}, {D}, WEEK)', QsType.INTEGER],
    ['periodToDateMax({D}, {D}, MONTH)', QsType.DATETIME],
    ['periodOverPeriodDifference(sum({X}), {D})', QsType.INTEGER],
    ['periodOverPeriodPercentDifference(sum({X}), {D}, MONTH, 1)', QsType.DECIMAL],
    ["extract('MM', {D})", QsType.INTEGER],
    ["truncDate('MM', {D})", QsType.DATETIME],
    ["addDateTime(1, 'DD', {D})", QsType.DATETIME],
    ['dateDiff({D}, {D})', QsType.INTEGER],
    ["formatDate({D}, 'yyyy')", QsType.STRING],
    ['now()', QsType.DATETIME],
    ['epochDate({X})', QsType.DATETIME],
    ['isWorkDay({D})', QsType.BOOLEAN],
    ['netWorkDays({D}, {D})', QsType.INTEGER],
    ['parseInt({S})', QsType.INTEGER],
    ['parseDecimal({S})', QsType.DECIMAL],
    ['parseDate({S})', QsType.DATETIME],
    ['toString({X})', QsType.STRING],
    ['toString({S})', QsType.STRING], // a string argument is accepted: the catalog's argument type is ANY
    ['toString(NULL)', QsType.STRING],
    ['decimalToInt({Y})', QsType.INTEGER],
    ['intToDecimal({X})', QsType.DECIMAL],
    ["concat({S}, 'a')", QsType.STRING],
    ["contains({S}, 'a')", QsType.BOOLEAN],
    ['strlen({S})', QsType.INTEGER],
    ["locate({S}, 'a')", QsType.INTEGER],
    ["split({S}, ',', 1)", QsType.STRING],
    ["parseJson({S}, '$.a')", QsType.STRING],
    ['isNull({S})', QsType.BOOLEAN],
    ["in({S}, ['a'])", QsType.BOOLEAN],
  ])('%s -> %s', (text, expected) => {
    expect(infer(text)).toBe(expected);
  });

  it('types a Raw node by parsing it, and the builders the same as the parser', () => {
    expect(ti.infer(new Raw('sum({X}) / count({S})'), schema, parameters)).toBe(QsType.DECIMAL);
    expect(
      ti.infer(
        Fn.sumOver(Fn.sum(new Field('X')), [new Field('S')], Level.POST_AGG_FILTER),
        schema,
        parameters,
      ),
    ).toBe(QsType.INTEGER);
    expect(
      ti.infer(Fn.addDateTime(Lit.numValue(-1), DatePart.MM, new Field('D')), schema, parameters),
    ).toBe(QsType.DATETIME);
    expect(new Field('Y').inferType(schema, parameters)).toBe(QsType.DECIMAL);
  });

  it('reads a dotted number as a DECIMAL literal and a bare one as an INTEGER literal, through the parser', () => {
    expect((Expressions.parse('1.0') as Lit).litType).toBe('DECIMAL');
    expect((Expressions.parse('1') as Lit).litType).toBe('INTEGER');
  });

  it('types a left-deep chain of 14,704 operands without a stack overflow', () => {
    // Built from nodes: the parser refuses a chain past its 256-level budget, and this row is about the tree the inference walks.
    const leftDeep = (op: BinaryOperator, name: string): Expr => {
      let tree: Expr = new Field(name);
      for (let i = 1; i < 14_704; i++) {
        // The constructors refuse a tree past 1,000 levels, so each node is built over a leaf and then relinked.
        const next = new BinaryOp(op, new Field(name), new Field(name));
        (next as { left: Expr }).left = tree;
        tree = next;
      }
      return tree;
    };
    expect(ti.infer(leftDeep(BinaryOperator.OR, 'B'), schema, parameters)).toBe(QsType.BOOLEAN);
    expect(ti.infer(leftDeep(BinaryOperator.ADD, 'X'), schema, parameters)).toBe(QsType.INTEGER);
  });

  it('resolves a Field that names a sibling calculated field through calculatedFields', () => {
    // Flag does not type and is left out
    const siblings = {
      Margin: Expressions.parse('sum({X}) / count({S})'),
      Flag: Expressions.parse('{S} + 1'),
    };
    expect(ti.infer(Expressions.parse('{Margin} * 2'), schema, parameters, siblings)).toBe(
      QsType.DECIMAL,
    );
    expect(() => ti.infer(Expressions.parse('{Margin} * 2'), schema, parameters)).toThrow(
      /Column 'Margin' not found in schema/,
    );
    // a sibling that does not type is named with its own message, not reported as a missing column
    expect(() => ti.infer(Expressions.parse('{Flag}'), schema, parameters, siblings)).toThrow(
      /calculated field 'Flag' does not type: Incompatible type for arithmetic: left operand is STRING/,
    );
    expect(() => ti.infer(Expressions.parse('{Nope}'), schema, parameters, siblings)).toThrow(
      /Column 'Nope' not found in schema/,
    );
  });

  it('keeps typing the other fields when one sibling holds a Raw that cannot be read', () => {
    const siblings = { Bad: new Raw('{}'), Good: Expressions.parse('{X} + 1') };
    expect(ti.infer(Expressions.parse('{Good} * 2'), schema, parameters, siblings)).toBe(
      QsType.INTEGER,
    );
    expect(() => ti.infer(Expressions.parse('{Bad}'), schema, parameters, siblings)).toThrow(
      /calculated field 'Bad' does not type: Empty reference/,
    );
  });
});

describe('TypeInference.infer refusals: lenient fallbacks are errors', () => {
  it.each<[string, RegExp]>([
    ['{Missing}', /Column 'Missing' not found in schema/],
    ['${Q}', /Parameter '\$\{Q\}' not declared/],
    ['{S} + 1', /Incompatible type for arithmetic: left operand is STRING/],
    ['1 + {D}', /Incompatible type for arithmetic: right operand is DATETIME/],
    ['-{S}', /Unary minus on STRING/],
    ['{S} > 1', /Incompatible types in comparison: STRING > INTEGER/],
    ["ifelse({B}, 'a', 1)", /ifelse branches disagree: STRING, INTEGER/],
    ["switch({S}, 'a', 1, 'b', 'x', 0)", /switch results disagree/],
    ["addDateTime(1, 'DD', {S})", /addDateTime argument date must be DATETIME, got STRING/],
    ["extract('MM', {X})", /extract argument date must be DATETIME, got INTEGER/],
    ['dateDiff({D}, {S})', /dateDiff argument date2 must be DATETIME, got STRING/],
    ['parseInt({X})', /Function 'parseInt' expects \[STRING\] but argument is INTEGER/],
    ['decimalToInt({X})', /Function 'decimalToInt' expects \[DECIMAL\] but argument is INTEGER/],
    // The matrix's refused cells, one row per cell (the allowed cells are in the next test). Every example names a function
    // by its catalog class, so lag is a table calculation here.
    ['sum(sum({X}))', /Nested aggregation: sum\(sum\(/], // Aggregate(Aggregate)
    ['sum(sumIf({X}, {B}))', /Nested aggregation/], // Aggregate(Aggregate), conditional
    ['sum(max({X}))', /Nested aggregation: sum\(max\(/], // Aggregate(Aggregate)
    ['sum(sumOver(sum({X}), [{S}]))', /Nested table calculation: sum\(sumOver\(/], // Aggregate(LAC-W)
    [
      'sum(lag(sum({X}), [{D} ASC], 1))',
      /Nested table calculation: sum\(lag\(/, // Aggregate(table calculation)
    ],
    ['sum(max({X}), [{S}])', /Nested aggregation: sum\(max\(/], // LAC-A(Aggregate)
    ['sum(sum({X}, [{S}]), [{S}])', /Nested aggregation: sum\(sum\(/], // LAC-A(LAC-A)
    [
      'sum(sumOver(sum({X}), [{S}]), [{S}])',
      /Nested table calculation: sum\(sumOver\(/, // LAC-A(LAC-W) at the default level
    ],
    [
      'sum(lag(sum({X}), [{D} ASC], 1), [{S}])',
      /Nested table calculation: sum\(lag\(/, // LAC-A(table calculation)
    ],
    [
      'sum(sumOver({X}, [{S}], PRE_AGG), [{S}])',
      /Nested table calculation: sum\(sumOver\(/, // LAC-A(LAC-W at a pre level): 005 whatever the level
    ],
    [
      'sum(avgOver({X}, [{S}], PRE_AGG))',
      /Nested table calculation: sum\(avgOver\(/, // Aggregate(LAC-W at a pre level): 005 whatever the level
    ],
    [
      'sumOver(sum({X}), [{S}], PRE_AGG)',
      /Nested table calculation: sumOver\(sum\(/, // LAC-W(Aggregate) at PRE_AGG: refused pending its measurement
    ],
    [
      'sumOver(sum({X}), [{S}], PRE_FILTER)',
      /Nested table calculation: sumOver\(sum\(/, // LAC-W(Aggregate) at PRE_FILTER
    ],
    [
      'sumOver(sum({X}, [{S}]), [{S}], PRE_AGG)',
      /Nested table calculation: sumOver\(sum\(/, // LAC-W(LAC-A) at PRE_AGG
    ],
    [
      'sumOver(sum({X}, [{S}]), [{S}], PRE_FILTER)',
      /Nested table calculation: sumOver\(sum\(/, // LAC-W(LAC-A) at PRE_FILTER
    ],
    [
      'sumOver(sum({X}, [{S}]), [{S}])',
      /Nested table calculation: sumOver\(sum\(/, // LAC-W(LAC-A) at the default level (MEAS-13)
    ],
    [
      'sumOver(sum({X}, [{S}]), [{S}], POST_AGG_FILTER)',
      /Nested table calculation: sumOver\(sum\(/, // LAC-W(LAC-A) at the default level, named
    ],
    [
      'sumOver(sumOver(sum({X}), [{S}]), [{S}])',
      /Nested table calculation: sumOver\(sumOver\(/, // LAC-W(LAC-W)
    ],
    [
      'sumOver(lag(sum({X}), [{D} ASC], 1), [{S}])',
      /Nested table calculation: sumOver\(lag\(/, // LAC-W(table calculation)
    ],
    [
      'lag(sumOver(sum({X}), [{S}]), [{D} ASC], 1)',
      /Nested table calculation: lag\(sumOver\(/, // table calculation(LAC-W)
    ],
    [
      'lag(lag(sum({X}), [{D} ASC], 1), [{D} ASC], 1)',
      /Nested table calculation: lag\(lag\(/, // table calculation(table calculation)
    ],
    // The inner call is found over every first-level non-scalar descendant: a scalar call between the two hides nothing.
    ['sum(abs(max({X})))', /Nested aggregation: sum\(max\(/], // abs is scalar: Aggregate(Aggregate) still
    [
      'sum(abs(sumOver(sum({X}), [{S}])))',
      /Nested table calculation: sum\(sumOver\(/, // abs is scalar: Aggregate(LAC-W) still
    ],
    // A non-scalar call between them is itself the inner call and the descent stops there. The checker types arguments before
    // it judges the outer cell, so it reports the innermost refusal first: max(sumOver(...)) here.
    [
      'sum(max(sumOver(sum({X}), [{S}])))',
      /Nested table calculation: max\(sumOver\(/, // Aggregate(Aggregate) at sum, Aggregate(LAC-W) at max
    ],
    // An allowed call beside a forbidden sibling is still refused: every first-level inner call is judged.
    [
      'max(sum({X}, [{S}]) + sum({Y}))',
      /Nested aggregation: max\(sum\(/, // Aggregate(LAC-A) allowed, Aggregate(Aggregate) beside it
    ],
    [
      'sumOver(sum({X}) + sumOver(sum({Y}), [{S}]), [{S}])',
      /Nested table calculation: sumOver\(sumOver\(/, // LAC-W(Aggregate) allowed, LAC-W(LAC-W) beside it
    ],
    [
      'sum(sumOver({X}, [{S}], PRE_AGG) + sum({Y}))',
      /Nested table calculation: sum\(sumOver\(/, // the first inner call in source order is the one reported
    ],
    // An UnknownCall: the arity message when the Call constructor refused a known name's argument count, else unsupported.
    ['floor({X}, 2)', /Function 'floor' expects exactly 1 argument\(s\) but got 2/],
    ['frobnicate({X})', /Function 'frobnicate' is not supported/],
    ['[{S}]', /A fieldlist is not a value expression/],
    ['PRE_AGG', /A keyword is not a value expression/],
    // A node without a value type in a slot that takes a value is refused, never skipped.
    ['ifelse({B}, [{S}], 1)', /A fieldlist is not a value expression/],
    // A NULL operand takes the other operand's type and meets the same checks, so it hides nothing.
    ['{S} + NULL', /Incompatible type for arithmetic: left operand is STRING/],
    ['{D} - NULL', /Incompatible type for arithmetic: left operand is DATETIME/],
    ['NULL * {S}', /Incompatible type for arithmetic/],
    // The items of a list slot are walked: a reference, a type or a nesting inside a list is judged like any other.
    ['sumOver(sum({X}), [{Missing}])', /Column 'Missing' not found in schema/],
    ['lag(sum({X}), [{S} + 1 ASC], 1)', /Incompatible type for arithmetic: left operand is STRING/],
    ['rank([sum(sum({X})) DESC])', /Nested aggregation: sum\(sum\(/],
    ['rank([{Missing} DESC])', /Column 'Missing' not found in schema/],
  ])('%s', (text, message) => {
    expect(() => infer(text)).toThrow(ExpressionTypeError);
    expect(() => infer(text)).toThrow(message);
  });

  it('refuses a Raw whose text does not parse, with the parser message and no ParseError', () => {
    const parseMessage = (thrownBy(() => Expressions.parse('sum(')) as Error).message;
    const thrown = thrownBy(() => ti.infer(new Raw('sum('), schema, parameters));
    expect(ExpressionTypeError.isExpressionTypeError(thrown)).toBe(true);
    expect(ParseError.isParseError(thrown)).toBe(false);
    expect((thrown as ExpressionTypeError).message).toBe(parseMessage);
    expect((thrown as ExpressionTypeError).path).toBe('$');
  });

  it('reads the text of a Raw node when it looks for an inner call, as the parsed text would be read', () => {
    const rawMax = () => Fn.sum(new Raw('max({X})'));
    expect(() => ti.infer(rawMax(), schema, parameters)).toThrow(ExpressionTypeError);
    expect(() => ti.infer(rawMax(), schema, parameters)).toThrow(/Nested aggregation: sum\(max\(/);
    const rawWindow = () => Fn.sumOver(new Raw('sumOver(sum({X}), [{S}])'), [new Field('S')]);
    expect(() => ti.infer(rawWindow(), schema, parameters)).toThrow(
      /Nested table calculation: sumOver\(sumOver\(/,
    );
    expect(nestingVerdict(rawMax())?.rule).toBe('CFQ-EXPR-004');
    expect(nestingVerdict(rawMax())?.inner._entry.name).toBe('max');
    expect(nestingVerdict(rawWindow())?.rule).toBe('CFQ-EXPR-005');
    // a scalar call around the Raw hides nothing, and the text of the Raw is the same text the parser reads
    expect(nestingVerdict(Fn.sum(Fn.abs(new Raw('max({X})'))))?.rule).toBe('CFQ-EXPR-004');
    expect(nestingVerdict(Fn.sum(new Raw('abs({X}) + 1')))).toBeUndefined();
    // the allowed shape stays allowed through a Raw
    expect(ti.infer(Fn.sumOver(new Raw('sum({X})'), [new Field('S')]), schema, parameters)).toBe(
      QsType.INTEGER,
    );
    // a Raw that does not parse contributes nothing to the nesting verdict
    expect(nestingVerdict(Fn.sum(new Raw('max(')))).toBeUndefined();
  });

  it('walks a Raw inside a list slot', () => {
    expect(() =>
      ti.infer(Fn.sumOver(Fn.sum(new Field('X')), [new Raw('{S} + 1')]), schema, parameters),
    ).toThrow(/Incompatible type for arithmetic: left operand is STRING/);
  });

  it('allows the cells the nesting matrix admits: four of the sixteen', () => {
    // Aggregate(LAC-A): a lac_a-classed call WITH its partition list inside a plain Aggregate; 004 is never raised for it
    expect(infer('max(sum({X}, [{S}]))')).toBe(QsType.INTEGER);
    expect(infer('sum(max({X}, [{S}]))')).toBe(QsType.INTEGER); // the same cell with the roles swapped
    // LAC-W(Aggregate) at the default level, inferring the inner type
    expect(infer('sumOver(sum({X}), [{S}])')).toBe(QsType.INTEGER);
    // the default level named is the default level
    expect(infer('sumOver(sum({X}), [{S}], POST_AGG_FILTER)')).toBe(QsType.INTEGER);
    expect(infer('lag(sum({Y}), [{D} ASC], 1)')).toBe(QsType.DECIMAL); // table calculation(Aggregate)
    expect(infer('lag(sum({X}, [{S}]), [{D} ASC], 1)')).toBe(QsType.INTEGER); // table calculation(LAC-A)
    // rank is lac_w in the catalog, so this is LAC-W(Aggregate) at the default level
    expect(infer('rank([sum({X}) DESC])')).toBe(QsType.INTEGER);
    expect(infer('percentOfTotal(sum({X}))')).toBe(QsType.DECIMAL);
    // a scalar call between the two hides nothing, and the cell it exposes is allowed
    expect(infer('sumOver(abs(sum({X})), [{S}])')).toBe(QsType.INTEGER);
  });

  it.each<[string, string]>([
    ['an empty reference', '{}'],
    // This library escapes a backslash inside a literal as \\, so 'a\\b' parses; a literal whose last
    // quote is escaped never closes.
    ['an unterminated literal that ends in an escaped quote', "'a\\'"],
    ['a number past the finite range', `1${'0'.repeat(400)}`],
  ])(
    'refuses a Raw holding %s as a type refusal, and a sibling holding it aborts no other field',
    (_what, text) => {
      // the parser raises a ParseError for each of these three
      const parseFailure = thrownBy(() => Expressions.parse(text));
      expect(ParseError.isParseError(parseFailure)).toBe(true);
      const thrown = thrownBy(() => ti.infer(new Raw(text), schema, parameters));
      expect(ExpressionTypeError.isExpressionTypeError(thrown)).toBe(true);
      expect(ParseError.isParseError(thrown)).toBe(false);
      expect((thrown as ExpressionTypeError).path).toBe('$');
      expect(
        ti.infer(Expressions.parse('{X} + 1'), schema, parameters, { Bad: new Raw(text) }),
      ).toBe(QsType.INTEGER);
    },
  );

  it('turns any ExpressionError the parser raises for a Raw into a type refusal at the Raw', () => {
    const spy = jest.spyOn(Expressions, 'parse').mockImplementation(() => {
      throw new ExpressionError('a literal that has no spelling');
    });
    try {
      const thrown = thrownBy(() => ti.infer(Fn.abs(new Raw('1 + 1')), schema, parameters));
      expect(ExpressionTypeError.isExpressionTypeError(thrown)).toBe(true);
      expect((thrown as ExpressionTypeError).message).toBe('a literal that has no spelling');
      expect((thrown as ExpressionTypeError).path).toBe('$.args[0]');
      expect(ti.infer(new Field('X'), schema, parameters, { Bad: new Raw('2 + 2') })).toBe(
        QsType.INTEGER,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('lets an error that is not an ExpressionError out of a Raw unchanged', () => {
    const spy = jest.spyOn(Expressions, 'parse').mockImplementation(() => {
      throw new RangeError('engine failure');
    });
    try {
      expect(() => ti.infer(new Raw('3 + 3'), schema, parameters)).toThrow(RangeError);
    } finally {
      spy.mockRestore();
    }
  });

  it('carries the path of the failing node, and isExpressionTypeError recognizes it', () => {
    const thrown = thrownBy(() => infer("concat({S}, ifelse({B}, 1, 'x'))"));
    expect(ExpressionTypeError.isExpressionTypeError(thrown)).toBe(true);
    expect((thrown as ExpressionTypeError).path).toBe('$.args[1]');
    const inSlot = thrownBy(() => infer('ifelse({B}, [{S}], 1)'));
    expect((inSlot as ExpressionTypeError).path).toBe('$.args[1]');
    const deep = thrownBy(() => infer('({X} + {X}) + ({X} + {S})'));
    expect((deep as ExpressionTypeError).path).toBe('$.right');
    expect(ExpressionTypeError.isExpressionTypeError(new Error('x'))).toBe(false);
    expect(ExpressionTypeError.isExpressionTypeError(null)).toBe(false);
  });
});

describe('an undeclared parameter whose name starts with aws:', () => {
  // A dashboard declares a parameter under a name of letters and digits only, so no declaration can hold an aws: name, and the
  // refusal says so.
  // Whether the service supplies an aws: name to a calculated field on its own is not confirmed; the read is refused until it is.
  const refusalOf = (text: string): [string, string] => {
    const failure = thrownBy(() => infer(text)) as ExpressionTypeError;
    return [failure.message, failure.path];
  };

  it.each(['$aws:user', '${aws:user}'])(
    'refuses %s with a note that no declaration can hold it',
    (text) => {
      expect(refusalOf(text)).toEqual([
        "Parameter '${aws:user}' not declared (an aws: name; no parameter declaration can hold it)",
        '$',
      ]);
    },
  );

  it('refuses an undeclared name without the prefix as it always did', () => {
    expect(refusalOf('$user')).toEqual(["Parameter '${user}' not declared", '$']);
    expect(refusalOf('${Q}')).toEqual(["Parameter '${Q}' not declared", '$']);
    // the prefix is the lower-case aws: at the start of the name
    expect(refusalOf('${AWS:user}')).toEqual(["Parameter '${AWS:user}' not declared", '$']);
    expect(refusalOf('${my aws:user}')).toEqual(["Parameter '${my aws:user}' not declared", '$']);
  });

  it('notes the name of the parameter it refuses, which is the first undeclared one the walk meets', () => {
    expect(refusalOf('$aws:user = $user')).toEqual([
      "Parameter '${aws:user}' not declared (an aws: name; no parameter declaration can hold it)",
      '$.left',
    ]);
    expect(refusalOf('$user = $aws:user')).toEqual(["Parameter '${user}' not declared", '$.left']);
  });
});

describe('TypeInference.checkDeclared', () => {
  it.each<[string, QsType]>([
    ['{X} + {Y}', QsType.DECIMAL],
    ['{X}', QsType.DECIMAL],
    ['{Y}', QsType.INTEGER],
    ['{B}', QsType.INTEGER],
    ['NULL', QsType.STRING],
  ])('%s declared %s passes', (text, declared) => {
    expect(() =>
      ti.checkDeclared(Expressions.parse(text), declared, schema, parameters),
    ).not.toThrow();
  });
  it.each<[string, QsType, string]>([
    ['{S}', QsType.INTEGER, 'Type mismatch: expression infers as STRING but declared as INTEGER'],
    ['{D}', QsType.STRING, 'Type mismatch: expression infers as DATETIME but declared as STRING'],
  ])('%s declared %s throws', (text, declared, message) => {
    expect(() => ti.checkDeclared(Expressions.parse(text), declared, schema, parameters)).toThrow(
      ExpressionTypeError,
    );
    expect(() => ti.checkDeclared(Expressions.parse(text), declared, schema, parameters)).toThrow(
      message,
    );
  });

  it('refuses a 200,000-level tree built without the parser as a finding, never a RangeError', () => {
    let tree: Expr = new Field('X');
    // The constructors now refuse a tree this tall, so the chain is relinked after each node is built.
    for (let i = 0; i < 200000; i++) {
      const next = Fn.abs(new Field('Units'));
      (next as { args: Expr[] }).args = [tree];
      tree = next;
    }
    const refused = thrownBy(() => ti.checkDeclared(tree, QsType.INTEGER, schema, parameters));
    expect(refused).toBeInstanceOf(DepthRefusal);
    expect(refused).not.toBeInstanceOf(RangeError);
  });

  it('maps a stack overflow raised while typing to the too-deep finding, as infer does', () => {
    const spy = jest.spyOn(Expressions, 'parse').mockImplementation(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    try {
      const refused = thrownBy(() =>
        ti.checkDeclared(Fn.abs(new Raw('1 + 1')), QsType.INTEGER, schema, parameters),
      ) as Error;
      expect(refused).toBeInstanceOf(DepthRefusal);
      expect(refused.message).toBe('Expression nests too deeply to be typed');
      expect((refused as ExpressionTypeError).path).toBe('$');
    } finally {
      spy.mockRestore();
    }
  });

  it('lets a RangeError that is not a stack overflow out of checkDeclared unchanged', () => {
    const spy = jest.spyOn(Expressions, 'parse').mockImplementation(() => {
      throw new RangeError('engine failure');
    });
    try {
      expect(() => ti.checkDeclared(new Raw('3 + 3'), QsType.INTEGER, schema, parameters)).toThrow(
        RangeError,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('leaves a shared sibling scope clean when a stack overflow is caught while a sibling is entered', () => {
    const siblings = { calcA: Expressions.parse('{X}'), calcB: Expressions.parse('{calcA}') };
    const scope = new SiblingScope(schema, siblings);
    // the overflow lands on the first step after the name is put on the chain
    const spy = jest.spyOn(scope.typingSet, 'add').mockImplementationOnce(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    try {
      const refused = thrownBy(() =>
        ti._inferIn(Expressions.parse('{calcB}'), schema, parameters, scope),
      ) as Error;
      expect(refused).toBeInstanceOf(DepthRefusal);
    } finally {
      spy.mockRestore();
    }
    expect(scope.typing).toEqual([]);
    expect(scope.typingSet.size).toBe(0);
    expect(scope.below).toEqual([]);
    // a second infer on the same scope finds no false cycle and no skewed depth
    expect(ti._inferIn(Expressions.parse('{calcB}'), schema, parameters, scope)).toBe(
      QsType.INTEGER,
    );
    expect(ti._inferIn(Expressions.parse('{calcA}'), schema, parameters, scope)).toBe(
      QsType.INTEGER,
    );
  });
});

describe('a Field that names a sibling calculated field is read as that sibling', () => {
  const margin = Expressions.parse('sum({X}) / count({S})');
  const messageOf = (text: string, siblings?: { [name: string]: Expr }): string => {
    const failure = thrownBy(() =>
      ti.infer(Expressions.parse(text), schema, parameters, siblings),
    ) as Error;
    return failure.message;
  };

  it('finds the inner aggregate behind a sibling, with the text the inlined form has', () => {
    const siblings = { Margin: margin };
    expect(messageOf('sum({Margin})', siblings)).toBe(messageOf('sum(sum({X}) / count({S}))'));
    expect(messageOf('sum({Margin})', siblings)).toMatch(/Nested aggregation: sum\(sum\(/);
    expect(messageOf('sumOver({Margin}, [{S}], PRE_AGG)', siblings)).toBe(
      messageOf('sumOver(sum({X}) / count({S}), [{S}], PRE_AGG)'),
    );
  });

  it('reads a sibling that names another sibling, and a sibling that is a Raw', () => {
    const siblings = {
      Margin: margin,
      Doubled: Expressions.parse('{Margin} * 2'),
      Peak: new Raw('max({X})'),
    };
    expect(messageOf('sum({Doubled})', siblings)).toMatch(/Nested aggregation: sum\(sum\(/);
    expect(messageOf('sum({Peak})', siblings)).toMatch(/Nested aggregation: sum\(max\(/);
  });

  it('leaves a plain sibling, a column of the same name and a scalar call around a sibling clean', () => {
    const siblings = {
      Plain: Expressions.parse('{X} * 2'),
      X: margin, // a schema column of the same name wins, as it does for the type
    };
    expect(ti.infer(Expressions.parse('sum({Plain})'), schema, parameters, siblings)).toBe(
      QsType.INTEGER,
    );
    expect(ti.infer(Expressions.parse('sum({X})'), schema, parameters, siblings)).toBe(
      QsType.INTEGER,
    );
    expect(ti.infer(Expressions.parse('abs({Plain})'), schema, parameters, siblings)).toBe(
      QsType.INTEGER,
    );
  });

  it('gives nestingVerdict the sibling trees to read through', () => {
    const trees = new Map([['Margin', margin]]);
    const call = Expressions.parse('sum({Margin})') as Parameters<typeof nestingVerdict>[0];
    expect(nestingVerdict(call)).toBeUndefined();
    expect(nestingVerdict(call, trees)?.rule).toBe('CFQ-EXPR-004');
    expect(nestingVerdict(call, trees)?.inner._entry.name).toBe('sum');
    expect(
      nestingVerdict(call, new Map([['Margin', Expressions.parse('{X} * 2')]])),
    ).toBeUndefined();
  });
});

describe('the nesting read of a sibling is made once per tree', () => {
  const build = () => ({
    c0: Expressions.parse('coalesce({X}, {X}, {X})'),
    c: Expressions.parse('{c0} + {c0}'),
  });
  const sixty = Array.from({ length: 60 }, () => 'sum({c})').join(' + ');

  it('reads the children of a sibling tree once however many calls name it', () => {
    const siblings = build();
    const spy = jest.spyOn(siblings.c0, 'children');
    try {
      expect(ti.infer(Expressions.parse(sixty), schema, parameters, siblings)).toBe(QsType.INTEGER);
      expect(spy).toHaveBeenCalledTimes(1);
      // the same tree objects under a new scope are not read again
      expect(ti.infer(Expressions.parse(sixty), schema, parameters, siblings)).toBe(QsType.INTEGER);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    // new tree objects are new summaries
    const fresh = build();
    const freshSpy = jest.spyOn(fresh.c0, 'children');
    try {
      ti.infer(Expressions.parse(sixty), schema, parameters, fresh);
      expect(freshSpy).toHaveBeenCalledTimes(1);
    } finally {
      freshSpy.mockRestore();
    }
  });

  describe('keeps what the walk finds, in order and content', () => {
    const trees = (texts: { [name: string]: string }): Map<string, Expr> =>
      new Map(Object.entries(texts).map(([name, text]) => [name, Expressions.parse(text)]));
    const call = (text: string) => Expressions.parse(text) as Parameters<typeof nestingVerdict>[0];

    it('reads a diamond once', () => {
      const t = trees({ A: '{B} + {C}', B: '{C} * 2', C: 'max({X})' });
      expect(innerAggregate(call('sum({A})'), t)).toEqual([t.get('C')]);
      const verdict = nestingVerdict(call('sum({A})'), t);
      expect(verdict?.rule).toBe('CFQ-EXPR-004');
      expect(verdict?.inner).toBe(t.get('C'));
    });

    it('judges the first refused pair in source order', () => {
      const a = trees({ Y: 'min({X})', W: 'abs({Y}) + sum({X})' });
      expect(nestingVerdict(call('max({W})'), a)?.inner).toBe(a.get('Y'));
      const b = trees({ P: 'sum({X}, [{S}])', R: 'sum({X})' });
      expect(nestingVerdict(call('sum({P} + {R})'), b)?.inner).toBe(b.get('R'));
      const c = trees({ D: 'max({X})', E: 'min({X})' });
      expect(nestingVerdict(call('sum({E} + {D})'), c)?.inner).toBe(c.get('E'));
    });

    it('reads a sibling once across the whole walk', () => {
      const t = trees({ Y: 'min({X})', W: '{Y} + sum({X})' });
      for (const outer of ['max({Y} + {W})', 'max({W} + {Y})']) {
        const verdict = nestingVerdict(call(outer), t);
        expect(verdict?.rule).toBe('CFQ-EXPR-004');
        expect(verdict?.inner._entry.name).toBe('min');
      }
    });

    it('ends a cycle', () => {
      const loop = trees({ A: '{B} + 1', B: '{A} + 1' });
      expect(nestingVerdict(call('sum({A})'), loop)).toBeUndefined();
      const loopWithAggregate = trees({ A: '{B} + 1', B: 'max({A})' });
      const verdict = nestingVerdict(call('sum({A})'), loopWithAggregate);
      expect(verdict?.rule).toBe('CFQ-EXPR-004');
      expect(verdict?.inner).toBe(loopWithAggregate.get('B'));
      const mixed = trees({ A: '{B} + sum({X})', B: '{A}' });
      const mixedVerdict = nestingVerdict(call('max({B})'), mixed);
      expect(mixedVerdict?.rule).toBe('CFQ-EXPR-004');
      expect(mixedVerdict?.inner._entry.name).toBe('sum');
      expect(() =>
        // P and Q, not A and B: this file's schema has a column B, which would win over a sibling
        ti.infer(Expressions.parse('{P}'), schema, parameters, {
          P: Expressions.parse('{Q} + 1'),
          Q: Expressions.parse('{P} + 1'),
        }),
      ).toThrow('Calculated fields form a cycle: P -> Q -> P');
    });

    it('reads a tree met under two names once per name, as the walk always has', () => {
      const shared = Expressions.parse('max({X})');
      const t = new Map<string, Expr>([
        ['One', shared],
        ['Two', shared],
      ]);
      expect(innerAggregate(call('sum({One} + {Two})'), t)).toEqual([shared, shared]);
      // one name used twice is read once
      expect(innerAggregate(call('sum({One} + {One})'), t)).toEqual([shared]);
    });

    it('reads a Raw sibling that does not parse as nothing', () => {
      const t = new Map<string, Expr>([['P', new Raw('max(')]]);
      expect(nestingVerdict(call('sum({P})'), t)).toBeUndefined();
    });
  });
});

describe('NOT types as BOOLEAN or is refused', () => {
  const failureOf = (text: string): ExpressionTypeError =>
    thrownBy(() => infer(text)) as ExpressionTypeError;

  it('types NOT over a BOOLEAN or a NULL operand as BOOLEAN', () => {
    expect(infer('NOT {B}')).toBe(QsType.BOOLEAN);
    expect(infer('NOT nullif({B}, {B})')).toBe(QsType.BOOLEAN);
  });

  it('refuses NOT over an INTEGER or DECIMAL operand at the operand path', () => {
    const integer = failureOf('NOT {X}');
    expect(ExpressionTypeError.isExpressionTypeError(integer)).toBe(true);
    expect(integer.message).toMatch(/^NOT on INTEGER$/);
    expect(integer.path).toBe('$.x');
    expect(failureOf('NOT 1.5').message).toMatch(/^NOT on DECIMAL$/);
  });

  it('refuses NOT over a STRING or DATETIME operand at the operand path', () => {
    const str = failureOf('NOT {S}');
    expect(ExpressionTypeError.isExpressionTypeError(str)).toBe(true);
    expect(str.message).toMatch(/^NOT on STRING$/);
    expect(str.path).toBe('$.x');
    expect(failureOf('NOT {D}').message).toMatch(/^NOT on DATETIME$/);
    expect(failureOf('ifelse(NOT {S}, 1, 0)').message).toMatch(/^NOT on STRING$/);
  });

  // In QuickSight's expression grammar NOT applies to the operand right after it, so NOT {X} > 1 is (NOT {X}) > 1.
  const HINT = ': NOT applies to its operand alone; write NOT (x > y)';

  it('says how to write the comparison when a comparison reads the refused NOT as its left side', () => {
    const integer = failureOf('NOT {X} > 1');
    expect(integer.message).toBe(`NOT on INTEGER${HINT}`);
    expect(integer.path).toBe('$.left.x');
    expect(failureOf("NOT {S} = 'x'").message).toBe(
      'NOT on STRING: NOT applies to its operand alone; write NOT (x = y)',
    );
    // the comparison is the innermost operator of the chain the NOT starts
    const chained = failureOf('NOT {X} = 1 AND {B}');
    expect(chained.message).toBe(
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x = y)',
    );
    expect(chained.path).toBe('$.left.left.x');
  });

  it.each<[string, string]>([
    ['NOT {X} = 1', 'NOT on INTEGER: NOT applies to its operand alone; write NOT (x = y)'],
    ['NOT {X} <> 1', 'NOT on INTEGER: NOT applies to its operand alone; write NOT (x <> y)'],
    ['NOT {X} < 1', 'NOT on INTEGER: NOT applies to its operand alone; write NOT (x < y)'],
    ['NOT {X} <= 1', 'NOT on INTEGER: NOT applies to its operand alone; write NOT (x <= y)'],
    ['NOT {X} > 1', 'NOT on INTEGER: NOT applies to its operand alone; write NOT (x > y)'],
    ['NOT {X} >= 1', 'NOT on INTEGER: NOT applies to its operand alone; write NOT (x >= y)'],
  ])(
    'writes the operator of the comparison that reads the refused NOT into the hint: %s',
    (text, message) => {
      const failure = failureOf(text);
      expect([failure.message, failure.path]).toEqual([message, '$.left.x']);
    },
  );

  it('takes the operator from the comparison that reads the NOT, and takes it when the NOT is entered', () => {
    // NOT {X} < 1 = true is ((NOT {X}) < 1) = true: the < reads the NOT, and the = above it reads the < comparison.
    const below = failureOf('NOT {X} < 1 = true');
    expect([below.message, below.path]).toEqual([
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x < y)',
      '$.left.left.x',
    ]);
    // The < comparison inside the NOT's operand is typed before the NOT is refused; the hint keeps the = that reads the NOT.
    const inside = failureOf('NOT ({X} + (NOT {B} < 1)) = 1');
    expect([inside.message, inside.path]).toEqual([
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x = y)',
      '$.left.x',
    ]);
  });

  it('keeps the hint when the refused NOT holds a comparison of its own inside its operand', () => {
    // The outer comparison reads the outer NOT as its left side, so that NOT's refusal carries the hint; the comparison inside
    // its operand reads the inner NOT, which types as BOOLEAN and is not refused.
    const nested = failureOf('NOT ({X} + (NOT {B} > 1)) > 1');
    expect(nested.message).toBe(`NOT on INTEGER${HINT}`);
    expect(nested.path).toBe('$.left.x');
    // the same when the inner comparison starts the chain of the sum inside the operand
    const leading = failureOf('NOT ((NOT {B} = true) + 1) > 0');
    expect(leading.message).toBe(`NOT on INTEGER${HINT}`);
    expect(leading.path).toBe('$.left.x');
  });

  // In QuickSight's expression grammar NOT {X} + 1 > 0 is ((NOT {X}) + 1) > 0, where 1.0.0 read it as NOT (({X} + 1) > 0). A
  // comparison that reads the NOT through arithmetic alone gives the hint its own operator: the first operator above the
  // arithmetic, so when one comparison reads another, the inner one names it.
  it.each<[string, string, string]>([
    [
      'NOT {X} + 1 > 0',
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x > y)',
      '$.left.left.x',
    ],
    [
      'NOT {X} - 1 < 0',
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x < y)',
      '$.left.left.x',
    ],
    [
      'NOT {X} * 2 <= 1',
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x <= y)',
      '$.left.left.x',
    ],
    [
      'NOT {X} / 2 <> 1',
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x <> y)',
      '$.left.left.x',
    ],
    [
      'NOT {X} % 2 = 0',
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x = y)',
      '$.left.left.x',
    ],
    [
      'NOT {X} ^ 2 >= 1',
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x >= y)',
      '$.left.left.x',
    ],
    [
      'NOT {X} * 2 + 1 = 0',
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x = y)',
      '$.left.left.left.x',
    ],
    [
      'NOT {X} + 1 > 0 = true',
      'NOT on INTEGER: NOT applies to its operand alone; write NOT (x > y)',
      '$.left.left.left.x',
    ],
  ])(
    "hints the NOT a comparison reads through arithmetic alone, with that comparison's operator: %s",
    (text, message, path) => {
      const failure = failureOf(text);
      expect([failure.message, failure.path]).toEqual([message, path]);
    },
  );

  // No hint where no comparison reads the NOT as the leftmost operand of its left side through arithmetic alone: the NOT is a
  // right operand or not the leftmost one, or a logical operator (written with parentheses) or the top of the text comes first,
  // or a minus or another NOT reads the refused NOT as its operand.
  it.each<[string, string]>([
    ['1 = NOT {X}', '$.right.x'],
    ['1 + NOT {X} > 0', '$.left.right.x'],
    ['(NOT {X} AND {B}) > 0', '$.left.left.x'],
    ['(NOT {X} + 1 OR {B}) = 0', '$.left.left.left.x'],
    ['NOT {X} + 1 AND {B}', '$.left.left.x'],
    ['NOT {X} + 1', '$.left.x'],
    ['-NOT {X} > 0', '$.left.x.x'],
    ['NOT NOT {X} > 1', '$.left.x.x'],
  ])('adds no hint to the refused NOT of %s', (text, path) => {
    const failure = failureOf(text);
    expect([failure.message, failure.path]).toEqual(['NOT on INTEGER', path]);
  });

  // The comparison that reads the NOT gives the same hint when it refuses its own operand types: NOT {B} = 'x' is
  // (NOT {B}) = 'x', a BOOLEAN against a STRING.
  it.each<[string, string, string]>([
    [
      "NOT NULL = 'x'",
      'Incompatible types in comparison: BOOLEAN = STRING: NOT applies to its operand alone; write NOT (x = y)',
      '$',
    ],
    [
      "NOT {B} = 'x'",
      'Incompatible types in comparison: BOOLEAN = STRING: NOT applies to its operand alone; write NOT (x = y)',
      '$',
    ],
    [
      "NOT {B} <> 'x'",
      'Incompatible types in comparison: BOOLEAN <> STRING: NOT applies to its operand alone; write NOT (x <> y)',
      '$',
    ],
    [
      "NOT {B} + 1 = 'x'",
      'Incompatible types in comparison: INTEGER = STRING: NOT applies to its operand alone; write NOT (x = y)',
      '$',
    ],
    [
      "NOT {B} = 'x' AND {B}",
      'Incompatible types in comparison: BOOLEAN = STRING: NOT applies to its operand alone; write NOT (x = y)',
      '$.left',
    ],
    [
      "NOT {B} < 'x' = true",
      'Incompatible types in comparison: BOOLEAN < STRING: NOT applies to its operand alone; write NOT (x < y)',
      '$.left',
    ],
  ])(
    'hints the refusal of the comparison that reads the NOT, with that comparison operator: %s',
    (text, message, path) => {
      const failure = failureOf(text);
      expect([failure.message, failure.path]).toEqual([message, path]);
    },
  );

  // No hint on a comparison that reads no NOT: no NOT at all, a NOT on the right, a NOT that a logical operator reads first, or a
  // comparison above the one that reads the NOT (NOT {B} < 1 = 'x' is ((NOT {B}) < 1) = 'x', and the < reads the NOT).
  it.each<[string, string, string]>([
    ["{B} = 'x'", 'Incompatible types in comparison: BOOLEAN = STRING', '$'],
    ["'x' = NOT {B}", 'Incompatible types in comparison: STRING = BOOLEAN', '$'],
    ["NOT {B} AND {B} = 'x'", 'Incompatible types in comparison: BOOLEAN = STRING', '$.right'],
    ["(NOT {B} AND {B}) = 'x'", 'Incompatible types in comparison: BOOLEAN = STRING', '$'],
    ["NOT {B} < 1 = 'x'", 'Incompatible types in comparison: BOOLEAN = STRING', '$'],
  ])('adds no hint to the refused comparison of %s', (text, message, path) => {
    const failure = failureOf(text);
    expect([failure.message, failure.path]).toEqual([message, path]);
  });

  it('types NOT over a comparison, and a comparison over NOT of a BOOLEAN or a NULL, as BOOLEAN', () => {
    expect(infer('NOT ({X} > 1)')).toBe(QsType.BOOLEAN);
    expect(infer('NOT {B} > 1')).toBe(QsType.BOOLEAN);
    expect(infer('NOT NULL > 1')).toBe(QsType.BOOLEAN);
  });
});

describe('mod() types as the % operator does', () => {
  // mod(a, b) and a % b are two spellings of one operation, so both take the arithmetic rule: DECIMAL when either operand is
  // DECIMAL and INTEGER otherwise, a BOOLEAN operand read as INTEGER, a NULL operand taking the other operand's type, and two
  // NULLs read as INTEGER. A reader of the type (intToDecimal, sum, a dataset column) then treats the two spellings alike.
  const columns = [
    { name: 'qty', qsType: QsType.INTEGER },
    { name: 'price', qsType: QsType.DECIMAL },
    { name: 'flag', qsType: QsType.BOOLEAN },
    { name: 'label', qsType: QsType.STRING },
    { name: 'shipped', qsType: QsType.DATETIME },
  ];
  /** The type `text` reads as, or the message and path of the refusal it draws. */
  const outcomeOf = (text: string): string => {
    try {
      return ti.infer(Expressions.parse(text), columns, []);
    } catch (e) {
      if (!ExpressionTypeError.isExpressionTypeError(e)) throw e;
      return `${(e as ExpressionTypeError).message} at ${(e as ExpressionTypeError).path}`;
    }
  };

  // [the call, the same operation written with %, the type both read as]
  it.each<[string, string, QsType]>([
    ['mod({qty}, 1.5)', '{qty} % 1.5', QsType.DECIMAL],
    ['mod({qty}, {price})', '{qty} % {price}', QsType.DECIMAL],
    ['mod({flag}, 2)', '{flag} % 2', QsType.INTEGER],
    ['mod({flag}, {flag})', '{flag} % {flag}', QsType.INTEGER],
    ['mod(NULL, 2)', 'NULL % 2', QsType.INTEGER],
    ['mod(NULL, NULL)', 'NULL % NULL', QsType.INTEGER],
  ])('types %s and %s alike, as %s', (call, operator, expected) => {
    expect([outcomeOf(call), outcomeOf(operator)]).toEqual([expected, expected]);
  });

  // Known divergence from 1.0.0: 1.0.0 gave each of these calls the type below, but it refused the % operator ("`%` is not
  // supported here; write mod(x, y)"), so only the call half of each pair held there.
  it.each<[string, string, QsType]>([
    ['mod({qty}, 2)', '{qty} % 2', QsType.INTEGER],
    ['mod({price}, 2)', '{price} % 2', QsType.DECIMAL],
    ['mod(2, {flag})', '2 % {flag}', QsType.INTEGER],
    ['mod(NULL, 1.5)', 'NULL % 1.5', QsType.DECIMAL],
  ])(
    'known divergence: types %s and %s alike, as %s, where 1.0.0 typed only the call and refused the operator',
    (call, operator, expected) => {
      expect([outcomeOf(call), outcomeOf(operator)]).toEqual([expected, expected]);
    },
  );

  it('refuses intToDecimal over a remainder by a decimal with one message, whichever way it is written', () => {
    const refusal =
      "Function 'intToDecimal' expects [INTEGER] but argument is DECIMAL at $.args[0]";
    expect([
      outcomeOf('intToDecimal(mod({qty}, 1.5))'),
      outcomeOf('intToDecimal({qty} % 1.5)'),
    ]).toEqual([refusal, refusal]);
  });

  // Known divergence from 1.0.0, which typed a BOOLEAN or a NULL first operand DECIMAL and an INTEGER first operand INTEGER: the
  // readers of the type that the change reaches, each beside the same reader over %.
  // [the call inside a reader of its type, the same reader over %, what both read as]
  it.each<[string, string, string]>([
    [
      'decimalToInt(mod({flag}, 2))',
      'decimalToInt({flag} % 2)',
      "Function 'decimalToInt' expects [DECIMAL] but argument is INTEGER at $.args[0]",
    ],
    [
      'decimalToInt(mod(NULL, 2))',
      'decimalToInt(NULL % 2)',
      "Function 'decimalToInt' expects [DECIMAL] but argument is INTEGER at $.args[0]",
    ],
    ['decimalToInt(mod({qty}, 1.5))', 'decimalToInt({qty} % 1.5)', QsType.INTEGER],
    // The widened type of an ifelse follows its mod() branch: INTEGER where 1.0.0 read DECIMAL, and DECIMAL where it read INTEGER.
    ['ifelse({flag}, mod({flag}, 2), 1)', 'ifelse({flag}, {flag} % 2, 1)', QsType.INTEGER],
    ['ifelse({flag}, mod({qty}, 1.5), 1)', 'ifelse({flag}, {qty} % 1.5, 1)', QsType.DECIMAL],
  ])(
    'known divergence: reads %s and %s alike, as %s, where 1.0.0 typed the call differently',
    (call, operator, expected) => {
      expect([outcomeOf(call), outcomeOf(operator)]).toEqual([expected, expected]);
    },
  );

  // [the call inside a reader of its type, the same reader over %, the type both read as]
  it.each<[string, string, QsType]>([
    // sum keeps an INTEGER measure INTEGER and reads every other measure as DECIMAL.
    ['sum(mod({qty}, 1.5))', 'sum({qty} % 1.5)', QsType.DECIMAL],
  ])('types %s and %s alike, as %s', (call, operator, expected) => {
    expect([outcomeOf(call), outcomeOf(operator)]).toEqual([expected, expected]);
  });

  // Known divergence from 1.0.0: mod() of two integers was INTEGER there too, so 1.0.0 gave each call the type below, but it
  // refused the % operator, so only the call half of each pair held there.
  it.each<[string, string, QsType]>([
    ['intToDecimal(mod({qty}, 2))', 'intToDecimal({qty} % 2)', QsType.DECIMAL],
    ['sum(mod({qty}, 2))', 'sum({qty} % 2)', QsType.INTEGER],
  ])(
    'known divergence: types %s and %s alike, as %s, where 1.0.0 typed only the call and refused the operator',
    (call, operator, expected) => {
      expect([outcomeOf(call), outcomeOf(operator)]).toEqual([expected, expected]);
    },
  );

  // Known limitation, recorded in docs/limitations.md. A first operand that is no number (a string or a date) leaves mod() at
  // DECIMAL, as in 1.0.0, and the call is not refused: the type pass checks the type of an argument only in a DATETIME slot and
  // for the conversion functions (intToDecimal and its kin), and mod() is neither, where the % operator refuses a STRING or
  // DATETIME operand. No measurement says that the service refuses mod() over such an operand, so these rows pin what the
  // library does and not a rule of the service.
  it.each(["mod('a', 2)", 'mod({label}, 2)', 'mod({shipped}, 2)'])(
    'known limitation: types %s as DECIMAL, though % refuses a string or date operand',
    (text) => {
      expect(outcomeOf(text)).toBe(QsType.DECIMAL);
    },
  );

  // A second operand that is no number leaves mod() at the type 1.0.0 gave it as well: the first operand's type when that is
  // INTEGER or DECIMAL, and DECIMAL otherwise, so a BOOLEAN or a NULL first operand reads DECIMAL here.
  it.each<[string, QsType]>([
    ["mod({qty}, 'a')", QsType.INTEGER],
    ['mod({qty}, {label})', QsType.INTEGER],
    ['mod({qty}, {shipped})', QsType.INTEGER],
    ['mod({price}, {label})', QsType.DECIMAL],
    ["mod({price}, 'a')", QsType.DECIMAL],
    ['mod({flag}, {label})', QsType.DECIMAL],
    ['mod(NULL, {label})', QsType.DECIMAL],
  ])('types %s as %s, the type 1.0.0 gave it', (text, expected) => {
    expect(outcomeOf(text)).toBe(expected);
  });

  // abs() keeps its own rule: the type of its argument when that is a number, and DECIMAL for anything else, a BOOLEAN included.
  it.each<[string, QsType]>([
    ['abs({flag})', QsType.DECIMAL],
    ['abs(NULL)', QsType.DECIMAL],
  ])('types %s as %s', (text, expected) => {
    expect(outcomeOf(text)).toBe(expected);
  });
});

describe('sibling calculated fields are typed in dependency order', () => {
  it('types a chain of siblings, whatever order the keys are in', () => {
    const forward = {
      Inc: Expressions.parse('{X} + 1'),
      Twice: Expressions.parse('{Inc} * 2'),
      Half: Expressions.parse('{Twice} / 2'),
    };
    const backward = { Half: forward.Half, Twice: forward.Twice, Inc: forward.Inc };
    for (const siblings of [forward, backward]) {
      const typeOf = (text: string): QsType =>
        ti.infer(Expressions.parse(text), schema, parameters, siblings);
      expect(typeOf('{Twice}')).toBe(QsType.INTEGER);
      expect(typeOf('{Half}')).toBe(QsType.DECIMAL);
      expect(typeOf('{Inc} + {Twice} + {Half}')).toBe(QsType.DECIMAL);
    }
  });

  it('types a sibling that holds only NULL as STRING, as the expression itself would', () => {
    const siblings = {
      Nothing: Expressions.parse('NULL'),
      Wrapped: Expressions.parse('{Nothing}'),
    };
    expect(ti.infer(Expressions.parse('{Wrapped}'), schema, parameters, siblings)).toBe(
      QsType.STRING,
    );
  });

  it('refuses a cycle once, naming every field on it', () => {
    const siblings = { P: Expressions.parse('{Q}'), Q: Expressions.parse('{P}') };
    const refused = thrownBy(() =>
      ti.infer(Expressions.parse('{P}'), schema, parameters, siblings),
    ) as ExpressionTypeError;
    expect(ExpressionTypeError.isExpressionTypeError(refused)).toBe(true);
    expect(refused.message).toBe('Calculated fields form a cycle: P -> Q -> P');
    // a field that depends on the cycle reads the same refusal, not a prefixed copy of it
    const dependent = { ...siblings, R: Expressions.parse('{P} + 1') };
    const message = (
      thrownBy(() => ti.infer(Expressions.parse('{R}'), schema, parameters, dependent)) as Error
    ).message;
    expect(message).toBe('Calculated fields form a cycle: P -> Q -> P');
  });

  describe('a chain of sibling references is bounded', () => {
    const chain = (n: number): { [name: string]: Expr } => {
      const out: { [name: string]: Expr } = {};
      // n siblings: c0 .. c(n-1), each naming the next, the last one a column
      for (let i = 0; i < n - 1; i++) out[`c${i}`] = Expressions.parse(`{c${i + 1}}`);
      out[`c${n - 1}`] = Expressions.parse('{X}');
      return out;
    };
    const DEEP = 'Calculated fields nest deeper than 256 levels: c0 -> ... -> c256';

    it('types a chain of 256 siblings and refuses a 257th link with one message, not a RangeError', () => {
      expect(ti.infer(Expressions.parse('{c0}'), schema, parameters, chain(256))).toBe(
        QsType.INTEGER,
      );
      const refused = thrownBy(() =>
        ti.infer(Expressions.parse('{c0}'), schema, parameters, chain(257)),
      ) as Error;
      expect(ExpressionTypeError.isExpressionTypeError(refused)).toBe(true);
      expect(refused.message).toBe(DEEP);
    });

    it('refuses a chain of 5,000 siblings with the depth message and no stack overflow', () => {
      const refused = thrownBy(() =>
        ti.infer(Expressions.parse('{c0}'), schema, parameters, chain(5000)),
      ) as Error;
      expect(ExpressionTypeError.isExpressionTypeError(refused)).toBe(true);
      expect(refused.message).toBe(DEEP);
    });

    it('passes the depth refusal through a dependent sibling unchanged', () => {
      const siblings = { ...chain(5000), Dep: Expressions.parse('{c0} + 1') };
      const refused = thrownBy(() =>
        ti.infer(Expressions.parse('{Dep}'), schema, parameters, siblings),
      ) as Error;
      // Dep is the outermost name on the chain, so the message starts at Dep; no enclosing level adds a prefix
      expect(refused.message).toBe(
        'Calculated fields nest deeper than 256 levels: Dep -> ... -> c255',
      );
      expect(refused.message).not.toContain('does not type:');
    });

    it('gives one verdict for a sibling whichever expression is typed first', () => {
      const siblings = chain(257);
      for (const text of ['{c0}', '{c1} + {c0}', '{c0} + {c1}', '{c1} + {c1} + {c0}']) {
        const refused = thrownBy(() =>
          ti.infer(Expressions.parse(text), schema, parameters, siblings),
        ) as Error;
        expect(refused.message).toBe(DEEP);
      }
      // the sibling one link shorter is typed, alone and beside the one that is refused
      expect(ti.infer(Expressions.parse('{c1}'), schema, parameters, siblings)).toBe(
        QsType.INTEGER,
      );
    });

    it('does not keep a depth refusal for the siblings it passed through', () => {
      const siblings = chain(257);
      const scope = new SiblingScope(schema, siblings);
      expect(() => ti._inferIn(Expressions.parse('{c0}'), schema, parameters, scope)).toThrow(DEEP);
      // c1 is read from a scope that has just refused c0, and still types, with no message about c0
      expect(ti._inferIn(Expressions.parse('{c1}'), schema, parameters, scope)).toBe(
        QsType.INTEGER,
      );
      expect(() => ti._inferIn(Expressions.parse('{c0}'), schema, parameters, scope)).toThrow(DEEP);
    });
  });

  describe('a chain of sibling bodies is bounded in expression levels', () => {
    // each body is seven nested calls around the next name: eight levels a link
    const heavy = (n: number): { [name: string]: Expr } => {
      const out: { [name: string]: Expr } = {};
      for (let i = 0; i < n - 1; i++) {
        out[`c${i}`] = Expressions.parse(`abs(abs(abs(abs(abs(abs(abs({c${i + 1}})))))))`);
      }
      out[`c${n - 1}`] = Expressions.parse('{X}');
      return out;
    };
    const WALK = 'Expressions nest deeper than 512 levels through calculated field c0';

    it('types a chain of nested bodies up to the limit', () => {
      expect(ti.infer(Expressions.parse('{c0}'), schema, parameters, heavy(60))).toBe(
        QsType.INTEGER,
      );
    });

    it('refuses 256 siblings with nested bodies with one message, not a RangeError', () => {
      const refused = thrownBy(() =>
        ti.infer(Expressions.parse('{c0}'), schema, parameters, heavy(256)),
      ) as Error;
      expect(ExpressionTypeError.isExpressionTypeError(refused)).toBe(true);
      expect(refused.message).toBe(WALK);
    });

    // a body of n nested calls around the next name (or the column X when no name follows)
    const nested = (n: number, inner: string): Expr =>
      Expressions.parse(`${'abs('.repeat(n)}${inner}${')'.repeat(n)}`);

    it('counts levels inside sibling bodies, not the levels of the expression that names the sibling', () => {
      // a condition built with Fn (no parser limit) 300 levels deep, naming a sibling of 250 levels
      let condition: Expr = new Field('c0');
      for (let i = 0; i < 300; i++) condition = Fn.abs(condition);
      const siblings = { c0: nested(250, '{X}') };
      expect(ti.infer(condition, schema, parameters, siblings)).toBe(QsType.INTEGER);
    });

    it('types a tree of 500 levels built with Fn that names a trivial sibling', () => {
      let condition: Expr = new Field('Triv');
      for (let i = 0; i < 500; i++) condition = Fn.abs(condition);
      const siblings = { Triv: Expressions.parse('{X} + 1') };
      expect(ti.infer(condition, schema, parameters, siblings)).toBe(QsType.INTEGER);
    });

    it('types two chained siblings of 250 levels each under a condition of 20 levels', () => {
      const siblings = { c0: nested(250, '{c1}'), c1: nested(250, '{X}') };
      const text = `${'abs('.repeat(20)}{c0}${')'.repeat(20)}`;
      expect(ti.infer(Expressions.parse(text), schema, parameters, siblings)).toBe(QsType.INTEGER);
      // the same verdict when the second sibling is read first
      const again = new SiblingScope(schema, siblings);
      ti._inferIn(Expressions.parse('{c1}'), schema, parameters, again);
      expect(ti._inferIn(Expressions.parse(text), schema, parameters, again)).toBe(QsType.INTEGER);
    });

    it('counts the body of a calculated field validated as a root, so R and {R} get one verdict', () => {
      const siblings = {
        R: nested(200, '{a}'),
        a: nested(200, '{b}'),
        b: nested(200, '{X}'),
      };
      const message = 'Expressions nest deeper than 512 levels through calculated field R';
      // as a root, R counts its own 200 levels as well as a's and b's: about 600, past the limit
      const alone = thrownBy(() => ti.infer(siblings.R, schema, parameters, siblings)) as Error;
      expect(alone).toBeInstanceOf(DepthRefusal);
      expect(alone.message).toBe(message);
      // an expression naming R reaches the same levels and gets the same refusal
      const named = thrownBy(() =>
        ti.infer(Expressions.parse('{R}'), schema, parameters, siblings),
      ) as Error;
      expect(named).toBeInstanceOf(DepthRefusal);
      expect(named.message).toBe(message);
    });

    it('types R as a root and {R} alike when the bodies on the chain fit', () => {
      const siblings = {
        R: nested(100, '{a}'),
        a: nested(100, '{b}'),
        b: nested(100, '{X}'),
      };
      expect(ti.infer(siblings.R, schema, parameters, siblings)).toBe(QsType.INTEGER);
      expect(ti.infer(Expressions.parse('{R}'), schema, parameters, siblings)).toBe(QsType.INTEGER);
    });

    it('counts the body of a root named as a calculated field when the tree is a copy of the field', () => {
      const siblings = { R: nested(250, '{a}'), a: nested(250, '{b}'), b: nested(250, '{X}') };
      const explicit = new SiblingScope(schema, siblings);
      // a copy of R's tree, as the validator's expanded tree is, so it is not the same object
      const copy = nested(250, '{a}');
      const refused = thrownBy(() => ti._inferIn(copy, schema, parameters, explicit, 'R')) as Error;
      expect(refused).toBeInstanceOf(DepthRefusal);
      expect(refused.message).toBe(
        'Expressions nest deeper than 512 levels through calculated field R',
      );
    });

    const ROOT = 'Expression nests deeper than 512 levels';

    it('gives a root of 999 Fn levels over bodies of about 500 levels one exact verdict', () => {
      let condition: Expr = new Field('c0');
      for (let i = 0; i < 999; i++) condition = Fn.abs(condition);
      const siblings = { c0: nested(250, '{c1}'), c1: nested(250, '{X}') };
      const refused = thrownBy(() => ti.infer(condition, schema, parameters, siblings)) as Error;
      expect(refused).toBeInstanceOf(DepthRefusal);
      expect(refused.message).toBe(ROOT);
    });

    it('holds the levels of a root expression to a cap of their own, at the same level on every run', () => {
      const wrap = (n: number): Expr => {
        let e: Expr = new Field('X');
        for (let i = 0; i < n; i++) e = Fn.abs(e);
        return e;
      };
      // 511 calls around the column are 512 levels with the column itself: the deepest root that is typed
      expect(ti.infer(wrap(511), schema, parameters)).toBe(QsType.INTEGER);
      const refused = thrownBy(() => ti.infer(wrap(512), schema, parameters)) as Error;
      expect(refused).toBeInstanceOf(DepthRefusal);
      expect(refused.message).toBe(ROOT);
    });

    it('refuses a tree built without the parser that is deep enough to end the stack as one finding', () => {
      let condition: Expr = new Field('X');
      for (let i = 0; i < 200000; i++) {
        // The constructors refuse a tree this tall, so the chain is relinked after each node is built.
        const next = Fn.abs(new Field('X'));
        (next as { args: Expr[] }).args = [condition];
        condition = next;
      }
      const refused = thrownBy(() => ti.infer(condition, schema, parameters)) as Error;
      expect(refused).toBeInstanceOf(DepthRefusal);
      expect(refused.message).toBe(ROOT);
    });

    it('still refuses bodies that nest past the limit however short the condition is', () => {
      const siblings = { c0: nested(250, '{c1}'), c1: nested(250, '{c2}'), c2: nested(250, '{X}') };
      const refused = thrownBy(() =>
        ti.infer(Expressions.parse('{c0}'), schema, parameters, siblings),
      ) as Error;
      expect(refused.message).toBe(WALK);
    });

    it('raises depth refusals as DepthRefusal and nothing else as one', () => {
      const chain: { [name: string]: Expr } = {};
      for (let i = 0; i < 256; i++) chain[`c${i}`] = Expressions.parse(`{c${i + 1}}`);
      chain['c256'] = Expressions.parse('{X}');
      expect(
        thrownBy(() => ti.infer(Expressions.parse('{c0}'), schema, parameters, chain)),
      ).toBeInstanceOf(DepthRefusal);
      const heavyRefused = thrownBy(() =>
        ti.infer(Expressions.parse('{c0}'), schema, parameters, heavy(256)),
      );
      expect(heavyRefused).toBeInstanceOf(DepthRefusal);
      expect(ExpressionTypeError.isExpressionTypeError(heavyRefused)).toBe(true);
      const cycle = thrownBy(() =>
        ti.infer(Expressions.parse('{Self}'), schema, parameters, {
          Self: Expressions.parse('{Self} + 1'),
        }),
      );
      expect(cycle).not.toBeInstanceOf(DepthRefusal);
      expect(
        thrownBy(() => ti.infer(Expressions.parse('{Missing}'), schema, parameters)),
      ).not.toBeInstanceOf(DepthRefusal);
    });

    it('gives one verdict whichever expression is typed first', () => {
      const siblings = heavy(70);
      for (const text of ['{c0}', '{c10} + {c0}', '{c0} + {c10}']) {
        const refused = thrownBy(() =>
          ti.infer(Expressions.parse(text), schema, parameters, siblings),
        ) as Error;
        expect(refused.message).toBe(WALK);
      }
      expect(ti.infer(Expressions.parse('{c10}'), schema, parameters, siblings)).toBe(
        QsType.INTEGER,
      );
    });
  });

  it('refuses a sibling that names itself', () => {
    const siblings = { Self: Expressions.parse('{Self} + 1') };
    expect(() => ti.infer(Expressions.parse('{Self}'), schema, parameters, siblings)).toThrow(
      'Calculated fields form a cycle: Self -> Self',
    );
  });

  it('names each sibling a chain passes through when one of them does not type', () => {
    const siblings = { Bad: Expressions.parse('{S} + 1'), Via: Expressions.parse('{Bad}') };
    expect(() => ti.infer(Expressions.parse('{Via}'), schema, parameters, siblings)).toThrow(
      /calculated field 'Via' does not type: calculated field 'Bad' does not type: Incompatible type for arithmetic: left operand is STRING/,
    );
  });

  it('types every sibling once for one scope and a name used many times', () => {
    const siblings = { A: Expressions.parse('{X} + 1') };
    const counted = jest.spyOn(
      TypeInference.prototype as unknown as { node: (...args: unknown[]) => unknown },
      'node',
    );
    try {
      ti.infer(Expressions.parse('{A} + {A} + {A} + {A}'), schema, parameters, siblings);
      const calls = counted.mock.calls.length;
      counted.mockClear();
      ti.infer(Expressions.parse('{X} + {X} + {X} + {X}'), schema, parameters);
      // the sibling's own three nodes are the whole difference
      expect(calls - counted.mock.calls.length).toBe(3);
    } finally {
      counted.mockRestore();
    }
  });
});

describe('the depth caps equal the numbers the limitations page states', () => {
  const limitations = readFileSync(
    join(__dirname, '..', '..', '..', '..', 'docs', 'limitations.md'),
    'utf8',
  );
  // The row is found by its first words and read for its numbers only, so the wording may change freely as long as the row
  // still starts "Sibling calculated fields" and states the chain, walk and root numbers.
  const row =
    limitations.split('\n').find((line) => line.includes('Sibling calculated fields')) ?? '';
  const states = (n: number): boolean => new RegExp(`\\b${n}\\b`).test(row);

  it('finds the sibling-walk row on the page', () => {
    expect(row).not.toBe('');
  });

  it('MAX_SIBLING_DEPTH is the parser limit and the page states it', () => {
    expect(MAX_SIBLING_DEPTH).toBe(MAX_DEPTH);
    expect(MAX_SIBLING_DEPTH).toBe(256);
    expect(states(MAX_SIBLING_DEPTH)).toBe(true);
  });

  it('MAX_WALK_DEPTH is the walk cap and the page states it', () => {
    expect(MAX_WALK_DEPTH).toBe(512);
    expect(states(MAX_WALK_DEPTH)).toBe(true);
  });

  it('MAX_ROOT_DEPTH is 512, the root cap the page is to state, and has the message the code produces', () => {
    expect(MAX_ROOT_DEPTH).toBe(512);
    const tree = (levels: number): Expr => {
      let e: Expr = new Field('X');
      for (let i = 0; i < levels; i++) e = Fn.abs(e);
      return e;
    };
    expect(() =>
      new TypeInference().infer(tree(MAX_ROOT_DEPTH - 1), schema, parameters),
    ).not.toThrow();
    expect(() => new TypeInference().infer(tree(MAX_ROOT_DEPTH), schema, parameters)).toThrow(
      `Expression nests deeper than ${MAX_ROOT_DEPTH} levels`,
    );
  });
});

describe('a kept sibling scope serves a batch of expressions', () => {
  it('a kept scope types a sibling once across expressions', () => {
    const siblings: { [name: string]: Expr } = { calcA: Expressions.parse('{X}') };
    const scope = createSiblingScope(schema, siblings);
    const ti = new TypeInference();
    expect(scope.outcomes.has('calcA')).toBe(false);
    expect(inferInScope(ti, Expressions.parse('{calcA} + 1'), schema, parameters, scope)).toBe(
      QsType.INTEGER,
    );
    // the first expression typed the sibling and the scope kept what it found
    expect(scope.outcomes.has('calcA')).toBe(true);
    // changing the sibling's tree now would change its type if a second expression walked it again
    (scope.trees as Map<string, Expr>).set('calcA', Expressions.parse('{S}'));
    expect(inferInScope(ti, Expressions.parse('{calcA} + 2'), schema, parameters, scope)).toBe(
      QsType.INTEGER,
    );
    // control: a fresh scope over the changed tree walks it and finds the new type
    const fresh = createSiblingScope(schema, { calcA: Expressions.parse('{S}') });
    expect(inferInScope(ti, Expressions.parse('{calcA}'), schema, parameters, fresh)).toBe(
      QsType.STRING,
    );
  });
});

describe('TypeInference._inferPinned: nodes that a caller gives a type', () => {
  type Pins = Array<[Expr, QsType | 'NULL']>;
  const typed = (tree: Expr, pins: Pins = [], siblings?: { [name: string]: Expr }) =>
    ti._inferPinned(tree, schema, parameters, createSiblingScope(schema, siblings), new Map(pins));
  const operation = (text: string): BinaryOp => Expressions.parse(text) as BinaryOp;
  const childOf = (tree: Expr, i: number): Expr => tree.children()[i] as Expr;

  it('reads a node that was given a type at that type, and does not walk it', () => {
    const sum = operation('{X} + 1');
    expect(typed(sum)).toBe(QsType.INTEGER);
    expect(typed(sum, [[sum.left, QsType.DECIMAL]])).toBe(QsType.DECIMAL);
    // a column that the schema lacks is refused when it is walked, and read at the type it is given when it is mapped
    const missing = operation('{Gone} + 1');
    expect(() => typed(missing)).toThrow("Column 'Gone' not found in schema");
    expect(typed(missing, [[missing.left, QsType.INTEGER]])).toBe(QsType.INTEGER);
  });

  it('reads a mapped sibling field at its given type and does not type its tree', () => {
    const siblings = { calcA: Expressions.parse('{S} + 1') };
    const sum = operation('{calcA} + 1');
    expect(() => typed(sum, [], siblings)).toThrow("calculated field 'calcA' does not type");
    expect(typed(sum, [[sum.left, QsType.DECIMAL]], siblings)).toBe(QsType.DECIMAL);
    // control: mapping another node leaves the sibling to be typed from its own tree
    expect(() => typed(sum, [[sum.right, QsType.INTEGER]], siblings)).toThrow(
      "calculated field 'calcA' does not type",
    );
  });

  it("stops binary()'s walk down a chain of operators at a mapped operator", () => {
    // 1 + 2 + 3 + 4 + 5 is the left-deep chain (((1 + 2) + 3) + 4) + 5
    const chain = operation('1 + 2 + 3 + 4 + 5');
    const firstThree = (chain.left as BinaryOp).left as BinaryOp;
    expect(typed(chain)).toBe(QsType.INTEGER);
    expect(typed(chain, [[firstThree, QsType.DECIMAL]])).toBe(QsType.DECIMAL);
    expect(() => typed(chain, [[firstThree, QsType.STRING]])).toThrow(
      'Incompatible type for arithmetic: left operand is STRING',
    );
  });

  it('still reads the real tree for the checks that are not about a type', () => {
    const nested = Expressions.parse('sum(sum({X}))');
    expect(() => typed(nested)).toThrow(/Nested aggregation: sum\(sum\(/);
    // the inner call is mapped, and the nesting check still finds it in the tree
    expect(() => typed(nested, [[childOf(nested, 0), QsType.INTEGER]])).toThrow(
      /Nested aggregation: sum\(sum\(/,
    );
  });

  it('walks the items of a list slot, so that a mapped item is read at its given type', () => {
    const over = Expressions.parse('sumOver({X}, [{Gone}])');
    expect(() => typed(over)).toThrow("Column 'Gone' not found in schema");
    const item = childOf(childOf(over, 1), 0);
    expect(typed(over, [[item, QsType.STRING]])).toBe(QsType.INTEGER);
  });

  it('keeps the typed null that a root read turns into STRING', () => {
    const nothing = Expressions.parse('NULL');
    expect(typed(nothing)).toBe('NULL');
    expect(ti.infer(nothing, schema, parameters)).toBe(QsType.STRING);
    // a mapped null is a null: the sum takes the type of its other operand
    const sum = operation('{Y} + 1');
    expect(typed(sum)).toBe(QsType.DECIMAL);
    expect(typed(sum, [[sum.left, 'NULL']])).toBe(QsType.INTEGER);
  });

  it.each([
    '{X} + {Y}',
    "ifelse({B}, 'a', 'b')",
    'sumOver(sum({X}), [{S}])',
    "concat({S}, 'x') = {S}",
    '${N} * 2',
    'coalesce({X}, 0)',
  ])('with nothing mapped, %s types as _inferIn types it', (text) => {
    const tree = Expressions.parse(text);
    expect(typed(tree)).toBe(ti._inferIn(tree, schema, parameters, createSiblingScope(schema)));
  });

  it('leaves nothing mapped behind, whether the call returns or throws', () => {
    const sum = operation('{X} + 1');
    expect(typed(sum, [[sum.left, QsType.DECIMAL]])).toBe(QsType.DECIMAL);
    expect(ti.infer(sum, schema, parameters)).toBe(QsType.INTEGER);
    expect(() => typed(sum, [[sum.left, QsType.STRING]])).toThrow(
      'Incompatible type for arithmetic',
    );
    expect(ti.infer(sum, schema, parameters)).toBe(QsType.INTEGER);
  });
});
