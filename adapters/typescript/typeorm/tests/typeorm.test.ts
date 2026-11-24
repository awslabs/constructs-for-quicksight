// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QsType } from '@cfq/core';
import {
  ChildEntity,
  Column,
  DataSource,
  Entity,
  JoinColumn,
  JoinTable,
  ManyToMany,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  TableInheritance,
  VirtualColumn,
  type EntityMetadata,
} from 'typeorm';
import { ConnectionMetadataBuilder } from 'typeorm/connection/ConnectionMetadataBuilder';
import { PACKAGE_NAME, tableSchemaFromTypeOrm, toJSON, UnmappedColumnTypeError } from '../src';

// adapters/typescript/typeorm/tests -> adapters/testdata/expected/inventory_item.json
const GOLDEN = join(__dirname, '..', '..', '..', 'testdata', 'expected', 'inventory_item.json');

@Entity({ name: 'orders' })
class Order {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'customer_id', type: 'bigint', comment: 'FK to customers' })
  customerId!: string;

  @Column({ type: 'numeric', precision: 12, scale: 2, nullable: true })
  total!: string | null;

  @Column({ type: 'enum', enum: ['new', 'paid'] })
  status!: string;

  @Column({ name: 'placed_at', type: 'timestamptz' })
  placedAt!: Date;

  @Column({ name: 'shipped_on', type: 'date', nullable: true })
  shippedOn!: string | null;

  @Column({ type: 'boolean', default: false })
  paid!: boolean;

  // An empty comment is no description.
  @Column({ type: 'text', nullable: true, comment: '' })
  note!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  attributes!: unknown;

  // No type: ColumnMetadata.type is the Number constructor; normalizeType gives 'integer'.
  @Column()
  count!: number;

  // No type: the Date constructor; normalizeType gives 'timestamp without time zone'.
  @Column()
  seenAt!: Date;

  // A @VirtualColumn sets isVirtualProperty.
  @VirtualColumn({ query: () => 'SELECT 1' })
  lineCount!: number;
}

@Entity({ name: 'order_lines' })
class OrderLine {
  @PrimaryColumn({ name: 'order_id', type: 'int' })
  orderId!: number;

  @PrimaryColumn({ name: 'line_no', type: 'int' })
  lineNo!: number;

  @ManyToOne(() => Order)
  @JoinColumn({ name: 'order_id' })
  order!: Order;
}

@Entity({ name: 'customers' })
class Customer {
  @PrimaryGeneratedColumn()
  id!: number;
}

@Entity({ name: 'tags' })
class Tag {
  @PrimaryColumn({ type: 'int' })
  id!: number;
}

// The usual way to write a relation: no @Column and no @JoinColumn for the key. TypeORM synthesizes
// the foreign-key column customerId itself (RelationJoinColumnBuilder, mode "virtual", so isVirtual
// is true), and it is a column of the table. The @ManyToMany gives a junction entity, shipment_tags,
// whose two key columns are synthesized the same way (JunctionEntityMetadataBuilder).
@Entity({ name: 'shipments' })
class Shipment {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  @ManyToOne(() => Customer)
  customer!: Customer;

  @ManyToMany(() => Tag)
  @JoinTable({
    name: 'shipment_tags',
    joinColumn: { name: 'shipment_id' },
    inverseJoinColumn: { name: 'tag_id' },
  })
  tags!: Tag[];
}

// Single-table inheritance: the discriminator column kind is synthesized by TypeORM (isVirtual and
// isDiscriminator) and is a column of the parent's table, as are the children's own columns.
@Entity({ name: 'vehicles' })
@TableInheritance({ column: { type: 'varchar', name: 'kind' } })
class Vehicle {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  @Column({ type: 'varchar' })
  label!: string;
}

@ChildEntity('car')
class Car extends Vehicle {
  @Column({ type: 'int' })
  doors!: number;
}

// Column names that are also members of Object.prototype. A lookup that reads overrides as a plain
// object property would find the inherited function for constructor and Object.prototype for
// __proto__, so these two pin the own-property read.
@Entity({ name: 'prototypes' })
class Prototype {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  @Column({ name: 'constructor', type: 'varchar' })
  ctor!: string;

