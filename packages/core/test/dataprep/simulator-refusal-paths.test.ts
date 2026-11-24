// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType, RuleSeverity } from '../../src';
import type { DataSet } from '../../src/constructs/data-set';
import { StepRefusal } from '../../src/dataprep/refusal';
import { SchemaState } from '../../src/dataprep/schema-state';
import { DataPrepSimulator, simulatorWithSchemaExplanation } from '../../src/dataprep/simulator';
import * as stepContext from '../../src/dataprep/step-context';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { JoinType } from '../../src/dataprep/v2/join';
import { DataPrepV3 } from '../../src/dataprep/v3/dataprep-v3';
import { DataPrepChecks } from '../../src/dataprep/v3/rules/dataset-fields';
import * as inputs from '../../src/dataprep/v3/inputs';
import { IDataPrepV3Step } from '../../src/dataprep/v3/step';
import { ImportStep } from '../../src/dataprep/v3/steps/import';
import { ProjectStep } from '../../src/dataprep/v3/steps/project';
import { DataPrepStepError } from '../../src/errors';
import { BinaryOp, BinaryOperator, Field, Lit, Raw, UnknownCall } from '../../src/expr';
import {
  DataPrepSimpleAggregationFunctionType,
  DataSetNumericComparisonFilterOperator,
  TransformOperation,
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
/** An expression TypeInference refuses: a STRING added to an INTEGER inside a numeric sum. */
const mistyped = '({units} + {units}) + ({units} + {region_key})';

describe('a TypeInference refusal is CFQ-DATAPREP-006 at the step that read the expression', () => {
  it('v2: the finding and the refusal record carry the inference message, the path names the step, the schema is empty', () => {
    const prep = DataPrepV2.builder()
      .createColumns([{ name: 'bad', expr: new Raw(mistyped) }])
      .toDataPrep();
    const r = sim.run(sales, prep);
    expect(r.refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'create-columns-0',
      kind: 'createColumnsOperation',
      ruleId: 'CFQ-DATAPREP-006',
    });
    expect(r.findings).toEqual([
      {
        ruleId: 'CFQ-DATAPREP-006',
        severity: RuleSeverity.ERROR,
        path: 'dataprep/create-columns-0',
        message: r.refusedAt!.message,
      },
    ]);
    expect(r.refusedAt!.message.length).toBeGreaterThan(0);
    expect(r.schema).toEqual([]);
  });

  it('v3: the same shape at the filters step, with the step kind', () => {
    const prep = base()
      .filtersStep({ filters: [{ conditionExpression: mistyped }] })
      .toDataPrep();
    const r = sim.run(sales, prep);
    expect(r.refusedAt).toMatchObject({
      stepIndex: 1,
      stepId: 'step-2-filters',
      kind: 'Filters',
      ruleId: 'CFQ-DATAPREP-006',
    });
    expect(r.findings[r.findings.length - 1]).toEqual({
      ruleId: 'CFQ-DATAPREP-006',
      severity: RuleSeverity.ERROR,
      path: 'dataprep/step-2-filters',
      message: r.refusedAt!.message,
    });
    expect(r.schema).toEqual([]);
  });
});

