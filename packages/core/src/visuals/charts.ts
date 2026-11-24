// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  AxisBinding,
  BarChartOrientation,
  BarsArrangement,
  ColumnHierarchy,
  DataLabelOverlap,
  DimensionField,
  FieldSortOptions,
  ItemsLimitConfiguration,
  LegendPosition,
  LineChartLineStyle,
  LineChartType,
  MeasureField,
  OtherCategories,
  ReferenceLine,
  ScrollBarOptions,
  SelectedTooltipType,
  SeriesItem,
  SimpleNumericalAggregationFunction,
  SortDirection,
  TooltipOptions,
  TooltipTitleType,
  Visibility,
  Visual,
  VisualPalette,
  VisualTitleLabelOptions,
} from '../generated';
import { ColumnType, FieldAgg } from '../builders/field-ref';
import {
  QsVisual,
  SheetContext,
  TooltipFieldSpec,
  columnId,
  dimensionField,
  measureField,
  numericTail,
  requirePixelLength,
  subtitleProp,
  titleProp,
  tooltipItem,
} from './base';

/** A scrollbar's visible range in percent. The names are chosen here because `from` is a reserved word in some jsii languages (the generated PercentVisibleRange spells it fromProp). */
export interface PercentRange {
  readonly fromPercent: number;
  readonly toPercent: number;
}

export function chartTitle(title: string): VisualTitleLabelOptions {
  return titleProp(title);
}
/** The field id of a value: its own fieldId when it carries one, else the column with the well's suffix and the visual's. */
export function valueFieldId(v: FieldAgg, valueSuffix: string, suffix: string): string {
  return v.fieldId ?? `${v.column}.${valueSuffix}.${suffix}`;
}
/** The name a by-column prop (sortBy, a tooltip field) uses for a value: its fieldId when it carries one, else its column. */
export function valueName(v: FieldAgg): string {
  return v.fieldId ?? v.column;
}
export function buildValueFields(
  datasetId: string,
  values: FieldAgg[],
  suffix: string,
  valueSuffix: string = 'val',
): MeasureField[] {
  return values.map((v) => measureField(datasetId, v, valueFieldId(v, valueSuffix, suffix)));
}

/** One name a by-column prop can use, and the well it names. */
export interface WellName {
  readonly name: string;
  readonly well: string;
}
/** The names of a chart's wells: the category, every value group (the key names the well, such as 'value'), the colors column. */
export function chartWells(
  categoryColumn: string,
  valueGroups: Record<string, FieldAgg[]>,
  colorsColumn?: string,
): WellName[] {
  const wells: WellName[] = [{ name: categoryColumn, well: 'category' }];
  for (const [well, values] of Object.entries(valueGroups)) {
    for (const v of values) {
      wells.push({ name: valueName(v), well });
    }
  }
  if (colorsColumn) {
    wells.push({ name: colorsColumn, well: 'color' });
  }
  return wells;
}
/**
 * Refuses two entries of one value group over one column unless each carries its own fieldId (they would build one
 * field id twice, and the service rejects that at deploy), an empty fieldId, and a fieldId two entries share.
 * `label` names the visual in the message, kind first.
 */
export function requireDistinctValues(
  label: string,
  valueGroups: Record<string, FieldAgg[]>,
): void {
  const explicit = new Set<string>();
  for (const [role, values] of Object.entries(valueGroups)) {
    const byColumn = new Map<string, FieldAgg[]>();
    for (const v of values) {
      if (v.fieldId === '') {
        throw new Error(
          `${label}: ${role}: column '${v.column}' has an empty fieldId; give it a name or omit it`,
        );
      }
      if (v.fieldId !== undefined) {
        if (explicit.has(v.fieldId)) {
          throw new Error(
            `${label}: ${role}: fieldId '${v.fieldId}' is used by more than one entry; give each entry its own fieldId`,
          );
        }
        explicit.add(v.fieldId);
      }
      byColumn.set(v.column, [...(byColumn.get(v.column) ?? []), v]);
    }
    for (const [column, entries] of byColumn) {
      if (entries.length > 1 && entries.some((e) => e.fieldId === undefined)) {
        throw new Error(
          `${label}: ${role}: column '${column}' appears twice; give each entry a fieldId`,
        );
      }
    }
  }
}
/**
 * Refuses a by-column name that more than one well carries: the lookup would otherwise return whichever well was
 * written last. A value that carries a fieldId is named by it, so the fieldId is the way out.
 */
