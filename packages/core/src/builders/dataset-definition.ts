// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  CategoryFilterMatchOperator,
  FilterNullOption,
  RelativeDateType,
  TimeGranularity,
} from '../generated';
import { Expr, ExpressionTokens } from '../expr';
import { escapeName } from '../expr/tokens';
import { ColumnSchema, QsType, TableSchema } from '../types';
import { ColumnType, DataRole, FieldRef, FormatHint, Semantic } from './field-ref';
import { ParameterRef, ParameterType } from './parameter-ref';
import { ParameterSpec, RollingDate, effectiveMulti, validateParameterSpec } from './param-builder';

// Member names: columnType, filterType and paramType, never `type` (a Go reserved word under the jsii naming facts).
export interface ColumnDef {
  readonly name: string;
  readonly columnType: ColumnType;
  readonly friendlyName: string;
  readonly dataRole: DataRole;
  readonly description: string;
  readonly synonyms?: string[];
  readonly format?: FormatHint;
  readonly semantic?: Semantic;
  readonly isJoined?: boolean;
}

export interface CalculatedFieldDef {
  readonly name: string;
  readonly expression: string;
  readonly friendlyName: string;
  readonly format?: FormatHint;
  readonly columnType?: ColumnType;
  readonly dataRole?: DataRole;
  readonly description?: string;
  readonly datasetSource?: string;
  readonly explain?: string;
  readonly latex?: string;
}

export interface CalculatedFieldOptions {
  readonly friendlyName: string;
  readonly format?: FormatHint;
  readonly columnType?: ColumnType;
  readonly dataRole?: DataRole;
  readonly description?: string;
  readonly datasetSource?: string;
}

export enum FilterType {
  CATEGORY = 'Category',
  NUMERIC = 'Numeric',
  NUMERIC_RANGE = 'NumericRange',
  TIME = 'Time',
  TIME_RANGE = 'TimeRange',
  RELATIVE_DATE = 'RelativeDate',
}

export enum FilterControlType {
  DROPDOWN = 'Dropdown',
  LIST = 'List',
  DATE_TIME_PICKER = 'DateTimePicker',
  TEXT_FIELD = 'TextField',
  RELATIVE_DATE_TIME = 'RelativeDateTime',
  SLIDER = 'Slider',
}

/**
 * The control types the service accepts in a filter's default control, per filter kind, the first
 * entry being the one used when a kind needs a default. This is the reading of the public service
 * documentation; the acceptance measurement is requested (MEAS-16). A Slider needs
 * both range bounds (it takes them from `rangeMin` and `rangeMax`), so it is admitted for the numeric
 * kinds only with both set.
 */
export const FILTER_CONTROLS_FOR_TYPE: Readonly<Record<FilterType, readonly FilterControlType[]>> =
  {
    [FilterType.CATEGORY]: [FilterControlType.LIST, FilterControlType.DROPDOWN],
    [FilterType.NUMERIC]: [FilterControlType.TEXT_FIELD, FilterControlType.SLIDER],
    [FilterType.NUMERIC_RANGE]: [FilterControlType.SLIDER],
    [FilterType.TIME]: [FilterControlType.DATE_TIME_PICKER],
    [FilterType.TIME_RANGE]: [FilterControlType.DATE_TIME_PICKER],
    [FilterType.RELATIVE_DATE]: [FilterControlType.RELATIVE_DATE_TIME],
  };

/**
 * The parameter control types a parameter-bound filter can drive, per filter kind. The parameter a
 * binds is DATETIME for a Time filter, INTEGER or DECIMAL for a Numeric one and a declared type of
 * the author's choosing for a Category one, and the parameter control builder writes only
 * DateTimePicker, Dropdown and List. Only the kinds that can bind a parameter appear: a NumericRange
 * and a RelativeDate filter take none, and validateFilterSpec refuses one first. A TimeRange filter
 * takes no `parameter` either, but it binds its two ends to DateTime parameters through
 * rangeMinParameter and rangeMaxParameter, and a control on that pair is one DateTimePicker per end.
 */
const PARAMETER_CONTROLS_FOR_TYPE: Readonly<
  Partial<Record<FilterType, readonly FilterControlType[]>>
> = {
  [FilterType.CATEGORY]: [FilterControlType.DROPDOWN, FilterControlType.LIST],
  [FilterType.NUMERIC]: [FilterControlType.DROPDOWN, FilterControlType.LIST],
  [FilterType.TIME]: [FilterControlType.DATE_TIME_PICKER],
  [FilterType.TIME_RANGE]: [FilterControlType.DATE_TIME_PICKER],
};

/** The enum member name of a control type (`SLIDER` for `Slider`), which is how the docs and errors name it. */
function controlName(c: FilterControlType): string {
  return Object.entries(FilterControlType).find(([, v]) => v === c)?.[0] ?? String(c);
}

