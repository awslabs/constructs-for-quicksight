# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""SQLAlchemy and SQLModel metadata to constructs-for-quicksight TableSchema."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import cfq_core
from sqlalchemy import Column, MetaData, Table

from ._mapping import TIME_REASON, UnmappedColumnType, qs_type_for

__all__ = [
    "ADAPTER",
    "TIME_REASON",
    "UnmappedColumnType",
    "metadata_schemas",
    "model_schema",
    "table_schema",
    "to_json",
]

ADAPTER = "cfq-sqlalchemy"


def _check_dialect(dialect: str | None) -> None:
    """The caller-supplied dialect hint is a SQLAlchemy dialect name, a URL driver spelling such as
    ``mysql+pymysql`` or None. No DDL text is read here, so a closed allowlist of dialect names has
    nothing to decide in this adapter; the value is type-checked and carried, and it adds nothing to
    the ``load_dialect_impl`` probe, which asks all five built-in dialects whatever is passed."""
    if dialect is not None and not isinstance(dialect, str):
        raise TypeError(f"dialect must be a str or None, got {type(dialect).__name__}")


def table_schema(
    table: Table,
    overrides: Mapping[str, cfq_core.QsType] | None = None,
    *,
    dialect: str | None = None,
) -> cfq_core.TableSchema:
    """Build a TableSchema from a SQLAlchemy Table.

    ``overrides`` maps a storage name (``Column.name``, the database column, never the mapped
    attribute) to the QsType to use for it. An override replaces the mapped type for a mappable
    column and accepts a column the type map refuses; a key that names no column is a ValueError
    with the shared text, raised before any column is mapped, every unknown key listed in the
    order given. ``dialect`` is the keyword-only, caller-supplied DIALECT HINT (a SQLAlchemy dialect
    name such as ``"postgresql"`` or ``"mysql"``, a URL driver spelling such as ``"mysql+pymysql"``,
    ``None`` for no hint): this adapter reads no DDL text (SQLAlchemy has no serial type object;
    PostgreSQL's SERIAL is rendered from Integer at DDL time), so the keyword decides nothing today
    and is accepted and type-checked for the day a DDL read needs it, and it adds nothing to the
    ``load_dialect_impl`` probe, which always asks all five built-in dialects. No column NAME is
    refused: a name or a comment may hold any character, and the writer escapes only the JSON
    control set.
    """
    _check_dialect(dialect)
    chosen = dict(overrides or {})
    names = {c.name for c in table.columns}
    unknown = [key for key in chosen if key not in names]
    if unknown:
        raise ValueError(
            f'overrides name columns that are not in table "{table.name}": {", ".join(unknown)}'
        )
    # Columns are visited in canonical order, so the first refusal is deterministic.
    columns = [
        _column_schema(table, column, chosen.get(column.name)) for column in _canonical_columns(table)
    ]
    primary_key = [c.name for c in table.primary_key.columns]
    return cfq_core.TableSchema(
        name=table.name,
        columns=columns,
        primary_key=primary_key or None,
        provenance=cfq_core.TableSchemaProvenance(adapter=ADAPTER, source=_source(table)),
    )


def metadata_schemas(
    md: MetaData,
    overrides: Mapping[str, Mapping[str, cfq_core.QsType]] | None = None,
    *,
    dialect: str | None = None,
) -> list[cfq_core.TableSchema]:
    """Build one TableSchema per table in ``md``, in dependency (``sorted_tables``) order.

    ``overrides`` is keyed by the table's key in ``MetaData.tables`` (``sales.orders`` when a schema
    is set, else the bare name), then by storage column name. An OUTER key that names no table of
    ``md`` is REFUSED, never ignored, with the one text every language uses,
    ``overrides name tables that are not in the model: <k1>, <k2>``, every unknown key in canonical
    (UTF-16 code-unit) order, comma-separated, before any table is read. Each inner map goes through
    ``table_schema``, so an unknown column key there is refused with that function's text.
    ``dialect`` is the keyword-only dialect hint, carried to ``table_schema`` for every table.
    """
    _check_dialect(dialect)
    per_table = dict(overrides or {})
    unknown = sorted(set(per_table) - set(md.tables), key=lambda s: s.encode("utf-16-be", "surrogatepass"))
    if unknown:
        raise ValueError(f"overrides name tables that are not in the model: {', '.join(unknown)}")
    # The lookup uses the same key the check above read, so a schema-qualified table's override applies.
    return [table_schema(t, per_table.get(t.key), dialect=dialect) for t in md.sorted_tables]


