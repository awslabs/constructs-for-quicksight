// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_SCHEMA_002 } from '../../src/rules/schema/CFQ-SCHEMA-002';
import { ResourceType, ctx } from './fixtures';

function dataSet(
  o: { physicalKey?: string; logicalKey?: string; columnIds?: string[]; calcIds?: string[] } = {},
) {
  const pk = o.physicalKey ?? 'orders-table';
  const lk = o.logicalKey ?? 'orders-logical';
  return {
    Name: 'Orders',
    PhysicalTableMap: {
      [pk]: {
        RelationalTable: {
          DataSourceArn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/ds',
          Name: 'orders',
          InputColumns: (o.columnIds ?? ['region', 'amount']).map((id) => ({
            Id: id,
            Name: id,
            Type: 'STRING',
          })),
        },
      },
    },
    LogicalTableMap: {
      [lk]: {
        Alias: 'Orders',
        Source: { PhysicalTableId: pk },
        DataTransforms: [
          {
            CreateColumnsOperation: {
              Columns: (o.calcIds ?? ['total']).map((id) => ({
                ColumnId: id,
                ColumnName: id,
                Expression: '{amount} * 2',
              })),
            },
          },
        ],
      },
    },
  };
}
const run = (d: { [key: string]: unknown }) =>
  CFQ_SCHEMA_002.check(ctx(d, { resourceType: ResourceType.DATA_SET }));

describe('CFQ-SCHEMA-002 dataset ids', () => {
  test('must-flag: a PhysicalTableMap key containing _', () => {
    expect(run(dataSet({ physicalKey: 'orders_table' }))).toEqual([
      expect.objectContaining({
        path: '/PhysicalTableMap/orders_table',
        message: "map key 'orders_table' does not match ^[0-9a-zA-Z-]*$",
      }),
    ]);
  });

  test('must-flag: a LogicalTableMap key over 64 characters', () => {
    const key = 'a'.repeat(65);
    expect(run(dataSet({ logicalKey: key }))[0]).toMatchObject({
      path: `/LogicalTableMap/${key}`,
      message: `map key '${key}' is 65 characters; a map key is 1 to 64 characters`,
    });
  });

  test("must-flag: an empty map key, which the schema's `*` pattern admits, is refused once by name at its own pointer", () => {
    const f = run({ Name: 'Orders', PhysicalTableMap: { '': {} } });
    expect(f).toEqual([
      expect.objectContaining({
        ruleId: 'CFQ-SCHEMA-002',
        path: '/PhysicalTableMap/',
        message: "map key '' is 0 characters; a map key is 1 to 64 characters",
      }),
    ]);
  });

  test('must-flag: an InputColumn Id with a dot', () => {
    expect(run(dataSet({ columnIds: ['region.x', 'amount'] }))[0]).toMatchObject({
      path: '/PhysicalTableMap/orders-table/RelationalTable/InputColumns/0/Id',
      message: "InputColumn Id 'region.x' does not match ^[0-9a-zA-Z-]*$",
    });
  });

  test('must-flag: two CalculatedColumns sharing a ColumnId', () => {
    const f = run(dataSet({ calcIds: ['total', 'total'] }));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      path: '/LogicalTableMap/orders-logical/DataTransforms/0/CreateColumnsOperation/Columns/1/ColumnId',
      message:
        "ColumnId 'total' is also used at /LogicalTableMap/orders-logical/DataTransforms/0/CreateColumnsOperation/Columns/0/ColumnId; column ids are unique within a dataset",
    });
  });

  test('must-not-flag: hyphenated keys and distinct ids', () => expect(run(dataSet())).toEqual([]));

  test('does nothing on a Dashboard context', () =>
    expect(CFQ_SCHEMA_002.check(ctx({ Sheets: [] }))).toEqual([]));

  test('a 300-character ColumnId outside the pattern is quoted cut to 200 characters with an ellipsis', () => {
    const id = 'a'.repeat(299) + '_';
    const f = run(dataSet({ calcIds: [id] }));
    expect(f).toHaveLength(1);
    expect(f[0].message).toBe(`ColumnId '${'a'.repeat(197)}...' does not match ^[0-9a-zA-Z-]*$`);
    expect(f[0].message).not.toContain('a'.repeat(201));
  });

  test('a ColumnId or InputColumn Id over its schema length is left to the generated schema check: no length finding here', () => {
    // The request schema bounds CalculatedColumn.ColumnId to 64 and InputColumn.Id to 256 characters and the generated validator
    // behind CFQ-SCHEMA-001 reports those, so this rule reports neither (no double finding); both ids match the pattern.
    expect(
      run(dataSet({ calcIds: ['a'.repeat(300)], columnIds: ['b'.repeat(300), 'amount'] })),
    ).toEqual([]);
  });

  const keyedMaps: Array<[string, string[]]> = [
    ['SourceTableMap', ['DataPrepConfiguration', 'SourceTableMap']],
    ['TransformStepMap', ['DataPrepConfiguration', 'TransformStepMap']],
    ['DestinationTableMap', ['DataPrepConfiguration', 'DestinationTableMap']],
    ['SemanticTableMap', ['SemanticModelConfiguration', 'TableMap']],
  ];
  test.each(keyedMaps)(
    'must-flag: a %s key outside the schema key pattern; a hyphenated key is clean',
    (_name: string, segments: string[]) => {
      const body = (key: string) => {
        const d: { [key: string]: unknown } = { Name: 'Orders', PhysicalTableMap: {} };
        let node = d;
        for (const seg of segments.slice(0, -1)) {
          node[seg] = {};
          node = node[seg] as { [key: string]: unknown };
        }
        node[segments[segments.length - 1]] = { [key]: {} };
        return d;
      };
      expect(run(body('orders_table'))).toEqual([
        expect.objectContaining({
          path: `/${segments.join('/')}/orders_table`,
          message: "map key 'orders_table' does not match ^[0-9a-zA-Z-]*$",
        }),
      ]);
      expect(run(body('orders-table'))).toEqual([]);
    },
  );

  test('a ColumnId under Credentials is reported without its value', () => {
    const f = run({ ...dataSet(), Credentials: { ColumnId: 'x_y' } });
    expect(f).toEqual([
      expect.objectContaining({
        path: '/Credentials/ColumnId',
        message: "ColumnId '<redacted>' does not match ^[0-9a-zA-Z-]*$",
      }),
    ]);
    expect(JSON.stringify(f)).not.toContain('x_y');
  });

  test('an Id outside InputColumns is not read as a column id', () => {
    const body = {
      ...dataSet(),
      RowLevelPermissionDataSet: {
        Id: 'not_a.column',
        Arn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/rls',
        PermissionPolicy: 'GRANT_ACCESS',
      },
    };
    expect(run(body)).toEqual([]);
  });
});