export interface FilterSpec {
  readonly column?: string;
  readonly filterType?: FilterType;
  readonly control?: FilterControlType;
  /**
   * Sheet keys the data effect applies to; undefined means all sheets, and an empty list none. The filter control of a filter that
   * binds no parameter shows on each of these sheets that the dashboard has, except the generated overview: a cross-sheet control,
   * which shows the filter's default control, when the list is unset or holds more than one sheet of the dashboard, and the control
   * of the filter's own kind, which carries its title, when it holds one.
   */
  readonly sheets?: string[];
  readonly visuals?: string[];
  readonly values?: string[];
  readonly value?: string;
  readonly numericValue?: number;
  readonly rangeMin?: number;
  readonly rangeMax?: number;
  readonly nullOption?: FilterNullOption;
  readonly parameter?: string;
  readonly match?: CategoryFilterMatchOperator;
  readonly multiSelect?: boolean;
  readonly granularity?: TimeGranularity;
  readonly relativeType?: RelativeDateType;
  readonly relativeValue?: number;
  readonly title?: string;
  readonly defaultExpression?: string;
  /**
   * TimeRange only: the name of the DateTime parameter the range's minimum end reads (the emitted
   * TimeRangeFilter's RangeMinimumValue). Set with rangeMaxParameter, both or neither: the two ends
   * are one range. The parameter's declaration is contributed the way a parameter-bound Time
   * filter's is, with rangeMinDefaultExpression as its default. The emitted filter includes both
   * ends of the range (IncludeMinimum and IncludeMaximum are true). filterTimeRange adds a date
   * picker parameter control for each end when the spec gives no control, also when it names
   * visuals; `controlSheets: []` takes both pickers off every sheet, and each end then needs a
   * default or a control from another source. The pair writes no filter control, so it takes no
   * title: an end's date picker is titled by the controlTitle of the declaration of that parameter
   * when the declaration places its control on a sheet of the dashboard and has one, and by the
   * end's name otherwise.
   */
  readonly rangeMinParameter?: string;
  /**
   * TimeRange only: the name of the DateTime parameter the range's maximum end reads (the emitted
   * TimeRangeFilter's RangeMaximumValue); see rangeMinParameter.
   */
  readonly rangeMaxParameter?: string;
  /**
   * A rolling date for rangeMinParameter's declaration; see RollingDate.check for the accepted
   * family. Read only with rangeMinParameter. A dashboard or a dataset that declares that parameter
   * keeps its declaration, and a declaration that holds no default takes this member as its
   * defaultExpression (with defaultDataset naming this filter's dataset for a default that reads a column), on
   * every dashboard the pair reaches, whatever control, title and sheets the declaration carries. A declaration whose default is
   * equal builds as it is, and one whose default differs is refused: a dashboard the pair reaches cannot give the end a
   * default other than this member's.
   */
  readonly rangeMinDefaultExpression?: string;
  /**
   * A rolling date for rangeMaxParameter's declaration; see RollingDate.check for the accepted
   * family. Read only with rangeMaxParameter. A dashboard or a dataset that declares that parameter
   * keeps its declaration, and a declaration that holds no default takes this member as its
   * defaultExpression (with defaultDataset naming this filter's dataset for a default that reads a column), on
   * every dashboard the pair reaches, whatever control, title and sheets the declaration carries. A declaration whose default is
   * equal builds as it is, and one whose default differs is refused: a dashboard the pair reaches cannot give the end a
   * default other than this member's.
   */
  readonly rangeMaxDefaultExpression?: string;
  /**
   * Multi-dataset filter: dataset name to the column it filters there (a non-empty name holding no brace). A filter spec is
   * deliberately stricter than the expression writer: `Field` can write a name that holds a brace, and a spec still refuses one.
   * An OR group (`orGroup`) reads no column of the map: the group is written as its sheet-level filter, so a map beside one is not read
   * for its columns, whatever it holds. Its column names are not checked, it needs no title, and it adds no calculated field. Only its
   * keys are read, by the checks of `nullLabels`, which must name datasets of the map.
   */
  readonly datasets?: Record<string, string>;
  /**
   * Multi-dataset filter: dataset name to the label that stands for an empty value of its column (non-empty, holding no quote,
   * brace or backslash). A filter spec is deliberately stricter than `Lit.strValue`, which writes a quote and a backslash
   * escaped, and a brace as it is.
   */
  readonly nullLabels?: Record<string, string>;
  readonly orGroup?: string;
  readonly filters?: FilterSpec[];
  /**
   * Sheet keys that show the filter's parameter controls: one shows only on a sheet that both this list and `sheets` name, or on a
   * sheet of this list when the filter leaves `sheets` unset. They are the control of a bound `parameter` and the pair's two date pickers, and
   * they show only among the sheets the filter applies to; a filter control is not placed by this list. A TimeRange filter that
   * binds a pair of range-end parameters and has a control (`filterTimeRange` adds a date picker when the spec gives none) shows a
   * date picker for each end on every sheet it applies to, except where the end's declaration places its own control; an empty list
   * shows them on none, which is how a language that cannot pass `control: undefined` asks for no picker. Each end then needs a
   * default or a control from another source.
   */
  readonly controlSheets?: string[];
  /** Carried for a plugin that reads it; this library's filter orchestration ignores such a filter. */
  readonly sourceDataDate?: boolean;
}

export interface FormulaRow {
  readonly id: string;
  readonly name: string;
  readonly rowType: string;
  readonly dataRole: DataRole;
  readonly description: string;
  readonly latex: string;
  readonly format: string;
}

export interface DatasetSpec {
  readonly name: string;
  readonly title: string;
  readonly identifier: string;
  readonly columns: ColumnDef[];
  readonly joinedColumns: ColumnDef[];
  readonly calculatedFields: CalculatedFieldDef[];
  readonly datasetCalculatedFields: CalculatedFieldDef[];
  readonly filters: FilterSpec[];
  readonly parameters: ParameterSpec[];
  readonly naReasons: string[];
}

export interface DatasetDefinitionProps {
  readonly name: string;
  readonly title?: string;
  /** The dashboard DataSetIdentifier; defaults to the name. */
  readonly identifier?: string;
}

/** The members that bind a TimeRange filter's two range ends to parameters, in the order the refusals name them. */
const RANGE_END_MEMBERS = [
  'rangeMinParameter',
  'rangeMaxParameter',
  'rangeMinDefaultExpression',
  'rangeMaxDefaultExpression',
] as const;

