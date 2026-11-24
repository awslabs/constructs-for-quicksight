// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole } from '../../src/builders/field-ref';
import { UnplacedVisualError } from '../../src/errors';
import { Col, LayoutRef, QsGridLayout } from '../../src/visuals/layout';
import { QsPageTitle } from '../../src/visuals/insight';
import { QsTable } from '../../src/visuals/tables';

const t = (id: string) =>
  LayoutRef.visual(new QsPageTitle({ text: id, datasetId: 'DS', visualId: id }));
const el = (
  elementId: string,
  columnIndex: number,
  columnSpan: number,
  rowIndex: number,
  rowSpan: number,
  elementType = 'VISUAL',
) => ({ elementId, elementType, columnIndex, columnSpan, rowIndex, rowSpan });

test('fullWidth, rowOfN and halfRow track the cursor; the last of N absorbs the remainder', () => {
  const l = new QsGridLayout()
    .fullWidth(t('a'), 2)
    .rowOfN([t('b'), t('c'), t('d'), t('e'), t('f')], 4)
    .halfRow(t('g'), t('h'), 12);
  expect(l.elements).toEqual([
    el('a', 0, 36, 0, 2),
    el('b', 0, 7, 2, 4),
    el('c', 7, 7, 2, 4),
    el('d', 14, 7, 2, 4),
    el('e', 21, 7, 2, 4),
    el('f', 28, 8, 2, 4),
    el('g', 0, 18, 6, 12),
    el('h', 18, 18, 6, 12),
  ]);
  expect(l.currentRow).toBe(18);
});

test('row() with Col stacks sized items and fills the remainder with the last unsized item', () => {
  const tb = LayoutRef.textBox({ sheetTextBoxId: 'tb1', content: '<text-box/>' });
  const l = new QsGridLayout().row(
    [new Col(26, [t('chart')]), new Col(10, [LayoutRef.sized(t('kpi'), 5), tb])],
    12,
  );
  expect(l.elements).toEqual([
    el('chart', 0, 26, 0, 12),
    el('kpi', 26, 10, 0, 5),
    el('tb1', 26, 10, 5, 7, 'TEXT_BOX'),
  ]);
  expect(() => new QsGridLayout().row([new Col(10, [t('x')]), new Col(30, [t('y')])], 4)).toThrow(
    /widths sum to 40, past the 36-column grid/,
  );
});

test('row() refuses an unsized item that is not the last item of its column, naming it by position', () => {
  expect(() => new QsGridLayout().row([new Col(36, [t('a'), t('b')])], 4)).toThrow(
    /row\(\): column 0, item 0 \('a'\) has no height and is not the last item of its column/,
  );
});

test('row() checks every column before placing anything: sized items that spill, or leave the last unsized item no row, are refused with the layout untouched', () => {
  const l = new QsGridLayout().fullWidth(t('top'), 2);
  expect(() =>
    l.row([new Col(18, [LayoutRef.sized(t('a'), 5), LayoutRef.sized(t('b'), 8)])], 12),
  ).toThrow(/row\(\): column 0 stacks 13 sized rows in a row of 12; the items spill past the row/);
  expect(() =>
    l.row([new Col(18, [t('ok')]), new Col(18, [LayoutRef.sized(t('a'), 12), t('rest')])], 12),
  ).toThrow(
    /row\(\): column 1 stacks 12 sized rows and an unsized last item in a row of 12; the last item would get no row/,
  );
  expect(l.elements).toEqual([el('top', 0, 36, 0, 2)]); // the first column of the refused row was not placed
  expect(l.currentRow).toBe(2);
});

test('refusal texts never force a derived id: an unplaced visual is described, not resolved', () => {
  const late = () => LayoutRef.visual(new QsPageTitle({ text: 'late', datasetId: 'DS' }));
  expect(() => new QsGridLayout().row([new Col(36, [late(), late()])], 4)).toThrow(
    /column 0, item 0 \(an unplaced visual\) has no height/,
  );
  const l = new QsGridLayout().placeAt(late(), 0, 0, 18, 6);
  expect(() => l.placeAt(t('b'), 10, 3, 10, 6)).toThrow(
    /overlaps existing element an unplaced visual at \(0,0\)\+\(18,6\)/,
  );
});