describe('v2 rules the builder cannot reach', () => {
  it('a TransformOperation member no rule implements (a newer model) is CFQ-DATAPREP-008 at <member>-<i>', () => {
    const foreign = { fooOperation: { x: 1 } } as unknown as TransformOperation;
    const r = sim.run(sales, new DataPrepV2([foreign], []));
    expect(r.refusedAt).toEqual({
      stepIndex: 0,
      stepId: 'foo-0',
      kind: 'fooOperation',
      ruleId: 'CFQ-DATAPREP-008',
      message: 'no rule implements fooOperation yet',
    });
    expect(r.findings[0].path).toBe('dataprep/foo-0');
  });

  it('a filter condition that reads an undeclared parameter is refused; a declared one passes', () => {
    const prep = DataPrepV2.builder().filter(new Raw('{units} > ${Min}')).toDataPrep();
    const r = sim.run(sales, prep);
    expect(r.refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'filter-0',
      ruleId: 'CFQ-DATAPREP-006',
      message: "condition reads parameter 'Min', which the dataset does not declare",
    });
    const ok = sim.run(sales, prep, { parameters: [{ name: 'Min', qsType: QsType.INTEGER }] });
    expect(ok.findings).toEqual([]);
    expect(ok.schema.map((c) => c.name)).toEqual(['region_key', 'units', 'active']);
  });

  it('a typed filter condition names one column, which must exist; the schema is unchanged', () => {
    const typed = (columnName: string): TransformOperation => ({
      filterOperation: {
        numericFilterCondition: {
          columnName,
          comparisonFilterCondition: {
            operatorProp: DataSetNumericComparisonFilterOperator.GREATER_THAN,
            value: { staticValue: 0 },
          },
        },
      },
    });
    const ok = sim.run(sales, DataPrepV2.builder().rawOperation(typed('units')).toDataPrep());
    expect(ok.findings).toEqual([]);
    expect(ok.schema.map((c) => c.name)).toEqual(['region_key', 'units', 'active']);
    const missing = sim.run(sales, DataPrepV2.builder().rawOperation(typed('nope')).toDataPrep());
    expect(missing.refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'filter-0',
      ruleId: 'CFQ-DATAPREP-006',
    });
    expect(missing.findings[0].message).toContain("'nope'");
  });
});

describe('v3 chains built with the public constructor, outside the builder', () => {
  const sources = { main: { physicalTableId: 'main' } };

  /** What `run` throws, or undefined when it returns: an internal invariant is a bug, so it is rethrown and never a refusal. */
  const thrownBy = (run: () => unknown): unknown => {
    try {
      run();
    } catch (e) {
      return e;
    }
    return undefined;
  };

  it('a step whose source has no simulated state is a plain Error naming the step, never a refusal', () => {
    const prep = new DataPrepV3(
      sources,
      [new ImportStep('in', 'main'), new ProjectStep('p', 'ghost', ['units'])],
      'p',
    );
    const e = thrownBy(() => sim.run(sales, prep));
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(StepRefusal);
    expect((e as Error).message).toBe("step 'p': source step 'ghost' has no simulated state");
  });

  it('a step of a kind the rules do not know is a plain Error naming the kind, never a refusal', () => {
    const mystery: IDataPrepV3Step = {
      id: 'x',
      kind: 'Mystery' as never,
      source: 'in',
      toTransformStep: () => ({}),
    };
    const e = thrownBy(() =>
      sim.run(sales, new DataPrepV3(sources, [new ImportStep('in', 'main'), mystery], 'x')),
    );
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(StepRefusal);
    expect((e as Error).message).toBe("step 'x': unknown step kind 'Mystery'");
  });

  it('control: a real refusal in the same position still returns a result and is not thrown', () => {
    const r = sim.run(
      sales,
      new DataPrepV3(
        sources,
        [new ImportStep('in', 'main'), new ProjectStep('p', 'in', ['nope'])],
        'p',
      ),
    );
    expect(r.refusedAt).toMatchObject({ stepId: 'p', ruleId: 'CFQ-DATAPREP-001' });
  });

  it('an import of a source table the chain never registered is CFQ-DATAPREP-014 at the import', () => {
    const r = sim.run(sales, new DataPrepV3(sources, [new ImportStep('in', 'other')], 'in'));
    expect(r.refusedAt).toEqual({
      stepIndex: 0,
      stepId: 'in',
      kind: 'Import',
      ruleId: 'CFQ-DATAPREP-014',
      message: "source table 'other' is not registered",
    });
  });
});

