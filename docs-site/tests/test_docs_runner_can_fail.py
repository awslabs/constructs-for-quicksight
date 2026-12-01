# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""The docs-example runner reports every way a block can fail, and passes a clean page.

A runner that cannot fail is worse than none: test_docs_examples.py would be green over docs whose commands do not work. So
each failure the runner exists to catch is planted here in a synthetic page, with a clean control beside it, using trivial
commands (echo, false, exit) so the whole file runs in a few seconds:

* a failing command, reported with page, line, command, exit code and output tail;
* an exit code other than the marker's expect-exit, in both directions;
* a block that runs past its timeout;
* an illustrative block, which must not run at all;
* a save-as path that leaves the project, which is refused.

It also pins the session semantics the docs rely on (files, directory and variables carry between blocks; env= applies to
one block; fresh and fixture= start over) and the isolation the job relies on (private HOME, a ``cfq`` that runs the built
CLI, a network that refuses at once). The CLI here is a stand-in script, so nothing needs a build.

Skipped on Windows, which the docs runner does not support: it starts a shell block with bash, carries the session through
env -0 and pwd, and ends a timed-out block through its process group (see docs_runner.py).
"""

from __future__ import annotations

import os
import shutil
import time
from pathlib import Path

import docs_runner as runner
import pytest

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(os.name == "nt", reason="POSIX shell and process groups; the docs job has no Windows runner"),
]

checks = runner.load_docs_checks()
FENCE = "```"


def _page(tmp_path: Path, text: str):
    path = tmp_path / "page.md"
    path.write_text(text, encoding="utf-8")
    return checks.parse_page(path, tmp_path)


def _run(tmp_path: Path, text: str, **options):
    scratch = tmp_path / "sessions"
    scratch.mkdir(exist_ok=True)
    return runner.PageRunner(_page(tmp_path, text), scratch, **options).run()


def _assert_all_ok(results, count: int) -> None:
    """Every block passed, and as many ran as the page has: all([]) is true, so a runner that ran nothing would otherwise
    pass every clean control."""
    assert len(results) == count, f"expected {count} blocks to run, got {len(results)}: " + runner.failure_report(results)
    assert all(r.ok for r in results), runner.failure_report(results)


def test_a_clean_page_passes_and_carries_its_session(tmp_path):
    """Control: files, the directory and variables carry from block to block."""
    results = _run(
        tmp_path,
        f"""# Tutorial

{FENCE}bash
echo hello > greeting.txt
mkdir -p sub
cd sub
GREETING=hi
export TARGET=world
{FENCE}

Prose between blocks.

{FENCE}console
$ test "$(cat ../greeting.txt)" = hello && test "$GREETING" = hi && echo carried
carried
{FENCE}

{FENCE}sh
test "$(basename "$PWD")" = sub
test "$TARGET" = world
{FENCE}
""",
    )
    assert [r.lang for r in results] == ["bash", "console", "sh"]
    _assert_all_ok(results, 3)


def test_a_failing_command_is_reported_with_its_context(tmp_path):
    results = _run(
        tmp_path,
        f"""# Page

{FENCE}bash
echo before-the-failure
false
echo never-printed
{FENCE}
""",
    )
    (result,) = results
    assert not result.ok
    assert result.exit_code == 1
    report = runner.failure_report(results)
    assert "page.md:3:" in report, report
    assert "false" in report and "exit code 1, expected 0" in report, report
    assert "before-the-failure" in report, report
    # set -e stopped the block at the failure.
    assert "never-printed" not in result.output


def test_a_wrong_expect_exit_fails_in_both_directions(tmp_path):
    results = _run(
        tmp_path,
        f"""<!-- doctest: run expect-exit=3 -->
{FENCE}bash
exit 3
{FENCE}

<!-- doctest: run expect-exit=3 -->
{FENCE}bash
exit 0
{FENCE}

{FENCE}bash
exit 3
{FENCE}

<!-- doctest: run expect-exit=nonzero -->
{FENCE}bash
exit 2
{FENCE}

<!-- doctest: run expect-exit=nonzero -->
{FENCE}bash
true
{FENCE}