export function requireUnambiguousName(
  label: string,
  role: string,
  name: string,
  wells: WellName[],
): void {
  const hits = wells.filter((w) => w.name === name).map((w) => w.well);
  if (hits.length > 1) {
    const both = hits.map((h) => `a ${h}`).join(' and ');
    throw new Error(`${label}: ${role} '${name}' is both ${both}; name the field id`);
  }
}
/** Refuses a colors column that is also a value column: the color dimension and the measure would share one name. */
export function requireColorsNotAValue(
  label: string,
  colorsColumn: string | undefined,
  wells: WellName[],
): void {
  if (colorsColumn === undefined) {
    return;
  }
  const clash = wells.find(
    (w) => w.name === colorsColumn && w.well !== 'color' && w.well !== 'category',
  );
  if (clash) {
    throw new Error(
      `${label}: colorsColumn '${colorsColumn}' is also a ${clash.well}; name the field id of the ${clash.well}`,
    );
  }
}
/** Refuses an item limit that is not a positive integer (a limit of 0 or less, or a fraction, passes synth and fails at deploy). */
export function requirePositiveInteger(
  label: string,
  prop: string,
  value: number | undefined,
): void {
  if (value !== undefined && !(Number.isInteger(value) && value > 0)) {
    throw new Error(`${label}: ${prop} must be a positive integer, got ${value}`);
  }
}
/** Refuses a value that is not a member of a generated string enum. */
export function requireEnumMember(
  label: string,
  prop: string,
  value: string | undefined,
  members: string[],
): void {
  if (value !== undefined && !members.includes(value)) {
    throw new Error(`${label}: ${prop} '${value}' is not one of ${JSON.stringify(members)}`);
  }
}
export function buildCategoryField(
  datasetId: string,
  column: string,
  isDate: boolean,
  granularity: string,
  suffix: string,
  colType: ColumnType = ColumnType.STRING,
): { field: DimensionField; fieldId: string } {
  const fieldId = `${column}.${isDate ? 'cat' : 'grp'}.${suffix}`;
  const kind = isDate
    ? ColumnType.DATETIME
    : colType === ColumnType.INTEGER || colType === ColumnType.DECIMAL
      ? colType
      : ColumnType.STRING;
  return { field: dimensionField(datasetId, column, kind, fieldId, granularity), fieldId };
}
/**
 * Whether the category is a date and which column type builds its dimension. An explicit categoryColumnType decides
 * (DATETIME is a date, INTEGER and DECIMAL are numeric, STRING is categorical), and the older isCategoricalCategory
 * flag may not contradict it. Without a type, the flag decides and `defaultIsDate` applies when the flag is absent.
 * `label` names the visual in the message, kind first.
 */
export function resolveCategoryKind(
  label: string,
  categoryColumnType: ColumnType | undefined,
  isCategoricalCategory: boolean | undefined,
  defaultIsDate: boolean,
): { isDate: boolean; colType: ColumnType } {
  if (categoryColumnType === undefined) {
    const isDate = isCategoricalCategory === undefined ? defaultIsDate : !isCategoricalCategory;
    return { isDate, colType: ColumnType.STRING };
  }
  const isDate = categoryColumnType === ColumnType.DATETIME;
  if (isCategoricalCategory !== undefined && isCategoricalCategory === isDate) {
    throw new Error(
      `${label}: categoryColumnType ${categoryColumnType} contradicts isCategoricalCategory ${isCategoricalCategory}; drop isCategoricalCategory`,
    );
  }
  return { isDate, colType: categoryColumnType };
}
export function buildColorField(
  datasetId: string,
  column: string,
  colType: ColumnType,
  fieldId: string,
): DimensionField {
  const kind =
    colType === ColumnType.INTEGER || colType === ColumnType.DECIMAL ? colType : ColumnType.STRING;
  return dimensionField(datasetId, column, kind, fieldId);
}
export interface SortItemsOptions {
  readonly sortBy?: string;
  readonly sortDir: SortDirection;
  readonly suffix: string;
  readonly datasetId?: string;
  readonly sortColumn?: string;
  readonly sortAgg?: string;
  /** Column name to field id over every well of the visual; sortBy names one of them (the constructor's requireWellColumn refused any other). */
  readonly fieldIds: Record<string, string>;
  /** Names the visual in an error message. */
  readonly title?: string;
}
/**
 * The field id of a well column the constructor already passed through requireWellColumn, the one wells check. The
 * lookup cannot miss for a checked name, so an absent entry is an internal error (the fieldIds map and the
 * constructor's fieldNames disagree), not a second refusal.
 */
function wellFieldId(
  fieldIds: Record<string, string>,
  name: string,
  slot: string,
  title: string = 'chart',
): string {
  const id = fieldIds[name];
  if (id === undefined) {
    throw new Error(
      `${title}: internal error: ${slot} '${name}' passed requireWellColumn but no well built a field id for it`,
    );
  }
  return id;
}
// Read once from the generated enum, the one list of simple numerical aggregations.
const SIMPLE_NUMERICAL_AGGREGATIONS: string[] = Object.values(SimpleNumericalAggregationFunction);
/**
 * The constructor-time check of a chart's sort props, the one body QsBarChart and QsWaterfall share. `title` names the
 * visual in a message, kind first (`QsWaterfall 'Bridge'`); `sortBy` is undefined when the caller passed none. It
 * refuses sortBy together with sortColumn (two different sorts), a sortColumn without a sortAgg or the reverse, an
 * empty sortColumn, and a sortAgg that is not a simple numerical aggregation.
 */
