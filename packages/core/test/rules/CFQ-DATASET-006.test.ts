// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_DATASET_006 } from '../../src/rules/dataset/CFQ-DATASET-006';
import * as logicalTables from '../../src/rules/dataset/logical-tables';
import {
  DatasetBody,
  doublingDataset,
  joinedDataset,
  join,
  logical,
  physical,
} from './dataset-fixtures';
import { ResourceType, ctx } from './fixtures';

const EXTERNAL_ARN = 'arn:aws:quicksight:us-east-1:123456789012:dataset/ext';
const run = (d: { [key: string]: unknown }) =>
  CFQ_DATASET_006.check(ctx(d, { resourceType: ResourceType.DATA_SET }));
const text = (d: { [key: string]: unknown }) => JSON.stringify(run(d));

describe('CFQ-DATASET-006 join instructions', () => {
  test('must-flag: a RightOperand naming no logical table', () => {
    expect(run(joinedDataset({ rightOperand: 'l-missing' }))).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l-joined/Source/JoinInstruction/RightOperand',
        message:
          "join operand 'l-missing' is not a LogicalTableMap key (keys: l-joined, l-orders, l-ships)",
      }),
    ]);
  });
  test('must-flag: an ON clause column neither operand outputs', () => {
    const f = run(joinedDataset({ on: '{order_id} = {ship_id}' }));
    expect(f[0]).toMatchObject({
      path: '/LogicalTableMap/l-joined/Source/JoinInstruction/OnClause',
      message:
        "ON clause reads {order_id}, which neither operand outputs (left 'l-orders': Region, amount, ship_id; right 'l-ships': ship_id, units)",
    });
  });
  test('must-flag: a rename before the join hides the raw name', () => {
    expect(run(joinedDataset({ on: '{region} = {ship_id}' }))[0].message).toContain('{region}');
  });
  test('must-flag: join key types differ', () => {
    const f = run(joinedDataset({ shipIdType: 'STRING' }));
    expect(f).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l-joined/Source/JoinInstruction/OnClause',
        message: 'join key types differ: left {ship_id} is INTEGER, right {ship_id} is STRING',
      }),
    ]);
  });
  test('must-flag: a Source.PhysicalTableId naming no physical table', () => {
    const d = joinedDataset();
    d.LogicalTableMap['l-ships'].Source = { PhysicalTableId: 'p-nope' };
    expect(run(d).some((x) => x.path === '/LogicalTableMap/l-ships/Source/PhysicalTableId')).toBe(
      true,
    );
  });
  test('must-not-flag: operands exist, keys resolve, types agree', () => {
    expect(run(joinedDataset())).toEqual([]);
  });
  test('must-not-flag: an operand that reads another dataset has unknown columns, so the ON clause is not judged and nothing is reported', () => {
    const d = joinedDataset({ on: '{order_id} = {ship_id}' });
    d.LogicalTableMap['l-ships'].Source = { DataSetArn: EXTERNAL_ARN };
    expect(run(d)).toEqual([]);
  });
  test('an operand that reads another dataset does not hide a misspelled key elsewhere in the definition', () => {
    const d = joinedDataset();
    d.LogicalTableMap['l-ships'].Source = { DataSetArn: EXTERNAL_ARN };
    Object.assign(
      d.LogicalTableMap,
      logical('l-bad', join('l-orders', 'l-nope', '{ship_id} = {ship_id}')),
    );
    expect(run(d)).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l-bad/Source/JoinInstruction/RightOperand',
        message:
          "join operand 'l-nope' is not a LogicalTableMap key (keys: l-bad, l-joined, l-orders, l-ships)",
      }),
    ]);
  });
  test('an operand chain that mixes a known table and another dataset is unknown as a whole', () => {
    const d = joinedDataset();
    d.LogicalTableMap['l-ships'].Source = { DataSetArn: EXTERNAL_ARN };
    Object.assign(
      d.LogicalTableMap,
      logical('l-top', join('l-joined', 'l-orders', '{nothing_here} = {ship_id}')),
    );
    expect(run(d)).toEqual([]);
  });
  test('must-flag: a missing physical table behind an operand is reported at the source and at the join', () => {
    const d = joinedDataset();
    d.LogicalTableMap['l-ships'].Source = { PhysicalTableId: 'p-nope' };
    expect(run(d)).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l-ships/Source/PhysicalTableId',
        message: "'p-nope' is not a PhysicalTableMap key (keys: p-orders, p-ships)",
      }),
      expect.objectContaining({
        path: '/LogicalTableMap/l-joined/Source/JoinInstruction',
        message: "'p-nope' is not a PhysicalTableMap key",
      }),
    ]);
  });
  test('a logical table reached by two routes is not a cycle; a real cycle is reported once per join', () => {
    const diamond = joinedDataset();
    Object.assign(
      diamond.LogicalTableMap,
      logical('l-self', join('l-orders', 'l-orders', '{ship_id} = {ship_id}')),
      logical('l-top', join('l-self', 'l-ships', '{ship_id} = {ship_id}')),
    );
    expect(run(diamond)).toEqual([]);
    const cycle: DatasetBody = {
      Name: 'Cycle',
      ImportMode: 'SPICE',
      PhysicalTableMap: {},
      LogicalTableMap: {
        ...logical('l-a', join('l-b', 'l-b', '{x} = {x}')),
        ...logical('l-b', join('l-a', 'l-a', '{x} = {x}')),
      },
    };
    expect(run(cycle).map((f) => [f.path, f.message])).toEqual([
      [
        '/LogicalTableMap/l-a/Source/JoinInstruction',
        "logical table 'l-b' is part of a join cycle",
      ],
      [
        '/LogicalTableMap/l-b/Source/JoinInstruction',
        "logical table 'l-a' is part of a join cycle",
      ],
    ]);
  });
  test('an ON reference over 200 characters is cut to 200 with an ellipsis', () => {
    const f = run(joinedDataset({ on: `{${'y'.repeat(300)}} = {ship_id}` }));
    expect(f).toHaveLength(1);
    expect(f[0].message).toBe(
      `ON clause reads {${'y'.repeat(197)}...}, which neither operand outputs (left 'l-orders': Region, amount, ship_id; right 'l-ships': ship_id, units)`,
    );
  });
  test('a join in a logical table keyed Credentials is redacted', () => {
    const d = joinedDataset({ on: '{order_id} = {ship_id}' });
    d.LogicalTableMap['Credentials'] = d.LogicalTableMap['l-joined'];
    delete d.LogicalTableMap['l-joined'];
    const f = run(d);
    expect(f).toHaveLength(1);
    expect(f[0].path).toBe('/LogicalTableMap/Credentials/Source/JoinInstruction/OnClause');
    expect(f[0].message).toBe(
      "ON clause reads {<redacted>}, which neither operand outputs (left '<redacted>': <redacted>, <redacted>, <redacted>; right '<redacted>': <redacted>, <redacted>)",
    );
  });
});

