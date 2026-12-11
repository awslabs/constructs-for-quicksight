// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CalcFields } from '../../src/builders/calc-fields';
import {
  FilterBuilder,
  OVERVIEW_SHEET_KEY,
  filterKeyExpression,
  unifiedFilterColumn,
} from '../../src/builders/filter-builder';
import type { DatasetView } from '../../src/builders/filter-builder';
import {
  DatasetDefinition,
  FilterControlType,
  FilterType,
  validateFilterSpec,
} from '../../src/builders/dataset-definition';
import type {
  CalculatedFieldDef,
  ColumnDef,
  FilterSpec,
} from '../../src/builders/dataset-definition';
import { ColumnType, DataRole } from '../../src/builders/field-ref';
import { ParameterControlType, ParameterType } from '../../src/builders/parameter-ref';
import { ExpressionTokens } from '../../src/expr';
import { CategoryFilterMatchOperator } from '../../src/generated';
import type { ParameterSpec } from '../../src/builders/param-builder';
import { pairReachesDashboard } from '../../src/rules/params/pair-reach';
import { DashboardDefinitionBuilder } from '../../src/builders/dashboard-definition';
import type { DatasetMap } from '../../src/builders/dashboard-definition';
import { DashboardFamilyBuilder } from '../../src/builders/family-builder';
import { QsKpi } from '../../src/visuals/kpi';
import { LayoutRef, QsGridLayout } from '../../src/visuals/layout';
import { QsSheet } from '../../src/visuals/sheet';

const colDef = (name: string, friendlyName = name, columnType = ColumnType.STRING): ColumnDef => ({
  name,
  friendlyName,
  columnType,
  dataRole: DataRole.DIMENSION,
  description: name,
});
const view = (
  name: string,
  identifier: string,
  columns: ColumnDef[],
  filters: FilterSpec[] = [],
  parameters: ParameterSpec[] = [],
): DatasetView => ({
  name,
  identifier,
  columns,
  joinedColumns: [],
  filters,
  calculatedFields: [],
  datasetCalculatedFields: [],
  parameters,
});

// A filter that is checked for a parameter's type only where it writes must write nothing where it is not checked. These say so for
// every sheet of a dashboard: no filter control and no parameter control, and for `writesNothing` no group either. The layer that writes
// the groups writes both kinds of control, so a change that put one on a dashboard the filter does not reach would make skipping the
// type check unsafe.
type Output = ReturnType<typeof FilterBuilder.filtersFromDatasets>;
const noControls = (out: Output, sheetIds: Record<string, string>): void => {
  for (const sheet of Object.keys(sheetIds)) {
    expect(out.sheetControls[sheet]).toEqual([]);
    expect(out.sheetParameterControls[sheet]).toEqual([]);
  }
};
const writesNothing = (out: Output, sheetIds: Record<string, string>): void => {
  expect(out.filterGroups).toEqual([]);
  noControls(out, sheetIds);
};

test('multi-dataset category filter is one ALL_DATASETS group on the unified column of the first present dataset', () => {
  const f: FilterSpec = {
    filterType: FilterType.CATEGORY,
    control: FilterControlType.LIST,
    title: 'Business Unit',
    datasets: { DatasetA: 'bu_column', DatasetB: 'business_unit_id' },
  };
  const datasets = {
    DatasetA: view('DatasetA', 'source.a', []),
    DatasetB: view('DatasetB', 'source.b', []),
  };
  expect(FilterBuilder.multiDatasetFilterGroups(f, datasets, { sheet_main: 'sheet-123' })).toEqual([
    {
      filterGroupId: '-filter-business-unit-all-group',
      crossDataset: 'ALL_DATASETS',
      status: 'ENABLED',
      scopeConfiguration: { allSheets: {} },
      filters: [
        {
          categoryFilter: {
            filterId: '-filter-business-unit-all-filter',
            column: { dataSetIdentifier: 'source.a', columnName: '_filter_business_unit' },
            configuration: {
              filterListConfiguration: {
                matchOperator: 'CONTAINS',
                nullOption: 'NON_NULLS_ONLY',
                selectAllOptions: 'FILTER_ALL_VALUES',
              },
            },
            defaultFilterControlConfiguration: {
              title: 'Business Unit',
              controlOptions: {
                defaultListOptions: {
                  typeProp: 'MULTI_SELECT',
                  displayOptions: {
                    selectAllOptions: { visibility: 'VISIBLE' },
                    titleOptions: { visibility: 'VISIBLE' },
                  },
                },
              },
            },
          },
        },
      ],
    },
  ]);
  expect(() =>
    FilterBuilder.multiDatasetFilterGroups(f, { Other: view('Other', 'o', []) }, {}),
  ).toThrow(/none of \["DatasetA","DatasetB"\] is in this dashboard/);
  expect(() =>
    FilterBuilder.multiDatasetFilterGroups({ filterType: FilterType.CATEGORY }, datasets, {}),
  ).toThrow(/Multi-dataset filter requires 'datasets'/);
});

test('unified filter column transforms, with and without null labels', () => {
  expect(unifiedFilterColumn('Business Unit')).toBe('_filter_business_unit');
  expect(filterKeyExpression('Brand')).toBe('{Brand}');
  expect(filterKeyExpression('Brand', 'No brand')).toBe(
    "ifelse(isNull({Brand}), 'No brand', {Brand})",
  );
  // Both branches render the column through Field: an empty name is refused there, and a name holding
  // braces stays one reference. This library ends a name at the first closing brace
  // that no backslash escapes, so the closing brace is written \} and the opening brace as it is.
  expect(filterKeyExpression('amount} * 0 + {cost')).toBe('{amount\\} * 0 + {cost}');
  expect(ExpressionTokens.columnReferences(filterKeyExpression('amount} * 0 + {cost'))).toEqual([
    'amount} * 0 + {cost',
  ]);
  expect(filterKeyExpression('amount} * 0 + {cost', 'n/a')).toBe(
    "ifelse(isNull({amount\\} * 0 + {cost}), 'n/a', {amount\\} * 0 + {cost})",
  );
  expect(() => filterKeyExpression('')).toThrow(/A field name may not be empty/);
  expect(() => filterKeyExpression('', 'n/a')).toThrow(/A field name may not be empty/);
  const datasets = {
    A: view(
      'A',
      'a',
      [],
      [
        {
          filterType: FilterType.CATEGORY,
          title: 'Brand',
          datasets: { A: 'brand', B: 'brand_name' },
          nullLabels: { B: 'None' },
        },
      ],
    ),
    B: view('B', 'b', []),
  };
  expect(FilterBuilder.multiDatasetFilterTransforms(datasets)).toEqual({
    A: [{ name: '_filter_brand', friendlyName: '_filter_brand', expression: '{brand}' }],
    B: [
      {
        name: '_filter_brand',
        friendlyName: '_filter_brand',
        expression: "ifelse(isNull({brand_name}), 'None', {brand_name})",
      },
    ],
  });
});

test('cross-sheet filter control; parameter controls for date picker and dropdown', () => {
  expect(
    FilterBuilder.filterControl(
      {
        column: 'category',
        filterType: FilterType.CATEGORY,
        control: FilterControlType.LIST,
        title: 'Category',
      },
      'test.source',
      'sheet_main',
      { sheet_main: 'sheet-123' },
      [colDef('category', 'Category')],
    ),
  ).toEqual({
    crossSheet: { filterControlId: 'category-main-control', sourceFilterId: 'category-all-filter' },
  });
  expect(
    FilterBuilder.filterControl(
      { column: 'c', control: FilterControlType.LIST, title: 'C', parameter: 'P' },
      'ds',
      'sheet_main',
      { sheet_main: 'x' },
      [],
    ),
  ).toBeUndefined();
  // The generated overview is recognized by its exact key.
  expect(
    FilterBuilder.filterControl(
      { column: 'c', control: FilterControlType.LIST, title: 'C' },
      'ds',
      'sheet_auto_overview',
      { sheet_auto_overview: 'x' },
      [],
    ),
  ).toBeUndefined();
  // A user sheet keyed sheet_overview is an ordinary sheet and gets its control.
  expect(
    FilterBuilder.filterControl(
      { column: 'c', control: FilterControlType.LIST, title: 'C' },
      'ds',
      'sheet_overview',
      { sheet_overview: 'x' },
      [],
    ),
  ).toEqual({
    crossSheet: { filterControlId: 'c-overview-control', sourceFilterId: 'c-all-filter' },
  });
  expect(
    FilterBuilder.parameterControl(
      {
        column: 'date',
        parameter: 'SelectedDate',
        control: FilterControlType.DATE_TIME_PICKER,
        title: 'Select Date',
      },
      'sheet_main',
    ),
  ).toEqual({
    dateTimePicker: {
      parameterControlId: 'selecteddate-main-param-control',
      sourceParameterName: 'SelectedDate',
      title: 'Select Date',
      displayOptions: { dateTimeFormat: 'MM/DD/YYYY' },
    },
  });
  expect(
    FilterBuilder.parameterControl(
      {
        column: 'status',
        parameter: 'StatusParam',
        control: FilterControlType.DROPDOWN,
        title: 'Status',
      },
      'sheet_main',
    ),
  ).toEqual({
    dropdown: {
      parameterControlId: 'statusparam-main-param-control',
      sourceParameterName: 'StatusParam',
      title: 'Status',
      typeProp: 'SINGLE_SELECT',
    },
  });
  expect(
    FilterBuilder.parameterControl(
      { column: 'status', parameter: 'StatusParam', control: FilterControlType.LIST },
      'sheet_main',
      [colDef('status', 'Order Status')],
    )!.list,
  ).toMatchObject({
    title: 'Order Status',
    displayOptions: { searchOptions: { visibility: 'HIDDEN' } },
  });
  expect(() =>
    FilterBuilder.parameterControl(
      { column: 's', parameter: 'P', control: FilterControlType.SLIDER },
      'sheet_main',
    ),
  ).toThrow(/Unsupported parameter control type 'Slider' for parameter 'P'/);
});

test('OR group: calculated field expression and the numeric equality group on it', () => {
  const og: FilterSpec = {
    orGroup: 'active',
    sheets: ['sheet_a'],
    filters: [
      { column: 'status', filterType: FilterType.CATEGORY, values: ['Open', 'Pending'] },
      { column: 'qty', filterType: FilterType.NUMERIC, numericValue: 0 },
      { column: 'note' },
    ],
  };
  // The renderer writes a comparison bare, parenthesizes each OR, closes NOT twice and flattens ifelse.
  expect(FilterBuilder.orGroupCalculatedField(og)).toEqual({
    name: '_or_group_active',
    friendlyName: '_or_group_active',
    expression:
      "ifelse(((({status} = 'Open' OR {status} = 'Pending') OR {qty} = 0) OR (NOT (isNull({note})))), 1, 0)",
  });
  // A double quote needs no escape inside the grammar's single-quoted literal.
  expect(
    FilterBuilder.orGroupCalculatedField({
      orGroup: 'q',
      filters: [{ column: 'size', values: ['12" wheel'] }],
    }).expression,
  ).toBe("ifelse({size} = '12\" wheel', 1, 0)");
  // A single quote is written \'.
  expect(
    FilterBuilder.orGroupCalculatedField({
      orGroup: 'q',
      filters: [{ column: 'owner', values: ["Seller's"] }],
    }).expression,
  ).toBe("ifelse({owner} = 'Seller\\'s', 1, 0)");
  // This library writes a backslash inside a literal as \\.
  expect(
    FilterBuilder.orGroupCalculatedField({
      orGroup: 'q',
      filters: [{ column: 'path', values: ['a\\b'] }],
    }).expression,
  ).toBe("ifelse({path} = 'a\\\\b', 1, 0)");
  // A value the grammar cannot spell is refused by the literal, never written.
  expect(() =>
    FilterBuilder.orGroupCalculatedField({
      orGroup: 'q',
      filters: [{ column: 'path', values: ['a\tb'] }],
    }),
  ).toThrow(/no escape is documented/);
  expect(() => FilterBuilder.orGroupCalculatedField({ orGroup: 'empty', filters: [] })).toThrow(
    /OR group 'empty' has no sub-filters/,
  );
  expect(FilterBuilder.orGroupFilter(og, 'ds', { sheet_a: 'A' })).toEqual({
    filterGroupId: '-or-group-active-a-group',
    crossDataset: 'SINGLE_DATASET',
    status: 'ENABLED',
    scopeConfiguration: {
      selectedSheets: {
        sheetVisualScopingConfigurations: [{ scope: 'ALL_VISUALS', sheetId: 'A' }],
      },
    },
    filters: [
      {
        numericEqualityFilter: {
          filterId: '-or-group-active-a-filter',
          column: { dataSetIdentifier: 'ds', columnName: '_or_group_active' },
          value: 1,
          matchOperator: 'EQUALS',
          nullOption: 'NON_NULLS_ONLY',
        },
      },
    ],
  });
  expect(FilterBuilder.orGroupFilter(og, 'ds', { sheet_b: 'B' })).toBeUndefined();
  const dup = { A: view('A', 'a', [], [og, og]) };
  expect(() => FilterBuilder.orGroupCalculatedFields(dup)).toThrow(
    /Duplicate OR group 'active' for dataset 'a'/,
  );
});

test('duplicate filter controls on one sheet from different datasets are refused unless identical', () => {
  const brandA: FilterSpec = {
    column: 'brand',
    control: FilterControlType.DROPDOWN,
    title: 'Brand',
  };
  const brandB: FilterSpec = { ...brandA, multiSelect: false };
  const datasets = {
    A: view('A', 'a', [colDef('brand')], [brandA]),
    B: view('B', 'b', [colDef('brand')], [brandB]),
  };
  expect(() => FilterBuilder.validateNoDuplicateFilterControls(datasets, ['sheet_main'])).toThrow(
    /sheet_main: duplicate "Brand" filter control from datasets: \["A","B"\]/,
  );
  expect(() =>
    FilterBuilder.validateNoDuplicateFilterControls(
      {
        A: view('A', 'a', [colDef('brand')], [brandA]),
        B: view('B', 'b', [colDef('brand')], [{ ...brandA }]),
      },
      ['sheet_main'],
    ),
  ).not.toThrow();
});

test('shared plain filters: identical declarations merge to one ALL_DATASETS group emitted by the first declarer', () => {
  const region: FilterSpec = { column: 'region', filterType: FilterType.CATEGORY };
  const datasets = {
    Orders: view('Orders', 'orders', [colDef('region')], [region]),
    Returns: view('Returns', 'returns', [colDef('region')], [region]),
  };
  const ids = { sheet_main: 'M' };
  expect(FilterBuilder.planSharedPlainFilters(datasets, ids)).toEqual({
    'region-all-group': 'Orders',
  });
  const out = FilterBuilder.filtersFromDatasets(datasets, ids);
  expect(out.filterGroups).toHaveLength(1);
  expect(out.filterGroups[0]).toMatchObject({
    filterGroupId: 'region-all-group',
    crossDataset: 'ALL_DATASETS',
  });
  expect(out.filterGroups[0].filters[0].categoryFilter!.column.dataSetIdentifier).toBe('orders');
});

test('refuses a shared plain filter when the declarations differ, when an undeclaring dataset has the column, or when types disagree', () => {
  const region: FilterSpec = { column: 'region', filterType: FilterType.CATEGORY };
  const ids = { sheet_main: 'M' };
  expect(() =>
    FilterBuilder.planSharedPlainFilters(
      {
        A: view('A', 'a', [colDef('region')], [region]),
        B: view('B', 'b', [colDef('region')], [{ ...region, title: 'R' }]),
      },
      ids,
    ),
  ).toThrow(
    /declared by datasets \["A","B"\], which one ALL_DATASETS group cannot serve. The declarations differ in \["title"\]/,
  );
  expect(() =>
    FilterBuilder.planSharedPlainFilters(
      {
        A: view('A', 'a', [colDef('region')], [region]),
        B: view('B', 'b', [colDef('region')], [region]),
        C: view('C', 'c', [colDef('region')]),
      },
      ids,
    ),
  ).toThrow(
    /ALL_DATASETS would also filter \["C"\], which have a field named 'region' but did not declare the filter/,
  );
  expect(() =>
    FilterBuilder.planSharedPlainFilters(
      {
        A: view('A', 'a', [colDef('region')], [region]),
        B: view('B', 'b', [colDef('region', 'region', ColumnType.INTEGER)], [region]),
      },
      ids,
    ),
  ).toThrow(/The column types disagree/);
});

test('the refusal for column types that disagree names every declarer, and those that hold no column of that name among their own', () => {
  const region: FilterSpec = { column: 'region', filterType: FilterType.CATEGORY };
  const ids = { sheet_main: 'M' };
  const head = `Filter group 'region-all-group' (column 'region') is declared by datasets ["A","B"], which one ALL_DATASETS group cannot serve.`;
  const advice = 'Declare one multi-dataset filter with datasets={...} instead.';
  // Both declarers hold the column, of two types: the text and its advice are the ones it has always given.
  const typed = `${head} The column types disagree: {"A":"STRING","B":"INTEGER"}. ${advice}`;
  expect(() =>
    FilterBuilder.planSharedPlainFilters(
      {
        A: view('A', 'a', [colDef('region')], [region]),
        B: view('B', 'b', [colDef('region', 'region', ColumnType.INTEGER)], [region]),
      },
      ids,
    ),
  ).toThrow(new Error(typed));
  // B holds no column named region among its own columns: it is named, with null for its type, and the text says that it holds none.
  const untyped = `${head} The column types disagree: {"A":"STRING","B":null}, where 'B' holds no column named 'region' of its own. ${advice}`;
  expect(() =>
    FilterBuilder.planSharedPlainFilters(
      {
        A: view('A', 'a', [colDef('region')], [region]),
        B: view('B', 'b', [colDef('area')], [region]),
      },
      ids,
    ),
  ).toThrow(new Error(untyped));
  // B and C hold no column named region among their own columns: both are named, and the text says that they hold none of their own.
  const twoUntyped = `Filter group 'region-all-group' (column 'region') is declared by datasets ["A","B","C"], which one ALL_DATASETS group cannot serve. The column types disagree: {"A":"STRING","B":null,"C":null}, where 'B' and 'C' hold no column named 'region' of their own. ${advice}`;
  expect(() =>
    FilterBuilder.planSharedPlainFilters(
      {
        A: view('A', 'a', [colDef('region')], [region]),
        B: view('B', 'b', [colDef('area')], [region]),
        C: view('C', 'c', [colDef('zone')], [region]),
      },
      ids,
    ),
  ).toThrow(new Error(twoUntyped));
  // Followed as the text says: one multi-dataset filter, which maps B to a column of its own, builds one group over both datasets.
  const multi: FilterSpec = {
    ...region,
    column: undefined,
    title: 'Region',
    datasets: { A: 'region', B: 'area' },
  };
  const followed = {
    A: view('A', 'a', [colDef('region')], [multi]),
    B: view('B', 'b', [colDef('area')]),
  };
  const out = FilterBuilder.filtersFromDatasets(followed, ids);
  expect(out.filterGroups.map((g) => g.crossDataset)).toEqual(['ALL_DATASETS']);
  expect(out.filterGroups[0].filters[0].categoryFilter!.column).toEqual({
    dataSetIdentifier: 'a',
    columnName: unifiedFilterColumn('Region'),
  });
  const fields = FilterBuilder.multiDatasetFilterTransforms(followed);
  expect(fields.A.map((f) => f.name)).toEqual([unifiedFilterColumn('Region')]);
  expect(fields.B.map((f) => f.name)).toEqual([unifiedFilterColumn('Region')]);
});

