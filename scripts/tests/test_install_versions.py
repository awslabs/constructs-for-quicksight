# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Tests of docs-site/hooks/install_versions.py: the commands of "Install from a
GitHub Release" in the install page and the floor cells of its Requirements table name
the release being built, and nothing else changes.

A release tag keeps the previous release in the Release half of docs/install.md
(RELEASE.md, "After a release is published"), so the hook sets the version being built
in three places of it while the page is built: each line inside a code block of the
section "Install from a GitHub Release", the one sentence that says what the version in
the commands stands for, and the Release and the floor of that Release in each floor
cell of the Requirements table (the range of the checkout, which in the tree of a tag
is the range of that release). These tests hand it the real page, read from the
repository, the way mkdocs calls it: on_page_markdown(markdown, page=..., config=...,
files=...). A heading that is renamed, a tag line that moves, a cell whose words
change, or a sentence that moves out of the places the hook rewrites turns a test red,
where the hook alone would go on without a word. The pages name another version after
every release, so the version the commands are at is read from the page, and the
version being built is a stand-in that neither names.

A place that names a release is a whole token, and the tests find it with a reading of
their own (release_spans), and not with the pattern of the hook: a number that is part
of a longer number or word (1.0.0.1, 11.0.0, x1.0.0) or a pre-release (v1.0.0-rc.1,
1.0.0rc1) names no release. The code blocks, the tag line and the end of the section
are read the same way (read_lines), so a mistake of the hook is not a mistake of the
tests too.

The page reads differently after each commit of a release. The commit that raises the
version, which a tag names, leaves the status sentence of "Package identifiers" at the
new version and the Release half at the previous release (a pre-release version does
the same, with its own spelling), and the commit that records the release brings the
Release half up to it, the floor cells of the Requirements table with it. So the
release the commands are at is read from the tag line of the section and never from
the status sentence, which test/release-channel.test.ts holds to the version of the
packages. ReleaseCycle puts the real page in each of the three states. The tests use
the standard library only, so this file runs without the docs tools. From the
repository root:

    python3 -B -m unittest discover -s scripts/tests -p test_install_versions.py