  @Column({ name: '__proto__', type: 'varchar' })
  proto!: string;
}

// rawPayload's database name is payload_bytes: the property and the storage name differ on purpose,
// so the refusal and the overrides key are proven to be the database name. blob is a simple-json:
// the postgres driver normalizes it to text, the column it is stored in, so it maps to STRING; only
// a metadata with no connection sees 'simple-json'.
@Entity({ name: 'oddities', schema: 'lab' })
class Oddity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'payload_bytes', type: 'bytea' })
  rawPayload!: Buffer;

  @Column('int', { array: true })
  tags!: number[];

  @Column({ type: 'simple-json' })
  blob!: unknown;

  @Column({ type: 'interval' })
  span!: string;
}

// Every property below is declared as string; the storage type decides, a transformer (TypeORM's
// converter) included. The property's TypeScript type is never read.
@Entity({ name: 'converted' })
class Converted {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  @Column({ type: 'bigint' })
  big!: string;

  @Column({
    type: 'int',
    transformer: { to: (v: string) => Number(v), from: (v: number) => String(v) },
  })
  level!: string;

  @Column({ type: 'numeric', precision: 5, scale: 2 })
  ratio!: string;

  @Column({ type: 'uuid' })
  token!: string;
}

// Time-of-day storage types are refused. The postgres driver may normalize timetz and time to
// their long spellings; the test admits the driver's spelling and the short one, anchored at both
// ends (never a bare prefix, which would admit timestamp).
@Entity({ name: 'clocks' })
class Clock {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  @Column({ name: 'opens_at', type: 'time', nullable: true })
  opensAt!: string | null;

  @Column({ name: 'ends_at', type: 'timetz', nullable: true })
  endsAt!: string | null;
}

// ColumnMetadata.unsigned on a 64-bit type is part of the storage type and is refused; on a 32-bit
// type it changes nothing, and a signed bigint maps. The bigint, int8 and int64 spellings are
// refused only with the flag. The name unsigned big int declares unsignedness itself, so it is
// refused whether or not the flag is set; the flagged column below keeps its refusal message
// byte for byte, and the bare column is covered in typemaps.test.ts.
@Entity({ name: 'meters' })
class Meter {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  @Column({ type: 'bigint', unsigned: true })
  reading!: string;

  @Column({ type: 'int64', unsigned: true })
  reading64!: string;

  @Column({ type: 'int8', unsigned: true })
  reading8!: string;

  @Column({ type: 'unsigned big int', unsigned: true })
  readingSqlite!: string;

  @Column({ type: 'int', unsigned: true })
  small!: number;

  @Column({ type: 'bigint' })
  signedBig!: string;
}

// The golden's status description, read from the parsed golden at module load and never typed
// here, so the fixture cannot drift from the file. The text is seven parts in order: the word
// Lifecycle, the no-break space U+00A0, the word state, the form feed U+000C, the control
// character U+001F, the line separator U+2028, then ACTIVE,RETIRED.
const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as {
  columns: Array<{ name: string; description?: string }>;
};
const GOLDEN_DESCRIPTION: string = golden.columns.find((c) => c.name === 'status')!.description!;

// The fixture behind adapters/testdata/expected/inventory_item.json, declared in a scrambled
// order so that a declaration-order emitter fails the golden comparison. Zone (mixed case), the
// ligature column (its name begins with U+FB01) and the emoji column (its name begins with U+1F4E6)
// are database names through @Column({ name }) on ASCII properties, so the adapter must emit the
// database name, not the property name; a case-folding, locale or code-point sort fails too
// (UTF-16 order puts the emoji column before the ligature column).
@Entity({ name: 'inventory_items' })
class InventoryItem {
  @Column({ name: 'weight_kg', type: 'double precision', nullable: true })
  weightKg!: number | null;

  @Column({ name: 'ﬁll_pct', type: 'double precision', nullable: true })
  fillPct!: number | null;

