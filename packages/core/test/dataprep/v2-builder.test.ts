// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DataPrepStepError, QsType } from '../../src';
import { StepRefusal } from '../../src/dataprep/refusal';
import { DataPrepVersion } from '../../src/dataprep/contract';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { JoinType } from '../../src/dataprep/v2/join';
import { BinaryOp, BinaryOperator, Field, Lit, Raw } from '../../src/expr';
import {
  ColumnDataType,
  ColumnTagName,
  GeoSpatialDataRole,
  TransformOperation,
} from '../../src/generated';

describe('DataPrepV2Builder project/rename/cast', () => {
  it('records operations in call order as generated TransformOperation structs', () => {
    const prep = DataPrepV2.builder()
      .rename('units', 'Units')
      .cast('Units', QsType.DECIMAL)
      .project(['Units'])
      .toDataPrep();
    expect(prep.version).toBe(DataPrepVersion.V2);
    expect(prep.steps).toEqual([
      { renameColumnOperation: { columnName: 'units', newColumnName: 'Units' } },
      { castColumnTypeOperation: { columnName: 'Units', newColumnType: ColumnDataType.DECIMAL } },
      { projectOperation: { projectedColumns: ['Units'] } },
    ]);
  });
  it('carries a cast format', () => {
    const prep = DataPrepV2.builder().cast('d', QsType.DATETIME, 'yyyy-MM-dd').toDataPrep();
    expect(prep.steps[0]).toEqual({
      castColumnTypeOperation: {
        columnName: 'd',
        newColumnType: ColumnDataType.DATETIME,
        format: 'yyyy-MM-dd',
      },
    });
  });
  it('refuses a cast target the API does not list', () => {
    expect(() => DataPrepV2.builder().cast('b', QsType.BOOLEAN)).toThrow(
      /CFQ-DATAPREP-005.*BOOLEAN/,
    );
    expect(() => DataPrepV2.builder().cast('b', QsType.JSON)).toThrow(/CFQ-DATAPREP-005/);
  });
  it('refuses a format over 32 characters', () => {
    expect(() => DataPrepV2.builder().cast('d', QsType.DATETIME, 'y'.repeat(33))).toThrow(
      /CFQ-DATAPREP-005.*Format/,
    );
  });
  it('refuses column names outside 1-128 characters', () => {
    expect(() => DataPrepV2.builder().rename('', 'x')).toThrow(/CFQ-DATAPREP-005/);
    expect(() => DataPrepV2.builder().rename('a', 'x'.repeat(129))).toThrow(/CFQ-DATAPREP-005/);
    expect(() => DataPrepV2.builder().cast('x'.repeat(129), QsType.STRING)).toThrow(
      /CFQ-DATAPREP-005/,
    );
  });
  it('refuses a projection over 2048 columns and a duplicate projected name', () => {
    expect(() =>
      DataPrepV2.builder().project(Array.from({ length: 2049 }, (_, i) => `c${i}`)),
    ).toThrow(/CFQ-DATAPREP-005/);
    expect(() => DataPrepV2.builder().project(['a', 'a'])).toThrow(/CFQ-DATAPREP-005.*'a'/);
  });
  it('refuses more than 2048 operations', () => {
    const b = DataPrepV2.builder();
    for (let i = 0; i < 2048; i++) {
      b.rename(`c${i}`, `d${i}`);
    }
    expect(() => b.rename('x', 'y')).toThrow(/CFQ-DATAPREP-005.*2048/);
  });
  it('toDataPrep returns an immutable copy', () => {
    const b = DataPrepV2.builder().rename('a', 'b');
    const prep = b.toDataPrep();
    b.rename('c', 'd');
    expect(prep.steps).toHaveLength(1);
  });
});

