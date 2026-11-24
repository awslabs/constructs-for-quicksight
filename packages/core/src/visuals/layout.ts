// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { GridLayoutElement, Layout, LayoutElementType, ResizeOption } from '../generated';
import { UnplacedVisualError } from '../errors';
import { IVisual, SizedRef, TextBoxRef } from './base';

/**
 * A placeable thing with an optional height (rows) hint. Its width is always the Col or the helper
 * that places it, so it carries none. The documented entry for a sized visual is
 * `LayoutRef.sized(LayoutRef.visual(v), height)`.
 */
export class LayoutRef {
  public static visual(v: IVisual): LayoutRef {
    return new LayoutRef(undefined, false, undefined, v);
  }
  public static textBox(tb: TextBoxRef): LayoutRef {
    return new LayoutRef(tb.sheetTextBoxId, true);
  }
  public static id(elementId: string, isTextBox: boolean = false): LayoutRef {
    return new LayoutRef(elementId, isTextBox);
  }
  /** The same item with a height in rows: a sized item in a Col takes that many rows. */
  public static sized(item: LayoutRef, height?: number): LayoutRef {
    return new LayoutRef(item.id, item.isTextBox, height, item.target);
  }
  /**
   * A SizedRef as a layout item. Its width is not read (the Col decides). With a target whose id is
   * already readable, the two ids have to agree; a target whose id is still derived is accepted as the
   * element the SizedRef names.
   */
  public static fromSized(s: SizedRef, target?: IVisual): LayoutRef {
    if (target) {
      const targetId = LayoutRef.readableId(target);
      if (targetId !== undefined && targetId !== s.elementId) {
        throw new Error(
          `LayoutRef.fromSized(): the SizedRef names element '${s.elementId}' but the target visual's id is '${targetId}'; pass the visual the SizedRef was made from`,
        );
      }
    }
    return new LayoutRef(s.elementId, s.isTextBox, s.height, target);
  }
  /** The visual's id when it is readable now (explicit, or derived and placed); undefined before placement. */
  private static readableId(v: IVisual): string | undefined {
    try {
      return v.visualId;
    } catch (e) {
      if (e instanceof UnplacedVisualError) {
        return undefined;
      }
      throw e;
    }
  }
  /** The visual's visualId, read when asked (a derived id exists once QsSheet has placed the visual), else the id given. */
  public get elementId(): string {
    return this.target ? this.target.visualId : this.id!;
  }
  /** A name for a refusal text that never forces a derived id: the id when readable, else a placeholder. */
  public describe(): string {
    if (this.target) {
      const id = LayoutRef.readableId(this.target);
      return id === undefined ? 'an unplaced visual' : `'${id}'`;
    }
    return `'${this.id!}'`;
  }
  private constructor(
    private readonly id: string | undefined,
    public readonly isTextBox: boolean,
    public readonly height?: number,
    public readonly target?: IVisual,
  ) {}
}

/** A column of a row: `width` grid columns holding items stacked vertically. A sized item takes its height; the last unsized item fills the rest. */
export class Col {
  public constructor(
    public readonly width: number,
    public readonly items: LayoutRef[],
  ) {}
}

export interface GridElement {
  readonly elementId: string;
  readonly elementType: LayoutElementType;
  readonly columnIndex: number;
  readonly columnSpan: number;
  readonly rowIndex: number;
  readonly rowSpan: number;
}

/** The geometry an append places; the element id comes from the LayoutRef when the layout is read. */
interface Geometry {
  readonly columnIndex: number;
  readonly columnSpan: number;
  readonly rowIndex: number;
  readonly rowSpan: number;
}
interface Placed extends Geometry {
  readonly ref: LayoutRef;
  readonly elementType: LayoutElementType;
  readonly widthPx: number;
}

/** The GridLayoutElement schema bounds. CloudFormation refuses an element outside them at deploy, after a synth that succeeded, so toLayout refuses first. */
const SCHEMA_BOUNDS: Array<[string, keyof Geometry, number, number]> = [
  ['RowSpan', 'rowSpan', 1, 21],
  ['RowIndex', 'rowIndex', 0, 9009],
  ['ColumnSpan', 'columnSpan', 1, 36],
  ['ColumnIndex', 'columnIndex', 0, 35],
];

/** A 36-column grid with a row cursor, so callers append without index bookkeeping. */
export class QsGridLayout {
  public static readonly GRID_COLS: number = 36;
  public static readonly VIEWPORT_PX: number = 1920;
  /** Grid cells have internal padding of about 16px per side. */
  public static readonly CELL_PADDING_PX: number = 32;
  public responsive: boolean = false;
  private readonly placed: Placed[] = [];
  private cursor = 0;

