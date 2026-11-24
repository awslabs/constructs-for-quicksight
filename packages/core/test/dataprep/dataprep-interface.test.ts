// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import type { DataSet } from '../../src/constructs/data-set';
import { MapKeys, toApiJson } from '../../src/constructs/serialize';
import { DataPrepVersion } from '../../src/dataprep/contract';
import { fromApiJson } from '../../src/dataprep/api-json';
import { StepRefusal } from '../../src/dataprep/refusal';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { JoinType } from '../../src/dataprep/v2/join';
import { DataPrepV3 } from '../../src/dataprep/v3/dataprep-v3';
import { DataPrepV3StepKind } from '../../src/dataprep/v3/step';
import { ImportStep } from '../../src/dataprep/v3/steps/import';
import { ProjectStep } from '../../src/dataprep/v3/steps/project';
import { DataPrepStepError, InvalidDatasetIdentifierError } from '../../src/errors';
import { Raw } from '../../src/expr';
import {
  ColumnDataSubType,
  ColumnDataType,
  InputColumnDataType,
  JoinOperationType,
} from '../../src/generated';

describe('IDataPrep members', () => {
  it('v2 reports version V2, SPICE only when a cast sets SubType, and a LogicalTableMap property in API casing with its map keys untouched', () => {
    const prep = DataPrepV2.builder().rename('a', 'b').toDataPrep();
    expect(prep.version).toBe(DataPrepVersion.V2);
    expect(prep.requiresSpice).toBe(false);
    expect(prep.toDataSetProperties('t', ['a'])).toEqual({
      LogicalTableMap: {
        main: {
          Alias: 't',
          Source: { PhysicalTableId: 't' },
          DataTransforms: [{ RenameColumnOperation: { ColumnName: 'a', NewColumnName: 'b' } }],
        },
      },
    });
    const fixed = DataPrepV2.builder()
      .rawOperation({
        castColumnTypeOperation: {
          columnName: 'd',
          newColumnType: ColumnDataType.DECIMAL,
          subType: ColumnDataSubType.FIXED,
        },
      })
      .toDataPrep();
    expect(fixed.requiresSpice).toBe(true);
    const lookup = {
      name: 'lookup',
      columns: [
        { name: 'k', qsType: QsType.STRING },
        { name: 'd', qsType: QsType.DECIMAL },
      ],
    };
    const onRightSide = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup, prep: fixed }, JoinType.LEFT, [
        { left: 'a', right: 'k' },
      ])
      .toDataPrep();
    expect(onRightSide.requiresSpice).toBe(true);
  });

  it('v2 passes the main column names through to the collision renames', () => {
    const lookup = {
      name: 'lookup',
      columns: [
        { name: 'k', qsType: QsType.STRING },
        { name: 'units', qsType: QsType.INTEGER },
      ],
    };
    const props = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
        { left: 'units', right: 'units' },
      ])
      .toDataPrep()
      .toDataSetProperties('sales', ['units']);
    expect(props.LogicalTableMap.r0.DataTransforms).toEqual([
      { RenameColumnOperation: { ColumnName: 'units', NewColumnName: 'units__join_0' } },
    ]);
    expect(props.LogicalTableMap.j0.Source.JoinInstruction.OnClause).toBe(
      '{units} = {units__join_0}',
    );
  });

  it('v3 reports version V3, SPICE only when it holds Append, Aggregate, Pivot or Unpivot or a cast with SubType, and both v3 properties', () => {
    const plain = DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'step-1-import', sourceTableId: 'm' })
      .projectStep({ columns: ['a'] })
      .toDataPrep();
    expect(plain.version).toBe(DataPrepVersion.V3);
    expect(plain.requiresSpice).toBe(false);
    const props = plain.toDataSetProperties('m', ['a']);
    expect(Object.keys(props)).toEqual(['DataPrepConfiguration', 'SemanticModelConfiguration']);
    expect(props.DataPrepConfiguration.SourceTableMap).toEqual({ m: { PhysicalTableId: 'm' } });
    expect(props.DataPrepConfiguration.TransformStepMap['step-2-project']).toEqual({
      ProjectStep: {
        Alias: 'step-2-project',
        Source: { TransformOperationId: 'step-1-import' },
        ProjectedColumns: ['a'],
      },
    });
    expect(props.SemanticModelConfiguration.TableMap).toEqual({
      output: { Alias: 'step-2-project', DestinationTableId: 'output' },
    });
    const agg = DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'step-1-import', sourceTableId: 'm' })
      .aggregateStep({ groupBy: ['a'], aggregations: [] })
      .toDataPrep();
    expect(agg.requiresSpice).toBe(true);
    const fixed = DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'step-1-import', sourceTableId: 'm' })
      .castColumnTypesStep({
        casts: [
          {
            columnName: 'd',
            newColumnType: ColumnDataType.DECIMAL,
            subType: ColumnDataSubType.FIXED,
          },
        ],
      })
      .toDataPrep();
    expect(fixed.requiresSpice).toBe(true);
  });
});

