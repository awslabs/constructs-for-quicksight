# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Static checks for the fenced blocks and the `cfq` command lines in this repository's documentation.

Loaded by path from docs-site/verify_docs.py, which runs every public ``check_*`` function below, and from the docs-example
runner and its tests in docs-site/tests/, which use the same block parser to decide what to execute. docs-site/ is not a
package, so nothing here is imported by name.

The contract these checks implement is docs/doctests.md. In short: a fenced block may carry a marker on the line above it
(or after the single blank line Prettier puts between a comment and a fence),

    <!-- doctest: <mode> [key=value | key="quoted value"]... -->

and every block is checked according to its language and marker. Every `cfq` command line in the docs, in a block or an
inline code span, is parsed against the command tree that packages/cli/src declares; every XML block must parse, unless
it is marked illustrative; every fence, one in a blockquote included, must name a language; every output sample must be a
block the runner compares with the output it follows.

The framework follows the one the automated-security-helper repository runs on its documentation (scripts/docs_checks.py
there): its block parser, marker grammar, output-sample comparison and shell splitter are ported here, and its command
check is pointed at cfq's CLI. What it checks that this module does not, and why:

- Environment variable, config-file, MCP, CI-pipeline, scanner and Python-block censuses. They describe ASH's product
  surface; cfq has no counterpart.
- Links, anchors and navigation. test/docs-links.test.ts checks every relative link and every #anchor of every tracked page,
  and the docs index; the site's strict build (mkdocs build --strict) checks the navigation and the links it renders.
- TypeScript blocks. They are compiled by docs-site/ts_examples.py against the built packages, not read here.

Why one module: the checks share a block parser, a shell word splitter and a model of the CLI, and the runner needs the
parser too. Keeping them together keeps one answer to "what is a block" for the checks and the runner.

