// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  DashboardDefinitionBuilder,
  DatasetMap,
  ISheetGenerator,
} from '../../src/builders/dashboard-definition';
import {
  DatasetDefinition,
  FilterControlType,
  FilterType,
} from '../../src/builders/dataset-definition';
import type { FilterSpec } from '../../src/builders/dataset-definition';
import { DashboardFamilyBuilder } from '../../src/builders/family-builder';
import { ColumnType, DataRole } from '../../src/builders/field-ref';
import {
  buildScopeConfig,
  FilterBuilder,
  OVERVIEW_SHEET_KEY,
} from '../../src/builders/filter-builder';
import { OverviewSheet } from '../../src/builders/overview-sheet';
import { pairReachesDashboard } from '../../src/rules/params/pair-reach';
import { QsKpi } from '../../src/visuals/kpi';
import { LayoutRef, QsGridLayout } from '../../src/visuals/layout';
import { QsSheet } from '../../src/visuals/sheet';

describe('pairReachesDashboard', () => {
  // The keys of a dashboard of the family: the generated overview and two sheets of the user's.
  const dashboard = [OVERVIEW_SHEET_KEY, 'sales', 'ops'];

  test('a pair reaches a dashboard that has a sheet it names', () => {
    expect(pairReachesDashboard(['sales'], dashboard)).toBe(true);
    expect(pairReachesDashboard(['returns', 'ops'], dashboard)).toBe(true);
  });

  test('a pair that names only sheets the dashboard lacks does not reach it', () => {
    expect(pairReachesDashboard(['returns'], dashboard)).toBe(false);
    expect(pairReachesDashboard(['returns', 'finance'], dashboard)).toBe(false);
  });

  test('a pair that names an empty list of sheets reaches no dashboard', () => {
    expect(pairReachesDashboard([], dashboard)).toBe(false);
  });

  test('a dashboard with no sheet is reached by no pair, whether the pair names sheets or not', () => {
    expect(pairReachesDashboard(['sales'], [])).toBe(false);
    expect(pairReachesDashboard(undefined, [])).toBe(false);
  });

  test('a sheet is matched by its whole key', () => {
    expect(pairReachesDashboard(['sale'], dashboard)).toBe(false);
    expect(pairReachesDashboard(['sales-eu'], dashboard)).toBe(false);
    // a user sheet keyed `sheet_overview` is an ordinary sheet, and the generated overview is matched by its exact key only
    expect(pairReachesDashboard(['sheet_overview'], dashboard)).toBe(false);
  });

  test('a pair that names no sheets reaches every dashboard that has a sheet', () => {
    expect(pairReachesDashboard(undefined, dashboard)).toBe(true);
    expect(pairReachesDashboard(undefined, ['sales'])).toBe(true);
  });

  test('a pair that names only the generated overview reaches the dashboard, since its group is scoped onto the overview', () => {
    expect(pairReachesDashboard([OVERVIEW_SHEET_KEY], dashboard)).toBe(true);
    expect(pairReachesDashboard([OVERVIEW_SHEET_KEY, 'returns'], dashboard)).toBe(true);
  });

  test('the overview key reaches only a dashboard that has an overview', () => {
    expect(pairReachesDashboard([OVERVIEW_SHEET_KEY], ['sales'])).toBe(false);
  });

  // A pair that names visuals is scoped through resolveSheets, which leaves the generated overview out: naming the overview adds no sheet
  // to it, and filterGroup writes no group on a dashboard whose only sheet of the pair's list is the overview.
  test('a pair that names visuals does not reach a dashboard through the generated overview', () => {
    const visuals = ['v'];
    expect(pairReachesDashboard([OVERVIEW_SHEET_KEY], dashboard, visuals)).toBe(false);
    expect(pairReachesDashboard([OVERVIEW_SHEET_KEY, 'returns'], dashboard, visuals)).toBe(false);
    expect(pairReachesDashboard(['returns'], dashboard, visuals)).toBe(false);
    expect(pairReachesDashboard([OVERVIEW_SHEET_KEY, 'sales'], dashboard, visuals)).toBe(true);
    expect(pairReachesDashboard(['sales'], dashboard, visuals)).toBe(true);
  });

  test('a pair that names visuals and no sheets reaches a dashboard that has a sheet besides the overview', () => {
    expect(pairReachesDashboard(undefined, dashboard, ['v'])).toBe(true);
    expect(pairReachesDashboard(undefined, [OVERVIEW_SHEET_KEY, 'sales'], ['v'])).toBe(true);
    // a dashboard whose only sheet is the overview has no sheet for the group of such a pair
    expect(pairReachesDashboard(undefined, [OVERVIEW_SHEET_KEY], ['v'])).toBe(false);
    expect(pairReachesDashboard(undefined, [OVERVIEW_SHEET_KEY])).toBe(true);
  });

  test('an empty list of visuals names none, so the pair is scoped, and reaches, as one that names no visuals', () => {
    expect(pairReachesDashboard([OVERVIEW_SHEET_KEY], dashboard, [])).toBe(true);
    expect(pairReachesDashboard(undefined, [OVERVIEW_SHEET_KEY], [])).toBe(true);
  });

  // The one rule: a filter that names no visuals reaches a dashboard when buildScopeConfig scopes its group onto some sheet of that
  // dashboard, on every dashboard that has a sheet. The dashboard with no sheet is the one deliberate exception, pinned false by the
  // empty-dashboard test above: buildScopeConfig scopes a filter that names no sheets to every sheet whatever the dashboard holds, and a group on no sheet reads
  // no parameter, so no pair reaches an empty dashboard. The generated overview is a sheet of every dashboard the builder reads, so none
  // of them is empty there, and the inputs here all have a sheet.
  test('on a dashboard that has a sheet, reach is whether buildScopeConfig scopes the group onto a sheet of it', () => {
    const sheetIds = Object.fromEntries(dashboard.map((key) => [key, `id-${key}`]));
    const named: Array<string[] | undefined> = [
      undefined,
      [],
      [OVERVIEW_SHEET_KEY],
      [OVERVIEW_SHEET_KEY, 'returns'],
      ['sales'],
      ['returns'],
      ['sales', 'returns'],
      ['sale'],
      ['sheet_overview'],
      ['constructor'],
      ['toString'],
    ];
    for (const sheets of named) {
      expect({ sheets, reaches: pairReachesDashboard(sheets, dashboard) }).toEqual({
        sheets,
        reaches: buildScopeConfig(sheets, sheetIds) !== undefined,
      });
    }
  });

  // The oracle: a pair is bound to its two parameters, so it carries no filter control, and it reaches a dashboard exactly when
  // FilterBuilder.filterGroup writes its group there. The sheets name or omit the overview and a sheet the dashboard lacks, with visuals,
  // with none and with an empty list, on dashboards that each have a sheet.
  test('reach is whether filterGroup writes the group of the pair, with visuals, with none and with an empty list', () => {
    const pair: FilterSpec = {
      column: 'order_date',
      filterType: FilterType.TIME_RANGE,
      rangeMinParameter: 'StartDate',
      rangeMaxParameter: 'EndDate',
      rangeMinDefaultExpression: "addDateTime(-1, 'MM', truncDate('MM', now()))",
      rangeMaxDefaultExpression: "addDateTime(-1, 'SS', truncDate('MM', now()))",
      control: undefined,
    };
    const named: Array<string[] | undefined> = [
      undefined,
      [],
      [OVERVIEW_SHEET_KEY],
      [OVERVIEW_SHEET_KEY, 'returns'],
      [OVERVIEW_SHEET_KEY, 'sales'],
      ['sales'],
      ['returns'],
      ['constructor'],
    ];
    const visualLists: Array<string[] | undefined> = [undefined, [], ['v']];
    const dashboards = [dashboard, [OVERVIEW_SHEET_KEY], [OVERVIEW_SHEET_KEY, 'sales'], ['sales']];
    for (const keys of dashboards) {
      const sheetIds = Object.fromEntries(keys.map((key) => [key, `id-${key}`]));
      for (const sheets of named) {
        for (const visuals of visualLists) {
          const group = FilterBuilder.filterGroup({ ...pair, sheets, visuals }, 'ds', sheetIds);
          const reaches = pairReachesDashboard(sheets, keys, visuals);
          expect({ keys, sheets, visuals, reaches }).toEqual({
            keys,
            sheets,
            visuals,
            reaches: group !== undefined,
          });
        }
      }
    }
  });
});

