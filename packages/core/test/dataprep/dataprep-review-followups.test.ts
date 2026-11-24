// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import {
  AppendedColumn,
  OutputColumnNameOverride,
  PivotConfiguration,
  ValueColumnConfiguration,
} from '../../src/generated';
import { AppendStep } from '../../src/dataprep/v3/steps/append';
import { JoinStep } from '../../src/dataprep/v3/steps/join';
import { PivotStep } from '../../src/dataprep/v3/steps/pivot';
import { shape } from '../../src/dataprep/ids';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { JoinType } from '../../src/dataprep/v2/join';
import { DataPrepV3 } from '../../src/dataprep/v3/dataprep-v3';
import { CreateColumnsStep } from '../../src/dataprep/v3/steps/create-columns';
import { FiltersStep } from '../../src/dataprep/v3/steps/filters';
import { ImportStep } from '../../src/dataprep/v3/steps/import';
import { ProjectStep } from '../../src/dataprep/v3/steps/project';
import { UnpivotStep } from '../../src/dataprep/v3/steps/unpivot';
import { DataPrepV3StepKind } from '../../src/dataprep/v3/step';
import { Raw } from '../../src/expr';

const base = () =>
  DataPrepV3.builder()
    .physicalTable('main', 'main')
    .importStep({ id: 'in', sourceTableId: 'main' });

describe('unpivot column ids: explicit on the step, carried by the wire, replayed as written', () => {
  const unpivoted = (extra: object = {}) =>
    base()
      .unpivotStep({
        id: 'up',
        columns: [{ columnName: 'a', newValue: 'A' }],
        labelColumn: 'Label Col',
        valueColumn: 'Value Col',
        ...extra,
      })
      .toDataPrep();

  it('a step takes explicit label and value column ids and keeps them', () => {
    const step = new UnpivotStep(
      's',
      'in',
      [{ columnName: 'a' }],
      'Label Col',
      'Value Col',
      's',
      'label-id',
      'value-id',
    );
    expect(step.spec.unpivotedLabelColumnId).toBe('label-id');
    expect(step.spec.unpivotedValueColumnId).toBe('value-id');
    expect(() => new UnpivotStep('s', 'in', [], 'l', 'v', 's', 'bad id', 'v')).toThrow(
      /CFQ-DATAPREP-004/,
    );
  });

  it('a recipe written with explicit ids replays to the same bytes', () => {
    const prep = unpivoted({ labelColumnId: 'label-id', valueColumnId: 'value-id' });
    const json = prep.toDataSetProperties('main', []);
    const back = DataPrepV3.fromJson(json);
    expect(back.toDataSetProperties('main', [])).toEqual(json);
    expect(
      back.toDataPrepConfiguration().transformStepMap.up.unpivotStep?.unpivotedLabelColumnId,
    ).toBe('label-id');
  });

  it('a recipe an earlier version wrote, with ids derived by sanitizing alone, replays with those ids', () => {
    const json = unpivoted().toDataSetProperties('main', []);
    const step = json.DataPrepConfiguration.TransformStepMap.up.UnpivotStep;
    step.UnpivotedLabelColumnId = 'Label-Col';
    step.UnpivotedValueColumnId = 'Value-Col';
    const back = DataPrepV3.fromJson(json);
    expect(back.toDataSetProperties('main', [])).toEqual(json);
  });
});