describe('DataPrepV2Builder createColumns/filter', () => {
  it('renders expressions and derives stable ids from names', () => {
    const prep = DataPrepV2.builder()
      .createColumns([
        {
          name: 'Double Units',
          expr: new BinaryOp(BinaryOperator.MUL, new Field('Units'), Lit.numValue(2)),
        },
        { name: 'Flag', id: 'flag-v1', expr: new Raw('ifelse({Units} > 0, 1, 0)') },
      ])
      .toDataPrep();
    expect(prep.steps[0]).toEqual({
      createColumnsOperation: {
        columns: [
          {
            columnName: 'Double Units',
            columnId: 'Double-Units-f8733b1d',
            expression: '({Units} * 2)',
          },
          { columnName: 'Flag', columnId: 'flag-v1', expression: 'ifelse({Units} > 0, 1, 0)' },
        ],
      },
    });
  });
  it('a derived id is the name when it has the id shape, else the sanitized stem plus a hash of the name, so names that sanitize alike stay apart', () => {
    const ids = (names: string[]) =>
      DataPrepV2.builder()
        .createColumns(names.map((name) => ({ name, expr: Lit.numValue(1) })))
        .toDataPrep()
        .steps[0].createColumnsOperation!.columns.map((c) => c.columnId);
    expect(ids(['Unit-Count', 'units2'])).toEqual(['Unit-Count', 'units2']);
    // sanitizeId alone maps both to 'Gross--'; the hash is over the original name.
    expect(ids(['Gross €', 'Gross $'])).toEqual(['Gross-e9be2a98', 'Gross-de1ca881']);
    // Two CJK names of one length sanitize to '--'; the stem is empty, so the hash is the id.
    expect(ids(['売上', '利益'])).toEqual(['443fb948', 'a6782b9c']);
    // The same name always derives the same id.
    expect(ids(['Gross €'])).toEqual(ids(['Gross €']));
  });
  it('a collision between a derived id and another column names both columns and says to pass id', () => {
    expect(() =>
      DataPrepV2.builder().createColumns([
        { name: 'Gross €', expr: Lit.numValue(1) },
        { name: 'Gross EUR', id: 'Gross-e9be2a98', expr: Lit.numValue(2) },
      ]),
    ).toThrow(
      /CFQ-DATAPREP-005.*calculated columns 'Gross €' and 'Gross EUR' share the ColumnId 'Gross-e9be2a98' derived from a name; pass id explicitly/,
    );
  });
  it('refuses an empty list, exactly 256 columns pass, 257 are refused, and a blank expression is refused', () => {
    expect(() => DataPrepV2.builder().createColumns([])).toThrow(
      /CFQ-DATAPREP-005.*Columns must hold 1-256 calculated columns/,
    );
    const column = (i: number) => ({ name: `c${i}`, expr: Lit.numValue(i) });
    const full = Array.from({ length: 256 }, (_, i) => column(i));
    expect(
      DataPrepV2.builder().createColumns(full).toDataPrep().steps[0].createColumnsOperation!
        .columns,
    ).toHaveLength(256);
    expect(() => DataPrepV2.builder().createColumns([...full, column(256)])).toThrow(
      /CFQ-DATAPREP-005.*Columns must hold 1-256 calculated columns/,
    );
    expect(() => DataPrepV2.builder().createColumns([{ name: 'a', expr: new Raw('') }])).toThrow(
      /CFQ-DATAPREP-005.*Expression of 'a' must be 1-250000 characters/,
    );
  });
  it('refuses more than 256 columns, a repeated name and a repeated id in one operation', () => {
    const many = Array.from({ length: 257 }, (_, i) => ({ name: `c${i}`, expr: Lit.numValue(i) }));
    expect(() => DataPrepV2.builder().createColumns(many)).toThrow(/CFQ-DATAPREP-005.*256/);
    expect(() =>
      DataPrepV2.builder().createColumns([
        { name: 'a', expr: Lit.numValue(1) },
        { name: 'a', expr: Lit.numValue(2) },
      ]),
    ).toThrow(/CFQ-DATAPREP-005.*'a'/);
    expect(() =>
      DataPrepV2.builder().createColumns([
        { name: 'a', id: 'same', expr: Lit.numValue(1) },
        { name: 'b', id: 'same', expr: Lit.numValue(2) },
      ]),
    ).toThrow(/CFQ-DATAPREP-005.*'same'/);
  });
  it('refuses an id outside the id shape and an expression over 250000 characters', () => {
    expect(() =>
      DataPrepV2.builder().createColumns([{ name: 'a', id: 'has space', expr: Lit.numValue(1) }]),
    ).toThrow(/CFQ-DATAPREP-004/);
    expect(() =>
      DataPrepV2.builder().createColumns([{ name: 'a', expr: new Raw('x'.repeat(250001)) }]),
    ).toThrow(/CFQ-DATAPREP-005.*250000/);
  });
  it('filter renders a ConditionExpression and bounds it to 4096 characters', () => {
    const prep = DataPrepV2.builder()
      .filter(new BinaryOp(BinaryOperator.GT, new Field('Units'), Lit.numValue(0)))
      .toDataPrep();
    expect(prep.steps[0]).toEqual({ filterOperation: { conditionExpression: '{Units} > 0' } });
    expect(() => DataPrepV2.builder().filter(new Raw('x'.repeat(4097)))).toThrow(
      /CFQ-DATAPREP-005.*4096/,
    );
    expect(() => DataPrepV2.builder().filter(new Raw(''))).toThrow(/CFQ-DATAPREP-005.*4096/);
  });
});

