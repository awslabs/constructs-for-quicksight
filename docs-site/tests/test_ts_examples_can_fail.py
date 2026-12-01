# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""The TypeScript arm (docs-site/ts_examples.py) can fail: it extracts the right blocks, maps a diagnostic to the page line, and
fails on a block that does not compile against the built packages.

A compile that reports "0 diagnostics" is worth nothing until it has been shown to report one. So the arm is run here over
synthetic pages: a clean block, a block with a type error on a known line, a block that imports a name the built package does
not export, two blocks that declare the same ``const``, and an illustrative block that would not compile and must be left
out. The first half reads text only (extraction, diagnostic mapping, the exit codes of a checkout that cannot compile); the
second half runs the checkout's tsc against its built packages and needs ``--run-integration`` and a ``yarn build``.
"""

from __future__ import annotations

import importlib.util
import shutil
import sys
from pathlib import Path

import docs_runner
import pytest

REPO_ROOT = docs_runner.REPO_ROOT
FENCE = "```"


def _load():
    name = "_cfq_ts_examples"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, docs_runner.DOCS_SITE / "ts_examples.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


ts = _load()


def _page(tmp_path: Path, text: str, name: str = "page.md") -> Path:
    path = tmp_path / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


# ---------------------------------------------------------------------------
# Extraction and diagnostic mapping: text only
# ---------------------------------------------------------------------------


def test_the_blocks_to_compile_are_the_typescript_blocks_that_are_not_illustrative(tmp_path):
    page = _page(
        tmp_path,
        f"""# Page

{FENCE}typescript
export const a = 1;
{FENCE}

{FENCE}ts
export const b = 2;
{FENCE}

<!-- doctest: save-as=app.ts -->
{FENCE}typescript
export const c = 3;
{FENCE}

<!-- doctest: illustrative reason="imports ./app, which the page saves only after an edit" -->

{FENCE}typescript
import {{ nothing }} from './app';
{FENCE}

{FENCE}bash
echo not typescript
{FENCE}

{FENCE}javascript
const notChecked = 1;
{FENCE}

{FENCE}typescript
export const never_closed = 1;
""",
    )
    blocks = ts.extract_blocks([page], tmp_path)
    assert [b.body for b in blocks] == ["export const a = 1;", "export const b = 2;", "export const c = 3;"]
    assert [b.file for b in blocks] == ["blocks/b001.ts", "blocks/b002.ts", "blocks/b003.ts"]
    assert [b.first_line for b in blocks] == [4, 8, 13]
    assert {b.rel for b in blocks} == {"page.md"}


def test_a_diagnostic_is_mapped_to_the_page_line_of_its_block(tmp_path):
    blocks = [ts.TsBlock("docs/quickstart.md", 33, "x", "blocks/b001.ts"), ts.TsBlock("README.md", 113, "y", "blocks/b002.ts")]
    output = (
        "blocks/b001.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n"
        "blocks/b002.ts(10,5): error TS2345: Argument of type '{ a: number; }' is not assignable to parameter of type 'Props'.\n"
        "  Object literal may only specify known properties.\n"
        "error TS5083: Cannot read file '/x/tsconfig.json'.\n"
        "blocks/elsewhere.ts(1,1): error TS1005: ';' expected.\n"
    )
    diagnostics, unmapped = ts.parse_diagnostics(output, blocks)
    assert [(d.rel, d.line, d.code) for d in diagnostics] == [
        ("docs/quickstart.md", 35, "TS2322"),
        ("README.md", 122, "TS2345"),
    ]
    assert "Object literal may only specify known properties." in diagnostics[1].message
    assert str(diagnostics[0]).startswith("docs/quickstart.md:35: [typescript] TS2322:")
    # Output that belongs to no block is returned, so the run fails on it instead of skipping it.
    assert len(unmapped) == 2 and "TS5083" in unmapped[0] and "elsewhere.ts" in unmapped[1]


def test_a_checkout_that_is_not_built_cannot_run_the_arm_and_says_what_is_missing(tmp_path, capsys):
    missing = ts.prerequisites(tmp_path)
    assert any("packages/core/lib/index.d.ts" in line for line in missing), missing
    assert any("packages/cdk/lib/index.d.ts" in line for line in missing), missing
    assert any("node_modules/typescript/bin/tsc" in line for line in missing), missing
    docs = tmp_path / "docs-root"
    _page(docs, f"{FENCE}typescript\nexport const a = 1;\n{FENCE}\n", "docs/page.md")
    assert ts.main(["--docs-root", str(docs), "--code-root", str(tmp_path)]) == 2
    assert "yarn build" in capsys.readouterr().err


def test_a_docs_tree_without_a_typescript_block_cannot_pass_by_compiling_nothing(tmp_path, capsys):
    docs = tmp_path / "docs-root"
    _page(docs, f"{FENCE}bash\ntrue\n{FENCE}\n", "docs/page.md")
    assert ts.main(["--docs-root", str(docs)]) == 2
    assert "no TypeScript block found" in capsys.readouterr().err


def test_list_names_the_blocks_without_compiling(tmp_path, capsys):
    docs = tmp_path / "docs-root"
    _page(docs, f"# Page\n\n{FENCE}typescript\nexport const a = 1;\n{FENCE}\n", "docs/page.md")
    assert ts.main(["--docs-root", str(docs), "--list"]) == 0
    assert "docs/page.md:3" in capsys.readouterr().out


def test_the_docs_of_this_checkout_have_typescript_blocks_to_compile():
    """The docs hold examples; an extraction that found none would turn every compile green."""
    blocks = ts.extract_blocks(docs_runner.load_docs_checks().corpus(REPO_ROOT), REPO_ROOT)
    assert {b.rel for b in blocks} >= {"README.md", "docs/quickstart.md"}, [(b.rel, b.first_line) for b in blocks]


_NUMBER_WORDS = {1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight", 9: "nine"}


def test_the_docs_and_the_arm_count_and_name_every_compiler_override():
    """The number of settings the compile overrides, and their names, are written in docs/doctests.md and in this module's
    docstring. Both are checked against COMPILER_OVERRIDES itself, so a seventh setting added to it fails here until the
    page and the docstring say so."""
    sentence = f"and {_NUMBER_WORDS[len(ts.COMPILER_OVERRIDES)]} overrides"
    assert sentence in " ".join(ts.__doc__.split()), ts.__doc__
    doc = " ".join((REPO_ROOT / "docs" / "doctests.md").read_text(encoding="utf-8").split())
    section = doc[doc.index("## TypeScript examples") : doc.index("## Run the checks locally")]
    assert sentence in section, section
    for name in ts.COMPILER_OVERRIDES:
        assert f"`{name}`" in section, (name, section)


# ---------------------------------------------------------------------------
# The compile: needs the built packages and the checkout's tsc
# ---------------------------------------------------------------------------

integration = pytest.mark.integration


@integration
def test_the_arms_prerequisites_are_present():
    """Say once, up front, what is missing, instead of leaving it to every compile below."""
    assert ts.prerequisites(REPO_ROOT) == []


def _compile(tmp_path: Path, text: str):
    page = _page(tmp_path / "docs-root", text, "docs/page.md")
    blocks = ts.extract_blocks([page], tmp_path / "docs-root")
    scratch = tmp_path / "scratch"
    scratch.mkdir(exist_ok=True)
    diagnostics, unmapped, status = ts.compile_blocks(blocks, REPO_ROOT, scratch, timeout=600)
    return blocks, diagnostics, unmapped, status


@integration
@pytest.mark.skipif(bool(ts.prerequisites(REPO_ROOT)), reason="the packages are not built (yarn build)")
def test_a_clean_block_compiles_against_the_built_core(tmp_path):
    _blocks, diagnostics, unmapped, status = _compile(
        tmp_path,
        f"""# Page