"""

from __future__ import annotations

import importlib.util
import re
import types
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
MKDOCS = REPO_ROOT / "mkdocs.yml"

#: The hook by its file name, and by the entry that mkdocs.yml lists it under: a path
#: from the directory that mkdocs.yml is in, which is how mkdocs finds the file it runs.
HOOK_NAME = "install_versions.py"
HOOK_ENTRY = "docs-site/hooks/install_versions.py"

#: The pages the tests read, as docs_dir names them, and their files. The hook
#: rewrites the install page alone: the limitations page is here to show that it comes
#: back as it is.
INSTALL_PAGE = "install.md"
LIMITATIONS_PAGE = "limitations.md"
PAGES = {
    INSTALL_PAGE: REPO_ROOT / "docs" / "install.md",
    LIMITATIONS_PAGE: REPO_ROOT / "docs" / "limitations.md",
}


def hook_entries() -> list[str]:
    """The entries of the `hooks:` list of mkdocs.yml, as it writes them."""
    lines = MKDOCS.read_text(encoding="utf-8").split("\n")
    listed = []
    for line in lines[lines.index("hooks:") + 1 :]:
        if line.startswith("  - "):
            listed.append(line[4:].strip())
        elif line.strip() and not line.startswith((" ", "#")):
            break
    return listed


def hook_path() -> Path:
    """The file that the build runs as this hook: the one entry of the list that names
    it, from the directory that mkdocs.yml is in."""
    entries = [entry for entry in hook_entries() if Path(entry).name == HOOK_NAME]
    if len(entries) != 1:
        raise AssertionError(
            f"mkdocs.yml lists {HOOK_NAME} {len(entries)} times, and needs 1"
        )
    return MKDOCS.parent / entries[0]


def load_hook() -> types.ModuleType:
    """The hook, loaded from the file that mkdocs.yml lists for it, by its path as
    docs_versions.py loads the redirects hook. The tests hold what the build runs."""
    path = hook_path()
    spec = importlib.util.spec_from_file_location("_cfq_install_versions_hook", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


#: A hook that is not there fails here, once, and none of the tests below runs.
hook = load_hook()

#: The version being built in the tests, and a release after it. The page names
#: neither.
BUILDING = "2.3.4"
LATER = "7.8.9"

#: The heading of the one section of the install page that the hook rewrites.
SECTION = "Install from a GitHub Release"
HEADING = f"## {SECTION}"

#: The sentence of "Package identifiers" that says which version the packages are at,
#: with the version as its one group: X.Y.Z, and the pre-release suffix that a tag has
#: when one follows, as test/release-channel.test.ts reads the same sentence.
STATUS = re.compile(
    r"Both are at\s+version "
    r"([0-9]+\.[0-9]+\.[0-9]+(?:-(?:alpha|beta|rc)\.[0-9]+)?)\s+with stability"
)

#: The line of a code block that sets the tag, alone on its line: the one place that
#: says which release the commands are at. The real page has it in its Python block, and
#: test/release-channel.test.ts holds it to the newest release (`tag=v${released}`). A
#: line of a block that a quote holds is read without its quote marks (tag_lines).
TAG_LINE = re.compile(r"tag=v([0-9]+\.[0-9]+\.[0-9]+)")

#: The sentence that says what the version in the commands stands for, with the
#: version as its one group. test/release-channel.test.ts reads the same sentence.
STANDS_FOR = re.compile(
    r"`([0-9]+\.[0-9]+\.[0-9]+)`\s+stands\s+for\s+the\s+version\s+you\s+downloaded"
)

#: The heading of the section that holds the Requirements table.
REQUIREMENTS = "## Requirements"

#: A floor cell, read in a table row of that section in the words that the page writes
#: it in: the range of a checkout, whatever says which packages it is for, and the range
#: of the Release that the cell names and that Release, as in "`^10.5.0` in a checkout,
#: a peer dependency of `@cfq/core`, and `^10.0.0` in the Release `v1.0.0`, a peer
#: dependency of `@cfq/core`". The groups are the range of the checkout, the range of
#: the Release and its version. test/release-channel.test.ts holds the cells to the
#: packages and to the changelog.
FLOOR_CELL = re.compile(
    r"^[ \t]*\|[^|]*\|[ \t]*`(?P<checkout>[^`|]+)` in a checkout[^|]*?"
    r"`(?P<floor>[^`|]+)` in the Release `v(?P<release>[0-9]+\.[0-9]+\.[0-9]+)`"
)

#: What opens or closes a fenced code block: three or more backticks or tildes after any
#: indentation, and what follows them on the line.
FENCE_LINE = re.compile(r"^[ \t]*(?P<mark>`{3,}|~{3,})(?P<rest>.*)$")

#: The marks of a block quote at the start of a line: any indentation (a quote in a list
#: item stands four spaces in), then one or more ">" with a space after each when there
#: is one. docs-site/docs_checks.py reads a quote the same way.
QUOTE_MARKS = re.compile(r"^[ \t]*(?:>[ ]?)+")

#: A number as a reader takes it for one: digits, and the dots between groups of digits.
NUMBER = re.compile(r"[0-9]+(?:\.[0-9]+)*")

#: What follows a release number when the whole is a pre-release of it: the PEP 440
#: spelling that a Python file name has (rc1, a1, b1), and the suffix of a tag (-rc.1,
#: -alpha.1, -beta.1).
PRE_RELEASE_SUFFIX = re.compile(r"(?:a|b|rc)[0-9]|-(?:alpha|beta|rc)\.")

#: A letter or a digit: what stands before a release number that is part of a longer
#: word.
WORD_CHARACTER = re.compile(r"[0-9A-Za-z]")

#: Each place of the section that names the version of the release, with {v} where
#: the version stands. Each is one place on the page today, and a test reads the page
#: to see that it still is.
SPOTS = (
    ("the sentence that says what the version stands for", "and `{v}`"),
    ("the gh api line", "releases/tags/v{v} --jq .immutable"),
    (
        "the node line",
        "api.github.com/repos/awslabs/constructs-for-quicksight/releases/tags/v{v}",
    ),
    ("the tarball of @cfq/core", "<release>/cfq-core-{v}.tgz"),
    ("the tarball of @cfq/cdk", "<release>/cfq-cdk-{v}.tgz"),
    ("the tag of the Python commands", "tag=v{v}"),
    ("the version of the Python commands", "version={v}"),
    (
        "the Maven install of cfq-core",
        "-Dfile=cfq-core-{v}.jar -DpomFile=cfq-core-{v}.pom",
    ),
    (
        "the Maven install of cfq-cdk",
        "-Dfile=cfq-cdk-{v}.jar -DpomFile=cfq-cdk-{v}.pom",
    ),
    ("the NuGet package Cfq.Core", 'Include="Cfq.Core" Version="{v}"'),
    ("the NuGet package Cfq.Cdk", 'Include="Cfq.Cdk" Version="{v}"'),
)

#: The pre-release spellings the install page uses as examples inside its Release
#: section: a tag, the Python spelling of its version, and the version of the tag.
#: None names a release of the page, so none may change.
PRERELEASE = ("v1.1.0-rc.1", "1.1.0rc1", "1.1.0-rc.1")


def read_page(page: str) -> str:
    return PAGES[page].read_text(encoding="utf-8")


def stub_page(src_uri: str) -> types.SimpleNamespace:
    return types.SimpleNamespace(file=types.SimpleNamespace(src_uri=src_uri))


def run_hook(
    markdown: str, version: str | None = BUILDING, src_uri: str = INSTALL_PAGE
) -> str:
    """What mkdocs gets back from the hook for a page of docs_dir built as `version`."""
    config = {"extra": {"docs_version": version}}
    return hook.on_page_markdown(
        markdown, page=stub_page(src_uri), config=config, files=[]
    )


def page_of(*lines: str) -> str:
    return "\n".join(lines) + "\n"


def release_section(*lines: str) -> str:
    """A page whose one section is the Release section, holding these lines."""
    return page_of("# Install", "", HEADING, "", *lines)


def read_lines(text: str) -> list[tuple[int, int, str, str]]:
    """Each line of `text` as (start, end, kind, inner): `end` is the offset after its
    line feed, the kind is "fence" for a line that opens or closes a code block, "code"
    for a line between its fences, and "text" for any other, and `inner` is the line
    without the marks of the quote that holds it (as it stands in a block that no quote
    holds).

    A block closes at a fence of its own character that is at least as long as the one
    that opened it and holds nothing else, as test/support/markdown.ts reads it, and a
    block that is never closed runs to the end of the text. A fence behind the marks of
    a block quote opens a block of the quote, which ends at its closing fence or at the
    first line that is not a quote line, a blank one included, as
    docs-site/docs_checks.py reads it. A line of a block that no quote holds is its own
    text, whatever it starts with. This is not the hook's code, so a mistake of the hook
    is not a mistake of the test too.
    """
    lines: list[tuple[int, int, str, str]] = []
    #: The open block: its fence character, the length of its fence, and whether a
    #: quote holds it.
    block: tuple[str, int, bool] | None = None
    start = 0
    for line in text.split("\n"):
        end = start + len(line) + 1
        marks = QUOTE_MARKS.match(line)
        if block is not None and block[2] and marks is None:
            block = None
        # A line outside every block, or in a block that a quote holds, is read without
        # its quote marks; a line of any other block is read as it stands.
        inner = (
            line[marks.end() :]
            if marks is not None and (block is None or block[2])
            else line
        )
        fence = FENCE_LINE.match(inner)
        if block is None:
            kind = "text"
            if fence is not None:
                kind = "fence"
                block = (fence["mark"][0], len(fence["mark"]), marks is not None)
        elif (
            fence is not None
            and fence["mark"][0] == block[0]
            and len(fence["mark"]) >= block[1]
            and fence["rest"].strip() == ""
        ):
            block, kind = None, "fence"
        else:
            kind = "code"
        lines.append((start, end, kind, inner))
        start = end
    return lines


def code_spans(text: str) -> list[tuple[int, int]]:
    """The offsets of the lines between the fences of each code block of `text`: from
    the start of its first line to the end of its last, the line feed included."""
    spans: list[tuple[int, int]] = []
    for start, end, kind, _ in read_lines(text):
        if kind != "code":
            continue
        if spans and spans[-1][1] == start:
            spans[-1] = (spans[-1][0], end)
        else:
            spans.append((start, end))
    return [(start, min(end, len(text))) for start, end in spans]


def section_span(text: str, heading: str = HEADING) -> tuple[int, int]:
    """The offsets of the section of `heading`, the Release section unless another is
    named: from its heading line to the next `## ` heading that stands outside a code
    block, as test/release-channel.test.ts reads a section (a line in a block is code,
    and never a heading). This is not the hook's code, so a mistake of the hook is not
    a mistake of the test too.
    """
    start = None
    for begin, end, kind, _ in read_lines(text):
        if kind != "text":
            continue
        line = text[begin : end - 1]
        if start is None:
            if line == heading:
                start = begin
        elif line.startswith("## "):
            return start, begin
    if start is None:
        raise AssertionError(f"the page has no heading {heading!r}")
    return start, len(text)


def section_of(text: str) -> str:
    start, end = section_span(text)
    return text[start:end]


def floor_cells(text: str) -> list[tuple[tuple[int, int], tuple[int, int], str]]:
    """The floor cells of the Requirements table of `text`, in order, each as the
    offsets of the version of the Release that it names, the offsets of the floor of
    that Release, and the range of its checkout: a table row of that section that says
    "`X` in a checkout" and "`Y` in the Release `vN`" (FLOOR_CELL). A row in a code
    block, a row of another section and text that is no row are none. This is not the
    hook's code, so a mistake of the hook is not a mistake of the test too.
    """
    start, end = section_span(text, REQUIREMENTS)
    cells = []
    for begin, after, kind, _ in read_lines(text):
        if kind != "text" or not start <= begin < end:
            continue
        found = FLOOR_CELL.match(text[begin : after - 1])
        if found is not None:
            cells.append(
                (
                    (begin + found.start("release"), begin + found.end("release")),
                    (begin + found.start("floor"), begin + found.end("floor")),
                    found.group("checkout"),
                )
            )
    return cells


def requirements_outside_floors(text: str) -> str:
    """The Requirements section of `text` without the Release and the floor of each
    floor cell: the rest of the table, the lists of packages among it, which the hook
    leaves as it is."""
    start, end = section_span(text, REQUIREMENTS)
    kept, at = [], start
    for release, floor, _ in floor_cells(text):
        for first, last in sorted((release, floor)):
            kept.append(text[at:first])
            at = last
    kept.append(text[at:end])
    return "".join(kept)


def scope_spans(text: str) -> list[tuple[int, int]]:
    """The offsets of what the hook rewrites: the lines between the fences of each
    code block of the Release section, the version of the sentence that says what it
    stands for, and the Release and the floor of that Release in each floor cell of
    the Requirements table. Read without the hook."""
    start, _ = section_span(text)
    section = section_of(text)
    spans = [(start + first, start + last) for first, last in code_spans(section)]
    spans += [
        (start + found.start(1), start + found.end(1))
        for found in STANDS_FOR.finditer(section)
    ]
    for release, floor, _ in floor_cells(text):
        spans += [release, floor]
    return sorted(spans)


def inside(text: str) -> str:
    return "".join(text[start:end] for start, end in scope_spans(text))


def outside(text: str) -> str:
    kept, at = [], 0
    for start, end in scope_spans(text):
        kept.append(text[at:start])
        at = end
    kept.append(text[at:])
    return "".join(kept)


def lines_inside(text: str) -> set[int]:
    """The numbers, from 0, of the lines that hold a place the hook rewrites."""
    spans = scope_spans(text)
    numbers, offset = set(), 0
    for number, line in enumerate(text.split("\n")):
        after = offset + len(line) + 1
        if any(offset < end and start < after for start, end in spans):
            numbers.add(number)
        offset = after
    return numbers


def release_spans(text: str, release: str) -> list[tuple[int, int]]:
    """The offsets of each place in `text` where `release` is a whole token: the digits
    of X.Y.Z, with the `v` of a tag left out.

    This is what the hook says it does, in the words of its docstring, read by another
    route than its pattern. A token is whole when it is the one number that its digits
    and dots make (so 1.0.0.1, 11.0.0, 2.1.0.0 and 1.0.00 are other numbers), when no
    letter or digit stands before it (x1.0.0), or before the `v` that makes it a tag,
    and when no pre-release suffix follows it (1.0.0rc1, v1.0.0-rc.1). A dot before it
    is no obstacle by itself: the dots of Cfq.Core.1.0.0.nupkg separate words, and a dot
    that follows a digit would have made the number a longer one already.
    """
    spans = []
    for number in NUMBER.finditer(text):
        if number.group() != release:
            continue
        at = number.start()
        if at and text[at - 1] == "v":
            at -= 1
        if at and WORD_CHARACTER.match(text[at - 1]):
            continue
        if PRE_RELEASE_SUFFIX.match(text, number.end()):
            continue
        spans.append(number.span())
    return spans


def set_release(text: str, old: str, new: str) -> str:
    """`text` with each whole token that is the release `old` set to `new`, the `v` of a
    tag kept."""
    pieces, at = [], 0
    for start, end in release_spans(text, old):
        pieces += [text[at:start], new]
        at = end
    pieces.append(text[at:])
    return "".join(pieces)


def lines_naming(text: str, release: str) -> list[str]:
    """The lines of what the hook rewrites that still name `release` as a whole token.
    Each place is read on its own, so the end of one is not the start of the next."""
    return [
        line
        for start, end in scope_spans(text)
        for line in text[start:end].split("\n")
        if release_spans(line, release)
    ]


def status_version(text: str) -> str:
    """The version the status sentence of "Package identifiers" names."""
    found = STATUS.search(text)
    if found is None:
        raise AssertionError(f"docs/install.md has no sentence like {STATUS.pattern!r}")
    return found.group(1)


def tag_lines(text: str) -> list[str]:
    """The version of each tag line of the code blocks of `text`, in order. A line of a
    block that a quote holds is read without its quote marks, and a line of a block that
    no quote holds as it stands; a line outside every block is no tag line. This is not
    the hook's code, so a mistake of the hook is not a mistake of the test too."""
    return [
        found.group(1)
        for _, _, kind, inner in read_lines(text)
        if kind == "code" and (found := TAG_LINE.fullmatch(inner))
    ]