  /** The elements with their ids resolved now; a visual's derived id needs the visual placed on its sheet first. */
  public get elements(): GridElement[] {
    return this.placed.map((p) => QsGridLayout.element(p));
  }
  public get currentRow(): number {
    return this.cursor;
  }
  /** The layout items in placement order, so a sheet can compare them with its own visuals and text boxes before it places anything. */
  public get elementRefs(): LayoutRef[] {
    return this.placed.map((p) => p.ref);
  }
  /**
   * Usable pixel width of the cell holding elementId; 1920 for an element not placed here. An element whose visual has no id yet
   * (derived, not placed on a sheet) cannot be the one asked for, so it is skipped; when nothing else matches and such an
   * element exists, the lookup refuses and names where that element sits.
   */
  public containerWidthPx(elementId: string): number {
    const unplaced: Placed[] = [];
    for (const p of this.placed) {
      let id: string;
      try {
        id = p.ref.elementId;
      } catch (e) {
        if (UnplacedVisualError.isUnplacedVisualError(e)) {
          unplaced.push(p);
          continue;
        }
        throw e;
      }
      if (id === elementId) {
        return p.widthPx;
      }
    }
    if (unplaced.length) {
      const where = unplaced
        .map(
          (p) =>
            `layout element at column ${p.columnIndex}, row ${p.rowIndex} (${p.columnSpan} x ${p.rowSpan})`,
        )
        .join('; ');
      throw new UnplacedVisualError(
        `containerWidthPx('${elementId}'): ${where} holds a visual that is not placed on a sheet, so its id is not known; place it first`,
      );
    }
    return QsGridLayout.VIEWPORT_PX;
  }

