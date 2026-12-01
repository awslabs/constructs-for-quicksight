# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Tests of scripts/docs_versions.py: the deploy token is in the environment of git's
remote calls and of nothing else.

The deploy gets a token with contents: write and gives it to the three git calls that
talk to the remote (ls-remote, fetch and push). These tests hold it to that. After the
entry point the token is in no environment but theirs: not the one of this process while
it loads the MkDocs config and the docs hooks, not the one the hooks see, and not the
ones mike, mkdocs and every other git call run in. A stand-in value is used throughout,
and it is searched for in every environment the code under test hands to a program or
shows to a hook. The tests read environments; they cannot see a hook that goes looking
elsewhere (the module docstring of docs_versions.py says what that leaves).

Two agreements of the deploy are held here as well. A deploy of main is for one commit,
and it publishes nothing when main on the remote has moved on (RemoteMain), so a re-run
of an older run cannot put an older main over a newer one. A ref that publishes nothing
is an error and not a no-op (PlanlessRef), since docs-deploy.yml hands deploy only a ref
that its own verify-tag job resolved.

They need git and the docs tools (mkdocs and mike, from tools/docs-requirements.txt).
From the repository root:

    .venv-docs/bin/python -B -m unittest discover -s scripts/tests
"""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from unittest import mock

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))

import docs_versions  # noqa: E402

TOKEN_NAMES = docs_versions.TOKEN_VARIABLES

#: Stands in for the token. It is not shaped like one, and it is found by its value
#: wherever it turns up.
SENTINEL = "-".join(["sentinel"] * 3)
#: What _split_token makes of SENTINEL, and the one form in which it may appear.
BASIC = base64.b64encode(f"x-access-token:{SENTINEL}".encode()).decode()
HEADER_VALUE = f"AUTHORIZATION: basic {BASIC}"
HEADER_KEY = "http.https://github.com/.extraheader"

#: The git commands that talk to the remote.
REMOTE_COMMANDS = ("ls-remote", "fetch", "push")

IDENTITY = {
    "GIT_AUTHOR_NAME": "Docs versions tests",
    "GIT_AUTHOR_EMAIL": "docs-versions-tests@example.com",
    "GIT_COMMITTER_NAME": "Docs versions tests",
    "GIT_COMMITTER_EMAIL": "docs-versions-tests@example.com",
}

#: A docs hook that writes the environment it was loaded in, and the name it was loaded
#: under, to seen.jsonl beside it. It stands in for docs-site/hooks/redirects.py, which
#: docs_versions.py loads as well as mkdocs (under the name _cfq_docs_redirect_hook).
#: Escapes are doubled because this is the text of the hook, not code run here.
HOOK = """\
import json
import os
from pathlib import Path

with Path(__file__).with_name("seen.jsonl").open("a", encoding="utf-8") as seen:
    record = {"pid": os.getpid(), "module": __name__, "environ": dict(os.environ)}
    seen.write(json.dumps(record) + "\\n")


def redirect_page(page_url, target, canonical, fragment=""):
    return '<meta http-equiv="refresh" content="0; url=' + target + '">\\n'
"""

MKDOCS_YML = """\
site_name: Docs versions tests
site_url: https://example.invalid/docs
docs_dir: docs
site_dir: public
plugins:
  - mike
hooks:
  - docs-site/hooks/redirects.py
