# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""The static docs checks can fail: each one flags the planted defect it exists for, and passes the clean control beside it.

A check that finds nothing proves nothing until it has been shown to find something. verify_docs.py reports "0 findings" on
a docs tree whose scan was empty, whose parser had stopped seeing fences, or whose CLI model was empty, exactly as it does on
a clean one, so each scan is run here over a synthetic page that plants the defect, and over a control page that does not.

Covers docs_checks.check_markers (the marker grammar, every key, reasons, save-as, output samples, languages, and the language
of a fence in a blockquote), docs_checks.check_cli (every way a ``cfq`` command line can be wrong, through every wrapper the
docs use, in blocks, prose code and inline spans; and the reader of the CLI sources, which must stop with an error on a chain
it does not understand rather than quietly check less) and docs_checks.check_xml_blocks (a saved block and a quoted one
included), and that docs/doctests.md and the changelog say what these checks do. It reads text and runs no process, so it runs
without --run-integration. test_docs_cli_agreement.py holds the tests that run the built CLI beside the reader of its command
lines.
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
import time
from pathlib import Path

import docs_runner
import pytest

checks = docs_runner.load_docs_checks()
REPO_ROOT = docs_runner.REPO_ROOT
FENCE = "```"
DOCTESTS_MD = REPO_ROOT / "docs" / "doctests.md"
CHANGELOG_MD = REPO_ROOT / "CHANGELOG.md"


def _write(tmp_path: Path, text: str, name: str = "page.md") -> Path:
    path = tmp_path / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _messages(findings) -> list[str]:
    return [finding.message for finding in findings]


def _markers(tmp_path: Path, text: str) -> list[str]:
    return _messages(checks.check_markers([_write(tmp_path, text)], tmp_path))


def _cli(tmp_path: Path, text: str) -> list[str]:
    return _messages(checks.check_cli([_write(tmp_path, text)], tmp_path))


def _flagged(messages: list[str], needle: str) -> bool:
    return any(needle in message for message in messages)


# ---------------------------------------------------------------------------
# check_markers
# ---------------------------------------------------------------------------


def test_a_clean_page_has_no_marker_findings(tmp_path):
    """Control: every form a docs author writes, each accepted."""
    text = f"""# Page

<!-- doctest: run expect-exit=2 timeout=20 env="A=1,B=2" -->
{FENCE}bash
exit 2
{FENCE}

<!-- doctest: run -->
{FENCE}bash
echo hi
{FENCE}

<!-- doctest: output -->
{FENCE}text
hi
{FENCE}

<!-- doctest: illustrative reason="needs AWS credentials" -->

{FENCE}sh
cfq plan --assembly cfq.out
{FENCE}

<!-- doctest: save-as=app.ts -->
{FENCE}typescript
export const answer = 42;
{FENCE}

<!-- doctest: illustrative reason="imports ./app, which the page saves only after an edit" -->
{FENCE}ts
import {{ answer }} from './app';
{FENCE}

<!-- doctest: run fresh -->
{FENCE}bash
true
{FENCE}

{FENCE}gitignore
cfq.out/
{FENCE}
"""
    assert _markers(tmp_path, text) == []


def test_a_marker_may_sit_above_its_fence_or_after_one_blank_line_and_no_further(tmp_path):
    """Prettier puts one blank line between a comment and a fence; the marker must still bind to that fence."""
    one_blank = f'<!-- doctest: illustrative reason="needs the network" -->\n\n{FENCE}bash\nnpm install x\n{FENCE}\n'
    page = checks.parse_page(_write(tmp_path, one_blank), tmp_path)
    assert page.structure == []
    assert page.blocks[0].marker is not None and page.blocks[0].mode == "illustrative"

    two_blank = f'<!-- doctest: illustrative reason="needs the network" -->\n\n\n{FENCE}bash\nnpm install x\n{FENCE}\n'
    messages = _markers(tmp_path, two_blank)
    assert _flagged(messages, "more than one blank line"), messages
    assert checks.parse_page(_write(tmp_path, two_blank), tmp_path).blocks[0].marker is None

    prose_between = f'<!-- doctest: illustrative reason="needs the network" -->\nSome prose.\n{FENCE}bash\nx\n{FENCE}\n'
    assert _flagged(_markers(tmp_path, prose_between), "not followed by a fenced code block")


def test_a_marker_with_nothing_after_it_is_reported(tmp_path):
    messages = _markers(tmp_path, '# Page\n\n<!-- doctest: illustrative reason="needs the network" -->\n')
    assert _flagged(messages, "last line of the page"), messages


def test_a_malformed_marker_line_is_reported(tmp_path):
    messages = _markers(tmp_path, f"<!-- doctest: run\n{FENCE}bash\ntrue\n{FENCE}\n")
    assert _flagged(messages, "malformed marker"), messages
    messages = _markers(tmp_path, f'<!-- doctest: illustrative reason="unclosed -->\n{FENCE}bash\ntrue\n{FENCE}\n')
    assert _flagged(messages, "cannot be split into words"), messages


