# Cfq.EfCore

EF Core `IModel` to a constructs-for-quicksight `TableSchema`.

## Install

The adapter depends on `Cfq.Core`, the jsii-generated .NET package of `@cfq/core`. Until the packages
are published, build it with `jsii-pacmak` and register the output directory as a NuGet source:

    CORE_VERSION="$(node -p "require('./packages/core/package.json').version")"
    dotnet test adapters/dotnet/Cfq.EfCore/Cfq.EfCore.sln -p:CfqCoreVersion="${CORE_VERSION}"

`adapters/dotnet/Cfq.EfCore/nuget.config` lists that directory as the `cfq-local` source and clears
every other source, so the solution never reads the user-level NuGet config; to point the feed at
another pacmak output, run `dotnet nuget update source cfq-local --source <dir> --configfile
adapters/dotnet/Cfq.EfCore/nuget.config`.

## Use

    using var context = new MyDbContext(options);          // the model is built, nothing is queried
    string provider = context.Database.ProviderName!;      // the dialect hint; decides a `serial` store type
    ITableSchema schema = CfqEfCore.TableSchema(context.Model.FindEntityType(typeof(InventoryItem))!, providerName: provider);
    string json = CfqEfCore.ToJson(schema);                 // the wire form core accepts
    IReadOnlyList<ITableSchema> all = CfqEfCore.FromModel(context.Model, providerName: provider);

Without a `DbContext`, a provider's convention-set builder gives a model:
`SqlServerConventionSetBuilder.CreateModelBuilder()`, configure, `FinalizeModel()`. No connection is
opened either way. `providerName` is optional: a finalized model carries no provider name the adapter can
read, so pass `DbContext.Database.ProviderName` when you have one; without it no dialect is known and a
`serial` store type is refused (below).

## Type map

