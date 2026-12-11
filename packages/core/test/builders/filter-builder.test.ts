// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  FILTER_CONTROLS_FOR_TYPE,
  FilterControlType,
  FilterType,
  validateFilterSpec,
} from '../../src/builders/dataset-definition';
import type { FilterSpec } from '../../src/builders/dataset-definition';
import { ColumnType, DataRole } from '../../src/builders/field-ref';
import {
  FilterBuilder,
  OVERVIEW_SHEET_KEY,
  buildScopeConfig,
  makeFilterId,
  makeGroupId,
  numericFilter,
  resolveSheets,
  timeRangeFilter,
  willGenerateControl,
} from '../../src/builders/filter-builder';
import { RelativeDateType, TimeGranularity } from '../../src/generated';
import type {
  DefaultFilterControlConfiguration,
  FilterControl,
  FilterGroup,
} from '../../src/generated';
import { toApiJson } from '../../src/constructs/serialize';

const col = (name: string, ds = 'test.dataset.source') => ({
  dataSetIdentifier: ds,
  columnName: name,
});
const allSheets = {
  scopeConfiguration: { allSheets: {} },
  status: 'ENABLED',
  crossDataset: 'SINGLE_DATASET',
};

test('ids: sanitized column and scope; the generated overview key is excluded by exact match only', () => {
  expect(makeFilterId('order_date', 'all')).toBe('order-date-all-filter');
  expect(makeGroupId('a.b c', 'sheet_x,sheet_y')).toBe('a-b-c-x-y-group');
  expect(OVERVIEW_SHEET_KEY).toBe('sheet_auto_overview');
  expect(resolveSheets(undefined, { sheet_main: 'a', sheet_auto_overview: 'b' })).toEqual([
    'sheet_main',
  ]);
  // A user sheet whose key contains "overview" is an ordinary sheet.
  expect(
    resolveSheets(undefined, { sheet_main: 'a', sheet_overview: 'b', overview_sales: 'c' }),
  ).toEqual(['sheet_main', 'sheet_overview', 'overview_sales']);
  expect(resolveSheets(['sheet_main', 'sheet_gone'], { sheet_main: 'a' })).toEqual([
    'sheet_main',
    'sheet_gone',
  ]);
});

