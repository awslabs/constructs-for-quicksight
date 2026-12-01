// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpressionError, ExpressionTypeError } from '../../src/errors'; // TypeScript-only: not on the package root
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
import { latexOf } from '../../src/expr/nodes'; // module-internal: the LaTeX of a node with none of its own
import { thrownBy } from './thrown-by';

// The operator ladder of QuickSight's expression grammar, loosest to tightest: OR, AND, equality (= <>), relational
// (< <= > >=), additive (+ -), multiplicative (* / %), power (^), then the prefixes NOT and minus on a primary. A comparison
// level takes at most one operator; every other binary level is left-associative. The tree, or the first diagnostic and how
// many there are, that each text of the ladder gives is a case of the grammar corpus (grammar-corpus.json); this file keeps
// what a corpus cannot say: the rendered text, LaTeX, the inferred types, the validator's findings, the character classes,
// the diagnostic of each character whose text between two operands the corpus does not record, and the nesting limits.

const parse = (text: string): Expr => Expressions.parse(text);
const diagnostics = (text: string) => Expressions.parseWithDiagnostics(text).errors;

/**
 * Every text the grammar corpus records, each marker read as the code point it names. What such a text parses to is the
 * corpus's to pin, so a row here that reads a tree or diagnostics leaves it out.
 */
