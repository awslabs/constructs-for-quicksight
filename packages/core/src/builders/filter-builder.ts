// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  AnchorOption,
  CategoryFilterMatchOperator,
  CategoryFilterSelectAllOptions,
  ColumnIdentifier,
  CrossDatasetTypes,
  DefaultFilterControlConfiguration,
  Filter,
  FilterGroup,
  FilterNullOption,
  FilterScopeConfiguration,
  FilterVisualScope,
  NumericEqualityMatchOperator,
  NumericRangeFilter,
  RelativeDateType,
  SheetControlDateTimePickerType,
  SheetControlListType,
  SheetControlSliderType,
  TimeGranularity,
  Visibility,
  WidgetStatus,
} from '../generated';
import {
  ColumnDef,
  FilterControlType,
  FilterSpec,
  FilterType,
  filterLocator,
  isParameterBound,
  listNames,
  timeRangeParameterPair,
  validateFilterSpec,
} from './dataset-definition';
import type { FilterControl, ParameterControl as ParameterControlStruct } from '../generated';
import { BinaryOp, BinaryOperator, Field, Fn, Lit, UnaryOp, UnaryOperator } from '../expr';
import type { Expr } from '../expr';
import type { CalculatedFieldDef } from './dataset-definition';
import { ParamBuilder, parameterControlTitle } from './param-builder';
import type { ParameterSpec } from './param-builder';
import { ParameterType } from './parameter-ref';
import { ColumnType } from './field-ref';
// This module and pair-reach.ts import each other (pair-reach.ts reads scopedSheetKeys from here). Neither uses the other's binding
// while its own module loads: both are used only inside function bodies, at call time.
import { pairReachesDashboard } from '../rules/params/pair-reach';
import { DEFAULT_DATE_PICKER_FORMAT } from '../visuals/controls';

/**
 * The generated overview sheet's key (OverviewSheet's default sheetKey and the family builder's key
 * for it): no filter or parameter control lands on it. Matched exactly, never as a substring: a
 * user sheet keyed `sheet_overview` is an ordinary sheet. A file export, not a barrel export (core
 * exports no module-level const).
 */
export const OVERVIEW_SHEET_KEY = 'sheet_auto_overview';
/** Sheet key to sheet id, for one dashboard. */
export type SheetIds = Record<string, string>;

/**
 * The sheets a filter scope names: every sheet when undefined, never the generated overview
 * (OVERVIEW_SHEET_KEY, exact match). A named list is returned as given.
 */
export function resolveSheets(sheets: readonly string[] | undefined, sheetIds: SheetIds): string[] {
  return (sheets ?? Object.keys(sheetIds)).filter((s) => s !== OVERVIEW_SHEET_KEY);
}
export function sanitizeId(s: string): string {
  return s.replace(/[^0-9a-zA-Z-]/g, '-');
}
function shortSheet(sheetKey: string): string {
  return sheetKey.replace(/^sheet_/, '').replace(/_/g, '-');
}
function scopePart(key: string): string {
  return key === 'all' ? 'all' : sanitizeId(key.split(',').map(shortSheet).join('-'));
}
export function makeFilterId(column: string, key: string): string {
  return `${sanitizeId(column.replace(/_/g, '-'))}-${scopePart(key)}-filter`;
}
export function makeGroupId(column: string, key: string): string {
  return `${sanitizeId(column.replace(/_/g, '-'))}-${scopePart(key)}-group`;
}
/**
 * The id of the filter or the group of a range-end pair that is split into a group of its own: its column and its sheets, as
 * makeFilterId and makeGroupId write them, then the sanitized identifier of its dataset. The sheets tell one dataset's pairs apart, and
 * the identifier tells apart the pairs of two datasets, whose sheets can be the same or make one id.
 */
function splitId(
  column: string,
  sheets: string[] | undefined,
  datasetId: string,
  kind: 'filter' | 'group',
): string {
  return `${sanitizeId(column.replace(/_/g, '-'))}-${scopePart(scopeKey(sheets))}-${sanitizeId(datasetId)}-${kind}`;
}
export function scopeKey(sheets?: string[]): string {
  return sheets ? sheets.join(',') : 'all';
}
export function columnTitle(c: ColumnDef): string {
  return c.friendlyName || c.name;
}
export function findColumn(name: string, columns?: ColumnDef[]): ColumnDef | undefined {
  return columns?.find((c) => c.name === name);
}

/**
 * The keys of the sheets of a dashboard that a filter's group is scoped onto. `filterGroup` writes the group of a filter when this
 * list holds a sheet, a filter with a filter control among them, and writes none when it is empty: the filter reaches the dashboard
 * exactly when the list is not empty.
 * A filter that names `visuals` is scoped through `resolveSheets`, which never names the generated overview, so the overview is no
 * sheet of it. Any other filter is scoped onto the sheets it names that the dashboard has, the overview included, and onto every sheet
 * of the dashboard when it names none. The dashboard builder reads the same list through `pairReachesDashboard`.
 *
 * @param sheets the `sheets` of the filter, as given.
 * @param visuals the `visuals` of the filter, as given: an empty list names none.
 * @param sheetIds the sheets of the dashboard, the generated overview included.
 */
export function scopedSheetKeys(
  sheets: readonly string[] | undefined,
  visuals: readonly string[] | undefined,
  sheetIds: SheetIds,
): string[] {
  const named: readonly string[] | undefined = visuals?.length
    ? resolveSheets(sheets, sheetIds)
    : sheets;
  return (named ?? Object.keys(sheetIds)).filter((s) => Object.hasOwn(sheetIds, s));
}

/**
 * Cross-sheet (AllSheets) when no sheets are named; SelectedSheets for named sheets; undefined when
 * none of the named sheets is in this dashboard (the caller skips the filter). Naming sheets without
 * `sheetIds` is refused: the scope would otherwise widen to every sheet without a word.
 */
export function buildScopeConfig(
  sheets?: string[],
  sheetIds?: SheetIds,
): FilterScopeConfiguration | undefined {
  if (!sheets) {
    return { allSheets: {} };
  }
  if (!sheetIds) {
    throw new Error(
      `Filter scope: sheets ${JSON.stringify(sheets)} are named but no sheetIds were given; pass sheetIds, or leave sheets unset for every sheet`,
    );
  }
  const matching = scopedSheetKeys(sheets, undefined, sheetIds);
  if (!matching.length) {
    return undefined;
  }
  return {
    selectedSheets: {
      sheetVisualScopingConfigurations: matching.map((s) => ({
        scope: FilterVisualScope.ALL_VISUALS,
        sheetId: sheetIds[s]!,
      })),
    },
  };
}
/**
 * Whether a filter control is generated for this filter in this dashboard. A filter bound to a
 * parameter (one `parameter`, or a TimeRange filter's two range-end parameters) gets parameter
 * controls instead and so no DefaultFilterControlConfiguration.
 */
export function willGenerateControl(f: FilterSpec, sheetIds?: SheetIds): boolean {
  if (!f.control || !sheetIds || isParameterBound(f)) {
    return false;
  }
  return !f.sheets || f.sheets.some((s) => Object.hasOwn(sheetIds, s));
}

/**
 * Whether a filter's scope on a dashboard is cross-sheet: every sheet when `sheets` is unset (AllSheets), or more than one of the
 * sheets it names that the dashboard has, each counted once. The service documents a cross-sheet filter as one scoped to the
 * entire dashboard or to multiple sheets, a cross-sheet control as a control of such a filter, and a filter's
 * DefaultFilterControlConfiguration as applying only to a filter scoped to multiple sheets. So a filter with this scope writes both,
 * and a filter scoped to one sheet writes neither and gets the control of its own kind (filterControl).
 */
function isCrossSheetScope(sheets: readonly string[] | undefined, sheetIds: SheetIds): boolean {
  return sheets === undefined || new Set(scopedSheetKeys(sheets, undefined, sheetIds)).size > 1;
}

/** Whether a filter writes its DefaultFilterControlConfiguration on this dashboard: it has a filter control, and its scope holds more than one sheet. */
function writesDefaultControl(f: FilterSpec, sheetIds?: SheetIds): boolean {
  return !!sheetIds && willGenerateControl(f, sheetIds) && isCrossSheetScope(f.sheets, sheetIds);
}

/**
 * The DefaultFilterControlConfiguration of every filter kind, from one place: undefined unless the spec carries a control and
 * `includeDefaultControl` is set, which the filter writers set when the filter writes one (writesDefaultControl). Its control
 * options are also the options of the control of the filter's own kind (ownKindControl), so the two cannot differ.
 * validateFilterSpec has already refused a control the service does not accept for the kind (FILTER_CONTROLS_FOR_TYPE).
 */
function defaultControl(
  f: FilterSpec,
  title: string,
  includeDefaultControl: boolean,
): DefaultFilterControlConfiguration | undefined {
  if (!f.control || !includeDefaultControl) {
    return undefined;
  }
  const titleOptions = { visibility: Visibility.VISIBLE };
  const kind = f.filterType ?? FilterType.CATEGORY;
  switch (f.control) {
    case FilterControlType.LIST:
    case FilterControlType.DROPDOWN: {
      const multi = f.multiSelect ?? true;
      const typeProp = multi
        ? SheetControlListType.MULTI_SELECT
        : SheetControlListType.SINGLE_SELECT;
      const displayOptions = {
        selectAllOptions: { visibility: multi ? Visibility.VISIBLE : Visibility.HIDDEN },
        titleOptions,
      };
      return {
        title,
        controlOptions:
          f.control === FilterControlType.DROPDOWN
            ? { defaultDropdownOptions: { typeProp, displayOptions } }
            : { defaultListOptions: { typeProp, displayOptions } },
      };
    }
    case FilterControlType.DATE_TIME_PICKER:
      return {
        title,
        controlOptions: {
          defaultDateTimePickerOptions: {
            typeProp:
              kind === FilterType.TIME_RANGE
                ? SheetControlDateTimePickerType.DATE_RANGE
                : SheetControlDateTimePickerType.SINGLE_VALUED,
            displayOptions: { titleOptions },
          },
        },
      };
    case FilterControlType.RELATIVE_DATE_TIME:
      return {
        title,
        controlOptions: { defaultRelativeDateTimeOptions: { displayOptions: { titleOptions } } },
      };
    case FilterControlType.TEXT_FIELD:
      return {
        title,
        controlOptions: { defaultTextFieldOptions: { displayOptions: { titleOptions } } },
      };
    case FilterControlType.SLIDER: {
      // validateFilterSpec requires both bounds for a slider.
      const minimumValue = f.rangeMin!;
      const maximumValue = f.rangeMax!;
      return {
        title,
        controlOptions: {
          defaultSliderOptions: {
            typeProp:
              kind === FilterType.NUMERIC_RANGE
                ? SheetControlSliderType.RANGE
                : SheetControlSliderType.SINGLE_POINT,
            minimumValue,
            maximumValue,
            stepSize: (maximumValue - minimumValue) / 100,
            displayOptions: { titleOptions },
          },
        },
      };
    }
    default:
      throw new Error(`Unknown filter control type: ${f.control}`);
  }
}

