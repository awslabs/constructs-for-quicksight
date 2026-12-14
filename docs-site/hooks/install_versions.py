# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""mkdocs hook: make the Release half of docs/install.md name the release being built.

A release tag names the commit that raised the version, and that commit leaves the
Release half of docs/install.md at the previous release: the commands of "Install from
a GitHub Release", the sentence of that section that says what the version in them
stands for, and the Release that each floor cell of the Requirements table names, with
the floor that the cell gives for it. A page must not point at a Release that does not
exist yet, so a later commit, which reaches main only, updates them once the Release is
published (RELEASE.md, "After a release is published"). The site that mike builds from
the tag, and the latest/ copy of it, would then send a reader of 1.1.0 to the Release of
1.0.0, and give it the floors of that one. The source keeps that rule, and
test/release-channel.test.ts reads it as written; this rewrites the version while the
page is built.

When mike is publishing a release (extra.docs_version in mkdocs.yml, which is mike's
MIKE_DOCS_VERSION), the hook sets the previous release to the release being built in
three places of docs/install.md and nowhere else. The first two are each line inside a
fenced code block of the section "Install from a GitHub Release" (a fence in a block
quote, as in `> ```bash`, opens one too, and it ends at its closing fence or where its
quote ends), and the one sentence of that section that says "`X.Y.Z` stands for the
version you downloaded". The previous release of both is the version of the tag=vX.Y.Z
line of that section, which test/release-channel.test.ts holds to the newest release:
any line of any of its code blocks may be it, and the real page has it as the first
line of its Python block. Only a whole token that equals it is set: X.Y.Z, or vX.Y.Z
when it names a tag. A longer number (1.0.0.1), a pre-release (v1.0.0-rc.1, 1.0.0rc1)
and every number that is not the previous release, such as the .NET SDK 6.0.100 of the
NuGet notes, are left as written, and so is all the prose of the section, the
`cfq-core==1.0.0` of earlier instructions among it, which no release commit moves. A
dot before the version is a separator, as in the Cfq.Core.1.0.0.nupkg of the .NET
assets, unless a digit stands before the dot: 2.1.0.0 is one number.

The third place is each floor cell of the section "Requirements": a table row, outside
any code block, that gives the range of a checkout and the range of the Release that it
names, in the words of the page ("`^10.5.0` in a checkout, a peer dependency of
`@cfq/core`, and `^10.0.0` in the Release `v1.0.0`, a peer dependency of `@cfq/core`").
The hook sets the Release that the cell names to the release being built, and the floor
of that Release to the range of the checkout, which in the tree of a tag is the range of
that release. The rest of the row stands as written: the packages that each range is
for, the padding that lines up the table, and every version in a code span that is not
the Release that the cell names. A cell names its Release itself, so it does not wait
for the commands: it is set when the section of the commands is missing, or has no one
tag line. A cell that names the release being built is left as it is, because the commit
that records a release sets its floor from the changelog, and that need not be the range
of the checkout. A row that names a pre-release (v1.0.0-rc.1), or that gives only one of
the two ranges, is no cell.

The rest of the page, every other page, and every page of a main build and of a plain
build, which have no release to name, are returned as written. That includes the status
sentence of "Package identifiers" and the sentence of docs/limitations.md that say which
version the packages are at: the commit that raised the version already moved them
(RELEASE.md, "Before any publish", step 4), test/release-channel.test.ts holds them to
the version of the packages, and release.yml stops a tag whose package.json is at
another version, so in any tree that is built for a release they name the release being
built.

The hook reads extra.docs_version, as repo_links does, and no environment variable, and
it never logs, because the build is strict. A page that lacks the heading, or whose
section has no tag line, or tag lines of two different releases, keeps its commands and
its sentence as written; several tag lines that name one release are one release. A
heading that is renamed, a tag line that moves, or a floor cell whose words change turns
the rewrite of that place off, which scripts/tests/test_install_versions.py, fed the
real page, is there to notice.
"""

from __future__ import annotations

import re

#: A release version, as mike names it. Anything else (main, empty) builds the page as
#: written.
_RELEASE = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")

#: The one page the hook rewrites, as docs_dir names it, and the headings of the two
#: sections of it that hold what it sets: the commands, and the table of requirements.
#: A line of a code block is never a heading, whatever it starts with.
_PAGE = "install.md"
_SECTION = "## Install from a GitHub Release"
_REQUIREMENTS = "## Requirements"

#: A fence line, and the marks of a block quote that may start a line before one, after
#: any indentation: a quote in a list item stands four spaces in, as its fence does. A
#: fence behind quote marks opens a code block of the quote, which ends at its closing
#: fence or where its quote does. The fence reader of _kinds() stands with the same
#: rules in repo_links.py (rewrite) and api_reference.py (escape_empty_brackets): a
#: change to one is made in all three.
_FENCE = re.compile(r"^\s*(`{3,}|~{3,})")
_QUOTE = re.compile(r"^[ \t]*(?:>[ ]?)+")