describe('fromSteps', () => {
  it('v2 rebuilds from plain operation records and rejects a malformed one with its index', () => {
    const prep = DataPrepV2.fromSteps([
      { renameColumnOperation: { columnName: 'a', newColumnName: 'b' } },
      { projectOperation: { projectedColumns: ['b'] } },
    ]);
    expect(prep.steps).toHaveLength(2);
    expect(() =>
      DataPrepV2.fromSteps([
        { renameColumnOperation: { columnName: 'a', newColumnName: 'b' } },
        { castColumnTypeOperation: { columnName: 'b', newColumnType: 'BOOLEAN' as never } },
      ]),
    ).toThrow(DataPrepStepError);
    let caught: unknown;
    try {
      DataPrepV2.fromSteps([{ projectOperation: { projectedColumns: ['a', 'a'] } }]);
    } catch (e) {
      caught = e;
    }
    // causeMessage is the detail without the rule id, and the message carries the id once.
    expect(DataPrepStepError.isDataPrepStepError(caught)).toBe(true);
    expect(caught).toMatchObject({
      stepIndex: 0,
      kind: 'projectOperation',
      causeMessage: "projected column 'a' is listed twice",
    });
    expect((caught as DataPrepStepError).message).toBe(
      "step 0 (projectOperation): CFQ-DATAPREP-005 at dataprep/project-0: projected column 'a' is listed twice",
    );
    expect(DataPrepStepError.isDataPrepStepError(new Error('x'))).toBe(false);
    expect(DataPrepStepError.isDataPrepStepError(undefined)).toBe(false);
  });

  it('v2 refuses a record with zero or several members as CFQ-DATAPREP-008 at transform-<i>', () => {
    expect(() => DataPrepV2.fromSteps([{}])).toThrow(
      expect.objectContaining({
        stepIndex: 0,
        kind: 'TransformOperation',
        stepId: 'transform-0',
        ruleId: 'CFQ-DATAPREP-008',
      }),
    );
    expect(() =>
      DataPrepV2.fromSteps([
        { renameColumnOperation: { columnName: 'a', newColumnName: 'b' } },
        {
          renameColumnOperation: { columnName: 'a', newColumnName: 'b' },
          projectOperation: { projectedColumns: ['a'] },
        },
      ]),
    ).toThrow(
      'step 1 (TransformOperation): CFQ-DATAPREP-008 at dataprep/transform-1: a TransformOperation sets exactly one member; this one sets 2 (renameColumnOperation, projectOperation)',
    );
  });

  it('a refusal with no kind renders without the parenthesis, and the class carries the five members with both parent fields absent', () => {
    const noKind = new DataPrepStepError(
      -1,
      'chain',
      'CFQ-DATAPREP-014',
      'no schema is known',
      undefined,
    );
    expect(noKind.message).toBe('step -1: CFQ-DATAPREP-014 at dataprep/chain: no schema is known');
    expect(noKind.kind).toBeUndefined();
    expect(noKind).toMatchObject({
      stepIndex: -1,
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-014',
      causeMessage: 'no schema is known',
    });
    // The constructor sets no parent field and no cause: those are fromParent's alone.
    expect(noKind.parentSourceTableId).toBeUndefined();
    expect(noKind.parentConstructPath).toBeUndefined();
    expect((noKind as Error).cause).toBeUndefined();
    expect(noKind.name).toBe('DataPrepStepError');
    expect(String(noKind)).toBe(
      'DataPrepStepError: step -1: CFQ-DATAPREP-014 at dataprep/chain: no schema is known',
    );
    const withKind = new DataPrepStepError(
      1,
      'step-2-rename-columns',
      'CFQ-DATAPREP-001',
      "column 'nope' is not in the schema at this step",
      'RenameColumns',
    );
    expect(withKind.message).toBe(
      "step 1 (RenameColumns): CFQ-DATAPREP-001 at dataprep/step-2-rename-columns: column 'nope' is not in the schema at this step",
    );
  });

  it('parentDataSet() rethrows a refused bound parent through fromParent as a new error that keeps the five fields, prefixes the message, sets both parent fields and a non-enumerable cause', () => {
    const original = new DataPrepStepError(
      1,
      'step-2-rename-columns',
      'CFQ-DATAPREP-001',
      "column 'nope' is not in the schema at this step",
      'RenameColumns',
    );
    const refused = {
      node: { path: 'App/Parent' },
      outputColumns: () => {
        throw original;
      },
    } as unknown as DataSet;
    expect(() => DataPrepV3.builder().parentDataSet('parent', { dataSet: refused })).toThrow(
      DataPrepStepError,
    );
    let caught: DataPrepStepError | undefined;
    try {
      DataPrepV3.builder().parentDataSet('parent', { dataSet: refused });
    } catch (e) {
      caught = e as DataPrepStepError;
    }
    expect(DataPrepStepError.isDataPrepStepError(caught)).toBe(true);
    expect(caught).toMatchObject({
      stepIndex: 1,
      kind: 'RenameColumns',
      stepId: 'step-2-rename-columns',
      ruleId: 'CFQ-DATAPREP-001',
      causeMessage: "column 'nope' is not in the schema at this step",
    });
    expect(caught!.message).toBe(
      "parent parent (App/Parent): step 1 (RenameColumns): CFQ-DATAPREP-001 at dataprep/step-2-rename-columns: column 'nope' is not in the schema at this step",
    );
    expect(caught!.name).toBe('DataPrepStepError');
    expect(caught).not.toBe(original);
    expect(caught).toMatchObject({
      parentSourceTableId: 'parent',
      parentConstructPath: 'App/Parent',
    });
    expect((caught as Error).cause).toBe(original);
    expect(Object.getOwnPropertyDescriptor(caught, 'cause')).toMatchObject({
      enumerable: false,
      value: original,
    });
    expect(Object.keys(caught!)).not.toContain('cause');
    expect(JSON.stringify(caught)).not.toContain('"cause"');
    expect(original.message).toBe(
      "step 1 (RenameColumns): CFQ-DATAPREP-001 at dataprep/step-2-rename-columns: column 'nope' is not in the schema at this step",
    );
    expect(original.parentSourceTableId).toBeUndefined();
    // Both dataSet and inputColumns: the builder's own shape refusal, thrown before any derivation, with no prefix and no parent field.
    let both: DataPrepStepError | undefined;
    try {
      DataPrepV3.builder().parentDataSet('parent', {
        dataSet: refused,
        inputColumns: [{ name: 'k', typeProp: InputColumnDataType.STRING, id: 'k' }],
      });
    } catch (e) {
      both = e as DataPrepStepError;
    }
    expect(both).toMatchObject({
      stepIndex: -1,
      kind: 'chain',
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'give dataSet or inputColumns, not both',
    });
    expect(both!.message).toBe(
      'step -1 (chain): CFQ-DATAPREP-005 at dataprep/chain: give dataSet or inputColumns, not both',
    );
    expect(both!.parentSourceTableId).toBeUndefined();
    expect(both!.parentConstructPath).toBeUndefined();
    expect((both as Error).cause).toBeUndefined();
    // A bound parent that exposes no columns: the builder's own refusal with its own cause, no prefix.
    const empty = { node: { path: 'App/Empty' }, outputColumns: () => [] } as unknown as DataSet;
    let none: DataPrepStepError | undefined;
    try {
      DataPrepV3.builder().parentDataSet('empty-src', { dataSet: empty });
    } catch (e) {
      none = e as DataPrepStepError;
    }
    expect(none).toMatchObject({
      stepIndex: -1,
      kind: 'chain',
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-014',
      causeMessage: 'parent empty-src (App/Empty) exposes no columns',
    });
    expect(none!.message).toBe(
      'step -1 (chain): CFQ-DATAPREP-014 at dataprep/chain: parent empty-src (App/Empty) exposes no columns',
    );
    expect(none!.parentSourceTableId).toBeUndefined();
    expect((none as Error).cause).toBeUndefined();
    // Any other throw from the parent is a bug and passes through unchanged, never wrapped or prefixed.
    const buggy = {
      node: { path: 'App/Buggy' },
      outputColumns: () => {
        throw new TypeError('a bug in the parent');
      },
    } as unknown as DataSet;
    expect(() => DataPrepV3.builder().parentDataSet('parent', { dataSet: buggy })).toThrow(
      TypeError,
    );
    expect(() => DataPrepV3.builder().parentDataSet('parent', { dataSet: buggy })).not.toThrow(
      DataPrepStepError,
    );
  });

  it('v3 rebuilds from step objects, deriving the sources from the imports and the destination from the terminal step when they are omitted', () => {
    const prep = DataPrepV3.fromSteps([
      new ImportStep('in', 'm'),
      new ProjectStep('p', 'in', ['a']),
    ]);
    expect(prep.steps.map((s) => s.kind)).toEqual([
      DataPrepV3StepKind.IMPORT,
      DataPrepV3StepKind.PROJECT,
    ]);
    expect(prep.sources).toEqual({ m: { physicalTableId: 'm' } });
    expect(prep.destination).toBe('p');
  });

  it('v3 takes explicit sources and a destination, and then registers no source on its own', () => {
    const parent = {
      dataSet: {
        dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/p',
        inputColumns: [{ name: 'k', typeProp: InputColumnDataType.STRING, id: 'k' }],
      },
    };
    const prep = DataPrepV3.fromSteps(
      [new ImportStep('in', 'p'), new ProjectStep('p1', 'in', ['k'])],
      { p: parent },
      'p1',
    );
    expect(prep.sources).toEqual({ p: parent });
    expect(prep.destination).toBe('p1');
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'other')], { p: parent })).toThrow(
      expect.objectContaining({ stepIndex: 0, kind: DataPrepV3StepKind.IMPORT }),
    );
    // A problem outside the step array is a chain-level refusal: kind and step id `chain`; what failed is in the detail.
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'p')], { p: {} })).toThrow(
      expect.objectContaining({
        stepIndex: -1,
        kind: 'chain',
        message: expect.stringMatching(
          /^step -1 \(chain\): CFQ-DATAPREP-005 at dataprep\/chain: source table 'p'/,
        ),
      }),
    );
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'p')], { p: parent }, 'nope')).toThrow(
      expect.objectContaining({
        stepIndex: -1,
        kind: 'chain',
        causeMessage: expect.stringContaining("'nope'"),
      }),
    );
  });

  it('v3 accepts any object carrying toTransformStep() and names the failing element by index and kind', () => {
    const emptyPivot = {
      id: 'x',
      kind: DataPrepV3StepKind.PIVOT,
      toTransformStep: () => ({ pivotStep: {} as never }),
    };
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'm'), emptyPivot])).toThrow(
      expect.objectContaining({ stepIndex: 1, kind: 'Pivot' }),
    );
    const noMember = { id: 'y', kind: 'Nope' as never, toTransformStep: () => ({}) };
    expect(() => DataPrepV3.fromSteps([noMember])).toThrow(DataPrepStepError);
    const mismatch = {
      id: 'z',
      kind: DataPrepV3StepKind.JOIN,
      toTransformStep: () => new ProjectStep('z', 'in', ['a']).toTransformStep(),
    };
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'm'), mismatch])).toThrow(
      /kind 'Join'.*projectStep/,
    );
  });

  it('v3 lets toDataPrep() own chain-level refusals through as the builder throws them, so no StepRefusal escapes a factory: an empty chain and a two-sinks chain', () => {
    expect(() => DataPrepV3.fromSteps([])).not.toThrow(StepRefusal);
    expect(() => DataPrepV3.fromSteps([])).toThrow(
      expect.objectContaining({
        stepIndex: -1,
        kind: 'chain',
        stepId: 'chain',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: expect.stringContaining('destination'),
      }),
    );
    const twoSinks = [
      new ImportStep('in', 'm'),
      new ProjectStep('p0', 'in', ['a']),
      new ProjectStep('p1', 'in', ['b']),
    ];
    expect(() => DataPrepV3.fromSteps(twoSinks)).not.toThrow(StepRefusal);
    expect(() => DataPrepV3.fromSteps(twoSinks)).toThrow(
      expect.objectContaining({
        stepIndex: -1,
        kind: 'chain',
        stepId: 'chain',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: expect.stringContaining("'p0'"),
      }),
    );
    expect(() => DataPrepV3.fromSteps(twoSinks)).toThrow(
      /^step -1 \(chain\): CFQ-DATAPREP-005 at dataprep\/chain: /,
    );
  });

  it('refusalParts maps only StepRefusal, a plain Error and a non-Error throw; any other Error class is a bug and is rethrown unchanged', () => {
    const buggy = {
      id: 'b',
      kind: DataPrepV3StepKind.PROJECT,
      toTransformStep: () => {
        throw new TypeError('a bug in a step record');
      },
    };
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'm'), buggy])).toThrow(TypeError);
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'm'), buggy])).not.toThrow(
      DataPrepStepError,
    );
    const thrower = {
      id: 't',
      kind: DataPrepV3StepKind.PROJECT,
      toTransformStep: () => {
        throw 'oops';
      },
    };
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'm'), thrower])).toThrow(
      expect.objectContaining({
        stepIndex: 1,
        kind: 'Project',
        stepId: 't',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: 'oops',
      }),
    );
    const lacking = {
      id: 'l',
      kind: DataPrepV3StepKind.JOIN,
      toTransformStep: () => ({ joinStep: { alias: 'l' } as never }),
    };
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'm'), lacking])).toThrow(
      expect.objectContaining({
        stepIndex: 1,
        kind: 'Join',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: "joinStep of step 'l' lacks its leftOperand member",
      }),
    );
  });
});