def previous_release(text: str) -> str:
    """The release the commands of the Release section are at: the version of the tag
    line of the section, and never the status sentence, which says what the packages
    are at and is the new version on the commit that raises it."""
    found = tag_lines(section_of(text))
    if len(found) != 1:
        raise AssertionError(f"the section has {len(found)} tag lines, and needs 1")
    return found[0]


def page_at(source: str, status: str, released: str) -> str:
    """`source` in another state of a release: the status sentence at `status`, the
    places of the Release section that the hook rewrites at `released`, and, when that
    is another release than the one the commands are at, the floor cells of the
    Requirements table naming `released`, each with the range of its checkout for the
    floor of that Release. Everything else is the real page's own, the prose that the
    hook leaves alone among it."""
    old = previous_release(source)
    found = STATUS.search(source)
    if found is None:
        raise AssertionError(f"docs/install.md has no sentence like {STATUS.pattern!r}")
    text = source[: found.start(1)] + status + source[found.end(1) :]
    floors = {floor: checkout for _, floor, checkout in floor_cells(text)}
    parts, at = [], 0
    for start, end in scope_spans(text):
        parts.append(text[at:start])
        if (start, end) in floors and released != old:
            parts.append(floors[(start, end)])
        else:
            parts.append(set_release(text[start:end], old, released))
        at = end
    parts.append(text[at:])
    return "".join(parts)


def changed_and_named(source: str, built: str, old: str) -> tuple[list[int], list[int]]:
    """The numbers, from 0, of the lines the hook changed, and of the lines that hold a
    place it rewrites and name `old` as a whole token (a longer number, a word that
    ends in it and a pre-release of it name no release)."""
    in_scope = lines_inside(source)
    source_lines, built_lines = source.split("\n"), built.split("\n")
    changed = [
        number
        for number, (was, now) in enumerate(zip(source_lines, built_lines))
        if was != now
    ]
    named = [
        number
        for number, line in enumerate(source_lines)
        if number in in_scope and release_spans(line, old)
    ]
    return changed, named


class ReleaseBuild(unittest.TestCase):
    """A release build of the real page: the places the hook rewrites name the release
    being built."""

    source: str
    old: str
    built: str

    @classmethod
    def setUpClass(cls) -> None:
        cls.source = read_page(INSTALL_PAGE)
        cls.old = previous_release(cls.source)
        if cls.old in (BUILDING, LATER):
            raise AssertionError(
                f"docs/{INSTALL_PAGE} names {cls.old} itself, so it cannot stand in "
                "for a new version"
            )
        cls.built = run_hook(cls.source)

    def test_each_place_that_names_the_version_names_the_release_being_built(
        self,
    ) -> None:
        before = section_of(self.source)
        after = section_of(self.built)
        for place, template in SPOTS:
            with self.subTest(place=place):
                was = template.format(v=self.old)
                now = template.format(v=BUILDING)
                self.assertEqual(before.count(was), 1, f"{was!r} is not one place")
                self.assertEqual(after.count(now), 1, f"{now!r} is not in the page")
                self.assertEqual(after.count(was), 0, f"{was!r} is left in the page")

    def test_no_other_trace_of_the_old_version_is_left_in_the_places_the_hook_sets(
        self,
    ) -> None:
        # A trace is a whole token, X.Y.Z or vX.Y.Z: a pre-release example, a longer
        # number and a word that ends in the version are none. The places are the
        # commands, the sentence and the Release that each floor cell names.
        self.assertEqual(
            lines_naming(self.built, self.old),
            [],
            f"{self.old} is left in the commands, the sentence or a floor cell",
        )

    def test_pre_release_spellings_come_through_as_written(self) -> None:
        before = section_of(self.source)
        after = section_of(self.built)
        for example in PRERELEASE:
            with self.subTest(example=example):
                self.assertGreater(
                    before.count(example), 0, f"the page no longer uses {example}"
                )
                self.assertEqual(after.count(example), before.count(example))
        # A line that names a pre-release and no release stays the very same line.
        source_lines, built_lines = self.source.split("\n"), self.built.split("\n")
        self.assertEqual(len(built_lines), len(source_lines))
        for number, (was, now) in enumerate(zip(source_lines, built_lines), start=1):
            names_example = any(example in was for example in PRERELEASE)
            if names_example and not release_spans(was, self.old):
                self.assertEqual(now, was, f"line {number} names no release")

    def test_the_rest_of_the_page_is_what_it_was(self) -> None:
        # The requirement ranges, which look like versions (test/release-channel.test.ts
        # holds them to the peer ranges of the packages), the status sentence, the
        # checkout half and the prose of the section itself are among the rest: the
        # commands and the one sentence are all the hook sets.
        self.assertEqual(outside(self.built), outside(self.source))
        self.assertNotEqual(inside(self.built), inside(self.source))

    def test_each_floor_cell_names_the_release_being_built_and_the_checkout_floor(
        self,
    ) -> None:
        # The Requirements table has a floor cell for each of its two dependencies, and
        # each names the release that the commands are at. The hook sets that Release to
        # the release being built and the floor of that Release to the range of the
        # checkout, which in the tree of a tag is the range of the release. The rest of
        # the table, the lists of packages in the cells among it, is what it was.
        before, after = floor_cells(self.source), floor_cells(self.built)
        self.assertEqual(len(before), 2, "the table has no two floor cells")
        self.assertEqual(len(after), 2)
        for (was, _, checkout), (now, floor, kept) in zip(before, after):
            self.assertEqual(self.source[slice(*was)], self.old)
            self.assertEqual(self.built[slice(*now)], BUILDING)
            self.assertEqual(self.built[slice(*floor)], checkout)
            self.assertEqual(kept, checkout)
        self.assertEqual(
            requirements_outside_floors(self.built),
            requirements_outside_floors(self.source),
        )

    def test_a_line_changes_when_it_holds_a_place_the_hook_sets_and_names_the_version(
        self,
    ) -> None:
        # A line of a code block of the section that names the release is set with the
        # rest, and so is a floor cell, and no other line is: a tool's version in the
        # prose, such as the .NET SDK, stays what it is.
        self.assertEqual(len(self.built.split("\n")), len(self.source.split("\n")))
        changed, named = changed_and_named(self.source, self.built, self.old)
        self.assertTrue(named, "no command, sentence or floor cell names the version")
        self.assertEqual(
            changed,
            named,
            "the lines that changed (from 0) are not the lines that name the version",
        )


