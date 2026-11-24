// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { DuplicateVisualIdError, VisualPlacementError } from '../../src/errors';
import { LayoutElementType, Visual } from '../../src/generated';
import { QsVisual } from '../../src/visuals/base';
import { ParameterControl } from '../../src/visuals/controls';
import { QsKpi } from '../../src/visuals/kpi';
import { LayoutRef, QsGridLayout } from '../../src/visuals/layout';
import { QsSheet, injectDateTimeHierarchies, slug } from '../../src/visuals/sheet';
import { QsTable } from '../../src/visuals/tables';

const cost: FieldAgg = {
  column: 'cost',
  agg: 'SUM',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};
const brand: FieldAgg = {
  column: 'brand',
  agg: '',
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
};

test('slug lowercases, folds & to and, strips punctuation and caps at 40', () => {
  expect(slug('Sales & Returns (EU)')).toBe('sales-and-returns-eu');
  expect(slug('x'.repeat(50))).toHaveLength(40);
});

test('sheet id derives from the name and the definition carries visuals, one layout and text boxes', () => {
  const kpi = new QsKpi({ title: 'Spend', datasetId: 'DS', value: cost, visualId: 'k1' });
  const layout = new QsGridLayout()
    .fullWidth(LayoutRef.visual(kpi), 4)
    .fullWidth(LayoutRef.id('tb1', true), 2);
  const sheet = new QsSheet({
    name: 'Overview',
    visuals: [kpi],
    layout,
    textBoxes: [{ sheetTextBoxId: 'tb1', content: '<text-box>hi</text-box>' }],
  });
  expect(sheet.sheetId).toMatch(/^sheet-overview-[0-9a-f]{8}$/);
  const def = sheet.toSheetDefinition();
  expect(def.sheetId).toBe(sheet.sheetId);
  expect(def.name).toBe('Overview');
  expect(def.contentType).toBe('INTERACTIVE');
  expect(def.visuals).toHaveLength(1);
  expect(def.layouts).toHaveLength(1);
  expect(def.textBoxes).toEqual([{ sheetTextBoxId: 'tb1', content: '<text-box>hi</text-box>' }]);
  expect(def.filterControls).toBeUndefined();
  expect(def.parameterControls).toBeUndefined();
  expect(def.sheetControlLayouts).toBeUndefined();
});

test('the layout container width reaches the table through the sheet context', () => {
  const table = new QsTable({
    title: 'T',
    datasetId: 'DS',
    groupBy: [brand],
    values: [cost],
    visualId: 'tbl-1',
  });
  const neighbor = new QsKpi({ title: 'N', datasetId: 'DS', value: cost, visualId: 'k-neighbor' });
  const half = new QsGridLayout().halfRow(LayoutRef.visual(table), LayoutRef.visual(neighbor), 8);
  const def = new QsSheet({
    name: 'S',
    visuals: [table, neighbor],
    layout: half,
  }).toSheetDefinition();
  const width =
    def.visuals![0].tableVisual!.chartConfiguration!.fieldOptions!.selectedFieldOptions![0].width;
  expect(width).toBe(`${Math.floor(((18 * 1920) / 36 - 32) / 2)}px`);
});

