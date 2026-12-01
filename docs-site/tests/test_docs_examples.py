# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Every runnable block in the docs runs, and exits the way its marker says.

One test per page that has a runnable block: an unmarked or ``run`` shell block in bash, sh, shell or console. The page's
blocks run in order in one session (see docs_runner.py). A failure names every failing block with its line, the command, the
exit code it got and the one it expected, and the end of its output.

The pages are the docs corpus of docs_checks.corpus, so a page the static checks see is a page this runs, except the root
README: its install block cannot carry a marker, and its quick-start repeats the quickstart page's commands.

Here rather than with the static checks because the examples run real commands, ``cfq`` among them, which needs the packages
built (``yarn build``) and ``ts-node`` installed. Run it with ``--run-integration``; to run a docs tree's examples against
this checkout's CLI, name the docs tree (conftest.py adds the option):

    pytest docs-site/tests --run-integration --docs-root <docs-tree>
"""

from __future__ import annotations

import os
from pathlib import Path

import docs_runner as runner
import pytest

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.name == "nt",
        reason="the docs runner is POSIX-only (docs_runner.py): bash shell blocks, os.killpg, a POSIX session PATH",
    ),
]

REPO_ROOT = runner.REPO_ROOT
checks = runner.load_docs_checks()


def docs_root_of(config) -> Path:
    """The docs tree: --docs-root (see conftest.py), or the checkout this file is in."""
    value = config.getoption("--docs-root", default=None)
    return Path(value).resolve() if value else REPO_ROOT


def pages_to_run(paths, docs_root: Path) -> list:
    """The pages with a block a session handles: one to run, or one to save.

    The root README is left out: its blocks cannot carry markers, and its commands are the quickstart's.
    """
    pages = []
    for path in paths:
        if path.suffix != ".md" or path == docs_root / "README.md":
            continue
        page = checks.parse_page(path, docs_root)
        if runner.session_blocks(page):
            pages.append(page)
    return pages


def pages_with_examples(docs_root: Path) -> list:
    return pages_to_run(checks.corpus(docs_root), docs_root)


def pytest_generate_tests(metafunc):
    if "page" in metafunc.fixturenames:
        pages = pages_with_examples(docs_root_of(metafunc.config))
        metafunc.parametrize("page", pages, ids=[page.rel for page in pages])


def test_the_docs_have_runnable_examples(request):
    """No pages would mean no parametrized tests below, which passes by running nothing."""
    assert pages_with_examples(docs_root_of(request.config)), (
        "no docs page has a runnable block; the parser or the corpus is broken"
    )


def test_the_cli_is_built():
    """The quickstart runs ``cfq``; say once, up front, that the build it needs is missing, instead of leaving it to every
    page that calls it to exit 127."""
    entry = runner.cli_entry(REPO_ROOT)
    assert entry.is_file(), f"{entry} does not exist; run yarn install and yarn build before the docs examples"
    assert (REPO_ROOT / "node_modules" / "ts-node").is_dir(), (
        "node_modules/ts-node is missing; cfq synth runs a .ts entry through it (yarn install)"
    )


def test_doc_examples_run(page, tmp_path, request):
    results = runner.PageRunner(page, tmp_path, docs_root=docs_root_of(request.config)).run()
    assert results, f"{page.rel} was selected for a block to run or save but none did"
    if not all(result.ok for result in results):
        pytest.fail(runner.failure_report(results), pytrace=False)
