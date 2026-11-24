// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg, FieldRef } from '../../src/builders/field-ref';
import { ConditionalFormat } from '../../src/visuals/conditional';
import { Formats } from '../../src/visuals/formats';
import { SheetContext } from '../../src/visuals/base';
import { QsTable, QsTableProps } from '../../src/visuals/tables';
import {
  NumberFormatConfiguration,
  SimpleTotalAggregationFunction,
  SortDirection,
  TableConditionalFormattingOption,
  TableOrientation,
} from '../../src/generated';

const ctx: SheetContext = { sheetId: 's', containerWidthPx: 1920 };
const col = (name: string) => ({ dataSetIdentifier: 'DS', columnName: name });
const brand: FieldAgg = {
  column: 'brand',
  agg: '',
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
};
const date: FieldAgg = {
  column: 'date',
  agg: '',
  colType: ColumnType.DATETIME,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
  granularity: 'MONTH',
};
const cost: FieldAgg = {
  column: 'cost',
  agg: 'SUM',
  fmt: Formats.CURRENCY_USD,
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};
// the same column read raw: an unaggregated table takes columns without an aggregation function
const rawCost: FieldAgg = { ...cost, agg: '' };
const avgCost: FieldAgg = { ...cost, agg: 'AVERAGE' };
const brandCount: FieldAgg = { ...brand, agg: 'COUNT', categorical: true };

test('definition snapshot: aggregated table with sort, totals and auto widths', () => {
  const v = new QsTable({
    title: 'By brand',
    datasetId: 'DS',
    groupBy: [brand, date],
    values: [cost],
    sortColumn: 'cost',
    visualId: 'tbl-0007',
  }).toVisual(ctx);
  expect(v).toEqual({
    tableVisual: {
      visualId: 'tbl-0007',
      title: {
        visibility: 'VISIBLE',
        formatText: {
          richText:
            '<visual-title>\n  <block align="center">\n    By brand\n  </block>\n</visual-title>',
        },
      },
      subtitle: { visibility: 'VISIBLE' },
      chartConfiguration: {
        fieldWells: {
          tableAggregatedFieldWells: {
            groupBy: [
              { categoricalDimensionField: { fieldId: 'brand.grp.0007', column: col('brand') } },
              {
                dateDimensionField: {
                  fieldId: 'date.cat.0007',
                  column: col('date'),
                  dateGranularity: 'MONTH',
                  hierarchyId: 'date',
                },
              },
            ],
            values: [
              {
                numericalMeasureField: {
                  fieldId: 'cost.val.0007',
                  column: col('cost'),
                  aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                  formatConfiguration: Formats.CURRENCY_USD,
                },
              },
            ],
          },
        },
        sortConfiguration: {
          rowSort: [{ fieldSort: { fieldId: 'cost.val.0007', direction: 'DESC' } }],
          paginationConfiguration: undefined,
        },
        tableOptions: {
          headerStyle: {
            textWrap: 'WRAP',
            height: 40,
            fontConfiguration: { fontSize: { relative: 'SMALL' }, fontWeight: { name: 'BOLD' } },
            horizontalTextAlignment: 'CENTER',
          },
          cellStyle: { textWrap: 'WRAP', height: 30, horizontalTextAlignment: 'CENTER' },
          orientation: undefined,
        },
        totalOptions: {
          totalsVisibility: 'VISIBLE',
          placement: 'END',
          totalCellStyle: { fontConfiguration: { fontWeight: { name: 'BOLD' } } },
          totalAggregationOptions: undefined,
        },
        fieldOptions: {
          selectedFieldOptions: [
            { fieldId: 'brand.grp.0007', customLabel: undefined, width: '640px' },
            { fieldId: 'date.cat.0007', customLabel: undefined, width: '640px' },
            { fieldId: 'cost.val.0007', customLabel: undefined, width: '640px' },
          ],
          transposedTableOptions: undefined,
        },
      },
      actions: [],
    },
  });
});

