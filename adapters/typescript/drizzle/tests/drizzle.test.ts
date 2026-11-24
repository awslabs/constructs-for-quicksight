// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QsType } from '@cfq/core';
import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  integer,
  interval,
  jsonb,
  numeric,
  pgEnum,
  pgSchema,
  pgTable,
  primaryKey,
  serial,
  text,
  time,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  bigint as mysqlBigint,
  datetime,
  decimal,
  int,
  mysqlTable,
  primaryKey as mysqlPrimaryKey,
  serial as mysqlSerial,
  time as mysqlTime,
} from 'drizzle-orm/mysql-core';
import {
  integer as sqliteInteger,
  primaryKey as sqlitePrimaryKey,
  sqliteTable,
  text as sqliteText,
} from 'drizzle-orm/sqlite-core';
import { PACKAGE_NAME, tableSchemaFromDrizzle, toJSON, UnmappedColumnTypeError } from '../src';
import { installedDrizzleVersion, qsTypeForColumn, type ColumnFacts } from '../src/typemap';

// adapters/typescript/drizzle/tests -> adapters/testdata/expected/inventory_item.json
const GOLDEN = join(__dirname, '..', '..', '..', 'testdata', 'expected', 'inventory_item.json');

const orderStatus = pgEnum('order_status', ['new', 'paid']);

const orders = pgTable('orders', {
  id: serial('id').primaryKey(),
  customerId: bigint('customer_id', { mode: 'number' }).notNull(),
  total: numeric('total', { precision: 12, scale: 2 }),
  status: orderStatus('status').notNull(),
  placedAt: timestamp('placed_at', { withTimezone: true }).notNull(),
  shippedOn: date('shipped_on'),
  paid: boolean('paid').notNull().default(false),
  note: text('note'),
  attributes: jsonb('attributes'),
});

// A time-of-day storage type (PgTime here; MySqlTime on mysql-core) is refused until a measurement
// record shows how QuickSight ingests one.
const clocks = pgTable('clocks', {
  id: integer('id').primaryKey(),
  opensAt: time('opens_at'),
});

// A 64-bit mysql column carrying its unsigned flag (both bigint builders, MySqlBigInt53 for mode
// number and MySqlBigInt64 for mode bigint) and serial() (BIGINT UNSIGNED) are refused; the flag on
// a 32-bit column changes nothing, and a signed bigint maps.
const mysqlMeters = mysqlTable('meters', {
  id: int('id').primaryKey(),
  r53: mysqlBigint('r53', { mode: 'number', unsigned: true }),
  reading: mysqlBigint('reading', { mode: 'bigint', unsigned: true }),
  small: int('small', { unsigned: true }),
  signed: mysqlBigint('signed', { mode: 'number' }),
  ticket: mysqlSerial('ticket'),
});

// MySqlTime is refused as PgTime is.
const mysqlClocks = mysqlTable('clocks', {
  id: int('id').primaryKey(),
  opensAt: mysqlTime('opens_at'),
});

const orderLines = pgTable(
  'order_lines',
  {
    orderId: integer('order_id').notNull(),
    lineNo: integer('line_no').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.lineNo] })],
);

const sales = pgSchema('sales');
const salesOrders = sales.table('orders', { id: integer('id').primaryKey() });

// A builder with no name argument takes the table object's key (keyAsName). drizzle's casing option
// renames such a column when it builds queries, and the table object carries only the key, so the
// adapter refuses it before any column is mapped; span's interval would otherwise be the first refusal
// in canonical order (id, span, zz).
const keyNamed = pgTable('people', {
  id: integer('id').primaryKey(),
  span: interval('span'),
  zz: text(),
});

// Column names that are members of Object.prototype. An overrides lookup that read up the prototype
// chain would take the Object function for `constructor` and Object.prototype for `__proto__`
// instead of mapping the column; a refusal under such a name must still be reached. Canonical
// order: id, __proto__ (0x5F), constructor (0x63), toString (0x74).
const prototypeNames = pgTable('proto_names', {
  id: integer('id').primaryKey(),
  ctor: text('constructor'),
  proto: text('__proto__'),
  str: interval('toString'),
});

