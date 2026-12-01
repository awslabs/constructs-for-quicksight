// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_EXPR_021 } from '../../src/rules/expr/CFQ-EXPR-021';
import { CFQ_PARAMS_001 } from '../../src/rules/params/CFQ-PARAMS-001';
import { create, logical, physical } from './dataset-fixtures';
import { ResourceType, ctx, dashboard, sheet, tableVisual, typedParameter } from './fixtures';

describe('CFQ-PARAMS-001 referenced parameters are declared', () => {
  test('must-flag: a calculated field reading ${Undeclared} on a dashboard declaring no parameter', () => {
    const f = CFQ_PARAMS_001.check(
      ctx(
        dashboard({
          calculatedFields: [
            {
              name: 'F',
              dataset: 'Orders',
              expression: "ifelse(${Undeclared} = 'x', sum({Amount}), 0)",
            },
          ],
        }),
      ),
    );
    expect(f).toEqual([
      expect.objectContaining({
        path: '/CalculatedFields/0/Expression',
        message:
          'expression reads parameter ${Undeclared}, which ParameterDeclarations does not declare (declared: none)',
      }),
    ]);
  });

  test('must-flag: the same on a dashboard declaring a different parameter; the message lists what is declared', () => {
    const f = CFQ_PARAMS_001.check(
      ctx(
        dashboard({
          parameters: [typedParameter('String', 'Declared')],
          calculatedFields: [{ name: 'F', dataset: 'Orders', expression: '${Undeclared}' }],
        }),
      ),
    );
    expect(f[0].message).toContain('(declared: Declared)');
  });

  test('must-flag: a conditional-format expression reading an undeclared parameter', () => {
    const f = CFQ_PARAMS_001.check(
      ctx(
        dashboard({
          sheets: [sheet({ visuals: [tableVisual({ condfmt: ['{Amount} > ${Threshold}'] })] })],
        }),
      ),
    );
    expect(f[0].path).toContain('/ConditionalFormatting/');
  });

  test('must-not-flag: a declared parameter, and a parameter-shaped text inside a string literal', () => {
    expect(
      CFQ_PARAMS_001.check(
        ctx(
          dashboard({
            parameters: [typedParameter('String', 'Declared')],
            calculatedFields: [
              {
                name: 'F',
                dataset: 'Orders',
                expression: "concat(${Declared}, '${not a param}')",
              },
            ],
          }),
        ),
      ),
    ).toEqual([]);
  });

  test('must-not-flag: a DataSet body whose transform reads a dataset parameter', () => {
    const dataSet = {
      Name: 'Orders',
      DatasetParameters: [
        { DecimalDatasetParameter: { Id: 'p1', Name: 'Threshold', ValueType: 'SINGLE_VALUED' } },
      ],
      LogicalTableMap: {
        l1: {
          Alias: 'l1',
          Source: { PhysicalTableId: 'p1' },
          DataTransforms: [
            {
              CreateColumnsOperation: {
                Columns: [
                  { ColumnId: 'c', ColumnName: 'Over', Expression: '{amount} > ${Threshold}' },
                ],
              },
            },
          ],
        },
      },
    };
    expect(CFQ_PARAMS_001.check(ctx(dataSet, { resourceType: ResourceType.DATA_SET }))).toEqual([]);
  });

  test('a DataSet whose transform misspells its parameter is flagged by CFQ-EXPR-021, the rule that covers a DataSet', () => {
    const dataSet = {
      Name: 'Orders',
      PhysicalTableMap: physical('p1', [['amount', 'DECIMAL']]),
      DatasetParameters: [
        { DecimalDatasetParameter: { Id: 'p1', Name: 'Threshold', ValueType: 'SINGLE_VALUED' } },
      ],
      LogicalTableMap: logical('l1', { PhysicalTableId: 'p1' }, [
        create([['Over', '{amount} * ${Thresold}']]),
      ]),
    };
    const dataSetCtx = ctx(dataSet, { resourceType: ResourceType.DATA_SET });
    expect(CFQ_PARAMS_001.check(dataSetCtx)).toEqual([]);
    const f = CFQ_EXPR_021.check(dataSetCtx);
    expect(f).toHaveLength(1);
    expect(f[0].message).toMatch(/^created column 'Over': .*Thresold/);
  });

  test('must-flag: the same undeclared read on an Analysis', () => {
    const f = CFQ_PARAMS_001.check(
      ctx(
        dashboard({
          calculatedFields: [{ name: 'F', dataset: 'Orders', expression: '${Undeclared}' }],
        }),
        { resourceType: ResourceType.ANALYSIS },
      ),
    );
    expect(f.map((x) => x.path)).toEqual(['/CalculatedFields/0/Expression']);
  });

  describe('a filter or an action binding names a declared parameter', () => {
    const customFilter = (parameterName: string) => ({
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
                ParameterName: parameterName,
                NullOption: 'NON_NULLS_ONLY',
              },
            },
          },
        },
      ],
    });
    const rangeFilter = (parameter: string) => ({
      FilterGroupId: 'g',
      CrossDataset: 'SINGLE_DATASET',
      ScopeConfiguration: {},
      Filters: [
        {
          NumericRangeFilter: {
            FilterId: 'f',
            Column: { DataSetIdentifier: 'Orders', ColumnName: 'Amount' },
            RangeMinimum: { Parameter: parameter },
            NullOption: 'NON_NULLS_ONLY',
          },
        },
      ],
    });
    const withAction = (destination: string) => ({
      ...dashboard({ parameters: [typedParameter('String', 'P')] }),
      Sheets: [
        {
          Visuals: [
            {
              TableVisual: {
                Actions: [
                  {
                    ActionOperations: [
                      {
                        SetParametersOperation: {
                          ParameterValueConfigurations: [
                            { DestinationParameterName: destination, Value: {} },
                          ],
                        },
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const declare = typedParameter('String', 'P');

    test('must-flag: a custom filter naming a parameter that is not declared', () => {
      const f = CFQ_PARAMS_001.check(
        ctx(dashboard({ parameters: [declare], filterGroups: [customFilter('Missing')] })),
      );
      expect(f).toEqual([
        expect.objectContaining({
          path: '/FilterGroups/0/Filters/0/CategoryFilter/Configuration/CustomFilterConfiguration/ParameterName',
          message:
            "ParameterName names parameter 'Missing', which ParameterDeclarations does not declare (declared: P)",
        }),
      ]);
    });

    test('must-flag: a binding that names aws:user carries the note that no declaration can hold an aws: name', () => {
      // A binding member holds the Name of a declaration, and a declared Name is letters and digits alone (CFQ-PARAMS-002), so the
      // note says why declaring the name is no remedy, as it does for an expression's read. The prefix is lower case only.
      const messages = (name: string) =>
        CFQ_PARAMS_001.check(
          ctx(dashboard({ parameters: [declare], filterGroups: [customFilter(name)] })),
        ).map((x) => x.message);
      expect(messages('aws:user')).toEqual([
        "ParameterName names parameter 'aws:user', which ParameterDeclarations does not declare (an aws: name; no parameter declaration can hold it; declared: P)",
      ]);
      expect(messages('AWS:user')).toEqual([
        "ParameterName names parameter 'AWS:user', which ParameterDeclarations does not declare (declared: P)",
      ]);
    });

    test('must-flag: a numeric range bound naming a parameter that is not declared', () => {
      const f = CFQ_PARAMS_001.check(
        ctx(dashboard({ parameters: [declare], filterGroups: [rangeFilter('Missing')] })),
      );
      expect(f).toEqual([
        expect.objectContaining({
          path: '/FilterGroups/0/Filters/0/NumericRangeFilter/RangeMinimum/Parameter',
          message:
            "Parameter names parameter 'Missing', which ParameterDeclarations does not declare (declared: P)",
        }),
      ]);
    });

    test('must-flag: a set-parameters action whose destination is not declared', () => {
      const f = CFQ_PARAMS_001.check(ctx(withAction('Missing')));
      expect(f).toEqual([
        expect.objectContaining({
          path: '/Sheets/0/Visuals/0/TableVisual/Actions/0/ActionOperations/0/SetParametersOperation/ParameterValueConfigurations/0/DestinationParameterName',
          message:
            "DestinationParameterName names parameter 'Missing', which ParameterDeclarations does not declare (declared: P)",
        }),
      ]);
    });

    test('must-not-flag: the same three bindings naming the declared parameter', () => {
      expect(
        CFQ_PARAMS_001.check(
          ctx(dashboard({ parameters: [declare], filterGroups: [customFilter('P')] })),
        ),
      ).toEqual([]);
      expect(
        CFQ_PARAMS_001.check(
          ctx(dashboard({ parameters: [declare], filterGroups: [rangeFilter('P')] })),
        ),
      ).toEqual([]);
      expect(CFQ_PARAMS_001.check(ctx(withAction('P')))).toEqual([]);
    });

    test("must-flag: a set-parameters action's SourceParameterName, which no control rule reads", () => {
      const withSource = (source: string) => ({
        ...dashboard({ parameters: [declare] }),
        Sheets: [
          {
            Visuals: [
              {
                TableVisual: {
                  Actions: [
                    {
                      ActionOperations: [
                        {
                          SetParametersOperation: {
                            ParameterValueConfigurations: [
                              {
                                DestinationParameterName: 'P',
                                Value: { SourceParameterName: source },
                              },
                            ],
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      expect(CFQ_PARAMS_001.check(ctx(withSource('Missing')))).toEqual([
        expect.objectContaining({
          path: '/Sheets/0/Visuals/0/TableVisual/Actions/0/ActionOperations/0/SetParametersOperation/ParameterValueConfigurations/0/Value/SourceParameterName',
          message:
            "SourceParameterName names parameter 'Missing', which ParameterDeclarations does not declare (declared: P)",
        }),
      ]);
      expect(CFQ_PARAMS_001.check(ctx(withSource('P')))).toEqual([]);
    });

    test("must-not-flag: a control's SourceParameterName, which CFQ-CONTROLS-002 reports with the control's id", () => {
      const control = {
        Dropdown: { ParameterControlId: 'c', SourceParameterName: 'Missing', Title: 'T' },
      };
      expect(
        CFQ_PARAMS_001.check(
          ctx(
            dashboard({
              parameters: [declare],
              sheets: [sheet({ parameterControls: [control] })],
            }),
          ),
        ),
      ).toEqual([]);
    });
  });

  describe('dynamic text reads a parameter as <<$name>>', () => {
    const titled = (title: string, parameters: unknown[] = []) => ({
      ...dashboard({ parameters }),
      Sheets: [{ SheetId: 's', Title: title }],
    });

    test('must-flag: a sheet title reading an undeclared parameter', () => {
      const f = CFQ_PARAMS_001.check(
        ctx(titled('Sales for <<$Missing>>', [typedParameter('String', 'Region')])),
      );
      expect(f).toEqual([
        expect.objectContaining({
          path: '/Sheets/0/Title',
          message:
            'text reads parameter <<$Missing>>, which ParameterDeclarations does not declare (declared: Region)',
        }),
      ]);
    });

    test('must-not-flag: a built-in variable, which is not a parameter and cannot be named like one', () => {
      expect(
        CFQ_PARAMS_001.check(ctx(titled('Subtotal of <<$aws:subtotalDimension>>', []))),
      ).toEqual([]);
    });

    test('must-not-flag: <<$aws:user>> in a text is a built-in variable, not a read of a parameter', () => {
      // Both treatments of an aws: name agree that no declaration holds it: in a text the form is a built-in variable and reads no
      // parameter, and in an expression $aws:user is reported with a note that no declaration can hold it.
      expect(CFQ_PARAMS_001.check(ctx(titled('Signed in as <<$aws:user>>', [])))).toEqual([]);
    });

    test('must-not-flag: a declared parameter, and a default value that only looks like a read', () => {
      expect(
        CFQ_PARAMS_001.check(
          ctx(titled('Sales for <<$Region>>', [typedParameter('String', 'Region')])),
        ),
      ).toEqual([]);
      expect(
        CFQ_PARAMS_001.check(
          ctx(titled('Plain title', [typedParameter('String', 'Region', ['<<$Nope>>'])])),
        ),
      ).toEqual([]);
    });

    test('must-not-flag: <<$Nope>> inside an expression string literal; must-flag: the same text in a real text field', () => {
      const literal = {
        ...dashboard({
          parameters: [typedParameter('String', 'Region')],
          calculatedFields: [
            { name: 'F', dataset: 'Orders', expression: "concat('<<$Nope>>', {x})" },
          ],
        }),
      };
      expect(CFQ_PARAMS_001.check(ctx(literal))).toEqual([]);
      expect(
        CFQ_PARAMS_001.check(
          ctx(titled('Sales for <<$Nope>>', [typedParameter('String', 'Region')])),
        ),
      ).toHaveLength(1);
    });
  });

  describe('an expression reads a parameter as ${name}, $name or $aws:name, and never inside a comment', () => {
    const reads = (expression: string, parameters: unknown[] = []) =>
      CFQ_PARAMS_001.check(
        ctx(
          dashboard({
            parameters,
            calculatedFields: [{ name: 'F', dataset: 'Orders', expression }],
          }),
        ),
      );
    const undeclared = (written: string, declared = 'none') =>
      expect.objectContaining({
        path: '/CalculatedFields/0/Expression',
        message: `expression reads parameter ${written}, which ParameterDeclarations does not declare (declared: ${declared})`,
      });

    test('must-flag: an undeclared $p; must-not-flag: the same read once p is declared', () => {
      expect(reads('$p * 2')).toEqual([undeclared('${p}')]);
      expect(reads('$p * 2', [typedParameter('Integer', 'p')])).toEqual([]);
    });

    test('must-flag: $aws:user and ${aws:user} as undeclared, with a note that no declaration can hold an aws: name', () => {
      // An aws: name is reported like any undeclared parameter, and its note says why declaring it is no remedy: a declared Name is
      // letters and digits alone (CFQ-PARAMS-002). Whether the service gives an expression such a name is not confirmed.
      const awsName = (declared = 'none') =>
        expect.objectContaining({
          path: '/CalculatedFields/0/Expression',
          message: `expression reads parameter \${aws:user}, which ParameterDeclarations does not declare (an aws: name; no parameter declaration can hold it; declared: ${declared})`,
        });
      expect(reads("ifelse($aws:user = 'x', 1, 0)")).toEqual([awsName()]);
      expect(reads("ifelse(${aws:user} = 'x', 1, 0)")).toEqual([awsName()]);
      expect(reads("ifelse($aws:user = 'x', 1, 0)", [typedParameter('String', 'Region')])).toEqual([
        awsName('Region'),
      ]);
    });

    test('must-flag: a plain $user, and a name whose prefix is AWS: in capitals, as any undeclared parameter, with no note', () => {
      // The prefix of an aws: name is lower case, as the parser reads $aws:name.
      expect(reads("ifelse($user = 'x', 1, 0)")).toEqual([undeclared('${user}')]);
      expect(reads("ifelse(${AWS:user} = 'x', 1, 0)")).toEqual([undeclared('${AWS:user}')]);
    });

    test('must-not-flag: a parameter read inside a comment of the expression', () => {
      // QuickSight's expression grammar reads /* ... */, and // up to the end of its line, as a comment.
      expect(reads('{Amount} > 0 // ${Old}')).toEqual([]);
      expect(reads('{Amount} /* ${Old} */ > 0')).toEqual([]);
    });

    test('must-not-flag: a parameter read after a /* that never closes; must-flag: one read before it', () => {
      // This library ends a block comment only at */, so the text after a /* that never closes is part of it.
      expect(reads('{Amount} > 0 /* ${Old}')).toEqual([]);
      expect(reads('{Amount} > 0 /* ${Old} */')).toEqual([]);
      expect(reads('${New} > 0 /* was {Amount}')).toEqual([undeclared('${New}')]);
    });

    test('must-flag: a parameter whose name holds an opening brace is named whole', () => {
      expect(reads('${a{b} * 2')).toEqual([undeclared('${a{b}')]);
    });
  });

  describe('names and lists in a message are cut at 200 characters', () => {
    test('an undeclared name of 300 characters, and a declared name of 300 characters', () => {
      const long = 'x'.repeat(300);
      const f = CFQ_PARAMS_001.check(
        ctx(
          dashboard({
            parameters: [typedParameter('String', 'y'.repeat(300))],
            calculatedFields: [{ name: 'F', dataset: 'Orders', expression: '${' + long + '}' }],
          }),
        ),
      );
      expect(f).toHaveLength(1);
      expect(f[0].message).not.toContain('x'.repeat(201));
      expect(f[0].message).not.toContain('y'.repeat(201));
      expect(f[0].message).toContain('...');
    });

    test('a long list of declared names is cut as a whole', () => {
      const parameters = Array.from({ length: 60 }, (_, i) =>
        typedParameter('String', `Parameter${i}`),
      );
      const f = CFQ_PARAMS_001.check(
        ctx(
          dashboard({
            parameters,
            calculatedFields: [{ name: 'F', dataset: 'Orders', expression: '${Undeclared}' }],
          }),
        ),
      );
      const listed = f[0].message.slice(f[0].message.indexOf('(declared: ') + 11, -1);
      expect(listed.length).toBeLessThanOrEqual(200);
      expect(listed.endsWith('...')).toBe(true);
    });

    test('a name under Credentials is redacted', () => {
      const body = {
        ...dashboard({ parameters: [typedParameter('String', 'P')] }),
        Sheets: [{ Credentials: { ParameterName: 'secret-parameter' } }],
      };
      const f = CFQ_PARAMS_001.check(ctx(body));
      expect(f).toHaveLength(1);
      expect(f[0].message).not.toContain('secret-parameter');
      expect(f[0].message).toContain('<redacted>');
      expect(f[0].message).toContain('ParameterName names parameter <redacted>, which');
    });

    test('an aws: name under Credentials is redacted with no aws: note, which would tell what the redacted name starts with', () => {
      const body = {
        ...dashboard({ parameters: [typedParameter('String', 'P')] }),
        Sheets: [{ Credentials: { Expression: '${aws:user}', ParameterName: 'aws:user' } }],
      };
      expect(CFQ_PARAMS_001.check(ctx(body)).map((x) => [x.path, x.message])).toEqual([
        [
          '/Sheets/0/Credentials/Expression',
          'expression reads parameter ${<redacted>}, which ParameterDeclarations does not declare (declared: <redacted>)',
        ],
        [
          '/Sheets/0/Credentials/ParameterName',
          'ParameterName names parameter <redacted>, which ParameterDeclarations does not declare (declared: <redacted>)',
        ],
      ]);
    });
  });
});
