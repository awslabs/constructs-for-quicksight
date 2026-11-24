// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QuickSightApp } from '../../src/constructs/app';
import { columnId, DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { DataPrepVersion, IDataPrep } from '../../src/dataprep';
import { QsType, TableSchema } from '../../src/types';

// The service refuses an InputColumn Id in a body that has no DataPrepConfiguration ("cannot have Id in legacy data
// preparation experience") and needs one in a body that has. So Id is written only for a v3 chain.

const orders: TableSchema = {
  name: 'orders',
  columns: [
    { name: 'order_id', qsType: QsType.INTEGER },
    { name: 'amount', qsType: QsType.DECIMAL },
    { name: 'order date', qsType: QsType.DATETIME },
  ],
  primaryKey: ['order_id'],
};

function fixture() {
  const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
  const source = new DataSource(app, 'Warehouse', {
    resourceId: 'Warehouse',
    name: 'Warehouse',
    typeProp: 'REDSHIFT',
  });
  return { app, source };
}

const v2Chain: IDataPrep = {
  version: DataPrepVersion.V2,
  requiresSpice: false,
  toDataSetProperties: (pt) => ({
    LogicalTableMap: { main: { Alias: 'orders', Source: { PhysicalTableId: pt } } },
  }),
};

const v3Chain: IDataPrep = {
  version: DataPrepVersion.V3,
  requiresSpice: false,
  toDataSetProperties: (pt) => ({
    DataPrepConfiguration: {
      SourceTableMap: { src: { PhysicalTableId: pt } },
      TransformStepMap: {
        import: { ImportTableStep: { Alias: 'orders', Source: { SourceTableId: 'src' } } },
      },
      DestinationTableMap: { out: { Alias: 'orders', Source: { TransformOperationId: 'import' } } },
    },
    SemanticModelConfiguration: {
      TableMap: { out: { Alias: 'orders', DestinationTableId: 'out' } },
    },
  }),
};

type Column = Record<string, unknown>;
type Table = { RelationalTable?: { InputColumns: Column[] }; CustomSql?: { Columns: Column[] } };

function columnsOf(def: { [key: string]: unknown }): Column[] {
  const table = (def.PhysicalTableMap as { main: Table }).main;
  return table.RelationalTable?.InputColumns ?? table.CustomSql?.Columns ?? [];
}

describe('InputColumn Id by data preparation experience', () => {
  it('a v2 dataset body carries no InputColumn Id', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'V2', {
      resourceId: 'V2',
      name: 'V2',
      dataSource: source,
      table: orders,
      dataPrep: v2Chain,
    });
    const def = ds.toDefinition();
    expect(def.DataPrepConfiguration).toBeUndefined();
    expect(columnsOf(def)).toEqual([
      { Name: 'order_id', Type: 'INTEGER' },
      { Name: 'amount', Type: 'DECIMAL' },
      { Name: 'order date', Type: 'DATETIME' },
    ]);
  });

  it('a dataset with no chain (LogicalTableMap only) carries no InputColumn Id', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Plain', {
      resourceId: 'Plain',
      name: 'Plain',
      dataSource: source,
      table: orders,
    });
    for (const c of columnsOf(ds.toDefinition())) {
      expect(c).not.toHaveProperty('Id');
    }
  });

  it('a v2 custom SQL dataset carries no column Id', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Sql', {
      resourceId: 'Sql',
      name: 'Sql',
      dataSource: source,
      table: orders,
      sqlQuery: 'select 1',
      dataPrep: v2Chain,
    });
    const cols = columnsOf(ds.toDefinition());
    expect(cols).toHaveLength(3);
    for (const c of cols) {
      expect(c).not.toHaveProperty('Id');
    }
  });

  it('a v3 dataset body carries the derived InputColumn Id on every column', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'V3', {
      resourceId: 'V3',
      name: 'V3',
      dataSource: source,
      table: orders,
      dataPrep: v3Chain,
    });
    const def = ds.toDefinition();
    expect(def.DataPrepConfiguration).toBeDefined();
    const expected = orders.columns.map((c) => columnId(c.name));
    expect(columnsOf(def).map((c) => c.Id)).toEqual(expected);
  });

  it('inputColumns() keeps the derived id for a v2 dataset, for a bound child', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'V2b', {
      resourceId: 'V2b',
      name: 'V2b',
      dataSource: source,
      table: orders,
      dataPrep: v2Chain,
    });
    expect(ds.inputColumns().map((c) => c.id)).toEqual(orders.columns.map((c) => columnId(c.name)));
  });
});