export function validateColumnSort(
  title: string,
  sortBy: string | undefined,
  sortColumn: string | undefined,
  sortAgg: string | undefined,
): void {
  if (sortBy !== undefined && sortColumn !== undefined) {
    throw new Error(`${title}: sortBy and sortColumn are two different sorts; pass one of them.`);
  }
  if ((sortColumn === undefined) !== (sortAgg === undefined) || sortColumn === '') {
    throw new Error(
      `${title}: sortColumn and sortAgg go together (sortColumn=${JSON.stringify(sortColumn)}, sortAgg=${JSON.stringify(sortAgg)}).`,
    );
  }
  if (sortAgg !== undefined && !SIMPLE_NUMERICAL_AGGREGATIONS.includes(sortAgg)) {
    throw new Error(
      `${title}: sortAgg '${sortAgg}' is not one of ${JSON.stringify(SIMPLE_NUMERICAL_AGGREGATIONS.slice().sort())}.`,
    );
  }
}
/**
 * A ColumnSort when sortColumn and sortAgg are given, else a FieldSort by the well's field id, else nothing. Pure
 * construction: the constructor has already run validateColumnSort and requireWellColumn, so a sort over a column in
 * no well, or a sortAgg outside the enum, never reaches this function.
 */
export function buildSortItems(o: SortItemsOptions): FieldSortOptions[] {
  if (o.sortColumn !== undefined && o.datasetId !== undefined && o.sortAgg !== undefined) {
    return [
      {
        columnSort: {
          sortBy: columnId(o.datasetId, o.sortColumn),
          direction: o.sortDir,
          aggregationFunction: {
            numericalAggregationFunction: {
              simpleNumericalAggregation: o.sortAgg as SimpleNumericalAggregationFunction,
            },
          },
        },
      },
    ];
  }
  if (o.sortBy) {
    return [
      {
        fieldSort: {
          fieldId: wellFieldId(o.fieldIds, o.sortBy, 'sortBy', o.title),
          direction: o.sortDir,
        },
      },
    ];
  }
  return [];
}
export function collectFieldIds(
  categoryColumn: string,
  catFid: string,
  values: FieldAgg[],
  suffix: string,
  valueSuffix: string = 'val',
  colorsColumn?: string,
): Record<string, string> {
  const ids: Record<string, string> = { [categoryColumn]: catFid };
  for (const v of values) {
    ids[valueName(v)] = valueFieldId(v, valueSuffix, suffix);
  }
  if (colorsColumn) {
    ids[colorsColumn] = `${colorsColumn}.color.${suffix}`;
  }
  return ids;
}
export function buildScrollbar(range?: PercentRange): ScrollBarOptions | undefined {
  return range
    ? {
        visibility: Visibility.VISIBLE,
        visibleRange: { percentRange: { fromProp: range.fromPercent, to: range.toPercent } },
      }
    : undefined;
}
/** Tooltip items over the visual's wells. Each spec's `fieldId` is a column name the constructor has passed through requireWellColumn; it is resolved here to the well's field id. */
export function buildTooltip(
  fields: TooltipFieldSpec[] | undefined,
  fieldIds: Record<string, string>,
  type: SelectedTooltipType = SelectedTooltipType.BASIC,
  title: string = 'chart',
): TooltipOptions {
  if (!fields?.length) {
    return { tooltipVisibility: Visibility.VISIBLE };
  }
  const items = fields.map((f) =>
    tooltipItem(f, wellFieldId(fieldIds, f.fieldId, 'tooltip field', title)),
  );
  return {
    tooltipVisibility: Visibility.VISIBLE,
    selectedTooltipType: type,
    fieldBasedTooltip: {
      aggregationVisibility: Visibility.HIDDEN,
      tooltipTitleType: TooltipTitleType.PRIMARY_VALUE,
      tooltipFields: items,
    },
  };
}
export function dateHierarchy(column: string): ColumnHierarchy[] {
  return [{ dateTimeHierarchy: { hierarchyId: column } }];
}

const HEX_COLOR = /^#[A-F0-9]{6}$/; // the service accepts uppercase hex only
const PIXEL_LENGTH = /^\d+(\.\d+)?px$/; // a pixel length such as 2px
function hexColorMessage(color: string): string {
  return `color '${color}' must match #RRGGBB with uppercase hex digits; lowercase hex fails at deploy, not at synth.`;
}

