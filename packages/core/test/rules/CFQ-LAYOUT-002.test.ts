// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_LAYOUT_002 } from '../../src/rules/layout/CFQ-LAYOUT-002';
import { ctx, dashboard, gridElement, sheet, tableVisual } from './fixtures';

const run = (els: unknown[]) =>
  CFQ_LAYOUT_002.check(
    ctx(
      dashboard({
        sheets: [
          sheet({ visuals: [tableVisual({ id: 'a' }), tableVisual({ id: 'b' })], elements: els }),
        ],
      }),
    ),
  );

describe('CFQ-LAYOUT-002 overlap', () => {
  test('must-flag: two rectangles that intersect', () => {
    const f = run([gridElement('a', 0, 0, 10, 5), gridElement('b', 5, 2, 10, 5)]);
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Layouts/0/Configuration/GridLayout/Elements/1',
        message: "elements 'a' (cols 0-10, rows 0-5) and 'b' (cols 5-15, rows 2-7) overlap",
      }),
    ]);
  });

  test('must-flag: element ids of 300 characters are quoted cut to 200', () => {
    const f = run([
      gridElement('x'.repeat(300), 0, 0, 10, 5),
      gridElement('y'.repeat(300), 5, 2, 10, 5),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toMatch(/x{201}/);
    expect(f[0].message).not.toMatch(/y{201}/);
  });

  test('must-not-flag: rectangles that share an edge', () => {
    expect(run([gridElement('a', 0, 0, 18, 5), gridElement('b', 18, 0, 18, 5)])).toEqual([]);
  });

  test('must-not-flag: stacked rows', () => {
    expect(run([gridElement('a', 0, 0, 36, 5), gridElement('b', 0, 5, 36, 5)])).toEqual([]);
  });

  test('must-not-flag: an element whose ColumnIndex is not a number is left out of the check, where a (0,0) default would collide with the first element', () => {
    // `a` sits at (0,0); if `b`'s string index were read as 0, the rectangles would overlap and this expectation would fail.
    expect(
      run([
        gridElement('a', 0, 0, 10, 5),
        { ...gridElement('b', 20, 0, 10, 5), ColumnIndex: '20' },
      ]),
    ).toEqual([]);
    // The same for a string RowIndex and a string span.
    expect(
      run([gridElement('a', 0, 0, 10, 5), { ...gridElement('b', 0, 20, 10, 5), RowIndex: '20' }]),
    ).toEqual([]);
    expect(
      run([gridElement('a', 0, 0, 10, 5), { ...gridElement('b', 0, 0, 10, 5), ColumnSpan: '10' }]),
    ).toEqual([]);
  });

  test('must-not-flag: two elements that leave ColumnIndex and RowIndex out (the schema makes them optional) are not read as both at (0,0)', () => {
    const noPosition = (id: string) => ({
      ElementId: id,
      ElementType: 'VISUAL',
      ColumnSpan: 10,
      RowSpan: 5,
    });
    expect(run([noPosition('a'), noPosition('b')])).toEqual([]);
    // A positioned element beside one with no position is not compared with it either.
    expect(run([gridElement('a', 0, 0, 10, 5), noPosition('b')])).toEqual([]);
  });
});
