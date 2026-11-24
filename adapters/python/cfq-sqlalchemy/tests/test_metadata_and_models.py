# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

from datetime import datetime
from typing import Optional

import pytest
from cfq_core import QsType
from sqlalchemy import Column, Integer, LargeBinary, MetaData, Numeric, String, Table
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from cfq_sqlalchemy import UnmappedColumnType, metadata_schemas, model_schema


def test_metadata_schemas_returns_one_schema_per_table(metadata):
    schemas = metadata_schemas(metadata)
    assert sorted(s.name for s in schemas) == ["order_lines", "orders"]


def test_metadata_schemas_applies_per_table_overrides(metadata):
    schemas = metadata_schemas(metadata, overrides={"orders": {"total": QsType.STRING}})
    orders = next(s for s in schemas if s.name == "orders")
    assert {c.name: c.qs_type for c in orders.columns}["total"] is QsType.STRING


def test_metadata_schemas_refuses_an_override_for_an_unknown_table(metadata):
    # An OUTER key that names no table is REFUSED, never ignored, with the one text every language
    # uses, every unknown key listed in canonical (UTF-16 code-unit) order, comma-separated, before any
    # table is read; a known outer key beside it is not listed.
    with pytest.raises(ValueError, match=r"^overrides name tables that are not in the model: ghost$"):
        metadata_schemas(metadata, overrides={"ghost": {"x": QsType.STRING}})
    with pytest.raises(ValueError, match=r"^overrides name tables that are not in the model: Zz, ghost$"):
        metadata_schemas(metadata, overrides={"orders": {}, "ghost": {}, "Zz": {}})


def test_metadata_schemas_overrides_are_keyed_by_the_tables_key():
    # MetaData.tables is keyed by the schema-qualified key when a schema is set, and the unknown-key
    # check reads that set; the lookup reads the same key, so an override keyed "sales.orders" applies
    # and one keyed "orders" is refused, never silently skipped.
    md = MetaData(schema="sales")
    Table("orders", md, Column("id", Integer, primary_key=True), Column("total", Numeric(12, 2)))
    forced = metadata_schemas(md, overrides={"sales.orders": {"total": QsType.STRING}})
    assert {c.name: c.qs_type for c in forced[0].columns}["total"] is QsType.STRING
    with pytest.raises(ValueError, match=r"^overrides name tables that are not in the model: orders$"):
        metadata_schemas(md, overrides={"orders": {"total": QsType.STRING}})


def test_metadata_schemas_distinguishes_same_named_tables_in_two_schemas():
    # Two tables named orders in two schemas are told apart by the schema-qualified key, the key space
    # cfq-jpa and Cfq.EfCore use for their multi-table override maps too.
    md = MetaData()
    for schema in ("sales", "archive"):
        Table("orders", md, Column("id", Integer, primary_key=True), Column("total", Numeric(12, 2)), schema=schema)
    out = metadata_schemas(md, overrides={"sales.orders": {"total": QsType.STRING}})
    by_source = {s.provenance.source: {c.name: c.qs_type for c in s.columns} for s in out}
    assert by_source["sales.orders"]["total"] is QsType.STRING
    assert by_source["archive.orders"]["total"] is QsType.DECIMAL


def test_bare_key_is_refused_wherever_the_effective_schema_is_named():
    # The shared control for the other adapters: one key space. A table whose effective schema is named
    # (MetaData(schema=...) or Table(schema=...)) is keyed schema.table and its bare name is an unknown
    # key, refused with the shared text; a table with no schema at all keeps its bare name; a map
    # naming one table under both spellings is refused for the spelling that does not exist.
    default_schema = MetaData(schema="sales")
    Table("orders", default_schema, Column("id", Integer, primary_key=True), Column("total", Numeric(12, 2)))
    explicit_schema = MetaData()
    Table("orders", explicit_schema, Column("id", Integer, primary_key=True), schema="sales")
    for md in (default_schema, explicit_schema):
        with pytest.raises(ValueError, match=r"^overrides name tables that are not in the model: orders$"):
            metadata_schemas(md, overrides={"orders": {"total": QsType.STRING}})
        with pytest.raises(ValueError, match=r"^overrides name tables that are not in the model: orders$"):
            metadata_schemas(md, overrides={"sales.orders": {}, "orders": {}})

    no_schema = MetaData()
    Table("orders", no_schema, Column("id", Integer, primary_key=True), Column("total", Numeric(12, 2)))
    out = metadata_schemas(no_schema, overrides={"orders": {"total": QsType.STRING}})
    assert {c.name: c.qs_type for c in out[0].columns}["total"] is QsType.STRING


