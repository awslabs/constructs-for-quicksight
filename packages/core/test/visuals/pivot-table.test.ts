// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { Formats } from '../../src/visuals/formats';
import { SheetContext } from '../../src/visuals/base';
import { CollapseEntry, QsPivotTable } from '../../src/visuals/pivot';
import { TableTotalsPlacement } from '../../src/generated';

const ctx: SheetContext = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const brand: FieldAgg = {
  column: 'Brand',
  agg: '',
  label: 'Brand',
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
};
const cat: FieldAgg = {
  column: 'Category',
  agg: '',
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
};
const month: FieldAgg = {
  column: 'Month',
  agg: '',
  label: 'Month',
  colType: ColumnType.DATETIME,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
};
const rev: FieldAgg = {
  column: 'Revenue',
  agg: 'SUM',
  label: 'Revenue',
  fmt: Formats.CURRENCY_USD,
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('definition snapshot: two row levels, a date column, one value, sorted by the value', () => {
  const v = new QsPivotTable({
    title: 'Pivot',
    datasetId: 'DS',
    rows: [brand, cat],
    columns: [month],
    values: [rev],
    sortBy: 'Revenue',
    visualId: 'pv-12',
  }).toVisual(ctx);
  expect(v).toEqual({
    pivotTableVisual: {
      visualId: 'pv-12',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    Pivot\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          pivotTableAggregatedFieldWells: {
            rows: [
              { categoricalDimensionField: { fieldId: 'Brand.row.12', column: col('Brand') } },
              {
                categoricalDimensionField: { fieldId: 'Category.row.12', column: col('Category') },
              },
            ],
            columns: [
              {
                dateDimensionField: {
                  fieldId: 'Month.col.12',
                  column: col('Month'),
                  dateGranularity: 'DAY',
                  hierarchyId: 'Month',
                },
              },
            ],
            values: [
              {
                numericalMeasureField: {
                  fieldId: 'Revenue.val.12',
                  column: col('Revenue'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                  formatConfiguration: Formats.CURRENCY_USD,
                },
              },
            ],
          },
        },
        sortConfiguration: {
          fieldSortOptions: [
            {
              fieldId: 'Revenue.val.12',
              sortBy: { field: { fieldId: 'Revenue.val.12', direction: 'DESC' } },
            },
          ],
        },
        tableOptions: {
          rowsLayout: 'HIERARCHY',
          collapsedRowDimensionsVisibility: 'HIDDEN',
          rowsLabelOptions: { visibility: 'HIDDEN' },
          toggleButtonsVisibility: 'VISIBLE',
          columnHeaderStyle: { textWrap: 'WRAP', height: 113 },
          cellStyle: { height: 25 },
          rowFieldNamesStyle: { textWrap: 'WRAP', height: 113 },
          rowAlternateColorOptions: { status: 'DISABLED', usePrimaryBackgroundColor: 'ENABLED' },
        },
        totalOptions: {
          rowSubtotalOptions: {
            totalsVisibility: 'VISIBLE',
            customLabel: '<<$aws:subtotalDimension>> Subtotal',
            totalCellStyle: {},
            valueCellStyle: {},
            metricHeaderCellStyle: {},
            styleTargets: [
              { cellType: 'VALUE' },
              { cellType: 'TOTAL' },
              { cellType: 'METRIC_HEADER' },
            ],
          },
          rowTotalOptions: undefined,
          columnTotalOptions: undefined,
        },
        fieldOptions: {
          selectedFieldOptions: [
            { fieldId: 'Brand.row.12', customLabel: 'Brand' },
            { fieldId: 'Category.row.12', customLabel: 'Category' },
            { fieldId: 'Month.col.12', customLabel: 'Month' },
            { fieldId: 'Revenue.val.12', customLabel: 'Revenue' },
          ],
          collapseStateOptions: undefined,
        },
      },
      actions: [],
    },
  });
});

test('sort by a column dimension uses the col prefix; subtotals off empties the subtotal styles', () => {
  const v = new QsPivotTable({
    title: 'x',
    datasetId: 'DS',
    rows: [brand],
    columns: [month],
    values: [rev],
    sortBy: 'Month',
    subtotals: false,
    rowTotals: {},
    columnTotals: { placement: TableTotalsPlacement.START },
    visualId: 'pv-1',
  }).toVisual(ctx).pivotTableVisual!.chartConfiguration!;
  expect(v.sortConfiguration!.fieldSortOptions![0].fieldId).toBe('Month.col.1');
  expect(v.totalOptions!.rowSubtotalOptions).toEqual({
    totalsVisibility: 'HIDDEN',
    customLabel: undefined,
    totalCellStyle: undefined,
    valueCellStyle: undefined,
    metricHeaderCellStyle: undefined,
    styleTargets: undefined,
  });
  expect(v.totalOptions!.rowTotalOptions).toEqual({
    totalsVisibility: 'VISIBLE',
    placement: 'AUTO',
  });
  expect(v.totalOptions!.columnTotalOptions).toEqual({
    totalsVisibility: 'VISIBLE',
    placement: 'START',
  });
});

