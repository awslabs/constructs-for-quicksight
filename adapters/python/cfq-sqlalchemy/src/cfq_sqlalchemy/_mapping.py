# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Column type lookup: SQLAlchemy type object to QuickSight InputColumn type."""
from __future__ import annotations

import cfq_core
from sqlalchemy import Column, Table
from sqlalchemy import types as T
from sqlalchemy.dialects import mssql, mysql, oracle, postgresql, sqlite
from sqlalchemy.sql.type_api import TypeEngine

# The dialects the load_dialect_impl probe asks: every built-in dialect for the time-of-day family, in
# this order, so a refusal names the first dialect whose answer refused on every run; mysql alone for
# the unsigned family (it is the one dialect whose integer flags the unsigned rule reads).
_PROBE_DIALECTS = (
    ("postgresql", postgresql.dialect),
    ("mysql", mysql.dialect),
    ("sqlite", sqlite.dialect),
    ("mssql", mssql.dialect),
    ("oracle", oracle.dialect),
)

TIME_REASON = (
    "QuickSight InputColumn has no time-of-day type, and no measurement record says how a time-only "
    "column declared DATETIME ingests, so a SQL TIME column is refused until one exists; pass "
    "overrides={column: QsType.DATETIME} when the source value carries a date, or QsType.STRING"
)


def _flags(storage: TypeEngine) -> str:
    """The MySQL integer flags a dialect type carries, in words after the type name: ``unsigned``,
    ``zerofill`` (part of the storage type, never DDL text)."""
    words = [w for w in ("unsigned", "zerofill") if getattr(storage, w, False)]
    return " " + " ".join(words) if words else ""


def _unsigned_bigint(storage: TypeEngine) -> bool:
    """An unsigned 64-bit MySQL storage type: ``mysql.BIGINT`` with ``unsigned=True``, or with
    ``zerofill=True``, which MySQL makes unsigned too."""
    return isinstance(storage, mysql.BIGINT) and bool(
        getattr(storage, "unsigned", False) or getattr(storage, "zerofill", False)
    )


def _describe(sqltype: TypeEngine) -> str:
    """Name a type as the refusal message does: EVERY TypeDecorator level unwrapped, the same walk
    qs_type_for makes, so the message and the decision name one type.
    ``EncryptedBlob (impl LargeBinary)`` for one level, ``DoublyWrapped (impl EncryptedBlob (impl
    LargeBinary))`` for two, and the MySQL flags after the storage type (``BIGINT unsigned``). The
    walk stops where qs_type_for stops, at ``Interval`` (refused before its impl is read), so an
    Interval column reads ``Interval`` and never ``Interval (impl DateTime)``."""
    levels: list[str] = []
    storage: TypeEngine = sqltype
    while isinstance(storage, T.TypeDecorator) and not isinstance(storage, T.Interval):
        levels.append(type(storage).__name__)
        storage = storage.impl
    text = type(storage).__name__ + _flags(storage)
    for name in reversed(levels):
        text = f"{name} (impl {text})"
    return text


