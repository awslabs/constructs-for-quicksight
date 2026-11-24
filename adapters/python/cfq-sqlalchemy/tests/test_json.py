# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import json

import cfq_core
from cfq_core import QsType
from sqlalchemy import Column, Integer, MetaData, Table

from cfq_sqlalchemy import table_schema, to_json


def test_to_json_is_the_wire_form(orders):
    wire = to_json(table_schema(orders))

    assert list(wire) == ["name", "columns", "primaryKey", "provenance"]
    assert wire["name"] == "orders"
    assert wire["columns"][0] == {"name": "id", "qsType": "INTEGER", "nullable": False}
    # Canonical order puts attributes right after the primary key; customer_id is looked up by name.
    assert wire["columns"][1] == {"name": "attributes", "qsType": "JSON", "nullable": True}
    customer_id = next(c for c in wire["columns"] if c["name"] == "customer_id")
    assert customer_id == {
        "name": "customer_id",
        "qsType": "INTEGER",
        "nullable": False,
        "description": "FK to customers",
    }
    # The wire key is qsType, the jsii member's name, never type.
    assert list(customer_id) == ["name", "qsType", "nullable", "description"]
    assert wire["primaryKey"] == ["id"]
    assert wire["provenance"] == {"adapter": "cfq-sqlalchemy", "source": "orders"}
    json.dumps(wire)  # every value is JSON-serializable


def test_to_json_omits_absent_optional_keys():
    md = MetaData()
    t = Table("events", md, Column("at", Integer))
    wire = to_json(table_schema(t))
    assert "primaryKey" not in wire
    assert "description" not in wire["columns"][0]
    assert wire["columns"][0]["nullable"] is True


def test_to_json_writes_an_unset_nullable_as_true():
    # The wire form: nullable is always written, and unset means nullable. A ColumnSchema built
    # without nullable (as a hand-written struct can be) is written as true, never omitted.
    schema = cfq_core.TableSchema(
        name="t", columns=[cfq_core.ColumnSchema(name="x", qs_type=QsType.STRING)]
    )
    assert to_json(schema)["columns"][0] == {"name": "x", "qsType": "STRING", "nullable": True}


def test_to_json_omits_an_empty_description():
    # An EMPTY description is omitted by every one of the eight writers (Python `if description`), so
    # an ORM that reports a comment as "" and one that reports none give one byte sequence. A Column
    # with comment="" reaches the struct as "" and is omitted on the wire; a one-character comment is
    # written.
    md = MetaData()
    t = Table("events", md, Column("at", Integer, comment=""), Column("by", Integer, comment="x"))
    wire = to_json(table_schema(t))
    assert wire["columns"][0] == {"name": "at", "qsType": "INTEGER", "nullable": True}
    assert wire["columns"][1] == {"name": "by", "qsType": "INTEGER", "nullable": True, "description": "x"}
    schema = cfq_core.TableSchema(
        name="t", columns=[cfq_core.ColumnSchema(name="x", qs_type=QsType.STRING, description="")]
    )
    assert "description" not in to_json(schema)["columns"][0]
