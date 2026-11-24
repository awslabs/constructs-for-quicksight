# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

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
