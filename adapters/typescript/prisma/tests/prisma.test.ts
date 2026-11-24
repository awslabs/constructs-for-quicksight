// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDMMF as getDMMFOrError } from '@prisma/get-dmmf';
import type * as DMMF from '@prisma/dmmf';
import { QsType } from '@cfq/core';
import { PACKAGE_NAME, tableSchemaFromPrisma, toJSON, UnmappedColumnTypeError } from '../src';
import { ddlFamily, dialectHint, nativeTypeWords } from '../src/ddl';
import { qsTypeForField } from '../src/typemap';

// adapters/typescript/prisma/tests -> adapters/testdata/expected/inventory_item.json
const GOLDEN = join(__dirname, '..', '..', '..', 'testdata', 'expected', 'inventory_item.json');

// The golden's status description, READ from the parsed golden at module load and never typed here,
// so the fixture cannot drift from the file. It has seven parts in order: the word Lifecycle, the
// no-break space U+00A0, the word state, the form feed U+000C, the control character U+001F, the
// line separator U+2028, then ACTIVE,RETIRED; the control run sits inside the text. It reaches the
// schema below through the /// doc comment's template interpolation.
const GOLDEN_DESCRIPTION: string = (
  JSON.parse(readFileSync(GOLDEN, 'utf8')) as {
    columns: Array<{ name: string; description?: string }>;
  }
).columns.find((c) => c.name === 'status')!.description!;

// @prisma/get-dmmf's getDMMF is the WASM-backed parser itself (synchronous; @prisma/internals wraps it
// in a Promise): it answers a DMMF.Document or a GetDMMFError object, never a rejection, so this helper
// turns an error answer into a thrown Error with the parser's reason. The package's closure holds no
// @prisma/engines, so no install downloads an engine binary (see tests/supply-chain.test.ts).
function getDMMF(options: { datamodel: string }): DMMF.Document {
  const answer = getDMMFOrError(options);
  if ('datamodel' in answer) return answer;
  throw new Error(`getDMMF ${answer.type}: ${answer.reason}`);
}

// No datasource url: getDMMF only parses and validates the datamodel. If a future @prisma/get-dmmf
// major reports a missing url argument, add `url = env("DATABASE_URL")` to the datasource block.
const SCHEMA = `
datasource db {
  provider = "postgresql"
}

enum OrderStatus {
  NEW
  PAID
}

/// A customer order
model Order {
  id         Int         @id @default(autoincrement())
  /// Customer this order belongs to
  customerId BigInt      @map("customer_id")
  total      Decimal?
  weight     Float?
  status     OrderStatus
  placedAt   DateTime    @map("placed_at")
  shippedOn  DateTime?   @map("shipped_on") @db.Date
  fee        Decimal?    @db.Money
  token      String?     @db.Uuid
  paid       Boolean     @default(false)
  attributes Json?
  note       String?
  lines      OrderLine[]

  @@map("orders")
}

model OrderLine {
  orderId Int   @map("order_id")
  lineNo  Int   @map("line_no")
  order   Order @relation(fields: [orderId], references: [id])

  @@id([orderId, lineNo])
  @@map("order_lines")
}

/// Every refusing model carries an @@map whose name differs from the model's, so the refusal's table
/// name is measured as the STORAGE table (the rule for an ORM that exposes both names): a refusal
/// that said "Blob" where the storage table is "blobs" fails. getDMMF leaves an Unsupported(...)
/// field out of the model, so that field is planted on a clone (withUnsupportedShape).
model Blob {
  id      Int    @id
  payload Bytes  @map("payload_bytes")
  tags    String[]

  @@map("blobs")
}

/// Time-of-day storage types: every @db.* name is read through the closed table and the algorithm,
/// but @db.Time and @db.Timetz on a DateTime scalar and @db.UnsignedBigInt are the two families the
/// adapter acts on, and only to refuse.
model Clock {
  id      Int       @id
  opensAt DateTime? @map("opens_at") @db.Time(6)
  endsAt  DateTime? @map("ends_at") @db.Timetz(6)

  @@map("clocks")
}

/// An empty /// comment on a field: Prisma reports it as documentation "" (or drops it; either way
/// the wire form omits description), measured against a one-character comment on the next field.
model Note {
  id    Int     @id
  ///
  blank String? @map("blank_text")
  /// c
  short String?
}

/// Column names that are also members of Object.prototype. A lookup that reads overrides as a plain
/// object property would find the inherited function for constructor and Object.prototype for
/// __proto__, so these pin the own-entry read.
model Prototype {
  id    Int    @id
  ctor  String @map("constructor")
  proto String @map("__proto__")

  @@map("prototypes")
}

enum InventoryStatus {
  ACTIVE
  RETIRED
}

/// The fixture behind adapters/testdata/expected/inventory_item.json, declared in a scrambled
/// order so that a declaration-order emitter fails the golden comparison. Zone (mixed case), the
/// ligature column (its name begins with U+FB01) and the emoji column (its name begins with U+1F4E6,
/// not an identifier character) are database names through @map on ASCII field names, so the
/// adapter must emit the storage name; a case-folding, locale or code-point sort fails too (UTF-16
/// order puts the emoji column before the ligature column). The status doc comment is the golden's
/// description, with its no-break space, form feed, control character and separator.
model InventoryItem {
  weightKg       Float?          @map("weight_kg")
  fillPct        Float?          @map("ﬁll_pct")
  sku            String
  id             Int             @id
  unitPrice      Decimal         @map("unit_price")
  /// ${GOLDEN_DESCRIPTION}
  status         InventoryStatus
  receivedAt     DateTime        @map("received_at")
  packageCount   Int?            @map("📦_count")
  zone           String          @map("Zone")
  inStock        Boolean         @map("in_stock")
  quantityOnHand Int             @map("quantity_on_hand")

  @@map("inventory_items")
}
`;