class ReleaseCycle(unittest.TestCase):
    """The real page in each state of a release, made by moving its versions and the
    floors of its Requirements cells.

    ReleaseBuild reads the page as the repository has it, which is one of these states
    whichever the repository is in today, so each state is held here, one by one. The
    commit that is tagged is the first of them, and it is the one that was red when
    the release the commands are at was taken from the status sentence.
    """

    source: str
    old: str

    @classmethod
    def setUpClass(cls) -> None:
        cls.source = read_page(INSTALL_PAGE)
        cls.old = previous_release(cls.source)
        if cls.old in (BUILDING, LATER):
            raise AssertionError(
                f"docs/{INSTALL_PAGE} names {cls.old} itself, so it cannot stand in "
                "for a new version"
            )

    def test_the_commit_that_raises_the_version_leaves_the_commands_at_the_old_release(
        self,
    ) -> None:
        commit = page_at(self.source, status=BUILDING, released=self.old)
        self.assertEqual(status_version(commit), BUILDING)
        self.assertEqual(previous_release(commit), self.old)
        built = run_hook(commit, BUILDING)
        # The commands follow the release being built, the status sentence stays where
        # the commit put it, and the built page names that one version.
        self.assertEqual(built, page_at(commit, status=BUILDING, released=BUILDING))
        self.assertEqual(status_version(built), BUILDING)
        self.assertEqual(previous_release(built), BUILDING)
        self.assertNotEqual(built, commit)
        self.assertEqual(outside(built), outside(commit))

    def test_a_pre_release_version_commit_is_read_and_its_commands_are_set(
        self,
    ) -> None:
        pre_release = f"{BUILDING}-rc.1"
        commit = page_at(self.source, status=pre_release, released=self.old)
        # The status sentence names a version that is not X.Y.Z, and it is read as one.
        self.assertEqual(status_version(commit), pre_release)
        self.assertEqual(previous_release(commit), self.old)
        # No docs are built for a pre-release. For a release, the hook sets the
        # commands and leaves the status sentence at its pre-release.
        self.assertEqual(run_hook(commit, pre_release), commit)
        built = run_hook(commit, BUILDING)
        self.assertEqual(built, page_at(commit, status=pre_release, released=BUILDING))
        self.assertEqual(status_version(built), pre_release)

    def test_the_commit_that_records_the_release_has_status_and_commands_at_it(
        self,
    ) -> None:
        commit = page_at(self.source, status=BUILDING, released=BUILDING)
        self.assertEqual(status_version(commit), BUILDING)
        self.assertEqual(previous_release(commit), BUILDING)
        # A build of the release the commands are at has nothing to set. A later
        # release moves the commands and the sentence with them, and nothing else.
        self.assertEqual(run_hook(commit, BUILDING), commit)
        built = run_hook(commit, LATER)
        self.assertEqual(built, page_at(commit, status=BUILDING, released=LATER))
        self.assertEqual(outside(built), outside(commit))


class NotARelease(unittest.TestCase):
    """A build that is not a release returns each page as it is."""

    pages: list[tuple[str, str]]

    @classmethod
    def setUpClass(cls) -> None:
        cls.pages = [(page, read_page(page)) for page in PAGES]

    def test_a_main_build_and_a_plain_build_return_each_page_as_it_is(self) -> None:
        for page, source in self.pages:
            for version in ("main", ""):
                with self.subTest(page=page, version=version):
                    self.assertEqual(run_hook(source, version, page), source)

    def test_any_other_version_returns_each_page_as_it_is(self) -> None:
        for page, source in self.pages:
            for version in (
                "latest",
                "v2.3.4",
                "2.3",
                "2.3.4.5",
                "2.3.4-rc.1",
                "2.3.4rc1",
                "2.3.4\n",
                " 2.3.4",
            ):
                with self.subTest(page=page, version=version):
                    self.assertEqual(run_hook(source, version, page), source)

    def test_a_config_without_a_version_returns_each_page_as_it_is(self) -> None:
        for page, source in self.pages:
            for config in (
                {},
                {"extra": None},
                {"extra": {}},
                {"extra": {"docs_version": None}},
            ):
                with self.subTest(page=page, config=config):
                    built = hook.on_page_markdown(
                        source, page=stub_page(page), config=config, files=[]
                    )
                    self.assertEqual(built, source)


class OtherPages(unittest.TestCase):
    #: Pages the hook does not rewrite: others, nested ones, the names of the install
    #: page that differ in directory or in case, and the limitations page, whose
    #: sentence the commit that raises the version moves, so that the tree of a tag
    #: already names its version.
    OTHERS = (
        "quickstart.md",
        "index.md",
        "limitations.md",
        "reference/install.md",
        "reference/limitations.md",
        "install/index.md",
        "limitations/index.md",
        "Install.md",
        "Limitations.md",
    )

    def test_a_page_the_hook_does_not_rewrite_is_returned_as_it_is(self) -> None:
        # The bytes of the real pages, so that the page, not its text, decides.
        for page in PAGES:
            source = read_page(page)
            for src_uri in self.OTHERS:
                with self.subTest(bytes_of=page, src_uri=src_uri):
                    self.assertEqual(run_hook(source, BUILDING, src_uri), source)

    def test_the_limitations_bytes_under_the_name_of_the_install_page_are_unchanged(
        self,
    ) -> None:
        # The limitations page has none of the headings of the install page, so the
        # hook finds no section in it.
        source = read_page(LIMITATIONS_PAGE)
        self.assertEqual(run_hook(source, BUILDING, INSTALL_PAGE), source)