/**
 * The title a filter's default control takes, which the control of its own kind carries too: a multi-dataset filter's title
 * (multiTitle), and otherwise the spec's title, the friendly name of its column among `columns`, or the column's name, as
 * filterGroup titles it.
 */
function controlTitle(f: FilterSpec, columns: ColumnDef[]): string {
  if (f.datasets) {
    return multiTitle(f);
  }
  const colDef = findColumn(f.column!, columns);
  return f.title ?? (colDef ? columnTitle(colDef) : f.column!);
}

/**
 * The control of a filter's own kind, which a filter scoped to one sheet gets in place of a cross-sheet control: the options of
 * its default control (defaultControl), with the control's id, its source filter and its title, since the filter carries no
 * DefaultFilterControlConfiguration for a cross-sheet control to show.
 */
function ownKindControl(
  f: FilterSpec,
  title: string,
  ids: { filterControlId: string; sourceFilterId: string },
): FilterControl {
  const options = defaultControl(f, title, true)!.controlOptions;
  const own = { ...ids, title };
  if (options.defaultDropdownOptions) {
    return { dropdown: { ...own, ...options.defaultDropdownOptions } };
  }
  if (options.defaultListOptions) {
    return { list: { ...own, ...options.defaultListOptions } };
  }
  if (options.defaultDateTimePickerOptions) {
    return { dateTimePicker: { ...own, ...options.defaultDateTimePickerOptions } };
  }
  if (options.defaultRelativeDateTimeOptions) {
    return { relativeDateTime: { ...own, ...options.defaultRelativeDateTimeOptions } };
  }
  if (options.defaultTextFieldOptions) {
    return { textField: { ...own, ...options.defaultTextFieldOptions } };
  }
  if (options.defaultSliderOptions) {
    return { slider: { ...own, ...options.defaultSliderOptions } };
  }
  throw new Error(`Unknown filter control type: ${f.control}`);
}
export function categoryFilter(
  f: FilterSpec,
  filterId: string,
  column: ColumnIdentifier,
  title: string,
  includeDefaultControl: boolean,
): Filter {
  const values = f.values ?? (f.value !== undefined ? [f.value] : undefined);
  return {
    categoryFilter: {
      filterId,
      column,
      configuration: {
        filterListConfiguration: {
          matchOperator: f.match ?? CategoryFilterMatchOperator.CONTAINS,
          selectAllOptions: values?.length
            ? undefined
            : CategoryFilterSelectAllOptions.FILTER_ALL_VALUES,
          nullOption: FilterNullOption.NON_NULLS_ONLY,
          categoryValues: values?.length ? values : undefined,
        },
      },
      defaultFilterControlConfiguration: defaultControl(f, title, includeDefaultControl),
    },
  };
}
/**
 * TimeEqualityFilter. A time filter with neither value nor parameter is refused, never dropped:
 * validateFilterSpec refuses it first, and this throws if it is reached with such a spec anyway.
 */
export function timeFilter(
  f: FilterSpec,
  filterId: string,
  column: ColumnIdentifier,
  title: string = '',
  includeDefaultControl: boolean = false,
): Filter {
  if (f.parameter === undefined && f.value === undefined) {
    throw new Error(`Time filter on '${f.column}' needs value or parameter`);
  }
  return {
    timeEqualityFilter: {
      filterId,
      column,
      timeGranularity: f.granularity ?? TimeGranularity.DAY,
      parameterName: f.parameter,
      value: f.value,
      defaultFilterControlConfiguration: defaultControl(f, title, includeDefaultControl),
    },
  };
}
/**
 * The service requires exactly one of Value and ParameterName. A numeric filter with neither is
 * refused, never filled with a default that would hide every other row.
 */
export function numericFilter(
  f: FilterSpec,
  filterId: string,
  column: ColumnIdentifier,
  title: string = '',
  includeDefaultControl: boolean = false,
): Filter {
  const base = {
    filterId,
    column,
    matchOperator: NumericEqualityMatchOperator.EQUALS,
    nullOption: FilterNullOption.NON_NULLS_ONLY,
    defaultFilterControlConfiguration: defaultControl(f, title, includeDefaultControl),
  };
  if (f.parameter) {
    return { numericEqualityFilter: { ...base, parameterName: f.parameter } };
  }
  if (f.numericValue === undefined) {
    throw new Error(`Numeric filter on '${f.column}' needs numericValue or parameter`);
  }
  return { numericEqualityFilter: { ...base, value: f.numericValue } };
}
export function numericRangeFilter(
  f: FilterSpec,
  filterId: string,
  column: ColumnIdentifier,
  title: string = '',
  includeDefaultControl: boolean = false,
): Filter {
  const range: NumericRangeFilter = {
    filterId,
    column,
    nullOption: f.nullOption ?? FilterNullOption.NON_NULLS_ONLY,
    defaultFilterControlConfiguration: defaultControl(f, title, includeDefaultControl),
    ...(f.rangeMin !== undefined
      ? { rangeMinimum: { staticValue: f.rangeMin }, includeMinimum: true }
      : {}),
    ...(f.rangeMax !== undefined
      ? { rangeMaximum: { staticValue: f.rangeMax }, includeMaximum: true }
      : {}),
  };
  return { numericRangeFilter: range };
}
/**
 * RelativeDatesFilter. A window with no relativeValue is refused, never filled with a length that
 * would hide every older row: validateFilterSpec refuses it first, and this throws if it is reached
 * with such a spec anyway.
 */
export function relativeDateFilter(
  f: FilterSpec,
  filterId: string,
  column: ColumnIdentifier,
  title: string = '',
  includeDefaultControl: boolean = false,
): Filter {
  if (f.relativeValue === undefined) {
    throw new Error(`Relative date filter on '${f.column}' needs relativeValue`);
  }
  return {
    relativeDatesFilter: {
      filterId,
      column,
      anchorDateConfiguration: { anchorOption: AnchorOption.NOW },
      timeGranularity: f.granularity ?? TimeGranularity.DAY,
      relativeDateType: f.relativeType ?? RelativeDateType.LAST,
      relativeDateValue: f.relativeValue,
      nullOption: FilterNullOption.NON_NULLS_ONLY,
      defaultFilterControlConfiguration: defaultControl(f, title, includeDefaultControl),
    },
  };
}
/**
 * TimeRangeFilter. A spec that binds its two ends to parameters (rangeMinParameter and
 * rangeMaxParameter) writes RangeMinimumValue and RangeMaximumValue as reads of those parameters and
 * includes both ends, the way a NumericRange filter includes the ends it writes. Any other TimeRange
 * filter writes neither bound, and its range is the one the viewer sets in its control.
 */
export function timeRangeFilter(
  f: FilterSpec,
  filterId: string,
  column: ColumnIdentifier,
  title: string = '',
  includeDefaultControl: boolean = false,
): Filter {
  const pair = timeRangeParameterPair(f);
  return {
    timeRangeFilter: {
      filterId,
      column,
      nullOption: FilterNullOption.NON_NULLS_ONLY,
      timeGranularity: f.granularity ?? TimeGranularity.DAY,
      defaultFilterControlConfiguration: defaultControl(f, title, includeDefaultControl),
      ...(pair
        ? {
            rangeMinimumValue: { parameter: pair.min },
            rangeMaximumValue: { parameter: pair.max },
            includeMinimum: true,
            includeMaximum: true,
          }
        : {}),
    },
  };
}
export function buildFilter(
  f: FilterSpec,
  filterId: string,
  column: ColumnIdentifier,
  title: string,
  includeDefaultControl: boolean,
): Filter {
  switch (f.filterType ?? FilterType.CATEGORY) {
    case FilterType.CATEGORY:
      return categoryFilter(f, filterId, column, title, includeDefaultControl);
    case FilterType.TIME:
      return timeFilter(f, filterId, column, title, includeDefaultControl);
    case FilterType.NUMERIC:
      return numericFilter(f, filterId, column, title, includeDefaultControl);
    case FilterType.NUMERIC_RANGE:
      return numericRangeFilter(f, filterId, column, title, includeDefaultControl);
    case FilterType.RELATIVE_DATE:
      return relativeDateFilter(f, filterId, column, title, includeDefaultControl);
    case FilterType.TIME_RANGE:
      return timeRangeFilter(f, filterId, column, title, includeDefaultControl);
    default:
      throw new Error(`Unknown filter type: ${f.filterType}`);
  }
}

/**
 * One FilterGroup for a single-column filter, or undefined when it does not apply to this
 * dashboard. It validates the spec first, so a spec built by hand is refused the way
 * DatasetDefinition refuses it, and it refuses a range-end pair that applies here when the column of that name among the dataset's
 * own `columns` declares a type other than DATETIME, since the two ends of a pair are DATETIME parameters (pairOwnColumnText). It reads
 * those `columns` alone, so a name that they do not hold, which can be a joined column, a calculated field or a dashboard field, is not
 * refused here: filtersFromDatasets checks a pair against every field of that name that a dataset holds (pairFieldTypes).
 */
export function filterGroup(
  f: FilterSpec,
  datasetId: string,
  sheetIds?: SheetIds,
  columns?: ColumnDef[],
  scoped = false,
): FilterGroup | undefined {
  const g = groupOf(f, datasetId, sheetIds, columns, scoped);
  if (g && timeRangeParameterPair(f)) {
    const declared = findColumn(f.column!, columns)?.columnType;
    if (declared !== undefined && declared !== ColumnType.DATETIME) {
      throw new Error(pairOwnColumnText(f.column!, datasetId, declared));
    }
  }
  return g;
}
/**
 * The refusal of filterGroup for a range-end pair whose column among the dataset's own `columns` declares `type`, a type other than
 * DATETIME, and the changes that build: the type DATETIME on that column, or a DATETIME column of the dataset for the pair.
 */
function pairOwnColumnText(column: string, datasetId: string, type: string): string {
  return `Filter on '${column}' of dataset '${datasetId}': its column '${column}' declares ${type}, and a pair needs a DATETIME field. Give the column the type DATETIME, or give the pair a DATETIME column of the dataset.`;
}
/**
 * filterGroup without its check of a range-end pair's column. planSharedPlainWithSplits probes the declarations with it, since it checks
 * a pair against every field of that name that each declaring dataset holds, and its refusals name every declarer.
 */