// Composite keys declared without .notNull() on their columns: PostgreSQL and MySQL make every
// primary-key column NOT NULL, SQLite's legacy rule lets a non-INTEGER primary key hold NULL.
const shipments = pgTable(
  'shipments',
  {
    orderId: integer('order_id'),
    legNo: integer('leg_no'),
    note: text('note'),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.legNo] })],
);
const mysqlShipments = mysqlTable(
  'shipments',
  {
    orderId: int('order_id'),
    legNo: int('leg_no'),
  },
  (t) => [mysqlPrimaryKey({ columns: [t.orderId, t.legNo] })],
);
const sqlitePairs = sqliteTable(
  'pairs',
  {
    a: sqliteInteger('a'),
    b: sqliteText('b'),
  },
  (t) => [sqlitePrimaryKey({ columns: [t.a, t.b] })],
);

const citext = customType<{ data: string }>({ dataType: () => 'citext' });
// tagList's database name is tags: the object key and the storage name differ on purpose, so the
// refusal and the overrides key are proven to be the storage name.
const oddities = pgTable('oddities', {
  id: uuid('id').primaryKey(),
  handle: citext('handle'),
  tagList: text('tags').array(),
  span: interval('span'),
});

const mysqlOrders = mysqlTable('orders', {
  id: int('id').primaryKey(),
  amount: decimal('amount', { precision: 10, scale: 2 }),
  placedAt: datetime('placed_at'),
});

const sqliteEvents = sqliteTable('events', {
  id: sqliteInteger('id').primaryKey(),
  flag: sqliteInteger('flag', { mode: 'boolean' }),
  at: sqliteInteger('at', { mode: 'timestamp' }),
  atMs: sqliteInteger('at_ms', { mode: 'timestamp_ms' }),
  payload: sqliteText('payload', { mode: 'json' }),
});

// The column class is the storage type. $type<...>() changes only the TypeScript-side type; a mode
// option selects the column class (PgTimestampString for seen_at, PgNumericNumber for ratio) and the
// class is what is mapped, so an adapter mapping by dataType would read 'string' for seen_at.
const typed = pgTable('typed', {
  id: integer('id').primaryKey(),
  level: integer('level').$type<'low' | 'high'>(),
  seenAt: timestamp('seen_at', { mode: 'string' }),
  ratio: numeric('ratio', { mode: 'number' }),
});

const inventoryStatus = pgEnum('inventory_status', ['ACTIVE', 'RETIRED']);

// The fixture behind adapters/testdata/expected/inventory_item.json, declared in a scrambled
// order so that a declaration-order emitter fails the golden comparison. Zone (mixed case), the
// ligature column (its name begins with U+FB01) and the emoji column (its name begins with U+1F4E6)
// are storage names given as the column builder's name argument on ASCII object keys, so the adapter
// must emit column.name, not the key; a case-folding, locale or code-point sort fails too (UTF-16
// order puts the emoji column before the ligature column).
const inventoryItems = pgTable('inventory_items', {
  weightKg: doublePrecision('weight_kg'),
  fillPct: doublePrecision('ﬁll_pct'),
  sku: text('sku').notNull(),
  id: integer('id').primaryKey(),
  unitPrice: numeric('unit_price', { precision: 18, scale: 2 }).notNull(),
  status: inventoryStatus('status').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  packageCount: integer('📦_count'),
  zone: text('Zone').notNull(),
  inStock: boolean('in_stock').notNull(),
  quantityOnHand: integer('quantity_on_hand').notNull(),
});

