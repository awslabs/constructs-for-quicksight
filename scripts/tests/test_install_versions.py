# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Tests of docs-site/hooks/install_versions.py: the commands of "Install from a
GitHub Release" in the install page name the release being built, and nothing else
changes.

A release tag keeps the previous release in the Release half of docs/install.md
(RELEASE.md, "After a release is published"), so the hook sets the version being built
in two places of it while the page is built: each line inside a code block of the
section "Install from a GitHub Release", and the one sentence that says what the
version in the commands stands for. These tests hand it the real page, read from the
repository, the way mkdocs calls it: on_page_markdown(markdown, page=..., config=...,
files=...). A heading that is renamed, a tag line that moves, or a sentence that moves
out of the places the hook rewrites turns a test red, where the hook alone would go on
without a word. The pages name another version after every release, so the version the
commands are at is read from the page, and the version being built is a stand-in that
neither names.

The page reads differently after each commit of a release. The commit that raises the
version, which a tag names, leaves the status sentence of "Package identifiers" at the
new version and the Release half at the previous release (a pre-release version does
the same, with its own spelling), and the commit that records the release brings the
Release half up to it. So the release the commands are at is read from the tag line of
the section and never from the status sentence, and the status sentence is held to
package.json in a test of its own. ReleaseCycle puts the real page in each of the three
states. The tests use the standard library only, so this file runs without the docs
tools. From the repository root:

    python3 -B -m unittest discover -s scripts/tests -p test_install_versions.py
