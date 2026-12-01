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
  validateFilterSpec,
} from './dataset-definition';
import type { FilterControl, ParameterControl as ParameterControlStruct } from '../generated';
import { BinaryOp, BinaryOperator, Field, Fn, Lit, UnaryOp, UnaryOperator } from '../expr';
import type { Expr } from '../expr';
import type { CalculatedFieldDef } from './dataset-definition';
import { ParamBuilder } from './param-builder';
import type { ParameterSpec } from './param-builder';
import { ParameterType } from './parameter-ref';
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
export function resolveSheets(sheets: string[] | undefined, sheetIds: SheetIds): string[] {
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
  const matching = sheets.filter((s) => Object.hasOwn(sheetIds, s));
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
 * parameter gets a parameter control instead and so no DefaultFilterControlConfiguration.
 */
export function willGenerateControl(f: FilterSpec, sheetIds?: SheetIds): boolean {
  if (!f.control || !sheetIds || f.parameter) {
    return false;
  }
  return !f.sheets || f.sheets.some((s) => Object.hasOwn(sheetIds, s));
}

/**
 * The DefaultFilterControlConfiguration of every filter kind, from one place: undefined unless the
 * spec carries a control and a control is generated for it. validateFilterSpec has already refused a
 * control the service does not accept for the kind (FILTER_CONTROLS_FOR_TYPE).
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
export function timeRangeFilter(
  f: FilterSpec,
  filterId: string,
  column: ColumnIdentifier,
  title: string = '',
  includeDefaultControl: boolean = false,
): Filter {
  return {
    timeRangeFilter: {
      filterId,
      column,
      nullOption: FilterNullOption.NON_NULLS_ONLY,
      timeGranularity: f.granularity ?? TimeGranularity.DAY,
      defaultFilterControlConfiguration: defaultControl(f, title, includeDefaultControl),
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
 * DatasetDefinition refuses it.
 */
export function filterGroup(
  f: FilterSpec,
  datasetId: string,
  sheetIds?: SheetIds,
  columns?: ColumnDef[],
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
  const filterId = makeFilterId(f.column, 'all');
  const groupId = makeGroupId(f.column, 'all');
  const column: ColumnIdentifier = { dataSetIdentifier: datasetId, columnName: f.column };
  const colDef = findColumn(f.column, columns);
  const title = f.title ?? (colDef ? columnTitle(colDef) : f.column);
  const filter = buildFilter(f, filterId, column, title, willGenerateControl(f, sheetIds));
  let scope: FilterScopeConfiguration | undefined;
  if (f.visuals?.length && !sheetIds) {
    throw new Error(
      `Filter on '${f.column}': visuals ${JSON.stringify(f.visuals)} are named but no sheetIds were given; pass sheetIds, or leave visuals unset (the filter would otherwise apply to every visual on every sheet)`,
    );
  }
  if (f.visuals?.length && sheetIds) {
    const matching = resolveSheets(f.sheets, sheetIds).filter((s) => Object.hasOwn(sheetIds, s));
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
    // A filter with a filter control stays AllSheets-scoped: the service requires the filter's
    // DefaultFilterControlConfiguration to agree with its sheet controls.
    const hasFilterControl = !!f.control && !f.parameter;
    scope = hasFilterControl ? buildScopeConfig() : buildScopeConfig(f.sheets, sheetIds);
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
/** A left-nested chain of OR over expression nodes; the renderer parenthesizes each OR, so the text is unambiguous. */
function anyOf(conds: Expr[]): Expr {
  return conds.reduce((merged, e) => new BinaryOp(BinaryOperator.OR, merged, e));
}

/** The parameter types a filter of each type may be bound to; a type not listed writes no parameter name (a Category filter emits a static list, so its parameter only drives a control) and is not checked. */
const PARAMETER_TYPES_FOR_FILTER: Partial<Record<FilterType, ParameterType[]>> = {
  [FilterType.TIME]: [ParameterType.DATETIME],
  [FilterType.NUMERIC]: [ParameterType.INTEGER, ParameterType.DECIMAL],
};

/**
 * A filter bound to a declared parameter must agree with the parameter's declared type: a Time filter
 * reads a DateTime, a Numeric one an Integer or Decimal. Only these two write the parameter name. A parameter nobody
 * declares is left to the family builder, which declares it from the filter.
 */
function requireParameterType(f: FilterSpec, declared: Map<string, ParameterType>): void {
  if (!f.parameter) {
    return;
  }
  const type = declared.get(f.parameter);
  const kind = f.filterType ?? FilterType.CATEGORY;
  const allowed = Object.hasOwn(PARAMETER_TYPES_FOR_FILTER, kind)
    ? PARAMETER_TYPES_FOR_FILTER[kind]
    : undefined;
  if (type === undefined || !allowed || allowed.includes(type)) {
    return;
  }
  throw new Error(
    `${kind} filter on '${f.column ?? f.title}' is bound to parameter '${f.parameter}', declared ${type}; it needs ${allowed.join(' or ')}`,
  );
}

/**
 * One ALL_DATASETS group on the unified `_filter_<title>` column, anchored on the first mapped dataset
 * present in this dashboard. The class static of the same name delegates to this function.
 */
export function multiDatasetFilterGroups(
  f: FilterSpec,
  datasets: DatasetsView,
  sheetIds: SheetIds,
): FilterGroup[] {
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
  // A filter with a filter control stays AllSheets-scoped, as for a single-dataset filter; otherwise named sheets scope the group.
  const scope =
    f.control && !f.parameter ? buildScopeConfig() : buildScopeConfig(f.sheets, sheetIds);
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
    willGenerateControl(f, sheetIds),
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
   * refused here too.
   */
  public static multiDatasetFilterTransforms(
    datasets: Record<string, DatasetView>,
  ): Record<string, CalculatedFieldDef[]> {
    // A Map, then fromEntries: a dataset named like an inherited member (`constructor`) is a key, not a lookup of the prototype.
    const out = new Map<string, CalculatedFieldDef[]>();
    for (const dsName of sortedNames(datasets)) {
      for (const f of datasets[dsName].filters) {
        if (!f.datasets) {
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

  /** A cross-sheet FilterControl on one sheet; undefined for a parameter-bound filter, for a sheet out of scope, and for the generated overview. */
  public static filterControl(
    f: FilterSpec,
    _datasetId: string,
    sheetKey: string,
    sheetIds: Record<string, string>,
    _columns: ColumnDef[],
  ): FilterControl | undefined {
    if (!f.control || f.parameter) {
      return undefined;
    }
    const columnName = f.datasets ? unifiedFilterColumn(multiTitle(f)) : f.column!;
    if (!resolveSheets(f.sheets, sheetIds).includes(sheetKey)) {
      return undefined;
    }
    // A cross-sheet control carries no title of its own: the service shows the source filter's default control title.
    return {
      crossSheet: {
        filterControlId: `${sanitizeId(columnName.replace(/_/g, '-'))}-${shortSheet(sheetKey)}-control`,
        sourceFilterId: makeFilterId(columnName, 'all'),
      },
    };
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

  /** The read-only "selected date" cross-sheet control that accompanies a DateTimePicker filter control. */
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
        if (!f.control || (f.controlSheets && !f.controlSheets.length)) {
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
   * has a field of that name (ALL_DATASETS would reach it), or when the declarers' column types disagree.
   */
  public static planSharedPlainFilters(
    datasets: Record<string, DatasetView>,
    sheetIds: Record<string, string>,
    dashboardCalc: CalculatedFieldDef[] = [],
  ): Record<string, string> {
    const declared: Record<string, Array<[string, FilterSpec]>> = {};
    for (const dsName of sortedNames(datasets)) {
      const ds = datasets[dsName];
      for (const f of ds.filters) {
        if (!FilterBuilder.isPlainSingleColumn(f) || !f.column) {
          continue;
        }
        if (!filterGroup(f, ds.identifier, sheetIds, ds.columns)) {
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
      if (declarers.length < 2) {
        continue;
      }
      const advice = 'Declare one multi-dataset filter with datasets={...} instead.';
      const head = `Filter group '${groupId}' (column '${column}') is declared by datasets ${JSON.stringify(declarers)}, which one ALL_DATASETS group cannot serve.`;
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
      if (differing.length) {
        throw new Error(
          `${head} The declarations differ in ${JSON.stringify(differing)}. ${advice}`,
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
        throw new Error(
          `${head} ALL_DATASETS would also filter ${JSON.stringify(reached)}, which have a field named '${column}' but did not declare the filter. ${advice}`,
        );
      }
      const types: Record<string, string | undefined> = {};
      for (const d of declarers) {
        types[d] = findColumn(column, datasets[d].columns)?.columnType;
      }
      if (new Set(Object.values(types)).size > 1) {
        throw new Error(`${head} The column types disagree: ${JSON.stringify(types)}. ${advice}`);
      }
      plan[groupId] = declarers[0];
    }
    return plan;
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
    const shared = FilterBuilder.planSharedPlainFilters(datasets, sheetIds, dashboardCalc);
    const groups: FilterGroup[] = [];
    const emitted: Record<string, { group: FilterGroup; origin: string }> = {};
    const sheetControls: Record<string, FilterControl[]> = {};
    const sheetParams: Record<string, ParameterControlStruct[]> = {};
    const paramSeen: Record<string, Set<string>> = {};
    const controlsById = new Map<string, string>();
    // The declared type of each parameter a dataset or the dashboard declares; two declarations of one name with different types are refused, never resolved by order.
    const declaredTypes = new Map<string, ParameterType>();
    for (const p of [
      ...sortedNames(datasets).flatMap((n) => datasets[n].parameters),
      ...dashboardParameters,
    ]) {
      const type = p.paramType ?? ParameterType.STRING;
      const prev = declaredTypes.get(p.name);
      if (prev !== undefined && prev !== type) {
        throw new Error(
          `Parameter '${p.name}' is declared as ${prev} and as ${type}; declare it once, or give the declarations distinct names`,
        );
      }
      declaredTypes.set(p.name, type);
    }
    const dateControls: Record<string, FilterSpec[]> = {};
    for (const s of Object.keys(sheetIds)) {
      sheetControls[s] = [];
      sheetParams[s] = [];
      paramSeen[s] = new Set();
      dateControls[s] = [];
    }
    const addGroup = (g: FilterGroup | undefined, origin: string): void => {
      if (!g) {
        return;
      }
      const prev = emitted[g.filterGroupId];
      if (!prev) {
        groups.push(g);
        emitted[g.filterGroupId] = { group: g, origin };
        return;
      }
      // A repeated id is harmless only when it is the same group (a multi-dataset filter declared on two of its datasets).
      if (canon(prev.group) !== canon(g)) {
        throw new Error(
          `Filter group id '${g.filterGroupId}' is produced by ${prev.origin} and by ${origin} with different definitions; one would be silently dropped. Give them distinct filters or declare one multi-dataset filter with datasets={...}.`,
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
      const id = (c.crossSheet ?? c.dropdown ?? c.list ?? c.dateTimePicker ?? c.textField)
        ?.filterControlId;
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
        requireParameterType(f, declaredTypes);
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
        const g = filterGroup(f, ds.identifier, sheetIds, ds.columns);
        const sharedId = makeGroupId(f.column!, 'all');
        if (g && Object.hasOwn(shared, sharedId)) {
          if (shared[sharedId] === dsName) {
            addGroup({ ...g, crossDataset: CrossDatasetTypes.ALL_DATASETS }, dsName);
          }
        } else {
          addGroup(g, dsName);
        }
        for (const sheet of Object.keys(sheetIds).sort()) {
          const c = FilterBuilder.filterControl(f, ds.identifier, sheet, sheetIds, ds.columns);
          addControl(sheet, c);
          if (
            c &&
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
        }
      }
    }
    for (const sheet of Object.keys(dateControls).sort()) {
      for (const f of dateControls[sheet]) {
        addControl(sheet, FilterBuilder.selectedDateControl(f, sheet));
      }
    }
    const sources: Record<string, string> = {};
    const titles: Record<string, Record<string, string>> = {};
    for (const [n, ds] of Object.entries(datasets)) {
      sources[n] = ds.identifier;
      titles[n] = Object.fromEntries(
        [...ds.columns, ...ds.calculatedFields].map((c) => [c.name, c.friendlyName]),
      );
    }
    const allParams = [
      ...sortedNames(datasets).flatMap((n) => datasets[n].parameters),
      ...dashboardParameters,
    ];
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
