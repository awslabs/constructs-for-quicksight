// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  BinaryOp,
  BinaryOperator as B,
  ComparisonMode,
  DatePart,
  Field,
  Fn,
  Level,
  Lit,
  LitList,
  Param,
  Period,
  Raw,
  SortDirection,
  SortKey,
  UnaryOp,
  UnaryOperator,
} from '../../src/expr';
import { maskReferencesAndLiterals, quoteMayHaveShifted, strayBraces } from '../../src/expr/tokens';

// Each row builds an expression through Fn and the node classes and pins the whole text the
// renderer writes for it. Together the rows cover every rendering rule: braced fields with a
// closing brace inside a name written \} and an opening brace written as it is, dollar-braced
// parameters, single-quoted strings with a backslash before a quote or a backslash as the two
// escapes this library reads, numbers in their shortest decimal form, lowercase
// booleans and NULL, arithmetic in its own parentheses, comparisons and AND bare, OR in parentheses
// and NOT doubly closed, unary minus, calls with ", " between arguments, bracketed partition and
// sort lists, bare keywords, quoted date parts, ifelse and switch as one flat call, Raw byte for
// byte, and the renamed builders writing the documented names. The construction refusals (an
// empty name, a control character in a string, a number that is not finite) are pinned in
// nodes.test.ts.

const amount = new Field('amount');
const qty = new Field('qty');
const region = new Field('region');
const sales = new Field('Sales');
const orderYear = new Field('Order Year');
const year = new Param('Year');
const positiveAmount = new BinaryOp(B.GT, amount, Lit.numValue(0));
const positiveQty = new BinaryOp(B.GT, qty, Lit.numValue(0));
const both = new BinaryOp(B.AND, positiveAmount, positiveQty);