"""

from __future__ import annotations

import importlib.util
import json
import re
import types
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
HOOK = REPO_ROOT / "docs-site" / "hooks" / "install_versions.py"
MKDOCS = REPO_ROOT / "mkdocs.yml"
CORE_PACKAGE_JSON = REPO_ROOT / "packages" / "core" / "package.json"
CDK_PACKAGE_JSON = REPO_ROOT / "packages" / "cdk" / "package.json"

#: The pages the tests read, as docs_dir names them, and their files. The hook
#: rewrites the install page alone: the limitations page is here to show that it comes
#: back as it is.
INSTALL_PAGE = "install.md"
LIMITATIONS_PAGE = "limitations.md"
PAGES = {
    INSTALL_PAGE: REPO_ROOT / "docs" / "install.md",
    LIMITATIONS_PAGE: REPO_ROOT / "docs" / "limitations.md",
}


def load_hook() -> types.ModuleType:
    """The hook, loaded by its path as docs_versions.py loads the redirects hook."""
    spec = importlib.util.spec_from_file_location("_cfq_install_versions_hook", HOOK)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {HOOK}")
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

#: The line of the Python block that sets the tag, alone on its line: the one place
#: that says which release the commands are at. test/release-channel.test.ts holds it
#: to the newest release (`tag=v${released}`).
TAG_LINE = re.compile(r"^tag=v([0-9]+\.[0-9]+\.[0-9]+)$", re.MULTILINE)

#: The sentence that says what the version in the commands stands for, with the
#: version as its one group. test/release-channel.test.ts reads the same sentence.
STANDS_FOR = re.compile(
    r"`([0-9]+\.[0-9]+\.[0-9]+)`\s+stands\s+for\s+the\s+version\s+you\s+downloaded"
)

#: A fenced code block, closed by the run of backticks or tildes that opened it, with
#: the lines between the fences as the group `body`.
FENCED = re.compile(
    r"^[ \t]*(?P<fence>`{3,}|~{3,})[^\n]*\n(?P<body>.*?)^[ \t]*(?P=fence)[ \t]*$",
    re.MULTILINE | re.DOTALL,
)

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


def package_version(path: Path) -> str:
    return json.loads(path.read_text(encoding="utf-8"))["version"]


def requirement_range_pins() -> tuple[str, str]:
    """The two requirement ranges that the requirements table of the install page
    names, spelled as the page spells them, in backticks: the peer ranges of @cfq/cdk
    for `constructs` and `aws-cdk-lib`. They are read from packages/cdk/package.json,
    so a commit that raises a floor moves the page and this test together, and the
    test does not keep a number that the page has left behind."""
    peers = json.loads(CDK_PACKAGE_JSON.read_text(encoding="utf-8"))["peerDependencies"]
    return (f"`{peers['constructs']}`", f"`{peers['aws-cdk-lib']}`")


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


def section_span(text: str) -> tuple[int, int]:
    """The offsets of the Release section: from its heading line to the next `## `
    heading, as test/release-channel.test.ts reads a section. This is not the hook's
    code, so a mistake of the hook is not a mistake of the test too.
    """
    at = text.find(f"\n{HEADING}\n")
    if at == -1:
        raise AssertionError(f"the page has no heading {HEADING!r}")
    start = at + 1
    end = text.find("\n## ", start)
    return start, len(text) if end == -1 else end + 1


def section_of(text: str) -> str:
    start, end = section_span(text)
    return text[start:end]


def scope_spans(text: str) -> list[tuple[int, int]]:
    """The offsets of what the hook rewrites: the lines between the fences of each
    code block of the Release section, and the version of the sentence that says what
    it stands for. Read without the hook."""
    start, _ = section_span(text)
    section = section_of(text)
    spans = [
        (start + found.start("body"), start + found.end("body"))
        for found in FENCED.finditer(section)
    ]
    spans += [
        (start + found.start(1), start + found.end(1))
        for found in STANDS_FOR.finditer(section)
    ]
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


def status_version(text: str) -> str:
    """The version the status sentence of "Package identifiers" names."""
    found = STATUS.search(text)
    if found is None:
        raise AssertionError(f"docs/install.md has no sentence like {STATUS.pattern!r}")
    return found.group(1)


def previous_release(text: str) -> str:
    """The release the commands of the Release section are at: the version of the tag
    line of the section, and never the status sentence, which says what the packages
    are at and is the new version on the commit that raises it."""
    found = TAG_LINE.findall(section_of(text))
    if len(found) != 1:
        raise AssertionError(f"the section has {len(found)} tag lines, and needs 1")
    return found[0]


def page_at(source: str, status: str, released: str) -> str:
    """`source` in another state of a release: the status sentence at `status`, and
    the places of the Release section that the hook rewrites at `released`.
    Everything else is the real page's own, the prose that the hook leaves alone
    among it."""
    old = previous_release(source)
    found = STATUS.search(source)
    if found is None:
        raise AssertionError(f"docs/install.md has no sentence like {STATUS.pattern!r}")
    text = source[: found.start(1)] + status + source[found.end(1) :]
    parts, at = [], 0
    for start, end in scope_spans(text):
        parts.append(text[at:start])
        parts.append(text[start:end].replace(old, released))
        at = end
    parts.append(text[at:])
    return "".join(parts)


def without_examples(text: str) -> str:
    for example in PRERELEASE:
        text = text.replace(example, "")
    return text


def changed_and_named(source: str, built: str, old: str) -> tuple[list[int], list[int]]:
    """The numbers, from 0, of the lines the hook changed, and of the lines that hold a
    place it rewrites and name `old` (the pre-release examples apart)."""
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
        if number in in_scope and old in without_examples(line)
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

    def test_no_other_trace_of_the_old_version_is_left_in_the_commands_or_sentence(
        self,
    ) -> None:
        left = without_examples(inside(self.built))
        for stale in (self.old, f"v{self.old}"):
            with self.subTest(stale=stale):
                self.assertNotIn(stale, left)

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
            if names_example and self.old not in without_examples(was):
                self.assertEqual(now, was, f"line {number} names no release")

    def test_the_requirement_ranges_are_not_versions_of_the_page(self) -> None:
        # They look like versions, and they are outside the section.
        for pin in requirement_range_pins():
            with self.subTest(pin=pin):
                self.assertEqual(self.source.count(pin), 1)
                self.assertEqual(self.built.count(pin), 1)

    def test_the_rest_of_the_page_is_what_it_was(self) -> None:
        # The status sentence, the checkout half and the prose of the section itself
        # are among the rest: the commands and the one sentence are all the hook sets.
        self.assertEqual(outside(self.built), outside(self.source))
        self.assertNotEqual(inside(self.built), inside(self.source))

    def test_a_line_changes_when_it_is_a_command_or_the_sentence_and_names_the_version(
        self,
    ) -> None:
        # A line of a code block of the section that names the release is set with the
        # rest, and no other line is: a tool's version in the prose, such as the .NET
        # SDK, stays what it is.
        self.assertEqual(len(self.built.split("\n")), len(self.source.split("\n")))
        changed, named = changed_and_named(self.source, self.built, self.old)
        self.assertTrue(named, "no command or sentence names the version")
        self.assertEqual(
            changed,
            named,
            "the lines that changed (from 0) are not the lines that name the version",
        )


class ReleaseCycle(unittest.TestCase):
    """The real page in each state of a release, made by moving its versions.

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


