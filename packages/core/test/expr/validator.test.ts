// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType, RuleSeverity } from '../../src/types';
import {
  BinaryOp,
  BinaryOperator,
  DatePart,
  ExprRules,
  ExpressionValidator,
  Expressions,
  Field,
  Fn,
  Level,
  Lit,
  Period,
  Raw,
  SortDirection,
  SortKey,
  TypeInference,
  UnaryOp,
  UnaryOperator,
  UnknownCall,
} from '../../src/expr';
import type { Call, Expr, ExpressionContext } from '../../src/expr';
import { levelOf } from '../../src/expr/level';
import { catalogSeverity } from '../../src/expr/validator';
import { nestingVerdict } from '../../src/expr/type-inference';
import { CPU_CEILING_SECONDS, cpuTimed } from './cpu-time';

/**
 * The severity every validator id has, written out. The rows below compare the validator and the catalog against this map, so
 * a change to the rule table has to be matched by an edit here; comparing the table with itself would pass either way.
 */
const EXPECTED_SEVERITY: { [id: string]: RuleSeverity } = {
  'CFQ-EXPR-000': RuleSeverity.ERROR,
  'CFQ-EXPR-001': RuleSeverity.ERROR,
  'CFQ-EXPR-002': RuleSeverity.ERROR,
  'CFQ-EXPR-003': RuleSeverity.ERROR,
  'CFQ-EXPR-004': RuleSeverity.ERROR,
  'CFQ-EXPR-005': RuleSeverity.ERROR,
  'CFQ-EXPR-006': RuleSeverity.ERROR,
  'CFQ-EXPR-007': RuleSeverity.ERROR,
  'CFQ-EXPR-008': RuleSeverity.ERROR,
  'CFQ-EXPR-009': RuleSeverity.WARNING,
  'CFQ-EXPR-010': RuleSeverity.ERROR,
  'CFQ-EXPR-011': RuleSeverity.ERROR,
  'CFQ-EXPR-012': RuleSeverity.ERROR,
  'CFQ-EXPR-013': RuleSeverity.ERROR,
  'CFQ-EXPR-014': RuleSeverity.ERROR,
};

const schema = [
  { name: 'Order Date', qsType: QsType.DATETIME },
  { name: 'Brand', qsType: QsType.STRING },
  { name: 'Line', qsType: QsType.STRING },
  { name: 'Units', qsType: QsType.DECIMAL },
  { name: 'Region', qsType: QsType.STRING },
  { name: "Brand's Line", qsType: QsType.STRING },
];
const ctx = (over: Partial<ExpressionContext> = {}): ExpressionContext => ({
  schema,
  parameters: [{ name: 'Year', qsType: QsType.INTEGER }],
  aggregationAllowed: true,
  ...over,
});
const v = new ExpressionValidator();
const ids = (text: string, c = ctx()) =>
  v.validate(Expressions.parse(text), c).map((f) => f.ruleId);
const messages = (text: string, c = ctx()) =>
  v.validate(Expressions.parse(text), c).map((f) => f.message);

describe('ExprRules.IDS: the fifteen expression rule ids', () => {
  it('lists the ids in order and nothing else, frozen, on a class with no members of its own', () => {
    expect(ExprRules.IDS).toEqual(
      Array.from({ length: 15 }, (_, i) => `CFQ-EXPR-${String(i).padStart(3, '0')}`),
    );
    expect(Object.isFrozen(ExprRules.IDS)).toBe(true);
    expect(Object.getOwnPropertyNames(ExprRules.prototype)).toEqual(['constructor']);
  });

  it('cannot be instantiated: the type check refuses the constructor call', () => {
    const neverCalled = (): ExprRules =>
      // @ts-expect-error the constructor is private
      new ExprRules();
    expect(typeof neverCalled).toBe('function');
  });
});

describe('ExpressionValidator rules: must-flag and must-not-flag texts', () => {
  // [id, text that must carry the id, text that must not, context]
  const texts: [string, string, string, ExpressionContext?][] = [
    ['CFQ-EXPR-001', 'sum({Lost})', 'sum({Units})'],
    ['CFQ-EXPR-001', "concat('{', {Lost Brand})", "concat({Brand}, '{not a column}')"],
    ['CFQ-EXPR-002', 'parseInt(${Missing})', 'parseInt(${Year})'],
    ['CFQ-EXPR-003', 'sum({Units})', '{Units} * 2', ctx({ aggregationAllowed: false })],
    [
      'CFQ-EXPR-003',
      'avgOver({Units}, [{Brand}], PRE_AGG)',
      "ifelse(isNull({Brand}), 'sum (net)', {Brand})",
      ctx({ aggregationAllowed: false }),
    ],
    ['CFQ-EXPR-004', 'sum(sum({Units}))', 'sum({Units}) / count({Brand})'],
    ['CFQ-EXPR-004', 'max(sumIf({Units}, {Units} > 0))', 'max(sum({Units}, [{Region}]))'],
    ['CFQ-EXPR-004', 'sum(sumIf({Units}, {Units} > 0))', 'sumIf({Units}, {Units} > 0)'],
    ['CFQ-EXPR-004', 'sumIf(sum({Units}), {Units} > 0)', 'sumIf({Units}, {Units} > 0)'],
    // an allowed partitioned aggregate beside a forbidden plain aggregate sibling
    [
      'CFQ-EXPR-004',
      'max(sum({Units}, [{Region}]) + sum({Units}))',
      'max(sum({Units}, [{Region}]) + {Units})',
    ],
    [
      'CFQ-EXPR-005',
      'sumOver(sumOver(sum({Units}), [{Brand}]), [{Region}])',
      'sumOver(sum({Units}), [{Brand}])',
    ],
    [
      'CFQ-EXPR-005',
      'sum(avgOver({Units}, [{Brand}], PRE_AGG), [{Region}])',
      'sumOver(sum({Units}), [{Region}], POST_AGG_FILTER)',
    ],
    [
      'CFQ-EXPR-005',
      'sum(sumOver({Units}, [{Brand}], PRE_AGG))',
      'sumOver(sum({Units}), [{Region}])',
    ],
    [
      'CFQ-EXPR-005',
      'sum(sumOver(sum({Units}), [{Brand}]), [{Region}])',
      'max(sum({Units}, [{Region}]))',
    ],
    [
      'CFQ-EXPR-005',
      'sum(lag(sum({Units}), [{Order Date} ASC], 1), [{Region}])',
      'lag(sum({Units}, [{Region}]), [{Order Date} ASC], 1)',
    ],
    [
      'CFQ-EXPR-005',
      'sumOver(sum({Units}), [{Region}], PRE_AGG)',
      'sumOver(sum({Units}), [{Region}])',
    ],
    [
      'CFQ-EXPR-005',
      'sumOver(sum({Units}, [{Brand}]), [{Region}], PRE_AGG)',
      'sumOver(sum({Units}), [{Region}])',
    ],
    [
      'CFQ-EXPR-005',
      'sumOver(lag(sum({Units}), [{Order Date} ASC], 1), [{Region}])',
      'runningSum(sum({Units}), [{Order Date} ASC])',
    ],
    ['CFQ-EXPR-010', 'isNotNull({Brand}, {Line})', 'isNotNull({Brand})'],
    ['CFQ-EXPR-010', 'floor({Units}, 2)', 'round({Units}, 2)'],
    [
      'CFQ-EXPR-010',
      "ifelse({Units} > 0, 'a', {Units} < 0, 'b')",
      "ifelse({Units} > 0, 'a', {Units} < 0, 'b', 'c')",
    ],
    ['CFQ-EXPR-010', 'dateDiff({Order Date})', "dateDiff({Order Date}, {Order Date}, 'MM')"],
    [
      'CFQ-EXPR-010',
      'distinctCountOver({Brand}, [{Region}])',
      'distinctCountOver({Brand}, [{Region}], PRE_AGG)',
    ],
    ['CFQ-EXPR-010', 'frobnicate({Brand})', 'isNotNull({Brand})'],
    [
      'CFQ-EXPR-010',
      "ifelse(isNull({Brand}), 'Gross (net)', frobnicate({Brand}))",
      "ifelse(isNull({Brand}), 'Gross (net)', {Brand})",
    ],
    [
      'CFQ-EXPR-007',
      'sumOver({Units}, [{Region}], POST_AGG_FILTER)',
      'sumOver(sum({Units}), [{Region}], PRE_AGG)',
    ],
    ['CFQ-EXPR-007', 'sumOver({Units}, [{Region}])', 'sumOver(sum({Units}), [{Region}])'],
    [
      'CFQ-EXPR-007',
      'runningSum({Units}, [{Order Date} ASC])',
      'runningSum(sum({Units}), [{Order Date} ASC])',
    ],
    ['CFQ-EXPR-007', 'rank([{Units}], [{Region}])', 'rank([sum({Units}) DESC], [{Region}])'],
    ['CFQ-EXPR-007', 'sumIf({Units}, {Brand})', "sumIf({Units}, {Brand} = 'x')"],
    ['CFQ-EXPR-007', 'in({Brand}, {Line})', "in({Brand}, ['a', 'b'])"],
    [
      'CFQ-EXPR-007',
      'sumOver(sum({Units}), [sum({Units})])',
      "sumOver(sum({Units}), [{Region}, truncDate('MM', {Order Date})])",
    ],
    [
      'CFQ-EXPR-007',
      'firstValue(1, [{Order Date} ASC])',
      'firstValue(sum({Units}), [{Order Date} ASC])',
    ],
    [
      'CFQ-EXPR-007',
      'firstValue(1 + 2, [{Order Date} ASC])',
      'firstValue({Units}, [{Order Date} ASC])',
    ],
    [
      'CFQ-EXPR-007',
      'firstValue([{Brand}], [{Order Date} ASC])',
      'firstValue(abs({Units}), [{Order Date} ASC])',
    ],
    [
      'CFQ-EXPR-008',
      'distinctCountOver({Brand}, [{Region}], POST_AGG_FILTER)',
      'distinctCountOver({Brand}, [{Region}], PRE_AGG)',
    ],
    [
      'CFQ-EXPR-008',
      'distinctCountOver({Brand}, [{Region}], POST_AGG_FILTER)',
      'sumOver(sum({Units}), [{Region}], POST_AGG_FILTER)',
    ],
    ['CFQ-EXPR-011', "extract('FORTNIGHT', {Order Date})", "extract('MM', {Order Date})"],
    // WD is an extract-only part: the catalog lists the parts each function accepts
    ['CFQ-EXPR-011', "truncDate('WD', {Order Date})", "extract('WD', {Order Date})"],
    [
      'CFQ-EXPR-011',
      'periodToDateSum({Units}, {Order Date}, FORTNIGHT)',
      'periodToDateSum({Units}, {Order Date}, WEEK)',
    ],
    [
      'CFQ-EXPR-011',
      "contains({Brand}, 'x', SOMETIMES)",
      "contains({Brand}, 'x', CASE_INSENSITIVE)",
    ],
    ['CFQ-EXPR-012', 'percentile({Units}, 150)', 'percentile({Units}, 50)'],
    [
      'CFQ-EXPR-012',
      'percentileOver(sum({Units}), -1, [{Region}])',
      'percentileContOver(sum({Units}), 90, [{Region}])',
    ],
    [
      'CFQ-EXPR-013',
      "split({Brand}, ',', 1)",
      "split({Brand}, ',', 1)",
      ctx({ analysisContext: true }),
    ],
    [
      'CFQ-EXPR-013',
      "parseJson({Brand}, '$.a')",
      "parseJson({Brand}, '$.a')",
      ctx({ analysisContext: true }),
    ],
    ['CFQ-EXPR-014', '{Brand} + 1', '{Units} + 1'],
    ['CFQ-EXPR-014', "addDateTime(1, 'DD', {Brand})", "addDateTime(1, 'DD', {Order Date})"],
  ];

  // Objects, not the tuples: a tuple with no context is shorter than the callback, and jest would pass its done callback there.
  const cases = texts.map(([id, flagged, clean, c]) => ({ id, flagged, clean, c }));
  it.each(cases)('$id flags $flagged', ({ id, flagged, c }) => {
    expect(ids(flagged, c ?? ctx())).toContain(id);
  });
  it.each(cases)('$id does not flag $flagged (clean: $clean)', ({ id, clean, c }) => {
    // The clean text of the data-preparation-only rule is the same call outside an analysis context.
    const context = id === 'CFQ-EXPR-013' ? ctx({ analysisContext: false }) : (c ?? ctx());
    expect(ids(clean, context)).not.toContain(id);
  });
  it.each(cases)(
    '$id is reported at the severity written out for it ($flagged)',
    ({ id, flagged, c }) => {
      const all = v.validate(Expressions.parse(flagged), c ?? ctx());
      const found = all.filter((f) => f.ruleId === id);
      expect(found.length).toBeGreaterThan(0);
      for (const f of found) expect(f.severity).toBe(EXPECTED_SEVERITY[id]);
    },
  );
});

