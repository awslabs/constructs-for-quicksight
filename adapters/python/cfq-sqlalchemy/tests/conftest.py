# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Column,
    Date,
    DateTime,
    Enum,
    Integer,
    MetaData,
    Numeric,
    Table,
    Text,
    create_engine,
)


def _files(root: Path) -> set[str]:
    """The files under a package directory, by their paths from it, bytecode left out."""
    return {
        path.relative_to(root).as_posix()
        for path in root.rglob("*")
        if path.is_file() and "__pycache__" not in path.parts
    }


def pytest_sessionstart(session: pytest.Session) -> None:
    """Refuse to run as the test of a wheel when the package under test is not the wheel's.

    The CI job that tests the wheel that a release ships sets CFQ_SHIPPED_WHEEL=1 and installs
    that wheel, not editable, into an environment of its own. A run that imports the package
    from src/ (an editable install, a ``pythonpath`` option, a ``sys.path`` entry, PYTHONPATH)
    passes and tests nothing of the wheel, and a check in another process cannot see what this
    one imports. So the check is made here, before anything is collected: the package is
    imported from under ``sys.prefix``, and its files are the files of ``src/cfq_sqlalchemy``,
    no more and no fewer, so that a file that the wheel leaves out is found even when no test
    imports it.
    """
    if os.environ.get("CFQ_SHIPPED_WHEEL") != "1":
        return
    import cfq_sqlalchemy

    installed = Path(cfq_sqlalchemy.__file__).resolve().parent
    if Path(sys.prefix).resolve() not in installed.parents:
        raise pytest.UsageError(
            f"CFQ_SHIPPED_WHEEL=1, but cfq_sqlalchemy is imported from {installed}, "
            f"which is not under {sys.prefix}: this run does not test the wheel"
        )
    source = Path(__file__).resolve().parents[1] / "src" / "cfq_sqlalchemy"
    only_in_source = sorted(_files(source) - _files(installed))
    only_in_wheel = sorted(_files(installed) - _files(source))
    if only_in_source or only_in_wheel:
        raise pytest.UsageError(
            "the installed package and src/cfq_sqlalchemy hold different files: "
            f"only in src/: {only_in_source}; only in the installed package: {only_in_wheel}"
        )


def build_orders(md: MetaData) -> Table:
    return Table(
        "orders",
        md,
        Column("id", Integer, primary_key=True),
        Column("customer_id", BigInteger, nullable=False, comment="FK to customers"),
        Column("total", Numeric(12, 2)),
        Column("status", Enum("new", "paid", name="order_status"), nullable=False),
        Column("placed_at", DateTime(timezone=True), nullable=False),
        Column("shipped_on", Date),
        Column("paid", Boolean, nullable=False, server_default="0"),
        Column("note", Text),
        Column("attributes", JSON),
    )


@pytest.fixture
def metadata() -> MetaData:
    """A MetaData holding the orders table, proven valid against in-memory SQLite."""
    md = MetaData()
    build_orders(md)
    Table(
        "order_lines",
        md,
        Column("order_id", Integer, primary_key=True),
        Column("line_no", Integer, primary_key=True),
    )
    md.create_all(create_engine("sqlite://"))
    return md


@pytest.fixture
def orders(metadata: MetaData) -> Table:
    return metadata.tables["orders"]
