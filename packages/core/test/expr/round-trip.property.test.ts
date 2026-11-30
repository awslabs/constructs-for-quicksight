// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fc from 'fast-check';
import {
  BinaryOp,
  BinaryOperator as B,
  DatePart,
  Expr,
  Expressions,
  Field,
  Fn,
  Level,
  Lit,
  Param,
  Period,
  SortDirection,
  SortKey,
  UnaryOp,
  UnaryOperator,
} from '../../src/expr';

// A fixed schema and the literal shapes the renderer writes; every reference is braced, every string single-quoted.
const field = fc
  .constantFrom('Sales', 'Order Date', "Brand's Line", 'Gross, net', 'Units')
  .map((n) => new Field(n) as Expr);
const param = fc.constantFrom('Year', 'Region').map((n) => new Param(n) as Expr);
const literal: fc.Arbitrary<Expr> = fc.oneof(
  fc.integer({ min: -1000, max: 1000 }).map((n) => Lit.numValue(n) as Expr),
  fc
    .double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true })
    .map((n) => Lit.numValue(Number(n.toFixed(3))) as Expr),
  fc.stringMatching(/^[A-Za-z0-9 ,(){}'$#%-]{0,12}$/).map((s) => Lit.strValue(s) as Expr),
  fc.boolean().map((b) => Lit.boolValue(b) as Expr),
  fc.constant(Lit.nullValue() as Expr),
);
const leaf = fc.oneof(field, param, literal);

// Two layers. A `value` renders to text with no bare comparison or AND at its top level: a leaf, an arithmetic
// operation (always parenthesized), a unary minus, a call, an OR (always parenthesized) or a NOT (always parenthesized).
// An `expr` adds a comparison over two values and an AND over two exprs. The parser's comparison is non-associative
// and binds tighter than AND, and the renderer writes comparisons and AND without parentheses of their own (one
// spelling with the deployed strings), so `a = b = c` does not parse and `(a = b + c)` reads back as `a = (b + c)`:
// those two shapes are the ones this grammar never draws, and nothing else is excluded.
// The service grammar's six arithmetic operators, % and ^ among them, each render in their own parentheses.
const arith = (v: fc.Arbitrary<Expr>) =>
  fc
    .tuple(fc.constantFrom(B.ADD, B.SUB, B.MUL, B.DIV, B.MOD, B.POW), v, v)
    .map(([op, l, r]) => new BinaryOp(op, l, r) as Expr);
const cmp = (v: fc.Arbitrary<Expr>) =>
  fc
    .tuple(fc.constantFrom(B.EQ, B.NE, B.LT, B.LE, B.GT, B.GE), v, v)
    .map(([op, l, r]) => new BinaryOp(op, l, r) as Expr);
const and = (e: fc.Arbitrary<Expr>) =>
  fc.tuple(e, e).map(([l, r]) => new BinaryOp(B.AND, l, r) as Expr);
const or = (e: fc.Arbitrary<Expr>) =>
  fc.tuple(e, e).map(([l, r]) => new BinaryOp(B.OR, l, r) as Expr);
const not = (e: fc.Arbitrary<Expr>) => e.map((x) => new UnaryOp(UnaryOperator.NOT, x) as Expr);
const neg = (v: fc.Arbitrary<Expr>) => v.map((x) => new UnaryOp(UnaryOperator.NEG, x) as Expr);
const calls = (e: fc.Arbitrary<Expr>) =>
  fc.oneof(
    e.map((x) => Fn.sum(x) as Expr),
    fc.tuple(e, e).map(([x, c]) => Fn.sumIf(x, c) as Expr),
    fc
      .tuple(e, fc.constantFrom(Level.PRE_AGG, Level.PRE_FILTER, Level.POST_AGG_FILTER))
      .map(([x, lvl]) => Fn.sumOver(Fn.sum(x), [new Field('Region')], lvl) as Expr),
    fc.tuple(e, e, e).map(([c, t, o]) => Fn.ifelse([{ condition: c, value: t }], o) as Expr),
    fc.tuple(e, e, e, e, e).map(
      ([c1, t1, c2, t2, o]) =>
        Fn.ifelse(
          [
            { condition: c1, value: t1 },
            { condition: c2, value: t2 },
          ],
          o,
        ) as Expr,
    ),
    fc
      .tuple(e, fc.constantFrom(DatePart.MM, DatePart.YYYY, DatePart.WK))
      .map(([x, dp]) => Fn.truncDate(dp, x) as Expr),
    e.map(
      (x) =>
        Fn.lag(
          Fn.sum(x),
          [new SortKey(new Field('Order Date'), SortDirection.ASC)],
          Lit.numValue(1),
          [new Field('Region')],
        ) as Expr,
    ),
    fc
      .tuple(e, fc.constantFrom(Period.MONTH, Period.WEEK))
      .map(([x, p]) => Fn.periodToDateSum(x, new Field('Order Date'), p) as Expr),
    fc
      .array(e, { minLength: 2, maxLength: 4 })
      .map((xs) => Fn.concat(xs[0], xs[1], xs.length > 2 ? xs.slice(2) : undefined) as Expr),
    fc
      .tuple(e, fc.stringMatching(/^[A-Za-z]{1,6}$/))
      .map(([x, s]) => Fn.contains(x, Lit.strValue(s)) as Expr),
    fc.tuple(e, e).map(([x, y]) => Fn.coalesce(x, y) as Expr),
  );

const { expr } = fc.letrec<{ value: Expr; expr: Expr }>((tie) => ({
  value: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    leaf,
    arith(tie('value')),
    neg(tie('value')),
    calls(tie('expr')),
    or(tie('expr')),
    not(tie('expr')),
  ),
  expr: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    tie('value'),
    cmp(tie('value')),
    and(tie('expr')),
  ),
}));

const MARKS = [
  '{',
  '${',
  "'",
  ' AND ',
  ' OR ',
  ' % ',
  ' ^ ',
  '(NOT (',
  '-',
  'ifelse(',
  'sumOver(',
  '[',
  ' ASC',
  'PRE_AGG',
  'NULL',
  'true',
  "\\'",
];

describe('render/parse round trip', () => {
  it('render(parse(render(e))) is render(e) for generated trees', () => {
    fc.assert(
      fc.property(expr, (e) => {
        const text = e.render();
        expect(Expressions.parse(text).render()).toBe(text);
      }),
      { numRuns: 200, seed: 20261022, verbose: true },
    );
  });

  it('the generator reaches every rendering rule, so the property above is not vacuous for any of them', () => {
    const seen = new Set<string>();
    for (const e of fc.sample(expr, { seed: 20261022, numRuns: 2000 })) {
      const t = e.render();
      for (const mark of MARKS) if (t.includes(mark)) seen.add(mark);
    }
    expect([...seen].sort()).toEqual([...MARKS].sort());
  });
});