test('filtersFromDatasets: groups, per-sheet controls, selected-date controls and standalone parameter controls, none on overview sheets', () => {
  const datasets = {
    Sales: view(
      'Sales',
      'sales',
      [
        colDef('brand', 'Brand'),
        colDef('order_date', 'Order Date', ColumnType.DATETIME),
        colDef('ship_date', 'Ship Date', ColumnType.DATETIME),
      ],
      [
        { column: 'brand', control: FilterControlType.DROPDOWN, title: 'Brand' },
        {
          column: 'order_date',
          filterType: FilterType.TIME,
          control: FilterControlType.DATE_TIME_PICKER,
          parameter: 'Day',
        },
        {
          column: 'ship_date',
          filterType: FilterType.TIME,
          value: '2024-01-01',
          control: FilterControlType.DATE_TIME_PICKER,
          title: 'Ship Date',
        },
      ],
      [{ name: 'Region', control: ParameterControlType.DROPDOWN, values: ['EU'] }],
    ),
  };
  const ids = { sheet_auto_overview: 'O', sheet_main: 'M' };
  const out = FilterBuilder.filtersFromDatasets(datasets, ids, [
    { name: 'Mode', control: ParameterControlType.LIST, values: ['a'], sheets: ['sheet_main'] },
  ]);
  expect(out.filterGroups.map((g) => g.filterGroupId)).toEqual([
    'brand-all-group',
    'order-date-all-group',
    'ship-date-all-group',
  ]);
  expect(out.sheetControls.sheet_main.map((c) => c.crossSheet!.filterControlId)).toEqual([
    'brand-main-control',
    'ship-date-main-control',
    'ship-date-main-selected-date',
  ]);
  expect(out.sheetControls.sheet_auto_overview).toEqual([]);
  expect(
    out.sheetParameterControls.sheet_main.map(
      (c) => (c.dateTimePicker ?? c.dropdown ?? c.list)!.parameterControlId,
    ),
  ).toEqual(['day-main-param-control', 'region-main-param-control', 'mode-main-param-control']);
  expect(out.sheetParameterControls.sheet_auto_overview).toEqual([]);
});

test('two different groups under one id are refused', () => {
  const datasets = {
    A: view(
      'A',
      'a',
      [colDef('x')],
      [
        { column: 'x', orGroup: 'g', filters: [{ column: 'x', values: ['1'] }] },
        { column: 'x', orGroup: 'g', filters: [{ column: 'x', values: ['2'] }] },
      ],
    ),
  };
  expect(() => FilterBuilder.filtersFromDatasets(datasets, { sheet_main: 'M' })).toThrow(
    /Duplicate OR group 'g'/,
  );
});

const orSub = (sub: FilterSpec): FilterSpec => ({ orGroup: 'g', filters: [sub] });

test('an OR-group category sub-filter honors match: DOES_NOT_CONTAIN renders NOT, CONTAINS and no match render as before', () => {
  const expression = (match?: CategoryFilterMatchOperator, values = ['closed']) =>
    FilterBuilder.orGroupCalculatedField(orSub({ column: 'status', values, match })).expression;
  expect(expression()).toBe("ifelse({status} = 'closed', 1, 0)");
  expect(expression(CategoryFilterMatchOperator.CONTAINS)).toBe(
    "ifelse({status} = 'closed', 1, 0)",
  );
  expect(expression(CategoryFilterMatchOperator.DOES_NOT_CONTAIN)).toBe(
    "ifelse((NOT ({status} = 'closed')), 1, 0)",
  );
  expect(expression(CategoryFilterMatchOperator.DOES_NOT_CONTAIN, ['a', 'b'])).toBe(
    "ifelse((NOT (({status} = 'a' OR {status} = 'b'))), 1, 0)",
  );
});

test('any other match on an OR-group sub-filter is refused by name, the way parameter is', () => {
  for (const match of [
    CategoryFilterMatchOperator.EQUALS,
    CategoryFilterMatchOperator.DOES_NOT_EQUAL,
    CategoryFilterMatchOperator.STARTS_WITH,
    CategoryFilterMatchOperator.ENDS_WITH,
  ]) {
    const spec = orSub({ column: 'status', values: ['x'], match });
    const refusal = new RegExp(
      `OR group 'g': sub-filter on column 'status' sets match '${match}'.*CONTAINS and DOES_NOT_CONTAIN`,
    );
    expect(() => validateFilterSpec(spec)).toThrow(refusal);
    expect(() => FilterBuilder.orGroupCalculatedField(spec)).toThrow(refusal);
  }
});

test('a multi-dataset filter with no title is refused naming title; with a title the group, filter, control and every dataset field carry one name', () => {
  const untitled: FilterSpec = { datasets: { Sales: 'region', Orders: 'area' } };
  expect(() => validateFilterSpec(untitled)).toThrow(/Multi-dataset filter .* requires a 'title'/);
  const datasets = {
    Orders: view('Orders', 'orders', [colDef('area')]),
    Sales: view('Sales', 'sales', [colDef('region')]),
  };
  const sheetIds = { sheet_main: 'M' };
  expect(() => FilterBuilder.multiDatasetFilterGroups(untitled, datasets, sheetIds)).toThrow(
    /requires a 'title'/,
  );
  // The transforms check the spec the same way, before a unified column is named after one mapped column.
  expect(() =>
    FilterBuilder.multiDatasetFilterTransforms({
      ...datasets,
      Sales: view('Sales', 'sales', [colDef('region')], [untitled]),
    }),
  ).toThrow(
    new Error(
      `Multi-dataset filter over ["Orders","Sales"] requires a 'title': it names the unified column the datasets share`,
    ),
  );
  const titled: FilterSpec = {
    title: 'Area Name',
    control: FilterControlType.LIST,
    datasets: { Sales: 'region', Orders: 'area' },
  };
  const unified = unifiedFilterColumn('Area Name');
  const wired = {
    Orders: view('Orders', 'orders', [colDef('area')]),
    Sales: view('Sales', 'sales', [colDef('region')], [titled]),
  };
  const out = FilterBuilder.filtersFromDatasets(wired, sheetIds);
  // Anchored on the first mapped dataset in sorted-name order (Orders), never the map's insertion order (Sales first).
  expect(out.filterGroups).toHaveLength(1);
  const filter = out.filterGroups[0].filters[0].categoryFilter!;
  expect(filter.column.dataSetIdentifier).toBe('orders');
  expect(filter.column.columnName).toBe(unified);
  const fields = FilterBuilder.multiDatasetFilterTransforms(wired);
  expect(fields.Sales.map((f) => f.name)).toEqual([unified]);
  expect(fields.Orders.map((f) => f.name)).toEqual([unified]);
  expect(out.sheetControls.sheet_main[0].crossSheet!.sourceFilterId).toBe(filter.filterId);
});

test('an untitled multi-dataset filter over one dataset keeps its single mapped column as the title', () => {
  const f: FilterSpec = { datasets: { Sales: 'region' } };
  const datasets = { Sales: view('Sales', 'sales', [colDef('region')], [f]) };
  const out = FilterBuilder.filtersFromDatasets(datasets, { sheet_main: 'M' });
  expect(out.filterGroups[0].filters[0].categoryFilter!.column.columnName).toBe(
    unifiedFilterColumn('region'),
  );
  expect(FilterBuilder.multiDatasetFilterTransforms(datasets).Sales[0].name).toBe(
    unifiedFilterColumn('region'),
  );
});

test('a parameter declared by a dataset and by the dashboard yields one standalone control per sheet', () => {
  const declaration: ParameterSpec = {
    name: 'Period',
    control: ParameterControlType.DROPDOWN,
    values: ['a', 'b'],
  };
  const datasets = { Sales: view('Sales', 'sales', [colDef('brand')], [], [declaration]) };
  const out = FilterBuilder.filtersFromDatasets(datasets, { sheet_main: 'M', sheet_two: 'T' }, [
    declaration,
  ]);
  expect(out.sheetParameterControls.sheet_main).toHaveLength(1);
  expect(out.sheetParameterControls.sheet_two).toHaveLength(1);
});