export interface SeriesOptions {
  readonly lineStyle?: LineChartLineStyle;
  readonly color?: string;
  readonly width?: string;
}
function validateSeriesOptions(
  series: Record<string, SeriesOptions> | undefined,
  colorsColumn: string | undefined,
  title: string,
): void {
  if (!series) {
    return;
  }
  if (!colorsColumn) {
    throw new Error(
      `QsLineChart '${title}': seriesOptions keys are data values of the Colors dimension, so colorsColumn is required when seriesOptions is passed.`,
    );
  }
  for (const [name, o] of Object.entries(series)) {
    if (o.lineStyle === undefined && o.color === undefined && o.width === undefined) {
      throw new Error(
        `QsLineChart '${title}' series '${name}': empty seriesOptions entry asks for nothing; give at least one of color, lineStyle, width or drop the key.`,
      );
    }
    if (o.color !== undefined && !HEX_COLOR.test(o.color)) {
      throw new Error(`QsLineChart '${title}' series '${name}': ${hexColorMessage(o.color)}`);
    }
    if (o.width !== undefined && !PIXEL_LENGTH.test(o.width)) {
      throw new Error(
        `QsLineChart '${title}' series '${name}': width '${o.width}' must be a string of pixels such as '2px' or '1.5px'.`,
      );
    }
  }
}
function buildSeriesItems(
  series: Record<string, SeriesOptions> | undefined,
  colorsFieldId: string,
): { items?: SeriesItem[]; palette?: VisualPalette } {
  if (!series) {
    return {};
  }
  const items: SeriesItem[] = [];
  const colors: { element: { fieldId: string; fieldValue: string }; color: string }[] = [];
  for (const [name, o] of Object.entries(series)) {
    if (o.lineStyle !== undefined || o.width !== undefined) {
      items.push({
        dataFieldSeriesItem: {
          axisBinding: AxisBinding.PRIMARY_YAXIS,
          fieldId: colorsFieldId,
          fieldValue: name,
          settings: { lineStyleSettings: { lineStyle: o.lineStyle, lineWidth: o.width } },
        },
      });
    }
    if (o.color !== undefined) {
      colors.push({ element: { fieldId: colorsFieldId, fieldValue: name }, color: o.color });
    }
  }
  return {
    items: items.length ? items : undefined,
    palette: colors.length ? { colorMap: colors } : undefined,
  };
}

export interface QsLineChartProps {
  readonly title: string;
  readonly datasetId: string;
  /** X axis column; a date unless isCategoricalCategory. */
  readonly categoryColumn: string;
  readonly values: FieldAgg[];
  /** Column to sort the category axis by (category or a value); '' for no sort. */
  readonly sortBy: string;
  readonly categoryGranularity?: string;
  readonly fieldSuffix?: string;
  readonly lineType?: LineChartType;
  readonly colorsColumn?: string;
  readonly colorsColumnType?: ColumnType;
  readonly showDataLabels?: boolean;
  readonly scrollbarRange?: PercentRange;
  readonly sortDir?: SortDirection;
  readonly legendWidth?: string;
  readonly tooltipFields?: TooltipFieldSpec[];
  readonly tooltipType?: SelectedTooltipType;
  readonly isCategoricalCategory?: boolean;
  readonly subtitle?: string;
  /** Per-series styling keyed by a data value of the Colors dimension (requires colorsColumn). */
  readonly seriesOptions?: Record<string, SeriesOptions>;
  readonly visualId?: string;
}
export class QsLineChart extends QsVisual {
  private readonly p: QsLineChartProps;
  constructor(props: QsLineChartProps) {
    const wells = chartWells(props.categoryColumn, { value: props.values }, props.colorsColumn);
    super(
      props.datasetId,
      'QsLineChart',
      wells.map((w) => w.name),
      props.visualId,
    );
    const label = `QsLineChart '${props.title}'`;
    if (props.legendWidth !== undefined) {
      requirePixelLength(label, 'legendWidth', props.legendWidth);
    }
    requireDistinctValues(label, { values: props.values });
    requireColorsNotAValue(label, props.colorsColumn, wells);
    if (props.sortBy) {
      this.requireWellColumn('sortBy', props.sortBy, props.title);
      requireUnambiguousName(label, 'sortBy', props.sortBy, wells);
    }
    for (const t of props.tooltipFields ?? []) {
      this.requireWellColumn('tooltip field', t.fieldId, props.title);
      requireUnambiguousName(label, 'tooltip field', t.fieldId, wells);
    }
    validateSeriesOptions(props.seriesOptions, props.colorsColumn, props.title);
    this.p = props;
  }
  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = p.fieldSuffix || numericTail(this.visualId);
    const isDate = !p.isCategoricalCategory;
    const cat = buildCategoryField(
      this.datasetId,
      p.categoryColumn,
      isDate,
      p.categoryGranularity ?? 'WEEK',
      suffix,
    );
    const colorFid = `${p.colorsColumn}.color.${suffix}`;
    const colors = p.colorsColumn
      ? [
          buildColorField(
            this.datasetId,
            p.colorsColumn,
            p.colorsColumnType ?? ColumnType.STRING,
            colorFid,
          ),
        ]
      : [];
    const ids = collectFieldIds(
      p.categoryColumn,
      cat.fieldId,
      p.values,
      suffix,
      'val',
      p.colorsColumn,
    );
    const sort = buildSortItems({
      sortBy: p.sortBy,
      sortDir: p.sortDir ?? SortDirection.DESC,
      suffix,
      fieldIds: ids,
      title: `QsLineChart '${p.title}'`,
    });
    const series = buildSeriesItems(p.seriesOptions, colorFid);
    return {
      lineChartVisual: {
        visualId: this.visualId,
        title: chartTitle(p.title),
        subtitle: subtitleProp(p.subtitle),
        chartConfiguration: {
          fieldWells: {
            lineChartAggregatedFieldWells: {
              category: [cat.field],
              values: buildValueFields(this.datasetId, p.values, suffix),
              colors,
            },
          },
          sortConfiguration: sort.length ? { categorySort: sort } : undefined,
          dataLabels: { visibility: p.showDataLabels ? Visibility.VISIBLE : Visibility.HIDDEN },
          tooltip: buildTooltip(p.tooltipFields, ids, p.tooltipType, `QsLineChart '${p.title}'`),
          typeProp: p.lineType && p.lineType !== LineChartType.LINE ? p.lineType : undefined,
          legend: {
            visibility: Visibility.VISIBLE,
            position: LegendPosition.BOTTOM,
            width: p.legendWidth,
          },
          xAxisDisplayOptions: p.scrollbarRange
            ? { scrollbarOptions: buildScrollbar(p.scrollbarRange) }
            : undefined,
          series: series.items,
          visualPalette: series.palette,
        },
        actions: [],
        columnHierarchies: isDate ? dateHierarchy(p.categoryColumn) : [],
      },
    };
  }
}

