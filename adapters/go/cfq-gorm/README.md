# cfqgorm

GORM model structs to a constructs-for-quicksight `TableSchema`, through `schema.Parse` and nothing
else: no `*gorm.DB`, no connection; the one dialect fact the adapter can use, for a `type:serial` tag, is
the dialector name you pass (`db.Dialector.Name()`), never a dialector it holds.

## Install

The adapter depends on `cfqcore`, the jsii-generated Go package of `@cfq/core`. Until the packages
are published, build it with `jsii-pacmak` (`yarn build && yarn pacmak` at the repository root) and
point the module at the output:

    cd adapters/go/cfq-gorm
    go mod edit -replace github.com/awslabs/constructs-for-quicksight-go/cfqcore=../../../packages/core/dist/go/cfqcore
    go mod tidy
    go test ./...

`go.mod` already carries that `replace` (and one for the sibling module `cfqwire`), so after a pacmak
build `go test ./...` works as is.

## Use

    s, err := cfqgorm.TableSchema(&InventoryItem{})
    var unmapped *cfqwire.UnmappedColumnTypeError
    if errors.As(err, &unmapped) { /* supply the type: */ }
    s, err = cfqgorm.TableSchemaWithOverrides(&InventoryItem{}, map[string]cfqcore.QsType{"meta": cfqcore.QsType_STRING})
    s, err = cfqgorm.TableSchemaWithDialect(&InventoryItem{}, db.Dialector.Name(), nil) // the dialect hint, for a `type:serial` tag
    wire, _ := cfqgorm.ToJSON(s)   // the wire form core accepts

## Type map

The type comes from the Go kind (`Field.GORMDataType`), never from a `type:` tag's DDL text, which is
ignored as Java ignores `columnDefinition` and EF ignores `HasColumnType`: `type:json` on a `string`
is `STRING`, `type:decimal(10,2)` on a `float64` is `DECIMAL`. A Go type that tells GORM its column is JSON
through the `GormDataType()` hook (answering `json`, as `gorm.io/datatypes.JSON` does) is `JSON`: the ORM
itself types that column. A `refused` serial or unsigned column names the cause in its source type: the
tag text where the tag decided, the Go kind or GORM's data type where the kind decided (a `uint64` tagged
`type:serial` under `postgres` reads `uint64`). Four tag families are read, each decided
by one anchored word-prefix rule (every parenthesized argument list stripped, the words up to the first
constraint keyword read case-insensitively and whole, the first word deciding, so `type:timestamp` is
not `time`, `uuid_text` is not `uuid`, and a trailing `not null` never turns a refusal into a mapping):
a first word `uuid` maps to `STRING`; a first word `time` or `timetz` (`type:time`, `type:time(6)`,
`type:time with time zone`) refuses the column as a time-of-day storage type; a first word `bigint`,
`int8` or `int64` with `unsigned` or `zerofill` anywhere before the first constraint keyword
(`type:bigint unsigned`, `type:BIGINT(20) UNSIGNED`, `type:int8 unsigned`) refuses it as an unsigned
64-bit storage type; and a first word `serial` (`type:serial`) is judged by the dialect name you pass to
`TableSchemaWithDialect` (`db.Dialector.Name()`), normalized to a closed allowlist first: under `mysql`
(MariaDB rides the same driver) it is `BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE` and the column is
refused; under `postgres`, `sqlite` or `sqlserver` (and the other allowlisted names, `postgresql`, `mssql`,
`oracle`, `cockroachdb`) the word decides nothing and the Go kind does (an `int64` is `INTEGER` by the table
below, a `string` is `STRING`); `TableSchema` and `TableSchemaWithOverrides` pass no dialect, and a name
outside the allowlist is no dialect either, so there it is refused, the fail-closed side, with the override as
the remedy. The adapter still opens nothing: the dialect is a string you pass, never a connection.

| Go kind (GORM `GORMDataType`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | QuickSight type                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `bool`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `BOOLEAN`                                                                             |
| `int` (every signed width), `uint8`, `uint16`, `uint32`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `INTEGER`                                                                             |
| `float`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `DECIMAL`                                                                             |
| `string`; the `type:uuid` tag (the one documented exception: a UUID's canonical text form is unambiguous)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `STRING`                                                                              |
| `time` (a `time.Time` field with no `type:time` tag)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `DATETIME`                                                                            |
| a `type:time` tag in any of its spellings (time of day: QuickSight has no such type, and until a measurement shows how the service ingests a time-only column declared `DATETIME` the adapter will not guess; choose with an override)                                                                                                                                                                                                                                                                                                                                                                                    | refused                                                                               |
| a `type:serial` tag under the dialect `postgres`, `sqlite`, `sqlserver` or another allowlisted non-MySQL dialect passed to `TableSchemaWithDialect`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | no family: the Go kind's mapping decides (`int64` to `INTEGER`, `string` to `STRING`) |
| `uint64`, `uint`, `uintptr` by Go kind (`reflect.Uint64`, `reflect.Uint`, `reflect.Uintptr`) whatever a `size:` tag says (a `size:` tag is DDL text and changes neither a refusal nor a mapping), a `type:bigint unsigned` (`type:int8 unsigned`, `type:int64 unsigned`) tag on any field, and a `type:serial` tag under `mysql`, with no dialect passed, or under a dialect name outside the allowlist (they overflow the signed 64-bit `INTEGER`, or cannot be told apart from one; override to `DECIMAL` for a column you know fits, `INTEGER` for a PostgreSQL `serial` read with no dialect), `bytes`, anything else | refused                                                                               |

GORM refuses a struct that holds a `uintptr` field while it parses the model (`unsupported data type`), so
that kind surfaces as the wrapped parse error `cfqgorm: parse <type>: <err>` and an override cannot reach it.

Nullable is `!NotNull && !PrimaryKey`: GORM does not infer `NOT NULL` from a non-pointer Go type, so
tag your columns. Embedded structs arrive flattened with their `embeddedPrefix`; relationship fields
are not columns and are skipped. The table name comes from GORM's default naming strategy
(snake_case, pluralized) or `TableName()` on the model. Column names are the STORAGE names GORM
resolved (`DBName`: the `column:` tag, else the naming strategy), never the Go field names; the
overrides map is keyed by them and a refusal names them, and a key that names no column of the table
is refused with the plain error `overrides name columns that are not in table "<t>": <k>` before any
column is mapped. No column name is refused: a name or a `comment:` tag may hold any character, and
`cfqwire.Marshal` writes it raw but for `"`, `\` and the control characters (its post-pass restores
U+2028 and U+2029, which Go's encoder escapes, to raw bytes); an empty `comment:` tag is no description,
and the writer omits `description` when it is absent or empty. The columns are ordered primary key
first, then by name in UTF-16 code-unit order (`cfqwire.Order`, not `strings.Compare`).