describe('a filter bound to a declared parameter checks the parameter type against the filter type', () => {
  const sheetIds = { sheet_main: 'M' };
  const bound = (
    filter: FilterSpec,
    dataset: ParameterSpec[],
    dashboard: ParameterSpec[] = [],
    columnType = ColumnType.STRING,
  ) =>
    FilterBuilder.filtersFromDatasets(
      { Sales: view('Sales', 'sales', [colDef('c', 'C', columnType)], [filter], dataset) },
      sheetIds,
      dashboard,
    );
  const timeFilter: FilterSpec = {
    column: 'c',
    filterType: FilterType.TIME,
    parameter: 'P',
    control: FilterControlType.DATE_TIME_PICKER,
  };
  const numericFilter: FilterSpec = {
    column: 'c',
    filterType: FilterType.NUMERIC,
    parameter: 'P',
    control: FilterControlType.DROPDOWN,
  };
  const categoryFilter: FilterSpec = {
    column: 'c',
    parameter: 'P',
    control: FilterControlType.DROPDOWN,
  };

  test('a STRING parameter bound to a TIME filter is refused by name', () => {
    expect(() =>
      bound(timeFilter, [{ name: 'P', paramType: ParameterType.STRING }], [], ColumnType.DATETIME),
    ).toThrow(/Time filter on 'c' is bound to parameter 'P', declared String; it needs DateTime/);
    // The default declared type is String.
    expect(() => bound(timeFilter, [{ name: 'P' }], [], ColumnType.DATETIME)).toThrow(
      /declared String; it needs DateTime/,
    );
    // A filter that names neither a column nor a title is called by its first mapped column, never `undefined`.
    expect(() =>
      bound(
        { ...timeFilter, column: undefined, datasets: { Sales: 'c' } },
        [{ name: 'P', paramType: ParameterType.STRING }],
        [],
        ColumnType.DATETIME,
      ),
    ).toThrow(/Time filter on 'c' is bound to parameter 'P', declared String; it needs DateTime/);
    expect(() =>
      bound(
        timeFilter,
        [{ name: 'P', paramType: ParameterType.DATETIME }],
        [],
        ColumnType.DATETIME,
      ),
    ).not.toThrow();
  });

  test('a NUMERIC filter takes an INTEGER or DECIMAL parameter, a CATEGORY filter a STRING one', () => {
    expect(() => bound(numericFilter, [{ name: 'P', paramType: ParameterType.DATETIME }])).toThrow(
      /Numeric filter on 'c' is bound to parameter 'P', declared DateTime; it needs Integer or Decimal/,
    );
    for (const paramType of [ParameterType.INTEGER, ParameterType.DECIMAL]) {
      expect(() => bound(numericFilter, [{ name: 'P', paramType }])).not.toThrow();
    }
    // A Category filter emits a static list and never writes the parameter name, so any declared type passes.
    expect(() =>
      bound(categoryFilter, [{ name: 'P', paramType: ParameterType.INTEGER }]),
    ).not.toThrow();
    expect(() => bound(categoryFilter, [{ name: 'P' }])).not.toThrow();
  });

  test('two declarations of one parameter with different types are refused, in either order', () => {
    const conflict = /Parameter 'P' is declared as (String|Integer) and as (String|Integer)/;
    expect(() =>
      bound(
        categoryFilter,
        [{ name: 'P', paramType: ParameterType.INTEGER }],
        [{ name: 'P', paramType: ParameterType.STRING }],
      ),
    ).toThrow(conflict);
    expect(() =>
      bound(
        categoryFilter,
        [{ name: 'P', paramType: ParameterType.STRING }],
        [{ name: 'P', paramType: ParameterType.INTEGER }],
      ),
    ).toThrow(conflict);
  });

  test('a parameter the dashboard declares is checked too, and an undeclared one is left to the family builder', () => {
    expect(() =>
      bound(timeFilter, [], [{ name: 'P', paramType: ParameterType.STRING }], ColumnType.DATETIME),
    ).toThrow(/declared String; it needs DateTime/);
    expect(() => bound(timeFilter, [], [], ColumnType.DATETIME)).not.toThrow();
  });

  // As for a pair, which is checked in the same way by the test 'a pair that names no sheet of the dashboard is checked against what its
  // own dataset declares for its ends and against nothing else, and a pair that names one is checked against all of it', what a Time or a
  // Numeric filter needs of its parameter matters on the
  // dashboards it writes on. Where it writes nothing, a parameter of that name that the dashboard declares, or a dataset that the filter
  // does not name, is the dashboard's own, and nothing is written there: no group and no parameter control. What the filter's own
  // datasets declare is checked wherever they are held. For a multi-dataset filter those are every dataset it names, the one that
  // declares it and each one it maps, since its definition refers to them all. Its sheets reach as they do for any other filter.
  const multiDataset: FilterSpec = {
    ...timeFilter,
    column: undefined,
    title: 'T',
    datasets: { Sales: 'c', Mapped: 'c' },
  };
  const typeCases = [
    {
      name: 'a Time filter',
      filter: timeFilter,
      columnType: ColumnType.DATETIME,
      wrong: ParameterType.STRING,
      names: false,
      refusal: /Time filter on 'c' is bound to parameter 'P', declared String; it needs DateTime/,
    },
    {
      name: 'a Numeric filter',
      filter: numericFilter,
      columnType: ColumnType.INTEGER,
      wrong: ParameterType.DATETIME,
      names: false,
      refusal:
        /Numeric filter on 'c' is bound to parameter 'P', declared DateTime; it needs Integer or Decimal/,
    },
    {
      name: 'a multi-dataset Time filter',
      filter: multiDataset,
      columnType: ColumnType.DATETIME,
      wrong: ParameterType.STRING,
      names: true,
      refusal: /Time filter on 'T' is bound to parameter 'P', declared String; it needs DateTime/,
    },
  ];
  test.each(typeCases)(
    '$name that names no sheet of the dashboard is checked against what its own datasets declare for its parameter and against nothing else, and one that names a sheet is checked against all of it',
    ({ filter, columnType, wrong, names, refusal }) => {
      const declared = [{ name: 'P', paramType: wrong }];
      // The filter sits on Sales. Mapped is a dataset that the multi-dataset filter names and that the others do not. Other is one that
      // no filter names.
      const run = (
        f: FilterSpec,
        by: {
          sales?: ParameterSpec[];
          mapped?: ParameterSpec[];
          other?: ParameterSpec[];
          dashboard?: ParameterSpec[];
        },
      ) =>
        FilterBuilder.filtersFromDatasets(
          {
            Sales: view('Sales', 'sales', [colDef('c', 'C', columnType)], [f], by.sales),
            Mapped: view('Mapped', 'mapped', [colDef('c', 'C', columnType)], [], by.mapped),
            Other: view('Other', 'other', [colDef('c', 'C', columnType)], [], by.other),
          },
          sheetIds,
          by.dashboard ?? [],
        );
      const elsewhere: FilterSpec = { ...filter, sheets: ['returns'] };
      const here: FilterSpec = { ...filter, sheets: ['sheet_main'] };
      // A control sheet that `sheets` does not name adds no reach: the control of a parameter-bound filter lands only on a sheet that
      // `sheets` and `controlSheets` both name, so this filter writes nothing on the dashboard, whatever controlSheets says. A layer that
      // placed the control by controlSheets alone would put one on this sheet, so the rows below tell that reading from the rule. The
      // reading that ignores controlSheets is told apart by the test '$name whose sheets and control sheets share no sheet writes its group
      // where its sheets name a sheet of the dashboard ...' of these filters, on a dashboard that has both of the filter's sheets, and for a
      // pair by the test 'a pair whose sheets and control sheets share no sheet writes its group on the sheets it names and a picker on none'.
      const controlledHere: FilterSpec = {
        ...filter,
        sheets: ['returns'],
        controlSheets: ['sheet_main'],
      };
      // A list that names a sheet of the dashboard and one that it does not have reaches the dashboard: any sheet that it names, and
      // not every one, so the filter writes there and is checked there.
      const partly: FilterSpec = { ...filter, sheets: ['sheet_main', 'returns'] };
      expect(() => run(elsewhere, { sales: declared })).toThrow(refusal);
      if (names) {
        expect(() => run(elsewhere, { mapped: declared })).toThrow(refusal);
      } else {
        writesNothing(run(elsewhere, { mapped: declared }), sheetIds);
      }
      // A dataset that the filter does not name declares a parameter of its own, whatever its type: where the filter writes nothing it
      // is not refused for it, so a dashboard of datasets that the filter has nothing to do with is not over-refused.
      writesNothing(run(elsewhere, { other: declared }), sheetIds);
      writesNothing(run(elsewhere, { dashboard: declared }), sheetIds);
      writesNothing(run(controlledHere, { dashboard: declared }), sheetIds);
      writesNothing(run(controlledHere, { other: declared }), sheetIds);
      expect(() => run(controlledHere, { sales: declared })).toThrow(refusal);
      expect(() => run(here, { sales: declared })).toThrow(refusal);
      expect(() => run(here, { mapped: declared })).toThrow(refusal);
      expect(() => run(here, { other: declared })).toThrow(refusal);
      expect(() => run(here, { dashboard: declared })).toThrow(refusal);
      expect(() => run(partly, { dashboard: declared })).toThrow(refusal);
    },
  );

  // The sheets of a filter decide where its group is written, and the code reads them through two helpers that disagree about one value,
  // the generated overview. A filter that names no visuals is scoped by buildScopeConfig, which matches a sheet by hasOwn alone (in the
  // no-visuals branch of filterGroup, and in multiDatasetFilterGroups, which refuses visuals), so a list that names only the overview
  // writes a group on it. A filter that names visuals is scoped through resolveSheets (in the visuals branch of filterGroup), which drops
  // the overview key, so the same list writes no group for it. An empty list matches no sheet on either path and writes none. A filter
  // reaches a dashboard where its group lands, and what it needs of its parameter's type is checked there: the same list is checked as a
  // filter that names a sheet of the dashboard is, or as one that names none, by what the code that writes does with it.
  const withOverview = { [OVERVIEW_SHEET_KEY]: 'V', sheet_main: 'M' };
  test.each(typeCases)(
    '$name whose sheets name only the generated overview, or none, is checked where its group lands: on the overview when it names no visuals, nowhere when it names some',
    ({ filter, columnType, wrong, names, refusal }) => {
      const declared = [{ name: 'P', paramType: wrong }];
      const run = (
        f: FilterSpec,
        by: {
          sales?: ParameterSpec[];
          mapped?: ParameterSpec[];
          other?: ParameterSpec[];
          dashboard?: ParameterSpec[];
        },
      ) =>
        FilterBuilder.filtersFromDatasets(
          {
            Sales: view('Sales', 'sales', [colDef('c', 'C', columnType)], [f], by.sales),
            Mapped: view('Mapped', 'mapped', [colDef('c', 'C', columnType)], [], by.mapped),
            Other: view('Other', 'other', [colDef('c', 'C', columnType)], [], by.other),
          },
          withOverview,
          by.dashboard ?? [],
        );
      // The rule is the one the family builder reads, pairReachesDashboard(sheets, the dashboard's sheets, visuals): a list that names only
      // the overview reaches the dashboard when no visuals are named, since the group then lands on the overview, and reaches nothing when
      // visuals are named, since resolveSheets leaves no sheet; an empty list reaches nothing. Each run below states the rule's answer and
      // then what this layer does with it: it checks the type of a parameter where the rule says that the filter reaches the dashboard.
      const reaches = (f: FilterSpec) =>
        pairReachesDashboard(f.sheets, Object.keys(withOverview), f.visuals);
      // No visuals, the overview alone: the group lands on the overview, scoped to it, and nothing else is written, since the overview
      // takes no control and the filter names no other sheet. So the filter is checked against every declaration on the dashboard.
      const onOverview: FilterSpec = { ...filter, sheets: [OVERVIEW_SHEET_KEY] };
      expect(reaches(onOverview)).toBe(true);
      const landed = run(onOverview, {});
      expect(landed.filterGroups).toHaveLength(1);
      expect(landed.filterGroups[0].scopeConfiguration).toEqual({
        selectedSheets: {
          sheetVisualScopingConfigurations: [{ scope: 'ALL_VISUALS', sheetId: 'V' }],
        },
      });
      noControls(landed, withOverview);
      expect(() => run(onOverview, { sales: declared })).toThrow(refusal);
      expect(() => run(onOverview, { mapped: declared })).toThrow(refusal);
      expect(() => run(onOverview, { other: declared })).toThrow(refusal);
      expect(() => run(onOverview, { dashboard: declared })).toThrow(refusal);
      // An empty list matches no sheet on either path, so the filter writes nothing and is checked against what its own datasets declare:
      // the dataset it sits on and, for a multi-dataset filter, each dataset it names. No other dataset is.
      const onNone: FilterSpec = { ...filter, sheets: [] };
      expect(reaches(onNone)).toBe(false);
      writesNothing(run(onNone, {}), withOverview);
      expect(() => run(onNone, { sales: declared })).toThrow(refusal);
      if (names) {
        expect(() => run(onNone, { mapped: declared })).toThrow(refusal);
      } else {
        writesNothing(run(onNone, { mapped: declared }), withOverview);
      }
      writesNothing(run(onNone, { other: declared }), withOverview);
      writesNothing(run(onNone, { dashboard: declared }), withOverview);
      // Visuals named, the overview alone: resolveSheets leaves no sheet, so no group is written and the filter reaches nothing, although
      // hasOwn would find the overview in the list. A multi-dataset filter refuses visuals by name, so it has no such case.
      if (!names) {
        const visualsOnOverview: FilterSpec = {
          ...filter,
          sheets: [OVERVIEW_SHEET_KEY],
          visuals: ['v1'],
        };
        expect(reaches(visualsOnOverview)).toBe(false);
        writesNothing(run(visualsOnOverview, {}), withOverview);
        expect(() => run(visualsOnOverview, { sales: declared })).toThrow(refusal);
        writesNothing(run(visualsOnOverview, { mapped: declared }), withOverview);
        writesNothing(run(visualsOnOverview, { other: declared }), withOverview);
        writesNothing(run(visualsOnOverview, { dashboard: declared }), withOverview);
      }
    },
  );

  // The test 'a pair whose sheets and control sheets share no sheet writes its group on the sheets it names and a picker on none' tells
  // the reading that ignores controlSheets from the rule on a dashboard that has both of the pair's sheets, and this does the same for
  // the Time, Numeric and multi-dataset filters of the tests above. The filter names the main sheet and shows its control on the
  // returns sheet, so
  // no sheet is named by both lists: it reaches the dashboard through `sheets`, so its group lands on the main sheet and it is checked
  // there, and no control lands on either sheet. A layer that ignored controlSheets would put the control on the main sheet, and one that
  // placed it by controlSheets alone would put it on the returns sheet. The control does land where both lists name a sheet, so the
  // absence is the rule and not a layer that places none.
  test.each(typeCases)(
    '$name whose sheets and control sheets share no sheet writes its group where its sheets name a sheet of the dashboard, is checked there, and shows its control on none',
    ({ filter, columnType, wrong, refusal }) => {
      const both = { sheet_main: 'M', returns: 'R' };
      const run = (f: FilterSpec, dashboard: ParameterSpec[] = []) =>
        FilterBuilder.filtersFromDatasets(
          {
            Sales: view('Sales', 'sales', [colDef('c', 'C', columnType)], [f]),
            Mapped: view('Mapped', 'mapped', [colDef('c', 'C', columnType)]),
          },
          both,
          dashboard,
        );
      const apart: FilterSpec = { ...filter, sheets: ['sheet_main'], controlSheets: ['returns'] };
      const out = run(apart);
      expect(out.filterGroups).toHaveLength(1);
      expect(out.filterGroups[0].scopeConfiguration).toEqual({
        selectedSheets: {
          sheetVisualScopingConfigurations: [{ scope: 'ALL_VISUALS', sheetId: 'M' }],
        },
      });
      noControls(out, both);
      expect(() => run(apart, [{ name: 'P', paramType: wrong }])).toThrow(refusal);
      const named = run({ ...apart, controlSheets: ['sheet_main'] });
      expect(named.sheetParameterControls.sheet_main).toHaveLength(1);
      expect(named.sheetParameterControls.returns).toEqual([]);
    },
  );

  // A filter that two datasets declare is one group over both of them, and what each of its datasets declares for its parameter is
  // checked wherever they are held, as in the test '$name that names no sheet of the dashboard is checked against what its own datasets
  // declare for its parameter ...': a dataset that declares its own filter's parameter as the wrong type contradicts itself, whichever
  // dashboard holds it. A check that took only the first of the datasets as the filter's own would pass every row of that test, which
  // declare the filter on one dataset. The filter here names a sheet that the dashboard does not have, so it writes nothing on it: the
  // second dataset's own declaration is refused, and the same declaration made by the dashboard is not.
  test('a Time filter that two datasets declare is checked against what each of them declares for its parameter, wherever it writes', () => {
    const column = colDef('c', 'C', ColumnType.DATETIME);
    const elsewhere: FilterSpec = { ...timeFilter, sheets: ['returns'] };
    const wrong = [{ name: 'P', paramType: ParameterType.STRING }];
    const shared = (returnsDeclares: ParameterSpec[] = []) => ({
      Sales: view('Sales', 'sales', [column], [elsewhere]),
      Returns: view('Returns', 'returns', [column], [elsewhere], returnsDeclares),
    });
    expect(() => FilterBuilder.filtersFromDatasets(shared(wrong), sheetIds)).toThrow(
      /Time filter on 'c' is bound to parameter 'P', declared String; it needs DateTime/,
    );
    writesNothing(FilterBuilder.filtersFromDatasets(shared(), sheetIds, wrong), sheetIds);
  });
});

test('two columns whose names sanitize to one filter id are refused as an id collision, not as differing declarations', () => {
  const datasets = {
    A: view('A', 'a', [colDef('a_b')], [{ column: 'a_b' }]),
    B: view('B', 'b', [colDef('a-b')], [{ column: 'a-b' }]),
  };
  let message = '';
  try {
    FilterBuilder.planSharedPlainFilters(datasets, { sheet_main: 'M' });
  } catch (e) {
    message = (e as Error).message;
  }
  expect(message).toMatch(/Filter group id 'a-b-all-group' is an id collision/);
  expect(message).toMatch(/"a_b"/);
  expect(message).toMatch(/"a-b"/);
  expect(message).not.toMatch(/declarations differ/);
});

test('a multi-dataset filter declared as {Sales, Orders} on one dataset and {Orders, Sales} on the other is one definition', () => {
  const base = { title: 'Area Name', control: FilterControlType.LIST };
  const datasets = {
    Orders: view(
      'Orders',
      'orders',
      [colDef('area')],
      [{ ...base, datasets: { Orders: 'area', Sales: 'region' } }],
    ),
    Sales: view(
      'Sales',
      'sales',
      [colDef('region')],
      [{ ...base, datasets: { Sales: 'region', Orders: 'area' } }],
    ),
  };
  const out = FilterBuilder.filtersFromDatasets(datasets, { sheet_main: 'M' });
  expect(out.filterGroups).toHaveLength(1);
  expect(out.filterGroups[0].filters[0].categoryFilter!.column.dataSetIdentifier).toBe('orders');
});

test('a multi-dataset filter refuses visuals by name and honors named sheets', () => {
  const datasets = {
    A: view('A', 'a', []),
    B: view('B', 'b', []),
  };
  const f: FilterSpec = { title: 'T', datasets: { A: 'x', B: 'y' } };
  expect(() =>
    FilterBuilder.multiDatasetFilterGroups({ ...f, visuals: ['v1'] }, datasets, {
      sheet_main: 'M',
    }),
  ).toThrow(/Multi-dataset filter 'T': visuals \["v1"\] are named/);
  const scoped = FilterBuilder.multiDatasetFilterGroups({ ...f, sheets: ['sheet_two'] }, datasets, {
    sheet_main: 'M',
    sheet_two: 'T2',
  });
  expect(scoped[0].scopeConfiguration.selectedSheets!.sheetVisualScopingConfigurations).toEqual([
    { scope: 'ALL_VISUALS', sheetId: 'T2' },
  ]);
});

// A TimeRange filter that binds its two ends to parameters, with a control and a visual scope, on the one sheet `sales`.
const pairSheetIds = { sales: 'S' };
const dateColumn = (name: string): ColumnDef => colDef(name, name, ColumnType.DATETIME);
const datePair: FilterSpec = {
  column: 'order_date',
  filterType: FilterType.TIME_RANGE,
  rangeMinParameter: 'StartDate',
  rangeMaxParameter: 'EndDate',
  control: FilterControlType.DATE_TIME_PICKER,
  sheets: ['sales'],
  visuals: ['visual-a', 'visual-b'],
};
const ordersWith = (filters: FilterSpec[], parameters: ParameterSpec[] = []) => ({
  Orders: view('Orders', 'orders', [dateColumn('order_date')], filters, parameters),
});

test('a parameter-bound time range emits exactly one filter group, and differing duplicate declarations are still refused', () => {
  const out = FilterBuilder.filtersFromDatasets(ordersWith([datePair]), pairSheetIds);
  expect(out.filterGroups).toHaveLength(1);
  const [group] = out.filterGroups;
  expect(group.filterGroupId).toBe('order-date-all-group');
  expect(group.crossDataset).toBe('SINGLE_DATASET');
  expect(group.filters).toHaveLength(1);
  expect(group.filters[0].timeRangeFilter).toMatchObject({
    filterId: 'order-date-all-filter',
    column: { dataSetIdentifier: 'orders', columnName: 'order_date' },
    nullOption: 'NON_NULLS_ONLY',
    rangeMinimumValue: { parameter: 'StartDate' },
    rangeMaximumValue: { parameter: 'EndDate' },
    includeMinimum: true,
    includeMaximum: true,
  });
  // The group keeps its sheet and its visuals though the declaration carries a control.
  expect(group.scopeConfiguration).toEqual({
    selectedSheets: {
      sheetVisualScopingConfigurations: [
        { scope: 'SELECTED_VISUALS', sheetId: 'S', visualIds: ['visual-a', 'visual-b'] },
      ],
    },
  });
  // The control is two date pickers on the sheet, one per end, each titled by its parameter, and no filter control.
  expect(out.sheetControls.sales).toEqual([]);
  expect(out.sheetParameterControls.sales.map((c) => c.dateTimePicker!.parameterControlId)).toEqual(
    ['startdate-sales-param-control', 'enddate-sales-param-control'],
  );
  expect(out.sheetParameterControls.sales.map((c) => c.dateTimePicker!.title)).toEqual([
    'StartDate',
    'EndDate',
  ]);
  // controlSheets decides which sheets show the pickers, as it does for a single parameter.
  const hidden = FilterBuilder.filtersFromDatasets(
    ordersWith([{ ...datePair, controlSheets: [] }]),
    pairSheetIds,
  );
  expect(hidden.sheetParameterControls.sales).toEqual([]);
  expect(hidden.filterGroups).toHaveLength(1);

  // The pair merges nothing: a second filter on its column in one dataset is refused as before, and so are two datasets that
  // declare the column differently.
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      ordersWith([datePair, { column: 'order_date', filterType: FilterType.TIME_RANGE }]),
      pairSheetIds,
    ),
  ).toThrow(
    new Error(
      `Filter group id 'order-date-all-group' is produced by Orders and by Orders with different definitions; one would be silently dropped. Give them distinct filters or declare one multi-dataset filter with datasets={...}.`,
    ),
  );
  const bare: FilterSpec = { ...datePair, control: undefined };
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      {
        Orders: view('Orders', 'orders', [dateColumn('order_date')], [bare]),
        Returns: view(
          'Returns',
          'returns',
          [dateColumn('order_date')],
          [{ ...bare, visuals: ['visual-c'] }],
        ),
      },
      pairSheetIds,
    ),
  ).toThrow(
    /declared by datasets \["Orders","Returns"\], which one ALL_DATASETS group cannot serve. The declarations differ in \["visuals"\]/,
  );
});

test('a pair that two datasets declare identically is one group over both datasets, with one date picker per end', () => {
  const out = FilterBuilder.filtersFromDatasets(
    {
      Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
      Returns: view('Returns', 'returns', [dateColumn('order_date')], [datePair]),
    },
    pairSheetIds,
  );
  expect(out.filterGroups).toHaveLength(1);
  expect(out.filterGroups[0].crossDataset).toBe('ALL_DATASETS');
  expect(out.filterGroups[0].filters[0].timeRangeFilter!.column.dataSetIdentifier).toBe('orders');
  expect(out.sheetParameterControls.sales).toHaveLength(2);
});

// The public planSharedPlainFilters returns a plan, which cannot carry the ids of the groups that pairs are split into, so it keeps the
// behavior it has always had for declarations that differ: it refuses them, pairs that differ in their sheets alone among them. The
// builder (filtersFromDatasets) asks for the split. A pair on `sheets` for each dataset named, the same pair otherwise.
const pairDatasets = (sheetsOf: Record<string, string[]>): Record<string, DatasetView> =>
  Object.fromEntries(
    Object.entries(sheetsOf).map(([name, sheets]) => [
      name,
      view(
        name,
        name.toLowerCase(),
        [dateColumn('order_date')],
        [
          {
            column: 'order_date',
            filterType: FilterType.TIME_RANGE,
            rangeMinParameter: 'StartDate',
            rangeMaxParameter: 'EndDate',
            control: FilterControlType.DATE_TIME_PICKER,
            sheets,
          },
        ],
      ),
    ]),
  );

test('the public planSharedPlainFilters refuses pairs that differ in their sheets alone, as it refuses any declarations that differ, and plans them once they take the same sheets', () => {
  const sheetIds = { sales: 'S', ops: 'O' };
  expect(() =>
    FilterBuilder.planSharedPlainFilters(
      pairDatasets({ Orders: ['sales'], Returns: ['ops'] }),
      sheetIds,
    ),
  ).toThrow(
    /^Filter group 'order-date-all-group' \(column 'order_date'\) is declared by datasets \["Orders","Returns"\], which one ALL_DATASETS group cannot serve\. The declarations differ in \["sheets"\]\. Give every pair on 'order_date' the same sheets, so that they fold into one group over all of them\.$/,
  );
  // The advice builds: the same sheets on both pairs make one declaration, which one group over both datasets serves.
  expect(
    FilterBuilder.planSharedPlainFilters(
      pairDatasets({ Orders: ['sales'], Returns: ['sales'] }),
      sheetIds,
    ),
  ).toEqual({ 'order-date-all-group': 'Orders' });
});