function groupOf(
  f: FilterSpec,
  datasetId: string,
  sheetIds?: SheetIds,
  columns?: ColumnDef[],
  scoped = false,
): FilterGroup | undefined {
  validateFilterSpec(f);
  if (f.sourceDataDate) {
    throw new Error(
      `filter on '${f.column}': sourceDataDate filters are not supported by this library's filter builder`,
    );
  }
  if (!f.column) {
    throw new Error(
      'FilterBuilder.filterGroup needs a single-column filter (use multiDatasetFilterGroups or orGroupFilter for the others)',
    );
  }
  // The ids derive from the column alone, and when `scoped` from the sheets and the dataset's identifier too (splitId): pairs that bind
  // one column and differ only in the sheets they name are a group each on one dashboard, the sheets tell one dataset's pairs apart,
  // and the identifier tells apart the pairs of two datasets, whose sheets can be the same or make one id.
  const filterId = scoped
    ? splitId(f.column, f.sheets, datasetId, 'filter')
    : makeFilterId(f.column, 'all');
  const groupId = scoped
    ? splitId(f.column, f.sheets, datasetId, 'group')
    : makeGroupId(f.column, 'all');
  const column: ColumnIdentifier = { dataSetIdentifier: datasetId, columnName: f.column };
  const colDef = findColumn(f.column, columns);
  const title = f.title ?? (colDef ? columnTitle(colDef) : f.column);
  const filter = buildFilter(f, filterId, column, title, writesDefaultControl(f, sheetIds));
  let scope: FilterScopeConfiguration | undefined;
  if (f.visuals?.length && !sheetIds) {
    throw new Error(
      `Filter on '${f.column}': visuals ${JSON.stringify(f.visuals)} are named but no sheetIds were given; pass sheetIds, or leave visuals unset (the filter would otherwise apply to every visual on every sheet)`,
    );
  }
  if (f.visuals?.length && sheetIds) {
    const matching = scopedSheetKeys(f.sheets, f.visuals, sheetIds);
    if (!matching.length) {
      return undefined;
    }
    scope = {
      selectedSheets: {
        sheetVisualScopingConfigurations: matching.map((s) => ({
          scope: FilterVisualScope.SELECTED_VISUALS,
          sheetId: sheetIds[s]!,
          visualIds: [...f.visuals!],
        })),
      },
    };
  } else {
    // A filter with a filter control is scoped by its sheets as any other filter is. Its control follows the number of sheets in
    // that scope (filterControl), and the filter writes its DefaultFilterControlConfiguration only when the scope holds more than one.
    scope = buildScopeConfig(f.sheets, sheetIds);
    if (!scope) {
      return undefined;
    }
  }
  return {
    filterGroupId: groupId,
    filters: [filter],
    scopeConfiguration: scope,
    crossDataset: CrossDatasetTypes.SINGLE_DATASET,
    status: WidgetStatus.ENABLED,
  };
}

/** What the filter layer reads from a dataset. A dataset spec satisfies it. */
export interface DatasetView {
  readonly name: string;
  readonly identifier: string;
  readonly columns: ColumnDef[];
  /** A joined column is an output name too: the shadow and reach checks read it. */
  readonly joinedColumns: ColumnDef[];
  readonly filters: FilterSpec[];
  readonly calculatedFields: CalculatedFieldDef[];
  readonly datasetCalculatedFields: CalculatedFieldDef[];
  readonly parameters: ParameterSpec[];
}
export type DatasetsView = Record<string, DatasetView>;
export interface FilterOutput {
  readonly filterGroups: FilterGroup[];
  readonly sheetControls: Record<string, FilterControl[]>;
  readonly sheetParameterControls: Record<string, ParameterControlStruct[]>;
}
/** An OR group's calculated field with the dataset it belongs to. */
export interface OrGroupField {
  readonly dataset: string;
  readonly identifier: string;
  readonly field: CalculatedFieldDef;
}

export function unifiedFilterColumn(title: string): string {
  return `_filter_${title.toLowerCase().replace(/ /g, '_')}`;
}
/**
 * The `_filter_*` key over a post-rename column; with a label, an empty value becomes the label so the
 * record survives NON_NULLS_ONLY. The dataset column and the dashboard field both use this, so the two
 * copies cannot diverge. Both branches render the column through Field, so an empty name is refused at the
 * one place field names are checked, and a closing brace is written escaped, never interpolated (that escape is this library's
 * choice, not confirmed against the service; see Field). A spec never brings a brace here, since validateFilterSpec still
 * refuses one in a mapped column and in a null label, on purpose; the escape is for a caller that passes a name directly.
 */
export function filterKeyExpression(column: string, nullLabel?: string): string {
  if (nullLabel === undefined) {
    return new Field(column).render();
  }
  return Fn.ifelse(
    [{ condition: Fn.isNull(new Field(column)), value: Lit.strValue(nullLabel) }],
    new Field(column),
  ).render();
}
/**
 * The title of a multi-dataset filter, which names its unified column: the given title, else the column
 * of the first dataset in key order. Every reader (group, filter, control, per-dataset field) calls this
 * one function, so they cannot name different columns. validateFilterSpec requires a title when more than
 * one dataset is mapped, so the fallback only ever reads a single mapping.
 */
function multiTitle(f: FilterSpec): string {
  return f.title ?? f.datasets![sortedNames(f.datasets!)[0]];
}
function sortedNames(o: object): string[] {
  return Object.keys(o).sort();
}
/** A key-sorted JSON form with undefined members dropped, so equal declarations compare equal. */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return Object.fromEntries(
        Object.entries(val)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return val;
  });
}
/**
 * The advice for range-end pairs that bind one column and cannot share a group as they stand. A pair takes no datasets={...}
 * (DatasetDefinition refuses it), so the multi-dataset filter that the plain-filter texts advise is no way out for one, and renaming
 * the parameters of one dataset's pair is none either: pairs are split into groups of their own only when their declarations differ in
 * `sheets` alone, and any other difference is refused. The two ways that build are one `sheets` list on every pair on the column, which
 * makes their declarations identical and folds them into one group over all their datasets, and a `sheets` list of its own on each
 * dataset's pair, which gives each a group id of its own. Pairs that differ in more than `sheets` fold only when they are identical, and
 * a sheets list of its own on each is no way out for them: two that both write on a dashboard are then declarations that differ and are
 * refused. The advice for them is the first way alone, naming every member that differs, `sheets` among them. The second way builds only
 * where pairs are split into groups of their own, which is the family builder's call: the public planSharedPlainFilters returns a plan,
 * cannot carry the split, and refuses pairs that differ in their sheets, so the advice it gives is the first way alone. Both ways build
 * only where every dataset that declares a pair on the column holds a field of that name that a pair can bound (pairsAlikeTypedAdvice).
 */
function pairsAlikeAdvice(column: string, members: string[], ownSheets = false): string {
  return `Give every pair on '${column}' the same ${listNames(members)}, so that they fold into one group over all of them${ownSheets ? ", or give each dataset's pair its own sheets" : ''}.`;
}
/**
 * The type of the column of its own that each named dataset holds under a name, keyed by dataset name in the order given: the check of
 * plain filters that several datasets declare, which fold only where their columns are of one type. findColumn reads `columns` alone, by
 * name, so a dataset that holds the name in another way (a joined column, a calculated field, a dashboard field or a column's friendly
 * name) reads null, as a dataset that does not hold it does. Range-end pairs are checked against the fields they name (pairFieldTypes).
 */
function ownColumnTypes(
  column: string,
  datasets: Record<string, DatasetView>,
  names: string[],
): Record<string, string | null> {
  const types: Record<string, string | null> = {};
  for (const n of names) {
    types[n] = findColumn(column, datasets[n].columns)?.columnType ?? null;
  }
  return types;
}
/**
 * Column types as the refusal of plain filters shows them: the types as JSON, null for a dataset that holds no column of the name of its
 * own, and after them the datasets that hold none, by name.
 */
function shownColumnTypes(column: string, types: Record<string, string | null>): string {
  const missing = Object.keys(types).filter((n) => types[n] === null);
  const one = missing.length === 1;
  const where =
    missing.length === 0
      ? ''
      : `, where ${listNames(missing.map((n) => `'${n}'`))} ${one ? 'holds' : 'hold'} no column named '${column}' of ${one ? 'its' : 'their'} own`;
  return `${JSON.stringify(types)}${where}`;
}
/**
 * The declared type of the field of a name that each named dataset holds, keyed by dataset name in the order given: the type of its
 * column or joined column of that name, else the columnType of its calculated field, dataset calculated field or dashboard field of that
 * name, which is undefined when the field declares none, and null when the dataset holds no field of that name. A dashboard field counts
 * for the dataset that its datasetSource names, by name or by identifier, as datasetFieldNames reads it. A filter names its column by the
 * name of a field (filterGroup), never by a friendly name, so a dataset whose column has the name only as its friendly name reads null.
 */
function pairFieldTypes(
  column: string,
  datasets: Record<string, DatasetView>,
  names: string[],
  dashboardCalc: CalculatedFieldDef[],
): Record<string, string | null | undefined> {
  const types: Record<string, string | null | undefined> = {};
  for (const n of names) {
    const ds = datasets[n];
    const held = findColumn(column, ds.columns) ?? findColumn(column, ds.joinedColumns);
    if (held) {
      types[n] = held.columnType;
      continue;
    }
    const field = [
      ...ds.calculatedFields,
      ...ds.datasetCalculatedFields,
      ...dashboardCalc.filter(
        (cf) => cf.datasetSource === ds.name || cf.datasetSource === ds.identifier,
      ),
    ].find((cf) => cf.name === column);
    types[n] = field ? field.columnType : null;
  }
  return types;
}
/**
 * Whether the field of every dataset in `types` is one that the range of a range-end pair can bound. The two ends of a pair are DATETIME
 * parameters, so the field has to be DATETIME. A calculated or dashboard field that declares no type is not refused, since its type is
 * not known here, and a dataset that holds no field of that name is.
 */
function pairFieldsPass(types: Record<string, string | null | undefined>): boolean {
  return Object.values(types).every((t) => t === undefined || t === ColumnType.DATETIME);
}
/**
 * Field types as the refusals of range-end pairs show them: the types as JSON, null for a dataset that holds no field of the name, and
 * after them, by name, the datasets that hold none and the datasets whose field of the name declares no type, which JSON leaves out.
 */
function shownFieldTypes(column: string, types: Record<string, string | null | undefined>): string {
  const quoted = (names: string[]): string => listNames(names.map((n) => `'${n}'`));
  const missing = Object.keys(types).filter((n) => types[n] === null);
  const untyped = Object.keys(types).filter((n) => types[n] === undefined);
  const notes: string[] = [];
  if (missing.length > 0) {
    notes.push(
      `${quoted(missing)} ${missing.length === 1 ? 'holds' : 'hold'} no field named '${column}'`,
    );
  }
  if (untyped.length > 0) {
    notes.push(
      `${quoted(untyped)} ${untyped.length === 1 ? 'holds' : 'hold'} '${column}' as a field that declares no type`,
    );
  }
  return `${JSON.stringify(types)}${notes.length === 0 ? '' : `, where ${notes.join(' and ')}`}`;
}
/** The sentence of a refusal of range-end pairs that shows the field types of their datasets, and the type that a pair needs. */
function pairTypesText(column: string, types: Record<string, string | null | undefined>): string {
  return `The field types are ${shownFieldTypes(column, types)}, and a pair needs a DATETIME field.`;
}
/**
 * The change that lets range-end pairs on one column pass the check of their fields (pairFieldsPass): a DATETIME field of that name, a
 * column, a joined column or a calculated field, on every dataset that declares a pair on it.
 */
function pairFieldChange(column: string): string {
  return `every dataset that declares a pair on '${column}' a DATETIME field named '${column}'`;
}
/**
 * The advice of pairsAlikeAdvice for pairs that fold once they are made alike, where `types` holds the field type (pairFieldTypes) of
 * every dataset whose pair is in the group then. When one of those fields does not pass the check of pairFieldsPass, the folded pairs
 * would meet it, so the text shows the types and puts the change of pairFieldChange first, and it names that first way alone.
 */