test('category filter with a list control carries the default control configuration', () => {
  const region = {
    name: 'region',
    columnType: ColumnType.STRING,
    friendlyName: 'Region',
    dataRole: DataRole.DIMENSION,
    description: 'Region',
  };
  const g = FilterBuilder.filterGroup(
    {
      column: 'region',
      filterType: FilterType.CATEGORY,
      control: FilterControlType.LIST,
      title: 'Region',
    },
    'test.dataset.source',
    { sheet_main: 'sheet-id-123' },
    [region],
  );
  expect(g).toEqual({
    filterGroupId: 'region-all-group',
    filters: [
      {
        categoryFilter: {
          filterId: 'region-all-filter',
          column: col('region'),
          configuration: {
            filterListConfiguration: {
              matchOperator: 'CONTAINS',
              selectAllOptions: 'FILTER_ALL_VALUES',
              nullOption: 'NON_NULLS_ONLY',
            },
          },
          defaultFilterControlConfiguration: {
            title: 'Region',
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
    ...allSheets,
  });
});

test('numeric range filter', () => {
  expect(
    FilterBuilder.filterGroup(
      { column: 'amount', filterType: FilterType.NUMERIC_RANGE, rangeMin: 0, rangeMax: 1000 },
      'test.dataset.source',
    ),
  ).toEqual({
    filterGroupId: 'amount-all-group',
    filters: [
      {
        numericRangeFilter: {
          filterId: 'amount-all-filter',
          column: col('amount'),
          nullOption: 'NON_NULLS_ONLY',
          rangeMinimum: { staticValue: 0 },
          includeMinimum: true,
          rangeMaximum: { staticValue: 1000 },
          includeMaximum: true,
        },
      },
    ],
    ...allSheets,
  });
});

test('relative date filter', () => {
  expect(
    FilterBuilder.filterGroup(
      {
        column: 'order_date',
        filterType: FilterType.RELATIVE_DATE,
        granularity: TimeGranularity.DAY,
        relativeType: RelativeDateType.LAST,
        relativeValue: 30,
      },
      'test.dataset.source',
    ),
  ).toEqual({
    filterGroupId: 'order-date-all-group',
    filters: [
      {
        relativeDatesFilter: {
          filterId: 'order-date-all-filter',
          column: col('order_date'),
          anchorDateConfiguration: { anchorOption: 'NOW' },
          timeGranularity: 'DAY',
          relativeDateType: 'LAST',
          relativeDateValue: 30,
          nullOption: 'NON_NULLS_ONLY',
        },
      },
    ],
    ...allSheets,
  });
});

test('time range filter without parameters', () => {
  expect(
    FilterBuilder.filterGroup(
      {
        column: 'created_at',
        filterType: FilterType.TIME_RANGE,
        granularity: TimeGranularity.MONTH,
      },
      'test.dataset.source',
    ),
  ).toEqual({
    filterGroupId: 'created-at-all-group',
    filters: [
      {
        timeRangeFilter: {
          filterId: 'created-at-all-filter',
          column: col('created_at'),
          nullOption: 'NON_NULLS_ONLY',
          timeGranularity: 'MONTH',
        },
      },
    ],
    ...allSheets,
  });
});

test('time equality and numeric equality each need a value or a parameter; a spec with neither is refused, never filled in', () => {
  // A time filter with neither value nor parameter is refused, never dropped.
  expect(() =>
    FilterBuilder.filterGroup({ column: 'd', filterType: FilterType.TIME }, 'ds'),
  ).toThrow(/Time filter on 'd' needs value or parameter/);
  expect(
    FilterBuilder.filterGroup({ column: 'd', filterType: FilterType.TIME, parameter: 'P' }, 'ds')!
      .filters[0].timeEqualityFilter,
  ).toEqual({
    filterId: 'd-all-filter',
    column: col('d', 'ds'),
    timeGranularity: 'DAY',
    parameterName: 'P',
    value: undefined,
  });
  expect(
    FilterBuilder.filterGroup(
      { column: 'n', filterType: FilterType.NUMERIC, parameter: 'P' },
      'ds',
    )!.filters[0].numericEqualityFilter,
  ).toEqual({
    filterId: 'n-all-filter',
    column: col('n', 'ds'),
    matchOperator: 'EQUALS',
    nullOption: 'NON_NULLS_ONLY',
    parameterName: 'P',
  });
  expect(
    FilterBuilder.filterGroup(
      { column: 'n', filterType: FilterType.NUMERIC, numericValue: 3 },
      'ds',
    )!.filters[0].numericEqualityFilter,
  ).toMatchObject({ value: 3 });
  // A numeric filter with neither is refused, never filled with a default that hides every other row.
  expect(() =>
    FilterBuilder.filterGroup({ column: 'n', filterType: FilterType.NUMERIC }, 'ds'),
  ).toThrow(/Numeric filter on 'n' needs numericValue or parameter/);
  // 0 is a value.
  expect(() =>
    FilterBuilder.filterGroup(
      { column: 'n', filterType: FilterType.NUMERIC, numericValue: 0 },
      'ds',
    ),
  ).not.toThrow();
});

describe('every filter kind emits its DefaultFilterControlConfiguration through one path', () => {
  const ids = { sheet_main: 'M' };
  const optionsKey: Record<FilterControlType, string> = {
    [FilterControlType.LIST]: 'defaultListOptions',
    [FilterControlType.DROPDOWN]: 'defaultDropdownOptions',
    [FilterControlType.DATE_TIME_PICKER]: 'defaultDateTimePickerOptions',
    [FilterControlType.TEXT_FIELD]: 'defaultTextFieldOptions',
    [FilterControlType.RELATIVE_DATE_TIME]: 'defaultRelativeDateTimeOptions',
    [FilterControlType.SLIDER]: 'defaultSliderOptions',
  };
  const filterKey: Record<FilterType, string> = {
    [FilterType.CATEGORY]: 'categoryFilter',
    [FilterType.TIME]: 'timeEqualityFilter',
    [FilterType.NUMERIC]: 'numericEqualityFilter',
    [FilterType.NUMERIC_RANGE]: 'numericRangeFilter',
    [FilterType.TIME_RANGE]: 'timeRangeFilter',
    [FilterType.RELATIVE_DATE]: 'relativeDatesFilter',
  };
  const specFor = (filterType: FilterType, control: FilterControlType): FilterSpec => ({
    column: 'c',
    filterType,
    control,
    title: 'C',
    ...(filterType === FilterType.TIME ? { value: '2026-01-01' } : {}),
    ...(filterType === FilterType.NUMERIC ? { numericValue: 1 } : {}),
    ...(filterType === FilterType.RELATIVE_DATE ? { relativeValue: 7 } : {}),
    ...(filterType === FilterType.NUMERIC || filterType === FilterType.NUMERIC_RANGE
      ? { rangeMin: 0, rangeMax: 10 }
      : {}),
  });
  const emitted = (spec: FilterSpec, sheetIds?: Record<string, string>) => {
    const filter = FilterBuilder.filterGroup(spec, 'ds', sheetIds)!.filters[0] as Record<
      string,
      { defaultFilterControlConfiguration?: { title: string; controlOptions: object } }
    >;
    return filter[filterKey[spec.filterType!]].defaultFilterControlConfiguration;
  };

  for (const kind of Object.values(FilterType)) {
    test(`${kind}: the first admitted control is emitted with a title, and none when no control is generated`, () => {
      const control = FILTER_CONTROLS_FOR_TYPE[kind][0];
      const spec = specFor(kind, control);
      const config = emitted(spec, ids);
      expect(config?.title).toBe('C');
      expect(Object.keys(config!.controlOptions)).toEqual([optionsKey[control]]);
      // No sheet ids: no control is generated, so none is written on the filter.
      expect(emitted(spec)).toBeUndefined();
      // No control on the spec: none is written either.
      expect(emitted({ ...spec, control: undefined, title: undefined }, ids)).toBeUndefined();
    });
  }

  test('a time filter picks a single date, a time range picks a range, a slider takes its bounds from the range', () => {
    const time = emitted(specFor(FilterType.TIME, FilterControlType.DATE_TIME_PICKER), ids);
    expect(time!.controlOptions).toMatchObject({
      defaultDateTimePickerOptions: { typeProp: 'SINGLE_VALUED' },
    });
    const range = emitted(specFor(FilterType.TIME_RANGE, FilterControlType.DATE_TIME_PICKER), ids);
    expect(range!.controlOptions).toMatchObject({
      defaultDateTimePickerOptions: { typeProp: 'DATE_RANGE' },
    });
    const slider = emitted(specFor(FilterType.NUMERIC_RANGE, FilterControlType.SLIDER), ids);
    expect(slider!.controlOptions).toMatchObject({
      defaultSliderOptions: { typeProp: 'RANGE', minimumValue: 0, maximumValue: 10, stepSize: 0.1 },
    });
  });

  test('a slider without both range bounds is refused by name', () => {
    expect(() =>
      validateFilterSpec({
        column: 'n',
        filterType: FilterType.NUMERIC_RANGE,
        control: FilterControlType.SLIDER,
        title: 'N',
        rangeMin: 0,
      }),
    ).toThrow(/Slider control needs both rangeMin and rangeMax/);
  });
});

test('a NumericRange filter built through the group builder carries the spec bounds, and a one-sided spec carries one', () => {
  const built = (spec: Partial<FilterSpec>) =>
    FilterBuilder.filterGroup({ column: 'n', filterType: FilterType.NUMERIC_RANGE, ...spec }, 'ds')!
      .filters[0].numericRangeFilter!;
  const both = built({ rangeMin: 1, rangeMax: 5 });
  expect(both.rangeMinimum).toEqual({ staticValue: 1 });
  expect(both.rangeMaximum).toEqual({ staticValue: 5 });
  expect(both.includeMinimum).toBe(true);
  expect(both.includeMaximum).toBe(true);
  const lowerOnly = built({ rangeMin: 1 });
  expect(lowerOnly.rangeMinimum).toEqual({ staticValue: 1 });
  expect(lowerOnly.rangeMaximum).toBeUndefined();
  expect(lowerOnly.includeMaximum).toBeUndefined();
  // Neither end of a built NumericRange filter names a parameter.
  expect(JSON.stringify(both)).not.toMatch(/parameter/i);
});

test('numericFilter, imported directly, follows the spec', () => {
  expect(numericFilter({ column: 'n', numericValue: 2 }, 'f', col('n'))).toEqual({
    numericEqualityFilter: {
      filterId: 'f',
      column: col('n'),
      matchOperator: 'EQUALS',
      nullOption: 'NON_NULLS_ONLY',
      value: 2,
    },
  });
});

test('a built TimeRange filter carries no bound and no parameter member, and a TimeRange spec with a parameter is refused', () => {
  const built = timeRangeFilter({ column: 'd', filterType: FilterType.TIME_RANGE }, 'f', col('d'));
  expect(built).toEqual({
    timeRangeFilter: {
      filterId: 'f',
      column: col('d'),
      nullOption: 'NON_NULLS_ONLY',
      timeGranularity: 'DAY',
    },
  });
  // As written to the template, undefined members omitted.
  expect(Object.keys(JSON.parse(JSON.stringify(built.timeRangeFilter!))).sort()).toEqual([
    'column',
    'filterId',
    'nullOption',
    'timeGranularity',
  ]);
  expect(() =>
    FilterBuilder.filterGroup(
      { column: 'd', filterType: FilterType.TIME_RANGE, parameter: 'P' } as FilterSpec,
      'ds',
    ),
  ).toThrow(/TimeRange filter on 'd' cannot carry a parameter/);
});

test('a parameter-bound TimeRange filter binds RangeMinimumValue and RangeMaximumValue to its parameters and keeps NON_NULLS_ONLY', () => {
  const pair: FilterSpec = {
    column: 'order_date',
    filterType: FilterType.TIME_RANGE,
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
  };
  // Each end reads its parameter and both ends are included; nothing else about the filter moves.
  const built = timeRangeFilter(pair, 'f', col('order_date'));
  expect(built).toEqual({
    timeRangeFilter: {
      filterId: 'f',
      column: col('order_date'),
      nullOption: 'NON_NULLS_ONLY',
      timeGranularity: 'DAY',
      rangeMinimumValue: { parameter: 'StartDate' },
      rangeMaximumValue: { parameter: 'EndDate' },
      includeMinimum: true,
      includeMaximum: true,
    },
  });
  // As written to the template, each bound names a parameter and nothing else.
  const written = JSON.parse(JSON.stringify(built.timeRangeFilter!));
  expect(Object.keys(written).sort()).toEqual([
    'column',
    'filterId',
    'includeMaximum',
    'includeMinimum',
    'nullOption',
    'rangeMaximumValue',
    'rangeMinimumValue',
    'timeGranularity',
  ]);
  expect(written.rangeMinimumValue).toEqual({ parameter: 'StartDate' });
  expect(written.rangeMaximumValue).toEqual({ parameter: 'EndDate' });
  // The granularity still follows the spec.
  expect(
    timeRangeFilter({ ...pair, granularity: TimeGranularity.MONTH }, 'f', col('order_date'))
      .timeRangeFilter!.timeGranularity,
  ).toBe('MONTH');
  // A TimeRange filter that binds no pair writes neither bound nor an inclusive flag.
  const plain = timeRangeFilter(
    { column: 'order_date', filterType: FilterType.TIME_RANGE },
    'f',
    col('order_date'),
  );
  expect(Object.keys(JSON.parse(JSON.stringify(plain.timeRangeFilter!))).sort()).toEqual([
    'column',
    'filterId',
    'nullOption',
    'timeGranularity',
  ]);
});

test('a parameter-bound TimeRange filter is one group that keeps its sheet and visual scope beside a control, and writes no filter control', () => {
  const ids = { sales: 'S' };
  const pair: FilterSpec = {
    column: 'order_date',
    filterType: FilterType.TIME_RANGE,
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
    sheets: ['sales'],
  };
  const group = FilterBuilder.filterGroup(pair, 'ds', ids)!;
  expect(group.filterGroupId).toBe('order-date-all-group');
  expect(group.crossDataset).toBe('SINGLE_DATASET');
  expect(group.status).toBe('ENABLED');
  expect(group.filters).toHaveLength(1);
  expect(group.filters[0].timeRangeFilter).toMatchObject({
    filterId: 'order-date-all-filter',
    column: col('order_date', 'ds'),
    rangeMinimumValue: { parameter: 'StartDate' },
    rangeMaximumValue: { parameter: 'EndDate' },
  });
  // With a control, the pair is still scoped to its sheets, and the filter carries no default control: its controls are the two
  // parameter controls of the family builder, and no cross-sheet filter control exists for it.
  const controlled = { ...pair, control: FilterControlType.DATE_TIME_PICKER };
  const scoped = FilterBuilder.filterGroup(controlled, 'ds', ids)!;
  expect(scoped.scopeConfiguration).toEqual({
    selectedSheets: { sheetVisualScopingConfigurations: [{ scope: 'ALL_VISUALS', sheetId: 'S' }] },
  });
  expect(scoped.filters[0].timeRangeFilter!.defaultFilterControlConfiguration).toBeUndefined();
  expect(willGenerateControl(controlled, ids)).toBe(false);
  expect(FilterBuilder.filterControl(controlled, 'ds', 'sales', ids, [])).toBeUndefined();
  // With visuals, the group is scoped to those visuals on the sheets.
  const visuals = FilterBuilder.filterGroup(
    { ...controlled, visuals: ['visual-a', 'visual-b'] },
    'ds',
    ids,
  )!;
  expect(visuals.scopeConfiguration).toEqual({
    selectedSheets: {
      sheetVisualScopingConfigurations: [
        { scope: 'SELECTED_VISUALS', sheetId: 'S', visualIds: ['visual-a', 'visual-b'] },
      ],
    },
  });
  // A TimeRange filter that binds no pair is scoped by its sheets too. Scoped to one sheet it writes no default control, and its
  // control there is a date range picker of its own, titled by the filter.
  const unboundSpec: FilterSpec = {
    column: 'order_date',
    filterType: FilterType.TIME_RANGE,
    sheets: ['sales'],
    control: FilterControlType.DATE_TIME_PICKER,
    title: 'Order date',
  };
  const unbound = FilterBuilder.filterGroup(unboundSpec, 'ds', ids)!;
  expect(unbound.scopeConfiguration).toEqual({
    selectedSheets: { sheetVisualScopingConfigurations: [{ scope: 'ALL_VISUALS', sheetId: 'S' }] },
  });
  expect(unbound.filters[0].timeRangeFilter!.defaultFilterControlConfiguration).toBeUndefined();
  expect(FilterBuilder.filterControl(unboundSpec, 'ds', 'sales', ids, [])).toEqual({
    dateTimePicker: {
      filterControlId: 'order-date-sales-control',
      sourceFilterId: 'order-date-all-filter',
      title: 'Order date',
      typeProp: 'DATE_RANGE',
      displayOptions: { titleOptions: { visibility: 'VISIBLE' } },
    },
  });
  // The group builder refuses a half pair the way the dataset does.
  expect(() =>
    FilterBuilder.filterGroup(
      { column: 'order_date', filterType: FilterType.TIME_RANGE, rangeMinParameter: 'StartDate' },
      'ds',
    ),
  ).toThrow(/binds rangeMinParameter without rangeMaxParameter/);
});

test('a parameter control exists only when the filter has both a parameter and a control', () => {
  expect(
    FilterBuilder.parameterControl({ column: 'c', parameter: 'P', title: 'C' }, 'sheet_main'),
  ).toBeUndefined();
  expect(
    FilterBuilder.parameterControl(
      { column: 'c', control: FilterControlType.DROPDOWN, title: 'C' },
      'sheet_main',
    ),
  ).toBeUndefined();
  expect(
    FilterBuilder.parameterControl(
      { column: 'c', parameter: 'P', control: FilterControlType.DROPDOWN, title: 'C' },
      'sheet_main',
    )!.dropdown,
  ).toMatchObject({ sourceParameterName: 'P' });
});

test('filter ids anchor the sheet_ prefix at the start of each sheet key', () => {
  expect(makeFilterId('c', 'sheet_main,sheet_main_2')).toBe('c-main-main-2-filter');
  // A key that merely contains "sheet_" later on is not shortened there.
  expect(makeFilterId('c', 'x_sheet_a')).not.toBe(makeFilterId('c', 'x_a'));
  expect(makeFilterId('c', 'all')).toBe('c-all-filter');
});

test('scope: a filter is scoped by the sheets it names, with a control or without, and skipped when no sheet matches', () => {
  const ids = { sheet_a: 'A', sheet_b: 'B' };
  expect(buildScopeConfig(['sheet_a'], ids)).toEqual({
    selectedSheets: { sheetVisualScopingConfigurations: [{ scope: 'ALL_VISUALS', sheetId: 'A' }] },
  });
  expect(buildScopeConfig(['sheet_zzz'], ids)).toBeUndefined();
  expect(
    FilterBuilder.filterGroup(
      { column: 'c', filterType: FilterType.CATEGORY, sheets: ['sheet_zzz'] },
      'ds',
      ids,
    ),
  ).toBeUndefined();
  const controlled: FilterSpec = {
    column: 'c',
    filterType: FilterType.CATEGORY,
    control: FilterControlType.DROPDOWN,
    title: 'C',
    sheets: ['sheet_a'],
  };
  const withControl = FilterBuilder.filterGroup(controlled, 'ds', ids)!;
  expect(withControl.scopeConfiguration).toEqual({
    selectedSheets: { sheetVisualScopingConfigurations: [{ scope: 'ALL_VISUALS', sheetId: 'A' }] },
  });
  expect(withControl.filters[0].categoryFilter!.defaultFilterControlConfiguration).toBeUndefined();
  // a filter with a control whose sheets name none of the dashboard's writes no group either
  expect(
    FilterBuilder.filterGroup({ ...controlled, sheets: ['sheet_zzz'] }, 'ds', ids),
  ).toBeUndefined();
  const visualScoped = FilterBuilder.filterGroup(
    { column: 'c', filterType: FilterType.CATEGORY, visuals: ['v1'], sheets: ['sheet_a'] },
    'ds',
    ids,
  )!;
  expect(visualScoped.scopeConfiguration).toEqual({
    selectedSheets: {
      sheetVisualScopingConfigurations: [
        { scope: 'SELECTED_VISUALS', sheetId: 'A', visualIds: ['v1'] },
      ],
    },
  });
  expect(() =>
    FilterBuilder.filterGroup({ column: 'c', filterType: 'Bogus' as unknown as FilterType }, 'ds'),
  ).toThrow(/Unknown filter type: Bogus/);
  expect(() =>
    FilterBuilder.filterGroup({ column: 'c', parameter: 'P', sourceDataDate: true }, 'ds'),
  ).toThrow(/sourceDataDate filters are not supported by this library's filter builder/);
});

test('a relative date filter with no relativeValue is refused, not filled with 30 days', () => {
  const spec = { column: 'd', filterType: FilterType.RELATIVE_DATE };
  expect(() => validateFilterSpec(spec)).toThrow(/Relative date filter on 'd' needs relativeValue/);
  expect(() => FilterBuilder.filterGroup(spec, 'ds')).toThrow(
    /Relative date filter on 'd' needs relativeValue/,
  );
  expect(() => validateFilterSpec({ ...spec, relativeValue: 0 })).not.toThrow();
});

test('filterGroup refuses visuals without sheetIds by name instead of widening to every sheet', () => {
  expect(() =>
    FilterBuilder.filterGroup(
      { column: 'c', filterType: FilterType.CATEGORY, visuals: ['v1'] },
      'ds',
    ),
  ).toThrow(/Filter on 'c': visuals \["v1"\] are named but no sheetIds were given/);
});

test('visuals together with a filter control are refused by name; a parameter-bound filter may keep both', () => {
  expect(() =>
    validateFilterSpec({
      column: 'brand',
      control: FilterControlType.DROPDOWN,
      title: 'Brand',
      visuals: ['v1'],
    }),
  ).toThrow(/Filter on 'brand': visuals and control cannot be set together/);
  expect(() =>
    validateFilterSpec({
      column: 'd',
      filterType: FilterType.TIME,
      parameter: 'P',
      control: FilterControlType.DATE_TIME_PICKER,
      visuals: ['v1'],
    }),
  ).not.toThrow();
  expect(() => validateFilterSpec({ column: 'brand', visuals: ['v1'] })).not.toThrow();
});

test('an OR-group sub-filter of a type other than Category or Numeric is refused naming its type', () => {
  for (const filterType of [
    FilterType.TIME,
    FilterType.TIME_RANGE,
    FilterType.RELATIVE_DATE,
    FilterType.NUMERIC_RANGE,
  ]) {
    expect(() =>
      validateFilterSpec({ orGroup: 'g', filters: [{ column: 'd', filterType }] }),
    ).toThrow(new RegExp(`OR group 'g': sub-filter on column 'd' has filterType '${filterType}'`));
  }
  expect(() =>
    validateFilterSpec({
      orGroup: 'g',
      filters: [
        { column: 'a', values: ['x'] },
        { column: 'n', filterType: FilterType.NUMERIC, numericValue: 1 },
      ],
    }),
  ).not.toThrow();
});

test('a sheet-scoped filter needs sheetIds, and a sheet key that is an Object.prototype name is not a sheet', () => {
  expect(() => buildScopeConfig(['sheet_a'])).toThrow(
    /sheets \["sheet_a"\] are named but no sheetIds were given/,
  );
  expect(buildScopeConfig(undefined, undefined)).toEqual({ allSheets: {} });
  expect(buildScopeConfig(['constructor'], { sheet_a: 'A' })).toBeUndefined();
  expect(
    FilterBuilder.filterGroup(
      { column: 'c', filterType: FilterType.CATEGORY, visuals: ['v1'], sheets: ['constructor'] },
      'ds',
      { sheet_a: 'A' },
    ),
  ).toBeUndefined();
  expect(
    willGenerateControl(
      { column: 'c', control: FilterControlType.LIST, title: 'C', sheets: ['toString'] },
      { sheet_a: 'A' },
    ),
  ).toBe(false);
  expect(() =>
    FilterBuilder.filterGroup(
      { column: 'c', filterType: FilterType.CATEGORY, sheets: ['sheet_a'] },
      'ds',
    ),
  ).toThrow(/no sheetIds were given/);
  expect(() =>
    FilterBuilder.orGroupFilter(
      { orGroup: 'g', sheets: ['sheet_a'], filters: [{ column: 'c', values: ['x'] }] },
      'ds',
    ),
  ).toThrow(/no sheetIds were given/);
});

describe('filter controls: refusals that keep a control from driving nothing', () => {
  const slider = (rangeMin: number, rangeMax: number, filterType: FilterType): FilterSpec => ({
    column: 'n',
    filterType,
    control: FilterControlType.SLIDER,
    title: 'N',
    rangeMin,
    rangeMax,
    ...(filterType === FilterType.NUMERIC ? { numericValue: rangeMin } : {}),
  });

  test('a NumericRange filter takes no parameter, with or without a control', () => {
    for (const control of [undefined, FilterControlType.DROPDOWN, FilterControlType.LIST]) {
      expect(() =>
        validateFilterSpec({
          column: 'n',
          filterType: FilterType.NUMERIC_RANGE,
          parameter: 'P',
          rangeMin: 0,
          rangeMax: 10,
          ...(control ? { control, title: 'N' } : {}),
        }),
      ).toThrow(/NumericRange filter on 'n' cannot carry a parameter/);
    }
    // The same spec without the parameter is accepted, and so is a Numeric filter that binds one.
    expect(() =>
      validateFilterSpec({ column: 'n', filterType: FilterType.NUMERIC_RANGE, rangeMin: 0 }),
    ).not.toThrow();
    expect(() =>
      validateFilterSpec({ column: 'n', filterType: FilterType.NUMERIC, parameter: 'P' }),
    ).not.toThrow();
  });

  test('a Slider needs rangeMin below rangeMax, for both numeric kinds', () => {
    for (const kind of [FilterType.NUMERIC, FilterType.NUMERIC_RANGE]) {
      expect(() => validateFilterSpec(slider(5, 5, kind))).toThrow(
        /Slider control needs rangeMin below rangeMax/,
      );
      expect(() => validateFilterSpec(slider(10, 0, kind))).toThrow(
        /Slider control needs rangeMin below rangeMax/,
      );
      expect(() => validateFilterSpec(slider(0, 10, kind))).not.toThrow();
    }
  });

  test('a built Slider has a positive step of a hundredth of the extent', () => {
    const group = FilterBuilder.filterGroup(slider(0, 50, FilterType.NUMERIC_RANGE), 'ds', {
      sheet_main: 'S',
    })!;
    const options = group.filters[0].numericRangeFilter!.defaultFilterControlConfiguration;
    expect(options?.controlOptions.defaultSliderOptions).toMatchObject({
      minimumValue: 0,
      maximumValue: 50,
      stepSize: 0.5,
    });
  });

  test('a TimeRange refusal names no member the spec lacks', () => {
    for (const member of ['parameter', 'value'] as const) {
      const spec = { column: 'd', filterType: FilterType.TIME_RANGE, [member]: 'x' };
      expect(() => validateFilterSpec(spec)).toThrow(
        new RegExp(`cannot carry a ${member}: a TIME_RANGE filter takes no parameter or value`),
      );
      try {
        validateFilterSpec(spec);
      } catch (e) {
        expect(String(e)).not.toMatch(/start\/end/);
      }
    }
  });

  test('the refusal of a parameter on a TimeRange filter names the members that read the ends from parameters, where they apply', () => {
    const refusal = (spec: FilterSpec): string => {
      try {
        validateFilterSpec(spec);
      } catch (e) {
        return String(e);
      }
      throw new Error('the spec was not refused');
    };
    const hint =
      'To read the two ends from parameters, set rangeMinParameter and rangeMaxParameter';
    const base = { column: 'd', filterType: FilterType.TIME_RANGE };
    // a parameter is what an author reaches for to read a range from one, so its refusal says which members do that
    expect(refusal({ ...base, parameter: 'x' })).toContain(hint);
    expect(refusal({ ...base, parameter: 'x' })).toMatch(
      /cannot carry a parameter: a TIME_RANGE filter takes no parameter or value, and the viewer sets its range in the control\./,
    );
    // a value is no parameter, a pair set beside the parameter needs no telling to set it, and a multi-dataset filter refuses the pair
    expect(refusal({ ...base, value: 'x' })).not.toMatch(/rangeMinParameter|rangeMaxParameter/);
    expect(
      refusal({
        ...base,
        parameter: 'x',
        rangeMinParameter: 'StartDate',
        rangeMaxParameter: 'EndDate',
      }),
    ).not.toMatch(/rangeMinParameter|rangeMaxParameter/);
    const multiDataset = refusal({
      datasets: { Orders: 'd' },
      filterType: FilterType.TIME_RANGE,
      parameter: 'x',
    });
    expect(multiDataset).not.toMatch(/rangeMinParameter|rangeMaxParameter/);
    // a filter that maps its columns by dataset has no `column`, so the refusal names it by its first mapped column or its title and
    // never prints `undefined`, for a parameter and for a value alike
    expect(multiDataset).not.toContain('undefined');
    expect(multiDataset).toContain("A TimeRange filter on 'd' cannot carry a parameter");
    for (const member of ['parameter', 'value'] as const) {
      expect(
        refusal({
          datasets: { Orders: 'd', Returns: 'r' },
          title: 'Day',
          filterType: FilterType.TIME_RANGE,
          [member]: 'x',
        }),
      ).toContain(`A TimeRange filter on 'Day' cannot carry a ${member}`);
    }
  });

  describe('the hint of a parameter on a TimeRange filter is built from the spec', () => {
    // The hint says what to set to read the ends from parameters. A member of the spec that validateFilterSpec then refuses is part of what the
    // author has to change, so the hint names it: following the hint never leads into the next refusal of validateFilterSpec. A spec that
    // follows it can still be refused when a dashboard builds it, for an end with no control and no default.
    const refused =
      "A TimeRange filter on 'd' cannot carry a parameter: a TIME_RANGE filter takes no parameter or value, and the viewer sets its range in the control";
    const hint =
      '. To read the two ends from parameters, set rangeMinParameter and rangeMaxParameter';
    // The wording of the pair's own refusal of a defaultExpression: each end gets its own default, so one value is not copied to both.
    const giving =
      'giving each end its default with rangeMinDefaultExpression and rangeMaxDefaultExpression in place of defaultExpression';
    // A first day and a last second of the previous month: two different instants.
    const start = "addDateTime(-1, 'MM', truncDate('MM', now()))";
    const end = "addDateTime(-1, 'SS', truncDate('MM', now()))";
    const base = { column: 'd', filterType: FilterType.TIME_RANGE, parameter: 'x' };
    const refusal = (spec: FilterSpec): string => {
      try {
        validateFilterSpec(spec);
      } catch (e) {
        return (e as Error).message;
      }
      throw new Error('the spec was not refused');
    };
    const pair = {
      column: 'd',
      filterType: FilterType.TIME_RANGE,
      rangeMinParameter: 'StartDate',
      rangeMaxParameter: 'EndDate',
      rangeMinDefaultExpression: start,
      rangeMaxDefaultExpression: end,
    };

    test('a defaultExpression on the spec is said to give each end its own default', () => {
      expect(refusal({ ...base, defaultExpression: start })).toBe(`${refused}${hint}, ${giving}`);
      // a spec with no defaultExpression gets the plain hint
      expect(refusal(base)).toBe(`${refused}${hint}`);
      // the spec the hint describes is accepted, and its two defaults are two different instants
      expect(() => validateFilterSpec(pair)).not.toThrow();
      expect(pair.rangeMinDefaultExpression).not.toBe(pair.rangeMaxDefaultExpression);
    });

    test('a title on the spec is said to go, since the pair writes no filter control', () => {
      expect(refusal({ ...base, title: 'Order period' })).toBe(`${refused}${hint}, without title`);
      // a spec that sets both is told both, in that order
      expect(refusal({ ...base, defaultExpression: start, title: 'Order period' })).toBe(
        `${refused}${hint}, ${giving}, without title`,
      );
      expect(() => validateFilterSpec(pair)).not.toThrow();
    });

    test('a value on the spec is said to go, since this loop refuses it next', () => {
      expect(refusal({ ...base, value: '2026-01-01' })).toBe(`${refused}${hint}, without value`);
      // a spec that sets all three is told all three, in that order
      expect(
        refusal({ ...base, defaultExpression: start, title: 'Order period', value: '2026-01-01' }),
      ).toBe(`${refused}${hint}, ${giving}, without title, without value`);
      // following the hint as written is accepted: the pair, a default for each end, no title and no value
      expect(() => validateFilterSpec(pair)).not.toThrow();
    });
  });

  test('filter and group ids: only a leading sheet_ is dropped from a sheet key', () => {
    expect(makeFilterId('c', 'sheet_a')).toBe('c-a-filter');
    expect(makeFilterId('c', 'sheet_a,sheet_b')).toBe('c-a-b-filter');
    expect(makeFilterId('c', 'x_sheet_a')).toBe('c-x-sheet-a-filter');
    expect(makeGroupId('c', 'x_sheet_a')).toBe('c-x-sheet-a-group');
    // The OR group is the filter whose built id carries a sheet scope.
    const group = FilterBuilder.orGroupFilter(
      { orGroup: 'g', sheets: ['x_sheet_a'], filters: [{ column: 'c', values: ['x'] }] },
      'ds',
      { x_sheet_a: 'S' },
    )!;
    expect(group.filterGroupId).toBe('-or-group-g-x-sheet-a-group');
    expect(group.filterGroupId).not.toContain('-x-a-');
  });
});

// A filter with a filter control is scoped by its sheets as any filter is, and its control follows the number of sheets in that
// scope. Scoped to more than one sheet, or to every sheet, the filter carries its DefaultFilterControlConfiguration and each sheet of
// the scope but the generated overview shows a cross-sheet control of it. Scoped to one sheet it carries none, and that sheet shows
// the control of the filter's own kind, with the title and the options its default control would have: the service refuses a
// DefaultFilterControlConfiguration on a filter scoped to one sheet.
describe('a filter control follows the number of sheets in the filter scope', () => {
  const ids = { [OVERVIEW_SHEET_KEY]: 'O', sheet_a: 'A', sheet_b: 'B' };
  const titleOptions = { visibility: 'VISIBLE' };
  type Written = { defaultFilterControlConfiguration?: DefaultFilterControlConfiguration };
  // The filter as its group writes it: the one member of the Filter union that its kind fills.
  const written = (group: FilterGroup): Written => Object.values(group.filters[0])[0];
  const controlOn = (f: FilterSpec, key: string) =>
    FilterBuilder.filterControl(f, 'ds', key, ids, []);
  const selected = (...sheetIds: string[]) => ({
    selectedSheets: {
      sheetVisualScopingConfigurations: sheetIds.map((sheetId) => ({
        scope: 'ALL_VISUALS',
        sheetId,
      })),
    },
  });
  // Each filter kind with a control it takes, the member of FilterControl that its own control is written under, the member of
  // the default control's options that holds the same options, and those options.
  type Kind = {
    readonly name: string;
    readonly spec: FilterSpec;
    readonly member: keyof FilterControl;
    readonly defaults: string;
    readonly options: Record<string, unknown>;
  };
  const kinds: Kind[] = [
    {
      name: 'a Category filter with a List',
      spec: {
        column: 'region',
        filterType: FilterType.CATEGORY,
        control: FilterControlType.LIST,
        title: 'Region',
      },
      member: 'list',
      defaults: 'defaultListOptions',
      options: {
        typeProp: 'MULTI_SELECT',
        displayOptions: { selectAllOptions: { visibility: 'VISIBLE' }, titleOptions },
      },
    },
    {
      name: 'a single-select Category filter with a Dropdown',
      spec: {
        column: 'region',
        filterType: FilterType.CATEGORY,
        control: FilterControlType.DROPDOWN,
        multiSelect: false,
        title: 'Region',
      },
      member: 'dropdown',
      defaults: 'defaultDropdownOptions',
      options: {
        typeProp: 'SINGLE_SELECT',
        displayOptions: { selectAllOptions: { visibility: 'HIDDEN' }, titleOptions },
      },
    },
    {
      name: 'a Numeric filter with a TextField',
      spec: {
        column: 'qty',
        filterType: FilterType.NUMERIC,
        numericValue: 1,
        control: FilterControlType.TEXT_FIELD,
        title: 'Qty',
      },
      member: 'textField',
      defaults: 'defaultTextFieldOptions',
      options: { displayOptions: { titleOptions } },
    },
    {
      name: 'a Numeric filter with a Slider',
      spec: {
        column: 'qty',
        filterType: FilterType.NUMERIC,
        numericValue: 0,
        rangeMin: 0,
        rangeMax: 50,
        control: FilterControlType.SLIDER,
        title: 'Qty',
      },
      member: 'slider',
      defaults: 'defaultSliderOptions',
      options: {
        typeProp: 'SINGLE_POINT',
        minimumValue: 0,
        maximumValue: 50,
        stepSize: 0.5,
        displayOptions: { titleOptions },
      },
    },
    {
      name: 'a NumericRange filter with a Slider',
      spec: {
        column: 'amount',
        filterType: FilterType.NUMERIC_RANGE,
        rangeMin: 0,
        rangeMax: 1000,
        control: FilterControlType.SLIDER,
        title: 'Amount',
      },
      member: 'slider',
      defaults: 'defaultSliderOptions',
      options: {
        typeProp: 'RANGE',
        minimumValue: 0,
        maximumValue: 1000,
        stepSize: 10,
        displayOptions: { titleOptions },
      },
    },
    {
      name: 'a Time filter with a DateTimePicker',
      spec: {
        column: 'order_date',
        filterType: FilterType.TIME,
        value: '2026-01-01',
        control: FilterControlType.DATE_TIME_PICKER,
        title: 'Day',
      },
      member: 'dateTimePicker',
      defaults: 'defaultDateTimePickerOptions',
      options: { typeProp: 'SINGLE_VALUED', displayOptions: { titleOptions } },
    },
    {
      name: 'a TimeRange filter with a DateTimePicker',
      spec: {
        column: 'order_date',
        filterType: FilterType.TIME_RANGE,
        control: FilterControlType.DATE_TIME_PICKER,
        title: 'Period',
      },
      member: 'dateTimePicker',
      defaults: 'defaultDateTimePickerOptions',
      options: { typeProp: 'DATE_RANGE', displayOptions: { titleOptions } },
    },
    {
      name: 'a RelativeDate filter with a RelativeDateTime',
      spec: {
        column: 'order_date',
        filterType: FilterType.RELATIVE_DATE,
        relativeValue: 7,
        control: FilterControlType.RELATIVE_DATE_TIME,
        title: 'Recent',
      },
      member: 'relativeDateTime',
      defaults: 'defaultRelativeDateTimeOptions',
      options: { displayOptions: { titleOptions } },
    },
  ];

  test.each(kinds)('$name on one sheet gets its own control and no default control', (kind) => {
    const f: FilterSpec = { ...kind.spec, sheets: ['sheet_a'] };
    const group = FilterBuilder.filterGroup(f, 'ds', ids)!;
    expect(group.scopeConfiguration).toEqual(selected('A'));
    expect(written(group).defaultFilterControlConfiguration).toBeUndefined();
    const column = kind.spec.column!.replace(/_/g, '-');
    expect(controlOn(f, 'sheet_a')).toEqual({
      [kind.member]: {
        filterControlId: `${column}-a-control`,
        sourceFilterId: `${column}-all-filter`,
        title: kind.spec.title,
        ...kind.options,
      },
    });
    // the sheet out of the scope, and the generated overview, show none
    expect(controlOn(f, 'sheet_b')).toBeUndefined();
    expect(controlOn(f, OVERVIEW_SHEET_KEY)).toBeUndefined();
  });

  test.each(kinds)('$name on two sheets: cross-sheet controls and a default control', (kind) => {
    const f: FilterSpec = { ...kind.spec, sheets: ['sheet_a', 'sheet_b'] };
    const group = FilterBuilder.filterGroup(f, 'ds', ids)!;
    expect(group.scopeConfiguration).toEqual(selected('A', 'B'));
    // the default control holds the options of the control of the filter's own kind, so the two cannot differ
    expect(written(group).defaultFilterControlConfiguration).toEqual({
      title: kind.spec.title,
      controlOptions: { [kind.defaults]: kind.options },
    });
    const column = kind.spec.column!.replace(/_/g, '-');
    for (const sheet of ['a', 'b']) {
      expect(controlOn(f, `sheet_${sheet}`)).toEqual({
        crossSheet: {
          filterControlId: `${column}-${sheet}-control`,
          sourceFilterId: `${column}-all-filter`,
        },
      });
    }
  });

  // Each sheet list with the number of sheets it scopes the group onto, the overview included and a sheet named twice counted once.
  // A group on one sheet never carries a default control, and no sheet shows a cross-sheet control of it: that pair is the shape the
  // service refuses ("Filter(s) cannot contain the DefaultFilterControlConfiguration attribute").
  const lists: Array<{ sheets: string[] | undefined; scoped: number }> = [
    { sheets: undefined, scoped: 3 },
    { sheets: ['sheet_a'], scoped: 1 },
    { sheets: ['sheet_b', 'sheet_zzz'], scoped: 1 },
    { sheets: ['sheet_a', 'sheet_a'], scoped: 1 },
    { sheets: [OVERVIEW_SHEET_KEY], scoped: 1 },
    { sheets: [OVERVIEW_SHEET_KEY, 'sheet_a'], scoped: 2 },
    { sheets: ['sheet_a', 'sheet_b'], scoped: 2 },
  ];
  test('no filter scoped to one sheet carries a default control or shows a cross-sheet control', () => {
    for (const kind of kinds) {
      for (const { sheets, scoped } of lists) {
        const f: FilterSpec = { ...kind.spec, sheets };
        const group = FilterBuilder.filterGroup(f, 'ds', ids)!;
        const scope = group.scopeConfiguration;
        const sheetIds = scope.allSheets
          ? Object.values(ids)
          : scope.selectedSheets!.sheetVisualScopingConfigurations!.map((c) => c.sheetId);
        const shown = Object.keys(ids).map((key) => controlOn(f, key));
        expect({
          kind: kind.name,
          sheets,
          scoped: new Set(sheetIds).size,
          defaultControl: written(group).defaultFilterControlConfiguration !== undefined,
          crossSheet: shown.some((c) => c?.crossSheet !== undefined),
        }).toEqual({
          kind: kind.name,
          sheets,
          scoped,
          defaultControl: scoped > 1,
          crossSheet: scoped > 1,
        });
      }
    }
  });

  // The two shapes, each matched to the request body of a CreateDashboard call that the service accepted with ValidationStrategy
  // STRICT: one sheet in the scope, a FilterDropDownControl with its own title and no DefaultFilterControlConfiguration on the
  // filter; two sheets, a FilterCrossSheetControl and the filter's DefaultFilterControlConfiguration. The builder's ids are renamed to
  // the ones those bodies use.
  const RENAMED = new Map([
    ['region-all-group', 'fg-region'],
    ['region-all-filter', 'f-region'],
    ['region-sheet-a-control', 'ctl-region-a'],
  ]);
  function renamed(value: unknown): unknown {
    let text = JSON.stringify(toApiJson(value));
    for (const [from, to] of RENAMED) {
      text = text.split(`"${from}"`).join(`"${to}"`);
    }
    return JSON.parse(text);
  }
  const region = {
    name: 'region',
    columnType: ColumnType.STRING,
    friendlyName: 'Region',
    dataRole: DataRole.DIMENSION,
    description: 'Region',
  };
  const regionSpec: FilterSpec = {
    column: 'region',
    filterType: FilterType.CATEGORY,
    control: FilterControlType.DROPDOWN,
    title: 'Region',
  };
  const regionFilter = {
    FilterId: 'f-region',
    Column: { DataSetIdentifier: 'ds', ColumnName: 'region' },
    Configuration: {
      FilterListConfiguration: {
        MatchOperator: 'CONTAINS',
        SelectAllOptions: 'FILTER_ALL_VALUES',
        NullOption: 'NON_NULLS_ONLY',
      },
    },
  };
  const dropdownOptions = {
    Type: 'MULTI_SELECT',
    DisplayOptions: {
      SelectAllOptions: { Visibility: 'VISIBLE' },
      TitleOptions: { Visibility: 'VISIBLE' },
    },
  };
  const oneSheet = {
    FilterGroups: [
      {
        FilterGroupId: 'fg-region',
        CrossDataset: 'SINGLE_DATASET',
        ScopeConfiguration: {
          SelectedSheets: {
            SheetVisualScopingConfigurations: [{ SheetId: 'sheet-a', Scope: 'ALL_VISUALS' }],
          },
        },
        Status: 'ENABLED',
        Filters: [{ CategoryFilter: regionFilter }],
      },
    ],
    FilterControls: [
      {
        Dropdown: {
          FilterControlId: 'ctl-region-a',
          Title: 'Region',
          SourceFilterId: 'f-region',
          ...dropdownOptions,
        },
      },
    ],
  };
  const twoSheets = {
    FilterGroups: [
      {
        FilterGroupId: 'fg-region',
        CrossDataset: 'SINGLE_DATASET',
        ScopeConfiguration: {
          SelectedSheets: {
            SheetVisualScopingConfigurations: [
              { SheetId: 'sheet-a', Scope: 'ALL_VISUALS' },
              { SheetId: 'sheet-b', Scope: 'ALL_VISUALS' },
            ],
          },
        },
        Status: 'ENABLED',
        Filters: [
          {
            CategoryFilter: {
              ...regionFilter,
              DefaultFilterControlConfiguration: {
                Title: 'Region',
                ControlOptions: { DefaultDropdownOptions: dropdownOptions },
              },
            },
          },
        ],
      },
    ],
    FilterControls: [
      { CrossSheet: { FilterControlId: 'ctl-region-a', SourceFilterId: 'f-region' } },
    ],
  };

  test('one sheet in the scope builds the body that has a dropdown of its own and no default control', () => {
    const sheetIds = { 'sheet-a': 'sheet-a' };
    const f: FilterSpec = { ...regionSpec, sheets: ['sheet-a'] };
    const group = FilterBuilder.filterGroup(f, 'ds', sheetIds, [region])!;
    const control = FilterBuilder.filterControl(f, 'ds', 'sheet-a', sheetIds, [region]);
    expect(renamed({ filterGroups: [group], filterControls: [control] })).toEqual(oneSheet);
  });

  test('two sheets in the scope build the body that has a cross-sheet control and the default control', () => {
    const sheetIds = { 'sheet-a': 'sheet-a', 'sheet-b': 'sheet-b' };
    const f: FilterSpec = { ...regionSpec, sheets: ['sheet-a', 'sheet-b'] };
    const group = FilterBuilder.filterGroup(f, 'ds', sheetIds, [region])!;
    const control = FilterBuilder.filterControl(f, 'ds', 'sheet-a', sheetIds, [region]);
    expect(renamed({ filterGroups: [group], filterControls: [control] })).toEqual(twoSheets);
    // the scope's second sheet shows a cross-sheet control of the same filter
    expect(FilterBuilder.filterControl(f, 'ds', 'sheet-b', sheetIds, [region])).toEqual({
      crossSheet: {
        filterControlId: 'region-sheet-b-control',
        sourceFilterId: 'region-all-filter',
      },
    });
  });
});