describe('the rule table: ExprRules.IDS, catalogSeverity and the findings the validator makes', () => {
  it('rates every id in ExprRules.IDS as the written-out map does, and CFQ-EXPR-009 is the one WARNING', () => {
    const rated = ExprRules.IDS.map((id) => [id, catalogSeverity(id)] as const);
    expect(rated).toHaveLength(15);
    expect(Object.fromEntries(rated)).toEqual(EXPECTED_SEVERITY);
    expect(rated.filter(([, severity]) => severity === RuleSeverity.WARNING)).toEqual([
      ['CFQ-EXPR-009', RuleSeverity.WARNING],
    ]);
    expect(rated.filter(([, severity]) => severity === RuleSeverity.ERROR)).toHaveLength(14);
  });
  it('rates an id the validator does not make as an ERROR: fail closed', () => {
    expect(catalogSeverity('CFQ-EXPR-015')).toBe(RuleSeverity.ERROR);
    expect(catalogSeverity('constructor')).toBe(RuleSeverity.ERROR);
  });
  it('makes the unverified-Raw finding at the WARNING the table gives it, and the fail-closed unknown call at ERROR', () => {
    const raw = v.validate(new Raw('sum({Units})'), ctx());
    expect(raw.map((f) => [f.ruleId, f.severity])).toEqual([
      ['CFQ-EXPR-009', RuleSeverity.WARNING],
    ]);
    const unknown = v.validate(Expressions.parse('frobnicate({Brand})'), ctx());
    expect(unknown.map((f) => [f.ruleId, f.severity])).toEqual([
      ['CFQ-EXPR-010', RuleSeverity.ERROR],
    ]);
    expect(catalogSeverity('CFQ-EXPR-010')).toBe(RuleSeverity.ERROR);
  });
});

