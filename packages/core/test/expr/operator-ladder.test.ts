// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionError, ExpressionTypeError, ParseError } from '../../src/errors'; // TypeScript-only: not on the package root
import { QsType, RuleSeverity } from '../../src/types';
import {
  BinaryOp,
  BinaryOperator as B,
  ExpressionValidator,
  Expressions,
  Field,
  Fn,
  Lit,
  Raw,
  TypeInference,
  UnaryOp,
  UnaryOperator,
} from '../../src/expr';
import type { Expr, ExpressionContext } from '../../src/expr';

// The operator ladder of QuickSight's expression grammar, loosest to tightest: OR, AND, equality (= <>), relational
// (< <= > >=), additive (+ -), multiplicative (* / %), power (^), then the prefixes NOT and minus on a primary. A comparison
// level takes at most one operator; every other binary level is left-associative.

const parse = (text: string): Expr => Expressions.parse(text);
const diagnostics = (text: string) => Expressions.parseWithDiagnostics(text).errors;

const NBSP = String.fromCodePoint(0xa0);
const ZWSP = String.fromCodePoint(0x200b);
const E_ACUTE = String.fromCodePoint(0xe9);
/** How the message for a character JavaScript reads as whitespace ends. */
const HINT = ': only a space, tab, carriage return or line feed separates tokens';

/** `e`, asserted to be a BinaryOp with operator `op`. */
function binary(e: Expr, op: B): BinaryOp {
  expect(e).toBeInstanceOf(BinaryOp);
  expect((e as BinaryOp).op).toBe(op);
  return e as BinaryOp;
}

/** `e`, asserted to be a UnaryOp with operator `op`. */
function unary(e: Expr, op: UnaryOperator): UnaryOp {
  expect(e).toBeInstanceOf(UnaryOp);
  expect((e as UnaryOp).op).toBe(op);
  return e as UnaryOp;
}

/** Asserts that `e` is the field `{name}`. */
function field(e: Expr, name: string): void {
  expect(e).toBeInstanceOf(Field);
  expect((e as Field).name).toBe(name);
}

/** Asserts that `e` is the number literal `value`. */
function number(e: Expr, value: number): void {
  expect(e).toBeInstanceOf(Lit);
  expect((e as Lit).value).toBe(value);
}

/** What a call throws, or undefined when it returns. */
const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (e) {
    return e;
  }
  return undefined;
};

