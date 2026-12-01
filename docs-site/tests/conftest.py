# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""The options of the docs-example tests, and a header saying what ran.

    pytest docs-site/tests --run-integration [--docs-root <checkout>] [-n 4]

``--run-integration`` runs the tests that start a process (a bash session for a docs page, the built ``cfq``); without it
they are skipped, and what is left are the tests of the static checks, which only read text. ``--docs-root`` runs the
examples of the docs in another checkout: the pages and fixtures come from there, and ``cfq`` is the one built in this
checkout.

The options are registered here, beside the tests that read them, so they exist when this directory is named on the command
line, which is how it is meant to be run.
"""

from __future__ import annotations

from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]


def pytest_addoption(parser):
    parser.addoption(
        "--run-integration",
        action="store_true",
        default=False,
        help="run the tests that start a process: the docs examples and the controls that prove the runner can fail",
    )
    parser.addoption(
        "--docs-root",
        default=None,
        help="run the examples of the docs in this checkout (default: this checkout)",
    )


def pytest_collection_modifyitems(config, items):
    if config.getoption("--run-integration"):
        return
    skip = pytest.mark.skip(reason="starts a process; pass --run-integration to run it")
    for item in items:
        if "integration" in item.keywords:
            item.add_marker(skip)


def pytest_report_header(config):
    import docs_runner

    docs_root = config.getoption("--docs-root") or REPO_ROOT
    entry = docs_runner.cli_entry(REPO_ROOT)
    built = "built" if entry.is_file() else "NOT built (run yarn build)"
    return [f"docs examples: docs root {docs_root}", f"docs examples: cfq entry {entry} ({built})"]
