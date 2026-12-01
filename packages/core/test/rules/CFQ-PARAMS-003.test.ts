// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_PARAMS_003, rollingDateColumn } from '../../src/rules/params/CFQ-PARAMS-003';
import { QsType } from '../../src/types';
import {
  ORDERS,
  ResourceType,
  SHIPMENTS,
  ctx,
  dashboard,
  dateTimeParameter,
  typedParameter,
} from './fixtures';

const schemas = { Orders: ORDERS, Shipments: SHIPMENTS };
const run = (
  parameters: unknown[],
  calculatedFields?: Array<{ name: string; dataset: string; expression: string }>,
) =>
  CFQ_PARAMS_003.check(
    ctx(dashboard({ datasets: ['Orders', 'Shipments'], parameters, calculatedFields }), {
      datasetSchemas: schemas,
    }),
  );

describe('CFQ-PARAMS-003 default values', () => {
  test('must-flag: MAX({Start Date}) of Orders, where Start Date is a Shipments column', () => {
    const f = run([
      dateTimeParameter('Week', {
        rolling: { expression: 'MAX({Start Date})', dataset: 'Orders' },
      }),
    ]);
    expect(f).toEqual([
      expect.objectContaining({
        path: '/ParameterDeclarations/0/DateTimeParameterDeclaration/DefaultValues/RollingDate/Expression',
        message:
          "parameter 'Week' defaults to MAX({Start Date}), and 'Start Date' is not a column of dataset 'Orders' (a rolling date reads the dataset's own columns, never a calculated field)",
      }),
    ]);
  });

  test('must-flag: a rolling date reading a calculated field', () => {
    const f = run(
      [dateTimeParameter('Week', { rolling: { expression: 'max({Latest})', dataset: 'Orders' } })],
      [{ name: 'Latest', dataset: 'Orders', expression: 'max({Order Date})' }],
    );
    expect(f).toHaveLength(1);
  });

  test('must-flag: a rolling date naming an undeclared dataset', () => {
    expect(
      run([
        dateTimeParameter('Week', {
          rolling: { expression: 'MAX({Start Date})', dataset: 'Nope' },
        }),
      ])[0].message,
    ).toBe(
      "parameter 'Week' defaults to MAX({Start Date}) of dataset 'Nope', which is not one of the dashboard's datasets (Orders, Shipments)",
    );
  });

  test('must-flag: static values of the wrong type', () => {
    expect(run([typedParameter('Integer', 'N', [1.5])])[0].message).toBe(
      "parameter 'N' default value 1.5 is not an integer",
    );
    expect(run([typedParameter('Decimal', 'D', ['abc'])])[0].message).toBe(
      'parameter \'D\' default value "abc" is not a number',
    );
    expect(run([typedParameter('String', 'S', [7])])[0].message).toBe(
      "parameter 'S' default value 7 is not a string",
    );
    expect(run([dateTimeParameter('T', { staticValues: ['yesterday'] })])[0].message).toBe(
      'parameter \'T\' default value "yesterday" is not an ISO 8601 date-time',
    );
  });

  test('must-not-flag: the same rolling date on Shipments; well-typed statics; a now() rolling date', () => {
    expect(
      run([
        dateTimeParameter('Week', {
          rolling: { expression: 'MAX({Start Date})', dataset: 'Shipments' },
        }),
      ]),
    ).toEqual([]);
    expect(
      run([
        typedParameter('Integer', 'N', [3]),
        typedParameter('Decimal', 'D', [1.5]),
        typedParameter('String', 'S', ['x']),
        dateTimeParameter('T', { staticValues: ['2026-01-31T00:00:00Z'] }),
      ]),
    ).toEqual([]);
    expect(
      run([
        dateTimeParameter('Now', {
          rolling: { expression: "truncDate('WK', now())", dataset: 'Orders' },
        }),
      ]),
    ).toEqual([]);
  });

  test('must-not-flag: the column check is skipped when the schema is unknown', () => {
    expect(
      CFQ_PARAMS_003.check(
        ctx(
          dashboard({
            parameters: [
              dateTimeParameter('Week', {
                rolling: { expression: 'MAX({Whatever})', dataset: 'Orders' },
              }),
            ],
          }),
        ),
      ),
    ).toEqual([]);
  });

  test('a default value over 200 characters is quoted cut', () => {
    const f = run([typedParameter('Integer', 'N', ['x'.repeat(300)])]);
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toContain('x'.repeat(201));
  });

  describe('names that Object.prototype also holds', () => {
    const rolling = (expression: string, dataset: string) =>
      dateTimeParameter('Week', { rolling: { expression, dataset } });

    test('a calculated field named toString on a dataset named __proto__ leaves Object.prototype alone', () => {
      const toString = Object.prototype.toString;
      const keys = Object.keys;
      const f = CFQ_PARAMS_003.check(
        ctx({
          ...dashboard({ datasets: ['Orders'], parameters: [] }),
          CalculatedFields: [
            { DataSetIdentifier: '__proto__', Name: 'toString', Expression: 'x' },
            { DataSetIdentifier: 'constructor', Name: 'keys', Expression: 'x' },
          ],
        }),
      );
      expect(f).toEqual([]);
      expect(Object.prototype.toString).toBe(toString);
      expect(Object.keys).toBe(keys);
      expect(typeof ({} as { toString: unknown }).toString).toBe('function');
    });

    test('a declared dataset named constructor with no schema entry reads as an unknown schema, not a crash', () => {
      expect(
        CFQ_PARAMS_003.check(
          ctx(
            dashboard({
              datasets: ['constructor'],
              parameters: [rolling('MAX({Anything})', 'constructor')],
            }),
            { datasetSchemas: { Orders: ORDERS } },
          ),
        ),
      ).toEqual([]);
    });

    test('a dataset named valueOf with a schema is checked like any other', () => {
      const check = (expression: string) =>
        CFQ_PARAMS_003.check(
          ctx(dashboard({ datasets: ['valueOf'], parameters: [rolling(expression, 'valueOf')] }), {
            datasetSchemas: { valueOf: ORDERS },
          }),
        );
      expect(check('MAX({Order Date})')).toEqual([]);
      expect(check('MAX({Start Date})')).toEqual([
        expect.objectContaining({
          message: expect.stringContaining("'Start Date' is not a column of dataset 'valueOf'"),
        }),
      ]);
    });

    test("a column named constructor that the dataset's schema lacks is not a column, though every object has a constructor", () => {
      const f = CFQ_PARAMS_003.check(
        ctx(
          dashboard({
            datasets: ['Orders'],
            parameters: [rolling('MAX({constructor})', 'Orders')],
            calculatedFields: [{ name: 'other', dataset: 'Orders', expression: 'x' }],
          }),
          { datasetSchemas: { Orders: ORDERS } },
        ),
      );
      expect(f).toHaveLength(1);
      expect(f[0].message).toContain("'constructor' is not a column of dataset 'Orders'");
    });
  });

  describe('message wording', () => {
    const rollingBody = (rollingDate: { [key: string]: unknown }) => ({
      DateTimeParameterDeclaration: {
        Name: 'Week',
        TimeGranularity: 'DAY',
        DefaultValues: { RollingDate: rollingDate },
      },
    });

    test('a rolling date with no DataSetIdentifier says so, not "of dataset \'\'"', () => {
      const f = CFQ_PARAMS_003.check(
        ctx(
          dashboard({
            datasets: ['Orders'],
            parameters: [rollingBody({ Expression: 'MAX({Start Date})' })],
          }),
        ),
      );
      expect(f.map((x) => x.message)).toEqual([
        "parameter 'Week' defaults to MAX({Start Date}) but names no DataSetIdentifier; a rolling date reads the columns of one of the dashboard's datasets",
      ]);
    });

    test('an empty DataSetIdentifier reads as a missing one', () => {
      const f = CFQ_PARAMS_003.check(
        ctx(
          dashboard({
            datasets: ['Orders'],
            parameters: [rollingBody({ Expression: 'MAX({Start Date})', DataSetIdentifier: '' })],
          }),
        ),
      );
      expect(f.map((x) => x.message)).toEqual([
        "parameter 'Week' defaults to MAX({Start Date}) but names no DataSetIdentifier; a rolling date reads the columns of one of the dashboard's datasets",
      ]);
    });

    test('an Analysis is named as the analysis', () => {
      const f = CFQ_PARAMS_003.check(
        ctx(
          dashboard({
            datasets: ['Orders', 'Shipments'],
            parameters: [
              dateTimeParameter('Week', {
                rolling: { expression: 'MAX({Start Date})', dataset: 'Nope' },
              }),
            ],
          }),
          { resourceType: ResourceType.ANALYSIS },
        ),
      );
      expect(f.map((x) => x.message)).toEqual([
        "parameter 'Week' defaults to MAX({Start Date}) of dataset 'Nope', which is not one of the analysis's datasets (Orders, Shipments)",
      ]);
    });

    test('must-flag on an Analysis: a rolling date over a column the dataset lacks', () => {
      const f = CFQ_PARAMS_003.check(
        ctx(
          dashboard({
            datasets: ['Orders'],
            parameters: [
              dateTimeParameter('Week', {
                rolling: { expression: 'MAX({Start Date})', dataset: 'Orders' },
              }),
            ],
          }),
          { resourceType: ResourceType.ANALYSIS, datasetSchemas: schemas },
        ),
      );
      expect(f).toHaveLength(1);
      expect(f[0].message).toContain("'Start Date' is not a column of dataset 'Orders'");
    });

    test('a dataset identifier and the list of declared datasets are cut at 200 characters', () => {
      const long = 'd'.repeat(300);
      const f = CFQ_PARAMS_003.check(
        ctx(
          dashboard({
            datasets: [long, 'Orders'],
            parameters: [
              dateTimeParameter('Week', {
                rolling: { expression: 'MAX({Start Date})', dataset: 'z'.repeat(300) },
              }),
            ],
          }),
        ),
      );
      expect(f).toHaveLength(1);
      expect(f[0].message).not.toContain('z'.repeat(201));
      expect(f[0].message).not.toContain('d'.repeat(201));
      expect(f[0].message).toContain('...');
    });
  });

  test('must-not-flag: a DataSet body, which declares no ParameterDeclarations', () => {
    // the body would be flagged on a Dashboard; only the resource type keeps it quiet
    const body = { Name: 'Orders', ParameterDeclarations: [typedParameter('Integer', 'N', [1.5])] };
    expect(CFQ_PARAMS_003.check(ctx(body, { resourceType: ResourceType.DATA_SET }))).toEqual([]);
    expect(CFQ_PARAMS_003.check(ctx(body))).toHaveLength(1);
  });

  test('rollingDateColumn reads the column of a MIN or MAX call and nothing else', () => {
    expect(rollingDateColumn('MIN({a})')).toBe('a');
    expect(rollingDateColumn('MAX({Start Date})')).toBe('Start Date');
    expect(rollingDateColumn(' max ( { Start Date } ) ')).toBe(' Start Date ');
    expect(rollingDateColumn("truncDate('WK', now())")).toBeUndefined();
  });

  describe('the column of a rolling date is read the way the expression grammar writes a name', () => {
    // This library writes a closing brace inside a name as \} and a backslash at the end of a name as \\.
    test('the one reference that is the whole argument names the column, its escapes read', () => {
      expect(rollingDateColumn('MIN({a\\}b})')).toBe('a}b');
      expect(rollingDateColumn('MAX({a\\\\})')).toBe('a\\');
      expect(rollingDateColumn(' MAX ( { order_date } ) ')).toBe(' order_date ');
      expect(rollingDateColumn('MIN({a{b})')).toBe('a{b');
    });

    test('an argument that is not one whole reference names no column', () => {
      expect(rollingDateColumn('MIN({a}{b})')).toBeUndefined();
      expect(rollingDateColumn('MIN({})')).toBeUndefined();
      expect(rollingDateColumn('MIN({a}) + 1')).toBeUndefined();
    });

    test('the rule checks the decoded column against the dataset schema', () => {
      const check = (expression: string) =>
        CFQ_PARAMS_003.check(
          ctx(
            dashboard({
              datasets: ['Orders'],
              parameters: [
                dateTimeParameter('Week', { rolling: { expression, dataset: 'Orders' } }),
              ],
            }),
            { datasetSchemas: { Orders: [{ name: 'Dept\\', qsType: QsType.DATETIME }] } },
          ),
        );
      expect(check('MAX({Dept\\\\})')).toEqual([]);
      expect(check('MIN({a\\}b})').map((x) => x.message)).toEqual([
        "parameter 'Week' defaults to MIN({a\\}b}), and 'a}b' is not a column of dataset 'Orders' (a rolling date reads the dataset's own columns, never a calculated field)",
      ]);
    });
  });

  describe('the parts of the call around the column are separated as the expression grammar separates them', () => {
    // QuickSight's expression grammar reads a space, tab, carriage return, line feed or comment between the parts of a call as
    // white space, and no other character; a /* that never closes leaves no call to read. Inside the braces every character is
    // part of the name.
    const NBSP = String.fromCharCode(0xa0);
    test('a comment, a line feed and a carriage return may stand between the parts', () => {
      expect(rollingDateColumn('MIN({a} /* c */)')).toBe('a');
      expect(rollingDateColumn('MIN({a}) // note')).toBe('a');
      expect(rollingDateColumn('MIN(\n{a}\r\n)')).toBe('a');
    });
    test('a no-break space between the parts names no column, and inside the braces it is part of the name', () => {
      expect(rollingDateColumn('MIN' + NBSP + '({a})')).toBeUndefined();
      expect(rollingDateColumn('MIN({a})' + NBSP)).toBeUndefined();
      expect(rollingDateColumn('MIN(' + NBSP + '{a})')).toBeUndefined();
      expect(rollingDateColumn('MIN({a' + NBSP + '})')).toBe('a' + NBSP);
    });
    test('a /* that never closes names no column', () => {
      expect(rollingDateColumn('MIN({a}) /* x')).toBeUndefined();
    });
  });

  describe('a MIN or MAX call that does not parse is reported with the parser diagnostic', () => {
    // QuickSight's expression grammar separates the parts of a call by a space, tab, carriage return, line feed or comment and by
    // no other character, refuses a /* that never closes, and this library reads {Dept\} as a reference that never closes, because the
    // backslash escapes the brace (the column Dept\ is written {Dept\\}). Such a text reads no column, and the rule reports it.
    const NBSP = String.fromCodePoint(0xa0);
    const path =
      '/ParameterDeclarations/0/DateTimeParameterDeclaration/DefaultValues/RollingDate/Expression';
    const declared = {
      Orders: [
        { name: 'Dept', qsType: QsType.DATETIME },
        { name: 'Dept\\', qsType: QsType.DATETIME },
      ],
    };
    const check = (expression: string) =>
      CFQ_PARAMS_003.check(
        ctx(
          dashboard({
            datasets: ['Orders'],
            parameters: [dateTimeParameter('Week', { rolling: { expression, dataset: 'Orders' } })],
          }),
          { datasetSchemas: declared },
        ),
      ).map((x) => [x.path, x.message]);
    const refused = (expression: string, diagnostic: string, position: number) => [
      [
        path,
        `parameter 'Week' defaults to ${expression}, which does not parse: ${diagnostic} (at position ${position} of the expression text)`,
      ],
    ];
    const separator = (position: number) =>
      `Unexpected character U+00A0 at position ${position}: only a space, tab, carriage return or line feed separates tokens`;
    const unclosed =
      'Unterminated comment: a /* has no closing */; close the comment, or remove the /*';

    test('must-flag: a no-break space between MIN and its parenthesis, and one before MAX', () => {
      const between = 'MIN' + NBSP + '({Dept})';
      const before = NBSP + 'MAX({Dept})';
      expect(check(between)).toEqual(refused(between, separator(3), 3));
      expect(check(before)).toEqual(refused(before, separator(0), 0));
    });
    test('must-flag: a /* that never closes, after the call or inside it', () => {
      expect(check('MAX({Dept}) /* note')).toEqual(refused('MAX({Dept}) /* note', unclosed, 12));
      expect(check('MAX({Dept} /* note')).toEqual(refused('MAX({Dept} /* note', unclosed, 11));
    });
    test('must-flag: an And in a mixed case inside the call is no operator, so the call does not parse and the finding names the case', () => {
      // AND is read all in upper case or all in lower case. A MIN or MAX call that holds an AND is no column read either way, but the
      // call with a lower-case and parses, so it is not this rule's to judge, and the call with an And does not parse.
      const mixed = 'MAX({Dept} And {Dept})';
      const at = mixed.indexOf('And');
      expect(check(mixed)).toEqual(
        refused(
          mixed,
          `Unexpected 'And' at position ${at}: 'And' is a keyword only as 'AND' or 'and'; a column named And is written {And}`,
          at,
        ),
      );
      expect(check('MAX({Dept} and {Dept})')).toEqual([]);
    });
    test('must-flag: MAX({Dept\\}), which 1.0.0 read as the column Dept\\, with the hint that a backslash before } escapes it', () => {
      expect(check('MAX({Dept\\})')).toEqual(
        refused(
          'MAX({Dept\\})',
          'Brace outside any reference or literal: a backslash before } escapes it; write {a\\\\} for a name ending in a backslash',
          4,
        ),
      );
    });
    test('must-not-flag: MAX({Dept}) and MAX({Dept\\\\}) read declared columns, and a closed comment is white space to this rule', () => {
      // Two layers read a rolling date's text, and they differ on purpose. RollingDate.check, which runs when a parameter is
      // built, refuses any comment, closed or not: the preset shapes hold none and the service is not confirmed to read
      // one. This rule reads the text the way the expression parser does, where a closed comment is white space, and reports
      // a MIN or MAX call the parser refuses or a column its dataset does not hold. This row pins the rule's side.
      expect(check('MAX({Dept})')).toEqual([]);
      expect(check('MAX({Dept\\\\})')).toEqual([]);
      expect(check('MAX({Dept} /* note */)')).toEqual([]);
    });
    test('must-flag: a column read through a closed comment is judged against the dataset, so a column it lacks is the one finding', () => {
      const text = 'MAX({Missing} /* note */)';
      expect(check(text)).toEqual([
        [
          path,
          `parameter 'Week' defaults to ${text}, and 'Missing' is not a column of dataset 'Orders' (a rolling date reads the dataset's own columns, never a calculated field)`,
        ],
      ]);
    });
    test('must-not-flag: a text that is no MIN or MAX call, even one that does not parse, and a MIN or MAX call that parses but is no column, are not judged here', () => {
      expect(check('now()')).toEqual([]);
      // Only a MIN or MAX call that the grammar refuses is reported; any other rolling date is the builder's to check.
      expect(check('now() /* x')).toEqual([]);
      expect(check('MAX({Dept}) + 1')).toEqual([]);
    });
    test('must-flag: a call that does not parse is the one finding, with no schema supplied and with no DataSetIdentifier', () => {
      const text = 'MAX({Dept}) /* note';
      expect(
        CFQ_PARAMS_003.check(
          ctx(
            dashboard({
              datasets: ['Orders'],
              parameters: [
                dateTimeParameter('Week', { rolling: { expression: text, dataset: 'Orders' } }),
              ],
            }),
          ),
        ).map((x) => [x.path, x.message]),
      ).toEqual(refused(text, unclosed, 12));
      const noIdentifier = {
        DateTimeParameterDeclaration: {
          Name: 'Week',
          TimeGranularity: 'DAY',
          DefaultValues: { RollingDate: { Expression: text } },
        },
      };
      expect(
        CFQ_PARAMS_003.check(
          ctx(dashboard({ datasets: ['Orders'], parameters: [noIdentifier] }), {
            datasetSchemas: declared,
          }),
        ).map((x) => [x.path, x.message]),
      ).toEqual(refused(text, unclosed, 12));
    });
  });
});