The store CLR type is `property.GetTypeMapping().Converter?.ProviderClrType ?? property.ClrType`
with `Nullable<T>` unwrapped, so an enum is `INTEGER` (EF's default storage) unless it has a string
conversion, and `HasColumnType("decimal(18,2)")` leaves `decimal` as `DECIMAL`: DDL type text is
ignored, with three families read and none lifting a refusal into a mapping, each decided by one
anchored word-prefix rule (every parenthesized argument list stripped, the words up to the first
constraint keyword read case-insensitively and whole, the first word deciding, so `timestamp` is not
`time`, `uuid_text` is not `uuid`, and a trailing `NOT NULL` never turns a refusal into a mapping): a
store type whose first word is `uuid` marks the UUID exception and maps to `STRING`; `time` or `timetz`
(`time(7)`, `time with time zone`) marks a time-of-day storage type and refuses the column; `bigint`,
`int8` or `int64` with `unsigned` or `zerofill` anywhere before the first constraint keyword (`bigint
unsigned`, `BIGINT(20) UNSIGNED NOT NULL`, `INT8 UNSIGNED`) marks an unsigned 64-bit storage type and
refuses the column. A first word `serial` is judged by the provider you pass as `providerName`
(`DbContext.Database.ProviderName`), normalized to a closed allowlist first: under a MySQL or MariaDB
provider (`Pomelo.EntityFrameworkCore.MySql`, `MySql.EntityFrameworkCore`, a MariaDB provider through them)
it is `BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE` and the column is refused; under PostgreSQL
(`Npgsql.EntityFrameworkCore.PostgreSQL`), SQL Server (`Microsoft.EntityFrameworkCore.SqlServer`), SQLite
(`Microsoft.EntityFrameworkCore.Sqlite`) or Oracle (`Oracle.EntityFrameworkCore`) the word decides nothing
and the store CLR type does (a `long` is `INTEGER` by the table below, a `string` is `STRING`); with no
provider passed, an empty string, or a provider name outside that list nothing is known and the column is
refused, the fail-closed side, with the override as the remedy.

| store CLR type                                                                                                                                                                                                                                                                                                                                                                                                                                   | QuickSight type                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `int`, `long`, `short`, `byte`, `sbyte`, `uint`, `ushort`                                                                                                                                                                                                                                                                                                                                                                                        | `INTEGER`                                                                                          |
| `decimal`, `double`, `float`                                                                                                                                                                                                                                                                                                                                                                                                                     | `DECIMAL`                                                                                          |
| `string`; `Guid` (the one documented exception: its canonical text form is unambiguous)                                                                                                                                                                                                                                                                                                                                                          | `STRING`                                                                                           |
| `bool`                                                                                                                                                                                                                                                                                                                                                                                                                                           | `BOOLEAN`                                                                                          |
| `DateTime`, `DateTimeOffset`, `DateOnly`                                                                                                                                                                                                                                                                                                                                                                                                         | `DATETIME`                                                                                         |
| `TimeOnly`, `TimeSpan`, any column whose store type is a `time` spelling (time of day: QuickSight has no such type, and until a measurement record shows how the service ingests a time-only column declared `DATETIME` the adapter will not guess; choose with an override)                                                                                                                                                                     | refused                                                                                            |
| `ulong`, any column whose store type is `bigint unsigned` (`int8 unsigned`, `int64 unsigned`), or `serial` under a MySQL or MariaDB provider, with no provider passed, or under a provider name outside the allowlist (all overflow the signed 64-bit `INTEGER`, or cannot be told apart from one; override to `DECIMAL` for a column you know fits, `INTEGER` for a PostgreSQL `serial` read with no provider), `byte[]`, `char`, anything else | refused                                                                                            |
| a `serial` store type under an allowlisted non-MySQL provider (PostgreSQL, SQL Server, SQLite, Oracle)                                                                                                                                                                                                                                                                                                                                           | no family: the store CLR type's own line above decides (`long` to `INTEGER`, `string` to `STRING`) |

`JsonDocument`, `JsonElement` and an EF Core 8 primitive collection that the provider stores as JSON text
(SQL Server's `nvarchar(max)`) map to `JSON`, as the ORM itself types those columns as JSON. A primitive
collection stored as a native array (Npgsql's `integer[]` or `text[]`) is refused with
`UnmappedColumnTypeException`, pointing at the overrides map. A `string` property whose store type is only
`HasColumnType("json")` stays `STRING`, and the overrides map is the route to `JSON`.

A refusal is `UnmappedColumnTypeException` with the message
`unmapped column type: table "<t>", column "<c>", source type "<CLR type> (<GetColumnType()>)"`.
`<c>` is the STORAGE name. Pass an overrides dictionary (by that storage name, never the property
name; for `FromModel`, by table key then storage name, the table key being `<schema>.<table>` when the
mapping names a schema, the model's default schema included, else the bare table name, which names only a
table with no schema) to supply the type yourself; a key that names
no column of the table is refused with
`ArgumentException("overrides name columns that are not in table \"<t>\": <k>")` before any column
is mapped, so a key spelled after the property never silently fails to apply, and a `FromModel` table
key that names no table of the model is refused the same way, before any entity is read, with
`overrides name tables that are not in the model: <k1>, <k2>` (the unknown keys in ordinal, UTF-16
code-unit order; the same text in Java and Python). The unknown column keys of `TableSchema` are listed in
ordinal order too, whatever order the dictionary enumerates in. An empty `HasComment` is no description: the
wire form omits `description` when it is absent or empty. Owned types, EF Core 8
complex types, inheritance hierarchies and table splitting (two entity types on one table) are
refused, not flattened; the table's schema (`GetSchema()`) is not carried in the wire name, only in the
`FromModel` override key (a bare key for a table in the model's default schema is refused as an unknown
key, and so is a map that names one table under both spellings); keyless entity types
mapped to no table are omitted from `FromModel`. Columns carry their STORAGE name
(`GetColumnName(storeObject)`, so `HasColumnName` wins over the property name) and are ordered
primary key first, then by name under `StringComparer.Ordinal` (UTF-16 code units, the same
order in every adapter). No column name is refused: a name or a `HasComment` may hold any character. The wire JSON is
written with `System.Text.Json` and a hand-written `JavaScriptEncoder` subclass that escapes only
`"`, `\` and the control characters (the short forms, else a lowercase-hex escape) and writes every
other character raw, a supplementary-plane name such as `📦_count` included (every built-in encoder,
`UnsafeRelaxedJsonEscaping` included, would write it as a surrogate pair), so the bytes are the ones
the Java and Go writers produce.
