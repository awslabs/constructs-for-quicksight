// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { JoinType } from '../../src/dataprep/v2/join';
import { DataPrepV3 } from '../../src/dataprep/v3/dataprep-v3';
import { AggregateStep } from '../../src/dataprep/v3/steps/aggregate';
import { AppendStep } from '../../src/dataprep/v3/steps/append';
import { CastColumnTypesStep } from '../../src/dataprep/v3/steps/cast-column-types';
import { CreateColumnsStep } from '../../src/dataprep/v3/steps/create-columns';
import { FiltersStep } from '../../src/dataprep/v3/steps/filters';
import { ImportStep } from '../../src/dataprep/v3/steps/import';
import { JoinStep } from '../../src/dataprep/v3/steps/join';
import { PivotStep } from '../../src/dataprep/v3/steps/pivot';
import { ProjectStep } from '../../src/dataprep/v3/steps/project';
import { RenameColumnsStep } from '../../src/dataprep/v3/steps/rename-columns';
import { UnpivotStep } from '../../src/dataprep/v3/steps/unpivot';
import { DataPrepStepError } from '../../src/errors';
import { Raw } from '../../src/expr';
import {
  Aggregation,
  ColumnDataSubType,
  ColumnDataType,
  DataPrepSimpleAggregationFunctionType,
  FilterOperation,
} from '../../src/generated';

const many = <T>(n: number, make: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => make(i));
/** `c0`, `c1`, ... `c<n-1>`. */
const names = (n: number): string[] => many(n, (i) => `c${i}`);
const SHAPE = /CFQ-DATAPREP-005 at s: /;
const count = (name: string): Aggregation => ({
  newColumnId: name,
  newColumnName: name,
  aggregationFunction: {
    simpleAggregation: {
      functionType: DataPrepSimpleAggregationFunctionType.COUNT,
      inputColumnName: 'units',
    },
  },
});
const aggregation = (aggregationFunction: Aggregation['aggregationFunction']): Aggregation => ({
  newColumnId: 'n',
  newColumnName: 'n',
  aggregationFunction,
});

describe('CastColumnTypesStep shape checks', () => {
  const cast = (columnName: string, newColumnType: ColumnDataType = ColumnDataType.STRING) => ({
    columnName,
    newColumnType,
  });
  const casts = (n: number) => names(n).map((c) => cast(c));

  it('refuses more than 2048 casts', () => {
    expect(() => new CastColumnTypesStep('s', 'in', casts(2048))).not.toThrow();
    expect(() => new CastColumnTypesStep('s', 'in', casts(2049))).toThrow(
      /CFQ-DATAPREP-005 at s: CastColumnTypeOperations holds at most 2048 items/,
    );
  });

  it('refuses a NewColumnType outside STRING, INTEGER, DECIMAL, DATETIME', () => {
    expect(() => new CastColumnTypesStep('s', 'in', [cast('c', 'BOOLEAN' as never)])).toThrow(
      /CFQ-DATAPREP-005 at s: NewColumnType 'BOOLEAN' is not one of STRING, INTEGER, DECIMAL, DATETIME/,
    );
    expect(() => new CastColumnTypesStep('s', 'in', [cast('c', 'NOPE' as never)])).toThrow(SHAPE);
  });

  it('refuses a Format outside 1-32 characters and a SubType outside FLOAT, FIXED', () => {
    const datetime = (format: string) => ({
      columnName: 'c',
      newColumnType: ColumnDataType.DATETIME,
      format,
    });
    expect(() => new CastColumnTypesStep('s', 'in', [datetime('')])).toThrow(
      /CFQ-DATAPREP-005 at s: Format must be 1-32 characters/,
    );
    expect(() => new CastColumnTypesStep('s', 'in', [datetime('y'.repeat(33))])).toThrow(
      /Format must be 1-32 characters/,
    );
    expect(() => new CastColumnTypesStep('s', 'in', [datetime('y'.repeat(32))])).not.toThrow();
    const decimal = (subType: ColumnDataSubType) => ({
      columnName: 'c',
      newColumnType: ColumnDataType.DECIMAL,
      subType,
    });
    expect(() => new CastColumnTypesStep('s', 'in', [decimal('HALF' as never)])).toThrow(
      /CFQ-DATAPREP-005 at s: SubType 'HALF' is not FLOAT or FIXED/,
    );
    const step = new CastColumnTypesStep('s', 'in', [decimal(ColumnDataSubType.FLOAT)]);
    expect(step.toTransformStep()).toEqual({
      castColumnTypesStep: {
        alias: 's',
        source: { transformOperationId: 'in' },
        castColumnTypeOperations: [decimal(ColumnDataSubType.FLOAT)],
      },
    });
  });
});