describe('tableSchemaFromDrizzle (pg-core)', () => {
  it('maps columns in canonical order', () => {
    // Primary key first, then the rest sorted by name; the table declares them in another order.
    const schema = tableSchemaFromDrizzle(orders);
    expect(schema.name).toBe('orders');
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['attributes', QsType.JSON],
      ['customer_id', QsType.INTEGER],
      ['note', QsType.STRING],
      ['paid', QsType.BOOLEAN],
      ['placed_at', QsType.DATETIME],
      ['shipped_on', QsType.DATETIME],
      ['status', QsType.STRING],
      ['total', QsType.DECIMAL],
    ]);
  });

  it('names columns by their database name, not the object key', () => {
    const schema = tableSchemaFromDrizzle(orders);
    const names = schema.columns.map((c) => c.name);
    expect(names).not.toContain('customerId');
    expect(names).toContain('customer_id');
    // An explicitly named column is never refused for its naming.
    expect(tableSchemaFromDrizzle(salesOrders).columns[0].name).toBe('id');
  });

  it('refuses a column that takes its name from the object key, naming the fix', () => {
    // A builder with no name argument (keyAsName) carries the key, not the storage name: with
    // drizzle's casing option the database column is first_name while the object says firstName. The
    // refusal is a plain Error, comes before any column is mapped (span's interval refusal would
    // otherwise win), and names the column, the table and the explicit-name fix.
    let caught: unknown;
    try {
      tableSchemaFromDrizzle(keyNamed);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(UnmappedColumnTypeError);
    const message = (caught as Error).message;
    expect(message).toContain('column "zz" of table "people" takes its name from the object key');
    expect(message).toContain("text('zz')");
    expect(message).toContain('casing');
    // An override for the key-named column does not lift the refusal: the name itself is unknown.
    expect(() =>
      tableSchemaFromDrizzle(keyNamed, { overrides: { zz: QsType.STRING, span: QsType.STRING } }),
    ).toThrow(/takes its name from the object key/);
  });

  it('reports primary-key columns as not nullable on pg and mysql, by the builder on sqlite', () => {
    // A composite key's columns need no .notNull(): PostgreSQL and MySQL make them NOT NULL anyway,
    // so the wire says nullable false for order_id and leg_no and true for note. SQLite's legacy rule
    // lets a non-INTEGER primary key hold NULL, so the builder's value stands there (true for both).
    const pg = toJSON(tableSchemaFromDrizzle(shipments));
    expect(pg.columns).toEqual([
      { name: 'order_id', qsType: 'INTEGER', nullable: false },
      { name: 'leg_no', qsType: 'INTEGER', nullable: false },
      { name: 'note', qsType: 'STRING', nullable: true },
    ]);
    expect(pg.primaryKey).toEqual(['order_id', 'leg_no']);
    const mysql = toJSON(tableSchemaFromDrizzle(mysqlShipments));
    expect(mysql.columns.map((c) => [c.name, c.nullable])).toEqual([
      ['order_id', false],
      ['leg_no', false],
    ]);
    const sqlite = toJSON(tableSchemaFromDrizzle(sqlitePairs));
    expect(sqlite.columns.map((c) => [c.name, c.nullable])).toEqual([
      ['a', true],
      ['b', true],
    ]);
    expect(sqlite.primaryKey).toEqual(['a', 'b']);
  });

  it('maps and refuses columns named after Object.prototype members like any other', () => {
    // No override: the type map is reached for every name, so the interval column named toString is
    // refused (a prototype-chain lookup would have returned Object.prototype.toString as its type).
    expect(() => tableSchemaFromDrizzle(prototypeNames)).toThrow(
      'unmapped column type: table "proto_names", column "toString", source type "PgInterval (dataType string)"',
    );
    // With toString overridden, constructor and __proto__ map through the type map to STRING, and
    // the wire carries a qsType for each.
    const wire = toJSON(
      tableSchemaFromDrizzle(prototypeNames, { overrides: { toString: QsType.STRING } }),
    );
    expect(wire.columns).toEqual([
      { name: 'id', qsType: 'INTEGER', nullable: false },
      { name: '__proto__', qsType: 'STRING', nullable: true },
      { name: 'constructor', qsType: 'STRING', nullable: true },
      { name: 'toString', qsType: 'STRING', nullable: true },
    ]);
    expect(JSON.stringify(wire.columns[1])).toBe(
      '{"name":"__proto__","qsType":"STRING","nullable":true}',
    );
    // An override keyed by a prototype member's name applies: a computed key makes an own property
    // (a literal `__proto__:` key would set the object's prototype instead and name no column).
    const forced = tableSchemaFromDrizzle(prototypeNames, {
      overrides: {
        ['__proto__']: QsType.INTEGER,
        constructor: QsType.JSON,
        toString: QsType.STRING,
      },
    });
    expect(forced.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['__proto__', QsType.INTEGER],
      ['constructor', QsType.JSON],
      ['toString', QsType.STRING],
    ]);
  });

  it('types by the column constructor, not the TypeScript-side type', () => {
    const schema = tableSchemaFromDrizzle(typed);
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['level', QsType.INTEGER],
      ['ratio', QsType.DECIMAL],
      ['seen_at', QsType.DATETIME],
    ]);
  });

  it('reads nullable, primary key and provenance; never sets description', () => {
    const schema = tableSchemaFromDrizzle(orders);
    const byName = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
    expect(byName.customer_id.nullable).toBe(false);
    expect(byName.total.nullable).toBe(true);
    expect(byName.id.nullable).toBe(false);
    expect(schema.columns.every((c) => c.description === undefined)).toBe(true);
    expect(schema.primaryKey).toEqual(['id']);
    expect(schema.provenance).toEqual({ adapter: PACKAGE_NAME, source: 'orders' });
    expect(PACKAGE_NAME).toBe('@cfq/adapter-drizzle');
  });

  it('reads a composite primary key from the table config', () => {
    const schema = tableSchemaFromDrizzle(orderLines);
    expect(schema.primaryKey).toEqual(['order_id', 'line_no']);
  });

  it('qualifies the provenance source with the pg schema', () => {
    expect(tableSchemaFromDrizzle(salesOrders).provenance!.source).toBe('sales.orders');
  });

  it('time columns are refused as time-of-day types and the override wins', () => {
    // QuickSight has no time-of-day type and no measurement record says how a time-only column
    // declared DATETIME ingests, so PgTime is refused with both columnType and dataType named; the
    // overrides map is the remedy.
    let caught: unknown;
    try {
      tableSchemaFromDrizzle(clocks);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnmappedColumnTypeError);
    const err = caught as UnmappedColumnTypeError;
    expect([err.table, err.column, err.ormType]).toEqual([
      'clocks',
      'opens_at',
      'PgTime (dataType string)',
    ]);
    const forced = tableSchemaFromDrizzle(clocks, { overrides: { opens_at: QsType.STRING } });
    expect(forced.columns.find((c) => c.name === 'opens_at')!.qsType).toBe(QsType.STRING);
    // The mysql-core time() builder is the same storage type under another columnType.
    expect(() => tableSchemaFromDrizzle(mysqlClocks)).toThrow(
      'unmapped column type: table "clocks", column "opens_at", source type "MySqlTime (dataType string)"',
    );
  });

  it('uuid columns map to string', () => {
    const schema = tableSchemaFromDrizzle(oddities, {
      overrides: { handle: QsType.STRING, tags: QsType.STRING, span: QsType.STRING },
    });
    expect(schema.columns[0]).toEqual({ name: 'id', qsType: QsType.STRING, nullable: false });
    expect(schema.primaryKey).toEqual(['id']);
  });

  it('refuses custom, array and interval columns naming columnType and dataType', () => {
    const expected: Array<[string, string, string]> = [
      ['handle', 'PgCustomColumn', 'custom'],
      ['tags', 'PgArray', 'array'],
      ['span', 'PgInterval', 'string'],
    ];
    for (const [column, columnType, dataType] of expected) {
      const others = expected.map(([c]) => c).filter((c) => c !== column);
      const overrides = Object.fromEntries(others.map((c) => [c, QsType.STRING]));
      let caught: unknown;
      try {
        tableSchemaFromDrizzle(oddities, { overrides });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(UnmappedColumnTypeError);
      const err = caught as UnmappedColumnTypeError;
      const ormType = `${columnType} (dataType ${dataType})`;
      expect([err.table, err.column, err.ormType]).toEqual(['oddities', column, ormType]);
      expect(err.message).toBe(
        `unmapped column type: table "oddities", column "${column}", source type "${ormType}"`,
      );
    }
    // The first refusal is the first unmappable column in canonical order: handle, span, tags.
    expect(() => tableSchemaFromDrizzle(oddities)).toThrow(/column "handle"/);
  });

  it('accepts refused columns through overrides and refuses an unknown override name', () => {
    const schema = tableSchemaFromDrizzle(oddities, {
      overrides: { handle: QsType.STRING, tags: QsType.STRING, span: QsType.STRING },
    });
    expect(schema.columns.map((c) => c.name)).toEqual(['id', 'handle', 'span', 'tags']);
    // Every unknown key, in code-unit order, comma-separated.
    expect(() => tableSchemaFromDrizzle(orders, { overrides: { nope: QsType.STRING } })).toThrow(
      'overrides name columns that are not in table "orders": nope',
    );
    expect(() =>
      tableSchemaFromDrizzle(orders, { overrides: { zz: QsType.STRING, aa: QsType.STRING } }),
    ).toThrow('not in table "orders": aa, zz');
  });

  it('keys overrides and the refusal by the database name, not the object key', () => {
    // The object key is tagList, the database name is tags. The refusal names tags, an override
    // keyed by tags silences it, and one keyed by the object key is refused as naming no column, so
    // a key spelled after the model never silently fails to apply.
    expect(() =>
      tableSchemaFromDrizzle(oddities, {
        overrides: { handle: QsType.STRING, span: QsType.STRING },
      }),
    ).toThrow(/column "tags"/);
    expect(() =>
      tableSchemaFromDrizzle(oddities, {
        overrides: { handle: QsType.STRING, span: QsType.STRING, tagList: QsType.STRING },
      }),
    ).toThrow('overrides name columns that are not in table "oddities": tagList');
    const forced = tableSchemaFromDrizzle(orders, { overrides: { customer_id: QsType.STRING } });
    expect(forced.columns.find((c) => c.name === 'customer_id')!.qsType).toBe(QsType.STRING);
    expect(() =>
      tableSchemaFromDrizzle(orders, { overrides: { customerId: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "orders": customerId');
  });

  it('rejects an object that is not a drizzle table', () => {
    expect(() => tableSchemaFromDrizzle({} as never)).toThrow(TypeError);
  });

  it('matches the shared golden fixture except for description, which Drizzle cannot carry', () => {
    // Drizzle columns have no comment field, so the golden's `status.description` cannot be
    // produced; the expected tree drops `description` and everything else must match.
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as {
      columns: Array<{ [key: string]: unknown }>;
    };
    const expected = {
      ...golden,
      columns: golden.columns.map(({ description: _dropped, ...c }) => c),
    };
    const { provenance, ...wire } = toJSON(tableSchemaFromDrizzle(inventoryItems));
    expect(provenance).toEqual({ adapter: PACKAGE_NAME, source: 'inventory_items' });
    expect(wire).toEqual(expected);
  });

  it('writes the shared golden byte for byte, with the description Drizzle cannot carry removed', () => {
    // Compare bytes, not a parsed tree. The golden is the compact form JSON.stringify emits (no
    // indent, no trailing newline), so the one description it holds is the exact substring below;
    // the control asserts the substring is there before it is removed. That description is a
    // seven-part text (Lifecycle, U+00A0 raw in the file, state, the form feed as its short form,
    // U+001F as the lowercase escape, U+2028 raw, ACTIVE,RETIRED). It is read here from the parsed
    // golden's status.description and re-serialized with JSON.stringify, the writer under test, so
    // the substring is never typed by hand and follows the golden's text. The assertions on it
    // measure the escape rule on the substring (the lowercase escape, assembled from a backslash and
    // the text u001f so no backslash-u sequence sits in this source, the form feed's short form, the
    // raw no-break space and the raw separator), while the output itself holds no description and
    // therefore no backslash-u at all. provenance is an optional member of TableSchemaJson, so it is
    // compared whole rather than dereferenced.
    const golden = readFileSync(GOLDEN, 'utf8');
    const description = (
      JSON.parse(golden) as { columns: Array<{ name: string; description?: string }> }
    ).columns.find((c) => c.name === 'status')!.description!;
    const dropped = ',"description":' + JSON.stringify(description);
    expect(golden.includes(dropped)).toBe(true);
    expect(dropped.includes('\\' + 'u001f')).toBe(true);
    expect(dropped.includes('\\' + 'f')).toBe(true);
    expect(dropped.includes(String.fromCharCode(0xa0))).toBe(true);
    expect(dropped.includes(String.fromCharCode(0x2028))).toBe(true);
    const { provenance, ...wire } = toJSON(tableSchemaFromDrizzle(inventoryItems));
    expect(provenance).toEqual({ adapter: PACKAGE_NAME, source: 'inventory_items' });
    const out = Buffer.from(JSON.stringify(wire), 'utf8');
    expect(out.includes(Buffer.from('ﬁll_pct', 'utf8'))).toBe(true);
    expect(out.includes('\\u')).toBe(false);
    expect(out.equals(Buffer.from(golden.replace(dropped, ''), 'utf8'))).toBe(true);
  });
});

describe('tableSchemaFromDrizzle (mysql-core and sqlite-core)', () => {
  it('maps a mysql table', () => {
    const schema = tableSchemaFromDrizzle(mysqlOrders);
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['amount', QsType.DECIMAL],
      ['placed_at', QsType.DATETIME],
    ]);
    expect(schema.primaryKey).toEqual(['id']);
  });

  it('refuses unsigned 64-bit mysql columns and serial(), and maps a smaller unsigned one', () => {
    // BIGINT UNSIGNED overflows QuickSight's signed 64-bit INTEGER, so a 64-bit column carrying its
    // unsigned flag (either bigint builder) and serial() are refused with the flag named in the
    // source type; the flag on int() changes nothing and a signed bigint maps. The remedy is an
    // override (DECIMAL for a column the user knows fits), never a silent INTEGER. Canonical order:
    // id, r53, reading, signed, small, ticket (the digit 5, 0x35, sorts before the letter e, 0x65).
    expect(() => tableSchemaFromDrizzle(mysqlMeters)).toThrow(
      'unmapped column type: table "meters", column "r53", source type "MySqlBigInt53 (dataType number, unsigned)"',
    );
    expect(() =>
      tableSchemaFromDrizzle(mysqlMeters, { overrides: { r53: QsType.DECIMAL } }),
    ).toThrow(
      'unmapped column type: table "meters", column "reading", source type "MySqlBigInt64 (dataType bigint, unsigned)"',
    );
    expect(() =>
      tableSchemaFromDrizzle(mysqlMeters, {
        overrides: { r53: QsType.DECIMAL, reading: QsType.DECIMAL },
      }),
    ).toThrow(
      'unmapped column type: table "meters", column "ticket", source type "MySqlSerial (dataType number)"',
    );
    const forced = tableSchemaFromDrizzle(mysqlMeters, {
      overrides: { r53: QsType.DECIMAL, reading: QsType.DECIMAL, ticket: QsType.DECIMAL },
    });
    expect(forced.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['r53', QsType.DECIMAL],
      ['reading', QsType.DECIMAL],
      ['signed', QsType.INTEGER],
      ['small', QsType.INTEGER],
      ['ticket', QsType.DECIMAL],
    ]);
  });

  it('reads the 64-bit mysql unsigned flag as a boolean or refuses', () => {
    // The flag decides between INTEGER and a refusal, so it is read only as a real boolean: the
    // public `unsigned` member first where a drizzle release declares one, else the runtime
    // config.unsigned the 0.45 bigint builders set; a 64-bit column that carries neither is refused
    // naming the column and the installed drizzle-orm version, never mapped to INTEGER on a guess.
    const facts = (extra: object): ColumnFacts =>
      ({
        name: 'reading',
        notNull: false,
        primary: false,
        columnType: 'MySqlBigInt64',
        dataType: 'bigint',
        ...extra,
      }) as unknown as ColumnFacts;
    expect(qsTypeForColumn('meters', facts({ config: { unsigned: false } }))).toBe(QsType.INTEGER);
    expect(() => qsTypeForColumn('meters', facts({ config: { unsigned: true } }))).toThrow(
      'unmapped column type: table "meters", column "reading", source type "MySqlBigInt64 (dataType bigint, unsigned)"',
    );
    // The public member wins over the config when both are present.
    expect(() =>
      qsTypeForColumn('meters', facts({ unsigned: true, config: { unsigned: false } })),
    ).toThrow(/source type "MySqlBigInt64 \(dataType bigint, unsigned\)"/);
    expect(qsTypeForColumn('meters', facts({ unsigned: false, config: { unsigned: true } }))).toBe(
      QsType.INTEGER,
    );
    // Absent, or present but not a boolean: refused, naming the version.
    const version = installedDrizzleVersion();
    const pinned = (
      JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
        devDependencies: Record<string, string>;
      }
    ).devDependencies['drizzle-orm'];
    expect(version).toBe(pinned);
    for (const extra of [{}, { config: {} }, { config: { unsigned: 'true' } }, { unsigned: 1 }]) {
      let caught: unknown;
      try {
        qsTypeForColumn('meters', facts(extra));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(UnmappedColumnTypeError);
      const err = caught as UnmappedColumnTypeError;
      expect([err.table, err.column]).toEqual(['meters', 'reading']);
      expect(err.ormType).toContain(
        `the installed drizzle-orm ${version} exposes no boolean unsigned flag`,
      );
      expect(err.message).toContain('column "reading"');
    }
    // A 32-bit column never consults the flag, so an absent flag changes nothing there.
    expect(qsTypeForColumn('meters', facts({ columnType: 'MySqlInt', dataType: 'number' }))).toBe(
      QsType.INTEGER,
    );
    // The real 0.45.4 columns: the builders set config.unsigned, so the table-level rows above hold
    // for the same reason (the signed bigint reads false, not absent).
    expect(
      tableSchemaFromDrizzle(mysqlMeters, {
        overrides: { r53: QsType.DECIMAL, reading: QsType.DECIMAL, ticket: QsType.DECIMAL },
      }).columns.find((c) => c.name === 'signed')!.qsType,
    ).toBe(QsType.INTEGER);
  });

  it('maps sqlite integer modes and refuses json-in-text', () => {
    // The stated exception: integer({ mode: 'timestamp' }) and { mode: 'timestamp_ms' } are both
    // the SQLiteTimestamp class and are declared DATETIME with one declaration although the stored
    // value is an INTEGER (epoch seconds or milliseconds); { mode: 'boolean' } is SQLiteBoolean,
    // declared BOOLEAN over a stored 0/1. text({ mode: 'json' }) is SQLiteTextJson and is refused.
    const schema = tableSchemaFromDrizzle(sqliteEvents, { overrides: { payload: QsType.JSON } });
    // Canonical order: id (primary key), then at, at_ms, flag, payload.
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['at', QsType.DATETIME],
      ['at_ms', QsType.DATETIME],
      ['flag', QsType.BOOLEAN],
      ['payload', QsType.JSON],
    ]);
    expect(() => tableSchemaFromDrizzle(sqliteEvents)).toThrow(UnmappedColumnTypeError);
    expect(() => tableSchemaFromDrizzle(sqliteEvents)).toThrow(
      /source type "SQLiteTextJson \(dataType json\)"/,
    );
  });
});

describe('toJSON', () => {
  it('emits the wire form', () => {
    const wire = toJSON(tableSchemaFromDrizzle(orderLines));
    expect(wire).toEqual({
      name: 'order_lines',
      columns: [
        { name: 'order_id', qsType: 'INTEGER', nullable: false },
        { name: 'line_no', qsType: 'INTEGER', nullable: false },
      ],
      primaryKey: ['order_id', 'line_no'],
      provenance: { adapter: '@cfq/adapter-drizzle', source: 'order_lines' },
    });
  });
});