#: A line of a code block of the section that says what release its commands are at:
#: tag=vX.Y.Z, alone on its line. Any line of any code block of the section may be one
#: (the real page has it as the first line of its Python block), and several that name
#: the same release stand for one release. A block that a quote holds is read without
#: its quote marks, so a tag line in it counts as well.
_TAG_LINE = re.compile(r"tag=v(?P<version>[0-9]+\.[0-9]+\.[0-9]+)")

#: A floor cell, a table row of the Requirements section in the words that the page
#: writes it in: the range of a checkout, whatever says which packages it is for, the
#: range of the Release that the row names, and that Release, as in "`^10.5.0` in a
#: checkout, a peer dependency of `@cfq/core`, and `^10.0.0` in the Release `v1.0.0`, a
#: peer dependency of `@cfq/core`". The groups are the range of the checkout, the range
#: of the Release and its version. A pre-release (v1.0.0-rc.1) is no version here, and a
#: row that gives one range only is no cell.
_FLOOR_CELL = re.compile(
    r"^[ \t]*\|[^|]*\|[ \t]*`(?P<checkout>[^`|]+)` in a checkout[^|]*?"
    r"`(?P<floor>[^`|]+)` in the Release `v(?P<release>[0-9]+\.[0-9]+\.[0-9]+)`"
)

#: What a line of the page is to the rewrite: a line of the section of the commands
#: outside its code blocks (its prose, and the fence lines themselves), a line between
#: the fences of one of its code blocks, a line of the Requirements section outside its
#: code blocks, which may be a floor cell, or a line of anything else.
_PROSE, _CODE, _FLOORS, _OTHER = "prose", "code", "floors", "other"

#: The gap between two words of a sentence: spaces, or the one line break at which the
#: Markdown was wrapped.
_GAP = r"(?:[ \t]+|[ \t]*\n[ \t]*)"

#: What follows the version in the sentence that says what it stands for.
_STANDS_FOR = _GAP.join(("stands", "for", "the", "version", "you", "downloaded"))


def _release(config) -> str | None:
    """The release being built, X.Y.Z, or None in a main build and in a plain build."""
    version = str((config.get("extra") or {}).get("docs_version") or "")
    return version if _RELEASE.fullmatch(version) else None


def _outside(heading: str, fence: re.Match[str] | None) -> str:
    """What a line is to the rewrite when no code block holds it, under the second-level
    heading `heading`: prose in the section of the commands (its fence lines too), a
    line that may be a floor cell in the Requirements section (a fence line of it is
    none), and anything else in any other section."""
    if heading == _SECTION:
        return _PROSE
    if heading == _REQUIREMENTS and fence is None:
        return _FLOORS
    return _OTHER


def _kinds(lines: list[str]) -> list[tuple[str, str]]:
    """What each line of the page is, and the text it is read as.

    The kind is _PROSE or _CODE in the section of the commands, _FLOORS in the
    Requirements section outside its code blocks, and _OTHER anywhere else, the code
    blocks of the Requirements section included. A section starts at its heading line
    and ends at the next line that starts with "## ", so a third-level heading stays
    inside it. A line inside a fenced code block is never a heading, however it starts,
    and a block that is never closed runs to the end of the page, as Markdown reads it.
    A fence behind the marks of a block quote (> ```bash) opens a code block of the
    quote, which ends at its closing fence or at the first line that is not a quote
    line, a blank one included; that line is then read like any other. In a block that
    no quote holds, a line that starts with quote marks is its own text, and closes
    nothing.

    The text of a line is the line without the quote marks that hold it, and as it
    stands anywhere else.
    """
    kinds: list[tuple[str, str]] = []
    #: The open block: its fence character, the length of its fence, and whether a quote
    #: holds it.
    fence: tuple[str, int, bool] | None = None
    #: The second-level heading that the page is under, as its line reads.
    heading = ""
    for line in lines:
        marks = _QUOTE.match(line)
        if fence is not None and fence[2] and marks is None:
            fence = None
        # A line outside every block, or in a block that a quote holds, is read without
        # its quote marks; a line of any other block is read as it stands.
        read = (
            line[marks.end() :]
            if marks is not None and (fence is None or fence[2])
            else line
        )
        marker = _FENCE.match(read)
        if fence is None:
            if marker is not None:
                fence = (marker.group(1)[0], len(marker.group(1)), marks is not None)
            elif line.startswith("## "):
                heading = line.rstrip()
            kinds.append((_outside(heading, marker), read))
        elif (
            marker is not None
            and marker.group(1)[0] == fence[0]
            and len(marker.group(1)) >= fence[1]
            and read.strip() == marker.group(1)
        ):
            fence = None
            kinds.append((_outside(heading, marker), read))
        else:
            kinds.append((_CODE if heading == _SECTION else _OTHER, read))
    return kinds


def _previous_release(kinds: list[tuple[str, str]]) -> str | None:
    """The release that the commands of the section are at: the version of its tag line.

    None unless the code blocks of the section hold one tag line, or several that say
    the same version, so a page whose anchor is gone or is ambiguous is not guessed at.
    A line of a block that a quote holds is read without its quote marks.
    """
    versions = set()
    for kind, read in kinds:
        found = _TAG_LINE.fullmatch(read) if kind == _CODE else None
        if found is not None:
            versions.add(found.group("version"))
    return versions.pop() if len(versions) == 1 else None


