// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import { BinaryOp, BinaryOperator, Expressions, Field, Lit, Raw } from '../../src/expr';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { JoinType } from '../../src/dataprep/v2/join';
import {
  parseOnClause,
  renderOnClause,
  rightSideRenames,
} from '../../src/dataprep/v2/logical-table-map';
import { JoinType as GeneratedJoinType } from '../../src/generated';

const lookup = {
  name: 'lookup',
  columns: [
    { name: 'lookup_key', qsType: QsType.STRING },
    { name: 'units', qsType: QsType.INTEGER },
    { name: 'region', qsType: QsType.STRING },
  ],
};
const mainColumns = ['region_key', 'region', 'units'];
const keys = [{ left: 'region_key', right: 'lookup_key' }];

function sales(): DataPrepV2 {
  const lookupPrep = DataPrepV2.builder().rename('region', 'Lookup Region').toDataPrep();
  return DataPrepV2.builder()
    .join({ physicalTableId: 'lookup', table: lookup, prep: lookupPrep }, JoinType.LEFT, keys)
    .rename('units', 'Units')
    .cast('Units', QsType.DECIMAL)
    .createColumns([
      {
        name: 'Double Units',
        expr: new BinaryOp(BinaryOperator.MUL, new Field('Units'), Lit.numValue(2)),
      },
    ])
    .toDataPrep();
}

describe('DataPrepV2.toLogicalTableMap', () => {
  it('matches the golden LogicalTableMap', () => {
    expect(sales().toLogicalTableMap('sales', mainColumns)).toMatchSnapshot();
  });

  it('puts the main transforms on the final joined table and none on the first', () => {
    const map = sales().toLogicalTableMap('sales', mainColumns);
    expect(Object.keys(map)).toEqual(['main', 'r0', 'j0']);
    expect(map.main.alias).toBe('sales');
    expect(map.r0.alias).toBe('lookup');
    expect(map.main.dataTransforms).toBeUndefined();
    expect(map.j0.dataTransforms).toHaveLength(3);
    expect(map.j0.source.joinInstruction).toEqual({
      leftOperand: 'main',
      rightOperand: 'r0',
      typeProp: GeneratedJoinType.LEFT,
      onClause: '{region_key} = {lookup_key}',
    });
  });

  it('the keys do not depend on the physical ids, so a main table named like a built key cannot collide', () => {
    const map = DataPrepV2.builder()
      .join({ physicalTableId: 'r0', table: lookup }, JoinType.INNER, keys)
      .toDataPrep()
      .toLogicalTableMap('joined-0', mainColumns);
    expect(Object.keys(map)).toEqual(['main', 'r0', 'j0']);
    expect(map.main.alias).toBe('joined-0');
    expect(map.r0.source.physicalTableId).toBe('r0');
  });

  it('renames a right-side column that repeats a left name before the join, after the right side own transforms', () => {
    const map = sales().toLogicalTableMap('sales', mainColumns);
    expect(map.r0.dataTransforms).toEqual([
      { renameColumnOperation: { columnName: 'region', newColumnName: 'Lookup Region' } },
      { renameColumnOperation: { columnName: 'units', newColumnName: 'units__join_0' } },
    ]);
  });

  it('maps a join key that was renamed on the right through the rename', () => {
    const map = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.INNER, [
        { left: 'units', right: 'units' },
      ])
      .toDataPrep()
      .toLogicalTableMap('sales', mainColumns);
    expect(map.j0.source.joinInstruction?.onClause).toBe('{units} = {units__join_0}');
  });

  it('without joins the one table carries the transforms', () => {
    const map = DataPrepV2.builder().rename('a', 'b').toDataPrep().toLogicalTableMap('t', ['a']);
    expect(map).toEqual({
      main: {
        alias: 't',
        source: { physicalTableId: 't' },
        dataTransforms: [{ renameColumnOperation: { columnName: 'a', newColumnName: 'b' } }],
      },
    });
  });

  it('a repeated physical id (one lookup joined twice, or a self-join) takes its key as the alias, so no two logical tables share an Alias', () => {
    const twice = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, keys)
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, keys)
      .toDataPrep()
      .toLogicalTableMap('sales', mainColumns);
    expect([twice.main.alias, twice.r0.alias, twice.r1.alias]).toEqual(['sales', 'lookup', 'r1']);
    expect(twice.r1.source.physicalTableId).toBe('lookup');
    const self = {
      physicalTableId: 'sales',
      table: {
        name: 'sales',
        columns: mainColumns.map((n) => ({ name: n, qsType: QsType.STRING })),
      },
    };
    const selfJoin = DataPrepV2.builder()
      .join(self, JoinType.INNER, [{ left: 'region_key', right: 'region_key' }])
      .toDataPrep()
      .toLogicalTableMap('sales', mainColumns);
    expect([selfJoin.main.alias, selfJoin.r0.alias]).toEqual(['sales', 'r0']);
    expect(selfJoin.j0.source.joinInstruction?.onClause).toBe(
      '{region_key} = {region_key__join_0}',
    );
  });

  it('refuses more than 64 logical tables', () => {
    const b = DataPrepV2.builder();
    for (let i = 0; i < 32; i++) {
      const table = { name: `l${i}`, columns: [{ name: `k${i}`, qsType: QsType.STRING }] };
      b.join({ physicalTableId: `l${i}`, table }, JoinType.LEFT, [
        { left: 'region_key', right: `k${i}` },
      ]);
    }
    expect(() => b.toDataPrep().toLogicalTableMap('sales', mainColumns)).toThrow(
      /CFQ-DATAPREP-005.*64/,
    );
  });
});