class Status(unittest.TestCase):
    """The status sentence of "Package identifiers" says which version the packages
    are at.

    The commit that raises the version moves it. The hook neither sets it nor reads the
    release of the commands from it, so it is held to the version in package.json here
    and to nothing else, and a pre-release version is a version like another.
    """

    def test_the_status_sentence_names_the_version_of_the_packages(self) -> None:
        version = package_version(CORE_PACKAGE_JSON)
        self.assertEqual(package_version(CDK_PACKAGE_JSON), version)
        self.assertEqual(status_version(read_page(INSTALL_PAGE)), version)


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


class Tokens(unittest.TestCase):
    """What the hook makes of one line, inside a code block of the section and in its
    prose, when the tag line of the section says that the commands are at 1.0.0."""

    #: A line of a code block of the section and what the hook makes of it.
    REPLACED = (
        ("1.0.0", BUILDING),
        ("v1.0.0", f"v{BUILDING}"),
        ("tag=v1.0.0", f"tag=v{BUILDING}"),
        ("(1.0.0)", f"({BUILDING})"),
        ("`1.0.0`.", f"`{BUILDING}`."),
        ("cfq-core-1.0.0.tgz", f"cfq-core-{BUILDING}.tgz"),
        ("cfq_core-1.0.0-py3-none-any.whl", f"cfq_core-{BUILDING}-py3-none-any.whl"),
    )

    #: A line of a code block of the section that the hook returns as it is: the tags
    #: that the release workflow accepts and the PEP 440 spelling of each, of the
    #: release the commands are at and of another; a token that is the end of a longer
    #: word or number; a longer number that starts with the version (1.0.0.1, 1.0.00)
    #: or has it inside (2.1.0.0, 11.0.0); and the digits of a longer number that a
    #: backtrack would otherwise take for a version (1.0.1 of 1.0.10rc1).
    KEPT = (
        "v1.1.0-rc.1",
        "1.1.0-alpha.2",
        "v1.1.0-beta.3",
        "1.1.0rc1",
        "1.1.0a2",
        "1.1.0b3",
        "1.0.10rc1",
        "x1.0.0",
        "x.1.0.0",
        "v1.0.0-rc.1",
        "1.0.0-alpha.2",
        "v1.0.0-beta.3",
        "1.0.0rc1",
        "1.0.0a2",
        "1.0.0b3",
        "1.0.0.1",
        "2.1.0.0",
        "1.0.00",
        "11.0.0",
        "1.0.1",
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
    def in_a_block(line: str) -> str:
        """The line as the hook returns it from inside a code block of the section."""
        built = run_hook(release_section("```bash", "tag=v1.0.0", line, "```"))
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
    def test_mkdocs_yml_lists_the_hook_and_the_file_is_there(self) -> None:
        lines = MKDOCS.read_text(encoding="utf-8").split("\n")
        listed = []
        for line in lines[lines.index("hooks:") + 1 :]:
            if line.startswith("  - "):
                listed.append(line[4:].strip())
            elif line.strip() and not line.startswith((" ", "#")):
                break
        self.assertIn("docs-site/hooks/install_versions.py", listed)
        self.assertTrue(HOOK.is_file())


if __name__ == "__main__":
    unittest.main()