test('auto widths follow the container width with an 80px floor', () => {
  const t = new QsTable({
    title: 'x',
    datasetId: 'DS',
    groupBy: [brand],
    values: [cost],
    visualId: 't-1',
  });
  const narrow = t.toVisual({ sheetId: 's', containerWidthPx: 100 });
  expect(narrow.tableVisual!.chartConfiguration!.fieldOptions!.selectedFieldOptions![0].width).toBe(
    '80px',
  );
  const fixed = new QsTable({
    title: 'x',
    datasetId: 'DS',
    groupBy: [brand],
    values: [cost],
    autoColWidths: false,
    visualId: 't-2',
  }).toVisual(ctx);
  expect(fixed.tableVisual!.chartConfiguration!.fieldOptions).toBeUndefined();
});

test('explicit labels and widths, unaggregated wells, pagination, horizontal orientation and label column width', () => {
  const v = new QsTable({
    title: 'x',
    datasetId: 'DS',
    groupBy: [brand],
    values: [rawCost],
    unaggregated: true,
    pagination: 25,
    orientation: TableOrientation.HORIZONTAL,
    rowHeaderWidth: '260px',
    fieldLabels: { brand: 'Brand' },
    fieldWidths: { cost: '120px' },
    showTotals: false,
    sortDir: SortDirection.ASC,
    sortColumn: 'brand',
    visualId: 't-3',
  }).toVisual(ctx).tableVisual!.chartConfiguration!;
  const wells = v.fieldWells!.tableUnaggregatedFieldWells!.values!;
  expect(wells).toHaveLength(2);
  expect(wells[0]).toEqual({ fieldId: 'brand.grp.3', column: col('brand') });
  expect(wells[1]).toEqual({
    fieldId: 'cost.val.3',
    column: col('cost'),
    formatConfiguration: { numberFormatConfiguration: Formats.CURRENCY_USD },
  });
  expect(v.sortConfiguration).toEqual({
    rowSort: [{ fieldSort: { fieldId: 'brand.grp.3', direction: 'ASC' } }],
    paginationConfiguration: { pageSize: 25, pageNumber: 1 },
  });
  expect(v.tableOptions!.orientation).toBe('HORIZONTAL');
  expect(v.totalOptions).toEqual({
    totalsVisibility: 'HIDDEN',
    placement: 'END',
    totalCellStyle: undefined,
    totalAggregationOptions: undefined,
  });
  // two wells over 1920px: floor(1920 / 2) = 960px; the explicit 120px wins for cost
  expect(v.fieldOptions!.selectedFieldOptions).toEqual([
    { fieldId: 'brand.grp.3', customLabel: 'Brand', width: '960px' },
    { fieldId: 'cost.val.3', customLabel: undefined, width: '120px' },
  ]);
  expect(v.fieldOptions!.transposedTableOptions).toEqual([
    { columnType: 'ROW_HEADER_COLUMN', columnWidth: '260px' },
  ]);
});

test('resolves a conditional format keyed by column name to the value field id', () => {
  const v = new QsTable({
    title: 'x',
    datasetId: 'DS',
    groupBy: [brand],
    values: [cost],
    conditionalFormatting: [ConditionalFormat.inRange('cost', '#FF0000', 0, 10)],
    visualId: 't-4',
  }).toVisual(ctx).tableVisual!;
  const rule = v.conditionalFormatting!.conditionalFormattingOptions![0];
  expect(rule.cell!.fieldId).toBe('cost.val.4');
  expect(rule.cell!.textFormat!.backgroundColor!.solid!.expression).toBe(
    '{cost} >= 0 AND {cost} <= 10',
  );
});