describe('the operator ladder, loosest to tightest', () => {
  it('reads OR looser than AND, and AND looser than equality', () => {
    const or = binary(parse('{a} OR {b} AND {c}'), B.OR);
    field(or.left, 'a');
    const and = binary(or.right, B.AND);
    field(and.left, 'b');
    field(and.right, 'c');
    const top = binary(parse('{a} = {b} AND {c} <> {d}'), B.AND);
    binary(top.left, B.EQ);
    binary(top.right, B.NE);
  });

  it('reads equality looser than relational, so a < b = c is (a < b) = c', () => {
    const left = binary(parse('{a} < {b} = {c}'), B.EQ);
    const lt = binary(left.left, B.LT);
    field(lt.left, 'a');
    field(lt.right, 'b');
    field(left.right, 'c');
    const right = binary(parse('{a} = {b} < {c}'), B.EQ);
    field(right.left, 'a');
    binary(right.right, B.LT);
    const both = binary(parse('{a} <= {b} <> {c} >= {d}'), B.NE);
    binary(both.left, B.LE);
    binary(both.right, B.GE);
  });

  it('reads relational looser than additive', () => {
    const lt = binary(parse('{a} + 1 < {b} - 2'), B.LT);
    const add = binary(lt.left, B.ADD);
    field(add.left, 'a');
    number(add.right, 1);
    const sub = binary(lt.right, B.SUB);
    field(sub.left, 'b');
    number(sub.right, 2);
  });

  it('reads additive looser than multiplicative, the level % joins', () => {
    const add = binary(parse('{a} + {b} % {c}'), B.ADD);
    field(add.left, 'a');
    const mod = binary(add.right, B.MOD);
    field(mod.left, 'b');
    field(mod.right, 'c');
    const sub = binary(parse('{a} % {b} - {c}'), B.SUB);
    binary(sub.left, B.MOD);
    field(sub.right, 'c');
  });

  it.each<[string, B, B]>([
    ['{a} * {b} % {c}', B.MUL, B.MOD],
    ['{a} % {b} * {c}', B.MOD, B.MUL],
    ['{a} / {b} % {c}', B.DIV, B.MOD],
    ['{a} % {b} / {c}', B.MOD, B.DIV],
    ['{a} % {b} % {c}', B.MOD, B.MOD],
    ['{a} ^ {b} ^ {c}', B.POW, B.POW],
  ])('reads %s as one left-associative level', (text, first, second) => {
    const top = binary(parse(text), second);
    const inner = binary(top.left, first);
    field(inner.left, 'a');
    field(inner.right, 'b');
    field(top.right, 'c');
  });

  it('reads ^ tighter than the multiplicative and additive levels', () => {
    const mul = binary(parse('{a} * {b} ^ {c}'), B.MUL);
    field(mul.left, 'a');
    const pow = binary(mul.right, B.POW);
    field(pow.left, 'b');
    field(pow.right, 'c');
    binary(binary(parse('{a} % {b} ^ {c}'), B.MOD).right, B.POW);
    binary(binary(parse('{a} ^ {b} / {c}'), B.DIV).left, B.POW);
    binary(binary(parse('{a} + {b} ^ {c}'), B.ADD).right, B.POW);
  });

  it('reads a prefix tighter than ^, so -2 ^ 2 is (-2) ^ 2', () => {
    const folded = binary(parse('-2 ^ 2'), B.POW);
    number(folded.left, -2); // the minus folds onto the number after it: a literal, not a negation
    number(folded.right, 2);
    field(unary(binary(parse('-{a} ^ 2'), B.POW).left, UnaryOperator.NEG).x, 'a');
    number(unary(binary(parse('-0 ^ 2'), B.POW).left, UnaryOperator.NEG).x, 0);
    field(unary(binary(parse('NOT {a} ^ {b}'), B.POW).left, UnaryOperator.NOT).x, 'a');
    number(binary(parse('2 ^ -1'), B.POW).right, -1);
    field(unary(binary(parse('2 ^ -{a}'), B.POW).right, UnaryOperator.NEG).x, 'a');
  });

  it('control: reads a base closed in parentheses as the same tree, and a negated power as a negation over the power', () => {
    // The parentheses add no node: the base is the folded literal -2, as it is in -2 ^ 2.
    const closed = binary(parse('((-2) ^ 2)'), B.POW);
    number(closed.left, -2);
    number(closed.right, 2);
    field(unary(binary(parse('((-{a}) ^ 2)'), B.POW).left, UnaryOperator.NEG).x, 'a');
    number(unary(binary(parse('((-0) ^ 2)'), B.POW).left, UnaryOperator.NEG).x, 0);
    const negated = binary(unary(parse('-(2 ^ 2)'), UnaryOperator.NEG).x, B.POW);
    number(negated.left, 2);
    number(negated.right, 2);
  });

  it('reads NOT as a prefix on a primary, so NOT a = b is (NOT a) = b', () => {
    const eq = binary(parse('NOT {a} = {b}'), B.EQ);
    field(unary(eq.left, UnaryOperator.NOT).x, 'a');
    field(eq.right, 'b');
    field(unary(binary(parse('NOT {a} < {b}'), B.LT).left, UnaryOperator.NOT).x, 'a');
    field(unary(binary(parse('NOT {a} + {b}'), B.ADD).left, UnaryOperator.NOT).x, 'a');
    field(unary(binary(parse('NOT {a} * {b}'), B.MUL).left, UnaryOperator.NOT).x, 'a');
    const and = binary(parse('{a} AND NOT {b} = {c}'), B.AND);
    field(and.left, 'a');
    const inner = binary(and.right, B.EQ);
    field(unary(inner.left, UnaryOperator.NOT).x, 'b');
    field(inner.right, 'c');
  });

  it('reads NOT a AND b as (NOT a) AND b, and NOT (a = b) over its whole operand', () => {
    const and = binary(parse('NOT {a} AND {b}'), B.AND);
    field(unary(and.left, UnaryOperator.NOT).x, 'a');
    field(and.right, 'b');
    const eq = binary(unary(parse('NOT ({a} = {b})'), UnaryOperator.NOT).x, B.EQ);
    field(eq.left, 'a');
    field(eq.right, 'b');
  });

  it('lets NOT start an operand of a comparison', () => {
    const eq = binary(parse('{a} = NOT {b}'), B.EQ);
    field(eq.left, 'a');
    field(unary(eq.right, UnaryOperator.NOT).x, 'b');
    const both = binary(parse('NOT {a} = NOT {b}'), B.EQ);
    unary(both.left, UnaryOperator.NOT);
    unary(both.right, UnaryOperator.NOT);
  });

  it('lets a minus start any operand', () => {
    field(unary(binary(parse('{a} * -{b}'), B.MUL).right, UnaryOperator.NEG).x, 'b');
    field(unary(binary(parse('-{a} = {b}'), B.EQ).left, UnaryOperator.NEG).x, 'a');
    number(binary(parse('{a} - -1'), B.SUB).right, -1);
  });

  it('folds a minus onto a nonzero number and keeps every other negation', () => {
    number(parse('-1'), -1);
    number(parse('- 1'), -1);
    number(unary(parse('-0'), UnaryOperator.NEG).x, 0);
    field(unary(parse('-{a}'), UnaryOperator.NEG).x, 'a');
    number(unary(parse('--3'), UnaryOperator.NEG).x, -3);
  });

  it('reads stacked prefixes', () => {
    const not = unary(unary(parse('NOT NOT {a}'), UnaryOperator.NOT).x, UnaryOperator.NOT);
    field(not.x, 'a');
    const neg = unary(unary(parse('--{a}'), UnaryOperator.NEG).x, UnaryOperator.NEG);
    field(neg.x, 'a');
    const mixed = unary(unary(parse('NOT -{a}'), UnaryOperator.NOT).x, UnaryOperator.NEG);
    field(mixed.x, 'a');
  });

  it.each<[string, string, number]>([
    ['{a} = {b} = {c}', "Unexpected '=' at position 10", 10],
    ['{a} < {b} < {c}', "Unexpected '<' at position 10", 10],
    ['{a} = {b} <> {c}', "Unexpected '<>' at position 10", 10],
    ['{a} <> {b} = {c}', "Unexpected '=' at position 11", 11],
    ['{a} < {b} <= {c}', "Unexpected '<=' at position 10", 10],
    ['{a} >= {b} > {c}', "Unexpected '>' at position 11", 11],
  ])('refuses %s at its second operator of one comparison level', (text, message, position) => {
    expect(diagnostics(text)).toEqual([{ message, position }]);
  });

  it('takes one equality operator over relational operands, and no more', () => {
    const both = binary(parse('{a} < {b} = {c} < {d}'), B.EQ);
    binary(both.left, B.LT);
    binary(both.right, B.LT);
    expect(diagnostics('{a} < {b} = {c} = {d}')).toEqual([
      { message: "Unexpected '=' at position 16", position: 16 },
    ]);
    expect(diagnostics('{a} = {b} < {c} < {d}')).toEqual([
      { message: "Unexpected '<' at position 16", position: 16 },
    ]);
  });

  it('reads a parenthesized comparison as an operand of either comparison level', () => {
    binary(binary(parse('({a} = {b}) = {c}'), B.EQ).left, B.EQ);
    binary(binary(parse('{a} = ({b} = {c})'), B.EQ).right, B.EQ);
    binary(binary(parse('({a} < {b}) < {c}'), B.LT).left, B.LT);
  });
});