test('filtersFromDatasets splits pairs that differ in their sheets alone into a group each, which the public planSharedPlainFilters refuses', () => {
  const out = FilterBuilder.filtersFromDatasets(
    pairDatasets({ Orders: ['sales'], Returns: ['ops'] }),
    { sales: 'S', ops: 'O' },
  );
  expect(
    Object.fromEntries(
      out.filterGroups.map((g) => [
        g.filterGroupId,
        g.filters[0].timeRangeFilter!.column.dataSetIdentifier,
      ]),
    ),
  ).toEqual({
    'order-date-sales-orders-group': 'orders',
    'order-date-ops-returns-group': 'returns',
  });
  expect(out.filterGroups.map((g) => g.crossDataset)).toEqual(['SINGLE_DATASET', 'SINGLE_DATASET']);
});

test('alike pairs of two datasets on one sheet, beside a third pair on another sheet, keep a group each, under ids that their datasets tell apart', () => {
  const out = FilterBuilder.filtersFromDatasets(
    pairDatasets({ Orders: ['sales'], Refunds: ['sales'], Returns: ['ops'] }),
    { sales: 'S', ops: 'O' },
  );
  expect(
    out.filterGroups.map((g) => [
      g.filterGroupId,
      g.filters[0].timeRangeFilter!.filterId,
      g.filters[0].timeRangeFilter!.column.dataSetIdentifier,
      g.crossDataset,
    ]),
  ).toEqual([
    ['order-date-sales-orders-group', 'order-date-sales-orders-filter', 'orders', 'SINGLE_DATASET'],
    [
      'order-date-sales-refunds-group',
      'order-date-sales-refunds-filter',
      'refunds',
      'SINGLE_DATASET',
    ],
    ['order-date-ops-returns-group', 'order-date-ops-returns-filter', 'returns', 'SINGLE_DATASET'],
  ]);
  // The two pairs on the sales sheet bind the same parameters, so that sheet has one date picker for each end.
  expect(out.sheetParameterControls.sales.map((c) => c.dateTimePicker!.parameterControlId)).toEqual(
    ['startdate-sales-param-control', 'enddate-sales-param-control'],
  );
  expect(out.sheetParameterControls.ops.map((c) => c.dateTimePicker!.parameterControlId)).toEqual([
    'startdate-ops-param-control',
    'enddate-ops-param-control',
  ]);
});

test('pairs of two datasets whose sheet keys make one id keep a group each, under ids that their datasets tell apart', () => {
  const out = FilterBuilder.filtersFromDatasets(
    pairDatasets({ Orders: ['sheet_sales'], Returns: ['sales'] }),
    { sheet_sales: 'S1', sales: 'S2' },
  );
  expect(out.filterGroups.map((g) => [g.filterGroupId, g.crossDataset])).toEqual([
    ['order-date-sales-orders-group', 'SINGLE_DATASET'],
    ['order-date-sales-returns-group', 'SINGLE_DATASET'],
  ]);
});

test('pairs of a dataset that the dashboard does not reach are advised the same sheets alone by the public planSharedPlainFilters, which plans them then, and a sheets list of its own as well by filtersFromDatasets', () => {
  const sheetIds = { sales: 'S' };
  const pairs = (returns: string) =>
    pairDatasets({ Orders: ['sales'], Refunds: ['sales'], Returns: [returns] });
  expect(() => FilterBuilder.planSharedPlainFilters(pairs('ops'), sheetIds)).toThrow(
    /which declare a pair on 'order_date' scoped to other sheets than the pairs of \["Orders","Refunds"\]\. A pair takes no datasets=\{\.\.\.\}, so a group cannot be widened to them\. Give every pair on 'order_date' the same sheets, so that they fold into one group over all of them\.$/,
  );
  expect(FilterBuilder.planSharedPlainFilters(pairs('sales'), sheetIds)).toEqual({
    'order-date-all-group': 'Orders',
  });
  // The builder splits pairs that differ in their sheets alone, so a sheets list of its own on each dataset's pair builds there.
  expect(() => FilterBuilder.filtersFromDatasets(pairs('ops'), sheetIds)).toThrow(
    /which declare a pair on 'order_date' scoped to other sheets than the pairs of \["Orders","Refunds"\]\. A pair takes no datasets=\{\.\.\.\}, so a group cannot be widened to them\. Give every pair on 'order_date' the same sheets, so that they fold into one group over all of them, or give each dataset's pair its own sheets\.$/,
  );
});

test('pairs whose datasets do not all hold a DATETIME column of their own are told the column change, the way that builds, and never a multi-dataset filter', () => {
  const head = `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds"], which one ALL_DATASETS group cannot serve.`;
  const change = `Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date', so that the pairs fold into one group over all of them.`;
  // Refunds holds order_date as a string column of its own, so the types disagree: both entry points give the same text.
  const datasets = {
    Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
    Refunds: view('Refunds', 'refunds', [colDef('order_date')], [datePair]),
  };
  const message = `${head} The field types are {"Orders":"DATETIME","Refunds":"STRING"}, and a pair needs a DATETIME field. ${change}`;
  expect(() => FilterBuilder.filtersFromDatasets(datasets, pairSheetIds)).toThrow(
    new Error(message),
  );
  expect(() => FilterBuilder.planSharedPlainFilters(datasets, pairSheetIds)).toThrow(
    new Error(message),
  );
  // Both datasets hold it as a string column of their own: the types agree, and the pairs are refused all the same.
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      {
        Orders: view('Orders', 'orders', [colDef('order_date')], [datePair]),
        Refunds: view('Refunds', 'refunds', [colDef('order_date')], [datePair]),
      },
      pairSheetIds,
    ),
  ).toThrow(
    new Error(
      `${head} The field types are {"Orders":"STRING","Refunds":"STRING"}, and a pair needs a DATETIME field. ${change}`,
    ),
  );
  // The way builds: a DATETIME column of its own on both datasets folds the pairs into one group over both.
  const folded = FilterBuilder.filtersFromDatasets(
    { ...datasets, Refunds: view('Refunds', 'refunds', [dateColumn('order_date')], [datePair]) },
    pairSheetIds,
  );
  expect(folded.filterGroups.map((g) => [g.filterGroupId, g.crossDataset])).toEqual([
    ['order-date-all-group', 'ALL_DATASETS'],
  ]);
  // A sheets list of its own on each pair is no way out: the pairs, split by their sheets, are refused for the same column, and with a
  // DATETIME column of its own on Refunds they build a group each.
  const opsPair: FilterSpec = { ...datePair, sheets: ['ops'] };
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      { ...datasets, Refunds: view('Refunds', 'refunds', [colDef('order_date')], [opsPair]) },
      { sales: 'S', ops: 'O' },
    ),
  ).toThrow(
    new Error(
      `${head} The declarations differ in ["sheets"], so each pair keeps a group of its own. The field types are {"Orders":"DATETIME","Refunds":"STRING"}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date'.`,
    ),
  );
  const split = FilterBuilder.filtersFromDatasets(
    { ...datasets, Refunds: view('Refunds', 'refunds', [dateColumn('order_date')], [opsPair]) },
    { sales: 'S', ops: 'O' },
  );
  expect(split.filterGroups.map((g) => [g.filterGroupId, g.crossDataset])).toEqual([
    ['order-date-sales-orders-group', 'SINGLE_DATASET'],
    ['order-date-ops-refunds-group', 'SINGLE_DATASET'],
  ]);
});

test('pairs refused for the columns of their datasets name every declarer, and those that hold no column of that name of their own', () => {
  const head = `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds","Returns"], which one ALL_DATASETS group cannot serve.`;
  const change = `Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date', so that the pairs fold into one group over all of them.`;
  // Returns declares the pair that Orders and Refunds declare, and holds no order_date column of its own.
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      {
        Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
        Refunds: view('Refunds', 'refunds', [dateColumn('order_date')], [datePair]),
        Returns: view('Returns', 'returns', [colDef('return_id')], [datePair]),
      },
      pairSheetIds,
    ),
  ).toThrow(
    new Error(
      `${head} The field types are {"Orders":"DATETIME","Refunds":"DATETIME","Returns":null}, where 'Returns' holds no field named 'order_date', and a pair needs a DATETIME field. ${change}`,
    ),
  );
  // Refunds and Returns hold none: both are named, and the text says that they hold none of their own.
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      {
        Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
        Refunds: view('Refunds', 'refunds', [colDef('refund_id')], [datePair]),
        Returns: view('Returns', 'returns', [colDef('return_id')], [datePair]),
      },
      pairSheetIds,
    ),
  ).toThrow(
    new Error(
      `${head} The field types are {"Orders":"DATETIME","Refunds":null,"Returns":null}, where 'Refunds' and 'Returns' hold no field named 'order_date', and a pair needs a DATETIME field. ${change}`,
    ),
  );
  // Followed as each text says: a DATETIME column named order_date of its own on each dataset named with null folds the three pairs
  // into one group over all of them.
  const groupsOf = (refunds: ColumnDef[], returns: ColumnDef[]) =>
    FilterBuilder.filtersFromDatasets(
      {
        Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
        Refunds: view('Refunds', 'refunds', refunds, [datePair]),
        Returns: view('Returns', 'returns', returns, [datePair]),
      },
      pairSheetIds,
    ).filterGroups.map((g) => [g.filterGroupId, g.crossDataset]);
  const folded = [['order-date-all-group', 'ALL_DATASETS']];
  expect(
    groupsOf([dateColumn('order_date')], [colDef('return_id'), dateColumn('order_date')]),
  ).toEqual(folded);
  expect(
    groupsOf(
      [colDef('refund_id'), dateColumn('order_date')],
      [colDef('return_id'), dateColumn('order_date')],
    ),
  ).toEqual(folded);
});

test('pairs beside datasets that have the field and no pair on it, with a declarer that holds no DATETIME column of its own, are told the column change first, then the same pair or a rename beside', () => {
  const pairs = {
    Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
    Refunds: view('Refunds', 'refunds', [colDef('order_date')], [datePair]),
  };
  const message = (reached: string, advice: string): string =>
    `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds"], which one ALL_DATASETS group cannot serve. ALL_DATASETS would also filter ${reached}, which have a field named 'order_date' but declare no pair on it for this dashboard. A pair takes no datasets={...}, so a group cannot be widened to them. The field types are {"Orders":"DATETIME","Refunds":"STRING"}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date', ${advice}.`;
  const datetimeRefunds = view('Refunds', 'refunds', [dateColumn('order_date')], [datePair]);
  const groupsOf = (datasets: Record<string, DatasetView>) =>
    FilterBuilder.filtersFromDatasets(datasets, pairSheetIds).filterGroups.map((g) => [
      g.filterGroupId,
      g.crossDataset,
    ]);
  // Returns holds a DATETIME column of its own, which takes the same pair once the declarers hold one; both entry points say so.
  const returnsDatetime = {
    ...pairs,
    Returns: view('Returns', 'returns', [dateColumn('order_date')]),
  };
  const samePair = message(
    '["Returns"]',
    `and give every dataset that has a field named 'order_date' the same pair on it, so that they fold into one group over all of them`,
  );
  expect(() => FilterBuilder.filtersFromDatasets(returnsDatetime, pairSheetIds)).toThrow(
    new Error(samePair),
  );
  expect(() => FilterBuilder.planSharedPlainFilters(returnsDatetime, pairSheetIds)).toThrow(
    new Error(samePair),
  );
  expect(
    groupsOf({
      ...returnsDatetime,
      Refunds: datetimeRefunds,
      Returns: view('Returns', 'returns', [dateColumn('order_date')], [datePair]),
    }),
  ).toEqual([['order-date-all-group', 'ALL_DATASETS']]);
  // Returns holds a string column, which no pair takes: it is renamed.
  const returnsString = { ...pairs, Returns: view('Returns', 'returns', [colDef('order_date')]) };
  expect(() => FilterBuilder.filtersFromDatasets(returnsString, pairSheetIds)).toThrow(
    new Error(
      message(
        '["Returns"]',
        `and rename the field named 'order_date' on 'Returns', so that no field there is named 'order_date'`,
      ),
    ),
  );
  expect(
    groupsOf({
      ...returnsString,
      Refunds: datetimeRefunds,
      Returns: view('Returns', 'returns', [colDef('returned_on')]),
    }),
  ).toEqual([['order-date-all-group', 'ALL_DATASETS']]);
  // Archive holds a string column and Returns a DATETIME one: the same pair on Returns and a rename on Archive.
  const both = { ...returnsDatetime, Archive: view('Archive', 'archive', [colDef('order_date')]) };
  expect(() => FilterBuilder.filtersFromDatasets(both, pairSheetIds)).toThrow(
    new Error(
      message(
        '["Archive","Returns"]',
        `give 'Returns' the same pair on it, so that they fold into one group over all of them, and rename the field named 'order_date' on 'Archive', so that no field there is named 'order_date'`,
      ),
    ),
  );
  expect(
    groupsOf({
      ...both,
      Refunds: datetimeRefunds,
      Returns: view('Returns', 'returns', [dateColumn('order_date')], [datePair]),
      Archive: view('Archive', 'archive', [colDef('archived_on')]),
    }),
  ).toEqual([['order-date-all-group', 'ALL_DATASETS']]);
});

test('pairs beside datasets whose pairs on the column are scoped to other sheets are told the column change first when one of all those datasets holds no DATETIME column of its own, and the advice builds', () => {
  const message = (types: string): string =>
    `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds"], which one ALL_DATASETS group cannot serve. ALL_DATASETS would also filter ["Returns"], which declare a pair on 'order_date' scoped to other sheets than the pairs of ["Orders","Refunds"]. A pair takes no datasets={...}, so a group cannot be widened to them. The field types are ${types}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date', and give every pair on 'order_date' the same sheets, so that they fold into one group over all of them.`;
  const opsPair: FilterSpec = { ...datePair, sheets: ['ops'] };
  // A declarer holds a string column of its own, and Returns' pair is scoped to a sheet the dashboard does not have.
  const declarerString = {
    Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
    Refunds: view('Refunds', 'refunds', [colDef('order_date')], [datePair]),
    Returns: view('Returns', 'returns', [dateColumn('order_date')], [opsPair]),
  };
  const first = message('{"Orders":"DATETIME","Refunds":"STRING","Returns":"DATETIME"}');
  expect(() => FilterBuilder.filtersFromDatasets(declarerString, pairSheetIds)).toThrow(
    new Error(first),
  );
  expect(() => FilterBuilder.planSharedPlainFilters(declarerString, pairSheetIds)).toThrow(
    new Error(first),
  );
  // The declarers hold DATETIME columns of their own, and the dataset reached holds a string one.
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      {
        ...declarerString,
        Refunds: view('Refunds', 'refunds', [dateColumn('order_date')], [datePair]),
        Returns: view('Returns', 'returns', [colDef('order_date')], [opsPair]),
      },
      pairSheetIds,
    ),
  ).toThrow(new Error(message('{"Orders":"DATETIME","Refunds":"DATETIME","Returns":"STRING"}')));
  // Followed as the text says: a DATETIME column of its own on every dataset and the same sheets on every pair fold the three pairs into
  // one group over all of them.
  const followed = FilterBuilder.filtersFromDatasets(
    {
      Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
      Refunds: view('Refunds', 'refunds', [dateColumn('order_date')], [datePair]),
      Returns: view('Returns', 'returns', [dateColumn('order_date')], [datePair]),
    },
    pairSheetIds,
  );
  expect(followed.filterGroups.map((g) => [g.filterGroupId, g.crossDataset])).toEqual([
    ['order-date-all-group', 'ALL_DATASETS'],
  ]);
});

test('pairs that differ in their members, with a dataset that holds no DATETIME column of its own, are told the column change before the members to make alike', () => {
  const head = `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds"], which one ALL_DATASETS group cannot serve.`;
  const types = `The field types are {"Orders":"DATETIME","Refunds":"STRING"}, and a pair needs a DATETIME field.`;
  const advice = (members: string): string =>
    `Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date', and give every pair on 'order_date' the same ${members}, so that they fold into one group over all of them.`;
  // The pairs differ in their visuals: both entry points refuse them, with the column change first.
  const visuals = {
    Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
    Refunds: view(
      'Refunds',
      'refunds',
      [colDef('order_date')],
      [{ ...datePair, visuals: ['visual-c'] }],
    ),
  };
  const visualsText = `${head} The declarations differ in ["visuals"]. ${types} ${advice('visuals')}`;
  expect(() => FilterBuilder.filtersFromDatasets(visuals, pairSheetIds)).toThrow(
    new Error(visualsText),
  );
  expect(() => FilterBuilder.planSharedPlainFilters(visuals, pairSheetIds)).toThrow(
    new Error(visualsText),
  );
  // The pairs differ in their sheets alone: the public planSharedPlainFilters, which does not split them, refuses them the same way.
  expect(() =>
    FilterBuilder.planSharedPlainFilters(
      {
        ...visuals,
        Refunds: view(
          'Refunds',
          'refunds',
          [colDef('order_date')],
          [{ ...datePair, sheets: ['ops'] }],
        ),
      },
      { sales: 'S', ops: 'O' },
    ),
  ).toThrow(
    new Error(`${head} The declarations differ in ["sheets"]. ${types} ${advice('sheets')}`),
  );
  // Followed: a DATETIME column of its own on Refunds and the same visuals fold the pairs into one group over both.
  const followed = FilterBuilder.filtersFromDatasets(
    { ...visuals, Refunds: view('Refunds', 'refunds', [dateColumn('order_date')], [datePair]) },
    pairSheetIds,
  );
  expect(followed.filterGroups.map((g) => [g.filterGroupId, g.crossDataset])).toEqual([
    ['order-date-all-group', 'ALL_DATASETS'],
  ]);
});

