// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_LAYOUT_004 } from '../../src/rules/layout/CFQ-LAYOUT-004';
import { ctx, dashboard, gridElement, sheet, tableVisual } from './fixtures';

describe('CFQ-LAYOUT-004 duplicate VisualId on one sheet (error)', () => {
  test('must-flag: a repeated id on one sheet, reported on the second visual and naming the first', () => {
    const s = sheet({
      visuals: [tableVisual({ id: 'dup' }), tableVisual({ id: 'dup' })],
      elements: [gridElement('dup', 0, 0, 36, 6)],
    });
    const f = CFQ_LAYOUT_004.check(ctx(dashboard({ sheets: [s] })));
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/1/TableVisual/VisualId',
        message:
          "visual id 'dup' is also used at /Sheets/0/Visuals/0/TableVisual/VisualId; visual ids are unique within a sheet",
      }),
    ]);
  });

  test('must-flag: a repeated id of 300 characters is quoted cut to 200', () => {
    const id = 'x'.repeat(300);
    const s = sheet({ visuals: [tableVisual({ id }), tableVisual({ id })] });
    const f = CFQ_LAYOUT_004.check(ctx(dashboard({ sheets: [s] })));
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toMatch(/x{201}/);
  });

  test('must-not-flag: the same id on two sheets', () => {
    const d = dashboard({
      sheets: [
        sheet({ id: 's1', visuals: [tableVisual({ id: 'same' })] }),
        sheet({ id: 's2', visuals: [tableVisual({ id: 'same' })] }),
      ],
    });
    expect(CFQ_LAYOUT_004.check(ctx(d))).toEqual([]);
  });

  test('must-not-flag: distinct ids on one sheet', () => {
    const s = sheet({ visuals: [tableVisual({ id: 'a' }), tableVisual({ id: 'b' })] });
    expect(CFQ_LAYOUT_004.check(ctx(dashboard({ sheets: [s] })))).toEqual([]);
  });
});
