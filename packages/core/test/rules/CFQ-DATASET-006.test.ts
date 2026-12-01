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
  test('must-not-flag: an operand that reads another dataset has unknown columns, so the reads of a clause that parses are not judged and nothing is reported', () => {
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

describe('CFQ-DATASET-006 reads ON-clause names and pairs the way the expression grammar writes them', () => {
  const joinedOn = (
    on: string,
    left: Array<[string, string]>,
    right: Array<[string, string]>,
  ): DatasetBody => ({
    Name: 'Named',
    ImportMode: 'SPICE',
    PhysicalTableMap: { ...physical('p-o', left), ...physical('p-s', right) },
    LogicalTableMap: {
      ...logical('l-o', { PhysicalTableId: 'p-o' }),
      ...logical('l-s', { PhysicalTableId: 'p-s' }),
      ...logical('l-j', join('l-o', 'l-s', on)),
    },
  });
  const onPath = '/LogicalTableMap/l-j/Source/JoinInstruction/OnClause';
  const messages = (d: DatasetBody) => run(d).map((f) => [f.path, f.message]);

  // This library writes a closing brace inside a name as \}; each message writes a name the same way.
  test('must-flag: a key pair with a name holding a closing brace is read decoded, and the type message writes that name escaped', () => {
    const d = joinedOn('{a\\}b} = {c}', [['a}b', 'INTEGER']], [['c', 'STRING']]);
    expect(messages(d)).toEqual([
      [onPath, 'join key types differ: left {a\\}b} is INTEGER, right {c} is STRING'],
    ]);
  });
  test('must-flag: the ON-clause message writes an unknown name with its escape', () => {
    const d = joinedOn('{a\\}b} = {s_id}', [['o_id', 'INTEGER']], [['s_id', 'INTEGER']]);
    expect(messages(d)).toEqual([
      [
        onPath,
        "ON clause reads {a\\}b}, which neither operand outputs (left 'l-o': o_id; right 'l-s': s_id)",
      ],
    ]);
  });
  test('must-flag: the ambiguous-pair message writes both names, the one that holds a closing brace with its escape', () => {
    const both: Array<[string, string]> = [
      ['a}b', 'INTEGER'],
      ['c', 'STRING'],
    ];
    expect(messages(joinedOn('{a\\}b} = {c}', both, both))).toEqual([
      [onPath, 'join key pair {a\\}b} = {c} is ambiguous: both operands output both names'],
    ]);
  });
  test('must-not-flag: a name holding an opening brace is one output name', () => {
    expect(run(joinedOn('{a{b} = {c}', [['a{b', 'INTEGER']], [['c', 'INTEGER']]))).toEqual([]);
  });
  test('must-flag: a comment between the two references of a pair is white space', () => {
    // QuickSight's expression grammar reads /* ... */, and // up to the end of its line, as a comment.
    const types = 'join key types differ: left {o_id} is INTEGER, right {s_id} is STRING';
    const left: Array<[string, string]> = [['o_id', 'INTEGER']];
    const right: Array<[string, string]> = [['s_id', 'STRING']];
    expect(messages(joinedOn('{o_id} /* key */ = {s_id}', left, right))).toEqual([[onPath, types]]);
    expect(messages(joinedOn('{o_id} = // key\n{s_id}', left, right))).toEqual([[onPath, types]]);
  });
  test('must-not-flag: a pair or a reference inside a comment is not read', () => {
    const left: Array<[string, string]> = [
      ['o_id', 'INTEGER'],
      ['v', 'DECIMAL'],
    ];
    const right: Array<[string, string]> = [
      ['s_id', 'INTEGER'],
      ['w', 'STRING'],
    ];
    expect(run(joinedOn('{o_id} = {s_id} /* {v} = {w} */', left, right))).toEqual([]);
    expect(run(joinedOn('{o_id} = {s_id} // was {old_id}', left, right))).toEqual([]);
  });
  test('must-flag and must-not-flag: a closed comment after the pair changes neither the finding nor its absence', () => {
    const left: Array<[string, string]> = [
      ['o_id', 'INTEGER'],
      ['v', 'DECIMAL'],
    ];
    const right: Array<[string, string]> = [
      ['s_id', 'INTEGER'],
      ['w', 'STRING'],
    ];
    const types = 'join key types differ: left {o_id} is INTEGER, right {w} is STRING';
    expect(messages(joinedOn('{o_id} = {w}', left, right))).toEqual([[onPath, types]]);
    expect(messages(joinedOn('{o_id} = {w} /* note */', left, right))).toEqual([[onPath, types]]);
    expect(messages(joinedOn('{o_id} = {w} // note', left, right))).toEqual([[onPath, types]]);
    expect(run(joinedOn('{o_id} = {s_id} /* note */', left, right))).toEqual([]);
  });
  test('must-flag: a clause with a /* that never closes does not parse, and no pair or reference in it is judged', () => {
    // QuickSight's expression grammar ends a block comment only at */ and refuses a text whose block comment never closes, so the
    // finding is the parser's diagnostic at the opener, and the type of the pair before the opener is not judged either.
    const left: Array<[string, string]> = [
      ['o_id', 'INTEGER'],
      ['v', 'DECIMAL'],
    ];
    const right: Array<[string, string]> = [
      ['s_id', 'INTEGER'],
      ['w', 'STRING'],
    ];
    const unclosed = (position: number) => [
      [
        onPath,
        `ON clause does not parse: Unterminated comment: a /* has no closing */; close the comment, or remove the /* (at position ${position} of the expression text)`,
      ],
    ];
    expect(messages(joinedOn('{o_id} = {s_id} /* {v} = {w}', left, right))).toEqual(unclosed(16));
    expect(messages(joinedOn('{o_id} = {s_id} /* was {old_id}', left, right))).toEqual(
      unclosed(16),
    );
    expect(messages(joinedOn('{o_id} = {w} /* note', left, right))).toEqual(unclosed(13));
  });
  test('must-flag: {a} = {b} = {c} does not parse, since the parser reads one comparison operator per level', () => {
    const left: Array<[string, string]> = [
      ['o_id', 'INTEGER'],
      ['v', 'DECIMAL'],
    ];
    expect(messages(joinedOn('{o_id} = {s_id} = {v}', left, [['s_id', 'INTEGER']]))).toEqual([
      [
        onPath,
        "ON clause does not parse: Unexpected '=' at position 16 (at position 16 of the expression text)",
      ],
    ]);
  });
});

describe('CFQ-DATASET-006 takes join key pairs from the parsed ON clause', () => {
  // A key pair is an = whose two operands are both column references, reached from the top of the clause through AND alone, in
  // the tree QuickSight's expression grammar builds: parentheses only group, and a pair under OR, NOT, a function call or
  // another comparison is a condition, not a key pair.
  const paired = (on: string): DatasetBody => ({
    Name: 'Paired',
    ImportMode: 'SPICE',
    PhysicalTableMap: {
      ...physical('p-o', [
        ['o_id', 'INTEGER'],
        ['v', 'DECIMAL'],
      ]),
      ...physical('p-s', [
        ['s_id', 'INTEGER'],
        ['w', 'STRING'],
      ]),
    },
    LogicalTableMap: {
      ...logical('l-o', { PhysicalTableId: 'p-o' }),
      ...logical('l-s', { PhysicalTableId: 'p-s' }),
      ...logical('l-j', join('l-o', 'l-s', on)),
    },
  });
  const messages = (on: string) => run(paired(on)).map((f) => [f.path, f.message]);
  const typesDiffer = [
    [
      '/LogicalTableMap/l-j/Source/JoinInstruction/OnClause',
      'join key types differ: left {o_id} is INTEGER, right {w} is STRING',
    ],
  ];

  test('must-flag: parentheses around either side, around both, or around the pair leave it a key pair', () => {
    expect(messages('({o_id}) = {w}')).toEqual(typesDiffer);
    expect(messages('{o_id} = ({w})')).toEqual(typesDiffer);
    expect(messages('(({o_id})) = ({w})')).toEqual(typesDiffer);
    expect(messages('({o_id} = {w})')).toEqual(typesDiffer);
  });
  test('must-flag: a closed comment between a parenthesis and a reference leaves the pair a key pair', () => {
    expect(messages('({o_id} /* key */) = {w}')).toEqual(typesDiffer);
    expect(messages('{o_id} = ( // key\n{w})')).toEqual(typesDiffer);
  });
  test('must-flag: a pair beside another condition under AND is a key pair, on either side of the AND', () => {
    expect(messages('{o_id} = {w} AND {v} > 0')).toEqual(typesDiffer);
    expect(messages('{v} > 0 AND {o_id} = {w}')).toEqual(typesDiffer);
    expect(messages('({v} > 0 AND {o_id} = {w})')).toEqual(typesDiffer);
  });
  test('must-flag: parentheses around each side of a pair, or around the pair, beside another condition under AND leave it a key pair', () => {
    expect(messages('({o_id}) = ({w}) AND {v} > 0')).toEqual(typesDiffer);
    expect(messages('({o_id} = {w}) AND {v} > 0')).toEqual(typesDiffer);
  });
  test('must-not-flag: a pair under OR is a condition, not a key pair, so its types are not compared', () => {
    expect(messages('{o_id} = {w} OR {o_id} = {s_id}')).toEqual([]);
    expect(messages('{v} > 0 OR {o_id} = {w}')).toEqual([]);
  });
  test('must-not-flag: a pair under NOT, inside a function call or under another comparison is not a key pair', () => {
    expect(messages('NOT ({o_id} = {w})')).toEqual([]);
    expect(messages('ifelse({o_id} = {w}, true, false)')).toEqual([]);
    expect(messages('({o_id} = {w}) = true')).toEqual([]);
  });
  test('must-flag: a lower-case and joins key pairs as AND does, while an And in a mixed case is no operator, so the clause does not parse and no pair is judged', () => {
    // AND is read all in upper case or all in lower case, so an And between two comparisons is a word where an operator should stand.
    const mixed = '{o_id} = {w} And {v} > 0';
    const at = mixed.indexOf('And');
    expect(messages('{o_id} = {w} and {v} > 0')).toEqual(typesDiffer);
    expect(messages(mixed)).toEqual([
      [
        '/LogicalTableMap/l-j/Source/JoinInstruction/OnClause',
        `ON clause does not parse: Unexpected 'And' at position ${at}: 'And' is a keyword only as 'AND' or 'and'; a column named And is written {And} (at position ${at} of the expression text)`,
      ],
    ]);
  });
  test('must-flag: a Null in a mixed spelling is refused as the ON clause does not parse, whether or not an operand outputs a column of that name, and {Null} is the column', () => {
    // null and NULL are the literal, which no pair holds. A bare Null is refused where it stands: the service may read it as the
    // literal, and a clause it accepts must not silently become a key pair here, which would judge the types of two columns. The
    // refusal names the fix, and the braced {Null} is the column, so it is a key pair when an operand outputs a column of that name.
    // What the service makes of the bare word is not confirmed.
    const withNullColumn = (on: string): DatasetBody => {
      const d = paired(on);
      Object.assign(
        d.PhysicalTableMap,
        physical('p-s', [
          ['s_id', 'INTEGER'],
          ['Null', 'STRING'],
        ]),
      );
      return d;
    };
    const onPath = '/LogicalTableMap/l-j/Source/JoinInstruction/OnClause';
    const at = '{o_id} = Null'.indexOf('Null');
    const refused = [
      [
        onPath,
        `ON clause does not parse: Unexpected 'Null' at position ${at}: 'Null' is a keyword only as 'NULL' or 'null'; a column named Null is written {Null} (at position ${at} of the expression text)`,
      ],
    ];
    const found = (d: DatasetBody) => run(d).map((f) => [f.path, f.message]);
    expect(found(withNullColumn('{o_id} = null'))).toEqual([]);
    expect(found(withNullColumn('{o_id} = NULL'))).toEqual([]);
    expect(found(withNullColumn('{o_id} = Null'))).toEqual(refused);
    expect(found(paired('{o_id} = Null'))).toEqual(refused);
    expect(found(withNullColumn('{o_id} = {Null}'))).toEqual([
      [onPath, 'join key types differ: left {o_id} is INTEGER, right {Null} is STRING'],
    ]);
  });
  test('must-flag: a level, period or comparison-mode word as an ON operand is a keyword, which is no column, so the clause draws the braces hint of CFQ-EXPR-014 in lower and in upper case', () => {
    // month and MONTH parse to the one keyword MONTH. keyPairs reads two fields and refsOf reads braces, so a keyword operand took no
    // part in any check and the clause passed in silence, where 1.0.0 read a lower-case month as a column and judged the pair. The
    // hint names the operand's own column of that name, as the operand writes it, and a fixed example when no operand has one; the
    // braced {month} is the column, and a key pair. The arguments of a call are not read: a keyword may stand in one.
    const withMonth = (on: string): DatasetBody => {
      const d = paired(on);
      Object.assign(
        d.PhysicalTableMap,
        physical('p-s', [
          ['s_id', 'INTEGER'],
          ['month', 'STRING'],
        ]),
      );
      return d;
    };
    const onPath = '/LogicalTableMap/l-j/Source/JoinInstruction/OnClause';
    const found = (d: DatasetBody) => run(d).map((f) => [f.path, f.message]);
    const hinted = (column: string) => [
      [
        onPath,
        `ON clause reads the keyword MONTH where a column belongs (a column is written in braces: {${column}})`,
      ],
    ];
    expect(found(withMonth('{o_id} = month'))).toEqual(hinted('month'));
    expect(found(withMonth('{o_id} = MONTH'))).toEqual(hinted('month'));
    expect(found(withMonth('month = {o_id}'))).toEqual(hinted('month'));
    expect(found(withMonth('{o_id} = month AND {v} > 0'))).toEqual(hinted('month'));
    expect(found(withMonth('{o_id} = month AND {o_id} = MONTH'))).toEqual(hinted('month'));
    expect(found(paired('{o_id} = month'))).toEqual(hinted('SALES'));
    expect(found(withMonth('{o_id} = {month}'))).toEqual([
      [onPath, 'join key types differ: left {o_id} is INTEGER, right {month} is STRING'],
    ]);
    expect(found(withMonth("contains({month}, 'x', CASE_INSENSITIVE)"))).toEqual([]);
  });
});

describe('CFQ-DATASET-006 reports an ON clause that does not parse, whatever its operands are', () => {
  // An ON clause is an expression of QuickSight's expression grammar, so a text the parser refuses is reported with the parser's
  // diagnostic (the service's answer to such a clause is not confirmed). Its syntax does not depend on the columns of the
  // operands, so it is checked when an operand is missing or reads another dataset.
  const onPath = '/LogicalTableMap/l-joined/Source/JoinInstruction/OnClause';
  const chained = '{ship_id} = {ship_id} = {units}';
  const refusal =
    "ON clause does not parse: Unexpected '=' at position 22 (at position 22 of the expression text)";
  const messages = (d: DatasetBody) => run(d).map((f) => [f.path, f.message]);

  test('must-flag: beside an operand that reads another dataset, whose columns are unknown', () => {
    const d = joinedDataset({ on: chained });
    d.LogicalTableMap['l-ships'].Source = { DataSetArn: EXTERNAL_ARN };
    expect(messages(d)).toEqual([[onPath, refusal]]);
  });
  test('must-flag: beside an operand that is not a LogicalTableMap key, each finding at its own path', () => {
    expect(messages(joinedDataset({ rightOperand: 'l-missing', on: chained }))).toEqual([
      [
        '/LogicalTableMap/l-joined/Source/JoinInstruction/RightOperand',
        "join operand 'l-missing' is not a LogicalTableMap key (keys: l-joined, l-orders, l-ships)",
      ],
      [onPath, refusal],
    ]);
  });
  test('a clause in a logical table keyed Credentials prints <redacted> for the diagnostic and keeps the position', () => {
    expect(messages(credentialsJoin(joinedDataset({ on: chained })))).toEqual([
      [
        '/LogicalTableMap/Credentials/Source/JoinInstruction/OnClause',
        'ON clause does not parse: <redacted> (at position 22 of the expression text)',
      ],
    ]);
  });
  test('a diagnostic over 200 characters is cut to 200 with an ellipsis, and the position is kept', () => {
    const d = joinedDataset({ on: `{ship_id} {${'y'.repeat(300)}}` });
    expect(messages(d)).toEqual([
      [
        onPath,
        `ON clause does not parse: Unexpected field reference {${'y'.repeat(169)}... (at position 10 of the expression text)`,
      ],
    ]);
  });
  test('must-not-flag: an empty clause, which the schema check refuses; must-flag: a clause of spaces alone, which holds no expression', () => {
    expect(run(joinedDataset({ on: '' }))).toEqual([]);
    expect(messages(joinedDataset({ on: '   ' }))).toEqual([
      [
        onPath,
        'ON clause does not parse: Unexpected end of expression at position 3 (at position 3 of the expression text)',
      ],
    ]);
  });
});
