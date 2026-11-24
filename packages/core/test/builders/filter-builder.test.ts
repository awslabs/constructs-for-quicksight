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

test('scope: selected sheets for control-less filters, all sheets for filters with controls, skipped when no sheet matches', () => {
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
  const withControl = FilterBuilder.filterGroup(
    {
      column: 'c',
      filterType: FilterType.CATEGORY,
      control: FilterControlType.DROPDOWN,
      title: 'C',
      sheets: ['sheet_a'],
    },
    'ds',
    ids,
  )!;
  expect(withControl.scopeConfiguration).toEqual({ allSheets: {} });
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
