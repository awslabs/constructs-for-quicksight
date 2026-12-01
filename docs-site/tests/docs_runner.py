# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Run the shell blocks of a docs page the way a reader would.

Not a test module: test_docs_examples.py runs every page through this, and test_docs_runner_can_fail.py and
test_docs_runner_output_can_fail.py prove it reports what it should. Blocks and markers come from docs-site/docs_checks.py,
the same parser the static checks use, so the two never disagree about which blocks exist or what their markers say.

A text block marked ``<!-- doctest: output -->`` directly after a block that runs is that block's output sample: the runner
compares the two (docs_checks.normalize_output says what is ignored) and fails the sample when a line of it is not in the
output.

One page is one session. Its blocks run in document order in one copy of a fixture project, so a later block sees the files
an earlier one wrote. Each shell block is its own bash process, and the session is carried between them: the working
directory, and every variable the block exported or assigned (blocks run under ``set -a``, so a plain ``FOO=bar`` is exported
too).

What a block can reach is narrowed, not sandboxed. HOME and the XDG directories are private to the session. PATH is the
session's own bin directory (a ``cfq`` shim for the built CLI), the directory of the node that runs the tests, and the
system's, never the rest of the invoking user's PATH: a tool found there would run in a session on one machine and be missing
on another. The project directory holds a ``node_modules`` link to the checkout's, so ``@cfq/core``, ``ts-node`` and
``typescript`` resolve the way they do in a project that installed them. Every proxy variable points at a local port that
refuses connections, so a client that honors them (npm, curl, uv, pip) fails at once instead of after a retry budget; npm, uv
and pip are also told they are offline, and the AWS SDK is told to read no credentials, no config and no instance metadata, so
a block that reaches for AWS stops at credential resolution.

Not covered: a program that opens a socket itself, ignoring the proxy variables, reaches the network; and every block runs as
the invoking user, with that user's access to the filesystem outside the session. Run the examples where a doc's commands are
trusted, as CI does.

Where it runs: POSIX hosts, and the docs job runs it on Linux. A shell block is run by ``bash`` (``sh`` for an ``sh`` block)
and hands its session to the next block through ``env -0`` and ``pwd``. A block that runs past its timeout is ended with
``os.killpg``, which Windows lacks. The docs job has no Windows runner (docs_checks.WINDOWS_SHELLS), so the tests of this
runner skip on Windows instead of running against a session built for POSIX.
"""

from __future__ import annotations

import importlib.util
import os
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path

DOCS_SITE = Path(__file__).resolve().parents[1]
REPO_ROOT = DOCS_SITE.parent
OUTPUT_TAIL_LINES = 25


def load_docs_checks():
    """docs-site/docs_checks.py, loaded by path the way verify_docs.py loads it."""
    name = "_cfq_docs_checks"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, DOCS_SITE / "docs_checks.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


#: Shell exit codes for a command that could not run: not executable, not found.
COULD_NOT_RUN = (126, 127)


@dataclass
class BlockResult:
    page: str
    line: int
    lang: str
    command: str
    expected: str
    exit_code: int | None
    output: str
    seconds: float
    timed_out: bool = False
    #: Why the step failed when it is not about an exit code (a refused save-as).
    refused: str | None = None
    #: For an output sample: the line of it the output lacks.
    mismatch: str | None = None
    #: The session's directories and what an output comparison reads them as.
    paths: tuple[tuple[str, str], ...] = ()

    @property
    def ok(self) -> bool:
        if self.refused or self.mismatch or self.timed_out or self.exit_code is None:
            return False
        if self.expected == "any":
            return True
        if self.expected == "nonzero":
            # 126 and 127: the command could not run at all, which is a broken example, not the failure the block is
            # meant to show.
            return self.exit_code not in (0, *COULD_NOT_RUN)
        return self.exit_code == int(self.expected)

    def report(self) -> str:
        tail = "\n".join(self.output.rstrip().splitlines()[-OUTPUT_TAIL_LINES:])
        command = "\n".join("    " + line for line in self.command.strip().splitlines()[:12])
        if self.refused:
            verdict = self.refused
        elif self.mismatch:
            verdict = self.mismatch
        elif self.timed_out:
            verdict = f"timed out after {self.seconds:.0f} s"
        elif self.exit_code in COULD_NOT_RUN:
            verdict = f"exit code {self.exit_code}: a command was not found or not executable (expected {self.expected})"
        else:
            verdict = f"exit code {self.exit_code}, expected {self.expected}"
        return (
            f"{self.page}:{self.line}: {self.lang} block failed: {verdict}\n"
            f"  command:\n{command}\n"
            f"  output (last {OUTPUT_TAIL_LINES} lines):\n" + "\n".join("    " + line for line in tail.splitlines())
        )


def runnable_blocks(page) -> list:
    """The blocks of a page the runner executes: unmarked or ``run`` shell blocks."""
    checks = load_docs_checks()
    return [block for block in page.blocks if checks.runner_runs(block)]


def compared_samples(page) -> dict[int, object]:
    """The output samples the runner compares, by id: each maps to the block above it, whose output it shows. These are the
    blocks the CLI check reads as output (docs_checks.output_samples); the marker check reports an output marker anywhere
    else."""
    return load_docs_checks().output_samples(page)


def session_blocks(page) -> list:
    """Every block a session handles, in page order: runnable ones, save-as ones, and the output samples to compare.

    A save-as block whose path is refused stays in, so the refusal is reported.
    """
    runnable = {id(block) for block in runnable_blocks(page)}
    samples = compared_samples(page)
    return [
        block
        for block in page.blocks
        if block.closed
        and (id(block) in runnable or id(block) in samples or (block.save_as and block.mode != "illustrative"))
    ]


#: The system's directories, last on a session's PATH.
SYSTEM_PATH = ("/usr/local/bin", "/usr/bin", "/bin")


def session_path(session_bin: Path) -> str:
    """The PATH a session runs with: its own bin directory (the cfq shim), the directory of the node that runs the CLI,
    then the system's."""
    node = shutil.which("node")
    return os.pathsep.join(
        dict.fromkeys([str(session_bin)] + ([str(Path(node).parent)] if node else []) + list(SYSTEM_PATH))
    )


