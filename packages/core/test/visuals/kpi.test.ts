// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { ConditionalFormat } from '../../src/visuals/conditional';
import { Formats } from '../../src/visuals/formats';
import { QsKpi } from '../../src/visuals/kpi';
import { ComparisonMethod, RelativeFontSize, Visibility } from '../../src/generated';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const cost: FieldAgg = {
  column: 'cost',
  agg: 'SUM',
  fmt: Formats.CURRENCY_USD,
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });

test('definition snapshot: plain KPI with a sparkline', () => {
  const v = new QsKpi({
    title: 'Spend',
    datasetId: 'DS',
    value: cost,
    trendColumn: 'date',
    visualId: 'k1',
  }).toVisual(ctx);
  expect(v).toEqual({
    kpiVisual: {
      visualId: 'k1',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    <u>Spend</u>\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          values: [
            {
              numericalMeasureField: {
                fieldId: 'cost.0.k1',
                column: col('cost'),
                aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                formatConfiguration: Formats.CURRENCY_USD,
              },
            },
          ],
          targetValues: [],
          trendGroups: [
            {
              dateDimensionField: {
                fieldId: 'date.trend.k1',
                column: col('date'),
                dateGranularity: 'WEEK',
                hierarchyId: 'date',
              },
            },
          ],
        },
        sortConfiguration: {},
        kpiOptions: {
          primaryValueDisplayType: 'ACTUAL',
          visualLayoutOptions: { standardLayout: { typeProp: 'VERTICAL' } }, // the generated Type members are typeProp
          comparison: undefined,
          primaryValueFontConfiguration: undefined,
          sparkline: { typeProp: 'AREA', visibility: 'VISIBLE', tooltipVisibility: 'HIDDEN' },
          secondaryValueFontConfiguration: { fontSize: { relative: 'EXTRA_LARGE' } },
          progressBar: undefined,
          secondaryValue: undefined,
        },
      },
      actions: [],
      columnHierarchies: [{ dateTimeHierarchy: { hierarchyId: 'date' } }],
    },
  });
});

test('no trend means no sparkline, no hierarchies and no comparison', () => {
  const v = new QsKpi({
    title: 'Spend',
    datasetId: 'DS',
    value: cost,
    visualId: 'k2',
  }).toVisual(ctx).kpiVisual!;
  expect(v.chartConfiguration!.fieldWells!.trendGroups).toEqual([]);
  expect(v.chartConfiguration!.kpiOptions!.sparkline).toBeUndefined();
  expect(v.chartConfiguration!.kpiOptions!.comparison).toBeUndefined();
  expect(v.columnHierarchies).toBeUndefined();
});

test('a comparison with no trend is refused by name instead of being dropped', () => {
  expect(
    () =>
      new QsKpi({
        title: 'Spend',
        datasetId: 'DS',
        value: cost,
        comparison: ComparisonMethod.PERCENT_DIFFERENCE,
      }),
  ).toThrow(/QsKpi 'Spend': comparison=PERCENT_DIFFERENCE needs a trend/);
  // With a trend of either kind the comparison is kept.
  expect(() =>
    new QsKpi({
      title: 'Spend',
      datasetId: 'DS',
      value: cost,
      trendColumn: 'day',
      comparison: ComparisonMethod.PERCENT_DIFFERENCE,
      visualId: 'k11',
    }).toVisual(ctx),
  ).not.toThrow();
});

test('an empty trendColumn or trendGroupColumn is refused by name', () => {
  expect(
    () => new QsKpi({ title: 'Spend', datasetId: 'DS', value: cost, trendColumn: '' }),
  ).toThrow(/QsKpi 'Spend': trendColumn may not be empty/);
  expect(
    () => new QsKpi({ title: 'Spend', datasetId: 'DS', value: cost, trendGroupColumn: '' }),
  ).toThrow(/QsKpi 'Spend': trendGroupColumn may not be empty/);
});

test('a trend group column replaces the date trend and emits no hierarchy', () => {
  const v = new QsKpi({
    title: 'x',
    datasetId: 'DS',
    value: cost,
    trendGroupColumn: 'week_no',
    trendGroupColumnType: ColumnType.INTEGER,
    comparison: ComparisonMethod.DIFFERENCE,
    visualId: 'k3',
  }).toVisual(ctx).kpiVisual!;
  expect(v.chartConfiguration!.fieldWells!.trendGroups).toEqual([
    { numericalDimensionField: { fieldId: 'week_no.trend.k3', column: col('week_no') } },
  ]);
  expect(v.chartConfiguration!.kpiOptions!.comparison).toEqual({ comparisonMethod: 'DIFFERENCE' });
  expect(v.columnHierarchies).toBeUndefined();
});

