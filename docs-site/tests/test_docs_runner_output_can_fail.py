# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""The runner's output samples can fail: a text block marked output is compared with what the block above it printed.

test_docs_runner_can_fail.py proves the runner fails a block on its exit code. This file proves the other half of what the
docs promise a reader, "this is what you will see": every way a sample can disagree with the output is planted in a synthetic
page, each beside a control that agrees, so a comparison that always passed (or never ran) turns a test red.

* a sample line the output lacks, reported with the sample's own line number;
* lines in the wrong order;
* a word the output only contains inside a longer word;
* what the comparison ignores (durations, timestamps, ANSI escapes, the session's paths, blank lines, runs of spaces, an
  ellipsis) and what it does not;
* ``/path/to`` in a sample, which stands for the directory the page runs in;
* stderr, which is part of the output.

Skipped on Windows, like the runner it drives.
"""

from __future__ import annotations

import os
from pathlib import Path

import docs_runner as runner
import pytest

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(os.name == "nt", reason="POSIX shell and process groups; the docs job has no Windows runner"),
]

checks = runner.load_docs_checks()
FENCE = "```"


def _run(tmp_path: Path, command: str, sample: str):
    page_path = tmp_path / "page.md"
    page_path.write_text(
        f"{FENCE}bash\n{command}\n{FENCE}\n\n<!-- doctest: output -->\n{FENCE}text\n{sample}\n{FENCE}\n",
        encoding="utf-8",
    )
    scratch = tmp_path / "sessions"
    scratch.mkdir(exist_ok=True)
    return runner.PageRunner(checks.parse_page(page_path, tmp_path), scratch).run()


def _passes(tmp_path: Path, command: str, sample: str) -> None:
    results = _run(tmp_path, command, sample)
    assert len(results) == 2, runner.failure_report(results)
    assert all(r.ok for r in results), runner.failure_report(results)


def _fails(tmp_path: Path, command: str, sample: str):
    results = _run(tmp_path, command, sample)
    assert len(results) == 2, runner.failure_report(results)
    block, compared = results
    assert block.ok, "the block itself ran fine; only the sample may fail: " + runner.failure_report(results)
    assert not compared.ok and compared.mismatch, runner.failure_report(results)
    return compared


def test_a_sample_that_agrees_with_the_output_passes(tmp_path):
    _passes(tmp_path, "echo first; echo second", "first\nsecond")


def test_a_sample_line_the_output_lacks_fails_and_names_it(tmp_path):
    compared = _fails(tmp_path, "echo first; echo second", "first\nthird line")
    assert "'third line'" in compared.mismatch
    # The sample is on line 7 of the page (marker line 5, fence line 6): its second line is line 8.
    assert compared.line == 8, compared.report()
    assert "page.md:8:" in compared.report()


def test_lines_in_the_wrong_order_fail(tmp_path):
    _passes(tmp_path, "echo one; echo two", "one\ntwo")
    _fails(tmp_path, "echo one; echo two", "two\none")


def test_a_word_is_not_found_inside_a_longer_word(tmp_path):
    _passes(tmp_path, "echo status OK", "OK")
    _fails(tmp_path, "echo status BROKEN", "OK")


def test_an_ellipsis_stands_for_any_text_and_a_line_of_only_an_ellipsis_for_any_lines(tmp_path):
    _passes(tmp_path, "echo 'built 3 files in the directory'; echo middle; echo end", "built ... directory\n...\nend")
    _fails(tmp_path, "echo 'built 3 files in the folder'", "built ... directory")


def test_durations_and_timestamps_are_ignored(tmp_path):
    _passes(
        tmp_path,
        "echo 'done in 1.23s at 2026-01-02T03:04:05Z, took 46ms'",
        "done in 9.9s at 2030-12-31T23:59:59Z, took 3ms",
    )


def test_ansi_escapes_and_spacing_are_ignored(tmp_path):
    _passes(tmp_path, "printf '\\033[31mred\\033[0m   text\\n\\n\\nnext\\n'", "red text\nnext")


def test_the_sessions_own_paths_read_as_relative_paths_and_a_tilde(tmp_path):
    _passes(tmp_path, 'echo "$PWD/cfq.out"; echo "$HOME/.config"', "cfq.out\n~/.config")
    _fails(tmp_path, 'echo "$PWD/cfq.out"', "elsewhere/cfq.out")


def test_path_to_in_a_sample_stands_for_the_directory_the_page_runs_in(tmp_path):
    _passes(tmp_path, 'echo "3 resource(s) in $PWD/cfq.out"', "3 resource(s) in /path/to/cfq.out")
    _fails(tmp_path, 'echo "3 resource(s) in $PWD/other.out"', "3 resource(s) in /path/to/cfq.out")


def test_stderr_is_part_of_the_output(tmp_path):
    _passes(tmp_path, "echo to-stdout; echo to-stderr >&2", "to-stdout\nto-stderr")


def test_a_sample_after_a_block_that_is_not_run_is_not_compared(tmp_path):
    page_path = tmp_path / "page.md"
    page_path.write_text(
        f'<!-- doctest: illustrative reason="needs AWS credentials" -->\n{FENCE}bash\ncfq plan\n{FENCE}\n\n'
        f"<!-- doctest: output -->\n{FENCE}text\nnever printed\n{FENCE}\n",
        encoding="utf-8",
    )
    page = checks.parse_page(page_path, tmp_path)
    assert runner.compared_samples(page) == {}
    scratch = tmp_path / "sessions"
    scratch.mkdir()
    assert runner.PageRunner(page, scratch).run() == []
    # The static check reports the marker, so the sample cannot sit there unnoticed.
    problems = checks.output_marker_problems(page)
    assert len(problems) == 1 and "follows no run block" in problems[0].message
