// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  DimensionField,
  MeasureField,
  PivotTableFieldCollapseState,
  PivotTableFieldCollapseStateOption,
  PivotTableFieldOption,
  PivotTableRowsLayout,
  PivotTableTotalOptions,
  SortDirection,
  StyledCellType,
  TableTotalsPlacement,
  TextWrap,
  Visibility,
  Visual,
  VisualCustomAction,
  WidgetStatus,
} from '../generated';
import { FieldAgg } from '../builders/field-ref';
import {
  QsVisual,
  SheetContext,
  dimensionField,
  measureField,
  numericTail,
  subtitleProp,
  titleProp,
} from './base';

export interface CollapseEntry {
  /** A row column name, or `a+b` for a path over two row levels (then use `paths`). */
  readonly field: string;
  /** Values of the field; QsPivotTable.FIELD_LEVEL_COLLAPSE targets the field itself. */
  readonly values: string[];
  /** For an `a+b` field: one value per level, per path. */
  readonly paths?: string[][];
}

function copyEntries(entries: CollapseEntry[] | undefined): CollapseEntry[] | undefined {
  return entries?.map((e) => ({
    field: e.field,
    values: [...e.values],
    paths: e.paths?.map((path) => [...path]),
  }));
}

export interface TotalsOptions {
  readonly placement?: TableTotalsPlacement;
}

export interface QsPivotTableProps {
  readonly title: string;
  readonly datasetId: string;
  readonly rows: FieldAgg[];
  readonly values: FieldAgg[];
  readonly sortBy: string;
  readonly columns?: FieldAgg[];
  readonly sortDir?: SortDirection;
  readonly expanded?: CollapseEntry[];
  readonly collapsed?: CollapseEntry[];
  readonly subtotals?: boolean;
  readonly subtotalLabel?: string;
  readonly rowTotals?: TotalsOptions;
  readonly columnTotals?: TotalsOptions;
  readonly rowsLayout?: PivotTableRowsLayout;
  readonly cellHeight?: number;
  readonly headerHeight?: number;
  readonly actions?: VisualCustomAction[];
  readonly subtitle?: string;
  readonly visualId?: string;
}

/**
 * Pivot table with hierarchical rows and aggregated values. A collapse entry's `field` is matched whole against the row
 * columns first, so a column whose own name contains `+` is targeted by that name; only a name that matches no row column
 * is split on `+` into row levels. Every refusal for an entry happens in the constructor, and the constructor keeps its
 * own copy of the entries it checked, so a later change to the caller's lists changes nothing.
 */
export class QsPivotTable extends QsVisual {
  /** A collapse entry value meaning "the whole field", not one of its values. */
  public static readonly FIELD_LEVEL_COLLAPSE: string = '__FIELD_LEVEL__';

  private readonly p: QsPivotTableProps;

  constructor(props: QsPivotTableProps) {
    super(
      props.datasetId,
      'QsPivotTable',
      [...props.rows, ...(props.columns ?? []), ...props.values].map((e) => e.column),
      props.visualId,
    );
    // The wells rule: a sort field id in no well passes synth and fails at deploy.
    this.requireWellColumn('sortBy', props.sortBy, props.title);
    // A field id is the column, the well and the visual's tail, so the same column twice in one well is one id used
    // twice, which the service refuses.
    for (const [well, fields] of [
      ['row', props.rows],
      ['col', props.columns ?? []],
      ['val', props.values],
    ] as const) {
      const seen = new Set<string>();
      for (const f of fields) {
        if (seen.has(f.column)) {
          throw new Error(
            `QsPivotTable '${props.title}': field id '${f.column}' is used twice in the ${well} well; list each column once per well`,
          );
        }
        seen.add(f.column);
      }
    }
    this.p = {
      ...props,
      expanded: copyEntries(props.expanded),
      collapsed: copyEntries(props.collapsed),
    };
    this.checkCollapseEntries(this.p.expanded, 'expanded');
    this.checkCollapseEntries(this.p.collapsed, 'collapsed');
  }