describe('the strict shape check on list entries and empty paths', () => {
  it('refuses an undefined list entry by index', () => {
    expect(() => shape({ c: [{ z: 1 }, undefined] }, 's')).toThrow(
      /CFQ-DATAPREP-005 at s: 'c\[1\]' is undefined/,
    );
    expect(() => new FiltersStep('s', 'in', [undefined as never])).toThrow(
      /CFQ-DATAPREP-005 at s: '\[0\]' is undefined/,
    );
  });

  it('names (value) for a null at an empty path', () => {
    expect(() => shape(null, 's')).toThrow(/CFQ-DATAPREP-005 at s: '\(value\)' is null/);
  });

  it('reads one rule for a null member: it is absent, like an undefined one, at every depth', () => {
    expect(shape({ a: null, b: { c: null, d: 1 } })).toEqual({ b: { d: 1 } });
    const step = new UnpivotStep(
      's',
      'in',
      [{ columnName: 'a', newValue: null as never }],
      'l',
      'v',
    );
    expect(step.spec.columnsToUnpivot).toEqual([{ columnName: 'a' }]);
  });

  it('still refuses a null list entry, naming the index', () => {
    expect(() => shape({ c: [null] }, 's')).toThrow(/CFQ-DATAPREP-005 at s: 'c\[0\]' is null/);
  });
});

describe('the duplicate-alias check covers the constructor and leaves an alias equal to another step id alone', () => {
  const sources = { main: { physicalTableId: 'main' } };

  it('the public constructor refuses two steps with one alias, naming both', () => {
    expect(
      () =>
        new DataPrepV3(
          sources,
          [new ImportStep('in', 'main', 'a'), new ProjectStep('p', 'in', ['x'], 'a')],
          'p',
        ),
    ).toThrow(/CFQ-DATAPREP-005 at p: alias 'a' is used by steps 'in' and 'p'/);
  });

  it('accepts an explicit alias equal to the id of another step, in the builder and the constructor', () => {
    expect(() =>
      base()
        .projectStep({ id: 's1', alias: 'x', columns: ['a'] })
        .projectStep({ id: 's2', alias: 's1', columns: ['a'] }),
    ).not.toThrow();
    expect(
      () =>
        new DataPrepV3(
          sources,
          [
            new ImportStep('in', 'main'),
            new ProjectStep('s1', 'in', ['a'], 'x'),
            new ProjectStep('s2', 's1', ['a'], 's1'),
          ],
          's2',
        ),
    ).not.toThrow();
  });

  it('accepts a chain whose aliases name each other: {a: alias b}, {b: alias c}', () => {
    expect(() =>
      base()
        .projectStep({ id: 'a', alias: 'b', columns: ['x'] })
        .projectStep({ id: 'b', alias: 'c', columns: ['x'] }),
    ).not.toThrow();
    expect(
      () =>
        new DataPrepV3(
          sources,
          [
            new ImportStep('in', 'main'),
            new ProjectStep('a', 'in', ['x'], 'b'),
            new ProjectStep('b', 'a', ['x'], 'c'),
          ],
          'b',
        ),
    ).not.toThrow();
  });

  it('refuses a step whose toTransformStep() returns null, from the public constructor, as 005', () => {
    const foreign = { id: 'f', kind: DataPrepV3StepKind.PROJECT, toTransformStep: () => null };
    expect(
      () =>
        new DataPrepV3(
          sources,
          [new ImportStep('in', 'main'), foreign as unknown as ProjectStep],
          'f',
        ),
    ).toThrow(/CFQ-DATAPREP-005 at f: .*toTransformStep/);
  });

  it('does not skip a step whose first member is null: the alias of the member that is set counts', () => {
    const odd = {
      id: 'o',
      kind: DataPrepV3StepKind.PROJECT,
      source: 'in',
      toTransformStep: () => ({
        importStep: null,
        projectStep: {
          alias: 'a',
          source: { transformOperationId: 'in' },
          projectedColumns: ['x'],
        },
      }),
    };
    expect(
      () =>
        new DataPrepV3(
          sources,
          [new ImportStep('in', 'main', 'a'), odd as unknown as ProjectStep],
          'o',
        ),
    ).toThrow(/CFQ-DATAPREP-005 at o: alias 'a' is used by steps 'in' and 'o'/);
  });

  it('a chain with distinct aliases is accepted by both', () => {
    expect(
      () =>
        new DataPrepV3(
          sources,
          [new ImportStep('in', 'main'), new ProjectStep('p', 'in', ['a'], 'out')],
          'p',
        ),
    ).not.toThrow();
  });
});