describe('CreateColumnsStep shape checks', () => {
  const column = (name: string, text = '1', id?: string) => ({ name, id, expr: new Raw(text) });
  const columns = (n: number) => names(n).map((c) => column(c));

  it('refuses more than 256 columns', () => {
    expect(() => new CreateColumnsStep('s', 'in', columns(256))).not.toThrow();
    expect(() => new CreateColumnsStep('s', 'in', columns(257))).toThrow(
      /CFQ-DATAPREP-005 at s: Columns holds at most 256 calculated columns/,
    );
  });

  it('refuses a name or an id that appears twice in one step', () => {
    expect(() => new CreateColumnsStep('s', 'in', [column('a'), column('a')])).toThrow(
      /CFQ-DATAPREP-005 at s: column 'a' or id 'a' appears twice in one step/,
    );
    // Two names that sanitize alike derive distinct ids ('a b' carries a hash of its name), so both are admitted.
    const alike = new CreateColumnsStep('s', 'in', [column('a b'), column('a-b')]);
    expect(alike.spec.columns.map((c) => c.columnId)).toEqual(['a-b-c8687a08', 'a-b']);
    // An explicit id equal to a derived one names both columns and says to pass id.
    expect(
      () => new CreateColumnsStep('s', 'in', [column('a b'), column('c', '1', 'a-b-c8687a08')]),
    ).toThrow(
      /calculated columns 'a b' and 'c' share the ColumnId 'a-b-c8687a08' derived from a name; pass id explicitly/,
    );
    const sameId = [column('a', '1', 'x'), column('b', '1', 'x')];
    expect(() => new CreateColumnsStep('s', 'in', sameId)).toThrow(
      /column 'b' or id 'x' appears twice/,
    );
  });

  it('refuses an expression outside 1-250000 characters', () => {
    expect(() => new CreateColumnsStep('s', 'in', [column('a', '')])).toThrow(
      /CFQ-DATAPREP-005 at s: Expression of 'a' must be 1-250000 characters/,
    );
    expect(() => new CreateColumnsStep('s', 'in', [column('a', '1'.repeat(250001))])).toThrow(
      /Expression of 'a' must be 1-250000 characters/,
    );
    const longest = new CreateColumnsStep('s', 'in', [column('a', '1'.repeat(250000))]);
    expect(longest.spec.columns).toEqual([
      { columnName: 'a', columnId: 'a', expression: '1'.repeat(250000) },
    ]);
  });
});