test('total aggregations are keyed by value column and validated', () => {
  const v = new QsTable({
    title: 'x',
    datasetId: 'DS',
    groupBy: [brand],
    values: [cost],
    totalAggregations: { cost: SimpleTotalAggregationFunction.AVERAGE },
    visualId: 't-5',
  }).toVisual(ctx).tableVisual!;
  expect(v.chartConfiguration!.totalOptions!.totalAggregationOptions).toEqual([
    {
      fieldId: 'cost.val.5',
      totalAggregationFunction: { simpleTotalAggregationFunction: 'AVERAGE' },
    },
  ]);
  expect(
    () =>
      new QsTable({
        title: 'T',
        datasetId: 'DS',
        groupBy: [brand],
        values: [cost],
        totalAggregations: { brand: SimpleTotalAggregationFunction.SUM },
      }),
  ).toThrow(/names columns that are not values: \["brand"\]/);
  expect(
    () =>
      new QsTable({
        title: 'T',
        datasetId: 'DS',
        groupBy: [brand],
        values: [cost],
        totalAggregations: { cost: 'MEDIAN' as SimpleTotalAggregationFunction },
      }),
  ).toThrow(/unsupported total aggregation/);
  expect(
    () => new QsTable({ title: 'T', datasetId: 'DS', groupBy: [brand], rowHeaderWidth: '1px' }),
  ).toThrow(/this table is VERTICAL/);
  // a sortColumn outside the field wells would pass synth and fail at deploy
  expect(
    () =>
      new QsTable({
        title: 'T',
        datasetId: 'DS',
        groupBy: [brand],
        values: [cost],
        sortColumn: 'nope',
      }),
  ).toThrow(/sortColumn 'nope' is not in the field wells \["brand","cost"\]/);
});

test('a numeric measure listed through FieldRef.dim() renders as a categorical dimension, a numeric dimension stays numeric', () => {
  const units = new FieldRef({
    name: 'units',
    colType: ColumnType.INTEGER,
    dataRole: DataRole.MEASURE,
    datasetSource: 'DS',
  });
  const rank = new FieldRef({
    name: 'rank',
    colType: ColumnType.INTEGER,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  });
  const wells = new QsTable({
    title: 'x',
    datasetId: 'DS',
    groupBy: [units.dim(), rank.dim()],
    values: [cost],
    visualId: 'tbl-9',
  }).toVisual(ctx).tableVisual!.chartConfiguration!.fieldWells!.tableAggregatedFieldWells!;
  expect(wells.groupBy![0]).toEqual({
    categoricalDimensionField: { fieldId: 'units.grp.9', column: col('units') },
  });
  expect(wells.groupBy![1]).toEqual({
    numericalDimensionField: { fieldId: 'rank.grp.9', column: col('rank') },
  });
});

const tableProps: QsTableProps = {
  title: 'T',
  datasetId: 'DS',
  groupBy: [brand],
  values: [cost],
  visualId: 'tbl-0007',
};
const configOf = (t: QsTable) => t.toVisual(ctx).tableVisual!.chartConfiguration!;
const SUM = SimpleTotalAggregationFunction.SUM;

test('two entries over one column are refused unless each carries its own field id', () => {
  expect(() => new QsTable({ ...tableProps, values: [cost, avgCost] })).toThrow(
    /QsTable 'T': values: column 'cost' appears twice; give each entry a fieldId/,
  );
  expect(
    () => new QsTable({ ...tableProps, values: [{ ...cost, fieldId: 'spend-sum' }, avgCost] }),
  ).toThrow(/values: column 'cost' appears twice/);
  expect(
    () => new QsTable({ ...tableProps, groupBy: [date, { ...date, granularity: 'YEAR' }] }),
  ).toThrow(/groupBy: column 'date' appears twice; give each entry a fieldId/);
  expect(
    () =>
      new QsTable({
        ...tableProps,
        values: [
          { ...cost, fieldId: 'x' },
          { ...avgCost, fieldId: 'x' },
        ],
      }),
  ).toThrow(/field id 'x' is used by two entries in the field wells/);
  const wells = configOf(
    new QsTable({
      ...tableProps,
      values: [
        { ...cost, fieldId: 'spend-sum' },
        { ...avgCost, fieldId: 'spend-avg' },
      ],
    }),
  ).fieldWells!.tableAggregatedFieldWells!;
  expect(wells.values!.map((v) => v.numericalMeasureField!.fieldId)).toEqual([
    'spend-sum',
    'spend-avg',
  ]);
});

