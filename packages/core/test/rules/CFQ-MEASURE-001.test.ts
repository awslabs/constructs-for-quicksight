// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_MEASURE_001 } from '../../src/rules/measure/CFQ-MEASURE-001';
import { ctx, dashboard, scatterVisual, sheet, tableVisual } from './fixtures';

type Json = { [key: string]: unknown };
interface Wells {
  Values: Array<{ NumericalMeasureField: unknown }>;
  [key: string]: unknown;
}
interface TableBody {
  ChartConfiguration: { FieldWells: { TableAggregatedFieldWells: Wells } };
}
type Sheets = Array<{ Visuals: Array<{ TableVisual: TableBody }> }>;

/** The first table visual of sheet `s`, visual `v`, read through its types. */
const body = (def: Json, s = 0, v = 0): TableBody =>
  (def.Sheets as Sheets)[s].Visuals[v].TableVisual;
const wellsOf = (def: Json): Wells =>
  body(def).ChartConfiguration.FieldWells.TableAggregatedFieldWells;

const FIELDS = {
  'Orders Total': 'sum({Amount})',
  'Orders Total Doubled': '{Orders Total} * 2',
  'Region Peak': 'maxOver({Amount}, [{Region}], PRE_AGG)',
};
const d = (column: string, agg?: string, override?: Record<string, string>, unaggregated = false) =>
  dashboard({
    calculatedFields: Object.entries({ ...FIELDS, ...override }).map(([name, expression]) => ({
      name,
      dataset: 'Orders',
      expression,
    })),
    sheets: [sheet({ visuals: [tableVisual({ values: [{ column, agg }], unaggregated })] })],
  });
const run = (...a: Parameters<typeof d>) => CFQ_MEASURE_001.check(ctx(d(...a)));
const WELLS_PATH =
  '/Sheets/0/Visuals/0/TableVisual/ChartConfiguration/FieldWells/TableAggregatedFieldWells';
const VALUE_PATH = `${WELLS_PATH}/Values/0/NumericalMeasureField`;
const refusal = (name: string, dataset = 'Orders') =>
  `measure '${name}' of dataset '${dataset}' has no AggregationFunction and is not a calculated ` +
  'field whose expression aggregates; the service refuses it';