export interface QsBarChartProps {
  readonly title: string;
  readonly datasetId: string;
  readonly categoryColumn: string;
  readonly values: FieldAgg[];
  /** FieldSort by a well column; '' for none. Exclusive with sortColumn. */
  readonly sortBy: string;
  readonly orientation?: BarChartOrientation;
  readonly fieldSuffix?: string;
  readonly barsArrangement?: BarsArrangement;
  readonly colorsColumn?: string;
  readonly colorsColumnType?: ColumnType;
  readonly showDataLabels?: boolean;
  readonly scrollbarRange?: PercentRange;
  /** Category value to #RRGGBB color through the visual palette. */
  readonly colorMap?: Record<string, string>;
  readonly sortDir?: SortDirection;
  readonly isDateCategory?: boolean;
  readonly categoryGranularity?: string;
  readonly legendWidth?: string;
  readonly tooltipFields?: TooltipFieldSpec[];
  readonly tooltipType?: SelectedTooltipType;
  /** ColumnSort on a dataset column aggregated with sortAgg (the column need not be in the wells). */
  readonly sortColumn?: string;
  readonly sortAgg?: string;
  readonly categoryItemsLimit?: OtherCategories;
  /** Show only the first N categories in sort order; the rest are excluded unless categoryItemsLimit is INCLUDE. */
  readonly categoryItemsMax?: number;
  readonly colorItemsLimit?: OtherCategories;
  readonly smallMultiplesLimit?: OtherCategories;
  readonly dataLabelsOverlap?: DataLabelOverlap;
  readonly visualId?: string;
}
export class QsBarChart extends QsVisual {
  private readonly p: QsBarChartProps;
  constructor(props: QsBarChartProps) {
    const wells = chartWells(props.categoryColumn, { value: props.values }, props.colorsColumn);
    super(
      props.datasetId,
      'QsBarChart',
      wells.map((w) => w.name),
      props.visualId,
    );
    const label = `QsBarChart '${props.title}'`;
    if (props.legendWidth !== undefined) {
      requirePixelLength(label, 'legendWidth', props.legendWidth);
    }
    requireDistinctValues(label, { values: props.values });
    requireColorsNotAValue(label, props.colorsColumn, wells);
    if (props.colorsColumn && props.values.length > 1) {
      throw new Error(
        `QsBarChart '${props.title}': when colorsColumn is set, at most one values entry is allowed (got ${props.values.length}). The service rejects multiple values with a color dimension.`,
      );
    }
    // '' means no FieldSort; sortColumn is a ColumnSort over any dataset column and is not a well lookup
    validateColumnSort(label, props.sortBy || undefined, props.sortColumn, props.sortAgg);
    if (props.sortBy) {
      this.requireWellColumn('sortBy', props.sortBy, props.title);
      requireUnambiguousName(label, 'sortBy', props.sortBy, wells);
    }
    for (const t of props.tooltipFields ?? []) {
      this.requireWellColumn('tooltip field', t.fieldId, props.title);
      requireUnambiguousName(label, 'tooltip field', t.fieldId, wells);
    }
    if (props.colorMap) {
      if (props.values.length < 1 && !props.colorsColumn) {
        throw new Error(
          `${label}: colorMap needs a values entry or a colorsColumn to key the palette on`,
        );
      }
      for (const [value, color] of Object.entries(props.colorMap)) {
        if (!HEX_COLOR.test(color)) {
          throw new Error(`${label} colorMap '${value}': ${hexColorMessage(color)}`);
        }
      }
    }
    const otherCategories: string[] = Object.values(OtherCategories);
    requirePositiveInteger(label, 'categoryItemsMax', props.categoryItemsMax);
    requireEnumMember(label, 'categoryItemsLimit', props.categoryItemsLimit, otherCategories);
    requireEnumMember(label, 'colorItemsLimit', props.colorItemsLimit, otherCategories);
    requireEnumMember(label, 'smallMultiplesLimit', props.smallMultiplesLimit, otherCategories);
    this.p = props;
  }
  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = p.fieldSuffix || numericTail(this.visualId);
    const cat = buildCategoryField(
      this.datasetId,
      p.categoryColumn,
      p.isDateCategory ?? false,
      p.categoryGranularity ?? 'WEEK',
      suffix,
    );
    const colorFid = `${p.colorsColumn}.color.${suffix}`;
    const colors = p.colorsColumn
      ? [
          buildColorField(
            this.datasetId,
            p.colorsColumn,
            p.colorsColumnType ?? ColumnType.STRING,
            colorFid,
          ),
        ]
      : [];
    const ids = collectFieldIds(
      p.categoryColumn,
      cat.fieldId,
      p.values,
      suffix,
      'val',
      p.colorsColumn,
    );
    const sort = buildSortItems({
      sortBy: p.sortBy,
      sortDir: p.sortDir ?? SortDirection.DESC,
      suffix,
      datasetId: this.datasetId,
      sortColumn: p.sortColumn,
      sortAgg: p.sortAgg,
      fieldIds: ids,
      title: `QsBarChart '${p.title}'`,
    });
    let categoryLimit: ItemsLimitConfiguration | undefined;
    if (p.categoryItemsMax !== undefined) {
      categoryLimit = {
        itemsLimit: p.categoryItemsMax,
        otherCategories: p.categoryItemsLimit ?? OtherCategories.EXCLUDE,
      };
    } else if (p.categoryItemsLimit) {
      categoryLimit = { otherCategories: p.categoryItemsLimit };
    }
    let palette: VisualPalette | undefined;
    if (p.colorMap) {
      const paletteFid = p.colorsColumn ? colorFid : valueFieldId(p.values[0], 'val', suffix);
      palette = {
        colorMap: Object.entries(p.colorMap).map(([value, color]) => ({
          element: { fieldId: paletteFid, fieldValue: value },
          color,
        })),
      };
    }
    const hasSort = sort.length || categoryLimit || p.colorItemsLimit || p.smallMultiplesLimit;
    return {
      barChartVisual: {
        visualId: this.visualId,
        title: chartTitle(p.title),
        subtitle: { visibility: Visibility.VISIBLE },
        chartConfiguration: {
          fieldWells: {
            barChartAggregatedFieldWells: {
              category: [cat.field],
              values: buildValueFields(this.datasetId, p.values, suffix),
              colors,
            },
          },
          sortConfiguration: hasSort
            ? {
                categorySort: sort.length ? sort : undefined,
                categoryItemsLimit: categoryLimit,
                colorItemsLimit: p.colorItemsLimit
                  ? { otherCategories: p.colorItemsLimit }
                  : undefined,
                smallMultiplesLimitConfiguration: p.smallMultiplesLimit
                  ? { otherCategories: p.smallMultiplesLimit }
                  : undefined,
              }
            : undefined,
          orientation: p.orientation ?? BarChartOrientation.VERTICAL,
          dataLabels: {
            visibility: p.showDataLabels ? Visibility.VISIBLE : Visibility.HIDDEN,
            overlap: p.dataLabelsOverlap,
          },
          tooltip: buildTooltip(p.tooltipFields, ids, p.tooltipType, `QsBarChart '${p.title}'`),
          barsArrangement: p.barsArrangement,
          legend: {
            visibility: Visibility.VISIBLE,
            position: LegendPosition.BOTTOM,
            width: p.legendWidth,
          },
          categoryAxis: p.scrollbarRange
            ? { scrollbarOptions: buildScrollbar(p.scrollbarRange) }
            : undefined,
          visualPalette: palette,
        },
        actions: [],
        columnHierarchies: p.isDateCategory ? dateHierarchy(p.categoryColumn) : [],
      },
    };
  }
}