@pytest.mark.parametrize(
    "marker, needle",
    [
        ("run bogus=1", "'bogus' is not a key of run"),
        ("run expect-exit=300", "expect-exit=300 must be 0-255, nonzero or any"),
        ("run expect-exit=maybe", "must be 0-255, nonzero or any"),
        ("run timeout=0", "timeout=0 must be a number of seconds"),
        ("run timeout=100000", "must be a number of seconds from 1 to 900"),
        ("run timeout=soon", "must be a number of seconds"),
        ("run timeout=0.5", "timeout=0.5 must be a number of seconds from 1 to 900"),
        ("run fresh=", "gives a value to 'fresh', which is a bare word"),
        ("run fresh=no", "gives a value to 'fresh', which is a bare word"),
        ("run fresh=0", "gives a value to 'fresh', which is a bare word"),
        ('run fresh="yes"', "gives a value to 'fresh', which is a bare word"),
        ('run env="NOEQUALS"', "must be NAME=value"),
        ('run env="1BAD=x"', "must be NAME=value"),
        ("run fixture=no-such-fixture", "names no directory in docs-site/tests/fixtures"),
        ("run expect-exit=1 expect-exit=2", "sets 'expect-exit' twice"),
        ("run nonsense", "neither key=value nor a known bare word"),
        ("frobnicate", "unknown mode 'frobnicate' for a bash block"),
        ("illustrative", 'illustrative needs reason="..."'),
        ('illustrative reason="todo"', "is a placeholder and names no cause"),
        ('illustrative reason="TBD"', "is a placeholder and names no cause"),
        ('illustrative reason="illustrative example only"', "names no cause"),
        ('illustrative reason="not runnable"', "is a placeholder and names no cause"),
        ('illustrative reason="calls AWS" expect-exit=1', "illustrative takes only reason="),
        ("save-as=", "save-as needs a relative path"),
        ("save-as=/etc/passwd", "is not a relative path inside the page's project"),
        ("save-as=../x", "paths may not contain .."),
        ('illustrative reason="calls AWS" save-as=x.sh', "an illustrative block is not run, so the runner never saves it"),
        ("expect-exit=2", "a marker without a mode may only carry save-as=<path>"),
    ],
)
def test_every_marker_defect_is_reported(tmp_path, marker, needle):
    messages = _markers(tmp_path, f"<!-- doctest: {marker} -->\n{FENCE}bash\ntrue\n{FENCE}\n")
    assert _flagged(messages, needle), (marker, messages)


@pytest.mark.parametrize("seconds", ["1", "1.5", "300", "900", "900.0"])
def test_a_timeout_from_one_to_nine_hundred_seconds_is_accepted(tmp_path, seconds):
    assert _markers(tmp_path, f"<!-- doctest: run timeout={seconds} -->\n{FENCE}bash\ntrue\n{FENCE}\n") == []


@pytest.mark.parametrize("seconds", ["0", "0.5", "0.99", "900.5", "901", "-5"])
def test_a_timeout_outside_one_to_nine_hundred_seconds_is_refused(tmp_path, seconds):
    """docs/doctests.md and the message both say seconds from 1 to 900; a bound of anything above 0 admitted half a second."""
    messages = _markers(tmp_path, f"<!-- doctest: run timeout={seconds} -->\n{FENCE}bash\ntrue\n{FENCE}\n")
    assert _flagged(messages, f"timeout={seconds} must be a number of seconds from 1 to 900"), (seconds, messages)


def test_fresh_is_a_bare_word_and_a_value_on_it_leaves_no_marker(tmp_path):
    """Bare, it is a flag the runner reads. With any value the marker is refused, so no reader has to decide whether fresh=no
    or fresh= means yes: the block the marker governed is unmarked, and the finding fails the page."""
    bare = checks.parse_page(_write(tmp_path, f"<!-- doctest: run fresh -->\n{FENCE}bash\ntrue\n{FENCE}\n"), tmp_path)
    assert bare.structure == [] and bare.blocks[0].marker.keys == {"fresh": True}
    for value in ("", "no", "0"):
        refused = checks.parse_page(
            _write(tmp_path, f"<!-- doctest: run fresh={value} -->\n{FENCE}bash\ntrue\n{FENCE}\n"), tmp_path
        )
        assert len(refused.structure) == 1 and "a bare word" in refused.structure[0].message, value
        assert refused.blocks[0].marker is None, value


def test_a_fence_must_name_a_language_and_must_close(tmp_path):
    messages = _markers(tmp_path, f"{FENCE}\nplain\n{FENCE}\n")
    assert _flagged(messages, "fenced block has no language"), messages
    messages = _markers(tmp_path, f"{FENCE}bash\ntrue\n")
    assert _flagged(messages, "never closed"), messages
    assert _markers(tmp_path, f"{FENCE}text\nplain\n{FENCE}\n") == []


def test_a_fence_in_a_blockquote_must_name_a_language(tmp_path):
    """docs/doctests.md says the static checks read every page, and a fence in a blockquote is on a page. It takes no marker
    (a marker binds to a fence of its own), so the language is the one thing the marker check can ask of it."""
    bare = f"Prose.\n\n> {FENCE}\n> cfq plan --assembly cfq.out\n> {FENCE}\n"
    findings = checks.check_markers([_write(tmp_path, bare)], tmp_path)
    assert [(f.line, "fenced block has no language" in f.message) for f in findings] == [(3, True)], [
        str(f) for f in findings
    ]
    # Controls: a language; a language the runner cannot run, which no marker can excuse in a quote; indented code.
    for clean in (
        f"> {FENCE}text\n> plain\n> {FENCE}\n",
        f"> {FENCE}sh\n> cfq plan --assembly cfq.out\n> {FENCE}\n",
        f"> {FENCE}zsh\n> true\n> {FENCE}\n",
        "Prose.\n\n    cfq plan --assembly cfq.out\n",
    ):
        assert _markers(tmp_path, clean) == [], clean


def test_a_fence_in_a_blockquote_that_never_closes_is_reported_and_reads_only_its_quote(tmp_path):
    """A fence in a blockquote ends where its quote ends. One with no closing line is reported, as a fence of the page's own
    is, and the text after the quote is not read as part of it."""
    unclosed = f"Prose.\n\n> {FENCE}xml\n> <a><b></a>\n"
    findings = checks.check_markers([_write(tmp_path, unclosed)], tmp_path)
    assert [(f.line, "never closed" in f.message) for f in findings] == [(3, True)], [str(f) for f in findings]
    # The XML check leaves an unclosed fence to that finding, as it does for a fence of the page's own.
    assert checks.check_xml_blocks([_write(tmp_path, unclosed)], tmp_path) == []
    # The quote ends at its first line that is not a quote line, so what follows is prose, not code.
    after = f"> {FENCE}sh\n> cfq plan --assembly cfq.out\n\ncfq bogus\n"
    assert _cli(tmp_path, after) == []
    assert _flagged(_markers(tmp_path, after), "never closed")
    # Controls: a fence the quote closes is not reported, and the prose after it is still prose.
    closed = f"> {FENCE}sh\n> cfq plan --assembly cfq.out\n> {FENCE}\n\ncfq bogus\n"
    assert _markers(tmp_path, closed) == []
    assert _cli(tmp_path, closed) == []


