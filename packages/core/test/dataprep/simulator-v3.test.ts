// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType, RuleSeverity } from '../../src';
import type { DataSet } from '../../src/constructs/data-set';
import { DataPrepVersion, IDataPrep } from '../../src/dataprep/contract';
import { StepRefusal } from '../../src/dataprep/refusal';
import { SchemaState } from '../../src/dataprep/schema-state';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { JoinType } from '../../src/dataprep/v2/join';
import { DataPrepV3 } from '../../src/dataprep/v3/dataprep-v3';
import {
  AGGREGATE_BACKING,
  AggregateResultTypes,
  applyAggregate,
} from '../../src/dataprep/v3/rules/aggregate';
import { DataPrepChecks } from '../../src/dataprep/v3/rules/dataset-fields';
import type { AggregateStep } from '../../src/dataprep/v3/steps/aggregate';
import { BinaryOp, BinaryOperator, Field, Lit, TypeInference } from '../../src/expr';
import {
  ColumnDataType,
  DataPrepSimpleAggregationFunctionType,
  InputColumnDataType,
} from '../../src/generated';

const sales = {
  name: 'orders',
  columns: [
    { name: 'region_key', qsType: QsType.STRING },
    { name: 'units', qsType: QsType.INTEGER },
    { name: 'active', qsType: QsType.BOOLEAN },
  ],
};
const lookup = {
  name: 'lookup',
  columns: [
    { name: 'lookup_key', qsType: QsType.STRING },
    { name: 'units', qsType: QsType.INTEGER },
  ],
};
const sim = new DataPrepSimulator();
const base = () =>
  DataPrepV3.builder()
    .physicalTable('main', 'main')
    .importStep({ id: 'step-1-import', sourceTableId: 'main' });
/** The options a caller with two physical sources passes: the input binds to the source whose physicalTableId is `main`. */
const twoSources = { sources: { lookup }, inputSource: 'main' };
const arn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/p';
const keyColumn = { name: 'pk', typeProp: InputColumnDataType.STRING, id: 'pk' };
const lookupJoin = {
  source: 'm',
  right: 'l',
  joinType: JoinType.LEFT,
  on: [{ left: 'region_key', right: 'lookup_key' }],
  rightOverrides: [{ sourceColumnName: 'units', outputColumnName: 'lookup_units' }],
};
const two = () =>
  DataPrepV3.builder()
    .physicalTable('main', 'main')
    .physicalTable('lookup', 'lookup')
    .importStep({ id: 'm', sourceTableId: 'main' })
    .importStep({ id: 'l', sourceTableId: 'lookup' });