  private static element(p: Placed): GridElement {
    return {
      elementId: p.ref.elementId,
      elementType: p.elementType,
      columnIndex: p.columnIndex,
      columnSpan: p.columnSpan,
      rowIndex: p.rowIndex,
      rowSpan: p.rowSpan,
    };
  }
  private type(ref: LayoutRef): LayoutElementType {
    return ref.isTextBox ? LayoutElementType.TEXT_BOX : LayoutElementType.VISUAL;
  }
  /**
   * The pixel width a table's columns take in a cell of `cellPx`: an explicit width per well column
   * that has one, and for the others the table's own auto width, the remaining space split evenly
   * with the table's 80px floor. A fieldWidths key that is not a well column is ignored. Undefined
   * when the target is not a table with wells.
   */
  private static tableContentPx(target: IVisual | undefined, cellPx: number): number | undefined {
    const t = target as
      { fieldWidths?: { [key: string]: string }; wellColumns?: string[] } | undefined;
    if (!t?.fieldWidths || !t.wellColumns?.length) {
      return undefined;
    }
    const explicit = t.wellColumns
      .filter((c) => t.fieldWidths![c] !== undefined)
      .map((c) => parseInt(t.fieldWidths![c].replace('px', ''), 10));
    if (!explicit.length) {
      return undefined;
    }
    const explicitPx = explicit.reduce((s, w) => s + w, 0);
    const autoCount = t.wellColumns.length - explicit.length;
    const autoPx = autoCount ? Math.max(80, Math.floor((cellPx - explicitPx) / autoCount)) : 0;
    return explicitPx + autoCount * autoPx;
  }
  /**
   * Places every item of one call, or none: each rectangle (a table narrowed to its columns unless `center` is false, which
   * manual placement uses) is tested against the elements already placed and against the earlier items of the same call, and
   * the first overlap is refused naming `who`. `center` false also skips the narrowing, so the rectangle is the one given.
   */
  private appendAll(
    who: string,
    items: Array<[LayoutRef, Geometry]>,
    center: boolean = true,
  ): void {
    const pxPerCol = QsGridLayout.VIEWPORT_PX / QsGridLayout.GRID_COLS;
    const next: Placed[] = [];
    for (const [ref, g] of items) {
      // A rowSpan outside 1..21 (or a fraction) moves the cursor back or off the schema, and the overlap test would then blame the next, innocent call.
      if (!Number.isInteger(g.rowSpan) || g.rowSpan < 1 || g.rowSpan > 21) {
        throw new Error(`${who} rowSpan must be an integer from 1 to 21, got ${g.rowSpan}`);
      }
      // A rectangle outside the grid is refused here, at the call that made it, naming the element; toLayout would
      // refuse it later, after the cursor had moved past it.
      if (g.columnIndex < 0 || g.rowIndex < 0) {
        const axis = g.columnIndex < 0 ? 'column' : 'row';
        throw new Error(
          `${who} element ${ref.describe()} is at ${axis} ${g[g.columnIndex < 0 ? 'columnIndex' : 'rowIndex']}; ${axis}s start at 0`,
        );
      }
      if (g.columnIndex + g.columnSpan > QsGridLayout.GRID_COLS) {
        throw new Error(
          `${who} element ${ref.describe()} at column ${g.columnIndex} with span ${g.columnSpan} exceeds the ${QsGridLayout.GRID_COLS}-column grid`,
        );
      }
      let { columnIndex, columnSpan } = g;
      // A table whose columns together (plus the cell padding) are narrower than its cell is centered in the cell.
      if (center) {
        const cellPx = Math.floor(columnSpan * pxPerCol) - QsGridLayout.CELL_PADDING_PX;
        const contentPx = QsGridLayout.tableContentPx(ref.target, cellPx);
        if (contentPx !== undefined) {
          const colsNeeded = Math.min(
            Math.ceil((contentPx + QsGridLayout.CELL_PADDING_PX) / pxPerCol),
            columnSpan,
          );
          if (colsNeeded < columnSpan) {
            columnIndex += Math.floor((columnSpan - colsNeeded) / 2);
            columnSpan = colsNeeded;
          }
        }
      }
      // No clamp here: every caller hands a rectangle inside the grid, and toLayout refuses one that is not.
      const rect: Placed = {
        ref,
        elementType: this.type(ref),
        columnIndex,
        columnSpan,
        rowIndex: g.rowIndex,
        rowSpan: g.rowSpan,
        widthPx: Math.floor(columnSpan * pxPerCol) - QsGridLayout.CELL_PADDING_PX,
      };
      for (const ex of [...this.placed, ...next]) {
        const colsOverlap =
          rect.columnIndex < ex.columnIndex + ex.columnSpan &&
          ex.columnIndex < rect.columnIndex + rect.columnSpan;
        const rowsOverlap =
          rect.rowIndex < ex.rowIndex + ex.rowSpan && ex.rowIndex < rect.rowIndex + rect.rowSpan;
        if (colsOverlap && rowsOverlap) {
          throw new Error(
            `${who} rectangle (${rect.columnIndex},${rect.rowIndex})+(${rect.columnSpan},${rect.rowSpan}) overlaps existing element ${ex.ref.describe()} at (${ex.columnIndex},${ex.rowIndex})+(${ex.columnSpan},${ex.rowSpan})`,
          );
        }
      }
      next.push(rect);
    }
    this.placed.push(...next);
  }

