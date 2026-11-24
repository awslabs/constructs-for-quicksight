// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsScatterPlot } from '../../src/visuals/scatter';
import type { QsScatterPlotProps } from '../../src/visuals/scatter';

const ctx = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });

test('definition snapshot: categorically aggregated scatter with size, category and label', () => {
  const v = new QsScatterPlot({
    title: 'Scatter',
    datasetId: 'DS',
    xColumn: 'spend',
    yColumn: 'sales',
    yAgg: '',
    sizeColumn: 'units',
    categoryColumn: 'brand',
    labelColumn: 'sku',
    legendWidth: '183px',
    visualId: 'sc-3',
  }).toVisual(ctx);
  expect(v).toEqual({
    scatterPlotVisual: {
      visualId: 'sc-3',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Scatter\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          scatterPlotCategoricallyAggregatedFieldWells: {
            xAxis: [
              {
                numericalMeasureField: {
                  fieldId: 'spend.x.3',
                  column: col('spend'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                },
              },
            ],
            yAxis: [
              {
                numericalMeasureField: {
                  fieldId: 'sales.y.3',
                  column: col('sales'),
                  aggregationFunction: undefined,
                },
              },
            ],
            size: [
              {
                numericalMeasureField: {
                  fieldId: 'units.size.3',
                  column: col('units'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                },
              },
            ],
            category: [
              { categoricalDimensionField: { fieldId: 'brand.cat.3', column: col('brand') } },
            ],
            label: [{ categoricalDimensionField: { fieldId: 'sku.label.3', column: col('sku') } }],
          },
        },
        sortConfiguration: {
          scatterPlotLimitConfiguration: { itemsLimit: 2500, otherCategories: 'EXCLUDE' },
        },
        legend: { visibility: 'VISIBLE', position: 'BOTTOM', width: '183px' },
        dataLabels: { visibility: 'HIDDEN' },
        tooltip: { tooltipVisibility: 'VISIBLE' },
        xAxisDisplayOptions: { gridLineVisibility: 'VISIBLE' },
        yAxisDisplayOptions: { gridLineVisibility: 'VISIBLE' },
      },
      actions: [],
      columnHierarchies: [],
    },
  });
});

test('unaggregated wells use numerical dimensions on the axes and an unaggregated size', () => {
  const w = new QsScatterPlot({
    title: 'x',
    datasetId: 'DS',
    xColumn: 'a',
    yColumn: 'b',
    sizeColumn: 'c',
    unaggregated: true,
    itemsLimit: 100,
    visualId: 'sc-1',
  }).toVisual(ctx).scatterPlotVisual!.chartConfiguration!;
  expect(w.fieldWells!.scatterPlotUnaggregatedFieldWells).toEqual({
    xAxis: [{ numericalDimensionField: { fieldId: 'a.x.1', column: col('a') } }],
    yAxis: [{ numericalDimensionField: { fieldId: 'b.y.1', column: col('b') } }],
    size: [{ numericalMeasureField: { fieldId: 'c.size.1', column: col('c') } }],
    category: [],
    label: [],
  });
  expect(w.sortConfiguration!.scatterPlotLimitConfiguration!.itemsLimit).toBe(100);
});

test('an aggregation outside the enum is refused at synth on every axis, naming the enum', () => {
  const build = (extra: Partial<QsScatterPlotProps>) =>
    new QsScatterPlot({
      title: 'S',
      datasetId: 'DS',
      xColumn: 'a',
      yColumn: 'b',
      sizeColumn: 'c',
      visualId: 'sc-5',
      ...extra,
    }).toVisual(ctx);
  expect(() => build({ yAgg: 'AVG' })).toThrow(
    /Field 'b.y.5': numerical aggregation 'AVG' is not one of/,
  );
  expect(() => build({ xAgg: 'TOTAL' })).toThrow(
    /Field 'a.x.5': numerical aggregation 'TOTAL' is not one of/,
  );
  expect(() => build({ sizeAgg: 'MEAN' })).toThrow(
    /Field 'c.size.5': numerical aggregation 'MEAN' is not one of/,
  );
  expect(() => build({ xAgg: 'AVERAGE', yAgg: 'MAX', sizeAgg: '' })).not.toThrow();
});