class Reader(unittest.TestCase):
    """What the tests read of a page by themselves, on text that is not the real page:
    which lines are code, which lines are tag lines, where the section ends, and which
    numbers name a release. The tests of the real page are no better than this reading,
    so it is held here."""

    @staticmethod
    def code_of(text: str) -> list[str]:
        return [text[start:end] for start, end in code_spans(text)]

    def test_a_heading_inside_a_code_block_does_not_end_the_section(self) -> None:
        text = release_section(
            "```bash",
            "## a comment of the code, no heading",
            "```",
            "",
            "## Another section",
            "",
            "text",
        )
        start, end = section_span(text)
        self.assertEqual(text[start:].split("\n")[0], HEADING)
        self.assertEqual(text[end:], page_of("## Another section", "", "text"))

    def test_a_closing_fence_is_at_least_as_long_as_the_opening_one(self) -> None:
        # The line of three backticks is inside the block; the line of five closes it.
        text = page_of("````bash", "```", "tag=v1.0.0", "`````", "after")
        self.assertEqual(self.code_of(text), ["```\ntag=v1.0.0\n"])

    def test_a_block_that_is_never_closed_runs_to_the_end_of_the_text(self) -> None:
        text = page_of("```bash", "tag=v1.0.0", "## not a heading")
        self.assertEqual(self.code_of(text), ["tag=v1.0.0\n## not a heading\n"])

    def test_a_fence_in_a_block_quote_is_a_block_that_ends_with_its_quote(self) -> None:
        text = page_of(
            "> ```bash",
            "> one",
            ">",
            "> two",
            "> ```",
            "> prose of the quote",
            "",
            "> ```bash",
            "> three",
            "",
            "four",
        )
        # The first block ends at its closing fence, the second where its quote ends, at
        # the blank line, and the lines after that are no code.
        self.assertEqual(self.code_of(text), ["> one\n>\n> two\n", "> three\n"])

    def test_a_quote_mark_in_a_block_that_no_quote_holds_is_its_own_text(self) -> None:
        text = page_of("```bash", "> ```", "tag=v1.0.0", "```", "after")
        self.assertEqual(self.code_of(text), ["> ```\ntag=v1.0.0\n"])

    def test_a_quote_holds_a_fence_in_each_shape_that_a_quote_takes(self) -> None:
        # The shapes that the hook is held to in Parts, read here by the tests' own
        # reader: the one code line of each text is the line that the block holds, and
        # the line of the same quote after the closing fence is the quote's own text.
        for name, marks, opener, closer in (
            ("backticks", "> ", "```bash", "```"),
            ("tildes", "> ", "~~~bash", "~~~"),
            ("a closing fence longer than the opening one", "> ", "```bash", "`````"),
            ("marks with no space after them", ">", "```bash", "```"),
            ("a quote in a quote", "> > ", "```bash", "```"),
            ("an indented quote", "   > ", "```bash", "```"),
            ("a quote in a list item, four spaces in", "    > ", "```bash", "```"),
        ):
            with self.subTest(fence=name):
                text = page_of(
                    f"{marks}{opener}",
                    f"{marks}one",
                    f"{marks}{closer}",
                    f"{marks}after",
                )
                self.assertEqual(self.code_of(text), [f"{marks}one\n"])

    def test_a_quote_in_a_list_item_holds_its_fence_as_any_other_quote_does(
        self,
    ) -> None:
        # The quote of a note in a numbered step stands four spaces in, as its fence
        # does.
        text = page_of(
            "1. A step:",
            "",
            "    > ```bash",
            "    > one",
            "    > ```",
            "    > prose of the quote",
            "",
            "2. Another step.",
        )
        self.assertEqual(self.code_of(text), ["    > one\n"])

    def test_a_tag_line_is_read_behind_the_marks_of_the_quote_that_holds_its_block(
        self,
    ) -> None:
        text = page_of(
            "```bash",
            "tag=v1.0.0",
            "```",
            "",
            "> ```bash",
            "> tag=v0.9.0",
            "> ```",
            "",
            "```bash",
            "> tag=v0.8.0",
            "```",
            "",
            "> tag=v0.7.0",
            "tag=v0.6.0",
        )
        # The line of the block of the quote counts, behind its marks. The line of a
        # block that no quote holds is its own text, marks included, so it is no tag
        # line, and a line outside every block is none either.
        self.assertEqual(tag_lines(text), ["1.0.0", "0.9.0"])
        quoted = release_section("> ```bash", "> tag=v1.0.0", "> ```")
        self.assertEqual(previous_release(quoted), "1.0.0")
        # Two tag lines of two releases, one behind quote marks, are no one release.
        two = release_section(
            "```bash", "tag=v1.0.0", "```", "", "> ```bash", "> tag=v0.9.0", "> ```"
        )
        with self.assertRaises(AssertionError):
            previous_release(two)

    def test_a_release_is_found_where_it_stands_as_a_whole_token(self) -> None:
        text = "a 1.0.0 b v1.0.0 c Cfq.Core.1.0.0.nupkg d 1.0.0.1 e 1.0.0rc1"
        self.assertEqual(
            [text[start:end] for start, end in release_spans(text, "1.0.0")],
            ["1.0.0", "1.0.0", "1.0.0"],
        )
        self.assertEqual(
            set_release(text, "1.0.0", "X"),
            "a X b vX c Cfq.Core.X.nupkg d 1.0.0.1 e 1.0.0rc1",
        )

    def test_a_floor_cell_is_a_row_of_the_requirements_section_in_the_page_words(
        self,
    ) -> None:
        cell = "`^10.5.0` in a checkout and `^10.0.0` in the Release `v1.0.0`, a peer"
        text = page_of(
            "# Install",
            "",
            REQUIREMENTS,
            "",
            f"| `constructs` | {cell} |",
            "| `aws-cdk-lib` | `^2.278.0` in a checkout, for `@cfq/cdk`, and "
            "`^2.156.0` in the Release `v1.1.0` |",
            "| `ts-node` | `^10.9.0` in a checkout |",
            f"{cell} outside a table row.",
            "",
            "```md",
            f"| `x` | {cell} |",
            "```",
            "",
            "## Another section",
            "",
            f"| `y` | {cell} |",
        )
        # The two rows of the section, with the Release of each, its floor and the range
        # of its checkout: the row with no Release, the sentence that is no row, the row
        # in a code block and the row of another section are no cell.
        found = [
            (text[slice(*release)], text[slice(*floor)], checkout)
            for release, floor, checkout in floor_cells(text)
        ]
        self.assertEqual(
            found,
            [("1.0.0", "^10.0.0", "^10.5.0"), ("1.1.0", "^2.156.0", "^2.278.0")],
        )
        # What stands outside the two places of a cell is the rest of the table.
        small = page_of(
            REQUIREMENTS,
            "",
            "| `a` | `^1.0.0` in a checkout and `^0.9.0` in the Release `v0.9.0` |",
        )
        self.assertEqual(
            requirements_outside_floors(small),
            page_of(
                REQUIREMENTS,
                "",
                "| `a` | `^1.0.0` in a checkout and `` in the Release `v` |",
            ),
        )