  @Column({ type: 'varchar' })
  sku!: string;

  @PrimaryColumn({ type: 'int' })
  id!: number;

  @Column({ name: 'unit_price', type: 'numeric', precision: 18, scale: 2 })
  unitPrice!: string;

  @Column({ type: 'enum', enum: ['ACTIVE', 'RETIRED'], comment: GOLDEN_DESCRIPTION })
  status!: string;

  @Column({ name: 'received_at', type: 'timestamptz' })
  receivedAt!: Date;

  @Column({ name: '📦_count', type: 'int', nullable: true })
  packageCount!: number | null;

  @Column({ name: 'Zone', type: 'varchar' })
  zone!: string;

  @Column({ name: 'in_stock', type: 'boolean' })
  inStock!: boolean;

  @Column({ name: 'quantity_on_hand', type: 'int' })
  quantityOnHand!: number;
}

// A boolean column is decided from the decorator's value before the driver normalizes it: the
// mysql driver normalizes Boolean, 'boolean' and 'bool' to tinyint (MySQL's BOOLEAN is
// TINYINT(1)) and the mssql driver to bit, which the type map would read as INTEGER and as a
// refusal. level is a tinyint the user wrote: not a declared boolean, so it stays INTEGER under
// both drivers.
@Entity({ name: 'flags' })
class Flags {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  // The Boolean constructor.
  @Column()
  on!: boolean;

  @Column({ type: 'boolean' })
  off!: boolean;

  @Column({ type: 'bool' })
  maybe!: boolean;

  @Column({ type: 'tinyint' })
  level!: number;
}

const entities = [
  Order,
  OrderLine,
  Oddity,
  Converted,
  Clock,
  Meter,
  InventoryItem,
  Flags,
  Customer,
  Tag,
  Shipment,
  Vehicle,
  Car,
  Prototype,
];
const metas = new Map<string, EntityMetadata>();
const mysqlMetas = new Map<string, EntityMetadata>();

beforeAll(async () => {
  // Metadata only: the DataSources are constructed, never initialized, so no connection is made.
  // The builder returns the junction entities it synthesizes beside the declared ones; every
  // metadata is keyed by its name (a junction's name is its table name).
  const ds = new DataSource({ type: 'postgres', entities });
  for (const m of await new ConnectionMetadataBuilder(ds).buildEntityMetadatas(entities)) {
    metas.set(m.name, m);
  }
  // The one mysql DataSource, for the boolean normalization (its driver's constructor loads mysql2).
  const mysql = new DataSource({ type: 'mysql', entities: [Flags] });
  for (const m of await new ConnectionMetadataBuilder(mysql).buildEntityMetadatas([Flags])) {
    mysqlMetas.set(m.name, m);
  }
});

const meta = (name: string): EntityMetadata => metas.get(name)!;

