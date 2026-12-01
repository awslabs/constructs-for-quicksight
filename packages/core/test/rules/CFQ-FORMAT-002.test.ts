// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_FORMAT_002 } from '../../src/rules/format/CFQ-FORMAT-002';
import { ctx, dashboard, sheet, tableVisual } from './fixtures';

const ASP = 'Average Selling Price';
const ASP_EXPR = 'sumIf({Revenue}, {Current Year}) / nullIf(sumIf({Units}, {Current Year}), 0)';
const COND_PATH =
  '/Sheets/0/Visuals/0/TableVisual/ConditionalFormatting/ConditionalFormattingOptions/0/Cell';

type Fields = Record<string, Record<string, string>>;
type Visuals = Array<{ [kind: string]: { [key: string]: unknown } }>;

const body = (def: ReturnType<typeof dashboard>, s = 0, v = 0) =>
  (def.Sheets as Array<{ Visuals: Visuals }>)[s].Visuals[v];

const run = (expression: string, fields: Fields, dataset = 'Orders') => {
  const cf = Object.entries(fields).flatMap(([ds, m]) =>
    Object.entries(m).map(([name, expr]) => ({ name, dataset: ds, expression: expr })),
  );
  const values = [{ column: 'Amount', agg: 'SUM' }];
  const visual = tableVisual({ dataset, values, condfmt: [expression] });
  const def = dashboard({
    datasets: Object.keys(fields),
    calculatedFields: cf,
    sheets: [sheet({ visuals: [visual] })],
  });
  return CFQ_FORMAT_002.check(ctx(def));
};

