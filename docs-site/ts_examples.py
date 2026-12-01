# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Compile every TypeScript block of the docs against the built packages.

    python3 docs-site/ts_examples.py [--docs-root DIR] [--code-root DIR] [--scratch DIR] [--list] [--timeout SECONDS]

A reader copies the TypeScript in docs/*.md and README.md into a project that has @cfq/core and @cfq/cdk installed, so this
does the same: every ``typescript`` or ``ts`` fence of the corpus that is not marked ``<!-- doctest: illustrative reason=...
-->`` is written to its own file in a scratch project whose ``node_modules`` is the checkout's, and the checkout's own tsc type-
checks them all in one run against the built packages (packages/core and packages/cdk, as ``yarn build`` leaves them), with the
repository's compiler settings (tsconfig.base.json: strict, node16 modules) and six overrides, named in COMPILER_OVERRIDES.
A diagnostic is reported as the page and the line of the block it came from, the way the static checks report theirs.

Each block is its own module (``moduleDetection: force``), so two blocks that both declare ``const app`` do not clash, and a
file holds the block's text and nothing else, so a diagnostic's line maps to the page by adding the block's first line.

What this does not do: run the code (docs-site/tests/docs_runner.py runs the shell blocks, and ``cfq synth app.ts`` in the
quickstart runs the app through ts-node), or compile a block against another block of its page: a block that imports a file
another block saves is marked illustrative, with that as its reason.

Exit status: 0 when every block compiles, 1 when one does not, 2 when the arm could not run (the packages are not built, tsc
is not installed, no TypeScript block was found).
"""

import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent

#: The six settings the compile overrides on top of tsconfig.base.json, and why. docs/doctests.md lists the same six.
#: noUnusedLocals: a docs block is an example, and an unused import is not what this check is for.
#: moduleDetection: every block is a module, so blocks do not share a global scope and a block with no import still compiles.
#: noEmit: the compile only type-checks, so it writes nothing.
#: declaration, sourceMap, noEmitOnError: the base turns each of them on; nothing is emitted here, so each is off.
COMPILER_OVERRIDES = {
    "noEmit": True,
    "noUnusedLocals": False,
    "moduleDetection": "force",
    "declaration": False,
    "sourceMap": False,
    "noEmitOnError": False,
}
#: The built entry points a block's imports resolve to. A checkout that has not run ``yarn build`` has neither.
BUILT_TYPES = ("packages/core/lib/index.d.ts", "packages/cdk/lib/index.d.ts")
TSC = "node_modules/typescript/bin/tsc"
DEFAULT_TIMEOUT_S = 900

_DIAGNOSTIC = re.compile(r"^(?P<file>[^\s(][^(]*)\((?P<line>\d+),(?P<column>\d+)\): (?P<severity>error|warning) (?P<code>TS\d+): (?P<message>.*)$")
_GLOBAL_DIAGNOSTIC = re.compile(r"^(?P<severity>error|warning) (?P<code>TS\d+): (?P<message>.*)$")


def load_docs_checks():
    """docs-site/docs_checks.py, loaded by path: docs-site/ is not a package."""
    name = "_cfq_docs_checks"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, HERE / "docs_checks.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


@dataclass
class TsBlock:
    """One TypeScript block of a page, as the compile sees it."""

    rel: str
    #: The page line of the block's first line of code.
    first_line: int
    body: str
    #: The file the block is written to, relative to the scratch project.
    file: str


@dataclass
class Diagnostic:
    rel: str
    line: int
    code: str
    message: str

    def __str__(self) -> str:
        return f"{self.rel}:{self.line}: [typescript] {self.code}: {self.message}"


def extract_blocks(files, root: Path) -> list:
    """The TypeScript blocks to compile: every closed ``typescript`` or ``ts`` fence not marked illustrative."""
    checks = load_docs_checks()
    blocks = []
    for page in checks.load_pages(files, root):
        for block in page.blocks:
            if block.family != "typescript" or not block.closed or block.mode == "illustrative":
                continue
            blocks.append(TsBlock(page.rel, block.body_line, block.body, f"blocks/b{len(blocks) + 1:03d}.ts"))
    return blocks


def parse_diagnostics(output: str, blocks) -> tuple:
    """(diagnostics mapped to their page and line, lines of output that belong to no block).

    tsc, run with ``--pretty false``, prints ``<file>(<line>,<column>): error TS<code>: <message>`` and continues a long
    message on the lines after it, indented. A diagnostic of a file that is not a block, or of no file (a bad option, a missing
    input), is returned among the lines that belong to no block, so the run fails on it rather than skipping it.
    """
    by_file = {block.file: block for block in blocks}
    diagnostics: list = []
    unmapped: list = []
    current = None
    for raw in output.splitlines():
        match = _DIAGNOSTIC.match(raw)
        if match:
            block = by_file.get(match.group("file").replace("\\", "/"))
            if block is None:
                unmapped.append(raw)
                current = None
                continue
            current = Diagnostic(
                block.rel, block.first_line + int(match.group("line")) - 1, match.group("code"), match.group("message")
            )
            diagnostics.append(current)
        elif raw.startswith((" ", "\t")) and current is not None:
            current.message += "\n    " + raw.strip()
        elif raw.strip():
            current = None
            unmapped.append(raw)
    return diagnostics, unmapped


def prerequisites(code_root: Path) -> list:
    """What is missing for the compile to mean anything: the built packages, tsc, node."""
    missing = [
        f"{code_root / built} does not exist; run yarn build in the checkout first"
        for built in BUILT_TYPES
        if not (code_root / built).is_file()
    ]
    if not (code_root / TSC).is_file():
        missing.append(f"{code_root / TSC} does not exist; run yarn install in the checkout first")
    if shutil.which("node") is None:
        missing.append("node is not on PATH")
    return missing


def write_project(blocks, scratch: Path, code_root: Path) -> None:
    """The scratch project: one file per block, a tsconfig that extends the repository's, and the checkout's node_modules."""
    for block in blocks:
        target = scratch / block.file
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(block.body + "\n", encoding="utf-8")
    config = {
        "extends": str(code_root / "tsconfig.base.json"),
        "compilerOptions": COMPILER_OVERRIDES,
        "include": ["blocks/**/*.ts"],
    }
    (scratch / "tsconfig.json").write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    link = scratch / "node_modules"
    if not link.exists():
        link.symlink_to(code_root / "node_modules", target_is_directory=True)