// The datasets and the dashboard of the rows below. Each dataset has the same three columns; dashboard 'D' builds the given datasets,
// with one sheet for each key it is given, keyed and titled by the key, with the id `sheet-<key>` and a KPI over its first dataset.
const orderDateColumn = {
  name: 'order_date',
  columnType: ColumnType.DATETIME,
  friendlyName: 'Order Date',
  dataRole: DataRole.DIMENSION,
  description: 'd',
};
const brandColumn = {
  name: 'brand',
  columnType: ColumnType.STRING,
  friendlyName: 'Brand',
  dataRole: DataRole.DIMENSION,
  description: 'd',
};
const costColumn = {
  name: 'cost',
  columnType: ColumnType.DECIMAL,
  friendlyName: 'Cost',
  dataRole: DataRole.MEASURE,
  description: 'd',
};
const dataset = (name: string): DatasetDefinition =>
  new DatasetDefinition({ name }).column(costColumn).column(orderDateColumn).column(brandColumn);
const sheetOf = (key: string): ISheetGenerator => ({
  generate: (ds: DatasetMap) => {
    const first = ds.first();
    const kpi = new QsKpi({
      title: 'x',
      datasetId: first.identifier,
      value: first.field('cost').sum(),
      visualId: `k-${key}`,
    });
    return new QsSheet({
      name: `sheet-${key}`,
      visuals: [kpi],
      layout: new QsGridLayout().fullWidth(LayoutRef.visual(kpi), 4),
      sheetId: `sheet-${key}`,
    });
  },
});
const build = (datasets: DatasetDefinition[], keys: string[] = ['sales']) => {
  const family = new DashboardFamilyBuilder();
  datasets.forEach((d) => family.dataset(d));
  const dashboard = new DashboardDefinitionBuilder('D')
    .title('T')
    .description('x')
    .datasets(datasets);
  for (const key of keys) {
    dashboard.sheet({ name: key, title: key, description: 'd' }, sheetOf(key));
  }
  return family.dashboard(dashboard).buildDashboard('D').definition;
};
// The filter controls of each sheet of a built dashboard, by sheet id; the scope of a group on the sheets of the given ids; and the
// id of the generated overview.
const controlsBySheet = (built: ReturnType<typeof build>): Record<string, unknown[]> =>
  Object.fromEntries(built.sheets!.map((s) => [s.sheetId, s.filterControls ?? []]));