class Parts(unittest.TestCase):
    """Where the section starts and ends, and what in it is rewritten, on Markdown that
    is not the real page."""

    def test_a_section_runs_from_its_heading_to_the_next_second_level_heading(
        self,
    ) -> None:
        def page(released: str) -> str:
            return page_of(
                "# Install",
                "",
                "Before: 1.0.0 and v1.0.0.",
                "",
                "```bash",
                "tag=v1.0.0",
                "```",
                "",
                HEADING,
                "",
                "```bash",
                f"tag=v{released}",
                "```",
                "",
                "### A subsection of the section",
                "",
                "```bash",
                "## a comment of the code, no heading",
                f"version={released}",
                "```",
                "",
                "## Another section",
                "",
                "```bash",
                "tag=v1.0.0",
                "```",
                "",
                "After: 1.0.0 and v1.0.0.",
            )

        # The blocks before and after the section keep their tag lines, and the tag
        # line of a block before it is no tag line of the section.
        self.assertEqual(run_hook(page("1.0.0")), page(BUILDING))

    def test_a_section_that_ends_the_page_with_no_final_newline_is_rewritten(
        self,
    ) -> None:
        source = f"{HEADING}\n\n```bash\ntag=v1.0.0\n```"
        expected = f"{HEADING}\n\n```bash\ntag=v{BUILDING}\n```"
        self.assertEqual(run_hook(source), expected)

    def test_a_page_without_the_heading_is_returned_as_it_is(self) -> None:
        # Each page holds a tag line and tokens that the hook would rewrite in the
        # section.
        commands = ("```bash", "tag=v1.0.0", "version=1.0.0", "```")
        for name, source in (
            ("an empty page", ""),
            ("no heading", page_of(*commands)),
            (
                "other headings",
                page_of("# Install", "", "## Requirements", "", *commands),
            ),
            (
                "the status heading alone",
                page_of(
                    "## Package identifiers",
                    "",
                    "Both are at",
                    "version 1.0.0 with stability `stable`.",
                    "",
                    *commands,
                ),
            ),
            (
                "another case",
                page_of("## install from a github release", "", *commands),
            ),
            (
                "a third-level heading",
                page_of(f"### {SECTION}", "", *commands),
            ),
            ("a longer heading", page_of(f"{HEADING} (draft)", "", *commands)),
            (
                "a heading in a code block",
                page_of("```", HEADING, "tag=v1.0.0", "version=1.0.0", "```"),
            ),
        ):
            with self.subTest(page=name):
                self.assertEqual(run_hook(source), source)

    def test_a_section_without_one_tag_line_of_a_release_is_returned_as_it_is(
        self,
    ) -> None:
        # The release the commands are at is the version of the tag line of the
        # section, and nothing else says it: a page with no such line, or with two that
        # disagree, is not guessed at.
        commands = ("```bash", "version=1.0.0", "```")
        for name, source in (
            ("no tag line", release_section(*commands)),
            (
                "a tag line that is not in a code block",
                release_section("tag=v1.0.0", "", *commands),
            ),
            (
                "a tag line of a pre-release",
                release_section("```bash", "tag=v1.0.0-rc.1", "version=1.0.0", "```"),
            ),
            (
                "a tag line that is not alone on its line",
                release_section(
                    "```bash", "tag=v1.0.0 # the release", "version=1.0.0", "```"
                ),
            ),
            (
                "two tag lines of two releases",
                release_section(
                    "```bash", "tag=v1.0.0", "tag=v1.0.1", "version=1.0.0", "```"
                ),
            ),
            (
                "a tag line of another section",
                page_of(
                    HEADING,
                    "",
                    *commands,
                    "",
                    "## Build the packages",
                    "",
                    "```bash",
                    "tag=v1.0.0",
                    "```",
                ),
            ),
            (
                "a tag line before the section",
                page_of("```bash", "tag=v1.0.0", "```", "", HEADING, "", *commands),
            ),
        ):
            with self.subTest(page=name):
                self.assertEqual(run_hook(source), source)
        # Two tag lines of one release are one release.
        twice = release_section(
            "```bash",
            "tag=v1.0.0",
            "```",
            "",
            "```bash",
            "tag=v1.0.0",
            "version=1.0.0",
            "```",
        )
        self.assertEqual(run_hook(twice), twice.replace("1.0.0", BUILDING))

    def test_the_sentence_of_the_commands_is_set_wherever_it_wraps_and_no_other_is(
        self,
    ) -> None:
        def page(sentence: str, released: str) -> str:
            return release_section(sentence, "", "```bash", f"tag=v{released}", "```")

        for sentence in (
            "and `1.0.0` stands for the version you downloaded.",
            "and `1.0.0`\nstands for the version you downloaded.",
            "and `1.0.0` stands\nfor the version you downloaded.",
            "and `1.0.0` stands for the\nversion you downloaded.",
        ):
            with self.subTest(sentence=sentence):
                self.assertEqual(
                    run_hook(page(sentence, "1.0.0")),
                    page(sentence.replace("1.0.0", BUILDING), BUILDING),
                )
        for kept in (
            "`1.0.0` stands for nothing in particular.",
            "1.0.0 stands for the version you downloaded.",
            "`11.0.0` stands for the version you downloaded.",
            "`1.0.0.1` stands for the version you downloaded.",
            "`1.0.0`\n\nstands for the version you downloaded.",
        ):
            with self.subTest(kept=kept):
                self.assertEqual(run_hook(page(kept, "1.0.0")), page(kept, BUILDING))

    def test_the_tag_line_may_stand_on_any_line_of_any_code_block_of_the_section(
        self,
    ) -> None:
        # It need not be the first line of a Python block: the section needs a tag line
        # in some code block, or several that name one release.
        source = release_section(
            "```sh", "echo hello", "tag=v1.0.0", "echo version=1.0.0", "```"
        )
        expected = release_section(
            "```sh", "echo hello", f"tag=v{BUILDING}", f"echo version={BUILDING}", "```"
        )
        self.assertEqual(run_hook(source), expected)

    def test_a_tag_line_may_stand_in_a_block_that_a_quote_holds(self) -> None:
        # It is read behind the quote marks, as every line of the block is: a section
        # whose one tag line is quoted is rewritten, and a quoted tag line of another
        # release makes the section as ambiguous as a plain one does. A line behind
        # marks in a block that no quote holds is its own text, and no tag line.
        quoted = release_section(
            "> ```bash", "> tag=v1.0.0", "> version=1.0.0", "> ```"
        )
        self.assertEqual(
            run_hook(quoted),
            release_section(
                "> ```bash", f"> tag=v{BUILDING}", f"> version={BUILDING}", "> ```"
            ),
        )
        two = release_section(
            "```bash",
            "tag=v1.0.0",
            "```",
            "",
            "> ```bash",
            "> tag=v0.9.0",
            "> version=1.0.0",
            "> ```",
        )
        self.assertEqual(run_hook(two), two)
        plain = release_section(
            "```bash", "tag=v1.0.0", "> tag=v0.9.0", "version=1.0.0", "```"
        )
        self.assertEqual(
            run_hook(plain),
            release_section(
                "```bash",
                f"tag=v{BUILDING}",
                "> tag=v0.9.0",
                f"version={BUILDING}",
                "```",
            ),
        )

    @staticmethod
    def quoted_page(released: str, prefix: str, opener: str, closer: str) -> str:
        """The section with a code block that a quote holds, after its plain block, and
        a line of prose that the same quote holds after the closing fence: it names
        1.0.0 whatever is built, so a block that the closing fence does not close sets
        it."""
        return release_section(
            "```bash",
            f"tag=v{released}",
            "```",
            "",
            f"{prefix}{opener}",
            f"{prefix}version={released}",
            f"{prefix}{closer}",
            f"{prefix}the quote goes on: version=1.0.0",
        )

    def test_a_fence_in_a_block_quote_is_a_code_block_of_the_section(self) -> None:
        # A command that a quote holds is a command like any other, and the page of a
        # release must not send its reader to the release before it. The real page has
        # no such block, so each one is planted.
        for name, prefix, opener, closer in (
            ("backticks", "> ", "```bash", "```"),
            ("tildes", "> ", "~~~bash", "~~~"),
            ("a closing fence longer than the opening one", "> ", "```bash", "`````"),
            ("marks with no space after them", ">", "```bash", "```"),
            ("a quote in a quote", "> > ", "```bash", "```"),
            ("an indented quote", "   > ", "```bash", "```"),
            ("a quote in a list item, four spaces in", "    > ", "```bash", "```"),
        ):
            with self.subTest(fence=name):
                self.assertEqual(
                    run_hook(self.quoted_page("1.0.0", prefix, opener, closer)),
                    self.quoted_page(BUILDING, prefix, opener, closer),
                )

    def test_a_fence_in_a_block_quote_ends_where_its_quote_ends(self) -> None:
        # The quote holds the block up to its closing fence, or up to the first line
        # that is no line of the quote, a blank one included. That line is read like any
        # other, and what follows is no code.
        def page(released: str, *after: str) -> str:
            return release_section(
                "```bash",
                f"tag=v{released}",
                "```",
                "",
                "> ```bash",
                f"> version={released}",
                *after,
            )

        for name, after in (
            ("a blank line", ("", "version=1.0.0")),
            ("a line that is no quote line", ("version=1.0.0",)),
            (
                "a heading, which ends the section too",
                ("## Another section", "", "```bash", "version=1.0.0", "```"),
            ),
        ):
            with self.subTest(end=name):
                self.assertEqual(
                    run_hook(page("1.0.0", *after)), page(BUILDING, *after)
                )

    def test_a_line_that_looks_like_a_quoted_fence_does_not_close_a_plain_block(
        self,
    ) -> None:
        # A block that no quote holds ends at a fence of its own, whatever its lines
        # start with, so the line after "> ```" is still in the block.
        def page(released: str) -> str:
            return release_section(
                "```bash",
                f"tag=v{released}",
                "> ```",
                f"version={released}",
                "```",
                "",
                "version=1.0.0",
            )

        self.assertEqual(run_hook(page("1.0.0")), page(BUILDING))

    def test_a_quote_that_holds_no_fence_is_prose(self) -> None:
        # Its lines look like commands and are none, so the hook sets neither.
        def page(released: str) -> str:
            return release_section(
                "```bash",
                f"tag=v{released}",
                "```",
                "",
                "> version=1.0.0 and v1.0.0 are named in a quote.",
            )

        self.assertEqual(run_hook(page("1.0.0")), page(BUILDING))


