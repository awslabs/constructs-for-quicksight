// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_LAYOUT_005 } from '../../src/rules/layout/CFQ-LAYOUT-005';
import { ctx, dashboard, gridElement, sheet, tableVisual } from './fixtures';

describe('CFQ-LAYOUT-005 layout coverage', () => {
  test('must-flag: a visual with no grid element', () => {
    const s = sheet({
      visuals: [tableVisual({ id: 'v1' }), tableVisual({ id: 'v2' })],
      elements: [gridElement('v1', 0, 0, 36, 6)],
    });
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })))).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/1/TableVisual/VisualId',
        message: "visual 'v2' has no GridLayout element on sheet 'sheet-1'",
      }),
    ]);
  });

  test('must-flag: an element naming nothing on the sheet', () => {
    const s = sheet({
      visuals: [tableVisual({ id: 'v1' })],
      elements: [gridElement('v1', 0, 0, 36, 6), gridElement('ghost', 0, 6, 36, 6)],
    });
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })))[0]).toMatchObject({
      path: '/Sheets/0/Layouts/0/Configuration/GridLayout/Elements/1/ElementId',
      message: "element 'ghost' (VISUAL) names no visual on sheet 'sheet-1'",
    });
  });

  test('must-flag: a text box placed with ElementType VISUAL', () => {
    const s = sheet({
      visuals: [tableVisual({ id: 'v1' })],
      textBoxes: [{ SheetTextBoxId: 'tb1', Content: '<text>hi</text>' }],
      elements: [gridElement('v1', 0, 0, 36, 6), gridElement('tb1', 0, 6, 36, 2, 'VISUAL')],
    });
    const f = CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })));
    expect(f.map((x) => x.message)).toEqual([
      "element 'tb1' (VISUAL) names no visual on sheet 'sheet-1'",
      "text box 'tb1' has no GridLayout element on sheet 'sheet-1'",
    ]);
  });

  test('must-flag: a sheet whose layout is not a GridLayout is reported as unchecked', () => {
    const s = {
      ...sheet(),
      Layouts: [
        {
          Configuration: {
            SectionBasedLayout: { HeaderSections: [], BodySections: [], FooterSections: [] },
          },
        },
      ],
    };
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })))).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Layouts/0/Configuration',
        message:
          "sheet 'sheet-1' uses a SectionBasedLayout; the LAYOUT rules check GridLayout only",
      }),
    ]);
  });

  test('must-flag: a GridLayout member that is not an object is reported as such, at the member', () => {
    const s = { ...sheet(), Layouts: [{ Configuration: { GridLayout: null } }] };
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })))).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Layouts/0/Configuration/GridLayout',
        message:
          "sheet 'sheet-1': GridLayout is not an object; the LAYOUT rules check GridLayout only",
      }),
    ]);
    const asString = { ...sheet(), Layouts: [{ Configuration: { GridLayout: 'grid' } }] };
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [asString] }))).map((f) => f.path)).toEqual(
      ['/Sheets/0/Layouts/0/Configuration/GridLayout'],
    );
  });

  test('must-flag: a sheet with no Layouts is pointed at where the member would be, never at a layout that is not there', () => {
    const s = sheet();
    delete s.Layouts;
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })))).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Layouts',
        message: "sheet 'sheet-1' has no Layouts; the LAYOUT rules check GridLayout only",
      }),
    ]);
    // An empty Layouts list is a present member with no first layout: the 'missing layout' text at the first configuration.
    const empty = { ...sheet(), Layouts: [] };
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [empty] })))).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Layouts/0/Configuration',
        message: "sheet 'sheet-1' uses a missing layout; the LAYOUT rules check GridLayout only",
      }),
    ]);
  });

  test('must-flag: an ElementType of constructor names nothing and throws nothing', () => {
    const s = sheet({
      visuals: [tableVisual({ id: 'v1' })],
      elements: [gridElement('v1', 0, 0, 36, 6), gridElement('x', 0, 6, 36, 2, 'constructor')],
    });
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })))).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Layouts/0/Configuration/GridLayout/Elements/1/ElementId',
        message: "element 'x' (constructor) names no constructor on sheet 'sheet-1'",
      }),
    ]);
    // `__proto__` as an element id of a visual the sheet holds: an ordinary key on both sides.
    const proto = sheet({
      visuals: [tableVisual({ id: '__proto__' })],
      elements: [gridElement('__proto__', 0, 0, 36, 6)],
    });
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [proto] })))).toEqual([]);
  });

  test('must-not-flag: a control placed only in the sheet-control grid (the control bar) is placed', () => {
    const s = sheet({
      visuals: [tableVisual({ id: 'v1' })],
      filterControls: [
        { Dropdown: { FilterControlId: 'fc1', SourceFilterId: 'f1', Title: 'Region' } },
      ],
      parameterControls: [
        { Dropdown: { ParameterControlId: 'pc1', SourceParameterName: 'P', Title: 'P' } },
      ],
      elements: [gridElement('v1', 0, 0, 36, 6)],
      controlElements: [
        gridElement('fc1', 0, 0, 6, 1, 'FILTER_CONTROL'),
        gridElement('pc1', 6, 0, 6, 1, 'PARAMETER_CONTROL'),
      ],
    });
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })))).toEqual([]);
  });

  test('must-flag: a control placed in both grids is counted twice; a control-bar element naming no control is reported at its own pointer', () => {
    const s = sheet({
      visuals: [tableVisual({ id: 'v1' })],
      filterControls: [
        { Dropdown: { FilterControlId: 'fc1', SourceFilterId: 'f1', Title: 'Region' } },
      ],
      elements: [gridElement('v1', 0, 0, 36, 6), gridElement('fc1', 0, 6, 6, 2, 'FILTER_CONTROL')],
      controlElements: [
        gridElement('fc1', 0, 0, 6, 1, 'FILTER_CONTROL'),
        gridElement('ghost', 6, 0, 6, 1, 'PARAMETER_CONTROL'),
      ],
    });
    expect(
      CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] }))).map((f) => [f.path, f.message]),
    ).toEqual([
      [
        '/Sheets/0/SheetControlLayouts/0/Configuration/GridLayout/Elements/1/ElementId',
        "element 'ghost' (PARAMETER_CONTROL) names no parameter control on sheet 'sheet-1'",
      ],
      [
        '/Sheets/0/FilterControls/0/Dropdown/FilterControlId',
        "filter control 'fc1' has 2 GridLayout elements on sheet 'sheet-1'",
      ],
    ]);
  });

  test('must-flag: a visual id of 300 characters is quoted cut to 200', () => {
    const s = sheet({ visuals: [tableVisual({ id: 'x'.repeat(300) })], elements: [] });
    const f = CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })));
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toMatch(/x{201}/);
  });

  test('must-not-flag: a visual wrapper with no entry is neither read nor counted', () => {
    const s = sheet({
      visuals: [tableVisual({ id: 'v1' }), {}],
      elements: [gridElement('v1', 0, 0, 36, 6)],
    });
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })))).toEqual([]);
  });

  test('must-not-flag: every visual, text box and control placed once with its type', () => {
    const s = sheet({
      visuals: [tableVisual({ id: 'v1' })],
      textBoxes: [{ SheetTextBoxId: 'tb1', Content: '<text>hi</text>' }],
      filterControls: [
        { Dropdown: { FilterControlId: 'fc1', SourceFilterId: 'f1', Title: 'Region' } },
      ],
      parameterControls: [
        { Dropdown: { ParameterControlId: 'pc1', SourceParameterName: 'P', Title: 'P' } },
      ],
      elements: [
        gridElement('v1', 0, 0, 36, 6),
        gridElement('tb1', 0, 6, 36, 2, 'TEXT_BOX'),
        gridElement('fc1', 0, 8, 6, 2, 'FILTER_CONTROL'),
        gridElement('pc1', 6, 8, 6, 2, 'PARAMETER_CONTROL'),
      ],
    });
    expect(CFQ_LAYOUT_005.check(ctx(dashboard({ sheets: [s] })))).toEqual([]);
  });
});