describe('fromApiJson', () => {
  it('reads a member name through the generated table by own property, so a key named like an Object member is a key', () => {
    const out = fromApiJson(JSON.parse('{"constructor": 1, "toString": 2}'));
    expect(Object.keys(out as object)).toEqual(['constructor', 'toString']);
    expect(out).toEqual(JSON.parse('{"constructor": 1, "toString": 2}'));
  });

  it('keeps a user-chosen map key `__proto__` as an own key and leaves the prototype alone', () => {
    const out = fromApiJson(JSON.parse('{"__proto__": {"Alias": "x"}}'), true) as object;
    expect(Object.keys(out)).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value).toEqual({ alias: 'x' });
  });
});

describe('fromJson', () => {
  const sales = {
    name: 'sales',
    columns: [
      { name: 'region_key', qsType: QsType.STRING },
      { name: 'region', qsType: QsType.STRING },
      { name: 'units', qsType: QsType.INTEGER },
    ],
  };
  const lookup = {
    name: 'lookup',
    columns: [
      { name: 'lookup_key', qsType: QsType.STRING },
      { name: 'units', qsType: QsType.INTEGER },
      { name: 'region', qsType: QsType.STRING },
    ],
  };
  const v2 = () =>
    DataPrepV2.builder()
      .join(
        {
          physicalTableId: 'lookup',
          table: lookup,
          prep: DataPrepV2.builder().rename('region', 'Lookup Region').toDataPrep(),
        },
        JoinType.LEFT,
        [{ left: 'region_key', right: 'lookup_key' }],
      )
      .rename('units', 'Units')
      .project(['Units', 'lookup_key'])
      .toDataPrep();
  const v2Json = () =>
    toApiJson(
      new MapKeys(
        v2().toLogicalTableMap(
          'sales',
          sales.columns.map((c) => c.name),
        ),
      ),
    ) as { [key: string]: unknown } & { r0: { DataTransforms: unknown[] } };
  const sim = new DataPrepSimulator();

  it('v2 rebuilds steps and joins from a public API LogicalTableMap, stripping the collision renames the lowering added', () => {
    const json = v2Json();
    expect(json.r0.DataTransforms).toHaveLength(2);
    const prep = DataPrepV2.fromJson(json);
    expect(prep.steps).toEqual(v2().steps);
    expect(prep.joins).toHaveLength(1);
    expect(prep.joins[0]).toMatchObject({
      joinType: JoinType.LEFT,
      on: [{ left: 'region_key', right: 'lookup_key' }],
      right: { physicalTableId: 'lookup', table: { name: 'lookup', columns: [] } },
    });
    expect(prep.joins[0].right.prep!.steps).toEqual([
      { renameColumnOperation: { columnName: 'region', newColumnName: 'Lookup Region' } },
    ]);
  });

  it('v2 from a one-table map carries the transforms and no join', () => {
    const prep = DataPrepV2.fromJson({
      'lt-t': {
        Alias: 't',
        Source: { PhysicalTableId: 't' },
        DataTransforms: [{ RenameColumnOperation: { ColumnName: 'a', NewColumnName: 'b' } }],
      },
    });
    expect(prep.joins).toEqual([]);
    expect(prep.steps).toEqual([
      { renameColumnOperation: { columnName: 'a', newColumnName: 'b' } },
    ]);
  });

  it('v2 rebuilds a createColumns step from the LogicalTableMap JSON with its column id and expression', () => {
    const prep = DataPrepV2.builder()
      .createColumns([
        { name: 'double_units', id: 'double-units-id', expr: new Raw('{units} * 2') },
      ])
      .toDataPrep();
    const json = toApiJson(new MapKeys(prep.toLogicalTableMap('sales', ['units']))) as {
      [key: string]: unknown;
    };
    expect(DataPrepV2.fromJson(json).steps).toEqual([
      {
        createColumnsOperation: {
          columns: [
            { columnName: 'double_units', columnId: 'double-units-id', expression: '{units} * 2' },
          ],
        },
      },
    ]);
  });

  it('a v2 chain from JSON simulates with the right-side schemas taken from options.sources', () => {
    const r = sim.run(sales, DataPrepV2.fromJson(v2Json()), { sources: { lookup } });
    expect(r.findings).toEqual([]);
    expect(r.schema).toEqual(sim.run(sales, v2()).schema);
    // With no options.sources the right side has no columns and no schema anywhere, so the join is refused at the join itself,
    // naming the right side, before its own transform (the fixture's rename of `region`) or its key is read against an empty table.
    const bare = sim.run(sales, DataPrepV2.fromJson(v2Json()));
    expect(bare.findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-014',
      path: 'dataprep/join-0',
    });
    expect(bare.findings[0].message).toContain("'lookup'");
    expect(bare.refusedAt).toMatchObject({ stepIndex: 0, stepId: 'join-0', kind: 'join' });
  });

  it('v2 refuses an empty map, two terminal tables, a join operand that is missing, and a left operand that carries transforms', () => {
    expect(() => DataPrepV2.fromJson({})).toThrow(DataPrepStepError);
    expect(() =>
      DataPrepV2.fromJson({
        a: { Alias: 'a', Source: { PhysicalTableId: 'a' } },
        b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
      }),
    ).toThrow(/one terminal.*found 2/);
    expect(() =>
      DataPrepV2.fromJson({
        j: {
          Alias: 'j',
          Source: {
            JoinInstruction: {
              LeftOperand: 'a',
              RightOperand: 'b',
              Type: 'LEFT',
              OnClause: '{x} = {y}',
            },
          },
        },
      }),
    ).toThrow(expect.objectContaining({ kind: 'join' }));
    const leftWithTransforms = {
      a: {
        Alias: 'a',
        Source: { PhysicalTableId: 'a' },
        DataTransforms: [{ RenameColumnOperation: { ColumnName: 'x', NewColumnName: 'y' } }],
      },
      b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
      j: {
        Alias: 'j',
        Source: {
          JoinInstruction: {
            LeftOperand: 'a',
            RightOperand: 'b',
            Type: 'LEFT',
            OnClause: '{y} = {k}',
          },
        },
      },
    };
    expect(() => DataPrepV2.fromJson(leftWithTransforms)).toThrow(/left operand 'a'/);
  });

  it('v2 refuses an OnClause that is not exactly `{left} = {right} AND ...`, instead of silently dropping what it does not read', () => {
    const withOn = (OnClause: string) => ({
      a: { Alias: 'a', Source: { PhysicalTableId: 'a' } },
      b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
      j: {
        Alias: 'j',
        Source: {
          JoinInstruction: { LeftOperand: 'a', RightOperand: 'b', Type: 'LEFT', OnClause },
        },
      },
    });
    expect(DataPrepV2.fromJson(withOn('{x} = {y} AND {p} = {q}')).joins[0].on).toEqual([
      { left: 'x', right: 'y' },
      { left: 'p', right: 'q' },
    ]);
    expect(DataPrepV2.fromJson(withOn('  {x} = {y}  ')).joins[0].on).toEqual([
      { left: 'x', right: 'y' },
    ]);
    expect(() => DataPrepV2.fromJson(withOn('{x} = {y} OR {p} = {q}'))).toThrow(/OnClause/);
    // The refusal is a DataPrepStepError of the join, never a bare Error out of parseOnClause.
    expect(() => DataPrepV2.fromJson(withOn('{x} = {y} OR {p} = {q}'))).toThrow(DataPrepStepError);
    expect(() => DataPrepV2.fromJson(withOn('{x} = {y} OR {p} = {q}'))).toThrow(
      expect.objectContaining({
        stepIndex: 0,
        kind: 'join',
        stepId: 'join-0',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: expect.stringContaining('OnClause'),
      }),
    );
    expect(() => DataPrepV2.fromJson(withOn('{x} = {y} AND {p} > 0'))).toThrow(/OnClause/);
    expect(() => DataPrepV2.fromJson(withOn('{x} <> {y}'))).toThrow(/OnClause/);
    expect(() => DataPrepV2.fromJson(withOn('{x}={y}'))).toThrow(/OnClause/);
    expect(() => DataPrepV2.fromJson(withOn('{x} = {y} and {p} = {q}'))).toThrow(/OnClause/);
  });

  it('v2 names a refused join by its forward index, counted from the main table, whatever order the walk from the terminal table meets it in', () => {
    const twoJoins = (secondOn: string) => ({
      a: { Alias: 'a', Source: { PhysicalTableId: 'a' } },
      b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
      c: { Alias: 'c', Source: { PhysicalTableId: 'c' } },
      j0: {
        Alias: 'j0',
        Source: {
          JoinInstruction: {
            LeftOperand: 'a',
            RightOperand: 'b',
            Type: 'LEFT',
            OnClause: '{x} = {y}',
          },
        },
      },
      j1: {
        Alias: 'j1',
        Source: {
          JoinInstruction: {
            LeftOperand: 'j0',
            RightOperand: 'c',
            Type: 'LEFT',
            OnClause: secondOn,
          },
        },
      },
    });
    expect(
      DataPrepV2.fromJson(twoJoins('{p} = {q}')).joins.map((j) => j.right.physicalTableId),
    ).toEqual(['b', 'c']);
    // The second join (forward index 1, right operand `c`) carries the malformed clause; the walk from the terminal table meets it first.
    expect(() => DataPrepV2.fromJson(twoJoins('{p} OR {q}'))).toThrow(
      expect.objectContaining({
        stepIndex: 1,
        kind: 'join',
        stepId: 'join-1',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: expect.stringContaining('OnClause'),
      }),
    );
    // The first join (forward index 0) names a missing right operand; the walk meets it last (`b` is left out of the map so that `j1` stays the one terminal table).
    const missingRight = {
      a: { Alias: 'a', Source: { PhysicalTableId: 'a' } },
      c: { Alias: 'c', Source: { PhysicalTableId: 'c' } },
      j0: {
        Alias: 'j0',
        Source: {
          JoinInstruction: {
            LeftOperand: 'a',
            RightOperand: 'nope',
            Type: 'LEFT',
            OnClause: '{x} = {y}',
          },
        },
      },
      j1: {
        Alias: 'j1',
        Source: {
          JoinInstruction: {
            LeftOperand: 'j0',
            RightOperand: 'c',
            Type: 'LEFT',
            OnClause: '{p} = {q}',
          },
        },
      },
    };
    expect(() => DataPrepV2.fromJson(missingRight)).toThrow(
      expect.objectContaining({
        stepIndex: 0,
        kind: 'join',
        stepId: 'join-0',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: expect.stringContaining("'nope'"),
      }),
    );
  });

  it('v2 refuses a map whose left operands loop (t -> x -> y -> x) with CFQ-DATAPREP-005, cause `join chain revisits x`, and terminates', () => {
    // t is the one terminal table (no table names it as an operand); x names y as its left operand and y names x, so the walk from t meets x, then y, then x again.
    const join = (LeftOperand: string, RightOperand: string) => ({
      Alias: LeftOperand,
      Source: {
        JoinInstruction: { LeftOperand, RightOperand, Type: 'LEFT', OnClause: '{a} = {b}' },
      },
    });
    const cyclic = {
      t: { ...join('x', 'r1'), Alias: 't' },
      x: { ...join('y', 'r2'), Alias: 'x' },
      y: { ...join('x', 'r3'), Alias: 'y' },
      r1: { Alias: 'r1', Source: { PhysicalTableId: 'r1' } },
      r2: { Alias: 'r2', Source: { PhysicalTableId: 'r2' } },
      r3: { Alias: 'r3', Source: { PhysicalTableId: 'r3' } },
    };
    // Reaching the expectation at all is the termination proof.
    expect(() => DataPrepV2.fromJson(cyclic)).toThrow(DataPrepStepError);
    expect(() => DataPrepV2.fromJson(cyclic)).toThrow(
      expect.objectContaining({
        stepIndex: -1,
        kind: 'chain',
        stepId: 'chain',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: 'join chain revisits x',
      }),
    );
  });

  it('v2 reads the join type from the generated typeProp member', () => {
    const prep = DataPrepV2.fromJson({
      a: { Alias: 'a', Source: { PhysicalTableId: 'a' } },
      b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
      j: {
        Alias: 'j',
        Source: {
          JoinInstruction: {
            LeftOperand: 'a',
            RightOperand: 'b',
            Type: 'RIGHT',
            OnClause: '{x} = {y}',
          },
        },
      },
    });
    expect(prep.joins[0].joinType).toBe(JoinType.RIGHT);
  });

  it('v3 rebuilds from its toDataSetProperties output, whatever the key order of TransformStepMap', () => {
    const prep = DataPrepV3.builder()
      .physicalTable('main', 'main')
      .parentDataSet('parent', {
        dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/p',
        inputColumns: [{ name: 'pk', typeProp: InputColumnDataType.STRING, id: 'pk' }],
      })
      .importStep({ id: 'm', sourceTableId: 'main' })
      .importStep({ id: 'p', sourceTableId: 'parent' })
      .joinStep({
        source: 'm',
        right: 'p',
        joinType: JoinType.LEFT,
        on: [{ left: 'region_key', right: 'pk' }],
      })
      .projectStep({ columns: ['region_key'] })
      .toDataPrep();
    const json = prep.toDataSetProperties('main', ['region_key']);
    const stepMap = json.DataPrepConfiguration.TransformStepMap;
    json.DataPrepConfiguration.TransformStepMap = Object.fromEntries(
      Object.entries(stepMap).reverse(),
    );
    const back = DataPrepV3.fromJson(json);
    expect(back.toDataPrepConfiguration()).toEqual(prep.toDataPrepConfiguration());
    expect(back.toSemanticModelConfiguration()).toEqual(prep.toSemanticModelConfiguration());
    expect(back.sources.parent).toEqual(prep.sources.parent);
    expect(back.destination).toBe('step-4-project');
    expect(back.steps.map((s) => s.kind)).toEqual([
      DataPrepV3StepKind.IMPORT,
      DataPrepV3StepKind.IMPORT,
      DataPrepV3StepKind.JOIN,
      DataPrepV3StepKind.PROJECT,
    ]);
    // The join type comes back through the generated typeProp member of JoinOperation.
    expect(json.DataPrepConfiguration.TransformStepMap['step-3-join'].JoinStep.Type).toBe(
      JoinOperationType.LEFT,
    );
  });

  describe('refusals', () => {
    const cfg = (
      steps: { [id: string]: unknown },
      destination = 'a',
      destinationMap: { [id: string]: unknown } = {
        output: { Alias: destination, Source: { TransformOperationId: destination } },
      },
    ) => ({
      DataPrepConfiguration: {
        SourceTableMap: { m: { PhysicalTableId: 'm' } },
        TransformStepMap: steps,
        DestinationTableMap: destinationMap,
      },
      SemanticModelConfiguration: {
        TableMap: { output: { Alias: destination, DestinationTableId: 'output' } },
      },
    });

    it('v3 refuses JSON without a DataPrepConfiguration, a step whose source is not in the map, and a destination map without one entry', () => {
      expect(() => DataPrepV3.fromJson({ SemanticModelConfiguration: {} })).toThrow(
        DataPrepStepError,
      );
      expect(() =>
        DataPrepV3.fromJson(
          cfg({
            a: {
              ProjectStep: {
                Alias: 'a',
                Source: { TransformOperationId: 'nope' },
                ProjectedColumns: ['x'],
              },
            },
          }),
        ),
      ).toThrow(/'nope'/);
      const noDestination = cfg(
        { a: { ImportTableStep: { Alias: 'a', Source: { SourceTableId: 'm' } } } },
        'a',
        {},
      );
      expect(() => DataPrepV3.fromJson(noDestination)).toThrow(/DestinationTableMap/);
    });

    it('v3 refuses a SourceTableMap key outside the source table id character rule with InvalidDatasetIdentifierError naming it, never wrapped in a DataPrepStepError', () => {
      const json = {
        DataPrepConfiguration: {
          SourceTableMap: { 'bad:key': { PhysicalTableId: 'm' } },
          TransformStepMap: {
            a: { ImportTableStep: { Alias: 'a', Source: { SourceTableId: 'bad:key' } } },
          },
          DestinationTableMap: { output: { Alias: 'a', Source: { TransformOperationId: 'a' } } },
        },
        SemanticModelConfiguration: {
          TableMap: { output: { Alias: 'a', DestinationTableId: 'output' } },
        },
      };
      expect(() => DataPrepV3.fromJson(json)).toThrow(InvalidDatasetIdentifierError);
      expect(() => DataPrepV3.fromJson(json)).toThrow(/bad:key/);
      expect(() => DataPrepV3.fromJson(json)).not.toThrow(DataPrepStepError);
    });
  });
});