/** A list of names for a refusal: "a", "a and b", "a, b, and c". */
export function listNames(names: readonly string[]): string {
  return names.length < 3
    ? names.join(' and ')
    : `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

/**
 * The range-end parameters a spec leaves unset. The two ends are one range, so a filter that binds one binds both, and a default
 * member is read only with its parameter: a refusal that sends a one-end spec to a TimeRange filter names these, or the filter it
 * describes is refused for the end that is missing.
 */
function unsetEndParameters(f: FilterSpec): Array<'rangeMinParameter' | 'rangeMaxParameter'> {
  return (['rangeMinParameter', 'rangeMaxParameter'] as const).filter(
    (member) => f[member] === undefined,
  );
}

/**
 * What a refusal adds when the spec it refuses binds one end of the range, or a default member alone: the ends the filter it sends the
 * author to still has to bind, or nothing for a whole pair. `lead` joins the clause to the sentence it ends.
 */
function bindAlso(f: FilterSpec, lead: ', and' | ';'): string {
  const unset = unsetEndParameters(f);
  return unset.length === 0
    ? ''
    : `${lead} bind ${listNames(unset)}${unset.length === 1 ? ' as well' : ''}, since the two ends are one range`;
}

/**
 * The names a parameter declaration may carry: letters and digits only, the pattern CFQ-PARAMS-002 requires. The refusal of a range-end
 * name prints this pattern's source, so the text of the refusal and the check read one pattern.
 */
export const DECLARABLE_PARAMETER_NAME = /^[a-zA-Z0-9]+$/;

/**
 * The two DateTime parameters a TimeRange filter binds its range ends to, or undefined when it binds
 * none. A spec binds both ends or neither: validateFilterSpec refuses one end alone, so a caller that
 * reads a spec it has validated finds a whole pair or nothing.
 */
export function timeRangeParameterPair(f: FilterSpec): { min: string; max: string } | undefined {
  return f.rangeMinParameter !== undefined && f.rangeMaxParameter !== undefined
    ? { min: f.rangeMinParameter, max: f.rangeMaxParameter }
    : undefined;
}

/**
 * Whether a filter reads a parameter: through `parameter`, or, on a TimeRange filter, through the pair
 * of range-end parameters. A parameter-bound filter writes no default filter control and takes
 * standalone parameter controls in its place.
 */
export function isParameterBound(f: FilterSpec): boolean {
  return !!f.parameter || timeRangeParameterPair(f) !== undefined;
}

/**
 * The date picker control that filterTime and filterTimeRange add when the caller gives none. A filter that names visuals gets none:
 * a filter control is written only for a filter that applies to every visual of its sheets, so validateFilterSpec refuses the two
 * together. The exception is a TimeRange filter that binds a pair of
 * range-end parameters. It writes no filter control: its pickers, one per end, are parameter controls and the filter keeps its
 * visuals, so it gets them whether or not it names visuals, and `controlSheets: []` takes them off every sheet. A Time filter that
 * binds one `parameter` is no exception: beside visuals it gets no picker, as in 1.0.0, and a control of its own is how it asks for
 * one. A spec that carries `control: undefined` asks for no picker either way, since it is spread after this. An OR group takes no
 * control at all, since it is sheet-level and the spec is refused for one, so a group declared through one of these helpers gets no
 * picker: adding one made the refusal that tells an author to drop the control come back, whatever the author dropped.
 */
function defaultDatePicker(f: FilterSpec): { control?: FilterControlType } {
  if (f.orGroup) {
    return {};
  }
  return f.visuals?.length && timeRangeParameterPair(f) === undefined
    ? {}
    : { control: FilterControlType.DATE_TIME_PICKER };
}

/**
 * What every refusal that the date-range work wrote or reworded calls a filter that may carry no `column`, so none prints `undefined`
 * and no two name one filter differently: the refusals of a range end, of a parameter or a value on a TimeRange filter, of a Time,
 * Numeric or RelativeDate filter that needs a value, of a filter control that needs a title, of the parameter types in the filter
 * builder, of an end with no control and no default in the family builder, and the multi-dataset structure refusal.
 *
 * A multi-dataset filter reads no `column`: its title names the unified column and, without one, the first column it maps (the datasets
 * taken in key order) does, which is how the filter builder names it. Any other filter is named by its column, else its title, else its
 * OR group. Anything left, an empty string included, is named by a generic phrase. An OR group with a stray `datasets` map is named as
 * an OR group, since it reads no map. No caller reaches the OR group name at present: an OR group is refused for its own settings
 * first, a value on a Time or a TimeRange kind included, and it is never asked for a value, so the name stays as the last resort for a
 * refusal that may name one. The other refusals of this file still name `f.column`.
 */
export function filterLocator(f: FilterSpec): string {
  if (f.datasets && !f.orGroup) {
    const datasetNames = Object.keys(f.datasets).sort();
    return f.title || f.datasets[datasetNames[0]] || '(no column)';
  }
  return f.column || f.title || f.orGroup || '(no column)';
}

/**
 * What a filter that is no single-column filter cannot carry. A multi-dataset filter takes no range end under any filterType, and an
 * OR group is written as its sheet-level filter alone, so a setting beside it would declare a parameter or a control that nothing reads.
 * Each is refused for its structure, before the kind of the filter is read, and the one refusal names everything the spec sets that
 * the structure cannot carry. The author who removes what it names meets no second refusal for the same structure, and is never sent
 * to set a kind that the next refusal then rules out.
 */
function validateStructure(f: FilterSpec): void {
  const ends = RANGE_END_MEMBERS.filter((member) => f[member] !== undefined);
  // An OR group reads no `datasets` map, so a range end beside one is refused as the OR group's own setting below, with everything
  // else the group drops, and not as a multi-dataset filter's.
  if (f.datasets && !f.orGroup && ends.length > 0) {
    // The filter is named as every other refusal names it: by the title that names the unified column and, without one, by the first
    // mapped column, or by the generic phrase when it maps none. In this refusal an empty title or column counts as none.
    const title = filterLocator(f);
    // A filter of another kind has no time range to declare per dataset until it is a TimeRange filter, so it is told both rules at
    // once: the next refusal, in either order of the two changes, would be this one's other half. The same goes for the title that a
    // multi-dataset filter must carry and the pair then refuses: the filter the author is sent to declare takes none.
    const timeRange = f.filterType === FilterType.TIME_RANGE;
    // The two ends are one range: a spec that sets one end, or a default member alone, is told which parameter the filter it is sent to
    // declare still has to bind, since that filter is refused for the end that is missing. A spec that sets the whole pair is sent to
    // declare it once per dataset and has nothing to remove, and one that sets part of it may also drop what it set.
    const declare = `declare the parameter-bound time range as a single-dataset ${timeRange ? '' : 'TimeRange '}filter${f.title ? ' without its title' : ''}${bindAlso(f, ', and')}`;
    const remove = `remove ${ends.length === 1 ? 'it' : 'them'}`;
    const remedy = timeRange
      ? unsetEndParameters(f).length === 0
        ? `; ${declare}`
        : `; ${remove}, or ${declare}`
      : `, and only a TimeRange filter binds its range ends to parameters; ${remove}, or ${declare}`;
    throw new Error(
      `Multi-dataset filter '${title}': ${listNames(ends)} cannot be set with 'datasets'${remedy} (identical declarations across datasets share one group)`,
    );
  }
  if (f.orGroup) {
    // The settings the group would drop, in the order the refusal names them. A value is one on a Time or a TimeRange kind: Time
    // carries one, and TimeRange refuses one by name. filterTime adds no picker to a group, so a value that it accepted would be
    // dropped without a word, and
    // the completeness check of the Time kind skips an OR group (below), so no group is ever asked for a value. On another kind a
    // top-level value is accepted, as it was.
    const dropped: string[] = [];
    if (f.control !== undefined) {
      dropped.push('control');
    }
    if (f.parameter !== undefined) {
      dropped.push('parameter');
    }
    if (f.visuals?.length) {
      dropped.push('visuals');
    }
    if (
      (f.filterType === FilterType.TIME_RANGE || f.filterType === FilterType.TIME) &&
      f.value !== undefined
    ) {
      dropped.push('value');
    }
    dropped.push(...ends);
    if (dropped.length > 0) {
      const settings =
        dropped.length === 1
          ? `${dropped[0]} is a per-filter setting`
          : 'these are per-filter settings';
      throw new Error(
        `OR group '${f.orGroup}' cannot carry ${listNames(dropped)}: an OR group is sheet-level, and ${settings} that would be dropped`,
      );
    }
  }
}

/**
 * The refusals of the four range-end members: rangeMinParameter, rangeMaxParameter and their two default
 * expressions. validateStructure has run first, so a multi-dataset filter and an OR group are refused for their structure and not
 * for the kind they would default to. The rest run ahead of the kind-specific checks, so a pair that is misplaced or half given is
 * named for what it is and not for whichever later check it would trip.
 */
function validateRangeEndMembers(f: FilterSpec): void {
  const min = f.rangeMinParameter;
  const max = f.rangeMaxParameter;
  const kind = f.filterType ?? FilterType.CATEGORY;
  const on = filterLocator(f);
  for (const member of RANGE_END_MEMBERS) {
    if (f[member] !== undefined && kind !== FilterType.TIME_RANGE) {
      // The author is sent to a TimeRange filter, which binds both ends or neither: a spec that sets one end, or a default member
      // alone, is told which parameter to bind as well.
      throw new Error(
        `A ${kind} filter on '${on}' cannot carry ${member}: only a TimeRange filter binds its range ends to parameters${bindAlso(f, ';')}`,
      );
    }
  }
  if (kind !== FilterType.TIME_RANGE) {
    return;
  }
  if ((min === undefined) !== (max === undefined)) {
    const given = min === undefined ? 'rangeMaxParameter' : 'rangeMinParameter';
    const missing = min === undefined ? 'rangeMinParameter' : 'rangeMaxParameter';
    throw new Error(
      `A TimeRange filter on '${on}' binds ${given} without ${missing}: the two ends are one range, so bind both or neither`,
    );
  }
  // Each end names a parameter, and a parameter declaration holds letters and digits only (CFQ-PARAMS-002, which is also the
  // pattern the dashboard schema gives the Parameter member of a time-range value). The names are checked where they are given:
  // an empty name would count as a bound end here and as an unbound one wherever a control or a default is looked for.
  for (const [member, name] of [
    ['rangeMinParameter', min],
    ['rangeMaxParameter', max],
  ] as const) {
    if (name !== undefined && !DECLARABLE_PARAMETER_NAME.test(name)) {
      throw new Error(
        `A TimeRange filter on '${on}' binds ${member} to ${JSON.stringify(name)}, which must match ${DECLARABLE_PARAMETER_NAME.source}, the pattern CFQ-PARAMS-002 requires of a declared parameter name`,
      );
    }
  }
  if (min !== undefined && min === max) {
    throw new Error(
      `A TimeRange filter on '${on}' binds both ends to parameter '${min}': a range whose two ends read one parameter selects a single instant, so bind two distinct parameters (or use a Time filter)`,
    );
  }
  for (const [defaultMember, parameterMember] of [
    ['rangeMinDefaultExpression', 'rangeMinParameter'],
    ['rangeMaxDefaultExpression', 'rangeMaxParameter'],
  ] as const) {
    if (f[defaultMember] !== undefined && f[parameterMember] === undefined) {
      // Both parameters are unset here, since one end alone was refused above, and a filter that binds one binds the other.
      throw new Error(
        `A TimeRange filter on '${on}' sets ${defaultMember}, which is read only with ${parameterMember}${bindAlso(f, ';')}`,
      );
    }
  }
  // The pair writes no filter control, so nothing reads a title: each of its two date pickers is titled by the controlTitle of a
  // declaration of its end that carries a control or, when none does, by the end's name. A title set beside the pair would be dropped
  // without a word. A declaration of an end that holds no default takes the default of the filter's member for that end, and keeps its
  // control, its title and its sheets, so for a filter that sets such a member the advice says so, and the filter that sets a title
  // and its defaults, rewritten as the text says, builds with them. In these refusals an empty title is none, as it is in every other
  // refusal that names a filter (validateStructure and filterLocator).
  //
  // A pair that carries a defaultExpression and a title is refused once for both, since each is dropped by the same pair and the
  // author who fixes the first would meet the second. The defaults the first fix gives each end are the members the declaration of the
  // end then takes, so the advice for the title names both of them.
  if (min !== undefined && (f.defaultExpression !== undefined || f.title)) {
    const refused: string[] = [];
    const steps: string[] = [];
    if (f.defaultExpression !== undefined) {
      refused.push('defaultExpression');
      steps.push(
        'give each end its default with rangeMinDefaultExpression and rangeMaxDefaultExpression',
      );
    }
    if (f.title) {
      const members = (['rangeMinDefaultExpression', 'rangeMaxDefaultExpression'] as const).filter(
        (member) => f[member] !== undefined || f.defaultExpression !== undefined,
      );
      const taken =
        members.length === 0
          ? ''
          : `; a declaration with no default of its own takes the filter's ${members.join(' and ')} for that end`;
      // The pair's pickers sit on the sheets that the filter's `sheets` and `controlSheets` both allow, and a declaration that carries
      // a control and leaves `sheets` unset puts it on every sheet, so a filter that names sheets sends its sheets along to the declaration.
      const pickerSheets =
        f.sheets !== undefined && f.controlSheets !== undefined
          ? f.sheets.filter((sheet) => f.controlSheets!.includes(sheet))
          : (f.controlSheets ?? f.sheets);
      const placed =
        pickerSheets === undefined || pickerSheets.length === 0
          ? ''
          : `, and name ${JSON.stringify(pickerSheets)} in its sheets, the sheets of the filter's pickers, since a declaration that names none puts its control on every sheet`;
      refused.push('title');
      steps.push(
        `it writes no filter control, so a title would be dropped; to title an end's date picker, declare that parameter as a DATETIME parameter with a control and a controlTitle${placed}${taken}`,
      );
    }
    throw new Error(
      `A TimeRange filter on '${on}' bound to a parameter pair cannot carry ${refused.join(' or ')}: ${steps.join('; ')}`,
    );
  }
}

