// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { Formats } from '../../src/visuals/formats';
import { QsLineChart } from '../../src/visuals/charts';
import { LineChartLineStyle, LineChartType, SortDirection } from '../../src/generated';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const cost: FieldAgg = {
  column: 'cost',
  agg: 'SUM',
  fmt: Formats.CURRENCY_USD,
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};
const clicks: FieldAgg = {
  column: 'clicks',
  agg: 'SUM',
  colType: ColumnType.INTEGER,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('definition snapshot: weekly line chart with two measures sorted by the category', () => {
  const v = new QsLineChart({
    title: 'Spend & Clicks',
    datasetId: 'DS',
    categoryColumn: 'date',
    values: [cost, clicks],
    sortBy: 'date',
    sortDir: SortDirection.ASC,
    visualId: 'ln-3',
  }).toVisual(ctx);
  // toStrictEqual: an undefined member counts, so a misspelled or dropped key fails here
  expect(v).toStrictEqual({
    lineChartVisual: {
      visualId: 'ln-3',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Spend &amp; Clicks\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          lineChartAggregatedFieldWells: {
            category: [
              {
                dateDimensionField: {
                  fieldId: 'date.cat.3',
                  column: col('date'),
                  dateGranularity: 'WEEK',
                  hierarchyId: 'date',
                },
              },
            ],
            values: [
              {
                numericalMeasureField: {
                  fieldId: 'cost.val.3',
                  column: col('cost'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                  formatConfiguration: Formats.CURRENCY_USD,
                },
              },
              {
                numericalMeasureField: {
                  fieldId: 'clicks.val.3',
                  column: col('clicks'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                  formatConfiguration: undefined,
                },
              },
            ],
            colors: [],
          },
        },
        sortConfiguration: {
          categorySort: [{ fieldSort: { fieldId: 'date.cat.3', direction: 'ASC' } }],
        },
        dataLabels: { visibility: 'HIDDEN' },
        tooltip: { tooltipVisibility: 'VISIBLE' },
        typeProp: undefined, // LineChartConfiguration.Type is typeProp in the generated model
        legend: { visibility: 'VISIBLE', position: 'BOTTOM', width: undefined },
        xAxisDisplayOptions: undefined,
        series: undefined,
        visualPalette: undefined,
      },
      actions: [],
      columnHierarchies: [{ dateTimeHierarchy: { hierarchyId: 'date' } }],
    },
  });
});

test('categorical category, colors column, scrollbar, tooltip fields and series options', () => {
  const v = new QsLineChart({
    title: 'x',
    datasetId: 'DS',
    categoryColumn: 'brand',
    isCategoricalCategory: true,
    values: [cost],
    sortBy: 'cost',
    colorsColumn: 'channel',
    scrollbarRange: { fromPercent: 0, toPercent: 50 },
    tooltipFields: [{ fieldId: 'cost', label: 'Spend' }, { fieldId: 'channel' }],
    seriesOptions: {
      Web: { lineStyle: LineChartLineStyle.DASHED, color: '#1F77B4', width: '2px' },
      Store: { color: '#FF7F0E' },
    },
    visualId: 'ln-4',
  }).toVisual(ctx).lineChartVisual!;
  const cfg = v.chartConfiguration!;
  expect(cfg.fieldWells!.lineChartAggregatedFieldWells!.category).toEqual([
    { categoricalDimensionField: { fieldId: 'brand.grp.4', column: col('brand') } },
  ]);
  expect(cfg.fieldWells!.lineChartAggregatedFieldWells!.colors).toEqual([
    { categoricalDimensionField: { fieldId: 'channel.color.4', column: col('channel') } },
  ]);
  expect(cfg.sortConfiguration!.categorySort![0].fieldSort!.fieldId).toBe('cost.val.4');
  expect(cfg.xAxisDisplayOptions).toEqual({
    scrollbarOptions: {
      visibility: 'VISIBLE',
      visibleRange: { percentRange: { fromProp: 0, to: 50 } }, // the generated From member is fromProp
    },
  });
  // every tooltip field resolves to a well's field id; an unknown one is refused below
  expect(cfg.tooltip).toEqual({
    tooltipVisibility: 'VISIBLE',
    selectedTooltipType: 'BASIC',
    fieldBasedTooltip: {
      aggregationVisibility: 'HIDDEN',
      tooltipTitleType: 'PRIMARY_VALUE',
      tooltipFields: [
        { fieldTooltipItem: { fieldId: 'cost.val.4', label: 'Spend', visibility: 'VISIBLE' } },
        { fieldTooltipItem: { fieldId: 'channel.color.4', visibility: 'VISIBLE' } },
      ],
    },
  });
  expect(cfg.series).toEqual([
    {
      dataFieldSeriesItem: {
        axisBinding: 'PRIMARY_YAXIS',
        fieldId: 'channel.color.4',
        fieldValue: 'Web',
        settings: { lineStyleSettings: { lineStyle: 'DASHED', lineWidth: '2px' } },
      },
    },
  ]);
  expect(cfg.visualPalette).toEqual({
    colorMap: [
      { element: { fieldId: 'channel.color.4', fieldValue: 'Web' }, color: '#1F77B4' },
      { element: { fieldId: 'channel.color.4', fieldValue: 'Store' }, color: '#FF7F0E' },
    ],
  });
  expect(v.columnHierarchies).toEqual([]);
});

test('series option refusals', () => {
  const base = { title: 'L', datasetId: 'DS', categoryColumn: 'd', values: [cost], sortBy: 'd' };
  expect(() => new QsLineChart({ ...base, seriesOptions: { A: { color: '#FFFFFF' } } })).toThrow(
    /colorsColumn is required when seriesOptions is passed/,
  );
  expect(() => new QsLineChart({ ...base, colorsColumn: 'c', seriesOptions: { A: {} } })).toThrow(
    /empty seriesOptions entry/,
  );
  expect(
    () =>
      new QsLineChart({ ...base, colorsColumn: 'c', seriesOptions: { A: { color: '#ffffff' } } }),
  ).toThrow(/#RRGGBB with uppercase hex digits/);
  expect(
    () => new QsLineChart({ ...base, colorsColumn: 'c', seriesOptions: { A: { width: '2' } } }),
  ).toThrow(/string of pixels such as '2px'/);
});

test('a sortBy or a tooltip field outside the wells is refused, never emitted as a field id in no well', () => {
  const base = {
    title: 'L',
    datasetId: 'DS',
    categoryColumn: 'd',
    values: [cost],
    visualId: 'ln-9',
  };
  expect(() => new QsLineChart({ ...base, sortBy: 'elsewhere' }).toVisual(ctx)).toThrow(
    /sortBy 'elsewhere' is not in the field wells \["cost","d"\]/,
  );
  expect(() =>
    new QsLineChart({ ...base, sortBy: 'd', tooltipFields: [{ fieldId: 'other' }] }).toVisual(ctx),
  ).toThrow(/tooltip field 'other' is not in the field wells \["cost","d"\]/);
});

test('lineType maps to the generated typeProp member, LINE emits none, and the subtitle carries its text', () => {
  const base = {
    title: 'T',
    datasetId: 'DS',
    categoryColumn: 'date',
    values: [cost],
    sortBy: 'date',
    visualId: 'ln-5',
  };
  const built = (extra: { lineType?: LineChartType; subtitle?: string }) =>
    new QsLineChart({ ...base, ...extra }).toVisual(ctx).lineChartVisual!;
  expect(built({ lineType: LineChartType.AREA }).chartConfiguration).toHaveProperty(
    'typeProp',
    'AREA',
  );
  expect(built({ lineType: LineChartType.STACKED_AREA }).chartConfiguration!.typeProp).toBe(
    'STACKED_AREA',
  );
  expect(built({ lineType: LineChartType.LINE }).chartConfiguration!.typeProp).toBeUndefined();
  expect(built({ subtitle: 'Weekly' }).subtitle).toStrictEqual({
    visibility: 'VISIBLE',
    formatText: { plainText: 'Weekly' },
  });
});

const avgCost: FieldAgg = { ...cost, agg: 'AVERAGE' };
const brandCount: FieldAgg = {
  column: 'brand',
  agg: 'COUNT',
  categorical: true,
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
};

test('two values over one column are refused unless each carries its own fieldId, which then names the field', () => {
  const base = { title: 'L', datasetId: 'DS', categoryColumn: 'd', sortBy: '', visualId: 'ln-7' };
  expect(() => new QsLineChart({ ...base, values: [cost, avgCost] })).toThrow(
    /^QsLineChart 'L': values: column 'cost' appears twice; give each entry a fieldId$/,
  );
  expect(
    () => new QsLineChart({ ...base, values: [{ ...cost, fieldId: 'cost_sum' }, avgCost] }),
  ).toThrow(/column 'cost' appears twice/);
  expect(
    () =>
      new QsLineChart({
        ...base,
        values: [
          { ...cost, fieldId: 'same' },
          { ...avgCost, fieldId: 'same' },
        ],
      }),
  ).toThrow(/fieldId 'same' is used by more than one entry/);
  expect(() => new QsLineChart({ ...base, values: [{ ...cost, fieldId: '' }] })).toThrow(
    /column 'cost' has an empty fieldId/,
  );
  const cfg = new QsLineChart({
    ...base,
    values: [
      { ...cost, fieldId: 'cost_sum' },
      { ...avgCost, fieldId: 'cost_avg' },
    ],
    sortBy: 'cost_avg',
    tooltipFields: [{ fieldId: 'cost_sum' }],
  }).toVisual(ctx).lineChartVisual!.chartConfiguration!;
  expect(
    cfg.fieldWells!.lineChartAggregatedFieldWells!.values!.map(
      (m) => m.numericalMeasureField!.fieldId,
    ),
  ).toStrictEqual(['cost_sum', 'cost_avg']);
  expect(cfg.sortConfiguration!.categorySort![0].fieldSort!.fieldId).toBe('cost_avg');
  expect(cfg.tooltip!.fieldBasedTooltip!.tooltipFields![0].fieldTooltipItem!.fieldId).toBe(
    'cost_sum',
  );
});

test('a column that is both the category and a value is refused by name and reachable by fieldId', () => {
  const base = {
    title: 'L',
    datasetId: 'DS',
    categoryColumn: 'brand',
    isCategoricalCategory: true,
    visualId: 'ln-8',
  };
  expect(() => new QsLineChart({ ...base, values: [brandCount], sortBy: 'brand' })).toThrow(
    /^QsLineChart 'L': sortBy 'brand' is both a category and a value; name the field id$/,
  );
  expect(
    () =>
      new QsLineChart({
        ...base,
        values: [brandCount],
        sortBy: '',
        tooltipFields: [{ fieldId: 'brand' }],
      }),
  ).toThrow(/tooltip field 'brand' is both a category and a value; name the field id/);
  // nothing looks the name up, so nothing is refused: the two field ids differ
  expect(() =>
    new QsLineChart({ ...base, values: [brandCount], sortBy: '' }).toVisual(ctx),
  ).not.toThrow();
  const named = { ...brandCount, fieldId: 'brand_n' };
  const sortedBy = (name: string) =>
    new QsLineChart({ ...base, values: [named], sortBy: name }).toVisual(ctx).lineChartVisual!
      .chartConfiguration!.sortConfiguration!.categorySort![0].fieldSort!.fieldId;
  expect(sortedBy('brand_n')).toBe('brand_n');
  expect(sortedBy('brand')).toBe('brand.grp.8');
});

test('a colors column that is also a value column is refused; one that is the category is not', () => {
  const base = { title: 'L', datasetId: 'DS', values: [cost], sortBy: '' };
  expect(() => new QsLineChart({ ...base, categoryColumn: 'd', colorsColumn: 'cost' })).toThrow(
    /^QsLineChart 'L': colorsColumn 'cost' is also a value; name the field id of the value$/,
  );
  expect(
    () => new QsLineChart({ ...base, categoryColumn: 'brand', colorsColumn: 'brand' }),
  ).not.toThrow();
});
