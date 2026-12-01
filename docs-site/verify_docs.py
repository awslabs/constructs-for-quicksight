# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Run every static docs check and print what they find.

    python3 docs-site/verify_docs.py [--docs-root DIR] [--check NAME]... [--list]

Each public ``check_*`` function of docs-site/docs_checks.py is one check; this script finds them by name, so a check added
there runs here with no further change. Every check reads the corpus (the Markdown files under docs/ and the root README)
of ``--docs-root`` (default: this repository) and, where it compares the docs with the code, the CLI sources of this
repository. The exit status is 0 when no check found anything, 1 when one did, and 2 when the checks could not run. The
contract the checks implement is docs/doctests.md.
"""

import argparse
import importlib.util
import inspect
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent


def load_checks_module():
    """docs_checks.py, loaded by path: docs-site/ is not a package."""
    spec = importlib.util.spec_from_file_location("docs_checks", HERE / "docs_checks.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["docs_checks"] = module
    spec.loader.exec_module(module)
    return module


def discover(module):
    """Every public check_* function of the module, by name."""
    return {
        name: function
        for name, function in sorted(vars(module).items())
        if name.startswith("check_") and inspect.isfunction(function) and function.__module__ == module.__name__
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Run the static docs checks.")
    parser.add_argument("--docs-root", type=Path, default=REPO_ROOT, help="the checkout whose docs are checked")
    parser.add_argument("--check", action="append", default=[], metavar="NAME", help="run only this check (repeatable)")
    parser.add_argument("--list", action="store_true", help="list the checks and stop")
    args = parser.parse_args(argv)

    module = load_checks_module()
    checks = discover(module)
    if args.list:
        for name in checks:
            print(name)
        return 0
    unknown = [name for name in args.check if name not in checks]
    if unknown:
        print(f"unknown check {unknown[0]}; known: {', '.join(checks)}", file=sys.stderr)
        return 2
    if not checks:
        print("docs_checks.py defines no check_* function", file=sys.stderr)
        return 2
    root = args.docs_root.resolve()
    files = module.corpus(root)
    if not files:
        print(f"no Markdown pages under {root}/docs and no {root}/README.md", file=sys.stderr)
        return 2

    total = 0
    for name, function in checks.items():
        if args.check and name not in args.check:
            continue
        findings = function(files, root)
        print(f"{name}: {len(findings)} finding(s) in {len(files)} page(s)")
        for finding in findings:
            print(f"  {finding}")
        total += len(findings)
    if total:
        print(f"{total} finding(s)")
        return 1
    print("docs checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