class Base(DeclarativeBase):
    pass


class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255), comment="login email")
    nickname: Mapped[Optional[str]]


def test_model_schema_reads_a_declarative_class():
    schema = model_schema(Customer)
    assert schema.name == "customers"
    assert [(c.name, c.qs_type, c.nullable) for c in schema.columns] == [
        ("id", QsType.INTEGER, False),
        ("email", QsType.STRING, False),
        ("nickname", QsType.STRING, True),
    ]
    assert schema.columns[1].description == "login email"
    assert schema.primary_key == ["id"]


def test_model_schema_refuses_a_class_without_a_table():
    class NotMapped:
        pass

    with pytest.raises(TypeError, match="has no __table__"):
        model_schema(NotMapped)


class Blob(Base):
    __tablename__ = "blobs"
    id: Mapped[int] = mapped_column(primary_key=True)
    payload: Mapped[bytes] = mapped_column("payload_bytes", LargeBinary)


def test_overrides_and_the_refusal_use_the_storage_name():
    # The refusal names the storage name (Column.name), never the attribute, and the overrides map is
    # keyed by that same storage name, so the message names the key that silences it.
    with pytest.raises(UnmappedColumnType) as excinfo:
        model_schema(Blob)
    assert excinfo.value.column == "payload_bytes"
    assert 'column "payload_bytes"' in str(excinfo.value)
    forced = model_schema(Blob, overrides={"payload_bytes": QsType.STRING})
    assert [(c.name, c.qs_type) for c in forced.columns] == [("id", QsType.INTEGER), ("payload_bytes", QsType.STRING)]
    with pytest.raises(ValueError, match=r'not in table "blobs": payload$'):
        model_schema(Blob, overrides={"payload": QsType.STRING})


class Converted(Base):
    __tablename__ = "converted"
    id: Mapped[int] = mapped_column(primary_key=True)
    # The annotations say str; the storage types are Integer and Numeric. Column.type, as SQLAlchemy
    # resolved it, decides; the Mapped[...] annotation is never read.
    level: Mapped[str] = mapped_column(Integer)
    ratio: Mapped[str] = mapped_column(Numeric(5, 2))


def test_types_by_the_storage_type_not_the_annotation():
    schema = model_schema(Converted)
    assert [(c.name, c.qs_type) for c in schema.columns] == [
        ("id", QsType.INTEGER),
        ("level", QsType.INTEGER),
        ("ratio", QsType.DECIMAL),
    ]


def test_sqlmodel_string_and_datetime_decorators_map():
    # Only this test needs the sqlmodel extra, so only this test skips without it.
    pytest.importorskip("sqlmodel")
    from sqlmodel import Field, SQLModel

    class Hero(SQLModel, table=True):
        id: Optional[int] = Field(default=None, primary_key=True)
        name: str = Field(index=True)
        secret_name: Optional[str] = None
        age: Optional[int] = None
        joined_at: datetime

    # SQLModel wraps str in AutoString (a TypeDecorator over String) and aware datetimes in a
    # DateTime-backed type; both map through their impl, with no special case by module or class name
    # in the adapter.
    # Canonical order: id (primary key), then age, joined_at, name, secret_name sorted by name.
    schema = model_schema(Hero)
    assert schema.name == "hero"
    assert [(c.name, c.qs_type, c.nullable) for c in schema.columns] == [
        ("id", QsType.INTEGER, False),
        ("age", QsType.INTEGER, True),
        ("joined_at", QsType.DATETIME, False),
        ("name", QsType.STRING, False),
        ("secret_name", QsType.STRING, True),
    ]
    assert schema.primary_key == ["id"]
    assert schema.provenance.source == "hero"
