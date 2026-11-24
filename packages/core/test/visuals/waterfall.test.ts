// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { SortDirection } from '../../src/generated';
import { QsWaterfall } from '../../src/visuals/charts';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const delta: FieldAgg = {
  column: 'delta',
  agg: 'SUM',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('definition snapshot: stages sorted by a per-stage order column', () => {
  const v = new QsWaterfall({
    title: 'Bridge',
    datasetId: 'DS',
    category: 'stage',
    value: delta,
    sortColumn: 'stage_order',
    sortAgg: 'MIN',
    sortDir: SortDirection.ASC,
    visualId: 'wf-2',
  }).toVisual(ctx);
  // toStrictEqual: an undefined member counts, so a misspelled or dropped key fails here
  expect(v).toStrictEqual({
    waterfallVisual: {
      visualId: 'wf-2',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Bridge\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          waterfallChartAggregatedFieldWells: {
            categories: [
              { categoricalDimensionField: { fieldId: 'stage.grp.2', column: col('stage') } },
            ],
            values: [
              {
                numericalMeasureField: {
                  fieldId: 'delta.val.2',
                  column: col('delta'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                  formatConfiguration: undefined,
                },
              },
            ],
            breakdowns: [],
          },
        },
        sortConfiguration: {
          categorySort: [
            {
              columnSort: {
                sortBy: col('stage_order'),
                direction: 'ASC',
                aggregationFunction: {
                  numericalAggregationFunction: { simpleNumericalAggregation: 'MIN' },
                },
              },
            },
          ],
        },
        dataLabels: { visibility: 'VISIBLE' },
        waterfallChartOptions: { totalBarLabel: 'Total' },
        legend: { visibility: 'VISIBLE', position: 'BOTTOM' },
      },
      actions: [],
      columnHierarchies: [],
    },
  });
});

test('no sort means no sortConfiguration; sortBy must be the category or the value', () => {
  const v = new QsWaterfall({
    title: 'x',
    datasetId: 'DS',
    category: 'stage',
    value: delta,
    dataLabels: false,
    totalsLabel: 'Net',
    visualId: 'wf-1',
  }).toVisual(ctx).waterfallVisual!.chartConfiguration!;
  expect(v.sortConfiguration).toBeUndefined();
  expect(v.dataLabels).toEqual({ visibility: 'HIDDEN' });
  expect(v.waterfallChartOptions).toEqual({ totalBarLabel: 'Net' });
  expect(
    new QsWaterfall({
      title: 'x',
      datasetId: 'DS',
      category: 'stage',
      value: delta,
      sortBy: 'delta',
      visualId: 'wf-3',
    }).toVisual(ctx).waterfallVisual!.chartConfiguration!.sortConfiguration!.categorySort![0]
      .fieldSort!.fieldId,
  ).toBe('delta.val.3');
});

test('refusals: bad direction, two sorts, half a column sort, unknown aggregation, sortBy outside the wells', () => {
  const base = { title: 'W', datasetId: 'DS', category: 'stage', value: delta };
  expect(() => new QsWaterfall({ ...base, sortDir: 'UP' as SortDirection })).toThrow(
    /sortDir 'UP' is not one of/,
  );
  expect(
    () => new QsWaterfall({ ...base, sortBy: 'stage', sortColumn: 'o', sortAgg: 'MIN' }),
  ).toThrow(/two different sorts; pass one of them/);
  expect(() => new QsWaterfall({ ...base, sortColumn: 'o' })).toThrow(
    /sortColumn and sortAgg go together/,
  );
  expect(() => new QsWaterfall({ ...base, sortColumn: 'o', sortAgg: 'MODE' })).toThrow(
    /sortAgg 'MODE' is not one of/,
  );
  // the base class's one message shape, naming the title and the hint
  expect(() => new QsWaterfall({ ...base, sortBy: 'elsewhere' })).toThrow(
    /^QsWaterfall 'W': sortBy 'elsewhere' is not in the field wells \["delta","stage"\]; sort by any other dataset column with sortColumn and sortAgg$/,
  );
  // the shared check runs at construction, with the same words as the bar chart's
  expect(() => new QsWaterfall({ ...base, sortAgg: 'SUM' })).toThrow(
    /^QsWaterfall 'W': sortColumn and sortAgg go together \(sortColumn=undefined, sortAgg="SUM"\)\.$/,
  );
  expect(() => new QsWaterfall({ ...base, sortColumn: '', sortAgg: 'SUM' })).toThrow(
    /sortColumn and sortAgg go together \(sortColumn="", sortAgg="SUM"\)/,
  );
});