/** Writes through a readonly generated struct, which is what a caller who ignores the type does. */
function poke(root: unknown, path: Array<string | number>, value: unknown): void {
  let node = root as { [key: string]: unknown };
  for (const key of path.slice(0, -1)) {
    node = node[key] as { [key: string]: unknown };
  }
  node[path[path.length - 1]] = value;
}

describe('the configuration a chain returns is a copy', () => {
  it('mutating the returned configuration changes neither the chain nor the next synth', () => {
    const prep = base()
      .createColumnsStep({ id: 'cc', columns: [{ name: 'k', expr: new Raw('1') }] })
      .unpivotStep({
        id: 'up',
        columns: [{ columnName: 'k', newValue: 'K' }],
        labelColumn: 'l',
        valueColumn: 'v',
      })
      .toDataPrep();
    const before = JSON.stringify(prep.toDataSetProperties('main', []));
    const cfg = prep.toDataPrepConfiguration();
    poke(cfg, ['sourceTableMap', 'main', 'physicalTableId'], 'changed');
    poke(cfg, ['transformStepMap', 'cc', 'createColumnsStep', 'columns', 0, 'expression'], '2');
    poke(cfg, ['transformStepMap', 'up', 'unpivotStep', 'columnsToUnpivot', 0, 'newValue'], 'x');
    expect(JSON.stringify(prep.toDataSetProperties('main', []))).toBe(before);
  });

  it('toTransformStep returns a copy of the spec', () => {
    const create = new CreateColumnsStep('c', 'in', [{ name: 'k', expr: new Raw('1') }]);
    poke(create.toTransformStep(), ['createColumnsStep', 'columns', 0, 'expression'], '2');
    expect(create.spec.columns[0].expression).toBe('1');
    const unpivot = new UnpivotStep('u', 'in', [{ columnName: 'k' }], 'l', 'v');
    poke(unpivot.toTransformStep(), ['unpivotStep', 'unpivotedLabelColumnName'], 'changed');
    expect(unpivot.spec.unpivotedLabelColumnName).toBe('l');
  });
});

describe('a join side with no table', () => {
  const sales = { name: 'orders', columns: [{ name: 'region_key', qsType: QsType.STRING }] };
  const lookup = { name: 'lookup', columns: [{ name: 'lookup_key', qsType: QsType.STRING }] };
  const forged = () =>
    new DataPrepV2(
      [],
      [
        {
          right: { physicalTableId: 'lookup' } as never,
          joinType: JoinType.LEFT,
          on: [{ left: 'region_key', right: 'lookup_key' }],
        },
      ],
    );

  it('is a shape refusal, CFQ-DATAPREP-005', () => {
    const r = new DataPrepSimulator().run(sales, forged());
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-005', path: 'dataprep/join-0' });
  });

  it('consults a schema the caller supplied for the side first', () => {
    const r = new DataPrepSimulator().run(sales, forged(), { sources: { lookup } });
    expect(r.findings).toEqual([]);
  });
});