describe('a unary plus', () => {
  it.each<[string, number]>([
    ['+{a}', 0],
    ['+1', 0],
    ['{a} * +{b}', 6],
    ['{a} ^ +2', 6],
    ['(+{a})', 1],
    ['NOT +{a}', 4],
    ['-+{a}', 1],
    ['ifelse({a} > 0, +1, 0)', 16],
  ])('is refused where an operand starts: %s', (text, position) => {
    const message = `Unexpected '+' at position ${position}`;
    expect(diagnostics(text)).toEqual([{ message, position }]);
  });

  it('leaves binary plus as it was', () => {
    for (const text of ['{a} + {b}', '{a}+{b}']) {
      const add = binary(parse(text), B.ADD);
      field(add.left, 'a');
      field(add.right, 'b');
    }
    const ones = binary(parse('1+1'), B.ADD);
    number(ones.left, 1);
    number(ones.right, 1);
    field(unary(binary(parse('{a} + -{b}'), B.ADD).right, UnaryOperator.NEG).x, 'b');
  });
});

describe('the text a parsed tree renders', () => {
  it.each([
    ['{a} % {b}', '({a} % {b})'],
    ['{a} ^ {b}', '({a} ^ {b})'],
    ['{a} + {b} % {c}', '({a} + ({b} % {c}))'],
    ['{a} % {b} * {c}', '(({a} % {b}) * {c})'],
    ['{a} * {b} ^ {c}', '({a} * ({b} ^ {c}))'],
    ['{a} ^ {b} ^ {c}', '(({a} ^ {b}) ^ {c})'],
    // A negated or negative base of ^ is closed in parentheses of its own, so no reader takes it for the negation of a power.
    ['-2 ^ 2', '((-2) ^ 2)'],
    ['-{a} ^ 2', '((-{a}) ^ 2)'],
    ['-0 ^ 2', '((-0) ^ 2)'],
    ['--{a} ^ 2', '((-(-{a})) ^ 2)'],
    ['-({a} + 1) ^ 2', '((-({a} + 1)) ^ 2)'],
    ['-{a} ^ 2 ^ 3', '(((-{a}) ^ 2) ^ 3)'],
    // Every other base, and every exponent, renders as it did.
    ['2 ^ -1', '(2 ^ -1)'],
    ['2 ^ -{a}', '(2 ^ -{a})'],
    ['2 ^ 2', '(2 ^ 2)'],
    ['{a} ^ 2', '({a} ^ 2)'],
    ['-(2 ^ 2)', '-(2 ^ 2)'],
    ['NOT {a} ^ {b}', '((NOT ({a})) ^ {b})'],
    ['NOT {a} = {b}', '(NOT ({a})) = {b}'],
    ['{a} = NOT {b}', '{a} = (NOT ({b}))'],
    ['{a} < {b} = {c}', '(({a} < {b}) = {c})'],
    ['{a} = {b} < {c}', '({a} = ({b} < {c}))'],
    ['5 % 2 = 1', '(5 % 2) = 1'],
    ['{a} ^ 2 > {b} % 3', '({a} ^ 2) > ({b} % 3)'],
    ['NOT -{a}', '(NOT (-{a}))'],
    ['NOT ({a} > 0)', '(NOT ({a} > 0))'],
    ['{a} - -1', '({a} - -1)'],
  ])('%s renders %s, which reads back to the same text', (text, rendered) => {
    expect(parse(text).render()).toBe(rendered);
    expect(parse(rendered).render()).toBe(rendered);
  });
});