describe('CFQ-FORMAT-002 nested aggregate in a conditional format', () => {
  test('must-flag: AVG over a sumIf ratio, both comparison directions, naming visual, field and inner call', () => {
    for (const cmp of ['= 0', '< 0']) {
      const f = run(`AVG({${ASP}}) ${cmp}`, { Orders: { [ASP]: ASP_EXPR } });
      expect(f).toHaveLength(1);
      expect(f[0].path).toBe(`${COND_PATH}/TextFormat/BackgroundColor/Solid/Expression`);
      expect(f[0].message).toBe(
        `conditional-format expression 'AVG({${ASP}}) ${cmp}' applies AVG() to '${ASP}', whose calculated expression already aggregates (sumIf); the service refuses nested aggregates, so compare the field bare: '{${ASP}} ...'`,
      );
    }
  });
  test('must-flag: how a keyword word beside the call is spelled changes nothing, since the rule reads the text and not the parse tree', () => {
    for (const word of ['AND', 'and', 'And']) {
      const expression = `AVG({${ASP}}) = 0 ${word} {Region} = "x"`;
      const f = run(expression, { Orders: { [ASP]: ASP_EXPR } });
      expect(f).toHaveLength(1);
      expect(f[0].message).toBe(
        `conditional-format expression '${expression}' applies AVG() to '${ASP}', whose calculated expression already aggregates (sumIf); the service refuses nested aggregates, so compare the field bare: '{${ASP}} ...'`,
      );
    }
  });
  test('must-flag widened: distinct_count, the *If family, bare max/min, periodToDate, one hop away, an outer sumIf wrap, a post-aggregate window, a mixed pre-window, a level list inside a nested call', () => {
    expect(run('AVG({C}) = 0', { Orders: { C: 'distinct_count({x})' } })).toHaveLength(1);
    for (const e of [
      'avgIf({x}, {f} = 1)',
      'maxIf({x}, {f} = 1)',
      'stdevIf({x}, {f} = 1)',
      'distinct_countIf({x}, {f} = 1)',
    ]) {
      expect(run('AVG({C}) = 0', { Orders: { C: e } })).toHaveLength(1);
    }
    for (const e of ['max({x})', 'min({x})', 'max(ifelse({a} = 1, {b}, 0))']) {
      expect(run('SUM({P}) = 0', { Orders: { P: e } })).toHaveLength(1);
    }
    const period = { P: 'periodToDateSum({x}, {d}, WEEK)' };
    expect(run('AVG({P}) = 0', { Orders: period })).toHaveLength(1);
    const hop = run('AVG({YoY}) = 0', {
      Orders: { YoY: `{${ASP}} / {Prior} - 1`, [ASP]: ASP_EXPR, Prior: '{x}' },
    });
    expect(hop).toHaveLength(1);
    expect(hop[0].message).toContain(`reached through '${ASP}'`);
    const wrap = { Total: 'sum({sales})' };
    expect(run('sumIf({Total}, {flag} = 1) = 0', { Orders: wrap })).toHaveLength(1);
    const window = { PW: 'maxOver({Total}, [{d}])', Total: 'sum({sales})' };
    expect(run('AVG({PW}) = 0', { Orders: window })).toHaveLength(1);
    const mixed = { M: 'maxOver({x}, [{d}], PRE_AGG) + {Total}', Total: 'sum({sales})' };
    expect(run('AVG({M}) = 0', { Orders: mixed })).toHaveLength(1);
    const nested = { PK: 'max(sumOver({a}, [{d}], PRE_AGG))' };
    expect(run('AVG({PK}) = 0', { Orders: nested })).toHaveLength(1);
  });
  test('an expression over 200 characters is quoted cut, with an ellipsis', () => {
    const f = run(`AVG({${ASP}}) = '${'x'.repeat(300)}'`, { Orders: { [ASP]: ASP_EXPR } });
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toContain('x'.repeat(201));
  });
  test('a 300-character field name is quoted cut in every place the message names it', () => {
    const name = 'x'.repeat(300);
    const f = run(`AVG({${name}}) = 0`, { Orders: { [name]: ASP_EXPR } });
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toContain('x'.repeat(201));
  });
  test('a value under a Credentials key is never quoted', () => {
    const visual = tableVisual();
    visual.TableVisual.ConditionalFormatting = {
      ConditionalFormattingOptions: [
        { Cell: { FieldId: 'x', Credentials: { Expression: 'AVG({Metric}) = 0' } } },
      ],
    };
    const calculatedFields = [{ name: 'Metric', dataset: 'Orders', expression: 'sumIf({a}, {f})' }];
    const def = dashboard({ calculatedFields, sheets: [sheet({ visuals: [visual] })] });
    const f = CFQ_FORMAT_002.check(ctx(def));
    expect(f).toHaveLength(1);
    expect(f[0].path).toBe(`${COND_PATH}/Credentials/Expression`);
    expect(f[0].message).toContain("expression '<redacted>' applies");
    expect(f[0].message).not.toContain('Metric');
    expect(f[0].message).not.toContain('sumIf');
  });
  test('must-not-flag: a physical column, an ifelse without an aggregate, a PRE_AGG window, aggregate text inside a reference, a function-like field name, a bare comparison, a level-aware aggregate, a parameter, a reference cycle', () => {
    expect(run('AVG({Plain Price}) = 0', { Orders: { [ASP]: ASP_EXPR } })).toEqual([]);
    const combined = { Combined: 'ifelse({flag}, {rev}, NULL) / 1000' };
    expect(run('SUM({Combined}) = 0', { Orders: combined })).toEqual([]);
    const target = { Target: 'maxOver({t}, [{c}, {r}], PRE_AGG)' };
    expect(run('AVG({Target}) = 0', { Orders: target })).toEqual([]);
    const derived = { Derived: '{Unit Count (Status)} * 1' };
    expect(run('SUM({Derived}) = 0', { Orders: derived })).toEqual([]);
    const named = { 'Unit count(net)': '{units} * 2' };
    expect(run('SUM({Unit count(net)}) = 0', { Orders: named })).toEqual([]);
    expect(run(`{${ASP}} = 0`, { Orders: { [ASP]: ASP_EXPR } })).toEqual([]);
    const country = { 'Country Sales': 'sum({sales}, [{Country}])' };
    expect(run('AVG({Country Sales}) = 0', { Orders: country })).toEqual([]);
    expect(run('sum({plain}, [{Country}]) = 0', { Orders: {} })).toEqual([]);
    const scaled = { Scaled: '${Factor} * {units}', Factor: 'sum({x})' };
    expect(run('SUM({Scaled}) = 0', { Orders: scaled })).toEqual([]);
    expect(run('AVG({A}) = 0', { Orders: { A: '{B} + 1', B: '{A} + 1' } })).toEqual([]);
  });
  test("dataset scoping: the braced name resolves against the visual's own dataset; a visual naming none falls back to every dataset", () => {
    const two: Fields = { Orders: { Metric: '{a} * 2' }, Shipments: { Metric: 'sumIf({a}, {f})' } };
    expect(run('AVG({Metric}) = 0', two, 'Orders')).toEqual([]);
    expect(run('AVG({Metric}) = 0', two, 'Shipments')).toHaveLength(1);
    const cell = {
      FieldId: 'x',
      TextFormat: {
        BackgroundColor: { Solid: { Expression: 'AVG({Metric}) = 0', Color: '#fff' } },
      },
    };
    const unnamed = {
      TableVisual: {
        VisualId: 'v',
        ConditionalFormatting: { ConditionalFormattingOptions: [{ Cell: cell }] },
      },
    };
    const d = dashboard({
      datasets: ['Orders', 'Shipments'],
      calculatedFields: [{ name: 'Metric', dataset: 'Shipments', expression: 'sumIf({a}, {f})' }],
      sheets: [sheet({ visuals: [unnamed] })],
    });
    expect(CFQ_FORMAT_002.check(ctx(d))).toHaveLength(1);
  });
  test('conditional formats in a spelling the walk cannot read fail loudly', () => {
    const def = dashboard({
      sheets: [sheet({ visuals: [tableVisual({ condfmt: ['AVG({Metric}) = 0'] })] })],
    });
    const visual = body(def).TableVisual;
    visual.conditionalFormatting = visual.ConditionalFormatting;
    delete visual.ConditionalFormatting;
    expect(CFQ_FORMAT_002.check(ctx(def))).toEqual([
      expect.objectContaining({
        path: '',
        message:
          'examined 0 of 1 visuals with conditional formatting; the rest are in a shape this rule does not read',
      }),
    ]);
  });
  test('an Expression key in a spelling the walk cannot read, inside a visual it does read, fails loudly', () => {
    const inner = { Solid: { expression: 'AVG({Metric}) = 0' } };
    const visual = tableVisual();
    visual.TableVisual.ConditionalFormatting = {
      ConditionalFormattingOptions: [
        { Cell: { FieldId: 'x', TextFormat: { BackgroundColor: inner } } },
      ],
    };
    const def = dashboard({ sheets: [sheet({ visuals: [visual] })] });
    expect(CFQ_FORMAT_002.check(ctx(def))).toEqual([
      expect.objectContaining({
        path: '',
        message:
          'read 0 of 1 conditional-format expressions; the rest are in a shape this rule does not read',
      }),
    ]);
  });
  test('an Expression value that is not a string counts as unread beside one that is', () => {
    const visual = tableVisual({ condfmt: ['AVG({Metric}) = 0'] });
    const options = visual.TableVisual.ConditionalFormatting as {
      ConditionalFormattingOptions: unknown[];
    };
    options.ConditionalFormattingOptions.push({
      Cell: { FieldId: 'y', TextFormat: { BackgroundColor: { Solid: { Expression: 5 } } } },
    });
    const def = dashboard({ sheets: [sheet({ visuals: [visual] })] });
    expect(CFQ_FORMAT_002.check(ctx(def))).toEqual([
      expect.objectContaining({
        message:
          'read 1 of 2 conditional-format expressions; the rest are in a shape this rule does not read',
      }),
    ]);
  });
});

