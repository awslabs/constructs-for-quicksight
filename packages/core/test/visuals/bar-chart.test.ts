// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { QsBarChart, QsBarChartProps, QsLineChart, QsWaterfall } from '../../src/visuals/charts';
import {
  BarChartOrientation,
  BarsArrangement,
  DataLabelOverlap,
  OtherCategories,
  SelectedTooltipType,
} from '../../src/generated';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const units: FieldAgg = {
  column: 'units',
  agg: 'SUM',
  colType: ColumnType.INTEGER,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('definition snapshot: horizontal bar chart with a column sort, top-5 limit and color map', () => {
  const v = new QsBarChart({
    title: 'Top brands',
    datasetId: 'DS',
    categoryColumn: 'brand',
    values: [units],
    sortBy: '',
    orientation: BarChartOrientation.HORIZONTAL,
    sortColumn: 'units',
    sortAgg: 'SUM',
    categoryItemsMax: 5,
    colorMap: { Acme: '#112233' },
    showDataLabels: true,
    visualId: 'bar-9',
  }).toVisual(ctx);
  // toStrictEqual: an undefined member counts, so a misspelled or dropped key fails here
  expect(v).toStrictEqual({
    barChartVisual: {
      visualId: 'bar-9',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Top brands\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          barChartAggregatedFieldWells: {
            category: [
              { categoricalDimensionField: { fieldId: 'brand.grp.9', column: col('brand') } },
            ],
            values: [
              {
                numericalMeasureField: {
                  fieldId: 'units.val.9',
                  column: col('units'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                  formatConfiguration: undefined,
                },
              },
            ],
            colors: [],
          },
        },
        sortConfiguration: {
          categorySort: [
            {
              columnSort: {
                sortBy: col('units'),
                direction: 'DESC',
                aggregationFunction: {
                  numericalAggregationFunction: { simpleNumericalAggregation: 'SUM' },
                },
              },
            },
          ],
          categoryItemsLimit: { itemsLimit: 5, otherCategories: 'EXCLUDE' },
          colorItemsLimit: undefined,
          smallMultiplesLimitConfiguration: undefined,
        },
        orientation: 'HORIZONTAL',
        dataLabels: { visibility: 'VISIBLE', overlap: undefined },
        tooltip: { tooltipVisibility: 'VISIBLE' },
        barsArrangement: undefined,
        legend: { visibility: 'VISIBLE', position: 'BOTTOM', width: undefined },
        categoryAxis: undefined,
        visualPalette: {
          colorMap: [{ element: { fieldId: 'units.val.9', fieldValue: 'Acme' }, color: '#112233' }],
        },
      },
      actions: [],
      columnHierarchies: [],
    },
  });
});

test('no sort and no limits means no sortConfiguration; a date category emits the hierarchy', () => {
  const v = new QsBarChart({
    title: 'x',
    datasetId: 'DS',
    categoryColumn: 'date',
    values: [units],
    sortBy: '',
    isDateCategory: true,
    categoryGranularity: 'MONTH',
    barsArrangement: BarsArrangement.STACKED,
    visualId: 'bar-1',
  }).toVisual(ctx).barChartVisual!;
  expect(v.chartConfiguration!.sortConfiguration).toBeUndefined();
  expect(v.chartConfiguration!.barsArrangement).toBe('STACKED');
  expect(v.columnHierarchies).toEqual([{ dateTimeHierarchy: { hierarchyId: 'date' } }]);
  expect(
    v.chartConfiguration!.fieldWells!.barChartAggregatedFieldWells!.category![0].dateDimensionField!
      .dateGranularity,
  ).toBe('MONTH');
});

test('colors column: palette keys on the color field; two values with a colors column and an unknown sortAgg are refused', () => {
  const v = new QsBarChart({
    title: 'x',
    datasetId: 'DS',
    categoryColumn: 'brand',
    values: [units],
    sortBy: 'brand',
    colorsColumn: 'channel',
    colorMap: { Web: '#000000' },
    categoryItemsLimit: OtherCategories.INCLUDE,
    visualId: 'bar-2',
  }).toVisual(ctx).barChartVisual!.chartConfiguration!;
  expect(v.visualPalette!.colorMap![0].element.fieldId).toBe('channel.color.2');
  expect(v.sortConfiguration!.categoryItemsLimit).toEqual({ otherCategories: 'INCLUDE' });
  expect(
    () =>
      new QsBarChart({
        title: 'B',
        datasetId: 'DS',
        categoryColumn: 'brand',
        values: [units, { ...units, column: 'cost' }],
        sortBy: 'brand',
        colorsColumn: 'c',
      }),
  ).toThrow(/at most one values entry is allowed \(got 2\)/);
  // construction refuses it: no toVisual call is needed
  expect(
    () =>
      new QsBarChart({
        title: 'B',
        datasetId: 'DS',
        categoryColumn: 'brand',
        values: [units],
        sortBy: '',
        sortColumn: 'units',
        sortAgg: 'MODE',
        visualId: 'bar-3',
      }),
  ).toThrow(/sortAgg 'MODE' is not one of/);
});

