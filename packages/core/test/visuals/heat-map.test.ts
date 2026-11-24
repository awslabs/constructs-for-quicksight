// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg, FieldRef } from '../../src/builders/field-ref';
import { QsHeatMap } from '../../src/visuals/heatmap';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const sales: FieldAgg = {
  column: 'sales',
  agg: 'SUM',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('definition snapshot: row sort, date columns, three-color gradient with explicit data values', () => {
  const v = new QsHeatMap({
    title: 'Heat',
    datasetId: 'DS',
    rowColumn: 'region',
    columnColumn: 'month',
    value: sales,
    sortBy: 'region',
    columnDateGranularity: 'MONTH',
    colorScale: ['#DE3B00', '#F7E65A', '#2CAD00'],
    colorDataValues: [0, 50, 100],
    visualId: 'hm-8',
  }).toVisual(ctx);
  expect(v).toEqual({
    heatMapVisual: {
      visualId: 'hm-8',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Heat\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          heatMapAggregatedFieldWells: {
            rows: [
              { categoricalDimensionField: { fieldId: 'region.row.8', column: col('region') } },
            ],
            columns: [
              {
                dateDimensionField: {
                  fieldId: 'month.col.8',
                  column: col('month'),
                  dateGranularity: 'MONTH',
                  hierarchyId: 'month',
                },
              },
            ],
            values: [
              {
                numericalMeasureField: {
                  fieldId: 'sales.val.8',
                  column: col('sales'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                },
              },
            ],
          },
        },
        sortConfiguration: {
          heatMapRowSort: [{ fieldSort: { fieldId: 'region.row.8', direction: 'DESC' } }],
          heatMapColumnSort: undefined,
        },
        legend: { visibility: 'VISIBLE' },
        dataLabels: { visibility: 'VISIBLE' },
        tooltip: { tooltipVisibility: 'VISIBLE' },
        colorScale: {
          colorFillType: 'GRADIENT',
          colors: [
            { color: '#DE3B00', dataValue: 0 },
            { color: '#F7E65A', dataValue: 50 },
            { color: '#2CAD00', dataValue: 100 },
          ],
        },
      },
      actions: [],
      columnHierarchies: [{ dateTimeHierarchy: { hierarchyId: 'month' } }],
    },
  });
});

test('refusals: a data-value list that does not match the color list, a sortBy outside the wells, a tooltip field outside the wells', () => {
  const base = {
    title: 'H',
    datasetId: 'DS',
    rowColumn: 'r',
    columnColumn: 'c',
    value: sales,
    sortBy: 'r',
    visualId: 'hm-9',
  };
  expect(
    () => new QsHeatMap({ ...base, colorScale: ['#000000', '#FFFFFF'], colorDataValues: [0] }),
  ).toThrow(/colorDataValues has 1 entries for 2 colors; give one data value per color or none/);
  expect(() => new QsHeatMap({ ...base, sortBy: 'elsewhere' })).toThrow(
    /sortBy 'elsewhere' is not in the field wells \["c","r","sales"\]/,
  );
  expect(() => new QsHeatMap({ ...base, tooltipFields: [{ fieldId: 'other' }] })).toThrow(
    /tooltip field 'other' is not in the field wells/,
  );
});

test('sort by the value goes to the column sort; a pre-aggregated value has no aggregation; tooltip ids resolve', () => {
  const v = new QsHeatMap({
    title: 'x',
    datasetId: 'DS',
    rowColumn: 'r',
    columnColumn: 'c',
    value: { ...sales, agg: '' },
    sortBy: 'sales',
    tooltipFields: [{ fieldId: 'c' }],
    visualId: 'hm-1',
  }).toVisual(ctx).heatMapVisual!;
  expect(v.chartConfiguration!.sortConfiguration).toEqual({
    heatMapRowSort: undefined,
    heatMapColumnSort: [{ fieldSort: { fieldId: 'sales.val.1', direction: 'DESC' } }],
  });
  expect(
    v.chartConfiguration!.fieldWells!.heatMapAggregatedFieldWells!.values![0].numericalMeasureField!
      .aggregationFunction,
  ).toBeUndefined();
  expect(
    v.chartConfiguration!.tooltip!.fieldBasedTooltip!.tooltipFields![0].fieldTooltipItem!.fieldId,
  ).toBe('c.col.1');
  expect(v.chartConfiguration!.colorScale).toBeUndefined();
  expect(v.columnHierarchies).toEqual([]);
});

type HeatExtras = Partial<ConstructorParameters<typeof QsHeatMap>[0]>;
const heat = (extra: HeatExtras) =>
  new QsHeatMap({
    title: 'Heat',
    datasetId: 'DS',
    rowColumn: 'r',
    columnColumn: 'c',
    value: sales,
    sortBy: 'r',
    visualId: 'hm-7',
    ...extra,
  });