const aliasesOf = (map: { [id: string]: { alias: string } }): string[] =>
  Object.values(map).map((t) => t.alias);
const distinct = (names: string[]): boolean => new Set(names).size === names.length;
const sideOf = (physicalTableId: string) => ({ physicalTableId, table: lookup });

describe('LogicalTableMap aliases come from one set', () => {
  it('a main table aliased like a joined key moves the joined table off it', () => {
    const map = DataPrepV2.builder()
      .join(sideOf('lookup'), JoinType.LEFT, keys)
      .toDataPrep()
      .toLogicalTableMap('j0', mainColumns);
    expect(aliasesOf(map)).toEqual(['j0', 'lookup', 'j0-2']);
    expect(distinct(aliasesOf(map))).toBe(true);
  });

  it('a right physical id shaped like a joined key takes its own key as the alias', () => {
    const map = DataPrepV2.builder()
      .join(sideOf('j0'), JoinType.LEFT, keys)
      .toDataPrep()
      .toLogicalTableMap('sales', mainColumns);
    expect(aliasesOf(map)).toEqual(['sales', 'r0', 'j0']);
    expect(map.r0.source.physicalTableId).toBe('j0');
  });

  it('a right physical id shaped like a right key at join 0, then the same id again, stay distinct', () => {
    const map = DataPrepV2.builder()
      .join(sideOf('r1'), JoinType.LEFT, keys)
      .join(sideOf('r1'), JoinType.LEFT, keys)
      .toDataPrep()
      .toLogicalTableMap('sales', mainColumns);
    expect(aliasesOf(map)).toEqual(['sales', 'r0', 'j0', 'r1', 'j1']);
    expect(distinct(aliasesOf(map))).toBe(true);
  });

  it('a main table aliased like a right key and one lookup joined twice stay distinct', () => {
    const map = DataPrepV2.builder()
      .join(sideOf('lookup'), JoinType.LEFT, keys)
      .join(sideOf('lookup'), JoinType.LEFT, keys)
      .toDataPrep()
      .toLogicalTableMap('r1', mainColumns);
    expect(aliasesOf(map)).toEqual(['r1', 'lookup', 'j0', 'r1-2', 'j1']);
    expect(distinct(aliasesOf(map))).toBe(true);
  });

  it('a ten-join chain with colliding ids emits ten distinct right aliases and distinct joined aliases', () => {
    const ids = ['lookup', 'r2', 'j5', 'lookup', 'j3', 'r9', 'lookup', 'r1', 'j0', 'sales'];
    const b = DataPrepV2.builder();
    ids.forEach((id) => b.join(sideOf(id), JoinType.LEFT, keys));
    const map = b.toDataPrep().toLogicalTableMap('j3', mainColumns);
    expect(Object.keys(map)).toHaveLength(21);
    expect(distinct(aliasesOf(map))).toBe(true);
    expect(map.main.alias).toBe('j3');
  });
});