describe('DataPrepV2Builder tag/untag/overrideParameter', () => {
  it('emits a TagColumnOperation with description and geographic role tags', () => {
    const prep = DataPrepV2.builder()
      .tag('city', [
        { columnDescription: { text: 'Ship-to city' } },
        { columnGeographicRole: GeoSpatialDataRole.CITY },
      ])
      .toDataPrep();
    expect(prep.steps[0]).toEqual({
      tagColumnOperation: {
        columnName: 'city',
        tags: [
          { columnDescription: { text: 'Ship-to city' } },
          { columnGeographicRole: GeoSpatialDataRole.CITY },
        ],
      },
    });
  });
  it('refuses an empty tag list, more than 16 tags, a tag with both members, and an unknown role', () => {
    expect(() => DataPrepV2.builder().tag('c', [])).toThrow(/CFQ-DATAPREP-005.*1-16/);
    expect(() =>
      DataPrepV2.builder().tag(
        'c',
        Array.from({ length: 17 }, () => ({ columnGeographicRole: GeoSpatialDataRole.CITY })),
      ),
    ).toThrow(/CFQ-DATAPREP-005.*1-16/);
    expect(() =>
      DataPrepV2.builder().tag('c', [
        { columnDescription: { text: 'x' }, columnGeographicRole: GeoSpatialDataRole.CITY },
      ]),
    ).toThrow(/CFQ-DATAPREP-005.*exactly one/);
    expect(() => DataPrepV2.builder().tag('c', [{}])).toThrow(/CFQ-DATAPREP-005.*exactly one/);
    expect(() =>
      DataPrepV2.builder().tag('c', [{ columnGeographicRole: 'PLANET' as never }]),
    ).toThrow(/CFQ-DATAPREP-005.*PLANET/);
  });
  it('accepts every generated geographic role, the census and political ones included', () => {
    const roles = [
      GeoSpatialDataRole.CENSUS_TRACT,
      GeoSpatialDataRole.CENSUS_BLOCK_GROUP,
      GeoSpatialDataRole.CENSUS_BLOCK,
      GeoSpatialDataRole.POLITICAL1,
    ];
    const prep = DataPrepV2.builder()
      .tag(
        'c',
        roles.map((columnGeographicRole) => ({ columnGeographicRole })),
      )
      .toDataPrep();
    expect(prep.steps[0].tagColumnOperation!.tags.map((t) => t.columnGeographicRole)).toEqual(
      roles,
    );
  });
  it('bounds a description text to 500 characters', () => {
    expect(() =>
      DataPrepV2.builder().tag('c', [{ columnDescription: { text: 'd'.repeat(500) } }]),
    ).not.toThrow();
    expect(() =>
      DataPrepV2.builder().tag('c', [{ columnDescription: { text: 'd'.repeat(501) } }]),
    ).toThrow(/CFQ-DATAPREP-005.*500/);
  });
  it('untag refuses a tag name outside ColumnTagName and a column name outside the shape', () => {
    expect(() => DataPrepV2.builder().untag('city', ['BOGUS' as never])).toThrow(
      /CFQ-DATAPREP-005.*BOGUS/,
    );
    expect(() => DataPrepV2.builder().untag('', [ColumnTagName.COLUMN_DESCRIPTION])).toThrow(
      /CFQ-DATAPREP-005/,
    );
  });
  it('rawOperation records the struct as given and counts toward the 2048 operations', () => {
    const op = { projectOperation: { projectedColumns: ['a'] } };
    const prep = DataPrepV2.builder().rawOperation(op).toDataPrep();
    expect(prep.steps).toEqual([op]);
    expect(prep.steps[0]).not.toBe(op);
    const b = DataPrepV2.builder();
    for (let i = 0; i < 2048; i++) {
      b.rawOperation(op);
    }
    expect(() => b.rawOperation(op)).toThrow(/CFQ-DATAPREP-005.*2048/);
  });
  it('emits an UntagColumnOperation and refuses an empty name list', () => {
    const prep = DataPrepV2.builder()
      .untag('city', [ColumnTagName.COLUMN_GEOGRAPHIC_ROLE])
      .toDataPrep();
    expect(prep.steps[0]).toEqual({
      untagColumnOperation: { columnName: 'city', tagNames: ['COLUMN_GEOGRAPHIC_ROLE'] },
    });
    expect(() => DataPrepV2.builder().untag('city', [])).toThrow(/CFQ-DATAPREP-005/);
  });
  it('emits an OverrideDatasetParameterOperation with string static values', () => {
    expect(DataPrepV2.builder().overrideParameter('Region', ['EU']).toDataPrep().steps[0]).toEqual({
      overrideDatasetParameterOperation: {
        parameterName: 'Region',
        newDefaultValues: { stringStaticValues: ['EU'] },
      },
    });
    expect(
      DataPrepV2.builder().overrideParameter('Region', ['EU', 'NA']).toDataPrep().steps[0],
    ).toEqual({
      overrideDatasetParameterOperation: {
        parameterName: 'Region',
        newDefaultValues: { stringStaticValues: ['EU', 'NA'] },
      },
    });
  });
  it('refuses a parameter name outside ^[a-zA-Z0-9]+$, an empty value list, over 32 values, a value over 512 characters', () => {
    expect(() => DataPrepV2.builder().overrideParameter('my-param', ['x'])).toThrow(
      /CFQ-DATAPREP-005.*my-param/,
    );
    expect(() => DataPrepV2.builder().overrideParameter('P', [])).toThrow(/CFQ-DATAPREP-005.*1-32/);
    expect(() =>
      DataPrepV2.builder().overrideParameter(
        'P',
        Array.from({ length: 33 }, () => 'v'),
      ),
    ).toThrow(/CFQ-DATAPREP-005.*1-32/);
    expect(() => DataPrepV2.builder().overrideParameter('P', ['v'.repeat(513)])).toThrow(
      /CFQ-DATAPREP-005.*512/,
    );
  });
});

