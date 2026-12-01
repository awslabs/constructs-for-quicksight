// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fc from 'fast-check';
import {
  BinaryOp,
  BinaryOperator as B,
  Call,
  DatePart,
  Expr,
  Expressions,
  Field,
  FieldList,
  Fn,
  Level,
  Lit,
  LitType,
  Param,
  Period,
  Raw,
  SortDirection,
  SortKey,
  UnaryOp,
  UnaryOperator,
} from '../../src/expr';

// A fixed schema and the literal shapes the renderer writes; every reference is braced, every string single-quoted.
// Field names may hold a brace or a backslash and strings a backslash: this library writes a closing brace
// inside a name as \}, an opening brace as it is, and a backslash as \\ inside a literal and before a backslash, a closing brace
// or the end of a name. A parameter name is written with the escapes of a field name, so two of the parameter names here need
// one (an escape inside ${...} is this library's reading, not confirmed against the service; the property checks that it is
// written and read one way), and a number is written by Lit.numValue in plain decimal digits.
// Names and strings also hold a slash and a star, the characters a comment opens with (// and /*): inside a reference or a
// literal they open no comment. Two field names and two parameter names hold an opener, so do the two fixed strings contains()
// searches for, and the string alphabet holds both characters. One field name holds a run of two backslashes, which is written
// as three, and one ends in an opening brace.
const field = fc
  .constantFrom(
    'Sales',
    'Order Date',
    "Brand's Line",
    'Gross, net',
    'Units',
    'a}b',
    'a{b',
    'C:\\temp',
    'ends\\',
    'a\\}b',
    'a//b',
    'a/*b',
    'a\\\\b',
    'a{',
  )
  .map((n) => new Field(n) as Expr);
const param = fc
  .constantFrom('Year', 'Region', 'a}b', 'ends\\', 'a//b', 'a/*b')
  .map((n) => new Param(n) as Expr);
const literal: fc.Arbitrary<Expr> = fc.oneof(
  fc.integer({ min: -1000, max: 1000 }).map((n) => Lit.numValue(n) as Expr),
  fc
    .double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true })
    .map((n) => Lit.numValue(Number(n.toFixed(3))) as Expr),
  fc.stringMatching(/^[A-Za-z0-9 ,(){}'$#%/*\\-]{0,12}$/).map((s) => Lit.strValue(s) as Expr),
  fc.boolean().map((b) => Lit.boolValue(b) as Expr),
  fc.constant(Lit.nullValue() as Expr),
);
const leaf = fc.oneof(field, param, literal);

// The fixed strings contains() searches for besides a word: a URL, whose // and last slash stand inside the literal, and a /*
// with no closer after it.
const SEARCHED = ['https://x/', 'a/*b'];

// The comments a Raw leaf's text carries around the tree it was written from, as the text before that tree and the text after
// it. Each comment holds characters that mean something outside a comment: a quote, a braced word, the opener of the other kind
// of comment, an opening brace with no closing brace. The fifth also closes the text in parentheses, with a line comment before
// the closing one.
const COMMENTED: [string, string][] = [
  ["/* it's {x} // y */ ", ''],
  ['', " // it's {x} /* y"],
  ["// it's {x}\n", ''],
  ['', ' /* { */'],
  ['(', ' // c\n)'],
];
/** The tree each generated Raw's text was written from, before the comments around it were added. */
const SOURCES = new WeakMap<Raw, Expr>();

// Two layers. A `value` renders to text with no bare comparison or AND at its top level: a leaf, an arithmetic
// operation (always parenthesized), a unary minus, a call, an OR (always parenthesized) or a NOT (always parenthesized).
// An `expr` adds a comparison over two values, an AND over two exprs, a comparison over two comparisons and a comparison
// over two exprs. Each comparison level of the parser takes one operator and binds tighter than AND; the renderer writes a
// comparison and an AND bare at the top, closes one that stands as an operand of a comparison in parentheses, and closes a
// comparison of comparisons as a whole, so ((a < b) = c) reads back as written and no text it writes is a chain such as
// a = b = c, which does not parse. An arithmetic operation takes values only.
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
      .tuple(e, fc.oneof(fc.stringMatching(/^[A-Za-z]{1,6}$/), fc.constantFrom(...SEARCHED)))
      .map(([x, s]) => Fn.contains(x, Lit.strValue(s)) as Expr),
    fc.tuple(e, e).map(([x, y]) => Fn.coalesce(x, y) as Expr),
  );
/** A Raw leaf: the text of a generated tree with comments around it, a text the renderer never writes for a tree itself. */
const raw = (e: fc.Arbitrary<Expr>) =>
  fc.tuple(e, fc.constantFrom(...COMMENTED)).map(([x, [before, after]]) => {
    const r = new Raw(before + x.render() + after);
    SOURCES.set(r, x);
    return r as Expr;
  });