describe('MOD and POW', () => {
  const a = new Field('a');
  const b = new Field('b');
  const c = new Field('c');
  const one = Lit.numValue(1);
  const two = Lit.numValue(2);
  const op = (o: B, left: Expr, right: Expr): BinaryOp => new BinaryOp(o, left, right);
  const neg = (x: Expr): UnaryOp => new UnaryOp(UnaryOperator.NEG, x);
  const OUTSIDE = ['&&', '**', '%%', 'mod', 'MOD', 'POW'];

  it('are the BinaryOperator members % and ^, declared after OR', () => {
    expect([B.MOD, B.POW]).toEqual(['%', '^']);
    // Last, so a .NET build, which numbers enum members by position, keeps the numbers of the members 1.0.0 shipped.
    expect(Object.values(B).join(' ')).toBe('+ - * / = <> < <= > >= AND OR % ^');
  });

  it.each<[string, B, string]>([
    ['MOD', B.MOD, '%'],
    ['POW', B.POW, '^'],
  ])('%s builds and is arithmetic, neither a comparison nor logical', (_name, o, symbol) => {
    const node = op(o, a, b);
    expect(node.op).toBe(symbol);
    expect([node.isArithmetic, node.isComparison, node.isLogical]).toEqual([true, false, false]);
    expect(node.children()).toEqual([a, b]);
  });

  it('render in their own parentheses, like the other arithmetic operators', () => {
    expect(op(B.MOD, a, b).render()).toBe('({a} % {b})');
    expect(op(B.POW, a, b).render()).toBe('({a} ^ {b})');
    expect(op(B.POW, op(B.MOD, a, b), two).render()).toBe('(({a} % {b}) ^ 2)');
    expect(op(B.MUL, a, op(B.POW, b, c)).render()).toBe('({a} * ({b} ^ {c}))');
    expect(op(B.EQ, op(B.MOD, a, two), Lit.numValue(0)).render()).toBe('({a} % 2) = 0');
  });

  // This grammar reads -2 ^ 2 as (-2) ^ 2, and the usual convention reads it as -(2 ^ 2). A base closed in parentheses of its
  // own reads one way under both.
  it.each<[string, () => Expr, string]>([
    ['a negated field', () => op(B.POW, neg(a), two), '((-{a}) ^ 2)'],
    ['a negative whole number', () => op(B.POW, Lit.numValue(-2), two), '((-2) ^ 2)'],
    ['a negative decimal', () => op(B.POW, Lit.numValue(-1.5), two), '((-1.5) ^ 2)'],
    ['a negated zero', () => op(B.POW, neg(Lit.numValue(0)), two), '((-0) ^ 2)'],
    ['a negation of a negation', () => op(B.POW, neg(neg(a)), two), '((-(-{a})) ^ 2)'],
    ['a negated sum', () => op(B.POW, neg(op(B.ADD, a, one)), two), '((-({a} + 1)) ^ 2)'],
  ])('render a base that is %s in parentheses of its own', (_kind, build, rendered) => {
    expect(build().render()).toBe(rendered);
  });

  it('render only the base in parentheses when one negation is both operands', () => {
    const n = neg(a);
    expect(op(B.POW, n, n).render()).toBe('((-{a}) ^ -{a})');
  });

  it.each<[string, () => Expr, string]>([
    ['a negative exponent', () => op(B.POW, two, Lit.numValue(-1)), '(2 ^ -1)'],
    ['a negated exponent', () => op(B.POW, two, neg(a)), '(2 ^ -{a})'],
    ['a NOT base', () => op(B.POW, new UnaryOp(UnaryOperator.NOT, a), b), '((NOT ({a})) ^ {b})'],
    ['a positive literal base', () => op(B.POW, two, two), '(2 ^ 2)'],
    ['a field base', () => op(B.POW, a, two), '({a} ^ 2)'],
    // A Raw operand is wrapped once, whatever its text starts with.
    ['a Raw base', () => op(B.POW, new Raw('-{a}'), two), '((-{a}) ^ 2)'],
    // The parentheses come from the power: -2 ^ 2 would read back as (-2) ^ 2, which is 4, where this tree is -4.
    ['a negation over a power', () => neg(op(B.POW, two, two)), '-(2 ^ 2)'],
    ['a negated left operand of *', () => op(B.MUL, neg(a), two), '(-{a} * 2)'],
    ['a negative left operand of %', () => op(B.MOD, Lit.numValue(-2), two), '(-2 % 2)'],
  ])('render %s with no extra parentheses', (_kind, build, rendered) => {
    expect(build().render()).toBe(rendered);
  });

  it.each<[string, () => Expr]>([
    ['(-{a}) ^ 2', () => op(B.POW, neg(a), two)],
    ['(-2) ^ 2', () => op(B.POW, Lit.numValue(-2), two)],
    ['(-0) ^ 2', () => op(B.POW, neg(Lit.numValue(0)), two)],
    ['-(2 ^ 2)', () => neg(op(B.POW, two, two))],
    ['-((-{a}) ^ 2)', () => neg(op(B.POW, neg(a), two))],
  ])('control: read the text of %s back as the tree it was rendered from', (_shape, build) => {
    const tree = build();
    const back = parse(tree.render());
    // toEqual compares the kind, operator, children and literal of every node, so the parse rebuilt the same tree.
    expect(back).toEqual(tree);
    expect(back.render()).toBe(tree.render());
  });

  it('write MOD in LaTeX as an operator name over both operands', () => {
    expect(op(B.MOD, a, b).latex()).toBe(
      '\\operatorname{mod}\\left(\\text{\\{a\\}}, \\text{\\{b\\}}\\right)',
    );
    expect(op(B.MOD, op(B.ADD, a, one), op(B.MUL, b, c)).latex()).toBe(
      '\\operatorname{mod}\\left(\\left(\\text{\\{a\\}} + \\text{1}\\right), \\text{\\{b\\}} \\times \\text{\\{c\\}}\\right)',
    );
  });

  it('write POW in LaTeX as an exponent', () => {
    expect(op(B.POW, a, two).latex()).toBe('\\text{\\{a\\}}^{\\text{2}}');
    expect(op(B.POW, op(B.MUL, a, b), two).latex()).toBe(
      '\\left(\\text{\\{a\\}} \\times \\text{\\{b\\}}\\right)^{\\text{2}}',
    );
    expect(op(B.POW, op(B.ADD, a, one), two).latex()).toBe(
      '\\left(\\text{\\{a\\}} + \\text{1}\\right)^{\\text{2}}',
    );
    expect(op(B.POW, op(B.POW, a, b), c).latex()).toBe(
      '\\left(\\text{\\{a\\}}^{\\text{\\{b\\}}}\\right)^{\\text{\\{c\\}}}',
    );
  });

  it('close a base that is any operation but a sum or a difference', () => {
    expect(op(B.POW, op(B.DIV, a, b), two).latex()).toBe(
      '\\left(\\frac{\\text{\\{a\\}}}{\\text{\\{b\\}}}\\right)^{\\text{2}}',
    );
    expect(op(B.POW, op(B.MOD, a, b), two).latex()).toBe(
      '\\left(\\operatorname{mod}\\left(\\text{\\{a\\}}, \\text{\\{b\\}}\\right)\\right)^{\\text{2}}',
    );
    expect(op(B.POW, op(B.GT, a, Lit.numValue(0)), two).latex()).toBe(
      '\\left(\\text{\\{a\\} > 0}\\right)^{\\text{2}}',
    );
    // A product whose first factor is a sum starts with a parenthesis, and is still closed as a whole.
    expect(op(B.POW, op(B.MUL, op(B.ADD, a, one), b), two).latex()).toBe(
      '\\left(\\left(\\text{\\{a\\}} + \\text{1}\\right) \\times \\text{\\{b\\}}\\right)^{\\text{2}}',
    );
    // So is a power, or TeX would see two exponents on one base.
    expect(parse('({a} + 1) ^ 2 ^ 3').latex()).toBe(
      '\\left(\\left(\\text{\\{a\\}} + \\text{1}\\right)^{\\text{2}}\\right)^{\\text{3}}',
    );
  });

  it('leave a base that closes itself, or is one operand, as it is', () => {
    // A sum and a difference write parentheses of their own.
    expect(op(B.POW, op(B.SUB, a, one), two).latex()).toBe(
      '\\left(\\text{\\{a\\}} - \\text{1}\\right)^{\\text{2}}',
    );
    // A call, a field, a positive literal and a NOT, which is written in parentheses, are single operands.
    expect(op(B.POW, Fn.sum(a), two).latex()).toBe(
      '\\operatorname{sum}\\left(\\text{\\{a\\}}\\right)^{\\text{2}}',
    );
    expect(op(B.POW, two, a).latex()).toBe('\\text{2}^{\\text{\\{a\\}}}');
    expect(op(B.POW, new UnaryOp(UnaryOperator.NOT, a), two).latex()).toBe(
      '\\text{(NOT (\\{a\\}))}^{\\text{2}}',
    );
    // An exponent is never wrapped.
    expect(op(B.POW, a, op(B.ADD, b, c)).latex()).toBe(
      '\\text{\\{a\\}}^{\\left(\\text{\\{b\\}} + \\text{\\{c\\}}\\right)}',
    );
  });

  it('close a negated or negative base, which TeX would read as the negation of the power', () => {
    // -2 ^ 2 is (-2) ^ 2 here; written bare as an exponent on -2, it would read as -(2 ^ 2).
    expect(parse('-2 ^ 2').latex()).toBe('\\left(\\text{-2}\\right)^{\\text{2}}');
    expect(parse('-{a} ^ 2').latex()).toBe('\\left(\\text{-\\{a\\}}\\right)^{\\text{2}}');
    expect(parse('-({a} + 1) ^ 2').latex()).toBe(
      '\\left(\\text{-(\\{a\\} + 1)}\\right)^{\\text{2}}',
    );
  });

  it('close a Raw base, whose text may hold any operator', () => {
    expect(op(B.POW, new Raw('a + b'), two).latex()).toBe(
      '\\left(\\text{a + b}\\right)^{\\text{2}}',
    );
  });

  it('never write a bare %, which TeX reads as the start of a comment', () => {
    const tex = op(B.MOD, new Field('50%'), b).latex();
    expect(tex).toBe('\\operatorname{mod}\\left(\\text{\\{50\\%\\}}, \\text{\\{b\\}}\\right)');
    expect(tex).not.toMatch(/(^|[^\\])%/);
    expect(op(B.POW, a, b).latex()).not.toContain(' ^ ');
  });

  it.each(OUTSIDE)('refuses %s, a value outside the enum, by name', (value) => {
    expect(() => op(value as B, a, b)).toThrow(
      new ExpressionError(`'${value}' is not a binary operator`),
    );
  });
});