describe('a null required member of a JSON step record', () => {
  const chain = (stepKey: string, member: string, ops: object[]) => ({
    DataPrepConfiguration: {
      SourceTableMap: { src: { PhysicalTableId: 'orders' } },
      TransformStepMap: {
        a: { ImportTableStep: { Alias: 'a', Source: { SourceTableId: 'src' } } },
        f: { [stepKey]: { Alias: 'f', Source: { TransformOperationId: 'a' }, [member]: ops } },
      },
      DestinationTableMap: { out: { Alias: 'out', Source: { TransformOperationId: 'f' } } },
    },
  });

  it.each([
    [
      'cast column name',
      'CastColumnTypesStep',
      'CastColumnTypeOperations',
      { ColumnName: null, NewColumnType: 'STRING' },
    ],
    [
      'rename column name',
      'RenameColumnsStep',
      'RenameColumnOperations',
      { ColumnName: null, NewColumnName: 'x' },
    ],
    [
      'rename new name',
      'RenameColumnsStep',
      'RenameColumnOperations',
      { ColumnName: 'a', NewColumnName: null },
    ],
  ])(
    '%s is refused as CFQ-DATAPREP-005 out of fromJson, never a TypeError',
    (_l, step, member, op) => {
      let caught: unknown;
      try {
        DataPrepV3.fromJson(chain(step, member, [op]));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeDefined();
      expect(caught).not.toBeInstanceOf(TypeError);
      expect(String((caught as Error).message)).toContain('CFQ-DATAPREP-005');
    },
  );
});

describe('a null or missing required record member of an aggregate or pivot step', () => {
  const chain = (stepKey: string, body: object) => ({
    DataPrepConfiguration: {
      SourceTableMap: { src: { PhysicalTableId: 'orders' } },
      TransformStepMap: {
        a: { ImportTableStep: { Alias: 'a', Source: { SourceTableId: 'src' } } },
        f: { [stepKey]: { Alias: 'f', Source: { TransformOperationId: 'a' }, ...body } },
      },
      DestinationTableMap: { out: { Alias: 'out', Source: { TransformOperationId: 'f' } } },
    },
  });

  it.each([
    [
      'aggregation function',
      'AggregateStep',
      {
        GroupByColumnNames: [],
        Aggregations: [{ NewColumnId: 'n', NewColumnName: 'n', AggregationFunction: null }],
      },
      /AggregationFunction/,
    ],
    [
      'pivoted labels',
      'PivotStep',
      {
        GroupByColumnNames: [],
        PivotConfiguration: { LabelColumnName: 'region', PivotedLabels: null },
        ValueColumnConfiguration: {},
      },
      /PivotedLabels/,
    ],
  ])(
    '%s: null is refused as CFQ-DATAPREP-005 out of fromJson, never a TypeError',
    (_l, step, body, member) => {
      let caught: unknown;
      try {
        DataPrepV3.fromJson(chain(step, body));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeDefined();
      expect(caught).not.toBeInstanceOf(TypeError);
      expect(String((caught as Error).message)).toContain('CFQ-DATAPREP-005');
      expect(String((caught as Error).message)).toMatch(member);
    },
  );

  it('a missing AggregationFunction and a missing PivotedLabels are refused the same way', () => {
    for (const [step, body] of [
      [
        'AggregateStep',
        { GroupByColumnNames: [], Aggregations: [{ NewColumnId: 'n', NewColumnName: 'n' }] },
      ],
      [
        'PivotStep',
        {
          GroupByColumnNames: [],
          PivotConfiguration: { LabelColumnName: 'region' },
          ValueColumnConfiguration: {},
        },
      ],
    ] as const) {
      expect(() => DataPrepV3.fromJson(chain(step, body))).toThrow(/CFQ-DATAPREP-005/);
    }
  });
});

describe('a calculated-column name repeated in one step', () => {
  it('is a shape refusal at the step even with distinct ids', () => {
    expect(
      () =>
        new CreateColumnsStep('s', 'in', [
          { name: 'a', id: 'x', expr: new Raw('1') },
          { name: 'a', id: 'y', expr: new Raw('2') },
        ]),
    ).toThrow(/CFQ-DATAPREP-005 at s: column 'a' or id 'y' appears twice/);
  });
});

describe('a null Alias in a JSON step record', () => {
  const chain = (alias: unknown) => ({
    DataPrepConfiguration: {
      SourceTableMap: { src: { PhysicalTableId: 'orders' } },
      TransformStepMap: {
        a: {
          ImportTableStep: {
            ...(alias === undefined ? {} : { Alias: alias }),
            Source: { SourceTableId: 'src' },
          },
        },
      },
      DestinationTableMap: { out: { Alias: 'out', Source: { TransformOperationId: 'a' } } },
    },
  });

  it('reads as absent, so it builds the same chain as a missing Alias', () => {
    const withNull = DataPrepV3.fromJson(chain(null)).toDataPrepConfiguration();
    const without = DataPrepV3.fromJson(chain(undefined)).toDataPrepConfiguration();
    expect(withNull).toEqual(without);
  });

  it('still refuses an Alias that is present and no text', () => {
    expect(() => DataPrepV3.fromJson(chain(5))).toThrow(/CFQ-DATAPREP-005/);
  });
});

describe('the repeated-alias refusal text states the rule', () => {
  it('says the builder requires a distinct Alias per step, with no pending-decision wording', () => {
    let message = '';
    try {
      new DataPrepV3(
        { main: { physicalTableId: 'main' } },
        [new ImportStep('in', 'main', 'a'), new ProjectStep('p', 'in', ['x'], 'a')],
        'p',
      );
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("alias 'a' is used by steps 'in' and 'p'");
    expect(message).toContain('the builder requires a distinct Alias per step');
    expect(message).not.toMatch(/pending|owner|decision|accepts a repeated/);
  });
});

describe('a null or missing required name of an append column, a pivoted label or a join override', () => {
  const cases: Array<[string, () => unknown, RegExp]> = [
    [
      'AppendedColumn.ColumnName null',
      () =>
        new AppendStep('ap', 'a', 'b', [
          { columnName: null, newColumnId: 'x' } as unknown as AppendedColumn,
        ]),
      /ColumnName/,
    ],
    [
      'AppendedColumn.ColumnName missing',
      () => new AppendStep('ap', 'a', 'b', [{ newColumnId: 'x' } as unknown as AppendedColumn]),
      /ColumnName/,
    ],
    [
      'PivotedLabel.LabelName null',
      () =>
        new PivotStep(
          'pv',
          'a',
          [],
          {
            labelColumnName: 'region',
            pivotedLabels: [{ labelName: null, newColumnId: 'x', newColumnName: 'x' }],
          } as unknown as PivotConfiguration,
          {} as ValueColumnConfiguration,
        ),
      /LabelName/,
    ],
    [
      'PivotedLabel.LabelName missing',
      () =>
        new PivotStep(
          'pv',
          'a',
          [],
          {
            labelColumnName: 'region',
            pivotedLabels: [{ newColumnId: 'x', newColumnName: 'x' }],
          } as unknown as PivotConfiguration,
          {} as ValueColumnConfiguration,
        ),
      /LabelName/,
    ],
    [
      'OutputColumnNameOverride.OutputColumnName null (left)',
      () =>
        new JoinStep('jn', 'a', 'b', JoinType.INNER, [{ left: 'k', right: 'k' }], [
          { sourceColumnName: 'k', outputColumnName: null },
        ] as unknown as OutputColumnNameOverride[]),
      /OutputColumnName/,
    ],
    [
      'OutputColumnNameOverride.OutputColumnName missing (right)',
      () =>
        new JoinStep('jn', 'a', 'b', JoinType.INNER, [{ left: 'k', right: 'k' }], undefined, [
          { sourceColumnName: 'k' },
        ] as unknown as OutputColumnNameOverride[]),
      /OutputColumnName/,
    ],
  ];

  it.each(cases)('%s is refused as CFQ-DATAPREP-005 at the step', (_l, build, member) => {
    let caught: unknown;
    try {
      build();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    expect(caught).not.toBeInstanceOf(TypeError);
    expect(String((caught as Error).message)).toContain('CFQ-DATAPREP-005');
    expect(String((caught as Error).message)).toMatch(member);
  });

  it('an append column with both names set still builds', () => {
    expect(
      () => new AppendStep('ap', 'a', 'b', [{ columnName: 'c', newColumnId: 'x' }]),
    ).not.toThrow();
  });
});
