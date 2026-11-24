// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { join as joinPath } from 'path';
import { QsType } from '../../src';
import { MapKeys, toApiJson } from '../../src/constructs/serialize';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2, V2_REPLAY_MEMBERS } from '../../src/dataprep/v2/dataprep-v2';
import { JoinType } from '../../src/dataprep/v2/join';
import { DataPrepStepError } from '../../src/errors';
import { Raw } from '../../src/expr';
import {
  ColumnDataSubType,
  ColumnDataType,
  ColumnTagName,
  DataSetNumericComparisonFilterOperator,
  GeoSpatialDataRole,
  NewDefaultValues,
  TransformOperation,
} from '../../src/generated';
import { MEMBER_NAMES } from '../../src/generated/names';

/** Source text without comments, so a call named in prose is not read as a call. */
function codeOf(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/**
 * The argument texts of every `<name>(` call in `code` (a generic argument list after the name is skipped), split at the
 * top-level commas; the calls are read by bracket depth, so a nested call or a template string does not split an argument.
 */
function callsOf(code: string, name: string): string[][] {
  const calls: string[][] = [];
  for (const m of code.matchAll(new RegExp(`\\b${name}(?:<[^()]*?>)?\\(`, 'g'))) {
    // The function's own declaration is not a call.
    if (code.slice(Math.max(0, m.index - 9), m.index) === 'function ') {
      continue;
    }
    const args: string[] = [];
    let arg = '';
    let depth = 1;
    for (let i = m.index + m[0].length; i < code.length; i++) {
      const ch = code[i];
      if ('([{'.includes(ch)) {
        depth++;
      } else if (')]}'.includes(ch)) {
        depth--;
        if (depth === 0) {
          break;
        }
      }
      if (ch === ',' && depth === 1) {
        args.push(arg.trim());
        arg = '';
      } else {
        arg += ch;
      }
    }
    args.push(arg.trim());
    calls.push(args.filter((a) => a !== ''));
  }
  return calls;
}

/**
 * Reads the `need(value, what, member, shape)` calls of v2's replay source: every call must pass four arguments, the member as
 * a literal, one of the three shapes, and a value expression that ends in that very member (so the message label is the member
 * the code reads). Returns the members the calls name and every problem found.
 */
function needCallsOf(text: string): { members: string[]; problems: string[] } {
  const calls = callsOf(codeOf(text), 'need');
  const members: string[] = [];
  const problems: string[] = [];
  for (const args of calls) {
    const member = /^'([A-Za-z]+)'$/.exec(args[2] ?? '')?.[1];
    if (
      args.length !== 4 ||
      member === undefined ||
      !/^'(list|records|texts|text|map)'$/.test(args[3])
    ) {
      problems.push(`need(${args.join(', ')}) does not pass a literal member and a literal shape`);
      continue;
    }
    members.push(member);
    if (!new RegExp(`(?:\\.|\\?\\.)${member}$`).test(args[0])) {
      problems.push(`need(${args[0]}, ..., '${member}') labels a value that is not that member`);
    }
  }
  return { members, problems };
}

const lookupSide = {
  physicalTableId: 'lookup',
  table: { name: 'lookup', columns: [{ name: 'lookup_key', qsType: QsType.STRING }] },
};
const arn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/p';

describe('DataPrepV2.fromSteps replays every operation record onto the builder', () => {
  it('a join the builder refuses is a DataPrepStepError at join-<i> with the join refusal as the cause', () => {
    const joins = [{ right: lookupSide, joinType: JoinType.LEFT, on: [] }];
    expect(() => DataPrepV2.fromSteps([], joins)).toThrow(DataPrepStepError);
    expect(() => DataPrepV2.fromSteps([], joins)).toThrow(
      expect.objectContaining({
        stepIndex: 0,
        kind: 'join',
        stepId: 'join-0',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: 'a join needs at least one ON condition',
      }),
    );
    // The index is the join's position: a good first join leaves the second one named join-1.
    const good = {
      right: lookupSide,
      joinType: JoinType.LEFT,
      on: [{ left: 'k', right: 'lookup_key' }],
    };
    expect(() => DataPrepV2.fromSteps([], [good, joins[0]])).toThrow(
      expect.objectContaining({ stepIndex: 1, stepId: 'join-1' }),
    );
    expect(DataPrepV2.fromSteps([], [good]).joins).toEqual([good]);
  });

  it('a cast with a SubType, a filter with a typed condition and an override with non-string values go through rawOperation unchanged', () => {
    const subTyped: TransformOperation = {
      castColumnTypeOperation: {
        columnName: 'units',
        newColumnType: ColumnDataType.DECIMAL,
        subType: ColumnDataSubType.FIXED,
      },
    };
    const typedFilter: TransformOperation = {
      filterOperation: {
        numericFilterCondition: {
          columnName: 'units',
          comparisonFilterCondition: {
            operatorProp: DataSetNumericComparisonFilterOperator.GREATER_THAN,
            value: { staticValue: 0 },
          },
        },
      },
    };
    const integerOverride: TransformOperation = {
      overrideDatasetParameterOperation: {
        parameterName: 'Limit',
        newDefaultValues: { integerStaticValues: [10] },
      },
    };
    const renamedOverride: TransformOperation = {
      overrideDatasetParameterOperation: {
        parameterName: 'Region',
        newParameterName: 'Market',
        newDefaultValues: { stringStaticValues: ['EU'] },
      },
    };
    const prep = DataPrepV2.fromSteps([subTyped, typedFilter, integerOverride, renamedOverride]);
    expect(prep.steps).toEqual([subTyped, typedFilter, integerOverride, renamedOverride]);
    // The record is copied, never shared with the caller's object.
    expect(prep.steps[0]).not.toBe(subTyped);
    expect(prep.requiresSpice).toBe(true);
  });

  it('a cast with a format, a condition filter, tag, untag and a string override are re-run through the typed builder methods and come out equal', () => {
    const steps: TransformOperation[] = [
      {
        castColumnTypeOperation: {
          columnName: 'day',
          newColumnType: ColumnDataType.DATETIME,
          format: 'yyyy-MM-dd',
        },
      },
      { filterOperation: { conditionExpression: '{units} > 0' } },
      {
        tagColumnOperation: {
          columnName: 'city',
          tags: [{ columnGeographicRole: GeoSpatialDataRole.CITY }],
        },
      },
      {
        untagColumnOperation: {
          columnName: 'city',
          tagNames: [ColumnTagName.COLUMN_GEOGRAPHIC_ROLE],
        },
      },
      {
        overrideDatasetParameterOperation: {
          parameterName: 'Region',
          newDefaultValues: { stringStaticValues: ['EU', 'NA'] },
        },
      },
    ];
    const prep = DataPrepV2.fromSteps(steps);
    expect(prep.steps).toEqual(steps);
    expect(prep.requiresSpice).toBe(false);
  });

  it("a record the typed method refuses names the builder's step (<kind>-<i>) and the record's member as the kind", () => {
    const steps: TransformOperation[] = [
      { filterOperation: { conditionExpression: '{units} > 0' } },
      { tagColumnOperation: { columnName: 'city', tags: [] } },
    ];
    expect(() => DataPrepV2.fromSteps(steps)).toThrow(
      expect.objectContaining({
        stepIndex: 1,
        kind: 'tagColumnOperation',
        stepId: 'tag-1',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: 'Tags must hold 1-16 items',
      }),
    );
    expect(() =>
      DataPrepV2.fromSteps([
        { untagColumnOperation: { columnName: 'city', tagNames: ['BOGUS' as never] } },
      ]),
    ).toThrow(expect.objectContaining({ stepId: 'untag-0', ruleId: 'CFQ-DATAPREP-005' }));
    expect(() =>
      DataPrepV2.fromSteps([
        {
          overrideDatasetParameterOperation: {
            parameterName: 'my-param',
            newDefaultValues: { stringStaticValues: ['x'] },
          },
        },
      ]),
    ).toThrow(
      expect.objectContaining({ stepId: 'override-parameter-0', ruleId: 'CFQ-DATAPREP-005' }),
    );
  });

  it('a record whose one member is not a TransformOperation member (a newer model) is a shape refusal at <member>-<i>, the name the simulator gives the same record, never a crash', () => {
    const foreign = { fooOperation: { x: 1 } } as unknown as TransformOperation;
    expect(() => DataPrepV2.fromSteps([foreign])).toThrow(DataPrepStepError);
    expect(() => DataPrepV2.fromSteps([foreign])).toThrow(
      expect.objectContaining({
        stepIndex: 0,
        kind: 'fooOperation',
        stepId: 'foo-0',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: 'a TransformOperation with no recognized member',
      }),
    );
  });
});

describe('DataPrepV2.fromJson refuses the LogicalTableMap shapes the lowering never writes', () => {
  const join = (LeftOperand: string, RightOperand: string) => ({
    Alias: `${LeftOperand}-${RightOperand}`,
    Source: {
      JoinInstruction: { LeftOperand, RightOperand, Type: 'LEFT', OnClause: '{a} = {b}' },
    },
  });

  it('a right operand that is not a physical table (a DataSetArn source) is refused at the join by its forward index', () => {
    const map = {
      main: { Alias: 'main', Source: { PhysicalTableId: 'main' } },
      parent: { Alias: 'parent', Source: { DataSetArn: arn } },
      j0: join('main', 'parent'),
    };
    expect(() => DataPrepV2.fromJson(map)).toThrow(DataPrepStepError);
    expect(() => DataPrepV2.fromJson(map)).toThrow(
      expect.objectContaining({
        stepIndex: 0,
        kind: 'join',
        stepId: 'join-0',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: "right operand 'parent' is not a physical table",
      }),
    );
    // A right operand that is itself a join (nested on the right, which the lowering never emits) is the same refusal.
    const nested = {
      main: { Alias: 'main', Source: { PhysicalTableId: 'main' } },
      b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
      c: { Alias: 'c', Source: { PhysicalTableId: 'c' } },
      jr: join('b', 'c'),
      j0: join('main', 'jr'),
    };
    expect(() => DataPrepV2.fromJson(nested)).toThrow(
      expect.objectContaining({
        stepId: 'join-0',
        causeMessage: "right operand 'jr' is not a physical table",
      }),
    );
  });

  it('a main table that is not a physical table (the walk ends on a DataSetArn source) is a chain-level refusal', () => {
    const map = {
      parent: { Alias: 'parent', Source: { DataSetArn: arn } },
      b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
      j0: join('parent', 'b'),
    };
    expect(() => DataPrepV2.fromJson(map)).toThrow(DataPrepStepError);
    expect(() => DataPrepV2.fromJson(map)).toThrow(
      expect.objectContaining({
        stepIndex: -1,
        kind: 'chain',
        stepId: 'chain',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: 'the main logical table is not a physical table',
      }),
    );
    // The same shape with no join at all: the one table is the terminal and the main table at once.
    expect(() =>
      DataPrepV2.fromJson({ parent: { Alias: 'parent', Source: { DataSetArn: arn } } }),
    ).toThrow(
      expect.objectContaining({ stepId: 'chain', causeMessage: expect.stringContaining('main') }),
    );
  });
});

describe('DataPrepV2.fromJson reads names as own keys and undoes only the lowering renames of its own join', () => {
  const twoTables = (OnClause: string, leftId = 'a') => ({
    [leftId]: { Alias: leftId, Source: { PhysicalTableId: leftId } },
    b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
    j: {
      Alias: 'j',
      Source: {
        JoinInstruction: { LeftOperand: leftId, RightOperand: 'b', Type: 'LEFT', OnClause },
      },
    },
  });

  it('a right join column named constructor, toString, valueOf or __proto__ round-trips byte-identical', () => {
    for (const name of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) {
      const clause = `{id} = {${name}}`;
      const prep = DataPrepV2.fromJson(twoTables(clause));
      expect(prep.joins[0].on).toEqual([{ left: 'id', right: name }]);
      const lowered = prep.toLogicalTableMap('a', ['id']);
      expect(lowered.j0.source.joinInstruction?.onClause).toBe(clause);
    }
  });

  it('a logical table named constructor is an ordinary key: as the left operand it rebuilds the join, and when absent it is the operand refusal, never a TypeError', () => {
    const prep = DataPrepV2.fromJson(twoTables('{id} = {k}', 'constructor'));
    expect(prep.joins).toHaveLength(1);
    expect(prep.joins[0].right.physicalTableId).toBe('b');
    expect(prep.toLogicalTableMap('constructor', ['id']).main.source.physicalTableId).toBe(
      'constructor',
    );
    const missing = {
      b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
      j: {
        Alias: 'j',
        Source: {
          JoinInstruction: {
            LeftOperand: 'constructor',
            RightOperand: 'b',
            Type: 'LEFT',
            OnClause: '{id} = {k}',
          },
        },
      },
    };
    expect(() => DataPrepV2.fromJson(missing)).toThrow(DataPrepStepError);
    expect(() => DataPrepV2.fromJson(missing)).toThrow(
      expect.objectContaining({
        stepId: 'join-0',
        causeMessage: "join operand 'constructor' is not in the LogicalTableMap",
      }),
    );
    // The same for a right operand that is a prototype member name and absent.
    const missingRight = {
      a: { Alias: 'a', Source: { PhysicalTableId: 'a' } },
      j: {
        Alias: 'j',
        Source: {
          JoinInstruction: {
            LeftOperand: 'a',
            RightOperand: 'toString',
            Type: 'LEFT',
            OnClause: '{id} = {k}',
          },
        },
      },
    };
    expect(() => DataPrepV2.fromJson(missingRight)).toThrow(
      expect.objectContaining({ causeMessage: expect.stringContaining("'toString'") }),
    );
  });

  it("undoes a trailing rename only when it is this join's own `<name>__join_<i>` collision rename", () => {
    const sales = ['region_key', 'x'];
    const right = {
      physicalTableId: 'lookup',
      table: {
        name: 'lookup',
        columns: [
          { name: 'lookup_key', qsType: QsType.STRING },
          { name: 'x', qsType: QsType.INTEGER },
          { name: 'total', qsType: QsType.INTEGER },
        ],
      },
    };
    // A user's own rename to a name that merely ends in `__join_0` (its stem is not the source column), and then the lowering's
    // collision rename of `x` (also on the left), which is the one shape the inverse undoes.
    const prep = DataPrepV2.builder()
      .join(
        { ...right, prep: DataPrepV2.builder().rename('total', 'sum__join_0').toDataPrep() },
        JoinType.LEFT,
        [{ left: 'region_key', right: 'lookup_key' }],
      )
      .toDataPrep();
    const lowered = prep.toLogicalTableMap('sales', sales);
    expect(lowered.r0.dataTransforms).toEqual([
      { renameColumnOperation: { columnName: 'total', newColumnName: 'sum__join_0' } },
      { renameColumnOperation: { columnName: 'x', newColumnName: 'x__join_0' } },
    ]);
    const back = DataPrepV2.fromJson(toApiJson(new MapKeys(lowered)) as { [key: string]: unknown });
    expect(back.joins[0].right.prep?.steps).toEqual([
      { renameColumnOperation: { columnName: 'total', newColumnName: 'sum__join_0' } },
    ]);
    // A second join's collision rename carries index 1; a rename with index 0 at its tail is a user's and stays.
    const second = DataPrepV2.builder()
      .join({ ...right, physicalTableId: 'first' }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
      ])
      .join(
        { ...right, prep: DataPrepV2.builder().rename('total', 'x__join_0').toDataPrep() },
        JoinType.LEFT,
        [{ left: 'region_key', right: 'lookup_key' }],
      )
      .toDataPrep();
    const loweredSecond = second.toLogicalTableMap('sales', sales);
    const backSecond = DataPrepV2.fromJson(
      toApiJson(new MapKeys(loweredSecond)) as { [key: string]: unknown },
    );
    expect(backSecond.joins[1].right.prep?.steps).toEqual([
      { renameColumnOperation: { columnName: 'total', newColumnName: 'x__join_0' } },
    ]);
  });

  it('an overrideParameter record takes the typed route only when NewDefaultValues holds exactly StringStaticValues', () => {
    const mixed: TransformOperation = {
      overrideDatasetParameterOperation: {
        parameterName: 'P',
        newDefaultValues: { stringStaticValues: ['a'], integerStaticValues: [1] },
      },
    };
    const dates: TransformOperation = {
      overrideDatasetParameterOperation: {
        parameterName: 'D',
        newDefaultValues: { dateTimeStaticValues: ['2026-01-01T00:00:00Z'] },
      },
    };
    expect(DataPrepV2.fromSteps([mixed, dates]).steps).toEqual([mixed, dates]);
    // The typed route refuses a ParameterName outside its pattern; the mixed record bypasses it and is kept as written.
    const badName = (newDefaultValues: NewDefaultValues): TransformOperation => ({
      overrideDatasetParameterOperation: { parameterName: 'my-param', newDefaultValues },
    });
    expect(() => DataPrepV2.fromSteps([badName({ stringStaticValues: ['x'] })])).toThrow(
      expect.objectContaining({ stepId: 'override-parameter-0' }),
    );
    expect(
      DataPrepV2.fromSteps([badName({ stringStaticValues: ['x'], integerStaticValues: [1] })])
        .steps,
    ).toEqual([badName({ stringStaticValues: ['x'], integerStaticValues: [1] })]);
  });

  it('a ProjectOperation without ProjectedColumns is kept as written, so the simulator refuses it with CFQ-DATAPREP-005', () => {
    const op: TransformOperation = { projectOperation: {} };
    expect(DataPrepV2.fromSteps([op]).steps).toEqual([op]);
    const fromJson = DataPrepV2.fromJson({
      t: {
        Alias: 't',
        Source: { PhysicalTableId: 't' },
        DataTransforms: [{ ProjectOperation: {} }],
      },
    });
    expect(fromJson.steps).toEqual([op]);
    const r = new DataPrepSimulator().run(
      { name: 't', columns: [{ name: 'id', qsType: QsType.STRING }] },
      fromJson,
    );
    expect(r.refusedAt).toMatchObject({ stepId: 'project-0', ruleId: 'CFQ-DATAPREP-005' });
  });
});