describe('right-side renames never read inherited properties', () => {
  const withColumns = (names: string[]) => ({
    physicalTableId: 'lookup',
    table: { name: 'lookup', columns: names.map((n) => ({ name: n, qsType: QsType.STRING })) },
  });

  it('a right column named constructor that is not on the left renders unrenamed and is added once', () => {
    const right = withColumns(['lookup_key', 'constructor']);
    const map = DataPrepV2.builder()
      .join(right, JoinType.LEFT, [{ left: 'region_key', right: 'constructor' }])
      .join(right, JoinType.LEFT, [{ left: 'region_key', right: 'lookup_key' }])
      .toDataPrep()
      .toLogicalTableMap('sales', mainColumns);
    expect(map.j0.source.joinInstruction?.onClause).toBe('{region_key} = {constructor}');
    expect(map.r0.dataTransforms).toBeUndefined();
    expect(map.r1.dataTransforms).toEqual([
      { renameColumnOperation: { columnName: 'lookup_key', newColumnName: 'lookup_key__join_1' } },
      {
        renameColumnOperation: { columnName: 'constructor', newColumnName: 'constructor__join_1' },
      },
    ]);
  });

  it.each(['constructor', '__proto__', 'toString', 'valueOf'])(
    'a column named %s on both sides is renamed and the ON clause reads the renamed name',
    (name) => {
      const map = DataPrepV2.builder()
        .join(withColumns(['lookup_key', name]), JoinType.LEFT, [{ left: name, right: name }])
        .toDataPrep()
        .toLogicalTableMap('sales', [...mainColumns, name]);
      expect(map.r0.dataTransforms).toEqual([
        { renameColumnOperation: { columnName: name, newColumnName: `${name}__join_0` } },
      ]);
      expect(map.j0.source.joinInstruction?.onClause).toBe(`{${name}} = {${name}__join_0}`);
    },
  );

  it.each(['__proto__', 'toString', 'valueOf'])(
    'a column named %s only on the right is not renamed',
    (name) => {
      const map = DataPrepV2.builder()
        .join(withColumns(['lookup_key', name]), JoinType.LEFT, [
          { left: 'region_key', right: name },
        ])
        .toDataPrep()
        .toLogicalTableMap('sales', mainColumns);
      expect(map.r0.dataTransforms).toBeUndefined();
      expect(map.j0.source.joinInstruction?.onClause).toBe(`{region_key} = {${name}}`);
    },
  );

  it('rightSideRenames lists own entries only', () => {
    const renames = rightSideRenames(
      ['a', '__proto__', 'toString'],
      ['__proto__', 'toString', 'constructor', 'b'],
      2,
    );
    expect(Object.entries(renames)).toEqual([
      ['__proto__', '__proto____join_2'],
      ['toString', 'toString__join_2'],
    ]);
    expect(Object.prototype.hasOwnProperty.call(renames, 'constructor')).toBe(false);
    expect(renames['constructor']).toBeUndefined();
  });
});