test('collapse entries: single value, field level, and a two-level path', () => {
  const v = new QsPivotTable({
    title: 'x',
    datasetId: 'DS',
    rows: [brand, cat],
    values: [rev],
    sortBy: 'Revenue',
    expanded: [{ field: 'Brand', values: ['Acme'] }],
    collapsed: [
      { field: 'Category', values: [QsPivotTable.FIELD_LEVEL_COLLAPSE] },
      { field: 'Brand+Category', values: [], paths: [['Acme', 'Shoes']] },
    ],
    visualId: 'pv-2',
  }).toVisual(ctx).pivotTableVisual!.chartConfiguration!.fieldOptions!.collapseStateOptions!;
  expect(v).toEqual([
    {
      target: { fieldDataPathValues: [{ fieldId: 'Brand.row.2', fieldValue: 'Acme' }] },
      state: 'EXPANDED',
    },
    { target: { fieldId: 'Category.row.2' }, state: 'COLLAPSED' },
    {
      target: {
        fieldDataPathValues: [
          { fieldId: 'Brand.row.2', fieldValue: 'Acme' },
          { fieldId: 'Category.row.2', fieldValue: 'Shoes' },
        ],
      },
      state: 'COLLAPSED',
    },
  ]);
});

test('refuses a collapse key that is not a row dimension, a short path, and a sortBy outside the wells', () => {
  expect(
    () =>
      new QsPivotTable({
        title: 'P',
        datasetId: 'DS',
        rows: [brand],
        values: [rev],
        sortBy: 'Revenue',
        expanded: [{ field: 'Brand Label', values: ['x'] }],
      }),
  ).toThrow(/expanded key 'Brand Label' not found in row field wells. Available rows: \["Brand"\]/);
  expect(
    () =>
      new QsPivotTable({
        title: 'P',
        datasetId: 'DS',
        rows: [brand, cat],
        values: [rev],
        sortBy: 'Revenue',
        collapsed: [{ field: 'Brand+Category', values: [], paths: [['Acme']] }],
        visualId: 'pv-3',
      }),
  ).toThrow(/collapsed path \["Acme"\] has 1 values for 2 levels/);
  expect(
    () =>
      new QsPivotTable({
        title: 'P',
        datasetId: 'DS',
        rows: [brand],
        columns: [month],
        values: [rev],
        sortBy: 'Nope',
      }),
  ).toThrow(/sortBy 'Nope' is not in the field wells \["Brand","Month","Revenue"\]/);
});

const twoRows = (extra: {
  expanded?: CollapseEntry[];
  collapsed?: CollapseEntry[];
  visualId?: string;
}) => ({
  title: 'P',
  datasetId: 'DS',
  rows: [brand, cat],
  values: [rev],
  sortBy: 'Revenue',
  ...extra,
});

test('refuses two wells on one field id at construction; distinct ids construct', () => {
  const f1: FieldAgg = { ...rev, column: 'f1', label: undefined };
  const f1Dim: FieldAgg = { ...brand, column: 'f1', label: undefined };
  expect(
    () =>
      new QsPivotTable({
        title: 'Dup',
        datasetId: 'DS',
        rows: [brand],
        values: [f1, f1],
        sortBy: 'f1',
      }),
  ).toThrow(/QsPivotTable 'Dup': field id 'f1' is used twice/);
  expect(
    () =>
      new QsPivotTable({
        title: 'Dup',
        datasetId: 'DS',
        rows: [f1Dim, f1Dim],
        values: [rev],
        sortBy: 'Revenue',
      }),
  ).toThrow(/field id 'f1' is used twice/);
  // control: a value well and a distinct row group-by construct
  expect(
    () =>
      new QsPivotTable({
        title: 'Ok',
        datasetId: 'DS',
        rows: [brand],
        values: [rev],
        sortBy: 'Revenue',
      }),
  ).not.toThrow();
});