def compile_blocks(blocks, code_root: Path, scratch: Path, timeout: float = DEFAULT_TIMEOUT_S) -> tuple:
    """Compile the blocks; (diagnostics, unmapped output lines, tsc's exit status)."""
    write_project(blocks, scratch, code_root)
    home = scratch / "home"
    home.mkdir(exist_ok=True)
    env = {
        "PATH": os.pathsep.join(
            dict.fromkeys([str(Path(shutil.which("node") or "node").parent), "/usr/local/bin", "/usr/bin", "/bin"])
        ),
        "HOME": str(home),
        "TMPDIR": str(home),
        "NODE_NO_WARNINGS": "1",
    }
    run = subprocess.run(
        ["node", str(code_root / TSC), "--project", str(scratch / "tsconfig.json"), "--pretty", "false"],
        cwd=scratch,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
    diagnostics, unmapped = parse_diagnostics(run.stdout + run.stderr, blocks)
    return diagnostics, unmapped, run.returncode


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Compile the TypeScript blocks of the docs against the built packages.")
    parser.add_argument("--docs-root", type=Path, default=REPO_ROOT, help="the checkout whose docs are compiled")
    parser.add_argument("--code-root", type=Path, default=REPO_ROOT, help="the checkout whose built packages and tsc are used")
    parser.add_argument("--scratch", type=Path, default=None, help="the scratch project directory (default: a new temporary one)")
    parser.add_argument("--list", action="store_true", help="list the blocks that would be compiled and stop")
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_S, help="seconds tsc may run")
    args = parser.parse_args(argv)

    checks = load_docs_checks()
    docs_root, code_root = args.docs_root.resolve(), args.code_root.resolve()
    blocks = extract_blocks(checks.corpus(docs_root), docs_root)
    if args.list:
        for block in blocks:
            print(f"{block.rel}:{block.first_line - 1}")
        print(f"{len(blocks)} TypeScript block(s)")
        return 0
    if not blocks:
        print("no TypeScript block found in the docs; the extraction is broken or the docs lost their examples", file=sys.stderr)
        return 2
    missing = prerequisites(code_root)
    if missing:
        for line in missing:
            print(line, file=sys.stderr)
        return 2

    if args.scratch is not None:
        args.scratch.mkdir(parents=True, exist_ok=True)
        scratch, cleanup = args.scratch, None
    else:
        cleanup = tempfile.TemporaryDirectory(prefix="ts-examples-")
        scratch = Path(cleanup.name)
    try:
        diagnostics, unmapped, status = compile_blocks(blocks, code_root, scratch, args.timeout)
    except subprocess.TimeoutExpired:
        print(f"tsc did not finish within {args.timeout:.0f} s", file=sys.stderr)
        return 2
    finally:
        if cleanup is not None:
            cleanup.cleanup()
    for diagnostic in diagnostics:
        print(diagnostic)
    for line in unmapped:
        print(f"tsc: {line}")
    if diagnostics or unmapped or status != 0:
        print(f"{len(diagnostics)} diagnostic(s) in {len(blocks)} TypeScript block(s); tsc exited {status}")
        return 1
    print(f"{len(blocks)} TypeScript block(s) compile")
    return 0


if __name__ == "__main__":
    sys.exit(main())