describe('FiltersStep shape checks', () => {
  it('refuses more than 128 operations and a ConditionExpression outside 1-4096 characters', () => {
    const cond = (conditionExpression: string) => ({ conditionExpression });
    const filters = (n: number) => many(n, () => cond('{a} > 0'));
    expect(() => new FiltersStep('s', 'in', filters(128))).not.toThrow();
    expect(() => new FiltersStep('s', 'in', filters(129))).toThrow(
      /CFQ-DATAPREP-005 at s: FilterOperations holds at most 128 items/,
    );
    expect(() => new FiltersStep('s', 'in', [cond('')])).toThrow(
      /CFQ-DATAPREP-005 at s: ConditionExpression must be 1-4096 characters/,
    );
    expect(() => new FiltersStep('s', 'in', [cond('x'.repeat(4097))])).toThrow(
      /ConditionExpression must be 1-4096 characters/,
    );
    expect(() => new FiltersStep('s', 'in', [cond('x'.repeat(4096))])).not.toThrow();
  });

  it('a 4096-character ConditionExpression passes and 4097 refuses', () => {
    const at = new FiltersStep('s', 'in', [{ conditionExpression: 'x'.repeat(4096) }]);
    expect(at.spec.filterOperations).toEqual([{ conditionExpression: 'x'.repeat(4096) }]);
    expect(() => new FiltersStep('s', 'in', [{ conditionExpression: 'x'.repeat(4097) }])).toThrow(
      /CFQ-DATAPREP-005 at s: ConditionExpression must be 1-4096 characters/,
    );
  });

  it('a numeric ConditionExpression is refused by the step', () => {
    const numeric = [{ conditionExpression: 7 }] as unknown as FilterOperation[];
    expect(() => new FiltersStep('s', 'in', numeric)).toThrow(
      /CFQ-DATAPREP-005 at s: ConditionExpression must be a string/,
    );
  });

  it('an object ConditionExpression is refused', () => {
    const object = [{ conditionExpression: { text: '{a} > 0' } }] as unknown as FilterOperation[];
    expect(() => new FiltersStep('s', 'in', object)).toThrow(
      /CFQ-DATAPREP-005 at s: ConditionExpression must be a string/,
    );
  });

  it.each([
    ['a number', 7],
    ['an object', { text: '{a} > 0' }],
  ])('the replay route refuses the same shape as a DataPrepStepError (%s)', (_label, member) => {
    const json = {
      DataPrepConfiguration: {
        SourceTableMap: { src: { PhysicalTableId: 'orders' } },
        TransformStepMap: {
          a: { ImportTableStep: { Alias: 'a', Source: { SourceTableId: 'src' } } },
          f: {
            FiltersStep: {
              Alias: 'f',
              Source: { TransformOperationId: 'a' },
              FilterOperations: [{ ConditionExpression: member }],
            },
          },
        },
        DestinationTableMap: { out: { Alias: 'out', Source: { TransformOperationId: 'f' } } },
      },
    };
    let caught: unknown;
    try {
      DataPrepV3.fromJson(json);
    } catch (e) {
      caught = e;
    }
    expect(DataPrepStepError.isDataPrepStepError(caught)).toBe(true);
    expect(String((caught as Error).message)).toMatch(
      /CFQ-DATAPREP-005.*ConditionExpression must be a string/,
    );
  });
});

describe('ProjectStep shape checks', () => {
  it('refuses more than 2048 names and a name listed twice', () => {
    expect(() => new ProjectStep('s', 'in', names(2048))).not.toThrow();
    expect(() => new ProjectStep('s', 'in', names(2049))).toThrow(
      /CFQ-DATAPREP-005 at s: ProjectedColumns holds at most 2048 names/,
    );
    expect(() => new ProjectStep('s', 'in', ['a', 'b', 'a'])).toThrow(
      /CFQ-DATAPREP-005 at s: projected column 'a' is listed twice/,
    );
  });
});

describe('RenameColumnsStep shape checks', () => {
  it('refuses more than 2048 renames', () => {
    const rename = (i: number) => ({ columnName: `c${i}`, newColumnName: `d${i}` });
    expect(() => new RenameColumnsStep('s', 'in', many(2048, rename))).not.toThrow();
    expect(() => new RenameColumnsStep('s', 'in', many(2049, rename))).toThrow(
      /CFQ-DATAPREP-005 at s: RenameColumnOperations holds at most 2048 items/,
    );
  });
});

describe('AggregateStep shape checks', () => {
  it('refuses more than 128 aggregations or group-by names', () => {
    const counts = (n: number) => many(n, (i) => count(`n${i}`));
    expect(() => new AggregateStep('s', 'in', [], counts(128))).not.toThrow();
    expect(() => new AggregateStep('s', 'in', [], counts(129))).toThrow(
      /CFQ-DATAPREP-005 at s: Aggregations and GroupByColumnNames hold at most 128 items each/,
    );
    expect(() => new AggregateStep('s', 'in', names(129), [])).toThrow(
      /hold at most 128 items each/,
    );
  });

  it('refuses an aggregation that sets zero or two function members, and a FunctionType off the public list', () => {
    expect(() => new AggregateStep('s', 'in', [], [aggregation({})])).toThrow(
      /CFQ-DATAPREP-005 at s: aggregation 'n' sets exactly one of SimpleAggregation, ListAggregation and PercentileAggregation/,
    );
    const two = aggregation({
      simpleAggregation: {
        functionType: DataPrepSimpleAggregationFunctionType.SUM,
        inputColumnName: 'units',
      },
      percentileAggregation: { inputColumnName: 'units', percentileValue: 50 },
    });
    expect(() => new AggregateStep('s', 'in', [], [two])).toThrow(/sets exactly one of/);
    const median = aggregation({
      simpleAggregation: {
        functionType: DataPrepSimpleAggregationFunctionType.MEDIAN,
        inputColumnName: 'units',
      },
    });
    expect(() => new AggregateStep('s', 'in', [], [median])).toThrow(
      /CFQ-DATAPREP-005 at s: FunctionType 'MEDIAN' is not one of COUNT, DISTINCT_COUNT, SUM, AVERAGE, MAX, MIN/,
    );
    // A list aggregation has no FunctionType to check and is admitted here (the simulator's result-type table judges it).
    const list = aggregation({
      listAggregation: { distinct: false, separator: ',', inputColumnName: 'units' },
    });
    expect(() => new AggregateStep('s', 'in', [], [list])).not.toThrow();
  });
});

