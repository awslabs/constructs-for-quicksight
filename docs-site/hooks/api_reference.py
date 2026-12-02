# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""mkdocs hook: publish the generated API reference of the two jsii packages as pages.

packages/core/API.md and packages/cdk/API.md are written by jsii-docgen from each
package's .jsii assembly, committed beside the package, and compared byte for byte by
the drift-check CI job. They are not files of docs/, and they must not be moved or edited
for the site. This adds each to the site as a page of the Reference section, under
reference/, from the committed file, so the site holds the same text as the repository.

Two things are added to the text of a page, here and written nowhere on disk:

- A front matter block: a title for the browser tab (both files start with the same
  heading), an exclusion from the search index, whose entries for the 88,000 lines of the
  core reference would outweigh every other page of the site, and, for the core
  reference, no table of contents in the sidebar, which would hold some 9,500 headings
  and about 20,000 list items in the page.
- A backslash in front of each pair of empty brackets in running text, outside code. The
  files name array types (string[][]), and the autorefs plugin reads `[][]` as a
  cross-reference to nothing and fails the strict build. Escaped, the brackets render as
  they are written.

The navigation entries are in docs/.nav.yml. The page remembers the file it came from in
cfq_source, which the repo_links hook reads to send the links of docs/README.md that name
these files to the pages, not to GitHub.
"""

from __future__ import annotations

import re
from pathlib import Path

from mkdocs.exceptions import PluginError
from mkdocs.structure.files import File

#: (page path under docs_dir, source file relative to the directory mkdocs.yml is in,
#: title, whether the page has no table of contents)
API_PAGES = (
    ("reference/core-api.md", "packages/core/API.md", "API reference: @cfq/core", True),
    ("reference/cdk-api.md", "packages/cdk/API.md", "API reference: @cfq/cdk", False),
)

_FRONT_MATTER = """---
title: '{title}'
search:
  exclude: true
{hide}---

"""
_HIDE_TOC = "hide:\n  - toc\n"

#: A fence line, and the marks of a block quote that may start a line before one, after
#: any indentation: a quote in a list item stands four spaces in, as its fence does. A
#: fence behind quote marks opens a code block of the quote, which ends at its closing
#: fence or where its quote does. The fence reader of escape_empty_brackets() stands
#: with the same rules in repo_links.py (rewrite) and in install_versions.py (_kinds):
#: a change to one is made in all three.
_FENCE = re.compile(r"^\s*(`{3,}|~{3,})")
_QUOTE = re.compile(r"^[ \t]*(?:>[ ]?)+")
#: Text the escape leaves alone: a code span, and an HTML tag with its attributes.
_KEPT = re.compile(r"(`+)(?:(?!\1).)+?\1|<[^>\n]*>")
_EMPTY_BRACKETS = re.compile(r"\[\]")


def escape_empty_brackets(text: str) -> str:
    """The Markdown with `[]` escaped in running text; fenced code, code spans and tags are kept."""
    out: list[str] = []
    #: The open block: its fence character, the length of its fence, and whether a quote
    #: holds it.
    fence: tuple[str, int, bool] | None = None
    for line in text.splitlines(keepends=True):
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
        if fence is not None:
            if (
                marker is not None
                and marker.group(1)[0] == fence[0]
                and len(marker.group(1)) >= fence[1]
                and read.strip() == marker.group(1)
            ):
                fence = None
            out.append(line)
        elif marker is not None:
            fence = (marker.group(1)[0], len(marker.group(1)), marks is not None)
            out.append(line)
        elif "[]" in line:
            masked = _KEPT.sub(lambda found: "x" * len(found.group(0)), line)
            pieces: list[str] = []
            last = 0
            for found in _EMPTY_BRACKETS.finditer(masked):
                pieces += [line[last : found.start()], r"\[\]"]
                last = found.end()
            pieces.append(line[last:])
            out.append("".join(pieces))
        else:
            out.append(line)
    return "".join(out)


def on_files(files, config):
    root = Path(config.config_file_path).resolve().parent
    for src_uri, source, title, no_toc in API_PAGES:
        path = root / source
        if not path.is_file():
            raise PluginError(f"{source} is missing; the API reference page {src_uri} needs it")
        if files.get_file_from_path(src_uri) is not None:
            raise PluginError(
                f"{src_uri} is a file of docs_dir; the API reference page would replace it"
            )
        front = _FRONT_MATTER.format(title=title, hide=_HIDE_TOC if no_toc else "")
        text = escape_empty_brackets(path.read_text(encoding="utf-8"))
        page = File.generated(config, src_uri, content=front + text)
        page.cfq_source = source
        files.append(page)
    return files