describe('ExpressionValidator messages', () => {
  // What a finding on an unknown column or parameter adds when the name holds an opening brace.
  const BRACE_NOTE = " (the name holds '{'; a '}' may be missing before it)";

  it.each<[string, string[]]>([
    ['frobnicate({Brand})', ["Function 'frobnicate' is not supported"]],
    ['{Units} > 0 AND frobnicate({Brand})', ["Function 'frobnicate' is not supported"]],
    [
      'isNotNull ({Brand}, {Line})',
      ["Function 'isNotNull' expects exactly 1 argument(s) but got 2"],
    ],
    [
      'isNotNull({Brand}, {Line}) OR isNotNull({Brand})',
      ["Function 'isNotNull' expects exactly 1 argument(s) but got 2"],
    ],
    [
      'isNotNull({Brand}, {Line}) OR isNotNull({Line}, {Brand})',
      [
        "Function 'isNotNull' expects exactly 1 argument(s) but got 2",
        "Function 'isNotNull' expects exactly 1 argument(s) but got 2",
      ],
    ],
    [
      "isNotNull({Buyer's (Region)})",
      ["Column 'Buyer's (Region)' not found in any dataset schema or calculated fields"],
    ],
    // QuickSight's expression grammar reads a braced name to the first closing brace, an opening brace included (that a
    // backslash escapes a closing brace is this library's reading, not confirmed against the service): each of the next three
    // texts holds a reference whose name holds an opening brace, so its finding carries the note that a closing brace may be
    // missing.
    [
      'concat({Brand}, ${a + ${Region})',
      ["Parameter '${a + ${Region}' not declared in dashboard" + BRACE_NOTE],
    ],
    [
      "concat({a + {Lost}, 'x')",
      ["Column 'a + {Lost' not found in any dataset schema or calculated fields" + BRACE_NOTE],
    ],
    [
      'concat({Brand}}, {{Line})',
      [
        'Unbalanced braces',
        "Column '{Line' not found in any dataset schema or calculated fields" + BRACE_NOTE,
      ],
    ],
    [
      'isNotNull({Brand AND (Line)})',
      ["Column 'Brand AND (Line)' not found in any dataset schema or calculated fields"],
    ],
    ['sum(sum({Units}))', ['Nested aggregation detected: sum']],
  ])('%s', (text, expected) => {
    // Each text is validated as a Raw, as a validator that takes text would. A Raw that parses carries the unverified-text
    // warning first, which is not one of these messages, so the comparison filters it out; a Raw that does not parse reports
    // the syntax finding plus the references the tokenizer still reads.
    const findings = v.validate(new Raw(text), ctx()).filter((f) => f.ruleId !== 'CFQ-EXPR-009');
    expect(findings.map((f) => f.message)).toEqual(expected);
  });

  it('reads the references the tokenizer reads even when the text does not parse', () => {
    // The last closing brace is stray, so the text does not parse; the readers still read each reference as the tokenizer
    // does: a brace in a literal is text, and ${b + ${P} and {a + {Units} are one reference each.
    const text = "concat('{', {Brand's Line}, '{x}', ${b + ${P}, {a + {Units}})";
    const findings = v.validate(
      new Raw(text),
      ctx({ parameters: [{ name: 'P', qsType: QsType.STRING }] }),
    );
    expect(findings.map((f) => [f.ruleId, f.message])).toEqual([
      ['CFQ-EXPR-000', 'Unbalanced braces'],
      [
        'CFQ-EXPR-001',
        "Column 'a + {Units' not found in any dataset schema or calculated fields" + BRACE_NOTE,
      ],
      ['CFQ-EXPR-002', "Parameter '${b + ${P}' not declared in dashboard" + BRACE_NOTE],
    ]);
  });

  it("reads {Sales + {Cost} as one unknown column named 'Sales + {Cost', though the schema holds Sales and Cost", () => {
    // A closing brace left out after Sales joins the two references into one name, and the finding notes that a closing brace
    // may be missing. With the brace in place the same schema answers both references.
    const salesAndCost = ctx({
      schema: [
        { name: 'Sales', qsType: QsType.DECIMAL },
        { name: 'Cost', qsType: QsType.DECIMAL },
      ],
    });
    const merged =
      "Column 'Sales + {Cost' not found in any dataset schema or calculated fields" + BRACE_NOTE;
    const found = v.validate(Expressions.parse('{Sales + {Cost}'), salesAndCost);
    expect(found.map((f) => [f.ruleId, f.path, f.message])).toEqual([
      ['CFQ-EXPR-001', '$', merged],
    ]);
    // A Raw of the same text parses to the same one column; the unverified-text warning is left out, as in the rows above.
    const fromRaw = v
      .validate(new Raw('{Sales + {Cost}'), salesAndCost)
      .filter((f) => f.ruleId !== 'CFQ-EXPR-009');
    expect(fromRaw.map((f) => [f.ruleId, f.message])).toEqual([['CFQ-EXPR-001', merged]]);
    expect(v.validate(Expressions.parse('{Sales} + {Cost}'), salesAndCost)).toEqual([]);
  });

  it('reports nothing for a known column whose name holds an opening brace, and no note for a name with only a closing brace', () => {
    // The schema holds a column named a{b, so {a{b} is answered. In {Net\}} the backslash escapes the closing brace (this
    // library's reading, not confirmed against the service), so the name Net} holds no opening brace and its finding carries
    // no note.
    const braced = ctx({ schema: [{ name: 'a{b', qsType: QsType.STRING }] });
    expect(v.validate(Expressions.parse('{a{b}'), braced)).toEqual([]);
    expect(messages('{Net\\}}')).toEqual([
      "Column 'Net}' not found in any dataset schema or calculated fields",
    ]);
  });

  it('notes an opening brace in the name of an undeclared parameter after the aws: note', () => {
    // ${aws:user + ${Year} is the one parameter aws:user + ${Year}, so its finding carries both notes, the aws: note first.
    const found = v.validate(Expressions.parse('${aws:user + ${Year}'), ctx());
    expect(found.map((f) => [f.ruleId, f.path, f.message])).toEqual([
      [
        'CFQ-EXPR-002',
        '$',
        "Parameter '${aws:user + ${Year}' not declared in dashboard (an aws: name; no parameter declaration can hold it)" +
          BRACE_NOTE,
      ],
    ]);
  });

  it('reads the references of a Raw that does not parse with its comments blanked', () => {
    const findings = v.validate(new Raw('concat({Units}}) /* {Lost} */'), ctx());
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-000']);
  });

  it('reads no reference inside a line comment of a Raw, whether or not the Raw parses', () => {
    // In QuickSight's expression grammar // starts a comment that runs to the end of its line.
    expect(v.validate(new Raw('{Units} + 1 // {Lost}'), ctx()).map((f) => f.ruleId)).toEqual([
      'CFQ-EXPR-009',
    ]);
    // The comment leaves the sum without its right operand; the reference outside the comment is still read.
    expect(
      v.validate(new Raw('{Gone} + // {Lost}'), ctx()).map((f) => [f.ruleId, f.message]),
    ).toEqual([
      ['CFQ-EXPR-000', 'Unexpected end of expression at position 18'],
      ['CFQ-EXPR-001', "Column 'Gone' not found in any dataset schema or calculated fields"],
    ]);
  });

  it('reads no reference after the opener of a block comment that is never closed', () => {
    // The parser reads the text after the opener as part of the comment and refuses the Raw with that one finding; the
    // reference before the opener is still read.
    expect(
      v.validate(new Raw('{Gone} + /* {Lost} ${Missing}'), ctx()).map((f) => [f.ruleId, f.message]),
    ).toEqual([
      [
        'CFQ-EXPR-000',
        'Unterminated comment: a /* has no closing */; close the comment, or remove the /*',
      ],
      ['CFQ-EXPR-001', "Column 'Gone' not found in any dataset schema or calculated fields"],
    ]);
  });

  it('reports a Raw that parses as unverified (warning) and still validates its tree', () => {
    const findings = v.validate(new Raw('sum({Units}) / count({Lost})'), ctx());
    expect(findings.map((f) => [f.ruleId, f.severity])).toEqual([
      ['CFQ-EXPR-009', RuleSeverity.WARNING],
      ['CFQ-EXPR-001', RuleSeverity.ERROR],
    ]);
  });

  it('reports a Raw that does not parse as a syntax error and not as unverified text', () => {
    expect(v.validate(new Raw('{a + '), ctx()).map((f) => f.ruleId)).toEqual(['CFQ-EXPR-000']);
  });

  it('validates a Raw below the top of the tree at its own path', () => {
    const findings = v.validate(Fn.sum(new Raw('{Lost}')), ctx());
    expect(findings.map((f) => [f.ruleId, f.severity, f.path])).toEqual([
      ['CFQ-EXPR-009', RuleSeverity.WARNING, '$.args[0]'],
      ['CFQ-EXPR-001', RuleSeverity.ERROR, '$.args[0]'],
    ]);
  });

  it('validates a Raw two levels down at its own path', () => {
    const findings = v.validate(Fn.abs(Fn.sum(new Raw('{Lost}'))), ctx());
    expect(findings.map((f) => [f.ruleId, f.severity, f.path])).toEqual([
      ['CFQ-EXPR-009', RuleSeverity.WARNING, '$.args[0].args[0]'],
      ['CFQ-EXPR-001', RuleSeverity.ERROR, '$.args[0].args[0]'],
    ]);
  });

  it('finds an aggregate inside a Raw below the top when aggregation is not allowed', () => {
    const tree = Fn.abs(new Raw('sum({Units})'));
    const findings = v.validate(tree, ctx({ aggregationAllowed: false }));
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-009', 'CFQ-EXPR-003']);
  });

  it('reads the nesting of a built call around a Raw the way it reads the same text', () => {
    const idsOf = (tree: Expr) =>
      v
        .validate(tree, ctx())
        .map((f) => f.ruleId)
        .filter((id) => id !== 'CFQ-EXPR-009');
    expect(ids('sum(max({Units}))')).toEqual(['CFQ-EXPR-004']);
    expect(idsOf(Fn.sum(new Raw('max({Units})')))).toEqual(['CFQ-EXPR-004']);
    expect(ids('sumOver(sumOver(sum({Units}), [{Region}]), [{Region}])')).toEqual(['CFQ-EXPR-005']);
    expect(
      idsOf(Fn.sumOver(new Raw('sumOver(sum({Units}), [{Region}])'), [new Field('Region')])),
    ).toEqual(['CFQ-EXPR-005']);
    // the entry the type pass shares reads the same verdicts without expanding the tree first
    expect(nestingVerdict(Fn.sum(new Raw('max({Units})')))?.rule).toBe('CFQ-EXPR-004');
    expect(
      nestingVerdict(
        Fn.sumOver(new Raw('sumOver(sum({Units}), [{Region}])'), [new Field('Region')]),
      )?.rule,
    ).toBe('CFQ-EXPR-005');
  });

  it('reports a condition whose Raw does not parse once, as a syntax error, without throwing', () => {
    const tree = Fn.sumIf(new Field('Units'), new Raw('{a + '));
    expect(v.validate(tree, ctx()).map((f) => f.ruleId)).toEqual(['CFQ-EXPR-000']);
  });

  it('a Field that names a sibling calculated field is not unknown, and types as that sibling', () => {
    const siblings = { Margin: Expressions.parse('sum({Units}) / count({Brand})') };
    expect(ids('{Margin} * 2', ctx({ calculatedFields: siblings }))).toEqual([]);
    // the sibling types as DECIMAL where a DATETIME is needed
    expect(ids("addDateTime(1, 'DD', {Margin})", ctx({ calculatedFields: siblings }))).toEqual([
      'CFQ-EXPR-014',
    ]);
    expect(ids('{Margin} * 2')).toEqual(['CFQ-EXPR-001']);
  });

  it('reads a sibling calculated field by its own key only', () => {
    expect(ids('{toString} * 2', ctx({ calculatedFields: {} }))).toEqual(['CFQ-EXPR-001']);
  });

  it('carries the node path', () => {
    const [f] = v.validate(Fn.sum(new Field('Lost')), ctx());
    expect(f.path).toBe('$.args[0]');
    const [g] = v.validate(
      Fn.sumOver(Fn.sum(new Field('Units')), [new Field('Region')], Level.PRE_AGG),
      ctx(),
    );
    // the pre-level window over an aggregate is the nesting matrix's finding, reported at the OUTER call's node
    expect(g.ruleId).toBe('CFQ-EXPR-005');
    expect(g.path).toBe('$');
    expect(g.message).toBe('Nested table calculation: sumOver(sum(...))');
    const [h] = v.validate(
      Fn.sumOver(new Field('Units'), [new Field('Region')], Level.POST_AGG_FILTER),
      ctx(),
    );
    expect(h.ruleId).toBe('CFQ-EXPR-007');
    expect(h.path).toBe('$.args[0]');
    expect(h.message).toBe(
      "Function 'sumOver' argument measure must be an aggregate (for example sum({field}))",
    );
  });

  it('names the side of a binary operator and the type pass failure by path', () => {
    expect(v.validate(Expressions.parse('{Lost} + 1'), ctx())[0].path).toBe('$.left');
    expect(v.validate(Expressions.parse('1 + {Lost}'), ctx())[0].path).toBe('$.right');
    const [typeFailure] = v.validate(Expressions.parse("addDateTime(1, 'DD', {Brand})"), ctx());
    expect(typeFailure.ruleId).toBe('CFQ-EXPR-014');
    expect(typeFailure.path).toBe('$.args[2]');
  });

  it('skips the type pass when an earlier rule reported an error', () => {
    // {Brand} + {Lost} would also fail the type pass; the unknown column says what is wrong
    expect(ids('{Lost} + {Brand}')).toEqual(['CFQ-EXPR-001']);
  });

  it('returns a new array on every call', () => {
    const tree = Expressions.parse('{Lost}');
    const first = v.validate(tree, ctx());
    const second = v.validate(tree, ctx());
    expect(first).not.toBe(second);
    first.pop();
    expect(second).toHaveLength(1);
  });

  it('reports a 003 once, for the whole tree, at the top', () => {
    expect(ids('sum({Units}) + sum({Units})', ctx({ aggregationAllowed: false }))).toEqual([
      'CFQ-EXPR-003',
    ]);
  });

  it('accepts the percentile bounds themselves', () => {
    expect(ids('percentile({Units}, 0)')).toEqual([]);
    expect(ids('percentile({Units}, 100)')).toEqual([]);
  });

  it('never reads a parameter in a date-part position as a member', () => {
    expect(ids('extract(${Year}, {Order Date})')).not.toContain('CFQ-EXPR-011');
  });

  it('refuses a pre-level window over an aggregate, and a window over a partitioned aggregate at any level, with CFQ-EXPR-005 alone', () => {
    for (const text of [
      'sumOver(sum({Units}), [{Region}], PRE_AGG)',
      'sumOver(sum({Units}), [{Region}], PRE_FILTER)',
      'sumOver(sum({Units}, [{Brand}]), [{Region}], PRE_AGG)',
      'sumOver(sum({Units}, [{Brand}]), [{Region}], PRE_FILTER)',
      'sumOver(sum({Units}, [{Brand}]), [{Region}])',
      // the level words read in lower case as in upper case
      'sumOver(sum({Units}), [{Region}], pre_agg)',
      'sumOver(sum({Units}), [{Region}], pre_filter)',
    ]) {
      expect(ids(text)).toEqual(['CFQ-EXPR-005']);
    }
    // the default-level text over a plain aggregate stays clean, and so does a non-aggregate measure at a pre level
    expect(ids('sumOver(sum({Units}), [{Region}])')).toEqual([]);
    expect(ids('sumOver({Units}, [{Region}], PRE_AGG)')).toEqual([]);
  });

  it('judges the inner call over every first-level non-scalar descendant', () => {
    expect(ids('sum(abs(max({Units})))')).toEqual(['CFQ-EXPR-004']);
    expect(ids('sumOver(abs(sum({Units})), [{Region}])')).toEqual([]);
    // sum(max(...)) is 004 at the first non-scalar level; max(sumOver(...)) is 005 when max is the outer call
    expect(ids('sum(max(sumOver(sum({Units}), [{Region}])))')).toEqual([
      'CFQ-EXPR-004',
      'CFQ-EXPR-005',
    ]);
  });

  it('reports an arity error as CFQ-EXPR-010 with the Call constructor message, the only owner of arity errors', () => {
    expect(ids('floor({Units}, 2)')).toEqual(['CFQ-EXPR-010']);
    expect(messages('floor({Units}, 2)')[0]).toBe(
      "Function 'floor' expects exactly 1 argument(s) but got 2",
    );
    expect(ids("ifelse({Units} > 0, 'a', {Units} < 0, 'b')")).toEqual(['CFQ-EXPR-010']);
    expect(ids('floor({Units}, 2)')).not.toContain('CFQ-EXPR-006');
    expect(messages('frobnicate({Units})')[0]).toBe("Function 'frobnicate' is not supported");
    // the third constructor argument is how the parser, another module, carries the arity message
    const arity = new UnknownCall(
      'floor',
      [new Field('Units'), Lit.numValue(2)],
      "Function 'floor' expects 1 argument(s) but got 2",
    );
    expect(v.validate(arity, ctx()).map((f) => [f.ruleId, f.message])).toEqual([
      ['CFQ-EXPR-010', "Function 'floor' expects 1 argument(s) but got 2"],
    ]);
    expect(
      v.validate(new UnknownCall('floor', [new Field('Units')]), ctx()).map((f) => f.message),
    ).toEqual(["Function 'floor' is not supported"]);
  });

  it('returns [] for shapes that are valid', () => {
    for (const text of [
      "ifelse(({Order Date} >= truncDate('MM', now()) AND (isNotNull({Brand}) OR isNotNull({Line}))), 1, 0)",
      "ifelse(isNull({Brand}), 'Gross (net)', {Brand})",
      "formatDate({Order Date}, 'dd, MMM yyyy')",
      'dateDiff({Order Date}, {Order Date})',
      'formatDate({Order Date})',
      "ifelse(in({Brand}, ['x', 'y']), 1, 0)",
      "ifelse(( (NOT ({Brand} = 'WA' OR {Brand} = 'OR')) AND {Units} > 10), 'Special Promotion XYZ', 'n/a')",
      'lag(sum({Units}), [{Order Date} ASC], 1, [{Region}])',
      'avgOver(sum({Units}), [{Region}])',
      "periodToDateSum({Units}, {Order Date}, WEEK, parseDate('06-30-2021', 'MM-dd-yyyy'))",
    ]) {
      expect(messages(text)).toEqual([]);
    }
  });
});

