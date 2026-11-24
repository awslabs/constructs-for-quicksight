# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import pytest
from cfq_core import QsType
from sqlalchemy import (
    CHAR,
    DECIMAL,
    FLOAT,
    NUMERIC,
    REAL,
    TIMESTAMP,
    VARCHAR,
    Column,
    Double,
    Float,
    Integer,
    MetaData,
    SmallInteger,
    String,
    Table,
    Text,
    Time,
    Unicode,
    UnicodeText,
    Uuid,
)
from sqlalchemy.dialects import mysql, postgresql
from sqlalchemy.types import TypeDecorator

from cfq_sqlalchemy import TIME_REASON, UnmappedColumnType, table_schema


def one_column(sqltype) -> Table:
    md = MetaData()
    return Table("t", md, Column("id", Integer, primary_key=True), Column("c", sqltype))


@pytest.mark.parametrize(
    ("sqltype", "expected"),
    [
        (SmallInteger, QsType.INTEGER),
        (mysql.TINYINT, QsType.INTEGER),
        (Float, QsType.DECIMAL),
        (Double, QsType.DECIMAL),
        (DECIMAL(10, 2), QsType.DECIMAL),
        (NUMERIC, QsType.DECIMAL),
        (FLOAT, QsType.DECIMAL),
        (REAL, QsType.DECIMAL),
        (postgresql.DOUBLE_PRECISION, QsType.DECIMAL),
        (String(50), QsType.STRING),
        (VARCHAR(50), QsType.STRING),
        (CHAR(2), QsType.STRING),
        (Unicode, QsType.STRING),
        (UnicodeText, QsType.STRING),
        (mysql.LONGTEXT, QsType.STRING),
        (postgresql.ENUM("a", "b", name="ab"), QsType.STRING),
        (TIMESTAMP, QsType.DATETIME),
        (postgresql.TIMESTAMP(timezone=True), QsType.DATETIME),
        (postgresql.JSONB, QsType.JSON),
        (postgresql.JSON, QsType.JSON),
        (mysql.JSON, QsType.JSON),
        (Uuid, QsType.STRING),
        (postgresql.UUID, QsType.STRING),
    ],
    ids=lambda v: getattr(v, "__name__", type(v).__name__),
)
def test_uppercase_and_dialect_types_land_with_their_generic_base(sqltype, expected):
    # The two Uuid cases pin the documented exception: a UUID column maps to STRING.
    schema = table_schema(one_column(sqltype))
    assert schema.columns[1].qs_type is expected


def test_time_is_refused_as_a_time_of_day_type_and_the_override_wins():
    # QuickSight has no time-of-day type and no measurement says how a time-only column declared
    # DATETIME ingests, so Time and every dialect TIME are refused until one exists; the overrides
    # map is the remedy.
    for sqltype in (Time, mysql.TIME, postgresql.TIME(timezone=True)):
        with pytest.raises(UnmappedColumnType) as excinfo:
            table_schema(one_column(sqltype))
        assert (excinfo.value.table, excinfo.value.column) == ("t", "c")
    assert "no time-of-day type" in TIME_REASON and "refused" in TIME_REASON
    forced = table_schema(one_column(Time), overrides={"c": QsType.STRING})
    assert forced.columns[1].qs_type is QsType.STRING


def test_unsigned_bigint_is_refused_and_a_smaller_unsigned_integer_maps():
    # mysql.BIGINT(unsigned=True) is an unsigned 64-bit STORAGE type and overflows QuickSight's signed
    # 64-bit INTEGER, so it is refused with the flag named in the source type; the remedy is an
    # override (DECIMAL for a column the user knows fits), never a silent INTEGER. The flag on a
    # 32-bit type changes nothing, and a signed BIGINT is INTEGER.
    with pytest.raises(UnmappedColumnType, match=r'source type "BIGINT unsigned"$'):
        table_schema(one_column(mysql.BIGINT(unsigned=True)))
    assert table_schema(one_column(mysql.INTEGER(unsigned=True))).columns[1].qs_type is QsType.INTEGER
    assert table_schema(one_column(mysql.BIGINT())).columns[1].qs_type is QsType.INTEGER
    forced = table_schema(one_column(mysql.BIGINT(unsigned=True)), overrides={"c": QsType.DECIMAL})
    assert forced.columns[1].qs_type is QsType.DECIMAL