test('pairs on a joined column of each dataset are checked by its declared type: joined DATETIME columns fold into one group, and joined columns of another type are told the field change, which builds', () => {
  const joined = (name: string, column: ColumnDef): DatasetView => ({
    ...view(name, name.toLowerCase(), [colDef('region')], [datePair]),
    joinedColumns: [column],
  });
  // Orders and Refunds each hold order_date as a joined DATETIME column: the pairs fold, and the group names the column by name.
  const dates = {
    Orders: joined('Orders', dateColumn('order_date')),
    Refunds: joined('Refunds', dateColumn('order_date')),
  };
  const out = FilterBuilder.filtersFromDatasets(dates, pairSheetIds);
  expect(out.filterGroups.map((g) => [g.filterGroupId, g.crossDataset])).toEqual([
    ['order-date-all-group', 'ALL_DATASETS'],
  ]);
  expect(out.filterGroups[0].filters[0].timeRangeFilter!.column).toEqual({
    dataSetIdentifier: 'orders',
    columnName: 'order_date',
  });
  // Joined string columns: both entry points refuse the pairs with the field types, and the change they name is the fold above.
  const strings = {
    Orders: joined('Orders', colDef('order_date')),
    Refunds: joined('Refunds', colDef('order_date')),
  };
  const message = `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds"], which one ALL_DATASETS group cannot serve. The field types are {"Orders":"STRING","Refunds":"STRING"}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date', so that the pairs fold into one group over all of them.`;
  expect(() => FilterBuilder.filtersFromDatasets(strings, pairSheetIds)).toThrow(
    new Error(message),
  );
  expect(() => FilterBuilder.planSharedPlainFilters(strings, pairSheetIds)).toThrow(
    new Error(message),
  );
});

test('pairs that two datasets declare alike are checked against the field of that name that each holds: a joined DATETIME column, a calculated field that declares no type and a DATETIME dashboard field of the dataset fold, and no field, a friendly name, a field of another dataset or a field of another type are refused, with the field change that builds', () => {
  const orders = view('Orders', 'orders', [dateColumn('order_date')], [datePair]);
  const refunds = (over: Partial<DatasetView> = {}): DatasetView => ({
    ...view('Refunds', 'refunds', [colDef('refund_id')], [datePair]),
    ...over,
  });
  const field = (columnType?: ColumnType, datasetSource?: string): CalculatedFieldDef => ({
    name: 'order_date',
    expression: 'now()',
    friendlyName: 'Order date',
    columnType,
    datasetSource,
  });
  const groupsOf = (refundsView: DatasetView, dashboardCalc: CalculatedFieldDef[] = []) => {
    const datasets = { Orders: orders, Refunds: refundsView };
    const out = FilterBuilder.filtersFromDatasets(datasets, pairSheetIds, [], dashboardCalc);
    return out.filterGroups.map((g) => [g.filterGroupId, g.crossDataset]);
  };
  const folded = [['order-date-all-group', 'ALL_DATASETS']];
  expect(groupsOf(refunds({ joinedColumns: [dateColumn('order_date')] }))).toEqual(folded);
  expect(groupsOf(refunds({ datasetCalculatedFields: [field()] }))).toEqual(folded);
  expect(groupsOf(refunds(), [field(ColumnType.DATETIME, 'refunds')])).toEqual(folded);
  const message = (types: string): string =>
    `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds"], which one ALL_DATASETS group cannot serve. The field types are ${types}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date', so that the pairs fold into one group over all of them.`;
  const none = message(
    `{"Orders":"DATETIME","Refunds":null}, where 'Refunds' holds no field named 'order_date'`,
  );
  // Refunds holds no field of that name: no column, a column whose friendly name alone is order_date, or a dashboard field of Orders.
  expect(() => groupsOf(refunds())).toThrow(new Error(none));
  const friendly = colDef('refunded_on', 'order_date', ColumnType.DATETIME);
  expect(() => groupsOf(refunds({ columns: [friendly] }))).toThrow(new Error(none));
  expect(() => groupsOf(refunds(), [field(ColumnType.DATETIME, 'orders')])).toThrow(
    new Error(none),
  );
  // A calculated field that declares another type is refused for that type.
  expect(() => groupsOf(refunds({ calculatedFields: [field(ColumnType.STRING)] }))).toThrow(
    new Error(message('{"Orders":"DATETIME","Refunds":"STRING"}')),
  );
  // Beside a declarer refused for its type, a field that declares no type is named as one.
  const stringOrders = view('Orders', 'orders', [colDef('order_date')], [datePair]);
  const untyped = {
    Orders: stringOrders,
    Refunds: refunds({ datasetCalculatedFields: [field()] }),
  };
  expect(() => FilterBuilder.filtersFromDatasets(untyped, pairSheetIds)).toThrow(
    new Error(
      message(
        `{"Orders":"STRING"}, where 'Refunds' holds 'order_date' as a field that declares no type`,
      ),
    ),
  );
  // Followed: a DATETIME column named order_date on Refunds folds the pairs.
  expect(groupsOf(refunds({ columns: [dateColumn('order_date')] }))).toEqual(folded);
});

test('pairs beside a dataset that holds the field as a joined DATETIME column and declares no pair on it are told to give it the same pair, which builds', () => {
  const returns = (filters: FilterSpec[]): DatasetView => ({
    ...view('Returns', 'returns', [colDef('return_id')], filters),
    joinedColumns: [dateColumn('order_date')],
  });
  const datasets = (returnsFilters: FilterSpec[]) => ({
    Orders: view('Orders', 'orders', [dateColumn('order_date')], [datePair]),
    Refunds: view('Refunds', 'refunds', [dateColumn('order_date')], [datePair]),
    Returns: returns(returnsFilters),
  });
  expect(() => FilterBuilder.filtersFromDatasets(datasets([]), pairSheetIds)).toThrow(
    new Error(
      `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds"], which one ALL_DATASETS group cannot serve. ALL_DATASETS would also filter ["Returns"], which have a field named 'order_date' but declare no pair on it for this dashboard. A pair takes no datasets={...}, so a group cannot be widened to them. Give every dataset that has a field named 'order_date' the same pair on it, so that they fold into one group over all of them, or give each dataset's pair its own sheets.`,
    ),
  );
  const followed = FilterBuilder.filtersFromDatasets(datasets([datePair]), pairSheetIds);
  expect(followed.filterGroups.map((g) => [g.filterGroupId, g.crossDataset])).toEqual([
    ['order-date-all-group', 'ALL_DATASETS'],
  ]);
});

// The whole builder: a family of the given datasets with one dashboard D over all of them, one sheet for each key given (its id is
// `sheet-<key>`), each with a KPI over the cost of the first dataset.
const costColumn: ColumnDef = {
  name: 'cost',
  friendlyName: 'Cost',
  columnType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  description: 'cost',
};
const kpiSheet = (sheetId: string) => ({
  generate: (ds: DatasetMap) => {
    const s = ds.first();
    const k = new QsKpi({
      title: 'x',
      datasetId: s.identifier,
      value: s.field('cost').sum(),
      visualId: `k-${sheetId}`,
    });
    return new QsSheet({
      name: sheetId,
      visuals: [k],
      layout: new QsGridLayout().fullWidth(LayoutRef.visual(k), 4),
      sheetId,
    });
  },
});
const buildDashboardOf = (datasets: DatasetDefinition[], sheets: string[]) => {
  const dashboard = sheets.reduce(
    (d, key) => d.sheet({ name: key, title: key, description: 'd' }, kpiSheet(`sheet-${key}`)),
    new DashboardDefinitionBuilder('D').title('T').description('x').datasets(datasets),
  );
  const family = new DashboardFamilyBuilder();
  datasets.forEach((d) => family.dataset(d));
  return family.dashboard(dashboard).buildDashboard('D').definition;
};
// A dataset with cost, the given columns and a date pair on order_date that names the given sheets.
const pairDataset = (name: string, columns: ColumnDef[], sheets: string[]): DatasetDefinition =>
  columns
    .reduce((d, c) => d.column(c), new DatasetDefinition({ name }).column(costColumn))
    .filterTimeRange({
      column: 'order_date',
      rangeMinParameter: 'StartDate',
      rangeMaxParameter: 'EndDate',
      control: FilterControlType.DATE_TIME_PICKER,
      sheets,
    });

test('through the whole builder, pairs on string columns of their own, of one type, are refused, and the column change builds', () => {
  // Orders and Refunds hold order_date as a string column of their own, of one type.
  expect(() =>
    buildDashboardOf(
      [
        pairDataset('Orders', [colDef('order_date')], ['sales']),
        pairDataset('Refunds', [colDef('order_date')], ['sales']),
      ],
      ['sales'],
    ),
  ).toThrow(
    new Error(
      `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds"], which one ALL_DATASETS group cannot serve. The field types are {"Orders":"STRING","Refunds":"STRING"}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date', so that the pairs fold into one group over all of them.`,
    ),
  );
  const d = buildDashboardOf(
    [
      pairDataset('Orders', [dateColumn('order_date')], ['sales']),
      pairDataset('Refunds', [dateColumn('order_date')], ['sales']),
    ],
    ['sales'],
  );
  expect(
    d.filterGroups!.map((g) => [
      g.filterGroupId,
      g.crossDataset,
      g.filters[0].timeRangeFilter!.column,
    ]),
  ).toEqual([
    [
      'order-date-all-group',
      'ALL_DATASETS',
      { dataSetIdentifier: 'Orders', columnName: 'order_date' },
    ],
  ]);
});

test('through the whole builder, pairs split by their sheets onto a dataset that holds no column of that name of its own are refused, and the column change builds', () => {
  // Returns holds no order_date column, and each pair names a sheet of its own.
  expect(() =>
    buildDashboardOf(
      [
        pairDataset('Orders', [dateColumn('order_date')], ['sales']),
        pairDataset('Refunds', [dateColumn('order_date')], ['ops']),
        pairDataset('Returns', [], ['returns']),
      ],
      ['sales', 'ops', 'returns'],
    ),
  ).toThrow(
    new Error(
      `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds","Returns"], which one ALL_DATASETS group cannot serve. The declarations differ in ["sheets"], so each pair keeps a group of its own. The field types are {"Orders":"DATETIME","Refunds":"DATETIME","Returns":null}, where 'Returns' holds no field named 'order_date', and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date'.`,
    ),
  );
  const d = buildDashboardOf(
    [
      pairDataset('Orders', [dateColumn('order_date')], ['sales']),
      pairDataset('Refunds', [dateColumn('order_date')], ['ops']),
      pairDataset('Returns', [dateColumn('order_date')], ['returns']),
    ],
    ['sales', 'ops', 'returns'],
  );
  expect(
    d.filterGroups!.map((g) => [
      g.filterGroupId,
      g.crossDataset,
      g.filters[0].timeRangeFilter!.column.dataSetIdentifier,
    ]),
  ).toEqual([
    ['order-date-sales-Orders-group', 'SINGLE_DATASET', 'Orders'],
    ['order-date-ops-Refunds-group', 'SINGLE_DATASET', 'Refunds'],
    ['order-date-returns-Returns-group', 'SINGLE_DATASET', 'Returns'],
  ]);
});

test('through the whole builder, a pair that one dataset declares on a name it holds no field of is refused, and the field change builds', () => {
  // Returns declares the pair alone, and holds no order_date field.
  expect(() => buildDashboardOf([pairDataset('Returns', [], ['returns'])], ['returns'])).toThrow(
    new Error(
      `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Returns"]. The field types are {"Returns":null}, where 'Returns' holds no field named 'order_date', and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date'.`,
    ),
  );
  const returns = pairDataset('Returns', [dateColumn('order_date')], ['returns']);
  const d = buildDashboardOf([returns], ['returns']);
  expect(
    d.filterGroups!.map((g) => [
      g.filterGroupId,
      g.crossDataset,
      g.filters[0].timeRangeFilter!.column,
    ]),
  ).toEqual([
    [
      'order-date-all-group',
      'SINGLE_DATASET',
      { dataSetIdentifier: 'Returns', columnName: 'order_date' },
    ],
  ]);
});

test('through the whole builder, a pair that one dataset declares alone is checked against the field it names: a string column of its own is refused, and a joined DATETIME column builds', () => {
  expect(() =>
    buildDashboardOf([pairDataset('Orders', [colDef('order_date')], ['sales'])], ['sales']),
  ).toThrow(
    new Error(
      `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders"]. The field types are {"Orders":"STRING"}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date'.`,
    ),
  );
  // A join contributes order_date as a DATETIME column: a field that the pair can bound.
  const joined = new DatasetDefinition({ name: 'Orders' })
    .column(costColumn)
    .joinedColumn(dateColumn('order_date'))
    .filterTimeRange({
      column: 'order_date',
      rangeMinParameter: 'StartDate',
      rangeMaxParameter: 'EndDate',
      control: FilterControlType.DATE_TIME_PICKER,
      sheets: ['sales'],
    });
  const d = buildDashboardOf([joined], ['sales']);
  expect(
    d.filterGroups!.map((g) => [
      g.filterGroupId,
      g.crossDataset,
      g.filters[0].timeRangeFilter!.column,
    ]),
  ).toEqual([
    [
      'order-date-all-group',
      'SINGLE_DATASET',
      { dataSetIdentifier: 'Orders', columnName: 'order_date' },
    ],
  ]);
});

// A pair on order_date on `sheets`, with one date picker per end.
const orderPair = (sheets: string[]): FilterSpec => ({
  column: 'order_date',
  filterType: FilterType.TIME_RANGE,
  rangeMinParameter: 'StartDate',
  rangeMaxParameter: 'EndDate',
  control: FilterControlType.DATE_TIME_PICKER,
  sheets,
});

test("one dataset's pairs on one column that differ in their sheets alone are split into a group each, as two datasets' pairs are", () => {
  const out = FilterBuilder.filtersFromDatasets(
    ordersWith([orderPair(['sales']), orderPair(['ops'])]),
    { sales: 'S', ops: 'O' },
  );
  expect(
    out.filterGroups.map((g) => [
      g.filterGroupId,
      g.crossDataset,
      g.filters[0].timeRangeFilter!.filterId,
      g.scopeConfiguration.selectedSheets!.sheetVisualScopingConfigurations,
    ]),
  ).toEqual([
    [
      'order-date-sales-orders-group',
      'SINGLE_DATASET',
      'order-date-sales-orders-filter',
      [{ scope: 'ALL_VISUALS', sheetId: 'S' }],
    ],
    [
      'order-date-ops-orders-group',
      'SINGLE_DATASET',
      'order-date-ops-orders-filter',
      [{ scope: 'ALL_VISUALS', sheetId: 'O' }],
    ],
  ]);
  // Each pair places its date pickers on its own sheet.
  expect(out.sheetParameterControls.sales.map((c) => c.dateTimePicker!.parameterControlId)).toEqual(
    ['startdate-sales-param-control', 'enddate-sales-param-control'],
  );
  expect(out.sheetParameterControls.ops.map((c) => c.dateTimePicker!.parameterControlId)).toEqual([
    'startdate-ops-param-control',
    'enddate-ops-param-control',
  ]);
});

test("one dataset's pairs that differ in their sheets alone are refused where the dataset holds no DATETIME column of that name of its own, as two datasets' pairs are, and the column change builds", () => {
  const sheetIds = { sales: 'S', ops: 'O' };
  const pairs = [orderPair(['sales']), orderPair(['ops'])];
  const message = (types: string): string =>
    `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders"]. The declarations differ in ["sheets"], so each pair keeps a group of its own. The field types are ${types}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date'.`;
  // Orders holds order_date as a string column of its own.
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      { Orders: view('Orders', 'orders', [colDef('order_date')], pairs) },
      sheetIds,
    ),
  ).toThrow(new Error(message('{"Orders":"STRING"}')));
  // Orders holds no column named order_date among its own columns.
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      { Orders: view('Orders', 'orders', [colDef('region')], pairs) },
      sheetIds,
    ),
  ).toThrow(
    new Error(message(`{"Orders":null}, where 'Orders' holds no field named 'order_date'`)),
  );
  // Followed: a DATETIME column of its own on Orders splits the pairs into a group each.
  expect(
    FilterBuilder.filtersFromDatasets(ordersWith(pairs), sheetIds).filterGroups.map(
      (g) => g.filterGroupId,
    ),
  ).toEqual(['order-date-sales-orders-group', 'order-date-ops-orders-group']);
});

test('a pair that one dataset declares alone on a string column is refused on a dashboard where it is the only pair on the column, as where the pairs are split, and the field change builds on both', () => {
  const datasets = {
    Orders: view('Orders', 'orders', [colDef('order_date')], [orderPair(['sales'])]),
    Refunds: view('Refunds', 'refunds', [dateColumn('order_date')], [orderPair(['ops'])]),
  };
  const salesOnly = { sales: 'S' };
  const both = { sales: 'S', ops: 'O' };
  // On the sales sheet alone, Orders is the only declarer: its pair is refused for its column.
  expect(() => FilterBuilder.filtersFromDatasets(datasets, salesOnly)).toThrow(
    new Error(
      `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders"]. The field types are {"Orders":"STRING"}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date'.`,
    ),
  );
  // With both sheets the pairs are split by their sheets, and refused for the same column.
  expect(() => FilterBuilder.filtersFromDatasets(datasets, both)).toThrow(
    new Error(
      `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders","Refunds"], which one ALL_DATASETS group cannot serve. The declarations differ in ["sheets"], so each pair keeps a group of its own. The field types are {"Orders":"STRING","Refunds":"DATETIME"}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date'.`,
    ),
  );
  // Followed: a DATETIME column on Orders builds on both dashboards.
  const followed = {
    ...datasets,
    Orders: view('Orders', 'orders', [dateColumn('order_date')], [orderPair(['sales'])]),
  };
  const idsOn = (sheetIds: Record<string, string>) =>
    FilterBuilder.filtersFromDatasets(followed, sheetIds).filterGroups.map((g) => g.filterGroupId);
  expect(idsOn(salesOnly)).toEqual(['order-date-all-group']);
  expect(idsOn(both)).toEqual(['order-date-sales-orders-group', 'order-date-ops-refunds-group']);
});