describe('v3 aggregate and append refusals the builder admits', () => {
  it('an aggregation with no InputColumnName is CFQ-DATAPREP-005 naming the output column', () => {
    const prep = base()
      .aggregateStep({
        groupBy: [],
        aggregations: [
          {
            newColumnId: 'n',
            newColumnName: 'n',
            aggregationFunction: {
              simpleAggregation: { functionType: DataPrepSimpleAggregationFunctionType.COUNT },
            },
          },
        ],
      })
      .toDataPrep();
    const r = sim.run(sales, prep);
    expect(r.refusedAt).toMatchObject({
      stepIndex: 1,
      stepId: 'step-2-aggregate',
      ruleId: 'CFQ-DATAPREP-005',
      message: "aggregation 'n' names no InputColumnName",
    });
  });

  it('an appended column in neither source is CFQ-DATAPREP-021, judged after every source column is found listed', () => {
    const prep = DataPrepV3.builder()
      .physicalTable('main', 'main')
      .physicalTable('lookup', 'lookup')
      .importStep({ id: 'm', sourceTableId: 'main' })
      .importStep({ id: 'l', sourceTableId: 'lookup' })
      .appendStep({
        source: 'm',
        second: 'l',
        appendedColumns: [
          { columnName: 'region_key', newColumnId: 'rk' },
          { columnName: 'units', newColumnId: 'u' },
          { columnName: 'active', newColumnId: 'a' },
          { columnName: 'lookup_key', newColumnId: 'lk' },
          { columnName: 'nope', newColumnId: 'x' },
        ],
      })
      .toDataPrep();
    const r = sim.run(sales, prep, { sources: { lookup }, inputSource: 'main' });
    expect(r.refusedAt).toMatchObject({
      stepId: 'step-3-append',
      ruleId: 'CFQ-DATAPREP-021',
      message: "appended column 'nope' is in neither source",
    });
  });
});

describe('v2 filter shapes and expression text the type checker cannot read', () => {
  const filterOp = (
    filterOperation: TransformOperation['filterOperation'],
  ): TransformOperation => ({
    filterOperation,
  });
  const run = (op: TransformOperation) => sim.run(sales, new DataPrepV2([op], []));
  const numeric = (columnName: string) => ({
    columnName,
    comparisonFilterCondition: {
      operatorProp: DataSetNumericComparisonFilterOperator.GREATER_THAN,
      value: { staticValue: 0 },
    },
  });

  it('a FilterOperation with no condition member, or with several, is CFQ-DATAPREP-005 naming the count', () => {
    const none = run(filterOp({}));
    expect(none.refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'filter-0',
      kind: 'filterOperation',
      ruleId: 'CFQ-DATAPREP-005',
      message:
        'a FilterOperation sets exactly one of ConditionExpression, DateFilterCondition, NumericFilterCondition and StringFilterCondition; this one sets 0',
    });
    const two = run(
      filterOp({ conditionExpression: '{units} > 0', numericFilterCondition: numeric('units') }),
    );
    expect(two.refusedAt).toMatchObject({ ruleId: 'CFQ-DATAPREP-005' });
    expect(two.refusedAt!.message).toContain('this one sets 2');
    const twoTyped = run(
      filterOp({
        numericFilterCondition: numeric('units'),
        stringFilterCondition: { columnName: 'nope' },
      }),
    );
    expect(twoTyped.refusedAt).toMatchObject({ ruleId: 'CFQ-DATAPREP-005' });
  });

  it('a typed condition on a missing column is refused whichever of the three it is', () => {
    const date = run(filterOp({ dateFilterCondition: { columnName: 'nope' } }));
    expect(date.refusedAt).toMatchObject({ ruleId: 'CFQ-DATAPREP-006', stepId: 'filter-0' });
    expect(date.findings[0].message).toContain("'nope'");
    const text = run(filterOp({ stringFilterCondition: { columnName: 'nope' } }));
    expect(text.refusedAt).toMatchObject({ ruleId: 'CFQ-DATAPREP-006' });
    expect(run(filterOp({ stringFilterCondition: { columnName: 'region_key' } })).findings).toEqual(
      [],
    );
  });

  it('a member set to null is absent: a record with one real member beside a null one is that member', () => {
    const op = {
      projectOperation: { projectedColumns: ['units'] },
      renameColumnOperation: null,
    } as unknown as TransformOperation;
    const r = run(op);
    expect(r.findings).toEqual([]);
    expect(r.schema).toEqual([{ name: 'units', qsType: QsType.INTEGER }]);
    const onlyNull = run({ renameColumnOperation: null } as unknown as TransformOperation);
    expect(onlyNull.refusedAt).toMatchObject({ ruleId: 'CFQ-DATAPREP-008' });
    expect(onlyNull.refusedAt!.message).toContain('sets 0');
  });

  it('Raw filter text that does not parse is a CFQ-EXPR-000 finding, never a thrown ParseError', () => {
    for (const text of ['{units} >', '', '{units} > 0)']) {
      const r = run(filterOp({ conditionExpression: text }));
      expect(r.refusedAt).toMatchObject({
        stepIndex: 0,
        stepId: 'filter-0',
        ruleId: 'CFQ-EXPR-000',
      });
      expect(r.findings[r.findings.length - 1]).toEqual({
        ruleId: 'CFQ-EXPR-000',
        severity: RuleSeverity.ERROR,
        path: 'dataprep/filter-0',
        message: r.refusedAt!.message,
      });
      expect(r.refusedAt!.message).toMatch(/position \d+/);
      expect(r.schema).toEqual([]);
    }
  });

  it('a call to a function the catalog lacks, in Raw text or rendered from a typed UnknownCall, is a CFQ-EXPR-010 finding', () => {
    const raw = run(filterOp({ conditionExpression: 'fooBar({units}) > 0' }));
    expect(raw.refusedAt).toMatchObject({
      ruleId: 'CFQ-EXPR-010',
      stepId: 'filter-0',
      message: "Function 'fooBar' is not supported",
    });
    const typed = sim.run(
      sales,
      DataPrepV2.builder()
        .filter(
          new BinaryOp(
            BinaryOperator.GT,
            new UnknownCall('fooBar', [new Field('units')]),
            Lit.numValue(0),
          ),
        )
        .toDataPrep(),
    );
    expect(typed.refusedAt).toMatchObject({ ruleId: 'CFQ-EXPR-010', stepId: 'filter-0' });
    // The same two ids reach a calculated column, named in the finding.
    const created = sim.run(
      sales,
      DataPrepV2.builder()
        .createColumns([{ name: 'bad', expr: new Raw('fooBar({units})') }])
        .toDataPrep(),
    );
    expect(created.refusedAt).toMatchObject({
      ruleId: 'CFQ-EXPR-010',
      stepId: 'create-columns-0',
    });
    const unparsable = sim.run(
      sales,
      DataPrepV2.builder()
        .createColumns([{ name: 'bad', expr: new Raw('{units} +') }])
        .toDataPrep(),
    );
    expect(unparsable.refusedAt).toMatchObject({
      ruleId: 'CFQ-EXPR-000',
      stepId: 'create-columns-0',
    });
  });

  it('a STRING column compared to a number is the type refusal CFQ-DATAPREP-006 (the ExpressionTypeError branch), and a rule crash is rethrown', () => {
    const compared = run(filterOp({ conditionExpression: '{region_key} > 1' }));
    expect(compared.refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'filter-0',
      kind: 'filterOperation',
      ruleId: 'CFQ-DATAPREP-006',
    });
    expect(compared.refusedAt!.message).toContain('Incompatible types in comparison');
    expect(compared.findings[0].message).toBe(compared.refusedAt!.message);
    // A rule that throws anything but a StepRefusal or an ExpressionTypeError is a bug, not a refusal: the error escapes.
    const crash = { projectOperation: { projectedColumns: 7 } } as unknown as TransformOperation;
    expect(() => run(crash)).toThrow(TypeError);
  });
});