describe('a renamed column and the projection that follows', () => {
  const schema = {
    name: 't',
    columns: [
      { name: 'x', qsType: QsType.INTEGER },
      { name: 'a', qsType: QsType.INTEGER },
    ],
  };

  it('a column renamed x to y and then left out of the projection is gone, and a projection of the old name is refused', () => {
    const kept = new DataPrepSimulator().run(
      schema,
      DataPrepV2.builder().rename('x', 'y').project(['a']).toDataPrep(),
    );
    expect(kept.findings).toEqual([]);
    expect(kept.schema.map((c) => c.name)).toEqual(['a']);
    const stale = new DataPrepSimulator().run(
      schema,
      DataPrepV2.builder().rename('x', 'y').project(['x']).toDataPrep(),
    );
    expect(stale.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });

  it('the names a join right side keeps after its own rename and projection are the projected names only', () => {
    const lookupSide = {
      physicalTableId: 'lookup',
      table: {
        name: 'lookup',
        columns: [
          { name: 'k', qsType: QsType.STRING },
          { name: 'x', qsType: QsType.INTEGER },
        ],
      },
      prep: DataPrepV2.builder().rename('x', 'y').project(['k']).toDataPrep(),
    };
    const out = new DataPrepSimulator().run(
      { name: 't', columns: [{ name: 'k', qsType: QsType.STRING }] },
      DataPrepV2.builder()
        .join(lookupSide, JoinType.LEFT, [{ left: 'k', right: 'k' }])
        .toDataPrep(),
    );
    expect(out.findings).toEqual([]);
    expect(out.schema.map((c) => c.name)).toEqual(['k', 'k__join_0']);
  });
});

describe('DataPrepV2Builder refusals reach user code as DataPrepStepError', () => {
  const lookupSide = {
    physicalTableId: 'lookup',
    table: { name: 'lookup', columns: [{ name: 'k', qsType: QsType.STRING }] },
  };
  const catchOf = (fn: () => unknown): unknown => {
    try {
      fn();
    } catch (e) {
      return e;
    }
    throw new Error('expected the call to throw');
  };

  it('a builder refusal reaches user code as DataPrepStepError', () => {
    const e = catchOf(() => DataPrepV2.builder().project(['a', 'a']));
    // Imported from the package root: the class a jsii consumer catches.
    expect(e).toBeInstanceOf(DataPrepStepError);
    expect(e).not.toBeInstanceOf(StepRefusal);
    expect(e).toMatchObject({
      name: 'DataPrepStepError',
      stepIndex: 0,
      kind: 'project',
      stepId: 'project-0',
      ruleId: 'CFQ-DATAPREP-005',
      causeMessage: "projected column 'a' is listed twice",
    });
    expect((e as Error).message).toBe(
      "step 0 (project): CFQ-DATAPREP-005 at dataprep/project-0: projected column 'a' is listed twice",
    );
  });

  it('the step index is the position the refused step would have had', () => {
    const b = DataPrepV2.builder().rename('x', 'y').cast('y', QsType.STRING);
    expect(catchOf(() => b.tag('c', []))).toMatchObject({
      stepIndex: 2,
      kind: 'tag',
      stepId: 'tag-2',
    });
    // A refusal records nothing: the next step still takes index 2.
    expect(b.toDataPrep().steps).toHaveLength(2);
    const joined = DataPrepV2.builder();
    expect(catchOf(() => joined.join(lookupSide, JoinType.LEFT, []))).toMatchObject({
      stepIndex: 0,
      kind: 'join',
      stepId: 'join-0',
    });
  });

  type Builder = ReturnType<typeof DataPrepV2.builder>;
  const wrapped: [string, (b: Builder) => unknown, string][] = [
    ['project', (b) => b.project(['a', 'a']), 'project'],
    ['rename', (b) => b.rename('', 'x'), 'rename'],
    ['cast', (b) => b.cast('b', QsType.BOOLEAN), 'cast'],
    ['createColumns', (b) => b.createColumns([]), 'create-columns'],
    ['filter', (b) => b.filter(new Raw('')), 'filter'],
    ['tag', (b) => b.tag('c', []), 'tag'],
    ['untag', (b) => b.untag('c', []), 'untag'],
    ['overrideParameter', (b) => b.overrideParameter('my-param', ['x']), 'override-parameter'],
    [
      'rawOperation',
      () => {
        const full = DataPrepV2.builder();
        for (let i = 0; i < 2048; i++) {
          full.rawOperation({} as TransformOperation);
        }
        return full.rawOperation({} as TransformOperation);
      },
      'raw-operation',
    ],
    ['join', (b) => b.join(lookupSide, JoinType.LEFT, []), 'join'],
  ];
  it.each(wrapped)('every public step method wraps its refusal: %s', (_name, call, kind) => {
    const e = catchOf(() => call(DataPrepV2.builder()));
    expect(e).toBeInstanceOf(DataPrepStepError);
    expect(e).not.toBeInstanceOf(StepRefusal);
    expect(e).toMatchObject({ kind, ruleId: 'CFQ-DATAPREP-005' });
  });

  it('a non-refusal error from a step method is not wrapped', () => {
    const hostile = {
      render: () => {
        throw new TypeError('boom');
      },
    } as never;
    expect(() => DataPrepV2.builder().filter(hostile)).toThrow(TypeError);
  });
});

describe('the factories keep the replay position after the builder wrap', () => {
  it('fromSteps names the replay step, not the builder step: a bad tag as the second transform is stepIndex 1, step tag-1', () => {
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
  });
  it('fromJson still names the replay step index after the wrap', () => {
    const map = {
      t: {
        Alias: 't',
        Source: { PhysicalTableId: 't' },
        DataTransforms: [
          { FilterOperation: { ConditionExpression: '{units} > 0' } },
          { TagColumnOperation: { ColumnName: 'city', Tags: [] } },
        ],
      },
    };
    expect(() => DataPrepV2.fromJson(map)).toThrow(
      expect.objectContaining({ stepIndex: 1, kind: 'tagColumnOperation', stepId: 'tag-1' }),
    );
  });
});