describe('DataPrepV2 factories refuse malformed records as DataPrepStepError, name right-side refusals by join, and re-lower byte-identically', () => {
  const sales = {
    name: 'sales',
    columns: [
      { name: 'region_key', qsType: QsType.STRING },
      { name: 'units', qsType: QsType.INTEGER },
      { name: 'city', qsType: QsType.STRING },
    ],
  };
  const lookup = {
    name: 'lookup',
    columns: [
      { name: 'lookup_key', qsType: QsType.STRING },
      { name: 'units', qsType: QsType.INTEGER },
    ],
  };
  const mainCols = sales.columns.map((c) => c.name);
  const table = (DataTransforms: unknown[]) => ({
    t: { Alias: 't', Source: { PhysicalTableId: 't' }, DataTransforms },
  });
  const joined = (JoinInstruction: { [key: string]: unknown }) => ({
    a: { Alias: 'a', Source: { PhysicalTableId: 'a' } },
    b: { Alias: 'b', Source: { PhysicalTableId: 'b' } },
    j: { Alias: 'j', Source: { JoinInstruction } },
  });
  const refuses = (run: () => unknown, fields: object) => {
    expect(run).not.toThrow(TypeError);
    expect(run).toThrow(DataPrepStepError);
    expect(run).toThrow(expect.objectContaining(fields));
  };

  it('a logical table without Source, a JoinInstruction without OnClause or an operand, and an operation without the member it dereferences are shape refusals naming the record', () => {
    refuses(() => DataPrepV2.fromJson({ t: { Alias: 't' } }), {
      stepIndex: -1,
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: "logical table 't' lacks its Source member",
    });
    refuses(() => DataPrepV2.fromJson({ t: null }), {
      stepId: 'chain',
      causeMessage: "logical table 't' lacks its Source member",
    });
    refuses(
      () => DataPrepV2.fromJson(joined({ LeftOperand: 'a', RightOperand: 'b', Type: 'LEFT' })),
      {
        stepIndex: 0,
        kind: 'join',
        stepId: 'join-0',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: "JoinInstruction 'join-0' lacks its OnClause member",
      },
    );
    refuses(
      () => DataPrepV2.fromJson(joined({ LeftOperand: 'a', Type: 'LEFT', OnClause: '{x} = {y}' })),
      { stepId: 'chain', causeMessage: "JoinInstruction of 'j' lacks its RightOperand member" },
    );
    refuses(() => DataPrepV2.fromJson(table([{ TagColumnOperation: { ColumnName: 'a' } }])), {
      stepIndex: 0,
      kind: 'tagColumnOperation',
      stepId: 'tag-0',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'TagColumnOperation lacks its Tags member',
    });
    refuses(() => DataPrepV2.fromJson(table([{ CreateColumnsOperation: {} }])), {
      stepId: 'create-columns-0',
      causeMessage: 'CreateColumnsOperation lacks its Columns member',
    });
    refuses(() => DataPrepV2.fromJson(table([{ UntagColumnOperation: { ColumnName: 'a' } }])), {
      causeMessage: 'UntagColumnOperation lacks its TagNames member',
    });
    refuses(() => DataPrepV2.fromJson(table([{ RenameColumnOperation: { ColumnName: 'a' } }])), {
      causeMessage: 'RenameColumnOperation lacks its NewColumnName member',
    });
    refuses(
      () =>
        DataPrepV2.fromSteps([
          { tagColumnOperation: { columnName: 'a' } } as unknown as TransformOperation,
        ]),
      { stepId: 'tag-0', causeMessage: 'TagColumnOperation lacks its Tags member' },
    );
  });

  it('the join Type and a cast NewColumnType are read through tables: a value outside the enum is a shape refusal, a member inside it is the enum member', () => {
    expect(
      DataPrepV2.fromJson(
        joined({ LeftOperand: 'a', RightOperand: 'b', Type: 'RIGHT', OnClause: '{x} = {y}' }),
      ).joins[0].joinType,
    ).toBe(JoinType.RIGHT);
    refuses(
      () =>
        DataPrepV2.fromJson(
          joined({ LeftOperand: 'a', RightOperand: 'b', Type: 'CROSS', OnClause: '{x} = {y}' }),
        ),
      {
        stepId: 'join-0',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: "join Type 'CROSS' is not one of INNER, OUTER, LEFT, RIGHT",
      },
    );
    const cast = (NewColumnType: string) =>
      DataPrepV2.fromJson(
        table([{ CastColumnTypeOperation: { ColumnName: 'units', NewColumnType } }]),
      );
    expect(cast('DECIMAL').steps).toEqual([
      { castColumnTypeOperation: { columnName: 'units', newColumnType: ColumnDataType.DECIMAL } },
    ]);
    refuses(() => cast('BOOLEAN'), {
      stepId: 'cast-0',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: "NewColumnType 'BOOLEAN' is not one of STRING, INTEGER, DECIMAL, DATETIME",
    });
  });

  it("a refused right-side transform is this join's refusal at join-<i>/<inner step>, never the text of a main-chain step", () => {
    const bad = {
      a: { Alias: 'a', Source: { PhysicalTableId: 'a' } },
      b: {
        Alias: 'b',
        Source: { PhysicalTableId: 'b' },
        DataTransforms: [{ ProjectOperation: { ProjectedColumns: ['x', 'x'] } }],
      },
      c: { Alias: 'c', Source: { PhysicalTableId: 'c' } },
      j0: {
        Alias: 'j0',
        Source: {
          JoinInstruction: {
            LeftOperand: 'a',
            RightOperand: 'c',
            Type: 'LEFT',
            OnClause: '{k} = {k2}',
          },
        },
      },
      j1: {
        Alias: 'j1',
        Source: {
          JoinInstruction: {
            LeftOperand: 'j0',
            RightOperand: 'b',
            Type: 'LEFT',
            OnClause: '{k} = {x}',
          },
        },
      },
    };
    refuses(() => DataPrepV2.fromJson(bad), {
      stepIndex: 1,
      kind: 'join',
      stepId: 'join-1/project-0',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: "projected column 'x' is listed twice",
    });
    expect(() => DataPrepV2.fromJson(bad)).toThrow(
      /step 1 \(join\): CFQ-DATAPREP-005 at dataprep\/join-1\/project-0: /,
    );
  });

  it('a chain read back from JSON lowers again byte-identically: the collision renames it carried are written again although its right side has no columns', () => {
    const prep = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
        { left: 'units', right: 'units' },
      ])
      .rename('units', 'Units')
      .toDataPrep();
    const json = prep.toDataSetProperties('sales', mainCols);
    expect(json.LogicalTableMap.j0.Source.JoinInstruction.OnClause).toBe(
      '{region_key} = {lookup_key} AND {units} = {units__join_0}',
    );
    const back = DataPrepV2.fromJson(json.LogicalTableMap);
    expect(back.joins[0].on).toEqual([
      { left: 'region_key', right: 'lookup_key' },
      { left: 'units', right: 'units' },
    ]);
    expect(back.joins[0].right.table.columns).toEqual([]);
    expect(JSON.stringify(back.toDataSetProperties('sales', mainCols))).toBe(JSON.stringify(json));
    // The simulator reads the same schema from the rebuilt chain, given the right side's schema in options.sources.
    const sim = new DataPrepSimulator();
    expect(sim.run(sales, back, { sources: { lookup } }).schema).toEqual(
      sim.run(sales, prep).schema,
    );
    // A right side rebuilt with a schema derives its renames from that schema, never from the kept set.
    const withSchema = { ...back.joins[0], right: { ...back.joins[0].right, table: lookup } };
    expect(
      new DataPrepV2(back.steps, [withSchema]).toLogicalTableMap('sales', mainCols).j0.source
        .joinInstruction?.onClause,
    ).toBe('{region_key} = {lookup_key} AND {units} = {units__join_0}');
  });

  it('every v2 operation kind the replay maps round-trips through toDataSetProperties and fromJson, and every member name the replay dereferences is a generated member', () => {
    const prep = DataPrepV2.builder()
      .project(['region_key', 'units', 'city'])
      .rename('units', 'Units')
      .cast('Units', QsType.DECIMAL)
      .createColumns([{ name: 'Double', id: 'double', expr: new Raw('{Units} * 2') }])
      .filter(new Raw('{Units} > 0'))
      .tag('city', [{ columnGeographicRole: GeoSpatialDataRole.CITY }])
      .untag('city', [ColumnTagName.COLUMN_GEOGRAPHIC_ROLE])
      .overrideParameter('Region', ['EU'])
      .rawOperation({
        castColumnTypeOperation: {
          columnName: 'Units',
          newColumnType: ColumnDataType.DECIMAL,
          subType: ColumnDataSubType.FIXED,
        },
      })
      .toDataPrep();
    const back = DataPrepV2.fromJson(prep.toDataSetProperties('sales', mainCols).LogicalTableMap);
    expect(back.steps).toEqual(prep.steps);
  });

  it('the member names the replay reads through need are the exported constant: each is a generated member, and the code names no other', () => {
    for (const member of V2_REPLAY_MEMBERS) {
      expect(Object.hasOwn(MEMBER_NAMES, member)).toBe(true);
    }
    // The text of the replay itself: every `need(` call passes a member literal and a shape and labels the value it reads with
    // that member, and the members named are the constant, so a stale entry, a call with no shape or a label that is not the
    // member read fails here.
    const text = readFileSync(joinPath(__dirname, '../../src/dataprep/v2/dataprep-v2.ts'), 'utf8');
    const { members, problems } = needCallsOf(text);
    // Control: the scan finds the calls (a pattern that matched nothing would make the comparisons below vacuous).
    expect(members.length).toBeGreaterThan(10);
    expect(problems).toEqual([]);
    expect([...new Set(members)].sort()).toEqual([...V2_REPLAY_MEMBERS].sort());
  });

  it('the scan of need calls flags a call with no shape and a label that is not the member read', () => {
    expect(
      needCallsOf("need(r.columnName, 'RenameColumnOperation', 'columnName');").problems,
    ).toHaveLength(1);
    expect(
      needCallsOf("need(r.newColumnName, 'RenameColumnOperation', 'columnName', 'text');").problems,
    ).toHaveLength(1);
    expect(
      needCallsOf("need(r.columnName, 'RenameColumnOperation', 'columnName', 'text');").problems,
    ).toEqual([]);
    // A call named in a comment is not a call.
    expect(
      needCallsOf("// need(x)\n/* need(y) */ need(a?.source, 'T', 'source', 'map');").members,
    ).toEqual(['source']);
  });

  it('the scan of need calls reads every shape the replay may name, and flags a shape it does not know', () => {
    for (const kind of ['list', 'records', 'texts', 'text', 'map']) {
      expect(needCallsOf(`need(r.items, 'T', 'items', '${kind}');`).problems).toEqual([]);
    }
    expect(needCallsOf("need(r.items, 'T', 'items', 'bogus');").problems).toHaveLength(1);
  });

  it('a chain with two collision renames on one join lowers again byte-identically, the renames in the order the lowering wrote them', () => {
    const wide = {
      name: 'lookup',
      columns: [
        { name: 'lookup_key', qsType: QsType.STRING },
        { name: 'units', qsType: QsType.INTEGER },
        { name: 'city', qsType: QsType.STRING },
      ],
    };
    const prep = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: wide }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
      ])
      .toDataPrep();
    const json = prep.toDataSetProperties('sales', mainCols);
    const ops: { RenameColumnOperation: { ColumnName: string } }[] =
      json.LogicalTableMap.r0.DataTransforms;
    expect(ops.map((op) => op.RenameColumnOperation.ColumnName)).toEqual(['units', 'city']);
    const back = DataPrepV2.fromJson(json.LogicalTableMap);
    expect(back.joins[0].right.collisionRenames).toEqual(['units', 'city']);
    expect(JSON.stringify(back.toDataSetProperties('sales', mainCols))).toBe(JSON.stringify(json));
  });

  describe('the collision renames are a member of the right side, so no copy of the join loses them', () => {
    const json = () =>
      DataPrepV2.builder()
        .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
          { left: 'region_key', right: 'lookup_key' },
          { left: 'units', right: 'units' },
        ])
        .toDataPrep()
        .toDataSetProperties('sales', mainCols);
    const lowered = (prep: DataPrepV2) =>
      JSON.stringify(prep.toDataSetProperties('sales', mainCols));

    it('a spread copy of the join and of its right side lowers byte-identically', () => {
      const original = json();
      const back = DataPrepV2.fromJson(original.LogicalTableMap);
      const copied = back.joins.map((j) => ({ ...j, right: { ...j.right } }));
      expect(lowered(new DataPrepV2(back.steps, copied))).toBe(JSON.stringify(original));
    });

    it('a join passed back through fromSteps keeps its renames', () => {
      const original = json();
      const back = DataPrepV2.fromJson(original.LogicalTableMap);
      expect(lowered(DataPrepV2.fromSteps(back.steps, back.joins))).toBe(JSON.stringify(original));
    });

    it('a right side with no columns and no renames, whose ON column is also on the left, is refused naming the join; without that clash it lowers', () => {
      const emptySide = { physicalTableId: 'lookup', table: { name: 'lookup', columns: [] } };
      const bare = (right: string) =>
        DataPrepV2.builder()
          .join(emptySide, JoinType.LEFT, [{ left: 'region_key', right }])
          .toDataPrep();
      expect(() => bare('units').toLogicalTableMap('sales', mainCols)).toThrow(
        /CFQ-DATAPREP-005 at join-0: .*'units'.*cannot tell which right columns collide/,
      );
      // Control: the same right side whose ON column is not on the left writes the clause as given.
      const control = bare('lookup_key').toLogicalTableMap('sales', mainCols);
      expect(control.j0.source.joinInstruction?.onClause).toBe('{region_key} = {lookup_key}');
      // An empty set of renames is a statement that nothing collides, so it is not refused.
      const stated = DataPrepV2.builder()
        .join({ ...emptySide, collisionRenames: [] }, JoinType.LEFT, [
          { left: 'region_key', right: 'units' },
        ])
        .toDataPrep();
      const statedMap = stated.toLogicalTableMap('sales', mainCols);
      expect(statedMap.j0.source.joinInstruction?.onClause).toBe('{region_key} = {units}');
    });

    describe('the kept names are applied through the same derivation a schema uses, with the index the join has now', () => {
      const emptySide = { physicalTableId: 'lookup', table: { name: 'lookup', columns: [] } };
      const withKept = (kept: unknown) =>
        DataPrepV2.builder()
          .join({ ...emptySide, collisionRenames: kept as string[] }, JoinType.LEFT, [
            { left: 'region_key', right: 'lookup_key' },
          ])
          .toDataPrep();
      const mainTwo = ['region_key', 'units'];
      const refused =
        /CFQ-DATAPREP-005 at join-0: .*collisionRenames member that is not a list of column names/;

      it('a map of finished renames, or a list that holds a non-name, is refused naming the join; the list of names lowers', () => {
        // The older shape: a map from a column to the name to give it. Applied as written it would give the join output two
        // `region_key` columns, so it is never applied.
        expect(() => withKept({ units: 'region_key' }).toLogicalTableMap('sales', mainTwo)).toThrow(
          refused,
        );
        expect(() => withKept([1]).toLogicalTableMap('sales', mainTwo)).toThrow(refused);
        expect(() => withKept('units').toLogicalTableMap('sales', mainTwo)).toThrow(refused);
        // Control: the list of names lowers, the target derived from this join's index.
        const ok = withKept(['units']).toLogicalTableMap('sales', mainTwo);
        expect(ok.r0.dataTransforms).toEqual([
          { renameColumnOperation: { columnName: 'units', newColumnName: 'units__join_0' } },
        ]);
      });

      it('a kept name whose target is already a column on the left is refused, as it is for a right side with columns', () => {
        expect(() =>
          withKept(['units']).toLogicalTableMap('sales', ['region_key', 'units', 'units__join_0']),
        ).toThrow(/CFQ-DATAPREP-005 at join-0: .*'units__join_0'.*left side already has/);
      });

      it('a kept name is renamed whether or not the left side holds it, because the list states that it collides', () => {
        const map = withKept(['units']).toLogicalTableMap('sales', ['region_key']);
        expect(map.r0.dataTransforms).toEqual([
          { renameColumnOperation: { columnName: 'units', newColumnName: 'units__join_0' } },
        ]);
      });

      it('a collision with an earlier join right column survives a second lowering and agrees with the simulation of the full sources', () => {
        const main = {
          name: 'sales',
          columns: [{ name: 'region_key', qsType: QsType.STRING }],
        };
        const side = (prefix: string) => ({
          name: prefix,
          columns: [
            { name: `${prefix}_key`, qsType: QsType.STRING },
            { name: 'city', qsType: QsType.STRING },
          ],
        });
        const three = DataPrepV2.builder()
          .join({ physicalTableId: 'lookupA', table: side('a') }, JoinType.LEFT, [
            { left: 'region_key', right: 'a_key' },
          ])
          .join({ physicalTableId: 'lookupB', table: side('b') }, JoinType.LEFT, [
            { left: 'region_key', right: 'b_key' },
          ])
          .toDataPrep();
        const first = three.toDataSetProperties('sales', ['region_key']);
        expect(first.LogicalTableMap.r1.DataTransforms[0].RenameColumnOperation.NewColumnName).toBe(
          'city__join_1',
        );
        const back = DataPrepV2.fromJson(first.LogicalTableMap);
        expect(back.joins[1].right.collisionRenames).toEqual(['city']);
        expect(JSON.stringify(back.toDataSetProperties('sales', ['region_key']))).toBe(
          JSON.stringify(first),
        );
        // A third lowering of the second read-back is the same again.
        const again = DataPrepV2.fromJson(
          back.toDataSetProperties('sales', ['region_key']).LogicalTableMap,
        );
        expect(JSON.stringify(again.toDataSetProperties('sales', ['region_key']))).toBe(
          JSON.stringify(first),
        );
        // The simulator, given the full sources, derives the column the lowered map writes.
        const result = new DataPrepSimulator().run(main, three, {
          sources: { lookupA: side('a'), lookupB: side('b') },
        });
        expect(result.refusedAt).toBeUndefined();
        const names = result.schema.map((c) => c.name);
        expect(names).toContain('city__join_1');
        expect(names.filter((n) => n === 'city')).toHaveLength(1);
      });

      it('a rename the user wrote to the lowering spelling on a right side whose stem is not on the left reads back to the same name', () => {
        const side = {
          name: 'lookup',
          columns: [
            { name: 'lookup_key', qsType: QsType.STRING },
            { name: 'total', qsType: QsType.INTEGER },
          ],
        };
        const prep = DataPrepV2.builder()
          .join(
            {
              physicalTableId: 'lookup',
              table: side,
              prep: DataPrepV2.builder().rename('total', 'total__join_0').toDataPrep(),
            },
            JoinType.LEFT,
            [{ left: 'region_key', right: 'lookup_key' }],
          )
          .toDataPrep();
        const first = prep.toDataSetProperties('sales', ['region_key']);
        const back = DataPrepV2.fromJson(first.LogicalTableMap);
        const second = back.toDataSetProperties('sales', ['region_key']);
        expect(JSON.stringify(second)).toBe(JSON.stringify(first));
        const ops: { RenameColumnOperation: { NewColumnName: string } }[] =
          second.LogicalTableMap.r0.DataTransforms;
        expect(ops.map((op) => op.RenameColumnOperation.NewColumnName)).toEqual(['total__join_0']);
      });

      it('a join read back at one index and re-cut at another lowers, and simulates, with the index it has now', () => {
        const side = (prefix: string) => ({
          name: prefix,
          columns: [
            { name: `${prefix}_key`, qsType: QsType.STRING },
            { name: 'units', qsType: QsType.INTEGER },
          ],
        });
        const two = DataPrepV2.builder()
          .join({ physicalTableId: 'lookupA', table: side('a') }, JoinType.LEFT, [
            { left: 'region_key', right: 'a_key' },
          ])
          .join({ physicalTableId: 'lookupB', table: side('b') }, JoinType.LEFT, [
            { left: 'region_key', right: 'b_key' },
          ])
          .toDataPrep();
        const json = two.toDataSetProperties('sales', mainCols);
        expect(json.LogicalTableMap.r1.DataTransforms[0].RenameColumnOperation.NewColumnName).toBe(
          'units__join_1',
        );
        const back = DataPrepV2.fromJson(json.LogicalTableMap);
        expect(back.joins[1].right.collisionRenames).toEqual(['units']);
        const recut = DataPrepV2.fromSteps(back.steps, [back.joins[1]]);
        const map = recut.toLogicalTableMap('sales', mainCols);
        expect(map.r0.dataTransforms).toEqual([
          { renameColumnOperation: { columnName: 'units', newColumnName: 'units__join_0' } },
        ]);
        expect(map.j0.source.joinInstruction?.onClause).toBe('{region_key} = {b_key}');
        // The simulation derives the same column the lowering writes.
        const result = new DataPrepSimulator().run(sales, recut, {
          sources: { lookupB: side('b') },
        });
        expect(result.refusedAt).toBeUndefined();
        const names = result.schema.map((c) => c.name);
        expect(names).toContain('units__join_0');
        expect(names).not.toContain('units__join_1');
      });
    });
  });

  it('a member of the wrong type, and a null document, are shape refusals naming the record, never a TypeError', () => {
    refuses(() => DataPrepV2.fromJson(table([{ CreateColumnsOperation: { Columns: {} } }])), {
      stepIndex: 0,
      stepId: 'create-columns-0',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'CreateColumnsOperation has a Columns member that is not a list',
    });
    const untagged = table([{ UntagColumnOperation: { ColumnName: 'a', TagNames: 5 } }]);
    refuses(() => DataPrepV2.fromJson(untagged), {
      stepIndex: 0,
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'UntagColumnOperation has a TagNames member that is not a list',
    });
    refuses(() => DataPrepV2.fromJson(table({} as unknown as unknown[])), {
      stepIndex: -1,
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: "logical table 't' has a DataTransforms member that is not a list",
    });
    const rightWithObject = joined({
      LeftOperand: 'a',
      RightOperand: 'b',
      Type: 'LEFT',
      OnClause: '{x} = {y}',
    });
    (rightWithObject.b as { DataTransforms?: unknown }).DataTransforms = {};
    refuses(() => DataPrepV2.fromJson(rightWithObject), {
      stepIndex: -1,
      stepId: 'chain',
      causeMessage: "logical table 'b' has a DataTransforms member that is not a list",
    });
    const numericClause = joined({
      LeftOperand: 'a',
      RightOperand: 'b',
      Type: 'LEFT',
      OnClause: 42,
    });
    refuses(() => DataPrepV2.fromJson(numericClause), {
      stepIndex: 0,
      kind: 'join',
      stepId: 'join-0',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: "JoinInstruction 'join-0' has a OnClause member that is not text",
    });
    refuses(() => DataPrepV2.fromJson(null as unknown as { [key: string]: unknown }), {
      stepIndex: -1,
      kind: 'chain',
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'the JSON holds no LogicalTableMap',
    });
  });

  it('a ProjectedColumns string is refused, never split into one-character columns', () => {
    const run = () =>
      DataPrepV2.fromJson(table([{ ProjectOperation: { ProjectedColumns: 'ab' } }]));
    refuses(run, {
      stepIndex: 0,
      stepId: 'project-0',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'ProjectOperation has a ProjectedColumns member that is not a list',
    });
    expect(run).toThrow(/CFQ-DATAPREP-005/);
  });

  it('a ProjectedColumns number is a shape refusal, not a TypeError', () => {
    refuses(() => DataPrepV2.fromJson(table([{ ProjectOperation: { ProjectedColumns: 7 } }])), {
      stepIndex: 0,
      stepId: 'project-0',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'ProjectOperation has a ProjectedColumns member that is not a list',
    });
  });

  it('a non-string ProjectedColumns entry is refused by name', () => {
    const run = () => DataPrepV2.fromJson(table([{ ProjectOperation: { ProjectedColumns: [3] } }]));
    expect(run).not.toThrow(TypeError);
    expect(run).toThrow(DataPrepStepError);
    expect(run).toThrow(/CFQ-DATAPREP-005/);
  });

  it('a StringStaticValues string is refused, never split into one-character values', () => {
    const run = () =>
      DataPrepV2.fromJson(
        table([
          {
            OverrideDatasetParameterOperation: {
              ParameterName: 'p',
              NewDefaultValues: { StringStaticValues: 'xy' },
            },
          },
        ]),
      );
    refuses(run, {
      stepIndex: 0,
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'NewDefaultValues has a StringStaticValues member that is not a list',
    });
    expect(run).toThrow(/CFQ-DATAPREP-005/);
  });

  it('a NewDefaultValues that is not a map is refused', () => {
    for (const bad of ['xy', 7, ['xy'], null]) {
      refuses(
        () =>
          DataPrepV2.fromJson(
            table([
              {
                OverrideDatasetParameterOperation: { ParameterName: 'p', NewDefaultValues: bad },
              },
            ]),
          ),
        { stepIndex: 0, ruleId: 'CFQ-DATAPREP-005' },
      );
    }
    refuses(
      () =>
        DataPrepV2.fromJson(
          table([
            {
              OverrideDatasetParameterOperation: { ParameterName: 'p', NewDefaultValues: 'xy' },
            },
          ]),
        ),
      {
        stepIndex: 0,
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage:
          'OverrideDatasetParameterOperation has a NewDefaultValues member that is not a map',
      },
    );
  });

  it('a well-formed LogicalTableMap still replays byte-identically', () => {
    const prep = DataPrepV2.builder().project(['region_key', 'units']).toDataPrep();
    const json = prep.toDataSetProperties('sales', mainCols).LogicalTableMap;
    const back = DataPrepV2.fromJson(json);
    expect(back.steps).toEqual(prep.steps);
    expect(back.toDataSetProperties('sales', mainCols).LogicalTableMap).toEqual(json);
  });

  it('a source entry that holds undefined falls back to the join, as a missing one does: the join rule refuses the empty right side, never a TypeError', () => {
    const chain = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: { name: 'lookup', columns: [] } }, JoinType.LEFT, [
        { left: 'region_key', right: 'lookup_key' },
      ])
      .toDataPrep();
    const run = (sources: { [id: string]: unknown }) =>
      new DataPrepSimulator().run(sales, chain, {
        sources: sources as unknown as { [id: string]: typeof lookup },
      });
    expect(run({ lookup: undefined }).refusedAt).toMatchObject({
      stepIndex: 0,
      stepId: 'join-0',
      kind: 'join',
    });
    // Control: a schema under the key is read, so the same chain passes.
    expect(run({ lookup }).refusedAt).toBeUndefined();
  });
});