function pairsAlikeTypedAdvice(
  column: string,
  members: string[],
  ownSheets: boolean,
  types: Record<string, string | null | undefined>,
): string {
  return pairFieldsPass(types)
    ? pairsAlikeAdvice(column, members, ownSheets)
    : `${pairTypesText(column, types)} Give ${pairFieldChange(column)}, and give every pair on '${column}' the same ${listNames(members)}, so that they fold into one group over all of them.`;
}
/**
 * The advice for range-end pairs on one column whose declaring datasets do not all hold a field of that name that a pair can bound. A
 * pair takes no datasets={...} (DatasetDefinition refuses it), so the multi-dataset filter that the plain-filter text advises is no way
 * out for one. The way that builds is the change of pairFieldChange, which lets the pairs fold into one group. A `sheets` list of its own
 * on each dataset's pair is no way out: pairs that are split by their sheets meet the same check of their fields.
 */
function pairsTypesAdvice(column: string): string {
  return `Give ${pairFieldChange(column)}, so that the pairs fold into one group over all of them.`;
}
/** A split pair as the refusals of an id that a split pair makes name it. */
interface SplitPairOrigin {
  readonly dataset: string;
  readonly identifier: string;
  readonly sheets: string[] | undefined;
}
/** A group that filtersFromDatasets has emitted: where it came from, and whether it is a range-end pair split into a group of its own. */
interface EmittedGroup {
  readonly group: FilterGroup;
  readonly origin: string;
  readonly spec?: FilterSpec;
  readonly splitPair: boolean;
}
/** A split pair as the refusals of an id that it makes name it: its dataset, the identifier of that dataset and its sheets. */
function splitPairNamed(p: SplitPairOrigin): string {
  return `'${p.dataset}' (identifier '${p.identifier}') on ${p.sheets ? JSON.stringify(p.sheets) : 'every sheet'}`;
}
/** How splitId writes the id of a pair that keeps a group of its own, as the refusals of an id that a split pair makes word it. */
const SPLIT_ID_RULE =
  "a pair that keeps a group of its own has an id that joins its column, its sheets and its dataset's identifier with '-', after a leading 'sheet_' is dropped from each sheet key and every character but a letter, a digit and '-' is turned into '-'.";
/**
 * The advice for the split pairs of two datasets whose group ids are one. splitId joins a split pair's column, its sheets and the
 * identifier of its dataset with '-', after a leading 'sheet_' is dropped from each sheet key and every character but a letter, a digit
 * and '-' is turned into '-', so the sheets and the identifier can each hold a '-' and run together: identifier 'ops_orders' on ['sales']
 * and identifier 'orders' on ['sales_ops'] make one id, as do two identifiers that sanitize to one ('orders.v1' and 'orders_v1') on the
 * same sheets. The text names both identifiers and both sheet lists, and another identifier on one of the datasets, or another sheet key
 * on one of the pairs, gives the two pairs ids that differ.
 */
function pairIdsAdvice(column: string, first: SplitPairOrigin, second: SplitPairOrigin): string {
  return `The pairs on '${column}' of ${splitPairNamed(first)} and of ${splitPairNamed(second)} make one id: ${SPLIT_ID_RULE} Give one of the datasets another identifier, or one of the pairs another sheet key.`;
}
/**
 * The advice for a split pair whose group id is the id of a group of another shape: a plain filter, a pair that is not split, a fold of
 * pairs, an OR group or a multi-dataset filter, none of whose ids holds an identifier. A pair on order_date over ['sales'] of a dataset
 * of identifier 'all' and a plain filter on order_date_sales are both order-date-sales-all-group. The text names both groups, the split
 * pair by its column, its dataset, the identifier of that dataset and its sheets, and the other group as otherGroupNamed words it, and
 * another identifier on the split pair's dataset, or another sheet key on the pair, gives it an id that differs from the other group's.
 */
function pairIdTakenAdvice(column: string, pair: SplitPairOrigin, other: string): string {
  return `The pair on '${column}' of ${splitPairNamed(pair)} keeps a group of its own, and its id is the id of ${other}: ${SPLIT_ID_RULE} Give the dataset another identifier, or the pair another sheet key.`;
}
/**
 * The group whose id a split pair's id is, as pairIdTakenAdvice names it: by the column of its filter and the dataset it came from (the
 * first declarer, for a fold of pairs), or by its origin alone for a group of no single column (an OR group, or a multi-dataset filter,
 * whose origin names the dataset that declares it).
 */
function otherGroupNamed(origin: string, spec: FilterSpec | undefined): string {
  return spec?.column !== undefined
    ? `the filter on '${spec.column}' of '${origin}'`
    : `the group of ${origin}`;
}
/**
 * Whether the range-end pairs that one column's declarations make keep a group each on this dashboard: the split predicate of
 * planSharedPlainWithSplits, for a caller that splits pairs. They do when they are all pairs and their declarations differ in their
 * sheets alone: the pairs of two or more datasets always, and the pairs of one dataset when their groups differ here, since pairs of one
 * dataset whose groups are one on this dashboard are one group, under the id they have. Each split pair filters the field of that name
 * of its own dataset, so split pairs meet the check of the pairs that fold, and they are refused here when the field of one of their
 * datasets does not pass it (pairFieldsPass). `lead` is the first sentence of that refusal, which names the group and its declarers.
 */
function pairsSplit(
  lead: string,
  column: string,
  decls: Array<[string, FilterSpec]>,
  declarers: string[],
  differing: string[],
  datasets: Record<string, DatasetView>,
  sheetIds: SheetIds,
  dashboardCalc: CalculatedFieldDef[],
): boolean {
  if (
    differing.length > 0 &&
    differing.every((k) => k === 'sheets') &&
    decls.every(([, d]) => timeRangeParameterPair(d)) &&
    (declarers.length > 1 ||
      new Set(
        decls.map(([n, d]) =>
          canon(groupOf(d, datasets[n].identifier, sheetIds, datasets[n].columns)),
        ),
      ).size > 1)
  ) {
    const types = pairFieldTypes(column, datasets, declarers, dashboardCalc);
    if (!pairFieldsPass(types)) {
      throw new Error(
        `${lead} The declarations differ in ${JSON.stringify(differing)}, so each pair keeps a group of its own. ${pairTypesText(column, types)} Give ${pairFieldChange(column)}.`,
      );
    }
    return true;
  }
  return false;
}
/**
 * The advice for range-end pairs on one column that are all alike, beside datasets that have a field of that name and declare no pair on
 * it for the dashboard. The group of the pairs would also filter those datasets, and a pair takes no datasets={...}, so the multi-dataset
 * filter that the plain-filter text advises is no way out for one, and the text names only the ways that build. The same pair on a dataset
 * builds only where its field of that name passes the check of the pairs (pairFieldsPass). A dataset reached by a field of another type,
 * or by a name that is no field's name (a column's friendly name, or a field that the filters generate), does not pass it, and what builds
 * there is a rename of the field, which takes the dataset out of the group's reach. So the advice is the same pair on the datasets of the
 * first kind, a rename on the others, and both where the datasets are of both kinds. When the field of a declaring dataset does not pass
 * the check, the pairs meet it too, so the text shows the declarers' field types (pairTypesText) and the advice starts with the change of
 * pairFieldChange. The second way builds only where pairs are split into groups of their own, as for pairsAlikeAdvice, and only where the
 * field of every declaring dataset passes the check: a `sheets` list of its own on each declaring dataset's pair, which gives each a group
 * id of its own and leaves the other datasets unreached. The public planSharedPlainFilters does not split, so the advice it gives is the
 * first way alone.
 */
function pairsBesideDatasetsAdvice(
  column: string,
  datasets: Record<string, DatasetView>,
  declarers: string[],
  reached: string[],
  ownSheets: boolean,
  dashboardCalc: CalculatedFieldDef[],
): string {
  const types = pairFieldTypes(column, datasets, declarers, dashboardCalc);
  const typed = pairFieldsPass(types);
  const reachedTypes = pairFieldTypes(column, datasets, reached, dashboardCalc);
  const takesPair = (n: string): boolean => pairFieldsPass({ [n]: reachedTypes[n] });
  const pairOn = reached.filter(takesPair);
  const renameOn = reached.filter((n) => !takesPair(n));
  const quoted = (names: string[]): string => listNames(names.map((n) => `'${n}'`));
  const steps: string[] = typed ? [] : [`give ${pairFieldChange(column)}`];
  if (renameOn.length === 0) {
    steps.push(
      `give every dataset that has a field named '${column}' the same pair on it, so that they fold into one group over all of them`,
    );
  } else {
    if (pairOn.length > 0) {
      steps.push(
        `give ${quoted(pairOn)} the same pair on it, so that they fold into one group over all of them`,
      );
    }
    steps.push(
      `rename the field named '${column}' on ${quoted(renameOn)}, so that no field there is named '${column}'`,
    );
  }
  const advice =
    steps.length === 1
      ? steps[0]
      : `${steps.slice(0, -1).join(', ')}, and ${steps[steps.length - 1]}`;
  const second = ownSheets && typed ? ", or give each dataset's pair its own sheets" : '';
  const shown = typed ? '' : `${pairTypesText(column, types)} `;
  return `${shown}${advice.charAt(0).toUpperCase()}${advice.slice(1)}${second}.`;
}
/** The members in which two filter specs differ, sorted, compared by their key-sorted JSON forms. */
function differingMembers(a: FilterSpec, b: FilterSpec): string[] {
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])]
    .filter((k) => canon(x[k]) !== canon(y[k]))
    .sort();
}
/** A left-nested chain of OR over expression nodes; the renderer parenthesizes each OR, so the text is unambiguous. */
function anyOf(conds: Expr[]): Expr {
  return conds.reduce((merged, e) => new BinaryOp(BinaryOperator.OR, merged, e));
}

/** The parameter types a filter of each type may be bound to; a type not listed writes no parameter name (a Category filter emits a static list, so its parameter only drives a control) and is not checked. */
export const PARAMETER_TYPES_FOR_FILTER: Partial<Record<FilterType, ParameterType[]>> = {
  [FilterType.TIME]: [ParameterType.DATETIME],
  [FilterType.TIME_RANGE]: [ParameterType.DATETIME],
  [FilterType.NUMERIC]: [ParameterType.INTEGER, ParameterType.DECIMAL],
};

/**
 * A filter bound to a declared parameter must agree with the parameter's declared type: a Time filter
 * reads a DateTime, a Numeric one an Integer or Decimal, and a TimeRange filter reads a DateTime at each of its two
 * ends. Only these three write the parameter name. A parameter nobody declares is left to the family builder, which
 * declares it from the filter. The family builder calls it for a pair end that a source declares before it settles that end's default,
 * so a declaration of the wrong type is refused for its type and not first for a default it could never hold. The family builder calls it
 * too, for a filter that does not reach a dashboard, with the declarations there that a calculated field of one of the filter's own
 * datasets reads: another dataset's, the dashboard's own, and, one at a time, those that the family builder makes for filters and pairs
 * that reach the dashboard.
 */