describe('v3 DAG limits', () => {
  it('refuses a sixth step reading one source step', () => {
    const b = DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'in', sourceTableId: 'm' });
    for (let i = 0; i < 5; i++) {
      b.projectStep({ id: `p${i}`, source: 'in', columns: ['a'] });
    }
    expect(() => b.projectStep({ id: 'p5', source: 'in', columns: ['a'] })).toThrow(
      /CFQ-DATAPREP-005.*5/,
    );
  });

  it('counts the right operand of a join and the second source of an append as readers', () => {
    const b = DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'other', sourceTableId: 'm' });
    for (let i = 0; i < 6; i++) {
      b.importStep({ id: `in${i}`, sourceTableId: 'm' });
    }
    for (let i = 0; i < 3; i++) {
      b.joinStep({
        id: `j${i}`,
        source: `in${i}`,
        right: 'other',
        joinType: JoinType.LEFT,
        on: [{ left: 'a', right: 'b' }],
      });
    }
    b.appendStep({ id: 'ap0', source: 'in3', second: 'other', appendedColumns: [] });
    b.appendStep({ id: 'ap1', source: 'in4', second: 'other', appendedColumns: [] });
    expect(() =>
      b.appendStep({ id: 'ap2', source: 'in5', second: 'other', appendedColumns: [] }),
    ).toThrow(/CFQ-DATAPREP-005.*'other'.*5/);
  });

  it('refuses a chain with an unread step other than the destination', () => {
    const b = DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'in', sourceTableId: 'm' })
      .projectStep({ id: 'p0', source: 'in', columns: ['a'] })
      .projectStep({ id: 'p1', source: 'in', columns: ['b'] })
      .destination('p1');
    expect(() => b.toDataPrep()).toThrow(/CFQ-DATAPREP-005.*'p0'/);
  });
});

