// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import { Construct } from 'constructs';
import { QuickSightApp } from '../../src/constructs/app';
import * as dataSetModule from '../../src/constructs/data-set';
import { DataSet, DataSetProps, columnId } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { CliOperation } from '../../src/constructs/resource';
import { Theme } from '../../src/constructs/theme';
import {
  DataPrepChecks,
  DataPrepSimulator,
  DataPrepV2,
  DataPrepVersion,
  IDataPrep,
  JoinType,
  ParentDataSet,
} from '../../src/dataprep';
import { DataPrepStepError, DataSetPropsError } from '../../src/errors';
import type { PhysicalTable } from '../../src/generated';
import { RuleEngine } from '../../src/rules';
import type { IRule, RuleContext } from '../../src/rules';
import { QsType, RuleSeverity, TableSchema } from '../../src/types';

// Canonical column order: primary key first, then the rest by name, ordinal by UTF-16
// code unit ('amount' before 'order date'); the adapters produce it and DataSet keeps it as given.
const orders: TableSchema = {
  name: 'orders',
  columns: [
    { name: 'order_id', qsType: QsType.INTEGER },
    { name: 'amount', qsType: QsType.DECIMAL },
    { name: 'order date', qsType: QsType.DATETIME, description: 'placed at' },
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
const v3Chain = (requiresSpice: boolean): IDataPrep => ({
  version: DataPrepVersion.V3,
  requiresSpice,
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
});
/**
 * The two members of a v3 chain that the construct reads structurally, beside the IDataPrep interface: `parentDataSets` and
 * `sources` (the generated SourceTableMap, a physical source under `physicalTableId`, a parent under `dataSet`). The stubs below
 * are typed against it, so a stub whose shape drifts from what the construct reads stops compiling instead of being cast through
 * `object`. It lives in this file because an exported structural interface with inline
 * member types would not survive the jsii compile.
 */
interface V3ChainMembers {
  readonly parentDataSets?: { [sourceTableId: string]: ParentDataSet };
  readonly sources?: {
    [sourceTableId: string]: { physicalTableId?: string; dataSet?: object };
  };
}

// A v3 chain with parents, in the shape the DataPrep builder's v3 class presents: `parentDataSets` holds the root structs as
// given, `sources` the generated SourceTableMap (a physical source under `physicalTableId`, a parent under `dataSet`; the
// construct reads it to tell a parent-only chain, no physical source, from one with a physical table), and the serialized
// SourceTable carries the parent under the generated member `DataSet` beside `PhysicalTableId`, its `DataSetArn` the placeholder
// `${cfq:dataset:<sourceTableId>}` for a bound parent and the arn as given for an external one, its `InputColumns` what the
// builder settled (an absent list lowered to `[]`). The construct reads `parentDataSets` and `sources` on a v3 chain; a stub with
// the two members is enough here. `physical` false makes a parent-only chain: no `main` source anywhere.
// The stub returns ONE memoized object from every toDataSetProperties() call, as a real builder may: the construct must clone
// before it resolves a placeholder, or a second caller of the chain (and the chain's own next call) would see the leaked arn.
const v3WithParents = (
  parents: { [sourceTableId: string]: ParentDataSet },
  physical = true,
): IDataPrep & V3ChainMembers => {
  let serialized: { [key: string]: unknown } | undefined;
  const parentSources = Object.fromEntries(
    Object.entries(parents).map(([id, p]) => [
      id,
      {
        dataSet: {
          dataSetArn: p.dataSet ? '${cfq:dataset:' + id + '}' : p.dataSetArn,
          inputColumns: p.inputColumns ?? [],
        },
      },
    ]),
  );
  return {
    version: DataPrepVersion.V3,
    requiresSpice: false,
    parentDataSets: parents,
    sources: { ...(physical ? { main: { physicalTableId: 'main' } } : {}), ...parentSources },
    toDataSetProperties: (pt) =>
      (serialized ??= {
        DataPrepConfiguration: {
          SourceTableMap: {
            ...(physical ? { main: { PhysicalTableId: pt } } : {}),
            ...Object.fromEntries(
              Object.entries(parents).map(([id, p]) => [
                id,
                {
                  DataSet: {
                    DataSetArn: p.dataSet ? '${cfq:dataset:' + id + '}' : p.dataSetArn,
                    InputColumns: p.inputColumns ?? [],
                  },
                },
              ]),
            ),
          },
          TransformStepMap: {
            import: {
              ImportTableStep: {
                Alias: 'orders',
                Source: { SourceTableId: physical ? 'main' : Object.keys(parents)[0] },
              },
            },
          },
          DestinationTableMap: {
            out: { Alias: 'orders', Source: { TransformOperationId: 'import' } },
          },
        },
        SemanticModelConfiguration: {
          TableMap: { out: { Alias: 'orders', DestinationTableId: 'out' } },
        },
      }),
  };
};

const hash8 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);

describe('columnId', () => {
  it('keeps a name of [0-9a-zA-Z-] whole, up to 64 characters', () => {
    expect(columnId('amount')).toBe('amount');
    expect(columnId('order-date')).toBe('order-date');
    expect(columnId('a'.repeat(64))).toBe('a'.repeat(64));
  });
  it('writes a replaced name, then a dash and 8 hex of the sha256 of the ORIGINAL name, so the replacement alone never decides the id', () => {
    // sha256('order date') and sha256('order_id') start ad8704d6 and ca13a6b2 (sha256sum over the bare names).
    expect(columnId('order date')).toBe('order-date-ad8704d6');
    expect(columnId('order_id')).toBe('order-id-ca13a6b2');
    expect(columnId('order_id')).toBe(`order-id-${hash8('order_id')}`);
  });
  it('gives names that differ only in the characters replaced different ids', () => {
    const ids = [columnId('order_id'), columnId('order-id'), columnId('order id')];
    expect(new Set(ids).size).toBe(3);
    expect(columnId('order-id')).toBe('order-id');
  });
  it('gives two non-ASCII names of one length different ids', () => {
    expect(columnId('売上')).not.toBe(columnId('原価'));
    expect(columnId('📦_count')).not.toBe(columnId('🚚_count'));
    // The replaced part is ASCII, and the id fits the API's 64 characters.
    expect(columnId('売上')).toMatch(/^--(-[0-9a-f]{8})$/);
  });
  it('shortens a name over 64 characters to 55 characters, a dash and an 8-hex hash', () => {
    const id = columnId('x'.repeat(70));
    expect(id).toHaveLength(64);
    expect(id).toMatch(/^x{55}-[0-9a-f]{8}$/);
  });
  it('treats 64 and 65 characters as the boundary: the 64-character name is whole, the 65-character one is shortened to 64', () => {
    const at64 = 'b'.repeat(64);
    const at65 = 'b'.repeat(65);
    expect(columnId(at64)).toBe(at64);
    expect(columnId(at65)).toBe(`${'b'.repeat(55)}-${hash8(at65)}`);
    expect(columnId(at65)).toHaveLength(64);
    expect(columnId(at64)).not.toBe(columnId(at65));
  });
  it('hashes the original of a long name, so two long names that differ only in punctuation stay distinct', () => {
    const underscore = `long_${'x'.repeat(70)}`;
    const hyphen = `long-${'x'.repeat(70)}`;
    expect(columnId(underscore)).not.toBe(columnId(hyphen));
    expect(columnId(underscore)).toBe(`long-${'x'.repeat(50)}-${hash8(underscore)}`);
    expect(columnId(hyphen)).toBe(`long-${'x'.repeat(50)}-${hash8(hyphen)}`);
  });
  it('always fits the API: 1 to 64 characters of [0-9a-zA-Z-]', () => {
    for (const name of ['a', '_', '売上', 'order id', 'x'.repeat(200), 'é'.repeat(80)]) {
      expect(columnId(name)).toMatch(/^[0-9a-zA-Z-]{1,64}$/);
    }
  });
});

describe('DataSet', () => {
  it('builds a RelationalTable from a TableSchema by default and keeps the canonical column order', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: orders,
      schemaName: 'public',
    });
    const def = ds.toDefinition();
    expect(def.PhysicalTableMap).toEqual({
      main: {
        RelationalTable: {
          DataSourceArn: source.arn,
          Name: 'orders',
          Schema: 'public',
          InputColumns: [
            { Name: 'order_id', Type: 'INTEGER' },
            { Name: 'amount', Type: 'DECIMAL' },
            { Name: 'order date', Type: 'DATETIME' },
          ],
        },
      },
    });
    expect(def.ImportMode).toBe('SPICE');
    expect(def.LogicalTableMap).toEqual({
      main: { Alias: 'Orders', Source: { PhysicalTableId: 'main' } },
    });
    expect(def.DataSetUsageConfiguration).toEqual({
      DisableUseAsDirectQuerySource: true,
      DisableUseAsImportedSource: false,
    });
    expect(ds.dependencies()).toEqual([source]);
    expect(ds.outputColumns()).toEqual(orders.columns);
  });
  it('builds CustomSql when sqlQuery is given', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: orders,
      sqlQuery: 'select order_id, "order date", amount from public.orders',
    });
    const pt = (
      ds.toDefinition().PhysicalTableMap as {
        [key: string]: { [key: string]: { [key: string]: unknown } };
      }
    ).main.CustomSql;
    expect(pt.SqlQuery).toBe('select order_id, "order date", amount from public.orders');
    expect(pt.Name).toBe('Orders');
    expect((pt.Columns as unknown[]).length).toBe(3);
  });
  it('inverts the usage flags and drops IngestionWaitPolicy for DIRECT_QUERY', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Live', {
      resourceId: 'Live',
      name: 'Live',
      dataSource: source,
      table: orders,
      importMode: 'DIRECT_QUERY',
    });
    expect(ds.toDefinition().DataSetUsageConfiguration).toEqual({
      DisableUseAsDirectQuerySource: false,
      DisableUseAsImportedSource: true,
    });
    expect(ds.toCloudFormation().properties).not.toHaveProperty('IngestionWaitPolicy');
    const spice = new DataSet(app, 'Spice', {
      resourceId: 'Spice',
      name: 'Spice',
      dataSource: source,
      table: orders,
    });
    expect(spice.toCloudFormation().properties.IngestionWaitPolicy).toEqual({
      WaitForSpiceIngestion: false,
    });
    expect(spice.toCliInput(CliOperation.CREATE)).not.toHaveProperty('IngestionWaitPolicy');
  });
  it('create input has Tags; update input has neither Tags nor Permissions and still names the dataset', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: orders,
      tags: { team: 'bi' },
    });
    const create = ds.toCliInput(CliOperation.CREATE);
    expect(create).toMatchSnapshot();
    // Beside the snapshot, so a create input that lost its Tags, or gained the CloudFormation-only wait policy, fails by name.
    expect(create.Tags).toEqual([{ Key: 'team', Value: 'bi' }]);
    expect(create).not.toHaveProperty('IngestionWaitPolicy');
    const update = ds.toCliInput(CliOperation.UPDATE);
    expect(update).not.toHaveProperty('Tags');
    expect(update).not.toHaveProperty('Permissions');
    expect(update.DataSetId).toBe('Orders');
  });
  it('puts FolderArns in the create input only', () => {
    const { app, source } = fixture();
    const folder = 'arn:aws:quicksight:us-east-1:123456789012:folder/f1';
    const ds = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: orders,
      folderArns: [folder],
    });
    expect(ds.toCliInput(CliOperation.CREATE).FolderArns).toEqual([folder]);
    expect(ds.toCliInput(CliOperation.UPDATE)).not.toHaveProperty('FolderArns');
    expect(ds.toCloudFormation().properties.FolderArns).toEqual([folder]);
  });
  it('consumes a v2 chain as LogicalTableMap and passes the physical table column names, in canonical order, as mainColumns', () => {
    const { app, source } = fixture();
    const calls: Array<[string, string[]]> = [];
    const recording: IDataPrep = {
      ...v2Chain,
      toDataSetProperties: (pt, mainColumns) => {
        calls.push([pt, mainColumns]);
        return v2Chain.toDataSetProperties(pt, mainColumns);
      },
    };
    const ds = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: orders,
      dataPrep: recording,
    });
    // `main` is the key toLogicalTableMap gives the physical table's own logical table too.
    expect(ds.toDefinition().LogicalTableMap).toEqual({
      main: { Alias: 'orders', Source: { PhysicalTableId: 'main' } },
    });
    expect(calls).toEqual([['main', ['order_id', 'amount', 'order date']]]);
  });
  it('routes outputColumns through the DataPrepSimulator when a chain is set, naming its own table as the v3 input source; a v2 chain has no SourceTableMap, so no sources member is passed', () => {
    const { app, source } = fixture();
    const simulated = [{ name: 'total', qsType: QsType.DECIMAL }];
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: simulated, findings: [] });
    try {
      const ds = new DataSet(app, 'Prepped', {
        resourceId: 'Prepped',
        name: 'Prepped',
        dataSource: source,
        table: orders,
        dataPrep: v2Chain,
      });
      expect(ds.outputColumns()).toEqual(simulated);
      expect(run).toHaveBeenCalledWith(orders, v2Chain, { inputSource: 'main' });
      // Absent, not an empty map: toHaveBeenCalledWith reads an undefined member as equal, so the options object is read directly.
      expect(run.mock.calls[0][2]).not.toHaveProperty('sources');
      expect(ds.schemaForRules()).toEqual(simulated);
    } finally {
      run.mockRestore();
    }
  });
  it('gives a v2 chain its own table as options.sources only for a join with no columns that names its own physical table; any other empty right side gets no schema and is refused at its join', () => {
    const { app, source } = fixture();
    const chainJoining = (physicalTableId: string) =>
      new DataPrepV2(
        [],
        [
          {
            right: { physicalTableId, table: { name: physicalTableId, columns: [] } },
            joinType: JoinType.LEFT,
            on: [{ left: 'order_id', right: 'zzz' }],
          },
        ],
      );
    const build = (id: string, dataPrep: DataPrepV2) =>
      new DataSet(app, id, {
        resourceId: id,
        name: id,
        dataSource: source,
        table: orders,
        dataPrep,
      });
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: orders.columns, findings: [] });
    try {
      // The join names this construct's own physical table (`main`): its table goes under that id.
      build('Own', chainJoining('main')).outputColumns();
      expect(run.mock.calls[0][2]).toEqual({ sources: { main: orders }, inputSource: 'main' });
      // A join onto any other table gets no sources member: the construct has no schema for it.
      build('Elsewhere', chainJoining('lookup')).outputColumns();
      expect(run.mock.calls[1][2]).toEqual({ inputSource: 'main' });
      expect(run.mock.calls[1][2]).not.toHaveProperty('sources');
    } finally {
      run.mockRestore();
    }
    // Unmocked, that second chain is refused by the simulator at its join, naming the right side, and the construct carries it.
    const refused = build('Refused', chainJoining('lookup'));
    expect(refused.dataPrepRefusal).toMatchObject({
      stepIndex: 0,
      stepId: 'join-0',
      kind: 'join',
      ruleId: 'CFQ-DATAPREP-014',
    });
    expect(refused.dataPrepRefusal!.message).toContain("'lookup'");
    // A DataSet cannot fill options.sources, so the whole explanation after the table id is the fix it can apply, pinned whole.
    expect(
      refused.dataPrepRefusal!.message.endsWith(
        'of this join: its table carries no columns; rebuild the chain with DataPrepV2.fromSteps (or DataPrepV2.builder()) and a right table that carries its columns',
      ),
    ).toBe(true);
    expect(refused.dataPrepRefusal!.message).not.toContain('options.sources');
    expect(() => refused.outputColumns()).toThrow(DataPrepStepError);
  });
  it("refuses a v2 self-join onto a physical table whose own schema has no columns, saying this DataSet's table carries none", () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'EmptySelf', {
      resourceId: 'EmptySelf',
      name: 'EmptySelf',
      dataSource: source,
      table: { name: 'main', columns: [] },
      dataPrep: new DataPrepV2(
        [],
        [
          {
            right: { physicalTableId: 'main', table: { name: 'main', columns: [] } },
            joinType: JoinType.LEFT,
            on: [{ left: 'a', right: 'b' }],
          },
        ],
      ),
    });
    expect(ds.dataPrepRefusal).toMatchObject({ stepId: 'join-0', ruleId: 'CFQ-DATAPREP-014' });
    expect(ds.dataPrepRefusal!.message).toContain("'main'");
    // The opening clause says columns, not a schema: the DataSet does pass its own table, which has none.
    expect(ds.dataPrepRefusal!.message).toContain("no columns are known for the right side 'main'");
    expect(ds.dataPrepRefusal!.message).not.toContain('no schema is known');
    expect(ds.dataPrepRefusal!.message).toContain("this DataSet's `table` carries no columns");
    // The fix for an empty table is not to rebuild the chain, and a DataSet user has no options.sources to fill.
    expect(ds.dataPrepRefusal!.message).not.toContain('DataPrepV2.builder()');
    expect(ds.dataPrepRefusal!.message).not.toContain('options.sources');
  });
  it('does not export the raw column list: the one list the guard and the reader share is file-private', () => {
    expect(Object.keys(dataSetModule)).not.toContain('RAW_COLUMN_LISTS');
  });
  // The one list: each member it names is guarded at construction and read by schemaForRules(), so a member added to the list is
  // both. A member that is not in the list (the generated saaSTable) is neither guarded nor read: its columns read as unknown.
  const listedMembers = [
    { member: 'relationalTable', field: 'inputColumns', other: { name: 'orders' } },
    { member: 'customSql', field: 'columns', other: { name: 'q', sqlQuery: 'select 1' } },
    { member: 's3Source', field: 'inputColumns', other: { uploadSettings: { format: 'CSV' } } },
  ];
  it.each(listedMembers)('$member: its $field is read', ({ member, field, other }) => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Read', {
      resourceId: 'Read',
      name: 'Read',
      dataSource: source,
      physicalTable: {
        [member]: {
          dataSourceArn: source.arn,
          ...other,
          [field]: [{ id: 'n', name: 'n', typeProp: 'INTEGER' }],
        },
      } as never,
    });
    expect(ds.schemaForRules()).toEqual([{ name: 'n', qsType: QsType.INTEGER }]);
  });
  it.each(listedMembers)('$member: a missing $field is refused', ({ member, field, other }) => {
    const { app, source } = fixture();
    const build = (): DataSet =>
      new DataSet(app, 'Guard', {
        resourceId: 'Guard',
        name: 'Guard',
        dataSource: source,
        physicalTable: { [member]: { dataSourceArn: source.arn, ...other } } as never,
      });
    expect(build).toThrow(DataSetPropsError);
    // The refusal is this guard's, naming the member and the field, not some other reason the props were refused.
    expect(build).toThrow(`physicalTable.${member} requires ${field}`);
  });
  it('a physicalTable member outside the list with no column list constructs without throwing: the guard does not cover it', () => {
    const { app, source } = fixture();
    let ds: DataSet | undefined;
    expect(() => {
      ds = new DataSet(app, 'OutsideBare', {
        resourceId: 'OutsideBare',
        name: 'OutsideBare',
        dataSource: source,
        physicalTable: {
          saaSTable: { dataSourceArn: source.arn, tablePath: [{ name: 'orders' }] },
        } as never,
      });
    }).not.toThrow();
    expect(ds!.schemaForRules()).toBeUndefined();
  });
  it('a physicalTable member outside the list is neither guarded nor read: its columns read as unknown', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Outside', {
      resourceId: 'Outside',
      name: 'Outside',
      dataSource: source,
      physicalTable: {
        saaSTable: {
          dataSourceArn: source.arn,
          tablePath: [{ name: 'orders' }],
          inputColumns: [{ name: 'n', typeProp: 'INTEGER' }] as never[],
        },
      },
    });
    expect(ds.schemaForRules()).toBeUndefined();
  });
  it('keys SimulatorOptions.sources by the SOURCE TABLE ID whose physicalTableId equals its own, never by the physical table id, and passes no sources member when no entry matches', () => {
    const { app, source } = fixture();
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: orders.columns, findings: [] });
    try {
      // A v3 chain whose source table id (`orders`) differs from the physical table id (`main`), in the shape the v3 chain class
      // presents its `sources`: the schema goes under `orders`, where the simulator looks it up; a `main` key would read as a
      // source with no schema.
      const keyed: IDataPrep & V3ChainMembers = {
        ...v3Chain(false),
        sources: { orders: { physicalTableId: 'main' }, other: { physicalTableId: 'elsewhere' } },
      };
      const ds = new DataSet(app, 'Keyed', {
        resourceId: 'Keyed',
        name: 'Keyed',
        dataSource: source,
        table: orders,
        dataPrep: keyed,
      });
      expect(ds.outputColumns()).toEqual(orders.columns);
      expect(run).toHaveBeenCalledWith(orders, keyed, { sources: { orders }, inputSource: 'main' });
      expect(run.mock.calls[0][2]).not.toHaveProperty('sources.main');
      // No entry's physicalTableId equals `main`: no sources member at all (the simulator then refuses under its own rules),
      // inputSource as before.
      const unmatched: IDataPrep & V3ChainMembers = {
        ...v3Chain(false),
        sources: { other: { physicalTableId: 'elsewhere' } },
      };
      const none = new DataSet(app, 'Unmatched', {
        resourceId: 'Unmatched',
        name: 'Unmatched',
        dataSource: source,
        table: orders,
        dataPrep: unmatched,
      });
      none.outputColumns();
      expect(run).toHaveBeenLastCalledWith(orders, unmatched, { inputSource: 'main' });
      expect(run.mock.calls[1][2]).not.toHaveProperty('sources');
    } finally {
      run.mockRestore();
    }
  });
  it('inputColumns() and outputColumns() are defined for the props.physicalTable shape: a relationalTable answers with its inputColumns as written', () => {
    const { app, source } = fixture();
    const written = [
      { id: 'amount', name: 'amount', typeProp: 'DECIMAL' },
      { id: 'placed', name: 'placed at', typeProp: 'DATETIME' },
    ] as never[];
    const raw = new DataSet(app, 'RawTable', {
      resourceId: 'RawTable',
      name: 'RawTable',
      dataSource: source,
      physicalTable: {
        relationalTable: { dataSourceArn: source.arn, name: 'orders', inputColumns: written },
      },
    });
    // As the user wrote them, never re-derived; outputColumns() maps each InputColumn Type to its QsType (the same strings), so a
    // child chain bound to this DataSet derives columns at the builder call instead of failing later with no word about the parent.
    expect(raw.inputColumns()).toEqual(written);
    expect(raw.outputColumns()).toEqual([
      { name: 'amount', qsType: QsType.DECIMAL },
      { name: 'placed at', qsType: QsType.DATETIME },
    ]);
    // The public, jsii-visible member: a readable list is the schema the rules see.
    expect(raw.schemaForRules()).toEqual(raw.outputColumns());
    // An empty list exposes no columns; the builder refuses the binding at its parentDataSet() call, this construct refuses
    // nothing here. An empty list is still a list the user wrote, so it is readable: schemaForRules() is [] here, not undefined.
    const empty = new DataSet(app, 'RawEmpty', {
      resourceId: 'RawEmpty',
      name: 'RawEmpty',
      dataSource: source,
      physicalTable: {
        relationalTable: { dataSourceArn: source.arn, name: 'orders', inputColumns: [] },
      },
    });
    expect(empty.inputColumns()).toEqual([]);
    expect(empty.outputColumns()).toEqual([]);
    expect(empty.schemaForRules()).toEqual([]);
  });
  it('inputColumns() and outputColumns() are defined for the props.physicalTable shape: a customSql answers with its columns as written', () => {
    const { app, source } = fixture();
    const written = [{ id: 'n', name: 'n', typeProp: 'INTEGER' }] as never[];
    const raw = new DataSet(app, 'RawSql', {
      resourceId: 'RawSql',
      name: 'RawSql',
      dataSource: source,
      physicalTable: {
        customSql: {
          dataSourceArn: source.arn,
          name: 'q',
          sqlQuery: 'select 1 as n',
          columns: written,
        },
      },
    });
    expect(raw.inputColumns()).toEqual(written);
    expect(raw.outputColumns()).toEqual([{ name: 'n', qsType: QsType.INTEGER }]);
    expect(raw.toDefinition().PhysicalTableMap.main.CustomSql.Columns).toEqual([
      { Id: 'n', Name: 'n', Type: 'INTEGER' },
    ]);
  });
  it('inputColumns() and outputColumns() are defined for the props.physicalTable shape: an s3Source answers with its inputColumns as written, the third member of the generated PhysicalTable struct this class reads', () => {
    const { app, source } = fixture();
    const written = [
      { id: 'line', name: 'line', typeProp: 'STRING' },
      { id: 'n', name: 'n', typeProp: 'INTEGER' },
    ] as never[];
    // An S3 data source's physical table: only the column list matters here.
    const raw = new DataSet(app, 'RawS3', {
      resourceId: 'RawS3',
      name: 'RawS3',
      dataSource: source,
      physicalTable: {
        s3Source: {
          dataSourceArn: source.arn,
          uploadSettings: { format: 'CSV' },
          inputColumns: written,
        },
      } as never,
    });
    expect(raw.inputColumns()).toEqual(written);
    // A DataSet built from a raw S3 source must answer with its columns, or a child bound to it is refused as `exposes no columns`.
    expect(raw.outputColumns()).toEqual([
      { name: 'line', qsType: QsType.STRING },
      { name: 'n', qsType: QsType.INTEGER },
    ]);
    expect(raw.schemaForRules()).toEqual(raw.outputColumns());
    expect(raw.toDefinition().PhysicalTableMap.main.S3Source.InputColumns).toEqual([
      { Id: 'line', Name: 'line', Type: 'STRING' },
      { Id: 'n', Name: 'n', Type: 'INTEGER' },
    ]);
  });
  it('refuses a raw customSql with no columns at construction with DataSetPropsError naming the member and the fix (the registry schema requires Columns), and accepts columns: [] as a list the user wrote', () => {
    const { app, source } = fixture();
    let caught: unknown;
    try {
      new DataSet(app, 'J', {
        resourceId: 'J',
        name: 'J',
        dataSource: source,
        // The generated type makes `columns` required, so the member can only be left out through a cast.
        physicalTable: {
          customSql: { dataSourceArn: source.arn, name: 'q', sqlQuery: 'select 1' },
        } as never,
      });
    } catch (e) {
      caught = e;
    }
    expect(DataSetPropsError.isDataSetPropsError(caught)).toBe(true);
    expect(caught as DataSetPropsError).toMatchObject({
      name: 'DataSetPropsError',
      message:
        "J: physicalTable.customSql requires columns: list the InputColumns of the query's result set ([] when it has none)",
      constructPath: 'J',
    });
    // The refusal took its node out of the tree.
    expect(app.resources()).toEqual([source]);
    // An empty list is a list (the schema's minItems is 0): accepted, rendered as given, and read as "known, no columns".
    const empty = new DataSet(app, 'EmptySql', {
      resourceId: 'EmptySql',
      name: 'EmptySql',
      dataSource: source,
      physicalTable: {
        customSql: { dataSourceArn: source.arn, name: 'q', sqlQuery: 'select 1', columns: [] },
      },
    });
    expect(empty.inputColumns()).toEqual([]);
    expect(empty.schemaForRules()).toEqual([]);
    expect(empty.toDefinition().PhysicalTableMap.main.CustomSql.Columns).toEqual([]);
  });
  // The refusal reads all three members of the generated PhysicalTable that this class takes columns from, and all three ways the
  // list can fail to be an array: left out, null (which a `??` chain reads as absent) and a string (whose `.map` throws).
  type RawMember = [member: string, field: string, what: string];
  const rawMembers: RawMember[] = [
    ['relationalTable', 'inputColumns', 'the table'],
    ['customSql', 'columns', "the query's result set"],
    ['s3Source', 'inputColumns', 'the file'],
  ];
  const badLists: Array<[label: string, value: unknown]> = [
    ['left out', undefined],
    ['null', null],
    ['a string', 'x'],
  ];
  const refusalRows = rawMembers.flatMap(([member, field, what]) =>
    badLists.map(([label, value]) => [member, label, field, what, value] as const),
  );
  it.each(refusalRows)(
    'refuses physicalTable.%s when its list is %s, with DataSetPropsError naming the member and the fix, and leaves no node',
    (member, _label, field, what, value) => {
      const { app, source } = fixture();
      const before = app.resources();
      const table = { dataSourceArn: source.arn, name: 'q', sqlQuery: 'select 1' };
      let caught: unknown;
      try {
        new DataSet(app, 'Bad', {
          resourceId: 'Bad',
          name: 'Bad',
          dataSource: source,
          // The generated types make the list required, so each of these reaches the constructor only through a cast.
          physicalTable: {
            [member]: value === undefined ? table : { ...table, [field]: value },
          } as never,
        });
      } catch (e) {
        caught = e;
      }
      expect(DataSetPropsError.isDataSetPropsError(caught)).toBe(true);
      expect((caught as DataSetPropsError).message).toBe(
        `Bad: physicalTable.${member} requires ${field}: list the InputColumns of ${what} ([] when it has none)`,
      );
      expect(app.resources()).toEqual(before);
    },
  );
  it('schemaForRules() is undefined, never [], for a raw physicalTable shape whose columns cannot be read (a saaSTable, the member this class does not read: a tracked limit), while inputColumns() and outputColumns() stay defined and empty', () => {
    const { app, source } = fixture();
    // TRACKED LIMIT: this row pins that a raw saaSTable reads as "columns unknown". A saaSTable carries an InputColumns list the
    // schema requires, but this class reads only relationalTable, customSql and s3Source. Teaching rawColumnList() to read
    // saaSTable removes the limit and changes the expectations below on purpose; the rows that judge what the construct and
    // the manifest do with an UNKNOWN schema use the schemaForRules() seam instead and do not move with it.
    const noList = new DataSet(app, 'NoList', {
      resourceId: 'NoList',
      name: 'NoList',
      dataSource: source,
      physicalTable: {
        saaSTable: {
          dataSourceArn: source.arn,
          tablePath: [{ name: 'orders' }],
          inputColumns: [{ name: 'n', typeProp: 'INTEGER' }] as never[],
        },
      },
    });
    expect(noList.inputColumns()).toEqual([]);
    expect(noList.outputColumns()).toEqual([]);
    // Unknown, not "a dataset with no columns": the column rules emit nothing for an identifier bound to it.
    expect(noList.schemaForRules()).toBeUndefined();
  });
  it('the bound-parent schema map leaves out a parent whose schemaForRules() is undefined (the seam, not the saaSTable gap), and the parent is still a known identifier', () => {
    const { app, source } = fixture();
    // The context build keys through schemaForRules() and leaves out an undefined value (a jsii map value cannot be undefined): a
    // child chain bound to such a parent gets no key for it, where a readable parent's columns are written under its source table
    // id. The unknown schema is given through the one read the build makes, on an ordinary dataset, so this row does not move when
    // rawColumnList() learns to read another member.
    const dark = new DataSet(app, 'Dark', {
      resourceId: 'Dark',
      name: 'Dark',
      dataSource: source,
      table: orders,
    });
    const readable = new DataSet(app, 'Readable', {
      resourceId: 'Readable',
      name: 'Readable',
      dataSource: source,
      table: orders,
    });
    const unknown = jest.spyOn(dark, 'schemaForRules').mockReturnValue(undefined);
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: orders.columns, findings: [] });
    try {
      const child = new DataSet(app, 'Child', {
        resourceId: 'Child',
        name: 'Child',
        dataSource: source,
        table: orders,
        dataPrep: v3WithParents({ known: { dataSet: readable }, dark: { dataSet: dark } }),
      });
      expect(
        (child as unknown as { _datasetSchemasForRules(): unknown })._datasetSchemasForRules(),
      ).toEqual({ known: orders.columns });
      expect(unknown).toHaveBeenCalled();
      expect(child.boundParents().map((d) => d.identifier)).toEqual(['known', 'dark']);
      // The unreadable parent is still a known identifier: CFQ-DATASET-004 does not flag its placeholder.
      expect(
        (child as unknown as { _knownDatasetIdentifiers(): unknown })._knownDatasetIdentifiers(),
      ).toEqual(['known', 'dark']);
    } finally {
      run.mockRestore();
      unknown.mockRestore();
    }
  });
  it('a refused chain has no schema: outputColumns throws DataPrepStepError whose causeMessage carries no rule id, validate returns the simulator findings as given with the refusal as the last ERROR of its rule id at dataprep/<step id>, and dataPrepRefusal is the memoized refusal whichever member ran first', () => {
    const { app, source } = fixture();
    const refusedAt = {
      stepIndex: 1,
      stepId: 'filter-1',
      kind: 'filterOperation',
      ruleId: 'CFQ-DATAPREP-001',
      message: "unknown column 'nope'",
    };
    // The simulator returns the refusal twice: as `refusedAt` (index, step id and kind) and as the last finding of its list, an
    // ERROR at dataprep/<refusedAt.stepId>; the findings it collected before it stopped (a WARNING here) precede it. validate()
    // returns the list as given: nothing dropped, nothing rewritten, nothing appended, no lookup through it.
    const warning = {
      ruleId: 'CFQ-DATAPREP-004',
      severity: RuleSeverity.WARNING,
      path: 'dataprep/rename-0',
      message: 'rename to the same name',
    };
    const refusalFinding = {
      ruleId: 'CFQ-DATAPREP-001',
      severity: RuleSeverity.ERROR,
      path: 'dataprep/filter-1',
      message: "unknown column 'nope'",
    };
    const run = jest.spyOn(DataPrepSimulator.prototype, 'run').mockReturnValue({
      schema: [],
      findings: [warning, refusalFinding],
      refusedAt,
    });
    try {
      const ds = new DataSet(app, 'Refused', {
        resourceId: 'Refused',
        name: 'Refused',
        dataSource: source,
        table: orders,
        dataPrep: v2Chain,
      });
      expect(() => ds.outputColumns()).toThrow(DataPrepStepError);
      let caught: unknown;
      try {
        ds.outputColumns();
      } catch (e) {
        caught = e;
      }
      expect(DataPrepStepError.isDataPrepStepError(caught)).toBe(true);
      // The construct passes refusedAt's members as given to the error's constructor (stepIndex, kind, stepId, ruleId,
      // causeMessage): causeMessage is the step's message without the leading rule id, so the id is carried once. The rendered
      // message is the class's one template; a refusal with no kind would render without the parenthesis, which is the class's
      // rendering, not the construct's.
      expect(caught as DataPrepStepError).toMatchObject({
        name: 'DataPrepStepError',
        stepIndex: 1,
        kind: 'filterOperation',
        stepId: 'filter-1',
        ruleId: 'CFQ-DATAPREP-001',
        causeMessage: "unknown column 'nope'",
      });
      expect((caught as Error).message).toBe(
        "step 1 (filterOperation): CFQ-DATAPREP-001 at dataprep/filter-1: unknown column 'nope'",
      );
      // The one simulation is memoized: the getter reads its refusedAt whether or not validate() has run.
      expect(ds.dataPrepRefusal).toEqual(refusedAt);
      // As given: the warning survives, and the refusal is the last finding, an ERROR whose ruleId is refusedAt.ruleId at
      // dataprep/<step id> with refusedAt.message and nothing after it (the simulator result's guarantee), so synth() throws
      // ValidationError naming the rule id; the rule engine is not run for a refused chain. The construct relies on the guarantee
      // and searches nothing, so this reads the last element, not a reverse search.
      const findings = ds.validate();
      expect(findings).toEqual([warning, refusalFinding]);
      expect(findings[findings.length - 1]).toEqual({
        ruleId: 'CFQ-DATAPREP-001',
        severity: RuleSeverity.ERROR,
        path: `dataprep/${refusedAt.stepId}`,
        message: refusedAt.message,
      });
      expect(ds.dataPrepRefusal).toEqual(refusedAt);
      // Three members read the result; the simulator ran once.
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      run.mockRestore();
    }
  });
  it('reading dataPrepRefusal before any other member simulates once and memoizes: an accepted chain reads undefined, and outputColumns() and validate() then reuse the result', () => {
    const { app, source } = fixture();
    const simulated = [{ name: 'amount', qsType: QsType.DECIMAL }];
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: simulated, findings: [] });
    try {
      const ds = new DataSet(app, 'First', {
        resourceId: 'First',
        name: 'First',
        dataSource: source,
        table: orders,
        dataPrep: v2Chain,
      });
      expect(run).not.toHaveBeenCalled();
      // The getter is the first member to run: it simulates, so it never answers "accepted" for a chain not yet judged.
      expect(ds.dataPrepRefusal).toBeUndefined();
      expect(run).toHaveBeenCalledTimes(1);
      expect(ds.outputColumns()).toEqual(simulated);
      ds.validate();
      expect(ds.dataPrepRefusal).toBeUndefined();
      expect(run).toHaveBeenCalledTimes(1);
      // Without a chain there is nothing to simulate: the getter is undefined and the simulator is not run.
      const plain = new DataSet(app, 'Plain', {
        resourceId: 'Plain',
        name: 'Plain',
        dataSource: source,
        table: orders,
      });
      expect(plain.dataPrepRefusal).toBeUndefined();
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      run.mockRestore();
    }
  });
  it('consumes a v3 chain and surfaces, through DataPrepChecks.dataSetFieldsForV3 over the serialized create body, one CFQ-DATAPREP-023 finding per member the new experience rejects', () => {
    const { app, source } = fixture();
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: orders.columns, findings: [] });
    try {
      const ds = new DataSet(app, 'Orders', {
        resourceId: 'Orders',
        name: 'Orders',
        dataSource: source,
        table: orders,
        dataPrep: v3Chain(false),
      });
      const def = ds.toDefinition();
      expect(def).toHaveProperty('DataPrepConfiguration');
      expect(def).toHaveProperty('SemanticModelConfiguration');
      expect(def).not.toHaveProperty('LogicalTableMap');
      // The v2 usage default is not written for v3; a given member is, so the check can see it.
      expect(def).not.toHaveProperty('DataSetUsageConfiguration');
      expect(ds.validate()).toEqual([]);
      // Each prop and the request member it serializes to; the member must be in the check's list, the one source (this
      // construct keeps none).
      for (const [key, value, member] of [
        [
          'datasetParameters',
          [{ stringDatasetParameter: { id: 'p', name: 'p', valueType: 'SINGLE_VALUED' } }],
          'DatasetParameters',
        ],
        [
          'columnGroups',
          [{ geoSpatialColumnGroup: { name: 'g', columns: ['order_id'] } }],
          'ColumnGroups',
        ],
      ] as const) {
        expect(DataPrepChecks.V3_INCOMPATIBLE_DATASET_FIELDS).toContain(member);
        // Construction accepts it; the serialized create body carries the member; validate() returns the check's finding by id,
        // its path naming the request member, so synth() throws ValidationError naming CFQ-DATAPREP-023 (never a plain Error).
        const bad = new DataSet(app, `Bad-${key}`, {
          resourceId: `Bad-${key}`,
          name: 'x',
          dataSource: source,
          table: orders,
          dataPrep: v3Chain(false),
          [key]: value,
        } as never);
        expect(bad.toCliInput(CliOperation.CREATE)).toHaveProperty(member);
        const findings = bad.validate();
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({
          ruleId: 'CFQ-DATAPREP-023',
          severity: RuleSeverity.ERROR,
        });
        expect(findings[0].path).toContain(member);
      }
      // MEAS-4: the service accepted these two beside a DataPrepConfiguration, so they are written and not flagged.
      for (const [key, value, member] of [
        ['fieldFolders', { f: { columns: ['amount'] } }, 'FieldFolders'],
        [
          'usageConfiguration',
          { disableUseAsDirectQuerySource: true },
          'DataSetUsageConfiguration',
        ],
      ] as const) {
        const ok = new DataSet(app, `Ok-${key}`, {
          resourceId: `Ok-${key}`,
          name: 'x',
          dataSource: source,
          table: orders,
          dataPrep: v3Chain(false),
          [key]: value,
        } as never);
        expect(ok.toCliInput(CliOperation.CREATE)).toHaveProperty(member);
        expect(ok.validate()).toEqual([]);
      }
    } finally {
      run.mockRestore();
    }
  });
  it('refuses a SPICE-only v3 chain on a DIRECT_QUERY dataset', () => {
    const { app, source } = fixture();
    expect(
      () =>
        new DataSet(app, 'Live', {
          resourceId: 'Live',
          name: 'Live',
          dataSource: source,
          table: orders,
          importMode: 'DIRECT_QUERY',
          dataPrep: v3Chain(true),
        }),
    ).toThrow(
      'Live: the DataPrep chain holds a step the service runs for SPICE datasets only; importMode is DIRECT_QUERY',
    );
    expect(app.resources()).toEqual([source]);
  });
  it('refuses a bad import mode, a missing or doubled data source, and a missing or doubled table, and leaves no node behind', () => {
    const { app, source } = fixture();
    const sql = {
      customSql: { dataSourceArn: source.arn, name: 'q', sqlQuery: 'select 1' },
    } as never;
    expect(
      () =>
        new DataSet(app, 'A', {
          resourceId: 'A',
          name: 'A',
          dataSource: source,
          table: orders,
          importMode: 'spice',
        }),
    ).toThrow('A: importMode must be SPICE or DIRECT_QUERY, got "spice"');
    expect(() => new DataSet(app, 'B', { resourceId: 'B', name: 'B', table: orders })).toThrow(
      'B: exactly one of dataSource or dataSourceArn is required',
    );
    expect(
      () =>
        new DataSet(app, 'C', {
          resourceId: 'C',
          name: 'C',
          dataSource: source,
          dataSourceArn: source.arn,
          table: orders,
        }),
    ).toThrow('C: exactly one of dataSource or dataSourceArn is required');
    expect(() => new DataSet(app, 'D', { resourceId: 'D', name: 'D', dataSource: source })).toThrow(
      'D: exactly one of table or physicalTable is required',
    );
    expect(
      () =>
        new DataSet(app, 'E', {
          resourceId: 'E',
          name: 'E',
          dataSource: source,
          table: orders,
          physicalTable: sql,
        }),
    ).toThrow('E: exactly one of table or physicalTable is required');
    expect(
      () =>
        new DataSet(app, 'F', {
          resourceId: 'F',
          name: 'F',
          dataSource: source,
          physicalTable: sql,
          sqlQuery: 'select 2',
        }),
    ).toThrow('F: sqlQuery requires table');
    expect(
      () => new DataSet(app, 'N', { resourceId: 'N', name: '', dataSource: source, table: orders }),
    ).toThrow('N: name must be 1 to 128 characters');
    // Each refusal took its node out of the tree: only the data source is left, and an id can be used again.
    expect(app.resources()).toEqual([source]);
    expect(
      new DataSet(app, 'A', { resourceId: 'A', name: 'A', dataSource: source, table: orders }).name,
    ).toBe('A');
  });
  it('refuses dataPrep without table at construction with DataSetPropsError: a chain over a raw physicalTable is never simulated and would read as accepted', () => {
    const { app, source } = fixture();
    const sql = {
      customSql: { dataSourceArn: source.arn, name: 'q', sqlQuery: 'select 1' },
    } as never;
    let caught: unknown;
    try {
      new DataSet(app, 'G', {
        resourceId: 'G',
        name: 'G',
        dataSource: source,
        physicalTable: sql,
        dataPrep: v2Chain,
      });
    } catch (e) {
      caught = e;
    }
    expect(DataSetPropsError.isDataSetPropsError(caught)).toBe(true);
    // name only; the message is the detail alone, `<constructPath>: <what is missing>`; constructPath is a field too.
    expect(caught as DataSetPropsError).toMatchObject({
      name: 'DataSetPropsError',
      message: 'G: dataPrep requires table',
      constructPath: 'G',
    });
    expect(DataSetPropsError.isDataSetPropsError(new Error('G: dataPrep requires table'))).toBe(
      false,
    );
    expect(app.resources()).toEqual([source]);
    // The refusal stays for a v3 chain that holds a physical source and has no table (only a parent-only chain is exempt).
    const parent = new DataSet(app, 'ParentForG', {
      resourceId: 'ParentForG',
      name: 'ParentForG',
      dataSource: source,
      table: orders,
    });
    // The text, not the class alone: the parent-only guard throws the same class with its own text, and a chain wrongly read as
    // parent-only would pass a class-only assertion.
    let caughtH: unknown;
    try {
      new DataSet(app, 'H', {
        resourceId: 'H',
        name: 'H',
        dataSource: source,
        physicalTable: sql,
        dataPrep: v3WithParents({ 'orders-parent': { dataSet: parent } }),
      });
    } catch (e) {
      caughtH = e;
    }
    expect(DataSetPropsError.isDataSetPropsError(caughtH)).toBe(true);
    expect(caughtH as DataSetPropsError).toMatchObject({
      message: 'H: dataPrep requires table',
      constructPath: 'H',
    });
    expect(app.resources()).toEqual([source, parent]);
  });
  // ONE guard, placed before the sqlQuery rule, reads the seven physical-table props in this order and refuses the first that is
  // set with the class's second text, `<constructPath>: a parent-only dataPrep takes no <prop>`. One case per prop; each gives
  // only that prop beside the parent-only chain, so the named prop is the one refused. A parent-only chain has no physical source
  // for a schema, a query or a data source to bind to, so any of them would be judged by nothing.
  it.each<[string, (source: DataSource) => Partial<DataSetProps>]>([
    ['table', () => ({ table: orders })],
    [
      'physicalTable',
      (source) => ({
        physicalTable: {
          customSql: { dataSourceArn: source.arn, name: 'q', sqlQuery: 'select 1' },
        } as never,
      }),
    ],
    ['sqlQuery', () => ({ sqlQuery: 'select 1' })],
    ['schemaName', () => ({ schemaName: 'public' })],
    ['catalog', () => ({ catalog: 'AwsDataCatalog' })],
    ['dataSource', (source) => ({ dataSource: source })],
    ['dataSourceArn', (source) => ({ dataSourceArn: source.arn })],
  ])(
    'refuses %s given beside a parent-only chain with the one DataSetPropsError text naming the prop',
    (prop, extra) => {
      const { app, source } = fixture();
      const parent = new DataSet(app, 'Parent', {
        resourceId: 'parent-prod',
        name: 'Parent',
        dataSource: source,
        table: orders,
      });
      const chain = v3WithParents({ 'orders-parent': { dataSet: parent } }, false);
      let caught: unknown;
      try {
        new DataSet(app, 'Only', {
          resourceId: 'Only',
          name: 'Only',
          dataPrep: chain,
          ...extra(source),
        } as never);
      } catch (e) {
        caught = e;
      }
      expect(DataSetPropsError.isDataSetPropsError(caught)).toBe(true);
      expect(caught as DataSetPropsError).toMatchObject({
        name: 'DataSetPropsError',
        message: `Only: a parent-only dataPrep takes no ${prop}`,
        constructPath: 'Only',
      });
      expect(app.resources()).toEqual([source, parent]);
    },
  );
  it('the parent-only guard names the FIRST prop set, in a fixed order, and runs before the sqlQuery rule', () => {
    const { app, source } = fixture();
    const parent = new DataSet(app, 'Parent', {
      resourceId: 'parent-prod',
      name: 'Parent',
      dataSource: source,
      table: orders,
    });
    const chain = v3WithParents({ 'orders-parent': { dataSet: parent } }, false);
    // table before sqlQuery in the order, so `table` is named; a sqlQuery alone would otherwise meet `sqlQuery requires table` first.
    expect(
      () =>
        new DataSet(app, 'Two', {
          resourceId: 'Two',
          name: 'Two',
          table: orders,
          sqlQuery: 'select 1',
          dataPrep: chain,
        }),
    ).toThrow('Two: a parent-only dataPrep takes no table');
    expect(
      () =>
        new DataSet(app, 'Query', {
          resourceId: 'Query',
          name: 'Query',
          sqlQuery: 'select 1',
          dataPrep: chain,
        }),
    ).toThrow('Query: a parent-only dataPrep takes no sqlQuery');
    // dataSource before dataSourceArn, and both before the exactly-one rule that would otherwise name the pair.
    expect(
      () =>
        new DataSet(app, 'Both', {
          resourceId: 'Both',
          name: 'Both',
          dataSource: source,
          dataSourceArn: source.arn,
          dataPrep: chain,
        }),
    ).toThrow('Both: a parent-only dataPrep takes no dataSource');
  });
  it('a parent-only v3 chain (a SourceTableMap of parent sources alone) is EXEMPT from dataPrep requires table and from the dataSource rule: the DataSet is built with no table, no physicalTable and no data source, simulates over an empty TableSchema with no inputSource and no sources, depends on its parents alone, and serializes PhysicalTableMap: {}, an empty map', () => {
    const { app, source } = fixture();
    const parent = new DataSet(app, 'Parent', {
      resourceId: 'parent-prod',
      name: 'Parent',
      dataSource: source,
      table: orders,
    });
    const chain = v3WithParents({ 'orders-parent': { dataSet: parent } }, false);
    const simulated = [{ name: 'amount', qsType: QsType.DECIMAL }];
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: simulated, findings: [] });
    try {
      // Neither table nor physicalTable, and no data source: no DataSetPropsError, no "exactly one of table or physicalTable" and
      // no "exactly one of dataSource or dataSourceArn" refusal.
      const only = new DataSet(app, 'ParentOnly', {
        resourceId: 'ParentOnly',
        name: 'ParentOnly',
        dataPrep: chain,
      });
      // The bound parent is the one edge: no DataSource edge, because the empty PhysicalTableMap carries no DataSourceArn.
      expect(only.dependencies()).toEqual([parent]);
      expect(only.boundParents()).toEqual([{ identifier: 'orders-parent', dataSet: parent }]);
      // The simulator's required `input` is an empty TableSchema (its columns bind nothing), and the options carry no inputSource
      // and no sources entry: the unbound case, reached by absence, so the chain is judged on its parents' lowered columns.
      expect(only.outputColumns()).toEqual(simulated);
      expect(run).toHaveBeenCalledWith({ name: 'ParentOnly', columns: [] }, chain, {});
      // toHaveBeenCalledWith reads an undefined member as equal to an absent one, so the options object is read directly: no
      // `inputSource` and no `sources` member at all, not even an undefined one.
      expect(run.mock.calls[0][2]).toStrictEqual({});
      expect(only.dataPrepRefusal).toBeUndefined();
      expect(only.validate()).toEqual([]);
      expect(run).toHaveBeenCalledTimes(1);
      // PhysicalTableMap: {}, an empty map and never an absent member (CreateDataSet lists the member as required; whether the
      // service accepts the empty map beside a DataPrepConfiguration is the open measurement MEAS-12), in the create and update
      // bodies and the template alike, beside DataPrepConfiguration and SemanticModelConfiguration (the base adds the
      // request-level members); physicalTableId stays `main`, a required member whose value names no entry of that map. Asserted
      // as toEqual({}) on the member, never as its absence.
      const def = only.toDefinition();
      expect(def.PhysicalTableMap).toEqual({});
      expect(def).not.toHaveProperty('LogicalTableMap');
      expect(Object.keys(def).sort()).toEqual([
        'DataPrepConfiguration',
        'ImportMode',
        'Name',
        'PhysicalTableMap',
        'SemanticModelConfiguration',
      ]);
      expect(def.DataPrepConfiguration.SourceTableMap).toEqual({
        'orders-parent': { DataSet: { DataSetArn: parent.arn, InputColumns: [] } },
      });
      expect(only.physicalTableId).toBe('main');
      expect(def.PhysicalTableMap).not.toHaveProperty(only.physicalTableId);
      expect(Object.keys(only.toCliInput(CliOperation.CREATE)).sort()).toEqual([
        'AwsAccountId',
        'DataPrepConfiguration',
        'DataSetId',
        'ImportMode',
        'Name',
        'PhysicalTableMap',
        'SemanticModelConfiguration',
      ]);
      expect(only.toCliInput(CliOperation.CREATE).PhysicalTableMap).toEqual({});
      expect(only.toCliInput(CliOperation.UPDATE).PhysicalTableMap).toEqual({});
      expect(only.toCloudFormation().properties.PhysicalTableMap).toEqual({});
      // A parent-only DataSet has no physical table to describe: inputColumns() is [] (no throw).
      expect(only.inputColumns()).toEqual([]);
      // CFQ-DATASET-004's known set at synth: the bound parents' schemas keyed by SOURCE TABLE ID, the same keys the entry's
      // datasets map carries, so the rule reads one shape at synth and under cfq validate --assembly.
      expect(
        (only as unknown as { _datasetSchemasForRules(): unknown })._datasetSchemasForRules(),
      ).toEqual({ 'orders-parent': orders.columns });
      expect(
        (only as unknown as { _knownDatasetIdentifiers(): unknown })._knownDatasetIdentifiers(),
      ).toEqual(['orders-parent']);
    } finally {
      run.mockRestore();
    }
  });
  it('binds a v3 chain parentDataSet(dataSet:) by SOURCE TABLE ID: a dependsOn edge, a bound identifier, a public boundParents() entry, the placeholder filled with the parent arn under a complete identity and kept under an incomplete one; an external parent is used as given and binds nothing', () => {
    const { app, source } = fixture();
    const parent = new DataSet(app, 'Parent', {
      resourceId: 'parent-prod',
      name: 'Parent',
      dataSource: source,
      table: orders,
    });
    const chain = v3WithParents({ 'orders-parent': { dataSet: parent } });
    const child = new DataSet(app, 'Child', {
      resourceId: 'Child',
      name: 'Child',
      dataSource: source,
      table: orders,
      dataPrep: chain,
    });
    // The edge: the data source first, then every bound parent; the identifier is the source table id, never the parent's resourceId.
    expect(child.dependencies()).toEqual([source, parent]);
    // The public method mirrors DefinitionResource.declarations(): identifier the source table id, dataSet the parent, dataSetArn
    // never set; boundDatasetIdentifiers() returns its identifiers.
    expect(child.boundParents()).toEqual([{ identifier: 'orders-parent', dataSet: parent }]);
    expect(
      (child as unknown as { boundDatasetIdentifiers(): string[] }).boundDatasetIdentifiers(),
    ).toEqual(['orders-parent']);
    // Core is the first resolver: with a complete identity the placeholder the chain wrote is the parent's real arn in every
    // rendering. The serialized SourceTable carries the parent under the generated member `DataSet`.
    const sources = (c: DataSet) =>
      c.toDefinition().DataPrepConfiguration.SourceTableMap as {
        [id: string]: { DataSet?: { DataSetArn: string; InputColumns?: unknown[] } };
      };
    expect(sources(child)['orders-parent'].DataSet!.DataSetArn).toBe(parent.arn);
    expect(
      child.toCliInput(CliOperation.CREATE).DataPrepConfiguration.SourceTableMap['orders-parent']
        .DataSet.DataSetArn,
    ).toBe(parent.arn);
    // The resolution clones before it writes: the chain's own memoized object still carries the placeholder after two renderings,
    // so a repeated toDefinition() resolves from the placeholder each time and a chain reused elsewhere never sees a leaked arn.
    expect(sources(child)['orders-parent'].DataSet!.DataSetArn).toBe(parent.arn);
    expect(
      chain.toDataSetProperties('main', []).DataPrepConfiguration.SourceTableMap['orders-parent']
        .DataSet.DataSetArn,
    ).toBe('${cfq:dataset:orders-parent}');
    // A parent from another QuickSightApp is refused at construction with the base class's one foreign-app text: the binding is a
    // dependsOn edge the constructor records, so the check every concrete constructor ends with sees it. A plain Error, not a
    // CfqError class.
    const other = fixture();
    const foreignParent = new DataSet(other.app, 'Parent', {
      resourceId: 'parent-prod',
      name: 'Parent',
      dataSource: other.source,
      table: orders,
    });
    expect(
      () =>
        new DataSet(app, 'Foreign', {
          resourceId: 'Foreign',
          name: 'Foreign',
          dataSource: source,
          table: orders,
          dataPrep: v3WithParents({ 'orders-parent': { dataSet: foreignParent } }),
        }),
    ).toThrow('Foreign: depends on Parent, which belongs to a different QuickSightApp');
    expect(app.node.tryFindChild('Foreign')).toBeUndefined();
    // Without an account or a region the placeholder stays, and the base class lets it through (the identifier is bound) for the
    // next resolver.
    const bare = new QuickSightApp({});
    const bareSource = new DataSource(bare, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const bareParent = new DataSet(bare, 'Parent', {
      resourceId: 'parent-prod',
      name: 'Parent',
      dataSource: bareSource,
      table: orders,
    });
    const bareChild = new DataSet(bare, 'Child', {
      resourceId: 'Child',
      name: 'Child',
      dataSource: bareSource,
      table: orders,
      dataPrep: v3WithParents({ 'orders-parent': { dataSet: bareParent } }),
    });
    expect(sources(bareChild)['orders-parent'].DataSet!.DataSetArn).toBe(
      '${cfq:dataset:orders-parent}',
    );
    expect(
      bareChild.toCliInput(CliOperation.CREATE).DataPrepConfiguration.SourceTableMap[
        'orders-parent'
      ].DataSet.DataSetArn,
    ).toBe('${cfq:dataset:orders-parent}');
    expect(
      bareChild.toCloudFormation().properties.DataPrepConfiguration.SourceTableMap['orders-parent']
        .DataSet.DataSetArn,
    ).toBe('${cfq:dataset:orders-parent}');
    // An external parent is used as given and binds nothing: no edge, no boundParents() entry. One without inputColumns is
    // admitted here too: the builder lowers it to `InputColumns: []`, which the simulator refuses with CFQ-DATAPREP-014 at
    // stepIndex -1, stepId `chain`; this constructor refuses nothing about inputColumns and makes no derivation call. The second
    // account is the non-numeric placeholder `other-acct`; the app's account is the only 12-digit id.
    const ext = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    const external = new DataSet(app, 'External', {
      resourceId: 'External',
      name: 'External',
      dataSource: source,
      table: orders,
      dataPrep: v3WithParents({
        ext: { dataSetArn: ext, inputColumns: [{ name: 'amount', typeProp: 'DECIMAL' } as never] },
      }),
    });
    expect(external.dependencies()).toEqual([source]);
    expect(external.boundParents()).toEqual([]);
    expect(sources(external).ext.DataSet!.DataSetArn).toBe(ext);
    const noColumns = new DataSet(app, 'NoColumns', {
      resourceId: 'NoColumns',
      name: 'NoColumns',
      dataSource: source,
      table: orders,
      dataPrep: v3WithParents({ ext: { dataSetArn: ext } }),
    });
    expect(noColumns.dependencies()).toEqual([source]);
    expect(sources(noColumns).ext.DataSet!.InputColumns).toEqual([]);
    // A v2 chain binds nothing, whatever its LogicalTableMap names.
    const v2 = new DataSet(app, 'V2', {
      resourceId: 'V2',
      name: 'V2',
      dataSource: source,
      table: orders,
      dataPrep: v2Chain,
    });
    expect(v2.boundParents()).toEqual([]);
    expect(
      (v2 as unknown as { boundDatasetIdentifiers(): string[] }).boundDatasetIdentifiers(),
    ).toEqual([]);
  });
  it('gives the columns of one table distinct InputColumn ids when their names differ only in the characters columnId replaces', () => {
    const { app, source } = fixture();
    const table: TableSchema = {
      name: 'orders',
      columns: [
        { name: 'order_id', qsType: QsType.INTEGER },
        { name: 'order-id', qsType: QsType.INTEGER },
        { name: 'order id', qsType: QsType.INTEGER },
      ],
    };
    const ds = new DataSet(app, 'Distinct', {
      resourceId: 'Distinct',
      name: 'Distinct',
      dataSource: source,
      table,
    });
    const ids = ds.inputColumns().map((c) => c.id);
    expect(ids).toEqual([columnId('order_id'), columnId('order-id'), columnId('order id')]);
    expect(new Set(ids).size).toBe(3);
    expect(ds.toDefinition().PhysicalTableMap.main.RelationalTable.InputColumns).toHaveLength(3);
  });
  it('refuses two columns whose ids still collide at construction, naming both columns: one name twice, and a name that spells the id another column gets, and leaves no node', () => {
    const { app, source } = fixture();
    const before = app.resources();
    expect(
      () =>
        new DataSet(app, 'Twice', {
          resourceId: 'Twice',
          name: 'Twice',
          dataSource: source,
          table: {
            name: 't',
            columns: [
              { name: 'amount', qsType: QsType.DECIMAL },
              { name: 'amount', qsType: QsType.DECIMAL },
            ],
          },
        }),
    ).toThrow(
      'Twice: columns "amount" and "amount" both map to the InputColumn Id "amount"; rename one of them',
    );
    // A column whose name is already a valid id is kept whole, so it can equal the id a replaced name is given.
    const spelled = columnId('order_id');
    expect(
      () =>
        new DataSet(app, 'Clash', {
          resourceId: 'Clash',
          name: 'Clash',
          dataSource: source,
          table: {
            name: 't',
            columns: [
              { name: 'order_id', qsType: QsType.INTEGER },
              { name: spelled, qsType: QsType.INTEGER },
            ],
          },
        }),
    ).toThrow(
      `Clash: columns "order_id" and "${spelled}" both map to the InputColumn Id "${spelled}"; rename one of them`,
    );
    // A refused construction took its node out of the tree, so the app never holds a table whose columns clash and synth never
    // meets one; the ids are free again.
    expect(app.node.tryFindChild('Twice')).toBeUndefined();
    expect(app.node.tryFindChild('Clash')).toBeUndefined();
    expect(app.resources()).toEqual(before);
    // A table whose ids are distinct constructs, and inputColumns() throws nothing: it only reads.
    const ok = new DataSet(app, 'Twice', {
      resourceId: 'Twice',
      name: 'Twice',
      dataSource: source,
      table: {
        name: 't',
        columns: [
          { name: 'order_id', qsType: QsType.INTEGER },
          { name: 'order-id', qsType: QsType.INTEGER },
        ],
      },
    });
    expect(() => ok.inputColumns()).not.toThrow();
    expect(() => ok.outputColumns()).not.toThrow();
    expect(() => ok.toCliInput(CliOperation.CREATE)).not.toThrow();
  });
  it('refuses a column with an empty name at construction, naming the table, and gives columnId("") an id of its own', () => {
    const { app, source } = fixture();
    const before = app.resources();
    expect(
      () =>
        new DataSet(app, 'Blank', {
          resourceId: 'Blank',
          name: 'Blank',
          dataSource: source,
          table: {
            name: 'orders',
            columns: [
              { name: 'amount', qsType: QsType.DECIMAL },
              { name: '', qsType: QsType.STRING },
            ],
          },
        }),
    ).toThrow(
      'Blank: table "orders" has a column with an empty name; a column name has at least 1 character',
    );
    expect(app.resources()).toEqual(before);
    // The second guard: an empty name is no id of its own, so it takes the hashed branch instead of returning ''.
    expect(columnId('')).toBe(`-${hash8('')}`);
    expect(columnId('').length).toBeGreaterThan(0);
  });
  it('refuses a raw physicalTable whose data source arn differs from dataSource or dataSourceArn, naming both arns, in each shape that carries one, and leaves no node', () => {
    const { app, source } = fixture();
    const other = 'arn:aws:quicksight:us-east-1:123456789012:datasource/Elsewhere';
    const shapes: Array<[string, (arn: string) => never]> = [
      [
        'relationalTable',
        (arn) =>
          ({ relationalTable: { dataSourceArn: arn, name: 'orders', inputColumns: [] } }) as never,
      ],
      [
        'customSql',
        (arn) =>
          ({
            customSql: { dataSourceArn: arn, name: 'q', sqlQuery: 'select 1', columns: [] },
          }) as never,
      ],
      [
        's3Source',
        (arn) =>
          ({
            s3Source: { dataSourceArn: arn, uploadSettings: { format: 'CSV' }, inputColumns: [] },
          }) as never,
      ],
    ];
    for (const [shape, make] of shapes) {
      const id = `Mismatch-${shape}`;
      const text = `${id}: the physicalTable names the data source ${other} but dataSource / dataSourceArn names ${source.arn}; they must name the same data source`;
      expect(
        () =>
          new DataSet(app, id, {
            resourceId: id,
            name: id,
            dataSource: source,
            physicalTable: make(other),
          }),
      ).toThrow(text);
      const byArn = `${id}-arn`;
      expect(
        () =>
          new DataSet(app, byArn, {
            resourceId: byArn,
            name: byArn,
            dataSourceArn: source.arn,
            physicalTable: make(other),
          }),
      ).toThrow(`${byArn}: the physicalTable names the data source ${other} but`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    expect(app.resources()).toEqual([source]);
  });
  it('admits a raw physicalTable whose data source arn equals the given one, and one that is a whole unresolved CDK token and so cannot be compared (pins kept behavior)', () => {
    const { app, source } = fixture();
    const same = new DataSet(app, 'Same', {
      resourceId: 'Same',
      name: 'Same',
      dataSource: source,
      physicalTable: {
        relationalTable: { dataSourceArn: source.arn, name: 'orders', inputColumns: [] },
      },
    });
    expect(same.dependencies()).toEqual([source]);
    // A whole unresolved CDK token on the raw side cannot be compared with anything and is not judged here.
    expect(
      () =>
        new DataSet(app, 'RawToken', {
          resourceId: 'RawToken',
          name: 'RawToken',
          dataSource: source,
          physicalTable: {
            relationalTable: {
              dataSourceArn: '${Token[TOKEN.1234]}',
              name: 'orders',
              inputColumns: [],
            },
          },
        }),
    ).not.toThrow();
  });
  it('judges a raw physicalTable data source by its trailing datasource id when either side carries the {{account}} / {{region}} placeholders, and skips only a fully opaque token', () => {
    // An app with no identity: every DataSource arn carries the placeholders, the usual CDK path.
    const bare = new QuickSightApp({});
    const bareSource = new DataSource(bare, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    expect(bareSource.arn).toBe('arn:aws:quicksight:{{region}}:{{account}}:datasource/Warehouse');
    const raw = (arn: string): PhysicalTable => ({
      relationalTable: { dataSourceArn: arn, name: 'orders', inputColumns: [] },
    });
    const elsewhere = 'arn:aws:quicksight:us-east-1:123456789012:datasource/Elsewhere';
    const text = (id: string, given: string, named = elsewhere) =>
      `${id}: the physicalTable names the data source ${named} but dataSource / dataSourceArn names ${given}; they must name the same data source`;
    // The mismatch the doc comment names, under placeholders on the given side: refused, where a token skip let it through with a
    // dependsOn edge to the wrong source.
    expect(
      () =>
        new DataSet(bare, 'Mismatch', {
          resourceId: 'Mismatch',
          name: 'Mismatch',
          dataSource: bareSource,
          physicalTable: raw(elsewhere),
        }),
    ).toThrow(text('Mismatch', bareSource.arn));
    expect(
      () =>
        new DataSet(bare, 'MismatchArn', {
          resourceId: 'MismatchArn',
          name: 'MismatchArn',
          dataSourceArn: bareSource.arn,
          physicalTable: raw(elsewhere),
        }),
    ).toThrow(text('MismatchArn', bareSource.arn));
    // The placeholders on the raw side, a real arn on the given side.
    const placeheld = 'arn:aws:quicksight:{{region}}:{{account}}:datasource/Elsewhere';
    const real = 'arn:aws:quicksight:us-east-1:123456789012:datasource/Warehouse';
    expect(
      () =>
        new DataSet(bare, 'RawPlaceholder', {
          resourceId: 'RawPlaceholder',
          name: 'RawPlaceholder',
          dataSourceArn: real,
          physicalTable: raw(placeheld),
        }),
    ).toThrow(text('RawPlaceholder', real, placeheld));
    expect(bare.resources()).toEqual([bareSource]);
    // The same id, whatever the account and region fields say, is the same data source.
    const same = new DataSet(bare, 'Same', {
      resourceId: 'Same',
      name: 'Same',
      dataSource: bareSource,
      physicalTable: raw(real),
    });
    expect(same.dependencies()).toEqual([bareSource]);
    // A fully opaque CDK token on either side cannot be compared and is skipped, a placeholder side beside it included.
    expect(
      () =>
        new DataSet(bare, 'Opaque', {
          resourceId: 'Opaque',
          name: 'Opaque',
          dataSource: bareSource,
          physicalTable: raw('${Token[TOKEN.1234]}'),
        }),
    ).not.toThrow();
    expect(
      () =>
        new DataSet(bare, 'OpaqueGiven', {
          resourceId: 'OpaqueGiven',
          name: 'OpaqueGiven',
          dataSourceArn: '${Token[TOKEN.5678]}',
          physicalTable: raw(elsewhere),
        }),
    ).not.toThrow();
  });
  it('judges a plain raw data source arn by the arn shape, not by its tail, and compares a dynamic reference in a slot by its literal id', () => {
    const bare = new QuickSightApp({});
    const bareSource = new DataSource(bare, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const raw = (arn: string): PhysicalTable => ({
      relationalTable: { dataSourceArn: arn, name: 'orders', inputColumns: [] },
    });
    // Another service's arn and a URL end in `:datasource/Warehouse` but are no data source arn: refused beside the identity
    // placeholders of the given side, as their braced twins are.
    for (const [id, bad] of [
      ['S3', 'arn:aws:s3:::datasource/Warehouse'],
      ['Url', 'https://host/q:datasource/Warehouse'],
    ]) {
      expect(
        () =>
          new DataSet(bare, id, {
            resourceId: id,
            name: id,
            dataSource: bareSource,
            physicalTable: raw(bad),
          }),
      ).toThrow(`${id}: physicalTable dataSourceArn ${bad} is not a data source arn`);
      expect(bare.node.tryFindChild(id)).toBeUndefined();
    }
    // A whole dynamic reference in the account slot is a slot like a token: the arn is accepted, and compared by its tail.
    const viaSsm = 'arn:aws:quicksight:us-east-1:{{resolve:ssm:/acct}}:datasource/Warehouse';
    expect(
      new DataSet(bare, 'Ssm', {
        resourceId: 'Ssm',
        name: 'Ssm',
        dataSource: bareSource,
        physicalTable: raw(viaSsm),
      }).dependencies(),
    ).toEqual([bareSource]);
    const other = 'arn:aws:quicksight:us-east-1:{{resolve:ssm:/acct}}:datasource/Elsewhere';
    expect(
      () =>
        new DataSet(bare, 'SsmOther', {
          resourceId: 'SsmOther',
          name: 'SsmOther',
          dataSource: bareSource,
          physicalTable: raw(other),
        }),
    ).toThrow(`SsmOther: the physicalTable names the data source ${other} but`);
    // A token beside literal text in the id cannot be compared and does not differ.
    expect(
      () =>
        new DataSet(bare, 'Prefixed', {
          resourceId: 'Prefixed',
          name: 'Prefixed',
          dataSource: bareSource,
          physicalTable: raw(
            'arn:aws:quicksight:${Token[R.1]}:${Token[A.2]}:datasource/${Token[P.3]}-wh',
          ),
        }),
    ).not.toThrow();
  });
  it('compares a raw physicalTable data source arn by its anchored datasource id once either side carries a token, a dynamic reference or the app placeholders, and refuses an arn that is no data source arn', () => {
    const bare = new QuickSightApp({});
    const bareSource = new DataSource(bare, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const { app, source } = fixture();
    const raw = (arn: string): PhysicalTable => ({
      relationalTable: { dataSourceArn: arn, name: 'orders', inputColumns: [] },
    });
    const make = (target: QuickSightApp, id: string, over: Partial<DataSetProps>) => () =>
      new DataSet(target, id, { resourceId: id, name: id, ...over });
    const dynamic = '{{resolve:ssm:/qs/datasource/orders}}';
    const real = 'arn:aws:quicksight:us-east-1:123456789012:datasource/Warehouse';
    // The Stack.formatArn shape: tokens in the partition, region and account, and a literal id.
    const formatted = (id: string) =>
      'arn:${Token[AWS.Partition.7]}:quicksight:${Token[AWS.Region.4]}:${Token[AWS.AccountId.2]}:datasource/' +
      id;
    const mismatch = (id: string, named: string, given: string) =>
      `${id}: the physicalTable names the data source ${named} but dataSource / dataSourceArn names ${given}; they must name the same data source`;
    // A CloudFormation dynamic reference is opaque on either side: it holds `{{` but is not the app's placeholder, and its text
    // after the last `datasource/` is no id, so nothing is compared and nothing is refused.
    expect(
      make(bare, 'Dynamic', { dataSource: bareSource, physicalTable: raw(dynamic) }),
    ).not.toThrow();
    expect(
      make(app, 'DynamicGiven', { dataSourceArn: dynamic, physicalTable: raw(real) }),
    ).not.toThrow();
    // A partially tokenized arn with a literal id is compared by that id: a different one is refused, the same one is admitted.
    expect(
      make(bare, 'TokenElsewhere', {
        dataSource: bareSource,
        physicalTable: raw(formatted('Elsewhere')),
      }),
    ).toThrow(mismatch('TokenElsewhere', formatted('Elsewhere'), bareSource.arn));
    expect(
      make(app, 'TokenElsewhereReal', {
        dataSource: source,
        physicalTable: raw(formatted('Elsewhere')),
      }),
    ).toThrow(mismatch('TokenElsewhereReal', formatted('Elsewhere'), source.arn));
    expect(
      make(bare, 'TokenSame', {
        dataSource: bareSource,
        physicalTable: raw(formatted('Warehouse')),
      }),
    ).not.toThrow();
    expect(
      make(app, 'TokenSameReal', {
        dataSource: source,
        physicalTable: raw(formatted('Warehouse')),
      }),
    ).not.toThrow();
    // An arn with a type segment other than datasource: refused by name when it carries the app placeholders or a literal tail
    // beside a token (a mistyped `...:dataset/W` was read as "no id, so no mismatch" and passed), and equally when both sides
    // are plain.
    const mistyped = 'arn:aws:quicksight:{{region}}:{{account}}:dataset/Warehouse';
    expect(
      make(bare, 'Mistyped', { dataSource: bareSource, physicalTable: raw(mistyped) }),
    ).toThrow(`Mistyped: physicalTable dataSourceArn ${mistyped} is not a data source arn`);
    expect(
      make(app, 'MistypedGiven', { dataSourceArn: mistyped, physicalTable: raw(real) }),
    ).toThrow(`MistypedGiven: dataSourceArn ${mistyped} is not a data source arn`);
    const tokenTyped =
      'arn:${Token[AWS.Partition.7]}:quicksight:${Token[AWS.Region.4]}:${Token[AWS.AccountId.2]}:dataset/Warehouse';
    expect(make(app, 'TokenTyped', { dataSource: source, physicalTable: raw(tokenTyped) })).toThrow(
      `TokenTyped: physicalTable dataSourceArn ${tokenTyped} is not a data source arn`,
    );
    const plainTyped = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Warehouse';
    expect(make(app, 'PlainTyped', { dataSource: source, physicalTable: raw(plainTyped) })).toThrow(
      `PlainTyped: physicalTable dataSourceArn ${plainTyped} is not a data source arn`,
    );
    // One rule for every value that carries `{{` or `${` and is not one whole token or dynamic reference: it must be a QuickSight
    // arn of this kind, with the identity placeholders or tokens in the partition, region and account slots. A stray brace text,
    // a URL with a token in it and another service's arn that merely ends in `:datasource/<id>` are refused by name.
    const stray: Array<[string, string]> = [
      ['StrayBrace', '{{oops}}:datasource/Warehouse'],
      ['StrayUrl', 'https://${host}/q:datasource/Warehouse'],
      ['StrayService', 'arn:aws:s3:{{region}}:{{account}}:datasource/Warehouse'],
    ];
    for (const [id, bad] of stray) {
      expect(make(bare, id, { dataSource: bareSource, physicalTable: raw(bad) })).toThrow(
        `${id}: physicalTable dataSourceArn ${bad} is not a data source arn`,
      );
      expect(make(bare, `${id}Given`, { dataSourceArn: bad, physicalTable: raw(real) })).toThrow(
        `${id}Given: dataSourceArn ${bad} is not a data source arn`,
      );
    }
    for (const id of [
      'TokenElsewhere',
      'TokenElsewhereReal',
      'Mistyped',
      'MistypedGiven',
      'TokenTyped',
      'PlainTyped',
      ...stray.flatMap(([strayId]) => [strayId, `${strayId}Given`]),
    ]) {
      expect(bare.node.tryFindChild(id) ?? app.node.tryFindChild(id)).toBeUndefined();
    }
  });
  it('renders the folder arns it checked: an array changed after construction changes nothing', () => {
    const { app, source } = fixture();
    const folders = ['arn:aws:quicksight:us-east-1:123456789012:folder/a'];
    const ds = new DataSet(app, 'Live', {
      resourceId: 'Live',
      name: 'Live',
      dataSource: source,
      table: orders,
      folderArns: folders,
    });
    const rendered = () =>
      JSON.stringify([
        ds.toCliInput(CliOperation.CREATE),
        ds.toCliInput(CliOperation.UPDATE),
        ds.toCloudFormation(),
      ]);
    const before = rendered();
    folders.push('not an arn');
    folders[0] = 'arn:aws:quicksight:us-east-1:123456789012:folder/changed';
    expect(rendered()).toBe(before);
    expect(ds.toCliInput(CliOperation.CREATE).FolderArns).toEqual([
      'arn:aws:quicksight:us-east-1:123456789012:folder/a',
    ]);
  });
  it('refuses an empty, mistyped or blank folderArns, which would be written as an empty or broken FolderArns member, and leaves no node', () => {
    const { app, source } = fixture();
    const make = (id: string, folderArns: unknown) => () =>
      new DataSet(app, id, {
        resourceId: id,
        name: id,
        dataSource: source,
        table: orders,
        folderArns: folderArns as never,
      });
    expect(make('EmptyFolders', [])).toThrow(
      'EmptyFolders: folderArns must not be empty; give at least one folder arn or omit it',
    );
    expect(make('StringFolders', 'arn')).toThrow(
      'StringFolders: folderArns must be an array of strings',
    );
    expect(make('NullFolder', [null])).toThrow(
      'NullFolder: folderArns must be an array of strings',
    );
    expect(make('BlankFolder', [''])).toThrow(
      'BlankFolder: folderArns[0] must not be empty; remove the entry',
    );
    // CreateDataSet lists FolderArns as 1 item at most.
    expect(
      make('TwoFolders', [
        'arn:aws:quicksight:us-east-1:123456789012:folder/a',
        'arn:aws:quicksight:us-east-1:123456789012:folder/b',
      ]),
    ).toThrow('TwoFolders: folderArns must hold at most 1 folder arn, got 2');
    expect(app.resources()).toEqual([source]);
    // A list of strings is written as given, to the request and to the template.
    const folder = 'arn:aws:quicksight:us-east-1:123456789012:folder/F';
    const ok = make('Folders', [folder])();
    expect(ok.toCliInput(CliOperation.CREATE).FolderArns).toEqual([folder]);
    expect(ok.toCloudFormation().properties.FolderArns).toEqual([folder]);
  });
  it('refuses a missing name with the one name text and leaves no node, where a bare TypeError left the node in the tree', () => {
    const { app, source } = fixture();
    expect(
      () =>
        new DataSet(app, 'NoName', {
          resourceId: 'NoName',
          dataSource: source,
          table: orders,
        } as never),
    ).toThrow('NoName: name must be 1 to 128 characters');
    expect(app.node.tryFindChild('NoName')).toBeUndefined();
    expect(app.resources()).toEqual([source]);
  });
  it('reads the data source arn lazily: a DataSource under a root that is no QuickSightApp is refused with the one foreign-app text and leaves no node', () => {
    const { app, source } = fixture();
    const elsewhere = new Construct(undefined as never, '');
    const stray = new DataSource(elsewhere, 'Stray', {
      resourceId: 'Stray',
      name: 'Stray',
      typeProp: 'REDSHIFT',
    });
    expect(
      () =>
        new DataSet(app, 'Linked', {
          resourceId: 'Linked',
          name: 'Linked',
          dataSource: stray,
          table: orders,
        }),
    ).toThrow('Linked: depends on Stray, which belongs to a different QuickSightApp');
    // The same with a raw physicalTable, which compares arns: the foreign root is named, the arn is never read.
    expect(
      () =>
        new DataSet(app, 'LinkedRaw', {
          resourceId: 'LinkedRaw',
          name: 'LinkedRaw',
          dataSource: stray,
          physicalTable: {
            relationalTable: { dataSourceArn: source.arn, name: 'orders', inputColumns: [] },
          },
        }),
    ).toThrow('LinkedRaw: depends on Stray, which belongs to a different QuickSightApp');
    expect(app.node.tryFindChild('Linked')).toBeUndefined();
    expect(app.node.tryFindChild('LinkedRaw')).toBeUndefined();
    expect(app.resources()).toEqual([source]);
  });
  it('keeps a bound parent whose source table id is __proto__ in the schema map, which holds no prototype to set', () => {
    const { app, source } = fixture();
    const parent = new DataSet(app, 'Parent', {
      resourceId: 'Parent',
      name: 'Parent',
      dataSource: source,
      table: orders,
    });
    const child = new DataSet(app, 'Child', {
      resourceId: 'Child',
      name: 'Child',
      dataSource: source,
      table: orders,
      // A computed key is an own property; the literal form `__proto__: x` would set the prototype of the object instead.
      dataPrep: v3WithParents({ ['__proto__']: { dataSet: parent } }),
    });
    const schemas = (
      child as unknown as { _datasetSchemasForRules(): { [identifier: string]: unknown } }
    )._datasetSchemasForRules();
    expect(Object.keys(schemas)).toEqual(['__proto__']);
    expect(Object.getOwnPropertyDescriptor(schemas, '__proto__')?.value).toEqual(orders.columns);
    expect(Object.getPrototypeOf(schemas)).toBeNull();
  });
  it('keeps a __proto__ source table id through the rule context the engine receives and through the resolved SourceTableMap of every rendering', () => {
    const seen: RuleContext[] = [];
    const probe: IRule = {
      id: 'CFQ-TEST-008',
      severity: RuleSeverity.ERROR,
      summary: 'records the context it is given',
      check: (ctx) => {
        seen.push(ctx);
        return [];
      },
    };
    const app = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      rules: new RuleEngine([probe]),
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const parent = new DataSet(app, 'Parent', {
      resourceId: 'Parent',
      name: 'Parent',
      dataSource: source,
      table: orders,
    });
    const child = new DataSet(app, 'Child', {
      resourceId: 'Child',
      name: 'Child',
      dataSource: source,
      table: orders,
      // A computed key is an own property; the literal form `__proto__: x` would set the prototype of the object instead.
      dataPrep: v3WithParents({ ['__proto__']: { dataSet: parent } }),
    });
    // The stub chain is not a real one, so the simulator is stood in for; the context build is what is under test.
    const run = jest.spyOn(DataPrepSimulator.prototype, 'run').mockReturnValue({
      schema: [],
      findings: [],
      refusedAt: undefined,
    });
    try {
      expect(child.validate()).toEqual([]);
      // The per-source-table map the simulator receives is keyed by the SOURCE TABLE ID of the physical source: `main` here.
      const sourcesOf = (call: unknown[]): { [id: string]: unknown } =>
        (call[2] as { sources: { [id: string]: unknown } }).sources;
      expect(Object.keys(sourcesOf(run.mock.calls[0]))).toEqual(['main']);
      // A physical source registered under the id `__proto__` (the id rule admits it) is an own key of that map, which
      // `{ [id]: table }` writes as a computed key and a plain assignment would have lost to the prototype.
      run.mockClear();
      const protoSource: IDataPrep & V3ChainMembers = {
        version: DataPrepVersion.V3,
        requiresSpice: false,
        parentDataSets: {},
        sources: { ['__proto__']: { physicalTableId: 'main' } },
        toDataSetProperties: (pt) => ({
          DataPrepConfiguration: {
            SourceTableMap: { ['__proto__']: { PhysicalTableId: pt } },
            TransformStepMap: {},
            DestinationTableMap: {},
          },
        }),
      };
      const solo = new DataSet(app, 'Solo', {
        resourceId: 'Solo',
        name: 'Solo',
        dataSource: source,
        table: orders,
        dataPrep: protoSource,
      });
      expect(solo.validate()).toEqual([]);
      const protoMap = sourcesOf(run.mock.calls[0]);
      expect(Object.keys(protoMap)).toEqual(['__proto__']);
      expect(Object.getOwnPropertyDescriptor(protoMap, '__proto__')?.value).toEqual(orders);
      expect(Object.getPrototypeOf(protoMap)).toBe(Object.prototype);
    } finally {
      run.mockRestore();
    }
    const ctx = seen.find((c) => c.resourceId === 'Child')!;
    expect(Object.keys(ctx.datasetSchemas!)).toEqual(['__proto__']);
    expect(Object.getOwnPropertyDescriptor(ctx.datasetSchemas, '__proto__')?.value).toEqual(
      orders.columns,
    );
    expect(Object.getPrototypeOf(ctx.datasetSchemas)).toBeNull();
    expect(ctx.knownDatasetIdentifiers).toEqual(['__proto__']);
    // The resolved SourceTableMap holds the id as an own key with the parent's real arn, in the definition, the create request
    // and the template alike; no rendering sets a prototype.
    const arnOf = (map: { [id: string]: unknown }): unknown =>
      (
        Object.getOwnPropertyDescriptor(map, '__proto__')?.value as {
          DataSet: { DataSetArn: string };
        }
      ).DataSet.DataSetArn;
    for (const map of [
      child.toDefinition().DataPrepConfiguration.SourceTableMap,
      child.toCliInput(CliOperation.CREATE).DataPrepConfiguration.SourceTableMap,
      child.toCloudFormation().properties.DataPrepConfiguration.SourceTableMap,
    ]) {
      expect(Object.keys(map)).toEqual(['main', '__proto__']);
      expect(arnOf(map)).toBe(parent.arn);
      expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
    }
  });
  it('cuts the alias and the CustomSql name at 64 UTF-16 units, never inside a surrogate pair', () => {
    const { app, source } = fixture();
    // 63 characters, then an emoji (two UTF-16 units: the 64th and 65th), then more: a cut at 64 units would leave its high half,
    // so the half goes and the cut is 63 units, which is under the bound whether the service counts units or code points.
    const name = `${'n'.repeat(63)}😀tail`;
    const cut = 'n'.repeat(63);
    const plain = new DataSet(app, 'Emoji', {
      resourceId: 'Emoji',
      name,
      dataSource: source,
      table: orders,
    });
    const alias: string = plain.toDefinition().LogicalTableMap.main.Alias;
    expect(alias).toBe(cut);
    expect(alias.length).toBeLessThanOrEqual(64);
    const sql = new DataSet(app, 'EmojiSql', {
      resourceId: 'EmojiSql',
      name,
      dataSource: source,
      table: orders,
      sqlQuery: 'select 1',
    });
    expect(sql.toDefinition().PhysicalTableMap.main.CustomSql.Name).toBe(cut);
    // JSON.stringify writes a lone surrogate as a \udXXX escape, so a cut that left the high half of the pair in the alias or the
    // CustomSql name would show in the serialized request; the name itself keeps its whole pair, which is written as the character.
    for (const body of [
      plain.toCliInput(CliOperation.CREATE),
      sql.toCliInput(CliOperation.CREATE),
    ]) {
      expect(JSON.stringify(body)).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
      expect(JSON.stringify(body)).toContain('😀tail');
    }
    // A name under the bound is kept whole.
    const short = new DataSet(app, 'Short', {
      resourceId: 'Short',
      name: 'a😀b',
      dataSource: source,
      table: orders,
    });
    expect(short.toDefinition().LogicalTableMap.main.Alias).toBe('a😀b');
    // A cut that lands between two whole pairs keeps both halves of every pair.
    const pairs = new DataSet(app, 'Pairs', {
      resourceId: 'Pairs',
      name: `${'n'.repeat(62)}😀😀`,
      dataSource: source,
      table: orders,
    });
    expect(pairs.toDefinition().LogicalTableMap.main.Alias).toBe(`${'n'.repeat(62)}😀`);
  });
  it('keeps the alias and the CustomSql name of a name that passes the 128-unit name check within 64 UTF-16 units: 64 emoji are 128 units, and the alias must not double', () => {
    const { app, source } = fixture();
    const name = '😀'.repeat(64);
    expect(name).toHaveLength(128);
    const plain = new DataSet(app, 'Emojis', {
      resourceId: 'Emojis',
      name,
      dataSource: source,
      table: orders,
    });
    const alias: string = plain.toDefinition().LogicalTableMap.main.Alias;
    expect(alias).toBe('😀'.repeat(32));
    expect(alias).toHaveLength(64);
    const sql = new DataSet(app, 'EmojisSql', {
      resourceId: 'EmojisSql',
      name,
      dataSource: source,
      table: orders,
      sqlQuery: 'select 1',
    });
    // Every rendering that writes them: the CloudFormation properties too.
    expect(sql.toCloudFormation().properties.PhysicalTableMap.main.CustomSql.Name).toBe(
      '😀'.repeat(32),
    );
    expect(plain.toCloudFormation().properties.LogicalTableMap.main.Alias).toBe('😀'.repeat(32));
  });
  it('accepts a dataSourceArn string and records no construct dependency for it', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSourceArn: source.arn,
      table: orders,
    });
    expect(ds.dependencies()).toEqual([]);
  });
  it('refuses a dataSource that is not a DataSource construct by name, before the raw data source comparison, and leaves no node', () => {
    const { app, source } = fixture();
    const theme = new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    const other = new DataSet(app, 'Other', {
      resourceId: 'Other',
      name: 'Other',
      dataSource: source,
      table: orders,
    });
    const rows: Array<[string, unknown]> = [
      ['an empty object', {}],
      ['null', null],
      ['a string', 'Warehouse'],
      ['a Theme', theme],
      ['a DataSet', other],
    ];
    for (const [label, bad] of rows) {
      const id = `Bad${label.replace(/\W/g, '')}`;
      expect(
        () =>
          new DataSet(app, id, {
            resourceId: id,
            name: id,
            dataSource: bad as never,
            table: orders,
          }),
      ).toThrow(
        `${id}: dataSource must be a DataSource construct; give dataSource: or dataSourceArn:`,
      );
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    // A raw physicalTable beside a bad data source takes the same refusal, not a TypeError from the comparison.
    expect(
      () =>
        new DataSet(app, 'Raw', {
          resourceId: 'Raw',
          name: 'Raw',
          dataSource: {} as never,
          physicalTable: {
            customSql: { dataSourceArn: source.arn, name: 'q', sqlQuery: 'select 1', columns: [] },
          } as never,
        }),
    ).toThrow('Raw: dataSource must be a DataSource construct; give dataSource: or dataSourceArn:');
    expect(app.node.tryFindChild('Raw')).toBeUndefined();
    // The ids are free again, and a real DataSource still binds.
    const ok = new DataSet(app, 'Bad', {
      resourceId: 'Bad',
      name: 'Bad',
      dataSource: source,
      table: orders,
    });
    expect(ok.dependencies()).toEqual([source]);
  });
  it('renders every data prop it checked: a parameter, field folder, column group, usage or wait policy changed afterwards changes nothing', () => {
    const { app, source } = fixture();
    const datasetParameters = [
      { stringDatasetParameter: { id: 'p', name: 'p', valueType: 'SINGLE_VALUED' } },
    ];
    const fieldFolders: { [name: string]: { description: string; columns: string[] } } = {
      sales: { description: 'd', columns: ['amount'] },
    };
    const columnGroups = [{ geoSpatialColumnGroup: { name: 'g', columns: ['amount'] } }];
    const usageConfiguration = { disableUseAsDirectQuerySource: true };
    const ingestionWaitPolicy = { waitForSpiceIngestion: true };
    const frozen = new DataSet(app, 'Data', {
      resourceId: 'Data',
      name: 'Data',
      dataSource: source,
      table: structuredClone(orders),
      datasetParameters: datasetParameters as never,
      fieldFolders: fieldFolders as never,
      columnGroups: columnGroups as never,
      usageConfiguration: usageConfiguration as never,
      ingestionWaitPolicy,
    });
    const rendered = () =>
      JSON.stringify([
        frozen.toCliInput(CliOperation.CREATE),
        frozen.toCliInput(CliOperation.UPDATE),
        frozen.toCloudFormation(),
      ]);
    const before = rendered();
    expect(before).toContain('"WaitForSpiceIngestion":true');
    expect(before).toContain('"DisableUseAsDirectQuerySource":true');
    datasetParameters.push({
      stringDatasetParameter: { id: 'late', name: 'late', valueType: 'SINGLE_VALUED' },
    });
    fieldFolders.late = { description: 'late', columns: [] };
    fieldFolders.sales.columns.push('late');
    columnGroups[0].geoSpatialColumnGroup.name = 'late';
    usageConfiguration.disableUseAsDirectQuerySource = false;
    ingestionWaitPolicy.waitForSpiceIngestion = false;
    expect(rendered()).toBe(before);
    // A member that cannot be copied is refused by name with the path of the value inside it.
    expect(
      () =>
        new DataSet(app, 'Loose', {
          resourceId: 'Loose',
          name: 'Loose',
          dataSource: source,
          table: orders,
          fieldFolders: { f: { columns: [], fn: () => 1 } } as never,
        }),
    ).toThrow(
      /Loose: fieldFolders must be plain data \(objects, arrays and scalars\); fieldFolders: \$\.f\.fn is a function/,
    );
    expect(app.node.tryFindChild('Loose')).toBeUndefined();
  });
  it('renders the table and the raw physical table it checked: a column pushed or an arn changed afterwards changes nothing', () => {
    const { app, source } = fixture();
    const table: TableSchema = structuredClone(orders);
    const ds = new DataSet(app, 'Frozen', {
      resourceId: 'Frozen',
      name: 'Frozen',
      dataSource: source,
      table,
    });
    const before = JSON.stringify(ds.toCliInput(CliOperation.CREATE));
    const columnCount = ds.inputColumns().length;
    // A second column with an Id one already has would have been refused at construction; pushed afterwards it must not be
    // written into the request either.
    table.columns.push({ name: 'amount', qsType: QsType.DECIMAL });
    (table as { name: string }).name = 'renamed';
    expect(JSON.stringify(ds.toCliInput(CliOperation.CREATE))).toBe(before);
    expect(ds.inputColumns()).toHaveLength(columnCount);
    expect(ds.outputColumns()).toHaveLength(columnCount);
    // The refusal itself still fires at construction for the same shape.
    expect(
      () =>
        new DataSet(app, 'Twice', {
          resourceId: 'Twice',
          name: 'Twice',
          dataSource: source,
          table: { ...orders, columns: [...orders.columns, orders.columns[1]] },
        }),
    ).toThrow(/both map to the InputColumn Id/);
    expect(app.node.tryFindChild('Twice')).toBeUndefined();
    // The raw physical table: its data source arn was compared with dataSource at construction, so changing it afterwards must
    // not name a different source in the body.
    const raw = {
      customSql: {
        dataSourceArn: source.arn,
        name: 'q',
        sqlQuery: 'select 1',
        columns: [{ name: 'a', type: 'STRING' }],
      },
    };
    const rawSet = new DataSet(app, 'Raw', {
      resourceId: 'Raw',
      name: 'Raw',
      dataSource: source,
      physicalTable: raw as never,
    });
    const rawBefore = JSON.stringify(rawSet.toCliInput(CliOperation.CREATE));
    raw.customSql.dataSourceArn = 'arn:aws:quicksight:us-east-1:123456789012:datasource/Other';
    raw.customSql.columns.push({ name: 'b', type: 'STRING' });
    expect(JSON.stringify(rawSet.toCliInput(CliOperation.CREATE))).toBe(rawBefore);
    // A table that cannot be copied is refused by name and leaves no node.
    expect(
      () =>
        new DataSet(app, 'Loose', {
          resourceId: 'Loose',
          name: 'Loose',
          dataSource: source,
          table: { name: 'orders', columns: [], extra: () => 1 } as never,
        }),
    ).toThrow('Loose: table must be plain data (objects, arrays and scalars)');
    expect(app.node.tryFindChild('Loose')).toBeUndefined();
  });
});

describe('DataSet snapshots follow the plain-data rule', () => {
  class Flags {
    get disableUseAsDirectQuerySource(): boolean {
      return true;
    }
  }
  class GetterTable {
    public readonly name = 'orders';
    get columns(): Array<{ name: string; qsType: QsType }> {
      return [{ name: 'amount', qsType: QsType.DECIMAL }];
    }
  }
  const build = (app: QuickSightApp, source: DataSource, id: string, extra: object) =>
    new DataSet(app, id, {
      resourceId: id,
      name: id,
      dataSource: source,
      table: orders,
      ...extra,
    } as never);

  it('refuses a class instance with prototype getters by name, where a copy would render it as {}', () => {
    const { app, source } = fixture();
    expect(() => build(app, source, 'Flagged', { usageConfiguration: new Flags() })).toThrow(
      /Flagged: usageConfiguration must be plain data \(objects, arrays and scalars\); usageConfiguration: \$ is an instance of Flags/,
    );
    expect(app.node.tryFindChild('Flagged')).toBeUndefined();
  });
  it('refuses a table that is a class instance with a getter for its columns, with no bare TypeError', () => {
    const { app, source } = fixture();
    expect(() => build(app, source, 'GetterTable', { table: new GetterTable() })).toThrow(
      /GetterTable: table must be plain data \(objects, arrays and scalars\); table: \$ is an instance of GetterTable/,
    );
    expect(app.node.tryFindChild('GetterTable')).toBeUndefined();
  });
  it('refuses a Date two levels deep', () => {
    const { app, source } = fixture();
    expect(() =>
      build(app, source, 'Dated', { fieldFolders: { f: { columns: [], when: new Date(0) } } }),
    ).toThrow(
      /Dated: fieldFolders must be plain data .*fieldFolders: \$\.f\.when is an instance of Date/,
    );
    expect(app.node.tryFindChild('Dated')).toBeUndefined();
  });
});

describe('DataSet judges a plain dataSourceArn by shape', () => {
  const foreign = 'arn:aws:s3:::datasource/Warehouse';
  const raw = (arn: string) =>
    ({
      customSql: {
        dataSourceArn: arn,
        name: 'q',
        sqlQuery: 'select 1',
        columns: [{ name: 'a', type: 'STRING' }],
      },
    }) as never;
  it('refuses another service arn beside a matching physicalTable, with and without an identity', () => {
    const { app } = fixture();
    const bare = new QuickSightApp({});
    for (const [scope, id] of [
      [app, 'WithIdentity'],
      [bare, 'NoIdentity'],
    ] as const) {
      expect(
        () =>
          new DataSet(scope, id, {
            resourceId: id,
            name: id,
            dataSourceArn: foreign,
            physicalTable: raw(foreign),
          }),
      ).toThrow(`${id}: dataSourceArn ${foreign} is not a data source arn`);
      expect(scope.node.tryFindChild(id)).toBeUndefined();
    }
  });
  it('refuses it beside a table too, where no physicalTable gives a second arn to compare', () => {
    const { app } = fixture();
    expect(
      () =>
        new DataSet(app, 'WithTable', {
          resourceId: 'WithTable',
          name: 'WithTable',
          dataSourceArn: foreign,
          table: orders,
        }),
    ).toThrow(`WithTable: dataSourceArn ${foreign} is not a data source arn`);
    expect(app.node.tryFindChild('WithTable')).toBeUndefined();
  });
  it('refuses a plain physicalTable arn of another service beside a real dataSource', () => {
    const { app, source } = fixture();
    expect(
      () =>
        new DataSet(app, 'RawForeign', {
          resourceId: 'RawForeign',
          name: 'RawForeign',
          dataSource: source,
          physicalTable: raw(foreign),
        }),
    ).toThrow(`RawForeign: physicalTable dataSourceArn ${foreign} is not a data source arn`);
  });
  it('still accepts a real plain arn beside a matching physicalTable', () => {
    const { app } = fixture();
    const real = 'arn:aws:quicksight:us-east-1:123456789012:datasource/Warehouse';
    expect(
      () =>
        new DataSet(app, 'Real', {
          resourceId: 'Real',
          name: 'Real',
          dataSourceArn: real,
          physicalTable: raw(real),
        }),
    ).not.toThrow();
  });
  it('refuses a dataSourceArn that is no string, by name and without a node left behind', () => {
    const { app } = fixture();
    for (const [id, bad] of [
      ['NumberArn', 7],
      ['ObjectArn', {}],
    ] as const) {
      expect(
        () =>
          new DataSet(app, id, {
            resourceId: id,
            name: id,
            dataSourceArn: bad as never,
            table: orders,
          }),
      ).toThrow(`${id}: dataSourceArn must be a string`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
  });
});

describe('DataSet hands out copies of its columns', () => {
  it('outputColumns() of a table: editing what was returned changes nothing that renders', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'Copies', {
      resourceId: 'Copies',
      name: 'Copies',
      dataSource: source,
      table: orders,
    });
    const before = JSON.stringify(ds.toCliInput(CliOperation.CREATE));
    const columns = ds.outputColumns();
    (columns[1] as { name: string }).name = columns[0].name;
    columns.pop();
    expect(JSON.stringify(ds.toCliInput(CliOperation.CREATE))).toBe(before);
    expect(ds.outputColumns().map((c) => c.name)).toEqual(orders.columns.map((c) => c.name));
  });
  it('inputColumns() of a raw physicalTable: editing what was returned changes nothing that renders', () => {
    const { app, source } = fixture();
    const ds = new DataSet(app, 'RawCopies', {
      resourceId: 'RawCopies',
      name: 'RawCopies',
      dataSource: source,
      physicalTable: {
        customSql: {
          dataSourceArn: source.arn,
          name: 'q',
          sqlQuery: 'select 1',
          columns: [{ name: 'a', type: 'STRING' }],
        },
      } as never,
    });
    const before = JSON.stringify(ds.toCliInput(CliOperation.CREATE));
    (ds.inputColumns()[0] as { name: string }).name = 'changed';
    expect(JSON.stringify(ds.toCliInput(CliOperation.CREATE))).toBe(before);
    expect(ds.inputColumns()[0].name).toBe('a');
  });
});

describe('DataSet checks the kind of what it is bound to and what a mode can use', () => {
  const parentChain = (dataSet: unknown): IDataPrep =>
    ({
      version: DataPrepVersion.V3,
      requiresSpice: false,
      toDataSetProperties: () => ({}),
      sources: { s: {} },
      parentDataSets: { s: { dataSet } },
    }) as unknown as IDataPrep;
  it('refuses a parent that is not a DataSet construct, a Theme and a null included', () => {
    const { app } = fixture();
    const theme = new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    for (const [id, bad] of [
      ['ThemeParent', theme],
      ['NullParent', null],
      ['PlainParent', {}],
    ] as const) {
      expect(
        () =>
          new DataSet(app, id, {
            resourceId: id,
            name: id,
            dataPrep: parentChain(bad),
          }),
      ).toThrow(`${id}: dataPrep parentDataSets["s"].dataSet must be a DataSet construct`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
  });
  it('refuses a parent entry that is not an object by name, and leaves no node in the tree', () => {
    const { app } = fixture();
    for (const [id, bad] of [
      ['NullEntry', null],
      ['StringEntry', 'not-a-parent'],
    ] as const) {
      const dataPrep = {
        version: DataPrepVersion.V3,
        requiresSpice: false,
        toDataSetProperties: () => ({}),
        sources: { s: {} },
        parentDataSets: { s: bad },
      } as unknown as IDataPrep;
      expect(() => new DataSet(app, id, { resourceId: id, name: id, dataPrep })).toThrow(
        `${id}: dataPrep parentDataSets["s"] must be an object`,
      );
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
  });
  it('refuses a source entry that is not a plain object, and a parent entry that is an array or gives neither dataSet nor dataSetArn', () => {
    const { app } = fixture();
    const chain = (sources: unknown, parentDataSets: unknown = {}): IDataPrep =>
      ({
        version: DataPrepVersion.V3,
        requiresSpice: false,
        toDataSetProperties: () => ({}),
        sources,
        parentDataSets,
      }) as unknown as IDataPrep;
    for (const [id, bad] of [
      ['NullSource', null],
      ['StringSource', 'not-a-source'],
      ['ArraySource', []],
    ] as const) {
      expect(
        () => new DataSet(app, id, { resourceId: id, name: id, dataPrep: chain({ s: bad }) }),
      ).toThrow(`${id}: dataPrep sources["s"] must be an object`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    const bothParent = new DataSet(app, 'BothParentSet', {
      resourceId: 'BothParentSet',
      name: 'BothParentSet',
      dataSource: new DataSource(app, 'BothSource', {
        resourceId: 'BothSource',
        name: 'BothSource',
        typeProp: 'REDSHIFT',
      }),
      table: orders,
    });
    for (const [id, bad, message] of [
      ['ArrayParent', [], 'parentDataSets["s"] must be an object'],
      ['EmptyParent', {}, 'parentDataSets["s"] gives neither dataSet: nor dataSetArn:'],
      [
        'BothParent',
        { dataSet: bothParent, dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/p' },
        'parentDataSets["s"] gives both dataSet: and dataSetArn:; give exactly one',
      ],
      [
        'EmptyArnParent',
        { dataSetArn: '' },
        'parentDataSets["s"].dataSetArn must be a non-empty string',
      ],
      [
        'NumberArnParent',
        { dataSetArn: 5 },
        'parentDataSets["s"].dataSetArn must be a non-empty string',
      ],
    ] as const) {
      expect(
        () =>
          new DataSet(app, id, {
            resourceId: id,
            name: id,
            dataPrep: chain({ s: {} }, { s: bad }),
          }),
      ).toThrow(`${id}: dataPrep ${message}`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    // An external parent (an arn only) and an empty source entry are the shapes a parent-only chain carries.
    expect(
      () =>
        new DataSet(app, 'ExternalParent', {
          resourceId: 'ExternalParent',
          name: 'ExternalParent',
          dataPrep: chain(
            { s: {} },
            { s: { dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/x' } },
          ),
        }),
    ).not.toThrow();
  });
  it('refuses an ingestionWaitPolicy given with DIRECT_QUERY, where the policy would be dropped', () => {
    const { app, source } = fixture();
    expect(
      () =>
        new DataSet(app, 'LiveWait', {
          resourceId: 'LiveWait',
          name: 'LiveWait',
          dataSource: source,
          table: orders,
          importMode: 'DIRECT_QUERY',
          ingestionWaitPolicy: { waitForSpiceIngestion: true },
        }),
    ).toThrow('LiveWait: ingestionWaitPolicy needs importMode SPICE');
    expect(app.node.tryFindChild('LiveWait')).toBeUndefined();
    expect(
      () =>
        new DataSet(app, 'SpiceWait', {
          resourceId: 'SpiceWait',
          name: 'SpiceWait',
          dataSource: source,
          table: orders,
          ingestionWaitPolicy: { waitForSpiceIngestion: true },
        }),
    ).not.toThrow();
  });
});