def test_a_fence_in_a_blockquote_in_a_list_item_is_read_like_any_other(tmp_path):
    """A note in a numbered step is a quote four spaces in, and its fence is read as one at the start of a line is: its
    language is asked for and its cfq lines are read. Taken for an indented code block, it would be labeled text and
    pass both."""

    def step(lang: str, line: str) -> str:
        return f"1. Step.\n\n    > {FENCE}{lang}\n    > {line}\n    > {FENCE}\n"

    findings = checks.check_markers([_write(tmp_path, step("", "cfq plan --assembly cfq.out"))], tmp_path)
    assert [(f.line, "fenced block has no language" in f.message) for f in findings] == [(3, True)], [
        str(f) for f in findings
    ]
    assert _flagged(_cli(tmp_path, step("sh", "cfq bogus")), "no subcommand 'bogus'")
    # Control: the same block with a language is clean.
    assert _markers(tmp_path, step("sh", "cfq plan --assembly cfq.out")) == []


@pytest.mark.parametrize("lang", ["powershell", "pwsh", "cmd", "bat", "zsh", "fish"])
def test_a_shell_the_runner_cannot_run_must_be_illustrative(tmp_path, lang):
    messages = _markers(tmp_path, f"{FENCE}{lang}\ntrue\n{FENCE}\n")
    assert _flagged(messages, "cannot run in the docs job"), (lang, messages)
    messages = _markers(tmp_path, f"<!-- doctest: run -->\n{FENCE}{lang}\ntrue\n{FENCE}\n")
    assert _flagged(messages, "may only be illustrative"), (lang, messages)
    marked = f'<!-- doctest: illustrative reason="runs on Windows only" -->\n{FENCE}{lang}\ntrue\n{FENCE}\n'
    assert _markers(tmp_path, marked) == []


def test_typescript_and_xml_blocks_are_never_run_and_take_only_illustrative(tmp_path):
    for lang in ("typescript", "ts", "xml"):
        messages = _markers(tmp_path, f"<!-- doctest: run -->\n{FENCE}{lang}\nx\n{FENCE}\n")
        assert _flagged(messages, "is not run"), (lang, messages)
        messages = _markers(tmp_path, f"<!-- doctest: frobnicate -->\n{FENCE}{lang}\nx\n{FENCE}\n")
        assert _flagged(messages, "unknown mode 'frobnicate'"), (lang, messages)
        marked = f'<!-- doctest: illustrative reason="needs the Maven toolchain" -->\n{FENCE}{lang}\nx\n{FENCE}\n'
        assert _markers(tmp_path, marked) == []


def test_a_marker_on_a_block_of_another_language_does_nothing_and_says_so(tmp_path):
    messages = _markers(tmp_path, f"<!-- doctest: run -->\n{FENCE}text\nx\n{FENCE}\n")
    assert _flagged(messages, "is never executed or validated"), messages
    messages = _markers(tmp_path, f"<!-- doctest: output -->\n{FENCE}bash\nx\n{FENCE}\n")
    assert _flagged(messages, "output marks a sample of a program's output"), messages


def test_an_output_sample_must_follow_a_block_the_runner_runs(tmp_path):
    control = f"{FENCE}bash\necho hi\n{FENCE}\n\n<!-- doctest: output -->\n{FENCE}text\nhi\n{FENCE}\n"
    assert _markers(tmp_path, control) == []
    elsewhere = f"Some prose.\n\n<!-- doctest: output -->\n{FENCE}text\nhi\n{FENCE}\n"
    assert _flagged(_markers(tmp_path, elsewhere), "follows no run block"), _markers(tmp_path, elsewhere)
    after_illustrative = (
        f'<!-- doctest: illustrative reason="needs AWS credentials" -->\n{FENCE}bash\ncfq plan\n{FENCE}\n\n'
        f"<!-- doctest: output -->\n{FENCE}text\nhi\n{FENCE}\n"
    )
    assert _flagged(_markers(tmp_path, after_illustrative), "follows no run block")
    keyed = f"{FENCE}bash\necho hi\n{FENCE}\n\n<!-- doctest: output expect-exit=1 -->\n{FENCE}text\nhi\n{FENCE}\n"
    assert _flagged(_markers(tmp_path, keyed), "output takes no keys")


def test_expect_exit_any_needs_an_output_sample_to_check_something(tmp_path):
    bare = f"<!-- doctest: run expect-exit=any -->\n{FENCE}bash\nexit 9\n{FENCE}\n"
    assert _flagged(_markers(tmp_path, bare), "expect-exit=any checks nothing"), _markers(tmp_path, bare)
    sampled = bare + f"\n<!-- doctest: output -->\n{FENCE}text\nreal output\n{FENCE}\n"
    assert not _flagged(_markers(tmp_path, sampled), "expect-exit=any")
    only_an_ellipsis = bare + f"\n<!-- doctest: output -->\n{FENCE}text\n...\n{FENCE}\n"
    assert _flagged(_markers(tmp_path, only_an_ellipsis), "expect-exit=any checks nothing")


def test_the_corpus_is_the_docs_directory_and_the_root_readme(tmp_path):
    _write(tmp_path, "# a\n", "docs/a.md")
    _write(tmp_path, "# b\n", "docs/sub/b.md")
    _write(tmp_path, "# readme\n", "README.md")
    _write(tmp_path, "# other\n", "CONTRIBUTING.md")
    _write(tmp_path, "not markdown\n", "docs/data.txt")
    assert [path.relative_to(tmp_path).as_posix() for path in checks.corpus(tmp_path)] == [
        "docs/a.md",
        "docs/sub/b.md",
        "README.md",
    ]