export function requireParameterType(f: FilterSpec, declared: Map<string, ParameterType>): void {
  const kind = f.filterType ?? FilterType.CATEGORY;
  const allowed = Object.hasOwn(PARAMETER_TYPES_FOR_FILTER, kind)
    ? PARAMETER_TYPES_FOR_FILTER[kind]
    : undefined;
  const pair = timeRangeParameterPair(f);
  if (pair && allowed) {
    for (const [member, name] of [
      ['rangeMinParameter', pair.min],
      ['rangeMaxParameter', pair.max],
    ] as const) {
      const declaredType = declared.get(name);
      if (declaredType !== undefined && !allowed.includes(declaredType)) {
        throw new Error(
          `${kind} filter on '${filterLocator(f)}' binds ${member} to parameter '${name}', declared ${declaredType}; it needs ${allowed.join(' or ')}`,
        );
      }
    }
  }
  if (!f.parameter) {
    return;
  }
  const type = declared.get(f.parameter);
  if (type === undefined || !allowed || allowed.includes(type)) {
    return;
  }
  throw new Error(
    `${kind} filter on '${filterLocator(f)}' is bound to parameter '${f.parameter}', declared ${type}; it needs ${allowed.join(' or ')}`,
  );
}

/**
 * One ALL_DATASETS group on the unified `_filter_<title>` column, anchored on the first mapped dataset
 * present in this dashboard. An OR group is refused first: it is declared with filterColumn, is
 * single-dataset and reads no map, and multiDatasetFilterTransforms creates no unified column for it, so a
 * group written on that column would filter a column nothing creates. The dashboard build writes an OR
 * group as its own sheet-level group before it reads `datasets`, so it never calls this function with one.
 * The class static of the same name delegates to this function.
 */
export function multiDatasetFilterGroups(
  f: FilterSpec,
  datasets: DatasetsView,
  sheetIds: SheetIds,
): FilterGroup[] {
  if (f.orGroup) {
    throw new Error(
      `OR group '${f.orGroup}' cannot be written as a multi-dataset group: an OR group is declared with filterColumn and is single-dataset, and it reads no 'datasets' map; FilterBuilder.orGroupFilter writes its group`,
    );
  }
  if (!f.datasets || !Object.keys(f.datasets).length) {
    throw new Error("Multi-dataset filter requires 'datasets'");
  }
  validateFilterSpec(f);
  const title = multiTitle(f);
  // The group spans datasets and carries no visual scope, so named visuals would widen to every visual without a word.
  if (f.visuals?.length) {
    throw new Error(
      `Multi-dataset filter '${title}': visuals ${JSON.stringify(f.visuals)} are named, but a multi-dataset filter cannot be scoped to visuals; remove visuals`,
    );
  }
  // Named sheets scope the group, a filter with a filter control among them, as for a single-dataset filter.
  const scope = buildScopeConfig(f.sheets, sheetIds);
  if (!scope) {
    return [];
  }
  const unified = unifiedFilterColumn(title);
  const first = sortedNames(f.datasets).find((n) => Object.hasOwn(datasets, n));
  if (!first) {
    throw new Error(
      `Multi-dataset filter '${title}': none of ${JSON.stringify(sortedNames(f.datasets))} is in this dashboard, so the group would point at nothing`,
    );
  }
  const filter = buildFilter(
    f,
    makeFilterId(unified, 'all'),
    { dataSetIdentifier: datasets[first].identifier, columnName: unified },
    title,
    writesDefaultControl(f, sheetIds),
  );
  return [
    {
      filterGroupId: makeGroupId(unified, 'all'),
      filters: [filter],
      scopeConfiguration: scope,
      crossDataset: CrossDatasetTypes.ALL_DATASETS,
      status: WidgetStatus.ENABLED,
    },
  ];
}

/**
 * The filter layer's public surface: ONE class of statics. Its statics delegate to the file's
 * functions, so `FilterBuilder.filterGroup(...)` and `filterGroup(...)` are one function (inside a
 * class body the bare name resolves to the module function, never to the static). Every public
 * parameter and return type is a struct, a class, a primitive, an array of those or a
 * string-keyed map, so the file's `SheetIds` alias is spelled out here; the class's own helpers are
 * private statics, which jsii never sees.
 */
export class FilterBuilder {
  public static filterGroup(
    f: FilterSpec,
    datasetId: string,
    sheetIds?: Record<string, string>,
    columns?: ColumnDef[],
  ): FilterGroup | undefined {
    return filterGroup(f, datasetId, sheetIds, columns);
  }

  public static multiDatasetFilterGroups(
    f: FilterSpec,
    datasets: Record<string, DatasetView>,
    sheetIds: Record<string, string>,
  ): FilterGroup[] {
    return multiDatasetFilterGroups(f, datasets, sheetIds);
  }

  /**
   * Per dataset, the calculated fields that create the unified filter columns. They run before dataset calculated fields, so they
   * may read columns only. Each multi-dataset spec is checked by validateFilterSpec first, as multiDatasetFilterGroups and
   * filtersFromDatasets check it, so a mapped column that holds a brace, or a spec over two or more datasets with no title, is
   * refused here too. An OR group is no multi-dataset filter: it is written as its sheet-level filter and reads no map, so a map
   * beside one adds no field here, and an empty or untitled one is no spec to name a unified column for (validateFilterSpec
   * accepts it, and naming one threw a TypeError). Both of this method's callers, the filter layer and CalcFields.fromDatasets,
   * skip it alike.
   */
  public static multiDatasetFilterTransforms(
    datasets: Record<string, DatasetView>,
  ): Record<string, CalculatedFieldDef[]> {
    // A Map, then fromEntries: a dataset named like an inherited member (`constructor`) is a key, not a lookup of the prototype.
    const out = new Map<string, CalculatedFieldDef[]>();
    for (const dsName of sortedNames(datasets)) {
      for (const f of datasets[dsName].filters) {
        if (!f.datasets || f.orGroup) {
          continue;
        }
        validateFilterSpec(f);
        const title = multiTitle(f);
        const unified = unifiedFilterColumn(title);
        for (const target of sortedNames(f.datasets)) {
          if (!Object.hasOwn(datasets, target)) {
            continue;
          }
          let list = out.get(target);
          if (!list) {
            list = [];
            out.set(target, list);
          }
          const nullLabel =
            f.nullLabels && Object.hasOwn(f.nullLabels, target) ? f.nullLabels[target] : undefined;
          const expr = filterKeyExpression(f.datasets[target], nullLabel);
          const existing = list.find((t) => t.name === unified);
          if (existing && existing.expression !== expr) {
            throw new Error(
              `Multi-dataset filter '${title}': dataset '${target}' gets two different expressions for ${unified}: ${existing.expression} and ${expr}`,
            );
          }
          if (!existing) {
            list.push({ name: unified, friendlyName: unified, expression: expr });
          }
        }
      }
    }
    return Object.fromEntries(out);
  }

  /**
   * The FilterControl of a filter on one sheet; undefined for a parameter-bound filter, for a sheet out of scope, and for the
   * generated overview. A filter whose scope on the dashboard holds more than one sheet, or every sheet, gets a cross-sheet control,
   * which shows the filter's default control. A filter scoped to one sheet gets the control of its own kind, titled as its default
   * control would be: by its title, which a filter with a control must have (validateFilterSpec), and for a spec built by hand without
   * one by the friendly name of its column among `_columns`.
   */
  public static filterControl(
    f: FilterSpec,
    _datasetId: string,
    sheetKey: string,
    sheetIds: Record<string, string>,
    _columns: ColumnDef[],
  ): FilterControl | undefined {
    if (!f.control || isParameterBound(f)) {
      return undefined;
    }
    const columnName = f.datasets ? unifiedFilterColumn(multiTitle(f)) : f.column!;
    if (!resolveSheets(f.sheets, sheetIds).includes(sheetKey)) {
      return undefined;
    }
    const ids = {
      filterControlId: `${sanitizeId(columnName.replace(/_/g, '-'))}-${shortSheet(sheetKey)}-control`,
      sourceFilterId: makeFilterId(columnName, 'all'),
    };
    if (isCrossSheetScope(f.sheets, sheetIds)) {
      // A cross-sheet control carries no title of its own: the service shows the source filter's default control title.
      return { crossSheet: ids };
    }
    return ownKindControl(f, controlTitle(f, _columns), ids);
  }

  /** A ParameterControl (the generated struct) for a parameter-bound filter on one sheet. */
  public static parameterControl(
    f: FilterSpec,
    sheetKey: string,
    columns?: ColumnDef[],
  ): ParameterControlStruct | undefined {
    // A parameter control needs both: a parameter with no control type has nothing to draw, a control with no parameter nothing to drive.
    if (!f.parameter || !f.control) {
      return undefined;
    }
    let title = f.title;
    if (!title && columns && f.column) {
      const c = findColumn(f.column, columns);
      if (c) {
        title = columnTitle(c);
      }
    }
    title = title ?? f.parameter;
    const controlId = `${f.parameter.toLowerCase().replace(/_/g, '-')}-${shortSheet(sheetKey)}-param-control`;
    switch (f.control) {
      case FilterControlType.DATE_TIME_PICKER:
        return {
          dateTimePicker: {
            parameterControlId: controlId,
            sourceParameterName: f.parameter,
            title,
            displayOptions: { dateTimeFormat: DEFAULT_DATE_PICKER_FORMAT },
          },
        };
      case FilterControlType.DROPDOWN:
        return {
          dropdown: {
            parameterControlId: controlId,
            sourceParameterName: f.parameter,
            title,
            typeProp: SheetControlListType.SINGLE_SELECT,
          },
        };
      case FilterControlType.LIST:
        return {
          list: {
            parameterControlId: controlId,
            sourceParameterName: f.parameter,
            title,
            typeProp: SheetControlListType.SINGLE_SELECT,
            displayOptions: {
              selectAllOptions: { visibility: Visibility.HIDDEN },
              titleOptions: { visibility: Visibility.VISIBLE },
              searchOptions: { visibility: Visibility.HIDDEN },
            },
          },
        };
      default:
        throw new Error(
          `Unsupported parameter control type '${f.control}' for parameter '${f.parameter}'. Valid types: DateTimePicker, Dropdown, List`,
        );
    }
  }

  /** The read-only "selected date" cross-sheet control that accompanies a cross-sheet DateTimePicker filter control. */
  public static selectedDateControl(f: FilterSpec, sheetKey: string): FilterControl {
    return {
      crossSheet: {
        filterControlId: `${sanitizeId(f.column!.replace(/_/g, '-'))}-${shortSheet(sheetKey)}-selected-date`,
        sourceFilterId: makeFilterId(f.column!, 'all'),
      },
    };
  }