test('categorical value uses a CategoricalMeasureField with a string format', () => {
  const skus: FieldAgg = {
    column: 'sku',
    agg: 'DISTINCT_COUNT',
    categorical: true,
    fmt: Formats.INTEGER,
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  };
  const v = new QsKpi({ title: 'SKUs', datasetId: 'DS', value: skus, visualId: 'k4' }).toVisual(
    ctx,
  ).kpiVisual!;
  expect(v.chartConfiguration!.fieldWells!.values![0]).toEqual({
    categoricalMeasureField: {
      fieldId: 'sku.0.k4',
      column: col('sku'),
      aggregationFunction: 'DISTINCT_COUNT',
      formatConfiguration: { numericFormatConfiguration: Formats.INTEGER.formatConfiguration },
    },
  });
});

test('refuses ComparisonValue conditional formats when there is no target column, and renders all of them with one', () => {
  const rules = [
    ...ConditionalFormat.iconUpDown('cost.0.k5'),
    ...ConditionalFormat.comparisonUpDown('{a}>0', '{a}<0'),
  ];
  expect(
    () =>
      new QsKpi({
        title: 'x',
        datasetId: 'DS',
        value: cost,
        conditionalFormatting: rules,
        visualId: 'k5',
      }),
  ).toThrow(/comparisonValue rules need a target; pass target or remove them/);
  expect(
    () =>
      new QsKpi({
        title: 'x',
        datasetId: 'DS',
        value: cost,
        conditionalFormatting: ConditionalFormat.comparisonUpDown('{a}>0', '{a}<0'),
        visualId: 'k6',
      }),
  ).toThrow(/comparisonValue rules need a target/);
  const withTarget = new QsKpi({
    title: 'x',
    datasetId: 'DS',
    value: cost,
    target: { ...cost, column: 'goal' },
    conditionalFormatting: rules,
    visualId: 'k5',
  }).toVisual(ctx).kpiVisual!;
  // iconUpDown is two primary-value rules; comparisonUpDown is four comparison-value rules (two colors, two icons).
  expect(withTarget.conditionalFormatting!.conditionalFormattingOptions!).toHaveLength(6);
  expect(
    withTarget.conditionalFormatting!.conditionalFormattingOptions!.filter(
      (o) => o.comparisonValue,
    ),
  ).toHaveLength(4);
  const primaryOnly = new QsKpi({
    title: 'x',
    datasetId: 'DS',
    value: cost,
    conditionalFormatting: ConditionalFormat.iconUpDown('cost.0.k5'),
    visualId: 'k5',
  }).toVisual(ctx).kpiVisual!;
  expect(primaryOnly.conditionalFormatting!.conditionalFormattingOptions!).toHaveLength(2);
});

test('one trend at a time: both trend columns, or a DATETIME group column, are refused by name', () => {
  expect(
    () =>
      new QsKpi({
        title: 'x',
        datasetId: 'DS',
        value: cost,
        trendColumn: 'day',
        trendGroupColumn: 'week_no',
        trendGroupColumnType: ColumnType.INTEGER,
      }),
  ).toThrow(/trendColumn and trendGroupColumn are both set/);
  expect(
    () =>
      new QsKpi({
        title: 'x',
        datasetId: 'DS',
        value: cost,
        trendGroupColumn: 'day',
        trendGroupColumnType: ColumnType.DATETIME,
      }),
  ).toThrow(/use trendColumn for a date trend/);
});

test('a target percent format with a date trend and no trend comparison renders the PERCENT target comparison', () => {
  const v = new QsKpi({
    title: 'x',
    datasetId: 'DS',
    value: cost,
    target: { ...cost, column: 'goal' },
    targetComparisonFmt: Formats.PERCENTAGE,
    trendColumn: 'day',
    visualId: 'k8',
  }).toVisual(ctx).kpiVisual!;
  expect(v.chartConfiguration!.kpiOptions!.comparison!.comparisonMethod).toBe('PERCENT');
  expect(v.chartConfiguration!.kpiOptions!.sparkline).toBeDefined();
});

test('the stable key of a KPI with no explicit id lists its wells as value, trend, trend group, target', () => {
  const parts = (k: QsKpi) => k.stableKey.split(/[\x00-\x1f]/);
  expect(
    parts(
      new QsKpi({
        title: 'x',
        datasetId: 'DS',
        value: cost,
        target: { ...cost, column: 'goal' },
        trendColumn: 'day',
      }),
    ),
  ).toEqual(['QsKpi', 'DS', 'cost', 'day', 'goal']);
  expect(
    parts(
      new QsKpi({
        title: 'x',
        datasetId: 'DS',
        value: cost,
        target: { ...cost, column: 'goal' },
        trendGroupColumn: 'week_no',
        trendGroupColumnType: ColumnType.INTEGER,
      }),
    ),
  ).toEqual(['QsKpi', 'DS', 'cost', 'week_no', 'goal']);
});