// @db.UnsignedBigInt is a MySQL native type and Prisma validates native types against the
// datasource provider, so the unsigned fixture is a second, mysql-provider schema (one datasource
// per schema). reading is BIGINT UNSIGNED, an unsigned 64-bit storage type; small is INT UNSIGNED
// and fits; signed is a bare BigInt and maps. The adapter reaches that verdict through the closed
// table, UnsignedBigInt to the words bigint unsigned; UnsignedInt is outside the table and
// lowercases unsplit to the one word unsignedint, which no first-word rule matches, so it maps by
// its Int scalar.
const MYSQL_SCHEMA = `
datasource db {
  provider = "mysql"
}

model Meter {
  id      Int    @id
  reading BigInt @db.UnsignedBigInt
  small   Int    @db.UnsignedInt
  signed  BigInt

  @@map("meters")
}
`;

// The dialect carrier can be measured only on a planted native type: no Prisma native type spells
// `serial`, and getDMMF validates every @db.* name against the provider, so a schema cannot carry
// one. The closed table lowercases an unknown name unsplit, so a hand-planted `Serial` reads as the
// one word `serial`, the word the hint judges. This clones the parsed Order model (the DMMF types
// are readonly; a JSON copy gives a plain object to edit) and puts `@db.Serial` on its Int `id`.
function withSerialId(doc: DMMF.Document): DMMF.Document {
  const clone = JSON.parse(JSON.stringify(doc)) as {
    datamodel: {
      models: Array<{ name: string; fields: Array<{ name: string; nativeType?: unknown }> }>;
    };
  };
  const order = clone.datamodel.models.find((m) => m.name === 'Order')!;
  order.fields.find((f) => f.name === 'id')!.nativeType = ['Serial', []];
  return clone as unknown as DMMF.Document;
}

// @prisma/get-dmmf 7.10.1 getDMMF omits Unsupported("...") fields from model.fields, so no schema
// can produce one. A DMMF document from another producer can carry one (kind 'unsupported', the
// type holding the Unsupported("...") text), so this clones the parsed Blob model and adds it.
function withUnsupportedShape(doc: DMMF.Document): DMMF.Document {
  const clone = JSON.parse(JSON.stringify(doc)) as {
    datamodel: { models: Array<{ name: string; fields: Array<Record<string, unknown>> }> };
  };
  const blob = clone.datamodel.models.find((m) => m.name === 'Blob')!;
  blob.fields.push({
    kind: 'unsupported',
    name: 'shape',
    isRequired: false,
    isList: false,
    isUnique: false,
    isId: false,
    isReadOnly: false,
    hasDefaultValue: false,
    type: 'Unsupported("polygon")',
  });
  return clone as unknown as DMMF.Document;
}

let dmmf: DMMF.Document;
let blobDmmf: DMMF.Document;
let mysqlDmmf: DMMF.Document;
beforeAll(() => {
  dmmf = getDMMF({ datamodel: SCHEMA });
  blobDmmf = withUnsupportedShape(dmmf);
  mysqlDmmf = getDMMF({ datamodel: MYSQL_SCHEMA });
});