  /**
   * `_or_group_<name>` = ifelse(<cond> OR <cond> ..., 1, 0), built from expression nodes and rendered by
   * them. A category value is a `Lit.strValue` (the grammar's single-quoted literal, with `'` written
   * `\'` and a backslash written `\\`, which are this library's choice and not confirmed against the service, see
   * Lit.strValue; a value holding a control character is refused by Lit.strValue, since the
   * grammar has no spelling for it); with `match` DOES_NOT_CONTAIN the values are wrapped in NOT, and
   * validateFilterSpec refuses any other `match`. A numeric sub-filter is `{col} = <numericValue>`
   * (validateFilterSpec refused one without a value). A category sub-filter with no values selects every
   * non-null value, as a single-column category filter with no values does: `NOT isNull({col})`. Sub-filters
   * of any other type are refused by validateFilterSpec. The renderer parenthesizes each OR and closes NOT
   * twice.
   */
  public static orGroupCalculatedField(f: FilterSpec): CalculatedFieldDef {
    validateFilterSpec(f);
    const conds: Expr[] = [];
    for (const sub of f.filters ?? []) {
      const col = new Field(sub.column!);
      const vals = sub.values ?? (sub.value !== undefined ? [sub.value] : undefined);
      const kind = sub.filterType ?? FilterType.CATEGORY;
      if (kind === FilterType.NUMERIC) {
        conds.push(new BinaryOp(BinaryOperator.EQ, col, Lit.numValue(sub.numericValue!)));
      } else if (kind === FilterType.CATEGORY && vals?.length) {
        const any = anyOf(
          vals.map((v): Expr => new BinaryOp(BinaryOperator.EQ, col, Lit.strValue(v))),
        );
        conds.push(
          sub.match === CategoryFilterMatchOperator.DOES_NOT_CONTAIN
            ? new UnaryOp(UnaryOperator.NOT, any)
            : any,
        );
      } else {
        conds.push(new UnaryOp(UnaryOperator.NOT, Fn.isNull(col)));
      }
    }
    if (!conds.length) {
      throw new Error(
        `OR group '${f.orGroup}' has no sub-filters; an OR of nothing has no meaning`,
      );
    }
    const name = `_or_group_${f.orGroup}`;
    return {
      name,
      friendlyName: name,
      expression: Fn.ifelse(
        [{ condition: anyOf(conds), value: Lit.numValue(1) }],
        Lit.numValue(0),
      ).render(),
    };
  }

  public static orGroupFilter(
    f: FilterSpec,
    datasetId: string,
    sheetIds?: Record<string, string>,
  ): FilterGroup | undefined {
    const name = `_or_group_${f.orGroup}`;
    const scope = buildScopeConfig(f.sheets, sheetIds);
    if (!scope) {
      return undefined;
    }
    const key = scopeKey(f.sheets);
    return {
      filterGroupId: makeGroupId(name, key),
      filters: [
        {
          numericEqualityFilter: {
            filterId: makeFilterId(name, key),
            column: { dataSetIdentifier: datasetId, columnName: name },
            value: 1,
            matchOperator: NumericEqualityMatchOperator.EQUALS,
            nullOption: FilterNullOption.NON_NULLS_ONLY,
          },
        },
      ],
      scopeConfiguration: scope,
      crossDataset: CrossDatasetTypes.SINGLE_DATASET,
      status: WidgetStatus.ENABLED,
    };
  }

  public static orGroupCalculatedFields(datasets: Record<string, DatasetView>): OrGroupField[] {
    const out: OrGroupField[] = [];
    const seen = new Set<string>();
    for (const dsName of sortedNames(datasets)) {
      const ds = datasets[dsName];
      for (const f of ds.filters) {
        if (!f.orGroup) {
          continue;
        }
        const key = JSON.stringify([ds.identifier, f.orGroup]);
        if (seen.has(key)) {
          throw new Error(
            `Duplicate OR group '${f.orGroup}' for dataset '${ds.identifier}'; one would be silently ignored`,
          );
        }
        seen.add(key);
        out.push({
          dataset: dsName,
          identifier: ds.identifier,
          field: FilterBuilder.orGroupCalculatedField(f),
        });
      }
    }
    return out;
  }

  /** Refuse two filters from different datasets that would put a control of one title on one sheet, unless the declarations are identical (then they are one control). */
  public static validateNoDuplicateFilterControls(
    datasets: Record<string, DatasetView>,
    sheetKeys: string[],
  ): void {
    const byKey: Record<string, Array<[string, FilterSpec]>> = {};
    for (const dsName of sortedNames(datasets)) {
      const ds = datasets[dsName];
      for (const f of ds.filters) {
        // A TimeRange filter bound to a parameter pair is left out: it writes no filter control, and the date pickers it makes are
        // parameter controls, one per end, which this check does not compare.
        if (
          !f.control ||
          (f.controlSheets && !f.controlSheets.length) ||
          timeRangeParameterPair(f) !== undefined
        ) {
          continue;
        }
        const title =
          f.title ??
          (f.column ? (findColumn(f.column, ds.columns)?.friendlyName ?? f.column) : undefined);
        if (!title) {
          continue;
        }
        for (const sheet of f.sheets ?? sheetKeys) {
          (byKey[JSON.stringify([sheet, title])] ??= []).push([dsName, f]);
        }
      }
    }
    const errors: string[] = [];
    for (const key of Object.keys(byKey).sort()) {
      const occ = byKey[key];
      const [sheet, title] = JSON.parse(key) as [string, string];
      const names = [...new Set(occ.map(([n]) => n))].sort();
      if (names.length > 1 && new Set(occ.map(([, f]) => canon(f))).size > 1) {
        errors.push(
          `${sheet}: duplicate "${title}" filter control from datasets: ${JSON.stringify(names)}`,
        );
      }
    }
    if (errors.length) {
      throw new Error(`Duplicate filter controls detected:\n  ${errors.join('\n  ')}`);
    }
  }

  /** Every name an ALL_DATASETS filter on this dataset could reach: its columns and joined columns, its fields, the generated filter fields and the dashboard's fields on it. */
  private static datasetFieldNames(
    ds: DatasetView,
    generated: Set<string>,
    dashboardCalc: CalculatedFieldDef[],
  ): Set<string> {
    const names = new Set<string>(generated);
    for (const c of [...ds.columns, ...ds.joinedColumns]) {
      names.add(c.name);
      names.add(c.friendlyName);
    }
    for (const cf of [...ds.calculatedFields, ...ds.datasetCalculatedFields]) {
      names.add(cf.name);
      names.add(cf.friendlyName);
    }
    for (const cf of dashboardCalc) {
      if (cf.datasetSource === ds.name || cf.datasetSource === ds.identifier) {
        names.add(cf.name);
        names.add(cf.friendlyName);
      }
    }
    return names;
  }

  private static isPlainSingleColumn(f: FilterSpec): boolean {
    return !f.orGroup && !f.datasets && !f.sourceDataDate;
  }

  /**
   * Plain filters several datasets declare under one group id (the id derives from the column alone).
   * Identical declarations become one ALL_DATASETS group emitted by the first declarer in sorted order;
   * the merge is refused when the declarations differ, when a dataset that did not declare the filter
   * has a field of that name (ALL_DATASETS would reach it), or, for filters that are not range-end
   * pairs, when the declarers' column types disagree. Range-end pairs, whose two ends are DATETIME
   * parameters, are refused instead when the field of that name of a declarer declares a type other
   * than DATETIME, or when a declarer holds no field of that name; pairs that differ in `sheets` alone
   * are refused as declarations that differ, since a plan cannot carry the groups that the family
   * builder splits them into.
   */
  public static planSharedPlainFilters(
    datasets: Record<string, DatasetView>,
    sheetIds: Record<string, string>,
    dashboardCalc: CalculatedFieldDef[] = [],
  ): Record<string, string> {
    return FilterBuilder.planSharedPlainWithSplits(datasets, sheetIds, dashboardCalc, false).plan;
  }