class UnmappedColumnType(Exception):
    """Raised for a column whose SQLAlchemy type has no QuickSight InputColumn counterpart.

    The message is the same text in every adapter language:
    ``unmapped column type: table "<t>", column "<c>", source type "<s>"``. ``<c>`` is the storage
    name (``Column.name``, the same key ``overrides`` takes), never the attribute name. The source
    type names the type that DECIDED: the SQLAlchemy class name with every TypeDecorator level
    unwrapped in parentheses, the words ``unsigned`` and ``zerofill`` after a MySQL dialect integer
    that carries the flag and, when a ``with_variant`` variant is what refused, the variant followed
    by ``via with_variant(<dialect>)``, the one rendering all adapters share
    (``BIGINT unsigned via with_variant(mysql)``).
    ``variant`` is keyword-only and ``None`` by default, so every three-argument raise and every
    reader of ``table``, ``column`` and ``sqltype`` is unchanged.
    ``route`` is ``"load_dialect_impl"`` when the refused type came from a decorator's
    ``load_dialect_impl(<dialect>)`` answer rather than from ``with_variant``, rendered
    ``via load_dialect_impl(<dialect>)``.
    ``raised`` is the exception a probe raised, when the refusal is a probe that failed (a raising
    probe fails closed, never maps): the source type then reads
    ``<the column's own type> via load_dialect_impl(<dialect>) raised <ExceptionClass>``.
    """

    def __init__(
        self,
        table: str,
        column: str,
        sqltype: TypeEngine,
        *,
        variant: tuple[str, TypeEngine] | None = None,
        route: str = "with_variant",
        raised: tuple[str, BaseException] | None = None,
    ) -> None:
        self.table = table
        self.column = column
        self.sqltype = sqltype
        self.variant = variant
        self.route = route
        self.raised = raised
        if raised is not None:
            dialect, exc = raised
            source_type = f"{_describe(sqltype)} via {route}({dialect}) raised {type(exc).__name__}"
        elif variant is None:
            source_type = _describe(sqltype)
        else:
            dialect, variant_type = variant
            source_type = f"{_describe(variant_type)} via {route}({dialect})"
        self.source_type = source_type
        super().__init__(
            f'unmapped column type: table "{table}", column "{column}", source type "{source_type}"'
        )


# Ordered: the first base class an instance matches wins. Enum is a String subclass (string-stored)
# and lands on STRING; Date is checked after DateTime although neither inherits the other; Uuid is
# the documented STRING exception (its canonical text form is unambiguous). The walk sees a
# TypeDecorator's impl, never the decorator itself (qs_type_for unwraps it).
# Time has no row: a time-of-day storage type is refused by qs_type_for before the walk, and so is
# an unsigned or zerofill mysql.BIGINT, which would otherwise land on the Integer row.
_GENERIC_BASES: tuple[tuple[type[TypeEngine], cfq_core.QsType], ...] = (
    (T.Integer, cfq_core.QsType.INTEGER),
    (T.Numeric, cfq_core.QsType.DECIMAL),
    # In SQLAlchemy 2.1 Float is not a Numeric subclass (both sit on a private common base), and
    # Double, FLOAT, REAL and postgresql.DOUBLE_PRECISION all route through Float.
    (T.Float, cfq_core.QsType.DECIMAL),
    (T.String, cfq_core.QsType.STRING),
    (T.Boolean, cfq_core.QsType.BOOLEAN),
    (T.DateTime, cfq_core.QsType.DATETIME),
    (T.Date, cfq_core.QsType.DATETIME),
    (T.JSON, cfq_core.QsType.JSON),
    (T.Uuid, cfq_core.QsType.STRING),
)


def _refuse_variants(table: Table, column: Column, sqltype: TypeEngine, level: TypeEngine) -> None:
    """``with_variant`` records a per-dialect type in the level's ``_variant_mapping`` (dialect name
    to variant type), which ``Column.type`` alone hides. A variant that is ``Time``, or an unsigned
    or zerofill ``mysql.BIGINT``, refuses the column with the variant named in the source type,
    because the deployed database may be the dialect the variant names; any other variant changes
    nothing (the column's own type decides). Read at every decorator level. The attribute is read
    DIRECTLY, never through ``getattr`` with a default: a release that renames it raises here
    instead of reading an empty mapping and failing open into INTEGER."""
    for dialect, variant in level._variant_mapping.items():
        if _refuses_as_variant(variant):
            raise UnmappedColumnType(table.name, column.name, sqltype, variant=(dialect, variant))


def _refuses_as_variant(candidate: TypeEngine) -> bool:
    """Whether a type reached through a variant or a dialect impl is one of the two families refused
    on that path: ``Time`` or an unsigned or zerofill ``mysql.BIGINT``, decorators unwrapped (a
    variant that is itself a TypeDecorator over Time refuses too)."""
    resolved = _unwrapped(candidate)
    return isinstance(resolved, T.Time) or _unsigned_bigint(resolved)


def _unwrapped(candidate: TypeEngine) -> TypeEngine:
    """The non-decorator type at the bottom of a TypeDecorator chain (the type a probe's answer resolves to)."""
    resolved: TypeEngine = candidate
    while isinstance(resolved, T.TypeDecorator):
        resolved = resolved.impl
    return resolved