# ---------------------------------------------------------------------------
# check_cli
# ---------------------------------------------------------------------------


def test_correct_cfq_commands_pass(tmp_path):
    """Control: the commands the quickstart runs, in every spelling a docs page uses."""
    text = f"""{FENCE}sh
cfq synth app.ts
cfq synth app.ts --outdir out --timeout 60
cfq validate --assembly cfq.out
cfq plan --assembly cfq.out --region us-east-1 --profile dev
cfq plan --assembly=cfq.out --out cfq.out/cfq.plan.json --emit-inputs cfq.out/inputs
cfq apply --plan cfq.out/cfq.plan.json --yes
cfq import dashboard --id sales --out sales.ts
cfq --version
cfq help plan
cfq plan --help
{FENCE}

{FENCE}console
$ cfq validate --assembly cfq.out
3 finding(s), 0 error(s) across 3 resource(s)
{FENCE}

{FENCE}bash
alias cfq='node /path/to/constructs-for-quicksight/packages/cli/lib/bin/cfq.js'
cfq synth app.ts && cfq validate --assembly cfq.out
(cd sub && cfq synth app.ts)
out="$(cfq synth app.ts)"
{FENCE}

{FENCE}text
cfq synth <entry>
cfq synth <entry> [options]
cfq import <kind> --id <id> [--out <file>]
cfq <command> --region us-east-1
cfq plan --assembly <dir> [--region <name> --profile <name>]
cfq synth ENTRY
{FENCE}

<!-- doctest: illustrative reason="shows a command that takes its arguments from variables" -->
{FENCE}sh
cfq synth "$APP"
cfq synth $APP --outdir "$OUT"
cfq import "$KIND" --id sales
{FENCE}

Use `cfq plan --assembly <dir>` to plan, `--region` to pick a region and `--yes` to skip the question.
"""
    # A placeholder, a metavar or a variable in a positional slot is that argument: the line is not short of it.
    assert _cli(tmp_path, text) == []


@pytest.mark.parametrize(
    "command, needle",
    [
        ("cfq plan --assemby cfq.out", "--assemby is not an option of 'cfq plan'; did you mean --assembly?"),
        ("cfq plan --assembly cfq.out --yes", "--yes is not an option of 'cfq plan'"),
        ("cfq aply --plan x.plan.json", "cfq has no subcommand 'aply'; did you mean 'apply'?"),
        ("cfq plan", "the required option --assembly <dir> is not given"),
        ("cfq apply --yes", "the required option --plan <file> is not given"),
        ("cfq synth", "needs 1 positional argument (<entry>)"),
        ("cfq synth app.ts other.ts", "'other.ts' is one more"),
        ("cfq synth $ENTRY other.ts", "'other.ts' is one more"),
        ("cfq plan $FLAGS", "the required option --assembly <dir> is not given"),
        ("cfq synth app.ts --outdir", "--outdir needs a value"),
        ("cfq validate --assembly cfq.out extra", "takes no positional argument"),
        ("cfq import dashboard", "the required option --id <id> is not given"),
        ("cfq --verbose plan --assembly x", "--verbose is not an option of 'cfq'"),
        ("cfq help plan apply", "'cfq help' takes 1 positional argument"),
        ("cfq plan --yes=1 --assembly x", "--yes is not an option of 'cfq plan'"),
    ],
)
def test_every_kind_of_wrong_cfq_command_is_reported_with_its_line(tmp_path, command, needle):
    text = f"Prose.\n\n{FENCE}sh\ntrue\n{command}\n{FENCE}\n"
    findings = checks.check_cli([_write(tmp_path, text)], tmp_path)
    assert any(needle in f.message for f in findings), (command, _messages(findings))
    assert {f.line for f in findings} == {5}, [str(f) for f in findings]


@pytest.mark.parametrize(
    "command",
    [
        "node /w/packages/cli/lib/bin/cfq.js plan",
        "node -r ts-node/register /w/packages/cli/lib/bin/cfq.js plan",
        "npx cfq plan",
        "npx --yes cfq plan",
        "yarn cfq plan",
        "yarn run cfq plan",
        "pnpm exec cfq plan",
        "npm exec -- cfq plan",
        "env CFQ_X=1 cfq plan",
        "sudo -u nobody cfq plan",
        "timeout 60 cfq plan",
        "FOO=bar cfq plan",
        "bash -c 'cfq plan'",
        "echo $(cfq plan)",
        "true && cfq plan | tee out.txt",
        "if cfq plan; then true; fi",
        "alias cfq='cfq plan'",
    ],
)
def test_a_wrong_command_is_found_through_every_wrapper_the_docs_use(tmp_path, command):
    messages = _cli(tmp_path, f"{FENCE}bash\n{command}\n{FENCE}\n")
    assert _flagged(messages, "the required option --assembly <dir> is not given"), (command, messages)


@pytest.mark.parametrize(
    "command",
    ["cfq synth app.ts -2", "cfq synth -2 app.ts", "cfq plan --assembly cfq.out -1", "cfq synth app.ts -12"],
)
def test_a_word_that_starts_with_a_dash_is_an_option_even_when_it_is_a_number(tmp_path, command):
    """Commander reads every word of two or more characters that starts with a dash as an option, until a --: -2 is an
    unknown option, not an argument. test_docs_cli_agreement.py runs the built CLI on it."""
    messages = _cli(tmp_path, f"{FENCE}sh\n{command}\n{FENCE}\n")
    assert _flagged(messages, "is not an option of"), (command, messages)


@pytest.mark.parametrize("command", ["cfq synth -- -2", "cfq synth app.ts --outdir -2", "cfq synth -"])
def test_a_dash_word_is_an_argument_after_double_dash_as_an_options_value_and_alone(tmp_path, command):
    """The three places commander does not read a dash word as an option: after --, as the value of an option that takes
    one, and a lone dash."""
    assert _cli(tmp_path, f"{FENCE}sh\n{command}\n{FENCE}\n") == [], command