{FENCE}typescript
import {{ QuickSightApp }} from '@cfq/core';

const app = new QuickSightApp({{ awsAccountId: '123456789012', region: 'us-east-1' }});
console.log(typeof app.synth);
{FENCE}
""",
    )
    assert (diagnostics, unmapped, status) == ([], [], 0)


@integration
@pytest.mark.skipif(bool(ts.prerequisites(REPO_ROOT)), reason="the packages are not built (yarn build)")
def test_a_type_error_is_reported_at_its_page_line(tmp_path):
    _blocks, diagnostics, _unmapped, status = _compile(
        tmp_path,
        f"""# Page

{FENCE}typescript
const fine: number = 1;
const broken: number = 'not a number';
{FENCE}
""",
    )
    assert status != 0
    assert [(d.rel, d.line, d.code) for d in diagnostics] == [("docs/page.md", 5, "TS2322")], [str(d) for d in diagnostics]


@integration
@pytest.mark.skipif(bool(ts.prerequisites(REPO_ROOT)), reason="the packages are not built (yarn build)")
def test_an_import_the_built_package_does_not_export_fails(tmp_path):
    _blocks, diagnostics, _unmapped, status = _compile(
        tmp_path,
        f"""{FENCE}typescript
import {{ NoSuchConstruct }} from '@cfq/core';
export const x = NoSuchConstruct;
{FENCE}
""",
    )
    assert status != 0
    assert [d.code for d in diagnostics] == ["TS2305"], [str(d) for d in diagnostics]


@integration
@pytest.mark.skipif(bool(ts.prerequisites(REPO_ROOT)), reason="the packages are not built (yarn build)")
def test_blocks_do_not_share_a_scope_and_an_illustrative_block_is_left_out(tmp_path):
    blocks, diagnostics, unmapped, status = _compile(
        tmp_path,
        f"""{FENCE}typescript
const app = 1;
console.log(app);
{FENCE}

{FENCE}ts
const app = 'again';
console.log(app);
{FENCE}

<!-- doctest: illustrative reason="imports ./app, which the page saves only after an edit" -->
{FENCE}typescript
const wrong: number = 'would not compile';
{FENCE}
""",
    )
    assert len(blocks) == 2
    assert (diagnostics, unmapped, status) == ([], [], 0)


@integration
@pytest.mark.skipif(shutil.which("node") is None, reason="needs node")
def test_the_cli_entry_point_fails_the_run_on_a_diagnostic(tmp_path, capsys):
    docs = tmp_path / "docs-root"
    _page(docs, f"{FENCE}typescript\nconst broken: number = 'x';\n{FENCE}\n", "docs/page.md")
    assert ts.main(["--docs-root", str(docs), "--scratch", str(tmp_path / "scratch")]) == 1
    assert "docs/page.md:2: [typescript] TS2322" in capsys.readouterr().out
