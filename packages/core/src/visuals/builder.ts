// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ComparisonMethod,
  KPIConditionalFormattingOption,
  NumberFormatConfiguration,
  PrimaryValueDisplayType,
  RelativeFontSize,
  Visibility,
  Visual,
} from '../generated';
import { ColumnType, FieldAgg } from '../builders/field-ref';
import { DuplicateVisualIdError, VisualPlacementError } from '../errors';
import { IVisual, QsVisual, TextBoxRef, idAfterPlacement } from './base';
import {
  QsBarChart,
  QsBarChartProps,
  QsComboChart,
  QsComboChartProps,
  QsLineChart,
  QsLineChartProps,
} from './charts';
import { QsPageTitle, QsSectionHeader } from './insight';
import { QsKpi } from './kpi';
import { LayoutRef, QsGridLayout } from './layout';
import { QsCustomContent, QsRawVisual } from './other';
import { QsSheet } from './sheet';
import { QsTable, QsTableProps } from './tables';

export interface SheetBuilderProps {
  readonly sheetId: string;
  readonly name: string;
  readonly datasetId?: string;
  readonly sheetKey?: string;
}

export interface RowOptions {
  readonly rowSpan?: number;
  readonly datasetId?: string;
}

export interface TextBoxOptions {
  readonly rowSpan?: number;
  readonly colSpan?: number;
  readonly col?: number;
}

/** QsKpiProps with datasetId optional; the builder's default dataset fills it. Every member is spelled out: jsii cannot express Omit<>, and a struct that extends another cannot loosen a member. */
export interface KpiRowItem {
  readonly title: string;
  readonly datasetId?: string;
  readonly value: FieldAgg;
  readonly subtitle?: string;
  readonly trendColumn?: string;
  readonly trendGranularity?: string;
  readonly trendGroupColumn?: string;
  readonly trendGroupColumnType?: ColumnType;
  readonly secondaryFont?: boolean;
  readonly fieldId?: string;
  readonly trendFieldId?: string;
  readonly comparison?: ComparisonMethod;
  readonly conditionalFormatting?: KPIConditionalFormattingOption[];
  readonly primaryFontSize?: RelativeFontSize;
  readonly primaryFontColor?: string;
  readonly target?: FieldAgg;
  readonly targetComparisonFmt?: NumberFormatConfiguration;
  readonly progressBar?: Visibility;
  readonly primaryValueDisplay?: PrimaryValueDisplayType;
  readonly secondaryValueVisibility?: Visibility;
  readonly visualId?: string;
}

interface Planned {
  readonly v: IVisual;
  readonly ordinal?: number;
  readonly id: string;
}

/**
 * Fluent composition of a sheet: derived ids fixed as visuals are added, a tracked layout, a default dataset.
 *
 * The default dataset fills `kpi`, `kpiRow`, `logo`, `title` and `section`, whose props the builder rebuilds (a KpiRowItem has
 * an optional datasetId). It does not fill `lineChart`, `barChart`, `comboChart` and `table`: those take the chart's own props
 * struct, whose datasetId is required, so they ignore the builder's default and always use the one the caller passes. Making
 * the chart props optional-dataset would need a spelled-out struct per chart, as KpiRowItem is for jsii.
 */
export class SheetBuilder {
  private readonly p: SheetBuilderProps;
  private readonly visuals: IVisual[] = [];
  private readonly textBoxes: TextBoxRef[] = [];
  private readonly grid = new QsGridLayout();
  private counter = 0;
  private readonly ordinals = new Map<string, number>();

  constructor(props: SheetBuilderProps) {
    this.p = props;
  }

  public get layout(): QsGridLayout {
    return this.grid;
  }

  private ds(given?: string): string {
    const d = given ?? this.p.datasetId;
    if (!d) {
      throw new Error(
        `SheetBuilder '${this.p.sheetId}': the visual has no datasetId and the builder has no default`,
      );
    }
    return d;
  }

