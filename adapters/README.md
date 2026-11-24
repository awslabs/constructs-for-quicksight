# ORM adapters

One adapter per ORM, each in its own language, each reading the ORM's metadata and emitting the core
`TableSchema` (as the jsii-generated struct of that language, and as the adapter wire JSON). The
adapters are not jsii packages: jsii cannot express the native ORM types, and an adapter's whole job
is to read them.

| directory                             | language   | input                                  | entry point                                                           |
| ------------------------------------- | ---------- | -------------------------------------- | --------------------------------------------------------------------- |
| `python/cfq-sqlalchemy`               | Python     | SQLAlchemy `Table` / `MetaData`        | `table_schema`, `metadata_schemas`                                    |
| `typescript/{prisma,drizzle,typeorm}` | TypeScript | DMMF, Drizzle tables, `EntityMetadata` | `tableSchemaFrom*`                                                    |
| `java/cfq-jpa`                        | Java 17    | JPA `EntityType`, Hibernate `Metadata` | `CfqJpa.tableSchema`, `CfqJpa.fromHibernateMetadata`                  |
| `dotnet/Cfq.EfCore`                   | .NET 8     | EF Core `IEntityType`, `IModel`        | `CfqEfCore.TableSchema`, `CfqEfCore.FromModel`                        |
| `go/cfq-gorm`                         | Go 1.26    | GORM model structs                     | `cfqgorm.TableSchema`                                                 |
| `go/cfq-ent`                          | Go 1.26    | ent schemas                            | `cfqent.TableSchema`                                                  |
| `go/cfqwire`                          | Go 1.26    | (shared by the Go adapters)            | `cfqwire.Marshal`, `cfqwire.Order`, `cfqwire.UnmappedColumnTypeError` |

Every adapter in this directory follows the same rules, so a dashboard sees the same `InputColumns`
whichever language described the table:

- Column-type mapping is an explicit table per adapter; a type outside it is refused with
  `unmapped column type: table "<t>", column "<c>", source type "<s>"`. No adapter guesses `STRING`,
  with one documented exception: UUID columns map to `STRING`, because a UUID's canonical text form
  is unambiguous. JSON has one rule in every language: a column the ORM itself types as JSON maps to
  `JSON` (SQLAlchemy `JSON` and the dialect JSON and JSONB types, Prisma `Json`, Drizzle `json()` and
  `jsonb()`, TypeORM `json` and `jsonb`, ent `field.JSON`, a GORM Go type whose `GormDataType()` answers
  `json`, a Hibernate mapping whose resolved JDBC type is `SqlTypes.JSON` on either Java path, and in EF
  Core `JsonDocument`, `JsonElement` and a primitive collection that the provider stores as JSON text).
  A native array column (an Npgsql `integer[]` or `text[]` primitive collection) is refused, naming the
  overrides map, because it is not a JSON column. JSON spelled
  only as DDL text on a text-typed field (a JPA `columnDefinition`, an EF `HasColumnType`, a GORM `type:`
  tag on a `string`) stays `STRING` under the DDL-text rule below, and the overrides map is the route to
  `JSON`. `JSON` is one of the `InputColumn` types in the QuickSight API reference
  (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_InputColumn.html). Types are STORAGE types: an enum maps by how it is stored (string-stored to `STRING`,
  integer-stored to `INTEGER`), a converted attribute by what the converter writes, and DDL type text
  (`columnDefinition`, `HasColumnType`, a GORM `type:` tag) is ignored in favor of the language type.
  Unsigned 64-bit storage types (`ulong`, a GORM field whose Go kind is `uint64`, `uint` or `uintptr`
  whatever a `size:` tag says, ent `TypeUint64`, a TypeORM or Drizzle 64-bit column with its unsigned
  flag, SQLAlchemy `mysql.BIGINT(unsigned=True)` or `zerofill=True`, Prisma `@db.UnsignedBigInt`, and
  the DDL spelling `bigint unsigned` (`int8 unsigned`, `int64 unsigned`) in a JPA `columnDefinition`, an EF
  `HasColumnType` or a GORM `type:` tag) are refused because they overflow QuickSight's signed 64-bit
  `INTEGER`; every narrower integer maps. A DDL text whose first word is `serial` means two types, MySQL's
  and MariaDB's `SERIAL` (`BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE`) and PostgreSQL's signed 32-bit
  `serial`, so it is judged by the dialect hint the CALLER supplies (EF Core's `providerName`, GORM's
  `TableSchemaWithDialect` dialect name, Prisma's `options.dialect`, SQLAlchemy's `dialect=`; no adapter
  reads one from its ORM; the SQLAlchemy keyword is RESERVED: that adapter reads no DDL text today, so
  `dialect=` is type-checked and carried and judges nothing, as its own README says), the hint NORMALIZED to one closed allowlist in every language: `mysql`,
  `mariadb`, a `mysql+` spelling and a provider name containing `MySql` or `MariaDb` are the MySQL hint;
  `postgresql`, `postgres`, `sqlite`, `mssql`, `oracle`, `sqlserver`, `cockroachdb`, their `+<driver>`
  forms and the EF Core provider names for PostgreSQL, SQL Server, SQLite and Oracle are the other
  dialects; anything else, the empty string included, is no hint. The word is refused under MySQL or
  MariaDB; under an allowlisted other dialect it is no DDL family and the language type decides (a `long`
  or `int64` is `INTEGER` by its own table, a `string` is `STRING`), never a direct `INTEGER` off the word;
  and it is refused when no dialect is known (a JPA `columnDefinition` always; an EF Core or GORM read
  given no hint, or a hint outside the allowlist), with the override as the remedy. Time-of-day storage
  types (`LocalTime`, `TimeOnly`, a GORM `type:time` tag, SQLAlchemy `Time`, Drizzle `time()`, TypeORM
  `time`, Prisma `DateTime @db.Time`) are refused until a measurement record shows how QuickSight ingests
  a time-only column declared `DATETIME`. The DDL families (`time` and `timetz`; `bigint`, `int8` or
  `int64` with `unsigned` or `zerofill`; `serial` by itself; `uuid`) are decided by one anchored
  word-prefix rule (every parenthesized argument list stripped, the words up to the first constraint
  keyword read case-insensitively and whole, the first word deciding, so `timestamp` is not `time` and a
  trailing `NOT NULL` never turns a refusal into a mapping), and none lifts a refusal into a mapping (a
  `serial` under an allowlisted non-MySQL hint is no family at all, and the language type's own verdict
  stands). Associations are refused; no adapter chases a join column.
