# cfqent

ent schemas to a constructs-for-quicksight `TableSchema`, from the field descriptors a schema's
`Fields()` and `Mixin()` return. No generated client, no database, no `go generate`.

## Install

The adapter depends on `cfqcore`, the jsii-generated Go package of `@cfq/core`. Until the packages
are published, build it with `jsii-pacmak` and point the module at the output:

    cd adapters/go/cfq-ent
    go mod edit -replace github.com/awslabs/constructs-for-quicksight-go/cfqcore=../../../packages/core/dist/go/cfqcore
    go mod tidy
    go test ./...

`go.mod` already carries that `replace` (and one for the sibling module `cfqwire`).

## Use

    s, err := cfqent.TableSchema(schema.InventoryItem{})
    var unmapped *cfqwire.UnmappedColumnTypeError
    if errors.As(err, &unmapped) { /* supply the type: */ }
    s, err = cfqent.TableSchemaWithOverrides(schema.Attachment{}, map[string]cfqcore.QsType{"meta": cfqcore.QsType_STRING})
    wire, _ := cfqent.ToJSON(s)

## Type map

| ent `field.Type`                                                                                                                 | QuickSight type |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `TypeBool`                                                                                                                       | `BOOLEAN`       |
| `TypeTime`                                                                                                                       | `DATETIME`      |
| `TypeString`, `TypeEnum` (string-stored), `TypeUUID` (the one documented exception: a UUID's canonical text form is unambiguous) | `STRING`        |
| `Int`, `Int8`..`Int64`, `Uint8`, `Uint16`, `Uint32`                                                                              | `INTEGER`       |
| `TypeFloat32`, `TypeFloat64`                                                                                                     | `DECIMAL`       |
| `TypeJSON` (`field.JSON`: the ORM itself types the column as JSON)                                                               | `JSON`          |
| `Uint64`, `Uint` (they overflow the signed 64-bit `INTEGER`), `TypeBytes`, `TypeOther`                                           | refused         |

Two fields stored in one column (the same `StorageKey`, a mixin field and an own field, or a declared
field stored as `id` beside ent's implicit `id`) are refused, naming both fields: `source type "column
mapped by more than one field: <first>, <second>"`. ent's code generation rejects such a schema; this
adapter runs without it, so the check is here. It runs after the edge check and before the override keys.

The column name is the STORAGE name: `StorageKey` when set, else the field name (ent exposes both;
the adapter never emits the field name over a `StorageKey`); the overrides map is keyed by it and a
refusal names it, and a key that names no column of the table is refused with the plain error
`overrides name columns that are not in table "<t>": <k>` before any column is mapped. No column
name is refused: a name or a `Comment` may hold any character, and `cfqwire.Marshal` writes it raw but
for `"`, `\` and the control characters. ent has no time-of-day field type, so the time-of-day refusal
the other adapters carry has no case here. Columns are
ordered primary key first, then by name in UTF-16 code-unit order (`cfqwire.Order`). Nullable is
`Optional` ("Nullable in the database"); `Nillable` only shapes the Go struct and is ignored. The
implicit `id` ent adds to every schema is emitted as an `INTEGER` primary key unless the schema
declares a field NAMED `id`, in which case that field's storage name (`StorageKey`, say `oid`) is the
primary key and its type applies. A unique edge that is not bound to a field with `.Field(...)` is
refused, both self-referencing inline orders included (`edge.To("children", T.Type).From("parent").Unique()`,
whose own descriptor is the unique inverse, and `edge.To("parent", T.Type).Unique().From("children")`,
whose unique assoc sits in the descriptor's `Ref`): ent adds a foreign-key column for it that `Fields()`
does not list. Edges are checked before fields and override keys, so a schema with an unbound unique
edge reports the edge even when a field or an override key is also wrong. The table name is the
`entsql.Annotation` `Table` when set, else the pluralized snake_case type name; for a type name whose
acronym casing ent snakes differently (`UserAPI`), set the annotation.
