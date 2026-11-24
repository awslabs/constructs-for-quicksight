// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { DuplicateVisualIdError, VisualPlacementError } from '../../src/errors';
import { QsVisual } from '../../src/visuals/base';
import { SheetBuilder } from '../../src/visuals/builder';
import { QsLineChart } from '../../src/visuals/charts';
import { Formats } from '../../src/visuals/formats';
import { QsKpi } from '../../src/visuals/kpi';

const cost: FieldAgg = {
  column: 'cost',
  agg: 'SUM',
  fmt: Formats.CURRENCY_USD,
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'Sales',
};
const sales: FieldAgg = { ...cost, column: 'sales' };

test('a fluent sheet: logo, title, section, kpi row, side-by-side charts, text box', () => {
  const builder = new SheetBuilder({
    sheetId: 'ad-overview',
    name: 'Advertising Overview',
    datasetId: 'Sales',
  })
    .logo('${logo_html_url}')
    .title('Advertising Overview')
    .section('Key Metrics')
    .kpiRow([
      { title: 'Spend', value: cost },
      { title: 'Revenue', value: sales },
    ])
    .sideBySide(
      new QsLineChart({
        title: 'Spend',
        datasetId: 'Sales',
        categoryColumn: 'date',
        values: [cost],
        sortBy: 'date',
      }),
      new QsLineChart({
        title: 'Revenue',
        datasetId: 'Sales',
        categoryColumn: 'date',
        values: [sales],
        sortBy: 'date',
      }),
    )
    .textBox('<text-box>note</text-box>', { rowSpan: 2 });
  expect(builder.layout.elements.map((e) => e.elementId)).toHaveLength(8); // the builder places each visual as it adds it, so derived ids are readable before toSheet()
  const sheet = builder.toSheet();
  expect(sheet.sheetId).toBe('ad-overview');
  const def = sheet.toSheetDefinition();
  expect(def.visuals!.map((v) => Object.keys(v)[0])).toEqual([
    'customContentVisual',
    'insightVisual',
    'insightVisual',
    'kpiVisual',
    'kpiVisual',
    'lineChartVisual',
    'lineChartVisual',
  ]);
  const ids = def.visuals!.map((v) => (Object.values(v)[0] as { visualId: string }).visualId);
  expect(ids.every((id) => /^[0-9a-f]{12}$/.test(id))).toBe(true);
  expect(new Set(ids).size).toBe(7); // distinct keys give distinct ids; the logo, title and section share the empty key and are told apart by ordinal (0, 1, 2)
  expect(ids.slice(0, 3)).toEqual(
    [0, 1, 2].map((o) => QsVisual.deriveId('ad-overview', '', 'Sales', [], o)),
  );
  const els = def.layouts![0].configuration.gridLayout!.elements;
  expect(els.map((e) => [e.rowIndex, e.rowSpan, e.columnIndex, e.columnSpan])).toEqual([
    [0, 3, 0, 36],
    [3, 2, 0, 36],
    [5, 2, 0, 36],
    [7, 4, 0, 18],
    [7, 4, 18, 18],
    [11, 12, 0, 18],
    [11, 12, 18, 18],
    [23, 2, 0, 36],
  ]);
  expect(els.slice(0, 7).map((e) => e.elementId)).toEqual(ids);
  expect(def.textBoxes).toEqual([
    { sheetTextBoxId: 'ad-overview-tb-001', content: '<text-box>note</text-box>' },
  ]);
});

test('a visual with no dataset uses the builder default; a builder with none refuses', () => {
  const s = new SheetBuilder({ sheetId: 's', name: 'S', datasetId: 'Sales' })
    .kpi({ title: 'x', value: cost })
    .toSheet();
  expect(s.visuals[0].datasetId).toBe('Sales');
  expect(() =>
    new SheetBuilder({ sheetId: 's', name: 'S' }).kpi({ title: 'x', value: cost }),
  ).toThrow(/no datasetId and the builder has no default/);
});

test('the builder refuses an explicit id that repeats one it already took, and a hand-placed visual that does not fit', () => {
  const b = new SheetBuilder({ sheetId: 's', name: 'S', datasetId: 'Sales' }).kpi({
    title: 'a',
    value: cost,
    visualId: 'same',
  });
  expect(() => b.kpi({ title: 'b', value: cost, visualId: 'same' })).toThrow(
    DuplicateVisualIdError,
  );
  expect(b.toSheet().visuals.map((v) => v.visualId)).toEqual(['same']); // the refused visual left no ordinal, no placement and no entry behind: the builder stays usable
  const stray = new QsLineChart({
    title: 'x',
    datasetId: 'Sales',
    categoryColumn: 'date',
    values: [cost],
    sortBy: 'date',
  });
  stray.placeOn('another-sheet');
  expect(() => new SheetBuilder({ sheetId: 's', name: 'S' }).fullWidthVisual(stray)).toThrow(
    VisualPlacementError,
  );
  const fits = new QsLineChart({
    title: 'y',
    datasetId: 'Sales',
    categoryColumn: 'date',
    values: [cost],
    sortBy: 'date',
  });
  fits.placeOn('s'); // ordinal 0 by hand, the builder's first of that key
  expect(
    new SheetBuilder({ sheetId: 's', name: 'S' }).fullWidthVisual(fits).toSheet().visuals[0]
      .visualId,
  ).toBe(fits.visualId);
});

