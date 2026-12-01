// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_FORMAT_003 } from '../../src/rules/format/CFQ-FORMAT-003';
import { ctx, dashboard, sheet, tableVisual } from './fixtures';

type Visuals = Array<{ [kind: string]: { [key: string]: unknown } }>;
type Wells = { [well: string]: { [key: string]: unknown[] } };

const body = (def: ReturnType<typeof dashboard>, s = 0, v = 0) =>
  (def.Sheets as Array<{ Visuals: Visuals }>)[s].Visuals[v];

const d = (expression: string) =>
  dashboard({
    calculatedFields: [{ name: 'Orders Total', dataset: 'Orders', expression: 'sum({Amount})' }],
    sheets: [
      sheet({
        visuals: [
          tableVisual({
            groupBy: ['Region'],
            values: [{ column: 'Amount', agg: 'SUM' }, { column: 'Orders Total' }],
            condfmt: [expression],
          }),
        ],
      }),
    ],
  });
const run = (expression: string) => CFQ_FORMAT_003.check(ctx(d(expression)));

describe('CFQ-FORMAT-003 per-record reads in an aggregated table', () => {
  test.each([
    ['{Region Color} = "x"', 'Region Color'],
    ['{Amount} > 0', 'Amount'],
    ['sum({Amount}) > 0 and {Region Color} = "x"', 'Region Color'],
    // The rule reads the text, never the parse tree, so how a keyword word is spelled changes nothing it reads.
    ['sum({Amount}) > 0 And {Region Color} = "x"', 'Region Color'],
    ['sum({Amount}) > 0 AND {Region Color} = "x"', 'Region Color'],
    ['sum({Amount}, [{Region}]) > 0', 'Amount'],
  ])('must-flag: %s reads {%s} outside an aggregate', (expression, field) => {
    const f = run(expression);
    expect(f).toHaveLength(1);
    expect(f[0].message).toBe(
      `conditional-format expression '${expression}' reads {${field}} outside an aggregate call, but in this aggregated TableVisual {${field}} is neither a group-by field nor a calculated field that aggregates`,
    );
  });
  test.each([
    '{Region} = "NA"',
    'sum({Amount}) > 0',
    '{Orders Total} > 0',
    'max(sum({Amount}, [{Region}])) > 0',
  ])('must-not-flag: %s', (expression) => expect(run(expression)).toEqual([]));
  test('a pivot is held to its Rows and Columns', () => {
    const def = d('{Region Color} = "x"');
    const visual = body(def);
    const table = visual.TableVisual;
    delete visual.TableVisual;
    const chart = table.ChartConfiguration as { FieldWells: Wells };
    const wells = chart.FieldWells.TableAggregatedFieldWells;
    chart.FieldWells = {
      PivotTableAggregatedFieldWells: { Rows: wells.GroupBy, Columns: [], Values: wells.Values },
    };
    visual.PivotTableVisual = table;
    const f = CFQ_FORMAT_003.check(ctx(def));
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('PivotTableVisual');
  });
  test('an unaggregated table is not held to the rule', () => {
    const visual = tableVisual({ unaggregated: true, condfmt: ['{Amount} > 0'] });
    const def = dashboard({ sheets: [sheet({ visuals: [visual] })] });
    expect(CFQ_FORMAT_003.check(ctx(def))).toEqual([]);
  });
  test('a 300-character reference is quoted cut in every place the message names it', () => {
    const f = run(`{${'x'.repeat(300)}} > 0`);
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toContain('x'.repeat(201));
  });
  test('a value under a Credentials key is never quoted', () => {
    const visual = tableVisual();
    visual.TableVisual.ConditionalFormatting = {
      ConditionalFormattingOptions: [
        { Cell: { FieldId: 'x', Credentials: { Expression: '{Secret} > 0' } } },
      ],
    };
    const def = dashboard({ sheets: [sheet({ visuals: [visual] })] });
    const f = CFQ_FORMAT_003.check(ctx(def));
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain("expression '<redacted>' reads {<redacted>}");
    expect(f[0].message).not.toContain('Secret');
  });
  test('conditional formats in a spelling the walk cannot read fail loudly', () => {
    const def = d('{Region} = "NA"');
    const visual = body(def).TableVisual;
    visual.conditionalFormatting = visual.ConditionalFormatting;
    delete visual.ConditionalFormatting;
    expect(CFQ_FORMAT_003.check(ctx(def))).toEqual([
      expect.objectContaining({
        path: '',
        message:
          'examined 0 of 1 visuals with conditional formatting; the rest are in a shape this rule does not read',
      }),
    ]);
  });
  test('an Expression key in a spelling the walk cannot read, inside a visual it does read, fails loudly', () => {
    const def = d('{Region} = "NA"');
    const options = body(def).TableVisual.ConditionalFormatting as {
      ConditionalFormattingOptions: Array<{ Cell: { TextFormat: { BackgroundColor: object } } }>;
    };
    options.ConditionalFormattingOptions[0].Cell.TextFormat.BackgroundColor = {
      Solid: { expression: '{Amount} > 0' },
    };
    expect(CFQ_FORMAT_003.check(ctx(def))).toEqual([
      expect.objectContaining({
        path: '',
        message:
          'read 0 of 1 conditional-format expressions; the rest are in a shape this rule does not read',
      }),
    ]);
  });
});