describe('tableSchemaFromPrisma', () => {
  it('maps scalar fields in canonical order and skips relation fields', () => {
    // Primary key first, then the rest sorted by name; the schema declares them in another order.
    const schema = tableSchemaFromPrisma(dmmf, 'Order');
    expect(schema.name).toBe('orders');
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['attributes', QsType.JSON],
      ['customer_id', QsType.INTEGER],
      ['fee', QsType.DECIMAL],
      ['note', QsType.STRING],
      ['paid', QsType.BOOLEAN],
      ['placed_at', QsType.DATETIME],
      ['shipped_on', QsType.DATETIME],
      ['status', QsType.STRING],
      ['token', QsType.STRING],
      ['total', QsType.DECIMAL],
      ['weight', QsType.DECIMAL],
    ]);
    expect(schema.columns.find((c) => c.name === 'lines')).toBeUndefined();
  });

  it('reads nullable, documentation, primary key and provenance', () => {
    const schema = tableSchemaFromPrisma(dmmf, 'Order');
    const byName = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
    expect(byName.customer_id.nullable).toBe(false);
    expect(byName.customer_id.description).toBe('Customer this order belongs to');
    expect(byName.total.nullable).toBe(true);
    expect(byName.total.description).toBeUndefined();
    expect(schema.primaryKey).toEqual(['id']);
    expect(schema.provenance).toEqual({ adapter: PACKAGE_NAME, source: 'orders' });
    expect(PACKAGE_NAME).toBe('@cfq/adapter-prisma');
  });

  it('uses database names from @map and @@map, including composite ids', () => {
    const schema = tableSchemaFromPrisma(dmmf, 'OrderLine');
    expect(schema.name).toBe('order_lines');
    expect(schema.columns.map((c) => c.name)).toEqual(['order_id', 'line_no']);
    expect(schema.primaryKey).toEqual(['order_id', 'line_no']);
  });

  it('types by the scalar type and ignores @db.*; @db.Uuid is STRING because its scalar is String', () => {
    // The scalar is the storage type the adapter maps and a native type attribute is DDL text read
    // through the closed table and the algorithm, acted on for two families alone, so @db.Money does
    // not refuse a Decimal, @db.Date does not change a DateTime and @db.Uuid is classified and not
    // acted on: token is STRING because its scalar is String. The two families the adapter acts on
    // (@db.Time/@db.Timetz, @db.UnsignedBigInt) refuse and never map; the next two tests pin them.
    const schema = tableSchemaFromPrisma(dmmf, 'Order');
    const byName = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
    expect(byName.fee.qsType).toBe(QsType.DECIMAL);
    expect(byName.shipped_on.qsType).toBe(QsType.DATETIME);
    expect(byName.token.qsType).toBe(QsType.STRING);
  });

  it('refuses DateTime @db.Time and @db.Timetz as time-of-day types and the override wins', () => {
    // QuickSight has no time-of-day type and no measurement says how a time-only column declared
    // DATETIME ingests, so the column is refused with the attribute spelled in the source type; the
    // overrides map is the remedy. Canonical order visits ends_at before opens_at.
    let caught: unknown;
    try {
      tableSchemaFromPrisma(dmmf, 'Clock');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnmappedColumnTypeError);
    const err = caught as UnmappedColumnTypeError;
    // The table is the STORAGE name (@@map clocks), never the model name Clock.
    expect([err.table, err.column, err.ormType]).toEqual([
      'clocks',
      'ends_at',
      'DateTime @db.Timetz',
    ]);
    expect(() =>
      tableSchemaFromPrisma(dmmf, 'Clock', { overrides: { ends_at: QsType.STRING } }),
    ).toThrow(
      'unmapped column type: table "clocks", column "opens_at", source type "DateTime @db.Time"',
    );
    const forced = tableSchemaFromPrisma(dmmf, 'Clock', {
      overrides: { ends_at: QsType.STRING, opens_at: QsType.DATETIME },
    });
    expect(forced.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['ends_at', QsType.STRING],
      ['opens_at', QsType.DATETIME],
    ]);
  });

  it('refuses BigInt @db.UnsignedBigInt as an unsigned 64-bit type and maps a smaller unsigned one', () => {
    // BIGINT UNSIGNED overflows QuickSight's signed 64-bit INTEGER, so it is refused with the
    // attribute spelled in the source type; INT UNSIGNED fits and a bare BigInt is signed, so both
    // map. The remedy is an override (DECIMAL for a column the user knows fits), never a silent
    // INTEGER. The refusal comes through the closed table's words (UnsignedBigInt read as bigint
    // unsigned), never through the camel-cased name, and UnsignedInt lowercases unsplit to
    // unsignedint, a word no rule matches; the message still spells the attribute as the user wrote
    // it. Canonical order: id, reading, signed, small.
    expect(() => tableSchemaFromPrisma(mysqlDmmf, 'Meter')).toThrow(
      'unmapped column type: table "meters", column "reading", source type "BigInt @db.UnsignedBigInt"',
    );
    const forced = tableSchemaFromPrisma(mysqlDmmf, 'Meter', {
      overrides: { reading: QsType.DECIMAL },
    });
    expect(forced.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['reading', QsType.DECIMAL],
      ['signed', QsType.INTEGER],
      ['small', QsType.INTEGER],
    ]);
  });

  it('refuses Bytes, scalar lists and Unsupported fields with the refusal message', () => {
    for (const [column, needle] of [
      ['payload_bytes', 'Bytes'],
      ['tags', 'String[]'],
      ['shape', 'Unsupported("polygon")'],
    ] as const) {
      const others = ['payload_bytes', 'tags', 'shape'].filter((c) => c !== column);
      const overrides = Object.fromEntries(others.map((c) => [c, QsType.STRING]));
      let caught: unknown;
      try {
        tableSchemaFromPrisma(blobDmmf, 'Blob', { overrides });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(UnmappedColumnTypeError);
      const err = caught as UnmappedColumnTypeError;
      expect(err.table).toBe('blobs'); // the storage table (@@map), never the model name
      expect(err.column).toBe(column);
      expect(err.ormType).toBe(needle);
      expect(err.message).toBe(
        `unmapped column type: table "blobs", column "${column}", source type "${needle}"`,
      );
    }
  });

  it('refuses the first unmappable column in canonical order', () => {
    // payload_bytes, shape and tags are all refused; sorted by name, payload_bytes comes first.
    expect(() => tableSchemaFromPrisma(blobDmmf, 'Blob')).toThrow(/column "payload_bytes"/);
  });

  it('accepts a refused column through overrides', () => {
    const schema = tableSchemaFromPrisma(blobDmmf, 'Blob', {
      overrides: { payload_bytes: QsType.STRING, tags: QsType.STRING, shape: QsType.JSON },
    });
    // Canonical order: id (primary key), then payload_bytes, shape, tags.
    expect(schema.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['payload_bytes', QsType.STRING],
      ['shape', QsType.JSON],
      ['tags', QsType.STRING],
    ]);
  });

  it('types a column named constructor or __proto__ from the type map when no override names it', () => {
    // overrides is read by its own entries only. A plain property read would find
    // Object.prototype.constructor (a function, which JSON.stringify drops, so the wire form would
    // lose qsType) and Object.prototype for __proto__ (written as "qsType":{}).
    const schema = tableSchemaFromPrisma(dmmf, 'Prototype');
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
    const forced = tableSchemaFromPrisma(dmmf, 'Prototype', {
      overrides: { constructor: QsType.JSON, ['__proto__']: QsType.DATETIME },
    });
    expect(forced.columns.map((c) => [c.name, c.qsType])).toEqual([
      ['id', QsType.INTEGER],
      ['__proto__', QsType.DATETIME],
      ['constructor', QsType.JSON],
    ]);
    expect(() =>
      tableSchemaFromPrisma(dmmf, 'Order', { overrides: { constructor: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "orders": constructor');
  });

  it('keys overrides and the refusal by the database name, not the field name', () => {
    // The field is payload, the database column is payload_bytes (@map). The refusal names
    // payload_bytes, an override keyed by payload_bytes silences it, and one keyed by the field
    // name is refused as naming no column, so a misspelled key never silently fails to apply.
    expect(() =>
      tableSchemaFromPrisma(blobDmmf, 'Blob', {
        overrides: { tags: QsType.STRING, shape: QsType.JSON },
      }),
    ).toThrow(/column "payload_bytes"/);
    expect(() =>
      tableSchemaFromPrisma(blobDmmf, 'Blob', {
        overrides: { payload: QsType.STRING, tags: QsType.STRING, shape: QsType.JSON },
      }),
    ).toThrow('overrides name columns that are not in table "blobs": payload');
    const forced = tableSchemaFromPrisma(dmmf, 'Order', {
      overrides: { customer_id: QsType.STRING },
    });
    expect(forced.columns.find((c) => c.name === 'customer_id')!.qsType).toBe(QsType.STRING);
    // The message names the table by its database name (@@map).
    expect(() =>
      tableSchemaFromPrisma(dmmf, 'Order', { overrides: { customerId: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "orders": customerId');
  });

  it('refuses an override that names no column and an unknown model', () => {
    // Every unknown key, in code-unit order, comma-separated.
    expect(() =>
      tableSchemaFromPrisma(dmmf, 'Order', { overrides: { nope: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "orders": nope');
    expect(() =>
      tableSchemaFromPrisma(dmmf, 'Order', { overrides: { zz: QsType.STRING, aa: QsType.STRING } }),
    ).toThrow('not in table "orders": aa, zz');
    expect(() => tableSchemaFromPrisma(dmmf, 'Missing')).toThrow(
      /model "Missing" is not in the DMMF; models present: Order, OrderLine, Blob, Clock, Note, Prototype, InventoryItem/,
    );
  });

  it('omits an empty description from the wire form', () => {
    // An empty /// comment is no description. Whether getDMMF reports `documentation: ""` or drops
    // the key for an empty comment, the TableSchema carries no description for blank_text and the
    // writer omits the member; the one-character comment on short is written. The adapter's own
    // `if (f.documentation)` and toJSON's `if (c.description)` are the two reads this pins.
    const schema = tableSchemaFromPrisma(dmmf, 'Note');
    const byName = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
    expect(byName.blank_text.description).toBeUndefined();
    expect(byName.short.description).toBe('c');
    const text = JSON.stringify(toJSON(schema));
    expect(text).not.toContain('"description":""');
    expect(text).toContain('"description":"c"');
  });

  it('accepts the caller-supplied dialect carrier and threads it to the matcher', () => {
    // The hint is options.dialect, the provider name, because the DMMF carries no datasource block
    // for the adapter to read. On a getDMMF document no native type spells serial, so every hint
    // gives the baseline (the carrier is accepted and changes nothing). On the planted `Serial` (see
    // withSerialId) the three verdicts hold, the hint normalized to the closed allowlist first:
    // under postgresql, sqlite or cockroachdb (allowlisted) the word is NO family and the Int
    // scalar decides, INTEGER by the scalar table; under mysql it is BIGINT UNSIGNED, refused; under
    // mongodb, a provider the allowlist does not name, the value is NO HINT and the word is refused
    // as with no hint; with no hint it is refused, fail closed. The refusal spells the planted
    // attribute after the scalar.
    const baseline = tableSchemaFromPrisma(dmmf, 'Order');
    for (const dialect of [
      'postgresql',
      'mysql',
      'sqlite',
      'sqlserver',
      'cockroachdb',
      'mongodb',
    ] as const) {
      expect(tableSchemaFromPrisma(dmmf, 'Order', { dialect })).toEqual(baseline);
    }
    const planted = withSerialId(dmmf);
    const pg = tableSchemaFromPrisma(planted, 'Order', { dialect: 'postgresql' });
    expect(pg.columns.find((c) => c.name === 'id')!.qsType).toBe(QsType.INTEGER);
    expect(tableSchemaFromPrisma(planted, 'Order', { dialect: 'sqlite' }).columns[0].qsType).toBe(
      QsType.INTEGER,
    );
    expect(
      tableSchemaFromPrisma(planted, 'Order', { dialect: 'cockroachdb' }).columns[0].qsType,
    ).toBe(QsType.INTEGER);
    expect(() => tableSchemaFromPrisma(planted, 'Order', { dialect: 'mysql' })).toThrow(
      'unmapped column type: table "orders", column "id", source type "Int @db.Serial"',
    );
    expect(() => tableSchemaFromPrisma(planted, 'Order', { dialect: 'mongodb' })).toThrow(
      /column "id", source type "Int @db.Serial"/,
    );
    expect(() => tableSchemaFromPrisma(planted, 'Order')).toThrow(
      /column "id", source type "Int @db.Serial"/,
    );
    // The same three verdicts one layer down, on the field reader the entry point threads the hint into.
    const idField = planted.datamodel.models
      .find((m) => m.name === 'Order')!
      .fields.find((f) => f.name === 'id')!;
    expect(qsTypeForField('orders', 'id', idField, 'postgresql')).toBe(QsType.INTEGER);
    expect(() => qsTypeForField('orders', 'id', idField, 'mysql')).toThrow(UnmappedColumnTypeError);
    expect(() => qsTypeForField('orders', 'id', idField)).toThrow(UnmappedColumnTypeError);
  });

  it('matches the shared golden fixture', () => {
    const { provenance, ...wire } = toJSON(tableSchemaFromPrisma(dmmf, 'InventoryItem'));
    expect(provenance).toEqual({ adapter: PACKAGE_NAME, source: 'inventory_items' });
    expect(wire).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
  });

  it('writes the shared golden byte for byte', () => {
    // Compare BYTES, not a parsed tree, so a writer that escaped the two non-ASCII names fails. The
    // golden is the compact form JSON.stringify emits: no indent, no trailing newline. Its
    // description holds U+00A0, U+000C, U+001F and U+2028, so the one escape rule is measured here
    // on all four: the control is the ONLY backslash-u in the output, written with lowercase hex
    // (assembled from two halves so no backslash-u sequence sits in this source), the form feed is
    // its two-character short form, and the no-break space and the separator are raw. provenance is
    // an optional member of TableSchemaJson, so it is compared whole rather than dereferenced
    // (TS18048 under strict lint).
    const { provenance, ...wire } = toJSON(tableSchemaFromPrisma(dmmf, 'InventoryItem'));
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

describe('ddlFamily', () => {
  // The one DDL algorithm every adapter that reads DDL text runs, measured on the algorithm itself
  // because Prisma's schema grammar cannot spell a free DDL text (a native type attribute is one
  // identifier plus arguments): matcher unit tests over words rebuilt from the DMMF. The adapter
  // runs this function over the native-type name normalized into words first (nativeTypeWords, the
  // closed table), so what is pinned here is what decides there.
  it('strips argument lists, cuts at the first stop word and reads the three spellings', () => {
    // Three spellings which a whole-text match had admitted into INTEGER or DATETIME.
    expect(ddlFamily('BIGINT UNSIGNED NOT NULL')).toBe('unsigned-64');
    expect(ddlFamily('bigint(20) unsigned')).toBe('unsigned-64');
    expect(ddlFamily('time(6) with time zone')).toBe('time-of-day');
    // The plain spellings and the whole-word rule: timestamp is not time, uuid_text is not uuid.
    expect(ddlFamily('TIME')).toBe('time-of-day');
    expect(ddlFamily('timetz')).toBe('time-of-day');
    expect(ddlFamily('bigint unsigned')).toBe('unsigned-64');
    expect(ddlFamily('UUID')).toBe('uuid');
    expect(ddlFamily('timestamp(6)')).toBeUndefined();
    expect(ddlFamily('uuid_text')).toBeUndefined();
    expect(ddlFamily('numeric(10, 2)')).toBeUndefined();
    expect(ddlFamily('')).toBeUndefined();
  });

  it('anchors on the first word: TIMESTAMP WITH TIME ZONE maps, BIGINT UNSIGNED ZEROFILL and a trailing constraint refuse', () => {
    // A whole-sequence match had mapped the first by luck of the word test and let the other two
    // FAIL OPEN into INTEGER; the first word decides, with unsigned or zerofill anywhere before the
    // first stop word (zerofill counts as unsigned on every path).
    expect(ddlFamily('TIMESTAMP WITH TIME ZONE')).toBeUndefined();
    expect(ddlFamily('BIGINT UNSIGNED ZEROFILL')).toBe('unsigned-64');
    expect(ddlFamily('bigint(20) unsigned CONSTRAINT pk PRIMARY KEY')).toBe('unsigned-64');
    expect(ddlFamily('BIGINT ZEROFILL')).toBe('unsigned-64');
    expect(ddlFamily('bigint NOT NULL unsigned')).toBeUndefined(); // unsigned after the stop word is not read
    // The argument-list stripping on a time-of-day spelling with Prisma-shaped arguments (the
    // adapter itself hands the matcher the normalized name alone, so the stripping is measured here
    // and nowhere else in this package).
    expect(ddlFamily('time(6)')).toBe('time-of-day');
    expect(ddlFamily('timetz(6)')).toBe('time-of-day');
    expect(ddlFamily('timestamp(6)')).toBeUndefined();
  });

  it('normalizes a Prisma native-type name through the closed table, every other name lowercased unsplit', () => {
    // A native-type attribute is a camel-cased NAME, not DDL words, so the anchored rule had nothing
    // to anchor on (UnsignedBigInt is no first word it knows). nativeTypeWords is a direct CLOSED
    // TABLE of four entries, and EVERY other name maps to its own lowercase form unsplit, so no name
    // outside the table can read as a time-of-day, UUID or unsigned 64-bit spelling by accident; the
    // lookup is case-insensitive. UnsignedBigInt is the adapter's own one-word spelling of Prisma's
    // one unsigned 64-bit native type; the rule then runs on the table's words.
    expect(nativeTypeWords('UnsignedBigInt')).toBe('bigint unsigned');
    expect(nativeTypeWords('Time')).toBe('time');
    expect(nativeTypeWords('Timetz')).toBe('timetz');
    expect(nativeTypeWords('Uuid')).toBe('uuid');
    expect(nativeTypeWords('unsignedbigint')).toBe('bigint unsigned'); // the lookup is case-insensitive
    // Outside the table: the lowercase form, one word, never split (UnsignedInt is not `int unsigned`).
    expect(nativeTypeWords('UnsignedInt')).toBe('unsignedint');
    expect(nativeTypeWords('UnsignedSmallInt')).toBe('unsignedsmallint');
    expect(nativeTypeWords('VarChar')).toBe('varchar');
    expect(nativeTypeWords('Money')).toBe('money');
    expect(nativeTypeWords('Timestamp')).toBe('timestamp');
    expect(nativeTypeWords('Unsupported')).toBe('unsupported');
    expect(ddlFamily(nativeTypeWords('UnsignedBigInt'))).toBe('unsigned-64');
    expect(ddlFamily(nativeTypeWords('UnsignedInt'))).toBeUndefined(); // one word no first-word rule matches: INTEGER by the scalar
    expect(ddlFamily(nativeTypeWords('Timetz'))).toBe('time-of-day');
    expect(ddlFamily(nativeTypeWords('Uuid'))).toBe('uuid');
    expect(ddlFamily(nativeTypeWords('Timestamp'))).toBeUndefined();
    expect(ddlFamily(nativeTypeWords('VarChar'))).toBeUndefined();
    expect(ddlFamily('UnsignedBigInt')).toBeUndefined(); // the unnormalized name: a word the rule does not know
  });

  it('judges a first word serial by the dialect hint', () => {
    // The word means two types. MySQL's and MariaDB's SERIAL is an alias of BIGINT UNSIGNED NOT NULL
    // AUTO_INCREMENT UNIQUE, so under a hint naming either it is the unsigned family; under a
    // PostgreSQL or any other allowlisted hint the word is NO DDL FAMILY and decides nothing (the
    // matcher returns undefined; the caller's scalar or language-type table then maps the column, an
    // Int to INTEGER THERE, never a direct INTEGER off the word); with NO hint it is refused, the
    // fail-closed side. The hint is caller-supplied (options.dialect here, the keyword, the Go export
    // and the .NET parameter in the sibling adapters); the three verdicts are measured here on the
    // algorithm the sibling adapters run too, and the carrier's threading in the entry-point test
    // above. The hint is NORMALIZED first through dialectHint, the closed allowlist (the next test
    // pins the table itself): mysql and mariadb in any case, a mysql+ driver spelling and a MySQL
    // provider name refuse; an allowlisted other name falls through; anything else is no hint and
    // refuses as with none.
    expect(ddlFamily('SERIAL', 'mysql')).toBe('unsigned-64');
    expect(ddlFamily('serial', 'mariadb')).toBe('unsigned-64');
    expect(ddlFamily('serial NOT NULL AUTO_INCREMENT', 'MySQL')).toBe('unsigned-64');
    expect(ddlFamily('serial', 'mysql+pymysql')).toBe('unsigned-64'); // a SQLAlchemy URL driver spelling reads as mysql
    expect(ddlFamily('serial', 'mariadb+pymysql')).toBe('unsigned-64'); // and so does a mariadb+<driver> spelling
    expect(ddlFamily('serial', 'sqlserver+pyodbc')).toBe('unsigned-64'); // sqlserver takes no +<driver>: no hint, refused
    expect(ddlFamily('serial', 'Pomelo.EntityFrameworkCore.MySql')).toBe('unsigned-64'); // an EF Core provider name
    expect(ddlFamily('serial', 'postgresql')).toBeUndefined(); // no family: the scalar or language-type table decides
    expect(ddlFamily('SERIAL', 'postgres')).toBeUndefined();
    expect(ddlFamily('serial', 'sqlite')).toBeUndefined(); // an allowlisted other dialect: no family
    expect(ddlFamily('serial', 'cockroachdb')).toBeUndefined(); // a Prisma provider on the allowlist
    expect(ddlFamily('serial', 'postgresql+psycopg2')).toBeUndefined(); // the +<driver> form of an allowlisted name
    expect(ddlFamily('serial')).toBe('unsigned-64'); // no hint: refused, fail closed
    expect(ddlFamily('SERIAL', undefined)).toBe('unsigned-64');
    expect(ddlFamily('serial', '')).toBe('unsigned-64'); // the empty string is no hint
    expect(ddlFamily('serial', 'mysq')).toBe('unsigned-64'); // a typo is no hint, never a non-MySQL dialect
    expect(ddlFamily('serial', 'mongodb')).toBe('unsigned-64'); // outside the allowlist: no hint
    expect(ddlFamily('serial_number', 'mysql')).toBeUndefined(); // a word is matched whole
    expect(ddlFamily('bigint unsigned', 'postgresql')).toBe('unsigned-64'); // the hint judges serial alone
  });

  it('normalizes the dialect hint to a closed allowlist; anything else is no hint', () => {
    // The hint is normalized before it decides anything, the same table in every language, so a typo
    // cannot read as a non-MySQL dialect and map a serial column (which a substring test did). The
    // MySQL-or-MariaDB hint: mysql or mariadb in any case, a mysql+<driver> or mariadb+<driver>
    // SQLAlchemy spelling, an EF Core provider name containing MySql or MariaDb (a SUBSTRING test
    // over a value that holds a dot), the GORM dialector mysql. The allowlisted other dialects:
    // postgresql, postgres, sqlite, mssql, oracle, the Prisma providers sqlserver and cockroachdb, a
    // +<driver> form of the FIVE SQLAlchemy names only (never of sqlserver or cockroachdb, which are
    // provider names, not URL schemes) and their EF Core provider names
    // (Npgsql.EntityFrameworkCore.PostgreSQL, Microsoft.EntityFrameworkCore.SqlServer,
    // Microsoft.EntityFrameworkCore.Sqlite, Oracle.EntityFrameworkCore; again a substring test over a
    // dotted value). Everything else, the empty string and whitespace included, is undefined: no
    // hint. One case per entry, and one for the empty string.
    for (const mysql of [
      'mysql',
      'MySQL',
      'mariadb',
      'MariaDB',
      'mysql+pymysql',
      'mysql+mysqldb',
      'mariadb+pymysql',
      'MariaDB+mariadbconnector',
      'Pomelo.EntityFrameworkCore.MySql',
      'MySql.EntityFrameworkCore',
      'Some.MariaDb.Provider',
    ]) {
      expect(dialectHint(mysql)).toBe('mysql');
    }
    for (const other of [
      'postgresql',
      'PostgreSQL',
      'postgres',
      'sqlite',
      'mssql',
      'oracle',
      'sqlserver',
      'cockroachdb',
      'postgresql+psycopg2',
      'postgres+asyncpg',
      'sqlite+pysqlite',
      'mssql+pyodbc',
      'oracle+cx_oracle',
      'Npgsql.EntityFrameworkCore.PostgreSQL',
      'Microsoft.EntityFrameworkCore.SqlServer',
      'Microsoft.EntityFrameworkCore.Sqlite',
      'Oracle.EntityFrameworkCore',
      'Contoso.MyPostgreSQLFork.Provider',
    ]) {
      expect(dialectHint(other)).toBe('other'); // the last entry is the dotted substring test at work: it contains `postgresql`
    }
    for (const none of [
      undefined,
      '',
      ' ',
      'mysq',
      'mongodb',
      'mysqlx',
      'postgresqlx',
      'clickhouse',
      'sqlserver+pyodbc',
      'cockroachdb+psycopg2',
      'mongodb+srv',
      'Some.Unknown.Provider',
    ]) {
      expect(dialectHint(none)).toBeUndefined(); // sqlserver+ and cockroachdb+ take no driver suffix; a bare word gets no substring match
    }
  });
});

describe('toJSON', () => {
  it('emits the wire form and omits absent optional keys', () => {
    const wire = toJSON(tableSchemaFromPrisma(dmmf, 'Order'));
    expect(Object.keys(wire)).toEqual(['name', 'columns', 'primaryKey', 'provenance']);
    expect(wire.columns[0]).toEqual({ name: 'id', qsType: 'INTEGER', nullable: false });
    expect(wire.columns[1]).toEqual({ name: 'attributes', qsType: 'JSON', nullable: true });
    expect(wire.columns.find((c) => c.name === 'customer_id')).toEqual({
      name: 'customer_id',
      qsType: 'INTEGER',
      nullable: false,
      description: 'Customer this order belongs to',
    });
    expect(wire.provenance).toEqual({ adapter: '@cfq/adapter-prisma', source: 'orders' });
    expect(JSON.parse(JSON.stringify(wire))).toEqual(wire);
  });
});