describe('the types of % and ^', () => {
  const schema = [
    { name: 'X', qsType: QsType.INTEGER },
    { name: 'Y', qsType: QsType.DECIMAL },
    { name: 'S', qsType: QsType.STRING },
    { name: 'D', qsType: QsType.DATETIME },
    { name: 'B', qsType: QsType.BOOLEAN },
  ];
  const ti = new TypeInference();
  const infer = (text: string): QsType => ti.infer(parse(text), schema, []);
  /** The type refusal `text` draws; fails the row when the text types. */
  const refusalOf = (text: string): ExpressionTypeError => {
    const thrown = thrownBy(() => infer(text));
    expect(ExpressionTypeError.isExpressionTypeError(thrown)).toBe(true);
    return thrown as ExpressionTypeError;
  };

  it.each<[string, QsType]>([
    ['{X} % {X}', QsType.INTEGER],
    ['{X} % 2', QsType.INTEGER],
    ['{X} % {Y}', QsType.DECIMAL],
    ['{Y} % 2', QsType.DECIMAL],
    ['{B} % {X}', QsType.INTEGER],
    ['{B} % {B}', QsType.INTEGER],
    ['{X} % NULL', QsType.INTEGER],
    ['NULL % {Y}', QsType.DECIMAL],
    ['NULL % NULL', QsType.INTEGER],
  ])('types the modulo %s as %s, by the arithmetic rule', (text, expected) => {
    expect(infer(text)).toBe(expected);
  });

  it.each<[string, QsType]>([
    ['{X} ^ {X}', QsType.DECIMAL],
    ['2 ^ 3', QsType.DECIMAL],
    ['{Y} ^ 2', QsType.DECIMAL],
    ['{B} ^ 2', QsType.DECIMAL],
    ['{B} ^ {B}', QsType.DECIMAL],
    ['{X} ^ NULL', QsType.DECIMAL],
    ['NULL ^ NULL', QsType.DECIMAL],
  ])('types the power %s as %s: a power over numbers is always DECIMAL', (text, expected) => {
    expect(infer(text)).toBe(expected);
  });

  it.each<[string, QsType]>([
    ['{X} % 2 = 0', QsType.BOOLEAN],
    ['{X} % 3 + 1', QsType.INTEGER],
    ['-{X} ^ 2', QsType.DECIMAL],
    ['{X} * {X} ^ 2', QsType.DECIMAL],
    ['sum({X}) % 2', QsType.INTEGER],
    ['sum({X}) ^ 2', QsType.DECIMAL],
  ])('types %s as %s', (text, expected) => {
    expect(infer(text)).toBe(expected);
  });

  it.each<[string, string]>([
    ['{S} % 2', 'Incompatible type for arithmetic: left operand is STRING'],
    ['1 % {D}', 'Incompatible type for arithmetic: right operand is DATETIME'],
    ['{S} ^ 2', 'Incompatible type for arithmetic: left operand is STRING'],
    ['2 ^ {D}', 'Incompatible type for arithmetic: right operand is DATETIME'],
  ])('refuses %s with the arithmetic message, at the operator', (text, message) => {
    const refused = refusalOf(text);
    expect([refused.message, refused.path]).toEqual([message, '$']);
  });

  it('types a MOD and a POW built through the node classes the same way', () => {
    const x = new Field('X');
    expect(ti.infer(new BinaryOp(B.MOD, x, x), schema, [])).toBe(QsType.INTEGER);
    expect(ti.infer(new BinaryOp(B.POW, x, x), schema, [])).toBe(QsType.DECIMAL);
  });

  it('reads NOT {X} > 0 as (NOT {X}) > 0, refused at the operand of NOT', () => {
    const refused = refusalOf('NOT {X} > 0');
    expect([refused.message, refused.path]).toEqual(['NOT on INTEGER', '$.left.x']);
  });

  it('types NOT over a parenthesized comparison, and NOT over a boolean compared, as BOOLEAN', () => {
    expect(infer('NOT ({X} > 0)')).toBe(QsType.BOOLEAN);
    expect(infer('NOT {B} = {B}')).toBe(QsType.BOOLEAN);
  });
});