describe('JoinStep shape checks', () => {
  const on = [{ left: 'k', right: 'k2' }];

  it('refuses a join Type outside INNER, OUTER, LEFT, RIGHT and an empty ON list', () => {
    expect(() => new JoinStep('s', 'in', 'r', 'CROSS' as never, on)).toThrow(
      /CFQ-DATAPREP-005 at s: join Type 'CROSS' is not one of INNER, OUTER, LEFT, RIGHT/,
    );
    expect(() => new JoinStep('s', 'in', 'r', JoinType.LEFT, [])).toThrow(
      /CFQ-DATAPREP-005 at s: a join needs at least one ON condition/,
    );
  });

  it('refuses an OnClause that renders past 512 characters', () => {
    const wide = { left: 'l'.repeat(128), right: 'r'.repeat(128) };
    expect(() => new JoinStep('s', 'in', 'r', JoinType.LEFT, [wide])).not.toThrow();
    expect(() => new JoinStep('s', 'in', 'r', JoinType.LEFT, [wide, wide])).toThrow(
      /CFQ-DATAPREP-005 at s: OnClause renders to \d+ characters; the limit is 512/,
    );
  });

  it('refuses an OutputColumnNameOverrides list outside 1-2048 items on either side, and carries both sides when given', () => {
    const override = (i: number) => ({ sourceColumnName: `c${i}`, outputColumnName: `o${i}` });
    const tooMany = many(2049, override);
    expect(() => new JoinStep('s', 'in', 'r', JoinType.LEFT, on, [])).toThrow(
      /CFQ-DATAPREP-005 at s: OutputColumnNameOverrides holds 1-2048 items/,
    );
    expect(() => new JoinStep('s', 'in', 'r', JoinType.LEFT, on, undefined, tooMany)).toThrow(
      /OutputColumnNameOverrides holds 1-2048 items/,
    );
    const left = [override(0)];
    const right = [override(1)];
    const both = new JoinStep('s', 'in', 'r', JoinType.OUTER, on, left, right, 'joined');
    expect(both.toTransformStep().joinStep).toEqual({
      alias: 'joined',
      leftOperand: { transformOperationId: 'in' },
      rightOperand: { transformOperationId: 'r' },
      typeProp: 'OUTER',
      onClause: '{k} = {k2}',
      leftOperandProperties: { outputColumnNameOverrides: left },
      rightOperandProperties: { outputColumnNameOverrides: right },
    });
  });
});

describe('AppendStep shape checks', () => {
  const appended = (i: number) => ({ columnName: `c${i}`, newColumnId: `id${i}` });

  it('refuses more than 2048 appended columns and a NewColumnId used twice', () => {
    expect(() => new AppendStep('s', 'in', 'second', many(2048, appended))).not.toThrow();
    expect(() => new AppendStep('s', 'in', 'second', many(2049, appended))).toThrow(
      /CFQ-DATAPREP-005 at s: AppendedColumns holds at most 2048 items/,
    );
    const sameId = [
      { columnName: 'a', newColumnId: 'x' },
      { columnName: 'b', newColumnId: 'x' },
    ];
    expect(() => new AppendStep('s', 'in', 'second', sameId)).toThrow(
      /CFQ-DATAPREP-005 at s: NewColumnId 'x' is used twice/,
    );
  });
});