  /**
   * The plan of planSharedPlainFilters, and with `splitPairs` the ids of the groups that pairs were split into. A pair is a TimeRange
   * filter that binds its two ends to parameters. Pairs on one column that differ in the sheets they name alone are not one declaration
   * to fold: with `splitPairs` each keeps a group of its own, and the ids of those groups are returned in `split`; without it they are
   * refused like any declarations that differ. The family builder asks for the split. The public method does not: it returns a plan,
   * which cannot carry the ids, and it keeps the behavior it has always had for the declarations it is given. A pair group is checked
   * against the field of the column's name that each of its datasets holds (pairFieldTypes): pairs that fold, pairs that are split and,
   * with `splitPairs`, the pair of one dataset, which the public method plans no group for.
   */
  private static planSharedPlainWithSplits(
    datasets: Record<string, DatasetView>,
    sheetIds: Record<string, string>,
    dashboardCalc: CalculatedFieldDef[],
    splitPairs: boolean,
  ): { plan: Record<string, string>; split: string[] } {
    const split: string[] = [];
    const declared: Record<string, Array<[string, FilterSpec]>> = {};
    for (const dsName of sortedNames(datasets)) {
      const ds = datasets[dsName];
      for (const f of ds.filters) {
        if (!FilterBuilder.isPlainSingleColumn(f) || !f.column) {
          continue;
        }
        if (!groupOf(f, ds.identifier, sheetIds, ds.columns)) {
          continue;
        }
        (declared[makeGroupId(f.column, 'all')] ??= []).push([dsName, f]);
      }
    }
    const plan: Record<string, string> = {};
    let generated: Record<string, Set<string>> | undefined;
    const generatedNames = (): Record<string, Set<string>> => {
      if (!generated) {
        generated = {};
        for (const og of FilterBuilder.orGroupCalculatedFields(datasets)) {
          (generated[og.dataset] ??= new Set()).add(og.field.name);
        }
        for (const [n, ts] of Object.entries(
          FilterBuilder.multiDatasetFilterTransforms(datasets),
        )) {
          for (const t of ts) {
            (generated[n] ??= new Set()).add(t.name);
          }
        }
      }
      return generated;
    };
    for (const [groupId, decls] of Object.entries(declared)) {
      const declarers = [...new Set(decls.map(([n]) => n))].sort();
      const column = decls[0][1].column!;
      // Names that differ only in punctuation sanitize to one id: that is a collision of ids, not two
      // declarations of one filter, and the way out is a rename. It is checked before the declarer
      // gate, so one dataset declaring both columns is refused the same way.
      const columns = [...new Set(decls.map(([, f]) => f.column!))].sort();
      if (columns.length > 1) {
        throw new Error(
          `Filter group id '${groupId}' is an id collision: the columns ${JSON.stringify(columns)}, declared by datasets ${JSON.stringify(declarers)}, sanitize to the same id. Rename one of the columns.`,
        );
      }
      const first = decls[0][1] as unknown as Record<string, unknown>;
      const differing = [
        ...new Set(
          decls.flatMap(([, f]) => {
            const other = f as unknown as Record<string, unknown>;
            return [...new Set([...Object.keys(other), ...Object.keys(first)])].filter(
              (k) => canon(other[k]) !== canon(first[k]),
            );
          }),
        ),
      ].sort();
      const declaredBy = `Filter group '${groupId}' (column '${column}') is declared by datasets ${JSON.stringify(declarers)}`;
      const head = `${declaredBy}, which one ALL_DATASETS group cannot serve.`;
      // Pairs on one column that differ in their sheets alone are separate filters that each write on their own sheets, not one
      // declaration to fold: for a caller that splits pairs (`splitPairs`) each keeps a group of its own, under an id of its own, and the
      // ids of those groups are returned in `split` (pairsSplit, which also checks their fields). Any other caller gets them refused
      // below, as any declarations that differ.
      if (
        splitPairs &&
        pairsSplit(
          declarers.length < 2 ? `${declaredBy}.` : head,
          column,
          decls,
          declarers,
          differing,
          datasets,
          sheetIds,
          dashboardCalc,
        )
      ) {
        split.push(groupId);
        continue;
      }
      if (declarers.length < 2) {
        // A pair of one dataset that keeps one group meets the check of its field as pairs that fold and pairs that are split do, for a
        // caller that splits pairs: its range bounds the field of that name of its dataset (pairFieldTypes). The public method plans the
        // groups that several datasets share and no other, and any other declarations of one dataset are left to the loop that emits the
        // groups, which refuses two groups of one id that differ.
        if (splitPairs && decls.every(([, d]) => timeRangeParameterPair(d))) {
          const singleTypes = pairFieldTypes(column, datasets, declarers, dashboardCalc);
          if (!pairFieldsPass(singleTypes)) {
            throw new Error(
              `${declaredBy}. ${pairTypesText(column, singleTypes)} Give ${pairFieldChange(column)}.`,
            );
          }
        }
        continue;
      }
      const advice = 'Declare one multi-dataset filter with datasets={...} instead.';
      if (differing.length) {
        // A pair takes no datasets={...}, so the multi-dataset filter that the advice names is no way out for one: pairs that differ are
        // told to be made alike in the members that differ, which folds them, and the field change comes first when the field of that
        // name of one of their datasets does not pass the check that the folded pairs meet below (pairsAlikeTypedAdvice). A sheets list of
        // its own on each pair is no way out for pairs that differ in more than their sheets, and for pairs that differ in their sheets
        // alone it is one only where pairs are split.
        throw new Error(
          `${head} The declarations differ in ${JSON.stringify(differing)}. ${decls.every(([, d]) => timeRangeParameterPair(d)) ? pairsAlikeTypedAdvice(column, differing, false, pairFieldTypes(column, datasets, declarers, dashboardCalc)) : advice}`,
        );
      }
      const reached = sortedNames(datasets).filter(
        (n) =>
          !declarers.includes(n) &&
          FilterBuilder.datasetFieldNames(
            datasets[n],
            generatedNames()[n] ?? new Set(),
            dashboardCalc,
          ).has(column),
      );
      if (reached.length) {
        // Pairs that apply on this dashboard, and a pair of each dataset that the group would also reach that does not apply here (it is
        // scoped to other sheets, or it would be a declarer too): no datasets={...} widens a pair's group to them, so the text names the
        // sheets of the pairs, and the advice is the ways that build.
        if (
          decls.every(([, d]) => timeRangeParameterPair(d)) &&
          reached.every((n) =>
            datasets[n].filters.some((f) => f.column === column && timeRangeParameterPair(f)),
          )
        ) {
          // Giving every pair the same sheets folds them only when every pair on the column is the declarers' in everything but its
          // sheets, and a sheets list of its own on each pair builds only then too, and only for a caller that splits pairs (the public
          // method refuses pairs that differ in their sheets, so it advises the first way alone). A dataset with a pair that differs in
          // more than that is named with what differs, and the advice is to make every pair the same in those members and in sheets. The
          // pairs folded that way are those of the declarers and of the datasets reached, so the field change comes first when the field
          // of that name of one of those datasets does not pass the check of the pairs (pairsAlikeTypedAdvice).
          const unalike = reached.flatMap((n) => {
            const gaps = datasets[n].filters
              .filter((f) => f.column === column && timeRangeParameterPair(f))
              .map((f) => differingMembers(f, decls[0][1]).filter((k) => k !== 'sheets'))
              .filter((g) => g.length > 0);
            return gaps.length === 0
              ? []
              : [[n, gaps.reduce((a, g) => (g.length < a.length ? g : a))] as const];
          });
          const members = [...new Set([...unalike.flatMap(([, keys]) => keys), 'sheets'])].sort();
          const differ =
            unalike.length === 0
              ? ''
              : `, and ${listNames(unalike.map(([n, keys]) => `the pair of '${n}' differs from them in ${JSON.stringify(keys)}`))}`;
          throw new Error(
            `${head} ALL_DATASETS would also filter ${JSON.stringify(reached)}, which declare a pair on '${column}' scoped to other sheets than the pairs of ${JSON.stringify(declarers)}${differ}. A pair takes no datasets={...}, so a group cannot be widened to them. ${pairsAlikeTypedAdvice(column, members, unalike.length === 0 && splitPairs, pairFieldTypes(column, datasets, [...declarers, ...reached].sort(), dashboardCalc))}`,
          );
        }
        // Pairs that are all alike, beside a dataset that has the column and declares no pair on it (the case above is the one where every
        // such dataset declares a pair): a pair takes no datasets={...}, so the multi-dataset filter that the text below advises is no way
        // out for one, and the text here advises the ways that build, which depend on how each dataset holds the name (see
        // pairsBesideDatasetsAdvice). Declarations with a member that is not a pair reach the text below.
        if (decls.every(([, d]) => timeRangeParameterPair(d))) {
          throw new Error(
            `${head} ALL_DATASETS would also filter ${JSON.stringify(reached)}, which have a field named '${column}' but declare no pair on it for this dashboard. A pair takes no datasets={...}, so a group cannot be widened to them. ${pairsBesideDatasetsAdvice(column, datasets, declarers, reached, splitPairs, dashboardCalc)}`,
          );
        }
        throw new Error(
          `${head} ALL_DATASETS would also filter ${JSON.stringify(reached)}, which have a field named '${column}' but did not declare the filter. ${advice}`,
        );
      }
      // The ends of a pair are DATETIME parameters, so pairs fold only where the field of that name of every declarer passes the check of
      // pairFieldsPass, and a pair takes no datasets={...}, so pairs are told the field change that builds (pairsTypesAdvice) in place of
      // the advice. Plain filters fold only where their columns are of one type. A declarer that holds the name in none of its fields, or
      // for plain filters in none of its own `columns`, reads null, so the texts name every declarer and say which hold none.
      const pairs = decls.every(([, d]) => timeRangeParameterPair(d));
      const fieldTypes = pairFieldTypes(column, datasets, declarers, dashboardCalc);
      if (pairs && !pairFieldsPass(fieldTypes)) {
        throw new Error(`${head} ${pairTypesText(column, fieldTypes)} ${pairsTypesAdvice(column)}`);
      }
      const types = ownColumnTypes(column, datasets, declarers);
      if (!pairs && new Set(Object.values(types)).size > 1) {
        throw new Error(
          `${head} The column types disagree: ${shownColumnTypes(column, types)}. ${advice}`,
        );
      }
      plan[groupId] = declarers[0];
    }
    return { plan, split };
  }