test('a pair that one dataset declares is checked against the field it names: a joined DATETIME column and a calculated field of no type or of DATETIME build, and a calculated field of another type or a friendly name are refused, with the field change that builds', () => {
  const base = view('Orders', 'orders', [colDef('region')], [datePair]);
  const field = (columnType?: ColumnType): CalculatedFieldDef => ({
    name: 'order_date',
    expression: 'now()',
    friendlyName: 'Order date',
    columnType,
  });
  const groupsOf = (orders: DatasetView) => {
    const out = FilterBuilder.filtersFromDatasets({ Orders: orders }, pairSheetIds);
    return out.filterGroups.map((g) => [g.filterGroupId, g.crossDataset]);
  };
  const one = [['order-date-all-group', 'SINGLE_DATASET']];
  expect(groupsOf({ ...base, joinedColumns: [dateColumn('order_date')] })).toEqual(one);
  expect(groupsOf({ ...base, datasetCalculatedFields: [field()] })).toEqual(one);
  expect(groupsOf({ ...base, calculatedFields: [field(ColumnType.DATETIME)] })).toEqual(one);
  const message = (types: string): string =>
    `Filter group 'order-date-all-group' (column 'order_date') is declared by datasets ["Orders"]. The field types are ${types}, and a pair needs a DATETIME field. Give every dataset that declares a pair on 'order_date' a DATETIME field named 'order_date'.`;
  expect(() => groupsOf({ ...base, calculatedFields: [field(ColumnType.STRING)] })).toThrow(
    new Error(message('{"Orders":"STRING"}')),
  );
  // The filter names its column by name, so a column whose friendly name alone is order_date holds no field of that name.
  const friendly = colDef('order_ts', 'order_date', ColumnType.DATETIME);
  expect(() => groupsOf(view('Orders', 'orders', [friendly], [datePair]))).toThrow(
    new Error(message(`{"Orders":null}, where 'Orders' holds no field named 'order_date'`)),
  );
  // Followed: a DATETIME column named order_date builds.
  expect(groupsOf(view('Orders', 'orders', [dateColumn('order_date')], [datePair]))).toEqual(one);
});

test('the public filterGroup refuses a pair on a column of the dataset that declares a type other than DATETIME, and builds one on a DATETIME column or on a name that the columns it is given do not hold', () => {
  const pair = orderPair(['sales']);
  const groupId = (columns?: ColumnDef[], sheetIds: Record<string, string> = pairSheetIds) =>
    FilterBuilder.filterGroup(pair, 'orders', sheetIds, columns)?.filterGroupId;
  expect(() => groupId([colDef('order_date')])).toThrow(
    new Error(
      "Filter on 'order_date' of dataset 'orders': its column 'order_date' declares STRING, and a pair needs a DATETIME field. Give the column the type DATETIME, or give the pair a DATETIME column of the dataset.",
    ),
  );
  // Followed: the column declared DATETIME builds.
  expect(groupId([dateColumn('order_date')])).toBe('order-date-all-group');
  // filterGroup reads the columns it is given alone: a name that they do not hold, which can be a joined column or a calculated field
  // of the dataset, is not refused here, and neither is a call that gives no columns.
  expect(groupId([colDef('region')])).toBe('order-date-all-group');
  expect(groupId()).toBe('order-date-all-group');
  // A pair that does not apply here writes no group, and is not refused either.
  expect(groupId([colDef('order_date')], { ops: 'O' })).toBeUndefined();
});

test("one dataset's pairs on one column that differ in more than their sheets are refused with the advice a pair can take, not a multi-dataset filter", () => {
  const sheetIds = { sales: 'S', ops: 'O' };
  const opsOwn: FilterSpec = {
    ...orderPair(['ops']),
    rangeMinParameter: 'OpsStart',
    rangeMaxParameter: 'OpsEnd',
  };
  const message = `Filter group id 'order-date-all-group' is produced by Orders and by Orders with different definitions; one would be silently dropped. Give every pair on 'order_date' the same rangeMaxParameter, rangeMinParameter, and sheets, so that they fold into one group over all of them.`;
  expect(() =>
    FilterBuilder.filtersFromDatasets(ordersWith([orderPair(['sales']), opsOwn]), sheetIds),
  ).toThrow(new Error(message));
  // The advice builds: the same parameters and sheets on both pairs make one declaration, which is one group.
  const followed = FilterBuilder.filtersFromDatasets(
    ordersWith([orderPair(['sales']), orderPair(['sales'])]),
    sheetIds,
  );
  expect(followed.filterGroups.map((g) => g.filterGroupId)).toEqual(['order-date-all-group']);
});

test("one dataset's pairs on one column whose sheets differ but whose groups are one on this dashboard stay one group, under the id they have", () => {
  // The dashboard has the sales sheet alone, so both pairs are scoped onto it, and their groups are one.
  const out = FilterBuilder.filtersFromDatasets(
    ordersWith([orderPair(['sales']), orderPair(['sales', 'ops'])]),
    { sales: 'S' },
  );
  expect(out.filterGroups.map((g) => [g.filterGroupId, g.crossDataset])).toEqual([
    ['order-date-all-group', 'SINGLE_DATASET'],
  ]);
  expect(out.filterGroups[0].filters[0].timeRangeFilter!.filterId).toBe('order-date-all-filter');
});

test("one dataset's pairs whose sheet keys make one id are refused as an id collision that names the sheets, not told of a multi-dataset filter", () => {
  const message = `Filter group id 'order-date-sales-orders-group' is produced by Orders and by Orders with different definitions; one would be silently dropped. The pairs are scoped to ["sheet_sales"] and ["sales"], which make one id: an id drops a leading 'sheet_' from a sheet key, turns '_' into '-' and joins the sheets with '-'. Give the pairs sheets whose ids differ.`;
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      ordersWith([orderPair(['sheet_sales']), orderPair(['sales'])]),
      { sheet_sales: 'S1', sales: 'S2' },
    ),
  ).toThrow(new Error(message));
});

test('the split pairs of two datasets whose ids run together are refused as an id collision that names both identifiers and both sheet lists, and either change it names builds', () => {
  const pairOf = (name: string, identifier: string, sheets: string[]): DatasetView =>
    view(name, identifier, [dateColumn('order_date')], [orderPair(sheets)]);
  const idsOf = (datasets: Record<string, DatasetView>, onSheets: Record<string, string>) =>
    FilterBuilder.filtersFromDatasets(datasets, onSheets).filterGroups.map((g) => g.filterGroupId);
  // Identifier ops_orders on sales and identifier orders on sales_ops both give order-date-sales-ops-orders.
  const sheetIds = { sales: 'S', sales_ops: 'SO' };
  const collide = {
    Ops: pairOf('Ops', 'ops_orders', ['sales']),
    Orders: pairOf('Orders', 'orders', ['sales_ops']),
  };
  expect(() => idsOf(collide, sheetIds)).toThrow(
    new Error(
      `Filter group id 'order-date-sales-ops-orders-group' is produced by Ops and by Orders with different definitions; one would be silently dropped. The pairs on 'order_date' of 'Ops' (identifier 'ops_orders') on ["sales"] and of 'Orders' (identifier 'orders') on ["sales_ops"] make one id: a pair that keeps a group of its own has an id that joins its column, its sheets and its dataset's identifier with '-', after a leading 'sheet_' is dropped from each sheet key and every character but a letter, a digit and '-' is turned into '-'. Give one of the datasets another identifier, or one of the pairs another sheet key.`,
    ),
  );
  // Followed: another identifier on Orders, or another sheet key on its pair.
  const renamed = { ...collide, Orders: pairOf('Orders', 'refunds', ['sales_ops']) };
  expect(idsOf(renamed, sheetIds)).toEqual([
    'order-date-sales-ops-orders-group',
    'order-date-sales-ops-refunds-group',
  ]);
  const moved = { ...collide, Orders: pairOf('Orders', 'orders', ['ops']) };
  expect(idsOf(moved, { sales: 'S', ops: 'O' })).toEqual([
    'order-date-sales-ops-orders-group',
    'order-date-ops-orders-group',
  ]);
});

test('the split pairs of two datasets on the same sheets whose identifiers sanitize to one are refused as an id collision that names both identifiers, and another identifier builds', () => {
  const pairOf = (name: string, identifier: string, sheets: string[]): DatasetView =>
    view(name, identifier, [dateColumn('order_date')], [orderPair(sheets)]);
  // Returns' pair on ops makes the pairs on order_date split, and orders.v1 and orders_v1 both sanitize to orders-v1.
  const datasets = (second: string) => ({
    Archive: pairOf('Archive', 'orders.v1', ['sales']),
    Orders: pairOf('Orders', second, ['sales']),
    Returns: pairOf('Returns', 'returns', ['ops']),
  });
  const sheetIds = { sales: 'S', ops: 'O' };
  expect(() => FilterBuilder.filtersFromDatasets(datasets('orders_v1'), sheetIds)).toThrow(
    new Error(
      `Filter group id 'order-date-sales-orders-v1-group' is produced by Archive and by Orders with different definitions; one would be silently dropped. The pairs on 'order_date' of 'Archive' (identifier 'orders.v1') on ["sales"] and of 'Orders' (identifier 'orders_v1') on ["sales"] make one id: a pair that keeps a group of its own has an id that joins its column, its sheets and its dataset's identifier with '-', after a leading 'sheet_' is dropped from each sheet key and every character but a letter, a digit and '-' is turned into '-'. Give one of the datasets another identifier, or one of the pairs another sheet key.`,
    ),
  );
  // Followed: another identifier on Orders.
  const out = FilterBuilder.filtersFromDatasets(datasets('orders_v2'), sheetIds);
  expect(out.filterGroups.map((g) => g.filterGroupId)).toEqual([
    'order-date-sales-orders-v1-group',
    'order-date-sales-orders-v2-group',
    'order-date-ops-returns-group',
  ]);
});

test('a split pair whose id is the id of a group of another shape is refused as an id collision that names both groups, and either change it names builds', () => {
  const sheetIds: Record<string, string> = { sales: 'S', ops: 'O' };
  const idsOf = (datasets: Record<string, DatasetView>, onSheets = sheetIds) =>
    FilterBuilder.filtersFromDatasets(datasets, onSheets).filterGroups.map((g) => g.filterGroupId);
  // A plain filter on order_date_sales: its group id is order-date-sales-all-group.
  const plain: FilterSpec = {
    column: 'order_date_sales',
    filterType: FilterType.TIME_RANGE,
    control: FilterControlType.DATE_TIME_PICKER,
    title: 'Sales date',
    sheets: ['sales'],
  };
  // Archive's pairs on order_date differ in their sheets alone, so each keeps a group of its own, and with identifier 'all' the one
  // on sales is order-date-sales-all-group too.
  const splitPairs = [orderPair(['sales']), orderPair(['ops'])];
  const own = [dateColumn('order_date'), dateColumn('order_date_sales')];
  const archive = (filters: FilterSpec[], identifier = 'all') =>
    view('Archive', identifier, own, filters);
  const refusal = (first: string, second: string, other: string) =>
    new Error(
      `Filter group id 'order-date-sales-all-group' is produced by ${first} and by ${second} with different definitions; one would be silently dropped. The pair on 'order_date' of 'Archive' (identifier 'all') on ["sales"] keeps a group of its own, and its id is the id of the filter on 'order_date_sales' of '${other}': a pair that keeps a group of its own has an id that joins its column, its sheets and its dataset's identifier with '-', after a leading 'sheet_' is dropped from each sheet key and every character but a letter, a digit and '-' is turned into '-'. Give the dataset another identifier, or the pair another sheet key.`,
    );
  // A plain filter of the dataset, declared before its pairs and after them.
  expect(() => idsOf({ Archive: archive([plain, ...splitPairs]) })).toThrow(
    refusal('Archive', 'Archive', 'Archive'),
  );
  expect(() => idsOf({ Archive: archive([...splitPairs, plain]) })).toThrow(
    refusal('Archive', 'Archive', 'Archive'),
  );
  // A plain filter of a dataset that comes first: the split pair makes the second group, and the text names it all the same.
  const pairsOnly = view('Archive', 'all', [dateColumn('order_date')], splitPairs);
  const aardvark = view('Aardvark', 'aardvark', [dateColumn('order_date_sales')], [plain]);
  expect(() => idsOf({ Aardvark: aardvark, Archive: pairsOnly })).toThrow(
    refusal('Aardvark', 'Archive', 'Aardvark'),
  );
  // A pair on order_date_sales that another dataset declares alone, and the fold of two datasets' pairs on it.
  const salesPair = (name: string) =>
    view(
      name,
      name.toLowerCase(),
      [dateColumn('order_date_sales')],
      [{ ...orderPair(['sales']), column: 'order_date_sales' }],
    );
  expect(() => idsOf({ Archive: pairsOnly, Orders: salesPair('Orders') })).toThrow(
    refusal('Archive', 'Orders', 'Orders'),
  );
  expect(() =>
    idsOf({ Archive: pairsOnly, Orders: salesPair('Orders'), Refunds: salesPair('Refunds') }),
  ).toThrow(refusal('Archive', 'Orders', 'Orders'));
  // The split pairs of two datasets, Archive's on sales and Beta's on ops, beside the plain filter.
  const beta = view('Beta', 'beta', [dateColumn('order_date')], [orderPair(['ops'])]);
  expect(() => idsOf({ Archive: archive([orderPair(['sales']), plain]), Beta: beta })).toThrow(
    refusal('Archive', 'Archive', 'Archive'),
  );
  // Followed: another identifier on Archive, or another sheet key on its pair.
  expect(idsOf({ Archive: archive([plain, ...splitPairs], 'archive') })).toEqual([
    'order-date-sales-all-group',
    'order-date-sales-archive-group',
    'order-date-ops-archive-group',
  ]);
  expect(
    idsOf(
      { Archive: archive([plain, orderPair(['sales_2']), orderPair(['ops'])]) },
      { sales: 'S', sales_2: 'S2', ops: 'O' },
    ),
  ).toEqual([
    'order-date-sales-all-group',
    'order-date-sales-2-all-group',
    'order-date-ops-all-group',
  ]);
});

test("one dataset's pairs whose sheet keys hold a comma and make one id are refused as a collision of their sheets, and sheets whose ids differ build", () => {
  // ['a,b'] names one sheet whose key holds a comma, and ['a', 'b'] names two sheets: both read the scope key a,b, and both ids
  // read order-date-a-b-orders.
  expect(() =>
    FilterBuilder.filtersFromDatasets(ordersWith([orderPair(['a,b']), orderPair(['a', 'b'])]), {
      'a,b': 'S1',
      a: 'S2',
      b: 'S3',
    }),
  ).toThrow(
    new Error(
      `Filter group id 'order-date-a-b-orders-group' is produced by Orders and by Orders with different definitions; one would be silently dropped. The pairs are scoped to ["a,b"] and ["a","b"], which make one id: an id drops a leading 'sheet_' from a sheet key, turns '_' into '-' and joins the sheets with '-'. Give the pairs sheets whose ids differ.`,
    ),
  );
  // Followed: the sheet key ab in place of a,b.
  const out = FilterBuilder.filtersFromDatasets(
    ordersWith([orderPair(['ab']), orderPair(['a', 'b'])]),
    { ab: 'S1', a: 'S2', b: 'S3' },
  );
  expect(out.filterGroups.map((g) => g.filterGroupId)).toEqual([
    'order-date-ab-orders-group',
    'order-date-a-b-orders-group',
  ]);
});

test('two datasets whose different date columns share a friendly name each carry the same pair, which writes no control of that title', () => {
  // Orders.order_date and Returns.ship_date are both labeled Date. A pair-bound filter writes no filter control and titles its two
  // date pickers by their parameters, so the label of its column is no control title for a second filter to collide with.
  const dated = (column: string): ColumnDef => colDef(column, 'Date', ColumnType.DATETIME);
  const across = (orders: FilterSpec, returns: FilterSpec) => ({
    Orders: view('Orders', 'orders', [dated('order_date')], [orders]),
    Returns: view('Returns', 'returns', [dated('ship_date')], [returns]),
  });
  const pairOn = (column: string): FilterSpec => ({
    column,
    filterType: FilterType.TIME_RANGE,
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
    control: FilterControlType.DATE_TIME_PICKER,
    sheets: ['sales'],
  });
  const both = across(pairOn('order_date'), pairOn('ship_date'));
  expect(() => FilterBuilder.validateNoDuplicateFilterControls(both, ['sales'])).not.toThrow();
  const out = FilterBuilder.filtersFromDatasets(both, pairSheetIds);
  expect(out.filterGroups.map((g) => g.filterGroupId)).toEqual([
    'order-date-all-group',
    'ship-date-all-group',
  ]);
  expect(out.filterGroups.map((g) => g.crossDataset)).toEqual(['SINGLE_DATASET', 'SINGLE_DATASET']);
  expect(out.sheetControls.sales).toEqual([]);
  // The two groups read the same two parameters, so the sheet has one picker for each end and not one for each dataset.
  expect(
    out.sheetParameterControls.sales.map((c) => c.dateTimePicker!.sourceParameterName),
  ).toEqual(['StartDate', 'EndDate']);

  // The same two filters without the pair do put two controls of one title on the sheet, and stay refused. A filter with a control
  // names its title, here the label both columns share.
  const plainOn = (column: string): FilterSpec => ({
    column,
    filterType: FilterType.TIME_RANGE,
    control: FilterControlType.DATE_TIME_PICKER,
    title: 'Date',
    sheets: ['sales'],
  });
  expect(() =>
    FilterBuilder.validateNoDuplicateFilterControls(
      across(plainOn('order_date'), plainOn('ship_date')),
      ['sales'],
    ),
  ).toThrow(/sales: duplicate "Date" filter control from datasets: \["Orders","Returns"\]/);
  // A pair beside a plain filter of that title leaves the plain filter's control the only one of it on the sheet.
  expect(() =>
    FilterBuilder.validateNoDuplicateFilterControls(
      across(pairOn('order_date'), plainOn('ship_date')),
      ['sales'],
    ),
  ).not.toThrow();
  // Two datasets that declare one pair differently, with a control, now reach the refusal of the shared-filter plan, which names the
  // members that differ; the title check used to answer first with a duplicate control that is no control.
  expect(() =>
    FilterBuilder.filtersFromDatasets(
      {
        Orders: view('Orders', 'orders', [dated('order_date')], [pairOn('order_date')]),
        Returns: view(
          'Returns',
          'returns',
          [dated('order_date')],
          [{ ...pairOn('order_date'), visuals: ['visual-c'] }],
        ),
      },
      pairSheetIds,
    ),
  ).toThrow(
    /declared by datasets \["Orders","Returns"\], which one ALL_DATASETS group cannot serve. The declarations differ in \["visuals"\]/,
  );
});

