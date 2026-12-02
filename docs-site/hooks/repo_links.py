# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""mkdocs hook: send a relative link that leaves docs_dir to the file on GitHub.

The pages of docs/ link to the README of a package, an adapter, a tool or a smoke
program, and to the root documents of the repository, by relative path (../smoke/README.md).
Those links are right where the pages are read as files: on GitHub, and in
test/docs-links.test.ts, which resolves each one against the tree. On the site such a
target is not a page, and the strict build refuses the link. The source stays as it is;
this rewrites the link while the page is built.

A link whose target is a file or a directory of the checkout outside docs_dir becomes
https://github.com/awslabs/constructs-for-quicksight/blob/<ref>/<path> (tree/<ref> for a
directory), with its #fragment. A link to a directory inside docs_dir, which is no page,
is rewritten the same way. A link to a file that another hook added to the site as a page
(api_reference.py names the file it came from in cfq_source) stays a link between pages of
the site, so the generated API reference opens on the site and not on GitHub.

<ref> is the release tag being built, vX.Y.Z, when mike is publishing a release
(extra.docs_version in mkdocs.yml, which is mike's MIKE_DOCS_VERSION), and main in any
other build, so a published version links to the files as that release had them.

A link whose target does not exist is left alone, so the strict build still names it. The
hook reads the Markdown text line by line:

- it rewrites inline links, [text](target "title"), and reference definitions, [id]: target
- it leaves an image, ![alt](target), as written: an image needs a raw file, not a page
- it leaves text inside a fenced code block, one in a block quote included, or a code
  span as written
- it leaves a link whose text holds brackets of its own, [![alt](image)](target), as written

An indented code block is not recognized, so link-shaped text in one is rewritten like a
link, unless a fence behind quote marks opens in it. No page of docs/ has one.
"""

from __future__ import annotations

import logging
import posixpath
import re
from pathlib import Path
from urllib.parse import quote, unquote

LOG = logging.getLogger("mkdocs.hooks.repo_links")

REPO_URL = "https://github.com/awslabs/constructs-for-quicksight"

#: A release version, as mike names it. Anything else (main, empty) builds against main.
_RELEASE = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")

#: A fence line, and the marks of a block quote that may start a line before one, after
#: any indentation: a quote in a list item stands four spaces in, as its fence does. A
#: fence behind quote marks opens a code block of the quote, which ends at its closing
#: fence or where its quote does. The fence reader of rewrite() stands with the same
#: rules in api_reference.py (escape_empty_brackets) and in install_versions.py
#: (_kinds): a change to one is made in all three.
_FENCE = re.compile(r"^\s*(`{3,}|~{3,})")
_QUOTE = re.compile(r"^[ \t]*(?:>[ ]?)+")
_CODE_SPAN = re.compile(r"(`+)(?:(?!\1).)+?\1")
_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
#: An inline link or image: the text has no brackets of its own, the destination is a
#: word or <...>, and a title may follow.
_INLINE = re.compile(
    r"(?P<bang>!?)\[(?P<text>(?:[^\[\]\\]|\\.)*)\]"
    r"\((?P<dest><[^>\n]*>|[^)\s]*)(?P<tail>(?:\s+(?:\"[^\"]*\"|'[^']*'))?\s*)\)"
)
_REFERENCE = re.compile(r"^(?P<lead> {0,3}\[[^\]]+\]:\s*)(?P<dest><[^>\n]*>|\S+)")


def _ref(config) -> str:
    """The Git ref the links point at: the tag of the release being built, else main."""
    version = str((config.get("extra") or {}).get("docs_version") or "")
    return f"v{version}" if _RELEASE.fullmatch(version) else "main"


def _github(repo_path: str, fragment: str, ref: str, is_dir: bool) -> str:
    kind = "tree" if is_dir else "blob"
    return f"{REPO_URL}/{kind}/{ref}/{quote(repo_path, safe='/')}{fragment}"


class _Resolver:
    """Maps the destination of one link on one page to its destination on the site."""

    def __init__(self, page, config, files) -> None:
        self.root = Path(config.config_file_path).resolve().parent
        self.docs = Path(config.docs_dir).resolve()
        self.docs_in_repo = self.docs.relative_to(self.root).as_posix()
        self.page_dir = posixpath.dirname(page.file.src_uri)
        self.files = files
        self.ref = _ref(config)
        #: A page the site holds that came from a file outside docs_dir, by that file.
        self.generated = {
            source: file
            for file in files
            if (source := getattr(file, "cfq_source", None)) is not None
        }
        self.page_src = page.file.src_uri

    def __call__(self, dest: str) -> str | None:
        """The new destination, or None to leave the link as it is."""
        if not dest or dest.startswith(("#", "/")) or _SCHEME.match(dest):
            return None
        raw_path, hash_sign, fragment = dest.partition("#")
        path, query_sign, query = raw_path.partition("?")
        if not path:
            return None
        fragment = hash_sign + fragment
        relative = unquote(path)
        inside = posixpath.normpath(posixpath.join(self.page_dir, relative))
        if not (inside == ".." or inside.startswith("../")):
            # Inside docs_dir: a page or an asset stays a link between pages. Only a
            # directory, which is none of them, goes to GitHub.
            if self.files.get_file_from_path(inside) is not None:
                return None
            if not (self.docs / inside).is_dir():
                return None
        repo_path = posixpath.normpath(
            posixpath.join(self.docs_in_repo, self.page_dir, relative)
        )
        if repo_path == ".." or repo_path.startswith("../"):
            return None
        target = self.root / repo_path
        if not target.exists():
            return None
        page_file = self.generated.get(repo_path)
        if page_file is not None:
            there = posixpath.relpath(page_file.src_uri, self.page_dir or ".")
            return quote(there, safe="/") + query_sign + query + fragment
        return _github(repo_path, query_sign + query + fragment, self.ref, target.is_dir())


def _rewrite_line(line: str, resolve) -> str:
    """The line with each rewritable destination replaced; a code span is not read."""
    masked = _CODE_SPAN.sub(lambda found: "x" * len(found.group(0)), line)
    spans: list[tuple[int, int, str]] = []
    for found in _INLINE.finditer(masked):
        if found.group("bang"):
            continue
        start, end = found.span("dest")
        dest = line[start:end]
        wrapped = dest.startswith("<") and dest.endswith(">")
        replacement = resolve(dest[1:-1] if wrapped else dest)
        if replacement is not None:
            spans.append((start, end, f"<{replacement}>" if wrapped else replacement))
    reference = _REFERENCE.match(masked)
    if reference is not None and not spans:
        start, end = reference.span("dest")
        dest = line[start:end]
        wrapped = dest.startswith("<") and dest.endswith(">")
        replacement = resolve(dest[1:-1] if wrapped else dest)
        if replacement is not None:
            spans.append((start, end, f"<{replacement}>" if wrapped else replacement))
    for start, end, text in reversed(spans):
        line = line[:start] + text + line[end:]
    return line


def rewrite(markdown: str, resolve) -> str:
    """The Markdown with every link `resolve` maps rewritten, fenced code left as it is."""
    out: list[str] = []
    #: The open block: its fence character, the length of its fence, and whether a quote
    #: holds it.
    fence: tuple[str, int, bool] | None = None
    for line in markdown.splitlines(keepends=True):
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
                out.append(line)
            else:
                out.append(_rewrite_line(line, resolve))
            continue
        if (
            marker is not None
            and marker.group(1)[0] == fence[0]
            and len(marker.group(1)) >= fence[1]
            and read.strip() == marker.group(1)
        ):
            fence = None
        out.append(line)
    return "".join(out)


def on_page_markdown(markdown, page, config, files):
    if page.file.src_dir is None:
        # A page another hook generated is not a file of docs_dir, so a relative link in
        # it has nothing to be relative to.
        return markdown
    return rewrite(markdown, _Resolver(page, config, files))
