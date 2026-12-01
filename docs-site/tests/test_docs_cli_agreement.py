# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""The reader of a ``cfq`` command line agrees with the built CLI, except where docs/doctests.md says it differs.

docs_checks.cfq_args_problems decides, from the command tree the CLI's sources declare, whether a line would be refused.
test_docs_checks_can_fail.py proves the reader reports what it is written to report; nothing there asks the CLI. Here the built
CLI is run on lines that probe the places where the reader and commander could part, and the two verdicts are compared:

* a word that starts with a dash is an option to commander, a number included (the reader once took -2 for an argument), and
  an argument after a -- (the reader once stopped reading there);
* the program's own options, --version and -V, are read after a subcommand, since cli.ts keeps commander's default of reading
  them anywhere on the line;
* an extra argument is not refused by commander 12 and the reader reports it all the same: the first difference the page
  admits (Commands and options);
* the CLI's own check of an option's value (``--timeout`` takes a positive whole number) is not modelled, so the reader passes
  a line the CLI refuses for it: the second.

A line is refused when the CLI answers with commander's own usage error: ``error: ...`` on stderr, or the CLI's ``unknown
command ...`` line. The lines name an assembly or an entry that does not exist, so a line commander lets through stops at the
CLI's own ``cfq: ...`` error and does nothing. Each case names the way the CLI must answer, so a run that crashed, or a CLI that
answered some other way, fails the case instead of reading as "not refused". The CLI runs offline, in an empty directory, with
the environment the docs runner gives a session.

Needs the built CLI (yarn build) and --run-integration. Skipped on Windows, like the runner.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

import docs_runner as runner
import pytest

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(os.name == "nt", reason="the docs runner is POSIX-only; the docs job has no Windows runner"),
    pytest.mark.skipif(shutil.which("node") is None, reason="the CLI is a node program"),
    pytest.mark.skipif(not runner.cli_entry(runner.REPO_ROOT).is_file(), reason="the CLI is not built (yarn build)"),
]

checks = runner.load_docs_checks()
REPO_ROOT = runner.REPO_ROOT

#: A directory that does not exist in the empty directory the CLI runs in, so a line that gets past commander's parse stops
#: at the CLI's own error for it.
MISSING = "no-such-assembly"

#: (what the line probes, the arguments after ``cfq``, how the CLI must answer, whether the reader must report the line)
CASES = [
    ("a line commander accepts", ["validate", "--assembly", MISSING], "cfq error", False),
    ("--version after a subcommand", ["validate", "--assembly", MISSING, "--version"], "version", False),
    ("-V after a subcommand", ["validate", "--assembly", MISSING, "-V"], "version", False),
    ("--version where a required option is missing", ["plan", "--version"], "version", False),
    ("a number is an option", ["synth", "-2"], "usage error", True),
    ("an option the command lacks", ["validate", "--assembly", MISSING, "--yes"], "usage error", True),
    ("a number as the value of an option", ["validate", "--assembly", "-2"], "cfq error", False),
    ("a number after --", ["synth", "--", "-2"], "cfq error", False),
    ("a required option left out", ["validate"], "usage error", True),
    ("a required argument left out", ["synth"], "usage error", True),
    ("an option with no value", ["validate", "--assembly"], "usage error", True),
    ("an unknown command", ["bogus"], "usage error", True),
    ("an extra argument", ["validate", "--assembly", MISSING, "extra"], "cfq error", True),
    ("an extra argument after --", ["validate", "--assembly", MISSING, "--", "extra"], "cfq error", True),
    ("an extra argument to help", ["help", "validate", "extra"], "help", True),
    ("a value the CLI checks", ["synth", "app.ts", "--timeout", "0"], "usage error", False),
]

#: The cases where the reader reports a line commander lets through: docs/doctests.md says the check is stricter there.
STRICTER = {"an extra argument", "an extra argument after --", "an extra argument to help"}
#: The cases where the reader passes a line the CLI refuses: the page says the check does not read the values of options.
LENIENT = {"a value the CLI checks"}


def _run_cli(tmp_path: Path, args: list[str]) -> subprocess.CompletedProcess:
    """The built CLI on ``args``, offline, in an empty directory."""
    work = tmp_path / "cwd"
    work.mkdir(exist_ok=True)
    env = runner.session_environment(tmp_path, 9, runner.session_path(tmp_path / "bin"))
    return subprocess.run(
        [shutil.which("node") or "node", str(runner.cli_entry(REPO_ROOT)), *args],
        cwd=work,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


def _answer(result: subprocess.CompletedProcess) -> str:
    """How the CLI answered: commander's usage error, the version, a help text, the CLI's own error, or something else."""
    if re.match(r"(error: |unknown command )", result.stderr.lstrip()):
        return "usage error"
    if re.fullmatch(r"\d+\.\d+\.\d+\S*\n?", result.stdout):
        return "version"
    if result.stdout.startswith("Usage: "):
        return "help"
    if result.stderr.startswith("cfq: "):
        return "cfq error"
    return f"unrecognized (exit {result.returncode}): stdout={result.stdout[:200]!r} stderr={result.stderr[:200]!r}"


@pytest.mark.parametrize(
    "name, args, answer, reader_reports", CASES, ids=[case[0] for case in CASES]
)
def test_the_reader_and_the_cli_agree_on_a_line(tmp_path, name, args, answer, reader_reports):
    result = _run_cli(tmp_path, args)
    assert _answer(result) == answer, (args, result.returncode, result.stdout[:300], result.stderr[:300])
    problems = checks.cfq_args_problems(args, checks.load_cli(REPO_ROOT))
    assert bool(problems) == reader_reports, (args, problems)
    if answer == "usage error" and not problems:
        assert name in LENIENT, f"commander refuses {args} and the reader passes it"
    elif problems and answer != "usage error":
        assert name in STRICTER and all("is one more" in problem for problem in problems), (args, problems)