test('a value field id is honored in the wells, the sort and the totals', () => {
  const named: QsTableProps = {
    ...tableProps,
    values: [
      { ...cost, fieldId: 'spend-sum' },
      { ...avgCost, fieldId: 'spend-avg' },
    ],
  };
  expect(
    () =>
      new QsTable({
        ...named,
        totalAggregations: { cost: SimpleTotalAggregationFunction.AVERAGE },
      }),
  ).toThrow(/totalAggregations: 'cost' names 2 entries in the field wells; name the field id/);
  expect(() => new QsTable({ ...named, sortColumn: 'cost' })).toThrow(
    /sortColumn: 'cost' names 2 entries in the field wells; name the field id/,
  );
  const v = configOf(new QsTable({ ...named, totalAggregations: { 'spend-avg': SUM } }));
  expect(v.totalOptions!.totalAggregationOptions).toEqual([
    { fieldId: 'spend-avg', totalAggregationFunction: { simpleTotalAggregationFunction: 'SUM' } },
  ]);
  // a lone value that carries a field id is reached by its column, and the total follows the well
  const lone = configOf(
    new QsTable({
      ...tableProps,
      values: [{ ...cost, fieldId: 'spend' }],
      sortColumn: 'cost',
      totalAggregations: { cost: SUM },
    }),
  );
  expect(lone.totalOptions!.totalAggregationOptions).toEqual([
    { fieldId: 'spend', totalAggregationFunction: { simpleTotalAggregationFunction: 'SUM' } },
  ]);
  expect(lone.sortConfiguration!.rowSort).toEqual([
    { fieldSort: { fieldId: 'spend', direction: 'DESC' } },
  ]);
});

test('a column in both groupBy and values gets distinct ids, and a column name for it is refused as ambiguous', () => {
  const both: QsTableProps = { ...tableProps, values: [brandCount] };
  const wells = configOf(new QsTable(both)).fieldWells!.tableAggregatedFieldWells!;
  expect(wells.groupBy![0].categoricalDimensionField!.fieldId).toBe('brand.grp.0007');
  expect(wells.values![0].categoricalMeasureField!.fieldId).toBe('brand.val.0007');
  const ambiguous = /'brand' is both a dimension and a value; name the field id/;
  expect(() => new QsTable({ ...both, sortColumn: 'brand' })).toThrow(ambiguous);
  expect(() => new QsTable({ ...both, fieldWidths: { brand: '100px' } })).toThrow(ambiguous);
  expect(() => new QsTable({ ...both, totalAggregations: { brand: SUM } })).toThrow(ambiguous);
  expect(
    () =>
      new QsTable({
        ...both,
        conditionalFormatting: [ConditionalFormat.inRange('brand', '#FF0000', 0, 10)],
      }),
  ).toThrow(ambiguous);
  // naming the field id renders, for the dimension and for the value alike
  const sorted = configOf(new QsTable({ ...both, sortFieldId: 'brand.grp.0007' }));
  expect(sorted.sortConfiguration!.rowSort).toEqual([
    { fieldSort: { fieldId: 'brand.grp.0007', direction: 'DESC' } },
  ]);
  const rule = ConditionalFormat.inRange('brand.val.0007', '#FF0000', 0, 10);
  const formatted = new QsTable({ ...both, conditionalFormatting: [rule] }).toVisual(ctx);
  expect(
    formatted.tableVisual!.conditionalFormatting!.conditionalFormattingOptions![0].cell!.fieldId,
  ).toBe('brand.val.0007');
  const widths = configOf(new QsTable({ ...both, fieldWidths: { 'brand.val.0007': '90px' } }));
  expect(widths.fieldOptions!.selectedFieldOptions).toEqual([
    { fieldId: 'brand.grp.0007', customLabel: undefined, width: '960px' },
    { fieldId: 'brand.val.0007', customLabel: undefined, width: '90px' },
  ]);
});