def _token(previous: str) -> re.Pattern[str]:
    """A whole token that is `previous`: X.Y.Z, or vX.Y.Z when it names a tag.

    Each lookaround keeps out something longer than the version: a token that follows a
    letter or a digit (part of a longer word or number), or a dot that follows a digit
    (part of a longer number, such as the 1.0.0 of 2.1.0.0); one that is followed by a
    digit, or by a dot and a digit (a longer number, such as 1.0.0.1, which
    test/release-channel.test.ts does not read as the version either); one that is
    followed by rc1, a1 or b1 (the PEP 440 spelling of a pre-release); and one that is
    followed by -rc., -alpha. or -beta. (the pre-release tags that RELEASE.md says the
    release workflow accepts). A dot that follows anything but a digit separates words,
    so the version of Cfq.Core.1.0.0.nupkg is a token.
    """
    return re.compile(
        r"(?<![0-9A-Za-z])(?<![0-9]\.)(?P<tag>v?)"
        + re.escape(previous)
        + r"(?!\.?[0-9])(?!(?:a|b|rc)[0-9]|-(?:alpha|beta|rc)\.)"
    )


def _sentence(previous: str) -> re.Pattern[str]:
    """The version in backticks that "stands for the version you downloaded".

    The sentence wraps wherever the Markdown does, so a line break may stand between
    any two of its words, and only the version is matched: the rest of the text is left
    as it is.
    """
    return re.compile(
        r"(?<=`)" + re.escape(previous) + r"(?=`" + _GAP + _STANDS_FOR + r")"
    )


def _runs(
    lines: list[str], kinds: list[tuple[str, str]]
) -> list[tuple[str, list[str]]]:
    """The lines as runs of one kind each, in order."""
    runs: list[tuple[str, list[str]]] = []
    for line, (kind, _) in zip(lines, kinds):
        if runs and runs[-1][0] == kind:
            runs[-1][1].append(line)
        else:
            runs.append((kind, [line]))
    return runs


def _set_floor(line: str, version: str) -> str:
    """`line` as a floor cell has it set, or as it is when it is none: the Release that
    the cell names becomes `version`, and the floor of that Release the range of the
    checkout.

    The rest of the cell stands as written: the packages that each range is for, the
    padding that lines up the table, and a version in a code span that is not the
    Release that the cell names. A cell that names `version` already is left alone: the
    commit that records a release sets its floor from the changelog, and that need not
    be the range of the checkout.
    """
    found = _FLOOR_CELL.match(line)
    if found is None or found.group("release") == version:
        return line
    return (
        line[: found.start("floor")]
        + found.group("checkout")
        + line[found.end("floor") : found.start("release")]
        + version
        + line[found.end("release") :]
    )


def _set_floors(
    lines: list[str], kinds: list[tuple[str, str]], version: str
) -> list[str]:
    """The lines with each floor cell set to `version`, whatever the commands say."""
    return [
        _set_floor(line, version) if kind == _FLOORS else line
        for line, (kind, _) in zip(lines, kinds)
    ]


def _set_commands(
    lines: list[str], kinds: list[tuple[str, str]], version: str
) -> list[str]:
    """The lines with the previous release of the section of the commands set to
    `version`.

    That is every line of a code block of "Install from a GitHub Release", the lines of
    its commands, which are the point, and the sentence of the section that says what
    the version stands for. The sentence is looked for in each run of prose lines,
    since it may wrap across lines, and never across a code block. A page that does not
    say which release its commands are at, or that says `version`, is as it was.
    """
    previous = _previous_release(kinds)
    if previous is None or previous == version:
        return lines
    token = _token(previous)
    sentence = _sentence(previous)
    out: list[str] = []
    for kind, run in _runs(lines, kinds):
        if kind == _CODE:
            out.extend(
                token.sub(lambda found: found.group("tag") + version, line)
                for line in run
            )
        elif kind == _PROSE:
            out.extend(sentence.sub(version, "\n".join(run)).split("\n"))
        else:
            out.extend(run)
    return out


def rewrite(markdown: str, version: str) -> str:
    """The Markdown with the previous release set to `version`.

    That is the commands of "Install from a GitHub Release" and the sentence of that
    section that says what the version stands for, and the Release and the floor of
    that Release in each floor cell of the Requirements table. The cells and the
    commands each name their own release, so each is set whether or not the other is.
    Everything else is as it was.
    """
    lines = markdown.split("\n")
    kinds = _kinds(lines)
    floors = _set_floors(lines, kinds, version)
    return "\n".join(_set_commands(floors, kinds, version))


def on_page_markdown(markdown, page, config, files):
    if page.file.src_uri != _PAGE:
        return markdown
    version = _release(config)
    if version is None:
        return markdown
    return rewrite(markdown, version)