describe('options.sources fills a v2 right side only when it has no columns', () => {
  const lookup = {
    name: 'lookup',
    columns: [
      { name: 'lookup_key', qsType: QsType.STRING },
      { name: 'price', qsType: QsType.DECIMAL },
    ],
  };
  const on = [{ left: 'region_key', right: 'lookup_key' }];

  it('a right side built with a schema keeps it although options.sources names its physicalTableId; a right side without columns takes it', () => {
    const built = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, on)
      .toDataPrep();
    const other = { name: 'lookup', columns: [{ name: 'lookup_key', qsType: QsType.STRING }] };
    const kept = sim.run(sales, built, { sources: { lookup: other } });
    expect(kept.findings).toEqual([]);
    expect(kept.schema.map((c) => c.name)).toEqual([
      'region_key',
      'units',
      'active',
      'lookup_key',
      'price',
    ]);
    const empty = new DataPrepV2(
      [],
      [
        {
          right: { physicalTableId: 'lookup', table: { name: 'lookup', columns: [] } },
          joinType: JoinType.LEFT,
          on,
        },
      ],
    );
    const filled = sim.run(sales, empty, { sources: { lookup } });
    expect(filled.findings).toEqual([]);
    expect(filled.schema.map((c) => c.name)).toEqual(kept.schema.map((c) => c.name));
    // With no schema anywhere the join rule reads an empty right side: its own refusal, never a TypeError.
    const none = sim.run(sales, empty);
    expect(none.refusedAt).toMatchObject({ stepIndex: 0, stepId: 'join-0', kind: 'join' });
  });
});