export interface QsComboChartProps {
  readonly title: string;
  readonly datasetId: string;
  readonly categoryColumn: string;
  readonly barValues: FieldAgg[];
  readonly lineValues: FieldAgg[];
  readonly sortBy: string;
  readonly categoryGranularity?: string;
  readonly fieldSuffix?: string;
  readonly barsArrangement?: BarsArrangement;
  readonly colorsColumn?: string;
  readonly colorsColumnType?: ColumnType;
  /**
   * Emits `secondaryYAxisDisplayOptions` (the generated AxisDisplayOptions; this builder sets only its axisOffset).
   * It does not move a series to the secondary axis and does not set `singleAxisOptions`, which is a separate
   * member of the combo configuration that this class never writes.
   */
  readonly secondaryYAxis?: boolean;
  /** A pixel length such as '46px'; needs secondaryYAxis, and any other shape fails at deploy, not at synth. */
  readonly secondaryYAxisOffset?: string;
  readonly referenceLines?: ReferenceLine[];
  readonly legendWidth?: string;
  readonly showBarDataLabels?: boolean;
  readonly showLineDataLabels?: boolean;
  readonly sortDir?: SortDirection;
  /**
   * The category column's type: DATETIME builds a date dimension, INTEGER and DECIMAL a numeric one, STRING a
   * categorical one. Without it the category is a date (the opposite default of QsBarChart's isDateCategory).
   */
  readonly categoryColumnType?: ColumnType;
  /** Older override of the date default: true makes a STRING category. Contradicting categoryColumnType is refused. */
  readonly isCategoricalCategory?: boolean;
  readonly tooltipFields?: TooltipFieldSpec[];
  readonly tooltipType?: SelectedTooltipType;
  /** barValues and lineValues carry no per-series label, so when two series aggregate differently this is the place to say so. */
  readonly subtitle?: string;
  readonly visualId?: string;
}

