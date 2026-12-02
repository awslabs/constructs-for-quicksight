# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Tests of how docs-site/hooks/repo_links.py and docs-site/hooks/api_reference.py read
a fence in a block quote: it is a code block of the quote, left as it is, and the quote
ends it.

repo_links.rewrite rewrites the relative links of the prose of a page, and
api_reference.escape_empty_brackets escapes the empty brackets of its prose; neither
touches fenced code. A fence behind the marks of a block quote, as in `> ```markdown`,
opens a code block of the quote, which ends at its closing fence or at the first line
that is not a quote line. install_versions.py reads a fence the same way, and its tests
are in test_install_versions.py: a change to one reader is made in all three. Each case
plants text that a quote holds, with prose after it. A hook that did not read the fence
would change the quoted text, and one that read the block for too long would leave the
prose as it was written.

A quote in a list item stands four spaces in, as its fence does, so each case runs with
that quote as well as with one at the start of the line.

The tests use the standard library only, so this file runs without the docs tools:
api_reference.py imports two modules of mkdocs that escape_empty_brackets does not use,
and it is loaded with stand-ins for them. From the repository root:

    python3 -B -m unittest discover -s scripts/tests -p test_hook_quoted_fences.py
"""

from __future__ import annotations

import importlib.util
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

HOOKS = Path(__file__).resolve().parents[2] / "docs-site" / "hooks"


def load(name: str) -> types.ModuleType:
    """A hook, loaded by its path as docs_versions.py loads the redirects hook."""
    path = HOOKS / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"_cfq_{name}_hook", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_api_reference() -> types.ModuleType:
    """api_reference.py with stand-ins for the mkdocs modules it imports. It uses them
    in on_files() and never in escape_empty_brackets(), which these tests call."""
    exceptions = types.ModuleType("mkdocs.exceptions")
    exceptions.PluginError = Exception
    files = types.ModuleType("mkdocs.structure.files")
    files.File = object
    stand_ins = {
        "mkdocs": types.ModuleType("mkdocs"),
        "mkdocs.exceptions": exceptions,
        "mkdocs.structure": types.ModuleType("mkdocs.structure"),
        "mkdocs.structure.files": files,
    }
    with mock.patch.dict(sys.modules, stand_ins):
        return load("api_reference")


#: A hook that is not there fails here, once, and none of the tests below runs.
repo_links = load("repo_links")
api_reference = load_api_reference()

#: The marks that start each line of a quote, by what the quote is: at the start of the
#: line, and in a list item, where the content stands four spaces in.
QUOTES = (
    ("a quote", "> "),
    ("a quote in a list item, four spaces in", "    > "),
)

#: A relative link that leaves docs_dir, and the address that the stand-in resolver
#: gives it.
LINK = "../README.md"
ON_GITHUB = "https://example.test/blob/main/README.md"

#: A pair of empty brackets as running text has it, and as the hook writes it there.
EMPTY = "string[][]"
ESCAPED = r"string\[\]\[\]"


def page_of(*lines: str) -> str:
    return "\n".join(lines) + "\n"


def resolve(dest: str) -> str | None:
    """What repo_links asks of a page: the new address of a destination, or None."""
    return ON_GITHUB if dest == LINK else None


class RepoLinks(unittest.TestCase):
    """repo_links.rewrite sets the link of the prose after a quote, and no link of a
    fence that the quote holds."""

    def test_a_link_in_a_fence_that_a_quote_holds_is_left_as_written(self) -> None:
        # The closing fence ends the block, so the next line of the quote is prose
        # again, and so is the line after the quote.
        for name, marks in QUOTES:
            with self.subTest(quote=name):
                source = page_of(
                    f"{marks}```markdown",
                    f"{marks}See [the guide]({LINK}).",
                    f"{marks}```",
                    f"{marks}See [the guide]({LINK}).",
                    "",
                    f"See [the guide]({LINK}).",
                )
                expected = page_of(
                    f"{marks}```markdown",
                    f"{marks}See [the guide]({LINK}).",
                    f"{marks}```",
                    f"{marks}See [the guide]({ON_GITHUB}).",
                    "",
                    f"See [the guide]({ON_GITHUB}).",
                )
                self.assertEqual(repo_links.rewrite(source, resolve), expected)

    def test_a_fence_that_a_quote_holds_ends_where_the_quote_ends(self) -> None:
        # No closing fence: the blank line is no quote line, so it ends the quote and
        # the block with it, and the line after it is prose.
        for name, marks in QUOTES:
            with self.subTest(quote=name):
                source = page_of(
                    f"{marks}```markdown",
                    f"{marks}See [the guide]({LINK}).",
                    "",
                    f"See [the guide]({LINK}).",
                )
                expected = page_of(
                    f"{marks}```markdown",
                    f"{marks}See [the guide]({LINK}).",
                    "",
                    f"See [the guide]({ON_GITHUB}).",
                )
                self.assertEqual(repo_links.rewrite(source, resolve), expected)


class ApiReference(unittest.TestCase):
    """api_reference.escape_empty_brackets escapes the empty brackets of the prose after
    a quote, and none of a fence that the quote holds."""

    def test_brackets_in_a_fence_that_a_quote_holds_are_left_as_written(self) -> None:
        # The closing fence ends the block, so the next line of the quote is prose
        # again, and so is the line after the quote.
        for name, marks in QUOTES:
            with self.subTest(quote=name):
                source = page_of(
                    f"{marks}```ts",
                    f"{marks}const grid: {EMPTY} = [];",
                    f"{marks}```",
                    f"{marks}A grid is {EMPTY} in running text.",
                    "",
                    f"A grid is {EMPTY} in running text.",
                )
                expected = page_of(
                    f"{marks}```ts",
                    f"{marks}const grid: {EMPTY} = [];",
                    f"{marks}```",
                    f"{marks}A grid is {ESCAPED} in running text.",
                    "",
                    f"A grid is {ESCAPED} in running text.",
                )
                self.assertEqual(api_reference.escape_empty_brackets(source), expected)

    def test_a_fence_that_a_quote_holds_ends_where_the_quote_ends(self) -> None:
        # No closing fence: the blank line is no quote line, so it ends the quote and
        # the block with it, and the line after it is prose.
        for name, marks in QUOTES:
            with self.subTest(quote=name):
                source = page_of(
                    f"{marks}```ts",
                    f"{marks}const grid: {EMPTY} = [];",
                    "",
                    f"A grid is {EMPTY} in running text.",
                )
                expected = page_of(
                    f"{marks}```ts",
                    f"{marks}const grid: {EMPTY} = [];",
                    "",
                    f"A grid is {ESCAPED} in running text.",
                )
                self.assertEqual(api_reference.escape_empty_brackets(source), expected)


if __name__ == "__main__":
    unittest.main()