def session_environment(root: Path, port: int, path: str) -> dict[str, str]:
    """The environment every session starts with, for a session directory ``root``.

    Every proxy variable points at ``port``, which refuses connections, and HOME, the XDG directories and TMPDIR are inside
    ``root``. A block sees this, plus what earlier blocks of its session set.
    """
    home = root / "home"
    proxy = f"http://127.0.0.1:{port}"
    env = {
        "PATH": path,
        "HOME": str(home),
        "XDG_CONFIG_HOME": str(home / ".config"),
        "XDG_CACHE_HOME": str(home / ".cache"),
        "XDG_DATA_HOME": str(home / ".local/share"),
        "XDG_STATE_HOME": str(home / ".local/state"),
        "TMPDIR": str(home / "tmp"),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "TERM": "dumb",
        "COLUMNS": "100",
        "NO_COLOR": "1",
        "CI": "1",
        "NODE_NO_WARNINGS": "1",
        # No AWS: a block that reaches for it stops at credential resolution, with no file, profile or metadata read.
        "AWS_CONFIG_FILE": os.devnull,
        "AWS_SHARED_CREDENTIALS_FILE": os.devnull,
        "AWS_EC2_METADATA_DISABLED": "true",
        "AWS_REGION": "us-east-1",
        # No container daemon either.
        "DOCKER_HOST": f"unix://{root / 'no-docker.sock'}",
        "CONTAINER_HOST": f"unix://{root / 'no-podman.sock'}",
        "UV_OFFLINE": "1",
        "UV_NO_PROGRESS": "1",
        "PIP_NO_INDEX": "1",
        "npm_config_offline": "true",
        "NO_PROXY": "",
        "no_proxy": "",
    }
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        env[name] = proxy
    return env


def marker_env(block) -> dict[str, str]:
    """The variables a marker's env="A=1,B=2" sets, for its own block only."""
    pairs = "" if block.marker is None else str(block.marker.keys.get("env", ""))
    env = {}
    for pair in pairs.split(","):
        name, sep, value = pair.strip().partition("=")
        if sep:
            env[name] = value
    return env