  /**
   * The builder knows its sheet id, so it places a visual as it takes it, counting same-key siblings the way QsSheet does, and
   * makes QsSheet's refusals (the same object twice, a hand-placed visual that does not fit, an id already taken). Every check
   * runs before any state changes, and over the whole batch a call adds: plan() works out each member's ordinal and the id it
   * will read once placed (idAfterPlacement) against the builder's state plus the earlier members of the same call, throwing on
   * the first refusal with nothing placed, pushed or counted, and apply() then commits every member. So `sideBySide(v, v)`, a
   * kpiRow with a repeated explicit id or a rowOfVisuals whose last member does not fit leaves no visual in `visuals` with no
   * layout row; a caller that catches the error keeps a usable builder, and the QsSheet toSheet() builds finds every visual
   * placed where it would place it.
   */
  private plan(batch: IVisual[]): Planned[] {
    const ordinals = new Map(this.ordinals);
    const taken = new Map<string, string>();
    this.visuals.forEach((x, i) => taken.set(x.visualId, `visual #${i}`));
    const planned: Planned[] = [];
    batch.forEach((v, i) => {
      const inBuilder = this.visuals.indexOf(v);
      const inBatch = batch.indexOf(v);
      if (inBuilder !== -1 || inBatch !== i) {
        // identity first, so the same object twice is a duplicate, never a misfit; a builder member is placed, so its id reads, and a batch member's id is the one planned for it
        throw new DuplicateVisualIdError(
          this.p.sheetId,
          inBuilder !== -1 ? v.visualId : planned[inBatch].id,
          `SheetBuilder '${this.p.sheetId}': the same visual object was added twice (it is ${inBuilder !== -1 ? `visual #${inBuilder}` : `member #${inBatch} of this call`}); add each visual once`,
        );
      }
      let ordinal: number | undefined;
      let id: string;
      if (v instanceof QsVisual) {
        ordinal = ordinals.get(v.stableKey) ?? 0;
        const at = v.placement;
        if (at !== undefined && (at.sheetId !== this.p.sheetId || at.ordinal !== ordinal)) {
          throw new VisualPlacementError(
            this.p.sheetId,
            ordinal,
            `SheetBuilder '${this.p.sheetId}': a visual placed by hand on sheet '${at.sheetId}' at ordinal ${at.ordinal} does not fit; the next ordinal for its key here is ${ordinal}`,
          );
        }
        id = at === undefined ? idAfterPlacement(v, this.p.sheetId, ordinal) : v.visualId;
        ordinals.set(v.stableKey, ordinal + 1);
      } else {
        id = v.visualId;
      }
      const prev = taken.get(id);
      if (prev !== undefined) {
        throw new DuplicateVisualIdError(
          this.p.sheetId,
          id,
          `SheetBuilder '${this.p.sheetId}': the id '${id}' repeats ${prev}'s; pass a different visualId`,
        );
      }
      taken.set(id, `member #${i} of this call`);
      planned.push({ v, ordinal, id });
    });
    return planned;
  }

  /** Commits a planned batch: places each unplaced QsVisual at its planned ordinal, counts its key and records it. Nothing here refuses; plan() did. */
  private apply(planned: Planned[]): void {
    for (const { v, ordinal } of planned) {
      if (v instanceof QsVisual) {
        if (v.placement === undefined) {
          v.placeOn(this.p.sheetId, ordinal!);
        }
        this.ordinals.set(v.stableKey, ordinal! + 1);
      }
      this.visuals.push(v);
    }
  }

  /**
   * Plans the batch (no state change), asks the grid to place it (which refuses an overlap or a bad rowSpan and places nothing
   * when it does), and only then commits the batch, so a refusal from either step leaves the builder as it was.
   */
  private take(batch: IVisual[], place: () => void): void {
    const planned = this.plan(batch);
    place();
    this.apply(planned);
  }

  private add(v: IVisual, rowSpan: number): SheetBuilder {
    this.take([v], () => this.grid.fullWidth(LayoutRef.visual(v), rowSpan));
    return this;
  }

  public logo(url: string, o: RowOptions = {}): SheetBuilder {
    return this.add(new QsCustomContent({ url, datasetId: this.ds(o.datasetId) }), o.rowSpan ?? 3);
  }