<!-- doctest: run expect-exit=any -->
{FENCE}bash
exit 9
{FENCE}
""",
    )
    assert [r.ok for r in results] == [True, False, False, True, False, True]
    assert "exit code 0, expected 3" in results[1].report()


#: How long a block that should time out runs when the runner's timeout is broken. The block ends by itself after this, so
#: the regression fails its test within a minute; a block that never ends would hang until something outside killed the job.
TIMEOUT_GUARD_S = 60


def test_a_block_past_its_timeout_is_stopped_and_reported(tmp_path):
    started = time.monotonic()
    results = _run(
        tmp_path,
        f"""<!-- doctest: run timeout=1 -->
{FENCE}bash
sleep {TIMEOUT_GUARD_S}
{FENCE}
""",
    )
    (result,) = results
    assert result.timed_out and not result.ok, result.report()
    assert "timed out after" in result.report()
    assert time.monotonic() - started < 30, "the timeout did not stop the block"


def test_the_runners_default_timeout_stops_an_unmarked_block(tmp_path):
    """A block without timeout= gets the runner's default, set small here."""
    (result,) = _run(tmp_path, f"{FENCE}bash\nsleep {TIMEOUT_GUARD_S}\n{FENCE}\n", default_timeout=1)
    assert result.timed_out and not result.ok, result.report()


def test_expect_exit_nonzero_does_not_accept_a_missing_command(tmp_path):
    """126 and 127 mean the command could not run at all (not executable, not found): a broken example, not the failure the
    marker says the block shows."""
    results = _run(
        tmp_path,
        f"""<!-- doctest: run expect-exit=nonzero -->
{FENCE}bash
false
{FENCE}

<!-- doctest: run expect-exit=nonzero -->
{FENCE}bash
no-such-command-in-the-docs
{FENCE}
""",
    )
    assert [r.exit_code for r in results] == [1, 127], runner.failure_report(results)
    assert [r.ok for r in results] == [True, False]
    assert "not found or not executable" in results[1].report()


def test_an_illustrative_block_is_not_run(tmp_path):
    results = _run(
        tmp_path,
        f"""<!-- doctest: illustrative reason="needs AWS credentials" -->
{FENCE}bash
false
{FENCE}

{FENCE}text
false
{FENCE}

<!-- doctest: illustrative reason="Windows only" -->
{FENCE}powershell
exit 1
{FENCE}

<!-- doctest: illustrative reason="needs the network" -->

{FENCE}bash
false
{FENCE}
""",
    )
    assert results == []


def test_env_applies_to_its_block_only(tmp_path):
    results = _run(
        tmp_path,
        f"""<!-- doctest: run env="ONLY_HERE=1" -->
{FENCE}bash
test "$ONLY_HERE" = 1
{FENCE}

{FENCE}bash
test -z "${{ONLY_HERE:-}}"
{FENCE}
""",
    )
    _assert_all_ok(results, 2)


def test_fresh_starts_a_new_session(tmp_path):
    results = _run(
        tmp_path,
        f"""{FENCE}bash
touch leftover.txt
LEFTOVER=1
{FENCE}

<!-- doctest: run fresh -->
{FENCE}bash
test ! -e leftover.txt && test -z "${{LEFTOVER:-}}"
{FENCE}
""",
    )
    _assert_all_ok(results, 2)


def test_a_session_is_a_run_of_blocks_on_one_fixture(tmp_path):
    """fixture= names the fixture of its own block, and a block that names none is on the default one. So a block with no
    fixture= after a block on another fixture starts a new session in the default fixture, repeating the key keeps the
    session, and fresh starts a session in the default fixture (docs/doctests.md, Sessions). Nothing runs here: the
    numbering is what the runner decides before it starts anything."""
    page = f"""{FENCE}bash
true
{FENCE}

<!-- doctest: run fixture=extra -->
{FENCE}bash
true
{FENCE}

<!-- doctest: run fixture=extra -->
{FENCE}bash
true
{FENCE}

{FENCE}bash
true
{FENCE}

<!-- doctest: run fresh -->
{FENCE}bash
true
{FENCE}
"""
    path = tmp_path / "page.md"
    path.write_text(page, encoding="utf-8")
    sessions = runner.page_sessions(checks.parse_page(path, tmp_path))
    assert [(number, fixture) for number, fixture, _block in sessions] == [
        (1, "project"),
        (2, "extra"),
        (2, "extra"),
        (3, "project"),
        (4, "project"),
    ]