const barBase = {
  title: 'B',
  datasetId: 'DS',
  categoryColumn: 'brand',
  values: [units],
  sortBy: '',
  visualId: 'bar-4',
};

test('the sort props are checked at construction: two sorts, half a column sort, an empty column, an unknown aggregation', () => {
  expect(
    () => new QsBarChart({ ...barBase, sortBy: 'brand', sortColumn: 'units', sortAgg: 'SUM' }),
  ).toThrow(/^QsBarChart 'B': sortBy and sortColumn are two different sorts; pass one of them\.$/);
  expect(() => new QsBarChart({ ...barBase, sortColumn: 'units' })).toThrow(
    /^QsBarChart 'B': sortColumn and sortAgg go together \(sortColumn="units", sortAgg=undefined\)\.$/,
  );
  expect(() => new QsBarChart({ ...barBase, sortAgg: 'SUM' })).toThrow(
    /^QsBarChart 'B': sortColumn and sortAgg go together \(sortColumn=undefined, sortAgg="SUM"\)\.$/,
  );
  expect(() => new QsBarChart({ ...barBase, sortColumn: '', sortAgg: 'SUM' })).toThrow(
    /sortColumn and sortAgg go together \(sortColumn="", sortAgg="SUM"\)/,
  );
  expect(() => new QsBarChart({ ...barBase, sortColumn: 'units', sortAgg: 'MODE' })).toThrow(
    /^QsBarChart 'B': sortAgg 'MODE' is not one of \["AVERAGE","COUNT"/,
  );
});

test('one validateColumnSort body: the bar chart and the waterfall word every refusal alike', () => {
  const bar = (o: { sortBy?: string; sortColumn?: string; sortAgg?: string }) => {
    try {
      new QsBarChart({
        ...barBase,
        sortBy: o.sortBy ?? '',
        sortColumn: o.sortColumn,
        sortAgg: o.sortAgg,
      });
    } catch (e) {
      return (e as Error).message.replace(/^QsBarChart 'B'/, 'KIND');
    }
    return undefined;
  };
  const wf = (o: { sortBy?: string; sortColumn?: string; sortAgg?: string }) => {
    try {
      new QsWaterfall({ title: 'B', datasetId: 'DS', category: 'brand', value: units, ...o });
    } catch (e) {
      return (e as Error).message.replace(/^QsWaterfall 'B'/, 'KIND');
    }
    return undefined;
  };
  for (const o of [
    { sortBy: 'brand', sortColumn: 'x', sortAgg: 'SUM' },
    { sortColumn: 'x' },
    { sortAgg: 'SUM' },
    { sortColumn: '', sortAgg: 'SUM' },
    { sortColumn: 'x', sortAgg: 'MODE' },
  ]) {
    expect(bar(o)).toBeDefined();
    expect(bar(o)).toBe(wf(o));
  }
});

test('colorMap values must be uppercase #RRGGBB and the palette needs something to key on', () => {
  expect(() => new QsBarChart({ ...barBase, colorMap: { Acme: '#aabbcc' } })).toThrow(
    /^QsBarChart 'B' colorMap 'Acme': color '#aabbcc' must match #RRGGBB with uppercase hex digits; lowercase hex fails at deploy, not at synth\.$/,
  );
  expect(() => new QsBarChart({ ...barBase, colorMap: { Acme: 'crimson' } })).toThrow(
    /colorMap 'Acme': color 'crimson' must match #RRGGBB/,
  );
  // the same sentence the line chart's series options use
  expect(
    () =>
      new QsLineChart({
        title: 'B',
        datasetId: 'DS',
        categoryColumn: 'd',
        values: [units],
        sortBy: '',
        colorsColumn: 'c',
        seriesOptions: { Acme: { color: '#aabbcc' } },
      }),
  ).toThrow(
    /color '#aabbcc' must match #RRGGBB with uppercase hex digits; lowercase hex fails at deploy, not at synth\.$/,
  );
  // no values and no colors column: a refusal, never a TypeError
  const noKey = () => new QsBarChart({ ...barBase, values: [], colorMap: { Acme: '#AABBCC' } });
  expect(noKey).toThrow(
    /^QsBarChart 'B': colorMap needs a values entry or a colorsColumn to key the palette on$/,
  );
  expect(noKey).not.toThrow(TypeError);
  expect(
    () =>
      new QsBarChart({ ...barBase, values: [], colorsColumn: 'c', colorMap: { Acme: '#AABBCC' } }),
  ).not.toThrow();
});

test('item limits are positive integers when given, and the OtherCategories members are checked', () => {
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    expect(() => new QsBarChart({ ...barBase, categoryItemsMax: bad })).toThrow(
      new RegExp(`^QsBarChart 'B': categoryItemsMax must be a positive integer, got ${bad}$`),
    );
  }
  expect(() => new QsBarChart({ ...barBase, categoryItemsMax: 1 })).not.toThrow();
  for (const prop of ['categoryItemsLimit', 'colorItemsLimit', 'smallMultiplesLimit'] as const) {
    const bad = { ...barBase, [prop]: 'SOME' } as unknown as QsBarChartProps;
    expect(() => new QsBarChart(bad)).toThrow(
      new RegExp(`^QsBarChart 'B': ${prop} 'SOME' is not one of \\["INCLUDE","EXCLUDE"\\]$`),
    );
  }
});