"""


def hermetic_env(home: Path) -> dict[str, str]:
    """A small environment for git, mike and mkdocs.

    It has no token and no user or system git configuration, a committer identity, and
    every proxy at a port that refuses connections.
    """
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(home),
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_TERMINAL_PROMPT": "0",
        **IDENTITY,
    }
    for name in ("LANG", "LC_ALL", "TMPDIR"):
        if name in os.environ:
            env[name] = os.environ[name]
    env.update(dict.fromkeys(docs_versions.PROXY_VARIABLES, "http://127.0.0.1:9"))
    return env


def run_git(cwd: Path, env: dict[str, str], *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, env=env, check=True, capture_output=True, text=True
    ).stdout


def make_project(directory: Path, env: dict[str, str]) -> Path:
    """A git repository with a one-page docs tree that loads HOOK, committed on main."""
    project = directory / "project"
    hooks = project / "docs-site" / "hooks"
    (project / "docs").mkdir(parents=True)
    hooks.mkdir(parents=True)
    (project / "docs" / "index.md").write_text("# Home\n", encoding="utf-8")
    (hooks / "redirects.py").write_text(HOOK, encoding="utf-8")
    (project / "mkdocs.yml").write_text(MKDOCS_YML, encoding="utf-8")
    run_git(project, env, "init", "-q", "-b", "main")
    run_git(project, env, "add", "-A")
    run_git(project, env, "commit", "-q", "-m", "A docs project")
    return project


class GitRecorder:
    """A `git` ahead of the real one on PATH, which logs each call and then makes it.

    A line of the log is {"argv": [...], "environ": {...}}: what the call was given.
    """

    def __init__(self, directory: Path) -> None:
        real = shutil.which("git")
        assert real, "git is not on PATH"
        self.bin = directory / "recorder-bin"
        self.log = directory / "git-calls.jsonl"
        self.bin.mkdir()
        recorder = directory / "record_git_call.py"
        recorder.write_text(
            "import json, os, sys\n"
            "with open(sys.argv[1], 'a', encoding='utf-8') as out:\n"
            "    out.write(json.dumps({'argv': sys.argv[2:], 'environ': dict(os.environ)}) + '\\n')\n",
            encoding="utf-8",
        )
        wrapper = self.bin / "git"
        wrapper.write_text(
            "#!/bin/sh\n"
            f"'{sys.executable}' -I -B '{recorder}' '{self.log}' \"$@\" || exit 97\n"
            f"exec '{real}' \"$@\"\n",
            encoding="utf-8",
        )
        wrapper.chmod(0o755)

    def calls(self) -> list[dict[str, Any]]:
        return read_records(self.log)


def read_records(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


@contextlib.contextmanager
def captured_output(path: Path) -> Iterator[None]:
    """Send file descriptors 1 and 2 to path, so what mike and mkdocs print is kept off the
    test report and is there to read when a test fails."""
    sys.stdout.flush()
    sys.stderr.flush()
    saved = [os.dup(1), os.dup(2)]
    with path.open("wb") as out:
        os.dup2(out.fileno(), 1)
        os.dup2(out.fileno(), 2)
        try:
            yield
        finally:
            sys.stdout.flush()
            sys.stderr.flush()
            os.dup2(saved[0], 1)
            os.dup2(saved[1], 2)
            for fd in saved:
                os.close(fd)


def tail(path: Path, size: int = 4000) -> str:
    """The end of a captured log, for a failure message."""
    return path.read_text(encoding="utf-8", errors="replace")[-size:]


def subcommand(argv: list[str]) -> str:
    """The git command of an argv, past global options such as -C <path> and -c <x=y>."""
    skip = False
    for arg in argv:
        if skip:
            skip = False
        elif arg in ("-C", "-c", "--git-dir", "--work-tree", "--namespace"):
            skip = True
        elif not arg.startswith("-"):
            return arg
    return ""


def holds_token(environ: dict[str, str]) -> list[str]:
    """The names, never the values, of what in an environment is the token itself.

    That is a variable named for it, or any value that holds it.
    """
    names = [name for name in TOKEN_NAMES if name in environ]
    return names + [name for name, value in environ.items() if SENTINEL in value]


def holds_header(environ: dict[str, str]) -> list[str]:
    """The names of the variables that hold the token as the http extra header."""
    return [name for name, value in environ.items() if value == HEADER_VALUE]


class InTempDir(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name).resolve()
        home = self.dir / "home"
        home.mkdir()
        self.base = hermetic_env(home)
        self.recorder = GitRecorder(self.dir)
        # The environment publish() builds for git, with the recorder first on PATH.
        self.env = {
            **self.base,
            "PATH": f"{self.recorder.bin}{os.pathsep}{self.base['PATH']}",
        }

    def assert_calls_hold_no_token(self, *commands: str) -> None:
        """Every recorded git call is free of the token, and each of commands was made."""
        calls = self.recorder.calls()
        for command in commands:
            self.assertIn(command, [subcommand(c["argv"]) for c in calls])
        for call in calls:
            self.assertEqual(holds_token(call["environ"]), [], call["argv"])


class TakeToken(unittest.TestCase):
    def test_it_returns_the_token_variables_and_removes_them(self) -> None:
        environ = {"GITHUB_TOKEN": "a", "GH_TOKEN": "b", "PATH": "/bin"}
        self.assertEqual(
            docs_versions.take_token(environ), {"GITHUB_TOKEN": "a", "GH_TOKEN": "b"}
        )
        self.assertEqual(environ, {"PATH": "/bin"})

    def test_it_takes_what_is_there(self) -> None:
        environ = {"GH_TOKEN": "b", "PATH": "/bin"}
        self.assertEqual(docs_versions.take_token(environ), {"GH_TOKEN": "b"})
        self.assertEqual(environ, {"PATH": "/bin"})
        self.assertEqual(docs_versions.take_token(environ), {})


class SplitToken(unittest.TestCase):
    # _split_token is the mechanism that hands the token to git. These pin it as it is.
    def split(self, **env: str) -> tuple[dict[str, str], dict[str, str]]:
        return docs_versions._split_token({"PATH": "/bin", **env})

    def test_the_token_is_in_the_remote_environment_only(self) -> None:
        clean, remote = self.split(**dict.fromkeys(TOKEN_NAMES, SENTINEL))
        for env in (clean, remote):
            self.assertEqual(holds_token(env), [])
        self.assertNotIn("GIT_CONFIG_COUNT", clean)
        self.assertEqual(holds_header(clean), [])
        self.assertEqual(remote["GIT_CONFIG_COUNT"], "1")
        self.assertEqual(remote["GIT_CONFIG_KEY_0"], HEADER_KEY)
        self.assertEqual(remote["GIT_CONFIG_VALUE_0"], HEADER_VALUE)

    def test_a_configuration_already_in_the_environment_keeps_its_place(self) -> None:
        clean, remote = self.split(
            GITHUB_TOKEN=SENTINEL,
            GIT_CONFIG_COUNT="1",
            GIT_CONFIG_KEY_0="core.quotepath",
            GIT_CONFIG_VALUE_0="false",
        )
        self.assertEqual(clean["GIT_CONFIG_COUNT"], "1")
        self.assertEqual(remote["GIT_CONFIG_COUNT"], "2")
        self.assertEqual(remote["GIT_CONFIG_KEY_0"], "core.quotepath")
        self.assertEqual(remote["GIT_CONFIG_KEY_1"], HEADER_KEY)
        self.assertEqual(remote["GIT_CONFIG_VALUE_1"], HEADER_VALUE)

    def test_gh_token_serves_when_github_token_is_empty(self) -> None:
        _clean, remote = self.split(GITHUB_TOKEN="", GH_TOKEN=SENTINEL)
        self.assertEqual(holds_header(remote), ["GIT_CONFIG_VALUE_0"])

    def test_without_a_token_the_two_environments_are_the_same(self) -> None:
        clean, remote = self.split()
        self.assertEqual((clean, remote), ({"PATH": "/bin"}, {"PATH": "/bin"}))


class Entry(unittest.TestCase):
    # main() takes the token out of os.environ and gives it to publish() in env=.
    def test_deploy_hands_the_token_to_publish_and_leaves_none_in_os_environ(
        self,
    ) -> None:
        seen: dict[str, Any] = {}

        def publish(_repo: Path, _ref: str, **kwargs: Any) -> int:
            seen["left_in_os_environ"] = [n for n in TOKEN_NAMES if n in os.environ]
            seen["env"] = kwargs.get("env")
            return 0

        with mock.patch.dict(os.environ, dict.fromkeys(TOKEN_NAMES, SENTINEL)):
            with mock.patch.object(docs_versions, "publish", publish):
                status = docs_versions.main(
                    ["deploy", "--ref", "refs/heads/main", "--push"]
                )
        self.assertEqual(status, 0)
        self.assertEqual(seen["left_in_os_environ"], [])
        self.assertIsNotNone(seen["env"], "publish() was given no environment")
        self.assertEqual(
            {name: seen["env"].get(name) for name in TOKEN_NAMES},
            dict.fromkeys(TOKEN_NAMES, SENTINEL),
        )

    def test_check_runs_without_the_token(self) -> None:
        seen: list[list[str]] = []

        def check(_repo: Path) -> tuple[list[str], str]:
            seen.append([n for n in TOKEN_NAMES if n in os.environ])
            return [], "a summary"

        with mock.patch.dict(os.environ, dict.fromkeys(TOKEN_NAMES, SENTINEL)):
            with mock.patch.object(docs_versions, "check", check):
                with contextlib.redirect_stdout(io.StringIO()):
                    status = docs_versions.main(["check"])
        self.assertEqual((status, seen), (0, [[]]))


class OfflineEnv(unittest.TestCase):
    # check() builds the environment of everything it runs from this, and a caller may
    # have a token exported (a maintainer checking a contributor's branch).
    def test_it_carries_no_token_and_the_rest_of_the_environment(self) -> None:
        with mock.patch.dict(os.environ, dict.fromkeys(TOKEN_NAMES, SENTINEL)):
            with docs_versions.offline_env() as env:
                self.assertEqual(holds_token(env), [])
                self.assertEqual(env["PATH"], os.environ["PATH"])
                self.assertTrue(env["HTTPS_PROXY"].startswith("http://127.0.0.1:"))


class GitChildren(InTempDir):
    # Every git call is given the environment its caller built, never this process's own.
    def setUp(self) -> None:
        super().setUp()
        self.repo = self.dir / "repo"
        self.repo.mkdir()
        run_git(self.repo, self.base, "init", "-q", "-b", "main")
        (self.repo / "page.md").write_text("# Page\n", encoding="utf-8")
        run_git(self.repo, self.base, "add", "-A")
        run_git(self.repo, self.base, "commit", "-q", "-m", "A page")

    def test_ls_tree_runs_git_in_the_environment_it_is_given(self) -> None:
        with mock.patch.dict(os.environ, dict.fromkeys(TOKEN_NAMES, SENTINEL)):
            entries = docs_versions._ls_tree(self.repo, "HEAD", env=self.env)
        self.assertEqual([entry[3] for entry in entries], ["page.md"])
        self.assert_calls_hold_no_token("ls-tree")

    def test_reading_a_branch_runs_git_in_the_environment_it_is_given(self) -> None:
        with mock.patch.dict(os.environ, dict.fromkeys(TOKEN_NAMES, SENTINEL)):
            files = docs_versions._read_branch(self.repo, "main", self.env)
        self.assertEqual(files, {"page.md": ("100644", b"# Page\n")})
        self.assert_calls_hold_no_token("ls-tree", "cat-file")


class RootRewrite(InTempDir):
    # rewrite_root() reads the published branch with git and imports the redirect hook. It
    # is given an environment without the token while this process's own holds one, and
    # this process's PATH leads to the recorder too, so a call that falls back to
    # os.environ is recorded with the token in it.
    def test_every_git_call_gets_the_environment_rewrite_root_is_given(self) -> None:
        project = make_project(self.dir, self.base)
        docs_versions._commit_root(
            project,
            "gh-pages",
            self.base,
            keep=[],
            files={
                "versions.json": json.dumps(
                    [{"version": "main", "title": "main (unreleased)", "aliases": []}]
                ),
                "main/index.html": "<p>A page.</p>\n",
            },
            message="A published version",
        )
        site = docs_versions.SiteConfig(
            site_url="https://example.invalid/docs",
            site_name="Docs versions tests",
            site_dir=project / "public",
            docs_dir=project / "docs",
        )
        leaky = {**dict.fromkeys(TOKEN_NAMES, SENTINEL), "PATH": self.env["PATH"]}
        with mock.patch.dict(os.environ, leaky):
            directory = docs_versions.rewrite_root(project, "gh-pages", site, self.env)
        self.assertEqual(directory, "main")
        self.assert_calls_hold_no_token("ls-tree", "commit-tree")


class GitReadsTheHeader(InTempDir):
    # The tests above compare environments with strings built the way the code builds
    # them. This one asks git what it would send.
    def test_git_reads_the_extra_header_from_the_remote_environment_only(self) -> None:
        clean, remote = docs_versions._split_token(
            {**self.base, **dict.fromkeys(TOKEN_NAMES, SENTINEL)}
        )
        query = ["git", "config", "--get-urlmatch", "http.extraheader"]
        query.append("https://github.com/owner/repo")
        asked = subprocess.run(
            query, env=remote, cwd=self.dir, capture_output=True, text=True
        )
        self.assertEqual((asked.returncode, asked.stdout.strip()), (0, HEADER_VALUE))
        none = subprocess.run(
            query, env=clean, cwd=self.dir, capture_output=True, text=True
        )
        self.assertEqual(none.stdout, "")
        self.assertNotEqual(none.returncode, 0)


class Hooks(InTempDir):
    # The MkDocs config is loaded in the deploy's own process, and loading it imports the
    # docs hooks, which are repository code.
    def test_the_hooks_the_config_loads_do_not_see_the_token(self) -> None:
        stop = "stop after the config load"
        project = make_project(self.dir, self.base)
        errors = io.StringIO()
        with contextlib.ExitStack() as stack:
            env = {**self.base, **dict.fromkeys(TOKEN_NAMES, SENTINEL)}
            stack.enter_context(mock.patch.dict(os.environ, env, clear=True))
            stack.enter_context(mock.patch.object(docs_versions, "REPO_ROOT", project))
            stack.enter_context(
                mock.patch.object(
                    docs_versions, "_mike", side_effect=docs_versions.DeployError(stop)
                )
            )
            stack.enter_context(contextlib.redirect_stderr(errors))
            status = docs_versions.main(["deploy", "--ref", "refs/heads/main"])
        # publish() got as far as mike, so the config, and with it the hook, was loaded.
        self.assertEqual(status, 1)
        self.assertIn(stop, errors.getvalue())
        loads = read_records(project / "docs-site" / "hooks" / "seen.jsonl")
        self.assertTrue(loads, "the hook was never loaded")
        for load in loads:
            self.assertEqual(holds_token(load["environ"]), [])


class Deploy(InTempDir):
    # The whole deploy, with the real mike and mkdocs, to a local bare repository.
    def test_the_token_reaches_the_remote_calls_of_git_and_nothing_else(self) -> None:
        remote = self.dir / "remote.git"
        run_git(self.dir, self.base, "init", "-q", "--bare", str(remote))
        project = make_project(self.dir, self.base)
        run_git(project, self.base, "remote", "add", "origin", str(remote))
        env = {**self.env, **dict.fromkeys(TOKEN_NAMES, SENTINEL)}
        # The second deploy finds gh-pages on the remote, so it fetches it as well.
        for number in (1, 2):
            log = self.dir / f"deploy-{number}.log"
            with contextlib.ExitStack() as stack:
                stack.enter_context(mock.patch.dict(os.environ, env, clear=True))
                stack.enter_context(
                    mock.patch.object(docs_versions, "REPO_ROOT", project)
                )
                stack.enter_context(captured_output(log))
                status = docs_versions.main(
                    ["deploy", "--ref", "refs/heads/main", "--push"]
                )
            self.assertEqual(status, 0, f"deploy {number}: {tail(log)}")
        run_git(self.dir, self.base, "--git-dir", str(remote), "rev-parse", "gh-pages")

        # The hooks: loaded here by the config and by the root rewrite, and loaded by mike
        # and by the mkdocs it runs. MkDocs imports a hook once per process, so the second
        # deploy's config load reuses the first's, and the root rewrite imports the
        # redirect hook afresh in each deploy.
        loads = read_records(project / "docs-site" / "hooks" / "seen.jsonl")
        here = [load for load in loads if load["pid"] == os.getpid()]
        names = [load["module"] for load in here]
        self.assertEqual(names.count("_cfq_docs_redirect_hook"), 2, names)
        self.assertGreater(len(names), 2, "the MkDocs config never loaded the hook here")
        self.assertGreater(len(loads), len(here), "mike and mkdocs loaded no hook")
        for load in loads:
            self.assertEqual(holds_token(load["environ"]), [])
            self.assertEqual(holds_header(load["environ"]), [])

        # The git calls: the token as the extra header on the remote calls, and in no
        # other call.
        calls = self.recorder.calls()
        commands = {subcommand(call["argv"]) for call in calls}
        self.assertLessEqual(set(REMOTE_COMMANDS), commands)
        self.assertIn("ls-tree", commands)
        for call in calls:
            environ = call["environ"]
            self.assertEqual(holds_token(environ), [], call["argv"])
            if subcommand(call["argv"]) in REMOTE_COMMANDS:
                names = holds_header(environ)
                self.assertEqual(len(names), 1, call["argv"])
                self.assertEqual(
                    environ[names[0].replace("VALUE", "KEY")], HEADER_KEY, call["argv"]
                )
            else:
                self.assertEqual(holds_header(environ), [], call["argv"])


class RemoteMain(InTempDir):
    # A deploy of main is for one commit. Just before it publishes, in every attempt, it
    # reads the head of main on the remote, and a main that moved on is left to its own
    # deploy: a re-run of an older run must not put an older main over a newer one.
    def setUp(self) -> None:
        super().setUp()
        self.remote = self.dir / "remote.git"
        run_git(self.dir, self.base, "init", "-q", "--bare", str(self.remote))
        self.project = make_project(self.dir, self.base)
        self.git("remote", "add", "origin", str(self.remote))
        self.git("push", "-q", "origin", "main")
        self.old = self.git("rev-parse", "HEAD").strip()
        self.git("commit", "-q", "--allow-empty", "-m", "A newer main")
        self.git("push", "-q", "origin", "main")
        self.new = self.git("rev-parse", "HEAD").strip()

    def git(self, *args: str) -> str:
        return run_git(self.project, self.base, *args)

    def remote_branches(self) -> list[str]:
        return run_git(
            self.dir,
            self.base,
            "--git-dir",
            str(self.remote),
            "for-each-ref",
            "--format=%(refname:short)",
            "refs/heads",
        ).split()

    def site(self) -> docs_versions.SiteConfig:
        return docs_versions.SiteConfig(
            site_url="https://example.invalid/docs",
            site_name="Docs versions tests",
            site_dir=self.project / "public",
            docs_dir=self.project / "docs",
        )

    def patch(self, stack: contextlib.ExitStack, name: str, **kwargs: Any) -> Any:
        """Replace an attribute of docs_versions until the stack closes."""
        return stack.enter_context(mock.patch.object(docs_versions, name, **kwargs))

    def assert_remote_main_is_not_read(
        self, ref: str, *, sha: str | None, push: bool = True
    ) -> None:
        """publish() gets past the guard without reading main on the remote.

        Everything after the guard is replaced by the same error, so a read of main,
        which raises AssertionError here, cannot pass for the stop.
        """
        stop = docs_versions.DeployError("stopped after the guard")
        with contextlib.ExitStack() as stack:
            read = self.patch(
                stack, "newer_main", side_effect=AssertionError("main was read")
            )
            self.patch(stack, "load_site_config", return_value=self.site())
            self.patch(stack, "_sync_from_remote", side_effect=stop)
            self.patch(stack, "_mike", side_effect=stop)
            with self.assertRaises(docs_versions.DeployError) as raised:
                docs_versions.publish(
                    self.project, ref, push=push, env=self.env, sha=sha
                )
        self.assertIs(raised.exception, stop)
        read.assert_not_called()

    def test_it_is_silent_while_the_remote_main_is_the_commit(self) -> None:
        head = docs_versions.newer_main(self.project, "origin", self.new, self.env)
        self.assertIsNone(head)

    def test_it_names_the_head_of_the_remote_main_once_main_moved_on(self) -> None:
        head = docs_versions.newer_main(self.project, "origin", self.old, self.env)
        self.assertEqual(head, self.new)

    def test_a_remote_with_no_main_is_an_error_and_not_a_pass(self) -> None:
        empty = self.dir / "empty.git"
        run_git(self.dir, self.base, "init", "-q", "--bare", str(empty))
        self.git("remote", "add", "empty", str(empty))
        with self.assertRaisesRegex(docs_versions.DeployError, "no refs/heads/main"):
            docs_versions.newer_main(self.project, "empty", self.new, self.env)

    def test_a_remote_that_cannot_be_read_is_an_error(self) -> None:
        with self.assertRaisesRegex(docs_versions.DeployError, "cannot list nowhere"):
            docs_versions.newer_main(self.project, "nowhere", self.new, self.env)

    def test_a_sha_that_is_not_a_full_commit_id_is_refused(self) -> None:
        # An abbreviation never equals what the remote lists, so every deploy would stand
        # down and say that a newer main exists.
        refused = docs_versions.DeployError
        for sha in ("main", self.new[:12], self.new.upper(), ""):
            with self.subTest(sha=sha):
                with self.assertRaisesRegex(refused, "full commit id"):
                    docs_versions.newer_main(self.project, "origin", sha, self.env)

    def test_a_deploy_of_an_older_main_publishes_nothing(self) -> None:
        out = io.StringIO()
        env = {**self.env, **dict.fromkeys(TOKEN_NAMES, SENTINEL)}
        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.dict(os.environ, env, clear=True))
            self.patch(stack, "REPO_ROOT", new=self.project)
            self.patch(stack, "load_site_config", return_value=self.site())
            mike = self.patch(
                stack, "_mike", side_effect=AssertionError("mike was started")
            )
            stack.enter_context(contextlib.redirect_stdout(out))
            status = docs_versions.main(
                ["deploy", "--ref", "refs/heads/main", "--sha", self.old, "--push"]
            )
        self.assertEqual(status, 0)
        mike.assert_not_called()
        self.assertEqual(self.remote_branches(), ["main"], "something was pushed")
        for fragment in (self.old, self.new, "a newer main exists"):
            self.assertIn(fragment, out.getvalue())
        # The head was read in the remote environment, where the token is the extra
        # header and nothing else.
        calls = self.recorder.calls()
        reads = [call for call in calls if subcommand(call["argv"]) == "ls-remote"]
        self.assertEqual(len(reads), 1)
        self.assertEqual(reads[0]["argv"][-1], docs_versions.MAIN_REF)
        self.assertEqual(holds_token(reads[0]["environ"]), [])
        self.assertEqual(len(holds_header(reads[0]["environ"])), 1)

    def test_a_deploy_of_the_current_main_publishes(self) -> None:
        # The real mike and mkdocs, as in Deploy: the guard lets the head of main through.
        log = self.dir / "deploy.log"
        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.dict(os.environ, self.env, clear=True))
            self.patch(stack, "REPO_ROOT", new=self.project)
            stack.enter_context(captured_output(log))
            status = docs_versions.main(
                ["deploy", "--ref", "refs/heads/main", "--sha", self.new, "--push"]
            )
        self.assertEqual(status, 0, tail(log))
        self.assertEqual(self.remote_branches(), ["gh-pages", "main"], tail(log))

    def test_a_deploy_of_a_release_tag_does_not_read_the_remote_main(self) -> None:
        self.assert_remote_main_is_not_read("refs/tags/v1.2.3", sha=self.old)

    def test_a_deploy_with_no_sha_does_not_read_the_remote_main(self) -> None:
        self.assert_remote_main_is_not_read(docs_versions.MAIN_REF, sha=None)

    def test_a_deploy_that_pushes_nothing_does_not_read_the_remote_main(self) -> None:
        self.assert_remote_main_is_not_read(
            docs_versions.MAIN_REF, sha=self.old, push=False
        )


class PlanlessRef(unittest.TestCase):
    # docs-deploy.yml hands deploy only a ref that its verify-tag job resolved, so a ref
    # that publishes nothing is a disagreement between the two, not a no-op.
    REFS = (
        "refs/tags/v1.2.3-rc.1",
        "refs/tags/v1.2",
        "refs/tags/latest",
        "refs/heads/feature",
        "main",
    )

    def test_deploy_exits_1_and_starts_no_program(self) -> None:
        bare = {"PATH": os.environ["PATH"]}
        for ref in self.REFS:
            with self.subTest(ref=ref):
                errors = io.StringIO()
                with contextlib.ExitStack() as stack:
                    stack.enter_context(mock.patch.dict(os.environ, bare, clear=True))
                    ran = stack.enter_context(
                        mock.patch.object(
                            docs_versions,
                            "_run",
                            side_effect=AssertionError("a program was started"),
                        )
                    )
                    stack.enter_context(contextlib.redirect_stderr(errors))
                    status = docs_versions.main(["deploy", "--ref", ref, "--push"])
                self.assertEqual(status, 1)
                ran.assert_not_called()
                message = f"{ref} is neither main nor a release tag"
                self.assertIn(message, errors.getvalue())

    def test_every_ref_the_check_publishes_names_a_version(self) -> None:
        # check() does not read what publish() returns, so a ref in CHECK_REFS that
        # publishes nothing would show up late, as a version missing from the listing.
        for ref in docs_versions.CHECK_REFS:
            with self.subTest(ref=ref):
                self.assertIsNotNone(docs_versions.plan(ref))


if __name__ == "__main__":
    unittest.main()