describe('the boundary from a bound parent dataset to a v3 source table', () => {
  const parentOf = (columns: unknown[]) =>
    ({ node: { path: 'App/Parent' }, outputColumns: () => columns }) as unknown as DataSet;

  it('converts each column type by member name', () => {
    const b = DataPrepV3.builder().parentDataSet('parent', {
      dataSet: parentOf([
        { name: 'a b', qsType: QsType.STRING },
        { name: 'n', qsType: QsType.DECIMAL },
        { name: 'f', qsType: QsType.BOOLEAN },
      ]),
    });
    const prep = b.importStep({ sourceTableId: 'parent' }).toDataPrep();
    expect(prep.sources.parent.dataSet?.inputColumns).toEqual([
      { name: 'a b', typeProp: InputColumnDataType.STRING, id: 'a-b' },
      { name: 'n', typeProp: InputColumnDataType.DECIMAL, id: 'n' },
      { name: 'f', typeProp: InputColumnDataType.BOOLEAN, id: 'f' },
    ]);
  });

  it('a column whose type has no InputColumnDataType member is refused by name, never written with no type', () => {
    const parent = parentOf([
      { name: 'ok', qsType: QsType.STRING },
      { name: 'geo', qsType: 'GEOMETRY' },
    ]);
    let caught: unknown;
    try {
      DataPrepV3.builder().parentDataSet('parent', { dataSet: parent });
    } catch (e) {
      caught = e;
    }
    expect(DataPrepStepError.isDataPrepStepError(caught)).toBe(true);
    expect(caught).toMatchObject({ stepIndex: -1, kind: 'chain', ruleId: 'CFQ-DATAPREP-005' });
    expect((caught as Error).message).toMatch(/column 'geo'.*GEOMETRY/);
    expect((caught as Error).message).toContain('parent');
  });
});