describe('the validator', () => {
  const ctx: ExpressionContext = {
    schema: [
      { name: 'Units', qsType: QsType.INTEGER },
      { name: 'Price', qsType: QsType.DECIMAL },
      { name: 'Brand', qsType: QsType.STRING },
    ],
    parameters: [],
    aggregationAllowed: true,
  };
  const v = new ExpressionValidator();
  const UNVERIFIED = {
    ruleId: 'CFQ-EXPR-009',
    severity: RuleSeverity.WARNING,
    path: '$',
    message: 'Raw expression text is not verified against the function catalog',
  };
  const NOT_ON_INTEGER = {
    ruleId: 'CFQ-EXPR-014',
    severity: RuleSeverity.ERROR,
    path: '$.left.x',
    message: 'NOT on INTEGER',
  };
  const syntax = (message: string) => ({
    ruleId: 'CFQ-EXPR-000',
    severity: RuleSeverity.ERROR,
    path: '$',
    message,
  });

  it('reports NOT {Units} > 0 as NOT over a numeric operand, since NOT binds to {Units}', () => {
    expect(v.validate(parse('NOT {Units} > 0'), ctx)).toEqual([NOT_ON_INTEGER]);
  });

  it('reports nothing for NOT ({Units} > 0)', () => {
    expect(v.validate(parse('NOT ({Units} > 0)'), ctx)).toEqual([]);
  });

  it('reads a Raw through the parser, so the same text in a Raw draws the same finding', () => {
    expect(v.validate(new Raw('NOT {Units} > 0'), ctx)).toEqual([UNVERIFIED, NOT_ON_INTEGER]);
  });

  it('reports CFQ-EXPR-000 with the parse message for a Raw that holds a unary plus', () => {
    expect(v.validate(new Raw('{Units} * +{Units}'), ctx)).toEqual([
      syntax("Unexpected '+' at position 10"),
    ]);
  });

  it('reports CFQ-EXPR-000 with the parse message for a Raw with a no-break space between tokens', () => {
    expect(v.validate(new Raw(`{Units}${NBSP}+ 1`), ctx)).toEqual([
      syntax(`Unexpected character U+00A0 at position 7${HINT}`),
    ]);
  });

  it('reads % and ^ in a Raw that parses with no syntax finding', () => {
    expect(v.validate(new Raw('{Units} % 2 = 0'), ctx)).toEqual([UNVERIFIED]);
    expect(v.validate(new Raw('{Price} ^ 2 > 1'), ctx)).toEqual([UNVERIFIED]);
  });

  it('reads % and ^ in a parsed tree, and types their operands', () => {
    expect(v.validate(parse('{Units} % 2 = 0'), ctx)).toEqual([]);
    expect(v.validate(parse('{Price} ^ 2 > 1'), ctx)).toEqual([]);
    expect(v.validate(parse('{Brand} % 2 = 0'), ctx)).toEqual([
      {
        ruleId: 'CFQ-EXPR-014',
        severity: RuleSeverity.ERROR,
        path: '$.left',
        message: 'Incompatible type for arithmetic: left operand is STRING',
      },
    ]);
  });
});

