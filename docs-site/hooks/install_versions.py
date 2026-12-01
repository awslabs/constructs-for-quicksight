# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""mkdocs hook: make the commands of "Install from a GitHub Release" name that release.

A release tag names the commit that raised the version, and that commit leaves the
Release half of docs/install.md at the previous release: the commands of "Install from
a GitHub Release", and the sentence of that section that says what the version in them
stands for. A page must not point at a Release that does not exist yet, so a later
commit, which reaches main only, updates them once the Release is published (RELEASE.md,
"After a release is published"). The site that mike builds from the tag, and the
latest/ copy of it, would then send a reader of 1.1.0 to the Release of 1.0.0. The
source keeps that rule, and test/release-channel.test.ts reads it as written; this
rewrites the version while the page is built.

When mike is publishing a release (extra.docs_version in mkdocs.yml, which is mike's
MIKE_DOCS_VERSION), the hook sets the previous release to the release being built in
two places of docs/install.md and nowhere else: each line inside a fenced code block of
the section "Install from a GitHub Release", and the one sentence of that section that
says "`X.Y.Z` stands for the version you downloaded". The previous release is the
version of the tag=vX.Y.Z line of that section, the first line of its Python block,
which test/release-channel.test.ts holds to the newest release. Only a whole token that
equals it is set: X.Y.Z, or vX.Y.Z when it names a tag. A longer number (1.0.0.1), a
pre-release (v1.0.0-rc.1, 1.0.0rc1) and every number that is not the previous release,
such as the .NET SDK 6.0.100 of the NuGet notes, are left as written, and so is all the
prose of the section, the `cfq-core==1.0.0` of earlier instructions among it, which no
release commit moves.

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
section has not exactly one tag line, is returned as written. A heading that is renamed,
or a tag line that moves, turns the rewrite off, which
scripts/tests/test_install_versions.py, fed the real page, is there to notice.
"""

from __future__ import annotations

import re

#: A release version, as mike names it. Anything else (main, empty) builds the page as
#: written.
_RELEASE = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")

#: The one page the hook rewrites, as docs_dir names it, and the heading of the one
#: section of it. A line of a code block is never a heading, whatever it starts with.
_PAGE = "install.md"
_SECTION = "## Install from a GitHub Release"

_FENCE = re.compile(r"^\s*(`{3,}|~{3,})")

#: The line of a code block of the section that says what release its commands are at:
#: tag=vX.Y.Z, alone on its line, the first line of the Python block.
_TAG_LINE = re.compile(r"tag=v(?P<version>[0-9]+\.[0-9]+\.[0-9]+)")

#: What a line of the page is to the rewrite: a line of the section outside its code
#: blocks (its prose, and the fence lines themselves), a line between the fences of one
#: of its code blocks, or a line of anything else.
_PROSE, _CODE, _OTHER = "prose", "code", "other"

#: The gap between two words of a sentence: spaces, or the one line break at which the
#: Markdown was wrapped.
_GAP = r"(?:[ \t]+|[ \t]*\n[ \t]*)"

#: What follows the version in the sentence that says what it stands for.
_STANDS_FOR = _GAP.join(("stands", "for", "the", "version", "you", "downloaded"))


def _release(config) -> str | None:
    """The release being built, X.Y.Z, or None in a main build and in a plain build."""
    version = str((config.get("extra") or {}).get("docs_version") or "")
    return version if _RELEASE.fullmatch(version) else None


def _kinds(lines: list[str]) -> list[str]:
    """What each line of the page is: _PROSE or _CODE in the section, _OTHER outside it.

    The section starts at its heading line and ends at the next line that starts with
    "## ", so a third-level heading stays inside it. A line inside a fenced code block
    is never a heading, however it starts, and a block that is never closed runs to the
    end of the page, as Markdown reads it.
    """
    kinds: list[str] = []
    fence: tuple[str, int] | None = None
    in_section = False
    for line in lines:
        marker = _FENCE.match(line)
        if fence is None:
            if marker is not None:
                fence = (marker.group(1)[0], len(marker.group(1)))
            elif line.startswith("## "):
                in_section = line.rstrip() == _SECTION
            kinds.append(_PROSE if in_section else _OTHER)
        elif (
            marker is not None
            and marker.group(1)[0] == fence[0]
            and len(marker.group(1)) >= fence[1]
            and line.strip() == marker.group(1)
        ):
            fence = None
            kinds.append(_PROSE if in_section else _OTHER)
        else:
            kinds.append(_CODE if in_section else _OTHER)
    return kinds


def _previous_release(lines: list[str], kinds: list[str]) -> str | None:
    """The release that the commands of the section are at: the version of its tag line.

    None unless the code blocks of the section hold one tag line, or several that say
    the same version, so a page whose anchor is gone or is ambiguous is not guessed at.
    """
    versions = set()
    for line, kind in zip(lines, kinds):
        found = _TAG_LINE.fullmatch(line) if kind == _CODE else None
        if found is not None:
            versions.add(found.group("version"))
    return versions.pop() if len(versions) == 1 else None


def _token(previous: str) -> re.Pattern[str]:
    """A whole token that is `previous`: X.Y.Z, or vX.Y.Z when it names a tag.

    Each lookaround keeps out something longer than the version: a token that follows a
    letter, a digit or a dot (part of a longer word or number); one that is followed by
    a digit, or by a dot and a digit (a longer number, such as 1.0.0.1, which
    test/release-channel.test.ts does not read as the version either); one that is
    followed by rc1, a1 or b1 (the PEP 440 spelling of a pre-release); and one that is
    followed by -rc., -alpha. or -beta. (the pre-release tags that RELEASE.md says the
    release workflow accepts).
    """
    return re.compile(
        r"(?<![0-9A-Za-z.])(?P<tag>v?)"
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


def _runs(lines: list[str], kinds: list[str]) -> list[tuple[str, list[str]]]:
    """The lines as runs of one kind each, in order."""
    runs: list[tuple[str, list[str]]] = []
    for line, kind in zip(lines, kinds):
        if runs and runs[-1][0] == kind:
            runs[-1][1].append(line)
        else:
            runs.append((kind, [line]))
    return runs


def rewrite(markdown: str, version: str) -> str:
    """The Markdown with the previous release of the section set to `version`.

    That is every line of a code block of "Install from a GitHub Release", the lines of
    its commands, which are the point, and the sentence of the section that says what
    the version stands for. The sentence is looked for in each run of prose lines,
    since it may wrap across lines, and never across a code block. Everything else is
    as it was.
    """
    lines = markdown.split("\n")
    kinds = _kinds(lines)
    previous = _previous_release(lines, kinds)
    if previous is None or previous == version:
        return markdown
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
    return "\n".join(out)


def on_page_markdown(markdown, page, config, files):
    if page.file.src_uri != _PAGE:
        return markdown
    version = _release(config)
    if version is None:
        return markdown
    return rewrite(markdown, version)