  /** The row levels an entry's field names: the whole field when it is a row column, else its `+` parts. */
  private levelsOf(field: string): string[] {
    return this.p.rows.some((r) => r.column === field) ? [field] : field.split('+');
  }

  private checkCollapseEntries(entries: CollapseEntry[] | undefined, label: string): void {
    const rowNames = this.p.rows.map((r) => r.column);
    const head = `QsPivotTable '${this.p.title}'`;
    (entries ?? []).forEach((entry, i) => {
      const names = this.levelsOf(entry.field);
      for (const n of names) {
        if (!rowNames.includes(n)) {
          throw new Error(
            `${head}: ${label} key '${n}' not found in row field wells. Available rows: ${JSON.stringify(rowNames.slice().sort())}. Use the row column name, not its label.`,
          );
        }
      }
      const repeated = names.find((n, k) => names.indexOf(n) !== k);
      if (repeated !== undefined) {
        throw new Error(`${head}: ${label}[${i}]: level '${repeated}' repeats`);
      }
      if (names.length > 1 && entry.values.includes(QsPivotTable.FIELD_LEVEL_COLLAPSE)) {
        throw new Error(
          `${head}: ${label}[${i}]: FIELD_LEVEL_COLLAPSE applies to a single-level entry; got '${entry.field}'`,
        );
      }
      if (names.length === 1 && entry.paths !== undefined) {
        throw new Error(`${head}: ${label}[${i}]: paths need a multi-level field`);
      }
      for (const path of entry.paths ?? []) {
        if (path.length !== names.length) {
          throw new Error(
            `${head}: ${label} path ${JSON.stringify(path)} has ${path.length} values for ${names.length} levels (${entry.field})`,
          );
        }
      }
    });
  }

  private dim(e: FieldAgg, suffix: string, role: string): DimensionField {
    return dimensionField(
      this.datasetId,
      e.column,
      e.colType,
      `${e.column}.${role}.${suffix}`,
      'DAY',
    );
  }

  /** `val` for a value, `col` for a column, `row` for a row; the constructor has refused any other sortBy. */
  private sortPrefix(): string {
    const name = this.p.sortBy;
    if (this.p.values.some((v) => v.column === name)) {
      return 'val';
    }
    if ((this.p.columns ?? []).some((c) => c.column === name)) {
      return 'col';
    }
    return 'row';
  }

  private collapse(
    suffix: string,
    entries: CollapseEntry[] | undefined,
    state: PivotTableFieldCollapseState,
  ): PivotTableFieldCollapseStateOption[] {
    const out: PivotTableFieldCollapseStateOption[] = [];
    for (const entry of entries ?? []) {
      const names = this.levelsOf(entry.field);
      const fids = names.map((c) => `${c}.row.${suffix}`);
      if (names.length > 1) {
        for (const path of entry.paths ?? []) {
          out.push({
            target: {
              fieldDataPathValues: path.map((v, i) => ({ fieldId: fids[i], fieldValue: v })),
            },
            state,
          });
        }
        for (const v of entry.values) {
          out.push({
            target: { fieldDataPathValues: [{ fieldId: fids[0], fieldValue: v }] },
            state,
          });
        }
        continue;
      }
      for (const v of entry.values) {
        out.push(
          v === QsPivotTable.FIELD_LEVEL_COLLAPSE
            ? { target: { fieldId: fids[0] }, state }
            : { target: { fieldDataPathValues: [{ fieldId: fids[0], fieldValue: v }] }, state },
        );
      }
    }
    return out;
  }