export function validateFilterSpec(f: FilterSpec): void {
  // A multi-dataset filter with no dataset in its map reads no column of any dataset. The dashboard build refused it with this text, but
  // only for a dataset it built, so a filter on any other dataset was accepted, and an untitled one that the build did reach in the
  // calculated-field layer failed there with a TypeError. An OR group reads no column of its map, here or in any builder path (it is
  // written as its sheet-level filter, and multiDatasetFilterTransforms skips it), so a map beside one, empty or not, is left alone by
  // every check of a multi-dataset filter below; only its keys are read, by the checks of `nullLabels`.
  if (!f.orGroup && f.datasets && Object.keys(f.datasets).length === 0) {
    throw new Error(
      "Multi-dataset filter requires 'datasets': the map is empty, so the filter reads no column of any dataset; map each dataset to its column (a filter over several datasets also needs a 'title'), or delete the filter",
    );
  }
  if (!f.column && !f.datasets && !f.orGroup) {
    throw new Error("Filter requires either 'column', 'datasets', or 'orGroup'");
  }
  // The structure and range-end refusals run first, ahead of the checks of a multi-dataset spec, its title included: such a filter takes
  // no range end, so the author is told that before being asked for a title for a filter that has to be declared again, once per dataset.
  validateStructure(f);
  validateRangeEndMembers(f);
  // The unified column is named from the title. Without one the name would come from whichever mapped
  // column is read first, and a reader that picks another one points at a field nothing creates.
  if (f.datasets && !f.orGroup && Object.keys(f.datasets).length > 1 && !f.title) {
    throw new Error(
      `Multi-dataset filter over ${JSON.stringify(Object.keys(f.datasets).sort())} requires a 'title': it names the unified column the datasets share`,
    );
  }
  // A mapped column is refused when it holds a brace, and a null label when it holds a quote, a brace or a backslash, although the
  // expression writers can write each of them now (filterKeyExpression writes a brace in a name escaped, and Lit.strValue writes a
  // quote and a backslash escaped and a brace as it is). The refusals date from before that, and they stay on purpose: this change
  // widens what the grammar reads and writes, not what a filter spec may name. The messages say so. The writers
  // (filterKeyExpression, orGroupCalculatedField) still escape any text they are given, so a caller that builds an expression
  // without a spec is safe too. An OR group reads none of the columns it maps, so its map is not checked. Its `nullLabels` keep the checks
  // below, which are the ones they had: no builder reads a label of a group, and an author who sets one is still told when it names no
  // dataset of the map or holds a character the labels refuse, as before.
  for (const ds of f.orGroup ? [] : Object.keys(f.datasets ?? {}).sort()) {
    const column = f.datasets![ds];
    if (!column || /[{}]/.test(column)) {
      throw new Error(
        `datasets['${ds}'] = ${JSON.stringify(column)} must be a non-empty column name holding neither { nor } (a filter spec takes plain column names only, although an expression can write a name that holds a brace)`,
      );
    }
  }
  if (f.nullLabels) {
    if (!f.datasets) {
      throw new Error("nullLabels requires 'datasets' (multi-dataset filters only)");
    }
    const unknown = Object.keys(f.nullLabels)
      .filter((k) => !Object.hasOwn(f.datasets!, k))
      .sort();
    if (unknown.length) {
      throw new Error(
        `nullLabels names datasets that are not keys of 'datasets': ${JSON.stringify(unknown)}`,
      );
    }
    for (const [ds, label] of Object.entries(f.nullLabels)) {
      if (!label || /['{}\\]/.test(label)) {
        throw new Error(
          `nullLabels['${ds}'] = ${JSON.stringify(label)} must be non-empty and contain none of ' { } \\ (a filter spec takes plain labels only, although a string literal can hold each of them)`,
        );
      }
    }
  }
  if (f.nullOption !== undefined && f.filterType !== FilterType.NUMERIC_RANGE) {
    throw new Error(
      `nullOption is only supported on NumericRange filters, not ${f.filterType ?? FilterType.CATEGORY}`,
    );
  }
  // An incomplete spec is refused rather than completed: a Numeric filter with no value would hide
  // every record where the value differs from a made-up default, and a Time filter with neither
  // value nor parameter has nothing to compare to and would be dropped without a trace. An OR group is neither: it is written as its
  // sheet-level filter alone, whatever kind the helper that declared it forces, so it is never asked for a value or a parameter, which
  // it would then refuse as its own setting (a parameter, and a value on a Time kind, above).
  if (
    !f.orGroup &&
    f.filterType === FilterType.NUMERIC &&
    f.numericValue === undefined &&
    f.parameter === undefined
  ) {
    throw new Error(`Numeric filter on '${filterLocator(f)}' needs numericValue or parameter`);
  }
  if (
    !f.orGroup &&
    f.filterType === FilterType.TIME &&
    f.value === undefined &&
    f.parameter === undefined
  ) {
    throw new Error(`Time filter on '${filterLocator(f)}' needs value or parameter`);
  }
  // A relative date window has no neutral length: a made-up one would hide every older row.
  if (!f.orGroup && f.filterType === FilterType.RELATIVE_DATE && f.relativeValue === undefined) {
    throw new Error(`Relative date filter on '${filterLocator(f)}' needs relativeValue`);
  }
  // This library writes a filter control only for a filter whose group applies to every visual of its sheets: whether the service
  // takes a filter control, or a filter's default control, on a group scoped to selected visuals is not confirmed against it. A
  // parameter-bound filter (one `parameter`, or a TimeRange filter's two range-end parameters) writes no filter control, so its
  // control is a parameter control and the filter keeps its visual scope.
  if (f.visuals?.length && f.control && !isParameterBound(f)) {
    throw new Error(
      `Filter on '${filterLocator(f)}': visuals and control cannot be set together; a filter control is written only for a filter that applies to every visual of its sheets. Drop the control or the visuals. (filterTime and filterTimeRange add their date picker control to a filter that names visuals only when it binds a range's two end parameters, which this one does not, so a control seen here was passed by the caller.)`,
    );
  }
  for (const sub of f.filters ?? []) {
    if (sub.parameter) {
      throw new Error(
        `OR group '${f.orGroup}': sub-filter on column '${sub.column}' sets parameter '${sub.parameter}', which no reader of a sub-filter uses. Put the parameter on a top-level filter.`,
      );
    }
    for (const member of RANGE_END_MEMBERS) {
      if (sub[member] !== undefined) {
        throw new Error(
          `OR group '${f.orGroup}': sub-filter on column '${sub.column}' sets ${member} '${sub[member]}', which no reader of a sub-filter uses. Put the range-end parameters on a top-level TimeRange filter${bindAlso(sub, ', and')}.`,
        );
      }
    }
    const kind = sub.filterType ?? FilterType.CATEGORY;
    if (kind !== FilterType.CATEGORY && kind !== FilterType.NUMERIC) {
      throw new Error(
        `OR group '${f.orGroup}': sub-filter on column '${sub.column}' has filterType '${kind}'; an OR group takes Category or Numeric sub-filters only, so a value, range or window of another type would be dropped.`,
      );
    }
    if (kind !== FilterType.CATEGORY && sub.match !== undefined) {
      throw new Error(
        `OR group '${f.orGroup}': sub-filter on column '${sub.column}' has filterType '${kind}' and sets match '${sub.match}'; match applies to Category sub-filters only, and a Numeric sub-filter always renders as an equality.`,
      );
    }
    if (
      kind === FilterType.CATEGORY &&
      sub.match !== undefined &&
      sub.match !== CategoryFilterMatchOperator.CONTAINS &&
      sub.match !== CategoryFilterMatchOperator.DOES_NOT_CONTAIN
    ) {
      throw new Error(
        `OR group '${f.orGroup}': sub-filter on column '${sub.column}' sets match '${sub.match}', which an OR group cannot express; only CONTAINS and DOES_NOT_CONTAIN are supported.`,
      );
    }
    if (sub.filterType === FilterType.NUMERIC && sub.numericValue === undefined) {
      throw new Error(
        `OR group '${f.orGroup}': numeric sub-filter on column '${sub.column}' needs numericValue`,
      );
    }
  }
  const kind = f.filterType ?? FilterType.CATEGORY;
  if (kind === FilterType.TIME_RANGE) {
    for (const member of ['parameter', 'value'] as const) {
      if (f[member] !== undefined) {
        // A parameter is what an author reaches for to read a range from one, so its refusal says which members do that. A value is
        // no parameter, a pair given beside the parameter has been set already, and a multi-dataset filter refuses the pair. The hint
        // is built from the spec: the pair refuses a defaultExpression and a title, and this loop refuses a value next, so a spec that
        // sets any of them is told what to do with it too, and following the hint never leads into the refusal behind it. The default
        // is given to each end, and the wording is the pair's own refusal of a defaultExpression.
        let pairHint = '';
        if (
          member === 'parameter' &&
          f.rangeMinParameter === undefined &&
          f.datasets === undefined
        ) {
          const steps = ['set rangeMinParameter and rangeMaxParameter'];
          if (f.defaultExpression !== undefined) {
            steps.push(
              'giving each end its default with rangeMinDefaultExpression and rangeMaxDefaultExpression in place of defaultExpression',
            );
          }
          if (f.title) {
            steps.push('without title');
          }
          if (f.value !== undefined) {
            steps.push('without value');
          }
          pairHint = `. To read the two ends from parameters, ${steps.join(', ')}`;
        }
        // A value is dropped, and the filter that is left carries the control the viewer sets its range in. A filter control needs a
        // title (below), so the filter that has a control and no title is told to take one, or the author who drops the value as told
        // meets that refusal next.
        const titleHint =
          member === 'value' && f.control !== undefined && !f.title && !isParameterBound(f)
            ? '. Drop the value and give the filter a title, which its control needs'
            : '';
        throw new Error(
          `A TimeRange filter on '${filterLocator(f)}' cannot carry a ${member}: a TIME_RANGE filter takes no parameter or value, and the viewer sets its range in the control${pairHint}${titleHint}`,
        );
      }
    }
  }
  if (kind === FilterType.NUMERIC_RANGE && f.parameter !== undefined) {
    throw new Error(
      `A NumericRange filter on '${f.column}' cannot carry a parameter: its two ends are rangeMin and rangeMax, and a single parameter cannot bind both`,
    );
  }
  if (kind === FilterType.RELATIVE_DATE && f.parameter !== undefined) {
    throw new Error(
      `A RelativeDate filter on '${f.column}' cannot carry a parameter: it takes relativeValue, not a parameter`,
    );
  }
  // A parameter-bound filter writes no default control; its parameter control must suit the parameter the
  // filter kind makes (DATETIME for a Time filter, INTEGER or DECIMAL for a Numeric one, a declared type for a
  // Category one, DATETIME for each end of a TimeRange pair), so a date picker never sits over a string parameter and a list
  // never over a date one.
  if (f.control && isParameterBound(f) && !f.orGroup) {
    const admitted = PARAMETER_CONTROLS_FOR_TYPE[kind];
    if (admitted && !admitted.includes(f.control)) {
      throw new Error(
        `A ${kind} filter on '${f.column}' cannot bind a ${controlName(f.control)} parameter control; one of: ${admitted.map(controlName).join(', ')}`,
      );
    }
  }
  if (f.control && !isParameterBound(f) && !f.orGroup) {
    const admitted = FILTER_CONTROLS_FOR_TYPE[kind];
    if (admitted && !admitted.includes(f.control)) {
      throw new Error(
        `A ${kind} filter cannot carry a ${controlName(f.control)} control; one of: ${admitted.map(controlName).join(', ')}`,
      );
    }
    if (
      f.control === FilterControlType.SLIDER &&
      (f.rangeMin === undefined || f.rangeMax === undefined)
    ) {
      throw new Error(
        `A Slider control needs both rangeMin and rangeMax (filter on '${f.column}'): they size the slider`,
      );
    }
    if (f.control === FilterControlType.SLIDER && !(f.rangeMin! < f.rangeMax!)) {
      throw new Error(
        `A Slider control needs rangeMin below rangeMax (filter on '${f.column}', rangeMin ${f.rangeMin}, rangeMax ${f.rangeMax}): the slider's step is a hundredth of their difference`,
      );
    }
  }
  if (f.sourceDataDate && !f.parameter) {
    throw new Error("sourceDataDate filter requires 'parameter'");
  }
  if (f.control && !f.title && !isParameterBound(f)) {
    throw new Error(
      `Filter with control='${f.control}' requires a 'title' for display (column=${filterLocator(f)})`,
    );
  }
  for (const expression of [
    f.defaultExpression,
    f.rangeMinDefaultExpression,
    f.rangeMaxDefaultExpression,
  ]) {
    if (expression !== undefined) {
      RollingDate.check(expression);
    }
  }
}

const QS_TO_COLUMN: Partial<Record<QsType, ColumnType>> = {
  [QsType.STRING]: ColumnType.STRING,
  [QsType.INTEGER]: ColumnType.INTEGER,
  [QsType.DECIMAL]: ColumnType.DECIMAL,
  [QsType.DATETIME]: ColumnType.DATETIME,
};
const COLUMN_TO_QS: Record<ColumnType, QsType> = {
  [ColumnType.STRING]: QsType.STRING,
  [ColumnType.INTEGER]: QsType.INTEGER,
  [ColumnType.DECIMAL]: QsType.DECIMAL,
  [ColumnType.DATETIME]: QsType.DATETIME,
};

function snake(s: string): string {
  return s.toLowerCase().replace(/ /g, '_').replace(/-/g, '_').replace(/[()]/g, '');
}

/**
 * A deep copy of plain data (arrays, string-keyed objects, primitives), which is what every
 * DatasetDefinition member holds; `clone()` runs every element through it. `undefined` members
 * are kept as they are (copying through JSON would drop them).
 */
function deepCopy<T>(v: T): T {
  if (Array.isArray(v)) {
    return v.map(deepCopy) as unknown as T;
  }
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, deepCopy(x)]),
    ) as T;
  }
  return v;
}

