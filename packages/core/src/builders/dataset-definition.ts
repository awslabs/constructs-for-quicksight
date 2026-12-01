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
 * DateTimePicker, Dropdown and List. Only the kinds that can bind a parameter appear: a TimeRange, a
 * NumericRange and a RelativeDate filter take none, and validateFilterSpec refuses one first.
 */
const PARAMETER_CONTROLS_FOR_TYPE: Readonly<
  Partial<Record<FilterType, readonly FilterControlType[]>>
> = {
  [FilterType.CATEGORY]: [FilterControlType.DROPDOWN, FilterControlType.LIST],
  [FilterType.NUMERIC]: [FilterControlType.DROPDOWN, FilterControlType.LIST],
  [FilterType.TIME]: [FilterControlType.DATE_TIME_PICKER],
};

/** The enum member name of a control type (`SLIDER` for `Slider`), which is how the docs and errors name it. */
function controlName(c: FilterControlType): string {
  return Object.entries(FilterControlType).find(([, v]) => v === c)?.[0] ?? String(c);
}

export interface FilterSpec {
  readonly column?: string;
  readonly filterType?: FilterType;
  readonly control?: FilterControlType;
  /** Sheet keys the data effect applies to; undefined means all sheets. */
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
   * Multi-dataset filter: dataset name to the column it filters there (a non-empty name holding no brace). A filter spec is
   * deliberately stricter than the expression writer: `Field` can write a name that holds a brace, and a spec still refuses one.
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
  /** Sheet keys that show the control, independent of `sheets`. */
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

export function validateFilterSpec(f: FilterSpec): void {
  if (!f.column && !f.datasets && !f.orGroup) {
    throw new Error("Filter requires either 'column', 'datasets', or 'orGroup'");
  }
  // The unified column is named from the title. Without one the name would come from whichever mapped
  // column is read first, and a reader that picks another one points at a field nothing creates.
  if (f.datasets && Object.keys(f.datasets).length > 1 && !f.title) {
    throw new Error(
      `Multi-dataset filter over ${JSON.stringify(Object.keys(f.datasets).sort())} requires a 'title': it names the unified column the datasets share`,
    );
  }
  // A mapped column is refused when it holds a brace, and a null label when it holds a quote, a brace or a backslash, although the
  // expression writers can write each of them now (filterKeyExpression writes a brace in a name escaped, and Lit.strValue writes a
  // quote and a backslash escaped and a brace as it is). The refusals date from before that, and they stay on purpose: this change
  // widens what the grammar reads and writes, not what a filter spec may name. The messages say so. The writers
  // (filterKeyExpression, orGroupCalculatedField) still escape any text they are given, so a caller that builds an expression
  // without a spec is safe too.
  for (const ds of Object.keys(f.datasets ?? {}).sort()) {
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
  // value nor parameter has nothing to compare to and would be dropped without a trace.
  if (
    f.filterType === FilterType.NUMERIC &&
    f.numericValue === undefined &&
    f.parameter === undefined
  ) {
    throw new Error(`Numeric filter on '${f.column}' needs numericValue or parameter`);
  }
  if (f.filterType === FilterType.TIME && f.value === undefined && f.parameter === undefined) {
    throw new Error(`Time filter on '${f.column}' needs value or parameter`);
  }
  // A relative date window has no neutral length: a made-up one would hide every older row.
  if (f.filterType === FilterType.RELATIVE_DATE && f.relativeValue === undefined) {
    throw new Error(`Relative date filter on '${f.column}' needs relativeValue`);
  }
  // A filter with a control stays on every sheet, so the service cannot also scope it to selected visuals.
  if (f.visuals?.length && f.control && !f.parameter) {
    throw new Error(
      `Filter on '${f.column}': visuals and control cannot be set together; a filter with a control applies on every sheet. Drop the control or the visuals. (filterTime and filterTimeRange add their date picker control only when visuals is unset, so a control seen here was passed by the caller.)`,
    );
  }
  for (const sub of f.filters ?? []) {
    if (sub.parameter) {
      throw new Error(
        `OR group '${f.orGroup}': sub-filter on column '${sub.column}' sets parameter '${sub.parameter}', which no reader of a sub-filter uses. Put the parameter on a top-level filter.`,
      );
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
  if (f.orGroup) {
    for (const member of ['control', 'parameter', 'visuals'] as const) {
      if (member === 'visuals' ? f.visuals?.length : f[member] !== undefined) {
        throw new Error(
          `OR group '${f.orGroup}' cannot carry ${member}: an OR group is sheet-level, and ${member} is a per-filter setting that would be dropped`,
        );
      }
    }
  }
  const kind = f.filterType ?? FilterType.CATEGORY;
  if (kind === FilterType.TIME_RANGE) {
    for (const member of ['parameter', 'value'] as const) {
      if (f[member] !== undefined) {
        throw new Error(
          `A TimeRange filter on '${f.column}' cannot carry a ${member}: a TIME_RANGE filter takes no parameter or value, and the viewer sets its range in the control`,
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
  // Category one), so a date picker never sits over a string parameter and a list never over a date one.
  if (f.control && f.parameter && !f.orGroup) {
    const admitted = PARAMETER_CONTROLS_FOR_TYPE[kind];
    if (admitted && !admitted.includes(f.control)) {
      throw new Error(
        `A ${kind} filter on '${f.column}' cannot bind a ${controlName(f.control)} parameter control; one of: ${admitted.map(controlName).join(', ')}`,
      );
    }
  }
  if (f.control && !f.parameter && !f.orGroup) {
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
  if (f.control && !f.title && !f.parameter) {
    throw new Error(
      `Filter with control='${f.control}' requires a 'title' for display (column=${f.column})`,
    );
  }
  if (f.defaultExpression !== undefined) {
    RollingDate.check(f.defaultExpression);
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
      ...(f.visuals?.length ? {} : { control: FilterControlType.DATE_TIME_PICKER }),
      ...f,
      filterType: FilterType.TIME,
    });
  }

  public filterTimeRange(f: FilterSpec): DatasetDefinition {
    return this.addFilter({
      ...(f.visuals?.length ? {} : { control: FilterControlType.DATE_TIME_PICKER }),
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