@pytest.mark.parametrize(
    "command",
    [
        "cfq synth app.ts -- other.ts",
        "cfq synth -- app.ts other.ts",
        "cfq validate --assembly cfq.out -- extra",
        "cfq help plan -- extra",
    ],
)
def test_an_extra_argument_after_double_dash_is_reported_as_it_is_before_it(tmp_path, command):
    """The reader is stricter than the CLI on extra arguments (docs/doctests.md), whether or not a -- comes first: what stands
    after it is an argument, and one too many is reported."""
    messages = _cli(tmp_path, f"{FENCE}sh\n{command}\n{FENCE}\n")
    assert _flagged(messages, "is one more"), (command, messages)


@pytest.mark.parametrize(
    "command", ["cfq synth app.ts --timeout 0", "cfq synth app.ts --timeout soon", "cfq synth app.ts --outdir -2"]
)
def test_the_value_of_an_option_is_any_word_to_the_reader(tmp_path, command):
    """The reader takes the next word as an option's value and leaves the CLI's own check of it alone: the CLI refuses
    --timeout 0 and the reader passes it, the second difference docs/doctests.md names. test_docs_cli_agreement.py runs the
    CLI on it."""
    assert _cli(tmp_path, f"{FENCE}sh\n{command}\n{FENCE}\n") == [], command


@pytest.mark.parametrize(
    "command",
    [
        "cfq plan --version",
        "cfq plan -V",
        "cfq synth app.ts --version",
        "cfq validate --assembly cfq.out -V",
        "cfq import dashboard --id sales --version",
    ],
)
def test_the_programs_own_options_are_read_after_a_subcommand_as_commander_reads_them(tmp_path, command):
    """Commander hands the program's options to a command line wherever they stand, because cli.ts does not call
    enablePositionalOptions. Each of these stops at the version, so a missing required option is not a finding.
    test_docs_cli_agreement.py runs the built CLI on them."""
    assert _cli(tmp_path, f"{FENCE}sh\n{command}\n{FENCE}\n") == [], command


def test_the_reader_stops_when_the_program_keeps_its_options_before_the_subcommand(tmp_path):
    """The reader takes -V and -h anywhere on the line. A cli.ts that calls enablePositionalOptions (or passThroughOptions)
    changes that, and a reader that kept accepting the options would pass lines the CLI refuses, so it stops instead."""
    code = _cli_sources(tmp_path, _GO_TS)
    cli_ts = code / "packages" / "cli" / "src" / "cli.ts"
    assert "program.name('cfq')" in _CLI_TS
    for call in ("enablePositionalOptions()", "passThroughOptions()"):
        cli_ts.write_text(_CLI_TS.replace("program.name('cfq')", f"program.{call}.name('cfq')"), encoding="utf-8")
        with pytest.raises(checks.CliSourceError) as raised:
            checks.read_cli(code / "packages" / "cli" / "src")
        assert call.split("(")[0] in str(raised.value) and "docs_checks.py does not model" in str(raised.value), str(
            raised.value
        )
    cli_ts.write_text(_CLI_TS, encoding="utf-8")
    assert "go" in checks.read_cli(code / "packages" / "cli" / "src").subcommands


def test_cfq_lines_of_typescript_and_xml_blocks_are_not_commands(tmp_path):
    """docs/doctests.md leaves them out of the command check: a string in code that starts with cfq is not a command line."""
    text = f"{FENCE}typescript\nconst text = `\ncfq bogus\n`;\n{FENCE}\n\n{FENCE}xml\n<!--\ncfq bogus\n-->\n<a />\n{FENCE}\n"
    assert _cli(tmp_path, text) == []


def test_the_entry_script_in_an_alias_must_be_the_one_the_package_declares(tmp_path):
    good = f"{FENCE}bash\nalias cfq='node /w/constructs-for-quicksight/packages/cli/lib/bin/cfq.js'\n{FENCE}\n"
    assert _cli(tmp_path, good) == []
    moved = f"{FENCE}bash\nalias cfq='node /w/constructs-for-quicksight/packages/cli/bin/cfq.js'\n{FENCE}\n"
    messages = _cli(tmp_path, moved)
    assert _flagged(messages, "the CLI's entry script is packages/cli/lib/bin/cfq.js"), messages
    elsewhere = f"{FENCE}bash\nalias cfq='node /w/some/other/project/cfq.js'\n{FENCE}\n"
    assert _cli(tmp_path, elsewhere) == []


def test_cfq_lines_of_other_blocks_are_read_and_messages_and_samples_are_not(tmp_path):
    text = f"""{FENCE}text
cfq bogus
{FENCE}

{FENCE}text
cfq apply: the resolved credentials are account <a> in <r>; the plan was made for <account> in <region>
cfq.out/cfq.plan.json
{FENCE}

{FENCE}sh
echo hi
{FENCE}

<!-- doctest: output -->
{FENCE}text
cfq bogus
{FENCE}
"""
    findings = checks.check_cli([_write(tmp_path, text)], tmp_path)
    assert [(f.line, "no subcommand 'bogus'" in f.message) for f in findings] == [(2, True)], [str(f) for f in findings]


def test_a_run_block_with_a_placeholder_is_reported_and_an_illustrative_one_is_not(tmp_path):
    run = f"{FENCE}sh\ncfq apply --plan x.plan.json --plan-sha256 <the hex cfq plan printed>\n{FENCE}\n"
    assert _flagged(_cli(tmp_path, run), "run block contains the placeholder <the hex cfq plan printed>")
    illustrative = f'<!-- doctest: illustrative reason="calls AWS" -->\n{run}'
    assert _cli(tmp_path, illustrative) == []


def test_code_in_quotes_and_indented_code_is_read(tmp_path):
    text = f"> {FENCE}sh\n> cfq bogus\n> {FENCE}\n\nProse.\n\n    cfq bogus2\n"
    messages = _cli(tmp_path, text)
    assert _flagged(messages, "no subcommand 'bogus'") and _flagged(messages, "no subcommand 'bogus2'"), messages