describe('tableSchemaFromTypeOrm', () => {
  it('maps columns by database name in canonical order', () => {
    // Primary key first, then the rest sorted by ordinal string comparison (so seenAt, with its
    // capital A, sorts between placed_at and shipped_on by UTF-16 code unit, not alphabetically).
    const schema = tableSchemaFromTypeOrm(meta('Order'));
    expect(schema.name).toBe('orders');
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['attributes', QsType.JSON],
      ['count', QsType.INTEGER],
      ['customer_id', QsType.INTEGER],
      ['note', QsType.STRING],
      ['paid', QsType.BOOLEAN],
      ['placed_at', QsType.DATETIME],
      ['seenAt', QsType.DATETIME],
      ['shipped_on', QsType.DATETIME],
      ['status', QsType.STRING],
      ['total', QsType.DECIMAL],
    ]);
  });

  it('reads the storage type through driver.normalizeType; ColumnMetadata.type is the decorator value', () => {
    // buildEntityMetadatas normalizes nothing. An untyped @Column() keeps the reflected constructor
    // in ColumnMetadata.type; the storage string is the driver's, read through the DataSource the
    // metadata carries as `connection`. The adapter maps count to INTEGER and seenAt to DATETIME
    // (the first test) only through that read: a map keyed on ColumnMetadata.type would see Number
    // and refuse count.
    const m = meta('Order');
    const count = m.columns.find((c) => c.propertyName === 'count')!;
    const seenAt = m.columns.find((c) => c.propertyName === 'seenAt')!;
    expect(count.type).toBe(Number);
    expect(seenAt.type).toBe(Date);
    expect(m.connection.driver.normalizeType(count)).toBe('integer');
    expect(m.connection.driver.normalizeType(seenAt)).toBe('timestamp without time zone');
  });

  it('decides a boolean column from the decorator value before the driver normalizes it', () => {
    // The postgres driver normalizes the three boolean spellings to 'boolean', which the type map
    // accepts anyway; the mysql driver normalizes them to 'tinyint', which the type map reads as
    // INTEGER, so the adapter must decide BOOLEAN from ColumnMetadata.type (the decorator's value)
    // before storageTypeOf runs. The normalization is measured first, so a driver release that
    // stops folding booleans turns this comment stale here. level, a tinyint the user wrote, is
    // not a declared boolean and stays INTEGER under both drivers. Canonical order: id, level,
    // maybe, off, on. (The mssql driver gives 'bit' for the same three; no mssql package is
    // installed, so that arm is stated in the README and not measured.)
    const pg = meta('Flags');
    const my = mysqlMetas.get('Flags')!;
    for (const property of ['on', 'off', 'maybe']) {
      const pgColumn = pg.columns.find((c) => c.propertyName === property)!;
      const myColumn = my.columns.find((c) => c.propertyName === property)!;
      expect(pg.connection.driver.normalizeType(pgColumn)).toBe('boolean');
      expect(my.connection.driver.normalizeType(myColumn)).toBe('tinyint');
    }
    const level = my.columns.find((c) => c.propertyName === 'level')!;
    expect(my.connection.driver.normalizeType(level)).toBe('tinyint');
    const expected = [
      ['id', QsType.INTEGER],
      ['level', QsType.INTEGER],
      ['maybe', QsType.BOOLEAN],
      ['off', QsType.BOOLEAN],
      ['on', QsType.BOOLEAN],
    ];
    expect(tableSchemaFromTypeOrm(pg).columns.map((c) => [c.name, c.qsType])).toEqual(expected);
    expect(tableSchemaFromTypeOrm(my).columns.map((c) => [c.name, c.qsType])).toEqual(expected);
  });

  it('types by the resolved ColumnMetadata.type, never the property type', () => {
    const schema = tableSchemaFromTypeOrm(meta('Converted'));
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['big', QsType.INTEGER],
      ['level', QsType.INTEGER],
      ['ratio', QsType.DECIMAL],
      ['token', QsType.STRING],
    ]);
  });

  it('reads nullable, comment, primary key and provenance', () => {
    const schema = tableSchemaFromTypeOrm(meta('Order'));
    const byName = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
    expect(byName.customer_id.nullable).toBe(false);
    expect(byName.customer_id.description).toBe('FK to customers');
    expect(byName.total.nullable).toBe(true);
    expect(byName.total.description).toBeUndefined();
    // note's comment is '' and is no description; the wire form carries no "description":"".
    expect(byName.note.description).toBeUndefined();
    expect(JSON.stringify(toJSON(schema))).not.toContain('"description":""');
    expect(schema.primaryKey).toEqual(['id']);
    expect(schema.provenance).toEqual({ adapter: PACKAGE_NAME, source: 'orders' });
    expect(PACKAGE_NAME).toBe('@cfq/adapter-typeorm');
  });

  it('skips a @VirtualColumn and keeps an explicit relation join column', () => {
    // A @VirtualColumn is isVirtualProperty: a property with no column in the table, which TypeORM's
    // own table builder leaves out on that flag alone. The adapter drops it and nothing else.
    // isVirtual is a different flag (a column with no entity property; the next three tests), so a
    // filter on isVirtual alone would keep lineCount and refuse its Number type: lineCount is pinned
    // on both flags. OrderLine declares its join column itself, so no synthesized column exists.
    const lineCount = meta('Order').columns.find((c) => c.propertyName === 'lineCount')!;
    expect(lineCount.isVirtualProperty).toBe(true);
    expect(lineCount.isVirtual).toBe(false);
    const virtual = meta('Order').columns.filter((c) => c.isVirtual || c.isVirtualProperty);
    expect(virtual.map((c) => c.propertyName)).toEqual(['lineCount']);
    const orders = tableSchemaFromTypeOrm(meta('Order'));
    expect(orders.columns.find((c) => c.name === 'lineCount')).toBeUndefined();
    const lines = tableSchemaFromTypeOrm(meta('OrderLine'));
    expect(lines.columns.map((c) => c.name)).toEqual(['order_id', 'line_no']);
    expect(lines.primaryKey).toEqual(['order_id', 'line_no']);
  });

  it('keeps the foreign-key column TypeORM synthesizes for an implicit @ManyToOne', () => {
    // With no @Column and no @JoinColumn, the key column customerId exists only as the column
    // RelationJoinColumnBuilder makes, flagged isVirtual (no entity property) and not
    // isVirtualProperty. It is a column of the table, so it is in the schema, typed through the
    // referenced column (a generated Number key, integer under the postgres driver).
    const customerId = meta('Shipment').columns.find((c) => c.databaseName === 'customerId')!;
    expect(customerId.isVirtual).toBe(true);
    expect(customerId.isVirtualProperty).toBe(false);
    const schema = tableSchemaFromTypeOrm(meta('Shipment'));
    expect(schema.columns.map((c) => [c.name, c.qsType, c.nullable])).toEqual([
      ['id', QsType.INTEGER, false],
      ['customerId', QsType.INTEGER, true],
    ]);
    expect(schema.primaryKey).toEqual(['id']);
  });

  it('maps a @ManyToMany junction entity with both key columns and a matching primary key', () => {
    // Every column of the junction entity is synthesized (isVirtual). Both are in the schema, and
    // the primary key names columns the schema holds: it is built from the kept columns, so a
    // schema can never carry a key naming a column it dropped.
    const junction = metas.get('shipment_tags')!;
    expect(junction).toBeDefined();
    expect(junction.columns.every((c) => c.isVirtual && !c.isVirtualProperty)).toBe(true);
    const schema = tableSchemaFromTypeOrm(junction);
    expect(schema.name).toBe('shipment_tags');
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['shipment_id', QsType.INTEGER],
      ['tag_id', QsType.INTEGER],
    ]);
    expect(schema.primaryKey).toEqual(['shipment_id', 'tag_id']);
    for (const key of schema.primaryKey!) {
      expect(schema.columns.some((c) => c.name === key)).toBe(true);
    }
  });

  it('keeps the discriminator column of a single-table-inheritance parent', () => {
    // The discriminator is synthesized (isVirtual, isDiscriminator) and is a column of the table;
    // the child's own column is in the parent's table too. Canonical order: id, doors, kind, label.
    const kind = meta('Vehicle').columns.find((c) => c.databaseName === 'kind')!;
    expect(kind.isVirtual).toBe(true);
    expect(kind.isDiscriminator).toBe(true);
    expect(kind.isVirtualProperty).toBe(false);
    const schema = tableSchemaFromTypeOrm(meta('Vehicle'));
    expect(schema.name).toBe('vehicles');
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['doors', QsType.INTEGER],
      ['kind', QsType.STRING],
      ['label', QsType.STRING],
    ]);
    expect(schema.columns.find((c) => c.name === 'kind')!.nullable).toBe(false);
  });

  it('types a column named constructor or __proto__ from the type map when no override names it', () => {
    // overrides is read as own properties only. A plain property read would find
    // Object.prototype.constructor (a function, which JSON.stringify drops, so the wire form would
    // lose qsType) and Object.prototype for __proto__ (written as "qsType":{}).
    const schema = tableSchemaFromTypeOrm(meta('Prototype'));
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['__proto__', QsType.STRING],
      ['constructor', QsType.STRING],
    ]);
    const wire = JSON.stringify(toJSON(schema));
    expect(wire).toContain('{"name":"constructor","qsType":"STRING","nullable":false}');
    expect(wire).toContain('{"name":"__proto__","qsType":"STRING","nullable":false}');
    expect(wire).not.toContain('"qsType":{}');
  });

  it('applies an override keyed constructor or __proto__ and refuses one naming no such column', () => {
    // The computed key form makes __proto__ an own property of the literal (the plain form would set
    // the literal's prototype instead and name no column).
    const forced = tableSchemaFromTypeOrm(meta('Prototype'), {
      overrides: { constructor: QsType.JSON, ['__proto__']: QsType.DATETIME },
    });
    expect(forced.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['__proto__', QsType.DATETIME],
      ['constructor', QsType.JSON],
    ]);
    expect(() =>
      tableSchemaFromTypeOrm(meta('Order'), { overrides: { constructor: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "orders": constructor');
  });

  it('time columns are refused as time-of-day types and the override wins', () => {
    // QuickSight has no time-of-day type and no measurement record says how a time-only column
    // declared DATETIME ingests, so the four time spellings are refused with the resolved type
    // named; the overrides map is the remedy. Canonical order visits ends_at before opens_at. The
    // postgres driver may normalize timetz to its long spelling and time to "time without time
    // zone", so each match admits the driver's spelling and the short one, anchored at both ends:
    // never a bare prefix, which would also admit timestamp.
    expect(() => tableSchemaFromTypeOrm(meta('Clock'))).toThrow(
      /^unmapped column type: table "clocks", column "ends_at", source type "time(tz| with time zone)"$/,
    );
    expect(() =>
      tableSchemaFromTypeOrm(meta('Clock'), { overrides: { ends_at: QsType.STRING } }),
    ).toThrow(
      /^unmapped column type: table "clocks", column "opens_at", source type "time( without time zone)?"$/,
    );
    const forced = tableSchemaFromTypeOrm(meta('Clock'), {
      overrides: { ends_at: QsType.STRING, opens_at: QsType.DATETIME },
    });
    expect(forced.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['ends_at', QsType.STRING],
      ['opens_at', QsType.DATETIME],
    ]);
  });

  it('refuses an unsigned 64-bit column and maps a smaller unsigned one', () => {
    // bigint with unsigned: true is BIGINT UNSIGNED and overflows QuickSight's signed 64-bit
    // INTEGER, so it is refused with the flag named; int with unsigned: true fits and a signed
    // bigint maps. The remedy is an override (DECIMAL for a column the user knows fits), never a
    // silent INTEGER. Canonical order: id, reading, reading64, reading8, readingSqlite, signedBig,
    // small ('6' 0x36 < '8' 0x38 < 'S' 0x53).
    expect(() => tableSchemaFromTypeOrm(meta('Meter'))).toThrow(
      'unmapped column type: table "meters", column "reading", source type "bigint (unsigned)"',
    );
    const other64 = {
      reading64: QsType.DECIMAL,
      reading8: QsType.DECIMAL,
      readingSqlite: QsType.DECIMAL,
    };
    const forced = tableSchemaFromTypeOrm(meta('Meter'), {
      overrides: { reading: QsType.DECIMAL, ...other64 },
    });
    expect(forced.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['reading', QsType.DECIMAL],
      ['reading64', QsType.DECIMAL],
      ['reading8', QsType.DECIMAL],
      ['readingSqlite', QsType.DECIMAL],
      ['signedBig', QsType.INTEGER],
      ['small', QsType.INTEGER],
    ]);
  });

  it('refuses every 64-bit spelling that carries the unsigned flag', () => {
    // Each of the four 64-bit spellings is pinned with the flag: with the earlier ones
    // overridden, the next refusal in canonical order names the next spelling. The postgres driver
    // normalizes int8 to bigint (reading8 therefore reads bigint (unsigned)); int64 and unsigned
    // big int are left as written. If the driver keeps int8, the expected string becomes int8
    // (unsigned); read the metadata, do not loosen the match.
    expect(() =>
      tableSchemaFromTypeOrm(meta('Meter'), { overrides: { reading: QsType.DECIMAL } }),
    ).toThrow(
      'unmapped column type: table "meters", column "reading64", source type "int64 (unsigned)"',
    );
    expect(() =>
      tableSchemaFromTypeOrm(meta('Meter'), {
        overrides: { reading: QsType.DECIMAL, reading64: QsType.DECIMAL },
      }),
    ).toThrow(
      'unmapped column type: table "meters", column "reading8", source type "bigint (unsigned)"',
    );
    expect(() =>
      tableSchemaFromTypeOrm(meta('Meter'), {
        overrides: {
          reading: QsType.DECIMAL,
          reading64: QsType.DECIMAL,
          reading8: QsType.DECIMAL,
        },
      }),
    ).toThrow(
      'unmapped column type: table "meters", column "readingSqlite", source type "unsigned big int (unsigned)"',
    );
  });

  it('qualifies the provenance source with the schema', () => {
    const schema = tableSchemaFromTypeOrm(meta('Oddity'), {
      overrides: { payload_bytes: QsType.STRING, tags: QsType.STRING, span: QsType.STRING },
    });
    expect(schema.provenance!.source).toBe('lab.oddities');
    expect(schema.name).toBe('oddities');
    // Canonical order: id (primary key), then blob, payload_bytes, span, tags.
    expect(schema.columns.map((c) => c.name)).toEqual([
      'id',
      'blob',
      'payload_bytes',
      'span',
      'tags',
    ]);
  });

  it('uuid columns map to string; a simple-json maps to STRING through its text storage type and the override wins', () => {
    // The postgres driver normalizes simple-json to text, the column it is stored in, so blob
    // needs no override and is STRING; a caller who wants JSON says so.
    const schema = tableSchemaFromTypeOrm(meta('Oddity'), {
      overrides: { payload_bytes: QsType.STRING, tags: QsType.STRING, span: QsType.STRING },
    });
    expect(schema.columns[0]).toEqual({ name: 'id', qsType: QsType.STRING, nullable: false });
    expect(schema.columns[1]).toEqual({ name: 'blob', qsType: QsType.STRING, nullable: false });
    const asJson = tableSchemaFromTypeOrm(meta('Oddity'), {
      overrides: {
        payload_bytes: QsType.STRING,
        tags: QsType.STRING,
        span: QsType.STRING,
        blob: QsType.JSON,
      },
    });
    expect(asJson.columns[1].qsType).toBe(QsType.JSON);
  });

  it('refuses bytea, arrays and interval with the storage type named', () => {
    // Each refused column's ORM type is the driver's storage string: int normalizes to integer
    // (tags reads integer[], the adapter's own [] for isArray), bytea and interval are unchanged.
    // simple-json is not in this list: it normalizes to text and maps (the test above).
    const expected: Array<[string, string]> = [
      ['payload_bytes', 'bytea'],
      ['tags', 'integer[]'],
      ['span', 'interval'],
    ];
    for (const [column, ormType] of expected) {
      const others = expected.map(([c]) => c).filter((c) => c !== column);
      const overrides = Object.fromEntries(others.map((c) => [c, QsType.STRING]));
      let caught: unknown;
      try {
        tableSchemaFromTypeOrm(meta('Oddity'), { overrides });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(UnmappedColumnTypeError);
      const err = caught as UnmappedColumnTypeError;
      expect([err.table, err.column, err.ormType]).toEqual(['oddities', column, ormType]);
      expect(err.message).toBe(
        `unmapped column type: table "oddities", column "${column}", source type "${ormType}"`,
      );
    }
    // The first refusal is the first unmappable column in canonical order: blob maps, so
    // payload_bytes, then span, tags.
    expect(() => tableSchemaFromTypeOrm(meta('Oddity'))).toThrow(/column "payload_bytes"/);
  });

  it('refuses an override naming no column', () => {
    // Every unknown key, in code-unit order, comma-separated.
    expect(() =>
      tableSchemaFromTypeOrm(meta('Order'), { overrides: { nope: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "orders": nope');
    expect(() =>
      tableSchemaFromTypeOrm(meta('Order'), {
        overrides: { zz: QsType.STRING, aa: QsType.STRING },
      }),
    ).toThrow('not in table "orders": aa, zz');
  });

  it('keys overrides and the refusal by databaseName, not propertyName', () => {
    // The property is rawPayload, the database name is payload_bytes. The refusal names
    // payload_bytes, an override keyed by payload_bytes silences it, and one keyed by the property
    // name is refused as naming no column, so a key spelled after the entity never silently fails
    // to apply.
    expect(() =>
      tableSchemaFromTypeOrm(meta('Oddity'), {
        overrides: { tags: QsType.STRING, span: QsType.STRING },
      }),
    ).toThrow(/column "payload_bytes"/);
    expect(() =>
      tableSchemaFromTypeOrm(meta('Oddity'), {
        overrides: { tags: QsType.STRING, span: QsType.STRING, rawPayload: QsType.STRING },
      }),
    ).toThrow('overrides name columns that are not in table "oddities": rawPayload');
    const forced = tableSchemaFromTypeOrm(meta('Order'), {
      overrides: { customer_id: QsType.STRING },
    });
    expect(forced.columns.find((c) => c.name === 'customer_id')!.qsType).toBe(QsType.STRING);
    expect(() =>
      tableSchemaFromTypeOrm(meta('Order'), { overrides: { customerId: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "orders": customerId');
  });

  it('matches the shared golden fixture', () => {
    const { provenance, ...wire } = toJSON(tableSchemaFromTypeOrm(meta('InventoryItem')));
    expect(provenance).toEqual({ adapter: PACKAGE_NAME, source: 'inventory_items' });
    expect(wire).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
  });

  it('writes the shared golden byte for byte', () => {
    // Compare bytes, not a parsed tree, so a writer that escaped the two non-ASCII names fails.
    // The golden is the compact form JSON.stringify emits: no indent, no trailing newline. Its
    // description holds U+00A0, U+000C, U+001F and U+2028, so the one escape rule is measured here
    // on all four: the control is the only backslash-u in the output, written with lowercase hex
    // (assembled from two halves so no backslash-u sequence sits in this source), the form feed is
    // its two-character short form, and the no-break space and the separator are raw. provenance
    // is an optional member of TableSchemaJson, so it is compared whole rather than dereferenced.
    const { provenance, ...wire } = toJSON(tableSchemaFromTypeOrm(meta('InventoryItem')));
    expect(provenance).toEqual({ adapter: PACKAGE_NAME, source: 'inventory_items' });
    const out = Buffer.from(JSON.stringify(wire), 'utf8');
    expect(out.includes(Buffer.from('📦_count', 'utf8'))).toBe(true);
    const text = out.toString('utf8');
    expect(text.includes('\\' + 'u001f')).toBe(true);
    expect(text.indexOf('\\u')).toBe(text.lastIndexOf('\\u'));
    expect(text.includes('\\' + 'f')).toBe(true);
    expect(text.includes(String.fromCharCode(0x0c))).toBe(false);
    expect(text.includes(String.fromCharCode(0xa0))).toBe(true);
    expect(text.includes(String.fromCharCode(0x2028))).toBe(true);
    expect(out.equals(readFileSync(GOLDEN))).toBe(true);
  });
});

describe('toJSON', () => {
  it('emits the wire form', () => {
    const wire = toJSON(tableSchemaFromTypeOrm(meta('OrderLine')));
    expect(wire).toEqual({
      name: 'order_lines',
      columns: [
        { name: 'order_id', qsType: 'INTEGER', nullable: false },
        { name: 'line_no', qsType: 'INTEGER', nullable: false },
      ],
      primaryKey: ['order_id', 'line_no'],
      provenance: { adapter: '@cfq/adapter-typeorm', source: 'order_lines' },
    });
  });
});
