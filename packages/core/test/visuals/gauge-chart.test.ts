// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg, FieldRef } from '../../src/builders/field-ref';
import { Formats } from '../../src/visuals/formats';
import { QsGaugeChart } from '../../src/visuals/gauge';
import { ArcThicknessOptions, ComparisonMethod } from '../../src/generated';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const fill: FieldAgg = {
  column: 'fill_rate',
  agg: 'AVERAGE',
  fmt: Formats.PERCENTAGE,
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('definition snapshot: value with a target column and arc bounds', () => {
  const v = new QsGaugeChart({
    title: 'Fill rate',
    datasetId: 'DS',
    value: fill,
    targetColumn: 'goal',
    arcMin: 0,
    arcMax: 1,
    arcAngle: ArcThicknessOptions.SMALL,
    foregroundColor: '#123456',
    tooltipFields: [{ fieldId: 'fill_rate' }, { fieldId: 'goal' }],
    visualId: 'g-4',
  }).toVisual(ctx);
  expect(v).toEqual({
    gaugeChartVisual: {
      visualId: 'g-4',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Fill rate\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          values: [
            {
              numericalMeasureField: {
                fieldId: 'fill_rate.val.4',
                column: col('fill_rate'),
                aggregationFunction: { simpleNumericalAggregation: 'AVERAGE' },
                formatConfiguration: Formats.PERCENTAGE,
              },
            },
          ],
          targetValues: [
            { numericalMeasureField: { fieldId: 'goal.target.4', column: col('goal') } },
          ],
        },
        gaugeChartOptions: {
          primaryValueDisplayType: 'ACTUAL',
          comparison: undefined,
          arc: { arcThickness: 'SMALL' },
          // the generated Range member is rangeProp (a reserved word takes the Prop suffix)
          arcAxis: { rangeProp: { min: 0, max: 1 } },
          primaryValueFontConfiguration: { fontColor: '#123456' },
        },
        tooltipOptions: {
          tooltipVisibility: 'VISIBLE',
          selectedTooltipType: 'BASIC',
          fieldBasedTooltip: {
            aggregationVisibility: 'HIDDEN',
            tooltipTitleType: 'PRIMARY_VALUE',
            tooltipFields: [
              { fieldTooltipItem: { fieldId: 'fill_rate.val.4', visibility: 'VISIBLE' } },
              { fieldTooltipItem: { fieldId: 'goal.target.4', visibility: 'VISIBLE' } },
            ],
          },
        },
      },
      actions: [],
    },
  });
});

test('comparison selects COMPARISON display; arcRanges selects LARGE thickness and a zero minimum; plain and target-only are ACTUAL', () => {
  const cmp = new QsGaugeChart({
    title: 'x',
    datasetId: 'DS',
    value: fill,
    comparison: ComparisonMethod.PERCENT_DIFFERENCE,
    targetColumn: 'goal',
    arcRanges: true,
    visualId: 'g-1',
  }).toVisual(ctx).gaugeChartVisual!.chartConfiguration!.gaugeChartOptions!;
  expect(cmp).toEqual({
    primaryValueDisplayType: 'COMPARISON',
    comparison: { comparisonMethod: 'PERCENT_DIFFERENCE' },
    arc: { arcThickness: 'LARGE' },
    // the generated Range member is rangeProp (a reserved word takes the Prop suffix)
    arcAxis: { rangeProp: { min: 0 } },
    primaryValueFontConfiguration: undefined,
  });
  const plain = new QsGaugeChart({
    title: 'x',
    datasetId: 'DS',
    value: fill,
    visualId: 'g-2',
  }).toVisual(ctx).gaugeChartVisual!;
  expect(plain.chartConfiguration!.gaugeChartOptions!.primaryValueDisplayType).toBe('ACTUAL');
  expect(plain.chartConfiguration!.tooltipOptions).toBeUndefined();
  expect(plain.chartConfiguration!.fieldWells!.targetValues).toEqual([]);
  const targetOnly = new QsGaugeChart({
    title: 'x',
    datasetId: 'DS',
    value: fill,
    targetColumn: 'goal',
    visualId: 'g-3',
  }).toVisual(ctx).gaugeChartVisual!.chartConfiguration!;
  expect(targetOnly.gaugeChartOptions!.primaryValueDisplayType).toBe('ACTUAL');
  expect(targetOnly.fieldWells!.targetValues).toHaveLength(1);
});

type GaugeExtras = Partial<ConstructorParameters<typeof QsGaugeChart>[0]>;
const gauge = (extra: GaugeExtras) =>
  new QsGaugeChart({ title: 'Fill', datasetId: 'DS', value: fill, visualId: 'g-5', ...extra });