def block_fixture(block) -> str:
    """The fixture project a block runs in: its marker's fixture=, or the default."""
    checks = load_docs_checks()
    if block.marker is None:
        return checks.DEFAULT_FIXTURE
    return str(block.marker.keys.get("fixture", checks.DEFAULT_FIXTURE))


def starts_session(block, fixture_in_use: str | None) -> bool:
    """Whether the runner starts a new session for a block it runs or saves.

    It does at a page's first such block, at a block marked fresh, and at a block on another fixture than the session in use.
    A new session holds only session_environment, and nothing an earlier block set.
    """
    # fresh is a bare word, so a marker that parses holds True or no entry (docs_checks._parse_marker refuses fresh=<value>).
    # The test is for True itself, not for truthiness: a value that got past the parser as a string would otherwise start a
    # session or not by whether the string is empty.
    fresh = block.marker is not None and block.marker.keys.get("fresh") is True
    return fixture_in_use is None or fresh or block_fixture(block) != fixture_in_use


def page_sessions(page) -> list[tuple[int, str, object]]:
    """(session number, the session's fixture, block) for each block a page's run runs or saves, in page order. Output
    samples are compared, not run, so they start no session and are left out."""
    samples = compared_samples(page)
    sessions: list[tuple[int, str, object]] = []
    number, fixture = 0, None
    for block in session_blocks(page):
        if id(block) in samples:
            continue
        if starts_session(block, fixture):
            number += 1
            fixture = block_fixture(block)
        sessions.append((number, fixture, block))
    return sessions


def _refusing_port() -> tuple[socket.socket, int]:
    """A socket and a loopback port on which connections are refused at once.

    On Linux a bound, never-listening socket answers a connection with a reset, and holding it keeps the port from being
    handed to another process. On macOS a connection to such a socket is not answered and the client waits out its timeout,
    so there the socket is closed once the port is read: a port nothing holds is refused by every OS.
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    if sys.platform != "linux":
        sock.close()
    return sock, port


def _copy_fixture(source: Path, target: Path) -> None:
    """Copy a fixture project into a session. A ``.keep`` file holds an empty directory in git, so it makes that directory
    and is not copied; ``__pycache__`` is never part of a fixture."""
    for path in sorted(source.rglob("*")):
        relative = path.relative_to(source)
        if "__pycache__" in relative.parts or path.suffix == ".pyc":
            continue
        destination = target / relative
        if path.is_dir():
            destination.mkdir(parents=True, exist_ok=True)
        elif path.name != ".keep":
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, destination)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)


def cli_entry(code_root: Path) -> Path:
    """The built CLI's entry script, from the bin entry of packages/cli/package.json."""
    checks = load_docs_checks()
    bin_path = checks.cli_bin_path(code_root) or "lib/bin/cfq.js"
    return code_root / "packages" / "cli" / bin_path


def _write_shim(session_bin: Path, code_root: Path) -> None:
    """A ``cfq`` on the session's PATH: node running the built CLI. A checkout that has not been built gets a message that
    says so, instead of a shell's "not found" for a command the reader is told to run."""
    entry = cli_entry(code_root)
    node = shutil.which("node") or "node"
    session_bin.mkdir(parents=True, exist_ok=True)
    shim = session_bin / "cfq"
    shim.write_text(
        "#!/bin/sh\n"
        f"entry={shlex.quote(str(entry))}\n"
        'if [ ! -f "$entry" ]; then\n'
        '  echo "cfq: $entry does not exist; run yarn build in the checkout first" >&2\n'
        "  exit 127\n"
        "fi\n"
        f'exec {shlex.quote(node)} "$entry" "$@"\n',
        encoding="utf-8",
    )
    shim.chmod(0o755)


@dataclass
class Session:
    root: Path
    fixture: str
    cwd: Path
    env: dict[str, str]
    blocked_port: socket.socket = field(repr=False)
    #: The fixture copy the page runs in; save-as paths are relative to it.
    project: Path | None = None


