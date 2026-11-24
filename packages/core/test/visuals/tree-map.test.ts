// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { Formats } from '../../src/visuals/formats';
import { QsTreeMap } from '../../src/visuals/treemap';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const size: FieldAgg = {
  column: 'sales',
  agg: 'SUM',
  fmt: Formats.CURRENCY_USD,
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};
const color: FieldAgg = {
  column: 'margin',
  agg: 'AVERAGE',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('definition snapshot: groups, formatted size, unformatted color, sorted by size', () => {
  const v = new QsTreeMap({
    title: 'Tree',
    datasetId: 'DS',
    groupByColumn: 'brand',
    size,
    color,
    sortBy: 'sales',
    visualId: 'tm-6',
  }).toVisual(ctx);
  expect(v).toEqual({
    treeMapVisual: {
      visualId: 'tm-6',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Tree\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          treeMapAggregatedFieldWells: {
            groups: [
              { categoricalDimensionField: { fieldId: 'brand.grp.6', column: col('brand') } },
            ],
            sizes: [
              {
                numericalMeasureField: {
                  fieldId: 'sales.size.6',
                  column: col('sales'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                  formatConfiguration: Formats.CURRENCY_USD,
                },
              },
            ],
            colors: [
              {
                numericalMeasureField: {
                  fieldId: 'margin.color.6',
                  column: col('margin'),
                  aggregationFunction: { simpleNumericalAggregation: 'AVERAGE' },
                },
              },
            ],
          },
        },
        sortConfiguration: {
          treeMapSort: [{ fieldSort: { fieldId: 'sales.size.6', direction: 'DESC' } }],
        },
        dataLabels: { visibility: 'VISIBLE', overlap: 'DISABLE_OVERLAP' },
        tooltip: { tooltipVisibility: 'VISIBLE', selectedTooltipType: 'DETAILED' },
        colorScale: {
          colorFillType: 'GRADIENT',
          colors: [{ color: '#2CAF48' }, { color: '#DE3B00' }],
        },
      },
      actions: [],
      columnHierarchies: [],
    },
  });
});

test('a categorical size is a CategoricalMeasureField and colors stay empty without a color', () => {
  const skus: FieldAgg = {
    column: 'sku',
    agg: 'DISTINCT_COUNT',
    categorical: true,
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  };
  const w = new QsTreeMap({
    title: 'x',
    datasetId: 'DS',
    groupByColumn: 'brand',
    size: skus,
    sortBy: 'sku',
    showDataLabels: false,
    visualId: 'tm-1',
  }).toVisual(ctx).treeMapVisual!.chartConfiguration!;
  expect(w.fieldWells!.treeMapAggregatedFieldWells!.sizes![0]).toEqual({
    categoricalMeasureField: {
      fieldId: 'sku.size.1',
      column: col('sku'),
      aggregationFunction: 'DISTINCT_COUNT',
    },
  });
  expect(w.fieldWells!.treeMapAggregatedFieldWells!.colors).toEqual([]);
  expect(w.dataLabels!.visibility).toBe('HIDDEN');
});

test('sortBy maps to the group, size or color field id; every other value is refused', () => {
  const sortId = (sortBy: string) =>
    new QsTreeMap({
      title: 'x',
      datasetId: 'DS',
      groupByColumn: 'brand',
      size,
      color,
      sortBy,
      visualId: 'tm-2',
    }).toVisual(ctx).treeMapVisual!.chartConfiguration!.sortConfiguration!.treeMapSort![0]
      .fieldSort!.fieldId;
  // the group column maps to the group field id, which is in a well
  expect(sortId('brand')).toBe('brand.grp.2');
  expect(sortId('sales')).toBe('sales.size.2');
  expect(sortId('margin')).toBe('margin.color.2');
  // the wells rule of the base class: one message shape on every visual
  expect(
    () =>
      new QsTreeMap({ title: 'T', datasetId: 'DS', groupByColumn: 'brand', size, sortBy: 'nope' }),
  ).toThrow(/^QsTreeMap 'T': sortBy 'nope' is not in the field wells \["brand","sales"\]$/);
});

test('the color well keeps the aggregate it was given: a COUNT of a text column is categorical, a raw field is not re-aggregated', () => {
  const skuCount: FieldAgg = {
    column: 'sku',
    agg: 'COUNT',
    categorical: true,
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  };
  const counted = new QsTreeMap({
    title: 'x',
    datasetId: 'DS',
    groupByColumn: 'brand',
    size,
    color: skuCount,
    sortBy: 'sales',
    visualId: 'tm-3',
  }).toVisual(ctx).treeMapVisual!.chartConfiguration!;
  expect(counted.fieldWells!.treeMapAggregatedFieldWells!.colors![0]).toEqual({
    categoricalMeasureField: {
      fieldId: 'sku.color.3',
      column: col('sku'),
      aggregationFunction: 'COUNT',
    },
  });
  const raw = new QsTreeMap({
    title: 'x',
    datasetId: 'DS',
    groupByColumn: 'brand',
    size,
    color: { ...color, agg: '' },
    sortBy: 'sales',
    visualId: 'tm-4',
  }).toVisual(ctx).treeMapVisual!.chartConfiguration!;
  expect(raw.fieldWells!.treeMapAggregatedFieldWells!.colors![0].numericalMeasureField).toEqual({
    fieldId: 'margin.color.4',
    column: col('margin'),
  });
});

test('a sortBy that names more than one well is refused, so the sort field is never chosen by position', () => {
  expect(
    () =>
      new QsTreeMap({
        title: 'T',
        datasetId: 'DS',
        groupByColumn: 'sales',
        size,
        sortBy: 'sales',
      }),
  ).toThrow(/sortBy 'sales' names more than one well/);
  expect(
    () =>
      new QsTreeMap({
        title: 'T',
        datasetId: 'DS',
        groupByColumn: 'brand',
        size,
        color: { ...color, column: 'sales' },
        sortBy: 'sales',
      }),
  ).toThrow(/sortBy 'sales' names more than one well/);
});

test('the color gradient defaults to green then orange, and gradientColors replaces it', () => {
  const scale = (extra: { gradientColors?: string[] }) =>
    new QsTreeMap({
      title: 'T',
      datasetId: 'DS',
      groupByColumn: 'brand',
      size,
      sortBy: 'sales',
      visualId: 'tm-7',
      ...extra,
    }).toVisual(ctx).treeMapVisual!.chartConfiguration!.colorScale;
  expect(scale({})).toEqual({
    colorFillType: 'GRADIENT',
    colors: [{ color: '#2CAF48' }, { color: '#DE3B00' }],
  });
  expect(scale({ gradientColors: ['#112233', '#aabbcc', '#445566'] })).toEqual({
    colorFillType: 'GRADIENT',
    colors: [{ color: '#112233' }, { color: '#AABBCC' }, { color: '#445566' }],
  });
});

test('gradientColors with fewer than two or more than three stops, or a non-hex stop, is refused by name', () => {
  const build = (gradientColors: string[]) =>
    new QsTreeMap({
      title: 'T',
      datasetId: 'DS',
      groupByColumn: 'brand',
      size,
      sortBy: 'sales',
      gradientColors,
    });
  expect(() => build(['#112233'])).toThrow(
    /QsTreeMap 'T': gradientColors needs two or three colors/,
  );
  expect(() => build(['#111111', '#222222', '#333333', '#444444'])).toThrow(
    /gradientColors needs two or three colors/,
  );
  expect(() => build(['#112233', 'green'])).toThrow(/QsTreeMap 'T': gradientColors\[1\] 'green'/);
});
