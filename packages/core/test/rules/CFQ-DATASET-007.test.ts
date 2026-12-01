// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_DATASET_007 } from '../../src/rules/dataset/CFQ-DATASET-007';
import {
  create,
  doublingDataset,
  filter,
  join,
  logical,
  physical,
  rename,
} from './dataset-fixtures';
import { ResourceType, ctx } from './fixtures';

const columns: Array<[string, string]> = [
  ['region', 'STRING'],
  ['amount', 'DECIMAL'],
];
const check = (d: { [key: string]: unknown }) =>
  CFQ_DATASET_007.check(ctx(d, { resourceType: ResourceType.DATA_SET }));
const ds = (transforms: unknown[], tableId = 'l1', source = 'p1') => ({
  Name: 'Orders',
  PhysicalTableMap: physical('p1', columns),
  LogicalTableMap: logical(tableId, { PhysicalTableId: source }, transforms),
});
const run = (transforms: unknown[]) => check(ds(transforms));

describe('CFQ-DATASET-007 transform-chain references', () => {
  test('must-flag: a created column reading a column renamed before it by its old name', () => {
    const f = run([rename('region', 'Region'), create([['Upper', 'toUpper({region})']])]);
    expect(f).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l1/DataTransforms/1/CreateColumnsOperation/Columns/0/Expression',
        message:
          "created column 'Upper' reads {region}, which logical table 'l1' does not carry at this point (available: Region, amount)",
      }),
    ]);
  });
  test('must-flag: a filter reading a column created after it', () => {
    const f = run([filter('{Doubled} > 10'), create([['Doubled', '{amount} * 2']])]);
    expect(f[0]).toMatchObject({
      path: '/LogicalTableMap/l1/DataTransforms/0/FilterOperation/ConditionExpression',
      message:
        "filter reads {Doubled}, which logical table 'l1' does not carry at this point (available: region, amount)",
    });
  });
  test('must-not-flag: a created column reading an earlier created column and a renamed column by its new name', () => {
    expect(
      run([
        rename('region', 'Region'),
        create([['Doubled', '{amount} * 2']]),
        create([['Label', "concat({Region}, ' ', toString({Doubled}))"]]),
      ]),
    ).toEqual([]);
  });
  test('must-not-flag: braces inside a literal and ${parameters} are not columns', () => {
    expect(run([create([['Label', "concat({region}, '{x}', ${P})"]])])).toEqual([]);
  });
  test('must-not-flag: a table whose source key is missing is left to CFQ-DATASET-006', () => {
    expect(check(ds([filter('{x} > 1')], 'l1', 'p-nope'))).toEqual([]);
  });
  test('a column read twice is reported once', () => {
    const f = run([create([['Both', 'concat({nope}, {nope})']])]);
    expect(f.map((x) => x.message)).toEqual([
      "created column 'Both' reads {nope}, which logical table 'l1' does not carry at this point (available: region, amount)",
    ]);
  });
  test('a reference over 200 characters is cut to 200 with an ellipsis', () => {
    const f = run([create([['Upper', `toUpper({${'z'.repeat(300)}})`]])]);
    expect(f.map((x) => x.message)).toEqual([
      `created column 'Upper' reads {${'z'.repeat(197)}...}, which logical table 'l1' does not carry at this point (available: region, amount)`,
    ]);
  });
  test('must-not-flag: a table that reads another dataset has unknown columns, so no reference is judged against them', () => {
    const d = {
      Name: 'Orders',
      PhysicalTableMap: physical('p1', columns),
      LogicalTableMap: {
        ...logical('ext', { DataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/ext' }, [
          filter('{x} > 1'),
          create([['y', '{x} * 2']]),
        ]),
        ...logical('l-main', { PhysicalTableId: 'p1' }),
        ...logical('l-joined', join('l-main', 'ext', '{region} = {region}'), [filter('{z} > 1')]),
      },
    };
    expect(check(d)).toEqual([]);
  });
  test('must-not-flag: a table with no recognised Source is not judged against an empty column set', () => {
    const d = {
      Name: 'Orders',
      PhysicalTableMap: physical('p1', columns),
      LogicalTableMap: { l1: { Alias: 'l1', DataTransforms: [filter('{x} > 1')] } },
    };
    expect(check(d)).toEqual([]);
  });
  test('a null entry in InputColumns, in DataTransforms or as a logical table does not throw', () => {
    const d = {
      Name: 'Orders',
      PhysicalTableMap: {
        p1: {
          RelationalTable: {
            InputColumns: [null, { Id: 'region', Name: 'region', Type: 'STRING' }],
          },
        },
      },
      LogicalTableMap: {
        ...logical('l1', { PhysicalTableId: 'p1' }, [null, filter('{nope} > 1')]),
        l2: null,
      },
    };
    expect(check(d).map((f) => f.message)).toEqual([
      "filter reads {nope}, which logical table 'l1' does not carry at this point (available: region)",
    ]);
  });
  test('a doubling join validates in time linear in the tables, and its output lists each column once', () => {
    const d = doublingDataset(22);
    Object.assign(
      d.LogicalTableMap,
      logical('top', join('l22', 'l22', '{id} = {id}'), [filter('{nope} > 1')]),
    );
    const started = Date.now();
    expect(check(d).map((f) => f.message)).toEqual([
      "filter reads {nope}, which logical table 'top' does not carry at this point (available: id)",
    ]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
  test('a filter in a logical table keyed Credentials is redacted', () => {
    const f = check(ds([filter('{nope} > 1')], 'Credentials'));
    expect(f.map((x) => x.message)).toEqual([
      "filter reads {<redacted>}, which logical table '<redacted>' does not carry at this point (available: <redacted>, <redacted>)",
    ]);
  });
});

describe('CFQ-DATASET-007 the columns of one CreateColumnsOperation, as the LogicalTableMap form answered them (MEAS-3)', () => {
  test('must-not-flag: a created column reading a column created later in the same operation', () => {
    expect(
      run([
        create([
          ['Quad', '{Doubled} * 2'],
          ['Doubled', '{amount} * 2'],
        ]),
      ]),
    ).toEqual([]);
  });
  test('must-not-flag: a created column reading one created earlier in the same operation', () => {
    expect(
      run([
        create([
          ['Doubled', '{amount} * 2'],
          ['Quad', '{Doubled} * 2'],
        ]),
      ]),
    ).toEqual([]);
  });
  test('must-flag: a created column reading a name no column of the operation introduces', () => {
    expect(run([create([['Quad', '{Nope} * 2']])])).toHaveLength(1);
  });
  test('must-flag: two columns that read each other (NOT MEASURED, refused because neither can be typed)', () => {
    const f = run([
      create([
        ['A', '{B} + 1'],
        ['B', '{A} + 1'],
      ]),
    ]);
    expect(f).toHaveLength(2);
  });
  test('must-flag: a filter still reads columns before the operation only', () => {
    expect(run([filter('{Doubled} > 1'), create([['Doubled', '{amount} * 2']])])).toHaveLength(1);
  });
  test('must-not-flag: a projection that lists the name a later rename introduces (MEAS-1) keeps the column for a read after the rename', () => {
    expect(
      run([
        { ProjectOperation: { ProjectedColumns: ['region', 'Value'] } },
        rename('amount', 'Value'),
        create([['Doubled', '{Value} * 2']]),
      ]),
    ).toEqual([]);
  });
});

describe('CFQ-DATASET-007 writes a name the way the expression grammar does, and reads no column inside a comment', () => {
  const transformedOn = (tableColumns: Array<[string, string]>, transforms: unknown[]) =>
    CFQ_DATASET_007.check(
      ctx(
        {
          Name: 'Orders',
          PhysicalTableMap: physical('p1', tableColumns),
          LogicalTableMap: logical('l1', { PhysicalTableId: 'p1' }, transforms),
        },
        { resourceType: ResourceType.DATA_SET },
      ),
    ).map((x) => x.message);
  const transformed = (transforms: unknown[]) => transformedOn([['amount', 'DECIMAL']], transforms);
  const notCarried = (lead: string, written: string, available = 'amount') =>
    `${lead} reads ${written}, which logical table 'l1' does not carry at this point (available: ${available})`;
  const decoded: Array<[string, string]> = [
    ['amount', 'DECIMAL'],
    ['a}b', 'STRING'],
    ['Dept\\', 'INTEGER'],
  ];
  test('must-flag: a name holding a closing brace, and a name ending in a backslash, are written with their escapes', () => {
    // This library writes the field a}b as {a\}b} and the field Dept\ as {Dept\\}.
    expect(transformed([create([['c', '{a\\}b} + 1']])])).toEqual([
      notCarried("created column 'c'", '{a\\}b}'),
    ]);
    expect(transformed([filter('{Dept\\\\} > 0')])).toEqual([notCarried('filter', '{Dept\\\\}')]);
  });
  test('must-flag: a backslash before any other character is written as it is', () => {
    expect(transformed([filter('{a\\b} > 0')])).toEqual([notCarried('filter', '{a\\b}')]);
  });
  test('must-not-flag: the columns a}b and Dept\\ are found by the decoded names of {a\\}b} and {Dept\\\\}', () => {
    // A reader that kept the text between the braces as written would look for a\}b and Dept\\, which the table does not carry.
    expect(
      transformedOn(decoded, [
        create([['c', 'concat({a\\}b}, toString({Dept\\\\}))']]),
        filter('{Dept\\\\} > 0'),
      ]),
    ).toEqual([]);
  });
  test('must-flag: beside a name the table carries, a decoded name it lacks is the one finding, written escaped', () => {
    expect(transformedOn(decoded, [filter('{a\\}b} <> {a\\}c}')])).toEqual([
      notCarried('filter', '{a\\}c}', 'amount, a}b, Dept\\'),
    ]);
  });
  test('must-not-flag: two created columns whose cycle would close only through a read inside a block comment, whether it closes or not', () => {
    // This library ends a block comment only at */, so the text after a /* is comment text whether the
    // comment closes or not: the second column reads amount alone, and the two columns do not read each other.
    expect(
      transformed([
        create([
          ['total', '{x} + 1'],
          ['x', '{amount} /* was {total}'],
        ]),
      ]),
    ).toEqual([]);
    expect(
      transformed([
        create([
          ['total', '{x} + 1'],
          ['x', '{amount} /* was {total} */'],
        ]),
      ]),
    ).toEqual([]);
  });

  // A column of one operation reads another column of it, earlier or later, as MEAS-3 records; two columns that read each
  // other cannot be typed, and the service's answer to such an operation is not confirmed.
  const cycle = (lead: string, written: string) =>
    `${lead} reads ${written}, which reads itself through the columns of this operation; a column cannot depend on its own value (docs reading (MEAS-3))`;
  test('must-flag: two created columns that read each other, each read reported as a cycle naming both columns', () => {
    expect(
      transformed([
        create([
          ['total', '{x} + 1'],
          ['x', '{amount} + {total}'],
        ]),
      ]),
    ).toEqual([cycle("created column 'total'", '{x}'), cycle("created column 'x'", '{total}')]);
  });
  test('must-flag: a column that reads itself, and a column outside a cycle that reads a column on it, each read reported as a cycle', () => {
    expect(transformed([create([['self', '{self} + 1']])])).toEqual([
      cycle("created column 'self'", '{self}'),
    ]);
    expect(
      transformed([
        create([
          ['a', '{b} + 1'],
          ['b', '{a} + 1'],
          ['c', '{a} * 2'],
        ]),
      ]),
    ).toEqual([
      cycle("created column 'a'", '{b}'),
      cycle("created column 'b'", '{a}'),
      cycle("created column 'c'", '{a}'),
    ]);
  });
  test('must-flag: beside a read of a column on a cycle, a read of a column the table does not carry keeps its own message', () => {
    expect(
      transformed([
        create([
          ['total', '{x} + {nope}'],
          ['x', '{total}'],
        ]),
      ]),
    ).toEqual([
      cycle("created column 'total'", '{x}'),
      notCarried("created column 'total'", '{nope}'),
      cycle("created column 'x'", '{total}'),
    ]);
  });
});