/** The trees of the two layers; with `withRaw`, a value may also be a Raw leaf. */
const trees = (withRaw: boolean): fc.Arbitrary<Expr> =>
  fc.letrec<{ value: Expr; expr: Expr }>((tie) => {
    const values = [
      leaf,
      arith(tie('value')),
      neg(tie('value')),
      calls(tie('expr')),
      or(tie('expr')),
      not(tie('expr')),
    ];
    if (withRaw) values.push(raw(tie('expr')));
    return {
      value: fc.oneof({ depthSize: 'small', maxDepth: 4 }, ...values),
      expr: fc.oneof(
        { depthSize: 'small', maxDepth: 4 },
        tie('value'),
        cmp(tie('value')),
        and(tie('expr')),
        // A comparison over comparisons, and one over anything an expr may be, so both comparison levels nest in each other.
        cmp(cmp(tie('value'))),
        cmp(tie('expr')),
      ),
    };
  }).expr;
const expr = trees(false);
const rawExpr = trees(true);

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
  '\\}',
  '\\\\',
  '{C:\\temp}',
  '{a{b}',
  // Three of the four field names that carry an escape (the fourth, a run of two backslashes, is below): a closing brace, a
  // backslash at the end, and a backslash before a closing brace.
  // A string literal and a parameter name also write \} and \\ (the two marks above), but the first and the third of these three
  // come only from a field name: a literal writes each of its backslashes as a pair, so a run of backslashes before a closing
  // brace is even there, and these two end in a run of one and of three. A parameter reference that holds the same text follows
  // a dollar sign, and holds (below) does not count a brace mark there.
  '{a\\}b}',
  '{ends\\\\}',
  '{a\\\\\\}b}',
  // The two parameter names that carry an escape, a closing brace and a backslash at the end, written as a field name's are.
  '${a\\}b}',
  '${ends\\\\}',
  // The field names that hold a comment opener, a run of two backslashes (written as three, the last of them before a letter)
  // and an opening brace at the end, and the parameter names that hold a comment opener.
  '{a//b}',
  '{a/*b}',
  '{a\\\\\\b}',
  '{a{}',
  '${a//b}',
  '${a/*b}',
  // The two fixed strings contains() searches for, each with a comment opener inside the literal.
  "'https://x/'",
  "'a/*b'",
];
/** The marks that hold a comment opener: the references and literals the generator writes with // or /* inside them. */
const OPENERS = MARKS.filter((m) => m.includes('//') || m.includes('/*'));

/**
 * Whether a rendering holds a mark. A mark that opens with a brace is a field's reference, and a field's reference never follows
 * a dollar sign, so it counts only where no dollar sign stands before it: the parameter reference ${a\}b} holds the text of the
 * field mark {a\}b} and does not count for it.
 */
const holds = (text: string, mark: string): boolean => {
  if (!mark.startsWith('{')) return text.includes(mark);
  for (let at = text.indexOf(mark); at !== -1; at = text.indexOf(mark, at + 1)) {
    if (text.charAt(at - 1) !== '$') return true;
  }
  return false;
};

/** Every node of a tree, the tree first. */
const nodesOf = (e: Expr): Expr[] => [e, ...e.children().flatMap(nodesOf)];
/** The comparison level an operator belongs to. */
const levelOf = (e: BinaryOp): string =>
  e.op === B.EQ || e.op === B.NE ? 'equality' : 'relational';
/** The nestings the comparison arms exist for: each comparison level over each, and a comparison over an AND. */
const NESTINGS = [
  'equality over equality',
  'equality over relational',
  'relational over equality',
  'relational over relational',
  'comparison over AND',
];

// What each comment shape writes where its Raw stands inside a parent: a text that ends inside a line comment is followed by a
// line feed there, so the second mark holds the line feed the renderer adds after the comment.
const RAW_MARKS = [
  "/* it's {x} // y */ ",
  " // it's {x} /* y\n",
  "// it's {x}\n",
  ' /* { */',
  ' // c\n)',
];

/** `e` with each Raw replaced by what `swap` makes of it and every other node rebuilt over its rebuilt children. */
const replaceRaw = (e: Expr, swap: (r: Raw) => Expr): Expr => {
  const again = (x: Expr): Expr => replaceRaw(x, swap);
  if (e instanceof Raw) return swap(e);
  if (e instanceof BinaryOp) return new BinaryOp(e.op, again(e.left), again(e.right));
  if (e instanceof UnaryOp) return new UnaryOp(e.op, again(e.x));
  if (e instanceof Call) return new Call(e.spec, e.args.map(again));
  if (e instanceof FieldList) return new FieldList(e.items.map(again));
  if (e instanceof SortKey) return new SortKey(again(e.expr), e.direction);
  return e;
};
/** The tree a generated Raw's text was written from, with the Raws inside that tree replaced the same way. */
const sourceOf = (r: Raw): Expr => {
  const source = SOURCES.get(r);
  if (source === undefined) {
    throw new Error(`No tree is recorded for the Raw ${JSON.stringify(r.text)}`);
  }
  return replaceRaw(source, sourceOf);
};