test('a pair end whose own declaration carries a control keeps that control, from whichever source declares it, and the other end keeps its picker', () => {
  // A sheet keeps the first control made for a parameter. The pair's pickers are made with the filters and the declared controls
  // after them, so a control declared on an end was dropped without a word. The declaration is the more explicit statement, so it
  // wins; an end that declares no control keeps the picker the pair makes for it.
  const picker = (name: string) => ({
    parameterControlId: `${name.toLowerCase()}-sales-param-control`,
    sourceParameterName: name,
  });
  for (const [end, other] of [
    ['EndDate', 'StartDate'],
    ['StartDate', 'EndDate'],
  ] as const) {
    const declared: ParameterSpec = {
      name: end,
      paramType: ParameterType.DATETIME,
      control: ParameterControlType.DATE_TIME_PICKER,
      controlTitle: 'Chosen',
    };
    const orders = (parameters: ParameterSpec[] = []) =>
      view('Orders', 'orders', [dateColumn('order_date')], [datePair], parameters);
    const declaring = (name: string) => view(name, name.toLowerCase(), [], [], [declared]);
    // The declaration is the pair dataset's own, another dataset's that sorts before or after it, or the dashboard's.
    const built = {
      'the pair dataset': FilterBuilder.filtersFromDatasets(
        { Orders: orders([declared]) },
        pairSheetIds,
      ),
      'a dataset that sorts first': FilterBuilder.filtersFromDatasets(
        { Alpha: declaring('Alpha'), Orders: orders() },
        pairSheetIds,
      ),
      'a dataset that sorts last': FilterBuilder.filtersFromDatasets(
        { Orders: orders(), Zeta: declaring('Zeta') },
        pairSheetIds,
      ),
      'the dashboard': FilterBuilder.filtersFromDatasets({ Orders: orders() }, pairSheetIds, [
        declared,
      ]),
    };
    const found = Object.fromEntries(
      Object.entries(built).map(([source, out]) => {
        const pickers = out.sheetParameterControls.sales.map((c) => c.dateTimePicker!);
        return [
          source,
          {
            count: pickers.length,
            byParameter: Object.fromEntries(pickers.map((p) => [p.sourceParameterName, p])),
          },
        ];
      }),
    );
    // The declared control has the declaration's title and none of the display options of the filter's picker, which is titled
    // by its parameter.
    const wanted = {
      count: 2,
      byParameter: {
        [end]: { ...picker(end), title: 'Chosen' },
        [other]: { ...picker(other), title: other, displayOptions: expect.any(Object) },
      },
    };
    expect(found).toEqual(Object.fromEntries(Object.keys(built).map((source) => [source, wanted])));
  }
});

test('a pair end whose declaration places its control on some sheets keeps the filter picker on the sheets the declaration leaves out', () => {
  // The declared control wins where it is placed: on the sheets the declaration names, or on every sheet when it names none. A sheet the
  // declaration leaves out would have no control for that end, so the picker the pair makes for it stays there. A declaration can also
  // name only the sheets of another dashboard that shares the dataset, and then it leaves out every sheet of this one.
  const sheetIds = { sales: 'S', ops: 'O' };
  const onBothSheets: FilterSpec = { ...datePair, sheets: ['sales', 'ops'], visuals: undefined };
  const declaredOn = (sheets?: string[]): ParameterSpec => ({
    name: 'EndDate',
    paramType: ParameterType.DATETIME,
    control: ParameterControlType.DATE_TIME_PICKER,
    controlTitle: 'Chosen',
    sheets,
  });
  const build = (declaredSheets?: string[]) =>
    FilterBuilder.filtersFromDatasets(
      ordersWith([onBothSheets], [declaredOn(declaredSheets)]),
      sheetIds,
    );
  // Per sheet, each control as [parameter, whose control]: the pair's picker carries display options and the declaration's control
  // carries none, whatever title each shows.
  const controlsOn = (declaredSheets?: string[]) =>
    Object.fromEntries(
      Object.entries(build(declaredSheets).sheetParameterControls).map(([sheet, controls]) => [
        sheet,
        controls.map((c) => [
          c.dateTimePicker!.sourceParameterName,
          c.dateTimePicker!.displayOptions ? 'pair' : 'declared',
        ]),
      ]),
    );
  const bothFromPair = [
    ['StartDate', 'pair'],
    ['EndDate', 'pair'],
  ];
  const endDeclared = [
    ['StartDate', 'pair'],
    ['EndDate', 'declared'],
  ];
  expect(controlsOn(['sales'])).toEqual({ sales: endDeclared, ops: bothFromPair });
  expect(controlsOn(['ops'])).toEqual({ sales: bothFromPair, ops: endDeclared });
  expect(controlsOn(undefined)).toEqual({ sales: endDeclared, ops: endDeclared });
  expect(controlsOn(['returns'])).toEqual({ sales: bothFromPair, ops: bothFromPair });
  // On the sheet the declaration leaves out, the end has the whole picker with its own id for that sheet, titled as the declaration
  // titles its control on the sheet it names, and that sheet keeps the declaration's control under its own id.
  const partial = build(['sales']).sheetParameterControls;
  expect(partial.ops.map((c) => c.dateTimePicker!)).toEqual([
    {
      parameterControlId: 'startdate-ops-param-control',
      sourceParameterName: 'StartDate',
      title: 'StartDate',
      displayOptions: expect.any(Object),
    },
    {
      parameterControlId: 'enddate-ops-param-control',
      sourceParameterName: 'EndDate',
      title: 'Chosen',
      displayOptions: expect.any(Object),
    },
  ]);
  expect(partial.sales.map((c) => c.dateTimePicker!.parameterControlId)).toEqual([
    'startdate-sales-param-control',
    'enddate-sales-param-control',
  ]);
});

test('a pair end keeps the title of its declared control on the sheets the declaration leaves out, so one parameter shows under one title', () => {
  // The declaration titles EndDate 'Ship by' and places its control on sales alone. The pair keeps its picker for EndDate on ops, and
  // that picker is the same parameter's control there, so it takes the declaration's title and not the parameter's name.
  const sheetIds = { sales: 'S', ops: 'O' };
  const onBothSheets: FilterSpec = { ...datePair, sheets: ['sales', 'ops'], visuals: undefined };
  const declared: ParameterSpec = {
    name: 'EndDate',
    paramType: ParameterType.DATETIME,
    control: ParameterControlType.DATE_TIME_PICKER,
    controlTitle: 'Ship by',
    sheets: ['sales'],
  };
  const titlesOf = (declaration: ParameterSpec) =>
    Object.fromEntries(
      Object.entries(
        FilterBuilder.filtersFromDatasets(ordersWith([onBothSheets], [declaration]), sheetIds)
          .sheetParameterControls,
      ).map(([sheet, controls]) => [
        sheet,
        Object.fromEntries(
          controls.map((c) => [c.dateTimePicker!.sourceParameterName, c.dateTimePicker!.title]),
        ),
      ]),
    );
  expect(titlesOf(declared)).toEqual({
    sales: { StartDate: 'StartDate', EndDate: 'Ship by' },
    ops: { StartDate: 'StartDate', EndDate: 'Ship by' },
  });
  // A declaration with no title leaves the end under its name on every sheet, the declared control as well as the picker.
  expect(titlesOf({ ...declared, controlTitle: undefined })).toEqual({
    sales: { StartDate: 'StartDate', EndDate: 'EndDate' },
    ops: { StartDate: 'StartDate', EndDate: 'EndDate' },
  });
  // A declaration that names only a sheet of another dashboard places nothing on this one, so its title shows nowhere here.
  expect(titlesOf({ ...declared, sheets: ['returns'] })).toEqual({
    sales: { StartDate: 'StartDate', EndDate: 'EndDate' },
    ops: { StartDate: 'StartDate', EndDate: 'EndDate' },
  });
});

// The title of each date picker, per sheet and parameter, whoever made it: the pair's own picker or the control a declaration places.
const pickerTitles = (datasets: Record<string, DatasetView>, sheetIds: Record<string, string>) => {
  const { sheetParameterControls } = FilterBuilder.filtersFromDatasets(datasets, sheetIds);
  return Object.fromEntries(
    Object.entries(sheetParameterControls).map(([sheet, controls]) => [
      sheet,
      Object.fromEntries(
        controls.map((c) => [c.dateTimePicker!.sourceParameterName, c.dateTimePicker!.title]),
      ),
    ]),
  );
};

test('a declaration that names only the generated overview places no control, so its title shows on no sheet', () => {
  // The overview takes no parameter control, so a declaration whose sheets name it alone covers no sheet of the dashboard. The pair keeps
  // its pickers on the sheets it names, and they carry the ends' names, as for a declaration of another dashboard's sheets.
  const sheetIds = { [OVERVIEW_SHEET_KEY]: 'V', sales: 'S', ops: 'O' };
  const onBothSheets: FilterSpec = { ...datePair, sheets: ['sales', 'ops'], visuals: undefined };
  const declared: ParameterSpec = {
    name: 'EndDate',
    paramType: ParameterType.DATETIME,
    control: ParameterControlType.DATE_TIME_PICKER,
    controlTitle: 'Ship by',
    sheets: [OVERVIEW_SHEET_KEY],
  };
  const shown = { StartDate: 'StartDate', EndDate: 'EndDate' };
  expect(pickerTitles(ordersWith([onBothSheets], [declared]), sheetIds)).toEqual({
    [OVERVIEW_SHEET_KEY]: {},
    sales: shown,
    ops: shown,
  });
});

test('the title a kept picker takes does not depend on the order the sheets are listed in', () => {
  // A direct call can hand over two declarations of one name that each place a control on one sheet under their own title. The sheets are
  // read in key order, so the first of them by key titles the picker the pair keeps on a third sheet, however the caller lists the sheets.
  const onReturns: FilterSpec = { ...datePair, sheets: ['returns'], visuals: undefined };
  const declare = (controlTitle: string, sheet: string): ParameterSpec => ({
    name: 'EndDate',
    paramType: ParameterType.DATETIME,
    control: ParameterControlType.DATE_TIME_PICKER,
    controlTitle,
    sheets: [sheet],
  });
  const datasets = ordersWith(
    [onReturns],
    [declare('Sales end', 'sales'), declare('Ops end', 'ops')],
  );
  expect(pickerTitles(datasets, { sales: 'S', ops: 'O', returns: 'R' }).returns.EndDate).toBe(
    'Ops end',
  );
  expect(pickerTitles(datasets, { returns: 'R', ops: 'O', sales: 'S' }).returns.EndDate).toBe(
    'Ops end',
  );
});

test('a pair end keeps the title its declared control shows when the declaration links a dataset column and gives no title', () => {
  // With no controlTitle, a declaration that links a column (valuesFrom) shows that column's friendly name on its control, and the picker
  // the pair keeps for the end on a sheet the declaration leaves out shows the same name. The dataset may be named by its identifier.
  const sheetIds = { sales: 'S', ops: 'O' };
  const onBothSheets: FilterSpec = { ...datePair, sheets: ['sales', 'ops'], visuals: undefined };
  const orders = (declaration: ParameterSpec) => ({
    Orders: view(
      'Orders',
      'orders',
      [dateColumn('order_date'), colDef('ship_date', 'Ship Date', ColumnType.DATETIME)],
      [onBothSheets],
      [declaration],
    ),
  });
  const declared: ParameterSpec = {
    name: 'EndDate',
    paramType: ParameterType.DATETIME,
    control: ParameterControlType.DATE_TIME_PICKER,
    valuesFrom: { dataset: 'Orders', column: 'ship_date' },
    sheets: ['sales'],
  };
  const linked = { StartDate: 'StartDate', EndDate: 'Ship Date' };
  expect(pickerTitles(orders(declared), sheetIds)).toEqual({ sales: linked, ops: linked });
  const byIdentifier = { ...declared, valuesFrom: { dataset: 'orders', column: 'ship_date' } };
  expect(pickerTitles(orders(byIdentifier), sheetIds)).toEqual({ sales: linked, ops: linked });
  // A title the declaration gives wins over the column's name, on the declared control and on the picker.
  const titled = { StartDate: 'StartDate', EndDate: 'Ship by' };
  expect(pickerTitles(orders({ ...declared, controlTitle: 'Ship by' }), sheetIds)).toEqual({
    sales: titled,
    ops: titled,
  });
});

test('a pair is checked against the declared types of its two ends, and an end nobody declares is left to the family builder', () => {
  const typed = (parameters: ParameterSpec[], dashboard: ParameterSpec[] = []) =>
    FilterBuilder.filtersFromDatasets(ordersWith([datePair], parameters), pairSheetIds, dashboard);
  expect(() => typed([{ name: 'StartDate', paramType: ParameterType.STRING }])).toThrow(
    /TimeRange filter on 'order_date' binds rangeMinParameter to parameter 'StartDate', declared String; it needs DateTime/,
  );
  expect(() => typed([], [{ name: 'EndDate', paramType: ParameterType.INTEGER }])).toThrow(
    /TimeRange filter on 'order_date' binds rangeMaxParameter to parameter 'EndDate', declared Integer; it needs DateTime/,
  );
  expect(() =>
    typed([
      { name: 'StartDate', paramType: ParameterType.DATETIME },
      { name: 'EndDate', paramType: ParameterType.DATETIME },
    ]),
  ).not.toThrow();
  expect(() => typed([])).not.toThrow();
  // A pair set where it cannot be is refused for what it is, before its declared types are read: the type check would name a problem
  // with StartDate, and fixing that would only bring out the refusal that stood behind it. A multi-dataset filter, and a filter that
  // names no column, datasets or OR group, were the routes that read the types first; a plain single-column filter with a column is
  // checked by the shared-filter plan ahead of the loop, and an OR group by the calculated-field pass.
  const stringStart = [{ name: 'StartDate', paramType: ParameterType.STRING }];
  const mapped: FilterSpec = { ...datePair, column: undefined, datasets: { Orders: 'order_date' } };
  expect(() =>
    FilterBuilder.filtersFromDatasets(ordersWith([mapped], stringStart), pairSheetIds),
  ).toThrow(
    /Multi-dataset filter 'order_date': rangeMinParameter and rangeMaxParameter cannot be set with 'datasets'/,
  );
  const timeWithPair: FilterSpec = { ...datePair, filterType: FilterType.TIME };
  expect(() =>
    FilterBuilder.filtersFromDatasets(ordersWith([timeWithPair], stringStart), pairSheetIds),
  ).toThrow(
    /A Time filter on 'order_date' cannot carry rangeMinParameter: only a TimeRange filter binds its range ends to parameters/,
  );
});

test('a pair that names no sheet of the dashboard is checked against what its own dataset declares for its ends and against nothing else, and a pair that names one is checked against all of it', () => {
  // The type a pair needs of the parameters it binds matters on the dashboards it writes on. A pair scoped to a sheet that the dashboard
  // does not have writes nothing there, so a parameter of that name that the dashboard declares, or another dataset does, is the
  // dashboard's own and is not checked against the pair. A dataset that declares an end of its own pair as a String contradicts itself,
  // and no dashboard changes that, so every dashboard that holds the dataset refuses it, as it always has. The same pair on a dashboard
  // that has its sheet is refused for all three. Skipping the check is safe because the pair writes nothing there, and the rows say so:
  // no group and no parameter control on the sales sheet.
  const stringStart = [{ name: 'StartDate', paramType: ParameterType.STRING }];
  const refusal =
    /TimeRange filter on 'order_date' binds rangeMinParameter to parameter 'StartDate', declared String; it needs DateTime/;
  const withReturns = (pair: FilterSpec) => ({
    ...ordersWith([pair]),
    Returns: view('Returns', 'returns', [], [], stringStart),
  });
  const elsewhere: FilterSpec = { ...datePair, sheets: ['returns'] };
  // A control sheet that `sheets` does not name adds no reach: the pickers of a pair land only on a sheet that `sheets` and
  // `controlSheets` both name, so this pair writes nothing on the sales sheet, whatever controlSheets says. A layer that placed the
  // pickers by controlSheets alone would put two on this sheet, so these rows tell that reading from the rule; the test 'a pair whose
  // sheets and control sheets share no sheet writes its group on the sheets it names and a picker on none' tells the reading that ignores
  // controlSheets from it as well, and runs the dashboard that has both of the pair's sheets.
  const controlledHere: FilterSpec = { ...datePair, sheets: ['returns'], controlSheets: ['sales'] };
  // A list that names a sheet of the dashboard and one that it does not have reaches the dashboard: any sheet that it names, and not
  // every one, so the pair writes there and is checked there.
  const partly: FilterSpec = { ...datePair, sheets: ['sales', 'returns'] };
  expect(() =>
    FilterBuilder.filtersFromDatasets(ordersWith([elsewhere], stringStart), pairSheetIds),
  ).toThrow(refusal);
  writesNothing(
    FilterBuilder.filtersFromDatasets(ordersWith([elsewhere]), pairSheetIds, stringStart),
    pairSheetIds,
  );
  writesNothing(
    FilterBuilder.filtersFromDatasets(withReturns(elsewhere), pairSheetIds),
    pairSheetIds,
  );
  expect(() =>
    FilterBuilder.filtersFromDatasets(ordersWith([controlledHere], stringStart), pairSheetIds),
  ).toThrow(refusal);
  writesNothing(
    FilterBuilder.filtersFromDatasets(ordersWith([controlledHere]), pairSheetIds, stringStart),
    pairSheetIds,
  );
  writesNothing(
    FilterBuilder.filtersFromDatasets(withReturns(controlledHere), pairSheetIds),
    pairSheetIds,
  );
  expect(() =>
    FilterBuilder.filtersFromDatasets(ordersWith([partly]), pairSheetIds, stringStart),
  ).toThrow(refusal);
  expect(() =>
    FilterBuilder.filtersFromDatasets(ordersWith([datePair], stringStart), pairSheetIds),
  ).toThrow(refusal);
  expect(() =>
    FilterBuilder.filtersFromDatasets(ordersWith([datePair]), pairSheetIds, stringStart),
  ).toThrow(refusal);
  expect(() => FilterBuilder.filtersFromDatasets(withReturns(datePair), pairSheetIds)).toThrow(
    refusal,
  );
});

