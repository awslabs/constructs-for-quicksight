// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_PARAMS_003, rollingDateColumn } from '../../src/rules/params/CFQ-PARAMS-003';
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
});