  private totals(): PivotTableTotalOptions {
    const sub = this.p.subtotals ?? true;
    const total = (o: TotalsOptions | undefined, def: TableTotalsPlacement) =>
      o ? { totalsVisibility: Visibility.VISIBLE, placement: o.placement ?? def } : undefined;
    return {
      rowSubtotalOptions: {
        totalsVisibility: sub ? Visibility.VISIBLE : Visibility.HIDDEN,
        customLabel: sub
          ? (this.p.subtotalLabel ?? '<<$aws:subtotalDimension>> Subtotal')
          : undefined,
        totalCellStyle: sub ? {} : undefined,
        valueCellStyle: sub ? {} : undefined,
        metricHeaderCellStyle: sub ? {} : undefined,
        styleTargets: sub
          ? [
              { cellType: StyledCellType.VALUE },
              { cellType: StyledCellType.TOTAL },
              { cellType: StyledCellType.METRIC_HEADER },
            ]
          : undefined,
      },
      rowTotalOptions: total(this.p.rowTotals, TableTotalsPlacement.AUTO),
      columnTotalOptions: total(this.p.columnTotals, TableTotalsPlacement.END),
    };
  }

  public toVisual(_ctx: SheetContext): Visual {
    const p = this.p;
    const suffix = numericTail(this.visualId);
    const sortFid = `${p.sortBy}.${this.sortPrefix()}.${suffix}`;
    const label = (e: FieldAgg) => e.label ?? e.column;
    const selected: PivotTableFieldOption[] = [
      ...p.rows.map((e) => ({ fieldId: `${e.column}.row.${suffix}`, customLabel: label(e) })),
      ...(p.columns ?? []).map((e) => ({
        fieldId: `${e.column}.col.${suffix}`,
        customLabel: label(e),
      })),
      ...p.values.map((e) => ({ fieldId: `${e.column}.val.${suffix}`, customLabel: label(e) })),
    ];
    const collapse = [
      ...this.collapse(suffix, p.expanded, PivotTableFieldCollapseState.EXPANDED),
      ...this.collapse(suffix, p.collapsed, PivotTableFieldCollapseState.COLLAPSED),
    ];
    const values: MeasureField[] = p.values.map((e) =>
      measureField(this.datasetId, { ...e, categorical: false }, `${e.column}.val.${suffix}`),
    );
    const headerHeight = p.headerHeight ?? 113;
    return {
      pivotTableVisual: {
        visualId: this.visualId,
        title: titleProp(p.title),
        subtitle: subtitleProp(p.subtitle),
        chartConfiguration: {
          fieldWells: {
            pivotTableAggregatedFieldWells: {
              rows: p.rows.map((e) => this.dim(e, suffix, 'row')),
              columns: (p.columns ?? []).map((e) => this.dim(e, suffix, 'col')),
              values,
            },
          },
          sortConfiguration: {
            fieldSortOptions: [
              {
                fieldId: sortFid,
                sortBy: {
                  field: { fieldId: sortFid, direction: p.sortDir ?? SortDirection.DESC },
                },
              },
            ],
          },
          tableOptions: {
            rowsLayout: p.rowsLayout ?? PivotTableRowsLayout.HIERARCHY,
            collapsedRowDimensionsVisibility: Visibility.HIDDEN,
            rowsLabelOptions: { visibility: Visibility.HIDDEN },
            toggleButtonsVisibility: Visibility.VISIBLE,
            columnHeaderStyle: { textWrap: TextWrap.WRAP, height: headerHeight },
            cellStyle: { height: p.cellHeight ?? 25 },
            rowFieldNamesStyle: { textWrap: TextWrap.WRAP, height: headerHeight },
            rowAlternateColorOptions: {
              status: WidgetStatus.DISABLED,
              usePrimaryBackgroundColor: WidgetStatus.ENABLED,
            },
          },
          totalOptions: this.totals(),
          fieldOptions: {
            selectedFieldOptions: selected,
            collapseStateOptions: collapse.length ? collapse : undefined,
          },
        },
        actions: p.actions ?? [],
      },
    };
  }
}