/**
 * One field as the lookup tiers see it: the raw name it is emitted under, its friendly name (a
 * label) and the FieldRef a lookup returns. File-internal.
 */
interface Entry {
  readonly raw: string;
  readonly friendly: string;
  readonly ref: FieldRef;
}

/** The dashboard-facing dataset: columns by name, calculated fields, filters, parameters, and typed field references for the visuals. */
export class DatasetDefinition {
  public readonly name: string;
  public readonly title: string;
  public readonly identifier: string;
  private readonly cols: ColumnDef[] = [];
  private readonly joined: ColumnDef[] = [];
  private readonly calc: CalculatedFieldDef[] = [];
  private readonly dsCalc: CalculatedFieldDef[] = [];
  private readonly external: CalculatedFieldDef[] = [];
  private readonly flt: FilterSpec[] = [];
  private readonly prm: ParameterSpec[] = [];
  private readonly reasons: string[] = [];

  constructor(props: DatasetDefinitionProps) {
    this.name = props.name;
    this.title = props.title || props.name;
    this.identifier = props.identifier ?? props.name;
  }

  /**
   * A deep copy of every member: columns, joined columns, calculated fields, dataset calculated
   * fields, external fields, filters (their nested `filters`, `datasets` and `nullLabels`
   * included), parameters (their `valuesFrom` and `values` included) and N/A reasons, each element
   * copied through `deepCopy`, so no object or array is shared by reference with the original and
   * a mutation of the clone reaches nothing. Every member is plain data (strings, numbers,
   * booleans, enum strings, arrays and string-keyed structs; an Expr is rendered to its string
   * before it is stored), which is what `deepCopy` walks. A dashboard builder injects a
   * dashboard's fields into a clone, never into the registered dataset.
   */
  public clone(): DatasetDefinition {
    const c = new DatasetDefinition({
      name: this.name,
      title: this.title,
      identifier: this.identifier,
    });
    c.cols.push(...this.cols.map(deepCopy));
    c.joined.push(...this.joined.map(deepCopy));
    c.calc.push(...this.calc.map(deepCopy));
    c.dsCalc.push(...this.dsCalc.map(deepCopy));
    c.external.push(...this.external.map(deepCopy));
    c.flt.push(...this.flt.map(deepCopy));
    c.prm.push(...this.prm.map(deepCopy));
    c.reasons.push(...this.reasons);
    return c;
  }