describe('ExpressionValidator: the level slot', () => {
  const MEMBERS = 'PRE_FILTER, PRE_AGG, POST_AGG_FILTER';

  it.each([
    ['a bare word that is not a level', 'sumOver(sum({Units}), [{Region}], FOO)'],
    ['a string literal', "sumOver(sum({Units}), [{Region}], 'PRE_AGG')"],
    ['a number', 'sumOver(sum({Units}), [{Region}], 12)'],
  ])('refuses %s with one CFQ-EXPR-011 naming the slot', (_what, text) => {
    const findings = v.validate(Expressions.parse(text), ctx());
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-011']);
    expect(findings[0].path).toBe('$.args[2]');
    expect(findings[0].message).toContain('argument level');
  });

  it('lists the three level words in the text for a word and a number', () => {
    expect(messages('sumOver(sum({Units}), [{Region}], FOO)')[0]).toContain(MEMBERS);
    expect(messages('sumOver(sum({Units}), [{Region}], 12)')[0]).toContain(MEMBERS);
  });

  it('reads a bad level on a window function that accepts a subset as CFQ-EXPR-011 and not as the default-level text', () => {
    const findings = v.validate(
      Expressions.parse('distinctCountOver({Brand}, [{Region}], FOO)'),
      ctx(),
    );
    // the measure argument is a field here, so the measure rule speaks too; the level is the literal-slot rule's alone
    expect(findings.map((f) => f.ruleId)).not.toContain('CFQ-EXPR-008');
    const level = findings.filter((f) => f.ruleId === 'CFQ-EXPR-011');
    expect(level).toHaveLength(1);
    expect(level[0].message).not.toContain('(default)');
    expect(level[0].message).toContain(MEMBERS);
  });

  it('still names the level written when a function does not accept a level word', () => {
    const findings = v.validate(
      Expressions.parse('distinctCountOver({Brand}, [{Region}], POST_AGG_FILTER)'),
      ctx(),
    );
    const refusals = findings.filter((f) => f.ruleId === 'CFQ-EXPR-008');
    expect(refusals).toHaveLength(1);
    expect(refusals[0].message).toContain('level POST_AGG_FILTER');
    expect(findings.map((f) => f.ruleId)).not.toContain('CFQ-EXPR-011');
  });

  it('accepts each of the three level words where the function takes them', () => {
    expect(ids('sumOver(sum({Units}), [{Region}], POST_AGG_FILTER)')).toEqual([]);
    expect(ids('sumOver({Units}, [{Region}], PRE_AGG)')).toEqual([]);
    expect(ids('sumOver({Units}, [{Region}], PRE_FILTER)')).toEqual([]);
    const built = Fn.sumOver(
      Fn.sum(new Field('Units')),
      [new Field('Region')],
      Level.POST_AGG_FILTER,
    );
    expect(v.validate(built, ctx())).toEqual([]);
  });
});

describe('ExpressionValidator: the spelling a slot takes', () => {
  it('refuses a bare date part where the page writes it quoted', () => {
    const findings = v.validate(Expressions.parse('extract(MM, {Order Date})'), ctx());
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-011']);
    expect(findings[0].message).toContain("the date part is written quoted, 'MM'");
  });

  it('takes a period written bare in lower case, which reads as the keyword in upper case', () => {
    expect(ids('periodToDateSum({Units}, {Order Date}, month)')).toEqual([]);
    expect(Expressions.parse('periodToDateSum({Units}, {Order Date}, month)').render()).toBe(
      'periodToDateSum({Units}, {Order Date}, MONTH)',
    );
  });

  it('refuses a quoted period where the page writes it bare', () => {
    const findings = v.validate(
      Expressions.parse("periodToDateSum({Units}, {Order Date}, 'MONTH')"),
      ctx(),
    );
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-011']);
    expect(findings[0].message).toContain('written bare, MONTH');
  });

  it('refuses a quoted comparison mode where the page writes it bare', () => {
    const findings = v.validate(
      Expressions.parse("contains({Brand}, 'x', 'CASE_INSENSITIVE')"),
      ctx(),
    );
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-011']);
    expect(findings[0].message).toContain('written bare, CASE_INSENSITIVE');
  });

  it('checks the spelling before the member list', () => {
    // a bare word that is not a date part is still told how a date part is written
    expect(messages('extract(FOO, {Order Date})')[0]).toContain('written quoted');
    // a quoted word that is not a period is still told how a period is written
    expect(messages("periodToDateSum({Units}, {Order Date}, 'FORTNIGHT')")[0]).toContain(
      'written bare',
    );
  });

  it('leaves the spellings the builders write clean', () => {
    expect(v.validate(Fn.extract(DatePart.MM, new Field('Order Date')), ctx())).toEqual([]);
    expect(v.validate(Fn.extract(DatePart.WD, new Field('Order Date')), ctx())).toEqual([]);
    expect(
      v.validate(
        Fn.periodToDateSum(new Field('Units'), new Field('Order Date'), Period.MONTH),
        ctx(),
      ),
    ).toEqual([]);
    expect(ids("extract('MM', {Order Date})")).toEqual([]);
    expect(ids('periodToDateSum({Units}, {Order Date}, MONTH)')).toEqual([]);
    expect(ids("contains({Brand}, 'x', CASE_SENSITIVE)")).toEqual([]);
  });

  it('still refuses a number in a period slot with the member list', () => {
    const findings = v.validate(
      Expressions.parse('periodToDateSum({Units}, {Order Date}, 7)'),
      ctx(),
    );
    expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-011']);
    expect(findings[0].message).toContain('YEAR, QUARTER, MONTH');
  });
});

describe('ExpressionValidator: the date parts each function lists', () => {
  it.each([
    ['addDateTime', "addDateTime(1, 'WD', {Order Date})", "addDateTime(1, 'DD', {Order Date})"],
    [
      'dateDiff',
      "dateDiff({Order Date}, {Order Date}, 'WD')",
      "dateDiff({Order Date}, {Order Date}, 'DD')",
    ],
    ['truncDate', "truncDate('WD', {Order Date})", "truncDate('DD', {Order Date})"],
  ])('%s refuses WD and accepts DD', (_name, refused, accepted) => {
    expect(ids(refused)).toEqual(['CFQ-EXPR-011']);
    expect(ids(accepted)).toEqual([]);
  });
});

describe('ExpressionValidator: a Raw under a list, a sort key and a negation', () => {
  const pairs = (tree: Expr) =>
    v.validate(tree, ctx()).map((f) => [f.ruleId, f.path] as [string, string]);

  it('reads the references of a Raw inside a partition list', () => {
    const tree = Fn.sumOver(Fn.sum(new Field('Units')), [new Raw('{Lost}')]);
    expect(pairs(tree)).toEqual([
      ['CFQ-EXPR-009', '$.args[1].items[0]'],
      ['CFQ-EXPR-001', '$.args[1].items[0]'],
    ]);
  });

  it('reads the references of a Raw inside a negation', () => {
    const tree = new UnaryOp(UnaryOperator.NEG, new Raw('{Lost}'));
    expect(pairs(tree)).toEqual([
      ['CFQ-EXPR-009', '$.x'],
      ['CFQ-EXPR-001', '$.x'],
    ]);
  });

  it('reads the references of a Raw inside a sort key', () => {
    const tree = Fn.rank([new SortKey(new Raw('{Lost}'), SortDirection.DESC)]);
    expect(pairs(tree)).toEqual([
      ['CFQ-EXPR-009', '$.args[0].items[0].expr'],
      ['CFQ-EXPR-001', '$.args[0].items[0].expr'],
    ]);
  });
});