describe('source tables and destinations named like Object.prototype members, and a destination that is no step', () => {
  it('a v3 source registered under constructor simulates, and an import of a source named toString with no schema is the no-schema refusal', () => {
    const named = DataPrepV3.builder()
      .physicalTable('constructor', 'main')
      .importStep({ id: 'in', sourceTableId: 'constructor' })
      .toDataPrep();
    const r = sim.run(sales, named);
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => c.name)).toEqual(['region_key', 'units', 'active']);
    const typed = { name: 'main', columns: [{ name: 'units', qsType: QsType.DECIMAL }] };
    expect(sim.run(sales, named, { sources: { constructor: typed } }).schema).toEqual([
      { name: 'units', qsType: QsType.DECIMAL },
    ]);
    // Two physical sources; the input binds to `b`, and `toString` has no schema anywhere: the import's own refusal, never a TypeError.
    const two = DataPrepV3.builder()
      .physicalTable('toString', 'main')
      .physicalTable('b', 'b')
      .importStep({ id: 'ts', sourceTableId: 'toString' })
      .importStep({ id: 'bb', sourceTableId: 'b' })
      .joinStep({
        source: 'ts',
        right: 'bb',
        joinType: JoinType.LEFT,
        on: [{ left: 'region_key', right: 'k' }],
      })
      .toDataPrep();
    const unbound = sim.run(sales, two, { inputSource: 'b' });
    expect(unbound.refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'ts',
      kind: 'Import',
      ruleId: 'CFQ-DATAPREP-014',
    });
    expect(unbound.findings[0].message).toContain("'toString'");
  });

  it('a v2 join whose right side is the physical table constructor reads its schema from options.sources by own key only', () => {
    const chain = DataPrepV2.builder()
      .join({ physicalTableId: 'constructor', table: { name: 'c', columns: [] } }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
      ])
      .toDataPrep();
    // No schema given under that key (the prototype's `constructor` is not an own key): the right side has no columns and no
    // schema, so the join is refused at the join, never simulated against an empty table.
    const none = sim.run(sales, chain, { sources: {} });
    expect(none.refusedAt).toMatchObject({ stepId: 'join-0', ruleId: 'CFQ-DATAPREP-014' });
    const given = sim.run(sales, chain, { sources: { constructor: lookup } });
    expect(given.findings).toEqual([]);
    expect(given.schema.map((c) => c.name)).toEqual([
      'region_key',
      'units',
      'active',
      'lookup_key',
      'units__join_0',
    ]);
  });

  it('a v2 join whose right side has no columns and no schema under its id is refused at join-<i> naming the id, whatever the options hold, and a right side that carries columns is never asked for one', () => {
    const empty = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: { name: 'lookup', columns: [] } }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
      ])
      .toDataPrep();
    const noSources = sim.run(sales, empty);
    const otherKey = sim.run(sales, empty, { sources: { elsewhere: lookup } });
    const nullEntry = sim.run(sales, empty, {
      sources: { lookup: null as unknown as typeof lookup },
    });
    // A schema given with no columns is no schema: the same refusal, never a join simulated against an empty table.
    const emptySchema = sim.run(sales, empty, {
      sources: { lookup: { name: 'lookup', columns: [] } },
    });
    for (const r of [noSources, otherKey, nullEntry, emptySchema]) {
      expect(r.refusedAt).toMatchObject({
        stepIndex: 0,
        stepId: 'join-0',
        kind: 'join',
        ruleId: 'CFQ-DATAPREP-014',
      });
      expect(r.schema).toEqual([]);
      // The refusal is the last finding, at the join's own path, and names the right side and the option that would fix it.
      expect(r.findings[r.findings.length - 1]).toMatchObject({
        ruleId: 'CFQ-DATAPREP-014',
        path: 'dataprep/join-0',
      });
      expect(r.refusedAt!.message).toContain("'lookup'");
      expect(r.refusedAt!.message).toContain('options.sources');
    }
    // The second join is the one named when the first resolves: the index in the refusal is the join's own.
    const two = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
      ])
      .join({ physicalTableId: 'other', table: { name: 'other', columns: [] } }, JoinType.LEFT, [
        { left: 'region_key', right: 'k' },
      ])
      .toDataPrep();
    expect(sim.run(sales, two).refusedAt).toMatchObject({
      stepIndex: 1,
      stepId: 'join-1',
      ruleId: 'CFQ-DATAPREP-014',
    });
    // Control: a right side that carries its columns needs no entry in options.sources.
    const full = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
      ])
      .toDataPrep();
    expect(sim.run(sales, full).refusedAt).toBeUndefined();
  });

  it("everything after the table id is the caller's explanation: options.sources by default, the caller's own text from simulatorWithSchemaExplanation", () => {
    const empty = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: { name: 'lookup', columns: [] } }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
      ])
      .toDataPrep();
    const plain = sim.run(sales, empty).refusedAt!.message;
    expect(plain).toContain('options.sources has no schema with columns');
    expect(plain).toContain('build the chain with a right table that carries its columns');
    expect(plain).not.toContain('DataPrepV2.builder()');
    const custom = simulatorWithSchemaExplanation((id) => `use the caller text for ${id}`).run(
      sales,
      empty,
    ).refusedAt!;
    expect(custom.message).toBe(
      "no columns are known for the right side 'lookup' of this join: use the caller text for lookup",
    );
    // A caller that supplies its own explanation gets no fixed options.sources clause.
    expect(custom.message).not.toContain('options.sources');
    // The explanation is per simulator: the plain one is unchanged after the custom one ran.
    expect(sim.run(sales, empty).refusedAt!.message).toBe(plain);
  });

  it.each([
    ['columns: null', { name: 'lookup', columns: null }],
    ['no columns member', { name: 'lookup' }],
    ['columns that is not an array', { name: 'lookup', columns: 'region_key' }],
  ])(
    'a sources entry with %s is refused as CFQ-DATAPREP-014 by name, never a TypeError',
    (_label, entry) => {
      const empty = DataPrepV2.builder()
        .join(
          { physicalTableId: 'lookup', table: { name: 'lookup', columns: [] } },
          JoinType.LEFT,
          [{ left: 'region_key', right: 'lookup_key' }],
        )
        .toDataPrep();
      const r = sim.run(sales, empty, { sources: { lookup: entry as never } });
      expect(r.schema).toEqual([]);
      expect(r.refusedAt).toMatchObject({
        stepIndex: -1,
        stepId: 'chain',
        ruleId: 'CFQ-DATAPREP-014',
      });
      expect(r.refusedAt!.message).toContain("'lookup'");
    },
  );

  const v3Chain = () =>
    new DataPrepV3(
      { main: { physicalTableId: 'main' } },
      [new ImportStep('in', 'main'), new ProjectStep('p', 'in', ['units'])],
      'p',
    );

  it.each([
    ['a column that is null', { name: 'lookup', columns: [null] }],
    ['a column with no string name', { name: 'lookup', columns: [{ name: 7 }] }],
  ])('a v2 sources entry with %s is refused by key before any join reads it', (_label, entry) => {
    const chain = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
      ])
      .toDataPrep();
    const r = sim.run(sales, chain, { sources: { unused: entry as never } });
    expect(r.refusedAt).toMatchObject({
      stepIndex: -1,
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-014',
    });
    expect(r.refusedAt!.message).toContain("'unused'");
  });

  it('a v3 sources entry with columns: null is refused by key, never a TypeError', () => {
    const r = sim.run(sales, v3Chain(), {
      sources: { main: { name: 'main', columns: null } as never },
    });
    expect(r.schema).toEqual([]);
    expect(r.refusedAt).toMatchObject({
      stepIndex: -1,
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-014',
    });
    expect(r.refusedAt!.message).toContain("'main'");
  });

  it('a valid v3 sources entry still runs, and so does an entry that holds undefined', () => {
    expect(sim.run(sales, v3Chain(), { sources: { main: sales } }).refusedAt).toBeUndefined();
    expect(
      sim.run(sales, v3Chain(), { sources: { other: undefined as never } }).refusedAt,
    ).toBeUndefined();
  });

  it('a chain whose destination names no step is refused at the chain level, never the last schema in its place', () => {
    const prep = new DataPrepV3(
      { main: { physicalTableId: 'main' } },
      [new ImportStep('in', 'main'), new ProjectStep('p', 'in', ['units'])],
      'ghost',
    );
    const r = sim.run(sales, prep);
    expect(r.refusedAt).toEqual({
      stepIndex: -1,
      stepId: 'chain',
      kind: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
      message: r.findings[0].message,
    });
    expect(r.findings[0].path).toBe('dataprep/chain');
    expect(r.findings[0].message).toContain("'ghost'");
    expect(r.schema).toEqual([]);
    // The builder never admits such a destination, so the simulator's check is reached through the public constructor alone.
    expect(() =>
      DataPrepV3.builder()
        .physicalTable('main', 'main')
        .importStep({ id: 'in', sourceTableId: 'main' })
        .destination('ghost'),
    ).toThrow(/'ghost'/);
  });
});

