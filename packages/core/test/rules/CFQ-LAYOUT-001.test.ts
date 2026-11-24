// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_LAYOUT_001 } from '../../src/rules/layout/CFQ-LAYOUT-001';
import { ctx, dashboard, gridElement, sheet, tableVisual } from './fixtures';

const one = (el: unknown) =>
  CFQ_LAYOUT_001.check(
    ctx(dashboard({ sheets: [sheet({ visuals: [tableVisual({ id: 'e1' })], elements: [el] })] })),
  );

const ELEMENT_PATH = '/Sheets/0/Layouts/0/Configuration/GridLayout/Elements/0';

describe('CFQ-LAYOUT-001 grid bounds', () => {
  test('must-flag: ColumnIndex 30 + ColumnSpan 10 overflows the 36-column grid', () => {
    expect(one(gridElement('e1', 30, 0, 10, 1))).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Layouts/0/Configuration/GridLayout/Elements/0',
        message: "element 'e1': ColumnIndex 30 + ColumnSpan 10 = 40 exceeds the grid width 36",
      }),
    ]);
  });

  test('must-flag: RowSpan 25 exceeds 21', () => {
    const f = one(gridElement('e1', 0, 0, 1, 25));
    expect(f[0].path).toBe(ELEMENT_PATH);
    expect(f[0].message).toBe("element 'e1': RowSpan 25 is outside 1..21");
  });

  test('must-flag: ColumnSpan 0 is below 1', () => {
    const f = one(gridElement('e1', 0, 0, 0, 1));
    expect(f[0].path).toBe(ELEMENT_PATH);
    expect(f[0].message).toBe("element 'e1': ColumnSpan 0 is outside 1..36");
  });

  test('must-flag: a negative RowIndex', () => {
    const f = one(gridElement('e1', 0, -1, 1, 1));
    expect(f[0].path).toBe(ELEMENT_PATH);
    expect(f[0].message).toBe("element 'e1': RowIndex -1 is below 0");
  });

  test('must-flag: a negative ColumnIndex', () => {
    const f = one(gridElement('e1', -1, 0, 1, 1));
    expect(f[0].path).toBe(ELEMENT_PATH);
    expect(f[0].message).toBe("element 'e1': ColumnIndex -1 is below 0");
  });

  test('must-flag: an element id of 300 characters is quoted cut to 200', () => {
    const f = one(gridElement('x'.repeat(300), 30, 0, 10, 1));
    expect(f[0].path).toBe(ELEMENT_PATH);
    expect(f[0].message).toBe(
      `element '${'x'.repeat(197)}...': ColumnIndex 30 + ColumnSpan 10 = 40 exceeds the grid width 36`,
    );
  });

  test('must-not-flag: a full-width element', () => {
    expect(one(gridElement('e1', 0, 0, 36, 21))).toEqual([]);
  });

  test('must-not-flag: a sheet whose layout is FreeForm is left to LAYOUT-005', () => {
    const s = {
      ...sheet({ visuals: [tableVisual({ id: 'e1' })] }),
      Layouts: [{ Configuration: { FreeFormLayout: { Elements: [] } } }],
    };
    expect(CFQ_LAYOUT_001.check(ctx(dashboard({ sheets: [s] })))).toEqual([]);
  });

  test('must-not-flag: a ColumnIndex that is not a number is left to SCHEMA-001', () => {
    expect(one({ ...gridElement('e1', 30, 0, 10, 1), ColumnIndex: '30' })).toEqual([]);
  });
});