test('visual ids derive from the sheet id, the stable key and the same-key ordinal, reach the definition and the layout; an explicit id that repeats a placed one is refused', () => {
  const a = new QsKpi({ title: 'A', datasetId: 'DS', value: cost });
  const b = new QsKpi({ title: 'B', datasetId: 'DS', value: cost }); // same dataset, column and kind: the same key, so the next ordinal
  const layout = new QsGridLayout().halfRow(LayoutRef.visual(a), LayoutRef.visual(b), 4);
  const sheet = new QsSheet({ name: 'Ids', visuals: [a, b], layout, sheetId: 'sheet-ids' });
  expect(a.visualId).toBe(QsVisual.deriveId('sheet-ids', 'QsKpi', 'DS', ['cost'], 0));
  expect(b.visualId).toBe(QsVisual.deriveId('sheet-ids', 'QsKpi', 'DS', ['cost'], 1));
  const def = sheet.toSheetDefinition();
  expect(def.visuals![0].kpiVisual!.visualId).toBe(a.visualId);
  expect(def.layouts![0].configuration.gridLayout!.elements[1].elementId).toBe(b.visualId);
  const c = new QsKpi({ title: 'C', datasetId: 'DS', value: cost });
  const d = new QsKpi({
    title: 'D',
    datasetId: 'DS',
    value: cost,
    visualId: QsVisual.deriveId('sheet-dup', 'QsKpi', 'DS', ['cost'], 0), // an explicit id equal to c's derived one
  });
  let caught: unknown;
  try {
    new QsSheet({
      name: 'Dup',
      visuals: [c, d],
      layout: new QsGridLayout().halfRow(LayoutRef.visual(c), LayoutRef.visual(d), 4),
      sheetId: 'sheet-dup',
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(DuplicateVisualIdError);
  // d's explicit id equals the id c would derive at ordinal 0. c is unplaced after the refusal (the whole list is checked
  // before any visual changes), so reading c.visualId here would throw UnplacedVisualError.
  expect(caught).toMatchObject({
    name: 'DuplicateVisualIdError',
    sheetId: 'sheet-dup',
    visualId: d.visualId,
  });
  expect(c.placement).toBeUndefined();
  expect((caught as Error).message).toMatch(/^sheet 'Dup': visual #1 repeats the id/); // the detail alone, no class-name prefix
});

test('the same visual object listed twice is a duplicate, not a misplacement, and no visual changes state before every check has run', () => {
  const one = new QsKpi({ title: 'one', datasetId: 'DS', value: cost });
  let caught: unknown;
  try {
    new QsSheet({
      name: 'Twice',
      visuals: [one, one],
      layout: new QsGridLayout().halfRow(LayoutRef.visual(one), LayoutRef.visual(one), 4),
      sheetId: 'sheet-twice',
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(DuplicateVisualIdError);
  expect((caught as Error).message).toMatch(
    /^sheet 'Twice': visual #1 is the same object as visual #0/,
  );
  expect(one.placement).toBeUndefined(); // nothing was placed: the whole list is checked before any visual changes
  expect(
    new QsSheet({
      name: 'Twice',
      visuals: [one],
      layout: new QsGridLayout().fullWidth(LayoutRef.visual(one), 4),
      sheetId: 'sheet-twice',
    }).visuals[0].visualId,
  ).toBe(QsVisual.deriveId('sheet-twice', 'QsKpi', 'DS', ['cost'], 0)); // the corrected retry is accepted
  // an explicit id equal to the derived id a later same-key visual would take (ordinal 1, the explicit one having taken ordinal 0) is refused before that visual is placed
  const explicit = new QsKpi({
    title: 'e',
    datasetId: 'DS',
    value: cost,
    visualId: QsVisual.deriveId('sheet-pre', 'QsKpi', 'DS', ['cost'], 1),
  });
  const later = new QsKpi({ title: 'l', datasetId: 'DS', value: cost });
  expect(
    () =>
      new QsSheet({
        name: 'Pre',
        visuals: [explicit, later],
        layout: new QsGridLayout().halfRow(LayoutRef.visual(explicit), LayoutRef.visual(later), 4),
        sheetId: 'sheet-pre',
      }),
  ).toThrow(DuplicateVisualIdError);
  expect(later.placement).toBeUndefined(); // checked through idAfterPlacement, never placed
  expect(explicit.placement).toBeUndefined(); // the earlier member of a refused list is left unplaced too
});

test('a visual placed by hand is accepted at the ordinal the sheet would assign and refused at any other, or on another sheet', () => {
  const first = new QsKpi({ title: 'first', datasetId: 'DS', value: cost });
  first.placeOn('sheet-hand'); // ordinal 0 by hand: what the sheet would assign to its first same-key visual
  const second = new QsKpi({ title: 'second', datasetId: 'DS', value: cost });
  second.placeOn('sheet-hand', 1); // the next same-key sibling, counted by the caller
  const ok = new QsSheet({
    name: 'Hand',
    visuals: [first, second],
    layout: new QsGridLayout().halfRow(LayoutRef.visual(first), LayoutRef.visual(second), 4),
    sheetId: 'sheet-hand',
  });
  expect(ok.visuals.map((v) => v.visualId)).toEqual([
    QsVisual.deriveId('sheet-hand', 'QsKpi', 'DS', ['cost'], 0),
    QsVisual.deriveId('sheet-hand', 'QsKpi', 'DS', ['cost'], 1),
  ]);
  const twin = new QsKpi({ title: 'twin', datasetId: 'DS', value: cost });
  twin.placeOn('sheet-hand'); // a second ordinal 0 by hand: placeOn throws nothing (it sees no sibling), so twin has first's id
  expect(twin.visualId).toBe(first.visualId);
  let caught: unknown;
  try {
    new QsSheet({
      name: 'Hand',
      visuals: [first, twin],
      layout: new QsGridLayout().halfRow(LayoutRef.visual(first), LayoutRef.visual(twin), 4),
      sheetId: 'sheet-hand',
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(VisualPlacementError); // the sheet sees the misfit: twin's recorded ordinal 0 is not the sheet's count 1 for that key
  expect(caught).toMatchObject({
    name: 'VisualPlacementError',
    sheetId: 'sheet-hand',
    ordinal: 1,
  });
  expect((caught as Error).message).toMatch(
    /^sheet 'Hand': visual #1 was placed by hand on sheet 'sheet-hand' at ordinal 0, but the next ordinal for its key is 1/,
  );
  const elsewhere = new QsKpi({ title: 'elsewhere', datasetId: 'DS', value: cost });
  elsewhere.placeOn('sheet-other');
  const placeElsewhere = (): QsSheet =>
    new QsSheet({
      name: 'Hand',
      visuals: [elsewhere],
      layout: new QsGridLayout().fullWidth(LayoutRef.visual(elsewhere), 4),
      sheetId: 'sheet-hand',
    });
  expect(placeElsewhere).toThrow(VisualPlacementError);
  expect(placeElsewhere).toThrow(/placed by hand on sheet 'sheet-other'/);
});

test('refuses two visuals whose field ids collide', () => {
  const a = new QsTable({
    title: 'A',
    datasetId: 'DS',
    groupBy: [brand],
    values: [cost],
    visualId: 'a-7',
  });
  const b = new QsTable({
    title: 'B',
    datasetId: 'DS',
    groupBy: [brand],
    values: [cost],
    visualId: 'b-7',
  }); // distinct ids, one numeric tail, so the same field ids
  const layout = new QsGridLayout().halfRow(LayoutRef.visual(a), LayoutRef.visual(b), 8);
  expect(() => new QsSheet({ name: 'S', visuals: [a, b], layout }).toSheetDefinition()).toThrow(
    /field id 'brand.grp.7' is used by visuals 'a-7' and 'b-7'/,
  );
});

test('injectDateTimeHierarchies adds a hierarchy and hierarchy ids for every date field a visual lacks', () => {
  const visuals = [
    {
      barChartVisual: {
        visualId: 'b',
        chartConfiguration: {
          fieldWells: {
            barChartAggregatedFieldWells: {
              category: [
                {
                  dateDimensionField: {
                    fieldId: 'd.cat.1',
                    column: { dataSetIdentifier: 'DS', columnName: 'day' },
                  },
                },
              ],
              values: [],
            },
          },
        },
        columnHierarchies: [],
      },
    },
  ] as unknown as Visual[];
  const out = injectDateTimeHierarchies(visuals);
  expect(out[0].barChartVisual!.columnHierarchies).toEqual([
    { dateTimeHierarchy: { hierarchyId: 'day' } },
  ]);
  expect(
    out[0].barChartVisual!.chartConfiguration!.fieldWells!.barChartAggregatedFieldWells!
      .category![0].dateDimensionField!.hierarchyId,
  ).toBe('day');
  expect(visuals[0].barChartVisual!.columnHierarchies).toEqual([]); // the input is left as it was
  const noSlot = injectDateTimeHierarchies([
    { kpiVisual: { visualId: 'k', chartConfiguration: {} } },
  ] as unknown as Visual[]);
  expect(noSlot[0].kpiVisual!.columnHierarchies).toBeUndefined();
});

test('scope filters become typed filter groups with deterministic ids and refusals', () => {
  const kpi = new QsKpi({ title: 'x', datasetId: 'DS', value: cost, visualId: 'k1' });
  const sheet = new QsSheet({
    name: 'Detail',
    visuals: [kpi],
    layout: new QsGridLayout().fullWidth(LayoutRef.visual(kpi), 4),
    sheetId: 'sheet-detail-0000',
  });
  sheet.scopeFilter({ datasetId: 'DS', column: 'Region', values: ['EU'] }).scopeRangeFilter({
    datasetId: 'DS',
    column: 'Units',
    minimum: 0,
    includeMinimum: false,
    visualIds: ['k1'],
    filterId: 'units-pos',
  });
  // a derived scope id carries the whole sheet id, so two sheets never share one
  expect(sheet.scopeFilterGroups()).toEqual([
    {
      filterGroupId: 'scope-grp-region-sheet-detail-0000',
      filters: [
        {
          categoryFilter: {
            filterId: 'scope-region-sheet-detail-0000',
            column: { dataSetIdentifier: 'DS', columnName: 'Region' },
            configuration: {
              filterListConfiguration: { matchOperator: 'CONTAINS', categoryValues: ['EU'] },
            },
          },
        },
      ],
      scopeConfiguration: {
        selectedSheets: {
          sheetVisualScopingConfigurations: [
            { sheetId: 'sheet-detail-0000', scope: 'ALL_VISUALS' },
          ],
        },
      },
      status: 'ENABLED',
      crossDataset: 'SINGLE_DATASET',
    },
    {
      filterGroupId: 'units-pos-grp',
      filters: [
        {
          numericRangeFilter: {
            filterId: 'units-pos',
            column: { dataSetIdentifier: 'DS', columnName: 'Units' },
            nullOption: 'NON_NULLS_ONLY',
            rangeMinimum: { staticValue: 0 },
            includeMinimum: false,
          },
        },
      ],
      scopeConfiguration: {
        selectedSheets: {
          sheetVisualScopingConfigurations: [
            { sheetId: 'sheet-detail-0000', scope: 'SELECTED_VISUALS', visualIds: ['k1'] },
          ],
        },
      },
      status: 'ENABLED',
      crossDataset: 'SINGLE_DATASET',
    },
  ]);
  expect(() => sheet.scopeFilter({ datasetId: 'DS', column: 'Region', values: ['US'] })).toThrow(
    /already has a filter group with this id; pass a filterId of its own/,
  );
  expect(() => sheet.scopeRangeFilter({ datasetId: 'DS', column: 'X' })).toThrow(
    /needs a minimum, a maximum or both/,
  );
  expect(() =>
    sheet.scopeRangeFilter({ datasetId: 'DS', column: 'X', minimum: 5, maximum: 1 }),
  ).toThrow(/minimum 5 > maximum 1/);
  expect(() =>
    sheet.scopeRangeFilter({ datasetId: 'DS', column: 'Y', minimum: 1, visualIds: [] }),
  ).toThrow(/visualIds is empty/);
  expect(() =>
    sheet.scopeRangeFilter({ datasetId: 'DS', column: 'Z', minimum: 1, visualIds: ['nope'] }),
  ).toThrow(/visualIds \["nope"\] are not visuals of this sheet/);
  expect(
    sheet
      .scopeFilter({ datasetId: 'DS', column: 'Flag', values: [], selectAll: true })
      .scopeFilterGroups()[2].filters[0].categoryFilter!.configuration.filterListConfiguration,
  ).toEqual({ matchOperator: 'CONTAINS', selectAllOptions: 'FILTER_ALL_VALUES' });
});

test('the caller cannot change the sheet through the arrays it passed or got back', () => {
  const kpi = new QsKpi({ title: 'x', datasetId: 'DS', value: cost, visualId: 'k1' });
  const visuals = [kpi];
  const sheet = new QsSheet({
    name: 'Copy',
    visuals,
    layout: new QsGridLayout().fullWidth(LayoutRef.visual(kpi), 4),
    sheetId: 'sheet-copy',
  });
  visuals.push(new QsKpi({ title: 'y', datasetId: 'DS', value: cost, visualId: 'k2' }));
  expect(sheet.visuals).toHaveLength(1);
  sheet.scopeFilter({ datasetId: 'DS', column: 'Region', values: ['EU'] });
  const groups = sheet.scopeFilterGroups();
  groups[0].filters.length = 0;
  expect(sheet.scopeFilterGroups()[0].filters).toHaveLength(1);
});

test('controls set after construction land on the definition', () => {
  const kpi = new QsKpi({ title: 'x', datasetId: 'DS', value: cost, visualId: 'k1' });
  const sheet = new QsSheet({
    name: 'S',
    visuals: [kpi],
    layout: new QsGridLayout().fullWidth(LayoutRef.visual(kpi), 4),
  });
  sheet.parameterControls = [
    ParameterControl.datePicker({ controlId: 'c1', title: 'Date', sourceParameter: 'D' }),
  ];
  sheet.sheetControlLayouts = [
    {
      configuration: {
        gridLayout: {
          elements: [
            {
              elementId: 'c1',
              elementType: LayoutElementType.PARAMETER_CONTROL,
              columnSpan: 6,
              rowSpan: 1,
            },
          ],
        },
      },
    },
  ];
  const def = sheet.toSheetDefinition();
  expect(def.parameterControls).toHaveLength(1);
  expect(def.sheetControlLayouts).toHaveLength(1);
});

const kpiOf = (visualId: string) =>
  new QsKpi({ title: visualId, datasetId: 'DS', value: cost, visualId });

test('two sheets whose names share a prefix get distinct scope group and filter ids for the same column', () => {
  const scoped = (name: string) => {
    const k = kpiOf('k1');
    const sheet = new QsSheet({
      name,
      visuals: [k],
      layout: new QsGridLayout().fullWidth(LayoutRef.visual(k), 4),
    });
    sheet.scopeFilter({ datasetId: 'DS', column: 'Region', values: ['EU'] });
    sheet.scopeRangeFilter({ datasetId: 'DS', column: 'Units', minimum: 0 });
    const [category, range] = sheet.scopeFilterGroups();
    return [
      category.filterGroupId,
      category.filters[0].categoryFilter!.filterId,
      range.filterGroupId,
      range.filters[0].numericRangeFilter!.filterId,
    ];
  };
  const ids = [...scoped('Advertising Overview'), ...scoped('Advertising Overview 2')];
  expect(new Set(ids).size).toBe(8);
});

test('a layout element with no visual or text box, and a visual or text box with no layout element, are refused by name', () => {
  const k1 = kpiOf('k1');
  const k2 = kpiOf('k2');
  const tb = { sheetTextBoxId: 'tb1', content: '<text-box>hi</text-box>' };
  expect(
    () =>
      new QsSheet({
        name: 'Gap',
        visuals: [k1],
        layout: new QsGridLayout()
          .fullWidth(LayoutRef.visual(k1), 4)
          .fullWidth(LayoutRef.id('ghost'), 2),
      }),
  ).toThrow(/sheet 'Gap': layout element 'ghost' names no visual of this sheet/);
  expect(
    () =>
      new QsSheet({
        name: 'Gap',
        visuals: [k1],
        layout: new QsGridLayout()
          .fullWidth(LayoutRef.visual(k1), 4)
          .fullWidth(LayoutRef.id('tb-ghost', true), 2),
      }),
  ).toThrow(/sheet 'Gap': layout element 'tb-ghost' names no text box of this sheet/);
  expect(
    () =>
      new QsSheet({
        name: 'Gap',
        visuals: [k1, k2],
        layout: new QsGridLayout().fullWidth(LayoutRef.visual(k1), 4),
      }),
  ).toThrow(/sheet 'Gap': visual 'k2' has no layout element/);
  expect(
    () =>
      new QsSheet({
        name: 'Gap',
        visuals: [k1],
        textBoxes: [tb],
        layout: new QsGridLayout().fullWidth(LayoutRef.visual(k1), 4),
      }),
  ).toThrow(/sheet 'Gap': text box 'tb1' has no layout element/);
  const stranger = new QsKpi({ title: 'x', datasetId: 'DS', value: cost }); // a derived id, placed on no sheet
  expect(
    () =>
      new QsSheet({
        name: 'Gap',
        visuals: [k1],
        layout: new QsGridLayout()
          .fullWidth(LayoutRef.visual(k1), 4)
          .fullWidth(LayoutRef.visual(stranger), 4),
      }),
  ).toThrow(/sheet 'Gap': a layout element holds a visual that is not on this sheet/);
  // the matching sheet is accepted
  expect(
    () =>
      new QsSheet({
        name: 'Gap',
        visuals: [k1],
        textBoxes: [tb],
        layout: new QsGridLayout()
          .fullWidth(LayoutRef.visual(k1), 4)
          .fullWidth(LayoutRef.textBox(tb), 2),
      }),
  ).not.toThrow();
});

test('a refused layout cross-check places no visual, so the corrected list is accepted', () => {
  const k = new QsKpi({ title: 'x', datasetId: 'DS', value: cost });
  expect(
    () =>
      new QsSheet({
        name: 'Retry',
        visuals: [k],
        layout: new QsGridLayout()
          .fullWidth(LayoutRef.visual(k), 4)
          .fullWidth(LayoutRef.id('ghost'), 2),
      }),
  ).toThrow(/names no visual of this sheet/);
  expect(k.placement).toBeUndefined();
});

test('a field id named like an Object.prototype member is not a duplicate of nothing', () => {
  const one = new QsKpi({
    title: 'a',
    datasetId: 'DS',
    value: cost,
    visualId: 'k1',
    fieldId: 'constructor',
  });
  const sheet = new QsSheet({
    name: 'Proto',
    visuals: [one],
    layout: new QsGridLayout().fullWidth(LayoutRef.visual(one), 4),
  });
  expect(() => sheet.toSheetDefinition()).not.toThrow();
  const a = new QsKpi({
    title: 'a',
    datasetId: 'DS',
    value: cost,
    visualId: 'k1',
    fieldId: 'toString',
  });
  const b = new QsKpi({
    title: 'b',
    datasetId: 'DS',
    value: cost,
    visualId: 'k2',
    fieldId: 'toString',
  });
  const both = new QsSheet({
    name: 'Proto2',
    visuals: [a, b],
    layout: new QsGridLayout().halfRow(LayoutRef.visual(a), LayoutRef.visual(b), 4),
  });
  expect(() => both.toSheetDefinition()).toThrow(
    /field id 'toString' is used by visuals 'k1' and 'k2'/,
  );
});

test('scopeFilter refuses an empty value list without selectAll, and selectAll with values', () => {
  const k = kpiOf('k1');
  const sheet = new QsSheet({
    name: 'Scope',
    visuals: [k],
    layout: new QsGridLayout().fullWidth(LayoutRef.visual(k), 4),
  });
  expect(() => sheet.scopeFilter({ datasetId: 'DS', column: 'Region', values: [] })).toThrow(
    /scopeFilter on 'Region': values is empty and selectAll is not set/,
  );
  expect(() =>
    sheet.scopeFilter({ datasetId: 'DS', column: 'Region', values: ['EU'], selectAll: true }),
  ).toThrow(/scopeFilter on 'Region': selectAll ignores values, so pass one or the other/);
  expect(sheet.scopeFilterGroups()).toHaveLength(0);
});

test('a layout that names one element twice, or one id as both a visual and a text box, is refused by name', () => {
  const k1 = kpiOf('k1');
  expect(
    () =>
      new QsSheet({
        name: 'Twice',
        visuals: [k1],
        layout: new QsGridLayout()
          .fullWidth(LayoutRef.visual(k1), 4)
          .fullWidth(LayoutRef.visual(k1), 4),
      }),
  ).toThrow(/sheet 'Twice': layout element 'k1' appears more than once/);
  const tb = { sheetTextBoxId: 'tb1', content: '<text-box>hi</text-box>' };
  expect(
    () =>
      new QsSheet({
        name: 'Twice',
        visuals: [k1],
        textBoxes: [tb],
        layout: new QsGridLayout()
          .fullWidth(LayoutRef.textBox(tb), 2)
          .fullWidth(LayoutRef.textBox(tb), 2)
          .fullWidth(LayoutRef.visual(k1), 4),
      }),
  ).toThrow(/sheet 'Twice': layout element 'tb1' appears more than once/);
  const clash = kpiOf('same');
  const box = { sheetTextBoxId: 'same', content: '<text-box>hi</text-box>' };
  expect(
    () =>
      new QsSheet({
        name: 'Clash',
        visuals: [clash],
        textBoxes: [box],
        layout: new QsGridLayout()
          .fullWidth(LayoutRef.visual(clash), 4)
          .fullWidth(LayoutRef.textBox(box), 2),
      }),
  ).toThrow(/sheet 'Clash': 'same' is both a visual and a text box/);
});

test('a visual carrying an unknown key does not pass it into the sheet definition', () => {
  class Spill extends QsKpi {
    public toVisual(ctx: Parameters<QsKpi['toVisual']>[0]): Visual {
      return { ...super.toVisual(ctx), Bogus: { x: 1 } } as unknown as Visual;
    }
  }
  const k = new Spill({ title: 'Spill', datasetId: 'DS', value: cost, visualId: 'k1' });
  const sheet = new QsSheet({
    name: 'Spill',
    visuals: [k],
    layout: new QsGridLayout().fullWidth(LayoutRef.visual(k), 4),
  });
  const out = sheet.toSheetDefinition().visuals!;
  expect(Object.keys(out[0])).toEqual(['kpiVisual']);
  expect(out[0]).not.toHaveProperty('Bogus');
});

test('an ampersand entity reads as an ampersand in a derived sheet id', () => {
  const k = kpiOf('k1');
  const a = new QsSheet({
    name: 'Sales &amp; Returns',
    visuals: [k],
    layout: new QsGridLayout().fullWidth(LayoutRef.visual(k), 4),
  });
  expect(a.sheetId).toMatch(/^sheet-sales-and-returns-[0-9a-f]{8}$/);
  expect(slug('Sales &amp; Returns')).toBe('sales-and-returns');
  expect(slug('Sales & Returns')).toBe('sales-and-returns');
});

test('derived sheet ids and scope ids use the shared slug: an ampersand reads as and, with a dash on each side', () => {
  const k = kpiOf('k1');
  const sheet = new QsSheet({
    name: 'A&B',
    visuals: [k],
    layout: new QsGridLayout().fullWidth(LayoutRef.visual(k), 4),
  });
  expect(sheet.sheetId).toMatch(/^sheet-a-and-b-[0-9a-f]{8}$/);
  expect(slug('x'.repeat(39) + ' y')).toBe('x'.repeat(39)); // a cut that would end in a dash is trimmed
  expect(slug('***')).toBe('x');
});