describe('CFQ-FORMAT-002 names taken from the definition', () => {
  test.each(['constructor', 'toString', 'valueOf', '__proto__'])(
    'a physical column named %s reads the ordinary verdict',
    (name) => {
      expect(run(`distinct_count({${name}}) > 3`, { Orders: {} })).toEqual([]);
      expect(run(`AVG({${name}}) = 0`, { Orders: {} })).toEqual([]);
    },
  );
  test.each(['constructor', 'toString', 'valueOf'])(
    'a calculated field named %s that aggregates is flagged',
    (name) => {
      const f = run(`AVG({${name}}) = 0`, { Orders: { [name]: 'sum({x})' } });
      expect(f).toHaveLength(1);
      expect(f[0].message).toContain(`applies AVG() to '${name}'`);
    },
  );
  test('a visual bound to a dataset named like an inherited property resolves nothing', () => {
    const visual = tableVisual({ dataset: 'constructor', condfmt: ['AVG({Metric}) = 0'] });
    const def = dashboard({
      datasets: ['Orders', 'constructor'],
      calculatedFields: [{ name: 'Metric', dataset: 'Orders', expression: 'sum({a})' }],
      sheets: [sheet({ visuals: [visual] })],
    });
    expect(CFQ_FORMAT_002.check(ctx(def))).toEqual([]);
  });
});

describe('CFQ-FORMAT-002 which datasets a visual resolves against', () => {
  const metric = [{ name: 'Metric', dataset: 'Orders', expression: 'sumIf({a}, {f})' }];
  const define = (visual: unknown) =>
    dashboard({
      datasets: ['Orders', 'Shipments', 'Returns'],
      calculatedFields: metric,
      sheets: [sheet({ visuals: [visual] })],
    });
  test('a visual bound to a dataset with no calculated fields falls back to no other dataset', () => {
    const visual = tableVisual({ dataset: 'Returns', condfmt: ['AVG({Metric}) = 0'] });
    expect(CFQ_FORMAT_002.check(ctx(define(visual)))).toEqual([]);
  });
  test('a visual bound to the dataset that defines the field is still flagged', () => {
    const visual = tableVisual({ dataset: 'Orders', condfmt: ['AVG({Metric}) = 0'] });
    expect(CFQ_FORMAT_002.check(ctx(define(visual)))).toHaveLength(1);
  });
  test('a visual that names no dataset still falls back to every dataset', () => {
    const visual = tableVisual({ condfmt: ['AVG({Metric}) = 0'] });
    delete visual.TableVisual.ChartConfiguration;
    expect(CFQ_FORMAT_002.check(ctx(define(visual)))).toHaveLength(1);
  });
});