describe('the lowering re-checks what the builder checks', () => {
  const pair = [{ left: 'a', right: 'b' }];

  it('refuses a rename target that already exists on the left or on the right', () => {
    const collidingRight = {
      physicalTableId: 'lookup',
      table: {
        name: 'lookup',
        columns: [
          { name: 'units', qsType: QsType.INTEGER },
          { name: 'units__join_0', qsType: QsType.INTEGER },
        ],
      },
    };
    const onLeft = DataPrepV2.builder().join(sideOf('lookup'), JoinType.LEFT, keys).toDataPrep();
    expect(() =>
      onLeft.toLogicalTableMap('sales', ['region_key', 'units', 'units__join_0']),
    ).toThrow(/CFQ-DATAPREP-005.*'units'.*'units__join_0'/);
    const onRight = DataPrepV2.builder()
      .join(collidingRight, JoinType.LEFT, [{ left: 'region_key', right: 'units' }])
      .toDataPrep();
    expect(() => onRight.toLogicalTableMap('sales', ['region_key', 'units'])).toThrow(
      /CFQ-DATAPREP-005.*'units'.*'units__join_0'/,
    );
  });

  it('refuses a right side whose own steps plus the collision renames pass 2048 operations', () => {
    const noop = { projectOperation: { projectedColumns: ['lookup_key', 'units'] } };
    const b = DataPrepV2.builder();
    for (let i = 0; i < 2048; i++) {
      b.rawOperation(noop);
    }
    const heavy = { ...sideOf('lookup'), prep: b.toDataPrep() };
    const prep = DataPrepV2.builder().join(heavy, JoinType.LEFT, keys).toDataPrep();
    expect(() => prep.toLogicalTableMap('sales', mainColumns)).toThrow(
      /CFQ-DATAPREP-005.*2049.*2048/,
    );
    expect(() => prep.toLogicalTableMap('sales', ['region_key'])).not.toThrow();
  });

  it('refuses a constructor-built join with no ON condition', () => {
    const forged = new DataPrepV2(
      [],
      [{ right: sideOf('lookup'), joinType: JoinType.LEFT, on: [] }],
    );
    expect(() => forged.toLogicalTableMap('sales', mainColumns)).toThrow(
      /CFQ-DATAPREP-005.*at least one/,
    );
  });

  it('refuses a constructor-built join whose right side carries joins of its own', () => {
    const nested = DataPrepV2.builder().join(sideOf('other'), JoinType.LEFT, pair).toDataPrep();
    const forged = new DataPrepV2(
      [],
      [{ right: { ...sideOf('lookup'), prep: nested }, joinType: JoinType.LEFT, on: pair }],
    );
    expect(() => forged.toLogicalTableMap('sales', mainColumns)).toThrow(
      /CFQ-DATAPREP-005.*joins of its own/,
    );
  });

  it('refuses a constructor-built join whose right physical id breaks the id pattern', () => {
    const forged = new DataPrepV2(
      [],
      [{ right: sideOf('look up'), joinType: JoinType.LEFT, on: pair }],
    );
    expect(() => forged.toLogicalTableMap('sales', mainColumns)).toThrow(
      /CFQ-DATAPREP-004.*look up/,
    );
  });
});

describe('every logical table the lowering emits is reached by a join', () => {
  it('main, each right side and each joined table are read by the next join or are the terminal table', () => {
    const prep = DataPrepV2.builder()
      .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, keys)
      .join(
        {
          physicalTableId: 'extra',
          table: { name: 'extra', columns: [{ name: 'e', qsType: QsType.STRING }] },
        },
        JoinType.INNER,
        [{ left: 'region_key', right: 'e' }],
      )
      .toDataPrep();
    const map = prep.toLogicalTableMap('sales', mainColumns);
    const read = new Set<string>();
    for (const t of Object.values(map)) {
      const j = t.source.joinInstruction;
      if (j !== undefined) {
        read.add(j.leftOperand);
        read.add(j.rightOperand);
      }
    }
    const unreached = Object.keys(map).filter((id) => !read.has(id));
    expect(unreached).toEqual(['j1']);
  });
});