const selected = (...sheetIds: string[]) => ({
  selectedSheets: {
    sheetVisualScopingConfigurations: sheetIds.map((sheetId) => ({
      scope: 'ALL_VISUALS',
      sheetId,
    })),
  },
});
const overview = OverviewSheet.SHEET_ID;

// An empty `sheets` list names no sheet at all, so a filter that binds a parameter has no sheet to scope its group onto: on a
// dashboard that reads nothing it binds, it is not refused for a parameter that nothing sets, places no control, writes no group and
// declares nothing. That holds with the control its kind takes, with no control at all, with `visuals` on a filter of one dataset, and
// with `controlSheets` naming a sheet of the dashboard, since a control shows only among the sheets the filter applies to. The kinds
// that bind one `parameter` are Category, Numeric and Time: a TimeRange, NumericRange or RelativeDate filter and an OR group refuse
// one. A filter of several datasets takes no `visuals`, and it still writes its `_filter_*` calculated field on each dataset it maps.
// The pair has more rows in family-builder.test.ts.
describe('a filter that binds a parameter and whose sheets are an empty list reaches no dashboard', () => {
  const category: FilterSpec = {
    column: 'brand',
    parameter: 'P',
    control: FilterControlType.DROPDOWN,
  };
  const numeric: FilterSpec = {
    column: 'cost',
    filterType: FilterType.NUMERIC,
    parameter: 'P',
    control: FilterControlType.DROPDOWN,
  };
  const time: FilterSpec = {
    column: 'order_date',
    parameter: 'P',
    control: FilterControlType.DATE_TIME_PICKER,
  };
  const multiDataset: FilterSpec = {
    title: 'Brand',
    datasets: { Orders: 'brand', Returns: 'brand' },
    parameter: 'P',
    control: FilterControlType.DROPDOWN,
  };
  const pair: FilterSpec = {
    column: 'order_date',
    rangeMinParameter: 'StartDate',
    rangeMaxParameter: 'EndDate',
    control: FilterControlType.DATE_TIME_PICKER,
  };
  // Each kind is declared on Orders: a Time filter through filterTime, a pair through filterTimeRange and the others through
  // filterColumn. The multi-dataset filter maps Orders and Returns, so the dashboard holds both.
  const onOrders = (f: FilterSpec): DatasetDefinition[] => [dataset('Orders').filterColumn(f)];
  const timeOnOrders = (f: FilterSpec): DatasetDefinition[] => [dataset('Orders').filterTime(f)];
  const pairOnOrders = (f: FilterSpec): DatasetDefinition[] => [
    dataset('Orders').filterTimeRange(f),
  ];
  const withReturns = (f: FilterSpec): DatasetDefinition[] => [
    dataset('Orders').filterColumn(f),
    dataset('Returns'),
  ];
  // `unified` names the datasets that hold the filter's `_filter_*` calculated field, in the built definition.
  type Row = {
    kind: string;
    how: string;
    filter: FilterSpec;
    datasets: (f: FilterSpec) => DatasetDefinition[];
    unified: string[];
  };
  const rows: Row[] = [
    {
      kind: 'a Category filter',
      how: 'with its control',
      filter: category,
      datasets: onOrders,
      unified: [],
    },
    {
      kind: 'a Category filter',
      how: 'with its control and visuals',
      filter: { ...category, visuals: ['v'] },
      datasets: onOrders,
      unified: [],
    },
    {
      kind: 'a Category filter',
      how: 'with no control',
      filter: { ...category, control: undefined },
      datasets: onOrders,
      unified: [],
    },
    {
      kind: 'a Category filter',
      how: "with its control and controlSheets naming 'sales'",
      filter: { ...category, controlSheets: ['sales'] },
      datasets: onOrders,
      unified: [],
    },
    {
      kind: 'a Numeric filter',
      how: 'with its control',
      filter: numeric,
      datasets: onOrders,
      unified: [],
    },
    {
      kind: 'a Numeric filter',
      how: 'with its control and visuals',
      filter: { ...numeric, visuals: ['v'] },
      datasets: onOrders,
      unified: [],
    },
    {
      kind: 'a Time filter',
      how: 'with its control',
      filter: time,
      datasets: timeOnOrders,
      unified: [],
    },
    {
      kind: 'a Time filter',
      how: 'with its control and visuals',
      filter: { ...time, visuals: ['v'] },
      datasets: timeOnOrders,
      unified: [],
    },
    {
      kind: 'a Time filter',
      how: 'with no control',
      filter: { ...time, control: undefined },
      datasets: timeOnOrders,
      unified: [],
    },
    {
      kind: 'a multi-dataset Category filter',
      how: 'with its control',
      filter: multiDataset,
      datasets: withReturns,
      unified: ['Orders', 'Returns'],
    },
    {
      kind: 'a pair',
      how: "with its pickers and controlSheets naming 'sales'",
      filter: { ...pair, controlSheets: ['sales'] },
      datasets: pairOnOrders,
      unified: [],
    },
  ];
  test.each(rows)(
    '$kind $how is not refused for a parameter that nothing sets, places no control, writes no group and declares nothing',
    ({ filter, datasets, unified }) => {
      const ds = datasets({ ...filter, sheets: [] });
      const built = build(ds);
      expect(built.filterGroups).toBeUndefined();
      expect(built.sheets!.flatMap((s) => s.filterControls ?? [])).toEqual([]);
      expect(built.sheets!.flatMap((s) => s.parameterControls ?? [])).toEqual([]);
      expect(built.parameterDeclarations ?? []).toEqual([]);
      const ids = Object.fromEntries(ds.map((d) => [d.toSpec().name, d.toSpec().identifier]));
      const fields = (built.calculatedFields ?? []).map((c) => [c.dataSetIdentifier, c.name]);
      expect(fields.sort()).toEqual(unified.map((name) => [ids[name], '_filter_brand']).sort());
    },
  );
});

