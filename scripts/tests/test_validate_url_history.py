# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Tests of scripts/validate_url_history.py: the ledger rows the gate refuses.

A rename (an R row) of historical-urls.tsv names the page it moved to, and a deletion (a
D row) names none. The gate refuses a row that breaks either rule, or that has a value
past the fourth column, with a message that names the line of the row, rather than skip
what it cannot check. These tests run the loader, the whole gate and the command over
throwaway trees, and a valid row of each kind goes through the same paths as the
control. They use the standard library only, so this file runs without the docs tools.
From the repository root:

    python3 -B -m unittest discover -s scripts/tests -p test_validate_url_history.py
"""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))

import validate_url_history as gate  # noqa: E402

LEDGER = "historical-urls.tsv"
HEADER = "tag-range\tkind\told-url\tnew-url-or-empty"

#: A valid row of each kind, and the two the gate refuses.
RENAME = "v1.0.0..v1.1.0\tR\t/old-page/\t/new-page/"
DELETION = "v1.0.0..v1.1.0\tD\t/gone/"
RENAME_WITHOUT_NEW_URL = "v1.0.0..v1.1.0\tR\t/old-page/"
DELETION_WITH_NEW_URL = "v1.0.0..v1.1.0\tD\t/gone/\t/new-page/"

#: write_ledger puts a comment and the header row first, so the first row is line 3.
FIRST_ROW = 3


def write_ledger(path: Path, *rows: str) -> Path:
    path.write_text("\n".join(["# A ledger.", HEADER, *rows]) + "\n", encoding="utf-8")
    return path


class InTempDir(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def assertRefusal(self, finding: str, line: int, *fragments: str) -> None:
        self.assertTrue(
            finding.startswith(f"{LEDGER}:{line}: "),
            f"expected a finding for line {line}, got: {finding}",
        )
        for fragment in fragments:
            self.assertIn(fragment, finding)


class LoadHistory(InTempDir):
    def load(self, *rows: str) -> tuple[list[str], list[str]]:
        return gate.load_history(write_ledger(self.dir / LEDGER, *rows))

    # The control rows: a valid row of each kind has nothing to report.
    def test_a_rename_with_a_new_url_is_accepted(self) -> None:
        self.assertEqual(self.load(RENAME), (["/old-page/"], []))

    def test_a_deletion_with_no_new_url_is_accepted(self) -> None:
        for row in (DELETION, DELETION + "\t", DELETION + "\t  "):
            with self.subTest(row=row):
                self.assertEqual(self.load(row), (["/gone/"], []))

    # An R row with no new URL.
    def test_a_rename_with_no_fourth_column_is_refused(self) -> None:
        urls, findings = self.load(RENAME_WITHOUT_NEW_URL)
        self.assertEqual(len(findings), 1, findings)
        self.assertRefusal(findings[0], FIRST_ROW, "R row", "/old-page/", "no new URL")
        self.assertEqual(urls, ["/old-page/"])

    def test_a_rename_with_a_blank_new_url_is_refused(self) -> None:
        for row in (RENAME_WITHOUT_NEW_URL + "\t", RENAME_WITHOUT_NEW_URL + "\t   "):
            with self.subTest(row=row):
                _urls, findings = self.load(row)
                self.assertEqual(len(findings), 1, findings)
                self.assertRefusal(findings[0], FIRST_ROW, "R row", "no new URL")

    # A D row with a new URL.
    def test_a_deletion_with_a_new_url_is_refused(self) -> None:
        urls, findings = self.load(DELETION_WITH_NEW_URL)
        self.assertEqual(len(findings), 1, findings)
        self.assertRefusal(findings[0], FIRST_ROW, "D row", "/gone/", "'/new-page/'")
        self.assertEqual(urls, ["/gone/"])

    # A value past the fourth column, which no check reads: a doubled tab that moves the
    # new URL of a deletion to the fifth column passes as a clean deletion without this.
    def test_a_value_past_the_fourth_column_is_refused(self) -> None:
        for row in (
            DELETION + "\t\t/new-page/",
            RENAME + "\tnote",
            RENAME_WITHOUT_NEW_URL + "\t\t/new-page/",
        ):
            with self.subTest(row=row):
                _urls, findings = self.load(row)
                self.assertEqual(len(findings), 1, findings)
                self.assertRefusal(findings[0], FIRST_ROW, "fourth column")

    def test_empty_columns_past_the_fourth_are_accepted(self) -> None:
        for row in (RENAME + "\t", RENAME + "\t\t ", DELETION + "\t\t\t"):
            with self.subTest(row=row):
                _urls, findings = self.load(row)
                self.assertEqual(findings, [])

    # Each finding names its own line, and the rows around it are not touched.
    def test_each_finding_names_the_line_of_its_row(self) -> None:
        urls, findings = self.load(
            RENAME,  # line 3
            "v1.0.0..v1.1.0\tR\t/lost/",  # line 4
            DELETION,  # line 5
            "v1.0.0..v1.1.0\tD\t/kept/\t/new-page/",  # line 6
            "v1.0.0..v1.1.0\tR\t/blank/\t   ",  # line 7
        )
        self.assertEqual(
            urls, ["/old-page/", "/lost/", "/gone/", "/kept/", "/blank/"]
        )
        self.assertEqual(
            [finding.split(": ", 1)[0] for finding in findings],
            [f"{LEDGER}:4", f"{LEDGER}:6", f"{LEDGER}:7"],
        )

    # What the loader already refused stays refused, and is still skipped.
    def test_a_row_that_is_neither_r_nor_d_is_still_refused(self) -> None:
        urls, findings = self.load("v1.0.0..v1.1.0\tX\t/old-page/\t/new-page/")
        self.assertEqual(urls, [])
        self.assertEqual(len(findings), 1, findings)
        self.assertRefusal(findings[0], FIRST_ROW, "not a 'tag-range")


class RunTheGate(InTempDir):
    def make_root(self, *rows: str) -> Path:
        """A tree the gate passes with RENAME and DELETION as the ledger."""
        root = self.dir / "root"
        docs = root / "docs"
        history = root / "docs-site" / "url-history"
        docs.mkdir(parents=True, exist_ok=True)
        history.mkdir(parents=True, exist_ok=True)
        (docs / "index.md").write_text("# Home\n", encoding="utf-8")
        (docs / "new-page.md").write_text("# New page\n", encoding="utf-8")
        (root / "docs-site" / "redirects.yml").write_text(
            "redirects:\n  old-page.md: new-page.md\n", encoding="utf-8"
        )
        (history / "url-redirect-map.json").write_text(
            json.dumps(
                {
                    "redirects": {"/old-page/": "/new-page/"},
                    "tombstones": ["/gone/"],
                }
            ),
            encoding="utf-8",
        )
        write_ledger(root / gate.HISTORY_FILE, *rows)
        return root

    def test_the_valid_rows_of_both_kinds_pass(self) -> None:
        findings, summary = gate.run(self.make_root(RENAME, DELETION))
        self.assertEqual(findings, [])
        self.assertIn("checked 2 historical URLs", summary)

    def test_a_rename_without_a_new_url_fails_the_gate(self) -> None:
        findings, _summary = gate.run(self.make_root(RENAME_WITHOUT_NEW_URL, DELETION))
        self.assertEqual(len(findings), 1, findings)
        self.assertRefusal(findings[0], FIRST_ROW, "R row", "no new URL")

    def test_a_deletion_with_a_new_url_fails_the_gate(self) -> None:
        findings, _summary = gate.run(self.make_root(RENAME, DELETION_WITH_NEW_URL))
        self.assertEqual(len(findings), 1, findings)
        self.assertRefusal(findings[0], FIRST_ROW + 1, "D row", "'/new-page/'")

    def test_the_command_exits_1_on_a_refused_row_and_0_on_valid_ones(self) -> None:
        for rows, status, wanted in (
            ((RENAME, DELETION), 0, "0 finding(s)"),
            ((RENAME_WITHOUT_NEW_URL, DELETION), 1, f"error: {LEDGER}:3: "),
            ((RENAME, DELETION_WITH_NEW_URL), 1, f"error: {LEDGER}:4: "),
        ):
            with self.subTest(rows=rows):
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    got = gate.main(["--root", str(self.make_root(*rows))])
                self.assertEqual(got, status, out.getvalue())
                self.assertIn(wanted, out.getvalue())


if __name__ == "__main__":
    unittest.main()