describe('ExpressionValidator: a bare upper-case word', () => {
  it('reads an upper-case column name as the column, so sum(SALES) is sum({SALES})', () => {
    const tree = Expressions.parse('sum(SALES)');
    expect(tree.render()).toBe('sum({SALES})');
    const withSales = ctx({ schema: [...schema, { name: 'SALES', qsType: QsType.DECIMAL }] });
    expect(v.validate(tree, withSales)).toEqual([]);
    // Without the column it is the unknown column every other name is, never a keyword refusal.
    expect(ids('sum(SALES)')).toEqual(['CFQ-EXPR-001']);
  });

  it('leaves the other type failures as the type pass words them', () => {
    expect(messages('{Brand} + 1')[0]).not.toContain('written in braces');
  });

  it('reads an unbraced word named like an enum value (MONTH, month, DESC) as a keyword and adds the braces hint, with a fixed example when the schema holds no such column', () => {
    // MONTH, month and DESC are keywords before they are columns, whether or not the schema holds such a column: the type pass
    // refuses the keyword used as a value, and the validator appends the hint. This schema holds no column of those names, so the
    // hint's example is the fixed {SALES}; the next row reads a schema that holds them.
    for (const word of ['MONTH', 'month', 'DESC']) {
      expect(ids(`sum(${word})`)).toEqual(['CFQ-EXPR-014']);
      expect(messages(`sum(${word})`)[0]).toBe(
        'A keyword is not a value expression (a column is written in braces: {SALES})',
      );
    }
  });

  it('names the schema column that the refused keyword stands for, as the schema writes it', () => {
    // Column names are case-sensitive, so the hint for month names {month} where the schema holds month, and {Day} where it holds
    // Day; {MONTH} would name another column. The parser keeps only the upper-case word, so the validator finds the column by it:
    // the first one whose upper-cased name equals the word. A keyword with no such column keeps the fixed example.
    const dated = ctx({
      schema: [
        ...schema,
        { name: 'month', qsType: QsType.STRING },
        { name: 'Day', qsType: QsType.STRING },
        { name: 'desc', qsType: QsType.STRING },
      ],
    });
    const hint = (column: string) =>
      `A keyword is not a value expression (a column is written in braces: {${column}})`;
    expect(messages('sum(month)', dated)).toEqual([hint('month')]);
    expect(messages('sum(MONTH)', dated)).toEqual([hint('month')]);
    expect(messages('sum(day)', dated)).toEqual([hint('Day')]);
    expect(messages('sum(DESC)', dated)).toEqual([hint('desc')]);
    expect(messages('sum(week)', dated)).toEqual([hint('SALES')]);
    expect(ids('{month}', dated)).toEqual([]);
  });
});

describe('ExpressionValidator: a keyword word in a partition list or a sort list', () => {
  // 1.0.0 read a bare year or month as a column and checked it against the schema. The word is a keyword now, which no list of
  // fields holds, so the type pass refuses it in a list as it does wherever a value stands: the text is still checked, it draws
  // CFQ-EXPR-014 at the item, and the hint names the column the schema holds.
  const dated = ctx({
    schema: [
      ...schema,
      { name: 'year', qsType: QsType.INTEGER },
      { name: 'month', qsType: QsType.INTEGER },
    ],
  });
  const findings = (text: string, c = dated) =>
    v.validate(Expressions.parse(text), c).map((f) => [f.ruleId, f.path, f.message]);
  const hint = (column: string) =>
    `A keyword is not a value expression (a column is written in braces: {${column}})`;

  it('refuses year and month as partition items at the first of them, and names the schema column', () => {
    expect(findings('sumOver(sum({Units}), [year, month])')).toEqual([
      ['CFQ-EXPR-014', '$.args[1].items[0]', hint('year')],
    ]);
    expect(findings('sumOver(sum({Units}), [{year}, month])')).toEqual([
      ['CFQ-EXPR-014', '$.args[1].items[1]', hint('month')],
    ]);
  });

  it('refuses month before DESC in a sort list, and names the schema column', () => {
    expect(findings('rank([month DESC])')).toEqual([
      ['CFQ-EXPR-014', '$.args[0].items[0].expr', hint('month')],
    ]);
  });

  it('refuses the same lists with the fixed example when the schema holds no such column', () => {
    expect(findings('sumOver(sum({Units}), [year, month])', ctx())).toEqual([
      ['CFQ-EXPR-014', '$.args[1].items[0]', hint('SALES')],
    ]);
    expect(findings('rank([month DESC])', ctx())).toEqual([
      ['CFQ-EXPR-014', '$.args[0].items[0].expr', hint('SALES')],
    ]);
  });

  it('reads the braced columns as columns, with no keyword refusal', () => {
    for (const text of ['sumOver(sum({Units}), [{year}, {month}])', 'rank([{month} DESC])']) {
      expect(findings(text).filter(([ruleId]) => ruleId === 'CFQ-EXPR-014')).toEqual([]);
    }
  });
});

describe('ExpressionValidator: a keyword word in a mixed spelling', () => {
  // A bare word that is a keyword in a spelling the grammar does not take is refused by the parser, whatever the schema holds, so
  // the text reaches the validator as Raw text and the refusal is its one finding, CFQ-EXPR-000, with the parser's message. What
  // the service makes of such a word is not confirmed. A validator may refuse a text that the service accepts, provided the
  // refusal names the fix, and it may never silently change what an accepted text means: reading True as a column would do that
  // wherever the service reads the literal. The fix the message names is the braced form.
  const refusals = (text: string, c = ctx()) =>
    v.validate(new Raw(text), c).map((f) => [f.ruleId, f.message]);
  const TRUE_IN_ONE_CASE =
    "'True' is a keyword only as 'TRUE' or 'true'; a column named True is written {True}";

  it('refuses True as a bare word in a comparison when the schema holds no column of that name, and names the braced form', () => {
    expect(refusals('{Units} = True')).toEqual([
      ['CFQ-EXPR-000', `Unexpected 'True' at position 10: ${TRUE_IN_ONE_CASE}`],
    ]);
    expect(ids('{Units} = {True}')).toEqual(['CFQ-EXPR-001']);
  });

  it('refuses True as a bare word where the schema holds a column of that name, and reads the braced form as the column', () => {
    const withTrue = ctx({ schema: [...schema, { name: 'True', qsType: QsType.BOOLEAN }] });
    expect(refusals('ifelse(True, 1, 0)', withTrue)).toEqual([
      ['CFQ-EXPR-000', `Unexpected 'True' at position 7: ${TRUE_IN_ONE_CASE}`],
    ]);
    expect(ids('ifelse({True}, 1, 0)', withTrue)).toEqual([]);
    expect(ids('ifelse({True}, 1, 0)')).toEqual(['CFQ-EXPR-001']);
    expect(ids('ifelse(true, 1, 0)')).toEqual([]);
    expect(ids('ifelse(TRUE, 1, 0)')).toEqual([]);
  });

  it('refuses a column-named bare word as the whole expression, and in a comparison with a column of that name, and reads the braced form', () => {
    const named = ctx({
      schema: [
        ...schema,
        { name: 'And', qsType: QsType.BOOLEAN },
        { name: 'True', qsType: QsType.BOOLEAN },
        { name: 'Flag', qsType: QsType.BOOLEAN },
      ],
    });
    for (const word of ['And', 'True']) {
      const note = `'${word}' is a keyword only as '${word.toUpperCase()}' or '${word.toLowerCase()}'; a column named ${word} is written {${word}}`;
      expect(refusals(word, named)).toEqual([
        ['CFQ-EXPR-000', `Unexpected '${word}' at position 0: ${note}`],
      ]);
      expect(ids(`{${word}}`, named)).toEqual([]);
    }
    expect(refusals('{Flag} = True', named)).toEqual([
      ['CFQ-EXPR-000', `Unexpected 'True' at position 9: ${TRUE_IN_ONE_CASE}`],
    ]);
    expect(ids('{Flag} = {True}', named)).toEqual([]);
  });

  it('refuses a mixed Or before not( at the Or, names the case and advises no rewrite', () => {
    // The mixed Or is blamed, not the not after it: the advice `write x AND NOT y` would turn the OR into an AND.
    expect(refusals('{Units} > 0 Or not({Units} = 1)')).toEqual([
      [
        'CFQ-EXPR-000',
        "Unexpected 'Or' at position 12: 'Or' is a keyword only as 'OR' or 'or'; a column named Or is written {Or}",
      ],
    ]);
  });

  it('refuses the commonest capitalized spellings in one CFQ-EXPR-000 finding, never as an unknown function or an unknown column', () => {
    // A writer who capitalizes function names or literals writes Not( and Null, and one who capitalizes a period or a level writes
    // Week and Pre_Agg. Each text used to reach the validator as a call of an unknown function (Not, CFQ-EXPR-010) or as an unknown
    // column (Null, Week, Pre_Agg, CFQ-EXPR-001); each is refused at its word, with the case named, and draws that finding alone.
    const noted = (word: string) =>
      `'${word}' is a keyword only as '${word.toUpperCase()}' or '${word.toLowerCase()}'; a column named ${word} is written {${word}}`;
    const rows: [string, string, boolean][] = [
      ['IfElse(Not(IsNull({Units})), 1, 0)', 'Not', true],
      ['{Units} = Null', 'Null', false],
      ['periodToDateSum({Units}, {Order Date}, Week)', 'Week', false],
      ['sumOver(sum({Units}), [{Region}], Pre_Agg)', 'Pre_Agg', false],
    ];
    for (const [text, word, isCall] of rows) {
      const named = isCall ? `function ${word}` : `'${word}'`;
      expect(refusals(text)).toEqual([
        ['CFQ-EXPR-000', `Unexpected ${named} at position ${text.indexOf(word)}: ${noted(word)}`],
      ]);
    }
  });

  it('names the quoted form of a bare lower-case date part, and the validator takes what the note advises', () => {
    // A bare MM draws CFQ-EXPR-011 in a date-part slot, so a note that sent the writer to a bare MM would send them to a second
    // refusal. The note names the quoted form, which the validator takes, and the braced form of a column named mm.
    expect(refusals('extract(mm, {Order Date})')).toEqual([
      [
        'CFQ-EXPR-000',
        "Unexpected 'mm' at position 8: a date part is written quoted, 'MM'; a column named mm is written {mm}",
      ],
    ]);
    expect(ids("extract('MM', {Order Date})")).toEqual([]);
    const withMm = ctx({ schema: [...schema, { name: 'mm', qsType: QsType.DECIMAL }] });
    expect(ids('{mm} * 2', withMm)).toEqual([]);
  });
});