def floor_row(dependency: str, checkout: str, floor: str, release: str) -> str:
    """A row of the Requirements table as the install page writes it: the range of a
    checkout and the range of the Release `release`, each with the packages it is for.
    """
    return (
        f"| `{dependency}` | `{checkout}` in a checkout, a peer dependency of "
        f"`@cfq/core` and `@cfq/cdk`, and `{floor}` in the Release `v{release}`, "
        "a peer dependency of `@cfq/core` |"
    )


class FloorCells(unittest.TestCase):
    """What the hook makes of the floor cells of the Requirements table, on Markdown
    that is not the real page: in each table row of that form, the Release that the cell
    names is set to the release being built and the floor of that Release to the range
    of the checkout, and nothing else is. A cell says the Release that it names, so it
    stands on its own, with the commands of the page or without them."""

    @staticmethod
    def page(release: str, constructs: str, cdk: str) -> str:
        """A page whose Requirements section has the table of the install page, with
        the cell of each dependency naming `release` and the floors `constructs` and
        `cdk` for it, the ranges of its checkout as the page has them today, and after
        the table a sentence in the words of a cell, which is no table row."""
        return page_of(
            "# Install",
            "",
            REQUIREMENTS,
            "",
            "| What                   | Version |",
            "| ---------------------- | ------- |",
            "| Node                   | 22.13 or later (`.nvmrc` pins 22) |",
            floor_row("constructs", "^10.5.0", constructs, release),
            floor_row("aws-cdk-lib", "^2.278.0", cdk, release),
            "| Python, Java, .NET, Go | The toolchains of the languages |",
            "",
            "A cell reads `^10.5.0` in a checkout and "
            "`^10.0.0` in the Release `v1.0.0`.",
        )

    def test_a_release_build_sets_the_release_and_floor_of_each_cell_only(self) -> None:
        # The page has no section "Install from a GitHub Release". The other rows, the
        # lists of packages in the cells and the sentence after the table, which holds
        # the words of a cell, are as they were.
        source = self.page("1.0.0", "^10.0.0", "^2.156.0")
        expected = self.page(BUILDING, "^10.5.0", "^2.278.0")
        self.assertNotEqual(source, expected)
        self.assertEqual(run_hook(source), expected)

    def test_a_cell_that_names_the_release_being_built_is_kept(self) -> None:
        # The page of the commit that records a release names it, with the floors that
        # the changelog states for it, which need not be the ranges of the checkout.
        source = self.page(BUILDING, "^10.0.0", "^2.156.0")
        self.assertEqual(run_hook(source), source)

    def test_a_later_release_sets_a_cell_again(self) -> None:
        for name, constructs, cdk in (
            ("the floors are the ranges of the checkout", "^10.5.0", "^2.278.0"),
            ("the floors are older than the checkout", "^10.0.0", "^2.156.0"),
        ):
            with self.subTest(page=name):
                source = self.page(BUILDING, constructs, cdk)
                self.assertEqual(
                    run_hook(source, LATER), self.page(LATER, "^10.5.0", "^2.278.0")
                )

    def test_only_a_table_row_of_the_section_in_that_form_is_set(self) -> None:
        row = floor_row("constructs", "^10.5.0", "^10.0.0", "1.0.0")
        words = "`^10.5.0` in a checkout and `^10.0.0` in the Release `v1.0.0`."
        for name, source in (
            ("a row of another section", page_of("## Elsewhere", "", row)),
            (
                "a row of a section with a longer heading",
                page_of(f"{REQUIREMENTS} (draft)", "", row),
            ),
            ("a row of a third-level heading", page_of(f"#{REQUIREMENTS}", "", row)),
            ("a row in a code block", page_of(REQUIREMENTS, "", "```md", row, "```")),
            ("the words outside a table row", page_of(REQUIREMENTS, "", words)),
            (
                "a row with no Release",
                page_of(REQUIREMENTS, "", "| `ts-node` | `^10.9.0` in a checkout |"),
            ),
            (
                "a row of a pre-release",
                page_of(REQUIREMENTS, "", row.replace("v1.0.0", "v1.0.0-rc.1")),
            ),
        ):
            with self.subTest(page=name):
                self.assertEqual(run_hook(source), source)

    def test_the_cells_are_set_when_the_commands_are_not(self) -> None:
        # Each cell says the Release that it names, so a section whose tag lines name
        # two releases, and keeps its commands as written, has its cells set all the
        # same.
        commands = ("```bash", "tag=v1.0.0", "tag=v1.0.1", "version=1.0.0", "```")

        def page(release: str, constructs: str) -> str:
            return page_of(
                REQUIREMENTS,
                "",
                floor_row("constructs", "^10.5.0", constructs, release),
                "",
                HEADING,
                "",
                *commands,
            )

        self.assertEqual(run_hook(page("1.0.0", "^10.0.0")), page(BUILDING, "^10.5.0"))

    def test_the_rest_of_a_cell_and_its_padding_are_kept(self) -> None:
        def row(release: str, floor: str) -> str:
            return (
                "|   `constructs`   |   `^10.5.0` in a checkout for `@cfq/core`, and "
                f"`{floor}` in the Release `v{release}` for  `@cfq/core`; "
                "see `1.0.0`.   |"
            )

        self.assertEqual(
            run_hook(page_of(REQUIREMENTS, "", row("1.0.0", "^10.0.0"))),
            page_of(REQUIREMENTS, "", row(BUILDING, "^10.5.0")),
        )