describe('the v2 lowering reads the right side through its own steps', () => {
  const left = ['region_key', 'units'];

  it('a column the right side creates that collides with a left name gets the collision rename after the created column', () => {
    const prep = DataPrepV2.builder()
      .join(
        {
          ...lookupSide,
          prep: DataPrepV2.builder()
            .createColumns([{ name: 'units', id: 'units', expr: new Raw('1') }])
            .toDataPrep(),
        },
        JoinType.LEFT,
        [{ left: 'region_key', right: 'lookup_key' }],
      )
      .toDataPrep();
    const map = prep.toLogicalTableMap('sales', left);
    expect(map.r0.dataTransforms).toEqual([
      {
        createColumnsOperation: {
          columns: [{ columnName: 'units', columnId: 'units', expression: '1' }],
        },
      },
      { renameColumnOperation: { columnName: 'units', newColumnName: 'units__join_0' } },
    ]);
    // A created column already present on the right (the service's own conflict rule decides that case) is counted once.
    const twice = DataPrepV2.builder()
      .join(
        {
          physicalTableId: 'lookup',
          table: { name: 'lookup', columns: [{ name: 'units', qsType: QsType.INTEGER }] },
          prep: DataPrepV2.builder()
            .createColumns([{ name: 'units', id: 'units', expr: new Raw('1') }])
            .toDataPrep(),
        },
        JoinType.LEFT,
        [{ left: 'region_key', right: 'units' }],
      )
      .toDataPrep();
    const renames = twice
      .toLogicalTableMap('sales', left)
      .r0.dataTransforms!.filter((op) => op.renameColumnOperation !== undefined);
    expect(renames).toHaveLength(1);
  });

  it('the ON clause is bounded on the LOWERED text: a clause just under 512 whose right operands gain __join_0 is refused by the lowering, which join() admitted', () => {
    // Three pairs of 80-character names render to 511 characters at join(); each right operand is also a left column, so the
    // lowering renames it to `<name>__join_0` (+8 each) and the clause it writes is 535 characters.
    const leftName = 'L'.repeat(80);
    const rightName = 'R'.repeat(80);
    const on = [1, 2, 3].map(() => ({ left: leftName, right: rightName }));
    const prep = DataPrepV2.builder()
      .join(
        {
          physicalTableId: 'lookup',
          table: { name: 'lookup', columns: [{ name: rightName, qsType: QsType.STRING }] },
        },
        JoinType.LEFT,
        on,
      )
      .toDataPrep();
    expect(prep.joins[0].on).toHaveLength(3);
    expect(() => prep.toLogicalTableMap('sales', [leftName, rightName])).toThrow(
      /CFQ-DATAPREP-005 at join-0: OnClause renders to 535 characters; the limit is 512/,
    );
    // With no collision the same clause lowers as written, at 511 characters.
    const lowered = prep.toLogicalTableMap('sales', [leftName]);
    expect(lowered.j0.source.joinInstruction?.onClause).toHaveLength(511);
  });

  it('a right side whose own 2048 operations plus a collision rename exceed DataTransforms is refused at the join', () => {
    const b = DataPrepV2.builder();
    for (let i = 0; i < 2048; i++) {
      b.rename(`c${i}`, `d${i}`);
    }
    const prep = DataPrepV2.builder()
      .join(
        {
          physicalTableId: 'lookup',
          table: { name: 'lookup', columns: [{ name: 'units', qsType: QsType.INTEGER }] },
          prep: b.toDataPrep(),
        },
        JoinType.LEFT,
        [{ left: 'region_key', right: 'units' }],
      )
      .toDataPrep();
    expect(() => prep.toLogicalTableMap('sales', left)).toThrow(
      /CFQ-DATAPREP-005 at join-0: .*2049 operations \(its own 2048 plus 1 collision renames\)/,
    );
  });
});
