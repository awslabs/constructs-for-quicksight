// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_CONTROLS_002 } from '../../src/rules/controls/CFQ-CONTROLS-002';
import { ctx, dashboard, dateTimeParameter, sheet, typedParameter } from './fixtures';

const filterGroups = [
  {
    FilterGroupId: 'fg1',
    CrossDataset: 'SINGLE_DATASET',
    ScopeConfiguration: { SelectedSheets: {} },
    Filters: [
      {
        CategoryFilter: {
          FilterId: 'f1',
          Column: { DataSetIdentifier: 'Orders', ColumnName: 'Region' },
          Configuration: {},
        },
      },
    ],
  },
];

const parameterDropdown = (id: string, parameter: string) => ({
  Dropdown: { ParameterControlId: id, SourceParameterName: parameter, Title: 'T' },
});
const filterDropdown = (id: string, filter: string) => ({
  Dropdown: { FilterControlId: id, SourceFilterId: filter, Title: 'T' },
});

describe('CFQ-CONTROLS-002 control wiring', () => {
  test('must-flag: a parameter control whose SourceParameterName is undeclared', () => {
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          parameters: [typedParameter('String', 'Region')],
          sheets: [sheet({ parameterControls: [parameterDropdown('pc1', 'Missing')] })],
        }),
      ),
    );
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/ParameterControls/0/Dropdown/SourceParameterName',
        message:
          "parameter control 'pc1' reads parameter 'Missing', which ParameterDeclarations does not declare",
      }),
    ]);
  });

  test('must-flag: a filter control whose SourceFilterId names no filter', () => {
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          filterGroups,
          sheets: [sheet({ filterControls: [filterDropdown('fc1', 'nope')] })],
        }),
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      path: '/Sheets/0/FilterControls/0/Dropdown/SourceFilterId',
      message:
        "filter control 'fc1' reads filter 'nope', which no FilterGroups[].Filters[] entry declares",
    });
  });

  test('must-not-flag: a filter wrapper whose first member is undefined still declares the id of its second member', () => {
    const groups = [
      {
        FilterGroupId: 'fg2',
        CrossDataset: 'SINGLE_DATASET',
        ScopeConfiguration: { SelectedSheets: {} },
        Filters: [
          {
            CategoryFilter: undefined,
            NumericRangeFilter: {
              FilterId: 'f1',
              Column: { DataSetIdentifier: 'Orders', ColumnName: 'Amount' },
            },
          },
        ],
      },
    ];
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          filterGroups: groups,
          sheets: [sheet({ filterControls: [filterDropdown('fc1', 'f1')] })],
        }),
      ),
    );
    expect(f).toEqual([]);
  });

  test('must-flag: malformed filter entries declare nothing and throw nothing; a 300-character control id is quoted cut', () => {
    const long = 'w'.repeat(300);
    const groups = [{ FilterGroupId: 'fg3', Filters: [null, 'text', { CategoryFilter: null }] }];
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          filterGroups: groups,
          sheets: [sheet({ filterControls: [filterDropdown(long, 'f1')] })],
        }),
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain(`filter control '${'w'.repeat(197)}...'`);
    expect(f[0].message).not.toContain('w'.repeat(198));
  });

  test('must-flag: a CrossSheet filter control whose SourceFilterId names no filter', () => {
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          filterGroups,
          sheets: [
            sheet({
              filterControls: [{ CrossSheet: { FilterControlId: 'xs1', SourceFilterId: 'nope' } }],
            }),
          ],
        }),
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      path: '/Sheets/0/FilterControls/0/CrossSheet/SourceFilterId',
      message:
        "filter control 'xs1' reads filter 'nope', which no FilterGroups[].Filters[] entry declares",
    });
  });

  test('must-flag: a 300-character parameter name is quoted cut to 200 characters', () => {
    const long = 'y'.repeat(300);
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          sheets: [sheet({ parameterControls: [parameterDropdown('pc1', long)] })],
        }),
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain(`'${'y'.repeat(197)}...'`);
    expect(f[0].message).not.toContain('y'.repeat(198));
  });

  test('must-flag: a 300-character filter id is quoted cut to 200 characters', () => {
    const long = 'z'.repeat(300);
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          filterGroups,
          sheets: [sheet({ filterControls: [filterDropdown('fc1', long)] })],
        }),
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain(`'${'z'.repeat(197)}...'`);
    expect(f[0].message).not.toContain('z'.repeat(198));
  });

  test('must-not-flag: both resolve', () => {
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          filterGroups,
          parameters: [typedParameter('String', 'P')],
          sheets: [
            sheet({
              filterControls: [filterDropdown('fc1', 'f1')],
              parameterControls: [
                {
                  Slider: {
                    ParameterControlId: 'pc1',
                    SourceParameterName: 'P',
                    Title: 'T',
                    MaximumValue: 1,
                    MinimumValue: 0,
                    StepSize: 1,
                  },
                },
              ],
            }),
          ],
        }),
      ),
    );
    expect(f).toEqual([]);
  });

  test('must-not-flag: a CrossSheet filter control that resolves', () => {
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          filterGroups,
          sheets: [
            sheet({
              filterControls: [{ CrossSheet: { FilterControlId: 'xs1', SourceFilterId: 'f1' } }],
            }),
          ],
        }),
      ),
    );
    expect(f).toEqual([]);
  });

  test('must-not-flag: parameters of all four declaration kinds resolve', () => {
    const f = CFQ_CONTROLS_002.check(
      ctx(
        dashboard({
          parameters: [
            typedParameter('String', 'S'),
            typedParameter('Integer', 'N'),
            typedParameter('Decimal', 'D'),
            dateTimeParameter('T'),
          ],
          sheets: [
            sheet({
              parameterControls: [
                parameterDropdown('pcS', 'S'),
                parameterDropdown('pcN', 'N'),
                parameterDropdown('pcD', 'D'),
                parameterDropdown('pcT', 'T'),
              ],
            }),
          ],
        }),
      ),
    );
    expect(f).toEqual([]);
  });
});