test('a column used as both a row group-by and a value is not refused here (the dataprep rule CFQ-DATAPREP-003 owns that clash)', () => {
  const same: FieldAgg = { ...rev, column: 'Brand' };
  expect(
    () =>
      new QsPivotTable({
        title: 'Same',
        datasetId: 'DS',
        rows: [brand],
        values: [same],
        sortBy: 'Brand',
      }),
  ).not.toThrow();
});

test('refuses the field-level sentinel on a multi-level entry at construction', () => {
  expect(
    () =>
      new QsPivotTable(
        twoRows({
          expanded: [{ field: 'Brand+Category', values: [QsPivotTable.FIELD_LEVEL_COLLAPSE] }],
        }),
      ),
  ).toThrow(
    /expanded\[0\]: FIELD_LEVEL_COLLAPSE applies to a single-level entry; got 'Brand\+Category'/,
  );
  expect(
    () =>
      new QsPivotTable(
        twoRows({
          collapsed: [
            { field: 'Brand', values: ['Acme'] },
            { field: 'Brand+Category', values: ['Acme', QsPivotTable.FIELD_LEVEL_COLLAPSE] },
          ],
        }),
      ),
  ).toThrow(/collapsed\[1\]: FIELD_LEVEL_COLLAPSE applies to a single-level entry/);
});

test('refuses paths on a single-level entry at construction', () => {
  expect(
    () =>
      new QsPivotTable(twoRows({ expanded: [{ field: 'Brand', values: [], paths: [['Acme']] }] })),
  ).toThrow(/expanded\[0\]: paths need a multi-level field/);
});

test('refuses a repeated level at construction', () => {
  expect(
    () =>
      new QsPivotTable(
        twoRows({ collapsed: [{ field: 'Brand+Brand', values: [], paths: [['A', 'B']] }] }),
      ),
  ).toThrow(/collapsed\[0\]: level 'Brand' repeats/);
});

test('a short path is refused at construction and names the list it is in', () => {
  const shortPath = [{ field: 'Brand+Category', values: [], paths: [['Acme']] }];
  expect(() => new QsPivotTable(twoRows({ expanded: shortPath }))).toThrow(
    /^QsPivotTable 'P': expanded path \["Acme"\] has 1 values for 2 levels \(Brand\+Category\)$/,
  );
  expect(() => new QsPivotTable(twoRows({ collapsed: shortPath }))).toThrow(
    /^QsPivotTable 'P': collapsed path \["Acme"\] has 1 values for 2 levels/,
  );
});

test('the constructor keeps its own copy of the entries it checked', () => {
  const expanded: CollapseEntry[] = [{ field: 'Brand', values: ['Acme'] }];
  const visual = new QsPivotTable(twoRows({ expanded, visualId: 'pv-5' }));
  expanded.push({ field: 'Nope', values: ['x'] });
  expanded[0].values.push('Other');
  expect(
    visual.toVisual(ctx).pivotTableVisual!.chartConfiguration!.fieldOptions!.collapseStateOptions,
  ).toEqual([
    {
      target: { fieldDataPathValues: [{ fieldId: 'Brand.row.5', fieldValue: 'Acme' }] },
      state: 'EXPANDED',
    },
  ]);
});

test('a row column named with a plus is targeted whole; a joined name with no such column still splits', () => {
  const priceTax: FieldAgg = { ...brand, column: 'Price+Tax', label: 'Price+Tax' };
  const single = new QsPivotTable({
    title: 'P',
    datasetId: 'DS',
    rows: [priceTax],
    values: [rev],
    sortBy: 'Revenue',
    expanded: [{ field: 'Price+Tax', values: ['10'] }],
    visualId: 'pv-4',
  });
  expect(
    single.toVisual(ctx).pivotTableVisual!.chartConfiguration!.fieldOptions!.collapseStateOptions,
  ).toEqual([
    {
      target: { fieldDataPathValues: [{ fieldId: 'Price+Tax.row.4', fieldValue: '10' }] },
      state: 'EXPANDED',
    },
  ]);
  const split = new QsPivotTable(
    twoRows({
      collapsed: [{ field: 'Brand+Category', values: [], paths: [['Acme', 'Shoes']] }],
      visualId: 'pv-6',
    }),
  );
  expect(
    split.toVisual(ctx).pivotTableVisual!.chartConfiguration!.fieldOptions!.collapseStateOptions,
  ).toEqual([
    {
      target: {
        fieldDataPathValues: [
          { fieldId: 'Brand.row.6', fieldValue: 'Acme' },
          { fieldId: 'Category.row.6', fieldValue: 'Shoes' },
        ],
      },
      state: 'COLLAPSED',
    },
  ]);
});