test('target column emits target values with its own aggregation and a percent comparison when a percent format is given', () => {
  const target: FieldAgg = {
    column: 'goal',
    agg: '',
    fmt: Formats.CURRENCY_USD,
    colType: ColumnType.DECIMAL,
    dataRole: DataRole.MEASURE,
    datasetSource: 'DS',
  };
  const v = new QsKpi({
    title: 'x',
    datasetId: 'DS',
    value: cost,
    target,
    targetComparisonFmt: Formats.PERCENTAGE,
    visualId: 'k7',
  }).toVisual(ctx).kpiVisual!;
  // The target's agg is '' (a per-row constant read raw): the value's SUM is not applied to it.
  expect(v.chartConfiguration!.fieldWells!.targetValues).toEqual([
    {
      numericalMeasureField: {
        fieldId: 'goal.target.k7',
        column: col('goal'),
        aggregationFunction: undefined,
        formatConfiguration: Formats.CURRENCY_USD,
      },
    },
  ]);
  expect(v.chartConfiguration!.kpiOptions!.comparison).toEqual({
    comparisonMethod: 'PERCENT',
    comparisonFormat: {
      percentageDisplayFormatConfiguration:
        Formats.PERCENTAGE.formatConfiguration!.percentageDisplayFormatConfiguration,
    },
  });
});

test('a target is aggregated by its own agg: SUM stays SUM, a different agg is kept, an unknown one is refused', () => {
  const build = (target: FieldAgg, value: FieldAgg = cost) =>
    new QsKpi({ title: 'x', datasetId: 'DS', value, target, visualId: 'k9' }).toVisual(ctx)
      .kpiVisual!.chartConfiguration!.fieldWells!.targetValues![0];
  expect(build({ ...cost, column: 'goal', agg: 'SUM' }).numericalMeasureField!).toMatchObject({
    aggregationFunction: { simpleNumericalAggregation: 'SUM' },
  });
  // The value is summed, the target is averaged: each keeps its own.
  expect(build({ ...cost, column: 'goal', agg: 'AVERAGE' }).numericalMeasureField!).toMatchObject({
    aggregationFunction: { simpleNumericalAggregation: 'AVERAGE' },
  });
  expect(() => build({ ...cost, column: 'goal', agg: 'AVG' })).toThrow(
    /Field 'goal.target.k9': numerical aggregation 'AVG' is not one of/,
  );
});

test('a categorical target renders a categorical measure, whatever the value is', () => {
  const skus: FieldAgg = {
    column: 'sku',
    agg: 'DISTINCT_COUNT',
    categorical: true,
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  };
  const v = new QsKpi({
    title: 'x',
    datasetId: 'DS',
    value: cost,
    target: skus,
    visualId: 'k10',
  }).toVisual(ctx).kpiVisual!;
  expect(v.chartConfiguration!.fieldWells!.targetValues).toEqual([
    {
      categoricalMeasureField: {
        fieldId: 'sku.target.k10',
        column: col('sku'),
        aggregationFunction: 'DISTINCT_COUNT',
        formatConfiguration: undefined,
      },
    },
  ]);
});

test('targetComparisonFmt refusals', () => {
  expect(
    () =>
      new QsKpi({
        title: 'T',
        datasetId: 'DS',
        value: cost,
        targetComparisonFmt: Formats.PERCENTAGE,
      }),
  ).toThrow(/pass target too/);
  const target: FieldAgg = { ...cost, column: 'goal' };
  expect(
    () =>
      new QsKpi({
        title: 'T',
        datasetId: 'DS',
        value: cost,
        target,
        targetComparisonFmt: Formats.CURRENCY_USD,
      }),
  ).toThrow(/must be a Formats.percentage\(\) format/);
  expect(
    () =>
      new QsKpi({
        title: 'T',
        datasetId: 'DS',
        value: cost,
        target,
        targetComparisonFmt: Formats.PERCENTAGE,
        trendColumn: 'date',
        comparison: ComparisonMethod.DIFFERENCE,
      }),
  ).toThrow(/pass one/);
});

test('font options: primary size and upper-cased color, progress bar and secondary value', () => {
  const v = new QsKpi({
    title: 'x',
    datasetId: 'DS',
    value: cost,
    primaryFontSize: RelativeFontSize.LARGE,
    primaryFontColor: '#aabbcc',
    progressBar: Visibility.VISIBLE,
    secondaryValueVisibility: Visibility.HIDDEN,
    secondaryFont: false,
    visualId: 'k8',
  }).toVisual(ctx).kpiVisual!.chartConfiguration!.kpiOptions!;
  expect(v.primaryValueFontConfiguration).toEqual({
    fontSize: { relative: 'LARGE' },
    fontColor: '#AABBCC',
  });
  expect(v.progressBar).toEqual({ visibility: 'VISIBLE' });
  expect(v.secondaryValue).toEqual({ visibility: 'HIDDEN' });
  expect(v.secondaryValueFontConfiguration).toBeUndefined();
});