describe('SchemaState.cast', () => {
  it('is a no-op for a name the state does not hold (the rules require the column first)', () => {
    const state = new SchemaState();
    state.cast('nope', QsType.STRING);
    expect(state.names()).toEqual([]);
    expect(state.has('nope')).toBe(false);
  });
});

describe('the struct-only modules carry no runtime value', () => {
  // step-context.ts and v3/inputs.ts declare interfaces only, so every importer elides them at compile time; a runtime
  // export added to either would reach the jsii assembly through a module no caller loads. The check reads the modules.
  const runtimeExports = (mod: object) =>
    Object.keys(mod).filter((k) => k !== 'default' && k !== '__esModule');

  it('step-context.ts exports nothing at runtime', () => {
    expect(runtimeExports(stepContext)).toEqual([]);
  });

  it('v3/inputs.ts exports nothing at runtime', () => {
    expect(runtimeExports(inputs)).toEqual([]);
  });
});

describe('a v2 join whose right side holds no table', () => {
  const keys = [{ left: 'region_key', right: 'lookup_key' }];
  const forged = (right: object, joinType = JoinType.LEFT) =>
    new DataPrepV2([], [{ right: right as never, joinType, on: keys }]);

  it('is CFQ-DATAPREP-005 at the join, naming the side, never a TypeError out of the right table read', () => {
    for (const right of [
      { physicalTableId: 'lookup' },
      { physicalTableId: 'lookup', table: null },
    ]) {
      const r = sim.run(sales, forged(right));
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-005', path: 'dataprep/join-0' });
      expect(r.findings[0].message).toContain("'lookup'");
      expect(r.refusedAt).toMatchObject({ stepIndex: 0, kind: 'join', stepId: 'join-0' });
    }
  });

  it('is refused the same way when the chain is lowered', () => {
    expect(() =>
      forged({ physicalTableId: 'lookup' }).toLogicalTableMap('sales', ['region_key']),
    ).toThrow(/CFQ-DATAPREP-005 at join-0: .*'lookup'/);
  });

  it('a right side with a table still reaches the schema checks it always did', () => {
    const r = sim.run(sales, forged({ physicalTableId: 'lookup', table: lookup }));
    expect(r.findings).toEqual([]);
  });
});

