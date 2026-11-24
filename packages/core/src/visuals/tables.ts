// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../builders/field-ref';
import {
  DimensionField,
  FontWeightName,
  FormatConfiguration,
  HorizontalTextAlignment,
  MeasureField,
  RelativeFontSize,
  SimpleTotalAggregationFunction,
  SortDirection,
  TableConditionalFormatting,
  TableConditionalFormattingOption,
  TableFieldOption,
  TableFieldOptions,
  TableFieldWells,
  TableOrientation,
  TableTotalsPlacement,
  TableVisual,
  TextWrap,
  TotalAggregationOption,
  TransposedColumnType,
  TransposedTableOption,
  UnaggregatedField,
  Visibility,
  Visual,
  VisualCustomAction,
} from '../generated';
import {
  QsVisual,
  SheetContext,
  columnId,
  dimensionField,
  measureField,
  numericFormat,
  numericTail,
  requirePixelLength,
  stringFormat,
  subtitleProp,
  titleProp,
} from './base';

/** The total functions a total cell may use: the generated enum is the one source. */
const TOTAL_FUNCTIONS: SimpleTotalAggregationFunction[] = Object.values(
  SimpleTotalAggregationFunction,
);

export interface QsTableProps {
  readonly title: string;
  readonly datasetId: string;
  /** Dimensions, as FieldRef.dim() or FieldRef.dateDim() values. */
  readonly groupBy: FieldAgg[];
  readonly values?: FieldAgg[];
  /** Column name to sort by; resolved to the dimension's or value's field id. */
  readonly sortColumn?: string;
  readonly sortDir?: SortDirection;
  readonly sortFieldId?: string;
  /** Column name to display label. */
  readonly fieldLabels?: Record<string, string>;
  /** Column name to width such as "194px"; overrides the auto width. */
  readonly fieldWidths?: Record<string, string>;
  /** Spread equal widths over the container so no column dominates (default true). */
  readonly autoColWidths?: boolean;
  /** Rules whose `cell.fieldId` may be a column name; it is mapped to the field id. */
  readonly conditionalFormatting?: TableConditionalFormattingOption[];
  readonly pagination?: number;
  readonly orientation?: TableOrientation;
  readonly unaggregated?: boolean;
  readonly cellHeight?: number;
  readonly headerHeight?: number;
  readonly showTotals?: boolean;
  /** Value column name to the function its total cell uses; unnamed columns keep the service default. */
  readonly totalAggregations?: Record<string, SimpleTotalAggregationFunction>;
  readonly titleVisibility?: Visibility;
  readonly actions?: VisualCustomAction[];
  readonly cellAlignment?: HorizontalTextAlignment;
  readonly subtitle?: string;
  /** HORIZONTAL only: width of the leftmost label column, which per-field widths do not reach. */
  readonly rowHeaderWidth?: string;
  readonly visualId?: string;
}

/** Aggregated or unaggregated data table. */
export class QsTable extends QsVisual {
  public readonly fieldWidths: Record<string, string>;
  private readonly props: QsTableProps;
  private readonly values: FieldAgg[];
  private readonly orientation: TableOrientation;