  public column(spec: ColumnDef): DatasetDefinition {
    // Any non-empty name: warehouse and ORM columns carry spaces, ligatures and emoji, so an
    // identifier rule would refuse real schemas.
    if (!spec.name.trim()) {
      throw new Error(`Dataset '${this.name}': column name must be non-empty`);
    }
    if (!spec.friendlyName.trim() || !spec.description.trim()) {
      throw new Error(
        `Dataset '${this.name}': column '${spec.name}' needs a non-empty friendlyName and description`,
      );
    }
    if (this.cols.some((c) => c.name === spec.name)) {
      throw new Error(`Dataset '${this.name}': column '${spec.name}' is declared twice`);
    }
    // The keys are checked over the existing fields plus the candidate before anything is pushed,
    // so a refused column leaves the dataset as it was.
    this.fieldMap(this.columnEntry(spec, false));
    this.cols.push(deepCopy(spec));
    return this;
  }

  /** Every column of a TableSchema, friendly name = name, description = description or name, role from `roles` else MEASURE for INTEGER and DECIMAL, DIMENSION otherwise. */
  public columnsFromSchema(
    table: TableSchema,
    roles: Record<string, DataRole> = {},
  ): DatasetDefinition {
    for (const c of table.columns) {
      const columnType = QS_TO_COLUMN[c.qsType];
      if (!columnType) {
        throw new Error(
          `Dataset '${this.name}': column '${c.name}' has type ${c.qsType}, which has no dashboard column type; declare it with column() and a cast`,
        );
      }
      const role =
        roles[c.name] ??
        (columnType === ColumnType.INTEGER || columnType === ColumnType.DECIMAL
          ? DataRole.MEASURE
          : DataRole.DIMENSION);
      this.column({
        name: c.name,
        columnType,
        friendlyName: c.name,
        dataRole: role,
        description: c.description || c.name,
      });
    }
    return this;
  }