const configOf = (extra: GaugeExtras) =>
  gauge(extra).toVisual(ctx).gaugeChartVisual!.chartConfiguration!;

test('a comparison without a target column is refused; with one it renders', () => {
  expect(() => gauge({ comparison: ComparisonMethod.DIFFERENCE })).toThrow(
    "QsGaugeChart 'Fill': comparison needs a targetColumn to compare the value against",
  );
  const options = configOf({
    comparison: ComparisonMethod.DIFFERENCE,
    targetColumn: 'goal',
  }).gaugeChartOptions!;
  expect(options.primaryValueDisplayType).toBe('COMPARISON');
  expect(options.comparison).toEqual({ comparisonMethod: 'DIFFERENCE' });
});

test('arcRanges keeps the axis from 0 when only arcMax is given; arcMax alone has no minimum', () => {
  const axis = (extra: GaugeExtras) => configOf(extra).gaugeChartOptions!.arcAxis;
  expect(axis({ arcRanges: true, arcMax: 100 })).toEqual({ rangeProp: { min: 0, max: 100 } });
  expect(axis({ arcRanges: true, arcMin: 10, arcMax: 100 })).toEqual({
    rangeProp: { min: 10, max: 100 },
  });
  expect(axis({ arcMax: 100 })).toEqual({ rangeProp: { min: undefined, max: 100 } });
  expect(axis({})).toBeUndefined();
});

test('an arc minimum above the maximum is refused, the defaulted minimum included', () => {
  expect(() => gauge({ arcMin: 5, arcMax: 1 })).toThrow(
    "QsGaugeChart 'Fill': arcMin 5 is greater than arcMax 1",
  );
  expect(() => gauge({ arcRanges: true, arcMax: -5 })).toThrow(
    "QsGaugeChart 'Fill': arcMin 0 (the default with arcRanges) is greater than arcMax -5",
  );
  expect(() => gauge({ arcMin: 1, arcMax: 1 })).not.toThrow();
});

test('arcAngle wins over arcRanges for the arc thickness', () => {
  const arc = (extra: GaugeExtras) => configOf(extra).gaugeChartOptions!.arc;
  expect(arc({ arcRanges: true, arcAngle: ArcThicknessOptions.SMALL })).toEqual({
    arcThickness: 'SMALL',
  });
  expect(arc({ arcRanges: true })).toEqual({ arcThickness: 'LARGE' });
});

test('a tooltip field outside the wells is refused; one inside resolves', () => {
  expect(() => gauge({ tooltipFields: [{ fieldId: 'other' }] })).toThrow(
    /QsGaugeChart 'Fill': tooltip field 'other' is not in the field wells \["fill_rate"\]/,
  );
  const tooltip = configOf({ tooltipFields: [{ fieldId: 'fill_rate' }] }).tooltipOptions!;
  expect(tooltip.fieldBasedTooltip!.tooltipFields![0].fieldTooltipItem!.fieldId).toBe(
    'fill_rate.val.5',
  );
});

test('the measure keeps the kind FieldRef decided: a STRING count is categorical, a DECIMAL sum is numerical', () => {
  const customer = new FieldRef({
    name: 'customer',
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  });
  const first = (value: FieldAgg) => configOf({ value }).fieldWells!.values![0];
  const counted = first(customer.count());
  expect(counted.numericalMeasureField).toBeUndefined();
  expect(counted.categoricalMeasureField).toMatchObject({
    fieldId: 'customer.val.5',
    aggregationFunction: 'COUNT',
  });
  const distinct = first(customer.distinctCount());
  expect(distinct.categoricalMeasureField).toMatchObject({ aggregationFunction: 'DISTINCT_COUNT' });
  const summed = first({ ...fill, agg: 'SUM' });
  expect(summed.categoricalMeasureField).toBeUndefined();
  expect(summed.numericalMeasureField).toMatchObject({
    aggregationFunction: { simpleNumericalAggregation: 'SUM' },
  });
});

test('foregroundColor must be uppercase #RRGGBB', () => {
  expect(() => gauge({ foregroundColor: '#de3b00' })).toThrow(
    /QsGaugeChart 'Fill': foregroundColor '#de3b00' must match #RRGGBB with uppercase hex digits/,
  );
  expect(() => gauge({ foregroundColor: 'DE3B00' })).toThrow(/foregroundColor 'DE3B00' must match/);
  expect(() => gauge({ foregroundColor: '#DE3B00' })).not.toThrow();
});