const configOf = (extra: HeatExtras) =>
  heat(extra).toVisual(ctx).heatMapVisual!.chartConfiguration!;
const wellsOf = (extra: HeatExtras) => configOf(extra).fieldWells!.heatMapAggregatedFieldWells!;
const customer = new FieldRef({
  name: 'customer',
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
});

test('two wells over one column get distinct field ids by role', () => {
  const same = wellsOf({ rowColumn: 'c', columnColumn: 'c', sortBy: '' });
  expect(same.rows![0].categoricalDimensionField!.fieldId).toBe('c.row.7');
  expect(same.columns![0].categoricalDimensionField!.fieldId).toBe('c.col.7');
  const overValue = wellsOf({
    rowColumn: 'customer',
    value: customer.distinctCount(),
    sortBy: '',
  });
  expect(overValue.rows![0].categoricalDimensionField!.fieldId).toBe('customer.row.7');
  expect(overValue.values![0].categoricalMeasureField!.fieldId).toBe('customer.val.7');
});

test('a sort or tooltip naming a column that fills two wells is refused; the field id works', () => {
  const twice = { rowColumn: 'customer', value: customer.distinctCount() };
  expect(() => heat({ ...twice, sortBy: 'customer' })).toThrow(
    "QsHeatMap 'Heat': sortBy 'customer' is both the row and the value; name the field id (give the visual an explicit visualId and use 'customer.row.<tail>' or 'customer.val.<tail>')",
  );
  expect(() => heat({ ...twice, sortBy: '', tooltipFields: [{ fieldId: 'customer' }] })).toThrow(
    /tooltip field 'customer' is both the row and the value; name the field id/,
  );
  expect(() => heat({ rowColumn: 'c', sortBy: 'c' })).toThrow(
    /sortBy 'c' is both the row and the column; name the field id/,
  );
  const byValueId = configOf({ ...twice, sortBy: 'customer.val.7' }).sortConfiguration!;
  expect(byValueId).toEqual({
    heatMapRowSort: undefined,
    heatMapColumnSort: [{ fieldSort: { fieldId: 'customer.val.7', direction: 'DESC' } }],
  });
  const byRowId = configOf({ ...twice, sortBy: 'customer.row.7' }).sortConfiguration!;
  expect(byRowId.heatMapRowSort).toEqual([
    { fieldSort: { fieldId: 'customer.row.7', direction: 'DESC' } },
  ]);
  const tip = configOf({ ...twice, sortBy: '', tooltipFields: [{ fieldId: 'customer.row.7' }] });
  expect(tip.tooltip!.fieldBasedTooltip!.tooltipFields![0].fieldTooltipItem!.fieldId).toBe(
    'customer.row.7',
  );
  expect(() => heat({ ...twice, sortBy: 'customer.val.9' })).toThrow(/is not in the field wells/);
});

test('the measure keeps the kind FieldRef decided: a STRING count is categorical, a DECIMAL sum is numerical', () => {
  const first = (value: FieldAgg) => wellsOf({ value, sortBy: '' }).values![0];
  const counted = first(customer.count());
  expect(counted.numericalMeasureField).toBeUndefined();
  expect(counted.categoricalMeasureField).toMatchObject({
    fieldId: 'customer.val.7',
    aggregationFunction: 'COUNT',
  });
  const summed = first(sales);
  expect(summed.categoricalMeasureField).toBeUndefined();
  expect(summed.numericalMeasureField).toMatchObject({
    aggregationFunction: { simpleNumericalAggregation: 'SUM' },
  });
});

test('colorScale takes two or three uppercase #RRGGBB colors', () => {
  expect(() => heat({ colorScale: ['#000000'] })).toThrow(
    "QsHeatMap 'Heat': colorScale needs 2 or 3 colors, got 1",
  );
  expect(() => heat({ colorScale: ['#000000', '#111111', '#222222', '#333333'] })).toThrow(
    /colorScale needs 2 or 3 colors, got 4/,
  );
  expect(() => heat({ colorScale: ['#000000', '#de3b00'] })).toThrow(
    /colorScale\[1\] '#de3b00' must match #RRGGBB with uppercase hex digits/,
  );
  expect(() => heat({ colorScale: ['#000000', '#FFFFFF'] })).not.toThrow();
  expect(() => heat({ colorScale: ['#000000', '#888888', '#FFFFFF'] })).not.toThrow();
  expect(configOf({ colorScale: [] }).colorScale).toBeUndefined();
});
