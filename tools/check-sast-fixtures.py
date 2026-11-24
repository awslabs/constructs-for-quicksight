# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
"""Run the committed semgrep rules over their fixtures and compare the findings with the annotations.

The sast job scans the sources with --exclude test/fixtures, so nothing there proves that a rule still fires. This script
scans test/fixtures/sast alone and compares the result with the semgrep test annotations in the fixtures:

  // ruleid: <rule id>   the line below it must be flagged by that rule
  // ok: <rule id>       the line below it must not be flagged by that rule

It fails when an annotated line is not flagged (a rule that no longer matches), when a line is flagged that no `ruleid`
annotation names (a rule that matches too much), when a rule file has no finding at all, or when semgrep reports an error.
The standard library is enough; semgrep must be on PATH. `--self-test` checks the comparison itself and needs no semgrep.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = "test/fixtures/sast"
RULES = "tools/semgrep"
ANNOTATION = re.compile(r"^\s*//\s*(ruleid|ok):\s*(\S+)\s*$")
RULE_ID = re.compile(r"^\s*-\s*id:\s*(\S+)\s*$")


def annotations(text):
    """Return (flagged, quiet): sets of (line, rule id) for the lines below `ruleid` and `ok` annotations."""
    flagged, quiet = set(), set()
    for number, line in enumerate(text.splitlines(), start=1):
        match = ANNOTATION.match(line)
        if match is not None:
            (flagged if match.group(1) == "ruleid" else quiet).add((number + 1, match.group(2)))
    return flagged, quiet


def compare(expected, quiet, found):
    """Problems between the annotated lines and the findings; each argument is a set of (path, line, rule id)."""
    problems = []
    for path, line, rule in sorted(expected - found):
        problems.append(f"{path}:{line}: {rule} did not flag a line annotated ruleid")
    for path, line, rule in sorted(found - expected):
        note = "annotated ok" if (path, line, rule) in quiet else "not annotated ruleid"
        problems.append(f"{path}:{line}: {rule} flagged a line that is {note}")
    return problems


def self_test():
    flagged, quiet = annotations("// ruleid: r\nbad();\n// ok: r\ngood();\n")
    assert flagged == {(2, "r")} and quiet == {(4, "r")}, (flagged, quiet)
    expected = {("f.ts", 2, "r")}
    ok_lines = {("f.ts", 4, "r")}
    assert compare(expected, ok_lines, {("f.ts", 2, "r")}) == []
    assert compare(expected, ok_lines, set()) == ["f.ts:2: r did not flag a line annotated ruleid"]
    assert compare(expected, ok_lines, {("f.ts", 2, "r"), ("f.ts", 4, "r")}) == [
        "f.ts:4: r flagged a line that is annotated ok"
    ]
    assert compare(expected, ok_lines, {("f.ts", 2, "r"), ("f.ts", 9, "r")}) == [
        "f.ts:9: r flagged a line that is not annotated ruleid"
    ]
    print("check-sast-fixtures: self-test ok")
    return 0


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    if sys.argv[1:]:
        print("usage: check-sast-fixtures.py [--self-test]", file=sys.stderr)
        return 64

    rule_ids = set()
    for rule_file in sorted((ROOT / RULES).glob("*.yml")):
        rule_ids.update(m.group(1) for m in map(RULE_ID.match, rule_file.read_text().splitlines()) if m)
    if not rule_ids:
        print(f"check-sast-fixtures: no rule ids found under {RULES}", file=sys.stderr)
        return 2

    expected, quiet = set(), set()
    fixtures = sorted((ROOT / FIXTURES).glob("*.ts"))
    for fixture in fixtures:
        rel = fixture.relative_to(ROOT).as_posix()
        flagged, ok_lines = annotations(fixture.read_text())
        expected.update((rel, line, rule) for line, rule in flagged)
        quiet.update((rel, line, rule) for line, rule in ok_lines)
    if not expected:
        print(f"check-sast-fixtures: no ruleid annotation under {FIXTURES}", file=sys.stderr)
        return 2

    # The fixture files are named one by one: semgrep's default ignore list skips a directory called test, but it scans
    # a file given on the command line.
    run = subprocess.run(
        [
            "semgrep", "scan", "--config", RULES, "--metrics=off", "--disable-version-check",
            "--no-git-ignore", "--json", "--quiet", *(f.relative_to(ROOT).as_posix() for f in fixtures),
        ],
        cwd=ROOT, capture_output=True, text=True, check=False,
    )
    try:
        report = json.loads(run.stdout)
    except ValueError:
        print(f"check-sast-fixtures: semgrep gave no JSON (exit {run.returncode}):\n{run.stderr}", file=sys.stderr)
        return 2
    problems = [f"semgrep error: {e.get('message', e)}" for e in report.get("errors", [])]
    found = {
        (r["path"], r["start"]["line"], r["check_id"].rsplit(".", 1)[-1]) for r in report.get("results", [])
    }
    problems += compare(expected, quiet, found)
    for rule in sorted(rule_ids - {rule for _, _, rule in found}):
        problems.append(f"{rule}: no finding in any fixture")

    for problem in problems:
        print(f"check-sast-fixtures: {problem}", file=sys.stderr)
    print(
        f"check-sast-fixtures: {len(fixtures)} fixtures, {len(expected)} annotated findings, "
        f"{len(found)} found, {len(problems)} problem(s)"
    )
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