  public constructor(props: QsTableProps) {
    super(
      props.datasetId,
      'QsTable',
      [...props.groupBy, ...(props.values ?? [])].map((e) => e.column),
      props.visualId,
    );
    this.props = props;
    this.values = props.values ?? [];
    this.fieldWidths = props.fieldWidths ?? {};
    this.orientation = props.orientation ?? TableOrientation.VERTICAL;
    if (props.rowHeaderWidth !== undefined && this.orientation !== TableOrientation.HORIZONTAL) {
      throw new Error(
        `QsTable '${props.title}': rowHeaderWidth sets a transposed table's label column; this table is ${this.orientation}`,
      );
    }
    const where = `QsTable '${props.title}'`;
    if (props.rowHeaderWidth !== undefined) {
      requirePixelLength(where, 'rowHeaderWidth', props.rowHeaderWidth);
    }
    for (const [name, width] of Object.entries(this.fieldWidths)) {
      requirePixelLength(where, `fieldWidths['${name}']`, width);
    }
    this.requireDistinctEntries('groupBy', props.groupBy);
    this.requireDistinctEntries('values', this.values);
    const explicitIds = new Set<string>();
    for (const e of this.wellEntries()) {
      if (e.fieldId !== undefined) {
        if (explicitIds.has(e.fieldId)) {
          throw new Error(
            `${where}: field id '${e.fieldId}' is used by two entries in the field wells`,
          );
        }
        explicitIds.add(e.fieldId);
      }
      // A table that is not aggregated shows the column as stored; an aggregation or a date granularity would be dropped without a word.
      if (props.unaggregated && e.agg) {
        throw new Error(
          `${where}: unaggregated tables take raw columns; '${e.column}' carries ${e.agg.toLowerCase()}()`,
        );
      }
      if (props.unaggregated && e.granularity !== undefined) {
        throw new Error(
          `${where}: unaggregated tables take raw columns; '${e.column}' carries a ${e.granularity} date granularity`,
        );
      }
    }
    const valueKeys = new Set(
      this.values.flatMap((v) => [v.column, ...(v.fieldId ? [v.fieldId] : [])]),
    );
    const totals = props.totalAggregations ?? {};
    const unknown = Object.keys(totals)
      .filter((c) => !valueKeys.has(c))
      .sort();
    if (unknown.length) {
      throw new Error(
        `${where}: totalAggregations names columns that are not values: ${JSON.stringify(unknown)}`,
      );
    }
    const bad = [
      ...new Set(Object.values(totals).filter((f) => !TOTAL_FUNCTIONS.includes(f))),
    ].sort();
    if (bad.length) {
      throw new Error(
        `QsTable '${props.title}': unsupported total aggregation ${JSON.stringify(bad)}; use one of ${JSON.stringify([...TOTAL_FUNCTIONS].sort())}`,
      );
    }
    // A sort over a column in no well would pass synth and fail at deploy. A sortFieldId may be a derived id that has no suffix yet, so toVisual checks it against the wells.
    if (props.sortColumn && props.sortFieldId === undefined) {
      this.requireWellColumn('sortColumn', props.sortColumn, props.title);
      this.requireUnambiguous('sortColumn', props.sortColumn);
    }
    // A column name that two wells carry cannot say which well it means; the field id can.
    for (const name of Object.keys(totals)) {
      this.requireUnambiguous('totalAggregations', name);
    }
    for (const name of Object.keys(this.fieldWidths)) {
      this.requireUnambiguous('fieldWidths', name);
    }
    for (const rule of props.conditionalFormatting ?? []) {
      if (rule.cell) {
        this.requireUnambiguous('conditionalFormatting cell.fieldId', rule.cell.fieldId);
      }
    }
  }

  /** Every entry of both wells, dimensions first. */
  private wellEntries(): FieldAgg[] {
    return [...this.props.groupBy, ...this.values];
  }

  /** Two entries of one well over one column share a derived field id, which the service rejects; each must name its own. */
  private requireDistinctEntries(well: string, entries: FieldAgg[]): void {
    const seen = new Map<string, FieldAgg[]>();
    for (const e of entries) {
      seen.set(e.column, [...(seen.get(e.column) ?? []), e]);
    }
    for (const [column, group] of seen) {
      if (group.length > 1 && group.some((e) => e.fieldId === undefined)) {
        const times = group.length === 2 ? 'twice' : `${group.length} times`;
        throw new Error(
          `QsTable '${this.props.title}': ${well}: column '${column}' appears ${times}; give each entry a fieldId`,
        );
      }
    }
  }

  /** The reason a column name cannot stand for one well entry, or undefined when it names at most one. */
  private ambiguity(name: string): string | undefined {
    const dims = this.props.groupBy.filter((e) => e.column === name).length;
    const values = this.values.filter((e) => e.column === name).length;
    if (dims + values < 2) {
      return undefined;
    }
    return dims === 1 && values === 1
      ? `'${name}' is both a dimension and a value; name the field id`
      : `'${name}' names ${dims + values} entries in the field wells; name the field id`;
  }

  /** Refuses a column name that two entries share, unless the name is itself an entry's field id. */
  private requireUnambiguous(role: string, name: string): void {
    const why = this.wellEntries().some((e) => e.fieldId === name)
      ? undefined
      : this.ambiguity(name);
    if (why) {
      throw new Error(`QsTable '${this.props.title}': ${role}: ${why}`);
    }
  }

  /** The value entry a totalAggregations key names: by its own field id, else by its column (the constructor checked both). */
  private valueEntry(key: string): FieldAgg {
    const entry =
      this.values.find((v) => v.fieldId === key) ?? this.values.find((v) => v.column === key);
    if (!entry) {
      throw new Error(
        `QsTable '${this.props.title}': internal error: totalAggregations key '${key}' passed the constructor but names no value`,
      );
    }
    return entry;
  }