describe('a character between tokens', () => {
  // Every character JavaScript's \s reads as whitespace, other than the space, the tab, the carriage return and the line feed.
  const SPACE_LIKE: [string, number][] = [
    ['U+000B', 0x0b],
    ['U+000C', 0x0c],
    ['U+00A0', 0xa0],
    ['U+1680', 0x1680],
    ['U+2000', 0x2000],
    ['U+2001', 0x2001],
    ['U+2002', 0x2002],
    ['U+2003', 0x2003],
    ['U+2004', 0x2004],
    ['U+2005', 0x2005],
    ['U+2006', 0x2006],
    ['U+2007', 0x2007],
    ['U+2008', 0x2008],
    ['U+2009', 0x2009],
    ['U+200A', 0x200a],
    ['U+2028', 0x2028],
    ['U+2029', 0x2029],
    ['U+202F', 0x202f],
    ['U+205F', 0x205f],
    ['U+3000', 0x3000],
    ['U+FEFF', 0xfeff],
  ];
  // Characters of Unicode category C (controls, format characters, private use, lone surrogates) that \s does not read.
  const NON_PRINTING: [string, number][] = [
    ['U+0000', 0x0],
    ['U+007F', 0x7f],
    ['U+0085', 0x85],
    ['U+00AD', 0xad],
    ['U+200B', 0x200b],
    ['U+2060', 0x2060],
    ['U+E000', 0xe000],
    ['U+D800', 0xd800],
    ['U+DFFF', 0xdfff],
  ];

  it.each(SPACE_LIKE)('names %s by its code point, with the separator hint', (label, code) => {
    expect(label).toBe(`U+${code.toString(16).toUpperCase().padStart(4, '0')}`);
    expect(diagnostics(`{a}${String.fromCodePoint(code)}+ {b}`)).toEqual([
      { message: `Unexpected character ${label} at position 3${HINT}`, position: 3 },
    ]);
  });

  it('lists every character JavaScript reads as whitespace beyond the four separators', () => {
    const read: number[] = [];
    for (let code = 0; code <= 0xffff; code++) {
      if (/\s/.test(String.fromCharCode(code))) read.push(code);
    }
    const separators = [0x09, 0x0a, 0x0d, 0x20];
    expect(separators.every((code) => read.includes(code))).toBe(true);
    expect(read.filter((code) => !separators.includes(code))).toEqual(
      SPACE_LIKE.map(([, code]) => code),
    );
  });

  it.each(NON_PRINTING)('names %s by its code point, with no hint', (label, code) => {
    expect(label).toBe(`U+${code.toString(16).toUpperCase().padStart(4, '0')}`);
    expect(diagnostics(`{a}${String.fromCodePoint(code)}+ {b}`)).toEqual([
      { message: `Unexpected character ${label} at position 3`, position: 3 },
    ]);
  });

  it('names a non-printing character outside the Basic Multilingual Plane by its whole code point', () => {
    expect(diagnostics(`{a}${String.fromCodePoint(0xe0001)}+ {b}`)).toEqual([
      { message: 'Unexpected character U+E0001 at position 3', position: 3 },
    ]);
  });

  it('gives the position as a UTF-16 index', () => {
    // The reference holds a character outside the Basic Multilingual Plane, two UTF-16 units, so the no-break space is at 7.
    expect(diagnostics(`{${String.fromCodePoint(0x1f600)}} + ${NBSP}1`)).toEqual([
      { message: `Unexpected character U+00A0 at position 7${HINT}`, position: 7 },
    ]);
  });

  it.each<[string, string, number]>([
    ['{a} # 1', "Unexpected character '#' at position 4", 4],
    ['sum({a}) ~ 1', "Unexpected character '~' at position 9", 9],
    [`{a} ${E_ACUTE} 1`, `Unexpected character '${E_ACUTE}' at position 4`, 4],
  ])('quotes a printable character as written: %s', (text, message, position) => {
    expect(diagnostics(text)).toEqual([{ message, position }]);
  });

  it('quotes a printable character outside the Basic Multilingual Plane whole, at its UTF-16 index', () => {
    const grin = String.fromCodePoint(0x1f600);
    expect(diagnostics(`{a} + ${grin}`)).toEqual([
      { message: `Unexpected character '${grin}' at position 6`, position: 6 },
    ]);
  });

  it('reads a space, a tab, a carriage return and a line feed between tokens, in any mix', () => {
    const [tab, cr, lf] = [0x09, 0x0d, 0x0a].map((code) => String.fromCodePoint(code));
    for (const between of [' ', tab, cr, lf, cr + lf, ` ${tab}${cr}${lf}`]) {
      const add = binary(parse(`{a}${between}+${between}{b}`), B.ADD);
      field(add.left, 'a');
      field(add.right, 'b');
      // The same characters may stand between a function name and its parenthesis.
      expect(parse(`sum${between}({a})`).render()).toBe('sum({a})');
    }
  });

  it('refuses any other space between a function name and its parenthesis', () => {
    expect(diagnostics(`sum${NBSP}({a})`)).toEqual([
      { message: `Unexpected character U+00A0 at position 3${HINT}`, position: 3 },
    ]);
  });

  it('keeps any other space inside a string literal or a reference as text', () => {
    expect((parse(`'a${NBSP}b'`) as Lit).value).toBe(`a${NBSP}b`);
    expect((parse(`{a${NBSP}b}`) as Field).name).toBe(`a${NBSP}b`);
  });
});

