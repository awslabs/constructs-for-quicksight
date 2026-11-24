// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readdirSync, readFileSync } from 'fs';
import { join as joinPath } from 'path';
import { DataPrepV3, V3_INDEX_MEMBERS, V3_REPLAY_MEMBERS } from '../../src/dataprep/v3/dataprep-v3';
import { DataPrepV3StepKind } from '../../src/dataprep/v3/step';
import { DataPrepStepError } from '../../src/errors';
import { Raw } from '../../src/expr';
import {
  ColumnDataType,
  DataPrepSimpleAggregationFunctionType,
  InputColumnDataType,
  TransformStep,
} from '../../src/generated';
import { MEMBER_NAMES } from '../../src/generated/names';
import { JoinType } from '../../src/dataprep/v2/join';

const arn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/p';

/** Source text without comments, so a call named in prose is not read as a call. */
function codeOf(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/** The argument texts of the call whose opening parenthesis ends just before `start`, split at the top-level commas by bracket depth. */
function argsOfCallAt(code: string, start: number): string[] {
  const args: string[] = [];
  let arg = '';
  let depth = 1;
  for (let i = start; i < code.length; i++) {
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
  return args.filter((a) => a !== '');
}

/**
 * The literal member of every `read(<expr>, '<literal>')` call in the replay source, and the count of `read` calls whose second
 * argument is not a literal. The declaration of `read` is not a call. Read by the same bracket-depth split as the `need` and
 * `ref` scan.
 */
function readCallsOf(text: string): { literals: string[]; nonLiteral: number } {
  const code = codeOf(text);
  const literals: string[] = [];
  let nonLiteral = 0;
  for (const m of code.matchAll(/\bread\(/g)) {
    if (code.slice(Math.max(0, m.index - 9), m.index) === 'function ') {
      continue;
    }
    const given = argsOfCallAt(code, m.index + m[0].length);
    const literal = /^'([A-Za-z]+)'$/.exec(given[1] ?? '')?.[1];
    if (literal === undefined) {
      nonLiteral++;
    } else {
      literals.push(literal);
    }
  }
  return { literals, nonLiteral };
}

/**
 * Reads the `need(member, shape)` and `ref(member)` calls of v3's replay source: `need` passes a literal member and one of the
 * four shapes, `ref` a literal member. Returns the members the calls name and every problem found. A call is read by bracket depth
 * from its opening parenthesis, a generic argument list after the name is skipped.
 */
function replayCallsOf(text: string): { members: string[]; problems: string[] } {
  const code = codeOf(text);
  const members: string[] = [];
  const problems: string[] = [];
  for (const m of code.matchAll(/\b(need|ref)(?:<[^()]*?>)?\(/g)) {
    const given = argsOfCallAt(code, m.index + m[0].length);
    // `ref` hands its own typed `name` parameter on to `need`; every other call names the member as a literal.
    const forwarded = m[1] === 'need' && given[0] === 'name';
    const member = forwarded ? 'name' : /^'([A-Za-z]+)'$/.exec(given[0] ?? '')?.[1];
    const shapeOk =
      m[1] === 'ref'
        ? given.length === 1
        : given.length === 2 && /^'(list|records|texts|text|map)'$/.test(given[1]);
    if (member === undefined || !shapeOk) {
      problems.push(
        `${m[1]}(${given.join(', ')}) does not pass a literal member${m[1] === 'need' ? ' and a literal shape' : ' alone'}`,
      );
      continue;
    }
    if (!forwarded) {
      members.push(member);
    }
  }
  return { members, problems };
}

/** One step of every kind the wire replay reads, in one chain whose every step is read by a later one. */
const everyKind = () =>
  DataPrepV3.builder()
    .physicalTable('main', 'main')
    .physicalTable('lookup', 'lookup')
    .importStep({ id: 'm', sourceTableId: 'main' })
    .importStep({ id: 'l', sourceTableId: 'lookup' })
    .castColumnTypesStep({
      id: 'cast',
      source: 'm',
      alias: 'typed',
      casts: [
        { columnName: 'units', newColumnType: ColumnDataType.DECIMAL },
        { columnName: 'day', newColumnType: ColumnDataType.DATETIME, format: 'yyyy-MM-dd' },
      ],
    })
    .renameColumnsStep({ id: 'ren', renames: [{ columnName: 'units', newColumnName: 'Units' }] })
    .createColumnsStep({
      id: 'cc',
      columns: [{ name: 'Double', id: 'double', expr: new Raw('{Units} * 2') }],
    })
    .filtersStep({ id: 'f', filters: [{ conditionExpression: '{Units} > 0' }] })
    .appendStep({
      id: 'ap',
      source: 'f',
      second: 'l',
      appendedColumns: [{ columnName: 'Units', newColumnId: 'u' }],
    })
    .aggregateStep({
      id: 'agg',
      groupBy: ['Units'],
      aggregations: [
        {
          newColumnId: 'n',
          newColumnName: 'n',
          aggregationFunction: {
            simpleAggregation: {
              functionType: DataPrepSimpleAggregationFunctionType.COUNT,
              inputColumnName: 'Units',
            },
          },
        },
      ],
    })
    .unpivotStep({
      id: 'up',
      columns: [{ columnName: 'n', newValue: 'count' }],
      labelColumn: 'metric',
      valueColumn: 'value',
    })
    .joinStep({
      id: 'j',
      right: 'up',
      source: 'agg',
      joinType: JoinType.INNER,
      on: [{ left: 'Units', right: 'value' }],
      leftOverrides: [{ sourceColumnName: 'n', outputColumnName: 'left_n' }],
      rightOverrides: [{ sourceColumnName: 'metric', outputColumnName: 'right_metric' }],
    })
    .toDataPrep();

describe('DataPrepV3.fromJson replays every step kind from the wire shape', () => {
  it('cast, rename, create-columns, filters, append, aggregate, unpivot and join round-trip through toDataSetProperties', () => {
    const prep = everyKind();
    const json = prep.toDataSetProperties('main', []);
    const back = DataPrepV3.fromJson(json);
    expect(back.toDataPrepConfiguration()).toEqual(prep.toDataPrepConfiguration());
    expect(back.destination).toBe('j');
    expect(back.steps.map((s) => s.kind)).toEqual([
      DataPrepV3StepKind.IMPORT,
      DataPrepV3StepKind.IMPORT,
      DataPrepV3StepKind.CAST_COLUMN_TYPES,
      DataPrepV3StepKind.RENAME_COLUMNS,
      DataPrepV3StepKind.CREATE_COLUMNS,
      DataPrepV3StepKind.FILTERS,
      DataPrepV3StepKind.APPEND,
      DataPrepV3StepKind.AGGREGATE,
      DataPrepV3StepKind.UNPIVOT,
      DataPrepV3StepKind.JOIN,
    ]);
    // The alias a step was given survives the trip; a defaulted one is the step id on both sides.
    expect(back.steps[2].toTransformStep().castColumnTypesStep?.alias).toBe('typed');
    expect(back.steps[3].toTransformStep().renameColumnsStep?.alias).toBe('ren');
    // Both operands' overrides survive: a misspelled member in the replay would drop one side's list and fail here.
    const join = back.steps[9].toTransformStep().joinStep;
    expect(join?.leftOperandProperties?.outputColumnNameOverrides).toEqual([
      { sourceColumnName: 'n', outputColumnName: 'left_n' },
    ]);
    expect(join?.rightOperandProperties?.outputColumnNameOverrides).toEqual([
      { sourceColumnName: 'metric', outputColumnName: 'right_metric' },
    ]);
    expect(back.requiresSpice).toBe(true);
  });

  it('fromSteps over the step objects themselves is the same replay', () => {
    const prep = everyKind();
    const back = DataPrepV3.fromSteps(prep.steps, prep.sources, prep.destination);
    expect(back.toDataPrepConfiguration()).toEqual(prep.toDataPrepConfiguration());
  });

  it('a TransformStepMap entry that sets no member is a shape refusal at that entry, counted in replay order', () => {
    const json = {
      DataPrepConfiguration: {
        SourceTableMap: { m: { PhysicalTableId: 'm' } },
        TransformStepMap: {
          a: { ImportTableStep: { Alias: 'a', Source: { SourceTableId: 'm' } } },
          b: {},
        },
        DestinationTableMap: { output: { Alias: 'a', Source: { TransformOperationId: 'a' } } },
      },
      SemanticModelConfiguration: {
        TableMap: { output: { Alias: 'a', DestinationTableId: 'output' } },
      },
    };
    expect(() => DataPrepV3.fromJson(json)).toThrow(DataPrepStepError);
    expect(() => DataPrepV3.fromJson(json)).toThrow(
      expect.objectContaining({
        stepIndex: 1,
        stepId: 'b',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: 'a TransformStep sets exactly one member; this one sets 0',
      }),
    );
  });
});

describe('DataPrepV3.fromJson reads every operand before it orders or replays, and refuses a malformed record as a shape refusal', () => {
  const importStep = { ImportTableStep: { Alias: 'a', Source: { SourceTableId: 'm' } } };
  const projectOf = (source: string | undefined, columns = ['units']) => ({
    ProjectStep: {
      Alias: 'p',
      ...(source === undefined ? {} : { Source: { TransformOperationId: source } }),
      ProjectedColumns: columns,
    },
  });
  const wire = (steps: { [id: string]: unknown }, destination = 'a') => ({
    DataPrepConfiguration: {
      SourceTableMap: { m: { PhysicalTableId: 'm' } },
      TransformStepMap: steps,
      DestinationTableMap: {
        output: { Alias: destination, Source: { TransformOperationId: destination } },
      },
    },
    SemanticModelConfiguration: {
      TableMap: { output: { Alias: destination, DestinationTableId: 'output' } },
    },
  });
  const refuses = (run: () => unknown, fields: object) => {
    expect(run).not.toThrow(TypeError);
    expect(run).toThrow(DataPrepStepError);
    expect(run).toThrow(expect.objectContaining(fields));
  };

  it('a Project without Source is refused the same way whatever the key order, naming the step and the member; the complete map builds', () => {
    // A chain-level refusal: stepIndex -1 carries the stepId and the kind `chain`, and the step and its kind are in the detail.
    const want = {
      stepIndex: -1,
      kind: 'chain',
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage:
        "step 'p' (projectStep) lacks its Source.TransformOperationId; every Project step names the step it reads",
    };
    refuses(() => DataPrepV3.fromJson(wire({ a: importStep, p: projectOf(undefined) }, 'p')), want);
    refuses(() => DataPrepV3.fromJson(wire({ p: projectOf(undefined), a: importStep }, 'p')), want);
    // A Source that is no object, or whose TransformOperationId is no string, is the same refusal.
    refuses(
      () =>
        DataPrepV3.fromJson(
          wire(
            {
              a: importStep,
              p: { ProjectStep: { Alias: 'p', Source: 'a', ProjectedColumns: ['units'] } },
            },
            'p',
          ),
        ),
      want,
    );
    const complete = DataPrepV3.fromJson(wire({ p: projectOf('a'), a: importStep }, 'p'));
    expect(complete.steps.map((s) => s.id)).toEqual(['a', 'p']);
    expect(complete.destination).toBe('p');
  });

  it('a configuration that is null, a destination entry without Source, and a step record set to null are shape refusals, never TypeErrors', () => {
    refuses(() => DataPrepV3.fromJson({ DataPrepConfiguration: null }), {
      stepIndex: -1,
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'the JSON holds no DataPrepConfiguration',
    });
    refuses(() => DataPrepV3.fromJson(null as unknown as { [key: string]: unknown }), {
      causeMessage: 'the JSON holds no DataPrepConfiguration',
    });
    const noSource = wire({ a: importStep });
    noSource.DataPrepConfiguration.DestinationTableMap = {
      output: { Alias: 'a' },
    } as unknown as typeof noSource.DataPrepConfiguration.DestinationTableMap;
    refuses(() => DataPrepV3.fromJson(noSource), {
      stepId: 'chain',
      causeMessage: "DestinationTableMap entry 'output' lacks its Source.TransformOperationId",
    });
    refuses(() => DataPrepV3.fromJson(wire({ a: importStep, b: { ProjectStep: null } })), {
      stepIndex: 1,
      stepId: 'b',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: 'a TransformStep sets exactly one member; this one sets 0',
    });
    refuses(() => DataPrepV3.fromJson(wire({ a: importStep, b: null })), {
      stepId: 'b',
      causeMessage: 'a TransformStep sets exactly one member; this one sets 0',
    });
    refuses(
      () =>
        DataPrepV3.fromJson({
          DataPrepConfiguration: { TransformStepMap: [], DestinationTableMap: {} },
        }),
      {
        stepId: 'chain',
        causeMessage:
          'DestinationTableMap holds 0 entries; a DataPrepConfiguration has exactly one',
      },
    );
  });

  it('a reader of a step that is not in the map is named first, whatever its place in the key order; a stall with every operand present is a cycle', () => {
    refuses(
      () =>
        DataPrepV3.fromJson(wire({ a: importStep, x: projectOf('y'), y: projectOf('nope') }, 'x')),
      {
        stepIndex: 1,
        kind: 'Project',
        stepId: 'y',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: "step 'y' reads 'nope', which is not in TransformStepMap",
      },
    );
    refuses(
      () => DataPrepV3.fromJson(wire({ a: importStep, x: projectOf('y'), y: projectOf('x') }, 'x')),
      {
        stepIndex: 1,
        stepId: 'x',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: "step 'x' is part of a cycle",
      },
    );
  });

  it('a JoinStep Type outside INNER, OUTER, LEFT, RIGHT is a shape refusal at the join; a member inside it is the JoinType', () => {
    const json = everyKind().toDataSetProperties('main', []);
    expect(DataPrepV3.fromJson(json).steps[9].toTransformStep().joinStep?.typeProp).toBe('INNER');
    json.DataPrepConfiguration.TransformStepMap.j.JoinStep.Type = 'CROSS';
    refuses(() => DataPrepV3.fromJson(json), {
      stepIndex: 9,
      kind: 'Join',
      stepId: 'j',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: "join Type 'CROSS' is not one of INNER, OUTER, LEFT, RIGHT",
    });
  });

  it('the wire members the replay reads by name are the exported constant: each is a generated member, and the code names no other', () => {
    for (const member of V3_REPLAY_MEMBERS) {
      expect(Object.hasOwn(MEMBER_NAMES, member)).toBe(true);
    }
    // The text of the replay itself: every `need(` call passes a member literal and a shape, every `ref(` call a member literal,
    // and the members named are the constant, so a stale entry, a call with no shape or a name outside the constant fails here.
    const text = readFileSync(joinPath(__dirname, '../../src/dataprep/v3/dataprep-v3.ts'), 'utf8');
    const { members, problems } = replayCallsOf(text);
    // Control: the scan finds the calls (a pattern that matched nothing would make the comparisons below vacuous).
    expect(members.length).toBeGreaterThan(10);
    expect(problems).toEqual([]);
    expect([...new Set(members)].sort()).toEqual([...V3_REPLAY_MEMBERS].sort());
  });

  it('the scan of replay calls flags a need with no shape and a ref with an extra argument', () => {
    expect(replayCallsOf("need('onClause');").problems).toHaveLength(1);
    expect(replayCallsOf("need<string>('onClause', 'text');").problems).toEqual([]);
    expect(replayCallsOf("ref('source', 'text');").problems).toHaveLength(1);
    expect(replayCallsOf("// need('x')\nref('source');").members).toEqual(['source']);
  });

  it('the members the replay reads through read() are the second exported constant plus the replay members read there: each is a generated member, and a literal outside both is caught', () => {
    expect(V3_INDEX_MEMBERS.filter((n) => !Object.hasOwn(MEMBER_NAMES, n))).toEqual([]);
    const text = readFileSync(joinPath(__dirname, '../../src/dataprep/v3/dataprep-v3.ts'), 'utf8');
    const { literals, nonLiteral } = readCallsOf(text);
    // Control: the scan finds the calls (a pattern that matched nothing would make the comparison below vacuous), and the one call
    // whose member is a variable are the two walks over the operand members, in operandsOf and in requireOperandRefs.
    expect(literals.length).toBeGreaterThan(10);
    expect(nonLiteral).toBe(2);
    const readSet = [...new Set(literals)].sort();
    const replayRead = readSet.filter((n) => (V3_REPLAY_MEMBERS as readonly string[]).includes(n));
    expect(readSet).toEqual([...new Set([...V3_INDEX_MEMBERS, ...replayRead])].sort());
    // Planted: a call that reads a misspelled member puts a literal outside both constants, so the comparison above would fail.
    const planted = readCallsOf("const x = read(op, 'rightOperandProperty'); read(op, 'source');");
    expect(planted.literals).toEqual(['rightOperandProperty', 'source']);
    expect(
      planted.literals.filter(
        (n) =>
          !(V3_INDEX_MEMBERS as readonly string[]).includes(n) &&
          !(V3_REPLAY_MEMBERS as readonly string[]).includes(n),
      ),
    ).toEqual(['rightOperandProperty']);
    // A call named in a comment, and the declaration of read, are not calls.
    const prose = "// read(x, 'alias')\nfunction read(bag: unknown, member: string) {}";
    expect(readCallsOf(prose).literals).toEqual([]);
  });

  it('a member of the wrong kind is a shape refusal naming the member and the expected shape, one row per shape, never a TypeError', () => {
    const changed = (
      edit: (map: { [id: string]: { [member: string]: { [m: string]: unknown } } }) => void,
    ) => {
      const json = everyKind().toDataSetProperties('main', []);
      edit(json.DataPrepConfiguration.TransformStepMap);
      return () => DataPrepV3.fromJson(json);
    };
    // text: an OnClause that is no string reached `trim` and threw a TypeError.
    refuses(
      changed((m) => {
        m.j.JoinStep.OnClause = 42;
      }),
      {
        stepId: 'j',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: "joinStep of step 'j' has a onClause member that is not text",
      },
    );
    // a list of maps: Columns as a map, and a Columns entry that is null.
    const columns =
      "createColumnsStep of step 'cc' has a columns member that is not a list of maps";
    refuses(
      changed((m) => {
        m.cc.CreateColumnsStep.Columns = {};
      }),
      { stepId: 'cc', ruleId: 'CFQ-DATAPREP-005', causeMessage: columns },
    );
    refuses(
      changed((m) => {
        m.cc.CreateColumnsStep.Columns = [null];
      }),
      { stepId: 'cc', ruleId: 'CFQ-DATAPREP-005', causeMessage: columns },
    );
    // a map: an Import whose Source is no map.
    refuses(
      changed((m) => {
        m.m.ImportTableStep.Source = 5;
      }),
      {
        stepId: 'm',
        causeMessage: "importTableStep of step 'm' has a source member that is not a map",
      },
    );
    // a list: GroupByColumnNames of an Aggregate.
    refuses(
      changed((m) => {
        m.agg.AggregateStep.GroupByColumnNames = 5;
      }),
      {
        stepId: 'agg',
        causeMessage:
          "aggregateStep of step 'agg' has a groupByColumnNames member that is not a list of text",
      },
    );
    // an Import whose Source holds no SourceTableId.
    refuses(
      changed((m) => {
        m.m.ImportTableStep.Source = {};
      }),
      {
        stepId: 'm',
        causeMessage: "importTableStep of step 'm' has a source member without a sourceTableId",
      },
    );
    // Control: the unchanged chain reads.
    expect(() => DataPrepV3.fromJson(everyKind().toDataSetProperties('main', []))).not.toThrow();
  });

  it('entries of the wrong kind inside a list, and an override member of the wrong kind, are shape refusals by name, never a TypeError', () => {
    const changed = (
      edit: (map: { [id: string]: { [member: string]: { [m: string]: unknown } } }) => void,
    ) => {
      const json = everyKind().toDataSetProperties('main', []);
      edit(json.DataPrepConfiguration.TransformStepMap);
      return () => DataPrepV3.fromJson(json);
    };
    const entry = (name: string, n = 0) =>
      `createColumnsStep of step 'cc' has a columns entry ${n} whose ${name} member is not text`;
    refuses(
      changed((m) => {
        m.cc.CreateColumnsStep.Columns = [{}];
      }),
      { stepId: 'cc', ruleId: 'CFQ-DATAPREP-005', causeMessage: entry('columnName') },
    );
    refuses(
      changed((m) => {
        m.cc.CreateColumnsStep.Columns = [{ ColumnName: 5 }];
      }),
      { stepId: 'cc', ruleId: 'CFQ-DATAPREP-005', causeMessage: entry('columnName') },
    );
    refuses(
      changed((m) => {
        m.cc.CreateColumnsStep.Columns = [
          { ColumnName: 'Double', ColumnId: 'double', Expression: 7 },
        ];
      }),
      { stepId: 'cc', ruleId: 'CFQ-DATAPREP-005', causeMessage: entry('expression') },
    );
    refuses(
      () =>
        DataPrepV3.fromJson(
          wire({ a: importStep, p: projectOf('a', [null as unknown as string]) }, 'p'),
        ),
      {
        stepId: 'p',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage:
          "projectStep of step 'p' has a projectedColumns member that is not a list of text",
      },
    );
    refuses(
      changed((m) => {
        m.agg.AggregateStep.GroupByColumnNames = [5];
      }),
      {
        stepId: 'agg',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage:
          "aggregateStep of step 'agg' has a groupByColumnNames member that is not a list of text",
      },
    );
    refuses(
      changed((m) => {
        m.j.JoinStep.LeftOperandProperties = { OutputColumnNameOverrides: 'x' };
      }),
      {
        stepId: 'j',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage:
          "joinStep of step 'j' has a leftOperandProperties member whose outputColumnNameOverrides is not a list of maps",
      },
    );
    // Control: the unchanged chain reads, and a well-formed entry of each kind is admitted.
    expect(() => DataPrepV3.fromJson(everyKind().toDataSetProperties('main', []))).not.toThrow();
  });

  it('a source table that is null is a chain-level shape refusal naming it, never a TypeError', () => {
    const json = wire({ a: importStep });
    json.DataPrepConfiguration.SourceTableMap = { m: null } as unknown as {
      m: { PhysicalTableId: string };
    };
    refuses(() => DataPrepV3.fromJson(json), {
      stepIndex: -1,
      kind: 'chain',
      stepId: 'chain',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: "source table 'm' is not a record",
    });
  });

  it('every refusal the dataprep sources throw at stepIndex -1 carries the stepId and the kind `chain`', () => {
    const dir = joinPath(__dirname, '../../src/dataprep');
    const files = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => {
        const path = joinPath(d, e.name);
        if (e.isDirectory()) {
          return files(path);
        }
        return e.name.endsWith('.ts') ? [path] : [];
      });
    // The arguments are (stepIndex, stepId, ruleId, causeMessage, kind): the stepId is the second, the kind the last.
    const site = /new DataPrepStepError\(\s*-1,\s*([^,]+),([\s\S]*?)\);/g;
    const sites = files(dir).flatMap((f) =>
      Array.from(readFileSync(f, 'utf8').matchAll(site), (m) => ({
        file: f.slice(dir.length),
        stepId: m[1].trim(),
        kind: m[2].trim().replace(/,$/, '').split(/,\s*/).pop()!.trim(),
      })),
    );
    // Control: the scan reads the sites (the two factories alone hold more than a dozen).
    expect(sites.length).toBeGreaterThan(12);
    expect(sites.filter((s) => s.kind !== "'chain'" || s.stepId !== "'chain'")).toEqual([]);
  });

  it('fromSteps keeps the builder default for a record without a Source: it reads the step before it', () => {
    const prep = DataPrepV3.builder()
      .physicalTable('m', 'm')
      .importStep({ id: 'a', sourceTableId: 'm' })
      .projectStep({ id: 'p', columns: ['units'] })
      .toDataPrep();
    const withoutSource = { projectStep: { alias: 'p', projectedColumns: ['units'] } };
    const bare = prep.steps.map((s) =>
      s.id === 'p'
        ? {
            id: s.id,
            kind: s.kind,
            toTransformStep: () => withoutSource as unknown as TransformStep,
          }
        : s,
    );
    const back = DataPrepV3.fromSteps(bare, prep.sources, prep.destination);
    expect(back.toDataPrepConfiguration()).toEqual(prep.toDataPrepConfiguration());
  });
});

describe('DataPrepV3Builder.parentDataSet bounds InputColumns', () => {
  it('more than 2048 InputColumns is a chain-level shape refusal naming the source table', () => {
    const inputColumns = Array.from({ length: 2049 }, (_, i) => ({
      name: `c${i}`,
      typeProp: InputColumnDataType.STRING,
      id: `c${i}`,
    }));
    expect(() =>
      DataPrepV3.builder().parentDataSet('p', { dataSetArn: arn, inputColumns }),
    ).toThrow(DataPrepStepError);
    expect(() =>
      DataPrepV3.builder().parentDataSet('p', { dataSetArn: arn, inputColumns }),
    ).toThrow(
      expect.objectContaining({
        stepIndex: -1,
        kind: 'chain',
        stepId: 'chain',
        ruleId: 'CFQ-DATAPREP-005',
        causeMessage: "ParentDataSet.InputColumns of source table 'p' holds at most 2048 items",
      }),
    );
    // Exactly 2048 is admitted.
    expect(
      DataPrepV3.builder()
        .parentDataSet('p', { dataSetArn: arn, inputColumns: inputColumns.slice(0, 2048) })
        .importStep({ id: 'in', sourceTableId: 'p' })
        .toDataPrep().sources.p.dataSet?.inputColumns,
    ).toHaveLength(2048);
  });
});
