// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_LAYOUT_003 } from '../../src/rules/layout/CFQ-LAYOUT-003';
import { ctx, dashboard, gridElement, sheet } from './fixtures';

const run = (el: unknown) =>
  CFQ_LAYOUT_003.check(ctx(dashboard({ sheets: [sheet({ controlElements: [el] })] })));

describe('CFQ-LAYOUT-003 control grid', () => {
  test('must-flag: ColumnIndex 12 is past the 12-column control grid', () => {
    expect(run(gridElement('c1', 12, 0, 1, 1, 'FILTER_CONTROL'))[0]).toMatchObject({
      path: '/Sheets/0/SheetControlLayouts/0/Configuration/GridLayout/Elements/0',
      message: "control element 'c1': ColumnIndex 12 exceeds 11",
    });
  });

  test('must-flag: ColumnSpan 7 exceeds 6', () => {
    expect(run(gridElement('c1', 0, 0, 7, 1, 'FILTER_CONTROL'))[0].message).toBe(
      "control element 'c1': ColumnSpan 7 exceeds 6",
    );
  });

  test('must-flag: ColumnIndex 8 + ColumnSpan 6 overflows 12', () => {
    expect(run(gridElement('c1', 8, 0, 6, 1, 'FILTER_CONTROL'))[0].message).toBe(
      "control element 'c1': ColumnIndex 8 + ColumnSpan 6 = 14 exceeds the control grid width 12",
    );
  });

  test('MEAS-11: a ColumnSpan of 13 is flagged, and a ColumnIndex 6 with a ColumnSpan 6, which ends at column 12, is accepted', () => {
    expect(run(gridElement('c1', 0, 0, 13, 1, 'FILTER_CONTROL'))[0].message).toBe(
      "control element 'c1': ColumnSpan 13 exceeds 6",
    );
    expect(run(gridElement('c1', 6, 0, 6, 1, 'FILTER_CONTROL'))).toEqual([]);
  });

  test('must-flag: an element id of 300 characters is quoted cut to 200', () => {
    const message = run(gridElement('x'.repeat(300), 12, 0, 1, 1, 'FILTER_CONTROL'))[0].message;
    expect(message).toContain('...');
    expect(message).not.toMatch(/x{201}/);
  });

  test('must-not-flag: two 6-wide controls side by side', () => {
    const controls = [
      gridElement('c1', 0, 0, 6, 1, 'FILTER_CONTROL'),
      gridElement('c2', 6, 0, 6, 1, 'FILTER_CONTROL'),
    ];
    expect(
      CFQ_LAYOUT_003.check(ctx(dashboard({ sheets: [sheet({ controlElements: controls })] }))),
    ).toEqual([]);
  });

  test('must-not-flag: a ColumnIndex that is not a number is left to SCHEMA-001', () => {
    expect(run({ ...gridElement('c1', 20, 0, 6, 1, 'FILTER_CONTROL'), ColumnIndex: '20' })).toEqual(
      [],
    );
  });
});
