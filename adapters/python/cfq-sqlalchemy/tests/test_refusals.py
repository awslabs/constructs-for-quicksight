# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import pytest
from cfq_core import QsType
from sqlalchemy import (
    ARRAY,
    Column,
    Integer,
    Interval,
    LargeBinary,
    MetaData,
    PickleType,
    Table,
    Text,
)
from sqlalchemy.dialects import postgresql
from sqlalchemy.types import TypeDecorator, UserDefinedType

from cfq_sqlalchemy import UnmappedColumnType, table_schema


def one_column(sqltype) -> Table:
    md = MetaData()
    return Table("t", md, Column("id", Integer, primary_key=True), Column("c", sqltype))


class EncryptedText(TypeDecorator):
    impl = Text
    cache_ok = True


class EncryptedBlob(TypeDecorator):
    impl = LargeBinary
    cache_ok = True


class DoublyWrapped(TypeDecorator):
    impl = EncryptedBlob
    cache_ok = True


class Geometry(UserDefinedType):
    cache_ok = True

    def get_col_spec(self, **kw):
        return "GEOMETRY"


@pytest.mark.parametrize(
    "sqltype",
    [LargeBinary, ARRAY(Integer), Interval, PickleType, postgresql.INET, Geometry],
    ids=lambda v: getattr(v, "__name__", type(v).__name__),
)
def test_refuses_types_without_an_input_column_counterpart(sqltype):
    with pytest.raises(UnmappedColumnType) as excinfo:
        table_schema(one_column(sqltype))
    err = excinfo.value
    assert (err.table, err.column) == ("t", "c")
    # The message, the same text in every adapter language.
    assert str(err) == f'unmapped column type: table "t", column "c", source type "{err.source_type}"'
    assert err.source_type.startswith(type(err.sqltype).__name__)


def test_maps_a_type_decorator_through_its_impl():
    # A TypeDecorator is typed by the storage type it wraps, so a user's decorator over Text is STRING
    # with no special case by name (SQLModel's AutoString and UTCDateTime map the same way). Interval,
    # a TypeDecorator over DateTime, is the one decorator refused before its impl is read: the
    # parametrized refusal above pins it.
    assert table_schema(one_column(EncryptedText)).columns[1].qs_type is QsType.STRING
    assert table_schema(one_column(EncryptedText())).columns[1].qs_type is QsType.STRING


def test_refuses_a_type_decorator_whose_impl_is_refused_and_names_it():
    # The impl's own rule decides: a decorator over LargeBinary is refused by the binary rule, and the
    # message names the decorator and its storage type so the user sees both in one step.
    with pytest.raises(UnmappedColumnType, match=r'source type "EncryptedBlob \(impl LargeBinary\)"'):
        table_schema(one_column(EncryptedBlob))


def test_interval_message_names_interval_alone():
    # Interval is a TypeDecorator over DateTime refused BEFORE its impl is read, so the message names
    # the type the decision read and nothing past it: "Interval", pinned exactly, never
    # "Interval (impl DateTime)" (a DateTime the adapter never considered would read as the refused type).
    with pytest.raises(UnmappedColumnType, match=r'source type "Interval"$'):
        table_schema(one_column(Interval))


def test_refusal_message_unwraps_every_decorator_level():
    # The source type names EVERY decorator level down to the type that decided, the same walk
    # qs_type_for makes, so a decorator over a decorator over LargeBinary names all three.
    with pytest.raises(
        UnmappedColumnType, match=r'source type "DoublyWrapped \(impl EncryptedBlob \(impl LargeBinary\)\)"$'
    ):
        table_schema(one_column(DoublyWrapped))


def test_refuses_the_first_unmappable_column_in_canonical_order():
    # Both b_blob and a_blob are refused; canonical order (no primary key, names sorted) visits
    # a_blob first, so the message names it.
    md = MetaData()
    t = Table("t", md, Column("b_blob", LargeBinary), Column("a_blob", LargeBinary))
    with pytest.raises(UnmappedColumnType) as excinfo:
        table_schema(t)
    assert excinfo.value.column == "a_blob"


def test_override_accepts_a_refused_column():
    schema = table_schema(one_column(EncryptedBlob), overrides={"c": QsType.STRING})
    assert schema.columns[1].qs_type is QsType.STRING


def test_override_replaces_the_mapped_type_of_a_mappable_column():
    schema = table_schema(one_column(Integer), overrides={"c": QsType.DECIMAL})
    assert schema.columns[1].qs_type is QsType.DECIMAL


def test_override_naming_an_unknown_column_is_refused():
    # The text: every unknown key, in the order given, comma-separated.
    with pytest.raises(ValueError, match=r'^overrides name columns that are not in table "t": nope$'):
        table_schema(one_column(Integer), overrides={"nope": QsType.STRING})
    with pytest.raises(ValueError, match=r'not in table "t": zz, aa$'):
        table_schema(one_column(Integer), overrides={"zz": QsType.STRING, "aa": QsType.STRING})


def test_refusal_is_raised_not_warned(recwarn):
    with pytest.raises(UnmappedColumnType):
        table_schema(one_column(LargeBinary))
    assert len(recwarn) == 0
