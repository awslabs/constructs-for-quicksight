// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_DATASET_001 } from '../../src/rules/dataset/CFQ-DATASET-001';
import { ResourceType, ctx, dashboard, sheet, tableVisual } from './fixtures';

describe('CFQ-DATASET-001 declared dataset identifiers', () => {
  test('must-flag: a visual bound to an undeclared identifier', () => {
    const f = CFQ_DATASET_001.check(
      ctx(
        dashboard({
          datasets: ['Orders'],
          sheets: [sheet({ visuals: [tableVisual({ dataset: 'Shipments' })] })],
        }),
      ),
    );
    expect(f[0]).toMatchObject({
      path: '/Sheets/0/Visuals/0/TableVisual/ChartConfiguration/FieldWells/TableAggregatedFieldWells/GroupBy/0/CategoricalDimensionField/Column/DataSetIdentifier',
      message:
        "dataset 'Shipments' is not declared in DataSetIdentifierDeclarations (declared: 'Orders')",
    });
    expect(f.every((x) => x.message.includes("'Shipments'"))).toBe(true);
  });

  test('must-flag: a calculated field bound to an undeclared identifier', () => {
    const f = CFQ_DATASET_001.check(
      ctx(
        dashboard({
          calculatedFields: [{ name: 'Total', dataset: 'Nope', expression: 'sum({Amount})' }],
        }),
      ),
    );
    expect(f).toEqual([expect.objectContaining({ path: '/CalculatedFields/0/DataSetIdentifier' })]);
  });

  test('must-not-flag: every identifier declared', () => {
    expect(
      CFQ_DATASET_001.check(
        ctx(
          dashboard({
            datasets: ['Orders', 'Shipments'],
            sheets: [sheet({ visuals: [tableVisual({ dataset: 'Shipments' })] })],
          }),
        ),
      ),
    ).toEqual([]);
  });

  test('an identifier over 200 characters is cut in the message', () => {
    const long = 'x'.repeat(300);
    const f = CFQ_DATASET_001.check(
      ctx(
        dashboard({
          calculatedFields: [{ name: 'Total', dataset: long, expression: 'sum({Amount})' }],
        }),
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).not.toContain('x'.repeat(201));
    expect(f[0].message).toMatch(/^dataset 'x+\.\.\.' is not declared/);
  });

  test('the declared list is cut per identifier and holds at most five', () => {
    const long = 'x'.repeat(300);
    const f = CFQ_DATASET_001.check(
      ctx(
        dashboard({
          datasets: [long, 'B', 'C', 'D', 'E', 'F', 'G'],
          sheets: [],
          calculatedFields: [{ name: 'Total', dataset: 'Nope', expression: 'sum({Amount})' }],
        }),
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).not.toContain('x'.repeat(201));
    expect(f[0].message).toContain(
      `(declared: '${'x'.repeat(197)}...', 'B', 'C', 'D', 'E', and 2 more)`,
    );
  });

  test('five declared identifiers are all listed, with no remainder', () => {
    const f = CFQ_DATASET_001.check(
      ctx(
        dashboard({
          datasets: ['A', 'B', 'C', 'D', 'E'],
          sheets: [],
          calculatedFields: [{ name: 'Total', dataset: 'Nope', expression: 'sum({Amount})' }],
        }),
      ),
    );
    expect(f[0].message).toMatch(/\(declared: 'A', 'B', 'C', 'D', 'E'\)$/);
  });

  test('an identifier under Credentials is reported without its text', () => {
    const f = CFQ_DATASET_001.check(
      ctx(
        { DataSetIdentifierDeclarations: [], Credentials: { DataSetIdentifier: 'Nope' } },
        { resourceType: ResourceType.DATA_SOURCE },
      ),
    );
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Credentials/DataSetIdentifier',
        message:
          'dataset <redacted> is not declared in DataSetIdentifierDeclarations (declared: none)',
      }),
    ]);
  });
});