def _refuse_dialect_impl(table: Table, column: Column, sqltype: TypeEngine, level: T.TypeDecorator) -> None:
    """The load_dialect_impl probe: a TypeDecorator class that OVERRIDES load_dialect_impl can hand
    one dialect a type its ``impl`` never shows. At each decorator level whose class overrides the
    method the adapter asks EVERY built-in dialect (postgresql, mysql, sqlite, mssql, oracle) for its
    type and refuses the column when the answer, decorators unwrapped, is ``Time`` (the time-of-day
    family, which any dialect may carry), and asks ``mysql`` for the unsigned family, refusing an
    unsigned or zerofill ``mysql.BIGINT`` answer; each fails closed with the route named in the
    source type as ``via load_dialect_impl(<dialect>)``. A probe that RAISES fails closed too (the
    adapter cannot judge a decorator that cannot answer for a dialect), with the route and the
    exception's class in the source type. A class that does not override the method returns its
    impl, which qs_type_for reads anyway, so it is not asked."""
    if type(level).load_dialect_impl is T.TypeDecorator.load_dialect_impl:
        return
    for name, make_dialect in _PROBE_DIALECTS:
        try:
            answer = level.load_dialect_impl(make_dialect())
        except Exception as exc:  # noqa: BLE001 - whatever the probe raised is the finding, fail closed
            raise UnmappedColumnType(
                table.name, column.name, sqltype, route="load_dialect_impl", raised=(name, exc)
            ) from exc
        resolved = _unwrapped(answer)
        if isinstance(resolved, T.Time) or (name == "mysql" and _unsigned_bigint(resolved)):
            raise UnmappedColumnType(
                table.name, column.name, sqltype, variant=(name, answer), route="load_dialect_impl"
            )


def qs_type_for(table: Table, column: Column) -> cfq_core.QsType:
    """Return the QsType for a column, or raise UnmappedColumnType.

    A TypeDecorator is typed by the storage type it wraps, its ``impl``: SQLModel's AutoString is
    STRING and UTCDateTime is DATETIME by that read, with no special case by name, and so is any
    user decorator over a mapped type. The interval rule runs BEFORE the ``impl`` is read, so
    ``sqlalchemy.Interval`` (a TypeDecorator over DateTime) stays refused.
    A time-of-day storage type (``Time`` and every dialect TIME) is refused until a measurement
    record shows how QuickSight ingests one (TIME_REASON), and an unsigned 64-bit storage type
    (``mysql.BIGINT(unsigned=True)``, or ``zerofill=True``, which MySQL makes unsigned) is refused
    because it overflows the signed 64-bit INTEGER; the overrides map is the remedy for both. The
    same two families reached through ``with_variant`` at any decorator level FAIL CLOSED with the
    variant named, and so does a decorator class that overrides ``load_dialect_impl`` when probed:
    a ``Time`` answer under any built-in dialect, an unsigned or zerofill ``BIGINT`` answer under
    mysql, or a probe that raises. A type with no ``impl`` outside the documented hierarchy, and a
    decorator whose ``impl`` is itself refused, raise with every level named in the message.
    """
    sqltype = column.type
    storage: TypeEngine = sqltype
    _refuse_variants(table, column, sqltype, storage)
    while isinstance(storage, T.TypeDecorator):
        if isinstance(storage, T.Interval):
            raise UnmappedColumnType(table.name, column.name, sqltype)  # the message names Interval alone
        _refuse_dialect_impl(table, column, sqltype, storage)
        storage = storage.impl  # an instance: TypeDecorator.__init__ instantiates the class-level impl
        _refuse_variants(table, column, sqltype, storage)
    if isinstance(storage, T.Time):
        raise UnmappedColumnType(table.name, column.name, sqltype)  # TIME_REASON
    if _unsigned_bigint(storage):
        raise UnmappedColumnType(table.name, column.name, sqltype)  # BIGINT UNSIGNED or ZEROFILL overflows INTEGER
    for base, qs_type in _GENERIC_BASES:
        if isinstance(storage, base):
            return qs_type
    raise UnmappedColumnType(table.name, column.name, sqltype)