describe('PivotStep and UnpivotStep shape checks', () => {
  const pivot = { labelColumnName: 'label', pivotedLabels: [] };
  const value = {
    aggregationFunction: {
      simpleAggregation: {
        functionType: DataPrepSimpleAggregationFunctionType.SUM,
        inputColumnName: 'units',
      },
    },
  };

  it('a pivot refuses more than 128 group-by names', () => {
    expect(() => new PivotStep('s', 'in', names(128), pivot, value)).not.toThrow();
    expect(() => new PivotStep('s', 'in', names(129), pivot, value)).toThrow(
      /CFQ-DATAPREP-005 at s: GroupByColumnNames holds at most 128 items/,
    );
  });

  it('an unpivot refuses more than 100 columns', () => {
    const column = (i: number) => ({ columnName: `c${i}`, newValue: `v${i}` });
    expect(() => new UnpivotStep('s', 'in', many(100, column), 'label', 'value')).not.toThrow();
    expect(() => new UnpivotStep('s', 'in', many(101, column), 'label', 'value')).toThrow(
      /CFQ-DATAPREP-005 at s: ColumnsToUnpivot holds at most 100 items/,
    );
  });
});

/** Every path in `value` that holds undefined. */
const undefinedAt = (value: unknown, path = ''): string[] => {
  if (value === undefined) {
    return [path];
  }
  if (Array.isArray(value)) {
    return value.flatMap((v, i) => undefinedAt(v, `${path}[${i}]`));
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => undefinedAt(v, `${path}.${k}`));
  }
  return [];
};

describe('step shapes omit an optional member the caller left undefined', () => {
  const simple = {
    simpleAggregation: {
      functionType: DataPrepSimpleAggregationFunctionType.COUNT,
      inputColumnName: 'units',
    },
  };
  const steps: [string, () => { toTransformStep(): unknown }][] = [
    [
      'CastColumnTypesStep',
      () =>
        new CastColumnTypesStep('s', 'in', [
          {
            columnName: 'c',
            newColumnType: ColumnDataType.STRING,
            format: undefined,
            subType: undefined,
          },
        ]),
    ],
    [
      'FiltersStep',
      () =>
        new FiltersStep('s', 'in', [
          { conditionExpression: '{a} > 0', dateFilterCondition: undefined },
        ]),
    ],
    [
      'AggregateStep',
      () =>
        new AggregateStep(
          's',
          'in',
          [],
          [
            aggregation({
              ...simple,
              listAggregation: undefined,
              percentileAggregation: undefined,
            }),
          ],
        ),
    ],
    [
      'JoinStep',
      () =>
        new JoinStep(
          's',
          'in',
          'right',
          JoinType.LEFT,
          [{ left: 'a', right: 'b' }],
          [{ outputColumnName: 'o', sourceColumnName: undefined }],
        ),
    ],
    [
      'PivotStep',
      () =>
        new PivotStep(
          's',
          'in',
          [],
          {
            labelColumnName: 'q',
            pivotedLabels: [{ labelName: 'Q1', newColumnId: 'q1', newColumnName: 'Q1' }],
          },
          { aggregationFunction: undefined },
        ),
    ],
    [
      'UnpivotStep',
      () =>
        new UnpivotStep('s', 'in', [{ columnName: 'a', newValue: undefined }], 'label', 'value'),
    ],
  ];

  it.each(steps)('%s emits no key whose value is undefined', (_name, make) => {
    expect(undefinedAt(make().toTransformStep())).toEqual([]);
  });

  it('the step keeps no reference to the caller struct: a change made after construction does not reach the shape', () => {
    const ops = [{ columnName: 'c', newColumnType: ColumnDataType.STRING }];
    const step = new CastColumnTypesStep('s', 'in', ops);
    ops[0].columnName = 'changed';
    expect(step.spec.castColumnTypeOperations[0].columnName).toBe('c');
    const pivot = {
      labelColumnName: 'q',
      pivotedLabels: [{ labelName: 'Q1', newColumnId: 'q1', newColumnName: 'Q1' }],
    };
    const pivoted = new PivotStep('p', 'in', [], pivot, {});
    pivot.pivotedLabels[0].labelName = 'changed';
    expect(pivoted.spec.pivotConfiguration.pivotedLabels[0].labelName).toBe('Q1');
  });

  it('a null member of a caller struct is absent, like an undefined one, and a null list entry is a shape refusal at the step', () => {
    const cast = new CastColumnTypesStep('s', 'in', [
      { columnName: 'c', newColumnType: ColumnDataType.STRING, format: null as never },
    ]);
    expect(cast.spec.castColumnTypeOperations[0]).toEqual({
      columnName: 'c',
      newColumnType: ColumnDataType.STRING,
    });
    expect(() => new UnpivotStep('s', 'in', [null as never], 'l', 'v')).toThrow(
      /CFQ-DATAPREP-005 at s: '\[0\]' is null/,
    );
  });

  it('an empty step id is refused by the id shape, and a repeated calculated-column name or id is refused at the step', () => {
    expect(() => new ProjectStep('', 'in', ['a'])).toThrow(/CFQ-DATAPREP-004/);
    // A repeated name is refused here until MEAS-10a records whether the service accepts two output columns of one name.
    expect(
      () =>
        new CreateColumnsStep('s', 'in', [
          { name: 'a', id: 'x', expr: new Raw('1') },
          { name: 'a', id: 'y', expr: new Raw('2') },
        ]),
    ).toThrow(/column 'a' or id 'y' appears twice/);
    expect(
      () =>
        new CreateColumnsStep('s', 'in', [
          { name: 'a', id: 'x', expr: new Raw('1') },
          { name: 'b', id: 'x', expr: new Raw('2') },
        ]),
    ).toThrow(/column 'b' or id 'x' appears twice/);
  });
});