  public title(text: string, o: RowOptions = {}): SheetBuilder {
    return this.add(new QsPageTitle({ text, datasetId: this.ds(o.datasetId) }), o.rowSpan ?? 2);
  }

  public section(text: string, o: RowOptions = {}): SheetBuilder {
    return this.add(new QsSectionHeader({ text, datasetId: this.ds(o.datasetId) }), o.rowSpan ?? 2);
  }

  public textBox(content: string, o: TextBoxOptions = {}): SheetBuilder {
    // Geometry first: placeAt refuses a rectangle past the grid or one that overlaps an element already placed, so the text
    // box is recorded and its number spent only once the layout has taken it; a refused call leaves no text box the layout
    // does not hold and skips no id, the same check-before-state rule the visuals follow (plan() then apply()).
    const tb = {
      sheetTextBoxId: `${this.p.sheetId}-tb-${String(this.counter + 1).padStart(3, '0')}`,
      content,
    };
    const col = o.col ?? 0;
    const span = o.colSpan ?? 36;
    const rowSpan = o.rowSpan ?? 3;
    if (col === 0 && span === 36) {
      this.grid.fullWidth(LayoutRef.textBox(tb), rowSpan);
    } else {
      this.grid.placeAt(LayoutRef.textBox(tb), col, this.grid.currentRow, span, rowSpan);
    }
    this.counter += 1;
    this.textBoxes.push(tb);
    return this;
  }

  public kpi(item: KpiRowItem, rowSpan: number = 4): SheetBuilder {
    return this.add(new QsKpi({ ...item, datasetId: this.ds(item.datasetId) }), rowSpan);
  }

  public kpiRow(items: KpiRowItem[], rowSpan: number = 4): SheetBuilder {
    const vs = items.map((i) => new QsKpi({ ...i, datasetId: this.ds(i.datasetId) }));
    // one batch: a refused item leaves no KPI of the row taken
    this.take(vs, () =>
      this.grid.rowOfN(
        vs.map((v) => LayoutRef.visual(v)),
        rowSpan,
      ),
    );
    return this;
  }

  public lineChart(props: QsLineChartProps, rowSpan: number = 12): SheetBuilder {
    return this.add(new QsLineChart(props), rowSpan);
  }

  public barChart(props: QsBarChartProps, rowSpan: number = 12): SheetBuilder {
    return this.add(new QsBarChart(props), rowSpan);
  }

  public comboChart(props: QsComboChartProps, rowSpan: number = 12): SheetBuilder {
    return this.add(new QsComboChart(props), rowSpan);
  }

  public table(props: QsTableProps, rowSpan: number = 12): SheetBuilder {
    return this.add(new QsTable(props), rowSpan);
  }

  public sideBySide(left: IVisual, right: IVisual, rowSpan: number = 12): SheetBuilder {
    // one batch, so sideBySide(v, v) places neither
    this.take([left, right], () =>
      this.grid.halfRow(LayoutRef.visual(left), LayoutRef.visual(right), rowSpan),
    );
    return this;
  }

  public fullWidthVisual(v: IVisual, rowSpan: number = 12): SheetBuilder {
    return this.add(v, rowSpan);
  }

  public rowOfVisuals(vs: IVisual[], rowSpan: number = 12): SheetBuilder {
    this.take(vs, () =>
      this.grid.rowOfN(
        vs.map((v) => LayoutRef.visual(v)),
        rowSpan,
      ),
    );
    return this;
  }

  public rawVisual(visual: Visual, rowSpan: number = 12): SheetBuilder {
    return this.add(new QsRawVisual({ visual }), rowSpan);
  }

  public skipRows(n: number): SheetBuilder {
    this.grid.skipRows(n);
    return this;
  }

  /** The finished sheet (named toSheet, never build: jsii forbids a member named build). */
  public toSheet(): QsSheet {
    return new QsSheet({
      sheetId: this.p.sheetId,
      name: this.p.name,
      visuals: this.visuals,
      layout: this.grid,
      textBoxes: this.textBoxes,
      sheetKey: this.p.sheetKey,
    });
  }
}