  private dimId(e: FieldAgg, suffix: string): string {
    return (
      e.fieldId ?? `${e.column}.${e.colType === ColumnType.DATETIME ? 'cat' : 'grp'}.${suffix}`
    );
  }

  private valueId(e: FieldAgg, suffix: string): string {
    return e.fieldId ?? `${e.column}.val.${suffix}`;
  }

  /** A numeric dimension stays numeric; a measure listed as a dimension, and every other type, is categorical. */
  private dimKind(e: FieldAgg): ColumnType {
    if (e.colType === ColumnType.DATETIME) {
      return ColumnType.DATETIME;
    }
    const numeric = e.colType === ColumnType.INTEGER || e.colType === ColumnType.DECIMAL;
    return numeric && e.dataRole === DataRole.DIMENSION ? e.colType : ColumnType.STRING;
  }

  private groupByFields(suffix: string): DimensionField[] {
    return this.props.groupBy.map((e) =>
      dimensionField(
        this.datasetId,
        e.column,
        this.dimKind(e),
        this.dimId(e, suffix),
        e.granularity ?? 'DAY',
      ),
    );
  }

  private valueFields(suffix: string): MeasureField[] {
    return this.values.map((e) => measureField(this.datasetId, e, this.valueId(e, suffix)));
  }

  /** One entry per well column, dimensions first: the field id and the column, plus a value's number format. */
  private unaggregatedFields(suffix: string): UnaggregatedField[] {
    const dimensions = this.props.groupBy.map((e): UnaggregatedField => ({
      fieldId: this.dimId(e, suffix),
      column: columnId(this.datasetId, e.column),
    }));
    const values = this.values.map((e): UnaggregatedField => {
      const format = this.unaggregatedFormat(e);
      return {
        fieldId: this.valueId(e, suffix),
        column: columnId(this.datasetId, e.column),
        ...(format ? { formatConfiguration: format } : {}),
      };
    });
    return [...dimensions, ...values];
  }

  /**
   * A raw value's format, checked for shape as a measure's is, in the member its column type takes: a number format for a
   * numeric column, a string format for a STRING column, none for a DATETIME column (a number format means nothing there).
   */
  private unaggregatedFormat(e: FieldAgg): FormatConfiguration | undefined {
    const numeric = numericFormat(e.fmt);
    if (!numeric || e.colType === ColumnType.DATETIME) {
      return undefined;
    }
    return e.colType === ColumnType.STRING
      ? { stringFormatConfiguration: stringFormat(numeric) }
      : { numberFormatConfiguration: numeric };
  }

  /** Every well entry with its field id, dimensions first. */
  private wells(suffix: string): Array<[string, FieldAgg]> {
    return [
      ...this.props.groupBy.map((e): [string, FieldAgg] => [this.dimId(e, suffix), e]),
      ...this.values.map((e): [string, FieldAgg] => [this.valueId(e, suffix), e]),
    ];
  }

  /**
   * A field id or a column name resolved to the field id of the well it names. A column that two wells share is refused (the
   * constructor already refused it for the members it can read), and a name that is neither a field id nor a column in the
   * wells is refused with the field ids that exist: a typo passes synth and fails at deploy.
   */
  private resolveFieldId(role: string, name: string, suffix: string): string {
    const wells = this.wells(suffix);
    if (wells.some(([id]) => id === name)) {
      return name;
    }
    this.requireUnambiguous(role, name);
    const found = wells.find(([, e]) => e.column === name);
    if (!found) {
      const ids = JSON.stringify(wells.map(([id]) => id).sort());
      throw new Error(
        `QsTable '${this.props.title}': ${role} '${name}' is not a field id or a column in the wells; field ids: ${ids}`,
      );
    }
    return found[0];
  }