def model_schema(
    model: type,
    overrides: Mapping[str, cfq_core.QsType] | None = None,
    *,
    dialect: str | None = None,
) -> cfq_core.TableSchema:
    """Build a TableSchema from a declarative class or a SQLModel model (``table=True``).

    ``TypeError`` when the class has no ``__table__``. ``overrides`` and the keyword-only ``dialect``
    go to ``table_schema`` unchanged.
    """
    table = getattr(model, "__table__", None)
    if table is None:
        raise TypeError(
            f"{model.__qualname__} has no __table__; pass a mapped declarative class or a "
            "SQLModel model declared with table=True"
        )
    return table_schema(table, overrides, dialect=dialect)


def to_json(schema: cfq_core.TableSchema) -> dict[str, Any]:
    """The wire form, in its key order: name, columns (name, qsType, nullable,
    description), primaryKey, provenance (adapter, source).

    The wire key ``qsType`` is the jsii member's name. Optional keys are omitted, never null:
    ``nullable`` is always written and an unset one is written as True (unset means nullable);
    ``description`` is omitted when absent or EMPTY, so an ORM that reports a comment as "" and one
    that reports none give one byte sequence; ``primaryKey`` is omitted when empty. The bytes of a
    schema are ``json.dumps(wire, ensure_ascii=False, separators=(",", ":"))``.
    """
    columns: list[dict[str, Any]] = []
    for c in schema.columns:
        col: dict[str, Any] = {
            "name": c.name,
            "qsType": c.qs_type.value,
            "nullable": True if c.nullable is None else c.nullable,
        }
        if c.description:
            col["description"] = c.description
        columns.append(col)
    out: dict[str, Any] = {"name": schema.name, "columns": columns}
    if schema.primary_key:
        out["primaryKey"] = list(schema.primary_key)
    if schema.provenance is not None:
        out["provenance"] = {
            "adapter": schema.provenance.adapter,
            "source": schema.provenance.source,
        }
    return out


def _canonical_columns(table: Table) -> list[Column]:
    """The canonical column order.

    Primary key columns first, in key order, then every other column sorted by name, ordinal, by
    UTF-16 code unit, ascending: ``Zeta`` sorts before ``alpha``, no locale, no case folding. The
    key is the name's big-endian UTF-16 encoding, whose bytewise order is code-unit order (a
    little-endian key is not: it puts U+0100 before U+00FF); Python's default ``str`` comparison is
    code-point order and differs for a supplementary-plane name next to a BMP name above the
    surrogate range. ``surrogatepass`` keeps a lone surrogate in a name from raising.

    ``Table.columns`` is keyed by ``Column.key``, which may differ from the storage name, so the
    primary key columns are looked up by name through their own mapping.
    """
    by_name = {c.name: c for c in table.columns}
    key_names = [c.name for c in table.primary_key.columns]
    return [by_name[name] for name in _canonical_names(list(by_name), key_names)]


def _canonical_names(names: list[str], primary_key: list[str]) -> list[str]:
    """The canonical order of column NAMES, the contract every adapter's helper follows: primary key
    names first in key order, then every other name sorted by UTF-16 code unit. A key name that is not
    among ``names`` is ignored, and a repeated key name is kept once."""
    present = set(names)
    key: list[str] = []
    for name in primary_key:
        if name in present and name not in key:
            key.append(name)
    keyed = set(key)
    rest = sorted(
        (n for n in names if n not in keyed),
        key=lambda n: n.encode("utf-16-be", "surrogatepass"),
    )
    return key + rest


def _column_schema(
    table: Table, column: Column, override: cfq_core.QsType | None
) -> cfq_core.ColumnSchema:
    qs_type = override if override is not None else qs_type_for(table, column)
    return cfq_core.ColumnSchema(
        name=column.name,  # the storage name: Column("Zone") or mapped_column("Zone"), never the attribute
        qs_type=qs_type,
        nullable=bool(column.nullable),
        description=column.comment,
    )


def _source(table: Table) -> str:
    # Table.schema is the table's own schema when given, else the MetaData's schema. Without one
    # the source is the bare table name rather than the literal "None.orders".
    return f"{table.schema}.{table.name}" if table.schema else table.name