_SHELL_PRELUDE = """\
__cfq_docs_state=$1
__cfq_docs_cwd=$2
__cfq_docs_save() {
  __cfq_docs_rc=$?
  env -0 > "$__cfq_docs_state"
  pwd > "$__cfq_docs_cwd"
  exit "$__cfq_docs_rc"
}
trap __cfq_docs_save EXIT
set -a
set -e
(set -o pipefail) 2>/dev/null && set -o pipefail
"""


class PageRunner:
    """Runs one page's blocks in one session and returns a result per block."""

    def __init__(
        self,
        page,
        scratch: Path,
        default_timeout: float | None = None,
        docs_root: Path | None = None,
        code_root: Path | None = None,
    ):
        self.checks = load_docs_checks()
        self.page = page
        # Fixtures are docs data, so they come from the docs tree; the CLI and node_modules come from the code tree.
        self.docs_root = docs_root or REPO_ROOT
        self.code_root = code_root or REPO_ROOT
        self.scratch = scratch
        self.default_timeout = default_timeout or self.checks.DEFAULT_TIMEOUT_S
        self.session: Session | None = None

    # -- sessions ----------------------------------------------------------

    def _base_env(self, root: Path, port: int) -> dict[str, str]:
        home = root / "home"
        for sub in (".config", ".cache", ".local/share", ".local/state", "tmp"):
            (home / sub).mkdir(parents=True, exist_ok=True)
        session_bin = root / "bin"
        _write_shim(session_bin, self.code_root)
        return session_environment(root, port, session_path(session_bin))

    def _start(self, fixture: str) -> Session:
        if self.session is not None:
            self.session.blocked_port.close()
        root = Path(tempfile.mkdtemp(prefix="session-", dir=self.scratch))
        work = root / "project"
        source = self.docs_root / self.checks.DOC_FIXTURES_DIR / fixture
        work.mkdir()
        _copy_fixture(source, work)
        modules = self.code_root / "node_modules"
        if modules.is_dir() and not (work / "node_modules").exists():
            (work / "node_modules").symlink_to(modules, target_is_directory=True)
        port, port_number = _refusing_port()
        env = self._base_env(root, port_number)
        self.session = Session(root=root, fixture=fixture, cwd=work, env=env, blocked_port=port, project=work)
        return self.session

    def close(self) -> None:
        if self.session is not None:
            self.session.blocked_port.close()
            self.session = None

    # -- blocks ------------------------------------------------------------

    def _marker_value(self, block, key: str, default):
        if block.marker is None:
            return default
        return block.marker.keys.get(key, default)

    def _run_process(
        self, argv: list[str], cwd: Path, env: dict[str, str], timeout: float
    ) -> tuple[int | None, str, bool]:
        process = subprocess.Popen(
            argv,
            cwd=cwd,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        try:
            output, _ = process.communicate(timeout=timeout)
            return process.returncode, output.decode("utf-8", errors="replace"), False
        except subprocess.TimeoutExpired:
            # The block's own children share its session; end all of them.
            os.killpg(process.pid, signal.SIGKILL)
            output, _ = process.communicate()
            return None, output.decode("utf-8", errors="replace"), True

    def _save(self, block, session: Session) -> tuple[Path | None, str | None]:
        """Write a save-as block into the session's project: (path, or why it was refused).

        The path must stay inside the project: no absolute path, no "..", and no existing link on the way, since a link
        could point anywhere.
        """
        relative = block.save_as
        problem = self.checks.save_as_problem(relative)
        if problem:
            return None, f"save-as refused: {problem}"
        project = session.project or session.cwd
        target = project
        for part in [p for p in relative.replace("\\", "/").split("/") if p not in ("", ".")]:
            target = target / part
            if target.is_symlink():
                return None, f"save-as refused: {relative} goes through a link ({target.name})"
        if not target.resolve().is_relative_to(project.resolve()):
            return None, f"save-as refused: {relative} leaves the page's project"
        if target.is_dir():
            return None, f"save-as refused: {relative} is a directory"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(block.body + "\n", encoding="utf-8")
        return target, None

    def run_block(self, block) -> BlockResult:
        session = self.session
        if starts_session(block, None if session is None else session.fixture):
            session = self._start(block_fixture(block))
        if block.save_as:
            _saved, refused = self._save(block, session)
            if refused or block.mode != "run":
                return BlockResult(
                    page=self.page.rel,
                    line=block.fence_line,
                    lang=block.lang,
                    command=f"save-as={block.save_as}",
                    expected="0",
                    exit_code=None if refused else 0,
                    output="",
                    seconds=0.0,
                    refused=refused,
                )
        timeout = float(self._marker_value(block, "timeout", self.default_timeout))
        expected = str(self._marker_value(block, "expect-exit", "0"))
        block_env = marker_env(block)
        env = {**session.env, **block_env}
        started = time.monotonic()

        body = self.checks.console_commands(block.body) if block.lang in self.checks.CONSOLE_LANGS else block.body
        script = session.root / f"block-{block.fence_line}.sh"
        script.write_text(_SHELL_PRELUDE + body + "\n", encoding="utf-8")
        state = session.root / "state.env"
        cwd_file = session.root / "state.cwd"
        interpreter = "sh" if block.lang == "sh" else "bash"
        code, output, timed_out = self._run_process(
            [interpreter, str(script), str(state), str(cwd_file)], session.cwd, env, timeout
        )
        self._carry_state(session, state, cwd_file, block_env)

        project = session.project or session.cwd
        home = session.root / "home"
        paths = {
            (str(project), "."),
            (str(project.resolve()), "."),
            (str(home), "~"),
            (str(home.resolve()), "~"),
        }
        return BlockResult(
            page=self.page.rel,
            line=block.fence_line,
            lang=block.lang,
            command=body,
            expected=expected,
            exit_code=code,
            output=output,
            seconds=time.monotonic() - started,
            timed_out=timed_out,
            paths=tuple(sorted(paths)),
        )

    def compare_sample(self, block, shown: BlockResult) -> BlockResult:
        """An output sample against the output of the block it shows."""
        paths = shown.paths + tuple(self.checks.SAMPLE_PATHS)
        problem = self.checks.output_sample_problem(block.body, shown.output, paths)
        line = block.body_line + problem[0] if problem else block.fence_line
        return BlockResult(
            page=self.page.rel,
            line=line,
            lang=block.lang,
            command=block.body,
            # The sample has no exit code of its own; mismatch carries its verdict.
            expected="0",
            exit_code=0,
            output=shown.output,
            seconds=0.0,
            mismatch=(f"{problem[1]!r} is not in the output of the block at line {shown.line}" if problem else None),
        )

    @staticmethod
    def _carry_state(session: Session, state: Path, cwd_file: Path, block_env: dict[str, str]) -> None:
        """Take the environment and directory a shell block ended with into the session."""
        if state.is_file():
            entries = state.read_bytes().split(b"\0")
            carried = {}
            for entry in entries:
                name, sep, value = entry.decode("utf-8", errors="replace").partition("=")
                if sep and name and not name.startswith("__cfq_docs"):
                    carried[name] = value
            # A marker's env= applies to its block only.
            for name in block_env:
                if name in session.env:
                    carried[name] = session.env[name]
                else:
                    carried.pop(name, None)
            if carried:
                session.env = carried
            state.unlink()
        if cwd_file.is_file():
            directory = Path(cwd_file.read_text(encoding="utf-8").strip())
            if directory.is_dir():
                session.cwd = directory
            cwd_file.unlink()

    def run(self) -> list[BlockResult]:
        samples = compared_samples(self.page)
        results: dict[int, BlockResult] = {}
        try:
            ordered = []
            for block in session_blocks(self.page):
                shown = samples.get(id(block))
                if shown is not None:
                    ordered.append(self.compare_sample(block, results[id(shown)]))
                    continue
                results[id(block)] = self.run_block(block)
                ordered.append(results[id(block)])
            return ordered
        finally:
            self.close()


def failure_report(results: list[BlockResult]) -> str:
    failed = [r for r in results if not r.ok]
    lines = [f"{len(failed)} of {len(results)} runnable block(s) failed."]
    for position, result in enumerate(failed):
        lines.append("")
        if position:
            lines.append("  (after an earlier failure on this page; this one may follow from it)")
        lines.append(result.report())
    return "\n".join(lines)