test('the item limits, label overlap, scrollbar and tooltip fields reach the definition', () => {
  const cfg = new QsBarChart({
    ...barBase,
    sortBy: 'brand',
    categoryItemsMax: 3,
    categoryItemsLimit: OtherCategories.INCLUDE,
    colorItemsLimit: OtherCategories.EXCLUDE,
    smallMultiplesLimit: OtherCategories.INCLUDE,
    dataLabelsOverlap: DataLabelOverlap.ENABLE_OVERLAP,
    scrollbarRange: { fromPercent: 10, toPercent: 60 },
    tooltipFields: [{ fieldId: 'units', label: 'Units sold' }],
    tooltipType: SelectedTooltipType.DETAILED,
  }).toVisual(ctx).barChartVisual!.chartConfiguration!;
  expect(cfg.sortConfiguration).toStrictEqual({
    categorySort: [{ fieldSort: { fieldId: 'brand.grp.4', direction: 'DESC' } }],
    categoryItemsLimit: { itemsLimit: 3, otherCategories: 'INCLUDE' },
    colorItemsLimit: { otherCategories: 'EXCLUDE' },
    smallMultiplesLimitConfiguration: { otherCategories: 'INCLUDE' },
  });
  expect(cfg.dataLabels).toStrictEqual({ visibility: 'HIDDEN', overlap: 'ENABLE_OVERLAP' });
  expect(cfg.categoryAxis).toStrictEqual({
    scrollbarOptions: {
      visibility: 'VISIBLE',
      visibleRange: { percentRange: { fromProp: 10, to: 60 } },
    },
  });
  expect(cfg.tooltip).toStrictEqual({
    tooltipVisibility: 'VISIBLE',
    selectedTooltipType: 'DETAILED',
    fieldBasedTooltip: {
      aggregationVisibility: 'HIDDEN',
      tooltipTitleType: 'PRIMARY_VALUE',
      tooltipFields: [
        {
          fieldTooltipItem: {
            fieldId: 'units.val.4',
            label: 'Units sold',
            tooltipTarget: undefined,
            visibility: 'VISIBLE',
          },
        },
      ],
    },
  });
});

const brandCount: FieldAgg = {
  column: 'brand',
  agg: 'COUNT',
  categorical: true,
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
};

test('value field ids: two values over one column need fieldIds, and the category name is not overwritten by a value', () => {
  const avg: FieldAgg = { ...units, agg: 'AVERAGE' };
  expect(() => new QsBarChart({ ...barBase, values: [units, avg] })).toThrow(
    /^QsBarChart 'B': values: column 'units' appears twice; give each entry a fieldId$/,
  );
  const ids = new QsBarChart({
    ...barBase,
    values: [
      { ...units, fieldId: 'units_sum' },
      { ...avg, fieldId: 'units_avg' },
    ],
    sortBy: 'units_avg',
  }).toVisual(ctx).barChartVisual!.chartConfiguration!;
  expect(
    ids.fieldWells!.barChartAggregatedFieldWells!.values!.map(
      (m) => m.numericalMeasureField!.fieldId,
    ),
  ).toStrictEqual(['units_sum', 'units_avg']);
  expect(ids.sortConfiguration!.categorySort![0].fieldSort!.fieldId).toBe('units_avg');

  const both = { ...barBase, values: [brandCount] };
  expect(() => new QsBarChart({ ...both, sortBy: 'brand' })).toThrow(
    /^QsBarChart 'B': sortBy 'brand' is both a category and a value; name the field id$/,
  );
  expect(() => new QsBarChart({ ...both, tooltipFields: [{ fieldId: 'brand' }] })).toThrow(
    /tooltip field 'brand' is both a category and a value; name the field id/,
  );
  const named = { ...barBase, values: [{ ...brandCount, fieldId: 'brand_n' }] };
  const sortedBy = (name: string) =>
    new QsBarChart({ ...named, sortBy: name }).toVisual(ctx).barChartVisual!.chartConfiguration!
      .sortConfiguration!.categorySort![0].fieldSort!.fieldId;
  expect(sortedBy('brand')).toBe('brand.grp.4');
  expect(sortedBy('brand_n')).toBe('brand_n');
  // the palette keys on the value's own field id
  const palette = new QsBarChart({ ...named, colorMap: { Acme: '#112233' } }).toVisual(ctx)
    .barChartVisual!.chartConfiguration!.visualPalette;
  expect(palette!.colorMap![0].element.fieldId).toBe('brand_n');
});
