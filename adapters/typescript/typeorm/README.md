# @cfq/adapter-typeorm

    import { tableSchemaFromTypeOrm, toJSON } from '@cfq/adapter-typeorm';
    const schema = tableSchemaFromTypeOrm(dataSource.getMetadata(Order));
    const wire = toJSON(schema);

Without a database, build the metadata from the entity classes alone:

    import { DataSource } from 'typeorm';
    import { ConnectionMetadataBuilder } from 'typeorm/connection/ConnectionMetadataBuilder';
    const ds = new DataSource({ type: 'postgres', entities: [Order] });   // never initialized
    const [meta] = await new ConnectionMetadataBuilder(ds).buildEntityMetadatas([Order]);

Column types are read through the driver's normalization (`metadata.connection.driver.normalizeType`),
so `@Column() count!: number` is `integer` under the postgres driver and `simple-json` is the `text`
column it is stored in (`STRING`; pass `{ overrides: { blob: QsType.JSON } }` for `JSON`). One type is
decided before that read: a column declared boolean (`@Column() paid!: boolean`, `type: 'boolean'`,
`type: 'bool'`) is `BOOLEAN` under every driver, although the mysql driver stores it as `tinyint`
(MySQL's `BOOLEAN` is `TINYINT(1)`) and the mssql driver as `bit`; a column you declare as `tinyint`
is `INTEGER` and one you declare as `bit` is refused (a bit string on PostgreSQL), because neither
declaration says boolean. A `@VirtualColumn` (`isVirtualProperty`, a property with no column in the
table) is dropped, the one filter TypeORM's own table builder applies. Every other column of
`metadata.columns` stays, the ones TypeORM synthesizes itself (`isVirtual`) included: the
foreign-key column of a `@ManyToOne` or owning `@OneToOne` written without a `@JoinColumn`
(`customerId` for `@ManyToOne(() => Customer) customer`), the two key columns of a `@ManyToMany`
junction entity, and the discriminator column of a single-table-inheritance parent. The primary key
names kept columns only.
Binary, bit, array, interval, spatial, range, network and other types without a QuickSight
`InputColumn` counterpart throw `UnmappedColumnTypeError` (message `unmapped column type: table
"<t>", column "<c>", source type "<s>"`); pass `{ overrides: { column_name: QsType.STRING } }` to
choose a type explicitly. An override key that names no column throws `Error` with the message
`overrides name columns that are not in table "<t>": <k>` before any column is mapped; several unknown
keys are listed in UTF-16 code-unit order, whatever order they were given. The resolved
column type is the type mapped, never the property's TypeScript type: `@Column({ type: 'bigint' })
customerId!: string` is `INTEGER`, and a `transformer` changes nothing. Time columns (`time`,
`timetz` and their long spellings) are refused: QuickSight has no time-of-day input type, and until
a measurement record shows how the service ingests a time-only column declared `DATETIME` the
adapter will not guess; choose the type with `overrides`. A 64-bit column with `unsigned: true` is
refused because an unsigned 64-bit value overflows QuickSight's signed 64-bit `INTEGER`; override to
`DECIMAL` for a column you know fits (`unsigned: true` on `int` fits and maps). `bigint`, `int8` and
`int64` are refused only with `unsigned: true`; `unsigned big int` declares unsignedness in its name,
so it is refused whether or not `unsigned` is set. `uuid` columns map to
`STRING`; `enum` and `simple-enum` columns are string-stored and map to `STRING`. No column name is
refused: a name or a `comment` may hold any character, and the writer escapes only `"`, `\` and the
control characters. `overrides` is read as own properties, so a column named `constructor`,
`toString` or `__proto__` is typed from the type map unless an override names it (write the
`__proto__` key in the computed form, `{ ['__proto__']: QsType.STRING }`, so it is an own property of
the literal). An empty `comment` is no description: the wire form omits `description` when it
is absent or empty.

Columns are emitted in canonical order: primary key columns first, in key order, then the rest
sorted by name, ordinal, by UTF-16 code unit (`Zeta` before `alpha`; no locale, no case folding).
The column name is the storage (database) name (`databaseName`), never the property name;
`overrides` is keyed by it and the refusal message names it. `JSON.stringify(toJSON(schema))` is the
wire form, raw UTF-8, byte-exact with the other adapters' writers.
