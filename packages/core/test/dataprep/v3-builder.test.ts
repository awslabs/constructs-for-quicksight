// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import type { DataSet } from '../../src/constructs/data-set';
import { DataPrepVersion } from '../../src/dataprep/contract';
import { derivedColumnId } from '../../src/dataprep/ids';
import { JoinType } from '../../src/dataprep/v2/join';
import { DataPrepV3 } from '../../src/dataprep/v3/dataprep-v3';
import { DataPrepV3StepKind } from '../../src/dataprep/v3/step';
import { ImportStep } from '../../src/dataprep/v3/steps/import';
import { JoinStep } from '../../src/dataprep/v3/steps/join';
import { DataPrepStepError, InvalidDatasetIdentifierError } from '../../src/errors';
import { BinaryOp, BinaryOperator, Field, Lit } from '../../src/expr';
import {
  ColumnDataType,
  DataPrepSimpleAggregationFunctionType,
  InputColumnDataType,
  JoinOperationType,
} from '../../src/generated';

describe('DataPrepV3Builder', () => {
  it('builds a linear chain with deterministic ids and sources', () => {
    const prep = DataPrepV3.builder()
      .physicalTable('main', 'main')
      .importStep({ id: 'step-1-import', sourceTableId: 'main' })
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
    expect(prep.version).toBe(DataPrepVersion.V3);
    expect(prep.steps.map((s) => [s.id, s.kind, s.source])).toEqual([
      ['step-1-import', DataPrepV3StepKind.IMPORT, undefined],
      ['step-2-cast-column-types', DataPrepV3StepKind.CAST_COLUMN_TYPES, 'step-1-import'],
      ['step-3-rename-columns', DataPrepV3StepKind.RENAME_COLUMNS, 'step-2-cast-column-types'],
      ['step-4-create-columns', DataPrepV3StepKind.CREATE_COLUMNS, 'step-3-rename-columns'],
      ['step-5-filters', DataPrepV3StepKind.FILTERS, 'step-4-create-columns'],
      ['step-6-project', DataPrepV3StepKind.PROJECT, 'step-5-filters'],
    ]);
    expect(prep.steps[0].kind).toBe('Import');
    expect(prep.destination).toBe('step-6-project');
  });

  it('join and append take explicit right and second step ids', () => {
    const prep = DataPrepV3.builder()
      .physicalTable('main', 'main')
      .physicalTable('lookup', 'lookup')
      .importStep({ id: 'main-in', sourceTableId: 'main' })
      .importStep({ id: 'lookup-in', sourceTableId: 'lookup' })
      .joinStep({
        source: 'main-in',
        right: 'lookup-in',
        joinType: JoinType.LEFT,
        on: [{ left: 'region_key', right: 'lookup_key' }],
        rightOverrides: [{ sourceColumnName: 'units', outputColumnName: 'units__join_0' }],
      })
      .toDataPrep();
    const join = prep.steps[2] as JoinStep;
    expect(join.kind).toBe(DataPrepV3StepKind.JOIN);
    expect(join.source).toBe('main-in');
    expect(join.spec).toEqual({
      alias: 'step-3-join',
      leftOperand: { transformOperationId: 'main-in' },
      rightOperand: { transformOperationId: 'lookup-in' },
      typeProp: JoinOperationType.LEFT,
      onClause: '{region_key} = {lookup_key}',
      rightOperandProperties: {
        outputColumnNameOverrides: [
          { sourceColumnName: 'units', outputColumnName: 'units__join_0' },
        ],
      },
    });
  });

  it('refuses an import of an unregistered source, a source that is not an earlier step, and a duplicate id', () => {
    expect(() =>
      DataPrepV3.builder().importStep({ id: 'step-1-import', sourceTableId: 'nope' }),
    ).toThrow(/CFQ-DATAPREP-005.*'nope'/);
    expect(() =>
      DataPrepV3.builder()
        .physicalTable('m', 'm')
        .importStep({ id: 'step-1-import', sourceTableId: 'm' })
        .projectStep({ columns: ['a'], source: 'later' }),
    ).toThrow(/CFQ-DATAPREP-005.*'later'/);
    expect(() =>
      DataPrepV3.builder()
        .physicalTable('m', 'm')
        .importStep({ id: 'x', sourceTableId: 'm' })
        .importStep({ id: 'x', sourceTableId: 'm' }),
    ).toThrow(/CFQ-DATAPREP-005.*'x'/);
  });

  it('a non-import step with no source and no previous step is refused', () => {
    expect(() =>
      DataPrepV3.builder()
        .physicalTable('m', 'm')
        .projectStep({ columns: ['a'] }),
    ).toThrow(/CFQ-DATAPREP-005.*source/);
  });

  it('an import takes its id from StepOptions.id, its alias defaults to that id, and a source member is refused', () => {
    const named = DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'in', sourceTableId: 'm' })
      .toDataPrep();
    expect(named.steps[0].id).toBe('in');
    expect((named.steps[0] as ImportStep).spec.alias).toBe('in');
    expect(
      DataPrepV3.builder().physicalTable('m', 'm').importStep({ sourceTableId: 'm' }).toDataPrep()
        .steps[0].id,
    ).toBe('step-1-import');
    expect(() =>
      DataPrepV3.builder()
        .physicalTable('m', 'm')
        .importStep({ id: 'in', sourceTableId: 'm', source: 'x' }),
    ).toThrow(/CFQ-DATAPREP-005.*source/);
  });

  it('bounds sources to 32, steps to 256, and requires one destination', () => {
    const b = DataPrepV3.builder();
    for (let i = 0; i < 32; i++) {
      b.physicalTable(`t${i}`, `t${i}`);
    }
    expect(() => b.physicalTable('t32', 't32')).toThrow(/CFQ-DATAPREP-005.*32/);
    expect(() => DataPrepV3.builder().physicalTable('m', 'm').toDataPrep()).toThrow(
      /CFQ-DATAPREP-005.*destination/,
    );
    const many = DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'step-1-import', sourceTableId: 'm' });
    for (let i = 0; i < 255; i++) {
      many.projectStep({ columns: ['a'] });
    }
    expect(() => many.projectStep({ columns: ['a'] })).toThrow(/CFQ-DATAPREP-005.*256/);
  });

  it('registers a parent dataset source with its input columns', () => {
    const arn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/abc';
    const columns = [{ name: 'k', typeProp: InputColumnDataType.STRING, id: 'k' }];
    const prep = DataPrepV3.builder()
      .parentDataSet('parent', { dataSetArn: arn, inputColumns: columns })
      .importStep({ id: 'step-1-import', sourceTableId: 'parent' })
      .toDataPrep();
    expect(prep.sources.parent).toEqual({ dataSet: { dataSetArn: arn, inputColumns: columns } });
    expect(prep.parentDataSets.parent).toEqual({ dataSetArn: arn, inputColumns: columns });
  });

  it('a bound parent writes the placeholder arn and its outputColumns() as InputColumns, and refuses dataSet beside inputColumns as a shape', () => {
    let simulated = 0;
    const parent = {
      outputColumns: () => {
        simulated += 1;
        return [
          { name: 'k', qsType: QsType.STRING },
          { name: 'n', qsType: QsType.INTEGER },
        ];
      },
    } as unknown as DataSet;
    const prep = DataPrepV3.builder()
      .parentDataSet('parent', { dataSet: parent })
      .importStep({ id: 'step-1-import', sourceTableId: 'parent' })
      .toDataPrep();
    expect(prep.sources.parent).toEqual({
      dataSet: {
        dataSetArn: '${cfq:dataset:parent}',
        inputColumns: [
          { name: 'k', typeProp: InputColumnDataType.STRING, id: 'k' },
          { name: 'n', typeProp: InputColumnDataType.INTEGER, id: 'n' },
        ],
      },
    });
    expect(prep.parentDataSets.parent.dataSet).toBe(parent);
    expect(simulated).toBe(1);
    // Both dataSet and inputColumns: the builder's own refusal, with no prefix, before any derivation.
    const both = {
      dataSet: parent,
      inputColumns: [{ name: 'k', typeProp: InputColumnDataType.STRING, id: 'key' }],
    };
    expect(() => DataPrepV3.builder().parentDataSet('parent', both)).toThrow(DataPrepStepError);
    let caught: unknown;
    try {
      DataPrepV3.builder().parentDataSet('parent', both);
    } catch (e) {
      caught = e;
    }
    expect(DataPrepStepError.isDataPrepStepError(caught)).toBe(true);
    expect(caught).toMatchObject({
      stepIndex: -1,
      kind: 'chain',
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'give dataSet or inputColumns, not both',
    });
    expect((caught as Error).message).toBe(
      'step -1 (chain): CFQ-DATAPREP-005 at dataprep/chain: give dataSet or inputColumns, not both',
    );
    expect(simulated).toBe(1);
    // The exactly-one shape is checked first, so its cause wins over the both-given cause.
    const arn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/abc';
    expect(() =>
      DataPrepV3.builder().parentDataSet('p', {
        dataSet: parent,
        dataSetArn: arn,
        inputColumns: [],
      }),
    ).toThrow(/CFQ-DATAPREP-005.*exactly one/);
    expect(() =>
      DataPrepV3.builder().parentDataSet('p', {
        dataSet: parent,
        dataSetArn: arn,
        inputColumns: [],
      }),
    ).not.toThrow(/not both/);
    expect(() => DataPrepV3.builder().parentDataSet('p', { inputColumns: [] })).toThrow(
      /CFQ-DATAPREP-005.*exactly one/,
    );
  });

  it('a bound parent with no columns is refused with CFQ-DATAPREP-014, and the shape refusals are DataPrepStepError at chain level', () => {
    const empty = { node: { path: 'App/Empty' }, outputColumns: () => [] } as unknown as DataSet;
    expect(() => DataPrepV3.builder().parentDataSet('empty-src', { dataSet: empty })).toThrow(
      DataPrepStepError,
    );
    expect(() => DataPrepV3.builder().parentDataSet('empty-src', { dataSet: empty })).toThrow(
      expect.objectContaining({
        stepIndex: -1,
        kind: 'chain',
        stepId: 'chain',
        ruleId: 'CFQ-DATAPREP-014',
        causeMessage: 'parent empty-src (App/Empty) exposes no columns',
      }),
    );
    expect(() => DataPrepV3.builder().parentDataSet('empty-src', { dataSet: empty })).toThrow(
      'step -1 (chain): CFQ-DATAPREP-014 at dataprep/chain: parent empty-src (App/Empty) exposes no columns',
    );
    const shape = expect.objectContaining({
      stepIndex: -1,
      kind: 'chain',
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
    });
    expect(() => DataPrepV3.builder().parentDataSet('p', { inputColumns: [] })).toThrow(shape);
    expect(() => DataPrepV3.builder().physicalTable('m', 'm').physicalTable('m', 'm2')).toThrow(
      shape,
    );
    expect(() => DataPrepV3.builder().physicalTable('m', 'm').physicalTable('m', 'm2')).toThrow(
      "step -1 (chain): CFQ-DATAPREP-005 at dataprep/chain: source table 'm' is registered twice",
    );
    const full = DataPrepV3.builder();
    for (let i = 0; i < 32; i++) {
      full.physicalTable(`t${i}`, `t${i}`);
    }
    expect(() => full.physicalTable('t32', 't32')).toThrow(shape);
    expect(() => DataPrepV3.builder().physicalTable('m', 'm').toDataPrep()).toThrow(shape);
    expect(() =>
      DataPrepV3.builder()
        .physicalTable('m', 'm')
        .importStep({ id: 'in', sourceTableId: 'm' })
        .destination('nope'),
    ).toThrow(shape);
  });

  it('a refused bound parent is rethrown through fromParent with the five fields, the two parent fields and the original as cause', () => {
    const refused = new DataPrepStepError(
      2,
      'step-3-cast',
      'CFQ-DATAPREP-009',
      'bad cast',
      'CastColumnTypes',
    );
    const parent = {
      node: { path: 'App/Parent' },
      outputColumns: () => {
        throw refused;
      },
    } as unknown as DataSet;
    let caught: unknown;
    try {
      DataPrepV3.builder().parentDataSet('p', { dataSet: parent });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(DataPrepStepError);
    expect(caught).not.toBe(refused);
    const err = caught as DataPrepStepError;
    expect(err.message).toBe(`parent p (App/Parent): ${refused.message}`);
    expect(err).toMatchObject({
      stepIndex: 2,
      kind: 'CastColumnTypes',
      stepId: 'step-3-cast',
      ruleId: 'CFQ-DATAPREP-009',
      causeMessage: 'bad cast',
      parentSourceTableId: 'p',
      parentConstructPath: 'App/Parent',
    });
    expect((err as Error).cause).toBe(refused);
    expect(Object.getOwnPropertyDescriptor(err, 'cause')?.enumerable).toBe(false);
    expect(refused.parentSourceTableId).toBeUndefined();
    // Anything that is not a DataPrepStepError passes through unchanged.
    const bug = new TypeError('boom');
    const broken = {
      node: { path: 'App/Broken' },
      outputColumns: () => {
        throw bug;
      },
    } as unknown as DataSet;
    expect(() => DataPrepV3.builder().parentDataSet('b', { dataSet: broken })).toThrow(bug);
  });

  it('every source table id must match ^[0-9A-Za-z-]{1,64}$ (the SourceTableMap key set synth admits): physicalTable and parentDataSet refuse one outside it at the call, naming the set', () => {
    const arn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/abc';
    const refused = (id: string) => {
      expect(() => DataPrepV3.builder().physicalTable(id, 'm')).toThrow(
        InvalidDatasetIdentifierError,
      );
      expect(() => DataPrepV3.builder().physicalTable(id, 'm')).toThrow(
        /must match \^\[0-9A-Za-z-\]\{1,64\}\$/,
      );
      expect(() => DataPrepV3.builder().physicalTable(id, 'm')).toThrow(
        expect.objectContaining({ identifier: id }),
      );
      expect(() =>
        DataPrepV3.builder().parentDataSet(id, { dataSetArn: arn, inputColumns: [] }),
      ).toThrow(InvalidDatasetIdentifierError);
    };
    // The placeholder identifier rule admits `.` and `_` and 128 characters; the map-key rule the ids are checked against at
    // synth (CFQ-SCHEMA-002) does not, so these are refused here and not by a ValidationError far from the call.
    refused('orders_parent');
    refused('orders.v2');
    refused('x'.repeat(65));
    refused('bad}id');
    refused('a:b');
    refused('');
    expect(() => DataPrepV3.builder().physicalTable('bad}id', 'm')).toThrow(/bad}id/);
    expect(() => DataPrepV3.builder().physicalTable('orders_parent', 'm')).toThrow(/orders_parent/);
    // The refusal is the one class, never the internal StepRefusal or a DataPrepStepError.
    expect(() => DataPrepV3.builder().physicalTable('orders.v2', 'm')).not.toThrow(
      DataPrepStepError,
    );
    expect(() => DataPrepV3.builder().physicalTable('orders-parent', 'm')).not.toThrow();
    expect(() => DataPrepV3.builder().physicalTable('x'.repeat(64), 'm')).not.toThrow();
    expect(() => DataPrepV3.builder().physicalTable('main-1', 'm')).not.toThrow();
  });

  it('a dataSetArn parent without inputColumns is admitted as given and lowered to an empty InputColumns list', () => {
    const arn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/abc';
    const prep = DataPrepV3.builder()
      .parentDataSet('p', { dataSetArn: arn })
      .importStep({ id: 'step-1-import', sourceTableId: 'p' })
      .toDataPrep();
    expect(prep.parentDataSets.p).toEqual({ dataSetArn: arn });
    expect(prep.parentDataSets.p.inputColumns).toBeUndefined();
    expect(prep.sources.p).toEqual({ dataSet: { dataSetArn: arn, inputColumns: [] } });
  });

  it('step shape checks: cast target enum, filters count, aggregations, pivot and unpivot members, onClause length', () => {
    const base = () =>
      DataPrepV3.builder()
        .physicalTable('m', 'm')
        .importStep({ id: 'step-1-import', sourceTableId: 'm' });
    expect(() =>
      base().castColumnTypesStep({
        casts: [{ columnName: 'a', newColumnType: 'BOOLEAN' as never }],
      }),
    ).toThrow(/CFQ-DATAPREP-005.*BOOLEAN/);
    expect(() =>
      base().filtersStep({
        filters: Array.from({ length: 129 }, () => ({ conditionExpression: '1 = 1' })),
      }),
    ).toThrow(/CFQ-DATAPREP-005.*128/);
    expect(() =>
      base().aggregateStep({
        groupBy: [],
        aggregations: [
          {
            newColumnId: 'n',
            newColumnName: 'n',
            aggregationFunction: {
              simpleAggregation: {
                functionType: DataPrepSimpleAggregationFunctionType.MEDIAN,
                inputColumnName: 'a',
              },
            },
          },
        ],
      }),
    ).toThrow(/CFQ-DATAPREP-005.*MEDIAN/);
    const none = { newColumnId: 'n', newColumnName: 'n', aggregationFunction: {} };
    expect(() => base().aggregateStep({ groupBy: [], aggregations: [none] })).toThrow(
      /CFQ-DATAPREP-005.*exactly one of SimpleAggregation, ListAggregation and PercentileAggregation/,
    );
    const two = {
      newColumnId: 'n',
      newColumnName: 'n',
      aggregationFunction: {
        listAggregation: { distinct: true, separator: ',' },
        percentileAggregation: { percentileValue: 50 },
      },
    };
    expect(() => base().aggregateStep({ groupBy: [], aggregations: [two] })).toThrow(
      /CFQ-DATAPREP-005.*exactly one of SimpleAggregation, ListAggregation and PercentileAggregation/,
    );
    expect(() =>
      base().pivotStep({ groupBy: [], pivot: { pivotedLabels: [] }, value: {} }),
    ).toThrow(/CFQ-DATAPREP-005.*PivotConfiguration\.LabelColumnName is required/);
    expect(() =>
      base().unpivotStep({
        columns: [{ newValue: 'x' }],
        labelColumn: 'label',
        valueColumn: 'value',
      }),
    ).toThrow(/CFQ-DATAPREP-005.*ColumnsToUnpivot entry needs a ColumnName/);
    const long = Array.from({ length: 20 }, (_, i) => ({
      left: `left_column_number_${i}_x`,
      right: `right_column_number_${i}_y`,
    }));
    expect(() =>
      base()
        .importStep({ id: 'r', sourceTableId: 'm' })
        .joinStep({ source: 'step-1-import', right: 'r', joinType: JoinType.LEFT, on: long }),
    ).toThrow(/CFQ-DATAPREP-005.*512/);
  });

  it('a pivot step and an unpivot step build, lower, and make the chain require SPICE', () => {
    const base = () =>
      DataPrepV3.builder()
        .physicalTable('m', 'm')
        .importStep({ id: 'step-1-import', sourceTableId: 'm' });
    const pivoted = base()
      .pivotStep({
        groupBy: ['region'],
        pivot: {
          labelColumnName: 'quarter',
          pivotedLabels: [{ labelName: 'Q1', newColumnId: 'q1', newColumnName: 'Q1' }],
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
    expect(pivoted.steps[1].kind).toBe(DataPrepV3StepKind.PIVOT);
    expect(pivoted.requiresSpice).toBe(true);
    expect(
      pivoted.toDataPrepConfiguration().transformStepMap['step-2-pivot'].pivotStep
        ?.groupByColumnNames,
    ).toEqual(['region']);
    const unpivoted = base()
      .unpivotStep({
        columns: [{ columnName: 'a', newValue: 'A' }],
        labelColumn: 'label',
        valueColumn: 'value',
      })
      .toDataPrep();
    expect(unpivoted.steps[1].kind).toBe(DataPrepV3StepKind.UNPIVOT);
    expect(unpivoted.requiresSpice).toBe(true);
    expect(
      unpivoted.toDataPrepConfiguration().transformStepMap['step-2-unpivot'].unpivotStep,
    ).toMatchObject({
      unpivotedLabelColumnId: 'label',
      unpivotedValueColumnName: 'value',
    });
    expect(
      base()
        .projectStep({ columns: ['a'] })
        .toDataPrep().requiresSpice,
    ).toBe(false);
  });
});

describe('DataPrepV3Builder step ids, aliases and caller inputs', () => {
  const base = () =>
    DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'step-1-import', sourceTableId: 'm' });

  it('an unpivot step derives its label and value ColumnIds through the one derivation', () => {
    const prep = base()
      .unpivotStep({
        columns: [{ columnName: 'a', newValue: 'A' }],
        labelColumn: 'Label Col',
        valueColumn: 'Value Col',
      })
      .toDataPrep();
    const spec = prep.toDataPrepConfiguration().transformStepMap['step-2-unpivot'].unpivotStep;
    expect(spec?.unpivotedLabelColumnId).toBe(derivedColumnId('Label Col'));
    expect(spec?.unpivotedValueColumnId).toBe(derivedColumnId('Value Col'));
    expect(spec?.unpivotedLabelColumnName).toBe('Label Col');
  });

  it('two steps with one id are refused, and two steps whose columns share a name but not an id are admitted', () => {
    expect(() =>
      base()
        .projectStep({ id: 's1', columns: ['a'] })
        .projectStep({ id: 's1', columns: ['a'] }),
    ).toThrow(/CFQ-DATAPREP-005.*step id 's1' is used twice/);
    const prep = base()
      .createColumnsStep({
        id: 'c1',
        columns: [{ name: 'Total', id: 'total-a', expr: new Field('a') }],
      })
      .createColumnsStep({
        id: 'c2',
        columns: [{ name: 'Total', id: 'total-b', expr: new Field('b') }],
      })
      .toDataPrep();
    expect(prep.steps.map((s) => s.id)).toEqual(['step-1-import', 'c1', 'c2']);
  });

  it('two steps with one alias are refused naming both steps; MEAS-17 records the request', () => {
    expect(() =>
      base()
        .projectStep({ id: 's1', alias: 'a', columns: ['x'] })
        .projectStep({ id: 's2', alias: 'a', columns: ['x'] }),
    ).toThrow(/CFQ-DATAPREP-005 at s2: alias 'a' is used by steps 's1' and 's2'/);
    // An alias that defaults to the step id collides with an explicit alias of another step the same way.
    expect(() =>
      base()
        .projectStep({ id: 's1', columns: ['x'] })
        .projectStep({ id: 's2', alias: 's1', columns: ['x'] }),
    ).toThrow(/alias 's1' is used by steps 's1' and 's2'/);
    expect(() =>
      base()
        .projectStep({ id: 's1', alias: 'a', columns: ['x'] })
        .projectStep({ id: 's2', alias: 'b', columns: ['x'] }),
    ).not.toThrow();
  });

  it('the chain keeps no reference to the caller inputs: changes made after the call do not reach the synthesized configuration', () => {
    const casts = [{ columnName: 'units', newColumnType: ColumnDataType.DECIMAL }];
    const aggregations = [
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
    ];
    const prep = base()
      .castColumnTypesStep({ casts })
      .aggregateStep({ groupBy: [], aggregations })
      .toDataPrep();
    const before = JSON.stringify(prep.toDataPrepConfiguration());
    casts[0].columnName = 'changed';
    aggregations[0].aggregationFunction.simpleAggregation.inputColumnName = 'changed';
    expect(JSON.stringify(prep.toDataPrepConfiguration())).toBe(before);
  });

  it('the public constructor copies the sources and the step list it is given', () => {
    const sources: { [id: string]: { physicalTableId?: string } } = { m: { physicalTableId: 'm' } };
    const steps = [new ImportStep('in', 'm')];
    const prep = new DataPrepV3(sources, steps, 'in');
    sources.m.physicalTableId = 'changed';
    sources.extra = { physicalTableId: 'extra' };
    steps.push(new ImportStep('late', 'm'));
    expect(Object.keys(prep.sources)).toEqual(['m']);
    expect(prep.sources.m.physicalTableId).toBe('m');
    expect(prep.steps.map((s) => s.id)).toEqual(['in']);
  });

  it('a source record with an inherited key reads only its own keys', () => {
    const sources = Object.create({ inherited: { physicalTableId: 'inherited' } });
    sources.m = { physicalTableId: 'm' };
    const prep = DataPrepV3.fromSteps([new ImportStep('in', 'm')], sources);
    expect(Object.keys(prep.sources)).toEqual(['m']);
    expect(() => DataPrepV3.fromSteps([new ImportStep('in', 'inherited')], sources)).toThrow(
      /CFQ-DATAPREP-005.*'inherited'/,
    );
  });
});