// [construction, build, the rendered calculated-field text]
const GOLDEN: [string, () => string, string][] = [
  // Arithmetic: each operation in its own parentheses; unary minus bare.
  ['addition', () => new BinaryOp(B.ADD, amount, qty).render(), '({amount} + {qty})'],
  ['subtraction', () => new BinaryOp(B.SUB, amount, qty).render(), '({amount} - {qty})'],
  ['multiplication', () => new BinaryOp(B.MUL, amount, qty).render(), '({amount} * {qty})'],
  ['division', () => new BinaryOp(B.DIV, amount, qty).render(), '({amount} / {qty})'],
  ['unary minus', () => new UnaryOp(UnaryOperator.NEG, amount).render(), '-{amount}'],

  // Aggregates, conditional aggregates and numeric functions.
  ['sum', () => Fn.sum(amount).render(), 'sum({amount})'],
  ['avg', () => Fn.avg(amount).render(), 'avg({amount})'],
  ['min', () => Fn.min(amount).render(), 'min({amount})'],
  ['max', () => Fn.max(amount).render(), 'max({amount})'],
  ['count', () => Fn.count(amount).render(), 'count({amount})'],
  [
    'distinctCount writes the documented name distinct_count',
    () => Fn.distinctCount(amount).render(),
    'distinct_count({amount})',
  ],
  ['abs', () => Fn.abs(amount).render(), 'abs({amount})'],
  [
    'rounding to a scale, over a division',
    () => Fn.round(new BinaryOp(B.DIV, amount, qty), Lit.numValue(2)).render(),
    'round(({amount} / {qty}), 2)',
  ],
  [
    'ceil over a division',
    () => Fn.ceil(new BinaryOp(B.DIV, amount, qty)).render(),
    'ceil(({amount} / {qty}))',
  ],
  [
    'floor over a division',
    () => Fn.floor(new BinaryOp(B.DIV, amount, qty)).render(),
    'floor(({amount} / {qty}))',
  ],
  [
    'percentOfTotal over an aggregate',
    () => Fn.percentOfTotal(Fn.sum(amount)).render(),
    'percentOfTotal(sum({amount}))',
  ],
  [
    'sumIf with an AND condition',
    () => Fn.sumIf(amount, both).render(),
    'sumIf({amount}, {amount} > 0 AND {qty} > 0)',
  ],
  [
    'countIf with an AND condition',
    () => Fn.countIf(amount, both).render(),
    'countIf({amount}, {amount} > 0 AND {qty} > 0)',
  ],
  [
    'distinctCountIf writes the documented name distinct_countIf',
    () => Fn.distinctCountIf(amount, positiveAmount).render(),
    'distinct_countIf({amount}, {amount} > 0)',
  ],

  // Window functions: the measure, a bracketed partition list, then a bare level.
  [
    'sumOver with a partition list and a level',
    () => Fn.sumOver(Fn.sum(amount), [region], Level.PRE_AGG).render(),
    'sumOver(sum({amount}), [{region}], PRE_AGG)',
  ],
  [
    'avgOver with a partition list and a level',
    () => Fn.avgOver(Fn.sum(amount), [region], Level.PRE_AGG).render(),
    'avgOver(sum({amount}), [{region}], PRE_AGG)',
  ],
  [
    'minOver with a partition list and a level',
    () => Fn.minOver(Fn.sum(amount), [region], Level.PRE_AGG).render(),
    'minOver(sum({amount}), [{region}], PRE_AGG)',
  ],
  [
    'maxOver with a partition list and a level',
    () => Fn.maxOver(Fn.sum(amount), [region], Level.PRE_AGG).render(),
    'maxOver(sum({amount}), [{region}], PRE_AGG)',
  ],
  [
    'sumOver with an empty partition list writes []',
    () => Fn.sumOver(Fn.sum(amount), [], Level.PRE_AGG).render(),
    'sumOver(sum({amount}), [], PRE_AGG)',
  ],
  [
    'sumOver with the level omitted',
    () => Fn.sumOver(Fn.sum(amount), [region]).render(),
    'sumOver(sum({amount}), [{region}])',
  ],

  // Conditionals.
  [
    'a zero-guarded division: ifelse(d <> 0, n / nullIf(d, 0), 0)',
    () =>
      Fn.ifelse(
        [
          {
            condition: new BinaryOp(B.NE, Fn.sum(qty), Lit.numValue(0)),
            value: new BinaryOp(B.DIV, Fn.sum(amount), Fn.nullIf(Fn.sum(qty), Lit.numValue(0))),
          },
        ],
        Lit.numValue(0),
      ).render(),
    'ifelse(sum({qty}) <> 0, (sum({amount}) / nullIf(sum({qty}), 0)), 0)',
  ],
  ['nullIf', () => Fn.nullIf(amount, Lit.numValue(0)).render(), 'nullIf({amount}, 0)'],
  [
    'ifelse with a NULL otherwise',
    () =>
      Fn.ifelse(
        [{ condition: both, value: new BinaryOp(B.DIV, amount, Lit.numValue(1000)) }],
        Lit.nullValue(),
      ).render(),
    'ifelse({amount} > 0 AND {qty} > 0, ({amount} / 1000), NULL)',
  ],

  // Dates: a date part is a quoted literal.
  [
    'extract with a date part',
    () => Fn.extract(DatePart.YYYY, amount).render(),
    "extract('YYYY', {amount})",
  ],
  [
    'truncDate of now',
    () => Fn.truncDate(DatePart.MM, Fn.now()).render(),
    "truncDate('MM', now())",
  ],
  [
    'addDateTime with a negative amount, over truncDate',
    () =>
      Fn.addDateTime(Lit.numValue(-1), DatePart.MM, Fn.truncDate(DatePart.MM, Fn.now())).render(),
    "addDateTime(-1, 'MM', truncDate('MM', now()))",
  ],
  [
    'dateDiff with a date part',
    () => Fn.dateDiff(amount, qty, DatePart.WK).render(),
    "dateDiff({amount}, {qty}, 'WK')",
  ],
  [
    'formatDate with a format string',
    () => Fn.formatDate(amount, Lit.strValue('yyyy-MM-dd')).render(),
    "formatDate({amount}, 'yyyy-MM-dd')",
  ],

  // Strings.
  [
    'substring with a start and a length',
    () => Fn.substring(amount, Lit.numValue(1), Lit.numValue(4)).render(),
    'substring({amount}, 1, 4)',
  ],
  ['toStr writes toString', () => Fn.toStr(amount).render(), 'toString({amount})'],
  ['toLower', () => Fn.toLower(amount).render(), 'toLower({amount})'],
  ['toUpper', () => Fn.toUpper(amount).render(), 'toUpper({amount})'],
  ['trim', () => Fn.trim(amount).render(), 'trim({amount})'],
  ['strlen', () => Fn.strlen(amount).render(), 'strlen({amount})'],
  [
    'replace',
    () => Fn.replace(amount, Lit.strValue('a'), Lit.strValue('b')).render(),
    "replace({amount}, 'a', 'b')",
  ],
  [
    'startsWith',
    () => Fn.startsWith(amount, Lit.strValue('AB')).render(),
    "startsWith({amount}, 'AB')",
  ],
  ['endsWith', () => Fn.endsWith(amount, Lit.strValue('Z')).render(), "endsWith({amount}, 'Z')"],
  ['contains', () => Fn.contains(amount, Lit.strValue('x')).render(), "contains({amount}, 'x')"],

  // Membership.
  [
    'a membership test written as an OR chain of equalities',
    () =>
      new BinaryOp(
        B.OR,
        new BinaryOp(B.EQ, amount, Lit.strValue('a')),
        new BinaryOp(B.EQ, amount, Lit.strValue('b')),
      ).render(),
    "({amount} = 'a' OR {amount} = 'b')",
  ],
  [
    'NOT over that OR chain',
    () =>
      new UnaryOp(
        UnaryOperator.NOT,
        new BinaryOp(
          B.OR,
          new BinaryOp(B.EQ, amount, Lit.strValue('a')),
          new BinaryOp(B.EQ, amount, Lit.strValue('b')),
        ),
      ).render(),
    "(NOT (({amount} = 'a' OR {amount} = 'b')))",
  ],
  [
    'in over a literal list',
    () => Fn.inList(amount, new LitList([Lit.strValue('a'), Lit.strValue('b')])).render(),
    "in({amount}, ['a', 'b'])",
  ],
  [
    'in over a multi-value parameter',
    () => Fn.inList(amount, new Param('Regions')).render(),
    'in({amount}, ${Regions})',
  ],
  [
    'concat over three parts',
    () => Fn.concat(Fn.toStr(amount), Lit.strValue('-'), [Fn.toStr(qty)]).render(),
    "concat(toString({amount}), '-', toString({qty}))",
  ],

  // Null handling.
  ['isNull', () => Fn.isNull(amount).render(), 'isNull({amount})'],
  ['isNotNull', () => Fn.isNotNull(amount).render(), 'isNotNull({amount})'],
  [
    'a null fallback written with ifelse and isNull',
    () => Fn.ifelse([{ condition: Fn.isNull(amount), value: qty }], amount).render(),
    'ifelse(isNull({amount}), {qty}, {amount})',
  ],
  [
    'a fallback for null or the text null, with an OR condition',
    () =>
      Fn.ifelse(
        [
          {
            condition: new BinaryOp(
              B.OR,
              Fn.isNull(amount),
              new BinaryOp(B.EQ, Fn.toLower(amount), Lit.strValue('null')),
            ),
            value: Lit.strValue('N/A'),
          },
        ],
        amount,
      ).render(),
    "ifelse((isNull({amount}) OR toLower({amount}) = 'null'), 'N/A', {amount})",
  ],
  [
    'coalesce over two values',
    () => Fn.coalesce(amount, qty).render(),
    'coalesce({amount}, {qty})',
  ],

  // Conversions.
  ['now', () => Fn.now().render(), 'now()'],
  ['epochDate', () => Fn.epochDate(amount).render(), 'epochDate({amount})'],
  ['parseDate', () => Fn.parseDate(amount).render(), 'parseDate({amount})'],
  ['parseDecimal', () => Fn.parseDecimal(amount).render(), 'parseDecimal({amount})'],
  ['parseInt', () => Fn.parseInt(amount).render(), 'parseInt({amount})'],
  ['parseInt over a parameter', () => Fn.parseInt(year).render(), 'parseInt(${Year})'],

  // Comparisons and logic: comparisons and AND bare, OR in parentheses, NOT doubly closed.
  [
    'a call compared with a string',
    () =>
      new BinaryOp(
        B.EQ,
        Fn.substring(amount, Lit.numValue(1), Lit.numValue(4)),
        Lit.strValue('2026'),
      ).render(),
    "substring({amount}, 1, 4) = '2026'",
  ],
  ['not-equal writes <>', () => new BinaryOp(B.NE, amount, qty).render(), '{amount} <> {qty}'],
  [
    'the four ordering comparisons',
    () =>
      [B.GT, B.GE, B.LT, B.LE]
        .map((op) => new BinaryOp(op, amount, Lit.numValue(0)).render())
        .join(' | '),
    '{amount} > 0 | {amount} >= 0 | {amount} < 0 | {amount} <= 0',
  ],
  ['AND', () => both.render(), '{amount} > 0 AND {qty} > 0'],
  [
    'OR',
    () => new BinaryOp(B.OR, positiveAmount, positiveQty).render(),
    '({amount} > 0 OR {qty} > 0)',
  ],
  ['NOT', () => new UnaryOp(UnaryOperator.NOT, positiveAmount).render(), '(NOT ({amount} > 0))'],

  // ifelse is one flat call: every (condition, value) pair inline, then the otherwise.
  [
    'ifelse with one branch',
    () => Fn.ifelse([{ condition: positiveAmount, value: amount }], qty).render(),
    'ifelse({amount} > 0, {amount}, {qty})',
  ],
  [
    'ifelse with two branches stays one flat call',
    () =>
      Fn.ifelse(
        [
          { condition: positiveAmount, value: amount },
          { condition: positiveQty, value: qty },
        ],
        Lit.numValue(0),
      ).render(),
    'ifelse({amount} > 0, {amount}, {qty} > 0, {qty}, 0)',
  ],
  [
    'a zero-guarded ratio of two conditional sums, with a null fallback',
    () => {
      const num = Fn.sumIf(amount, positiveAmount);
      const den = Fn.sumIf(qty, positiveQty);
      const safe = Fn.ifelse(
        [
          {
            condition: new BinaryOp(B.NE, den, Lit.numValue(0)),
            value: new BinaryOp(B.DIV, num, Fn.nullIf(den, Lit.numValue(0))),
          },
        ],
        Lit.numValue(0),
      );
      return Fn.ifelse([{ condition: Fn.isNull(safe), value: Lit.numValue(0) }], safe).render();
    },
    'ifelse(isNull(ifelse(sumIf({qty}, {qty} > 0) <> 0, (sumIf({amount}, {amount} > 0) / nullIf(sumIf({qty}, {qty} > 0), 0)), 0)), 0, ifelse(sumIf({qty}, {qty} > 0) <> 0, (sumIf({amount}, {amount} > 0) / nullIf(sumIf({qty}, {qty} > 0), 0)), 0))',
  ],
  [
    'year over year: (current - prior) / prior, zero-guarded',
    () => {
      const current = Fn.sumIf(sales, new BinaryOp(B.EQ, orderYear, Fn.parseInt(year)));
      const prior = Fn.sumIf(
        sales,
        new BinaryOp(B.EQ, orderYear, new BinaryOp(B.SUB, Fn.parseInt(year), Lit.numValue(1))),
      );
      return Fn.ifelse(
        [
          {
            condition: new BinaryOp(B.NE, prior, Lit.numValue(0)),
            value: new BinaryOp(
              B.DIV,
              new BinaryOp(B.SUB, current, prior),
              Fn.nullIf(prior, Lit.numValue(0)),
            ),
          },
        ],
        Lit.numValue(0),
      ).render();
    },
    'ifelse(sumIf({Sales}, {Order Year} = (parseInt(${Year}) - 1)) <> 0, ((sumIf({Sales}, {Order Year} = parseInt(${Year})) - sumIf({Sales}, {Order Year} = (parseInt(${Year}) - 1))) / nullIf(sumIf({Sales}, {Order Year} = (parseInt(${Year}) - 1)), 0)), 0)',
  ],

  // Examples from the public function pages.
  [
    'table calculations from their function pages',
    () =>
      [
        Fn.lag(
          Fn.sum(amount),
          [new SortKey(new Field('Order Date'), SortDirection.ASC)],
          Lit.numValue(1),
        ).render(),
        Fn.rank(
          [new SortKey(Fn.max(amount), SortDirection.DESC)],
          [new Field('State'), new Field('City')],
        ).render(),
        Fn.runningSum(Fn.sum(amount), [
          new SortKey(Fn.truncDate(DatePart.MM, new Field('Date')), SortDirection.ASC),
        ]).render(),
        Fn.windowSum(
          Fn.sum(amount),
          [new SortKey(new Field('SaleDate'), SortDirection.ASC)],
          Lit.numValue(12),
          Lit.numValue(0),
        ).render(),
        Fn.periodOverPeriodDifference(
          Fn.sum(amount),
          new Field('Order Date'),
          Period.MONTH,
          Lit.numValue(1),
        ).render(),
        Fn.periodToDateSum(
          new Field('fare_amount'),
          new Field('pickUpDateTime'),
          Period.WEEK,
          Fn.parseDate(Lit.strValue('06-30-2021'), Lit.strValue('MM-dd-yyyy')),
        ).render(),
        Fn.distinctCountOver(
          amount,
          [new Field('City'), new Field('State')],
          Level.PRE_AGG,
        ).render(),
      ].join(' | '),
    "lag(sum({amount}), [{Order Date} ASC], 1) | rank([max({amount}) DESC], [{State}, {City}]) | runningSum(sum({amount}), [truncDate('MM', {Date}) ASC]) | windowSum(sum({amount}), [{SaleDate} ASC], 12, 0) | periodOverPeriodDifference(sum({amount}), {Order Date}, MONTH, 1) | periodToDateSum({fare_amount}, {pickUpDateTime}, WEEK, parseDate('06-30-2021', 'MM-dd-yyyy')) | distinctCountOver({amount}, [{City}, {State}], PRE_AGG)",
  ],
  [
    'switch from its function page',
    () =>
      Fn.switchCase(
        new Field('region_name'),
        [
          { match: Lit.strValue('US East (N. Virginia)'), value: Lit.strValue('us-east-1') },
          { match: Lit.strValue('Europe (Ireland)'), value: Lit.strValue('eu-west-1') },
        ],
        Lit.strValue('other regions'),
      ).render(),
    "switch({region_name}, 'US East (N. Virginia)', 'us-east-1', 'Europe (Ireland)', 'eu-west-1', 'other regions')",
  ],
  [
    'contains with a comparison mode',
    () =>
      Fn.contains(
        new Field('state_nm'),
        Lit.strValue('new'),
        ComparisonMode.CASE_INSENSITIVE,
      ).render(),
    "contains({state_nm}, 'new', CASE_INSENSITIVE)",
  ],

  // The rules no row above reaches: the two string escapes, the name escape and an opening brace
  // in a name, a non-integer number, the boolean literals, Raw, and the renamed builders writing
  // their documented names.
  [
    'a quote inside a string literal is written with a backslash before it',
    () => new BinaryOp(B.EQ, new Field('Brand'), Lit.strValue("Seller's")).render(),
    "{Brand} = 'Seller\\'s'",
  ],
  [
    'a backslash inside a string literal is written as two',
    () => new BinaryOp(B.EQ, new Field('path'), Lit.strValue('C:\\temp')).render(),
    "{path} = 'C:\\\\temp'",
  ],
  [
    'a closing brace inside a field name is written with a backslash before it',
    () => new BinaryOp(B.EQ, new Field('a}b'), Lit.strValue('x')).render(),
    "{a\\}b} = 'x'",
  ],
  [
    'an opening brace inside a field name is written as it is',
    () => new BinaryOp(B.EQ, new Field('a{b'), Lit.strValue('x')).render(),
    "{a{b} = 'x'",
  ],
  [
    'a non-integer number in its shortest decimal form',
    () => new BinaryOp(B.MUL, amount, Lit.numValue(1.5)).render(),
    '({amount} * 1.5)',
  ],
  [
    'the boolean literals render lowercase',
    () =>
      Fn.ifelse(
        [{ condition: positiveAmount, value: Lit.boolValue(true) }],
        Lit.boolValue(false),
      ).render(),
    'ifelse({amount} > 0, true, false)',
  ],
  [
    'Raw inside a call renders byte for byte',
    () => Fn.sum(new Raw('{amount} * 1.1')).render(),
    'sum({amount} * 1.1)',
  ],
  [
    'variance writes var, and notIn takes a literal list',
    () =>
      [
        Fn.variance(amount).render(),
        Fn.notIn(region, new LitList([Lit.strValue('a'), Lit.strValue('b')])).render(),
      ].join(' | '),
    "var({amount}) | notIn({region}, ['a', 'b'])",
  ],
];

describe('rendered expression text (golden)', () => {
  it.each(GOLDEN)('%s', (_label, build, expected) => {
    expect(build()).toBe(expected);
  });
});

describe('the tokenizer reads every golden back as whole tokens', () => {
  it.each(GOLDEN)('%s', (_label, _build, expected) => {
    const masked = maskReferencesAndLiterals(expected);
    expect(masked).not.toMatch(/[{}'"]/);
    expect(strayBraces(masked)).toEqual({ empty: [], leftover: undefined });
    expect(quoteMayHaveShifted(expected)).toBe(false);
  });
});