  private fieldOptions(suffix: string, containerPx: number): TableFieldOptions | undefined {
    const wells = this.wells(suffix);
    const autoWidth =
      (this.props.autoColWidths ?? true) && wells.length
        ? `${Math.max(80, Math.floor(containerPx / wells.length))}px`
        : undefined;
    const selected: TableFieldOption[] = [];
    for (const [fieldId, e] of wells) {
      const customLabel = this.props.fieldLabels?.[e.column] ?? (e.label || undefined);
      // a width keyed by the well's own field id reaches that well alone; a column key reaches the column (the constructor refused one two wells share)
      const width = this.fieldWidths[fieldId] ?? this.fieldWidths[e.column] ?? autoWidth;
      if (customLabel || width) {
        selected.push({ fieldId, customLabel, width });
      }
    }
    // The transposed label column has its own option, which carries its width only.
    const transposed: TransposedTableOption[] | undefined =
      this.orientation === TableOrientation.HORIZONTAL && this.props.rowHeaderWidth
        ? [
            {
              columnType: TransposedColumnType.ROW_HEADER_COLUMN,
              columnWidth: this.props.rowHeaderWidth,
            },
          ]
        : undefined;
    if (!selected.length && !transposed) {
      return undefined;
    }
    return {
      selectedFieldOptions: selected.length ? selected : undefined,
      transposedTableOptions: transposed,
    };
  }

  public toVisual(ctx: SheetContext): Visual {
    const p = this.props;
    const suffix = numericTail(this.visualId);
    const fieldWells: TableFieldWells = p.unaggregated
      ? { tableUnaggregatedFieldWells: { values: this.unaggregatedFields(suffix) } }
      : {
          tableAggregatedFieldWells: {
            groupBy: this.groupByFields(suffix),
            values: this.valueFields(suffix),
          },
        };
    // a sortFieldId stands alone; a sortColumn is a well column the constructor already checked
    let sortId: string | undefined;
    if (p.sortFieldId !== undefined) {
      sortId = this.resolveFieldId('sortFieldId', p.sortFieldId, suffix);
    } else if (p.sortColumn) {
      sortId = this.resolveFieldId('sortColumn', p.sortColumn, suffix);
    }
    const showTotals = p.showTotals ?? true;
    // the key is a value's column or its own field id; the entry is looked up and its id comes from valueId, like the well's
    const totalAggregationOptions: TotalAggregationOption[] = Object.entries(
      p.totalAggregations ?? {},
    ).map(([key, fn]) => ({
      fieldId: this.valueId(this.valueEntry(key), suffix),
      totalAggregationFunction: { simpleTotalAggregationFunction: fn },
    }));
    const rules = p.conditionalFormatting ?? [];
    const conditionalFormatting: TableConditionalFormatting | undefined = rules.length
      ? {
          conditionalFormattingOptions: rules.map((rule) =>
            rule.cell
              ? {
                  ...rule,
                  cell: {
                    ...rule.cell,
                    fieldId: this.resolveFieldId(
                      'conditionalFormatting cell.fieldId',
                      rule.cell.fieldId,
                      suffix,
                    ),
                  },
                }
              : rule,
          ),
        }
      : undefined;
    const tableVisual: TableVisual = {
      visualId: this.visualId,
      title: titleProp(p.title, p.titleVisibility ?? Visibility.VISIBLE),
      subtitle: subtitleProp(p.subtitle),
      chartConfiguration: {
        fieldWells,
        sortConfiguration: {
          rowSort: sortId
            ? [{ fieldSort: { fieldId: sortId, direction: p.sortDir ?? SortDirection.DESC } }]
            : undefined,
          paginationConfiguration: p.pagination
            ? { pageSize: p.pagination, pageNumber: 1 }
            : undefined,
        },
        tableOptions: {
          headerStyle: {
            textWrap: TextWrap.WRAP,
            height: p.headerHeight ?? 40,
            fontConfiguration: {
              fontSize: { relative: RelativeFontSize.SMALL },
              fontWeight: { name: FontWeightName.BOLD },
            },
            horizontalTextAlignment: HorizontalTextAlignment.CENTER,
          },
          cellStyle: {
            textWrap: TextWrap.WRAP,
            height: p.cellHeight ?? 30,
            horizontalTextAlignment: p.cellAlignment ?? HorizontalTextAlignment.CENTER,
          },
          orientation:
            this.orientation !== TableOrientation.VERTICAL ? this.orientation : undefined,
        },
        totalOptions: {
          totalsVisibility: showTotals ? Visibility.VISIBLE : Visibility.HIDDEN,
          placement: TableTotalsPlacement.END,
          totalCellStyle: showTotals
            ? { fontConfiguration: { fontWeight: { name: FontWeightName.BOLD } } }
            : undefined,
          totalAggregationOptions: totalAggregationOptions.length
            ? totalAggregationOptions
            : undefined,
        },
        fieldOptions: this.fieldOptions(suffix, ctx.containerWidthPx),
      },
      conditionalFormatting,
      actions: p.actions ?? [],
    };
    return { tableVisual };
  }
}