describe('toTransformStep returns a copy', () => {
  const simple = {
    simpleAggregation: {
      functionType: DataPrepSimpleAggregationFunctionType.COUNT,
      inputColumnName: 'units',
    },
  };
  const steps: [string, string, () => { toTransformStep(): unknown; spec: unknown }][] = [
    [
      'FiltersStep',
      'filtersStep',
      () => new FiltersStep('s', 'in', [{ conditionExpression: '{a} > 0' }]),
    ],
    [
      'AggregateStep',
      'aggregateStep',
      () => new AggregateStep('s', 'in', [], [aggregation(simple)]),
    ],
    [
      'AppendStep',
      'appendStep',
      () => new AppendStep('s', 'in', 'second', [{ columnName: 'c', newColumnId: 'id1' }]),
    ],
    [
      'CastColumnTypesStep',
      'castColumnTypesStep',
      () =>
        new CastColumnTypesStep('s', 'in', [
          { columnName: 'c', newColumnType: ColumnDataType.STRING },
        ]),
    ],
    ['ImportStep', 'importTableStep', () => new ImportStep('s', 'table1')],
    [
      'JoinStep',
      'joinStep',
      () => new JoinStep('s', 'in', 'r', JoinType.LEFT, [{ left: 'k', right: 'k2' }]),
    ],
    [
      'PivotStep',
      'pivotStep',
      () =>
        new PivotStep(
          's',
          'in',
          [],
          {
            labelColumnName: 'q',
            pivotedLabels: [{ labelName: 'Q1', newColumnId: 'q1', newColumnName: 'Q1' }],
          },
          { aggregationFunction: simple },
        ),
    ],
    ['ProjectStep', 'projectStep', () => new ProjectStep('s', 'in', ['a', 'b'])],
    [
      'RenameColumnsStep',
      'renameColumnsStep',
      () => new RenameColumnsStep('s', 'in', [{ columnName: 'a', newColumnName: 'b' }]),
    ],
  ];

  it.each(steps)(
    '%s: the returned shape is not the step spec, and changing it leaves the step alone',
    (_name, key, make) => {
      const step = make();
      const before = JSON.stringify(step.spec);
      const out = step.toTransformStep() as Record<string, { alias: string }>;
      expect(out[key]).not.toBe(step.spec);
      expect(out[key]).toEqual(step.spec);
      out[key].alias = 'changed';
      expect(JSON.stringify(step.spec)).toBe(before);
      expect((step.toTransformStep() as Record<string, { alias: string }>)[key].alias).not.toBe(
        'changed',
      );
    },
  );
});