describe('DataPrepSimulator over v3', () => {
  it('imports the input schema with boolean promotion and walks a linear chain', () => {
    const prep = base()
      .castColumnTypesStep({
        casts: [{ columnName: 'units', newColumnType: ColumnDataType.DECIMAL }],
      })
      .renameColumnsStep({ renames: [{ columnName: 'units', newColumnName: 'Units' }] })
      .createColumnsStep({
        columns: [
          {
            name: 'Double',
            expr: new BinaryOp(BinaryOperator.MUL, new Field('Units'), Lit.numValue(2)),
          },
        ],
      })
      .filtersStep({ filters: [{ conditionExpression: '{Units} > 0' }] })
      .projectStep({ columns: ['Units', 'Double'] })
      .toDataPrep();
    const r = sim.run(sales, prep);
    expect(r.findings).toEqual([]);
    expect(r.schema).toEqual([
      { name: 'Units', qsType: QsType.DECIMAL },
      { name: 'Double', qsType: QsType.DECIMAL },
    ]);
  });

  it('a refusal names the v3 step id', () => {
    const r = sim.run(
      sales,
      base()
        .renameColumnsStep({ renames: [{ columnName: 'nope', newColumnName: 'x' }] })
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-001',
      path: 'dataprep/step-2-rename-columns',
    });
    expect(r.refusedAt).toMatchObject({
      stepIndex: 1,
      stepId: 'step-2-rename-columns',
      kind: 'RenameColumns',
      ruleId: 'CFQ-DATAPREP-001',
    });
    expect(r.findings[0].path).toBe(`dataprep/${r.refusedAt!.stepId}`);
  });

  it('a second physical source takes its schema from options.sources and a parent source from its InputColumns; the input binds to options.inputSource', () => {
    const prep = DataPrepV3.builder()
      .physicalTable('main', 'main')
      .physicalTable('lookup', 'lookup')
      .parentDataSet('parent', { dataSetArn: arn, inputColumns: [keyColumn] })
      .importStep({ id: 'm', sourceTableId: 'main' })
      .importStep({ id: 'l', sourceTableId: 'lookup' })
      .importStep({ id: 'p', sourceTableId: 'parent' })
      .joinStep(lookupJoin)
      .joinStep({
        right: 'p',
        joinType: JoinType.LEFT,
        on: [{ left: 'region_key', right: 'pk' }],
      })
      .toDataPrep();
    const r = sim.run(sales, prep, twoSources);
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toEqual([
      'region_key',
      'units',
      'active',
      'lookup_key',
      'lookup_units',
      'pk',
    ]);
    expect(sim.run(sales, prep, { inputSource: 'main' }).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-014',
      path: 'dataprep/l',
    });
    expect(sim.run(sales, prep, { sources: { lookup } }).refusedAt).toMatchObject({
      stepIndex: -1,
      stepId: 'chain',
      kind: 'chain',
      ruleId: 'CFQ-DATAPREP-014',
    });
    expect(sim.run(sales, prep, { sources: { lookup } }).findings[0].message).toContain(
      'inputSource',
    );
    expect(
      sim.run(sales, prep, { sources: { lookup }, inputSource: 'nope' }).refusedAt,
    ).toMatchObject({
      stepIndex: -1,
      stepId: 'chain',
      kind: 'chain',
      ruleId: 'CFQ-DATAPREP-014',
    });
    expect(
      sim.run(sales, prep, { sources: { lookup }, inputSource: 'nope' }).findings[0].path,
    ).toBe('dataprep/chain');
  });

  it('inputSource is matched on the physicalTableId of exactly one physical source, never on a SourceTableMap key; a miss refuses the chain at stepIndex -1 with stepId chain; with no physical source it is unbound and never refused', () => {
    const keyed = DataPrepV3.builder()
      .physicalTable('orders', 'main')
      .physicalTable('lookup-src', 'lookup')
      .importStep({ id: 'm', sourceTableId: 'orders' })
      .importStep({ id: 'l', sourceTableId: 'lookup-src' })
      .joinStep(lookupJoin)
      .toDataPrep();
    const bound = sim.run(sales, keyed, { sources: { 'lookup-src': lookup }, inputSource: 'main' });
    expect(bound.findings).toEqual([]);
    expect(bound.schema.map((c) => c.name)).toEqual([
      'region_key',
      'units',
      'active',
      'lookup_key',
      'lookup_units',
    ]);
    const byKey = sim.run(sales, keyed, {
      sources: { 'lookup-src': lookup },
      inputSource: 'orders',
    });
    expect(byKey.refusedAt).toEqual({
      stepIndex: -1,
      stepId: 'chain',
      kind: 'chain',
      ruleId: 'CFQ-DATAPREP-014',
      message: byKey.findings[0].message,
    });
    expect(byKey.findings[0].path).toBe('dataprep/chain');
    expect(byKey.findings[0].message).toContain("'orders'");
    const parentOnly = DataPrepV3.builder()
      .parentDataSet('p', { dataSetArn: arn, inputColumns: [keyColumn] })
      .importStep({ id: 'step-1-import', sourceTableId: 'p' })
      .toDataPrep();
    // A parent-only DataSet passes an empty TableSchema as `input` and no inputSource: the unbound case by absence.
    expect(sim.run({ name: 'p', columns: [] }, parentOnly).schema).toEqual([
      { name: 'pk', qsType: QsType.STRING },
    ]);
    // A detached caller may still pass inputSource on a parent-only chain; with no physical source the value is unbound, neither matched nor refused.
    const unbound = sim.run(sales, parentOnly, { inputSource: 'main' });
    expect(unbound.findings).toEqual([]);
    expect(unbound.schema).toEqual([{ name: 'pk', qsType: QsType.STRING }]);
    expect(sim.run(sales, parentOnly, { inputSource: 'p' }).findings).toEqual([]);
  });

  it('a calculated ColumnId is tracked across an aggregate and a join, so a later column that repeats it is refused (CFQ-DATAPREP-015 is chain-wide)', () => {
    const afterAggregate = base()
      .createColumnsStep({ columns: [{ name: 'Margin', expr: Lit.numValue(1) }] })
      .aggregateStep({ groupBy: ['Margin'], aggregations: [] })
      .createColumnsStep({
        columns: [{ name: 'Margin again', id: 'Margin', expr: Lit.numValue(2) }],
      })
      .toDataPrep();
    expect(sim.run(sales, afterAggregate).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-015',
      path: 'dataprep/step-4-create-columns',
    });
    const afterJoin = two()
      .createColumnsStep({
        id: 'rc',
        source: 'l',
        columns: [{ name: 'Flag', expr: Lit.numValue(1) }],
      })
      .joinStep({ ...lookupJoin, right: 'rc' })
      .createColumnsStep({
        columns: [{ name: 'Flag again', id: 'Flag', expr: Lit.numValue(2) }],
      })
      .toDataPrep();
    expect(sim.run(sales, afterJoin, twoSources).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-015',
    });
    // Each source created its own `Flag` in a different step; the union brings the two ids together.
    const afterAppend = two()
      .createColumnsStep({
        id: 'mc',
        source: 'm',
        columns: [{ name: 'Flag', expr: Lit.numValue(1) }],
      })
      .createColumnsStep({
        id: 'lc',
        source: 'l',
        columns: [{ name: 'Flag', expr: Lit.numValue(1) }],
      })
      .appendStep({
        source: 'mc',
        second: 'lc',
        appendedColumns: [
          { columnName: 'region_key', newColumnId: 'rk' },
          { columnName: 'units', newColumnId: 'u' },
          { columnName: 'active', newColumnId: 'a' },
          { columnName: 'lookup_key', newColumnId: 'lk' },
          { columnName: 'Flag', newColumnId: 'f' },
        ],
      })
      .toDataPrep();
    expect(sim.run(sales, afterAppend, twoSources).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-015',
      path: 'dataprep/step-5-append',
    });
  });

  it('a single registered physical source needs no inputSource, and a caller-supplied options.sources entry for it is never overwritten', () => {
    const prep = base()
      .projectStep({ columns: ['units'] })
      .toDataPrep();
    expect(sim.run(sales, prep).schema).toEqual([{ name: 'units', qsType: QsType.INTEGER }]);
    const typed = { name: 'main', columns: [{ name: 'units', qsType: QsType.DECIMAL }] };
    expect(sim.run(sales, prep, { sources: { main: typed } }).schema).toEqual([
      { name: 'units', qsType: QsType.DECIMAL },
    ]);
  });

  it('a parent InputColumn without an Id is refused (MEAS-4), whether a detached caller passes an inputSource on a parent-only chain or, as a parent-only DataSet does, none', () => {
    const prep = DataPrepV3.builder()
      .parentDataSet('p', {
        dataSetArn: arn,
        inputColumns: [{ name: 'pk', typeProp: InputColumnDataType.STRING }],
      })
      .importStep({ id: 'step-1-import', sourceTableId: 'p' })
      .toDataPrep();
    expect(sim.run({ name: 'p', columns: [] }, prep).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-020',
    });
    const r = sim.run(sales, prep, { inputSource: 'main' });
    expect(r.refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'step-1-import',
      kind: 'Import',
      ruleId: 'CFQ-DATAPREP-020',
    });
    expect(r.findings[0].path).toBe('dataprep/step-1-import');
  });

  it('two parent InputColumns sharing an Id are refused with CFQ-DATAPREP-020, given or derived (two names that sanitize to one id)', () => {
    const given = DataPrepV3.builder()
      .parentDataSet('p', {
        dataSetArn: arn,
        inputColumns: [
          { name: 'Unit Count', typeProp: InputColumnDataType.INTEGER, id: 'Unit-Count' },
          { name: 'Unit-Count', typeProp: InputColumnDataType.INTEGER, id: 'Unit-Count' },
        ],
      })
      .importStep({ id: 'step-1-import', sourceTableId: 'p' })
      .toDataPrep();
    const r = sim.run({ name: 'p', columns: [] }, given);
    expect(r.refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'step-1-import',
      ruleId: 'CFQ-DATAPREP-020',
    });
    expect(r.findings[0].message).toContain("'Unit-Count'");
    const parent = {
      outputColumns: () => [
        { name: 'Unit Count', qsType: QsType.INTEGER },
        { name: 'Unit-Count', qsType: QsType.INTEGER },
      ],
    } as unknown as DataSet;
    const derived = DataPrepV3.builder()
      .parentDataSet('p', { dataSet: parent })
      .importStep({ id: 'step-1-import', sourceTableId: 'p' })
      .toDataPrep();
    expect(derived.sources.p.dataSet!.inputColumns.map((c) => c.id)).toEqual([
      'Unit-Count',
      'Unit-Count',
    ]);
    expect(
      sim.run({ name: 'p', columns: [] }, derived, { inputSource: 'main' }).findings[0],
    ).toMatchObject({ ruleId: 'CFQ-DATAPREP-020' });
  });

  it('a parent column typed SEMISTRUCT is refused at its import as a type the simulator does not model (018, not a shape error), and a BIT parent column imports as BIT', () => {
    const chain = (type: InputColumnDataType) =>
      DataPrepV3.builder()
        .parentDataSet('p', {
          dataSetArn: arn,
          inputColumns: [{ name: 'pk', typeProp: type, id: 'pk' }],
        })
        .importStep({ id: 'step-1-import', sourceTableId: 'p' })
        .toDataPrep();
    const refused = sim.run({ name: 'p', columns: [] }, chain(InputColumnDataType.SEMISTRUCT));
    expect(refused.refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'step-1-import',
      ruleId: 'CFQ-DATAPREP-018',
    });
    expect(refused.findings[0].message).toContain("'pk'");
    expect(refused.findings[0].message).toContain('SEMISTRUCT');
    expect(refused.findings[0].message).toContain('does not model');
    const bit = sim.run({ name: 'p', columns: [] }, chain(InputColumnDataType.BIT));
    expect(bit.findings).toEqual([]);
    expect(bit.schema).toEqual([{ name: 'pk', qsType: QsType.BIT }]);
  });

  it('a dataSetArn parent recorded without inputColumns (admitted by the builder, lowered to an empty InputColumns list) is refused as a refusal of the chain, CFQ-DATAPREP-014 at stepIndex -1 with stepId chain, before the walk and never read as an empty table', () => {
    const prep = DataPrepV3.builder()
      .parentDataSet('p', { dataSetArn: arn })
      .importStep({ id: 'step-1-import', sourceTableId: 'p' })
      .toDataPrep();
    const r = sim.run({ name: 'p', columns: [] }, prep);
    expect(r.refusedAt).toEqual({
      stepIndex: -1,
      stepId: 'chain',
      kind: 'chain',
      ruleId: 'CFQ-DATAPREP-014',
      message: r.findings[0].message,
    });
    expect(r.findings[0].path).toBe('dataprep/chain');
    expect(r.findings[0].message).toContain('inputColumns');
    expect(r.findings[0].message).toContain("'p'");
    expect(r.schema).toEqual([]);
  });

  it('the v3 step site and the chain-level 014 sites (inputSource, an empty parent InputColumns list) end findings with the matching ERROR finding and nothing follows it', () => {
    // The join reads both imports: a chain whose two imports are read by nothing would be two sinks, which toDataPrep() refuses. The chain-level refusals below are judged before any step runs.
    const joined = two().joinStep(lookupJoin).toDataPrep();
    const emptyParent = DataPrepV3.builder()
      .parentDataSet('p', { dataSetArn: arn })
      .importStep({ id: 'step-1-import', sourceTableId: 'p' })
      .toDataPrep();
    const sites = [
      sim.run(
        sales,
        base()
          .renameColumnsStep({ renames: [{ columnName: 'nope', newColumnName: 'x' }] })
          .toDataPrep(),
      ),
      sim.run(sales, joined, { sources: { lookup } }),
      sim.run(sales, joined, { sources: { lookup }, inputSource: 'nope' }),
      sim.run({ name: 'p', columns: [] }, emptyParent),
    ];
    for (const r of sites) {
      const at = r.refusedAt!;
      expect(r.findings[r.findings.length - 1]).toEqual({
        ruleId: at.ruleId,
        severity: RuleSeverity.ERROR,
        path: `dataprep/${at.stepId}`,
        message: at.message,
      });
    }
    expect(
      sites.map((r) => [r.refusedAt!.stepIndex, r.refusedAt!.stepId, r.refusedAt!.ruleId]),
    ).toEqual([
      [1, 'step-2-rename-columns', 'CFQ-DATAPREP-001'],
      [-1, 'chain', 'CFQ-DATAPREP-014'],
      [-1, 'chain', 'CFQ-DATAPREP-014'],
      [-1, 'chain', 'CFQ-DATAPREP-014'],
    ]);
  });

  it('join: a right column that repeats a left name without an override is refused (MEAS-6); key types must match (MEAS-5); OnClause names the source column of an override (MEAS-6e)', () => {
    const dup = two()
      .joinStep({ ...lookupJoin, rightOverrides: undefined })
      .toDataPrep();
    expect(sim.run(sales, dup, twoSources).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-003',
    });
    const mismatch = two()
      .joinStep({
        ...lookupJoin,
        on: [{ left: 'units', right: 'lookup_key' }],
        rightOverrides: [{ sourceColumnName: 'units', outputColumnName: 'u2' }],
      })
      .toDataPrep();
    expect(sim.run(sales, mismatch, twoSources).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-013',
    });
    const badOverride = two()
      .joinStep({
        ...lookupJoin,
        rightOverrides: [{ sourceColumnName: 'nope', outputColumnName: 'x' }],
      })
      .toDataPrep();
    expect(sim.run(sales, badOverride, twoSources).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-001',
    });
    const onSource = two()
      .joinStep({
        ...lookupJoin,
        rightOverrides: [
          { sourceColumnName: 'lookup_key', outputColumnName: 'lk' },
          { sourceColumnName: 'units', outputColumnName: 'lookup_units' },
        ],
      })
      .toDataPrep();
    expect(sim.run(sales, onSource, twoSources).findings).toEqual([]);
    const onTarget = two()
      .joinStep({
        ...lookupJoin,
        on: [{ left: 'region_key', right: 'lk' }],
        rightOverrides: [
          { sourceColumnName: 'lookup_key', outputColumnName: 'lk' },
          { sourceColumnName: 'units', outputColumnName: 'lookup_units' },
        ],
      })
      .toDataPrep();
    expect(sim.run(sales, onTarget, twoSources).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-022',
    });
    expect(sim.run(sales, onTarget, twoSources).findings[0].message).toContain('MEAS-6');
    const onLeft = two()
      .joinStep({
        ...lookupJoin,
        leftOverrides: [{ sourceColumnName: 'region_key', outputColumnName: 'rk' }],
      })
      .toDataPrep();
    expect(sim.run(sales, onLeft, twoSources).findings).toEqual([]);
  });

  it('an OutputColumnNameOverride with no SourceColumnName is refused as a shape error before any rename', () => {
    const prep = two()
      .joinStep({ ...lookupJoin, rightOverrides: [{ outputColumnName: 'x' }] })
      .toDataPrep();
    const r = sim.run(sales, prep, twoSources);
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-005' });
    expect(r.findings[0].message).toContain("'x'");
  });

  it('a duplicate cast target in one step and a filters step with no condition are refused', () => {
    const dupCast = base()
      .castColumnTypesStep({
        casts: [
          { columnName: 'units', newColumnType: ColumnDataType.DECIMAL },
          { columnName: 'units', newColumnType: ColumnDataType.STRING },
        ],
      })
      .toDataPrep();
    expect(sim.run(sales, dupCast).findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-011' });
    expect(
      sim.run(sales, base().filtersStep({ filters: [] }).toDataPrep()).findings[0],
    ).toMatchObject({ ruleId: 'CFQ-DATAPREP-019' });
    expect(
      sim.run(
        sales,
        base()
          .filtersStep({ filters: [{}] })
          .toDataPrep(),
      ).findings[0],
    ).toMatchObject({ ruleId: 'CFQ-DATAPREP-019' });
  });

  it('aggregate: group-by columns keep their types; a result type comes from the table or is refused', () => {
    const agg = base()
      .aggregateStep({
        groupBy: ['region_key'],
        aggregations: [
          {
            newColumnId: 'n',
            newColumnName: 'n',
            aggregationFunction: {
              simpleAggregation: {
                functionType: DataPrepSimpleAggregationFunctionType.COUNT,
                inputColumnName: 'units',
              },
            },
          },
        ],
      })
      .toDataPrep();
    // MEAS-8 records COUNT over INTEGER, so the step simulates.
    expect(AggregateResultTypes.resultType('COUNT', QsType.INTEGER)).toBe(QsType.INTEGER);
    const r = sim.run(sales, agg);
    expect(r.findings).toEqual([]);
    expect(r.schema).toEqual([
      { name: 'region_key', qsType: QsType.STRING },
      { name: 'n', qsType: QsType.INTEGER },
    ]);
    // A function the record has an entry for, over an input type it has none for (LIST over INTEGER), is refused with 017, naming the record.
    const listed = base()
      .aggregateStep({
        groupBy: ['region_key'],
        aggregations: [
          {
            newColumnId: 'm',
            newColumnName: 'm',
            aggregationFunction: {
              listAggregation: { distinct: false, inputColumnName: 'units', separator: ',' },
            },
          },
        ],
      })
      .toDataPrep();
    const refused = sim.run(sales, listed);
    expect(refused.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-017' });
    expect(refused.findings[0].message).toContain(AGGREGATE_BACKING);
    const missing = base()
      .aggregateStep({ groupBy: ['nope'], aggregations: [] })
      .toDataPrep();
    expect(sim.run(sales, missing).findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });

  it('a percentile aggregation is read as its own function and refused as unrecorded, never as a missing input column', () => {
    const percentile = base()
      .aggregateStep({
        groupBy: ['region_key'],
        aggregations: [
          {
            newColumnId: 'p',
            newColumnName: 'p',
            aggregationFunction: {
              percentileAggregation: { inputColumnName: 'units', percentileValue: 50 },
            },
          },
        ],
      })
      .toDataPrep();
    const r = sim.run(sales, percentile);
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-017' });
    expect(r.findings[0].message).toContain('PERCENTILE');
  });

  it('append: output is the appended columns; a name in neither source or typed differently is refused', () => {
    const chain = (cols: { columnName: string; newColumnId: string }[]) =>
      two().appendStep({ source: 'm', second: 'l', appendedColumns: cols }).toDataPrep();
    const ok = sim.run(
      sales,
      chain([
        { columnName: 'units', newColumnId: 'u' },
        { columnName: 'region_key', newColumnId: 'rk' },
        { columnName: 'active', newColumnId: 'a' },
        { columnName: 'lookup_key', newColumnId: 'lk' },
      ]),
      twoSources,
    );
    expect(ok.findings).toEqual([]);
    expect(ok.schema.map((c) => c.name)).toEqual(['units', 'region_key', 'active', 'lookup_key']);
    expect(
      sim.run(sales, chain([{ columnName: 'nope', newColumnId: 'x' }]), twoSources).findings[0],
    ).toMatchObject({ ruleId: 'CFQ-DATAPREP-021' });
    const typed = { name: 'lookup', columns: [{ name: 'units', qsType: QsType.STRING }] };
    expect(
      sim.run(
        sales,
        chain([
          { columnName: 'units', newColumnId: 'u' },
          { columnName: 'region_key', newColumnId: 'rk' },
          { columnName: 'active', newColumnId: 'a' },
        ]),
        { sources: { lookup: typed }, inputSource: 'main' },
      ).findings[0],
    ).toMatchObject({ ruleId: 'CFQ-DATAPREP-021' });
    const partial = sim.run(sales, chain([{ columnName: 'units', newColumnId: 'u' }]), twoSources);
    expect(partial.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-021' });
    expect(partial.findings[0].message).toContain('MEAS-8');
  });

  describe('join on keys that share a name on both sides', () => {
    const orders = {
      name: 'orders',
      columns: [
        { name: 'customer_id', qsType: QsType.STRING },
        { name: 'units', qsType: QsType.INTEGER },
      ],
    };
    const customers = {
      name: 'customers',
      columns: [
        { name: 'customer_id', qsType: QsType.STRING },
        { name: 'tier', qsType: QsType.STRING },
      ],
    };
    const opts = { sources: { lookup: customers }, inputSource: 'main' };
    const sameKey = { source: 'm', right: 'l', joinType: JoinType.LEFT };

    it('is written by renaming the key on one operand BEFORE the join, and then simulates', () => {
      const prep = two()
        .renameColumnsStep({
          id: 'r',
          source: 'l',
          renames: [{ columnName: 'customer_id', newColumnName: 'cust_id' }],
        })
        .joinStep({
          ...sameKey,
          right: 'r',
          on: [{ left: 'customer_id', right: 'cust_id' }],
        })
        .toDataPrep();
      const r = sim.run(orders, prep, opts);
      expect(r.findings).toEqual([]);
      expect(r.schema.map((c) => c.name)).toEqual(['customer_id', 'units', 'cust_id', 'tier']);
    });

    it('with no rename reads CFQ-DATAPREP-003 and names the rename-before-the-join remedy, never "rename after"', () => {
      const prep = two()
        .joinStep({ ...sameKey, on: [{ left: 'customer_id', right: 'customer_id' }] })
        .toDataPrep();
      const r = sim.run(orders, prep, opts);
      expect(r.refusedAt).toMatchObject({ ruleId: 'CFQ-DATAPREP-003' });
      const message = r.findings[0].message;
      expect(message).toContain("ON column 'customer_id'");
      expect(message).toContain('RenameColumnsStep on one operand before the join');
      expect(message).toContain('OutputColumnNameOverride on the ON column of one operand');
      expect(message).not.toContain('non-ON column');
      expect(message).not.toContain('rename after');
    });

    it('a duplicate that is not an ON column keeps the override remedy', () => {
      const withUnits = {
        name: 'customers',
        columns: [
          { name: 'customer_id', qsType: QsType.STRING },
          { name: 'units', qsType: QsType.INTEGER },
        ],
      };
      const prep = two()
        .renameColumnsStep({
          id: 'r',
          source: 'l',
          renames: [{ columnName: 'customer_id', newColumnName: 'cust_id' }],
        })
        .joinStep({ ...sameKey, right: 'r', on: [{ left: 'customer_id', right: 'cust_id' }] })
        .toDataPrep();
      const r = sim.run(orders, prep, { sources: { lookup: withUnits }, inputSource: 'main' });
      expect(r.refusedAt).toMatchObject({ ruleId: 'CFQ-DATAPREP-003' });
      expect(r.findings[0].message).toContain("column 'units' is on both sides");
      expect(r.findings[0].message).toContain('add an OutputColumnNameOverride on one side');
      expect(r.findings[0].message).not.toContain('ON column');
    });

    it('an override on an ON column is accepted when OnClause names the source column (MEAS-6e), and refused when it names the output name', () => {
      const bySource = two()
        .joinStep({
          ...sameKey,
          on: [{ left: 'customer_id', right: 'customer_id' }],
          leftOverrides: [{ sourceColumnName: 'customer_id', outputColumnName: 'cid' }],
        })
        .toDataPrep();
      const accepted = sim.run(orders, bySource, opts);
      expect(accepted.findings).toEqual([]);
      expect(accepted.schema.map((c) => c.name)).toEqual(['cid', 'units', 'customer_id', 'tier']);
      const byOutput = two()
        .joinStep({
          ...sameKey,
          on: [{ left: 'cid', right: 'customer_id' }],
          leftOverrides: [{ sourceColumnName: 'customer_id', outputColumnName: 'cid' }],
        })
        .toDataPrep();
      const r = sim.run(orders, byOutput, opts);
      expect(r.refusedAt).toMatchObject({ ruleId: 'CFQ-DATAPREP-022' });
      expect(r.findings[0].message).toContain("'customer_id'");
    });
  });

  it('the CFQ-DATAPREP-021 row states what the rule refuses: a column in neither source, a type difference, a source column not listed', () => {
    const row = DataPrepChecks.DATAPREP_RULE_ROWS.find((r) => r.id === 'CFQ-DATAPREP-021')!;
    expect(row.summary).toContain('in neither source');
    expect(row.summary).toContain('typed differently');
    expect(row.summary).toContain('not listed in AppendedColumns');
    expect(row.summary).not.toContain('missing from one source');
  });

  describe('aggregate rule: exactly one variant, read as one', () => {
    const ctx = { step: 'agg', parameters: [], inference: new TypeInference() };
    const stepWith = (fn: Record<string, unknown>) =>
      ({
        spec: {
          alias: 'agg',
          source: { transformOperationId: 'in' },
          groupByColumnNames: [],
          aggregations: [{ newColumnId: 'n', newColumnName: 'n', aggregationFunction: fn }],
        },
      }) as unknown as AggregateStep;
    const refusalOf = (fn: Record<string, unknown>): StepRefusal => {
      try {
        applyAggregate(stepWith(fn), SchemaState.fromColumns(sales.columns, 'in'), ctx);
      } catch (e) {
        return e as StepRefusal;
      }
      throw new Error('the aggregation was not refused');
    };
    const list = { inputColumnName: 'region_key', separator: ',' };
    const percentile = { inputColumnName: 'units', percentileValue: 50 };
    const simple = {
      inputColumnName: 'units',
      functionType: DataPrepSimpleAggregationFunctionType.SUM,
    };

    it('list and percentile together are refused with 005, naming the count', () => {
      const e = refusalOf({ listAggregation: list, percentileAggregation: percentile });
      expect(e.ruleId).toBe('CFQ-DATAPREP-005');
      expect(e.detail).toContain('sets exactly one');
      expect(e.detail).toContain('this one sets 2');
    });

    it('simple with another variant is refused with 005 rather than simple winning', () => {
      expect(refusalOf({ simpleAggregation: simple, listAggregation: list }).ruleId).toBe(
        'CFQ-DATAPREP-005',
      );
      expect(
        refusalOf({ simpleAggregation: simple, percentileAggregation: percentile }).ruleId,
      ).toBe('CFQ-DATAPREP-005');
    });

    it('no variant is refused with 005', () => {
      const e = refusalOf({});
      expect(e.ruleId).toBe('CFQ-DATAPREP-005');
      expect(e.detail).toContain('this one sets 0');
    });

    it('each variant alone reads its own input column and its own function (the unrecorded table then refuses it with 017 naming that function)', () => {
      const s = refusalOf({
        simpleAggregation: {
          ...simple,
          functionType: DataPrepSimpleAggregationFunctionType.MEDIAN,
        },
      });
      expect([s.ruleId, s.detail]).toEqual([
        'CFQ-DATAPREP-017',
        expect.stringContaining('MEDIAN over INTEGER'),
      ]);
      const p = refusalOf({ percentileAggregation: percentile });
      expect([p.ruleId, p.detail]).toEqual([
        'CFQ-DATAPREP-017',
        expect.stringContaining('PERCENTILE over INTEGER'),
      ]);
      const l = refusalOf({ listAggregation: { ...list, inputColumnName: 'units' } });
      expect([l.ruleId, l.detail]).toEqual([
        'CFQ-DATAPREP-017',
        expect.stringContaining('LIST over INTEGER'),
      ]);
    });

    it('a variant whose input column is missing is 001 for that variant', () => {
      expect(
        refusalOf({ percentileAggregation: { ...percentile, inputColumnName: 'nope' } }).ruleId,
      ).toBe('CFQ-DATAPREP-001');
    });
  });

  it('a foreign object that only claims version V3 is refused with the full 016 record at dataprep/chain, and the refusal is the last finding', () => {
    const foreign: IDataPrep = {
      version: DataPrepVersion.V3,
      requiresSpice: false,
      toDataSetProperties: () => ({}),
    };
    const r = sim.run(sales, foreign);
    expect(r.schema).toEqual([]);
    expect(r.refusedAt).toEqual({
      stepIndex: -1,
      stepId: 'chain',
      kind: 'chain',
      ruleId: 'CFQ-DATAPREP-016',
      message: r.findings[0].message,
    });
    expect(r.refusedAt!.message).toContain("version '");
    expect(r.findings).toHaveLength(1);
    expect(r.findings[r.findings.length - 1]).toEqual({
      ruleId: 'CFQ-DATAPREP-016',
      severity: RuleSeverity.ERROR,
      path: 'dataprep/chain',
      message: r.refusedAt!.message,
    });
  });

  it('pivot and unpivot are refused with no measurement record', () => {
    const pivot = base()
      .pivotStep({
        groupBy: ['region_key'],
        pivot: {
          labelColumnName: 'region_key',
          pivotedLabels: [{ labelName: 'EU', newColumnId: 'eu', newColumnName: 'EU' }],
        },
        value: {
          aggregationFunction: {
            simpleAggregation: {
              functionType: DataPrepSimpleAggregationFunctionType.SUM,
              inputColumnName: 'units',
            },
          },
        },
      })
      .toDataPrep();
    expect(sim.run(sales, pivot).findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-018' });
    const unpivot = base()
      .unpivotStep({
        columns: [{ columnName: 'units', newValue: 'units' }],
        labelColumn: 'metric',
        valueColumn: 'value',
      })
      .toDataPrep();
    expect(sim.run(sales, unpivot).findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-018' });
  });

  it('the output schema is the destination step state', () => {
    const prep = base()
      .renameColumnsStep({ renames: [{ columnName: 'units', newColumnName: 'Units' }] })
      .projectStep({ columns: ['Units', 'active'] })
      .destination('step-3-project')
      .toDataPrep();
    expect(sim.run(sales, prep).schema.map((c) => c.name)).toEqual(['Units', 'active']);
  });
});