test('an unaggregated table checks the format shape and picks the format member from the column type', () => {
  const sku: FieldAgg = { ...brand, column: 'sku' };
  const stamp: FieldAgg = {
    column: 'ts',
    agg: '',
    colType: ColumnType.DATETIME,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
    fmt: Formats.CURRENCY_USD,
  };
  const valueOf = (v: FieldAgg) =>
    configOf(new QsTable({ ...tableProps, values: [v], unaggregated: true, visualId: 'tbl-3' }))
      .fieldWells!.tableUnaggregatedFieldWells!.values![1];
  expect(() => valueOf({ ...rawCost, fmt: {} as NumberFormatConfiguration })).toThrow(
    /must be a NumberFormatConfiguration/,
  );
  expect(valueOf({ ...rawCost, fmt: Formats.CURRENCY_USD })).toEqual({
    fieldId: 'cost.val.3',
    column: col('cost'),
    formatConfiguration: { numberFormatConfiguration: Formats.CURRENCY_USD },
  });
  expect(valueOf({ ...sku, fmt: Formats.CURRENCY_USD })).toEqual({
    fieldId: 'sku.val.3',
    column: col('sku'),
    formatConfiguration: {
      stringFormatConfiguration: {
        numericFormatConfiguration: Formats.CURRENCY_USD.formatConfiguration,
      },
    },
  });
  expect(valueOf(stamp)).toEqual({ fieldId: 'ts.val.3', column: col('ts') });
  expect(valueOf(stamp)).not.toHaveProperty('formatConfiguration');
});

test('an unaggregated table refuses an aggregation or a date granularity instead of dropping it', () => {
  expect(() => new QsTable({ ...tableProps, unaggregated: true })).toThrow(
    /QsTable 'T': unaggregated tables take raw columns; 'cost' carries sum\(\)/,
  );
  expect(
    () => new QsTable({ ...tableProps, groupBy: [date], values: [rawCost], unaggregated: true }),
  ).toThrow(/unaggregated tables take raw columns; 'date' carries a MONTH date granularity/);
  expect(
    new QsTable({ ...tableProps, groupBy: [brand], values: [rawCost], unaggregated: true }),
  ).toBeInstanceOf(QsTable);
});

test('sortFieldId alone sorts, and a sort or conditional field id outside the wells is refused naming the field ids', () => {
  const sortOf = (o: Partial<QsTableProps>) =>
    configOf(new QsTable({ ...tableProps, ...o })).sortConfiguration!.rowSort;
  expect(sortOf({ sortFieldId: 'cost.val.0007' })).toEqual([
    { fieldSort: { fieldId: 'cost.val.0007', direction: 'DESC' } },
  ]);
  expect(sortOf({ sortFieldId: 'brand.grp.0007', sortDir: SortDirection.ASC })).toEqual([
    { fieldSort: { fieldId: 'brand.grp.0007', direction: 'ASC' } },
  ]);
  // sortFieldId outranks sortColumn
  expect(sortOf({ sortColumn: 'brand', sortFieldId: 'cost.val.0007' })).toEqual([
    { fieldSort: { fieldId: 'cost.val.0007', direction: 'DESC' } },
  ]);
  expect(() => new QsTable({ ...tableProps, sortFieldId: 'cots' }).toVisual(ctx)).toThrow(
    /QsTable 'T': sortFieldId 'cots' is not a field id or a column in the wells; field ids: \["brand\.grp\.0007","cost\.val\.0007"\]/,
  );
  expect(() =>
    new QsTable({
      ...tableProps,
      conditionalFormatting: [ConditionalFormat.inRange('cots', '#FF0000', 0, 10)],
    }).toVisual(ctx),
  ).toThrow(
    /conditionalFormatting cell\.fieldId 'cots' is not a field id or a column in the wells; field ids: \["brand\.grp\.0007","cost\.val\.0007"\]/,
  );
});

