# cfq-sqlalchemy

Turns a SQLAlchemy `Table`, a whole `MetaData`, a declarative class or a SQLModel model into a
`TableSchema` for constructs-for-quicksight.

    from cfq_sqlalchemy import table_schema, metadata_schemas, model_schema, to_json
    schema = table_schema(orders_table)
    schemas = metadata_schemas(metadata)
    hero = model_schema(Hero)
    wire = to_json(schema)

A column whose type has no QuickSight `InputColumn` counterpart (binary, array, interval, pickle,
a time-of-day `Time`, an unsigned 64-bit `mysql.BIGINT(unsigned=True)` or `mysql.BIGINT(zerofill=True)`,
either of those two reached through `with_variant` for any dialect or returned by a `TypeDecorator`
that overrides `load_dialect_impl` when probed (every built-in dialect is asked for a `Time` answer,
`mysql` for an unsigned one, and a probe that raises is refused too), a `UserDefinedType` or
another type with no `impl` outside SQLAlchemy's documented hierarchy, or a `TypeDecorator` whose
`impl` is one of those) raises `UnmappedColumnType` with the message
`unmapped column type: table "<t>", column "<c>", source type "<s>"`, where `<c>` is the storage
(database column) name and `<s>` names the type that decided: a decorator with every `impl` level
(`EncryptedBlob (impl LargeBinary)`; `Interval` alone, since it is refused before its `impl` is read),
the MySQL flags in words (`BIGINT unsigned`, `BIGINT zerofill`), a variant with its dialect
(`Time via with_variant(mysql)`, `BIGINT unsigned via with_variant(mysql)`) and a dialect impl with
its route (`TIME via load_dialect_impl(sqlite)`, `BIGINT unsigned via load_dialect_impl(mysql)`; a probe
that raised reads `... via load_dialect_impl(oracle) raised ValueError`). Pass `overrides={"column_name": QsType.STRING}`, keyed by that same storage
name, never by the attribute name, to choose a type for it explicitly; an override also replaces the
default for a mappable column, and an override that names no column of the table is a `ValueError`
raised before any column is mapped, with the message `overrides name columns that are not in table
"<t>": <k>` (every unknown key, in the order given, comma-separated). The keyword-only `dialect=` is the
caller-supplied dialect hint, a SQLAlchemy dialect name (`"postgresql"`, `"mysql"`, ...) or a
URL driver spelling (`"mysql+pymysql"`); this adapter reads no DDL text, so it decides nothing today and is
accepted for the day a DDL read needs it (`None` means no hint), and an explicit `dialect=` changes nothing
about the `load_dialect_impl` probe below, which always asks all five built-in dialects whatever you pass.

`metadata_schemas` overrides are keyed by the table's key in `MetaData.tables` (`sales.orders` when a schema is set,
else the bare name), then by storage column name; an outer key that names no table is a `ValueError` listing every
unknown key in UTF-16 code-unit order.

A column is typed by its storage type, the `Column.type` SQLAlchemy resolved, never by the
`Mapped[...]` annotation: `level: Mapped[str] = mapped_column(Integer)` is `INTEGER`. A
`TypeDecorator` is typed by the storage type it wraps, its `impl`: SQLModel's `AutoString` is
`STRING`, its `UTCDateTime` is `DATETIME`, and a decorator of your own over `Text` is `STRING`,
with no special case by name. `Interval` is the one decorator refused before its `impl` is read.

The wire form is `to_json(schema)`; its bytes are `json.dumps(to_json(schema), ensure_ascii=False,
separators=(",", ":"))`, raw UTF-8 with no `\uXXXX`, no indent and no trailing newline (the compact
form), byte-exact with the other adapters' writers (the default `ensure_ascii=True` would escape a
non-ASCII column name).

`Time` columns are refused: QuickSight `InputColumn` has no time-of-day type, and until a measurement
record shows how the service ingests a time-only column declared `DATETIME` the adapter will not
guess; choose the type with `overrides` (`DATETIME` when the source value carries a date, `STRING`
otherwise). `mysql.BIGINT(unsigned=True)` and `mysql.BIGINT(zerofill=True)` columns are refused too
(MySQL makes a ZEROFILL column unsigned): an unsigned 64-bit value overflows QuickSight's signed 64-bit
`INTEGER`; override to `DECIMAL` for a column you know fits. A `with_variant` variant is read for every
dialect: a variant that is `Time` or an unsigned or zerofill `mysql.BIGINT` refuses the column with the
variant named, because the deployed database may be the dialect it names; any other variant changes
nothing. A `TypeDecorator` of your own that overrides `load_dialect_impl` is probed too: every built-in
dialect (`postgresql`, `mysql`, `sqlite`, `mssql`, `oracle`) is asked for its type, whatever `dialect=` you
passed, and a `Time` answer refuses the column, `mysql` is asked for an unsigned or zerofill `BIGINT` answer,
and a probe that raises refuses the column as well, naming the dialect and the exception. `Uuid` columns
map to `STRING`, the one documented exception to "no guessed `STRING`"; `Enum` columns are
string-stored and map to `STRING`. No column name is refused: a name or a comment may hold any
character, and the writer below escapes only `"`, `\` and the control characters.

Columns are emitted in canonical order: primary key columns first, in key order, then the rest
sorted by name, ordinal, by UTF-16 code unit (the key `name.encode('utf-16-be', 'surrogatepass')`,
not Python's default `str` comparison, which is code-point order; `Zeta` sorts before `alpha`, no
locale, no case folding). Declaration order is not kept, so the same table reads the same from every
language's adapter. The column name is the storage name (`Column("Zone")`, `mapped_column("Zone")`),
never the attribute name; `overrides` is keyed by it and the refusal message names it.

## Development

    uv venv .venv
    uv pip install --python .venv --build-constraints ../../../tools/adapter-build-constraints.txt ../../../packages/core/dist/python/cfq_core-*.whl -e '.[sqlmodel,test]'
    uv run --no-sync pytest -q

The `cfq_core` wheel is produced by `jsii-pacmak` in `packages/core` (the `pacmak` CI job). It is named in
the same command as the editable install, so that the dependency of the adapter on `cfq-core` is met by that
file in one resolution, whatever the environment held before, and not by a lookup of the name on an index:
this project publishes nothing to PyPI, and anyone can register the name there. A command that leaves the
wheel out leaves the name to an index. `--build-constraints` builds the editable install with the build
requirements that a release pins (`tools/adapter-build-constraints.txt`), so a run here uses the build backend
that the release uses. CI also installs the wheel that the `adapter-build` job built, not editable, into a
second environment and runs the suite there, where `src/` is not importable. The wheel of the adapter
itself is built from a checkout as [the install page](../../../docs/install.md#use-the-packages-from-a-checkout)
describes. The jsii runtime of `cfq_core` starts a Node process, so Node 22 must be on `PATH` when the
tests run.