describe('CFQ-FORMAT-003 field wells the rule cannot read', () => {
  const chart = (def: ReturnType<typeof dashboard>) =>
    body(def).TableVisual.ChartConfiguration as { FieldWells: Wells };
  test('a table whose FieldWells hold neither the aggregated nor the unaggregated key fails loudly', () => {
    const def = d('{Amount} > 0');
    chart(def).FieldWells = {};
    expect(CFQ_FORMAT_003.check(ctx(def))).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/TableVisual',
        message:
          'cannot read the field wells of this TableVisual: they hold no TableAggregatedFieldWells or TableUnaggregatedFieldWells member, so its conditional-format expressions were not checked',
      }),
    ]);
  });
  test('a pivot without its aggregated key fails loudly', () => {
    const def = d('{Amount} > 0');
    const visual = body(def);
    visual.PivotTableVisual = visual.TableVisual;
    delete visual.TableVisual;
    expect(CFQ_FORMAT_003.check(ctx(def))).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/PivotTableVisual',
        message:
          'cannot read the field wells of this PivotTableVisual: they hold no PivotTableAggregatedFieldWells member, so its conditional-format expressions were not checked',
      }),
    ]);
  });
  test('a visual with no conditional-format expression has nothing left unchecked', () => {
    const def = d('{Amount} > 0');
    chart(def).FieldWells = {};
    body(def).TableVisual.ConditionalFormatting = {};
    expect(CFQ_FORMAT_003.check(ctx(def))).toEqual([]);
  });
  test('the unaggregated key is still skipped without a finding', () => {
    const def = d('{Amount} > 0');
    chart(def).FieldWells = { TableUnaggregatedFieldWells: { Values: [] } };
    expect(CFQ_FORMAT_003.check(ctx(def))).toEqual([]);
  });
});

describe('CFQ-FORMAT-003 names taken from the definition', () => {
  test.each(['constructor', 'toString', 'valueOf', '__proto__'])(
    'a physical column named %s reads the ordinary verdict',
    (name) => {
      const f = run(`{${name}} > 3`);
      expect(f).toHaveLength(1);
      expect(f[0].message).toContain(`reads {${name}} outside an aggregate call`);
      expect(run(`distinct_count({${name}}) > 3`)).toEqual([]);
    },
  );
  test('a visual kind named like an inherited property is an unknown kind', () => {
    const def = d('{Amount} > 0');
    const sheets = def.Sheets as Array<{ Visuals: Visuals }>;
    sheets[0].Visuals[0] = { constructor: sheets[0].Visuals[0].TableVisual };
    expect(CFQ_FORMAT_003.check(ctx(def))).toEqual([]);
  });
});

describe('CFQ-FORMAT-003 reads a field the way the expression grammar writes its name', () => {
  // This library writes the column Dept\ as {Dept\\} and the column a}b as {a\}b}.
  const grouped = (expression: string) =>
    CFQ_FORMAT_003.check(
      ctx(
        dashboard({
          sheets: [
            sheet({ visuals: [tableVisual({ groupBy: ['Dept\\'], condfmt: [expression] })] }),
          ],
        }),
      ),
    );
  const outside = (expression: string, written: string) =>
    `conditional-format expression '${expression}' reads {${written}} outside an aggregate call, but in this aggregated TableVisual {${written}} is neither a group-by field nor a calculated field that aggregates`;

  test('must-not-flag: {Dept\\\\} names the group-by column Dept\\', () => {
    expect(grouped('{Dept\\\\} = "x"')).toEqual([]);
  });
  test('must-flag: a column the visual does not group by, read beside it', () => {
    const expression = '{Dept\\\\} = "x" and {X} > 0';
    expect(grouped(expression).map((f) => f.message)).toEqual([outside(expression, 'X')]);
  });
  test('the message writes a name holding a closing brace with its escape', () => {
    const expression = '{a\\}b} > 0';
    expect(grouped(expression).map((f) => f.message)).toEqual([outside(expression, 'a\\}b')]);
  });
  test('must-not-flag: a column named only inside a comment is not read', () => {
    // QuickSight's expression grammar reads /* ... */, and // up to the end of its line, as a comment.
    expect(grouped('{Dept\\\\} = "x" // and {X} > 0')).toEqual([]);
    expect(grouped('{Dept\\\\} /* {X} */ = "x"')).toEqual([]);
  });
});

describe('CFQ-FORMAT-003 cost', () => {
  test('a chain of 20 calculated fields that each read the next one twice validates in linear time', () => {
    const size = 20;
    const calculatedFields = Array.from({ length: size }, (_, i) => ({
      name: `f${i}`,
      dataset: 'Orders',
      expression: i === size - 1 ? '{Amount} + 1' : `ifelse(isNull({f${i + 1}}), 0, {f${i + 1}})`,
    }));
    const visual = tableVisual({ groupBy: ['Region'], condfmt: ['{f0} > 0'] });
    const def = dashboard({ calculatedFields, sheets: [sheet({ visuals: [visual] })] });
    const started = Date.now();
    const f = CFQ_FORMAT_003.check(ctx(def));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(f).toHaveLength(1);
  });
});