/** The refusal of a join column name the ON clause could write but not read back. */
const notReadBack = (side: string, name: string) =>
  `${side} join column: join column name '${name}' holds a brace, or a backslash that a reference writes doubled (a backslash before a backslash, a closing brace or the end of the name), and the ON clause is read back without escapes`;

describe('the ON clause is written through Field', () => {
  const inject = 'a} OR 1=1 {b';
  const joinOn = (left: string, right: string) =>
    DataPrepV2.builder().join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
      { left, right },
    ]);

  // This library writes a closing brace inside a name as \}, so such a name can be written, but the ON
  // clause is read back as {name} pairs that hold no brace and no escape.
  it('a join column name that holds a closing brace is refused at join(), naming the side', () => {
    expect(() => joinOn(inject, 'lookup_key')).toThrow(
      new Error(
        `step 0 (join): CFQ-DATAPREP-005 at dataprep/join-0: ${notReadBack('left', inject)}`,
      ),
    );
    expect(() => joinOn('region_key', inject)).toThrow(
      new Error(
        `step 0 (join): CFQ-DATAPREP-005 at dataprep/join-0: ${notReadBack('right', inject)}`,
      ),
    );
  });

  it('a chain built with the public constructor is refused when lowered, so no raw name reaches an OnClause', () => {
    const forged = new DataPrepV2(
      [],
      [
        {
          right: { physicalTableId: 'lookup', table: lookup },
          joinType: JoinType.LEFT,
          on: [{ left: inject, right: 'lookup_key' }],
        },
      ],
    );
    expect(() => forged.toLogicalTableMap('sales', mainColumns)).toThrow(
      new Error(`CFQ-DATAPREP-005 at join-0: ${notReadBack('left', inject)}`),
    );
  });

  it('an ordinary name, spaces and punctuation included, still lowers to the braced pair', () => {
    const map = joinOn('Region Key (new)', 'lookup_key')
      .toDataPrep()
      .toLogicalTableMap('sales', mainColumns);
    expect(map.j0.source.joinInstruction?.onClause).toBe('{Region Key (new)} = {lookup_key}');
  });

  // This library writes a closing brace inside a name as \} and a backslash before a backslash, a closing
  // brace or the end of the name as \\, but the ON clause is read back as {name} pairs with no escapes.
  it('a join column name that needs an escape in a reference is refused at join(), naming the side', () => {
    expect(() => joinOn('a}b', 'lookup_key')).toThrow(
      new Error(
        `step 0 (join): CFQ-DATAPREP-005 at dataprep/join-0: ${notReadBack('left', 'a}b')}`,
      ),
    );
    expect(() => joinOn('region_key', 'ab\\')).toThrow(
      new Error(
        `step 0 (join): CFQ-DATAPREP-005 at dataprep/join-0: ${notReadBack('right', 'ab\\')}`,
      ),
    );
  });

  it('a chain built with the public constructor is refused when lowered for a name that needs an escape', () => {
    const forged = new DataPrepV2(
      [],
      [
        {
          right: { physicalTableId: 'lookup', table: lookup },
          joinType: JoinType.LEFT,
          on: [{ left: 'a\\\\b', right: 'lookup_key' }],
        },
      ],
    );
    expect(() => forged.toLogicalTableMap('sales', mainColumns)).toThrow(
      new Error(`CFQ-DATAPREP-005 at join-0: ${notReadBack('left', 'a\\\\b')}`),
    );
  });

  it('a lone backslash inside a name needs no escape: it lowers as written and the clause reads back', () => {
    const map = joinOn('C:\\temp', 'lookup_key')
      .toDataPrep()
      .toLogicalTableMap('sales', mainColumns);
    expect(map.j0.source.joinInstruction?.onClause).toBe('{C:\\temp} = {lookup_key}');
    expect(renderOnClause([{ left: 'C:\\temp', right: 'lookup_key' }], {})).toBe(
      '{C:\\temp} = {lookup_key}',
    );
    expect(parseOnClause('{C:\\temp} = {lookup_key}')).toEqual([
      { left: 'C:\\temp', right: 'lookup_key' },
    ]);
  });

  // Two layers read an ON clause, on purpose in two ways. The lowering reads its own clause back as {name} pairs with no escapes,
  // so it refuses a join column name that needs one when it writes the clause. CFQ-DATASET-006 reads a clause with this library's
  // expression parser, where such a name parses in its escaped form, and reports a clause the parser refuses, so every clause
  // the lowering writes has to parse.
  it('the two layers read an ON clause differently on purpose: every clause the lowering writes parses, and the escaped name it refuses to write parses as well', () => {
    const lowered = (left: string) =>
      joinOn(left, 'lookup_key').toDataPrep().toLogicalTableMap('sales', mainColumns).j0.source
        .joinInstruction?.onClause ?? '';
    const clauses = [
      lowered('Region Key (new)'),
      lowered('C:\\temp'),
      renderOnClause(
        [
          { left: 'region_key', right: 'lookup_key' },
          { left: 'C:\\temp', right: 'units' },
        ],
        {},
      ),
    ];
    expect(clauses).toEqual([
      '{Region Key (new)} = {lookup_key}',
      '{C:\\temp} = {lookup_key}',
      '{region_key} = {lookup_key} AND {C:\\temp} = {units}',
    ]);
    for (const clause of clauses) {
      expect(Expressions.parseWithDiagnostics(clause).errors).toEqual([]);
    }
    expect(() => joinOn('a}b', 'lookup_key')).toThrow(/the ON clause is read back without escapes/);
    expect(() => parseOnClause('{a\\}b} = {lookup_key}')).toThrow(/cannot be read back/);
    expect(Expressions.parseWithDiagnostics('{a\\}b} = {lookup_key}').errors).toEqual([]);
  });
});