- An overrides map by STORAGE column name supplies a type the adapter would refuse or map differently.
  A key that names no column of the table is refused, never ignored, with
  `overrides name columns that are not in table "<t>": <k>` before any column is mapped; on the
  multi-table entry points (`fromHibernateMetadata`, `fromEntityManagerFactory`, `FromModel`, Python's
  `metadata_schemas`) the outer key is the table's key in ONE key space: `<schema>.<table>` (`sales.orders`)
  when the mapping names a schema (SQLAlchemy `MetaData.tables`, `@Table(schema)` or Hibernate's
  `hibernate.default_schema`, EF Core `GetSchema()`, whose default schema is included), else the
  bare table name, which names only a table with no schema at all. A bare key for a table whose
  effective schema is named is refused as an unknown key, and so is a map that names one table under both
  spellings; nothing is merged or dropped. Hibernate's default schema is read from the setting
  on the registry or the factory, not from the boot table, which does not carry it, and both Java entry
  points read it the same way; the catalog is never part of the key and the wire `name` stays the bare table name. An
  outer key that names no table of the model is refused the same way, with the ONE
  text every language uses, `overrides name tables that are not in the model: <k1>, <k2>`, the unknown
  keys in canonical (UTF-16 code-unit) order, raised BEFORE any table is read. No column name is refused:
  every writer below writes U+2028 and U+2029 raw, Go's through a post-processing step over the encoder's
  bytes. An empty column comment is no description: every writer omits `description` when it is absent
  or empty.
- Columns carry their STORAGE name, the database column the ORM resolved (`@Column(name)`,
  `HasColumnName`, the GORM `column:` tag, ent `StorageKey`), never the model's field or attribute name.
- Columns are in canonical order: primary key first, then the rest sorted by name, ordinal, by UTF-16
  code unit (Java `String.compareTo`, .NET `StringComparer.Ordinal`, Go `cfqwire.Order` over
  `utf16.Encode`, never `strings.Compare`; `Zeta` before `alpha`, no locale, no case folding; a
  supplementary-plane name sorts before a BMP name above U+E000, which the golden pins). The contract is
  written once, with `typescript/common/src/order.ts` as the reference and one helper per language following
  it: a key name that is not among the column names is ignored, a repeated key name is kept once. The one
  exception to "in key order" is cfq-jpa's metamodel path (`tableSchema`, `fromEntityManagerFactory`), which
  sorts a composite `@IdClass` key by column name because the metamodel hands the id attributes back as a
  Set, while `fromHibernateMetadata` keeps the bound order, so one entity can serialize a different
  `primaryKey` array through the two Java entry points.
- The wire JSON has one key order (`name`, `columns` with `name`, `qsType`, `nullable`, `description`,
  then `primaryKey`, `provenance`); `nullable` is always written and an unset one is written as
  `true`; `testdata/README.md` documents it and `testdata/expected/` holds the shared golden every
  adapter reproduces from its own fixture model. The writer is one named call per language under ONE
  escape rule (only `"`, `\` and the control characters are escaped, the short forms as themselves and
  the rest with lowercase hex; everything else, non-ASCII, `<`, `>`, `&`, U+00A0, U+2028 and U+2029, is
  raw): Jackson `writeValueAsString` with a custom `CharacterEscapes`, `System.Text.Json` with a
  hand-written `JavaScriptEncoder` subclass, Go `cfqwire.Marshal` over a `json.Encoder` with
  `SetEscapeHTML(false)` and a post-processing step for the two separators, Python
  `json.dumps(..., ensure_ascii=False, separators=(",", ":"))`, Node `JSON.stringify`; compact; every
  writer test compares bytes against the golden, whose `status` description holds a control character and
  a no-break space for that purpose.

Each adapter depends on the generated core package for its language, built by `jsii-pacmak` into
`packages/core/dist/<lang>/`. The install commands (`mvn install:install-file`, the solution's
`nuget.config` with its `cfq-local` source, `go mod edit -replace`) are in each adapter's README and are
the same the CI jobs `adapter-java`, `adapter-dotnet` and `adapter-go` rely on.