/** Moves the joined table to the key `Credentials`, so every finding at the join is quoted under that key. */
function credentialsJoin(d: DatasetBody): DatasetBody {
  d.LogicalTableMap['Credentials'] = d.LogicalTableMap['l-joined'];
  delete d.LogicalTableMap['l-joined'];
  return d;
}

describe('CFQ-DATASET-006 walk cost and cycles', () => {
  test('a doubling join (each table joins the previous one to itself) validates in time linear in the tables', () => {
    const started = Date.now();
    expect(run(doublingDataset(22))).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
  test('the table walk visits each table once however many routes reach it', () => {
    const d = doublingDataset(30);
    const walk = new logicalTables.LogicalWalk(d);
    expect(walk.output('l30').problems).toEqual([]);
    expect(walk.output('l30').columns.map((c) => c.name)).toEqual(['id']);
    expect(walk.visits).toBeLessThanOrEqual(2 * Object.keys(d.LogicalTableMap).length);
  });
  test('a self-join cycle reads one cycle finding and terminates', () => {
    const d: DatasetBody = {
      Name: 'Self',
      ImportMode: 'SPICE',
      PhysicalTableMap: {},
      LogicalTableMap: logical('l1', join('l1', 'l1', '{x} = {x}')),
    };
    expect(run(d).map((f) => [f.path, f.message])).toEqual([
      ['/LogicalTableMap/l1/Source/JoinInstruction', "logical table 'l1' is part of a join cycle"],
    ]);
  });
  test('a doubling chain whose bottom table joins the top one terminates, and every finding names a cycle', () => {
    const d = doublingDataset(10);
    Object.assign(d.LogicalTableMap, logical('l0', join('l10', 'l10', '{id} = {id}')));
    const f = run(d);
    expect(f.length).toBeGreaterThan(0);
    expect(f.length).toBeLessThanOrEqual(12);
    for (const x of f) expect(x.message).toMatch(/is part of a join cycle$/);
  });
});

describe('CFQ-DATASET-006 join-level findings are quoted at the join', () => {
  test('a missing PhysicalTableId behind an operand of a table keyed Credentials prints <redacted>, never the id', () => {
    const d = credentialsJoin(joinedDataset());
    d.LogicalTableMap['l-ships'].Source = { PhysicalTableId: 'p-secret-id' };
    const atJoin = run(d).filter(
      (f) => f.path === '/LogicalTableMap/Credentials/Source/JoinInstruction',
    );
    expect(atJoin.map((f) => f.message)).toEqual(["'<redacted>' is not a PhysicalTableMap key"]);
  });
  test('a join of a table keyed Credentials to another dataset prints neither the arn nor a finding', () => {
    const d = credentialsJoin(joinedDataset());
    d.LogicalTableMap['l-ships'].Source = { DataSetArn: EXTERNAL_ARN };
    expect(run(d)).toEqual([]);
    expect(text(d)).not.toContain('dataset/ext');
  });
  test('a cycle behind a join of a table keyed Credentials prints <redacted>', () => {
    const d: DatasetBody = {
      Name: 'Cycle',
      ImportMode: 'SPICE',
      PhysicalTableMap: {},
      LogicalTableMap: {
        ...logical('Credentials', join('l-b', 'l-b', '{x} = {x}')),
        ...logical('l-b', join('Credentials', 'Credentials', '{x} = {x}')),
      },
    };
    const atCredentials = run(d).filter(
      (f) => f.path === '/LogicalTableMap/Credentials/Source/JoinInstruction',
    );
    expect(atCredentials.map((f) => f.message)).toEqual([
      "logical table '<redacted>' is part of a join cycle",
    ]);
  });
});

describe('CFQ-DATASET-006 definition shapes', () => {
  test('a physical table of an unrecognised kind reads its own message, not a missing key', () => {
    const d = joinedDataset();
    d.PhysicalTableMap['p-ships'] = { RelationalTables: {} };
    expect(run(d).map((f) => [f.path, f.message])).toEqual([
      [
        '/LogicalTableMap/l-ships/Source/PhysicalTableId',
        "physical table 'p-ships' names no RelationalTable, CustomSql or S3Source",
      ],
      [
        '/LogicalTableMap/l-joined/Source/JoinInstruction',
        "physical table 'p-ships' names no RelationalTable, CustomSql or S3Source",
      ],
    ]);
  });
  test.each([
    ['a missing Source', undefined],
    ['an empty Source', {}],
    ['a misspelled Source member', { PhysicalTableID: 'p-orders' }],
  ])('%s is a finding of the definition, not an empty column set', (_title, source) => {
    const d = {
      Name: 'N',
      PhysicalTableMap: physical('p-orders', [['a', 'STRING']]),
      LogicalTableMap: {
        l1:
          source === undefined
            ? { Alias: 'l1', DataTransforms: [] }
            : { Alias: 'l1', Source: source, DataTransforms: [] },
      },
    };
    expect(run(d).map((f) => [f.path, f.message])).toEqual([
      [
        '/LogicalTableMap/l1/Source',
        "logical table 'l1' Source names no PhysicalTableId, JoinInstruction or DataSetArn",
      ],
    ]);
  });
  test('a join operand with no Source is reported at the source and at the join', () => {
    const d = joinedDataset();
    d.LogicalTableMap['l-ships'].Source = {};
    expect(run(d).map((f) => f.path)).toEqual([
      '/LogicalTableMap/l-ships/Source',
      '/LogicalTableMap/l-joined/Source/JoinInstruction',
    ]);
  });
  test.each(['constructor', 'toString', '__proto__'])(
    'an operand named %s is not a LogicalTableMap key',
    (name) => {
      expect(run(joinedDataset({ rightOperand: name }))).toEqual([
        expect.objectContaining({
          path: '/LogicalTableMap/l-joined/Source/JoinInstruction/RightOperand',
          message: `join operand '${name}' is not a LogicalTableMap key (keys: l-joined, l-orders, l-ships)`,
        }),
      ]);
    },
  );
  test('a PhysicalTableId named toString is not a PhysicalTableMap key', () => {
    const d = joinedDataset();
    d.LogicalTableMap['l-ships'].Source = { PhysicalTableId: 'toString' };
    expect(run(d)[0]).toMatchObject({
      path: '/LogicalTableMap/l-ships/Source/PhysicalTableId',
      message: "'toString' is not a PhysicalTableMap key (keys: p-orders, p-ships)",
    });
  });
  test('a null logical table is a finding naming its path, alone and as an operand', () => {
    const d = joinedDataset();
    Object.assign(d.LogicalTableMap, { 'l-null': null });
    Object.assign(
      d.LogicalTableMap,
      logical('l-top', join('l-orders', 'l-null', '{ship_id} = {x}')),
    );
    expect(run(d).map((f) => [f.path, f.message])).toEqual([
      ['/LogicalTableMap/l-null', 'logical table entry is not an object'],
      ['/LogicalTableMap/l-top/Source/JoinInstruction', "logical table 'l-null' is not an object"],
    ]);
  });
  test('a null entry in a physical InputColumns list does not throw', () => {
    const d = joinedDataset();
    d.PhysicalTableMap['p-ships'] = {
      RelationalTable: {
        InputColumns: [null, { Id: 's-ship_id', Name: 'ship_id', Type: 'INTEGER' }],
      },
    };
    expect(() => run(d)).not.toThrow();
    expect(run(d)).toEqual([]);
  });
  test('a null entry in DataTransforms does not throw', () => {
    const d = joinedDataset();
    d.LogicalTableMap['l-orders'].DataTransforms.unshift(null);
    expect(() => run(d)).not.toThrow();
    expect(run(d)).toEqual([]);
  });
});

describe('CFQ-DATASET-006 join key pairs', () => {
  const keyed = (on: string, rightType = 'STRING'): DatasetBody => ({
    Name: 'Keyed',
    ImportMode: 'SPICE',
    PhysicalTableMap: {
      ...physical('p-o', [
        ['o_id', 'INTEGER'],
        ['v', 'STRING'],
      ]),
      ...physical('p-s', [
        ['s_id', rightType],
        ['w', 'STRING'],
      ]),
    },
    LogicalTableMap: {
      ...logical('l-o', { PhysicalTableId: 'p-o' }),
      ...logical('l-s', { PhysicalTableId: 'p-s' }),
      ...logical('l-j', join('l-o', 'l-s', on)),
    },
  });
  const typeFinding = {
    path: '/LogicalTableMap/l-j/Source/JoinInstruction/OnClause',
    message: 'join key types differ: left {o_id} is INTEGER, right {s_id} is STRING',
  };
  test('must-flag: the left key listed first', () => {
    expect(run(keyed('{o_id} = {s_id}'))).toEqual([expect.objectContaining(typeFinding)]);
  });
  test('must-flag: the keys listed right then left read the same finding', () => {
    expect(run(keyed('{s_id} = {o_id}'))).toEqual([expect.objectContaining(typeFinding)]);
  });
  test('must-not-flag: keys of one type, in either order', () => {
    expect(run(keyed('{o_id} = {s_id}', 'INTEGER'))).toEqual([]);
    expect(run(keyed('{s_id} = {o_id}', 'INTEGER'))).toEqual([]);
  });
  test('must-flag: two names both operands output cannot be paired, so the pair is ambiguous', () => {
    const d: DatasetBody = {
      Name: 'Both',
      ImportMode: 'SPICE',
      PhysicalTableMap: {
        ...physical('p-o', [
          ['a', 'INTEGER'],
          ['b', 'STRING'],
        ]),
        ...physical('p-s', [
          ['a', 'INTEGER'],
          ['b', 'STRING'],
        ]),
      },
      LogicalTableMap: {
        ...logical('l-o', { PhysicalTableId: 'p-o' }),
        ...logical('l-s', { PhysicalTableId: 'p-s' }),
        ...logical('l-j', join('l-o', 'l-s', '{a} = {b}')),
      },
    };
    expect(run(d)).toEqual([
      expect.objectContaining({
        path: '/LogicalTableMap/l-j/Source/JoinInstruction/OnClause',
        message: 'join key pair {a} = {b} is ambiguous: both operands output both names',
      }),
    ]);
  });
});

describe('CFQ-DATASET-006 join key types, as the LogicalTableMap form answered them (MEAS-5)', () => {
  const typed = (leftType: string, rightType: string): DatasetBody => ({
    Name: 'Typed',
    ImportMode: 'SPICE',
    PhysicalTableMap: {
      ...physical('p-o', [
        ['o_id', leftType],
        ['v', 'STRING'],
      ]),
      ...physical('p-s', [
        ['s_id', rightType],
        ['w', 'STRING'],
      ]),
    },
    LogicalTableMap: {
      ...logical('l-o', { PhysicalTableId: 'p-o' }),
      ...logical('l-s', { PhysicalTableId: 'p-s' }),
      ...logical('l-j', join('l-o', 'l-s', '{o_id} = {s_id}')),
    },
  });
  test('must-not-flag: a STRING left key against an INTEGER right key, the one pair the service accepted', () => {
    expect(run(typed('STRING', 'INTEGER'))).toEqual([]);
  });
  test('must-flag: an INTEGER left key against a STRING right key is NOT MEASURED and stays refused', () => {
    expect(run(typed('INTEGER', 'STRING'))).toEqual([
      expect.objectContaining({
        message: 'join key types differ: left {o_id} is INTEGER, right {s_id} is STRING',
      }),
    ]);
  });
  test('must-flag: another mismatched pair (DECIMAL against INTEGER) is NOT MEASURED and stays refused', () => {
    expect(run(typed('DECIMAL', 'INTEGER'))).toHaveLength(1);
  });
});
