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

  describe('an expression and a plain text read a parameter differently', () => {
    const unread = (name: string) => `parameter '${name}' is declared but nothing reads it`;
    const messages = (definition: { [key: string]: unknown }) =>
      CFQ_PARAMS_004.check(ctx(definition)).map((x) => x.message);
    const titled = (title: string, name: string) => ({
      ...dashboard({ parameters: [typedParameter('String', name)] }),
      Sheets: [{ SheetId: 's', Title: title }],
    });
    const linked = (url: string, name: string) => ({
      ...dashboard({ parameters: [typedParameter('String', name)] }),
      Sheets: [
        {
          SheetId: 's',
          Visuals: [
            {
              TableVisual: {
                VisualId: 'v',
                Actions: [
                  {
                    CustomActionId: 'a',
                    Name: 'Open report',
                    Trigger: 'DATA_POINT_MENU',
                    ActionOperations: [
                      { URLOperation: { URLTemplate: url, URLTarget: 'NEW_TAB' } },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const computed = (expression: string, name: string) =>
      dashboard({
        parameters: [typedParameter('String', name)],
        calculatedFields: [{ name: 'F', dataset: 'Orders', expression }],
      });
    const boxed = (content: string, name: string) => ({
      ...dashboard({ parameters: [typedParameter('String', name)] }),
      Sheets: [{ SheetId: 's', TextBoxes: [{ SheetTextBoxId: 't', Content: content }] }],
    });

    test('must-flag: a bare $K in a title or a URL is text, not a read of K', () => {
      expect(messages(titled('Sales ($K)', 'K'))).toEqual([unread('K')]);
      expect(messages(linked('https://example.com/report?region=$K', 'K'))).toEqual([unread('K')]);
    });

    test('must-not-flag: ${Region} in a title, and in a URL after its //, which is text and not a comment', () => {
      // A ${name} in such a text counts as a read, so the warning can only stay quiet where it might have fired, never fire
      // falsely. QuickSight's pages write a parameter in an action's name or URL as <<$name>>
      // (https://docs.aws.amazon.com/quicksight/latest/user/custom-actions.html), and whether the service also fills a ${name}
      // in a title, a URL or a text box is not confirmed; a ${name} that is a placeholders key is replaced at synth, before the
      // service reads the text. A measurement can strengthen these rows or flip them later.
      expect(messages(titled('Sales for ${Region}', 'Region'))).toEqual([]);
      expect(messages(linked('https://example.com/report?region=${Region}', 'Region'))).toEqual([]);
    });

    test('must-not-flag: a ${name} that follows an opening brace in a URL, a title or a text box', () => {
      // A text reads a parameter only as ${name}, wherever that stands: a brace before it is text.
      expect(messages(linked('https://example.com/q?f={${p}}', 'p'))).toEqual([]);
      expect(messages(titled('{"region": ${p}}', 'p'))).toEqual([]);
      expect(messages(boxed('div { width: ${w}px }', 'w'))).toEqual([]);
    });

    test('must-not-flag: a ${name} between two quotes of a title', () => {
      // A quote in a text is text: it opens no literal, so it hides no ${name}.
      expect(messages(titled("Brand's ${p} and Company's", 'p'))).toEqual([]);
    });

    test('must-flag: braces with no ${ in them read no parameter', () => {
      expect(messages(linked('https://example.com/q?f={p}', 'p'))).toEqual([unread('p')]);
      expect(messages(titled('{"region": p}', 'p'))).toEqual([unread('p')]);
      expect(messages(boxed('div { width: 10px }', 'w'))).toEqual([unread('w')]);
    });

    test('must-not-flag: an expression that reads $p', () => {
      expect(messages(computed('$p * 2', 'p'))).toEqual([]);
    });

    test('must-flag: an expression that names ${p} only inside a comment', () => {
      // QuickSight's expression grammar reads /* ... */, and // up to the end of its line, as a comment.
      expect(messages(computed('{x} // ${p}', 'p'))).toEqual([unread('p')]);
      expect(messages(computed('{x} /* ${p} */ + 1', 'p'))).toEqual([unread('p')]);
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