test('field ids: the value honors its fieldId, and a category column used as the value is refused by name', () => {
  const base = { title: 'W', datasetId: 'DS', category: 'stage', visualId: 'wf-4' };
  const named = { ...delta, fieldId: 'delta_total' };
  const cfg = new QsWaterfall({ ...base, value: named, sortBy: 'delta_total' }).toVisual(ctx)
    .waterfallVisual!.chartConfiguration!;
  expect(
    cfg.fieldWells!.waterfallChartAggregatedFieldWells!.values![0].numericalMeasureField!.fieldId,
  ).toBe('delta_total');
  expect(cfg.sortConfiguration!.categorySort![0].fieldSort!.fieldId).toBe('delta_total');
  const stageValue: FieldAgg = { ...delta, column: 'stage', categorical: true, agg: 'COUNT' };
  expect(() => new QsWaterfall({ ...base, value: stageValue, sortBy: 'stage' })).toThrow(
    /^QsWaterfall 'W': sortBy 'stage' is both a category and a value; name the field id$/,
  );
  // named by its fieldId, the value no longer shares the category's name
  const byCategory = new QsWaterfall({
    ...base,
    value: { ...stageValue, fieldId: 'stage_n' },
    sortBy: 'stage',
  }).toVisual(ctx).waterfallVisual!.chartConfiguration!;
  expect(byCategory.sortConfiguration!.categorySort![0].fieldSort!.fieldId).toBe('stage.grp.4');
  expect(() => new QsWaterfall({ ...base, value: { ...delta, fieldId: '' } })).toThrow(
    /column 'delta' has an empty fieldId/,
  );
});

test('the category kind follows categoryColumnType; the categorical default stays', () => {
  const base = { title: 'W', datasetId: 'DS', category: 'month', value: delta, visualId: 'wf-6' };
  const built = (extra: { categoryColumnType?: ColumnType; categoryGranularity?: string }) =>
    new QsWaterfall({ ...base, ...extra }).toVisual(ctx).waterfallVisual!;
  const category = (extra: { categoryColumnType?: ColumnType; categoryGranularity?: string }) =>
    built(extra).chartConfiguration!.fieldWells!.waterfallChartAggregatedFieldWells!.categories![0];
  expect(category({})).toStrictEqual({
    categoricalDimensionField: { fieldId: 'month.grp.6', column: col('month') },
  });
  expect(built({}).columnHierarchies).toStrictEqual([]);
  expect(category({ categoryColumnType: ColumnType.INTEGER })).toStrictEqual({
    numericalDimensionField: { fieldId: 'month.grp.6', column: col('month') },
  });
  expect(
    category({ categoryColumnType: ColumnType.DATETIME, categoryGranularity: 'MONTH' }),
  ).toStrictEqual({
    dateDimensionField: {
      fieldId: 'month.cat.6',
      column: col('month'),
      dateGranularity: 'MONTH',
      hierarchyId: 'month',
    },
  });
  expect(built({ categoryColumnType: ColumnType.DATETIME }).columnHierarchies).toStrictEqual([
    { dateTimeHierarchy: { hierarchyId: 'month' } },
  ]);
  expect(
    category({ categoryColumnType: ColumnType.STRING }).categoricalDimensionField,
  ).toBeDefined();
});
