# @cfq/adapter-drizzle

    import { tableSchemaFromDrizzle, toJSON } from '@cfq/adapter-drizzle';
    const schema = tableSchemaFromDrizzle(orders);   // a pgTable, mysqlTable or sqliteTable
    const wire = toJSON(schema);

Mapping is by the column's `columnType` (for example `PgInteger`, `MySqlDecimal`,
`SQLiteText`). A type with no QuickSight `InputColumn` counterpart (interval, arrays, custom
types, network and geometry types, vectors, blobs, JSON serialized into text) throws
`UnmappedColumnTypeError` (message `unmapped column type: table "<t>", column "<c>", source type
"<s>"`); pass `{ overrides: { column_name: QsType.STRING } }` to choose a type explicitly. An
override key that names no column throws `Error` with the message `overrides name columns that are
not in table "<t>": <k>` before any column is mapped; several unknown keys are listed in UTF-16
code-unit order, whatever order they were given. `overrides` is read by its own entries only, so
a column named `constructor`, `__proto__` or `toString` is mapped (or refused) like any other and an
override keyed by such a name applies. The column class is the type mapped: `$type<T>()` changes only
the TypeScript-side type, while a `mode` option selects the column class (`timestamp({ mode: 'string'
})` is `PgTimestampString`, `bigint({ mode: 'number' })` is `MySqlBigInt53`) and the class is what the
table reads. One stated exception follows from that rule on SQLite: `integer({ mode: 'timestamp' })`
and `integer({ mode: 'timestamp_ms' })` are both the `SQLiteTimestamp` class and are declared
`DATETIME` with one declaration, and `integer({ mode: 'boolean' })` is `SQLiteBoolean`, declared
`BOOLEAN`, although the value SQLite stores in each is an `INTEGER` (epoch seconds or milliseconds; 0
or 1); the stored integer is declared to QuickSight by what the column class says it holds. Override
to `INTEGER` to declare the stored form instead. Time columns (`time()`) are refused: QuickSight has
no time-of-day input type, and until a measurement record shows how the service ingests a time-only
column declared `DATETIME` the adapter will not guess; choose the type with `overrides`. A 64-bit
mysql column with `unsigned: true`, and `serial()` (`BIGINT UNSIGNED`), are refused because an
unsigned 64-bit value overflows QuickSight's signed 64-bit `INTEGER`; override to `DECIMAL` for a
column you know fits (`int({ unsigned: true })` fits and maps). The flag is read only as a boolean:
from the column's public `unsigned` member when the installed drizzle-orm declares one, else from the
runtime `config.unsigned` the 0.45 bigint builders set; a 64-bit mysql column that carries the flag
in neither place is refused naming the column and the installed drizzle-orm version, never mapped to
`INTEGER` on a guess. `uuid` columns map to `STRING`; enum columns are string-stored and map to
`STRING`. Drizzle columns carry no comment, so `description` is never set. No column name is refused:
a name may hold any character, and the writer escapes only `"`, `\` and the control characters.

`nullable` is `false` for every column of the primary key (single or composite, with or without
`.notNull()`) on pg and mysql, where the database makes primary-key columns NOT NULL; on SQLite it is
the builder's value, because SQLite's legacy rule lets a non-`INTEGER` primary key hold NULL.

Columns are emitted in canonical order: primary key columns first, in key order, then the rest
sorted by name, ordinal, by UTF-16 code unit (`Zeta` before `alpha`; no locale, no case folding).
The column name is the storage (database) name, never the object key; `overrides` is keyed by it
and the refusal message names it. Name every column explicitly (`text('first_name')`): a builder
called with no name argument takes the object key, and drizzle's `casing` option (`drizzle(client, {
casing: 'snake_case' })`, and drizzle-kit's `casing`) renames such a column when it builds queries
and migrations, not on the table object, so the key is not the storage name. The adapter refuses a
column whose `keyAsName` is `true` with an `Error` naming the column and the fix, before any column
is mapped. `JSON.stringify(toJSON(schema))` is the wire form, raw UTF-8, byte-exact with the other
adapters' writers.
