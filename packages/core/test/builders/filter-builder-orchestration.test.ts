// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CalcFields } from '../../src/builders/calc-fields';
import {
  FilterBuilder,
  filterKeyExpression,
  unifiedFilterColumn,
} from '../../src/builders/filter-builder';
import type { DatasetView } from '../../src/builders/filter-builder';
import {
  FilterControlType,
  FilterType,
  validateFilterSpec,
} from '../../src/builders/dataset-definition';
import type { ColumnDef, FilterSpec } from '../../src/builders/dataset-definition';
import { ColumnType, DataRole } from '../../src/builders/field-ref';
import { ParameterControlType, ParameterType } from '../../src/builders/parameter-ref';
import { ExpressionTokens } from '../../src/expr';
import { CategoryFilterMatchOperator } from '../../src/generated';
import type { ParameterSpec } from '../../src/builders/param-builder';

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