// A filter that binds no parameter. A RelativeDate filter cannot bind one: validateFilterSpec refuses a `parameter` on it, since it
// takes `relativeValue`, so it is no kind of the rows above, and with no control and an empty `sheets` list it writes no group and
// places no control. A plain filter with a `control` is scoped by its `sheets` as any filter is, and its control follows the number
// of sheets of the dashboard in that scope: a cross-sheet control on each sheet of the scope but the generated overview, with the
// filter's default control, when the scope holds more than one sheet or `sheets` is unset, and the control of the filter's own kind,
// titled by the filter and with no default control on the filter, when it holds one. A list that names no sheet of the dashboard,
// the empty list among them, writes no group and places no control.
describe('a filter that binds no parameter', () => {
  test('a RelativeDate filter with no control whose sheets are an empty list writes no group and places no control', () => {
    const orders = dataset('Orders').filterRelativeDate({ column: 'order_date', sheets: [] });
    const built = build([orders]);
    expect(built.filterGroups).toBeUndefined();
    expect(built.sheets!.flatMap((s) => s.filterControls ?? [])).toEqual([]);
    expect(built.sheets!.flatMap((s) => s.parameterControls ?? [])).toEqual([]);
    expect(built.parameterDeclarations ?? []).toEqual([]);
  });

  // The control a dashboard of the rows below shows for `brand`: a cross-sheet one, which shows the default control the filter
  // carries, or the dropdown of the filter's own kind, which carries the title and the options of that default control.
  const brandOptions = {
    typeProp: 'MULTI_SELECT',
    displayOptions: {
      selectAllOptions: { visibility: 'VISIBLE' },
      titleOptions: { visibility: 'VISIBLE' },
    },
  };
  const brandDefault = {
    title: 'Brand',
    controlOptions: { defaultDropdownOptions: brandOptions },
  };
  const crossSheet = (key: string) => ({
    crossSheet: { filterControlId: `brand-${key}-control`, sourceFilterId: 'brand-all-filter' },
  });
  const dropdown = (key: string) => ({
    dropdown: {
      filterControlId: `brand-${key}-control`,
      sourceFilterId: 'brand-all-filter',
      title: 'Brand',
      ...brandOptions,
    },
  });
  type Row = {
    readonly how: string;
    readonly sheets: string[] | undefined;
    readonly keys: string[];
    /** The sheet ids the group is scoped onto, 'all' for every sheet, and undefined for no group. */
    readonly scope: string[] | 'all' | undefined;
    readonly controls: Record<string, unknown[]>;
  };
  const rows: Row[] = [
    {
      how: 'are an empty list',
      sheets: [],
      keys: ['sales', 'ops'],
      scope: undefined,
      controls: { [overview]: [], 'sheet-sales': [], 'sheet-ops': [] },
    },
    {
      how: "name 'returns', which the dashboard lacks",
      sheets: ['returns'],
      keys: ['sales', 'ops'],
      scope: undefined,
      controls: { [overview]: [], 'sheet-sales': [], 'sheet-ops': [] },
    },
    {
      how: "name 'sales' of the dashboard's 'sales' and 'ops'",
      sheets: ['sales'],
      keys: ['sales', 'ops'],
      scope: ['sheet-sales'],
      controls: { [overview]: [], 'sheet-sales': [dropdown('sales')], 'sheet-ops': [] },
    },
    {
      how: "name 'sales' and 'ops' on a dashboard that has only 'sales'",
      sheets: ['sales', 'ops'],
      keys: ['sales'],
      scope: ['sheet-sales'],
      controls: { [overview]: [], 'sheet-sales': [dropdown('sales')] },
    },
    {
      how: "name 'sales' and 'ops' of the dashboard's 'sales' and 'ops'",
      sheets: ['sales', 'ops'],
      keys: ['sales', 'ops'],
      scope: ['sheet-sales', 'sheet-ops'],
      controls: {
        [overview]: [],
        'sheet-sales': [crossSheet('sales')],
        'sheet-ops': [crossSheet('ops')],
      },
    },
    {
      how: "name the generated overview and 'sales'",
      sheets: [OVERVIEW_SHEET_KEY, 'sales'],
      keys: ['sales', 'ops'],
      scope: [overview, 'sheet-sales'],
      controls: { [overview]: [], 'sheet-sales': [crossSheet('sales')], 'sheet-ops': [] },
    },
    {
      how: 'are unset',
      sheets: undefined,
      keys: ['sales', 'ops'],
      scope: 'all',
      controls: {
        [overview]: [],
        'sheet-sales': [crossSheet('sales')],
        'sheet-ops': [crossSheet('ops')],
      },
    },
  ];
  test.each(rows)(
    'a plain filter with a control whose sheets $how is scoped by them, and its control follows the sheets of that scope',
    ({ sheets, keys, scope, controls }) => {
      const brand: FilterSpec = {
        column: 'brand',
        title: 'Brand',
        control: FilterControlType.DROPDOWN,
        sheets,
      };
      const built = build([dataset('Orders').filterColumn(brand)], keys);
      if (scope === undefined) {
        expect(built.filterGroups).toBeUndefined();
      } else {
        expect(built.filterGroups).toHaveLength(1);
        const group = built.filterGroups![0];
        expect(group.scopeConfiguration).toEqual(
          scope === 'all' ? { allSheets: {} } : selected(...scope),
        );
        // the filter carries its default control where its control is a cross-sheet one, and only there
        expect(group.filters[0].categoryFilter!.defaultFilterControlConfiguration).toEqual(
          scope === 'all' || scope.length > 1 ? brandDefault : undefined,
        );
      }
      expect(controlsBySheet(built)).toEqual(controls);
      expect(built.sheets!.flatMap((s) => s.parameterControls ?? [])).toEqual([]);
      expect(built.parameterDeclarations ?? []).toEqual([]);
    },
  );

  // filterTime gives a Time filter its date picker when the spec has no control and names no visuals, and that picker follows the
  // filter's scope like any filter control: on one sheet it is a single-valued date picker of its own, titled by the filter, with no
  // default control on the filter and no selected-date control beside it; on two sheets each shows the cross-sheet picker and the
  // selected-date control.
  const pickerOptions = {
    typeProp: 'SINGLE_VALUED',
    displayOptions: { titleOptions: { visibility: 'VISIBLE' } },
  };
  const dateControl = (key: string, kind: 'control' | 'selected-date') => ({
    crossSheet: {
      filterControlId: `order-date-${key}-${kind}`,
      sourceFilterId: 'order-date-all-filter',
    },
  });
  test.each([
    {
      how: "one sheet, 'sales'",
      sheets: ['sales'],
      defaultControl: undefined,
      controls: {
        [overview]: [],
        'sheet-sales': [
          {
            dateTimePicker: {
              filterControlId: 'order-date-sales-control',
              sourceFilterId: 'order-date-all-filter',
              title: 'Order date',
              ...pickerOptions,
            },
          },
        ],
        'sheet-ops': [],
      },
    },
    {
      how: "two sheets, 'sales' and 'ops'",
      sheets: ['sales', 'ops'],
      defaultControl: {
        title: 'Order date',
        controlOptions: { defaultDateTimePickerOptions: pickerOptions },
      },
      controls: {
        [overview]: [],
        'sheet-sales': [dateControl('sales', 'control'), dateControl('sales', 'selected-date')],
        'sheet-ops': [dateControl('ops', 'control'), dateControl('ops', 'selected-date')],
      },
    },
  ])(
    'a Time filter that filterTime gives its date picker, scoped to $how, shows the picker that scope takes',
    ({ sheets, defaultControl, controls }) => {
      const orders = dataset('Orders').filterTime({
        column: 'order_date',
        value: '2026-01-01',
        title: 'Order date',
        sheets,
      });
      const built = build([orders], ['sales', 'ops']);
      const group = built.filterGroups![0];
      expect(group.scopeConfiguration).toEqual(selected(...sheets.map((key) => `sheet-${key}`)));
      expect(group.filters[0].timeEqualityFilter!.defaultFilterControlConfiguration).toEqual(
        defaultControl,
      );
      expect(controlsBySheet(built)).toEqual(controls);
    },
  );

  // Each kind of plain filter with a control, declared on a dataset and scoped to one sheet, shows the control of its own kind on that
  // sheet and carries no default control, and the dashboard builder keeps that control whatever its kind.
  type KindRow = {
    readonly member: string;
    readonly declare: 'filterColumn' | 'filterTimeRange' | 'filterRelativeDate';
    readonly spec: FilterSpec;
  };
  const kindRows: KindRow[] = [
    {
      member: 'list',
      declare: 'filterColumn',
      spec: { column: 'brand', control: FilterControlType.LIST, title: 'Brand' },
    },
    {
      member: 'textField',
      declare: 'filterColumn',
      spec: {
        column: 'cost',
        filterType: FilterType.NUMERIC,
        numericValue: 1,
        control: FilterControlType.TEXT_FIELD,
        title: 'Cost',
      },
    },
    {
      member: 'slider',
      declare: 'filterColumn',
      spec: {
        column: 'cost',
        filterType: FilterType.NUMERIC_RANGE,
        rangeMin: 0,
        rangeMax: 100,
        control: FilterControlType.SLIDER,
        title: 'Cost',
      },
    },
    {
      member: 'dateTimePicker',
      declare: 'filterTimeRange',
      spec: { column: 'order_date', title: 'Order date' },
    },
    {
      member: 'relativeDateTime',
      declare: 'filterRelativeDate',
      spec: {
        column: 'order_date',
        relativeValue: 7,
        control: FilterControlType.RELATIVE_DATE_TIME,
        title: 'Recent',
      },
    },
  ];
  test.each(kindRows)(
    'a plain filter scoped to one sheet shows its own $member control there and carries no default control',
    ({ member, declare, spec }) => {
      const declared = dataset('Orders')[declare]({ ...spec, sheets: ['sales'] });
      const built = build([declared], ['sales', 'ops']);
      const group = built.filterGroups![0];
      expect(group.scopeConfiguration).toEqual(selected('sheet-sales'));
      expect(Object.values(group.filters[0])[0].defaultFilterControlConfiguration).toBeUndefined();
      const controls = controlsBySheet(built);
      expect(controls['sheet-ops']).toEqual([]);
      expect(controls['sheet-sales'].map((c) => Object.keys(c as object))).toEqual([[member]]);
    },
  );

  test('a multi-dataset filter with a control, scoped to one sheet, shows a dropdown of its own there and carries no default control', () => {
    const multi: FilterSpec = {
      title: 'Brand',
      datasets: { Orders: 'brand', Returns: 'brand' },
      control: FilterControlType.DROPDOWN,
      sheets: ['sales'],
    };
    const orders = dataset('Orders').filterColumn(multi);
    const built = build([orders, dataset('Returns')], ['sales', 'ops']);
    expect(built.filterGroups).toHaveLength(1);
    const group = built.filterGroups![0];
    expect(group.crossDataset).toBe('ALL_DATASETS');
    expect(group.scopeConfiguration).toEqual(selected('sheet-sales'));
    expect(group.filters[0].categoryFilter!.defaultFilterControlConfiguration).toBeUndefined();
    expect(controlsBySheet(built)).toEqual({
      [overview]: [],
      'sheet-sales': [
        {
          dropdown: {
            filterControlId: '-filter-brand-sales-control',
            sourceFilterId: '-filter-brand-all-filter',
            title: 'Brand',
            ...brandOptions,
          },
        },
      ],
      'sheet-ops': [],
    });
  });

  test('a plain filter that two datasets declare, scoped to one sheet, is one group with one dropdown of its own', () => {
    const brand: FilterSpec = {
      column: 'brand',
      title: 'Brand',
      control: FilterControlType.DROPDOWN,
      sheets: ['sales'],
    };
    const orders = dataset('Orders').filterColumn(brand);
    const returns = dataset('Returns').filterColumn(brand);
    const built = build([orders, returns], ['sales', 'ops']);
    expect(built.filterGroups).toHaveLength(1);
    const group = built.filterGroups![0];
    expect(group.crossDataset).toBe('ALL_DATASETS');
    expect(group.scopeConfiguration).toEqual(selected('sheet-sales'));
    expect(group.filters[0].categoryFilter!.defaultFilterControlConfiguration).toBeUndefined();
    expect(controlsBySheet(built)).toEqual({
      [overview]: [],
      'sheet-sales': [dropdown('sales')],
      'sheet-ops': [],
    });
  });
});