test('rowOfN() and sourceDataDate() refuse an empty list, and rowOfN() more items than columns', () => {
  expect(() => new QsGridLayout().rowOfN([], 2)).toThrow(/rowOfN\(\): no items to place/);
  expect(() => new QsGridLayout().sourceDataDate([])).toThrow(
    /sourceDataDate\(\): no items to place/,
  );
  const many = Array.from({ length: 37 }, (_, i) => t(`v${i}`));
  expect(() => new QsGridLayout().rowOfN(many, 2)).toThrow(
    /rowOfN\(\): 37 items do not fit the 36-column grid at one column each/,
  );
});

test('fromSized() accepts a target whose id is still derived and refuses one whose readable id differs', () => {
  const v = new QsPageTitle({ text: 'x', datasetId: 'DS', visualId: 'pt-1' });
  const ok = LayoutRef.fromSized(v.sized(undefined, 4), v);
  expect(ok.elementId).toBe('pt-1');
  expect(ok.height).toBe(4);
  const other = new QsPageTitle({ text: 'y', datasetId: 'DS', visualId: 'pt-2' });
  expect(() => LayoutRef.fromSized(v.sized(undefined, 4), other)).toThrow(
    /fromSized\(\): the SizedRef names element 'pt-1' but the target visual's id is 'pt-2'/,
  );
  const late = new QsPageTitle({ text: 'late', datasetId: 'DS' });
  const sizedByHand = { elementId: 'whatever', isTextBox: false, height: 3 };
  const lateRef = LayoutRef.fromSized(sizedByHand, late);
  late.placeOn('s');
  expect(lateRef.elementId).toBe(late.visualId); // the target wins once it is placed
});

test('placeAt() refuses past-grid placement and overlapping rectangles', () => {
  const l = new QsGridLayout().placeAt(t('a'), 0, 0, 18, 6);
  expect(() => l.placeAt(t('b'), 20, 0, 18, 6)).toThrow(
    /placeAt\(\) element 'b' at column 20 with span 18 exceeds the 36-column grid/,
  );
  expect(() => l.placeAt(t('b'), 10, 3, 10, 6)).toThrow(
    /rectangle \(10,3\)\+\(10,6\) overlaps existing element 'a' at \(0,0\)\+\(18,6\)/,
  );
  l.placeAt(t('b'), 18, 0, 18, 6);
  expect(l.currentRow).toBe(6);
});

test('a visual without an explicit id resolves its element id when the layout is read, after the sheet places it', () => {
  const v = new QsPageTitle({ text: 'late', datasetId: 'DS' });
  const l = new QsGridLayout().fullWidth(LayoutRef.visual(v), 2);
  expect(() => l.elements).toThrow(/placed on a sheet/);
  v.placeOn('sheet-1');
  expect(l.elements[0].elementId).toBe(v.visualId);
  expect(l.containerWidthPx(v.visualId)).toBe(1920 - 32);
});

test('a table with explicit widths narrower than its cell is centered, and container widths are recorded', () => {
  const brand = {
    column: 'brand',
    agg: '',
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  };
  const table = new QsTable({
    title: 'T',
    datasetId: 'DS',
    groupBy: [brand],
    fieldWidths: { brand: '320px' },
    visualId: 'tbl',
  });
  const l = new QsGridLayout().fullWidth(LayoutRef.visual(table), 8);
  // (320px + 32px of cell padding) / (1920/36) = 6.6, so 7 columns, centered in 36
  expect(l.elements[0]).toEqual(el('tbl', 14, 7, 0, 8));
  expect(l.containerWidthPx('tbl')).toBe(Math.floor((7 * 1920) / 36) - 32);
  expect(l.containerWidthPx('tbl')).toBeGreaterThanOrEqual(320);
  const wide = new QsGridLayout().fullWidth(t('v'), 4);
  expect(wide.containerWidthPx('v')).toBe(1920 - 32);
  expect(wide.containerWidthPx('missing')).toBe(1920);
});