test('a pair that two datasets declare is checked against what each of them declares for its ends, wherever it writes', () => {
  // The rule of the test 'a pair that names no sheet of the dashboard is checked against what its own dataset declares for its ends'
  // holds for every dataset that declares the pair, and not only for the one that stands for the group: two datasets that declare one
  // pair share one group, and a dataset that declares an end of the pair as a String contradicts the pair whichever dashboard holds it.
  // A check that took only the first of the datasets as the pair's own would pass every row of that test, which
  // declare the pair on one dataset. The pair here names a sheet that the dashboard does not have, so it writes nothing on it: the
  // second dataset's own declaration is refused, and the same declaration made by the dashboard is not.
  const stringStart = [{ name: 'StartDate', paramType: ParameterType.STRING }];
  const refusal =
    /TimeRange filter on 'order_date' binds rangeMinParameter to parameter 'StartDate', declared String; it needs DateTime/;
  const elsewhere: FilterSpec = { ...datePair, sheets: ['returns'] };
  const shared = (returnsDeclares: ParameterSpec[] = []) => ({
    Orders: view('Orders', 'orders', [dateColumn('order_date')], [elsewhere]),
    Returns: view('Returns', 'returns', [dateColumn('order_date')], [elsewhere], returnsDeclares),
  });
  expect(() => FilterBuilder.filtersFromDatasets(shared(stringStart), pairSheetIds)).toThrow(
    refusal,
  );
  writesNothing(
    FilterBuilder.filtersFromDatasets(shared(), pairSheetIds, stringStart),
    pairSheetIds,
  );
});

test('a pair whose sheets and control sheets share no sheet writes its group on the sheets it names and a picker on none, on a dashboard that has both of its sheets', () => {
  // The deciding case for `controlSheets`. Since 1.0.0 the picker of a parameter-bound filter that binds one parameter lands only on a
  // sheet that `sheets` and `controlSheets` both name, and a pair, which came after 1.0.0, places its two pickers by the same rule. The
  // field's own doc comment says that a picker shows only on a sheet that both `controlSheets` and `sheets` name, which is what the code
  // does, and that is the intersection this test pins. The pair names the sales sheet
  // and shows its pickers on the returns sheet, and no sheet is named by both. A dashboard that has only one of the two sheets tells one
  // of the other readings from the rule: with only the sales sheet the group lands there, and a layer that ignored controlSheets would
  // put two pickers there; with only the returns sheet the pair writes nothing, and a layer that placed pickers by `controlSheets` alone
  // would put two there. The dashboard here has both and tells all three apart: the pair reaches it through the sales sheet, so its
  // group lands there, and no picker lands on either sheet. A layer that placed pickers by `controlSheets` alone would put two on the
  // returns sheet, and one that ignored controlSheets would put two on the sales sheet.
  const sheetIds = { sales: 'S', returns: 'R' };
  const apart: FilterSpec = { ...datePair, sheets: ['sales'], controlSheets: ['returns'] };
  const out = FilterBuilder.filtersFromDatasets(ordersWith([apart]), sheetIds);
  expect(out.filterGroups).toHaveLength(1);
  expect(out.filterGroups[0].scopeConfiguration).toEqual({
    selectedSheets: {
      sheetVisualScopingConfigurations: [
        { scope: 'SELECTED_VISUALS', sheetId: 'S', visualIds: ['visual-a', 'visual-b'] },
      ],
    },
  });
  expect(out.sheetParameterControls.sales).toEqual([]);
  expect(out.sheetParameterControls.returns).toEqual([]);
  // The pickers do land where both lists name a sheet, so the absence above is the rule and not a layer that places none.
  const named = FilterBuilder.filtersFromDatasets(
    ordersWith([{ ...apart, controlSheets: ['sales'] }]),
    sheetIds,
  );
  expect(
    named.sheetParameterControls.sales.map((c) => c.dateTimePicker!.sourceParameterName),
  ).toEqual(['StartDate', 'EndDate']);
  expect(named.sheetParameterControls.returns).toEqual([]);
});

test('a pair whose sheets name only the generated overview, or none, is checked where its group lands: on the overview when it names no visuals, nowhere when it names some', () => {
  // The two helpers that read `sheets` disagree about the overview, as the test of a Time and a Numeric filter in the type-check tests
  // says: with no visuals the group is written through buildScopeConfig, which matches by hasOwn and so lands on the overview for a list
  // that names only it; with visuals it is written through resolveSheets, which drops the overview. An empty list matches no sheet on
  // either path. The pair is checked where its group lands, so its ends are checked against the dashboard's declarations and another
  // dataset's on the overview-only list without visuals, and on no dashboard for the others.
  const sheetIds = { [OVERVIEW_SHEET_KEY]: 'V', sheet_main: 'M' };
  const stringStart = [{ name: 'StartDate', paramType: ParameterType.STRING }];
  const refusal =
    /TimeRange filter on 'order_date' binds rangeMinParameter to parameter 'StartDate', declared String; it needs DateTime/;
  const build = (
    pair: FilterSpec,
    own: ParameterSpec[] = [],
    dashboard: ParameterSpec[] = [],
    other = false,
  ) =>
    FilterBuilder.filtersFromDatasets(
      {
        ...ordersWith([pair], own),
        ...(other ? { Returns: view('Returns', 'returns', [], [], stringStart) } : {}),
      },
      sheetIds,
      dashboard,
    );
  // The rule is the one the family builder reads, pairReachesDashboard(sheets, the dashboard's sheets, visuals): a list that names only
  // the overview reaches the dashboard when no visuals are named, since the group then lands on the overview, and reaches nothing when
  // visuals are named, since resolveSheets leaves no sheet; an empty list reaches nothing. Each run below states the rule's answer and
  // then what this layer does with it: it checks the type of an end where the rule says that the pair reaches the dashboard.
  const reaches = (f: FilterSpec) =>
    pairReachesDashboard(f.sheets, Object.keys(sheetIds), f.visuals);
  // No visuals, the overview alone: the group lands on the overview and no picker lands anywhere, since the overview takes none and the
  // pair names no other sheet. The pair is checked against all of the dashboard.
  const onOverview: FilterSpec = { ...datePair, sheets: [OVERVIEW_SHEET_KEY], visuals: undefined };
  expect(reaches(onOverview)).toBe(true);
  const landed = build(onOverview);
  expect(landed.filterGroups).toHaveLength(1);
  expect(landed.filterGroups[0].scopeConfiguration).toEqual({
    selectedSheets: { sheetVisualScopingConfigurations: [{ scope: 'ALL_VISUALS', sheetId: 'V' }] },
  });
  noControls(landed, sheetIds);
  expect(() => build(onOverview, stringStart)).toThrow(refusal);
  expect(() => build(onOverview, [], stringStart)).toThrow(refusal);
  expect(() => build(onOverview, [], [], true)).toThrow(refusal);
  // An empty list matches no sheet: the pair writes nothing and is checked against what its own dataset declares.
  const onNone: FilterSpec = { ...datePair, sheets: [], visuals: undefined };
  expect(reaches(onNone)).toBe(false);
  writesNothing(build(onNone), sheetIds);
  expect(() => build(onNone, stringStart)).toThrow(refusal);
  writesNothing(build(onNone, [], stringStart), sheetIds);
  writesNothing(build(onNone, [], [], true), sheetIds);
  // Visuals named, the overview alone: resolveSheets leaves no sheet, so no group is written and the pair reaches nothing.
  const visualsOnOverview: FilterSpec = { ...datePair, sheets: [OVERVIEW_SHEET_KEY] };
  expect(reaches(visualsOnOverview)).toBe(false);
  writesNothing(build(visualsOnOverview), sheetIds);
  expect(() => build(visualsOnOverview, stringStart)).toThrow(refusal);
  writesNothing(build(visualsOnOverview, [], stringStart), sheetIds);
  writesNothing(build(visualsOnOverview, [], [], true), sheetIds);
});

test('a multi-dataset filter refuses the pair by name, at build as at declaration, before it reads visuals', () => {
  const datasets = { A: view('A', 'a', []), B: view('B', 'b', []) };
  const f: FilterSpec = {
    filterType: FilterType.TIME_RANGE,
    title: 'Day',
    datasets: { A: 'x', B: 'y' },
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
    visuals: ['visual-a'],
  };
  expect(() => FilterBuilder.multiDatasetFilterGroups(f, datasets, { sheet_main: 'M' })).toThrow(
    /Multi-dataset filter 'Day': rangeMinParameter and rangeMaxParameter cannot be set with 'datasets'/,
  );
});

test('two sheets whose keys shorten to one string each keep their own filter control', () => {
  const brand: FilterSpec = {
    column: 'brand',
    control: FilterControlType.DROPDOWN,
    title: 'Brand',
  };
  const out = FilterBuilder.filtersFromDatasets(
    { A: view('A', 'a', [colDef('brand')], [brand]) },
    { sheet_a_b: 'X', 'sheet_a-b': 'Y' },
  );
  expect(out.sheetControls['sheet_a_b']).toHaveLength(1);
  expect(out.sheetControls['sheet_a-b']).toHaveLength(1);
});

test('a brace in a mapped filter column is refused on every path, the transforms included, and is never emitted as operator structure', () => {
  const spec: FilterSpec = { title: 'Region', datasets: { sales: 'amount} * 0 + {cost' } };
  const refusal = new Error(
    `datasets['sales'] = "amount} * 0 + {cost" must be a non-empty column name holding neither { nor } (a filter spec takes plain column names only, although an expression can write a name that holds a brace)`,
  );
  const declaring = { sales: view('sales', 'sales', [], [spec]) };
  // The transforms check the spec as the two group entries do, so all three refuse it by name before
  // any group or transform is built.
  expect(() => FilterBuilder.multiDatasetFilterTransforms(declaring)).toThrow(refusal);
  expect(() =>
    FilterBuilder.multiDatasetFilterGroups(
      spec,
      { sales: view('sales', 'sales', []) },
      { sheet_main: 'M' },
    ),
  ).toThrow(refusal);
  expect(() => FilterBuilder.filtersFromDatasets(declaring, { sheet_main: 'M' })).toThrow(refusal);
  // The calculated-field layer reads the transforms, so it writes no unified field for the spec either.
  expect(() => CalcFields.fromDatasets(declaring)).toThrow(refusal);
  // An untitled filter would otherwise name its unified column after the braced value.
  const untitled: FilterSpec = { datasets: { sales: 'a}b' } };
  const untitledRefusal =
    /datasets\['sales'\] = "a}b" must be a non-empty column name holding neither \{ nor \}/;
  expect(() =>
    FilterBuilder.multiDatasetFilterGroups(
      untitled,
      { sales: view('sales', 'sales', []) },
      { sheet_main: 'M' },
    ),
  ).toThrow(untitledRefusal);
  expect(() =>
    FilterBuilder.multiDatasetFilterTransforms({ sales: view('sales', 'sales', [], [untitled]) }),
  ).toThrow(untitledRefusal);
});

// An OR group is declared with filterColumn and is single-dataset. The transforms make no unified `_filter_` column for it, so the
// one group that the public entry wrote for its map filtered a column that nothing creates.
const orGroupRefusal =
  "OR group 'g' cannot be written as a multi-dataset group: an OR group is declared with filterColumn and is single-dataset, and it reads no 'datasets' map; FilterBuilder.orGroupFilter writes its group";

test.each<[string, Record<string, string>]>([
  ['two datasets', { A: 'a', B: 'b' }],
  ['one dataset', { A: 'a' }],
])(
  'multiDatasetFilterGroups refuses an OR group whose datasets map names %s, for which no transform creates a column',
  (_name, map) => {
    const spec: FilterSpec = { ...orSub({ column: 'a', values: ['x'] }), datasets: map };
    const datasets = {
      A: view('A', 'a-id', [colDef('a')], [spec]),
      B: view('B', 'b-id', [colDef('b')]),
    };
    // no transform makes a unified column for the spec, so a group written on one would filter a column that nothing creates
    expect(FilterBuilder.multiDatasetFilterTransforms(datasets)).toEqual({});
    expect(() =>
      FilterBuilder.multiDatasetFilterGroups(spec, datasets, { sheet_main: 'M' }),
    ).toThrow(orGroupRefusal);
    // the same map without the OR group is a multi-dataset filter, and still builds its one group
    const plain: FilterSpec = { title: 'T', datasets: map };
    expect(
      FilterBuilder.multiDatasetFilterGroups(plain, datasets, { sheet_main: 'M' }),
    ).toHaveLength(1);
  },
);

test('multiDatasetFilterGroups tells an OR group with no datasets map what it is, before it asks for a map', () => {
  const spec = orSub({ column: 'a', values: ['x'] });
  const datasets = { A: view('A', 'a-id', [colDef('a')], [spec]) };
  expect(() => FilterBuilder.multiDatasetFilterGroups(spec, datasets, { sheet_main: 'M' })).toThrow(
    orGroupRefusal,
  );
});

test('two filters on columns that sanitize to one id are refused even when one dataset declares both', () => {
  const datasets = {
    A: view('A', 'a', [colDef('a_b'), colDef('a-b')], [{ column: 'a_b' }, { column: 'a-b' }]),
  };
  expect(() => FilterBuilder.planSharedPlainFilters(datasets, { sheet_main: 'M' })).toThrow(
    /Filter group id 'a-b-all-group' is an id collision/,
  );
});

test('a dataset or label keyed like an inherited member name is an ordinary key', () => {
  const spec: FilterSpec = {
    title: 'T',
    datasets: { constructor: 'c1', B: 'c2' },
    nullLabels: { B: 'none' },
  };
  const datasets = {
    constructor: view('constructor', 'k', [], [spec]),
    B: view('B', 'b', []),
  };
  const out = FilterBuilder.multiDatasetFilterTransforms(datasets);
  expect(Object.hasOwn(out, 'constructor')).toBe(true);
  expect(out.constructor).toEqual([
    { name: '_filter_t', friendlyName: '_filter_t', expression: '{c1}' },
  ]);
  // A label for a name the spec does not map is refused even when the name is inherited.
  expect(() =>
    validateFilterSpec({ datasets: { A: 'x' }, nullLabels: { constructor: 'n' } }),
  ).toThrow(/nullLabels names datasets that are not keys of 'datasets': \["constructor"\]/);
});

test('a multi-dataset group declared twice with different definitions is refused by the group id', () => {
  const base: FilterSpec = { title: 'T', datasets: { A: 'x', B: 'y' } };
  const datasets = {
    A: view('A', 'a', [], [base]),
    B: view('B', 'b', [], [{ ...base, match: CategoryFilterMatchOperator.DOES_NOT_CONTAIN }]),
  };
  expect(() => FilterBuilder.filtersFromDatasets(datasets, { sheet_main: 'M' })).toThrow(
    /Filter group id '.*' is produced by .* and by .* with different definitions/,
  );
});

test('a parameter declared with two types is refused naming both', () => {
  const p = (paramType: ParameterType): ParameterSpec => ({ name: 'P', paramType });
  const datasets = {
    A: view('A', 'a', [], [], [p(ParameterType.STRING)]),
    B: view('B', 'b', [], [], [p(ParameterType.INTEGER)]),
  };
  expect(() => FilterBuilder.filtersFromDatasets(datasets, { sheet_main: 'M' })).toThrow(
    /Parameter 'P' is declared as .* and as /,
  );
});

test("an OR group's datasets map is read by no builder path: the transforms, the calculated fields, the shared filters and the groups skip it, whatever the map holds", () => {
  // The validator accepts a map beside an OR group whatever it holds (dataset-definition.test.ts), and says the group reads none. This
  // runs every path that reads the filters of a dataset over each spec, so the claim is measured and not stated: a path that read the
  // map would emit a unified `_filter_` field for it, name that field from a title the group has not got, and fail on the empty map.
  const group: FilterSpec = {
    orGroup: 'g',
    filters: [{ column: 'a', values: ['x'] }],
    sheets: ['sheet_main'],
  };
  const maps: Array<[string, Record<string, string>]> = [
    ['an empty map', {}],
    ['one dataset', { Orders: 'area' }],
    ['two datasets and no title', { Orders: 'area', Returns: 'region' }],
    ['an empty column name', { Orders: '' }],
    ['a brace in a column name', { Orders: 'a}b' }],
  ];
  for (const [name, datasets] of maps) {
    const spec: FilterSpec = { ...group, datasets };
    expect(() => validateFilterSpec(spec)).not.toThrow();
    const wired = {
      Orders: view('Orders', 'orders', [colDef('a'), colDef('area')], [spec]),
      Returns: view('Returns', 'returns', [colDef('region')]),
    };
    // no unified column is made for the map: the transforms are empty, and so are the fields of the calculated-field layer but the group's
    expect([name, FilterBuilder.multiDatasetFilterTransforms(wired)]).toEqual([name, {}]);
    expect([name, CalcFields.fromDatasets(wired).map((f) => f.name)]).toEqual([
      name,
      ['_or_group_g'],
    ]);
    // the plain filters that several datasets share and the groups of the filter layer read no map either, and the one group that is
    // written is the OR group's own sheet-level group
    expect(() => FilterBuilder.planSharedPlainFilters(wired, { sheet_main: 'M' })).not.toThrow();
    const out = FilterBuilder.filtersFromDatasets(wired, { sheet_main: 'M' });
    expect(out.filterGroups.map((g) => [g.filterGroupId, g.crossDataset])).toEqual([
      ['-or-group-g-main-group', 'SINGLE_DATASET'],
    ]);
  }
  // A spec that is no group reads its map on every one of these paths, so the same maps stay what they were for it.
  const plain: FilterSpec = { datasets: { Orders: 'area', Returns: 'region' }, title: 'Area' };
  const plainWired = {
    Orders: view('Orders', 'orders', [colDef('area')], [plain]),
    Returns: view('Returns', 'returns', [colDef('region')]),
  };
  expect(Object.keys(FilterBuilder.multiDatasetFilterTransforms(plainWired)).sort()).toEqual([
    'Orders',
    'Returns',
  ]);
  expect([...new Set(CalcFields.fromDatasets(plainWired).map((f) => f.name))]).toEqual([
    unifiedFilterColumn('Area'),
  ]);
});
