# @cfq/adapter-prisma

    import { getDMMF } from '@prisma/get-dmmf';
    import { tableSchemaFromPrisma, toJSON } from '@cfq/adapter-prisma';

    const parsed = getDMMF({ datamodel: schemaSource });
    if (!('datamodel' in parsed)) throw new Error(parsed.reason);
    const schema = tableSchemaFromPrisma(parsed, 'Order');
    const wire = toJSON(schema);

The adapter reads a `DMMF.Document` from any producer (`@prisma/internals`'s `getDMMF` returns the
same document in a Promise). Its own test dependency is `@prisma/get-dmmf`, the WASM-backed parser
itself, whose dependency closure holds no `@prisma/engines`: no install of this package or of its
test dependencies downloads an engine binary (`tests/supply-chain.test.ts` reads the root lockfile
and the installed tree for it and fails on an engine package or an install-time script).

Column names and the table name are the database names (`@map`, `@@map`). Relation fields are
not columns and are skipped. `Bytes`, `Unsupported(...)` and scalar lists have no QuickSight
`InputColumn` type and throw `UnmappedColumnTypeError` (message `unmapped column type: table "<t>",
column "<c>", source type "<s>"`, where `<t>` is the storage table name, `@@map` when the model has
one); pass `{ overrides: { column_name: QsType.STRING } }` to choose a
type explicitly. An override key that names no column throws `Error` with the message
`overrides name columns that are not in table "<t>": <k>` before any column is mapped; several unknown
keys are listed in UTF-16 code-unit order, whatever order they were given. `overrides` is read by its
own entries only, so a column named `constructor`, `__proto__` or `toString` is mapped like any other
and an override keyed by such a name applies. The scalar
type is the type mapped; every native type attribute (`@db.*`) is read, but the adapter acts on two
families alone and never maps by one, so `Decimal @db.Money` is `DECIMAL`: `DateTime @db.Time` and
`@db.Timetz` are time-of-day types QuickSight has no counterpart for, refused until a measurement
record shows how the service ingests one (choose with `overrides`: `DATETIME` when the values carry
a date, `STRING` otherwise), and `BigInt @db.UnsignedBigInt` overflows QuickSight's signed 64-bit
`INTEGER` (override to `DECIMAL` for a column you know fits; `Int @db.UnsignedInt` fits and maps).
Pass `{ dialect: 'postgresql' }` (your datasource's `provider`: `postgresql`, `mysql`, `sqlite`,
`sqlserver`, `cockroachdb` or `mongodb`) so a native type whose words are judged by the dialect is
judged by yours; the DMMF carries no provider, so the adapter cannot read it for you. No Prisma native
type spells `serial` today, so the option changes no verdict on a schema Prisma validates; the value is
normalized to a closed allowlist before it decides anything: under `mysql` (or `mariadb`, a `mysql+` or `mariadb+`
driver spelling, a MySQL provider name) a `serial` word is refused as unsigned, under `postgresql`,
`sqlite`, `sqlserver` or `cockroachdb` the scalar decides, and with no dialect, an empty string or a
value outside that list (`mongodb` included, where no DDL text exists) the word is refused, the
fail-closed side.
Enums are string-stored and map to `STRING`; a `String @db.Uuid` column is `STRING` because its
scalar is `String` (`@db.Uuid` is classified and not acted on). No column name is refused: a name or a `///` comment may hold any character, and the writer escapes only
`"`, `\` and the control characters. An empty `///` comment is no description: the wire form omits
`description` when it is absent or empty.

Columns are emitted in canonical order: primary key columns first, in key order, then the rest
sorted by name, ordinal, by UTF-16 code unit (`Zeta` before `alpha`; no locale, no case folding).
The column name is the storage (database) name, never the model's field name; `overrides` is keyed
by it and the refusal message names it. `JSON.stringify(toJSON(schema))` is the wire form, raw UTF-8,
byte-exact with the other adapters' writers.
