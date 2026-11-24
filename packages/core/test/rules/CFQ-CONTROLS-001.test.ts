// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_CONTROLS_001 } from '../../src/rules/controls/CFQ-CONTROLS-001';
import { ctx, dashboard, sheet } from './fixtures';

const fc = (id: string) => ({
  Dropdown: { FilterControlId: id, SourceFilterId: 'f1', Title: 'T' },
});
const pc = (id: string) => ({
  Dropdown: { ParameterControlId: id, SourceParameterName: 'P', Title: 'T' },
});

describe('CFQ-CONTROLS-001 unique control ids', () => {
  test('must-flag: the same FilterControlId on two sheets', () => {
    const f = CFQ_CONTROLS_001.check(
      ctx(
        dashboard({
          sheets: [
            sheet({ id: 's1', filterControls: [fc('dup')] }),
            sheet({ id: 's2', filterControls: [fc('dup')] }),
          ],
        }),
      ),
    );
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/1/FilterControls/0/Dropdown/FilterControlId',
        message:
          "control id 'dup' is also used at /Sheets/0/FilterControls/0/Dropdown/FilterControlId; control ids are unique across the dashboard",
      }),
    ]);
  });

  test('must-flag: a ParameterControlId equal to a FilterControlId', () => {
    const f = CFQ_CONTROLS_001.check(
      ctx(
        dashboard({
          sheets: [sheet({ filterControls: [fc('same')], parameterControls: [pc('same')] })],
        }),
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].path).toBe('/Sheets/0/ParameterControls/0/Dropdown/ParameterControlId');
  });

  test('must-flag: a 300-character id is quoted cut to 200 characters in the message', () => {
    const long = 'x'.repeat(300);
    const f = CFQ_CONTROLS_001.check(
      ctx(
        dashboard({
          sheets: [
            sheet({ id: 's1', filterControls: [fc(long)] }),
            sheet({ id: 's2', filterControls: [fc(long)] }),
          ],
        }),
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain(`'${'x'.repeat(197)}...'`);
    expect(f[0].message).not.toContain('x'.repeat(198));
  });

  test('must-flag: two parameter controls sharing one id', () => {
    const f = CFQ_CONTROLS_001.check(
      ctx(dashboard({ sheets: [sheet({ parameterControls: [pc('twice'), pc('twice')] })] })),
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      path: '/Sheets/0/ParameterControls/1/Dropdown/ParameterControlId',
      message:
        "control id 'twice' is also used at /Sheets/0/ParameterControls/0/Dropdown/ParameterControlId; control ids are unique across the dashboard",
    });
  });

  test('must-flag: three uses of one id are two findings, each against the first use', () => {
    const f = CFQ_CONTROLS_001.check(
      ctx(
        dashboard({
          sheets: [
            sheet({ id: 's1', filterControls: [fc('thrice'), fc('thrice')] }),
            sheet({ id: 's2', parameterControls: [pc('thrice')] }),
          ],
        }),
      ),
    );
    expect(f.map((x) => x.path)).toEqual([
      '/Sheets/0/FilterControls/1/Dropdown/FilterControlId',
      '/Sheets/1/ParameterControls/0/Dropdown/ParameterControlId',
    ]);
    for (const x of f) {
      expect(x.message).toContain(
        'is also used at /Sheets/0/FilterControls/0/Dropdown/FilterControlId',
      );
    }
  });

  test('must-not-flag: malformed shapes yield no finding and no throw', () => {
    expect(CFQ_CONTROLS_001.check(ctx({ Sheets: {} }))).toEqual([]);
    expect(
      CFQ_CONTROLS_001.check(ctx({ Sheets: [{ SheetId: 's', FilterControls: null }] })),
    ).toEqual([]);
    expect(
      CFQ_CONTROLS_001.check(ctx({ Sheets: [{ SheetId: 's', FilterControls: [null, fc('ok')] }] })),
    ).toEqual([]);
    expect(CFQ_CONTROLS_001.check(ctx({ Sheets: [null, { SheetId: 's' }] }))).toEqual([]);
  });

  test('must-not-flag: distinct ids', () => {
    expect(
      CFQ_CONTROLS_001.check(
        ctx(
          dashboard({
            sheets: [sheet({ filterControls: [fc('a'), fc('b')], parameterControls: [pc('c')] })],
          }),
        ),
      ),
    ).toEqual([]);
  });
});