def test_inline_spans_are_checked(tmp_path):
    clean = (
        "Run `cfq plan --assembly <dir>` or `cfq synth` or `cfq apply: a message` and read `cfq.out/manifest.json`. "
        "Pass `--assembly`, `--region`, `-V` or `--plan-sha256`. The aws CLI takes `--cli-input-json` and cfq-mcp takes "
        "`--allow-apply`.\n"
    )
    assert _cli(tmp_path, clean) == []
    messages = _cli(tmp_path, "Run `cfq bogus` first.\n")
    assert _flagged(messages, "no subcommand 'bogus'"), messages
    messages = _cli(tmp_path, "Run `cfq plan --yes` first.\n")
    assert _flagged(messages, "--yes is not an option of 'cfq plan'"), messages
    for misspelled in ("--assemby", "--plan-sha-256", "--emit-input", "--regoin"):
        messages = _cli(tmp_path, f"Pass `{misspelled}` to it.\n")
        assert _flagged(messages, "is not an option of any cfq command; did you mean"), (misspelled, messages)


def test_the_cli_model_has_the_commands_and_options_the_sources_declare():
    cli = checks.load_cli(REPO_ROOT)
    assert {"plan", "apply", "synth", "import", "validate", "help"} <= set(cli.subcommands)
    assert {"--assembly", "--region", "--profile", "--out", "--emit-inputs"} <= set(cli.subcommands["plan"].options)
    assert cli.subcommands["plan"].options["--assembly"].required
    assert cli.subcommands["synth"].min_args == 1 and cli.subcommands["synth"].max_args == 1
    assert cli.subcommands["apply"].options["--plan-sha256"].takes_value
    assert not cli.subcommands["apply"].options["--yes"].takes_value
    assert {"-V", "--version", "-h", "--help"} <= set(cli.options)


# A CLI source tree, written to disk, for the tests of the reader: cli.ts registers one command from commands/<file>.ts.
_CLI_TS = """\
import { Command } from 'commander';
import { registerGoCommand } from './commands/go';

export function buildProgram(): Command {
  const program = new Command();
  program.name('cfq').version('1.0.0');
  registerGoCommand(program);
  return program;
}
"""


#: The one command cli.ts registers, in the shortest chain the reader follows.
_GO_TS = """\
export function registerGoCommand(program: Command): void {
  program.command('go').argument('<place>', 'where').action(() => {});
}
"""


def _cli_sources(tmp_path: Path, command_ts: str) -> Path:
    code = tmp_path / "code"
    src = code / "packages" / "cli" / "src"
    (src / "commands").mkdir(parents=True)
    (src / "cli.ts").write_text(_CLI_TS, encoding="utf-8")
    (src / "commands" / "go.ts").write_text(command_ts, encoding="utf-8")
    return code


def test_the_reader_of_the_cli_sources_reads_the_chain_methods_it_knows(tmp_path):
    code = _cli_sources(
        tmp_path,
        """\
export function registerGoCommand(program: Command): void {
  program
    // a comment that mentions .command('not-a-command')
    .command('go')
    .summary('Go somewhere')
    .description(`Go to ${PLACES.join(', ')} or "elsewhere"`)
    .argument('<place>', 'where')
    .argument('[more...]', 'more places')
    .requiredOption('-t, --target <dir>', 'target (default: "x")')
    .option('--no-color')
    .option('-q, --quiet')
    .option('--level [n]', 'optional value', parseLevel, 3)
    .action(async (place: string, opts: Opts) => {
      if (!/^[a-z]{3}$/.test(place)) throw new Error("bad ') place");
    });
}
""",
    )
    cli = checks.read_cli(code / "packages" / "cli" / "src")
    go = cli.subcommands["go"]
    assert (go.min_args, go.max_args) == (1, None)
    assert go.options["--target"].required and go.options["-t"] is go.options["--target"]
    assert not go.options["--no-color"].takes_value and not go.options["--quiet"].takes_value
    assert go.options["--level"].value_optional
    assert checks.cfq_args_problems(["go", "here", "--target", "x", "--level"], cli) == []
    assert _flagged(checks.cfq_args_problems(["go", "here"], cli), "required option -t, --target <dir>")


def test_the_command_call_pattern_follows_a_call_split_from_its_receiver_by_comments():
    """A // comment between the receiver and .command( runs to its line end. The call is still found, as one match from
    the receiver to the ( of command(."""
    text = "program\n  // the plan command\n  // more\n  .command('plan')"
    after_paren = text.index("command(") + len("command(")
    match = checks._COMMAND_CALL.search(text)
    assert match is not None
    assert (match.start(), match.end()) == (0, after_paren), match


def test_the_command_call_pattern_finds_no_call_in_a_long_run_of_slashes_within_two_seconds():
    """An identifier and 44 slashes, with no call after them. Each // comment runs to its line end, so the slashes have
    one reading and the search ends at once, where a comment that could end anywhere on its line let the slashes split
    into comments in exponentially many ways. The fastest of five runs is compared with the bound, so one slow moment on
    a busy runner cannot fail the test."""
    text = "x" + "//" * 22
    fastest = float("inf")
    match = None
    for _ in range(5):
        started = time.perf_counter()
        match = checks._COMMAND_CALL.search(text)
        fastest = min(fastest, time.perf_counter() - started)
    assert match is None, match
    assert fastest < 2, fastest