test('a table with a width for some columns keeps its cell: the auto columns take the remaining space, and a width for a column outside the wells is ignored', () => {
  const brand = {
    column: 'brand',
    agg: '',
    colType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    datasetSource: 'DS',
  };
  const cost = {
    column: 'cost',
    agg: 'SUM',
    colType: ColumnType.DECIMAL,
    dataRole: DataRole.MEASURE,
    datasetSource: 'DS',
  };
  const partial = new QsTable({
    title: 'T',
    datasetId: 'DS',
    groupBy: [brand],
    values: [cost],
    fieldWidths: { cost: '120px' },
    visualId: 'tbl-p',
  });
  expect(new QsGridLayout().fullWidth(LayoutRef.visual(partial), 8).elements[0]).toEqual(
    el('tbl-p', 0, 36, 0, 8),
  );
  const stray = new QsTable({
    title: 'T',
    datasetId: 'DS',
    groupBy: [brand],
    fieldWidths: { brand: '320px', nothere: '2000px' },
    visualId: 'tbl-s',
  });
  expect(new QsGridLayout().fullWidth(LayoutRef.visual(stray), 8).elements[0]).toEqual(
    el('tbl-s', 14, 7, 0, 8),
  );
});

const brandDim = {
  column: 'brand',
  agg: '',
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
};
const costSum = {
  column: 'cost',
  agg: 'SUM',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};
const allExplicit = (visualId: string) =>
  new QsTable({
    title: 'T',
    datasetId: 'DS',
    groupBy: [brandDim],
    values: [costSum],
    fieldWidths: { brand: '100px', cost: '100px' },
    visualId,
  });

test('a table whose columns all have an explicit width lands in a cell wide enough for them', () => {
  const l = new QsGridLayout().fullWidth(LayoutRef.visual(allExplicit('tbl-e')), 8);
  // 200px of columns plus 32px of cell padding need 5 of the 53.3px grid columns
  expect(l.elements[0]).toEqual(el('tbl-e', 15, 5, 0, 8));
  expect(l.containerWidthPx('tbl-e')).toBeGreaterThanOrEqual(200);
  const row = new QsGridLayout().rowOfN([LayoutRef.visual(allExplicit('tbl-r')), t('side')], 8);
  expect(row.containerWidthPx('tbl-r')).toBeGreaterThanOrEqual(200);
});

test('placeAt is manual placement: a table keeps the column index and span it was given', () => {
  const l = new QsGridLayout().placeAt(LayoutRef.visual(allExplicit('tbl-m')), 3, 0, 20, 8);
  expect(l.elements[0]).toEqual(el('tbl-m', 3, 20, 0, 8));
  expect(l.containerWidthPx('tbl-m')).toBe(Math.floor((20 * 1920) / 36) - 32);
});

test('skipRows refuses a negative, fractional or non-finite count by name', () => {
  const l = new QsGridLayout().fullWidth(t('a'), 4);
  expect(() => l.skipRows(-4)).toThrow(/skipRows\(\): n must be a non-negative integer, got -4/);
  expect(() => l.skipRows(0.5)).toThrow(/skipRows\(\): n must be a non-negative integer, got 0.5/);
  expect(() => l.skipRows(NaN)).toThrow(/skipRows\(\): n must be a non-negative integer, got NaN/);
  expect(l.currentRow).toBe(4);
  expect(l.skipRows(0).skipRows(2).currentRow).toBe(6);
});

test('every append refuses a rectangle that overlaps an element already placed, and a refused row places nothing', () => {
  const l = new QsGridLayout().placeAt(t('a'), 30, 0, 6, 4);
  Object.assign(l, { cursor: 0 }); // what a negative skipRows used to do: the cursor lands inside a placed element
  expect(() => l.rowOfN([t('x'), t('y')], 4)).toThrow(
    /rowOfN\(\) rectangle \(18,0\)\+\(18,4\) overlaps existing element 'a' at \(30,0\)\+\(6,4\)/,
  );
  expect(() => l.fullWidth(t('z'), 2)).toThrow(
    /fullWidth\(\) rectangle \(0,0\)\+\(36,2\) overlaps/,
  );
  expect(l.elements.map((e) => e.elementId)).toEqual(['a']);
});

test('containerWidthPx answers for a placed visual while another element is unplaced, and names the unplaced element when the id is not found', () => {
  const late = new QsPageTitle({ text: 'late', datasetId: 'DS' });
  const l = new QsGridLayout().fullWidth(t('a'), 2).fullWidth(LayoutRef.visual(late), 2);
  expect(l.containerWidthPx('a')).toBe(1920 - 32);
  let caught: unknown;
  try {
    l.containerWidthPx('nope');
  } catch (e) {
    caught = e;
  }
  expect(UnplacedVisualError.isUnplacedVisualError(caught)).toBe(true);
  expect((caught as Error).message).toMatch(/layout element at column 0, row 2 \(36 x 2\)/);
});

