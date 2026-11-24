// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** A logical table entry as the request body carries it. */
export interface LogicalTableEntry {
  Alias: string;
  Source: { [key: string]: unknown };
  DataTransforms: unknown[];
}

/** A dataset request body in the DataPrep v2 shape: physical tables and logical tables. */
export type DatasetBody = {
  Name: string;
  ImportMode: string;
  PhysicalTableMap: { [id: string]: unknown };
  LogicalTableMap: { [id: string]: LogicalTableEntry };
};

export function physical(id: string, columns: Array<[string, string]>, colIdPrefix = '') {
  return {
    [id]: {
      RelationalTable: {
        DataSourceArn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/ds',
        Schema: 'public',
        Name: id,
        InputColumns: columns.map(([name, type]) => ({
          Id: `${colIdPrefix}${name}`,
          Name: name,
          Type: type,
        })),
      },
    },
  };
}

export function logical(
  id: string,
  source: { [key: string]: unknown },
  transforms: unknown[] = [],
): { [id: string]: LogicalTableEntry } {
  return { [id]: { Alias: id, Source: source, DataTransforms: transforms } };
}

/** The raw RenameColumnOperation; (source, target) follows the DataPrep builder's `rename` spelling. */
export const rename = (source: string, target: string) => ({
  RenameColumnOperation: { ColumnName: source, NewColumnName: target },
});

export const create = (cols: Array<[string, string]>) => ({
  CreateColumnsOperation: {
    Columns: cols.map(([name, expr]) => ({
      ColumnId: name.replace(/\W/g, '-'),
      ColumnName: name,
      Expression: expr,
    })),
  },
});

export const filter = (expr: string) => ({ FilterOperation: { ConditionExpression: expr } });

export const join = (left: string, right: string, on: string, type = 'INNER') => ({
  JoinInstruction: { LeftOperand: left, RightOperand: right, Type: type, OnClause: on },
});

/** A dataset of `levels + 1` logical tables: l0 reads one physical table, and l(k) joins l(k-1) to itself, so l(k) is reachable by 2^k routes. */
export function doublingDataset(levels: number): DatasetBody {
  const tables: { [id: string]: LogicalTableEntry } = logical('l0', { PhysicalTableId: 'p0' });
  for (let k = 1; k <= levels; k++) {
    Object.assign(tables, logical(`l${k}`, join(`l${k - 1}`, `l${k - 1}`, '{id} = {id}')));
  }
  return {
    Name: 'Doubling',
    ImportMode: 'SPICE',
    PhysicalTableMap: physical('p0', [['id', 'INTEGER']]),
    LogicalTableMap: tables,
  };
}

/** Orders (region STRING, amount DECIMAL, ship_id INTEGER) joined to Shipments (ship_id INTEGER or STRING, units INTEGER). */
export function joinedDataset(
  o: { shipIdType?: string; on?: string; rightOperand?: string } = {},
): DatasetBody {
  return {
    Name: 'Joined',
    ImportMode: 'SPICE',
    PhysicalTableMap: {
      ...physical(
        'p-orders',
        [
          ['region', 'STRING'],
          ['amount', 'DECIMAL'],
          ['ship_id', 'INTEGER'],
        ],
        'o-',
      ),
      ...physical(
        'p-ships',
        [
          ['ship_id', o.shipIdType ?? 'INTEGER'],
          ['units', 'INTEGER'],
        ],
        's-',
      ),
    },
    LogicalTableMap: {
      ...logical('l-orders', { PhysicalTableId: 'p-orders' }, [rename('region', 'Region')]),
      ...logical('l-ships', { PhysicalTableId: 'p-ships' }),
      ...logical(
        'l-joined',
        join('l-orders', o.rightOperand ?? 'l-ships', o.on ?? '{ship_id} = {ship_id}'),
      ),
    },
  };
}
