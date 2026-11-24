# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

from pathlib import Path

import cfq_core
import pytest
from cfq_core import QsType
from sqlalchemy import Column, Integer, MetaData, Table

from cfq_sqlalchemy import ADAPTER, table_schema


def test_maps_every_column_in_canonical_order(orders):
    # Canonical order: primary key columns first, in key order, then the rest sorted by name.
    # The fixture declares id, customer_id, total, status, placed_at, shipped_on, paid, note,
    # attributes; a declaration-order emitter fails this assertion.
    schema = table_schema(orders)

    assert isinstance(schema, cfq_core.TableSchema)
    assert schema.name == "orders"
    assert [(c.name, c.qs_type) for c in schema.columns] == [
        ("id", QsType.INTEGER),
        ("attributes", QsType.JSON),
        ("customer_id", QsType.INTEGER),
        ("note", QsType.STRING),
        ("paid", QsType.BOOLEAN),
        ("placed_at", QsType.DATETIME),
        ("shipped_on", QsType.DATETIME),
        ("status", QsType.STRING),
        ("total", QsType.DECIMAL),
    ]


def test_nullable_description_and_primary_key(orders):
    schema = table_schema(orders)
    by_name = {c.name: c for c in schema.columns}

    assert by_name["customer_id"].nullable is False
    assert by_name["customer_id"].description == "FK to customers"
    assert by_name["total"].nullable is True
    assert by_name["total"].description is None
    assert schema.primary_key == ["id"]


def test_primary_key_columns_are_not_nullable(orders):
    # SQLAlchemy sets nullable=False on primary key columns even when the declaration omits it.
    schema = table_schema(orders)
    assert schema.columns[0].name == "id"
    assert schema.columns[0].nullable is False


def test_composite_primary_key_keeps_declaration_order(metadata):
    schema = table_schema(metadata.tables["order_lines"])
    assert schema.primary_key == ["order_id", "line_no"]


def test_canonical_names_ignores_a_key_not_among_the_names():
    from cfq_sqlalchemy import _canonical_names

    assert _canonical_names(["b", "a"], ["ghost", "a"]) == ["a", "b"]


def test_canonical_names_keeps_a_repeated_key_once():
    from cfq_sqlalchemy import _canonical_names

    assert _canonical_names(["a", "b"], ["a", "a"]) == ["a", "b"]


def test_cross_adapter_docs_mark_the_sqlalchemy_hint_reserved():
    # adapters/README.md and adapters/testdata/README.md list the dialect hints that judge `serial`;
    # the SQLAlchemy keyword is carried and judges nothing, and both pages say so after naming it.
    adapters = Path(__file__).resolve().parents[3]
    for page in (adapters / "README.md", adapters / "testdata" / "README.md"):
        if not page.is_file():
            pytest.skip("not inside the monorepo")
        text = page.read_text(encoding="utf-8")
        mention = text.index("SQLAlchemy's `dialect=`")
        assert "the SQLAlchemy keyword is RESERVED" in text[mention : mention + 400], page.name


def test_canonical_order_is_by_utf16_code_unit():
    # Ordinal, by UTF-16 code unit: uppercase (Z is 0x5A) before underscore (0x5F) before lowercase
    # before non-ASCII (é is U+00E9). A supplementary-plane name (the emoji U+1F4E6, code units
    # D83D DCE6) sorts before a BMP name above the surrogate range (the ligature U+FB01); a
    # code-point sort, which is Python's default str comparison, puts it after. A locale-aware,
    # case-folding or code-point sort fails this.
    md = MetaData()
    t = Table(
        "t",
        md,
        Column("alpha", Integer),
        Column("ﬁll", Integer),
        Column("écart", Integer),
        Column("📦_count", Integer),
        Column("Zeta", Integer),
        Column("_under", Integer),
    )
    assert [c.name for c in table_schema(t).columns] == [
        "Zeta",
        "_under",
        "alpha",
        "écart",
        "📦_count",
        "ﬁll",
    ]
    assert sorted(["📦_count", "ﬁll"]) == ["ﬁll", "📦_count"]  # the default str sort disagrees


def test_a_column_key_that_differs_from_its_name_is_read_by_name():
    # Table.columns is keyed by Column.key, so a primary key column declared with key="zone" is
    # not found under its storage name "Zone" by an index lookup. The adapter reads the name.
    md = MetaData()
    t = Table(
        "t",
        md,
        Column("Zone", Integer, key="zone", primary_key=True),
        Column("a", Integer),
    )
    schema = table_schema(t)
    assert [c.name for c in schema.columns] == ["Zone", "a"]
    assert schema.primary_key == ["Zone"]


def test_table_without_primary_key_has_no_primary_key_field():
    md = MetaData()
    t = Table("events", md, Column("at", Integer))
    assert table_schema(t).primary_key is None


def test_provenance_names_the_adapter_and_the_qualified_table(orders):
    schema = table_schema(orders)
    assert schema.provenance.adapter == ADAPTER == "cfq-sqlalchemy"
    assert schema.provenance.source == "orders"


def test_provenance_source_includes_the_metadata_schema():
    md = MetaData(schema="sales")
    t = Table("orders", md, Column("id", Integer, primary_key=True))
    assert table_schema(t).provenance.source == "sales.orders"


def test_dialect_is_a_keyword_only_carrier(orders):
    # The dialect hint is caller-supplied in every language, and this adapter's carrier is the
    # keyword-only `dialect`. The adapter reads no DDL text (SQLAlchemy has no serial type
    # object), so the keyword decides nothing today: every accepted value gives the same schema as
    # no hint, the allowlisted names, a URL driver spelling (`mysql+pymysql`, which reads as mysql)
    # and the empty string (no hint) alike. It is keyword-only (a positional third argument is a
    # TypeError, so a caller cannot slip a dialect into the overrides slot) and a non-string is
    # refused before any column is read.
    baseline = table_schema(orders)
    for hint in (None, "postgresql", "mysql", "mysql+pymysql", "sqlite", ""):
        assert table_schema(orders, dialect=hint) == baseline
    with pytest.raises(TypeError):
        table_schema(orders, None, "postgresql")  # type: ignore[misc]  # positional: refused
    with pytest.raises(TypeError, match=r"^dialect must be a str or None"):
        table_schema(orders, dialect=3)  # type: ignore[arg-type]