describe('readings not confirmed against the service', () => {
  it('a join column name that holds an opening brace and no closing brace is refused', () => {
    expect(() =>
      DataPrepV2.builder().join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
        { left: 'a{b', right: 'lookup_key' },
      ]),
    ).toThrow(
      new Error(
        `step 0 (join): CFQ-DATAPREP-005 at dataprep/join-0: ${notReadBack('left', 'a{b')}`,
      ),
    );
  });
});

describe('a filter condition built from one Raw is the Raw text as written', () => {
  // QuickSight's expression grammar runs a // comment to the end of its line. A Raw that is the whole condition is written byte
  // for byte; the line feed that ends its comment is written only where the Raw stands inside a larger expression, ahead of
  // the text that follows it.
  const commented = (length: number) => '{units} > 0 // ' + 'x'.repeat(length - 15);
  const condition = (prep: DataPrepV2) =>
    prep.toLogicalTableMap('t', ['units']).main.dataTransforms?.[0]?.filterOperation
      ?.conditionExpression;
  it('a condition of 4,096 characters that ends in a line comment is accepted and lowered as written', () => {
    const text = commented(4096);
    expect(text).toHaveLength(4096);
    expect(condition(DataPrepV2.builder().filter(new Raw(text)).toDataPrep())).toBe(text);
  });
  it('a condition of 4,096 characters with no comment is accepted, and one of 4,097 characters is refused', () => {
    const plain = '{units} > 0' + ' '.repeat(4085);
    expect(condition(DataPrepV2.builder().filter(new Raw(plain)).toDataPrep())).toBe(plain);
    expect(() => DataPrepV2.builder().filter(new Raw(commented(4097)))).toThrow(
      new Error(
        'step 0 (filter): CFQ-DATAPREP-005 at dataprep/filter-0: ConditionExpression must be 1-4096 characters',
      ),
    );
  });
  it('a Raw inside a larger condition keeps the line feed that ends its comment', () => {
    const both = new BinaryOp(
      BinaryOperator.AND,
      new Raw('{units} > 0 // note'),
      new Raw('{units} < 9'),
    );
    expect(condition(DataPrepV2.builder().filter(both).toDataPrep())).toContain('// note\n');
  });
});