describe('the CFQ-DATAPREP-005 rule row names the parent-column type refusal', () => {
  const row = DataPrepChecks.DATAPREP_RULE_ROWS.find((r) => r.id === 'CFQ-DATAPREP-005')!;

  it('a bound parent with a column type InputColumnDataType has no member for is refused 005 at the chain, naming the column', () => {
    const parent = {
      node: { path: 'App/Parent' },
      outputColumns: () => [{ name: 'shape', qsType: 'GEOMETRY' }],
    } as unknown as DataSet;
    expect(() => DataPrepV3.builder().parentDataSet('p', { dataSet: parent })).toThrow(
      expect.objectContaining({
        stepIndex: -1,
        kind: 'chain',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: expect.stringContaining("column 'shape' of type GEOMETRY"),
      }),
    );
    expect(() => DataPrepV3.builder().parentDataSet('p', { dataSet: parent })).toThrow(
      DataPrepStepError,
    );
  });

  it('the row text states that refusal', () => {
    expect(row.summary).toContain(
      'a bound parent DataSet column whose type InputColumnDataType has no member for',
    );
  });

  it("the row no longer claims an Alias equal to another step's id is refused", () => {
    expect(row.summary).not.toContain("equal to another step's id");
    expect(row.summary).toContain('a repeated step Alias');
  });
});
