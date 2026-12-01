# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""The check that a run tests the wheel that a release ships, run on planted directories.

The check is ``shipped_wheel_problems`` of conftest.py, which the hook of that file runs when
CFQ_SHIPPED_WHEEL=1. These tests call it on directories of their own, so that each way for a run
to pass without testing the wheel is shown to be found, and the run that tests the wheel is shown
to be let through.
"""

from __future__ import annotations

from pathlib import Path

from conftest import shipped_wheel_problems

PACKAGE = {
    "__init__.py": "",
    "models.py": "ANSWER = 42\n",
    "sub/__init__.py": "",
    "sub/types.py": "KIND = 'x'\n",
}


def _write(root: Path, files: dict[str, str]) -> Path:
    """Write ``files`` under ``root``, by their paths from it, and return ``root``."""
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    return root


def _layout(
    tmp_path: Path, installed_files: dict[str, str], source_files: dict[str, str]
) -> tuple[Path, Path, Path]:
    """An environment with the package installed under its prefix, and a checkout with its source.

    Returns the installed package, the source and the prefix, in the order that
    ``shipped_wheel_problems`` takes them.
    """
    prefix = tmp_path / "venv"
    installed = _write(prefix / "lib" / "site-packages" / "cfq_sqlalchemy", installed_files)
    source = _write(tmp_path / "checkout" / "src" / "cfq_sqlalchemy", source_files)
    return installed, source, prefix


def test_the_same_files_under_the_prefix_are_no_problem(tmp_path: Path) -> None:
    installed, source, prefix = _layout(tmp_path, PACKAGE, PACKAGE)
    assert shipped_wheel_problems(installed, source, prefix) == []


def test_a_file_of_the_source_that_the_wheel_leaves_out_is_named(tmp_path: Path) -> None:
    # A file that nothing imports, such as py.typed, is the one that a test of the package cannot find.
    installed, source, prefix = _layout(tmp_path, PACKAGE, {**PACKAGE, "py.typed": ""})
    problems = shipped_wheel_problems(installed, source, prefix)
    assert len(problems) == 1
    assert "only in src/: ['py.typed']; only in the installed package: []" in problems[0]


def test_a_file_that_only_the_wheel_holds_is_named(tmp_path: Path) -> None:
    installed, source, prefix = _layout(tmp_path, {**PACKAGE, "sub/stray.py": ""}, PACKAGE)
    problems = shipped_wheel_problems(installed, source, prefix)
    assert len(problems) == 1
    assert "only in src/: []; only in the installed package: ['sub/stray.py']" in problems[0]


def test_a_package_outside_the_prefix_is_named(tmp_path: Path) -> None:
    # The same files, imported from a place that is not under the environment: an editable install, or src/ on the path.
    _, source, prefix = _layout(tmp_path, PACKAGE, PACKAGE)
    elsewhere = _write(tmp_path / "elsewhere" / "cfq_sqlalchemy", PACKAGE)
    problems = shipped_wheel_problems(elsewhere, source, prefix)
    assert len(problems) == 1
    assert f"imported from {elsewhere}, which is not under {prefix}" in problems[0]


def test_a_directory_that_only_starts_like_the_prefix_is_outside_it(tmp_path: Path) -> None:
    # venv2 is not under venv, whatever the first characters of the two paths say.
    _, source, prefix = _layout(tmp_path, PACKAGE, PACKAGE)
    sibling = _write(tmp_path / "venv2" / "lib" / "site-packages" / "cfq_sqlalchemy", PACKAGE)
    problems = shipped_wheel_problems(sibling, source, prefix)
    assert len(problems) == 1
    assert "which is not under" in problems[0]


def test_a_link_under_the_prefix_to_a_package_outside_it_is_outside(tmp_path: Path) -> None:
    # The package is looked up where the link leads, not where it stands.
    _, source, prefix = _layout(tmp_path, PACKAGE, PACKAGE)
    elsewhere = _write(tmp_path / "elsewhere" / "cfq_sqlalchemy", PACKAGE)
    link = prefix / "lib" / "linked" / "cfq_sqlalchemy"
    link.parent.mkdir(parents=True)
    link.symlink_to(elsewhere, target_is_directory=True)
    problems = shipped_wheel_problems(link, source, prefix)
    assert len(problems) == 1
    assert "which is not under" in problems[0]


def test_bytecode_is_no_file_of_either_package(tmp_path: Path) -> None:
    installed, source, prefix = _layout(
        tmp_path, {**PACKAGE, "__pycache__/models.cpython-312.pyc": ""}, PACKAGE
    )
    assert shipped_wheel_problems(installed, source, prefix) == []


def test_both_problems_are_named_when_both_are_there(tmp_path: Path) -> None:
    _, source, prefix = _layout(tmp_path, PACKAGE, {**PACKAGE, "py.typed": ""})
    elsewhere = _write(tmp_path / "elsewhere" / "cfq_sqlalchemy", PACKAGE)
    problems = shipped_wheel_problems(elsewhere, source, prefix)
    assert len(problems) == 2
    assert "which is not under" in problems[0]
    assert "only in src/: ['py.typed']" in problems[1]
