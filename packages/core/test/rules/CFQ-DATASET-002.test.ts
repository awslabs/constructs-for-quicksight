// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_DATASET_002 } from '../../src/rules/dataset/CFQ-DATASET-002';
import { ORDERS, SHIPMENTS, column, ctx, dashboard, sheet, tableVisual } from './fixtures';

const schemas = { Orders: ORDERS, Shipments: SHIPMENTS };
const two = (
  visual: unknown,
  calculatedFields?: Array<{ name: string; dataset: string; expression: string }>,
) =>
  CFQ_DATASET_002.check(
    ctx(
      dashboard({
        datasets: ['Orders', 'Shipments'],
        sheets: [sheet({ visuals: [visual] })],
        calculatedFields,
      }),
      { datasetSchemas: schemas },
    ),
  );

describe('CFQ-DATASET-002 visual column references', () => {
  test('must-flag: a visual on Orders reading Start Date, a column only Shipments has', () => {
    const f = two(tableVisual({ dataset: 'Orders', groupBy: ['Start Date'] }));
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/TableVisual/ChartConfiguration/FieldWells/TableAggregatedFieldWells/GroupBy/0/CategoricalDimensionField/Column/ColumnName',
        message: "column 'Start Date' is not a column or calculated field of dataset 'Orders'",
      }),
    ]);
  });

  test('must-flag: a visual on Orders reading a calculated field bound to Shipments', () => {
    const f = two(tableVisual({ dataset: 'Orders', values: [{ column: 'Shipped', agg: 'SUM' }] }), [
      { name: 'Shipped', dataset: 'Shipments', expression: 'sum({Units})' },
    ]);
    expect(f).toHaveLength(1);
  });

  test("must-not-flag: the same column on Shipments; Region, which both have; a field bound to the visual's dataset", () => {
    expect(
      two(
        tableVisual({
          dataset: 'Shipments',
          groupBy: ['Start Date'],
          values: [{ column: 'Units', agg: 'SUM' }],
        }),
      ),
    ).toEqual([]);
    expect(two(tableVisual({ dataset: 'Orders', groupBy: ['Region'] }))).toEqual([]);
    expect(
      two(tableVisual({ dataset: 'Orders', values: [{ column: 'Total' }] }), [
        { name: 'Total', dataset: 'Orders', expression: 'sum({Amount})' },
      ]),
    ).toEqual([]);
  });

  test("must-not-flag: an unknown schema is left to DATASET-008's warning, not reported here", () => {
    expect(
      CFQ_DATASET_002.check(
        ctx(dashboard({ sheets: [sheet({ visuals: [tableVisual({ groupBy: ['Anything'] })] })] })),
      ),
    ).toEqual([]);
  });

  test('a column named Net/Gross keeps its pointer on the key, the value stays in the message', () => {
    const f = two(tableVisual({ dataset: 'Orders', groupBy: ['Net/Gross'] }));
    expect(f[0].path.endsWith('/CategoricalDimensionField/Column/ColumnName')).toBe(true);
    expect(f[0].message).toContain("'Net/Gross'");
  });

  test('a column over 200 characters is cut in the message', () => {
    const long = 'x'.repeat(300);
    const f = two(tableVisual({ dataset: 'Orders', groupBy: [long] }));
    expect(f).toHaveLength(1);
    expect(f[0].message).not.toContain('x'.repeat(201));
    expect(f[0].message).toMatch(/^column 'x+\.\.\.' is not a column/);
  });

  test('a reference under Credentials is reported without its text', () => {
    const visual = tableVisual();
    const withCredentials = {
      TableVisual: {
        ...visual.TableVisual,
        Credentials: { Column: column('Orders', 'Start Date') },
      },
    };
    const f = two(withCredentials);
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/TableVisual/Credentials/Column/ColumnName',
        message: 'column <redacted> is not a column or calculated field of dataset <redacted>',
      }),
    ]);
  });
});