const CORPUS_TEXTS: ReadonlySet<string> = new Set(
  (
    JSON.parse(readFileSync(join(__dirname, 'grammar-corpus.json'), 'utf8')) as {
      cases: { text: string }[];
    }
  ).cases.map((c) =>
    c.text.replace(/<U\+([0-9A-F]{4,6})>/g, (_marker, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    ),
  ),
);

const NBSP = String.fromCodePoint(0xa0);
/** How the message for a character with the Unicode White_Space property ends. */
const HINT = ': only a space, tab, carriage return or line feed separates tokens';
/** The hint a refused NOT gets when a > comparison reads it as its left side. */
const NOT_HINT = ': NOT applies to its operand alone; write NOT (x > y)';
/** The hint a refused NOT gets when a comparison reads it as its left side, written with that comparison's operator. */
const notHint = (op: string): string => `: NOT applies to its operand alone; write NOT (x ${op} y)`;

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

  // QuickSight's expression grammar takes a prefix minus on a primary, so -2 ^ 2 is (-2) ^ 2; the grammar corpus pins this at
  // ladder-074 to ladder-077. The usual convention reads the same text as -(2 ^ 2), so a base closed in parentheses of its own
  // reads one way under both.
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

  it('control: read the text of -((-{a}) ^ 2) back as the tree it was rendered from', () => {
    // What the texts of the other rendered bases read back to is a grammar corpus case each, so this row keeps the one text
    // the corpus does not record.
    const tree = neg(op(B.POW, neg(a), two));
    expect(CORPUS_TEXTS.has(tree.render())).toBe(false);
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
    // -2 ^ 2 is (-2) ^ 2 in QuickSight's expression grammar; TeX reads a bare exponent on -2 as -(2 ^ 2).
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

  it('write the caret in the text of a node with no LaTeX of its own as the text symbol, never a bare ^', () => {
    // A Raw has no LaTeX of its own, so its rendered text is written inside \text{...}, with ^ as \textasciicircum{}.
    expect(latexOf(new Raw('a ^ b'))).toBe('\\text{a \\textasciicircum{} b}');
    expect(op(B.ADD, new Raw('a ^ b'), one).latex()).toBe(
      '\\left(\\text{a \\textasciicircum{} b} + \\text{1}\\right)',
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
    // NOT is a prefix on a primary in QuickSight's expression grammar, so the refusal of a NOT that a comparison reads as its
    // left side says how to write the other reading.
    const refused = refusalOf('NOT {X} > 0');
    expect([refused.message, refused.path]).toEqual([`NOT on INTEGER${NOT_HINT}`, '$.left.x']);
  });

  it.each(['=', '<>', '<', '<=', '>='])(
    'writes the hint for NOT {X} %s 0 with the operator of the comparison that reads the NOT as its left side',
    (op) => {
      // The comparison is known when the hint is written, so its example shows the reading the text meant.
      const refused = refusalOf(`NOT {X} ${op} 0`);
      expect([refused.message, refused.path]).toEqual([`NOT on INTEGER${notHint(op)}`, '$.left.x']);
    },
  );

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
  // The NOT is the left side of the comparison, so its refusal carries the hint.
  const NOT_ON_INTEGER = {
    ruleId: 'CFQ-EXPR-014',
    severity: RuleSeverity.ERROR,
    path: '$.left.x',
    message: `NOT on INTEGER${NOT_HINT}`,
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
    // QuickSight's expression grammar has no unary plus, and the message says to write the operand alone.
    expect(v.validate(new Raw('{Units} * +{Units}'), ctx)).toEqual([
      syntax(
        "Unexpected '+' at position 10: a unary plus is not supported; write the operand alone",
      ),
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
  // Every character with the Unicode White_Space property, other than the space, the tab, the carriage return and the line
  // feed. The property decides the hint, not JavaScript's \s, which also reads U+FEFF and does not read U+0085.
  const SPACE_LIKE: [string, number][] = [
    ['U+000B', 0x0b],
    ['U+000C', 0x0c],
    ['U+0085', 0x85],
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
  ];
  // Characters of Unicode category C (controls, format characters, private use, lone surrogates, unassigned code points)
  // without the White_Space property. U+FFFF is a noncharacter, unassigned for good.
  const NON_PRINTING: [string, number][] = [
    ['U+0000', 0x0],
    ['U+007F', 0x7f],
    ['U+00AD', 0xad],
    ['U+200B', 0x200b],
    ['U+2060', 0x2060],
    ['U+E000', 0xe000],
    ['U+FEFF', 0xfeff],
    ['U+FFFF', 0xffff],
    ['U+D800', 0xd800],
    ['U+DFFF', 0xdfff],
  ];

  /** The text that stands a character between two operands. */
  const betweenOperands = (code: number): string => `{a}${String.fromCodePoint(code)}+ {b}`;
  /** The rows of a table whose text between two operands the grammar corpus does not record; the corpus owns the rest. */
  const outsideTheCorpus = (table: [string, number][]): [string, number][] =>
    table.filter(([, code]) => !CORPUS_TEXTS.has(betweenOperands(code)));

  it('labels every character of both tables by its code point', () => {
    const mislabeled = [...SPACE_LIKE, ...NON_PRINTING].filter(
      ([label, code]) => label !== `U+${code.toString(16).toUpperCase().padStart(4, '0')}`,
    );
    expect(mislabeled).toEqual([]);
  });

  it('leaves to the grammar corpus each character whose text between two operands it records', () => {
    // The corpus pins the first diagnostic of these texts and that there is no other, so a row here would say it again.
    const inside = (table: [string, number][]): string[] =>
      table.filter(([, code]) => CORPUS_TEXTS.has(betweenOperands(code))).map(([label]) => label);
    expect(inside(SPACE_LIKE)).toEqual([
      'U+000B',
      'U+000C',
      'U+0085',
      'U+00A0',
      'U+1680',
      'U+2000',
      'U+2003',
      'U+200A',
      'U+2028',
      'U+2029',
      'U+202F',
      'U+205F',
    ]);
    expect(inside(NON_PRINTING)).toEqual(['U+00AD', 'U+200B', 'U+FEFF']);
  });

  it.each(outsideTheCorpus(SPACE_LIKE))(
    'names %s by its code point, with the separator hint',
    (label, code) => {
      expect(diagnostics(betweenOperands(code))).toEqual([
        { message: `Unexpected character ${label} at position 3${HINT}`, position: 3 },
      ]);
    },
  );

  it('lists every character with the White_Space property beyond the four separators', () => {
    const read: number[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      if (/^\p{White_Space}$/u.test(String.fromCodePoint(code))) read.push(code);
    }
    const separators = [0x09, 0x0a, 0x0d, 0x20];
    expect(separators.every((code) => read.includes(code))).toBe(true);
    expect(read.filter((code) => !separators.includes(code))).toEqual(
      SPACE_LIKE.map(([, code]) => code),
    );
  });

  it.each(outsideTheCorpus(NON_PRINTING))(
    'names %s by its code point, with no hint',
    (label, code) => {
      expect(diagnostics(betweenOperands(code))).toEqual([
        { message: `Unexpected character ${label} at position 3`, position: 3 },
      ]);
    },
  );

  it('renders sum({a}) for a space, a tab, a carriage return and a line feed between a function name and its parenthesis, in any mix', () => {
    // What two of these texts parse to is a grammar corpus case, as is the tree each separator gives between two operands;
    // this row pins the text the parsed call renders.
    const [tab, cr, lf] = [0x09, 0x0d, 0x0a].map((code) => String.fromCodePoint(code));
    for (const between of [' ', tab, cr, lf, cr + lf, ` ${tab}${cr}${lf}`]) {
      expect(parse(`sum${between}({a})`).render()).toBe('sum({a})');
    }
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