test('toLayout emits a FIXED 1920px canvas, RESPONSIVE on request, and refuses out-of-schema values', () => {
  const l = new QsGridLayout().fullWidth(t('a'), 2);
  expect(l.toLayout()).toEqual({
    configuration: {
      gridLayout: {
        elements: [el('a', 0, 36, 0, 2)],
        canvasSizeOptions: {
          screenCanvasSizeOptions: { resizeOption: 'FIXED', optimizedViewPortWidth: '1920px' },
        },
      },
    },
  });
  l.responsive = true;
  expect(l.toLayout().configuration.gridLayout!.canvasSizeOptions).toEqual({
    screenCanvasSizeOptions: { resizeOption: 'RESPONSIVE' },
  });
  const deep = new QsGridLayout().skipRows(9010).fullWidth(t('b'), 2);
  expect(() => deep.toLayout()).toThrow(
    /grid element 'b' has RowIndex 9010; the GridLayoutElement schema allows 0 to 9009/,
  );
});

test('every entry point refuses a rowSpan that is not an integer from 1 to 21, by its own name, and places nothing', () => {
  for (const bad of [-2, 0, 22, 1.5, Number.NaN]) {
    const msg = `rowSpan must be an integer from 1 to 21, got ${bad}`;
    const l = new QsGridLayout().fullWidth(t('a'), 2);
    expect(() => l.fullWidth(t('b'), bad)).toThrow(new RegExp(`fullWidth\\(\\) ${msg}`));
    expect(() => l.rowOfN([t('c'), t('d')], bad)).toThrow(new RegExp(`rowOfN\\(\\) ${msg}`));
    expect(() => l.placeAt(t('e'), 0, 5, 4, bad)).toThrow(new RegExp(`placeAt\\(\\) ${msg}`));
    expect(l.elements).toEqual([el('a', 0, 36, 0, 2)]);
    // the cursor did not move, so the next valid call lands where it should
    expect(l.fullWidth(t('f'), 3).elements[1]).toEqual(el('f', 0, 36, 2, 3));
  }
  // the refusal names the call that was wrong, not the next innocent one
  const l = new QsGridLayout().fullWidth(t('a'), 4);
  expect(() => l.fullWidth(t('b'), -2)).toThrow(/fullWidth\(\) rowSpan must be an integer/);
  expect(() => l.fullWidth(t('c'), 4)).not.toThrow();
});

test('sourceDataDate places a text box at 10 columns and splits the rest over the date visuals', () => {
  const tb = LayoutRef.textBox({ sheetTextBoxId: 'desc', content: '<text-box/>' });
  const l = new QsGridLayout().sourceDataDate([tb, t('d1'), t('d2'), t('d3')]);
  expect(l.elements).toEqual([
    el('desc', 0, 10, 0, 2, 'TEXT_BOX'),
    el('d1', 10, 8, 0, 2),
    el('d2', 18, 8, 0, 2),
    el('d3', 26, 10, 0, 2),
  ]);
  expect(new QsGridLayout().sourceDataDate([t('only')]).elements).toEqual([
    el('only', 0, 36, 0, 2),
  ]);
});

test('placement refuses an element past the 36-column grid or at a negative row, naming the element', () => {
  const l = new QsGridLayout();
  expect(() => l.placeAt(t('wide'), 30, 0, 8, 2)).toThrow(
    /placeAt\(\) element 'wide' at column 30 with span 8 exceeds the 36-column grid/,
  );
  expect(() => l.placeAt(t('up'), 0, -1, 4, 2)).toThrow(
    /placeAt\(\) element 'up' is at row -1; rows start at 0/,
  );
  expect(() => l.placeAt(t('left'), -2, 0, 4, 2)).toThrow(
    /placeAt\(\) element 'left' is at column -2; columns start at 0/,
  );
  expect(l.elements).toEqual([]); // nothing was placed by a refused call
  // control: an element that ends exactly on the grid edge is accepted
  expect(l.placeAt(t('edge'), 28, 0, 8, 2).elements).toEqual([el('edge', 28, 8, 0, 2)]);
});