describe('ExpressionValidator: a literal slot with no member list takes the kind its type names', () => {
  // [function, text, path of the slot, the slot's argument name, the kind and example the text names]
  const refused: [string, string, string, string, string][] = [
    [
      'formatDate',
      'formatDate({Order Date}, MM)',
      '$.args[1]',
      'format',
      "the format is written as a string: 'text'",
    ],
    [
      'parseDate',
      'parseDate({Brand}, YYYY)',
      '$.args[1]',
      'format',
      "the format is written as a string: 'text'",
    ],
    [
      'lag',
      'lag(sum({Units}), [{Order Date} ASC], ONE)',
      '$.args[2]',
      'lookupIndex',
      'the lookupIndex is written as a whole number: 1',
    ],
    [
      'round',
      "round({Units}, '2')",
      '$.args[1]',
      'scale',
      'the scale is written as a whole number: 1',
    ],
    [
      'percentileOver',
      'percentileOver(sum({Units}), FIFTY, [{Region}])',
      '$.args[1]',
      'percentile',
      'the percentile is written as a number: 1.5',
    ],
  ];

  it.each(
    refused.map(([name, text, path, argName, spelling]) => ({
      name,
      text,
      path,
      argName,
      spelling,
    })),
  )(
    'a bad token in the $argName slot reads exactly one CFQ-EXPR-011',
    ({ name, text, path, argName, spelling }) => {
      const findings = v.validate(Expressions.parse(text), ctx());
      expect(findings.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-011']);
      expect(findings[0].path).toBe(path);
      expect(findings[0].message).toContain(`Function '${name}' argument ${argName}`);
      expect(findings[0].message).toContain(spelling);
    },
  );

  it('refuses a number where a string is taken, a string where a number is taken, a fraction where a whole number is taken and a boolean anywhere', () => {
    for (const text of [
      'formatDate({Order Date}, 5)',
      "percentileOver(sum({Units}), '50', [{Region}])",
      'round({Units}, 2.5)',
      'round({Units}, true)',
      'parseDate({Brand}, true)',
      'lag(sum({Units}), [{Order Date} ASC], 1.5)',
    ]) {
      expect(ids(text)).toEqual(['CFQ-EXPR-011']);
    }
  });

  it('leaves a number of the right kind clean, a fraction in a number slot and a negative whole number included', () => {
    for (const text of [
      "formatDate({Order Date}, 'dd, MMM yyyy')",
      "parseDate({Brand}, 'MM-dd-yyyy')",
      'lag(sum({Units}), [{Order Date} ASC], 1)',
      'lag(sum({Units}), [{Order Date} ASC], -1)',
      'round({Units}, 2)',
      'round({Units}, -1)',
      'percentileOver(sum({Units}), 50, [{Region}])',
      'percentileOver(sum({Units}), 99.5, [{Region}])',
    ]) {
      expect(ids(text)).toEqual([]);
    }
  });

  it('leaves a parameter in each of the five slots clean', () => {
    for (const text of [
      'formatDate({Order Date}, ${Year})',
      'parseDate({Brand}, ${Year})',
      'lag(sum({Units}), [{Order Date} ASC], ${Year})',
      'round({Units}, ${Year})',
      'percentileOver(sum({Units}), ${Year}, [{Region}])',
    ]) {
      expect(ids(text)).toEqual([]);
    }
  });

  it('leaves the spellings the builders write clean', () => {
    const date = new Field('Order Date');
    const units = new Field('Units');
    const byDate = [new SortKey(date, SortDirection.ASC)];
    for (const built of [
      Fn.formatDate(date, Lit.strValue('dd, MMM yyyy')),
      Fn.parseDate(new Field('Brand'), Lit.strValue('MM-dd-yyyy')),
      Fn.lag(Fn.sum(units), byDate, Lit.numValue(1)),
      Fn.round(units, Lit.numValue(2)),
      Fn.percentileOver(Fn.sum(units), Lit.numValue(50), [new Field('Region')]),
    ]) {
      expect(v.validate(built, ctx())).toEqual([]);
    }
  });

  it('still reads a percentile outside 0 to 100 as CFQ-EXPR-012 and nothing else', () => {
    expect(ids('percentileOver(sum({Units}), 101, [{Region}])')).toEqual(['CFQ-EXPR-012']);
  });
});

describe('ExpressionValidator: argument shapes at a pre level, a Raw that does not parse, conditions, lists', () => {
  const only = (text: string, id: string, path?: string) => {
    const findings = v.validate(Expressions.parse(text), ctx());
    expect(findings.map((f) => f.ruleId)).toEqual([id]);
    if (path !== undefined) expect(findings[0].path).toBe(path);
  };

  it('refuses a pre-level measure that is neither a field expression nor an aggregate, and leaves an aggregate there to the nesting rule', () => {
    only('sumOver([{Units}], [{Region}], PRE_AGG)', 'CFQ-EXPR-007', '$.args[0]');
    only('sumOver(sum({Units}), [{Region}], PRE_AGG)', 'CFQ-EXPR-005');
    expect(ids('sumOver({Units}, [{Region}], PRE_AGG)')).toEqual([]);
    expect(ids('sumOver(abs({Units}), [{Region}], PRE_FILTER)')).toEqual([]);
  });

  it('gives a Raw that does not parse its syntax finding and nothing else, in a measure and in a literal position', () => {
    for (const tree of [
      Fn.sumOver(new Raw('(('), [new Field('Region')]),
      Fn.round(new Field('Units'), new Raw('((')),
    ]) {
      const found = v.validate(tree, ctx()).map((f) => f.ruleId);
      expect(found.length).toBeGreaterThan(0);
      expect(found.every((id) => id === 'CFQ-EXPR-000')).toBe(true);
    }
  });

  it('binds the conditions of ifelse as conditions and leaves switch alone', () => {
    only('ifelse({Brand}, 1, 0)', 'CFQ-EXPR-007', '$.args[0]');
    only('ifelse({Units} > 0, 1, {Brand}, 2, 0)', 'CFQ-EXPR-007', '$.args[2]');
    expect(ids("ifelse({Units} > 0, 1, {Brand} = 'a', 2, 0)")).toEqual([]);
    expect(ids("switch({Brand}, 'a', 1, 0)")).toEqual([]);
  });

  it('refuses an empty list for in and notIn', () => {
    only('in({Brand}, [])', 'CFQ-EXPR-007', '$.args[1]');
    only('notIn({Brand}, [])', 'CFQ-EXPR-007', '$.args[1]');
    expect(ids("in({Brand}, ['a', 'b'])")).toEqual([]);
  });

  it('admits a scalar expression for a measure-or-dimension only when it reads a field', () => {
    only('firstValue(abs(1), [{Order Date} ASC])', 'CFQ-EXPR-007', '$.args[0]');
    only('firstValue(1, [{Order Date} ASC])', 'CFQ-EXPR-007', '$.args[0]');
    expect(ids('firstValue({Units} * 2, [{Order Date} ASC])')).toEqual([]);
    expect(ids('firstValue(abs({Units}), [{Order Date} ASC])')).toEqual([]);
  });

  it('refuses a literal or a parameter as a partition item', () => {
    only('sumOver(sum({Units}), [1])', 'CFQ-EXPR-007', '$.args[1]');
    only('sumOver(sum({Units}), [${Year}])', 'CFQ-EXPR-007', '$.args[1]');
    expect(ids('sumOver(sum({Units}), [{Region}, concat({Brand}, {Line})])')).toEqual([]);
  });
});

describe('the one level reader both checkers share', () => {
  const callOf = (text: string) => Expressions.parse(text) as Call;

  it.each([
    ['a level word in the level slot', 'sumOver(sum({Units}), [{Region}], PRE_AGG)', 'PRE_AGG'],
    ['a bare word that is not a level', 'sumOver(sum({Units}), [{Region}], FOO)', 'FOO'],
    ['a level word in lower case', 'sumOver(sum({Units}), [{Region}], pre_agg)', 'PRE_AGG'],
    [
      'a braced level word in a mixed spelling, which is a field and no level',
      'sumOver(sum({Units}), [{Region}], {Pre_Agg})',
      'POST_AGG_FILTER',
    ],
    ['a string literal', "sumOver(sum({Units}), [{Region}], 'PRE_FILTER')", 'PRE_FILTER'],
    ['a number', 'sumOver(sum({Units}), [{Region}], 12)', '12'],
    [
      'an absent slot, which takes the catalog default',
      'sumOver(sum({Units}), [{Region}])',
      'POST_AGG_FILTER',
    ],
  ])('reads %s as what the slot holds', (_what, text, level) => {
    expect(levelOf(callOf(text))).toBe(level);
  });

  it('does not read a level word written in another slot as the level', () => {
    expect(levelOf(callOf('percentileOver(sum({Units}), PRE_AGG, [{Region}])'))).toBe(
      'POST_AGG_FILTER',
    );
  });

  it('gives the type pass the level the validator reads: a pre level beside an aggregate is the nesting verdict, a default level is not', () => {
    const rule = (text: string) => nestingVerdict(callOf(text))?.rule;
    expect(rule('sumOver(sum({Units}), [{Region}], PRE_AGG)')).toBe('CFQ-EXPR-005');
    expect(rule('sumOver(sum({Units}), [{Region}], PRE_FILTER)')).toBe('CFQ-EXPR-005');
    expect(rule('sumOver(sum({Units}), [{Region}], pre_agg)')).toBe('CFQ-EXPR-005');
    expect(rule('sumOver(sum({Units}), [{Region}], {Pre_Agg})')).toBeUndefined();
    expect(rule("sumOver(sum({Units}), [{Region}], 'PRE_AGG')")).toBe('CFQ-EXPR-005');
    expect(rule('sumOver(sum({Units}), [{Region}], POST_AGG_FILTER)')).toBeUndefined();
    expect(rule('sumOver(sum({Units}), [{Region}])')).toBeUndefined();
    // a level word in the percentile slot is no level for either checker
    expect(rule('percentileOver(sum({Units}), PRE_AGG, [{Region}])')).toBeUndefined();
  });
});

describe('a Raw operand ships the text that was validated', () => {
  const types = new TypeInference();
  const judged = (e: Expr) => ({
    ids: v
      .validate(e, ctx())
      .map((f) => f.ruleId)
      .filter((id) => id !== 'CFQ-EXPR-009'),
    type: types.infer(e, ctx().schema, ctx().parameters),
  });
  const cases: [string, () => Expr][] = [
    [
      'a sum on the left of a product',
      () => new BinaryOp(BinaryOperator.MUL, new Raw('{Units} + {Units}'), Lit.numValue(2)),
    ],
    [
      'a sum on the right of a product',
      () => new BinaryOp(BinaryOperator.MUL, Lit.numValue(2), new Raw('{Units} + {Units}')),
    ],
    ['a sum under a negation', () => new UnaryOp(UnaryOperator.NEG, new Raw('{Units} + {Units}'))],
    [
      'two aggregates in a quotient',
      () => new BinaryOp(BinaryOperator.DIV, new Raw('sum({Units})'), new Raw('count({Brand})')),
    ],
    [
      'a single field beside a literal',
      () => new BinaryOp(BinaryOperator.ADD, new Raw('{Units}'), Lit.numValue(1)),
    ],
    [
      'a sum under a comparison',
      () => new BinaryOp(BinaryOperator.GT, new Raw('{Units} + 1'), Lit.numValue(2)),
    ],
    [
      'a field and a line comment on the left of a sum',
      () => new BinaryOp(BinaryOperator.ADD, new Raw('{Units} // note'), Lit.numValue(1)),
    ],
  ];

  it.each(cases)(
    'parses back to a tree that validates and types as the node does: %s',
    (_n, make) => {
      const node = make();
      expect(judged(Expressions.parse(node.render()))).toEqual(judged(node));
    },
  );

  it('groups the Raw the way the checkers read it', () => {
    const product = Expressions.parse(
      new BinaryOp(BinaryOperator.MUL, new Raw('{Units} + {Units}'), Lit.numValue(2)).render(),
    ) as BinaryOp;
    expect(product.op).toBe(BinaryOperator.MUL);
    expect((product.left as BinaryOp).op).toBe(BinaryOperator.ADD);
    const negated = Expressions.parse(
      new UnaryOp(UnaryOperator.NEG, new Raw('{Units} + {Units}')).render(),
    ) as UnaryOp;
    expect(negated.op).toBe(UnaryOperator.NEG);
    expect((negated.x as BinaryOp).op).toBe(BinaryOperator.ADD);
  });
});

describe('a Field that names a sibling calculated field is judged as that sibling', () => {
  const siblings = {
    Margin: Expressions.parse('sum({Units}) / count({Brand})'),
    Plain: Expressions.parse('{Units} * 2'),
    Scaled: Expressions.parse('{Margin} + 1'),
    Peak: new Raw('max({Units})'),
  };
  const inContext = ctx({ calculatedFields: siblings });
  const found = (text: string, c = ctx()) =>
    v.validate(Expressions.parse(text), c).map((f) => [f.ruleId, f.path, f.message]);

  it.each([
    ['sum({Margin})', 'sum(sum({Units}) / count({Brand}))', ['CFQ-EXPR-004']],
    ['sum({Scaled})', 'sum(sum({Units}) / count({Brand}) + 1)', ['CFQ-EXPR-004']],
    ['sum({Peak})', 'sum(max({Units}))', ['CFQ-EXPR-004']],
    [
      'sumOver({Margin}, [{Region}], PRE_AGG)',
      'sumOver(sum({Units}) / count({Brand}), [{Region}], PRE_AGG)',
      ['CFQ-EXPR-005'],
    ],
    ['sumOver({Plain}, [{Region}])', 'sumOver({Units} * 2, [{Region}])', ['CFQ-EXPR-007']],
    ['sumOver({Margin}, [{Region}])', 'sumOver(sum({Units}) / count({Brand}), [{Region}])', []],
    ['sum({Plain})', 'sum({Units} * 2)', []],
    ['sumOver({Plain}, [{Region}], PRE_AGG)', 'sumOver({Units} * 2, [{Region}], PRE_AGG)', []],
  ])('%s reads the findings its inlined form %s reads', (withField, inlined, expectedIds) => {
    expect(found(withField, inContext)).toEqual(found(inlined));
    expect(found(withField, inContext).map(([id]) => id)).toEqual(expectedIds);
  });

  it('lets a schema column of the same name win over a sibling', () => {
    const shadowing = ctx({ calculatedFields: { Units: siblings.Margin } });
    expect(ids('sum({Units})', shadowing)).toEqual([]);
  });
});

describe('sibling calculated fields are typed in dependency order, once', () => {
  it('types a chain of siblings', () => {
    const chain = ctx({
      calculatedFields: {
        B: Expressions.parse('{A} * 2'),
        A: Expressions.parse('{Units} + 1'),
      },
    });
    expect(ids('{B}', chain)).toEqual([]);
    expect(ids("addDateTime(1, 'DD', {B})", chain)).toEqual(['CFQ-EXPR-014']);
    expect(messages("addDateTime(1, 'DD', {B})", chain)).toEqual([
      'addDateTime argument date must be DATETIME, got DECIMAL',
    ]);
  });

  it('reads a cycle as one CFQ-EXPR-014 that names both fields', () => {
    const cycle = ctx({
      calculatedFields: { A: Expressions.parse('{B}'), B: Expressions.parse('{A}') },
    });
    expect(ids('{A}', cycle)).toEqual(['CFQ-EXPR-014']);
    expect(messages('{A}', cycle)).toEqual(['Calculated fields form a cycle: A -> B -> A']);
  });

  it('types the siblings once for a validation, however many conditions name them', () => {
    const names = Array.from({ length: 20 }, (_, i) => `S${i}`);
    const text = (n: number): string => {
      const pairs = Array.from({ length: n }, (_, i) => `{S${i % 20}} > ${i}, ${i}`);
      return `ifelse(${pairs.join(', ')}, 0)`;
    };
    const asSiblings = ctx({
      calculatedFields: Object.fromEntries(
        names.map((name, i) => [name, Expressions.parse(`{Units} + ${i}`)]),
      ),
    });
    const asColumns = ctx({
      schema: [...schema, ...names.map((name) => ({ name, qsType: QsType.DECIMAL }))],
    });
    const counted = jest.spyOn(
      TypeInference.prototype as unknown as { node: (...args: unknown[]) => unknown },
      'node',
    );
    try {
      const expr = Expressions.parse(text(1000));
      // CPU time, not wall time: under a shared CPU quota a short call can wait between scheduler slices
      const timed = cpuTimed(() => v.validate(expr, asSiblings));
      expect(timed.result).toEqual([]);
      const withSiblings = counted.mock.calls.length;
      counted.mockClear();
      expect(v.validate(expr, asColumns)).toEqual([]);
      // each sibling is three nodes and is typed once; the same expression over plain columns costs the rest
      expect(withSiblings - counted.mock.calls.length).toBeLessThanOrEqual(20 * 3);
      expect(timed.seconds).toBeLessThan(CPU_CEILING_SECONDS);
    } finally {
      counted.mockRestore();
    }
  });
});

describe('sibling trees are read once for the nesting check, and sibling references are bounded in depth', () => {
  const chain = (n: number, last: string): { [name: string]: Expr } => {
    const out: { [name: string]: Expr } = {};
    // n siblings: c0 .. c(n-1), each naming the next, the last one holding `last`
    for (let i = 0; i < n - 1; i++) out[`c${i}`] = Expressions.parse(`{c${i + 1}}`);
    out[`c${n - 1}`] = Expressions.parse(last);
    return out;
  };
  const DEEP = 'Calculated fields nest deeper than 256 levels: c0 -> ... -> c256';

  it('reads the children of a sibling tree once across the structure pass and the type pass', () => {
    const calculatedFields = {
      c0: Expressions.parse('coalesce({Units}, {Units}, {Units})'),
      c: Expressions.parse('{c0} + {c0}'),
    };
    const spy = jest.spyOn(calculatedFields.c0, 'children');
    try {
      const text = Array.from({ length: 60 }, () => 'sum({c})').join(' + ');
      expect(v.validate(Expressions.parse(text), ctx({ calculatedFields }))).toEqual([]);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('refuses a chain of 5,000 sibling references as one CFQ-EXPR-014', () => {
    const deep = ctx({ calculatedFields: chain(5000, '{Units}') });
    expect(ids('{c0}', deep)).toEqual(['CFQ-EXPR-014']);
    expect(messages('{c0}', deep)).toEqual([DEEP]);
  });

  it('refuses the deep sibling where it is named, whatever was read before it', () => {
    const deep = ctx({ calculatedFields: chain(257, '{Units}') });
    // c1 types; the condition names c0, which is refused at its own place, not c1's
    const found = v.validate(Expressions.parse('sumIf({c1}, {c0} > 1)'), deep);
    expect(found.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-014']);
    expect(found[0]!.message).toBe(DEEP);
    expect(found[0]!.path).toContain('args[1]');
    expect(ids('{c1} + {c0}', deep)).toEqual(['CFQ-EXPR-014']);
    expect(ids('{c1}', deep)).toEqual([]);
  });

  it('refuses 256 sibling bodies of nested calls as one CFQ-EXPR-014 and no stack overflow', () => {
    const out: { [name: string]: Expr } = {};
    for (let i = 0; i < 255; i++) {
      out[`c${i}`] = Expressions.parse(`abs(abs(abs(abs(abs(abs(abs({c${i + 1}})))))))`);
    }
    out['c255'] = Expressions.parse('{Units}');
    const heavy = ctx({ calculatedFields: out });
    expect(ids('{c0}', heavy)).toEqual(['CFQ-EXPR-014']);
    expect(messages('{c0}', heavy)).toEqual([
      'Expressions nest deeper than 512 levels through calculated field c0',
    ]);
  });

  it('walks a deep chain without a stack overflow when it is the measure or a partition item', () => {
    const toAggregate = ctx({ calculatedFields: chain(5000, 'sum({Units})') });
    expect(ids('sumOver({c0}, [{Region}])', toAggregate)).toEqual(['CFQ-EXPR-014']);
    const deep = ctx({ calculatedFields: chain(5000, '{Units}') });
    expect(ids('sumOver(sum({Units}), [{c0}])', deep)).toEqual(['CFQ-EXPR-014']);
  });
});

describe('a calculated field validated as a root is counted as it is when another expression names it', () => {
  const nested = (n: number, inner: string): Expr =>
    Expressions.parse(`${'abs('.repeat(n)}${inner}${')'.repeat(n)}`);
  const message = 'Expressions nest deeper than 512 levels through calculated field R';
  const others = (levels: number) => ({
    a: nested(levels, '{b}'),
    b: nested(levels, '{Units}'),
  });

  it('refuses R alone when its own levels and its siblings pass the walk cap, as {R} is refused', () => {
    const calculatedFields = others(200);
    const body = nested(200, '{a}');
    const alone = v.validate(body, ctx({ calculatedFields, field: 'R' }));
    expect(alone.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-014']);
    expect(alone[0]!.message).toBe(message);
    const named = v.validate(
      Expressions.parse('{R}'),
      ctx({ calculatedFields: { ...calculatedFields, R: body } }),
    );
    expect(named.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-014']);
    expect(named[0]!.message).toBe(message);
  });

  it('accepts R alone and {R} alike when the bodies on the chain fit', () => {
    const calculatedFields = others(100);
    const body = nested(100, '{a}');
    expect(v.validate(body, ctx({ calculatedFields, field: 'R' }))).toEqual([]);
    expect(
      v.validate(
        Expressions.parse('{R}'),
        ctx({ calculatedFields: { ...calculatedFields, R: body } }),
      ),
    ).toEqual([]);
  });

  it('holds an expression with no field name to the root cap, so it is not counted from its first sibling', () => {
    expect(v.validate(nested(200, '{a}'), ctx({ calculatedFields: others(200) }))).toEqual([]);
  });
});

describe('a tree deep enough to end the stack is refused, not thrown', () => {
  const TOO_DEEP = 'Expression nests too deeply to be typed';

  it('answers a 200,000-level Fn tree with one CFQ-EXPR-014 at the root', () => {
    let tree: Expr = Fn.abs(new Field('Units'));
    // The constructors now refuse a tree this tall, so the chain is relinked after each node is built.
    for (let i = 0; i < 200000; i++) {
      const next = Fn.abs(new Field('Units'));
      (next as { args: Expr[] }).args = [tree];
      tree = next;
    }
    const found = v.validate(tree, ctx());
    expect(found.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-014']);
    expect(found[0]!.message).toBe(TOO_DEEP);
    expect(found[0]!.path).toBe('$');
    expect(found[0]!.severity).toBe(RuleSeverity.ERROR);
  });

  it('leaves the validator usable after the refusal', () => {
    let tree: Expr = Fn.abs(new Field('Units'));
    // The constructors now refuse a tree this tall, so the chain is relinked after each node is built.
    for (let i = 0; i < 200000; i++) {
      const next = Fn.abs(new Field('Units'));
      (next as { args: Expr[] }).args = [tree];
      tree = next;
    }
    v.validate(tree, ctx());
    expect(ids('abs({Units})')).toEqual([]);
  });

  it('does not turn a RangeError that is not a stack overflow into a finding', () => {
    const spy = jest.spyOn(TypeInference.prototype, '_inferIn').mockImplementation(() => {
      throw new RangeError('Invalid array length');
    });
    try {
      expect(() => v.validate(Expressions.parse('abs({Units})'), ctx())).toThrow(RangeError);
    } finally {
      spy.mockRestore();
    }
  });

  it('turns a stack overflow raised by the type pass into the same finding', () => {
    const spy = jest.spyOn(TypeInference.prototype, '_inferIn').mockImplementation(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    try {
      const found = v.validate(Expressions.parse('abs({Units})'), ctx());
      expect(found.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-014']);
      expect(found[0]!.message).toBe(TOO_DEEP);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('NOT over a non-boolean operand', () => {
  it('refuses NOT over a STRING as CFQ-EXPR-014', () => {
    expect(ids('NOT {Brand}')).toEqual(['CFQ-EXPR-014']);
    expect(messages('NOT {Brand}')).toEqual(['NOT on STRING']);
    expect(ids('NOT {Units}')).toEqual(['CFQ-EXPR-014']);
    expect(messages('NOT {Units}')).toEqual(['NOT on DECIMAL']);
  });

  it('says how to write the comparison when a comparison reads the NOT as its left side', () => {
    // In QuickSight's expression grammar NOT applies to the operand right after it, so NOT {Units} > 1 is (NOT {Units}) > 1.
    const found = v.validate(Expressions.parse('NOT {Units} > 1'), ctx());
    expect(found.map((f) => [f.ruleId, f.path, f.message])).toEqual([
      [
        'CFQ-EXPR-014',
        '$.left.x',
        'NOT on DECIMAL: NOT applies to its operand alone; write NOT (x > y)',
      ],
    ]);
    // NOT over the whole comparison is a condition
    expect(ids('NOT ({Units} > 1)')).toEqual([]);
  });

  it.each<[string, string]>([
    ["NOT {Brand} = 'x'", 'NOT on STRING: NOT applies to its operand alone; write NOT (x = y)'],
    ['NOT {Units} <> 1', 'NOT on DECIMAL: NOT applies to its operand alone; write NOT (x <> y)'],
  ])(
    'writes the operator of the comparison that reads the NOT into the hint: %s',
    (text, message) => {
      // The comparison is known when the NOT is refused, so the hint names that comparison's own operator.
      const found = v.validate(Expressions.parse(text), ctx());
      expect(found.map((f) => [f.ruleId, f.path, f.message])).toEqual([
        ['CFQ-EXPR-014', '$.left.x', message],
      ]);
    },
  );

  it('writes the hint for a NOT that a comparison reads through arithmetic alone', () => {
    // QuickSight's expression grammar reads NOT {Units} + 1 > 0 as ((NOT {Units}) + 1) > 0.
    const found = v.validate(Expressions.parse('NOT {Units} + 1 > 0'), ctx());
    expect(found.map((f) => [f.ruleId, f.path, f.message])).toEqual([
      [
        'CFQ-EXPR-014',
        '$.left.left.x',
        'NOT on DECIMAL: NOT applies to its operand alone; write NOT (x > y)',
      ],
    ]);
  });

  it('writes the hint into the refusal of the comparison that reads the NOT, as CFQ-EXPR-014', () => {
    // NOT NULL = 'x' is (NOT NULL) = 'x', a BOOLEAN against a STRING, and the = comparison read the NOT as its left side.
    const found = v.validate(Expressions.parse("NOT NULL = 'x'"), ctx());
    expect(found.map((f) => [f.ruleId, f.path, f.message])).toEqual([
      [
        'CFQ-EXPR-014',
        '$',
        'Incompatible types in comparison: BOOLEAN = STRING: NOT applies to its operand alone; write NOT (x = y)',
      ],
    ]);
  });

  it('gives no hint to the refusal of a comparison that has the NOT on its right, as CFQ-EXPR-014', () => {
    // a NOT on the right of the comparison is not its left side: the same refusal, with no hint
    const found = v.validate(Expressions.parse("'x' = NOT NULL"), ctx());
    expect(found.map((f) => [f.ruleId, f.path, f.message])).toEqual([
      ['CFQ-EXPR-014', '$', 'Incompatible types in comparison: STRING = BOOLEAN'],
    ]);
  });

  it('gives no hint to a NOT refused where no comparison reads it, though a condition check read it as one', () => {
    // One NOT node is the value of the first branch and the left side of the second branch's condition. Checking that
    // condition reads the NOT as the comparison's left side; the type pass refuses the NOT where it first stands, as the
    // first branch's value, and no comparison reads it there.
    const notN = new UnaryOp(UnaryOperator.NOT, new Field('n'));
    const tree = Fn.ifelse(
      [
        { condition: new Field('f'), value: notN },
        {
          condition: new BinaryOp(BinaryOperator.GT, notN, Lit.numValue(1)),
          value: Lit.numValue(1),
        },
      ],
      Lit.numValue(0),
    );
    const context = ctx({
      schema: [
        { name: 'f', qsType: QsType.BOOLEAN },
        { name: 'n', qsType: QsType.INTEGER },
      ],
    });
    expect(v.validate(tree, context).map((f) => [f.ruleId, f.path, f.message])).toEqual([
      ['CFQ-EXPR-014', '$.args[1].x', 'NOT on INTEGER'],
    ]);
    // A condition that is itself NOT x > y keeps the hint in the type pass, after its own condition check.
    expect(
      v
        .validate(Expressions.parse('ifelse(NOT {n} > 1, 1, 0)'), context)
        .map((f) => [f.ruleId, f.path, f.message]),
    ).toEqual([
      [
        'CFQ-EXPR-014',
        '$.args[0].left.x',
        'NOT on INTEGER: NOT applies to its operand alone; write NOT (x > y)',
      ],
    ]);
  });
});

describe('a parameter written $aws:name', () => {
  // A calculated field reads the parameters the dashboard declares. The QuickSight documentation on parameters in calculated
  // fields (https://docs.aws.amazon.com/quicksight/latest/user/parameters-calculated-fields.html) describes those and lists
  // no aws: name that a calculated field can read, and a declared parameter name holds letters and digits only, so $aws:user
  // is reported as undeclared, with a note that no declaration can hold it in place of any advice to declare it. Whether the
  // service supplies an aws: name to a calculated field on its own is not confirmed; the read is reported until it is.
  const found = (e: Expr) => v.validate(e, ctx()).map((f) => [f.ruleId, f.message]);
  const UNDECLARED =
    "Parameter '${aws:user}' not declared in dashboard (an aws: name; no parameter declaration can hold it)";

  it('reports $aws:user and ${aws:user} as an undeclared parameter that no declaration can hold', () => {
    expect(found(Expressions.parse('$aws:user'))).toEqual([['CFQ-EXPR-002', UNDECLARED]]);
    expect(found(Expressions.parse('${aws:user}'))).toEqual([['CFQ-EXPR-002', UNDECLARED]]);
  });

  it('reports an undeclared $name with no note, and a declared one not at all', () => {
    expect(found(Expressions.parse('$Missing'))).toEqual([
      ['CFQ-EXPR-002', "Parameter '${Missing}' not declared in dashboard"],
    ]);
    expect(found(Expressions.parse('$Year + 1'))).toEqual([]);
  });

  it('notes the aws: name alone when the same text reads an undeclared $name too', () => {
    expect(found(Expressions.parse('$aws:user = $Missing'))).toEqual([
      ['CFQ-EXPR-002', UNDECLARED],
      ['CFQ-EXPR-002', "Parameter '${Missing}' not declared in dashboard"],
    ]);
  });

  it('notes only a name that starts with the lower-case aws: prefix', () => {
    expect(found(Expressions.parse('${AWS:user} + ${my aws:user}'))).toEqual([
      ['CFQ-EXPR-002', "Parameter '${AWS:user}' not declared in dashboard"],
      ['CFQ-EXPR-002', "Parameter '${my aws:user}' not declared in dashboard"],
    ]);
  });

  it('reports $aws:user read from a Raw that does not parse', () => {
    expect(found(new Raw('$aws:user +'))).toEqual([
      ['CFQ-EXPR-000', 'Unexpected end of expression at position 11'],
      ['CFQ-EXPR-002', UNDECLARED],
    ]);
  });
});

describe('in() over a field list slot', () => {
  it('flags a field in the list slot of in()', () => {
    const found = v.validate(Expressions.parse('in({Brand}, {Region})'), ctx());
    expect(found.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-007']);
    expect(found[0].path).toBe('$.args[1]');
  });
});

describe('a Raw whose literal cannot be written reports it as a syntax finding', () => {
  it('reads a control character inside a literal as a syntax finding', () => {
    const found = v.validate(new Raw("concat({Brand}, '\t')"), ctx());
    expect(found.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-000']);
    expect(found[0].message).toContain('cannot be written as a QuickSight string literal');
  });

  it('reads a backslash before any other character as itself, so the Raw parses and is reported unverified', () => {
    // This library escapes only a backslash and the literal's own quote inside a literal.
    const found = v.validate(new Raw("concat({Brand}, '\\t')"), ctx());
    expect(found.map((f) => f.ruleId)).toEqual(['CFQ-EXPR-009']);
  });
});

describe('mod() over a first operand that is no number', () => {
  // Controls, as in 1.0.0. The validator checks the type of an argument in a literal slot and in a condition slot, and the arguments of
  // mod() are neither; the type pass types such a call DECIMAL. So a string or a date as the first operand of mod() draws no finding.
  it.each(["mod('a', 2)", 'mod({Brand}, 2)', 'mod({Order Date}, 2)'])(
    'control: %s draws no finding, as before',
    (text) => {
      expect(ids(text)).toEqual([]);
    },
  );
});