def test_zerofill_bigint_counts_as_unsigned():
    # MySQL makes a ZEROFILL column unsigned, so mysql.BIGINT(zerofill=True) is the same unsigned
    # 64-bit storage type and is refused, the flags set named in words after the type; the flag on a
    # 32-bit type changes nothing.
    with pytest.raises(UnmappedColumnType, match=r'source type "BIGINT zerofill"$'):
        table_schema(one_column(mysql.BIGINT(zerofill=True)))
    with pytest.raises(UnmappedColumnType, match=r'source type "BIGINT unsigned zerofill"$'):
        table_schema(one_column(mysql.BIGINT(unsigned=True, zerofill=True)))
    assert table_schema(one_column(mysql.INTEGER(zerofill=True))).columns[1].qs_type is QsType.INTEGER


def test_with_variant_time_is_refused_and_the_variant_is_named():
    # Column.type alone hides a per-dialect with_variant; the deployed database may be the dialect the
    # variant names, so a Time variant refuses the column with the variant in the source type.
    with pytest.raises(UnmappedColumnType, match=r'source type "Time via with_variant\(mysql\)"$'):
        table_schema(one_column(String(8).with_variant(Time(), "mysql")))
    forced = table_schema(one_column(String(8).with_variant(Time(), "mysql")), overrides={"c": QsType.STRING})
    assert forced.columns[1].qs_type is QsType.STRING


def test_with_variant_unsigned_or_zerofill_bigint_is_refused_and_the_variant_is_named():
    # An unsigned or zerofill mysql.BIGINT reached through with_variant is refused as the column's own
    # would be, with the variant named; a signed BIGINT variant changes nothing, and so does a variant
    # outside the two families (a String variant of a Text column).
    for variant, words in ((mysql.BIGINT(unsigned=True), "unsigned"), (mysql.BIGINT(zerofill=True), "zerofill")):
        with pytest.raises(UnmappedColumnType, match=rf'source type "BIGINT {words} via with_variant\(mysql\)"$'):
            table_schema(one_column(Integer().with_variant(variant, "mysql")))
    assert table_schema(one_column(Integer().with_variant(mysql.BIGINT(), "mysql"))).columns[1].qs_type is QsType.INTEGER
    assert table_schema(one_column(Text().with_variant(String(8), "sqlite"))).columns[1].qs_type is QsType.STRING
    forced = table_schema(
        one_column(Integer().with_variant(mysql.BIGINT(unsigned=True), "mysql")), overrides={"c": QsType.DECIMAL}
    )
    assert forced.columns[1].qs_type is QsType.DECIMAL


class VariantCarrier(TypeDecorator):
    # The variant sits on the impl INSTANCE, not on the column's own type: Column.type is the decorator, whose
    # _variant_mapping is empty, and only the impl level carries the mysql BIGINT UNSIGNED variant.
    impl = Integer().with_variant(mysql.BIGINT(unsigned=True), "mysql")
    cache_ok = True


class TimeDecorator(TypeDecorator):
    impl = Time
    cache_ok = True


class MysqlUnsignedOnDialect(TypeDecorator):
    # The impl says Integer, but load_dialect_impl hands MySQL a BIGINT UNSIGNED, so Column.type and the
    # impl both hide the hazard; the probe asks mysql.
    impl = Integer
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "mysql":
            return dialect.type_descriptor(mysql.BIGINT(unsigned=True))
        return self.impl


class SqliteTimeOnDialect(TypeDecorator):
    # A decorator can answer Time for ONE dialect that is not mysql, so the probe asks every built-in
    # dialect for the time-of-day family; a mysql-only probe mapped this to STRING.
    impl = String
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "sqlite":
            return dialect.type_descriptor(Time())
        return self.impl


class RaisingOnDialect(TypeDecorator):
    # A probe that raises fails closed. This decorator was written for one database and refuses to
    # answer for oracle; the adapter cannot judge what it would store there, so the column is refused.
    impl = Integer
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "oracle":
            raise ValueError("no oracle mapping")
        return self.impl


def test_type_decorator_whose_impl_carries_an_unsigned_bigint_variant_is_refused():
    # The variant is read at EVERY decorator level: it is recorded on the decorator's impl instance, which
    # the column's own type hides twice over (behind the decorator and behind Column.type), so a read of
    # the outer level alone fails open into INTEGER. The variant is named, and the override is the remedy.
    with pytest.raises(UnmappedColumnType, match=r'source type "BIGINT unsigned via with_variant\(mysql\)"$'):
        table_schema(one_column(VariantCarrier()))
    forced = table_schema(one_column(VariantCarrier()), overrides={"c": QsType.DECIMAL})
    assert forced.columns[1].qs_type is QsType.DECIMAL


