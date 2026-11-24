// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_DATASET_005 } from '../../src/rules/dataset/CFQ-DATASET-005';
import { create, doublingDataset, logical, physical, rename } from './dataset-fixtures';
import { ResourceType, ctx } from './fixtures';

const EXTERNAL_ARN = 'arn:aws:quicksight:us-east-1:123456789012:dataset/ext';

const ds = (
  physicalCols: Array<[string, string]>,
  transforms: unknown[] = [],
  extraPhysical: { [key: string]: unknown } = {},
) => ({
  Name: 'Orders',
  PhysicalTableMap: { ...physical('p1', physicalCols), ...extraPhysical },
  LogicalTableMap: logical('l1', { PhysicalTableId: 'p1' }, transforms),
});
const run = (d: { [key: string]: unknown }) =>
  CFQ_DATASET_005.check(ctx(d, { resourceType: ResourceType.DATA_SET }));

describe('CFQ-DATASET-005 unique names and ids', () => {
  test('must-flag: two InputColumns named region, which also share an id', () => {
    expect(
      run(
        ds([
          ['region', 'STRING'],
          ['region', 'STRING'],
        ]),
      ),
    ).toEqual([
      expect.objectContaining({
        path: '/PhysicalTableMap/p1/RelationalTable/InputColumns/1/Name',
        message:
          "column name 'region' is also used at /PhysicalTableMap/p1/RelationalTable/InputColumns/0/Name; InputColumns names are unique within a table",
      }),
      expect.objectContaining({
        path: '/PhysicalTableMap/p1/RelationalTable/InputColumns/1/Id',
        message:
          "column id 'region' is also used at /PhysicalTableMap/p1/RelationalTable/InputColumns/0/Id; input column ids are unique across the dataset",
      }),
    ]);
  });
  test('must-flag: the same Id on two physical tables', () => {
    const f = run(ds([['region', 'STRING']], [], physical('p2', [['region', 'STRING']])));
    expect(f[0]).toMatchObject({
      path: '/PhysicalTableMap/p2/RelationalTable/InputColumns/0/Id',
      message:
        "column id 'region' is also used at /PhysicalTableMap/p1/RelationalTable/InputColumns/0/Id; input column ids are unique across the dataset",
    });
  });
  test('must-flag: a rename onto an existing name', () => {
    const f = run(
      ds(
        [
          ['region', 'STRING'],
          ['Region', 'STRING'],
        ],
        [rename('region', 'Region')],
      ),
    );
    expect(f[0]).toMatchObject({
      path: '/LogicalTableMap/l1/DataTransforms/0/RenameColumnOperation/NewColumnName',
      message:
        "rename produces 'Region', which logical table 'l1' already carries at this point in its transforms",
    });
  });
  test('must-flag: a created column reusing a name', () => {
    expect(
      run(ds([['amount', 'DECIMAL']], [create([['amount', '{amount} * 2']])]))[0].message,
    ).toBe(
      "created column 'amount' reuses a name logical table 'l1' already carries at this point in its transforms",
    );
  });
  test('must-flag: an empty NewColumnName', () => {
    expect(run(ds([['a', 'STRING']], [rename('a', '')]))[0].message).toBe(
      "rename of 'a' has an empty NewColumnName",
    );
  });
  test('must-not-flag: distinct names and ids; a rename to a fresh name; a created fresh column', () => {
    expect(
      run(
        ds(
          [
            ['region', 'STRING'],
            ['amount', 'DECIMAL'],
          ],
          [rename('region', 'Region'), create([['Doubled', '{amount} * 2']])],
        ),
      ),
    ).toEqual([]);
  });
  test('must-not-flag: a rename of a column to its own name', () => {
    expect(run(ds([['region', 'STRING']], [rename('region', 'region')]))).toEqual([]);
  });
  test('a table whose source key is missing gets only the checks that need no column data; the key is left to CFQ-DATASET-006', () => {
    const d = (transforms: unknown[]) => ({
      Name: 'Orders',
      PhysicalTableMap: physical('p1', [['region', 'STRING']]),
      LogicalTableMap: logical('l1', { PhysicalTableId: 'p-nope' }, transforms),
    });
    expect(run(d([rename('region', 'region2'), create([['region2', '1']])]))).toEqual([]);
    expect(run(d([rename('region', '')]))).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l1/DataTransforms/0/RenameColumnOperation/NewColumnName',
        message: "rename of 'region' has an empty NewColumnName",
      }),
    ]);
  });
  test('a table that reads another dataset has unknown columns: the empty-name checks run, the collision checks do not', () => {
    const d = (transforms: unknown[]) => ({
      Name: 'Orders',
      PhysicalTableMap: {},
      LogicalTableMap: logical('l1', { DataSetArn: EXTERNAL_ARN }, transforms),
    });
    expect(run(d([rename('a', 'b'), create([['b', '1']])]))).toEqual([]);
    expect(run(d([rename('a', '')]))).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l1/DataTransforms/0/RenameColumnOperation/NewColumnName',
        message: "rename of 'a' has an empty NewColumnName",
      }),
    ]);
    expect(run(d([create([['', '1']])]))).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l1/DataTransforms/0/CreateColumnsOperation/Columns/0/ColumnName',
        message: 'created column has an empty ColumnName',
      }),
    ]);
  });
  test('must-flag: two columns of one CreateColumnsOperation sharing a name', () => {
    expect(
      run(
        ds(
          [['a', 'STRING']],
          [
            create([
              ['x', '1'],
              ['x', '2'],
            ]),
          ],
        ),
      ),
    ).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l1/DataTransforms/0/CreateColumnsOperation/Columns/1/ColumnName',
        message:
          "created column 'x' is also created at /LogicalTableMap/l1/DataTransforms/0/CreateColumnsOperation/Columns/0/ColumnName; names within one CreateColumnsOperation are unique",
      }),
    ]);
  });
  test('a physical table of an unrecognised kind still has its names and ids checked', () => {
    const d = {
      Name: 'Orders',
      PhysicalTableMap: {
        p1: {
          RelationalTables: {
            InputColumns: [
              { Id: 'a', Name: 'a', Type: 'STRING' },
              { Id: 'b', Name: 'a', Type: 'STRING' },
            ],
          },
        },
      },
      LogicalTableMap: logical('l1', { PhysicalTableId: 'p1' }),
    };
    expect(run(d)).toEqual([
      expect.objectContaining({
        path: '/PhysicalTableMap/p1/RelationalTables/InputColumns/1/Name',
        message:
          "column name 'a' is also used at /PhysicalTableMap/p1/RelationalTables/InputColumns/0/Name; InputColumns names are unique within a table",
      }),
    ]);
  });
  test('a null entry in InputColumns, in DataTransforms or as a logical table is a finding or nothing, never a throw', () => {
    const inputs = {
      Name: 'Orders',
      PhysicalTableMap: {
        p1: {
          RelationalTable: {
            InputColumns: [null, { Id: 'a', Name: 'a', Type: 'STRING' }],
          },
        },
      },
      LogicalTableMap: logical('l1', { PhysicalTableId: 'p1' }, [null, rename('a', '')]),
    };
    expect(run(inputs).map((f) => [f.path, f.message])).toEqual([
      [
        '/PhysicalTableMap/p1/RelationalTable/InputColumns/0',
        'InputColumns entry is not an object',
      ],
      ['/LogicalTableMap/l1/DataTransforms/0', 'DataTransforms entry is not an object'],
      [
        '/LogicalTableMap/l1/DataTransforms/1/RenameColumnOperation/NewColumnName',
        "rename of 'a' has an empty NewColumnName",
      ],
    ]);
    const table = {
      Name: 'Orders',
      PhysicalTableMap: physical('p1', [['a', 'STRING']]),
      LogicalTableMap: { l1: null },
    };
    expect(run(table)).toEqual([]);
  });
  test('a doubling join (each table joins the previous one to itself) validates in time linear in the tables', () => {
    const started = Date.now();
    expect(run(doublingDataset(22))).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
  test('a Dashboard context yields nothing', () => {
    expect(CFQ_DATASET_005.check(ctx({ Sheets: [] }))).toEqual([]);
  });
  test('a column name over 200 characters is cut to 200 with an ellipsis', () => {
    const long = 'n'.repeat(300);
    const f = run(
      ds([
        [long, 'STRING'],
        [long, 'STRING'],
      ]),
    );
    expect(f[0].message).toBe(
      `column name '${'n'.repeat(197)}...' is also used at /PhysicalTableMap/p1/RelationalTable/InputColumns/0/Name; InputColumns names are unique within a table`,
    );
  });
  test('a duplicate in a physical table keyed Credentials is redacted', () => {
    const d = {
      Name: 'Orders',
      PhysicalTableMap: physical('Credentials', [
        ['region', 'STRING'],
        ['region', 'STRING'],
      ]),
      LogicalTableMap: logical('l1', { PhysicalTableId: 'Credentials' }),
    };
    expect(run(d).map((f) => f.message)).toEqual([
      "column name '<redacted>' is also used at /PhysicalTableMap/Credentials/RelationalTable/InputColumns/0/Name; InputColumns names are unique within a table",
      "column id '<redacted>' is also used at /PhysicalTableMap/Credentials/RelationalTable/InputColumns/0/Id; input column ids are unique across the dataset",
    ]);
  });
});

describe('CFQ-DATASET-005 a projection ahead of its rename (MEAS-1)', () => {
  test('must-not-flag: the rename that gives a projected name to a dropped column', () => {
    expect(
      run(
        ds(
          [
            ['region', 'STRING'],
            ['amount', 'DECIMAL'],
          ],
          [
            { ProjectOperation: { ProjectedColumns: ['region', 'Value'] } },
            rename('amount', 'Value'),
          ],
        ),
      ),
    ).toEqual([]);
  });
  test('must-flag: a rename onto a name the table still carries', () => {
    expect(
      run(
        ds(
          [
            ['region', 'STRING'],
            ['amount', 'DECIMAL'],
          ],
          [rename('amount', 'region')],
        ),
      ),
    ).toHaveLength(1);
  });
});