def test_a_fresh_with_a_value_starts_no_session_and_fails_the_static_check(tmp_path):
    """fresh is a bare word. Nothing refused fresh=no, and the runner read it by truthiness: it started a session, and fresh=
    started none. The parser refuses both now, so the block they governed is unmarked and starts nothing, and the static
    check reports the marker, so the page cannot pass. Nothing runs here: the numbering is decided before anything starts."""
    path = tmp_path / "page.md"
    text = f"{FENCE}bash\ntrue\n{FENCE}\n\n<!-- doctest: run fresh=no -->\n{FENCE}bash\ntrue\n{FENCE}\n"
    path.write_text(text, encoding="utf-8")
    page = checks.parse_page(path, tmp_path)
    assert [number for number, _fixture, _block in runner.page_sessions(page)] == [1, 1]
    assert any("is a bare word" in finding.message for finding in checks.check_markers([path], tmp_path))
    # And the runner tests for the flag, not for the truthiness of whatever a marker holds.
    block = page.blocks[1]
    block.marker = checks.Marker(mode="run", keys={"fresh": "no"}, line=5)
    assert runner.starts_session(block, "project") is False
    block.marker = checks.Marker(mode="run", keys={"fresh": True}, line=5)
    assert runner.starts_session(block, "project") is True


def test_fixtures_come_from_the_docs_root(tmp_path):
    """The docs tree holds the fixtures: a block marked fixture=<name> starts in a copy of that directory of the docs root,
    and the ``.keep`` file that holds an empty directory is not copied."""
    docs_root = tmp_path / "docs-root"
    for name, files in {"project": {".keep": ""}, "extra": {"data/value.txt": "from extra\n", ".keep": ""}}.items():
        for relative, content in files.items():
            target = docs_root / checks.DOC_FIXTURES_DIR / name / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
    page = f"""{FENCE}bash
test -z "$(ls -A)"
{FENCE}

<!-- doctest: run fixture=extra -->
{FENCE}bash
test "$(cat data/value.txt)" = "from extra"
test ! -e .keep
{FENCE}
"""
    page_dir = tmp_path / "page-dir"
    page_dir.mkdir()
    (page_dir / "page.md").write_text(page, encoding="utf-8")
    parsed = checks.parse_page(page_dir / "page.md", docs_root)
    scratch = tmp_path / "sessions"
    scratch.mkdir()
    # No checkout to link node_modules from, so the project holds exactly what the fixture holds.
    results = runner.PageRunner(parsed, scratch, docs_root=docs_root, code_root=tmp_path / "no-checkout").run()
    _assert_all_ok(results, 2)
    sessions = runner.page_sessions(parsed)
    assert sessions[0][0] != sessions[1][0], "fixture=extra did not start a new session"


def test_the_session_is_isolated_and_offline(tmp_path):
    """A private HOME, no AWS configuration to read, and a network that refuses at once. The block checks that HTTPS_PROXY is
    set and names a port before it probes that port: with no variable the probe would try an empty port, fail to connect and
    pass, whatever the session's network did."""
    results = _run(
        tmp_path,
        f"""{FENCE}bash
test "$HOME" != "{Path.home()}"
case "$HOME" in "{tmp_path}"*) ;; *) exit 10;; esac
test "$AWS_EC2_METADATA_DISABLED" = true
test "$AWS_CONFIG_FILE" = /dev/null
test "$npm_config_offline" = true
test -n "${{HTTPS_PROXY:-}}" || exit 12
port="${{HTTPS_PROXY##*:}}"
case "$port" in ''|*[!0-9]*) exit 13;; esac
if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then exit 11; fi
{FENCE}
""",
    )
    _assert_all_ok(results, 1)


def test_a_tool_on_the_host_path_is_not_on_the_session_path(tmp_path, monkeypatch):
    """A session does not find a tool that is only on the invoking user's PATH: it would pass on this machine and fail on
    another."""
    host_bin = tmp_path / "host-bin"
    host_bin.mkdir()
    tool = host_bin / "only-on-this-host"
    tool.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    tool.chmod(0o755)
    monkeypatch.setenv("PATH", os.pathsep.join([str(host_bin), os.environ["PATH"]]))
    assert shutil.which("only-on-this-host")
    results = _run(
        tmp_path,
        f"""<!-- doctest: run expect-exit=127 -->
{FENCE}bash
only-on-this-host
{FENCE}
""",
    )
    _assert_all_ok(results, 1)


def _fake_checkout(root: Path) -> Path:
    """A checkout whose CLI is a stand-in script that prints what it was given, with a node_modules directory."""
    entry = root / "packages" / "cli" / "lib" / "bin" / "cfq.js"
    entry.parent.mkdir(parents=True)
    entry.write_text('console.log("fake cfq " + process.argv.slice(2).join(" "));\n', encoding="utf-8")
    (root / "packages" / "cli" / "package.json").write_text(
        '{"name": "@cfq/cli", "bin": {"cfq": "lib/bin/cfq.js"}}\n', encoding="utf-8"
    )
    (root / "node_modules").mkdir()
    (root / "node_modules" / "marker.txt").write_text("linked\n", encoding="utf-8")
    return root