// One seeded stream feeds the property and the rows after it, and each row reads as many trees as the property runs, so a mark,
// a nesting or a literal a row counts is one the property saw; the Raw rows read the Raw generator's stream the same way. A shape
// the stream stops drawing fails its row instead of passing unseen.
const SEED = 20261022;
const RUNS = 200;

describe('render/parse round trip', () => {
  it('render(parse(render(e))) is render(e) for generated trees', () => {
    fc.assert(
      fc.property(expr, (e) => {
        const text = e.render();
        expect(Expressions.parse(text).render()).toBe(text);
      }),
      { numRuns: RUNS, seed: SEED, verbose: true },
    );
  });

  it('the generator reaches every rendering rule, so the property above is not vacuous for any of them', () => {
    const seen = new Set<string>();
    for (const e of fc.sample(expr, { seed: SEED, numRuns: RUNS })) {
      const t = e.render();
      for (const mark of MARKS) if (holds(t, mark)) seen.add(mark);
    }
    expect([...seen].sort()).toEqual([...MARKS].sort());
  });

  it('the generator nests each comparison level in each, and a comparison over an AND, so the property covers them', () => {
    const seen = new Set<string>();
    for (const e of fc.sample(expr, { seed: SEED, numRuns: RUNS })) {
      for (const node of nodesOf(e)) {
        if (!(node instanceof BinaryOp) || !node.isComparison) continue;
        for (const child of [node.left, node.right]) {
          if (!(child instanceof BinaryOp)) continue;
          if (child.isComparison) seen.add(`${levelOf(node)} over ${levelOf(child)}`);
          if (child.op === B.AND) seen.add('comparison over AND');
        }
      }
    }
    expect([...seen].sort()).toEqual([...NESTINGS].sort());
  });

  it('the generator writes string literals that hold a backslash, one of them as the last character, so the property covers that escape', () => {
    // The marks above cannot show it, since the field names ends\ and a\}b already write \\. A literal writes a backslash
    // doubled, and one that ends in a backslash writes the pair right before its closing quote.
    const strings: string[] = [];
    for (const e of fc.sample(expr, { seed: SEED, numRuns: RUNS })) {
      for (const node of nodesOf(e)) {
        if (node instanceof Lit && node.litType === LitType.STRING)
          strings.push(String(node.value));
      }
    }
    expect({
      holdsOne: strings.some((s) => s.includes('\\')),
      endsInOne: strings.some((s) => s.endsWith('\\')),
    }).toEqual({ holdsOne: true, endsInOne: true });
  });

  it('the generator writes string literals that hold a slash and a star apart from the fixed strings, so the alphabet reaches both', () => {
    // The names and the two fixed strings contains() searches for hold both characters already, so the marks cannot show that a
    // literal drawn from the alphabet does; the fixed strings are left out here.
    const strings: string[] = [];
    for (const e of fc.sample(expr, { seed: SEED, numRuns: RUNS })) {
      for (const node of nodesOf(e)) {
        if (node instanceof Lit && node.litType === LitType.STRING) {
          const value = String(node.value);
          if (!SEARCHED.includes(value)) strings.push(value);
        }
      }
    }
    expect({
      holdsSlash: strings.some((s) => s.includes('/')),
      holdsStar: strings.some((s) => s.includes('*')),
    }).toEqual({ holdsSlash: true, holdsStar: true });
  });

  it('a tree with Raw leaves reads back as the tree with each Raw replaced by its own text parsed, which is the tree that text was written from', () => {
    fc.assert(
      fc.property(rawExpr, (t) => {
        // A Raw that is an operand is written in parentheses, and inside any parent a Raw whose text ends inside a line comment
        // is followed by a line feed; read on its own, the text has neither. The two readings agree, and both are the tree the
        // text was written from, so the comments around a text, and an opener inside a name or a literal next to them, change
        // nothing the parser reads.
        const readAlone = replaceRaw(t, (r) => Expressions.parse(r.text)).render();
        expect(Expressions.parse(t.render()).render()).toBe(readAlone);
        expect(readAlone).toBe(replaceRaw(t, sourceOf).render());
      }),
      { numRuns: RUNS, seed: SEED, verbose: true },
    );
  });

  it('the Raw generator writes every comment shape, a text that ends inside a line comment inside a parent, and an opener next to a comment, so the property above covers them', () => {
    // Every comment shape writes a comment, so a Raw text that holds one of the openers also holds a comment of its own.
    const seen = new Set<string>();
    let openerInRaw = false;
    for (const t of fc.sample(rawExpr, { seed: SEED, numRuns: RUNS })) {
      const text = t.render();
      for (const mark of RAW_MARKS) if (text.includes(mark)) seen.add(mark);
      if (nodesOf(t).some((n) => n instanceof Raw && OPENERS.some((o) => n.text.includes(o))))
        openerInRaw = true;
    }
    expect({ marks: [...seen].sort(), openerInRaw }).toEqual({
      marks: [...RAW_MARKS].sort(),
      openerInRaw: true,
    });
  });
});