describe('CFQ-MEASURE-001 measure aggregation', () => {
  test('must-flag: a physical column bound with no aggregation', () => {
    expect(run('Amount')).toEqual([
      expect.objectContaining({ path: VALUE_PATH, message: refusal('Amount') }),
    ]);
  });
  test('must-flag: a PRE_AGG window field', () => expect(run('Region Peak')).toHaveLength(1));
  test('must-flag: a level-aware aggregate and an unclosed call do not aggregate for the visual', () => {
    const levelAware = { 'Orders Total': 'sum({Amount}, [{Region}])' };
    expect(run('Orders Total', undefined, levelAware)).toHaveLength(1);
    expect(run('Orders Total', undefined, { 'Orders Total': 'sum({Amount}' })).toHaveLength(1);
  });
  test('must-not-flag: a summed column, a summing field, a field reading a summing field, an aggregate of a level-aware aggregate', () => {
    expect(run('Amount', 'SUM')).toEqual([]);
    expect(run('Orders Total')).toEqual([]);
    expect(run('Orders Total Doubled')).toEqual([]);
    expect(
      run('Orders Total', undefined, { 'Orders Total': 'max(sum({Amount}, [{Region}]))' }),
    ).toEqual([]);
  });
  // Any well key containing "Unaggregated" is skipped. The one unaggregated well that holds MeasureFields is the scatter plot's
  // Size (TableUnaggregatedFieldWells.Values holds UnaggregatedFields, which carry no NumericalMeasureField at all).
  test('must-not-flag: an unaggregated measure in ScatterPlotUnaggregatedFieldWells.Size', () => {
    const def = dashboard({
      sheets: [sheet({ visuals: [scatterVisual({ size: { column: 'Amount' } })] })],
    });
    expect(CFQ_MEASURE_001.check(ctx(def))).toEqual([]);
    // The same measure in a table's aggregated well is the refusal, so the skip is the well's doing, not the fixture's.
    expect(run('Amount')).toHaveLength(1);
  });
  test("must-not-flag: the table fixture's unaggregated well carries no NumericalMeasureField to read", () =>
    expect(run('Amount', undefined, undefined, true)).toEqual([]));
  test('must-flag: a column named after an inherited property yields the finding, never a throw', () => {
    // `fields[dataset]` has no prototype and the lookup is an own-member read, so `constructor` and `toString` are columns with no
    // calculated field of that name; the first draft's `name in own` found Object.prototype's functions and handed one to the
    // expression reader.
    expect(run('constructor')).toEqual([
      expect.objectContaining({ path: VALUE_PATH, message: refusal('constructor') }),
    ]);
    expect(run('toString')).toEqual([
      expect.objectContaining({ path: VALUE_PATH, message: refusal('toString') }),
    ]);
    // A calculated field whose expression reads `{toString}` resolves the reference as an own entry only: no such field, so the
    // measure reading that field does not aggregate and is refused, with no throw along the way.
    expect(run('Reads Proto', undefined, { 'Reads Proto': '{toString} * 2' })).toEqual([
      expect.objectContaining({ path: VALUE_PATH, message: refusal('Reads Proto') }),
    ]);
    // And a field NAMED constructor that aggregates is still an own entry that aggregates.
    expect(run('constructor', undefined, { constructor: 'sum({Amount})' })).toEqual([]);
    // A dataset with NO calculated fields: the first draft fell back to a plain `{}` there, whose inherited `constructor` the
    // `in` test found and handed to the expression reader (a TypeError, not a finding).
    const noFields = dashboard({
      sheets: [sheet({ visuals: [tableVisual({ values: [{ column: 'constructor' }] })] })],
    });
    expect(CFQ_MEASURE_001.check(ctx(noFields))).toEqual([
      expect.objectContaining({ path: VALUE_PATH, message: refusal('constructor') }),
    ]);
  });
  test('a measure in a spelling the read cannot reach is reported at its own pointer', () => {
    const def = d('Amount', 'SUM');
    const wells = wellsOf(def);
    // The property spelling the walk cannot read is outside the well's type on purpose, so the assignment goes through unknown.
    (wells as { Values: unknown }).Values = wells.Values.map(
      (v: { NumericalMeasureField: unknown }) => ({
        numericalMeasureField: v.NumericalMeasureField,
      }),
    );
    expect(CFQ_MEASURE_001.check(ctx(def))).toEqual([
      expect.objectContaining({
        path: `${WELLS_PATH}/Values/0/numericalMeasureField`,
        message:
          "a NumericalMeasureField spelled 'numericalMeasureField' at this path is in a shape this rule does not read",
      }),
    ]);
  });
  test('must-not-flag: a NumericalMeasureField member whose value is undefined is no measure to either count', () => {
    // An in-memory definition can hold an undefined member that JSON.stringify drops; the written definition and the in-memory
    // one must read the same, so the census counts object-valued members only, as the read does.
    const def = d('Amount', 'SUM');
    const wells = wellsOf(def);
    (wells as { Values: unknown }).Values = [
      ...wells.Values,
      {
        NumericalMeasureField: undefined,
        CategoricalMeasureField: {
          FieldId: 'Region.cnt',
          Column: { DataSetIdentifier: 'Orders', ColumnName: 'Region' },
          AggregationFunction: 'COUNT',
        },
      },
    ];
    expect(CFQ_MEASURE_001.check(ctx(def))).toEqual([]);
  });
  test('a very long column name is cut in the message', () => {
    const findings = run('x'.repeat(300));
    expect(findings).toHaveLength(1);
    expect(findings[0].message).not.toContain('x'.repeat(201));
    expect(findings[0].message).toContain('x'.repeat(190) + "...' of dataset 'Orders'");
  });
  test('a measure under a Credentials key is never quoted', () => {
    const def = d('Amount', 'SUM');
    wellsOf(def).Credentials = {
      NumericalMeasureField: {
        FieldId: 'secret.val',
        Column: { DataSetIdentifier: 'SecretSet', ColumnName: 'SecretColumn' },
      },
    };
    const findings = CFQ_MEASURE_001.check(ctx(def));
    expect(findings).toHaveLength(1);
    expect(findings[0].message).toBe(refusal('<redacted>', '<redacted>'));
  });
  test("a measure named after another dataset's aggregating field is still flagged", () => {
    const def = dashboard({
      datasets: ['Orders', 'Shipments'],
      calculatedFields: [
        { name: 'Shipped Total', dataset: 'Shipments', expression: 'sum({Units})' },
      ],
      sheets: [sheet({ visuals: [tableVisual({ values: [{ column: 'Shipped Total' }] })] })],
    });
    expect(CFQ_MEASURE_001.check(ctx(def))).toEqual([
      expect.objectContaining({ path: VALUE_PATH, message: refusal('Shipped Total') }),
    ]);
  });
});