  /**
   * A column another dataset contributes through a join, registered under its own name, the one
   * the joined dataset outputs it as (by convention `<column>_<dataset>`). A name that repeats a
   * column's, or an earlier joined column's, is refused: it would appear twice in
   * columnSchemas() and field() could name only one of them.
   */
  public joinedColumn(spec: ColumnDef): DatasetDefinition {
    if (!spec.name.trim()) {
      throw new Error(`Dataset '${this.name}': joined column name must be non-empty`);
    }
    if (!spec.friendlyName.trim() || !spec.description.trim()) {
      throw new Error(
        `Dataset '${this.name}': joined column '${spec.name}' needs a non-empty friendlyName and description`,
      );
    }
    if ([...this.cols, ...this.joined].some((c) => c.name === spec.name)) {
      throw new Error(
        `Dataset '${this.name}': joined column '${spec.name}' repeats the name of a column already declared; a joined column is registered under its own output name, so give it the name the join outputs it as (by convention <column>_<dataset>)`,
      );
    }
    const joined = { ...deepCopy(spec), isJoined: true };
    this.fieldMap(this.columnEntry(joined, true));
    this.joined.push(joined);
    return this;
  }

  public calculatedField(
    name: string,
    expression: Expr,
    opts: CalculatedFieldOptions,
  ): DatasetDefinition {
    const d = this.calcDef(name, expression, opts);
    this.fieldMap(this.calcEntry(d));
    this.calc.push(d);
    return this;
  }

  /** A dataset-level calculated field (a CreateColumnsOperation in the dataset); it exists before the dashboard's fields. */
  public datasetCalculatedField(
    name: string,
    expression: Expr,
    opts: CalculatedFieldOptions,
  ): DatasetDefinition {
    const d = this.calcDef(name, expression, opts);
    this.fieldMap(this.calcEntry(d));
    this.dsCalc.push(d);
    return this;
  }

  /**
   * A dashboard-level field that resolves to this dataset, registered so `field(name)` finds it.
   * Skipped only when a field of that raw name exists already: a friendly name is a label and
   * blocks nothing, so the field's own name then holds the lookup key and the label yields it.
   */
  public addExternalCalculatedField(spec: CalculatedFieldDef): DatasetDefinition {
    if (!this.rawNames().has(spec.name)) {
      const d = deepCopy(spec);
      this.fieldMap(this.calcEntry(d));
      this.external.push(d);
    }
    return this;
  }

  /** The names this dataset's fields are emitted under: columns, joined columns, calculated fields, dataset calculated fields and injected external fields. */
  private rawNames(): Set<string> {
    return new Set(
      [...this.cols, ...this.joined, ...this.calc, ...this.dsCalc, ...this.external].map(
        (c) => c.name,
      ),
    );
  }

  private calcDef(
    name: string,
    expression: Expr,
    opts: CalculatedFieldOptions,
  ): CalculatedFieldDef {
    const explain = expression.explain();
    const latex = expression.latex();
    return {
      name,
      expression: expression.render(),
      friendlyName: opts.friendlyName,
      format: opts.format,
      columnType: opts.columnType,
      dataRole: opts.dataRole,
      description: opts.description,
      datasetSource: opts.datasetSource,
      explain: explain ?? undefined,
      latex: latex ?? undefined,
    };
  }

  public filterColumn(f: FilterSpec): DatasetDefinition {
    return this.addFilter({
      filterType: FilterType.CATEGORY,
      match: CategoryFilterMatchOperator.CONTAINS,
      multiSelect: true,
      ...f,
    });
  }

  public filterTime(f: FilterSpec): DatasetDefinition {
    return this.addFilter({
      ...defaultDatePicker(f),
      ...f,
      filterType: FilterType.TIME,
    });
  }

  public filterTimeRange(f: FilterSpec): DatasetDefinition {
    return this.addFilter({
      ...defaultDatePicker(f),
      ...f,
      filterType: FilterType.TIME_RANGE,
    });
  }

  public filterRelativeDate(f: FilterSpec): DatasetDefinition {
    return this.addFilter({
      relativeType: RelativeDateType.LAST,
      relativeValue: 30,
      granularity: TimeGranularity.DAY,
      ...f,
      filterType: FilterType.RELATIVE_DATE,
    });
  }

  private addFilter(f: FilterSpec): DatasetDefinition {
    validateFilterSpec(f);
    this.flt.push(deepCopy(f));
    return this;
  }

  public parameter(p: ParameterSpec): DatasetDefinition {
    const full = { paramType: ParameterType.STRING, ...deepCopy(p) };
    validateParameterSpec(full);
    this.prm.push(full);
    return this;
  }

  /** A reason N/A appears in this dataset's fields, shown in the overview banner. */
  public naReason(reason: string): DatasetDefinition {
    this.reasons.push(reason);
    return this;
  }

  private columnEntry(c: ColumnDef, joined: boolean): Entry {
    return {
      raw: c.name,
      friendly: c.friendlyName,
      ref: new FieldRef({
        name: c.name,
        colType: c.columnType,
        dataRole: c.dataRole,
        datasetSource: this.identifier,
        formatHint: c.format,
        rawName: c.name,
        datasetName: this.name,
        semantic: c.semantic,
        isJoined: joined,
      }),
    };
  }

  private calcEntry(cf: CalculatedFieldDef): Entry {
    return {
      raw: cf.name,
      friendly: cf.friendlyName,
      ref: new FieldRef({
        name: cf.name,
        colType: cf.columnType ?? ColumnType.DECIMAL,
        dataRole: cf.dataRole ?? DataRole.MEASURE,
        datasetSource: this.identifier,
        formatHint: cf.format,
        rawName: cf.name,
        datasetName: this.name,
      }),
    };
  }