@pytest.mark.parametrize(
    "command_ts, needle",
    [
        ("export function registerGoCommand(p) { p.command('go').frobnicate(1).action(() => {}); }", ".frobnicate("),
        ("export function registerGoCommand(p) { p.command(NAME).action(() => {}); }", "must be given its name"),
        ("export function registerGoCommand(p) { p.command('go').option(FLAGS).action(() => {}); }", "string literal"),
        (
            "export function registerGoCommand(p) { p.command('go').action(() => {}).command('sub').action(() => {}); }",
            "2 .command() calls and the reader followed 1",
        ),
        ("export function registerOtherCommand(p) { p.command('go').action(() => {}); }", "no `export function registerGo"),
        ("export function registerGoCommand(p) { return; }", "declares no command"),
    ],
)
def test_the_reader_stops_with_an_error_on_a_chain_it_does_not_understand(tmp_path, command_ts, needle):
    """A CLI that is restructured must fail the check loudly, not shrink what it covers."""
    code = _cli_sources(tmp_path, command_ts)
    with pytest.raises(checks.CliSourceError) as raised:
        checks.read_cli(code / "packages" / "cli" / "src")
    assert needle in str(raised.value), str(raised.value)
    findings = checks.check_cli([_write(tmp_path, f"{FENCE}sh\ncfq go\n{FENCE}\n")], tmp_path, code=code)
    assert len(findings) == 1 and findings[0].check == "cli" and needle in findings[0].message, [str(f) for f in findings]


def test_a_missing_cli_source_is_a_finding_not_a_silent_pass(tmp_path):
    findings = checks.check_cli([_write(tmp_path, f"{FENCE}sh\ncfq go\n{FENCE}\n")], tmp_path, code=tmp_path / "nowhere")
    assert len(findings) == 1 and "does not exist" in findings[0].message, [str(f) for f in findings]


# ---------------------------------------------------------------------------
# check_xml_blocks
# ---------------------------------------------------------------------------


def test_xml_blocks_must_parse_and_a_fragment_of_siblings_is_accepted(tmp_path):
    good = f"""{FENCE}xml
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="cfq" value="/path/to/nupkg" />
  </packageSources>
</configuration>
{FENCE}

{FENCE}xml
<PackageReference Include="Cfq.Core" Version="1.0.0" />
<PackageReference Include="Cfq.Cdk" Version="1.0.0" />
{FENCE}
"""
    assert checks.check_xml_blocks([_write(tmp_path, good)], tmp_path) == []
    broken = f"{FENCE}xml\n<repositories>\n  <repository>\n    <id>x</id>\n</repositories>\n{FENCE}\n"
    bad = f"{FENCE}text\nunchecked <\n{FENCE}\n\n{broken}"
    findings = checks.check_xml_blocks([_write(tmp_path, bad)], tmp_path)
    assert len(findings) == 1 and findings[0].check == "xml" and "does not parse" in findings[0].message, [
        str(f) for f in findings
    ]
    # The block opens on line 5 and its mismatched closing tag is the fourth line of its body (page line 9): the finding
    # points into the block, not at its fence.
    assert findings[0].line == 9, findings[0].line
    marked = f'{FENCE}text\nunchecked <\n{FENCE}\n\n<!-- doctest: illustrative reason="a fragment with placeholders" -->\n{broken}'
    assert checks.check_xml_blocks([_write(tmp_path, marked)], tmp_path) == []


_BROKEN_XML = f"{FENCE}xml\n<repositories>\n  <repository>\n    <id>x</id>\n</repositories>\n{FENCE}\n"
_GOOD_XML = f'{FENCE}xml\n<PackageReference Include="Cfq.Core" Version="1.0.0" />\n{FENCE}\n'


def test_a_saved_xml_block_is_parsed_and_only_illustrative_leaves_one_out(tmp_path):
    """A pom.xml the page saves is the file a reader pastes, so save-as does not excuse it from the parse."""
    saved = f"<!-- doctest: save-as=pom.xml -->\n{_BROKEN_XML}"
    findings = checks.check_xml_blocks([_write(tmp_path, saved)], tmp_path)
    assert len(findings) == 1 and findings[0].check == "xml" and "does not parse" in findings[0].message, [
        str(f) for f in findings
    ]
    # The marker is line 1, the fence line 2 and the first line of the block line 3; the mismatched closing tag is its fourth.
    assert findings[0].line == 6, findings[0].line
    assert checks.check_xml_blocks([_write(tmp_path, f"<!-- doctest: save-as=pom.xml -->\n{_GOOD_XML}")], tmp_path) == []
    # Illustrative is the one marker that leaves a block out. Any other marker on an XML block is a finding of its own
    # (marker_problems) and the block is parsed all the same.
    illustrative = f'<!-- doctest: illustrative reason="a fragment with placeholders" -->\n{_BROKEN_XML}'
    assert checks.check_xml_blocks([_write(tmp_path, illustrative)], tmp_path) == []
    run = f"<!-- doctest: run -->\n{_BROKEN_XML}"
    assert len(checks.check_xml_blocks([_write(tmp_path, run)], tmp_path)) == 1
    assert _flagged(_markers(tmp_path, run), "is not run")


def test_xml_in_a_blockquote_must_parse(tmp_path):
    """The static checks read every page, and a fence in a blockquote is on a page. It takes no marker, so nothing can
    leave it out."""
    broken = "".join(f"> {line}\n" for line in _BROKEN_XML.splitlines())
    findings = checks.check_xml_blocks([_write(tmp_path, broken)], tmp_path)
    assert len(findings) == 1 and findings[0].check == "xml" and "does not parse" in findings[0].message, [
        str(f) for f in findings
    ]
    # The quote opens on line 1, so the block's first line is line 2 and its fourth, the mismatched closing tag, line 5.
    assert findings[0].line == 5, findings[0].line
    good = "".join(f"> {line}\n" for line in _GOOD_XML.splitlines())
    assert checks.check_xml_blocks([_write(tmp_path, good)], tmp_path) == []
    # A marker above a quote binds to no fence, so it cannot leave the block out: it is reported, and the block is parsed.
    marked = f'<!-- doctest: illustrative reason="a fragment with placeholders" -->\n{broken}'
    assert len(checks.check_xml_blocks([_write(tmp_path, marked)], tmp_path)) == 1
    assert _flagged(_markers(tmp_path, marked), "not followed by a fenced code block")