class Tokens(unittest.TestCase):
    """What the hook makes of one line, inside a code block of the section and in its
    prose, when the tag line of the section says that the commands are at 1.0.0."""

    #: A line of a code block of the section and what the hook makes of it. A dot before
    #: the version is a separator, as in the names of the release assets of .NET
    #: (Cfq.Core.<version>.nupkg), unless a digit stands before the dot.
    REPLACED = (
        ("1.0.0", BUILDING),
        ("v1.0.0", f"v{BUILDING}"),
        ("tag=v1.0.0", f"tag=v{BUILDING}"),
        ("(1.0.0)", f"({BUILDING})"),
        ("`1.0.0`.", f"`{BUILDING}`."),
        ("cfq-core-1.0.0.tgz", f"cfq-core-{BUILDING}.tgz"),
        ("cfq_core-1.0.0-py3-none-any.whl", f"cfq_core-{BUILDING}-py3-none-any.whl"),
        ("x.1.0.0", f"x.{BUILDING}"),
        ("Cfq.Core.1.0.0.nupkg", f"Cfq.Core.{BUILDING}.nupkg"),
        ("Cfq.Cdk.1.0.0.nupkg", f"Cfq.Cdk.{BUILDING}.nupkg"),
    )

    #: A line of a code block of the section that the hook returns as it is: the tags
    #: that the release workflow accepts and the PEP 440 spelling of each, of the
    #: release the commands are at; a token that is the end of a longer word (x1.0.0,
    #: xv1.0.0, V1.0.0); a longer number that starts with the version (1.0.0.1, 1.0.00)
    #: or has it inside (2.1.0.0, 11.0.0), alone or in the name of a package file; and
    #: the name of a package file that is a pre-release. The digits of a longer number
    #: that a backtrack would otherwise take for a version (1.0.1 of 1.0.10rc1) are held
    #: in AT_1_0_1, in a section whose tag line says 1.0.1, and the pre-releases of
    #: 1.1.0, where the page takes its examples from, in AT_1_1_0, where the tag line
    #: says 1.1.0: under a tag line of 1.0.0 they hold no 1.0.0 for the hook to set.
    KEPT = (
        "x1.0.0",
        "xv1.0.0",
        "V1.0.0",
        "v1.0.0-rc.1",
        "1.0.0-alpha.2",
        "v1.0.0-beta.3",
        "1.0.0-beta.3",
        "1.0.0rc1",
        "1.0.0a2",
        "1.0.0b3",
        "1.0.0.1",
        "2.1.0.0",
        "1.0.00",
        "11.0.0",
        "1.0.1",
        "Cfq.Core.1.0.0-rc.1.nupkg",
        "Cfq.Core.1.0.0.1.nupkg",
        "Cfq.Core.2.1.0.0.nupkg",
    )

    #: A line of a code block of a section whose tag line says 1.0.1, and what the hook
    #: makes of it: 1.0.1 is the start of four longer numbers, and is none of them.
    AT_1_0_1 = (
        ("1.0.1", BUILDING),
        ("1.0.10rc1", "1.0.10rc1"),
        ("1.0.10", "1.0.10"),
        ("1.0.1.0", "1.0.1.0"),
        ("1.0.100", "1.0.100"),
    )

    #: A line of a code block of a section whose tag line says 1.1.0, which the hook
    #: returns as it is: a pre-release of that release, in each spelling of a tag and of
    #: a Python file name (PRERELEASE is the three that the page uses for its examples,
    #: all of 1.1.0). The page stands there once it is at 1.1.0, and a pre-release of
    #: the release the commands are at is no place that names that release.
    AT_1_1_0 = (
        "v1.1.0-rc.1",
        "1.1.0-rc.1",
        "1.1.0-alpha.2",
        "v1.1.0-beta.3",
        "1.1.0rc1",
        "1.1.0a2",
        "1.1.0b3",
    )

    #: Text of the prose of the section, as the real page has it, that the hook returns
    #: as it is: the example of a line from earlier instructions, which names the first
    #: release and which no release commit moves (it is the release the commands are
    #: at too, until the next release), and the version of the .NET SDK that package
    #: source mapping needs, which is a tool and not a release. Neither is in a code
    #: block.
    PAGE_PROSE = (
        "of the three without a URL, such as `cfq-core==1.0.0` from earlier "
        "instructions, is a lookup by\n"
        "name: delete it, because pip would look the name up on an index.",
        "Package source mapping needs the .NET SDK 6.0.100 or later (NuGet 6.0); older "
        "tooling ignores it.",
    )

    #: Prose of the same kind that is not on the page: a release named in prose, in
    #: each spelling of a token, is no command and no sentence of the hook's.
    OTHER_PROSE = (
        "Release 1.0.0, tag v1.0.0 and `1.0.0` are named here, and none is set.",
    )

    @staticmethod
    def in_a_block(line: str, release: str = "1.0.0") -> str:
        """The line as the hook returns it from inside a code block of a section whose
        tag line says `release`."""
        built = run_hook(release_section("```bash", f"tag=v{release}", line, "```"))
        return built.split("\n")[6]

    @staticmethod
    def in_the_prose(text: str) -> str:
        """The prose as the hook returns it from the section, which has a code block of
        its own with the tag line."""
        built = run_hook(release_section(text, "", "```bash", "tag=v1.0.0", "```"))
        return "\n".join(built.split("\n")[4 : 4 + len(text.split("\n"))])

    def test_a_version_token_is_replaced(self) -> None:
        for line, expected in self.REPLACED:
            with self.subTest(line=line):
                self.assertEqual(self.in_a_block(line), expected)

    def test_pre_release_spellings_and_longer_tokens_are_kept(self) -> None:
        for line in self.KEPT:
            with self.subTest(line=line):
                self.assertEqual(self.in_a_block(line), line)

    def test_a_longer_number_that_starts_with_the_release_is_kept(self) -> None:
        # The tag line says 1.0.1 here, so that the digits 1.0.1 are in each of these
        # lines. At 1.0.0 the line 1.0.10rc1 holds no 1.0.0, and the hook would keep it
        # whatever its pattern said.
        for line, expected in self.AT_1_0_1:
            with self.subTest(line=line):
                self.assertEqual(self.in_a_block(line, "1.0.1"), expected)

    def test_a_pre_release_of_the_release_the_commands_are_at_is_kept(self) -> None:
        # The tag line says 1.1.0 here, so that the version of each line is the one the
        # hook sets. Under a tag line of 1.0.0 these lines hold no 1.0.0, and the hook
        # would keep them whatever its pattern said.
        for line in self.AT_1_1_0:
            with self.subTest(line=line):
                self.assertEqual(self.in_a_block(line, "1.1.0"), line)

    def test_the_whole_token_reading_of_these_tests_agrees_with_every_row(self) -> None:
        # ReleaseBuild and ReleaseCycle find the places that name a release with
        # release_spans, and not with the pattern of the hook. Each row says in so many
        # words what the hook makes of a line, so it is held against that reading too.
        for line, expected in self.REPLACED:
            with self.subTest(line=line):
                self.assertEqual(set_release(line, "1.0.0", BUILDING), expected)
        for line in self.KEPT:
            with self.subTest(line=line):
                self.assertEqual(set_release(line, "1.0.0", BUILDING), line)
        for line, expected in self.AT_1_0_1:
            with self.subTest(line=line):
                self.assertEqual(set_release(line, "1.0.1", BUILDING), expected)
        for line in self.AT_1_1_0:
            with self.subTest(line=line):
                self.assertEqual(set_release(line, "1.1.0", BUILDING), line)

    def test_the_prose_of_the_section_is_kept_as_written(self) -> None:
        page = read_page(INSTALL_PAGE)
        for text in self.PAGE_PROSE:
            with self.subTest(text=text):
                # The very text of the page, so that a sentence that is reworded turns
                # this red until its row follows, and a row cannot outlive its sentence.
                self.assertIn(text, page)
                self.assertEqual(self.in_the_prose(text), text)
        for text in self.OTHER_PROSE:
            with self.subTest(text=text):
                self.assertEqual(self.in_the_prose(text), text)


class Wiring(unittest.TestCase):
    def test_mkdocs_yml_lists_the_hook_at_the_path_the_repository_keeps_it(
        self,
    ) -> None:
        # mkdocs runs the file that its entry names, from the directory of mkdocs.yml,
        # and load_hook() takes its file from that entry, so these tests hold the hook
        # that the build runs. An entry that is missing, or listed twice, fails there,
        # at import, before any test runs; what is left to hold is where it points.
        entries = [entry for entry in hook_entries() if Path(entry).name == HOOK_NAME]
        self.assertEqual(entries, [HOOK_ENTRY])


if __name__ == "__main__":
    unittest.main()