  public fullWidth(item: LayoutRef, rowSpan: number): QsGridLayout {
    this.appendAll('fullWidth()', [
      [
        item,
        { columnIndex: 0, columnSpan: QsGridLayout.GRID_COLS, rowIndex: this.cursor, rowSpan },
      ],
    ]);
    this.cursor += rowSpan;
    return this;
  }
  /** N equal cells; the last absorbs the remainder (5 items: 7,7,7,7,8). One to 36 items. */
  public rowOfN(refs: LayoutRef[], rowSpan: number): QsGridLayout {
    const n = refs.length;
    if (n === 0) {
      throw new Error('rowOfN(): no items to place');
    }
    if (n > QsGridLayout.GRID_COLS) {
      throw new Error(
        `rowOfN(): ${n} items do not fit the ${QsGridLayout.GRID_COLS}-column grid at one column each`,
      );
    }
    const span = Math.floor(QsGridLayout.GRID_COLS / n);
    this.appendAll(
      'rowOfN()',
      refs.map((ref, i): [LayoutRef, Geometry] => [
        ref,
        {
          columnIndex: i * span,
          columnSpan: i < n - 1 ? span : QsGridLayout.GRID_COLS - i * span,
          rowIndex: this.cursor,
          rowSpan,
        },
      ]),
    );
    this.cursor += rowSpan;
    return this;
  }
  public halfRow(left: LayoutRef, right: LayoutRef, rowSpan: number): QsGridLayout {
    return this.rowOfN([left, right], rowSpan);
  }
  /** Mixed-height stacking: each Col is placed side by side; its items stack to `height`. */
  public row(cols: Col[], height: number): QsGridLayout {
    const total = cols.reduce((s, c) => s + c.width, 0);
    if (total > QsGridLayout.GRID_COLS) {
      throw new Error(
        `row(): column widths sum to ${total}, past the ${QsGridLayout.GRID_COLS}-column grid`,
      );
    }
    // Every column is checked before anything is placed, so a refusal leaves the layout as it was.
    cols.forEach((c, ci) => {
      const sized = c.items.reduce((s, item) => s + (item.height ?? 0), 0);
      c.items.forEach((item, i) => {
        if (i < c.items.length - 1 && item.height === undefined) {
          throw new Error(
            `row(): column ${ci}, item ${i} (${item.describe()}) has no height and is not the last item of its column`,
          );
        }
      });
      const last = c.items[c.items.length - 1];
      const unsizedLast = last !== undefined && last.height === undefined;
      if (sized > height || (unsizedLast && sized >= height)) {
        throw new Error(
          `row(): column ${ci} stacks ${sized} sized rows${unsizedLast ? ' and an unsized last item' : ''} in a row of ${height}; ${
            unsizedLast ? 'the last item would get no row' : 'the items spill past the row'
          }`,
        );
      }
    });
    let colOffset = 0;
    const items: Array<[LayoutRef, Geometry]> = [];
    for (const c of cols) {
      let y = 0;
      for (const item of c.items) {
        const h = item.height ?? height - y;
        items.push([
          item,
          { columnIndex: colOffset, columnSpan: c.width, rowIndex: this.cursor + y, rowSpan: h },
        ]);
        y += h;
      }
      colOffset += c.width;
    }
    this.appendAll('row()', items);
    this.cursor += height;
    return this;
  }
  /** Manual placement (named placeAt: `explicit` is a C# reserved word); refuses a rectangle past the grid or overlapping an element already placed. */
  public placeAt(
    item: LayoutRef,
    col: number,
    row: number,
    colSpan: number,
    rowSpan: number,
  ): QsGridLayout {
    // Manual placement: the rectangle is emitted as given (no table centering) once the overlap test has passed.
    this.appendAll(
      'placeAt()',
      [[item, { columnIndex: col, columnSpan: colSpan, rowIndex: row, rowSpan }]],
      false,
    );
    this.cursor = Math.max(this.cursor, row + rowSpan);
    return this;
  }
  public skipRows(n: number): QsGridLayout {
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`skipRows(): n must be a non-negative integer, got ${n}`);
    }
    this.cursor += n;
    return this;
  }
  /** A source-data-date strip: one element full width, or a 10-column text box plus date visuals splitting the remaining 26. */
  public sourceDataDate(refs: LayoutRef[]): QsGridLayout {
    if (refs.length === 0) {
      throw new Error('sourceDataDate(): no items to place');
    }
    if (refs.length === 1) {
      return this.fullWidth(refs[0], 2);
    }
    const textSpan = 10;
    const remaining = QsGridLayout.GRID_COLS - textSpan;
    const n = Math.max(refs.length - 1, 1);
    const span = Math.floor(remaining / n);
    this.appendAll('sourceDataDate()', [
      [refs[0], { columnIndex: 0, columnSpan: textSpan, rowIndex: this.cursor, rowSpan: 2 }],
      ...refs.slice(1).map((ref, i): [LayoutRef, Geometry] => [
        ref,
        {
          columnIndex: textSpan + i * span,
          columnSpan: i < n - 1 ? span : remaining - i * span,
          rowIndex: this.cursor,
          rowSpan: 2,
        },
      ]),
    ]);
    this.cursor += 2;
    return this;
  }

  public toLayout(): Layout {
    const elements = this.elements;
    for (const e of elements) {
      for (const [prop, key, low, high] of SCHEMA_BOUNDS) {
        const v = e[key];
        if (!Number.isInteger(v) || v < low || v > high) {
          throw new Error(
            `grid element '${e.elementId}' has ${prop} ${v}; the GridLayoutElement schema allows ${low} to ${high}`,
          );
        }
      }
    }
    const canvas = this.responsive
      ? { screenCanvasSizeOptions: { resizeOption: ResizeOption.RESPONSIVE } }
      : {
          screenCanvasSizeOptions: {
            resizeOption: ResizeOption.FIXED,
            optimizedViewPortWidth: '1920px',
          },
        };
    return {
      configuration: {
        gridLayout: {
          elements: elements.map((e): GridLayoutElement => ({ ...e })),
          canvasSizeOptions: canvas,
        },
      },
    };
  }
}
