# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import json
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Optional

from sqlalchemy import Boolean, DateTime, Enum, Float, Integer, Numeric, String
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from cfq_sqlalchemy import model_schema, to_json

# adapters/python/cfq-sqlalchemy/tests -> adapters/testdata/expected/inventory_item.json
GOLDEN = Path(__file__).resolve().parents[3] / "testdata" / "expected" / "inventory_item.json"

# The golden's status description, READ from the parsed golden at import time and never typed here, so
# the fixture cannot drift from the file. The text is seven parts in order: the word Lifecycle, the
# no-break space U+00A0, the word state, the form feed U+000C, the control character U+001F, the line
# separator U+2028, then ACTIVE,RETIRED; the control run sits inside the text. The writer must write the
# no-break space and the separator raw, the form feed as its short form and the control as the
# lowercase escape; the byte test below measures that against the file's bytes.
GOLDEN_DESCRIPTION: str = next(
    c["description"] for c in json.loads(GOLDEN.read_text(encoding="utf-8"))["columns"] if c["name"] == "status"
)


class Base(DeclarativeBase):
    pass


class InventoryItem(Base):
    """The fixture behind adapters/testdata/expected/inventory_item.json.

    Declared in a scrambled order on purpose: the golden is in canonical order, so a
    declaration-order emitter fails the comparison. Every non-identifier column carries an explicit
    storage name through mapped_column("..."): Zone (mixed case; the attribute is zone), the ligature
    column (its name begins with U+FB01; Python NFKC-normalizes identifiers, so an attribute spelled
    with the ligature would silently become fill_pct) and the emoji column (its name begins with
    U+1F4E6, which is not an identifier character). The adapter emits the storage names, so a
    case-folding, locale-aware or code-point sort fails the golden, and so does an adapter that emits
    attribute names. The status comment is the golden's description, read from the file, with its
    no-break space, its form feed, its control character and its line separator. The spellings follow
    the golden.
    """

    __tablename__ = "inventory_items"

    weight_kg: Mapped[Optional[float]] = mapped_column(Float)
    fill_pct: Mapped[Optional[float]] = mapped_column("ﬁll_pct", Float)
    sku: Mapped[str] = mapped_column(String(64))
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    unit_price: Mapped[Decimal] = mapped_column(Numeric(18, 2))
    status: Mapped[str] = mapped_column(
        Enum("ACTIVE", "RETIRED", name="inventory_status"), comment=GOLDEN_DESCRIPTION
    )
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    package_count: Mapped[Optional[int]] = mapped_column("📦_count", Integer)
    zone: Mapped[str] = mapped_column("Zone", String(32))
    in_stock: Mapped[bool] = mapped_column(Boolean)
    quantity_on_hand: Mapped[int] = mapped_column(Integer)


def test_matches_the_shared_golden_fixture():
    # Expected order: id, Zone, in_stock, quantity_on_hand, received_at, sku, status, unit_price,
    # weight_kg, then the emoji column (code units D83D DCE6), then the ligature column (FB01).
    wire = to_json(model_schema(InventoryItem))
    provenance = wire.pop("provenance")
    assert provenance == {"adapter": "cfq-sqlalchemy", "source": "inventory_items"}
    assert [c["name"] for c in wire["columns"]][-2:] == ["📦_count", "ﬁll_pct"]
    assert wire == json.loads(GOLDEN.read_text(encoding="utf-8"))


def test_writes_the_golden_bytes_exactly():
    # The writer is json.dumps with ensure_ascii=False and compact separators; the compare is over
    # BYTES, not a parsed tree, so the default ensure_ascii=True (which writes the emoji as the
    # surrogate pair D83D DCE6 in two escapes, and the ligature as one escape) fails. The golden is
    # the compact form every language's default writer emits: no indent, no trailing newline, and
    # neither side is reformatted here: the file's bytes are read as they are. The golden's
    # description holds U+00A0, U+000C, U+001F and U+2028, so the one escape rule is measured here on
    # all four: the control is the ONLY escape sequence of that kind in the output, written with
    # lowercase hex (the expected characters are assembled from separate pieces so no such sequence sits
    # in this source), the form feed is its two-character short form, and the no-break space and the
    # separator are raw.
    wire = to_json(model_schema(InventoryItem))
    del wire["provenance"]
    out = json.dumps(wire, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    assert "📦_count".encode("utf-8") in out and "ﬁll_pct".encode("utf-8") in out
    backslash = b"\\"
    control_escape = backslash + b"u001f"
    assert control_escape in out and out.count(backslash + b"u") == 1
    assert backslash + b"f" in out and b"\x0c" not in out
    assert chr(0xA0).encode("utf-8") in out and chr(0x2028).encode("utf-8") in out
    assert out == GOLDEN.read_bytes()