test('a categorical axis or size renders a categorical measure and defaults to COUNT', () => {
  const w = new QsScatterPlot({
    title: 'S',
    datasetId: 'DS',
    xColumn: 'a',
    yColumn: 'sku',
    yCategorical: true,
    yAgg: 'COUNT',
    sizeColumn: 'brand',
    sizeCategorical: true,
    visualId: 'sc-6',
  }).toVisual(ctx).scatterPlotVisual!.chartConfiguration!.fieldWells!
    .scatterPlotCategoricallyAggregatedFieldWells!;
  expect(w.yAxis).toEqual([
    {
      categoricalMeasureField: {
        fieldId: 'sku.y.6',
        column: col('sku'),
        aggregationFunction: 'COUNT',
      },
    },
  ]);
  expect(w.size).toEqual([
    {
      categoricalMeasureField: {
        fieldId: 'brand.size.6',
        column: col('brand'),
        aggregationFunction: 'COUNT',
      },
    },
  ]);
  // The numerical axis keeps its SUM default.
  expect(w.xAxis![0].numericalMeasureField!.aggregationFunction).toEqual({
    simpleNumericalAggregation: 'SUM',
  });
  // A numerical aggregation on a categorical axis is refused by the categorical enum.
  expect(() =>
    new QsScatterPlot({
      title: 'S',
      datasetId: 'DS',
      xColumn: 'a',
      yColumn: 'sku',
      yCategorical: true,
      yAgg: 'SUM',
      visualId: 'sc-7',
    }).toVisual(ctx),
  ).toThrow(/Field 'sku.y.7': categorical aggregation 'SUM' is not one of/);
});

test('a categorical flag with unaggregated wells is refused by name', () => {
  expect(
    () =>
      new QsScatterPlot({
        title: 'S',
        datasetId: 'DS',
        xColumn: 'a',
        yColumn: 'b',
        yCategorical: true,
        unaggregated: true,
      }),
  ).toThrow(/QsScatterPlot 'S': yCategorical is set with unaggregated: true/);
});

test('categorical flags set to false with unaggregated wells pass', () => {
  expect(
    () =>
      new QsScatterPlot({
        title: 'S',
        datasetId: 'DS',
        xColumn: 'a',
        yColumn: 'b',
        xCategorical: false,
        yCategorical: false,
        unaggregated: true,
      }),
  ).not.toThrow();
});

test('sizeAgg or sizeCategorical without sizeColumn is refused by name', () => {
  const build = (extra: Partial<QsScatterPlotProps>) =>
    new QsScatterPlot({ title: 'S', datasetId: 'DS', xColumn: 'a', yColumn: 'b', ...extra });
  expect(() => build({ sizeAgg: 'AVG' })).toThrow(
    /QsScatterPlot 'S': sizeAgg is set without sizeColumn/,
  );
  expect(() => build({ sizeCategorical: true })).toThrow(
    /QsScatterPlot 'S': sizeCategorical is set without sizeColumn/,
  );
  expect(() => build({ sizeCategorical: false })).not.toThrow();
});

test('legendWidth must be a pixel length', () => {
  const build = (legendWidth: string) =>
    new QsScatterPlot({
      title: 'S',
      datasetId: 'DS',
      xColumn: 'a',
      yColumn: 'b',
      legendWidth,
    });
  expect(() => build('183')).toThrow(
    /QsScatterPlot 'S': legendWidth '183' must be a string of pixels/,
  );
  expect(() => build('')).toThrow(/legendWidth '' must be a string of pixels/);
  expect(() => build('183px')).not.toThrow();
});

test('an aggregation given with unaggregated wells is refused by name instead of being dropped', () => {
  expect(
    () =>
      new QsScatterPlot({
        title: 'S',
        datasetId: 'DS',
        xColumn: 'a',
        yColumn: 'b',
        xAgg: 'AVERAGE',
        unaggregated: true,
      }),
  ).toThrow(/QsScatterPlot 'S': xAgg is set with unaggregated: true/);
  expect(
    () =>
      new QsScatterPlot({
        title: 'S',
        datasetId: 'DS',
        xColumn: 'a',
        yColumn: 'b',
        sizeColumn: 'c',
        yAgg: '',
        sizeAgg: 'MAX',
        unaggregated: true,
      }),
  ).toThrow(/yAgg, sizeAgg are set with unaggregated: true/);
});
