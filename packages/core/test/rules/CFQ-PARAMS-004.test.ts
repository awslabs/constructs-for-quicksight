// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_PARAMS_004 } from '../../src/rules/params/CFQ-PARAMS-004';
import { ResourceType, ctx, dashboard, sheet, typedParameter } from './fixtures';

describe('CFQ-PARAMS-004 unused parameters (warning)', () => {
  test('must-flag: a parameter nothing reads', () => {
    expect(
      CFQ_PARAMS_004.check(ctx(dashboard({ parameters: [typedParameter('String', 'Lonely')] }))),
    ).toEqual([
      expect.objectContaining({
        path: '/ParameterDeclarations/0/StringParameterDeclaration/Name',
        message: "parameter 'Lonely' is declared but nothing reads it",
      }),
    ]);
  });

  test('must-not-flag: read by an expression; bound to a control; named by a filter', () => {
    expect(
      CFQ_PARAMS_004.check(
        ctx(
          dashboard({
            parameters: [typedParameter('String', 'P')],
            calculatedFields: [{ name: 'F', dataset: 'Orders', expression: '${P}' }],
          }),
        ),
      ),
    ).toEqual([]);
    expect(
      CFQ_PARAMS_004.check(
        ctx(
          dashboard({
            parameters: [typedParameter('String', 'P')],
            sheets: [
              sheet({
                parameterControls: [
                  {
                    Dropdown: { ParameterControlId: 'c', SourceParameterName: 'P', Title: 'T' },
                  },
                ],
              }),
            ],
          }),
        ),
      ),
    ).toEqual([]);
    expect(
      CFQ_PARAMS_004.check(
        ctx(
          dashboard({
            parameters: [typedParameter('String', 'P')],
            filterGroups: [
              {
                FilterGroupId: 'g',
                CrossDataset: 'SINGLE_DATASET',
                ScopeConfiguration: {},
                Filters: [
                  {
                    CategoryFilter: {
                      FilterId: 'f',
                      Column: { DataSetIdentifier: 'Orders', ColumnName: 'Region' },
                      Configuration: {
                        CustomFilterConfiguration: {
                          MatchOperator: 'EQUALS',
                          ParameterName: 'P',
                          NullOption: 'NON_NULLS_ONLY',
                        },
                      },
                    },
                  },
                ],
              },
            ],
          }),
        ),
      ),
    ).toEqual([]);
  });

  test('must-not-flag: a numeric range filter whose minimum is the parameter', () => {
    expect(
      CFQ_PARAMS_004.check(
        ctx(
          dashboard({
            parameters: [typedParameter('String', 'P')],
            filterGroups: [
              {
                FilterGroupId: 'g',
                CrossDataset: 'SINGLE_DATASET',
                ScopeConfiguration: {},
                Filters: [
                  {
                    NumericRangeFilter: {
                      FilterId: 'f',
                      Column: { DataSetIdentifier: 'Orders', ColumnName: 'Amount' },
                      RangeMinimum: { Parameter: 'P' },
                      NullOption: 'NON_NULLS_ONLY',
                    },
                  },
                ],
              },
            ],
          }),
        ),
      ),
    ).toEqual([]);
  });

  test('must-not-flag: a DataSet body, which declares no ParameterDeclarations', () => {
    // the body declares a parameter nothing reads, so it warns on a Dashboard; only the resource type keeps it quiet
    const dataSet = {
      Name: 'Orders',
      ParameterDeclarations: [typedParameter('String', 'Lonely')],
      DatasetParameters: [
        { DecimalDatasetParameter: { Id: 'p1', Name: 'Threshold', ValueType: 'SINGLE_VALUED' } },
      ],
    };
    expect(CFQ_PARAMS_004.check(ctx(dataSet, { resourceType: ResourceType.DATA_SET }))).toEqual([]);
    expect(CFQ_PARAMS_004.check(ctx(dataSet))).toHaveLength(1);
  });

  test('must-flag: a parameter nothing reads, on an Analysis', () => {
    const f = CFQ_PARAMS_004.check(
      ctx(dashboard({ parameters: [typedParameter('String', 'Lonely')] }), {
        resourceType: ResourceType.ANALYSIS,
      }),
    );
    expect(f.map((x) => x.path)).toEqual([
      '/ParameterDeclarations/0/StringParameterDeclaration/Name',
    ]);
  });

  describe('a read that is neither an expression nor a control', () => {
    const mapped = (mappings: unknown[]) => ({
      StringParameterDeclaration: {
        Name: 'Region',
        ParameterValueType: 'SINGLE_VALUED',
        MappedDataSetParameters: mappings,
      },
    });
    const titled = (title: string, parameters: unknown[]) => ({
      ...dashboard({ parameters }),
      Sheets: [{ SheetId: 's', Title: title }],
    });

    test('must-not-flag: a parameter mapped to a dataset parameter, with no control or expression', () => {
      const mapping = { DataSetIdentifier: 'Orders', DataSetParameterName: 'region' };
      expect(CFQ_PARAMS_004.check(ctx(dashboard({ parameters: [mapped([mapping])] })))).toEqual([]);
    });

    test('must-flag: an empty mapping list reads nothing', () => {
      expect(CFQ_PARAMS_004.check(ctx(dashboard({ parameters: [mapped([])] })))).toHaveLength(1);
    });

    test('must-not-flag: a sheet title reading <<$Region>>', () => {
      expect(
        CFQ_PARAMS_004.check(
          ctx(titled('Sales for <<$Region>>', [typedParameter('String', 'Region')])),
        ),
      ).toEqual([]);
    });

    test('must-flag: <<$Region>> inside an expression string literal is not a read of Region', () => {
      const f = CFQ_PARAMS_004.check(
        ctx(
          dashboard({
            parameters: [typedParameter('String', 'Region')],
            calculatedFields: [
              { name: 'F', dataset: 'Orders', expression: "concat('<<$Region>>', {x})" },
            ],
          }),
        ),
      );
      expect(f.map((x) => x.message)).toEqual([
        "parameter 'Region' is declared but nothing reads it",
      ]);
    });

    test('must-flag: a title reading a different parameter, and a default value that only looks like a read', () => {
      const f = CFQ_PARAMS_004.check(
        ctx(
          titled('Sales for <<$Other>>', [
            typedParameter('String', 'Region', ['<<$Region>>']),
            typedParameter('String', 'Other'),
          ]),
        ),
      );
      expect(f.map((x) => x.message)).toEqual([
        "parameter 'Region' is declared but nothing reads it",
      ]);
    });
  });

  test('a parameter name over 200 characters is quoted cut', () => {
    const f = CFQ_PARAMS_004.check(
      ctx(dashboard({ parameters: [typedParameter('String', 'n'.repeat(300))] })),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toContain('n'.repeat(201));
  });
});