  /**
   * Lookup keys, in three tiers: every field's raw name first (the name it is emitted under; a
   * raw name is never shadowed, whatever the registration order), then the friendly names, then
   * the snake-cased friendly names. A key a higher tier already holds is left to it, so
   * `field('cost')` finds the column named cost even when an earlier column is labeled cost.
   *
   * Two fields of one name are refused eagerly, where the second is declared: the name is what
   * each is emitted under, so the service would refuse them too. A key two fields claim in a
   * label tier (two labeled alike, two labels that snake-case to one string, a joined column
   * labeled like a main column) is not refused at declaration: `friendlyName` is a display label,
   * and `columnsFromSchema()` sets it to the raw name, so an eager refusal would block a schema
   * with columns `Order Date` and `order-date` (both snake-case to `order_date`, neither a raw
   * name) that the user has no way to relabel. Such a key is recorded as ambiguous, with the raw
   * names that claim it; `field()` refuses it only when asked for it, naming them, and
   * `hasField()` reads it as absent. Each claimant stays reachable by its own name.
   *
   * The FieldRef found carries the raw name as `name` (and `rawName`), because that is the column
   * the dataset outputs and the only name a field well, filter or expression may reference; the
   * friendly name is a display label. With `candidate` the map is built over the existing fields
   * plus it, which is how every registration method checks before it pushes; without it the map
   * holds the dataset's current keys.
   */
  private fieldMap(candidate?: Entry): Map<string, FieldRef | string[]> {
    const entries: Entry[] = [
      ...this.cols.map((c) => this.columnEntry(c, false)),
      ...[...this.calc, ...this.dsCalc, ...this.external].map((cf) => this.calcEntry(cf)),
      ...this.joined.map((c) => this.columnEntry(c, true)),
    ];
    if (candidate) {
      entries.push(candidate);
    }
    const m = new Map<string, FieldRef | string[]>();
    const tier = (eager: boolean, keyOf: (e: Entry) => string): void => {
      const claimants = new Map<string, Entry[]>(); // key to the entries that claim it in this tier, in registration order
      for (const e of entries) {
        const key = keyOf(e);
        const list = claimants.get(key);
        if (list) {
          list.push(e);
        } else {
          claimants.set(key, [e]);
        }
      }
      for (const [key, es] of claimants) {
        if (m.has(key)) {
          continue; // a higher tier holds the key (a raw name, or a friendly name over its snake-cased form): it wins, and this key stays a label
        }
        if (es.length === 1) {
          m.set(key, es[0].ref);
          continue;
        }
        if (eager) {
          throw new Error(
            `Dataset '${this.name}': two fields are named '${key}'; a column, joined column or calculated field is emitted under its name, so the names must differ`,
          );
        }
        m.set(
          key,
          es.map((e) => e.raw),
        ); // ambiguous: field(key) refuses, naming these; hasField(key) is false; each claimant is still reachable by its raw name
      }
    };
    tier(true, (e) => e.raw);
    tier(false, (e) => e.friendly);
    tier(false, (e) => snake(e.friendly));
    return m;
  }

  public hasField(name: string): boolean {
    return this.fieldMap().get(name) instanceof FieldRef;
  }

  /** A typed reference by raw name, friendly name or snake-cased friendly name (raw names first); the reference it carries is the raw name. A label-tier key two fields claim is refused here, naming them. */
  public field(name: string): FieldRef {
    const ref = this.fieldMap().get(name);
    if (Array.isArray(ref)) {
      throw new Error(
        `Dataset '${this.name}': '${name}' is ambiguous: it is the friendly name, or the snake-cased friendly name, of ${ref.map((r) => `'${r}'`).join(' and ')}; name the field by its own name, or give one of them a distinct friendlyName`,
      );
    }
    if (!ref) {
      const known = [...this.rawNames()].sort();
      throw new Error(
        `Dataset '${this.name}' has no column '${name}'. Known columns: ${JSON.stringify(known.slice(0, 20))}${known.length > 20 ? '...' : ''}`,
      );
    }
    return ref;
  }

  public param(name: string): ParameterRef {
    const p = this.prm.find((x) => x.name === name);
    if (!p) {
      throw new Error(
        `No parameter named '${name}'. Available: ${JSON.stringify(this.prm.map((x) => x.name).sort())}`,
      );
    }
    return new ParameterRef({
      name: p.name,
      paramType: p.paramType,
      defaultValue: p.defaultValue,
      valuesFrom: p.valuesFrom,
      control: p.control,
      multiSelect: effectiveMulti(p),
    });
  }

  /** The ColumnSchema list (columns by their output names, the raw names; the type member is qsType) for TypeInference and the rule engine. */
  public columnSchemas(): ColumnSchema[] {
    return [
      ...this.cols.map((c) => ({
        name: c.name,
        qsType: COLUMN_TO_QS[c.columnType],
        description: c.description,
      })),
      ...this.joined.map((c) => ({
        name: c.name,
        qsType: COLUMN_TO_QS[c.columnType],
        description: c.description,
      })),
      ...this.dsCalc.map((c) => ({
        name: c.name,
        qsType: COLUMN_TO_QS[c.columnType ?? ColumnType.DECIMAL],
        description: c.description,
      })),
    ];
  }

  /**
   * The entries the formula widget shows: the calculated fields that carry LaTeX.
   *
   * @deprecated Nothing calls it: the formula payload reads the same fields from the dataset spec (see FormulaPayload.toBody),
   * so the widget's data never passes through here. It stays one release as an alias and is then removed.
   */
  public exportFormulaTable(): FormulaRow[] {
    return this.calc
      .filter((cf) => cf.latex)
      .map((cf) => ({
        id: cf.name,
        name: cf.friendlyName,
        rowType: 'Calculated',
        dataRole: cf.dataRole ?? DataRole.MEASURE,
        description: cf.description ?? '',
        latex: cf.latex!,
        format: cf.format ?? '',
      }));
  }

  /**
   * Refuse a calculated field that reads a reference this dataset cannot resolve. A `{reference}`
   * resolves when it is an output column name (a column's, joined column's or dataset calculated
   * field's raw name) or another calculated field's name, the name it is emitted under. A friendly
   * name does not resolve: it is a display label, and the dataset outputs no column of that name.
   * A field whose reference cannot resolve would be dropped, and so would every field built on it;
   * this refuses instead, naming each.
   */
  public checkCalculatedFieldReferences(): void {
    const available = new Set([
      ...this.columnSchemas().map((c) => c.name),
      ...this.calc.map((c) => c.name),
    ]);
    const problems: string[] = [];
    for (const cf of this.calc) {
      const bad = ExpressionTokens.columnReferences(cf.expression).filter((r) => !available.has(r));
      if (bad.length) {
        problems.push(
          `'${cf.name}' reads ${[...new Set(bad)].map((b) => `{${escapeName(b)}}`).join(', ')}`,
        );
      }
    }
    if (problems.length) {
      throw new Error(
        `Dataset '${this.name}': ${problems.length} calculated field(s) read a reference the dataset cannot resolve: ${problems.join('; ')}. A calculated field resolves references against its own dataset only; name a column, joined column or calculated field of this dataset by its name (never its friendly name, which is a display label).`,
      );
    }
  }

  /**
   * @internal The filters declared so far, copied, read with no validation: `toSpec()` refuses a dataset that has no column yet, and a
   * reader that only needs to know which parameters the filters bind (the family builder, naming the dashboards that read a
   * declaration) must not be stopped by a dataset that only another dashboard uses and that is still a draft. Not a public member:
   * `_`-prefixed and stripped from the jsii assembly.
   */
  public get _filters(): FilterSpec[] {
    return this.flt.map(deepCopy);
  }

  /** The dashboard half as a spec (named toSpec, never build: jsii forbids a member named build). */
  public toSpec(): DatasetSpec {
    if (!this.cols.length) {
      throw new Error(`Dataset '${this.name}' requires at least one column`);
    }
    return {
      name: this.name,
      title: this.title,
      identifier: this.identifier,
      columns: this.cols.map(deepCopy),
      joinedColumns: this.joined.map(deepCopy),
      calculatedFields: this.calc.map(deepCopy),
      datasetCalculatedFields: this.dsCalc.map(deepCopy),
      filters: this.flt.map(deepCopy),
      parameters: this.prm.map(deepCopy),
      naReasons: [...this.reasons],
    };
  }
}