/** Bars plus lines on one category axis. */
export class QsComboChart extends QsVisual {
  private readonly p: QsComboChartProps;

  constructor(props: QsComboChartProps) {
    const groups = { 'bar value': props.barValues, 'line value': props.lineValues };
    const wells = chartWells(props.categoryColumn, groups, props.colorsColumn);
    super(
      props.datasetId,
      'QsComboChart',
      wells.map((w) => w.name),
      props.visualId,
    );
    const label = `QsComboChart '${props.title}'`;
    if (props.legendWidth !== undefined) {
      requirePixelLength(label, 'legendWidth', props.legendWidth);
    }
    requireDistinctValues(label, { barValues: props.barValues, lineValues: props.lineValues });
    requireColorsNotAValue(label, props.colorsColumn, wells);
    resolveCategoryKind(label, props.categoryColumnType, props.isCategoricalCategory, true);
    if (props.secondaryYAxisOffset !== undefined) {
      if (!props.secondaryYAxis) {
        throw new Error(`${label}: secondaryYAxisOffset needs secondaryYAxis`);
      }
      if (!PIXEL_LENGTH.test(props.secondaryYAxisOffset)) {
        throw new Error(
          `${label}: secondaryYAxisOffset '${props.secondaryYAxisOffset}' must be a string of pixels such as '46px'; any other shape fails at deploy, not at synth.`,
        );
      }
    }
    if (props.colorsColumn && props.barValues.length > 1) {
      throw new Error(
        `QsComboChart '${props.title}': when colorsColumn is set, at most one barValues entry is allowed (got ${props.barValues.length}). Move extra measures to lineValues.`,
      );
    }
    if (props.sortBy) {
      this.requireWellColumn('sortBy', props.sortBy, props.title);
      requireUnambiguousName(label, 'sortBy', props.sortBy, wells);
    }
    for (const t of props.tooltipFields ?? []) {
      this.requireWellColumn('tooltip field', t.fieldId, props.title);
      requireUnambiguousName(label, 'tooltip field', t.fieldId, wells);
    }
    this.p = props;
  }

  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = p.fieldSuffix || numericTail(this.visualId);
    const { isDate, colType } = resolveCategoryKind(
      `QsComboChart '${p.title}'`,
      p.categoryColumnType,
      p.isCategoricalCategory,
      true,
    );
    const cat = buildCategoryField(
      this.datasetId,
      p.categoryColumn,
      isDate,
      p.categoryGranularity ?? 'WEEK',
      suffix,
      colType,
    );
    const colorFid = `${p.colorsColumn}.color.${suffix}`;
    const colors = p.colorsColumn
      ? [
          buildColorField(
            this.datasetId,
            p.colorsColumn,
            p.colorsColumnType ?? ColumnType.STRING,
            colorFid,
          ),
        ]
      : [];
    const ids = collectFieldIds(
      p.categoryColumn,
      cat.fieldId,
      p.barValues,
      suffix,
      'bar',
      p.colorsColumn,
    );
    for (const v of p.lineValues) {
      ids[valueName(v)] = valueFieldId(v, 'line', suffix);
    }
    const sort = buildSortItems({
      sortBy: p.sortBy,
      sortDir: p.sortDir ?? SortDirection.DESC,
      suffix,
      fieldIds: ids,
      title: `QsComboChart '${p.title}'`,
    });
    return {
      comboChartVisual: {
        visualId: this.visualId,
        title: chartTitle(p.title),
        subtitle: subtitleProp(p.subtitle),
        chartConfiguration: {
          fieldWells: {
            comboChartAggregatedFieldWells: {
              category: [cat.field],
              barValues: buildValueFields(this.datasetId, p.barValues, suffix, 'bar'),
              lineValues: buildValueFields(this.datasetId, p.lineValues, suffix, 'line'),
              colors,
            },
          },
          sortConfiguration: sort.length ? { categorySort: sort } : undefined,
          barDataLabels: {
            visibility: p.showBarDataLabels ? Visibility.VISIBLE : Visibility.HIDDEN,
          },
          lineDataLabels: {
            visibility: p.showLineDataLabels ? Visibility.VISIBLE : Visibility.HIDDEN,
          },
          tooltip: buildTooltip(p.tooltipFields, ids, p.tooltipType, `QsComboChart '${p.title}'`),
          barsArrangement: p.barsArrangement,
          legend: {
            visibility: Visibility.VISIBLE,
            position: LegendPosition.BOTTOM,
            width: p.legendWidth,
          },
          secondaryYAxisDisplayOptions: p.secondaryYAxis
            ? { axisOffset: p.secondaryYAxisOffset }
            : undefined,
          referenceLines: p.referenceLines,
        },
        actions: [],
        columnHierarchies: isDate ? dateHierarchy(p.categoryColumn) : [],
      },
    };
  }
}