@pytest.mark.skipif(shutil.which("node") is None, reason="the stand-in CLI is a node script")
def test_cfq_on_the_session_path_runs_the_built_cli_in_a_project_that_sees_node_modules(tmp_path):
    code_root = _fake_checkout(tmp_path / "checkout")
    results = _run(
        tmp_path,
        f"""{FENCE}bash
test "$(cfq synth app.ts)" = "fake cfq synth app.ts"
test "$(cat node_modules/marker.txt)" = linked
case "$(command -v cfq)" in */session-*/bin/cfq) ;; *) exit 10;; esac
{FENCE}
""",
        code_root=code_root,
    )
    _assert_all_ok(results, 1)


def test_cfq_in_a_checkout_that_is_not_built_says_so_and_exits_127(tmp_path):
    code_root = tmp_path / "unbuilt"
    code_root.mkdir()
    (result,) = _run(
        tmp_path,
        f"""<!-- doctest: run expect-exit=127 -->
{FENCE}bash
cfq --version
{FENCE}
""",
        code_root=code_root,
    )
    assert result.ok, result.report()
    assert "run yarn build" in result.output, result.output


def test_a_console_block_runs_its_prompt_lines(tmp_path):
    results = _run(
        tmp_path,
        f"""{FENCE}console
$ echo one > one.txt
$ test "$(cat one.txt)" = one
this line is output, not a command
{FENCE}
""",
    )
    _assert_all_ok(results, 1)


def test_saved_files_are_there_for_later_blocks(tmp_path):
    results = _run(
        tmp_path,
        f"""<!-- doctest: save-as=app.ts -->
{FENCE}typescript
export const answer = 42;
{FENCE}

{FENCE}bash
test "$(cat app.ts)" = "export const answer = 42;"
{FENCE}
""",
    )
    _assert_all_ok(results, 2)


def test_a_later_block_fails_when_the_save_as_is_dropped(tmp_path):
    results = _run(
        tmp_path,
        f"""{FENCE}typescript
export const answer = 42;
{FENCE}

{FENCE}bash
test -f app.ts
{FENCE}
""",
    )
    assert [r.ok for r in results] == [False]


def test_a_save_as_that_leaves_the_project_is_refused(tmp_path):
    for number, (path, why) in enumerate(
        [
            (str(tmp_path / "outside.ts"), "is not a relative path"),
            ("../outside.ts", "leaves the page's project"),
            ("sub/../../outside.ts", "leaves the page's project"),
        ]
    ):
        case = tmp_path / f"case-{number}"
        case.mkdir()
        results = _run(
            case,
            f"""<!-- doctest: save-as={path} -->
{FENCE}typescript
export const answer = 42;
{FENCE}
""",
        )
        (result,) = results
        assert not result.ok and result.refused and why in result.refused, runner.failure_report(results)
    assert list(tmp_path.rglob("outside.ts")) == [], "a refused save-as wrote a file"


def test_the_save_backstop_refuses_an_escape_the_path_check_misses(tmp_path, monkeypatch):
    """The runner checks the path again when it writes: a link on the way, or a directory in the way, is refused even if
    docs_checks.save_as_problem said the path was fine."""
    monkeypatch.setattr(checks, "save_as_problem", lambda value: None)
    outside = tmp_path / "outside"
    outside.mkdir()
    page = _page(
        tmp_path,
        f"""{FENCE}bash
ln -s {outside} escape
mkdir isdir
{FENCE}

<!-- doctest: save-as=escape/planted.ts -->
{FENCE}typescript
export const x = 1;
{FENCE}

<!-- doctest: save-as=isdir -->
{FENCE}typescript
export const y = 2;
{FENCE}
""",
    )
    scratch = tmp_path / "sessions"
    scratch.mkdir()
    results = runner.PageRunner(page, scratch).run()
    assert [r.ok for r in results] == [True, False, False], runner.failure_report(results)
    assert "goes through a link" in results[1].refused
    assert "is a directory" in results[2].refused
    assert not (outside / "planted.ts").exists()


def test_a_page_with_only_saved_blocks_is_run(tmp_path):
    page = _page(
        tmp_path,
        f"""<!-- doctest: save-as=app.ts -->
{FENCE}typescript
export const answer = 42;
{FENCE}
""",
    )
    assert runner.session_blocks(page), "a save-as block alone is a session block"
    results = _run(tmp_path, page.text)
    _assert_all_ok(results, 1)