Every check is generic over the corpus it is handed. Paths appear only in the constants block below.
"""

from __future__ import annotations

import difflib
import json
import posixpath
import re
import shlex
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

# ---------------------------------------------------------------------------
# Layout constants. Everything that names a page, a directory or a source file lives here.
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parent.parent

#: The directory whose sources declare the `cfq` command tree (packages/cli/src/cli.ts and commands/*.ts).
CLI_SOURCE_DIR = "packages/cli/src"

#: Fixture projects the docs-example runner can start a page in. ``fixture=<name>`` on a marker names a directory here.
DOC_FIXTURES_DIR = "docs-site/tests/fixtures"
DEFAULT_FIXTURE = "project"

#: The one program the docs run. A command line that starts with one of these is checked against the CLI.
CFQ_PROGRAMS = frozenset({"cfq"})

#: The file name of the CLI's entry script (packages/cli/package.json "bin"). ``node <path>/cfq.js`` is an invocation.
CFQ_ENTRY = "cfq.js"

# ---------------------------------------------------------------------------
# Block languages and markers
# ---------------------------------------------------------------------------

SHELL_LANGS = frozenset(
    {
        "bash",
        "sh",
        "shell",
        "console",
        "shell-session",
        "bash-session",
        "zsh",
        "powershell",
        "pwsh",
        "ps1",
        "cmd",
        "bat",
        "fish",
    }
)
#: There is no Windows runner in the docs job, so these can only be illustrative.
WINDOWS_SHELLS = frozenset({"powershell", "pwsh", "ps1", "cmd", "bat"})
#: The runner executes these with bash. zsh and fish blocks would need their own interpreter in CI, so they are
#: illustrative-only like the Windows shells.
RUNNER_SHELLS = frozenset({"bash", "sh", "shell", "console", "shell-session", "bash-session"})
#: Blocks that show commands after a ``$`` prompt with their output below them.
CONSOLE_LANGS = frozenset({"console", "shell-session", "bash-session"})
#: Blocks of TypeScript. docs-site/ts_examples.py compiles every one that is not marked illustrative.
TS_LANGS = frozenset({"typescript", "ts"})
XML_LANGS = frozenset({"xml"})

RUN_KEYS = frozenset({"expect-exit", "fixture", "env", "timeout", "fresh", "save-as"})
#: ``<!-- doctest: output -->`` marks a block (text and the like) as the output of the block directly above it, which the
#: runner must run (output_samples). The runner compares the two, and the CLI check does not read the sample's ``cfq``
#: lines as commands. Anywhere else the marker is reported (output_marker_problems).
OUTPUT_MODE = "output"
#: ``save-as=<path>``: the runner writes the block's content to that path in the page's project before later blocks run.
#: Valid on any block. With no mode the block is only saved; with ``run`` it is saved and run.
SAVE_AS = "save-as"
#: Bare words: a marker writes one alone (``fresh``) and gives it no value. ``fresh=no`` is refused by _parse_marker, since
#: whether it meant yes or no would depend on which reader saw it.
BARE_KEYS = frozenset({"fresh"})
#: A page's blocks share one session, and a block that runs ``cfq synth`` compiles TypeScript through ts-node, which takes
#: well over the seconds a shell one-liner does on a cold cache. Not measured on a runner yet; raise it from the first
#: slow run rather than guessing a tighter bound.
DEFAULT_TIMEOUT_S = 300
#: The seconds a block's ``timeout=`` may name, from the least to the most (docs/doctests.md, the keys of run).
MIN_TIMEOUT_S = 1
MAX_TIMEOUT_S = 900

#: Reasons that say nothing. Compared after lowercasing and stripping punctuation.
PLACEHOLDER_REASONS = frozenset(
    {
        "",
        "todo",
        "tbd",
        "na",
        "n/a",
        "none",
        "fixme",
        "xxx",
        "placeholder",
        "reason",
        "wip",
        "later",
        "skip",
        "example",
        "examples",
        "anexample",
        "illustrative",
        "notrunnable",
        "doesnotrun",
        "notrun",
        "output",
    }
)
#: Words that say only that a block is an example that does not run. A reason made of nothing else names no cause, however
#: it is worded: "illustrative example only".
_VAGUE_REASON_WORDS = frozenset(
    {
        "a",
        "an",
        "the",
        "this",
        "that",
        "it",
        "is",
        "isn",
        "just",
        "only",
        "for",
        "of",
        "not",
        "no",
        "t",
        "does",
        "doesn",
        "do",
        "can",
        "cannot",
        "be",
        "run",
        "runs",
        "runnable",
        "executed",
        "example",
        "examples",
        "illustrative",
        "illustration",
        "demo",
        "demonstration",
        "purposes",
        "sample",
        "snippet",
        "code",
        "block",
        "config",
        "configuration",
        "file",
        "output",
        "shown",
        "here",
    }
)

_MARKER_LINE = re.compile(r"^\s*<!--\s*doctest\b")
_MARKER_FULL = re.compile(r"^\s*<!--\s*doctest:(?P<body>.*?)-->\s*$")
_FENCE_OPEN = re.compile(r"^(?P<indent>[ \t]*)(?P<fence>`{3,}|~{3,})(?P<info>.*)$")
_ENV_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


@dataclass(frozen=True)
class Finding:
    """One problem, at one place. ``str()`` is the line a contributor reads."""

    check: str
    path: str
    line: int
    message: str

    def __str__(self) -> str:
        return f"{self.path}:{self.line}: [{self.check}] {self.message}"


@dataclass
class Marker:
    mode: str
    keys: dict[str, Any]
    line: int


@dataclass
class Block:
    """A fenced code block, with the marker that governs it if there is one."""

    path: Path
    lang: str
    info: str
    fence_line: int
    body: str
    body_line: int
    indent: str
    closed: bool
    marker: Marker | None = None

    @property
    def family(self) -> str:
        if self.lang in SHELL_LANGS:
            return "shell"
        if self.lang in TS_LANGS:
            return "typescript"
        if self.lang in XML_LANGS:
            return "xml"
        return "other"

    @property
    def mode(self) -> str:
        """The effective mode: the marker's, or the unmarked default for the family.

        A marker with save-as and no mode makes a block "save": written to the page's project and not run. An unmarked
        shell block runs, an unmarked TypeScript block is compiled and an unmarked XML block is parsed.
        """
        if self.marker is not None and self.marker.mode:
            return self.marker.mode
        if self.marker is not None:
            return "save"
        return {"shell": "run", "typescript": "compile", "xml": "parse"}.get(self.family, "")

    @property
    def save_as(self) -> str | None:
        if self.marker is None:
            return None
        value = self.marker.keys.get(SAVE_AS)
        return value if isinstance(value, str) else None

    def body_lines(self) -> list[tuple[int, str]]:
        return [(self.body_line + i, text) for i, text in enumerate(self.body.split("\n"))]


@dataclass
class Page:
    path: Path
    rel: str
    text: str
    blocks: list[Block] = field(default_factory=list)
    #: (line number, text) for every line outside a fence, marker lines excluded.
    prose: list[tuple[int, str]] = field(default_factory=list)
    #: Problems found while splitting the page: markers with no block, unclosed fences.
    structure: list[Finding] = field(default_factory=list)


def rel_path(path: Path, root: Path) -> str:
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return path.as_posix()


def corpus(root: Path = REPO_ROOT) -> list[Path]:
    """Every page the checks read: the Markdown files under docs/ and the root README."""
    files = sorted((root / "docs").rglob("*.md")) if (root / "docs").is_dir() else []
    readme = root / "README.md"
    if readme.is_file():
        files.append(readme)
    return files


def _parse_marker(body: str, line: int) -> tuple[Marker | None, str | None]:
    """Split ``<mode> key=value key="v w" bare`` into a Marker, or say why it cannot."""
    try:
        words = shlex.split(body)
    except ValueError as exc:
        return None, f"marker cannot be split into words ({exc}); check its quotes"
    if not words:
        return None, "marker names no mode; write <!-- doctest: <mode> ... -->"
    # A marker may start with a key instead of a mode: <!-- doctest: save-as=app.ts -->.
    mode, rest = ("", words) if "=" in words[0] else (words[0], words[1:])
    keys: dict[str, Any] = {}
    for word in rest:
        key, sep, value = word.partition("=")
        if not sep:
            if key in BARE_KEYS:
                keys[key] = True
                continue
            return None, f"marker word '{word}' is neither key=value nor a known bare word"
        if key in BARE_KEYS:
            # A bare word takes no value. Read by truthiness, fresh=no would start a session and fresh= would not, whatever
            # its author meant, so the marker is refused and a page cannot pass with either.
            return None, f"marker word '{word}' gives a value to '{key}', which is a bare word; write {key} alone"
        if key in keys:
            return None, f"marker sets '{key}' twice"
        keys[key] = value
    return Marker(mode=mode, keys=keys, line=line), None


def parse_page(path: Path, root: Path, text: str | None = None) -> Page:
    """Split a markdown file into fenced blocks and prose, attaching markers to blocks.

    A marker binds to the fence on the next line, or on the line after one blank line: Prettier, which formats every
    Markdown file in this repository, puts exactly one blank line between an HTML comment and a fence that follows it,
    so a marker that sat directly above its fence would be moved away from it by the formatter. Two blank lines, or any
    other line between the marker and the fence, are an error rather than tolerated, so a marker can never drift onto the
    wrong block when the text around it is edited.
    """
    if text is None:
        text = path.read_text(encoding="utf-8")
    text = text.replace("\r\n", "\n")
    rel = rel_path(path, root)
    page = Page(path=path, rel=rel, text=text)
    lines = text.split("\n")
    pending: Marker | None = None
    pending_line = 0
    #: How many blank lines have followed the pending marker so far.
    pending_blanks = 0
    index = 0

    def flush_pending(reason: str) -> None:
        nonlocal pending, pending_blanks
        if pending is not None:
            page.structure.append(Finding("markers", rel, pending_line, reason))
        pending = None
        pending_blanks = 0

    while index < len(lines):
        line = lines[index]
        lineno = index + 1
        opened = _FENCE_OPEN.match(line)
        if opened and not (opened.group("fence")[0] == "`" and "`" in opened.group("info")):
            fence = opened.group("fence")
            info = opened.group("info").strip()
            indent = opened.group("indent")
            body: list[str] = []
            closed = False
            scan = index + 1
            while scan < len(lines):
                candidate = lines[scan]
                stripped = candidate.strip()
                if stripped.startswith(fence[0] * len(fence)) and set(stripped) == {fence[0]}:
                    closed = True
                    break
                body.append(candidate[len(indent) :] if candidate.startswith(indent) else candidate.lstrip())
                scan += 1
            block = Block(
                path=path,
                lang=_fence_language(info),
                info=info,
                fence_line=lineno,
                body="\n".join(body),
                body_line=lineno + 1,
                indent=indent,
                closed=closed,
                marker=pending,
            )
            pending = None
            pending_blanks = 0
            page.blocks.append(block)
            if not closed:
                page.structure.append(
                    Finding(
                        "markers",
                        rel,
                        lineno,
                        "this fence is never closed, so the rest of the page is one code block",
                    )
                )
            index = scan + 1
            continue

        if _MARKER_LINE.match(line):
            flush_pending("marker is not followed by a fenced code block")
            full = _MARKER_FULL.match(line)
            if not full:
                page.structure.append(
                    Finding(
                        "markers",
                        rel,
                        lineno,
                        "malformed marker; it must be one line: <!-- doctest: <mode> key=value -->",
                    )
                )
            else:
                marker, error = _parse_marker(full.group("body"), lineno)
                if error:
                    page.structure.append(Finding("markers", rel, lineno, error))
                else:
                    pending, pending_line = marker, lineno
            index += 1
            continue

        if pending is not None:
            if not line.strip() and pending_blanks == 0:
                pending_blanks = 1
                page.prose.append((lineno, line))
                index += 1
                continue
            if not line.strip():
                flush_pending(
                    "more than one blank line separates this marker from the block below it; the marker goes on "
                    "the line above the opening fence, or after one blank line (the one Prettier inserts)"
                )
            else:
                flush_pending("marker is not followed by a fenced code block")
        page.prose.append((lineno, line))
        index += 1

    flush_pending("marker is the last line of the page, with no block after it")
    return page


def _fence_language(info: str) -> str:
    """The language word of a fence info string: ``yaml title="x"`` and ``{.yaml}`` give yaml."""
    word = info.split()[0] if info.split() else ""
    word = word.strip("{}").lstrip(".")
    return word.lower()


def load_pages(files: Iterable[Path], root: Path) -> list[Page]:
    """Parse every file afresh. Cheap, and a cache keyed on modification time would serve a stale parse on a filesystem
    whose clock is coarser than two writes in a test."""
    return [parse_page(path, root) for path in files]


#: The marks of a blockquote, after any indentation: one in a list item stands four spaces in, as its fence does.
_QUOTE_PREFIX = re.compile(r"^[ \t]*(?:>[ ]?)+")
_INDENTED_CODE = re.compile(r"^(?: {4}|\t)")


def prose_code_blocks(page: Page) -> list[Block]:
    """Code in a page's prose that parse_page does not split out, as Blocks.

    A fence inside a blockquote (``> ```bash``), and an indented code block (four spaces or a tab, after a blank line).
    The marks of the quote may stand after any indentation, as a fence's do: a quote in a list item stands four spaces in.
    The runner never runs them, and neither takes a marker, so none can be marked illustrative. Three checks read them: the
    CLI check reads the ``cfq`` lines of both as it reads any block; check_markers reports a blockquote fence that names no
    language, or never closes; check_xml_blocks parses a blockquote fence of XML. An indented block is labeled ``text``, so
    it passes the language check and is no XML block.

    A fence in a blockquote ends at its closing line or where its quote ends, at the first line that is not a quote line,
    a blank one included; it is ``closed`` only by the closing line. The body of one that ends the other way is what the
    quote held, so the text after the quote is not read as code.
    """
    blocks: list[Block] = []
    prose = page.prose
    position = 0
    while position < len(prose):
        number, line = prose[position]
        quote = _QUOTE_PREFIX.match(line)
        opened = _FENCE_OPEN.match(line[quote.end() :]) if quote else None
        if opened:
            fence, body = opened.group("fence"), []
            scan, closed = position + 1, False
            while scan < len(prose) and prose[scan][0] == prose[scan - 1][0] + 1 and _QUOTE_PREFIX.match(prose[scan][1]):
                inner = _QUOTE_PREFIX.sub("", prose[scan][1], count=1)
                if inner.strip().startswith(fence) and set(inner.strip()) == {fence[0]}:
                    closed = True
                    break
                body.append(inner)
                scan += 1
            info = opened.group("info").strip()
            blocks.append(Block(page.path, _fence_language(info), info, number, "\n".join(body), number + 1, "", closed))
            position = scan + 1 if closed else scan
            continue
        previous = prose[position - 1] if position else (0, "")
        if _INDENTED_CODE.match(line) and line.strip() and not previous[1].strip():
            body, scan = [], position
            while (
                scan < len(prose)
                and prose[scan][0] == number + len(body)
                and (_INDENTED_CODE.match(prose[scan][1]) or not prose[scan][1].strip())
            ):
                body.append(re.sub(r"^(?: {4}|\t)", "", prose[scan][1]))
                scan += 1
            blocks.append(Block(page.path, "text", "text", number, "\n".join(body), number, "", True))
            position = scan
            continue
        position += 1
    return blocks


# ---------------------------------------------------------------------------
# Check: markers and block languages
# ---------------------------------------------------------------------------


def _reason_problem(value: Any) -> str | None:
    if not isinstance(value, str):
        return 'reason must be a quoted sentence, for example reason="needs the network"'
    folded = re.sub(r"[^a-z/]+", "", value.lower())
    if folded in PLACEHOLDER_REASONS or not re.search(r"[A-Za-z]{3}", value):
        return f"reason {value!r} is a placeholder and names no cause; say why the block cannot run"
    if all(word in _VAGUE_REASON_WORDS for word in re.findall(r"[a-z0-9]+", value.lower())):
        return (
            f"reason {value!r} names no cause; say what stops the block running, or what kind of file it is, "
            "for example needs Maven or imports a file the page does not save"
        )
    return None


def _run_key_problems(marker: Marker, root: Path) -> list[str]:
    problems = []
    for key, value in marker.keys.items():
        if key not in RUN_KEYS:
            problems.append(f"'{key}' is not a key of run; allowed: {', '.join(sorted(RUN_KEYS))}")
            continue
        if key == "expect-exit" and not (
            value in ("nonzero", "any") or (isinstance(value, str) and value.isdigit() and int(value) < 256)
        ):
            problems.append(f"expect-exit={value} must be 0-255, nonzero or any")
        if key == "timeout":
            try:
                seconds = float(value)
            except (TypeError, ValueError):
                seconds = -1
            if not MIN_TIMEOUT_S <= seconds <= MAX_TIMEOUT_S:
                problems.append(
                    f"timeout={value} must be a number of seconds from {MIN_TIMEOUT_S} to {MAX_TIMEOUT_S}"
                )
        if key == "fixture" and (not isinstance(value, str) or not (root / DOC_FIXTURES_DIR / value).is_dir()):
            known = sorted(p.name for p in (root / DOC_FIXTURES_DIR).glob("*") if p.is_dir())
            problems.append(f"fixture={value} names no directory in {DOC_FIXTURES_DIR}; known: {known}")
        if key == "env":
            for pair in str(value).split(","):
                name, sep, _ = pair.strip().partition("=")
                if not sep or not _ENV_NAME.match(name):
                    problems.append(f"env entry {pair!r} must be NAME=value")
    return problems


def save_as_problem(value: Any) -> str | None:
    """Why a save-as path cannot be written inside the page's project, or None."""
    if not isinstance(value, str) or not value.strip():
        return "save-as needs a relative path, for example save-as=app.ts"
    pure = value.replace("\\", "/")
    if pure.startswith(("/", "~")) or re.match(r"^[A-Za-z]:", pure):
        return f"save-as={value} is not a relative path inside the page's project"
    parts = [part for part in pure.split("/") if part not in ("", ".")]
    if not parts or ".." in parts:
        return f"save-as={value} leaves the page's project; paths may not contain .."
    return None


def _illustrative_problems(keys: dict[str, Any]) -> list[str]:
    problems = []
    extra = set(keys) - {"reason", SAVE_AS}
    if extra:
        problems.append(f"illustrative takes only reason=, not {sorted(extra)}")
    if "reason" not in keys:
        problems.append('illustrative needs reason="..." saying why the block cannot run')
    else:
        reason = _reason_problem(keys["reason"])
        if reason:
            problems.append(reason)
    return problems


def language_problem(block: Block) -> str | None:
    """Why a fence cannot be read by the checks: it names no language, so a command in it would escape every one."""
    if block.info:
        return None
    return (
        "fenced block has no language. Name one (text for output samples), so a command in it cannot escape "
        "every check"
    )


def marker_problems(block: Block, root: Path) -> list[str]:
    """Everything wrong with how a block is labeled and marked."""
    problems: list[str] = []
    marker, lang, family = block.marker, block.lang, block.family
    if marker is not None and SAVE_AS in marker.keys:
        problem = save_as_problem(marker.keys[SAVE_AS])
        if problem:
            problems.append(problem)
        if marker.mode == "illustrative":
            problems.append(
                "an illustrative block is not run, so the runner never saves it; drop illustrative to save the "
                "block, or drop save-as"
            )
    problem = language_problem(block)
    if problem:
        problems.append(problem)
    if marker is not None and not marker.mode:
        extra = set(marker.keys) - {SAVE_AS}
        if SAVE_AS not in marker.keys or extra:
            problems.append(
                f"a marker without a mode may only carry save-as=<path>; name a mode for {sorted(extra) or 'it'}"
            )
        return problems
    if marker is None:
        if lang in WINDOWS_SHELLS or lang in ("zsh", "fish"):
            problems.append(
                f"{lang} blocks cannot run in the docs job (it executes bash on Linux); "
                'mark it <!-- doctest: illustrative reason="..." -->'
            )
        return problems

    mode, keys = marker.mode, marker.keys
    if mode == OUTPUT_MODE:
        if family != "other":
            problems.append(
                f"output marks a sample of a program's output, which a {lang} block is not; drop the marker or "
                "label the block text"
            )
        elif set(keys) - {SAVE_AS}:
            problems.append(f"output takes no keys, not {sorted(set(keys) - {SAVE_AS})}")
    elif family == "shell":
        if mode == "run":
            problems += _run_key_problems(marker, root)
            if lang in WINDOWS_SHELLS or lang in ("zsh", "fish"):
                problems.append(f"{lang} blocks may only be illustrative; the docs runner executes bash")
        elif mode == "illustrative":
            problems += _illustrative_problems(keys)
        else:
            problems.append(f"unknown mode '{mode}' for a {lang} block; use run or illustrative")
    elif family in ("typescript", "xml"):
        if mode == "illustrative":
            problems += _illustrative_problems(keys)
        elif mode == "run":
            problems.append(
                f"a {lang} block is not run: docs-site/ts_examples.py compiles TypeScript and the XML check "
                'parses XML; mark one of them illustrative reason="..." to leave it out'
            )
        else:
            problems.append(f"unknown mode '{mode}' for a {lang} block; use illustrative")
    else:
        problems.append(
            "markers apply to shell blocks, to TypeScript and XML blocks (illustrative), and output to an output "
            f"sample; a {lang or 'unlabeled'} block is never executed or validated, so '{mode}' does nothing"
        )
    return problems


def runner_runs(block: Block) -> bool:
    """Whether the docs-example runner executes this block: an unmarked or ``run`` shell block in a language it runs
    with bash."""
    if block.mode != "run" or not block.closed:
        return False
    return block.family == "shell" and block.lang in RUNNER_SHELLS


def output_samples(page: Page) -> dict[int, Block]:
    """id() of each block marked output that directly follows a block the runner runs, mapped to that block.

    That is a sample of the run block's output, which the runner compares with what the block prints. A block marked
    output anywhere else is not a sample of anything: its cfq lines are read as commands like any other, and
    output_marker_problems reports the marker.
    """
    samples: dict[int, Block] = {}
    for previous, block in zip(page.blocks, page.blocks[1:]):
        if (
            block.marker is not None
            and block.marker.mode == OUTPUT_MODE
            and block.family == "other"
            and block.closed
            and runner_runs(previous)
        ):
            samples[id(block)] = previous
    return samples


def output_marker_problems(page: Page) -> list[Finding]:
    """A block marked output that is not a run block's output sample (output_samples).

    The marker says a program printed the block, so the runner would compare it with that output and the CLI check would
    skip its cfq lines. Directly after a block the runner runs, both hold. Anywhere else nothing printed it, so the marker
    would only take the block out of the CLI check. A marker on a shell, TypeScript or XML block is reported by
    marker_problems instead.
    """
    samples = output_samples(page)
    return [
        Finding(
            "markers",
            page.rel,
            block.marker.line,
            "marked output but follows no run block, so nothing is compared with it; put it directly after the shell "
            "block the runner runs whose output it shows, or drop the marker",
        )
        for block in page.blocks
        if block.marker is not None
        and block.marker.mode == OUTPUT_MODE
        and block.family == "other"
        and id(block) not in samples
    ]


def unchecked_exit_problems(page: Page) -> list[Finding]:
    """A run block with expect-exit=any passes whatever it exits with, so something else must check what it did: an
    output sample directly after it, which the runner compares with its output."""
    findings: list[Finding] = []
    samples = output_samples(page)
    for index, block in enumerate(page.blocks):
        marker = block.marker
        if marker is None or marker.mode != "run":
            continue
        if marker.keys.get("expect-exit") != "any":
            continue
        following = page.blocks[index + 1] if index + 1 < len(page.blocks) else None
        if (
            following is not None
            and samples.get(id(following)) is block
            and any(line not in _ELLIPSES for line in normalize_output(following.body))
        ):
            continue
        findings.append(
            Finding(
                "markers",
                page.rel,
                marker.line,
                "expect-exit=any checks nothing about the block: name the exit code it should end with, or put an "
                "<!-- doctest: output --> sample of its output directly after it",
            )
        )
    return findings


def check_markers(files: Iterable[Path], root: Path = REPO_ROOT) -> list[Finding]:
    """Markers are well formed, bind to a block, and suit the block they govern; every fence names a language, one in a
    blockquote too."""
    findings: list[Finding] = []
    for page in load_pages(files, root):
        findings += page.structure
        for block in page.blocks:
            line = block.marker.line if block.marker else block.fence_line
            for problem in marker_problems(block, root):
                findings.append(Finding("markers", page.rel, line, problem))
        # A fence inside a blockquote takes no marker (parse_page binds a marker to a fence of its own), so its language and
        # its closing are what govern it here; the runner never runs it, and the CLI and XML checks read it themselves.
        for block in prose_code_blocks(page):
            problem = language_problem(block)
            if problem:
                findings.append(Finding("markers", page.rel, block.fence_line, problem))
            if not block.closed:
                findings.append(
                    Finding(
                        "markers",
                        page.rel,
                        block.fence_line,
                        "this fence in a blockquote is never closed, so the rest of its quote is one code block",
                    )
                )
        findings += output_marker_problems(page)
        findings += unchecked_exit_problems(page)
    return findings


# ---------------------------------------------------------------------------
# Output samples: comparing a text block with the output of the block above it
# ---------------------------------------------------------------------------
#
# The runner captures each block's output (stdout and stderr together). An output sample is compared with it after both are
# normalized the same way:
#
# - ANSI escape sequences are removed;
# - box-drawing characters become spaces, so a table row reads as its cells;
# - durations (46ms, 1.23s, 3 seconds), clock times (0:00:03) and timestamps (2026-10-11T12:00:01Z) become <time>;
# - the session's paths are replaced: the project directory the page runs in reads as a relative path (its own path as ".",
#   anything under it without the prefix), and its HOME as "~";
# - each line's runs of whitespace become one space, and blank lines are dropped.
#
# Then every line of the sample, other than a line that is only "...", must be part of a line of the output, in order. "..."
# inside a line matches any text there.

_ANSI_ESCAPE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
_BOX_DRAWING = re.compile("[" + chr(0x2500) + "-" + chr(0x257F) + "]")
_TIMESTAMP = re.compile(r"\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?")
_CLOCK_TIME = re.compile(r"\b\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\b")
_DURATION = re.compile(r"(?<![\w.])\d+(?:\.\d+)?\s?(?:ms|s|sec|secs|seconds?|min|minutes?)\b")
_TIME = "<time>"
_ELLIPSES = ("...", chr(0x2026))
#: The docs write a path on the reader's machine as ``/path/to/...``. In an output sample, ``/path/to`` stands for the
#: directory the page runs in, so ``3 resource(s) in /path/to/cfq.out`` is compared as ``3 resource(s) in cfq.out``, the
#: way the session's own paths are read (normalize_output). The runner adds this pair to the session's paths.
SAMPLE_PATHS = (("/path/to", "."),)


def normalize_output(text: str, paths: Iterable[tuple[str, str]] = ()) -> list[str]:
    """``text`` as the lines an output comparison reads (see the comment above).

    ``paths`` pairs a directory with what it reads as: "." for the project directory, whose contents then read as relative
    paths, or a label such as "~".
    """
    text = _ANSI_ESCAPE.sub("", text)
    for path, label in sorted(paths, key=lambda pair: -len(pair[0])):
        if not path:
            continue
        text = text.replace(path + "/", "" if label == "." else label + "/")
        text = text.replace(path, label)
    lines = []
    for line in text.splitlines():
        line = _BOX_DRAWING.sub(" ", line)
        line = _TIMESTAMP.sub(_TIME, line)
        line = _CLOCK_TIME.sub(_TIME, line)
        line = _DURATION.sub(_TIME, line)
        line = " ".join(line.split())
        if line:
            lines.append(line)
    return lines


def _line_matches(pieces: list[str], line: str) -> bool:
    """Whether the pieces of a sample line (split at its ellipses) appear in an output line, in order. A piece starts and
    ends at a word boundary, so the sample "OK" is not in the output "BROKEN", except where an ellipsis stands beside it: a
    piece before one may end mid-word, and a piece after one may start mid-word."""
    position = 0
    last = len(pieces) - 1
    for index, piece in enumerate(pieces):
        if not piece:
            continue
        word_start = (piece[0].isalnum() or piece[0] == "_") and index == 0
        word_end = (piece[-1].isalnum() or piece[-1] == "_") and index == last
        pattern = (r"(?<!\w)" if word_start else "") + re.escape(piece) + (r"(?!\w)" if word_end else "")
        found = re.compile(pattern).search(line, position)
        if found is None:
            return False
        position = found.end()
    return True


def output_sample_problem(sample: str, output: str, paths: Iterable[tuple[str, str]] = ()) -> tuple[int, str] | None:
    """The first sample line the output lacks, as (its offset in the sample, the line as normalized), or None when every
    line is there in order."""
    paths = list(paths)
    have = normalize_output(output, paths)
    position = 0
    for offset, raw in enumerate(sample.split("\n")):
        wanted = normalize_output(raw, paths)
        if not wanted or wanted[0] in _ELLIPSES:
            continue
        line = wanted[0]
        pieces = [piece.strip() for piece in re.split("\\.\\.\\.|" + chr(0x2026), line)]
        found = next(
            (index for index in range(position, len(have)) if _line_matches(pieces, have[index])),
            None,
        )
        if found is None:
            return offset, line
        position = found + 1
    return None


# ---------------------------------------------------------------------------
# Shell word splitting
# ---------------------------------------------------------------------------

#: Operators that end a simple command.
_COMMAND_SEPARATORS = frozenset({"&&", "||", ";", ";;", "|", "|&", "&", "(", ")", "{", "}", "\n"})
#: Redirections. Each is followed by one word (its target), which is dropped with it.
_REDIRECTS = frozenset({">", ">>", "<", "<<<", "&>", "&>>", ">&", "<&", ">|", "<>"})
_OPERATORS = sorted(
    _COMMAND_SEPARATORS - {"\n", "{", "}"} | _REDIRECTS | {"<<", "<<-"},
    key=len,
    reverse=True,
)
#: Words that start a compound command or negate one; the command proper follows.
_SHELL_KEYWORDS = frozenset(
    {"if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}", "time"}
)

#: ``<path>`` and ``<the hex cfq plan printed>`` in a docs command are placeholders for a value, not redirections. A
#: placeholder may hold spaces, but it closes with ``>`` straight after its last word, which a redirection never does.
_PLACEHOLDER_AT = re.compile(r"<[A-Za-z][\w.:/|=-]*(?: [\w.:/|=-]+)*>")


@dataclass
class ShellCommand:
    words: list[str]
    #: Command substitutions inside the words, each analyzed as its own script.
    substitutions: list[str] = field(default_factory=list)
    #: Zero-based line, within the script, that the command starts on.
    line: int = 0


def _read_substitution(text: str, start: int, closer: str) -> int:
    """Index just past the closer of a $( or backtick opened before ``start``."""
    depth, index, quote = 1, start, ""
    while index < len(text):
        char = text[index]
        if quote:
            if char == "\\" and quote == '"':
                index += 2
                continue
            if char == quote:
                quote = ""
        elif char in "'\"":
            quote = char
        elif char == "\\":
            index += 2
            continue
        elif closer == ")" and text.startswith("$(", index):
            depth += 1
            index += 2
            continue
        elif char == closer:
            depth -= 1
            if depth == 0:
                return index + 1
        index += 1
    return len(text)


def split_shell(script: str) -> list[ShellCommand]:
    """Split a shell script into simple commands of words, the way a reader means it.

    Not a shell, and not trying to be one. It handles what docs contain: quotes, backslash-newline continuations, comments,
    ``&&``/``||``/``;``/pipes, redirections, ``$(...)`` and backtick substitutions (returned for separate analysis) and
    here documents (whose bodies are skipped, since they are data rather than commands). shlex is not used because it ends
    a word at ``#`` (``a#b`` is one word to a shell) and splits ``$(`` into pieces.
    """
    commands: list[ShellCommand] = []
    words: list[str] = []
    substitutions: list[str] = []
    word: list[str] = []
    in_word = False
    heredocs: list[str] = []
    index = 0
    start = -1
    #: Subshells opened with ( and not yet closed. Inside one, a ) ends the word it follows, as in (cd x && cfq synth app.ts).
    subshells = 0
    text = script.replace("\r\n", "\n")

    def end_word() -> None:
        nonlocal in_word
        if in_word:
            words.append("".join(word))
        word.clear()
        in_word = False

    def end_command() -> None:
        nonlocal start
        end_word()
        if words or substitutions:
            line = text.count("\n", 0, start) if start >= 0 else 0
            commands.append(ShellCommand(list(words), list(substitutions), line))
        words.clear()
        substitutions.clear()
        start = -1

    while index < len(text):
        char = text[index]
        if start < 0 and not words and not in_word and char not in " \t\n#":
            start = index
        if char == "\\" and index + 1 < len(text):
            if text[index + 1] == "\n":
                index += 2
                continue
            word.append(text[index + 1])
            in_word = True
            index += 2
            continue
        if char == "'":
            close = text.find("'", index + 1)
            close = len(text) if close < 0 else close
            word.append(text[index + 1 : close])
            in_word = True
            index = close + 1
            continue
        if char == '"':
            index += 1
            in_word = True
            while index < len(text) and text[index] != '"':
                if text[index] == "\\" and index + 1 < len(text) and text[index + 1] in '"\\$`\n':
                    if text[index + 1] != "\n":
                        word.append(text[index + 1])
                    index += 2
                    continue
                if text.startswith("$(", index):
                    end = _read_substitution(text, index + 2, ")")
                    substitutions.append(text[index + 2 : end - 1])
                    word.append(text[index:end])
                    index = end
                    continue
                word.append(text[index])
                index += 1
            index += 1
            continue
        if text.startswith("$(", index) and not text.startswith("$((", index):
            end = _read_substitution(text, index + 2, ")")
            substitutions.append(text[index + 2 : end - 1])
            word.append(text[index:end])
            in_word = True
            index = end
            continue
        if char == "`":
            end = _read_substitution(text, index + 1, "`")
            substitutions.append(text[index + 1 : end - 1])
            word.append(text[index:end])
            in_word = True
            index = end
            continue
        if char == "#" and not in_word:
            newline = text.find("\n", index)
            index = len(text) if newline < 0 else newline
            continue
        if char in " \t":
            end_word()
            index += 1
            continue
        if char == "\n":
            end_command()
            index += 1
            if heredocs:
                # Skip every here-document body opened on the line just ended.
                for delimiter in heredocs:
                    while index < len(text):
                        newline = text.find("\n", index)
                        line_end = len(text) if newline < 0 else newline
                        line = text[index:line_end]
                        index = line_end + 1
                        if line.strip() == delimiter:
                            break
                heredocs.clear()
            continue
        if char == "<":
            placeholder = _PLACEHOLDER_AT.match(text, index)
            if placeholder:
                word.append(placeholder.group(0))
                in_word = True
                index = placeholder.end()
                continue
        operator = next((op for op in _OPERATORS if text.startswith(op, index)), None)
        closes_subshell = operator == ")" and subshells > 0
        if operator and not (operator in ("(", ")") and in_word and not closes_subshell):
            if operator == "(":
                subshells += 1
            elif closes_subshell:
                subshells -= 1
            if operator in _REDIRECTS or operator in ("<<", "<<-"):
                # A file-descriptor prefix ("2>") is part of the redirection.
                if in_word and "".join(word).isdigit():
                    word.clear()
                    in_word = False
                end_word()
                index += len(operator)
                # The target is the next word; read it now and drop it.
                while index < len(text) and text[index] in " \t":
                    index += 1
                target_start = index
                while index < len(text) and text[index] not in " \t\n;&|()<>":
                    index += 1
                target = text[target_start:index].strip("'\"")
                if operator in ("<<", "<<-") and target:
                    heredocs.append(target)
                continue
            end_word()
            index += len(operator)
            end_command()
            continue
        word.append(char)
        in_word = True
        index += 1

    end_command()
    return commands


def console_commands(body: str) -> str:
    """The command part of a console block: prompt lines, with their continuations.

    A console block shows commands after a ``$`` prompt and their output after them. If no line has a prompt, the whole
    block is commands.
    """
    lines = body.split("\n")
    if not any(line.startswith("$ ") or line == "$" for line in lines):
        return body
    kept: list[str] = []
    continuing = False
    for line in lines:
        if line.startswith("$ ") or line == "$":
            kept.append(line[2:])
            continuing = line.rstrip().endswith("\\")
        elif continuing:
            kept.append(line)
            continuing = line.rstrip().endswith("\\")
        else:
            kept.append("")
    return "\n".join(kept)


# ---------------------------------------------------------------------------
# The CLI model: the command tree packages/cli/src declares, read from its sources
# ---------------------------------------------------------------------------
#
# ASH reads its click tree by importing the package. cfq's CLI is TypeScript built with commander, and the docs check runs
# before (and without) a build, so the tree is read from the source text instead: cli.ts registers each command through a
# register<Name>Command(program) function imported from commands/<file>.ts, and each of those is one chain,
#
#     program.command('plan').summary(...).description(...).requiredOption('--assembly <dir>', ...).option(...).action(...)
#
# that this reader walks until `.action(`. It understands the chain methods the sources use and stops with an error on one
# it does not, and it checks that it found every `.command(` the file holds, so a restructured CLI fails the check loudly
# instead of quietly shrinking what is checked. `cfq --help` is not run: that needs the built packages.


class CliSourceError(RuntimeError):
    """The CLI sources hold something the reader does not follow."""


@dataclass
class CliOption:
    names: tuple[str, ...]
    takes_value: bool
    #: ``--flag [value]``: the value may be left out.
    value_optional: bool = False
    #: Declared with requiredOption: the command refuses to run without it.
    required: bool = False
    #: The flags as the source declares them (``-p, --profile <profile>``), for messages.
    flags: str = ""

    @property
    def key(self) -> str:
        longs = [name for name in self.names if name.startswith("--")]
        return (longs or list(self.names))[0]

    @property
    def usage(self) -> str:
        return self.flags or ", ".join(self.names)


@dataclass
class CliCommand:
    path: tuple[str, ...]
    options: dict[str, CliOption]
    #: How many positional arguments the command needs and takes; None for a variadic one.
    min_args: int
    max_args: int | None
    subcommands: dict[str, CliCommand]
    #: The names of the positional arguments, as declared, for messages.
    arguments: tuple[str, ...] = ()
    #: allowUnknownOption(): options the command does not declare are passed through.
    forwards_unknown: bool = False

    @property
    def display(self) -> str:
        return " ".join(self.path)


_PAIRS = {"(": ")", "[": "]", "{": "}"}


def _skip_space(text: str, i: int) -> int:
    """The index of the next character that is neither whitespace nor part of a comment."""
    n = len(text)
    while i < n:
        if text[i].isspace():
            i += 1
        elif text.startswith("//", i):
            newline = text.find("\n", i)
            i = n if newline < 0 else newline
        elif text.startswith("/*", i):
            close = text.find("*/", i + 2)
            i = n if close < 0 else close + 2
        else:
            break
    return i


def _read_string(text: str, i: int) -> tuple[str | None, int]:
    """The value of the string literal that starts at ``i``, and the index after it. The value is None for a template
    literal with a ``${...}`` in it."""
    quote = text[i]
    j, out, dynamic = i + 1, [], False
    while j < len(text):
        char = text[j]
        if char == "\\":
            out.append(text[j + 1] if j + 1 < len(text) else "")
            j += 2
            continue
        if char == quote:
            return (None if dynamic else "".join(out)), j + 1
        if quote == "`" and text.startswith("${", j):
            dynamic = True
            j = _skip_balanced(text, j + 1)
            continue
        out.append(char)
        j += 1
    raise CliSourceError("a string literal is never closed")


def _skip_regex(text: str, i: int) -> int:
    j, in_class = i + 1, False
    while j < len(text) and text[j] != "\n":
        char = text[j]
        if char == "\\":
            j += 2
            continue
        if char == "[":
            in_class = True
        elif char == "]":
            in_class = False
        elif char == "/" and not in_class:
            j += 1
            while j < len(text) and text[j].isalpha():
                j += 1
            return j
        j += 1
    raise CliSourceError("a regular expression literal is never closed")


def _skip_balanced(text: str, i: int) -> int:
    """The index after the bracket that closes the one at ``i``, skipping strings, comments and regular expressions."""
    stack: list[str] = []
    n = len(text)
    previous = ""
    while i < n:
        char = text[i]
        if char in "'\"`":
            _value, i = _read_string(text, i)
            previous = char
            continue
        if text.startswith("//", i) or text.startswith("/*", i):
            i = _skip_space(text, i)
            continue
        if char == "/" and (previous == "" or previous in "(,=:[!&|?{};"):
            i = _skip_regex(text, i)
            previous = "/"
            continue
        if char in _PAIRS:
            stack.append(_PAIRS[char])
        elif char in ")]}":
            if not stack or stack.pop() != char:
                raise CliSourceError("brackets do not balance")
            if not stack:
                return i + 1
        if not char.isspace():
            previous = char
        i += 1
    raise CliSourceError("a bracket is never closed")


def _split_arguments(source: str) -> list[str]:
    """The top-level comma-separated arguments of a call's argument list, as source text."""
    parts, begin, i = [], 0, 0
    while i < len(source):
        char = source[i]
        if char in "'\"`":
            _value, i = _read_string(source, i)
            continue
        if char in "([{":
            i = _skip_balanced(source, i)
            continue
        if source.startswith("//", i) or source.startswith("/*", i):
            i = _skip_space(source, i)
            continue
        if char == ",":
            parts.append(source[begin:i])
            begin = i + 1
        i += 1
    if source[begin:].strip():
        parts.append(source[begin:])
    return [part.strip() for part in parts]


def _literal(argument: str) -> str | None:
    """The value of an argument that is one plain string literal, else None."""
    if not argument or argument[0] not in "'\"`":
        return None
    value, end = _read_string(argument, 0)
    return value if end == len(argument) else None


def parse_flags(flags: str) -> CliOption:
    """``-p, --profile <profile>`` and the like: the names, and whether the option takes a value."""
    parts = [part for part in re.split(r"[ ,|]+", flags.strip()) if part]
    names = tuple(part for part in parts if part.startswith("-"))
    values = [part for part in parts if part.startswith(("<", "["))]
    if not names:
        raise CliSourceError(f"option flags {flags!r} name no option")
    return CliOption(
        names=names,
        takes_value=bool(values),
        value_optional=bool(values) and values[0].startswith("["),
        flags=flags.strip(),
    )


def _argument_words(spec: str) -> list[str]:
    return re.findall(r"[<\[][^<>\[\]]*[>\]]", spec)


#: The chain methods the reader understands. Anything else in a command's chain stops the check with an error.
_SETTING_METHODS = frozenset(
    {
        "summary",
        "description",
        "usage",
        "alias",
        "aliases",
        "hook",
        "exitOverride",
        "configureOutput",
        "addHelpText",
        "showHelpAfterError",
        "showSuggestionAfterError",
        "enablePositionalOptions",
        "passThroughOptions",
        "name",
        "on",
        "copyInheritedSettings",
        "createHelp",
    }
)
_CHAIN_METHOD = re.compile(r"\.\s*([A-Za-z_$][\w$]*)\s*\(")
#: A // comment between the receiver and .command( runs to its line end, so a run of slashes has one reading.
_COMMAND_CALL = re.compile(r"(?<![\w$])[\w$]+(?:\s|//[^\n]*\n)*\.\s*command\s*\(")
_COMMAND_MENTION = re.compile(r"\.\s*command\s*\(\s*['\"`]")


def _command_from_chain(text: str, call_open: int, where: str) -> CliCommand:
    """The command one ``.command('name')...`` chain declares, from the index of the ``(`` of ``command(``."""
    end = _skip_balanced(text, call_open)
    arguments = _split_arguments(text[call_open + 1 : end - 1])
    name_spec = _literal(arguments[0]) if arguments else None
    if not name_spec or not name_spec.split():
        raise CliSourceError(f"{where}: .command() must be given its name as a string literal")
    name = name_spec.split()[0]
    positionals = _argument_words(name_spec)
    options: dict[str, CliOption] = {}
    forwards_unknown = False
    variadic = False
    allow_excess = False
    position = end
    while True:
        k = _skip_space(text, position)
        method = _CHAIN_METHOD.match(text, k) if k < len(text) and text[k] == "." else None
        if method is None:
            break
        verb = method.group(1)
        if verb == "action":
            break
        open_at = method.end() - 1
        close = _skip_balanced(text, open_at)
        args = _split_arguments(text[open_at + 1 : close - 1])
        position = close
        if verb in ("option", "requiredOption"):
            flags = _literal(args[0]) if args else None
            if flags is None:
                raise CliSourceError(f"{where}: .{verb}() of '{name}' must be given its flags as a string literal")
            option = parse_flags(flags)
            option.required = verb == "requiredOption"
            for flag in option.names:
                options[flag] = option
        elif verb == "argument":
            spec = _literal(args[0]) if args else None
            if spec is None:
                raise CliSourceError(f"{where}: .argument() of '{name}' must be given its name as a string literal")
            positionals += _argument_words(spec)
        elif verb == "arguments":
            spec = _literal(args[0]) if args else None
            if spec is None:
                raise CliSourceError(f"{where}: .arguments() of '{name}' must be given a string literal")
            positionals += _argument_words(spec)
        elif verb == "allowUnknownOption":
            forwards_unknown = True
        elif verb == "allowExcessArguments":
            allow_excess = True
        elif verb in _SETTING_METHODS:
            continue
        else:
            raise CliSourceError(
                f"{where}: the chain of '{name}' calls .{verb}(), which docs_checks.py does not read; teach "
                "_command_from_chain about it, or the CLI check would stop covering the command"
            )
    for word in positionals:
        variadic = variadic or word.rstrip(">]").endswith("...")
    required = sum(1 for word in positionals if word.startswith("<"))
    help_option = parse_flags("-h, --help")
    options.setdefault("-h", help_option)
    options.setdefault("--help", help_option)
    return CliCommand(
        path=(name,),
        options=options,
        min_args=required,
        max_args=None if variadic or allow_excess else len(positionals),
        subcommands={},
        arguments=tuple(positionals),
        forwards_unknown=forwards_unknown,
    )


def _commands_of_file(path: Path, function: str) -> list[CliCommand]:
    text = path.read_text(encoding="utf-8")
    where = f"{path.name}"
    declared = re.search(rf"export\s+function\s+{re.escape(function)}\s*\(", text)
    if declared is None:
        raise CliSourceError(f"{where}: no `export function {function}(` to read the command from")
    body = text[declared.end() :]

    def in_code(match: re.Match[str]) -> bool:
        # A line that is only a comment may mention `.command('x')`; it declares nothing.
        prefix = body[body.rfind("\n", 0, match.start()) + 1 : match.start()].lstrip()
        return not prefix.startswith(("//", "*", "/*"))

    mentions = [m for m in _COMMAND_MENTION.finditer(body) if in_code(m)]
    found = [_command_from_chain(body, m.end() - 1, where) for m in _COMMAND_CALL.finditer(body) if in_code(m)]
    if len(found) != len(mentions):
        raise CliSourceError(
            f"{where}: {function} holds {len(mentions)} .command() calls and the reader followed {len(found)}; "
            "a command declared another way (a subcommand of a subcommand, an addCommand) is not read"
        )
    if not found:
        raise CliSourceError(f"{where}: {function} declares no command")
    return found


def read_cli(source_dir: Path) -> CliCommand:
    """The ``cfq`` command tree, read from packages/cli/src."""
    entry = source_dir / "cli.ts"
    if not entry.is_file():
        raise CliSourceError(f"{entry} does not exist; the CLI check reads the command tree from the CLI's sources")
    text = entry.read_text(encoding="utf-8")
    if re.search(r"\baddHelpCommand\b|\bhelpOption\b|\bhelpCommand\b", text):
        raise CliSourceError("cli.ts customizes the help command or option, which docs_checks.py does not model")
    # By default commander gives the program's options (-V, --version, -h) to a line wherever they stand, a subcommand's
    # options included: `cfq plan --version` prints the version. cfq_args_problems reads them that way. These two calls end
    # it (the options are then read only before the subcommand), so a cli.ts that makes either stops the check.
    if re.search(r"\benablePositionalOptions\b|\bpassThroughOptions\b", text):
        raise CliSourceError(
            "cli.ts keeps the program's options before the subcommand (enablePositionalOptions or passThroughOptions), "
            "which docs_checks.py does not model: it reads -V and -h anywhere on the line, as commander does by default"
        )
    name = re.search(r"\.\s*name\s*\(\s*['\"]([^'\"]+)['\"]\s*\)", text)
    if name is None or name.group(1) not in CFQ_PROGRAMS:
        raise CliSourceError(f"cli.ts names the program {name.group(1) if name else 'nothing'}; expected cfq")
    version_flags = "-V, --version"
    version = re.search(r"\.\s*version\s*\(", text)
    if version is not None:
        open_at = version.end() - 1
        args = _split_arguments(text[open_at + 1 : _skip_balanced(text, open_at) - 1])
        if len(args) > 1:
            literal = _literal(args[1])
            if literal is None:
                raise CliSourceError("cli.ts gives .version() flags that are not a string literal")
            version_flags = literal
    root_options: dict[str, CliOption] = {}
    for option in (parse_flags(version_flags), parse_flags("-h, --help")):
        for flag in option.names:
            root_options[flag] = option
    files = {
        register: source_dir / "commands" / f"{module}.ts"
        for names, module in re.findall(r"import\s*\{([^}]*)\}\s*from\s*'\./commands/([\w-]+)'", text)
        for register in re.findall(r"\bregister\w+Command\b", names)
    }
    called = re.findall(r"\b(register\w+Command)\s*\(\s*program\s*\)", text)
    if not called:
        raise CliSourceError("cli.ts registers no command through register<Name>Command(program)")
    subcommands: dict[str, CliCommand] = {}
    for register in called:
        if register not in files:
            raise CliSourceError(f"cli.ts calls {register} but does not import it from ./commands/<file>")
        for command in _commands_of_file(files[register], register):
            name_of = command.path[0]
            command.path = ("cfq", name_of)
            if name_of in subcommands:
                raise CliSourceError(f"two commands are named '{name_of}'")
            subcommands[name_of] = command
    # commander adds `help [command]` to a program that has subcommands. It takes the one optional argument, and a second is
    # reported as it is for every command, though commander 12 would pass it by (see cfq_args_problems).
    subcommands["help"] = CliCommand(
        path=("cfq", "help"),
        options={"-h": root_options["-h"], "--help": root_options["--help"]},
        min_args=0,
        max_args=1,
        subcommands={},
        arguments=("[command]",),
    )
    return CliCommand(
        path=("cfq",),
        options=root_options,
        min_args=0,
        max_args=0,
        subcommands=subcommands,
    )


def cli_bin_path(root: Path) -> str | None:
    """The path of the CLI's entry script inside its package, from packages/cli/package.json "bin"."""
    manifest = root / CLI_SOURCE_DIR.rsplit("/", 1)[0] / "package.json"
    try:
        bin_field = json.loads(manifest.read_text(encoding="utf-8")).get("bin")
    except (OSError, ValueError):
        return None
    if isinstance(bin_field, dict):
        bin_field = bin_field.get("cfq")
    return bin_field if isinstance(bin_field, str) else None


def all_option_names(command: CliCommand) -> set[str]:
    names = set(command.options)
    for sub in command.subcommands.values():
        names |= all_option_names(sub)
    return names


_PLACEHOLDER_WORD = re.compile(r"^(<[^<>]+>|\[.*|.*\]|\.\.\.|" + chr(0x2026) + ")$")


def _is_placeholder(word: str) -> bool:
    """Synopsis notation: <value>, [OPTIONAL ...] (split across words or not), and ..."""
    return bool(_PLACEHOLDER_WORD.match(word))


_OPTIONAL_NOTATION_WORD = re.compile(r"^(\[.*|.*\]|\.\.\.|" + chr(0x2026) + ")$")


def _optional_group_words(args: list[str]) -> set[int]:
    """The positions of the words that open, close or sit inside a ``[...]`` group of synopsis notation."""
    inside: set[int] = set()
    depth = 0
    for position, word in enumerate(args):
        if depth or "[" in word:
            inside.add(position)
        depth = max(0, depth + word.count("[") - word.count("]"))
    return inside


def cfq_args_problems(args: list[str], cli: CliCommand, complete: bool = True, metavars: bool = False) -> list[str]:
    """Problems with one ``cfq`` invocation's arguments, judged as commander parses them, with two deliberate differences.

    The program's own options (-V, -h and their long forms) are read anywhere; every other option belongs to the
    subcommand it follows, and an option the subcommand does not declare is reported. A word that starts with a dash is an
    option, a negative number included, until a ``--``; after it every word is an argument, and a lone ``-`` is one too.

    The differences (docs/doctests.md, Commands and options). Stricter: an argument a command does not take is reported,
    after a ``--`` too and for the ``help`` command too, where commander 12, the version the CLI is built with, passes it
    by; an extra argument in an example is a mistake in the page. More lenient: a value is any word. An option that takes
    one takes the next word whatever it is, and the CLI's own check of a value (``--timeout`` takes a positive whole
    number) is not modelled, so a line the CLI refuses for the value of an option passes here.

    ``complete`` is False for an inline code span, where ```cfq plan``` names a command in prose rather than running it, so
    a missing argument or option is not reported there.

    ``metavars`` is True for a line read out of a block of another language, where an uppercase word is usage notation for
    an argument, not a subcommand or a value.
    """
    problems: list[str] = []
    command = cli
    positionals = 0
    given: set[str] = set()
    optional = _optional_group_words(args)
    after_dashes = False
    index = 0
    while index < len(args):
        word = args[index]
        if word == "--" and not after_dashes:
            # Every word after it is an argument (or the name of a subcommand), one with a dash in front of it included.
            after_dashes = True
            index += 1
            continue
        if _is_placeholder(word) or "$" in word.partition("=")[0] or (metavars and re.fullmatch(r"[A-Z][A-Z0-9_]*", word)):
            # Notation or a shell expansion stands for a value the line does not show. In a positional slot it is that
            # argument, so the line is not short of it; the maximum is not checked against it, since $FLAGS may stand for
            # no argument at all. Where a subcommand goes, which command it stands for is unknown, so the rest of the line
            # is not judged. The words of a [...] group and the "..." notation name no argument.
            if index not in optional and not _OPTIONAL_NOTATION_WORD.match(word):
                if command.subcommands:
                    return problems
                positionals += 1
            index += 1
            continue
        if not after_dashes and word.startswith("-") and len(word) > 1:
            # Commander reads every such word as an option, -2 included: an unknown option is an error, not an argument.
            used, problem, option = _match_option(command, args, index, cli, complete)
            if option is not None:
                given.add(option.key)
            if problem:
                problems.append(problem)
                # An unknown option's value would otherwise be read as a subcommand or positional argument, reporting
                # one mistake several times.
                if used == 1 and "=" not in word and index + 1 < len(args) and not args[index + 1].startswith("-"):
                    used = 2
            index += used
            continue
        if command.subcommands:
            sub = command.subcommands.get(word)
            if sub is None:
                close = difflib.get_close_matches(word, list(command.subcommands), n=1)
                hint = f"; did you mean '{close[0]}'?" if close else ""
                problems.append(f"'{command.display} {word}': {command.display} has no subcommand '{word}'{hint}")
                return problems
            command = sub
            positionals = 0
            index += 1
            continue
        positionals += 1
        if command.max_args is not None and positionals > command.max_args:
            problems.append(
                f"'{command.display}' takes {command.max_args or 'no'} positional "
                f"argument{'s' if command.max_args != 1 else ''}, but '{word}' is one more"
            )
        index += 1
    asks_for_help = bool(given & {"--help", "--version"})
    # A misspelled option leaves its required counterpart "not given"; that is the same mistake, reported once.
    unknown_option = any("is not an option of" in problem for problem in problems)
    if complete and not asks_for_help and not unknown_option and not command.subcommands:
        if positionals < command.min_args:
            problems.append(
                f"'{command.display}' needs {command.min_args} positional argument"
                f"{'s' if command.min_args != 1 else ''} ({' '.join(command.arguments)}), but the line gives {positionals}"
            )
        for option in {id(o): o for o in command.options.values()}.values():
            if option.required and option.key not in given:
                problems.append(f"'{command.display}': the required option {option.usage} is not given")
    return problems


def _match_option(
    command: CliCommand, args: list[str], index: int, cli: CliCommand, complete: bool
) -> tuple[int, str | None, CliOption | None]:
    """How many words an option takes at ``index``, the problem with it if there is one, and the option it names."""
    word = args[index]
    name, has_inline, _value = word.partition("=")
    option = command.options.get(name) or cli.options.get(name)
    if option is not None:
        if has_inline and not option.takes_value:
            return 1, f"'{command.display} {word}': {name} is a flag and takes no value", option
        if option.takes_value and not has_inline:
            following = args[index + 1] if index + 1 < len(args) else None
            if option.value_optional:
                return (2 if following is not None and not following.startswith("-") else 1), None, option
            if following is None:
                if complete:
                    return 1, f"'{command.display} {word}': {name} needs a value", option
                return 1, None, option
            return 2, None, option
        return 1, None, option
    if not word.startswith("--") and len(word) > 2:
        # Short options cluster: -hV is -h -V; -ofile is -o with the value "file".
        for position, letter in enumerate(word[1:], start=1):
            short = command.options.get(f"-{letter}") or cli.options.get(f"-{letter}")
            if short is None:
                break
            if short.takes_value:
                return (1 if position < len(word) - 1 else 2), None, short
        else:
            return 1, None, None
    if command.forwards_unknown:
        return 1, None, None
    known = sorted({n for n in command.options if n.startswith("--")} | {n for n in cli.options if n.startswith("--")})
    close = difflib.get_close_matches(name, known, n=1)
    hint = f"; did you mean {close[0]}?" if close else ""
    return 1, f"'{command.display} {word}': {name} is not an option of '{command.display}'{hint}", None


# ---------------------------------------------------------------------------
# Finding the cfq command lines in a block
# ---------------------------------------------------------------------------

_ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_SUDO_VALUE_OPTIONS = frozenset({"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U"})
#: Options of node that take a value, before the script it runs.
_NODE_VALUE_OPTIONS = frozenset({"-r", "--require", "--import", "--loader", "--experimental-loader", "-C", "--conditions"})
#: Options of a package runner (npx, yarn, npm, pnpm) that take a value, before the program it runs.
_RUNNER_VALUE_OPTIONS = frozenset({"-p", "--package", "--prefix", "--cwd", "-C", "-w", "--workspace"})


@dataclass
class Invocation:
    """One ``cfq`` command line found somewhere in the docs."""

    display: str
    args: list[str]
    #: A problem with how cfq is being started, independent of its arguments.
    problem: str | None = None
    #: Zero-based line within the script it was found in.
    line: int = 0


def find_invocations(words: list[str], depth: int = 0, root: Path | None = None) -> list[Invocation]:
    """The cfq invocation a simple command makes, through any wrappers, if it makes one."""
    if depth > 4 or not words:
        return []
    index = 0
    while index < len(words):
        word = words[index]
        base = posixpath.basename(word)
        if _ASSIGNMENT.match(word) or base in _SHELL_KEYWORDS:
            index += 1
            continue
        if base in ("exec", "nohup", "command", "builtin"):
            index += 1
            continue
        if base == "sudo":
            index += 1
            while index < len(words) and words[index].startswith("-"):
                index += 2 if words[index] in _SUDO_VALUE_OPTIONS else 1
            continue
        if base == "env":
            index += 1
            while index < len(words) and (words[index].startswith("-") or _ASSIGNMENT.match(words[index])):
                index += 2 if words[index] in ("-u", "--unset", "-C", "--chdir", "-S") else 1
            continue
        if base in ("timeout", "nice"):
            index += 1
            while index < len(words) and words[index].startswith("-"):
                index += 1
            if base == "timeout" and index < len(words):
                index += 1  # the duration
            continue
        break
    words = words[index:]
    if not words:
        return []
    head = posixpath.basename(words[0])
    rest = words[1:]

    if head in CFQ_PROGRAMS:
        return [Invocation(" ".join(words), rest)]
    if head == "node":
        return _node_script(words, rest, root)
    if head in ("npx", "pnpx", "yarn", "pnpm", "npm"):
        return _package_runner(words, head, rest)
    if head in ("bash", "sh", "zsh") and "-c" in rest:
        script = rest[rest.index("-c") + 1] if rest.index("-c") + 1 < len(rest) else ""
        found = []
        for command in split_shell(script):
            found += find_invocations(command.words, depth + 1, root)
        return found
    if head == "alias":
        found = []
        for word in rest:
            _name, _sep, value = word.partition("=")
            if value:
                for command in split_shell(value):
                    found += find_invocations(command.words, depth + 1, root)
        return found
    return []


def _node_script(words: list[str], rest: list[str], root: Path | None) -> list[Invocation]:
    """``node <path>/cfq.js args``: the CLI started through its entry script."""
    position = 0
    while position < len(rest) and rest[position].startswith("-"):
        position += 2 if rest[position] in _NODE_VALUE_OPTIONS else 1
    if position >= len(rest) or posixpath.basename(rest[position]) != CFQ_ENTRY:
        return []
    script = rest[position]
    problem = None
    expected = cli_bin_path(root) if root is not None else None
    if expected and "packages/cli/" in script and not script.endswith("packages/cli/" + expected):
        problem = (
            f"'{' '.join(words)}': the CLI's entry script is packages/cli/{expected} "
            "(the bin entry of packages/cli/package.json)"
        )
    return [Invocation(" ".join(words), rest[position + 1 :], problem=problem)]


def _package_runner(words: list[str], head: str, rest: list[str]) -> list[Invocation]:
    """``npx cfq ...``, ``yarn cfq ...``, ``npm exec cfq ...``, ``pnpm exec cfq ...``."""
    position = 0
    while position < len(rest):
        word = rest[position]
        if word == "--":
            position += 1
        elif word.startswith("-"):
            position += 2 if word in _RUNNER_VALUE_OPTIONS and "=" not in word else 1
        elif head != "npx" and word in ("exec", "run", "dlx", "x"):
            position += 1
        elif head == "yarn" and word == "workspace":
            position += 2
        else:
            break
    if position < len(rest) and posixpath.basename(rest[position]) in CFQ_PROGRAMS:
        return [Invocation(" ".join(words), rest[position + 1 :])]
    return []


def invocations_in_script(script: str, root: Path | None = None) -> list[Invocation]:
    found = []
    for command in split_shell(script):
        inner_found = find_invocations(command.words, root=root)
        for inner in command.substitutions:
            inner_found += invocations_in_script(inner, root)
        for invocation in inner_found:
            invocation.line = command.line
        found += inner_found
    return found


_INLINE_CODE = re.compile(r"(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)")


def inline_code_spans(text: str) -> list[str]:
    return [match.group(2).strip() for match in _INLINE_CODE.finditer(text)]


_BARE_OPTION = re.compile(r"^(--[A-Za-z][\w-]*(=\S*)?(/--?[A-Za-z][\w-]*)*|-[A-Za-z])$")
#: How alike a bare option in prose and one of the CLI's options must be before the prose is read as a misspelling of it.
#: The docs name other programs' options bare (`--cli-input-json` of the aws CLI, `--allow-apply` of the cfq-mcp server),
#: and the prose cannot say which program a bare name belongs to, so only a name that is close to a cfq option and not one
#: is reported: 0.8 reports `--assemby` and `--plan-sha-256` and lets `--output` and `--cli-input-json` through.
NEAR_MISS_CUTOFF = 0.8

_CFQ_LINE = re.compile(r"^\s*(?:\$\s*)?cfq\s")
#: ``cfq apply: the resolved credentials ...`` is a message the CLI prints, not a command line.
_MESSAGE_WORD = re.compile(r"^[A-Za-z][\w-]*:$")


def cfq_lines(body: str) -> list[tuple[int, str]]:
    """(zero-based line, command) of each line of a block that starts a cfq command.

    For the blocks whose commands no other rule parses: text, gitignore and the like. A line counts when it starts with
    ``cfq`` after its indentation and an optional ``$`` prompt; a line that ends in a backslash continues on the next. A line
    whose word after ``cfq`` ends in a colon (``cfq apply: the resolved credentials ...``) is a message the CLI prints.
    """
    lines = body.split("\n")
    found = []
    index = 0
    while index < len(lines):
        start, line = index, lines[index]
        index += 1
        if not _CFQ_LINE.match(line):
            continue
        command = re.sub(r"^\s*\$\s*", "", line)
        if _MESSAGE_WORD.match(command.split()[1] if len(command.split()) > 1 else ""):
            continue
        while command.rstrip().endswith("\\") and index < len(lines):
            command = command.rstrip()[:-1] + " " + lines[index].strip()
            index += 1
        found.append((start, command))
    return found


def reads_cfq_lines(block: Block, output_sample: bool = False) -> bool:
    """Whether the CLI check reads a block's cfq lines one by one (see cfq_lines).

    A block whose commands no other rule parses: a block of a language that is not shell, TypeScript or XML. TypeScript and
    XML blocks hold code and configuration, where a string that happens to start with ``cfq`` is not a command.
    ``output_sample`` is True for a sample of a run block's output (see output_samples), which holds output, not commands.
    """
    if output_sample:
        return False
    return block.family == "other"


def _shell_script_of(block: Block) -> str:
    return console_commands(block.body) if block.lang in CONSOLE_LANGS else block.body


def block_invocations(block: Block, root: Path | None = None, output_sample: bool = False) -> list[Invocation]:
    """Every cfq invocation a block makes. ``output_sample`` is True for a sample of a run block's output, whose cfq lines
    are not read."""
    found: list[Invocation] = []
    if block.family == "shell":
        if block.lang in WINDOWS_SHELLS or block.lang == "fish":
            # Not bash syntax, but a cfq line in it is still a cfq line.
            for number, line in block.body_lines():
                stripped = re.sub(r"^\s*(PS[^>]*>|>|\$)\s*", "", line)
                for invocation in invocations_in_script(stripped.replace("`\n", " "), root):
                    invocation.line = number - block.body_line
                    found.append(invocation)
        else:
            found += invocations_in_script(_shell_script_of(block), root)
    if reads_cfq_lines(block, output_sample):
        for line, command in cfq_lines(block.body):
            for invocation in invocations_in_script(command, root):
                invocation.line = line
                found.append(invocation)
    return found


# ---------------------------------------------------------------------------
# Check: cfq command lines
# ---------------------------------------------------------------------------

_CLI_CACHE: dict[str, CliCommand] = {}


def load_cli(code: Path = REPO_ROOT) -> CliCommand:
    """The command tree of the CLI sources under ``code``, read once per directory."""
    key = str(code.resolve())
    if key not in _CLI_CACHE:
        _CLI_CACHE[key] = read_cli(code / CLI_SOURCE_DIR)
    return _CLI_CACHE[key]


def _invocation_line(block: Block, invocation: Invocation) -> int:
    return block.body_line + invocation.line


def _block_cli_findings(
    block: Block, rel: str, code: Path, cli: CliCommand, output_sample: bool = False
) -> list[Finding]:
    findings: list[Finding] = []
    metavars = reads_cfq_lines(block, output_sample)
    for invocation in block_invocations(block, code, output_sample):
        line = _invocation_line(block, invocation)
        if invocation.problem:
            findings.append(Finding("cli", rel, line, invocation.problem))
        for problem in cfq_args_problems(invocation.args, cli, metavars=metavars):
            findings.append(Finding("cli", rel, line, problem))
    return findings


def _inline_span_findings(
    span: str, rel: str, line: int, cli: CliCommand, every_option: set[str], code: Path
) -> list[Finding]:
    findings: list[Finding] = []
    if _BARE_OPTION.match(span):
        for part in span.split("/"):
            name = part.split("=")[0]
            if name and name not in every_option:
                close = difflib.get_close_matches(name, sorted(every_option), n=1, cutoff=NEAR_MISS_CUTOFF)
                if close:
                    findings.append(
                        Finding(
                            "cli",
                            rel,
                            line,
                            f"`{span}`: {name} is not an option of any cfq command; did you mean {close[0]}? "
                            "To mention another program's option, put the program in the span",
                        )
                    )
        return findings
    words = span.split()
    first = words[0] if words else ""
    if len(words) > 1 and _MESSAGE_WORD.match(words[1]):
        return findings
    if posixpath.basename(first) in CFQ_PROGRAMS or first in ("node", "npx", "pnpx", "yarn", "pnpm", "npm"):
        for invocation in invocations_in_script(span, code):
            if invocation.problem:
                findings.append(Finding("cli", rel, line, invocation.problem))
            for problem in cfq_args_problems(invocation.args, cli, complete=False):
                findings.append(Finding("cli", rel, line, problem))
    return findings


def check_cli(
    files: Iterable[Path],
    root: Path = REPO_ROOT,
    cli: CliCommand | None = None,
    code: Path | None = None,
) -> list[Finding]:
    """Every cfq invocation in a block or inline code span parses against the CLI the sources declare.

    ``root`` is the checkout the docs come from and ``code`` the one whose packages/cli/src is read; they are the same
    tree unless a docs change is checked against another checkout's CLI. Every block is read: shell blocks as commands,
    the cfq lines of every block of another language that is not a run block's output sample (output_samples), and the code
    in a page's prose that is not a fenced block (a fence in a blockquote, an indented code block). A bare option span in
    prose must be an option of some cfq command, or too unlike one to be a misspelling of it (NEAR_MISS_CUTOFF).
    """
    code = code or REPO_ROOT
    try:
        cli = cli or load_cli(code)
    except CliSourceError as error:
        return [Finding("cli", CLI_SOURCE_DIR, 0, str(error))]
    every_option = all_option_names(cli)
    findings: list[Finding] = []
    for page in load_pages(files, root):
        samples = output_samples(page)
        for block in page.blocks:
            findings += _block_cli_findings(block, page.rel, code, cli, id(block) in samples)
            if block.family == "shell" and block.mode == "run" and block.lang in RUNNER_SHELLS:
                for number, line in block.body_lines():
                    placeholder = re.search(r"(?<![<\w])<[A-Za-z][\w .:/|-]*>(?![>\w])", line)
                    if placeholder and "<<" not in line:
                        findings.append(
                            Finding(
                                "cli",
                                page.rel,
                                number,
                                f"run block contains the placeholder {placeholder.group(0)}, which a shell reads as a "
                                "redirection; use a real value or mark the block "
                                '<!-- doctest: illustrative reason="..." -->',
                            )
                        )
        for block in prose_code_blocks(page):
            findings += _block_cli_findings(block, page.rel, code, cli)
        for number, line in page.prose:
            for span in inline_code_spans(line):
                findings += _inline_span_findings(span, page.rel, number, cli, every_option, code)
    return findings


# ---------------------------------------------------------------------------
# Check: XML blocks
# ---------------------------------------------------------------------------


def xml_problem(body: str) -> tuple[int, str] | None:
    """Why an XML block does not parse, as (its line within the block, the message), or None when it does.

    A block may be a document or a fragment of sibling elements (a pair of PackageReference lines), so a block with no XML
    declaration that fails as a document is tried again inside a root element.
    """

    def attempt(text: str) -> ElementTree.ParseError | None:
        try:
            ElementTree.fromstring(text.encode("utf-8"))
        except ElementTree.ParseError as error:
            return error
        return None

    error = attempt(body)
    if error is None:
        return None
    if not body.lstrip().startswith("<?xml") and attempt("<root>" + body + "</root>") is None:
        return None
    position = getattr(error, "position", None)
    return (position[0] if position else 1), f"the XML block does not parse: {error}"


def check_xml_blocks(files: Iterable[Path], root: Path = REPO_ROOT) -> list[Finding]:
    """Every XML block parses, unless it is marked illustrative: a Maven or NuGet snippet with a typo would otherwise
    reach a reader who pastes it into a build file.

    Whatever else its marker says, a block is read: one that save-as writes to a file, a pom.xml the runner saves, is the
    file a reader pastes, so it must parse too. A fence of XML in a blockquote is read as well; it takes no marker, so
    nothing can leave it out."""
    findings: list[Finding] = []
    for page in load_pages(files, root):
        for block in [*page.blocks, *prose_code_blocks(page)]:
            if block.family != "xml" or block.mode == "illustrative" or not block.closed:
                continue
            problem = xml_problem(block.body)
            if problem is not None:
                findings.append(Finding("xml", page.rel, block.body_line + problem[0] - 1, problem[1]))
    return findings