export interface QsWaterfallProps {
  readonly title: string;
  readonly datasetId: string;
  /** The stage column (the console's "Category" well, the schema's `categories`); `breakdowns` stays empty. */
  readonly category: string;
  /**
   * The category column's type: DATETIME builds a date dimension (with categoryGranularity, default WEEK), INTEGER
   * and DECIMAL a numeric one. Without it the category is categorical (the opposite default of QsComboChart).
   */
  readonly categoryColumnType?: ColumnType;
  readonly categoryGranularity?: string;
  readonly value: FieldAgg;
  /** FieldSort by the category or the value column only. Exclusive with sortColumn. */
  readonly sortBy?: string;
  /** ColumnSort by any dataset column aggregated per stage with sortAgg (MIN of a per-stage constant gives the constant). */
  readonly sortColumn?: string;
  readonly sortAgg?: string;
  readonly sortDir?: SortDirection;
  /** Default true: a waterfall without its per-stage deltas is unreadable. */
  readonly dataLabels?: boolean;
  readonly totalsLabel?: string;
  readonly visualId?: string;
}

/** Waterfall chart. The service documents no default stage order, so a fixed sequence needs sortColumn and sortAgg. */
export class QsWaterfall extends QsVisual {
  private readonly p: QsWaterfallProps;

  constructor(props: QsWaterfallProps) {
    const wells = chartWells(props.category, { value: [props.value] });
    super(
      props.datasetId,
      'QsWaterfall',
      wells.map((w) => w.name),
      props.visualId,
    );
    const label = `QsWaterfall '${props.title}'`;
    const dir = props.sortDir ?? SortDirection.DESC;
    const directions = Object.values(SortDirection);
    if (!directions.includes(dir)) {
      throw new Error(
        `QsWaterfall '${props.title}': sortDir '${dir}' is not one of ${JSON.stringify(directions)}.`,
      );
    }
    requireDistinctValues(label, { value: [props.value] });
    resolveCategoryKind(label, props.categoryColumnType, undefined, false);
    validateColumnSort(label, props.sortBy, props.sortColumn, props.sortAgg);
    if (props.sortBy !== undefined) {
      // the one wells check; the hint is the remedy this class offers
      this.requireWellColumn(
        'sortBy',
        props.sortBy,
        props.title,
        'sort by any other dataset column with sortColumn and sortAgg',
      );
      requireUnambiguousName(label, 'sortBy', props.sortBy, wells);
    }
    this.p = props;
  }

  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = numericTail(this.visualId);
    const { isDate, colType } = resolveCategoryKind(
      `QsWaterfall '${p.title}'`,
      p.categoryColumnType,
      undefined,
      false,
    );
    const cat = buildCategoryField(
      this.datasetId,
      p.category,
      isDate,
      p.categoryGranularity ?? 'WEEK',
      suffix,
      colType,
    );
    const ids = collectFieldIds(p.category, cat.fieldId, [p.value], suffix);
    const sort = buildSortItems({
      sortBy: p.sortBy,
      sortDir: p.sortDir ?? SortDirection.DESC,
      suffix,
      datasetId: this.datasetId,
      sortColumn: p.sortColumn,
      sortAgg: p.sortAgg,
      fieldIds: ids,
      title: `QsWaterfall '${p.title}'`,
    });
    return {
      waterfallVisual: {
        visualId: this.visualId,
        title: chartTitle(p.title),
        subtitle: subtitleProp(),
        chartConfiguration: {
          fieldWells: {
            waterfallChartAggregatedFieldWells: {
              categories: [cat.field],
              values: buildValueFields(this.datasetId, [p.value], suffix),
              breakdowns: [],
            },
          },
          sortConfiguration: sort.length ? { categorySort: sort } : undefined,
          dataLabels: {
            visibility: (p.dataLabels ?? true) ? Visibility.VISIBLE : Visibility.HIDDEN,
          },
          waterfallChartOptions: { totalBarLabel: p.totalsLabel ?? 'Total' },
          legend: { visibility: Visibility.VISIBLE, position: LegendPosition.BOTTOM },
        },
        actions: [],
        columnHierarchies: isDate ? dateHierarchy(p.category) : [],
      },
    };
  }
}