test('the same object added twice is a duplicate, never a misplacement; a derived id is checked before the visual is placed; a batch is checked whole before any member is placed', () => {
  const twice = new QsLineChart({
    title: 'x',
    datasetId: 'Sales',
    categoryColumn: 'date',
    values: [cost],
    sortBy: 'date',
  });
  const b = new SheetBuilder({ sheetId: 's', name: 'S' }).fullWidthVisual(twice);
  expect(() => b.fullWidthVisual(twice)).toThrow(DuplicateVisualIdError);
  expect(() => b.fullWidthVisual(twice)).toThrow(/the same visual object was added twice/);
  expect(b.toSheet().visuals).toHaveLength(1);
  // an explicit id equal to the derived id the next same-key visual would take (ordinal 1) is caught before that visual is placed
  const b2 = new SheetBuilder({ sheetId: 's', name: 'S', datasetId: 'Sales' }).kpi({
    title: 'e',
    value: cost,
    visualId: QsVisual.deriveId('s', 'QsKpi', 'Sales', ['cost'], 1),
  });
  const late = new QsKpi({ title: 'l', datasetId: 'Sales', value: cost });
  expect(() => b2.fullWidthVisual(late)).toThrow(DuplicateVisualIdError);
  expect(late.placement).toBeUndefined();
  expect(b2.toSheet().visuals).toHaveLength(1);
  // a batch is checked whole: placing the first member, pushing it and then refusing the second would leave a visual the layout does not hold
  const pair = new QsLineChart({
    title: 'p',
    datasetId: 'Sales',
    categoryColumn: 'date',
    values: [cost],
    sortBy: 'date',
  });
  const b3 = new SheetBuilder({ sheetId: 's', name: 'S' });
  expect(() => b3.sideBySide(pair, pair)).toThrow(
    /the same visual object was added twice \(it is member #0 of this call\)/,
  );
  expect(pair.placement).toBeUndefined();
  expect(b3.layout.elements).toHaveLength(0);
  expect(b3.toSheet().visuals).toHaveLength(0); // neither member was placed, pushed or counted
  expect(b3.sideBySide(pair, late).toSheet().visuals).toHaveLength(2); // the builder stays usable and the corrected call is accepted
  const b4 = new SheetBuilder({ sheetId: 's', name: 'S', datasetId: 'Sales' });
  expect(() =>
    b4.kpiRow([
      { title: 'a', value: cost, visualId: 'same' },
      { title: 'b', value: cost, visualId: 'same' },
    ]),
  ).toThrow(/the id 'same' repeats member #0 of this call's/);
  expect(b4.toSheet().visuals).toHaveLength(0);
  expect(b4.layout.elements).toHaveLength(0); // no KPI of the refused row was taken
});

test('a refusal from the grid leaves the builder as it was: no visual placed without a cell, and toSheet() still builds', () => {
  const item = { title: 'Spend', value: cost };
  const b = new SheetBuilder({ sheetId: 's', name: 'S', datasetId: 'Sales' }).title('A');
  expect(() => b.kpi(item, -2)).toThrow(
    /fullWidth\(\) rowSpan must be an integer from 1 to 21, got -2/,
  );
  expect(() => b.kpiRow([item, item], -2)).toThrow(
    /rowOfN\(\) rowSpan must be an integer from 1 to 21, got -2/,
  );
  b.title('B');
  const sheet = b.toSheet();
  expect(sheet.layout.elements).toHaveLength(2);
  expect(sheet.visuals).toHaveLength(2);
});

test('rowOfVisuals with more visuals than columns refuses and the builder stays usable; the visuals stay unplaced and reusable', () => {
  const b = new SheetBuilder({ sheetId: 's', name: 'S', datasetId: 'Sales' }).title('A');
  const many = Array.from(
    { length: 37 },
    (_, i) => new QsKpi({ title: `k${i}`, datasetId: 'Sales', value: cost, visualId: `k-${i}` }),
  );
  expect(() => b.rowOfVisuals(many, 4)).toThrow(/rowOfN\(\): 37 items do not fit/);
  expect(many[0].placement).toBeUndefined();
  b.rowOfVisuals(many.slice(0, 3), 4);
  const sheet = b.toSheet();
  expect(sheet.layout.elements).toHaveLength(4);
  expect(many[0].placement).toBeDefined();
});

test('a refused hand-placed overlap through fullWidthVisual leaves the builder usable', () => {
  const b = new SheetBuilder({ sheetId: 's', name: 'S', datasetId: 'Sales' }).title('A');
  const v = new QsKpi({ title: 'x', datasetId: 'Sales', value: cost, visualId: 'x-1' });
  expect(() => b.fullWidthVisual(v, -2)).toThrow(/rowSpan must be an integer from 1 to 21/);
  expect(v.placement).toBeUndefined();
  b.fullWidthVisual(v, 4);
  expect(b.toSheet().layout.elements.map((e) => e.elementId)).toHaveLength(2);
});

test('skipRows through the builder refuses a negative count, so two visuals never share a cell', () => {
  const b = new SheetBuilder({ sheetId: 's', name: 'S', datasetId: 'Sales' }).title('A');
  expect(() => b.skipRows(-2)).toThrow(/skipRows\(\): n must be a non-negative integer, got -2/);
  expect(
    b
      .skipRows(1)
      .title('B')
      .layout.elements.map((e) => e.rowIndex),
  ).toEqual([0, 3]);
});