  /** Every filter group, per-sheet filter control and per-sheet parameter control of one dashboard. */
  public static filtersFromDatasets(
    datasets: Record<string, DatasetView>,
    sheetIds: Record<string, string>,
    dashboardParameters: ParameterSpec[] = [],
    dashboardCalc: CalculatedFieldDef[] = [],
  ): FilterOutput {
    FilterBuilder.validateNoDuplicateFilterControls(datasets, Object.keys(sheetIds));
    // Called first for its refusal: a repeated OR group name on one dataset throws "Duplicate OR group ..."
    // here, before any group is built. planSharedPlainFilters reaches it only when two datasets share a
    // plain filter, and the repeated-id check below would otherwise word the same defect as a repeated group id.
    // The fields themselves are emitted by the calculated-field layer.
    FilterBuilder.orGroupCalculatedFields(datasets);
    // The generated overview only, by exact key; a user sheet named with "overview" keeps its controls.
    const overview = new Set<string>(Object.keys(sheetIds).filter((s) => s === OVERVIEW_SHEET_KEY));
    const { plan: shared, split } = FilterBuilder.planSharedPlainWithSplits(
      datasets,
      sheetIds,
      dashboardCalc,
      true,
    );
    const groups: FilterGroup[] = [];
    const emitted: Record<string, EmittedGroup> = {};
    const sheetControls: Record<string, FilterControl[]> = {};
    const sheetParams: Record<string, ParameterControlStruct[]> = {};
    const paramSeen: Record<string, Set<string>> = {};
    const controlsById = new Map<string, string>();
    // Every parameter a dataset or the dashboard declares: the datasets' in name order, then the dashboard's.
    const allParams = [
      ...sortedNames(datasets).flatMap((n) => datasets[n].parameters),
      ...dashboardParameters,
    ];
    // The declared type of each parameter a dataset or the dashboard declares; two declarations of one name with different types are refused, never resolved by order.
    const declaredTypes = new Map<string, ParameterType>();
    for (const p of allParams) {
      const type = p.paramType ?? ParameterType.STRING;
      const prev = declaredTypes.get(p.name);
      if (prev !== undefined && prev !== type) {
        throw new Error(
          `Parameter '${p.name}' is declared as ${prev} and as ${type}; declare it once, or give the declarations distinct names`,
        );
      }
      declaredTypes.set(p.name, type);
    }
    // Each dataset's identifier, and its columns' display titles by column name, both keyed by dataset name: the inputs to a control's title.
    const sources: Record<string, string> = {};
    const titles: Record<string, Record<string, string>> = {};
    for (const [n, ds] of Object.entries(datasets)) {
      sources[n] = ds.identifier;
      titles[n] = Object.fromEntries(
        [...ds.columns, ...ds.calculatedFields].map((c) => [c.name, c.friendlyName]),
      );
    }
    // A declaration that carries a control gets it from the standalone loop at the end, on the sheets it names (every sheet when it
    // names none). A sheet keeps the first control made for a parameter, so a pair end whose declaration places a control on a sheet
    // takes no picker from the filter loop there: the picker would shadow the declared control without a word. A declaration's `sheets`
    // place its control and remove no picker from the sheets they leave out: there the end would have no control, so it keeps the
    // picker, and `controlSheets` on the pair is what takes the pickers off a sheet.
    const placingDeclaration = (name: string, sheet: string): ParameterSpec | undefined =>
      allParams.find(
        (p) => p.name === name && !!p.control && (!p.sheets || p.sheets.includes(sheet)),
      );
    // The title of the picker the pair keeps for an end on a sheet its declaration leaves out: the title the declaration gives its
    // control on the first sheet it covers, read by the rule that titles that control (parameterControlTitle), so one parameter shows
    // under one title. The sheets are read in key order, the generated overview left out because it takes no parameter control, so a
    // declaration that names only the overview covers none. With no declaration the end's name stands.
    const keptPickerTitle = (name: string): string => {
      const declared = Object.keys(sheetIds)
        .filter((s) => !overview.has(s))
        .sort()
        .map((sheet) => placingDeclaration(name, sheet))
        .find((p) => p !== undefined);
      return declared ? parameterControlTitle(declared, sources, titles) : name;
    };
    const dateControls: Record<string, FilterSpec[]> = {};
    for (const s of Object.keys(sheetIds)) {
      sheetControls[s] = [];
      sheetParams[s] = [];
      paramSeen[s] = new Set();
      dateControls[s] = [];
    }
    // The ids of the groups that pairs were split into, each with the column of its pairs and the sheets of the first pair that made it:
    // a pair group that repeats one is no multi-dataset filter's, so it is told the advice that a pair can take.
    const splitColumns = new Map<string, string>();
    const splitSheets = new Map<string, { key: string; sheets: string[] }>();
    const addGroup = (
      g: FilterGroup | undefined,
      origin: string,
      spec?: FilterSpec,
      splitPair = false,
    ): void => {
      if (!g) {
        return;
      }
      const prev = emitted[g.filterGroupId];
      if (!prev) {
        groups.push(g);
        emitted[g.filterGroupId] = { group: g, origin, spec, splitPair };
        return;
      }
      // A repeated id is harmless only when it is the same group (a multi-dataset filter declared on two of its datasets).
      if (canon(prev.group) !== canon(g)) {
        const splitColumn = splitColumns.get(g.filterGroupId);
        const first = splitSheets.get(g.filterGroupId);
        const sheets = spec?.sheets;
        // Two pairs that were not split and make one id take no datasets={...}, so they are told to be made alike in the members that
        // differ, which folds them into one group. Any other two groups are told the advice for filters.
        const unsplit =
          prev.spec && spec && timeRangeParameterPair(prev.spec) && timeRangeParameterPair(spec)
            ? pairsAlikeAdvice(spec.column!, differingMembers(prev.spec, spec))
            : 'Give them distinct filters or declare one multi-dataset filter with datasets={...}.';
        // A pair that keeps a group of its own has an id that joins its column, its sheets and its dataset's identifier with '-'
        // (splitId), and the sheets and the identifier can each hold a '-' once they are sanitized, so two split pairs can make one id.
        // The pairs of one dataset share its identifier, so theirs is a collision of their sheets: an id drops a leading 'sheet_' from
        // each sheet key, turns '_' into '-' and joins the sheets with '-', so ['sheet_sales'] and ['sales'], or ['sales_ops'] and
        // ['sales', 'ops'], are one id, and the refusal names the sheets and what to change. The pairs of two datasets make one id where
        // the parts run together (identifier 'ops_orders' on ['sales'] and identifier 'orders' on ['sales_ops']) or where their
        // identifiers sanitize to one on the same sheets, so their refusal names both identifiers and both sheet lists (pairIdsAdvice).
        // A split pair can also make the id of a group of another shape, a plain filter, a pair that is not split, a fold of pairs, an
        // OR group or a multi-dataset filter, whose id holds no identifier: a pair on order_date over ['sales'] of identifier 'all' and a
        // plain filter on order_date_sales are both order-date-sales-all-group. That refusal names both groups (pairIdTakenAdvice).
        const twoDatasets =
          prev.origin !== origin &&
          Object.hasOwn(datasets, prev.origin) &&
          Object.hasOwn(datasets, origin);
        const splitSide = splitPair
          ? { dataset: origin, sheets, other: otherGroupNamed(prev.origin, prev.spec) }
          : {
              dataset: prev.origin,
              sheets: prev.spec?.sheets,
              other: otherGroupNamed(origin, spec),
            };
        const advice =
          splitColumn === undefined
            ? unsplit
            : !(prev.splitPair && splitPair)
              ? pairIdTakenAdvice(
                  splitColumn,
                  {
                    dataset: splitSide.dataset,
                    identifier: datasets[splitSide.dataset].identifier,
                    sheets: splitSide.sheets,
                  },
                  splitSide.other,
                )
              : twoDatasets
                ? pairIdsAdvice(
                    splitColumn,
                    {
                      dataset: prev.origin,
                      identifier: datasets[prev.origin].identifier,
                      sheets: prev.spec?.sheets,
                    },
                    { dataset: origin, identifier: datasets[origin].identifier, sheets },
                  )
                : `The pairs are scoped to ${JSON.stringify(first?.sheets ?? [])} and ${JSON.stringify(sheets ?? [])}, which make one id: an id drops a leading 'sheet_' from a sheet key, turns '_' into '-' and joins the sheets with '-'. Give the pairs sheets whose ids differ.`;
        throw new Error(
          `Filter group id '${g.filterGroupId}' is produced by ${prev.origin} and by ${origin} with different definitions; one would be silently dropped. ${advice}`,
        );
      }
    };
    const addParam = (sheet: string, c: ParameterControlStruct | undefined, name: string): void => {
      if (overview.has(sheet) || !c || paramSeen[sheet].has(name)) {
        return;
      }
      sheetParams[sheet].push(c);
      paramSeen[sheet].add(name);
    };
    const addControl = (sheet: string, c: FilterControl | undefined): void => {
      if (overview.has(sheet) || !c) {
        return;
      }
      // Every kind of filter control: a filter scoped to one sheet places the control of its own kind.
      const body =
        c.crossSheet ??
        c.dropdown ??
        c.list ??
        c.dateTimePicker ??
        c.relativeDateTime ??
        c.slider ??
        c.textField ??
        c.textArea;
      const id = body?.filterControlId;
      if (!id) {
        return;
      }
      const form = canon(c);
      // Keyed by sheet and id: two sheets whose short names coincide each keep their own control.
      const slot = JSON.stringify([sheet, id]);
      const prev = controlsById.get(slot);
      if (prev === undefined) {
        sheetControls[sheet].push(c);
        controlsById.set(slot, form);
      } else if (prev !== form) {
        // The same control reached twice (a filter several datasets declare) is one control; a
        // different control under one id would be dropped without a word.
        throw new Error(
          `Filter control id '${id}' is produced twice with different definitions; one would be silently dropped. Give the filters distinct columns or titles.`,
        );
      }
    };
    for (const dsName of sortedNames(datasets)) {
      const ds = datasets[dsName];
      for (const f of ds.filters) {
        if (f.sourceDataDate) {
          throw new Error(
            `dataset '${dsName}', filter on '${f.column}': source-data-date filters are out of scope here (the machinery that gives them meaning is not ported)`,
          );
        }
        // A spec is refused for what it is before its parameter types are read. A pair set beside `datasets` is a misplaced pair, and
        // a type problem with one of its ends would be reported first, with the refusal of the pair left for after that fix. The OR
        // groups (orGroupCalculatedFields) and the plain filters that have a column (planSharedPlainFilters) are validated ahead of
        // this loop, so for them this call repeats a check. A multi-dataset spec, or one that names no column, datasets or OR group,
        // can reach the loop unvalidated, and for those this call is the first validation. The check only reads the spec.
        validateFilterSpec(f);
        // The type that a filter needs of the parameters it binds matters where the filter writes, which is on a dashboard that has a
        // sheet it names. On another dashboard a parameter of that name is the dashboard's own, or another dataset's, and is not
        // checked against the filter. What the filter's own datasets declare is checked wherever they are held: the dataset that
        // declares the filter, and each dataset that a multi-dataset filter maps, since the filter's definition names them all. A
        // dataset that declares a parameter of its own filter as another type contradicts itself, and no dashboard changes that.
        const ownDatasets = [
          ds,
          ...Object.keys(f.datasets ?? {})
            .filter((n) => n !== dsName && Object.hasOwn(datasets, n))
            .map((n) => datasets[n]),
        ];
        requireParameterType(
          f,
          pairReachesDashboard(f.sheets, Object.keys(sheetIds), f.visuals)
            ? declaredTypes
            : new Map<string, ParameterType>(
                ownDatasets
                  .flatMap((d) => d.parameters)
                  .map((p) => [p.name, p.paramType ?? ParameterType.STRING]),
              ),
        );
        if (f.orGroup) {
          addGroup(FilterBuilder.orGroupFilter(f, ds.identifier, sheetIds), dsName);
          continue;
        }
        if (f.datasets) {
          const origin = `<multi-dataset filter declared on ${dsName}>`;
          for (const g of multiDatasetFilterGroups(f, datasets, sheetIds)) {
            addGroup(g, origin);
          }
          const firstName = sortedNames(f.datasets)[0];
          const firstDs = datasets[firstName];
          for (const sheet of Object.keys(sheetIds).sort()) {
            if (!resolveSheets(f.sheets, sheetIds).includes(sheet)) {
              continue;
            }
            addControl(
              sheet,
              FilterBuilder.filterControl(
                f,
                firstDs?.identifier ?? firstName,
                sheet,
                sheetIds,
                firstDs?.columns ?? [],
              ),
            );
            if (f.parameter && (!f.controlSheets || f.controlSheets.includes(sheet))) {
              addParam(
                sheet,
                FilterBuilder.parameterControl(f, sheet, firstDs?.columns),
                f.parameter,
              );
            }
          }
          continue;
        }
        const splitGroup = f.column !== undefined && split.includes(makeGroupId(f.column, 'all'));
        const g = filterGroup(f, ds.identifier, sheetIds, ds.columns, splitGroup);
        if (g && splitGroup) {
          splitColumns.set(g.filterGroupId, f.column!);
          if (!splitSheets.has(g.filterGroupId)) {
            splitSheets.set(g.filterGroupId, { key: scopeKey(f.sheets), sheets: f.sheets ?? [] });
          }
        }
        const sharedId = makeGroupId(f.column!, 'all');
        if (g && Object.hasOwn(shared, sharedId)) {
          if (shared[sharedId] === dsName) {
            addGroup({ ...g, crossDataset: CrossDatasetTypes.ALL_DATASETS }, dsName, f);
          }
        } else {
          addGroup(g, dsName, f, splitGroup);
        }
        const pair = timeRangeParameterPair(f);
        for (const sheet of Object.keys(sheetIds).sort()) {
          const c = FilterBuilder.filterControl(f, ds.identifier, sheet, sheetIds, ds.columns);
          addControl(sheet, c);
          // The selected-date control is a cross-sheet control of the filter, so it accompanies a cross-sheet date picker only: a
          // filter scoped to one sheet writes no default control for it to show.
          if (
            c?.crossSheet &&
            f.control === FilterControlType.DATE_TIME_PICKER &&
            f.filterType !== FilterType.TIME_RANGE
          ) {
            dateControls[sheet].push(f);
          }
          if (
            f.parameter &&
            resolveSheets(f.sheets, sheetIds).includes(sheet) &&
            (!f.controlSheets || f.controlSheets.includes(sheet))
          ) {
            addParam(sheet, FilterBuilder.parameterControl(f, sheet, ds.columns), f.parameter);
          }
          if (
            pair &&
            resolveSheets(f.sheets, sheetIds).includes(sheet) &&
            (!f.controlSheets || f.controlSheets.includes(sheet))
          ) {
            // One date picker per bound end. An end whose own declaration places a control on this sheet gets that control instead,
            // and a picker kept on another sheet takes the title that declaration gives its control, or the end's name when no
            // declaration places one.
            for (const end of [pair.min, pair.max]) {
              if (placingDeclaration(end, sheet)) {
                continue;
              }
              addParam(
                sheet,
                FilterBuilder.parameterControl(
                  {
                    column: f.column,
                    control: f.control,
                    parameter: end,
                    title: keptPickerTitle(end),
                  },
                  sheet,
                ),
                end,
              );
            }
          }
        }
      }
    }
    for (const sheet of Object.keys(dateControls).sort()) {
      for (const f of dateControls[sheet]) {
        addControl(sheet, FilterBuilder.selectedDateControl(f, sheet));
      }
    }
    for (const p of allParams) {
      if (!p.control) {
        continue;
      }
      for (const sheet of Object.keys(sheetIds).sort()) {
        if (p.sheets && !p.sheets.includes(sheet)) {
          continue;
        }
        addParam(sheet, ParamBuilder.standaloneControl(p, sheet, sources, titles), p.name);
      }
    }
    return { filterGroups: groups, sheetControls, sheetParameterControls: sheetParams };
  }

  private constructor() {}
}