test('field widths and the label column width must be pixel lengths', () => {
  expect(() => new QsTable({ ...tableProps, fieldWidths: { cost: '120' } })).toThrow(
    /QsTable 'T': fieldWidths\['cost'\] '120' must be a string of pixels such as '120px'/,
  );
  expect(() => new QsTable({ ...tableProps, fieldWidths: { cost: '' } })).toThrow(
    /fieldWidths\['cost'\] '' must be a string of pixels/,
  );
  expect(new QsTable({ ...tableProps, fieldWidths: { cost: '120px' } }).fieldWidths).toEqual({
    cost: '120px',
  });
  const horizontal: QsTableProps = { ...tableProps, orientation: TableOrientation.HORIZONTAL };
  expect(() => new QsTable({ ...horizontal, rowHeaderWidth: '' })).toThrow(
    /QsTable 'T': rowHeaderWidth '' must be a string of pixels/,
  );
  expect(() => new QsTable({ ...horizontal, rowHeaderWidth: '260' })).toThrow(
    /rowHeaderWidth '260' must be a string of pixels/,
  );
  const v = configOf(new QsTable({ ...horizontal, rowHeaderWidth: '260px' }));
  expect(v.fieldOptions!.transposedTableOptions).toEqual([
    { columnType: 'ROW_HEADER_COLUMN', columnWidth: '260px' },
  ]);
});

test('each entry keeps its own label, fieldLabels outranks it, and a field id from dim() reaches the wells', () => {
  const rank = new FieldRef({
    name: 'rank',
    colType: ColumnType.INTEGER,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  });
  const labeled = configOf(
    new QsTable({
      ...tableProps,
      groupBy: [
        { ...brand, label: 'Name' },
        { ...date, label: 'Month' },
        rank.dim('Rank', 'rank-id'),
      ],
      values: [{ ...brandCount, label: 'Rows' }],
      fieldLabels: { date: 'Period' },
      autoColWidths: false,
    }),
  );
  expect(labeled.fieldWells!.tableAggregatedFieldWells!.groupBy![2]).toEqual({
    numericalDimensionField: { fieldId: 'rank-id', column: col('rank') },
  });
  expect(labeled.fieldOptions!.selectedFieldOptions).toEqual([
    { fieldId: 'brand.grp.0007', customLabel: 'Name', width: undefined },
    { fieldId: 'date.cat.0007', customLabel: 'Period', width: undefined },
    { fieldId: 'rank-id', customLabel: 'Rank', width: undefined },
    { fieldId: 'brand.val.0007', customLabel: 'Rows', width: undefined },
  ]);
  const byColumn = configOf(
    new QsTable({ ...tableProps, groupBy: [rank.dim('Rank', 'rank-id')], sortColumn: 'rank' }),
  );
  expect(byColumn.sortConfiguration!.rowSort).toEqual([
    { fieldSort: { fieldId: 'rank-id', direction: 'DESC' } },
  ]);
});

test('a conditional rule without a cell passes through unchanged', () => {
  const rowRule: TableConditionalFormattingOption = {
    row: { backgroundColor: { solid: { expression: '{cost} > 1', color: '#FF0000' } } },
  };
  const v = new QsTable({ ...tableProps, conditionalFormatting: [rowRule] }).toVisual(ctx);
  expect(v.tableVisual!.conditionalFormatting!.conditionalFormattingOptions).toEqual([rowRule]);
});