# ---------------------------------------------------------------------------
# What docs/doctests.md and the changelog say about the checks
# ---------------------------------------------------------------------------


def _words(path: Path) -> str:
    """A file's text with every run of whitespace as one space, so a sentence the author wrapped reads as one line."""
    return " ".join(path.read_text(encoding="utf-8").split())


def test_the_docs_say_how_the_command_check_differs_from_the_cli():
    """An extra argument is reported (test_every_kind_of_wrong_cfq_command_is_reported_with_its_line) though commander 12 lets
    it through, and the value of an option is not read (test_the_value_of_an_option_is_any_word_to_the_reader) though the CLI
    checks some. The page cannot say the check refuses what the CLI refuses; it says both differences."""
    doc = _words(DOCTESTS_MD)
    intro = doc[: doc.index("The pages checked are")]
    for needle in ("stricter than the CLI on extra arguments", "more lenient on the values of options"):
        assert needle in intro, (needle, intro)
    section = doc[doc.index("## Commands and options") : doc.index("## TypeScript examples")]
    for needle in (
        "It is stricter on an extra argument",
        "after `--` and for `cfq help` as well",
        "It is more lenient on a value",
    ):
        assert needle in section, (needle, section)
    assert "The command check reads the shape of a line, not the values of its options" in doc[doc.index("## Limits") :]


def test_the_commander_version_the_docs_name_is_the_major_the_cli_depends_on():
    """The page says the CLI passes an extra argument by, which is a fact about the commander major it is built with. When
    the dependency moves to another major this fails, and the claim has to be measured again (test_docs_cli_agreement.py)."""
    manifest = json.loads((REPO_ROOT / "packages" / "cli" / "package.json").read_text(encoding="utf-8"))
    major = re.search(r"\d+", manifest["dependencies"]["commander"]).group(0)
    assert f"commander {major}, the version the CLI is built with" in _words(DOCTESTS_MD)


def test_the_docs_say_the_cfq_lines_of_an_output_sample_and_of_code_are_not_checked_as_commands():
    """test_cfq_lines_of_other_blocks_are_read_and_messages_and_samples_are_not and
    test_cfq_lines_of_typescript_and_xml_blocks_are_not_commands show the code leaves them out; the two places that
    describe the command check have to say so."""
    doc = _words(DOCTESTS_MD)
    row = doc[doc.index("| `text` |") : doc.index("| Any other language")]
    assert "its `cfq` lines are not checked" in row, row
    section = doc[doc.index("## Commands and options") : doc.index("## TypeScript examples")]
    exemption = "except a TypeScript or XML block, which holds code, and an output sample, whose lines show what a command printed"
    assert exemption in section, section


def test_the_docs_say_what_a_fence_in_a_blockquote_gets():
    doc = _words(DOCTESTS_MD)
    assert "| None | An error, in a blockquote too." in doc
    limits = doc[doc.index("## Limits") :]
    assert "A fence inside a blockquote takes no marker" in limits
    assert "the runner does not run it and the TypeScript arm does not compile it" in limits
    assert "It ends at its closing line or where its quote ends" in limits


def test_the_changelog_entry_states_what_the_checks_leave_out():
    """The entry for docs-site/ says what the checks do and what they skip, the way docs/doctests.md does."""
    changelog = _words(CHANGELOG_MD)
    start = changelog.index("- docs-site/ tests the documentation's examples")
    entry = changelog[start : changelog.index("### @cfq/core", start)]
    for needle in (
        "a fence in a blockquote takes the language and closing checks and no marker",
        "an output sample",
        "except the root README.md",
        "not marked illustrative",
        "A fence in a blockquote is never run or compiled",
    ):
        assert needle in entry, (needle, entry)


# ---------------------------------------------------------------------------
# verify_docs.py
# ---------------------------------------------------------------------------


def _verify_docs():
    spec = importlib.util.spec_from_file_location("_cfq_verify_docs", docs_runner.DOCS_SITE / "verify_docs.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules["_cfq_verify_docs"] = module
    spec.loader.exec_module(module)
    return module


def test_verify_docs_runs_every_check_it_finds_and_fails_on_a_finding(tmp_path, capsys):
    verify = _verify_docs()
    module = verify.load_checks_module()
    assert {"check_markers", "check_cli", "check_xml_blocks"} <= set(verify.discover(module))
    _write(tmp_path, f"# Page\n\n{FENCE}\nno language\n{FENCE}\n", "docs/page.md")
    assert verify.main(["--docs-root", str(tmp_path)]) == 1
    assert "fenced block has no language" in capsys.readouterr().out
    _write(tmp_path, "# Page\n\nclean\n", "docs/page.md")
    assert verify.main(["--docs-root", str(tmp_path)]) == 0
    assert verify.main(["--docs-root", str(tmp_path), "--check", "check_nonesuch"]) == 2
    assert verify.main(["--docs-root", str(tmp_path / "empty")]) == 2


def test_verify_docs_fails_on_a_blockquote_fence_with_no_language_and_on_quoted_xml_that_does_not_parse(tmp_path, capsys):
    verify = _verify_docs()
    _write(tmp_path, f"# Page\n\n> {FENCE}\n> no language\n> {FENCE}\n", "docs/page.md")
    assert verify.main(["--docs-root", str(tmp_path)]) == 1
    assert "docs/page.md:3: [markers] fenced block has no language" in capsys.readouterr().out
    _write(tmp_path, "# Page\n\n" + "".join(f"> {line}\n" for line in _BROKEN_XML.splitlines()), "docs/page.md")
    assert verify.main(["--docs-root", str(tmp_path)]) == 1
    assert "docs/page.md:7: [xml] the XML block does not parse" in capsys.readouterr().out


def test_the_docs_of_this_checkout_pass_every_static_check(capsys):
    """The docs this commit ships hold no marker, command or XML finding."""
    verify = _verify_docs()
    code = verify.main([])
    assert code == 0, capsys.readouterr().out