def test_with_variant_time_decorator_is_refused_and_the_variant_is_named():
    # A variant that is itself a TypeDecorator over Time is unwrapped and refused as a Time variant would be, the
    # decorator and its impl named in the source type, so a decorator cannot hide a time-of-day variant.
    with pytest.raises(UnmappedColumnType, match=r'source type "TimeDecorator \(impl Time\) via with_variant\(mysql\)"$'):
        table_schema(one_column(Integer().with_variant(TimeDecorator(), "mysql")))
    forced = table_schema(one_column(Integer().with_variant(TimeDecorator(), "mysql")), overrides={"c": QsType.STRING})
    assert forced.columns[1].qs_type is QsType.STRING


def test_load_dialect_impl_override_is_checked_under_mysql():
    # A decorator class that overrides load_dialect_impl is probed at each level, and mysql's answer gets the
    # unsigned or zerofill BIGINT check, fail closed, with the route named; a decorator that does not override
    # the method is not asked (its impl is what qs_type_for reads anyway), so EncryptedText-shaped decorators
    # map as before.
    with pytest.raises(UnmappedColumnType, match=r'source type "BIGINT unsigned via load_dialect_impl\(mysql\)"$'):
        table_schema(one_column(MysqlUnsignedOnDialect()))
    forced = table_schema(one_column(MysqlUnsignedOnDialect()), overrides={"c": QsType.DECIMAL})
    assert forced.columns[1].qs_type is QsType.DECIMAL
    assert table_schema(one_column(TimeDecorator().with_variant(String(8), "sqlite")), overrides={"c": QsType.STRING}).columns[1].qs_type is QsType.STRING


def test_load_dialect_impl_probe_asks_every_builtin_dialect_for_time_of_day():
    # The probe asks postgresql, mysql, sqlite, mssql and oracle for the time-of-day family, so a decorator
    # that answers Time for sqlite alone is refused, the route naming the dialect whose answer refused; a
    # mysql-only probe mapped it to STRING through its impl. The dialect's type_descriptor adapts a generic
    # Time() to its own TIME subclass, which is the class the message names. The override is the remedy.
    with pytest.raises(UnmappedColumnType, match=r'source type "TIME via load_dialect_impl\(sqlite\)"$'):
        table_schema(one_column(SqliteTimeOnDialect()))
    forced = table_schema(one_column(SqliteTimeOnDialect()), overrides={"c": QsType.STRING})
    assert forced.columns[1].qs_type is QsType.STRING


def test_load_dialect_impl_that_raises_fails_closed():
    # A probe that raises is a refusal, never a mapping. The source type names the column's own type, the
    # route with the dialect the probe raised for, and the exception's class, so the user sees which dialect
    # the decorator cannot answer; the exception is chained as the cause. The override is the remedy.
    with pytest.raises(
        UnmappedColumnType, match=r'source type "RaisingOnDialect \(impl Integer\) via load_dialect_impl\(oracle\) raised ValueError"$'
    ) as excinfo:
        table_schema(one_column(RaisingOnDialect()))
    assert isinstance(excinfo.value.__cause__, ValueError)
    forced = table_schema(one_column(RaisingOnDialect()), overrides={"c": QsType.INTEGER})
    assert forced.columns[1].qs_type is QsType.INTEGER


def test_explicit_dialect_does_not_narrow_the_load_dialect_impl_probe():
    # An explicit `dialect=` adds NOTHING to the load_dialect_impl probe, which always asks all five built-in
    # dialects whatever hint is passed. SqliteTimeOnDialect answers Time for sqlite alone, so a probe narrowed
    # to the caller's dialect would MAP it under dialect="postgresql" or "mysql+pymysql"; the refusal must
    # name sqlite under every hint, an allowlisted name, a URL driver spelling, the empty string (no hint) and
    # None alike, and the raising probe still fails closed on oracle under a hint that is not oracle. The
    # dialect's type_descriptor adapts a generic Time() to its own TIME subclass, which the message names.
    for hint in ("postgresql", "mysql", "mysql+pymysql", "sqlite", "", None):
        with pytest.raises(UnmappedColumnType, match=r'source type "TIME via load_dialect_impl\(sqlite\)"$'):
            table_schema(one_column(SqliteTimeOnDialect()), dialect=hint)
    with pytest.raises(UnmappedColumnType, match=r'via load_dialect_impl\(oracle\) raised ValueError"$'):
        table_schema(one_column(RaisingOnDialect()), dialect="postgresql")