describe('parseWithDiagnostics positions for each refusal', () => {
  it.each<[string, string, string, number]>([
    ['a second equality operator', '{a} = {b} = {c}', "Unexpected '=' at position 10", 10],
    ['a second relational operator', '{a} < {b} < {c}', "Unexpected '<' at position 10", 10],
    ['an equality after an equality', '{a} < {b} = {c} = {d}', "Unexpected '=' at position 16", 16],
    ['a modulo with no right operand', '{a} %', 'Unexpected end of expression at position 5', 5],
    ['a power with no left operand', '^ {a}', "Unexpected '^' at position 0", 0],
    ['a unary plus', '{a} * +{b}', "Unexpected '+' at position 6", 6],
    ['a no-break space', `{a}${NBSP}+ {b}`, `Unexpected character U+00A0 at position 3${HINT}`, 3],
    ['a zero-width space', `{a}${ZWSP}+ {b}`, 'Unexpected character U+200B at position 3', 3],
  ])('%s: the diagnostic, and the ParseError parse throws', (_kind, text, message, position) => {
    const result = Expressions.parseWithDiagnostics(text);
    expect(result.expr).toBeUndefined();
    expect(result.errors).toEqual([{ message, position }]);
    const thrown = thrownBy(() => Expressions.parse(text));
    expect(ParseError.isParseError(thrown)).toBe(true);
    expect([(thrown as ParseError).message, (thrown as ParseError).position]).toEqual([
      message,
      position,
    ]);
  });
});

describe('nesting through mixed prefixes', () => {
  it('counts each NOT and each minus as one level: 256 parse, a 257th is refused at its own token', () => {
    const within = 'NOT '.repeat(128) + '-'.repeat(128) + '{a}';
    expect(diagnostics(within)).toEqual([]);
    let node = parse(within);
    for (let i = 0; i < 128; i++) node = unary(node, UnaryOperator.NOT).x;
    for (let i = 0; i < 128; i++) node = unary(node, UnaryOperator.NEG).x;
    field(node, 'a');
    const beyond = 'NOT '.repeat(128) + '-'.repeat(129) + '{a}';
    expect(diagnostics(beyond)).toEqual([
      { message: 'Expression nests deeper than 256 levels', position: 640 },
    ]);
  });
});

describe('nesting on the right of every binary level at once', () => {
  // Each unit stands as the right operand of OR, AND, =, <, +, * and ^ together, so a level of nesting is the longest path the
  // descent takes. The parser has no stack-overflow net of its own: MAX_DEPTH is what keeps a text of this shape from one.
  const unit = '{a} OR {a} AND {a} = {a} < {a} + {a} * {a} ^ ';
  const deep = 'Expression nests deeper than 256 levels';
  const tall = 'Expression tree is taller than 1,000 levels';
  // A parenthesis, a call and a list are the three levels that cost the most stack frames.
  const OPENERS: [string, string][] = [
    ['(', ')'],
    ['sum(', ')'],
    ['[', ']'],
  ];
  /** `levels` units, each ending in `open`, then one field and the matching closers. */
  const nested = (open: string, close: string, levels: number): string =>
    `${(unit + open).repeat(levels)}{a}${close.repeat(levels)}`;

  it.each(OPENERS)('refuses the 257th level opened with %s at its opening token', (open, close) => {
    // The opening token is the paren or the bracket, or the name of the call.
    const position = 256 * (unit.length + open.length) + unit.length;
    expect(diagnostics(nested(open, close, 257))).toEqual([{ message: deep, position }]);
  });

  it.each(OPENERS)(
    'reads 256 levels opened with %s down to the height limit, with no stack overflow',
    (open, close) => {
      // Each level adds at least seven operators to the tree, so the descent reaches the innermost operand and the height
      // refusal comes on the way back up.
      expect(diagnostics(nested(open, close, 256))).toEqual([
        { message: tall, position: expect.any(Number) },
      ]);
    },
  );
});