describe('CFQ-FORMAT-002 aggregate calls over more than one bare reference', () => {
  const total = { Total: 'sum({sales})' };
  test.each([
    ['sum({Total} * 2) > 100', 'sum', 'Total', total],
    ['avg(ifelse({f} = 1, {Average Selling Price}, 0)) > 0', 'avg', ASP, { [ASP]: ASP_EXPR }],
    ['sumIf({x}, {Total} > 0)', 'sumIf', 'Total', total],
    ['max(sum({Total}, [{Region}])) > 0', 'max', 'Total', total],
  ])('must-flag: %s', (expression, func, field, fields) => {
    const f = run(expression, { Orders: fields });
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain(`applies ${func}() to '${field}'`);
  });
  test('a field read twice by one call is reported once', () => {
    const f = run('sum({Total} + {Total}) > 0', { Orders: total });
    expect(f).toHaveLength(1);
  });
  test('two calls over the same field are two findings', () => {
    expect(run('sum({Total}) > 0 or avg({Total}) > 0', { Orders: total })).toHaveLength(2);
  });
  test('must-not-flag: aggregate text in a string literal, and a call over physical columns only', () => {
    expect(run("{Status} = 'sum({Total})'", { Orders: total })).toEqual([]);
    expect(run('sum({Total} * 2) > 100', { Orders: { Other: 'sum({sales})' } })).toEqual([]);
    expect(run('avg(ifelse({f} = 1, {x}, 0)) > 0', { Orders: total })).toEqual([]);
  });
});

describe('CFQ-FORMAT-002 reads a field the way the expression grammar writes its name', () => {
  // This library writes the field a}b as {a\}b} and the field Dept\ as {Dept\\}.
  test('must-flag: an aggregate over {a\\}b}, a calculated field that aggregates', () => {
    const f = run('AVG({a\\}b}) = 0', { Orders: { 'a}b': 'sum({x})' } });
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain(
      "conditional-format expression 'AVG({a\\}b}) = 0' applies AVG() to 'a}b', whose calculated expression already aggregates (sum)",
    );
  });
  test('must-flag: an aggregate over {Dept\\\\}, a calculated field that aggregates', () => {
    const f = run('sum({Dept\\\\}) > 0', { Orders: { 'Dept\\': 'max({x})' } });
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain(
      "applies sum() to 'Dept\\', whose calculated expression already aggregates (max)",
    );
  });
  test('the suggested bare comparison writes the field with its escapes, so it reads back as that field', () => {
    expect(
      run('AVG({a\\}b}) = 0', { Orders: { 'a}b': 'sum({x})' } }).map((f) => f.message),
    ).toEqual([
      "conditional-format expression 'AVG({a\\}b}) = 0' applies AVG() to 'a}b', whose calculated expression already aggregates (sum); the service refuses nested aggregates, so compare the field bare: '{a\\}b} ...'",
    ]);
    expect(
      run('sum({Dept\\\\}) > 0', { Orders: { 'Dept\\': 'max({x})' } }).map((f) => f.message),
    ).toEqual([
      "conditional-format expression 'sum({Dept\\\\}) > 0' applies sum() to 'Dept\\', whose calculated expression already aggregates (max); the service refuses nested aggregates, so compare the field bare: '{Dept\\\\} ...'",
    ]);
  });
  test('must-not-flag: an aggregate named inside a comment; must-flag: a comment before the parenthesis of a call', () => {
    // QuickSight's expression grammar reads /* ... */, and // up to the end of its line, as a comment.
    const metric = { Metric: 'sum({x})' };
    expect(run('{Amount} > 0 // AVG({Metric}) = 0', { Orders: metric })).toEqual([]);
    expect(run('AVG/* bare */({Metric}) = 0', { Orders: metric })).toHaveLength(1);
  });
  test('must-not-flag: a calculated field whose only aggregate stands after a /* that never closes', () => {
    // This library ends a block comment only at */, so the text after a /* that never closes is part of it.
    const over = (metric: string) => run('AVG({Metric}) = 0', { Orders: { Metric: metric } });
    expect(over('{x} /* was sum({x})')).toEqual([]);
    expect(over('{x} /* was sum({x}) */')).toEqual([]);
    expect(over('sum({x}) /* note')).toHaveLength(1);
  });
});
