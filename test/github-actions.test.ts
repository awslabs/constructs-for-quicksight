// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isScalar, parse, parseDocument, visit } from 'yaml';
import { messageOf } from './helpers/message-of';
import { spawnBash } from './support/bash';
import { imageReferenceProblem } from './support/image-rule';
import {
  ADAPTER_PYPROJECT,
  adapterBuildRequires,
  adapterIdentity,
  adapterIdentityOf,
  type BuildRequirement,
  buildRequirements,
  normalizeProjectName,
  pyprojectString,
  satisfiesRequirement,
} from './support/pyproject';
import { VERSION_READS, VERSION_REFUSALS } from './support/pyproject-cases';
import { scriptCommands } from './support/shell-commands';
import { environmentOf, needsOf } from './support/workflow-jobs';
import {
  gitBlobId,
  V1_ADAPTER_PYPROJECT_BLOB,
  V1_ADAPTER_PYPROJECT_TEXT,
  V1_COMMIT,
} from './support/v1-adapter';

// The rules the GitHub Actions workflows under .github/workflows are held to, in the manner of test/gitlab-ci.test.ts and
// test/ci-supply-chain.test.ts: a reader function per rule that returns the problems it finds, proven on planted good and bad
// input (a rule that cannot fail is documentation), then run over every workflow file. A new workflow file is read by every
// rule the moment it lands; nothing here names a file except where a rule is about one. The shell functions of release.yml
// (staging, the clash and stray checks, the release options), the decision of the ci-gate job, and the five release steps
// that call gh (the ci-gate check and the environment check of verify-tag, the tag check and the release step of github-release,
// and the docs dispatch of dispatch-docs, run whole against stand-in functions) are run here on planted input, by the shell and
// the node that run them in the workflow. The stand-ins replace gh only: the steps read JSON with node, which these tests run in,
// and never with jq.
// The scripts need what the runner has: bash 4 or later (`mapfile`) and the GNU tools (`find -printf`, `stat -c`, `sha256sum`),
// so these tests run on a Linux host and not on a stock macOS one, which has bash 3 and the BSD tools.

const root = join(__dirname, '..');
const WORKFLOWS = '.github/workflows';
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

/** The `defaults.run` block of a workflow or a job: the shell and the directory every `run` step starts in. */
interface Defaults {
  readonly run?: { readonly shell?: unknown; readonly 'working-directory'?: unknown };
}

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, unknown>>;
  /** The keys that change whether a step runs, where it runs, or whether its failure counts. */
  readonly if?: unknown;
  readonly 'continue-on-error'?: unknown;
  readonly 'working-directory'?: unknown;
  readonly shell?: unknown;
}

interface WorkflowJob {
  readonly name?: string;
  readonly if?: unknown;
  readonly needs?: string | string[];
  readonly outputs?: Readonly<Record<string, unknown>>;
  readonly 'runs-on'?: unknown;
  readonly 'continue-on-error'?: unknown;
  readonly secrets?: unknown;
  readonly defaults?: Defaults;
  readonly permissions?: unknown;
  readonly environment?: unknown;
  readonly container?: unknown;
  readonly services?: Readonly<Record<string, unknown>>;
  readonly uses?: string;
  readonly env?: Readonly<Record<string, unknown>>;
  readonly steps?: Step[];
}

interface Workflow {
  readonly on?: unknown;
  readonly permissions?: unknown;
  /** The title of each run in the list of runs: a string, which may hold expressions. */
  readonly 'run-name'?: unknown;
  readonly concurrency?: { readonly group?: unknown; readonly 'cancel-in-progress'?: unknown };
  readonly env?: Readonly<Record<string, unknown>>;
  readonly defaults?: Defaults;
  readonly jobs: Readonly<Record<string, WorkflowJob>>;
}

/** A workflow as GitHub reads it: YAML 1.2, in which `on` stays an ordinary key. */
const parseWorkflow = (text: string): Workflow => parse(text) as Workflow;

/** Every workflow file as [file name, text], by name. */
function workflowFiles(): [string, string][] {
  return readdirSync(join(root, WORKFLOWS))
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name): [string, string] => [name, read(`${WORKFLOWS}/${name}`)]);
}

const files = workflowFiles();
const textOf = (name: string): string => {
  const found = files.find(([file]) => file === name);
  if (found === undefined) throw new Error(`${WORKFLOWS}/${name} does not exist`);
  return found[1];
};
const ci = parseWorkflow(textOf('ci.yml'));
const release = parseWorkflow(textOf('release.yml'));
const docsDeploy = parseWorkflow(textOf('docs-deploy.yml'));
// `merge: true` as test/gitlab-ci.test.ts reads the file: GitLab applies YAML merge keys, the yaml package's default does not.
const gitlab = parse(read('.gitlab-ci.yml'), { merge: true }) as Record<string, unknown> & {
  readonly variables: Readonly<Record<string, unknown>>;
};

/**
 * The jobs of ci.yml. build is the compile alone and build-lint-test builds, lints and tests in one job (lint and test are two
 * jobs of .gitlab-ci.yml, after its build job); ci-gate is this file's own; every other name is the job of .gitlab-ci.yml of
 * that name.
 */
const CI_JOBS: string[] = [
  'build',
  'build-lint-test',
  'drift-check',
  'schema-drift',
  'schema-gen-test',
  'jsii-dry',
  'dep-audit',
  'secret-scan',
  'scrub-generic',
  'dotnet-target-gate',
  'cfn-lint',
  'sast',
  'adapter-build',
  'pacmak',
  'adapter-python',
  'smoke-typescript',
  'smoke-python',
  'smoke-java',
  'smoke-dotnet',
  'smoke-go',
  'smoke-compare',
  'widgets-browser',
  'ci-gate',
];
const RELEASE_JOBS: string[] = [
  'verify-tag',
  'build-release',
  'build-adapter',
  'stage-release',
  'github-release',
  'dispatch-docs',
];

/** The two jobs a `schedule` event may start, as in .gitlab-ci.yml: advisories and secrets are what a calendar can change. */
const SCANNERS: string[] = ['dep-audit', 'secret-scan'];

/** The one other job a `schedule` event starts: the gate that runs on every event and reports the scanners' results there. */
const SCHEDULE_GATE = 'ci-gate';

/**
 * The jobs that may hold a write permission, by workflow file. github-release writes the release (contents), and it waits for the
 * owner's approval in the `release` environment. dispatch-docs starts the docs run for the release (actions) once github-release
 * has passed, and holds no other write. deploy of docs-deploy.yml pushes the gh-pages branch (contents) and holds that permission
 * on every push to main. Its gate is the deployment policy of the `docs` environment, an owner setting that no file of this
 * repository holds. Everything else reads, and no job asks for an identity token (id-token).
 */
const GATED_WRITES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  'docs-deploy.yml': { deploy: ['contents'] },
  'release.yml': { 'dispatch-docs': ['actions'], 'github-release': ['contents'] },
};

/** The environment the writer job waits behind: its reviewer approves before the release is made. */
const WRITER_ENVIRONMENT = 'release';

/**
 * The jobs that write with no environment of their own, by workflow file, each with the one job it is gated through: dispatch-docs
 * needs github-release directly, and github-release waits in WRITER_ENVIRONMENT for the owner's approval before the release is
 * made and fails unless GitHub reports the release as immutable. Every other job that writes names an environment of its own. A
 * re-run of dispatch-docs asks for no approval, and that is acceptable: the job can only dispatch docs-deploy.yml again for the
 * same tag, which it takes from the output of verify-tag in the first run of the workflow, and the deploy job of docs-deploy.yml
 * waits behind the policy of the `docs` environment.
 */
const GATED_THROUGH: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'release.yml': { 'dispatch-docs': 'github-release' },
};

/** The environment the deploy job of docs-deploy.yml names: its deployment policy, an owner setting, gates the push to gh-pages. */
const DOCS_ENVIRONMENT = 'docs';

/**
 * The jobs whose `uv pip install` carries no `--require-hashes`, by workflow file. adapter-python installs the adapter's own
 * dependencies from its pyproject, as the job of the same name in .gitlab-ci.yml does, and the core wheel from the build; no
 * requirements file with hashes exists for either. Every other `uv pip install` reads a hashed requirements file. The exemption
 * is for `uv pip install` alone: a `uv build` carries `--require-hashes` and `--build-constraints` in every job, this one's too,
 * although the one build of the adapter is the adapter-build job's.
 */
const UNHASHED_UV_JOBS: Readonly<Record<string, readonly string[]>> = {
  'ci.yml': ['adapter-python'],
};

/** The steps of release.yml that the tests read by name: those of build-release, then of build-adapter, then of stage-release. */
const JSII_BUILD_STEP = 'Build, package and check';
const VERSIONS_STEP = 'Check the toolchain and the package versions';
const STAGE_STEP = 'Stage the assets';
const JSII_UPLOAD_STEP = 'Upload the jsii assets';
const TAG_CHECKOUT_STEP = 'Check out the commit of the tag';
const WORKFLOW_CHECKOUT_STEP =
  'Check out the build requirements of the commit the workflow runs from';
const ADAPTER_VERSION_STEP = 'Check the version of the adapter';
const CONSTRAINTS_STEP = 'Put the build requirements in place';
const UV_STEP = 'Install uv';
const ADAPTER_STEP = 'Build the Python adapter';
const ADAPTER_DIGESTS_STEP = 'Take the digests of the files of the Python adapter';
const ADAPTER_UPLOAD_STEP = 'Upload the files of the Python adapter';
const MERGE_STEP = 'Merge the files and write SHA256SUMS over the attached names';
const UPLOAD_STEP = 'Upload the release assets';
const DOWNLOAD_STEP = 'Download the release assets';
const SUMS_CHECK_STEP =
  'Check the downloaded assets against the digest that stage-release recorded';
const TAG_CHECK_STEP = 'Check that the tag still names the commit that was built';
const RELEASE_STEP = 'Create the release as a draft, attach the assets, check them and publish it';
/**
 * The job of release.yml that starts the docs run and its one step, and the step of docs-deploy.yml that resolves what a run
 * publishes.
 */
const DOCS_JOB = 'dispatch-docs';
const DOCS_STEP = 'Publish the docs for the release';
const DEPLOY_RESOLVE_STEP = 'Resolve the ref';
const CI_GATE_STEP = 'Require the ci-gate check run to have succeeded on the commit';
const ENV_CHECK_STEP = 'Require a reviewer on the release environment';

/** The step of the adapter-build job of ci.yml that runs the build of the adapter. */
const CI_ADAPTER_BUILD_STEP = 'Build the adapter with its pinned build requirements';

/**
 * The steps of ci.yml that keep, fetch and use the files of that build: the upload of the adapter-build job, and in the
 * adapter-python job the download, the first run of the suite (the editable install) and the second (the shipped wheel).
 */
const CI_ADAPTER_UPLOAD_STEP = 'Upload the adapter files';
const CI_ADAPTER_DOWNLOAD_STEP = 'Download the adapter files';
const CI_SUITE_STEP = 'Run the adapter suite';
const CI_SHIPPED_STEP = 'Run the adapter suite against the wheel that a release ships';

/**
 * The names of the programs that a build runs or fetches: package managers, language runtimes and toolchains of the jsii and Python
 * builds, and the tools that reach a network. A program counts by the last part of its path, so `/usr/bin/python3` and
 * `node_modules/.bin/tsc` are the programs `python3` and `tsc`.
 */
const BUILD_TOOL_NAME =
  /^(?:uvx?|yarn|npm|npx|pnpm|pip(?:3(?:\.\d+)?)?|pipx|python3?(?:\.\d+)?|node|java|mvn|gradle|dotnet|go|jsii(?:-pacmak)?|projen|tsc|docker|podman|curl|wget|gh)$/;

/** The programs that run text or a file as a script of their own: the shells, `source`, `.`, `eval` and `trap`. */
const SCRIPT_RUNNERS = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'source', '.', 'eval', 'trap']);

/**
 * What a script starts that a step which runs nothing of the builds must not: a program of the builds or one that reaches a
 * network, a shell or a file run as a script, a file started by its path (a downloaded or a built file among them), a command word
 * that is known only when the script runs (the word of a command, and the word that a wrapper starts), and anything of the script
 * that the reader of its commands could not follow. The messages that the script prints, its comments and its arguments are no
 * commands and are not read as ones. This list of what must not start passes on every program that the reader gets wrong; a step
 * that can name the programs it starts holds its heads to that list as well.
 */
function buildToolProblems(script: string): string[] {
  const { heads, unreadable } = scriptCommands(script);
  const problems = unreadable.map((why) => `the script is not read to its end: ${why}`);
  for (const head of heads) {
    const program = head.text.split('/').pop() ?? head.text;
    if (BUILD_TOOL_NAME.test(program)) {
      problems.push(
        `${head.raw}: starts ${program}, a program of the builds or a tool that reaches a network`,
      );
    } else if (SCRIPT_RUNNERS.has(program) && !(head.kind === 'argument' && program === '.')) {
      problems.push(`${head.raw}: runs text or a file as a script`);
    } else if (head.kind !== 'argument' && head.dynamic) {
      problems.push(`${head.raw}: a command word that is known only when the script runs`);
    } else if (head.kind !== 'argument' && head.text.includes('/')) {
      problems.push(`${head.raw}: starts a file by its path`);
    }
  }
  return problems;
}

/** What a jsii package.json holds that the release reads: the package name and the names of its targets. */
interface PackageManifest {
  readonly name: string;
  readonly jsii: {
    readonly targets: {
      readonly python: { readonly distName: string };
      readonly java: { readonly maven: { readonly groupId: string; readonly artifactId: string } };
      readonly dotnet: { readonly packageId: string };
      readonly go: { readonly packageName: string };
    };
  };
}

/** The hashed build requirements of the Python adapter, which the release workflow passes to `uv build`. */
const ADAPTER_CONSTRAINTS = 'tools/adapter-build-constraints.txt';

/**
 * What the build backend asks for when the adapter is built editable, in the form that the backend gives it: the answer of
 * `get_requires_for_build_editable()` of the hatchling that the constraints pin, read with that file installed. A wheel and an sdist
 * ask for nothing beyond the backend. The editable installs of both CI files and of the README pass the constraints as well, so the
 * file pins this requirement too, and the input of the recipe in its header names it. A new hatchling is read again.
 */
const EDITABLE_REQUIRES = 'editables~=0.3';

/**
 * The command that builds the Python adapter against its hashed build requirements. It is one text in three places: a line of the
 * build step of release.yml, the step of the adapter-build job of ci.yml, and a line of the script of the adapter-build job of
 * .gitlab-ci.yml, each run in the repository root. The two CI jobs wait for nothing and run it on every change, so a constraints
 * file that has gone stale fails at the start of the run and not when a release is cut.
 */
const ADAPTER_BUILD_COMMAND = `uv build --require-hashes --build-constraints ${ADAPTER_CONSTRAINTS} --out-dir adapter-dist adapters/python/cfq-sqlalchemy`;

/**
 * The command that installs the Python adapter for its suite, run in `adapters/python/cfq-sqlalchemy`. The core wheel stands in
 * the same command as the editable install, so that the dependency of the adapter on `cfq-core` is met by that file and not by a
 * lookup of the name on an index: this project publishes nothing to PyPI, and anyone can register the name there. The editable
 * build takes the build requirements that a release pins, so CI builds the adapter with the backend that a release uses. It is
 * one text in three places: a line of the Development block of the adapter's README, a line of the step that runs the suite in
 * the adapter-python job of ci.yml, and a line of the script of the adapter-python job of .gitlab-ci.yml.
 */
const ADAPTER_INSTALL_COMMAND = `uv pip install --python .venv --build-constraints ../../../${ADAPTER_CONSTRAINTS} ../../../packages/core/dist/python/cfq_core-*.whl -e '.[sqlmodel,test]'`;

/**
 * The first install of the commands below: the core wheel and the shipped wheel with no extras, not editable. It is what the install
 * page installs, so a runtime dependency that the wheel names only through an extra is missing after it, and the import that
 * follows fails.
 */
const SHIPPED_BARE_INSTALL_COMMAND =
  'uv pip install --python .venv-shipped ../../../packages/core/dist/python/cfq_core-*.whl "$1"';

/** The second install: the same wheels, with the extras that the suite needs (sqlmodel and pytest). */
const SHIPPED_INSTALL_COMMAND =
  'uv pip install --python .venv-shipped ../../../packages/core/dist/python/cfq_core-*.whl "$1[sqlmodel,test]"';

/**
 * The line that imports the package after the first install, in a process of its own, and checks where it came from: the file of
 * `cfq_sqlalchemy` has to lie under the prefix of the second environment, so that an editable install, or `src/` on the path,
 * fails the job and does not pass for the wheel. The import is the check that the wheel runs with the dependencies that it names.
 * It cannot see what the suite imports, which the conftest of the adapter checks from inside the pytest process.
 */
const SHIPPED_ORIGIN_COMMAND = `.venv-shipped/bin/python -I -c 'import sys, cfq_sqlalchemy; origin = cfq_sqlalchemy.__file__; print(origin); sys.exit(0 if origin.startswith(sys.prefix) else 1)'`;

/**
 * The last line: the pytest of the second environment, with the variable that makes the conftest of the adapter check, from inside
 * the pytest process, that the package it imports is the installed one with the files of src/cfq_sqlalchemy.
 */
const SHIPPED_PYTEST_COMMAND = 'CFQ_SHIPPED_WHEEL=1 .venv-shipped/bin/pytest -q -ra';

/**
 * The commands that run the suite against the wheel that a release ships, in `adapters/python/cfq-sqlalchemy`, after the output of
 * the adapter-build job is downloaded to adapter-dist at the repository root. They name the one wheel of that build and hold the
 * name to a file (an unmatched glob is one name that is no file), create an environment of its own, install the wheel into it with
 * the core wheel in the same command and no extras, import the package there and check where it came from, then add the extras
 * that the suite needs and run the pytest of that environment with CFQ_SHIPPED_WHEEL=1. It is one text in two places: the whole
 * script of the step "Run the adapter suite against the wheel that a release ships" of the adapter-python job of ci.yml, and the
 * end of the script of the adapter-python job of .gitlab-ci.yml.
 */
const ADAPTER_SHIPPED_COMMANDS: readonly string[] = [
  'set -- ../../../adapter-dist/cfq_sqlalchemy-*.whl',
  'test "$#" -eq 1',
  'test -f "$1"',
  'uv venv .venv-shipped',
  SHIPPED_BARE_INSTALL_COMMAND,
  SHIPPED_ORIGIN_COMMAND,
  SHIPPED_INSTALL_COMMAND,
  SHIPPED_PYTEST_COMMAND,
];

/** One requirement of a hashed constraints file: a package pinned to a version, the marker that limits it, and its file hashes. */
interface PinnedRequirement {
  readonly name: string;
  readonly version: string;
  readonly marker: string | undefined;
  readonly hashes: string[];
}

/**
 * The requirements of a constraints file that `uv pip compile --generate-hashes` wrote: a `name==version` line, with a marker
 * after ` ; ` where one applies, then one `--hash=sha256:<64 hex digits>` line for each file of that version. Comment lines and
 * the backslashes that end a line are skipped. Throws, naming the line or the package, on any other line, on a hash that comes
 * before the first requirement, on a package listed twice under one marker, and on a requirement with no hash: `uv build
 * --require-hashes` would take such a package with nothing to check its files against.
 */
function pinnedRequirements(text: string): PinnedRequirement[] {
  const found: PinnedRequirement[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/ \\$/, '').trim();
    if (line === '' || line.startsWith('#')) continue;
    const hash = /^--hash=sha256:([0-9a-f]{64})$/.exec(line);
    const pin = /^([A-Za-z0-9][A-Za-z0-9._-]*)==([0-9][A-Za-z0-9.!+_-]*)(?: ; (.+))?$/.exec(line);
    if (hash !== null) {
      const last = found.at(-1);
      if (last === undefined) throw new Error(`a hash comes before any requirement: ${line}`);
      last.hashes.push(hash[1]);
    } else if (pin !== null) {
      const [, name, version, marker] = pin;
      if (found.some((each) => each.name === name && each.marker === marker)) {
        throw new Error(`${name} is listed twice${marker === undefined ? '' : ` under ${marker}`}`);
      }
      found.push({ name, version, marker, hashes: [] });
    } else {
      throw new Error(`neither a pinned requirement nor a sha256 hash: ${line}`);
    }
  }
  const bare = found.find((each) => each.hashes.length === 0);
  if (bare !== undefined) throw new Error(`${bare.name}==${bare.version} has no hash`);
  return found;
}

/**
 * The problems of a constraints file against the requirements of the build system it serves. Each project that the build system
 * requires must be pinned once, for every Python (a pin under a marker leaves the other Pythons with nothing pinned), and the
 * pinned version must be one that every specifier of the requirement allows, the upper bounds included: a file that was made for
 * `hatchling>=1.25` and stays after the requirement became `hatchling>=1.25,<2`, or after the pin moved past it, is stale. Names
 * are compared as PEP 503 spells them. Throws for a pinned version that is not dotted numbers.
 */
function buildRequirementProblems(
  requires: readonly BuildRequirement[],
  pinned: readonly PinnedRequirement[],
): string[] {
  const problems: string[] = [];
  for (const need of requires) {
    const pins = pinned.filter(
      (each) => normalizeProjectName(each.name) === normalizeProjectName(need.name),
    );
    const pin = pins.find((each) => each.marker === undefined);
    if (pin === undefined) {
      problems.push(
        pins.length === 0
          ? `${need.text}: the build system requires ${need.name} and the constraints pin no such project`
          : `${need.text}: ${need.name} is pinned only under a marker, so another Python has no pin`,
      );
    } else if (!satisfiesRequirement(pin.version, need)) {
      problems.push(
        `${need.text}: the pin ${pin.name}==${pin.version} is outside what the requirement allows`,
      );
    }
  }
  return problems;
}

/**
 * The problems of a constraints file against what the build backend needs on the oldest Python that the adapter supports.
 * hatchling reads pyproject.toml with tomli on a Python that has no tomllib, which is every Python below 3.11, and `uv build
 * --require-hashes` takes no package that the constraints leave out. `uv pip compile --universal` gives the pin of tomli a marker
 * below 3.11; a file compiled for 3.11 or later has no tomli at all, and a pin under a marker that stops short of 3.11 leaves the
 * oldest Pythons with nothing. `requiresPython` is the `requires-python` of the adapter: only `>=3.<minor>` is read, and any other
 * spelling throws, so that the day it changes this reader is read and not skipped. An adapter that needs Python 3.11 or later
 * needs no tomli.
 */
function tomliProblems(pinned: readonly PinnedRequirement[], requiresPython: string): string[] {
  const lowest = /^>=3\.(\d+)$/.exec(requiresPython);
  if (lowest === null) {
    throw new Error(
      `requires-python is "${requiresPython}", which this reader does not model: only ">=3.<minor>" is read`,
    );
  }
  if (Number(lowest[1]) >= 11) return [];
  const pins = pinned.filter((each) => normalizeProjectName(each.name) === 'tomli');
  if (pins.length === 0) {
    return [
      `the adapter supports Python ${requiresPython.slice(2)} and later, hatchling reads pyproject.toml with tomli on every Python below 3.11, and the constraints pin no tomli`,
    ];
  }
  // A pin covers every Python below 3.11 when it has no marker, or a marker `python_full_version < '3.<minor>'` (or the same with
  // `python_version`) of 3.11 or later.
  const covers = (marker: string | undefined): boolean => {
    if (marker === undefined) return true;
    const bound = /^python_(?:full_)?version < '3\.(\d+)'$/.exec(marker);
    return bound !== null && Number(bound[1]) >= 11;
  };
  if (pins.some((each) => covers(each.marker))) return [];
  return [
    `tomli is pinned only under ${pins.map((each) => each.marker).join(' and ')}, which leaves some Python below 3.11 with no pin`,
  ];
}

/**
 * The keys that a pyproject.toml sets in the two tables that configure pytest, in the order they stand: `[tool.pytest]`, which
 * pytest reads as TOML from version 9, and `[tool.pytest.ini_options]`, which it reads as the options of an ini file. A key is
 * read as TOML reads it: indented or not, bare (a dotted bare key is read as the path that it spells) or a string in `"` or `'`.
 * A quoted key with an escape names another string than the one it spells, and this reader does not decode one, so it throws.
 */
function pytestOptionKeys(pyproject: string): string[] {
  const lines = pyproject.split('\n');
  return ['[tool.pytest]', '[tool.pytest.ini_options]'].flatMap((table) => {
    const start = lines.indexOf(table);
    if (start === -1) return [];
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => line.startsWith('['));
    return (end === -1 ? rest : rest.slice(0, end)).flatMap((line) => {
      const key = /^\s*(?:([\w.-]+)|"((?:[^"\\]|\\.)*)"|'([^']*)')\s*=/.exec(line);
      if (key === null) return [];
      const [, bare, basic, literal] = key;
      if (basic?.includes('\\')) {
        throw new Error(
          `the quoted key "${basic}" holds an escape, which this reader does not decode`,
        );
      }
      return [bare ?? basic ?? literal];
    });
  });
}

/**
 * A line of Python that edits the module search path: a call or an assignment on `sys.path`, a pytest fixture that prepends to it,
 * or PYTHONPATH set. The words in a comment or a docstring that name them are no edit.
 */
const SYS_PATH_EDIT =
  /\bsys\.path\s*(?:\.\s*\w+\s*\(|\+?=|\[)|\bsyspath_prepend\b|\bPYTHONPATH["']?\]?\s*=/;

/**
 * The problems of the lines that run the suite against the wheel that a release ships (ADAPTER_SHIPPED_COMMANDS, as a script or as
 * the end of one). Each is a way for the run to pass without testing the wheel: an install is editable, so the package is imported
 * from src/; it leaves the core wheel out, so the name cfq-core is looked up on an index; it goes to another environment; the first
 * install brings the extras, so a runtime dependency that only an extra names is not missing when the package is imported; the
 * package is never imported by a check that can fail on where it came from; the suite runs through `uv run`, which takes the
 * project environment, or without CFQ_SHIPPED_WHEEL=1, which switches on the check that the conftest makes from inside the pytest
 * process; the wheel is not the one file that a count and a file test hold the glob to; or the lines are not in the order that
 * each one needs the one before.
 */
function shippedProblems(lines: readonly string[]): string[] {
  const problems: string[] = [];
  const installAt = lines.flatMap((line, at) => (line.startsWith('uv pip install') ? [at] : []));
  if (installAt.length !== 2) {
    problems.push(
      `${installAt.length} lines run uv pip install, and the shipped wheel is installed by exactly two: with no extras, and with them`,
    );
  } else {
    for (const at of installAt) {
      const words = lines[at].split(' ');
      if (words[words.indexOf('--python') + 1] !== '.venv-shipped') {
        problems.push('an install does not go to the second environment, .venv-shipped');
      }
      if (words.includes('-e') || words.includes('--editable')) {
        problems.push('an install is editable, so the package is imported from src/');
      }
      if (!words.includes('../../../packages/core/dist/python/cfq_core-*.whl')) {
        problems.push(
          'an install does not name the core wheel, so cfq-core is looked up on an index',
        );
      }
    }
    if (lines[installAt[0]].split(' ').at(-1) !== '"$1"') {
      problems.push(
        'the first install is not the bare wheel, "$1", so an extra can bring in a dependency that the wheel does not name',
      );
    }
    if (!/^"\$1\[[a-z,]+\]"$/.test(lines[installAt[1]].split(' ').at(-1) ?? '')) {
      problems.push(
        'the second install does not end with the shipped wheel and its extras, "$1[...]"',
      );
    }
  }
  const glob = lines.findIndex((line) =>
    line.startsWith('set -- ../../../adapter-dist/cfq_sqlalchemy-*.whl'),
  );
  if (glob === -1)
    problems.push('the shipped wheel is not the glob of the wheel of the adapter build');
  const count = lines.indexOf('test "$#" -eq 1');
  if (count === -1) problems.push('nothing holds the glob to one wheel');
  const file = lines.indexOf('test -f "$1"');
  if (file === -1) {
    problems.push(
      'nothing holds the one name to a file, and a glob that matches nothing is one name',
    );
  }
  const venv = lines.indexOf('uv venv .venv-shipped');
  if (venv === -1) problems.push('the second environment is not created');
  const origin = lines.indexOf(SHIPPED_ORIGIN_COMMAND);
  if (origin === -1) {
    problems.push(
      'nothing checks that the package is imported from the second environment, in a process that imports it',
    );
  }
  if (lines.some((line) => /^uv run\b/.test(line))) {
    problems.push('uv run takes the project environment, not the second one');
  }
  if (lines.at(-1) !== SHIPPED_PYTEST_COMMAND) {
    problems.push(
      'the last line does not run the pytest of the second environment with CFQ_SHIPPED_WHEEL=1',
    );
  }
  const order = [
    glob,
    count,
    file,
    venv,
    installAt[0] ?? -1,
    origin,
    installAt[1] ?? -1,
    lines.length - 1,
  ];
  if (order.every((index) => index >= 0) && order.some((at, i) => i > 0 && at <= order[i - 1])) {
    problems.push(
      'the lines are not in the order glob, count, file test, environment, bare install, import check, extras install, suite',
    );
  }
  return problems;
}

/**
 * The problems of the step that runs the suite against the wheel that a release ships: it runs the commands of
 * ADAPTER_SHIPPED_COMMANDS as its whole script, in the directory of the adapter, which the paths of those commands resolve from,
 * and it has no env. A variable can change what pytest runs while no line of the script changes (PYTEST_ADDOPTS=--collect-only
 * ends the suite with no test run and no failure), so the step has none.
 */
function shippedStepProblems(step: Step): string[] {
  const problems: string[] = [];
  if (step['working-directory'] !== 'adapters/python/cfq-sqlalchemy') {
    problems.push(
      `the step runs in ${String(step['working-directory'])}, not in adapters/python/cfq-sqlalchemy, which the paths of its commands resolve from`,
    );
  }
  const run = (step.run ?? '').trimEnd();
  if (run !== ADAPTER_SHIPPED_COMMANDS.join('\n')) {
    problems.push(
      `the step runs ${JSON.stringify(run.split('\n'))}, which is not the commands of ADAPTER_SHIPPED_COMMANDS as its whole script`,
    );
  }
  if (step.env !== undefined) {
    problems.push(
      `the step sets env (${Object.keys(step.env ?? {}).join(', ')}), and a variable such as PYTEST_ADDOPTS can change what pytest runs`,
    );
  }
  return problems;
}

/**
 * The names of pip as a command word, with the directory in front of it taken off: `pip`, `pip3` and a version of it such as
 * `pip3.12`, as BUILD_TOOL_NAME names it. The readers of a pip command (the find-links lookups, the words of a command and the
 * install rules) take pip by this name.
 */
const PIP_COMMAND = /^pip(?:3(?:\.\d+)?)?$/;

/**
 * Whether an option word of pip is `--find-links` as the option parser of pip reads it. pip takes any unambiguous start of a
 * long option, and `--find-links` is the only long option of `pip install` and of pip itself that starts with `--fi`
 * (https://pip.pypa.io/en/stable/cli/pip_install/ and https://pip.pypa.io/en/stable/cli/pip/), so `--fi`, `--find` and
 * `--find-link=dist` are lookups, while `--f` is not: `--force-reinstall` starts with it too. uv takes no shortened long option,
 * so a word that only pip reads as `--find-links` is read as one for `uv pip install` and `uv pip sync` as well, the safe side.
 */
function isFindLinksPrefix(option: string): boolean {
  const name = option.replace(/=.*$/, '');
  return name.length >= '--fi'.length && '--find-links'.startsWith(name);
}

/**
 * Whether a text gives pip or uv a directory to look in, which leaves the name cfq-core to whatever an index answers beside it,
 * in any of the spellings that this reads: `--find-links` (with or without `=`) and the variables UV_FIND_LINKS and
 * PIP_FIND_LINKS wherever they stand, and, among the options of a `pip install`, `pip3 install`, `pip3.12 install`,
 * `uv pip install` or `uv pip sync` command (pip is named as PIP_COMMAND names it), `-f` (alone, with its value attached, or
 * with `=`), a cluster of short options that holds an f (`-qf`, `-Uf`) and an abbreviation of `--find-links` from `--fi`
 * (`--find dist`, `--find-link=dist`). A cluster is read as a lookup when its leading letters hold an f at all, the safe side:
 * an option that takes a value (`-r`, `-c`, `-e`, `-i`) takes the rest of the word, so `-rfoo.txt` reads as a lookup though it
 * is not one. The `-f` of another command (`rm -f`, `test -f`, `mvn -f`) is no lookup: a command ends at a newline, `;`, `&` or
 * `|`, and a line that ends in a backslash goes on in the next.
 */
function namesFindLinks(text: string): boolean {
  if (/--find-links|\b(?:UV|PIP)_FIND_LINKS\b/.test(text)) return true;
  return text
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n|[;&|]+/)
    .some((command) => {
      const words = command.split(/\s+/).map((word) => word.replace(/^[`"'(]+|[`"')]+$/g, ''));
      return words.some((word, at) => {
        if (!PIP_COMMAND.test(word.split('/').pop() ?? '')) return false;
        const rest = words.slice(at + 1);
        const verb = rest.findIndex((other) => other === 'install' || other === 'sync');
        const options = verb === -1 ? [] : rest.slice(verb + 1);
        return options.some((option) => /^-[A-Za-z]*f/.test(option) || isFindLinksPrefix(option));
      });
    });
}

/**
 * The HTTP methods that a script gives gh api, each as `--method <METHOD>` in capitals, once and in order, whatever the spelling
 * in the script: the flag parser of gh takes `--method M`, `--method=M`, `-X M`, `-XM` and `-X=M`, and M in any case, and it
 * takes the short flag at the end of a cluster of short flags (`-iX M`, `-iXM`, `-iX=M`). The shell takes a quote on each
 * side of a flag word and of M (`"--method" M`, and `("-X" "M")` in an array that a call gets as `"${verb[@]}"`), and it
 * removes a backslash that ends a line, so `--method \` with M on the next line is a method as well. A method that the script
 * knows only when it runs (`--method "${verb}"`) is named by the text of its word, so that a check which holds the set to two
 * methods fails on it. A cluster that ends in X in another command (`git clean -fdX`) is read as a method too, which fails
 * that check: the safe side.
 */
function methodOptions(script: string): string[] {
  const joined = script.replace(/\\\r?\n/g, '');
  const option =
    /(?<![\w-])["']?(?:--method["']?(?:\s+|=)|-[A-Za-z]*X["']?(?:\s+|=)?)["']?([^\s"']+)/g;
  const methods = [...joined.matchAll(option)].map((found) => `--method ${found[1].toUpperCase()}`);
  return [...new Set(methods)].sort();
}

/** The tool versions and checksums that ci.yml repeats from the top-level variables of .gitlab-ci.yml. */
const TOOL_KEYS: string[] = [
  'UV_VERSION',
  'UV_INSTALLER_SHA256',
  'OSV_SCANNER_VERSION',
  'OSV_SCANNER_SHA256',
  'GITLEAKS_VERSION',
  'GITLEAKS_SHA256',
];

/** The jobs `id` needs, directly or through the jobs it needs, each once. */
function upstreamJobs(workflow: Workflow, id: string, seen: string[] = []): string[] {
  for (const need of needsOf(workflow.jobs[id])) {
    if (!seen.includes(need)) {
      seen.push(need);
      upstreamJobs(workflow, need, seen);
    }
  }
  return seen;
}

/** True when `id` needs `target` directly or through the jobs it needs. */
const dependsOn = (workflow: Workflow, id: string, target: string): boolean =>
  upstreamJobs(workflow, id).includes(target);

/** The lines a rule reads for a literal: every line that is not a comment, with its 1-based number. */
function codeLines(text: string): [number, string][] {
  return text
    .split('\n')
    .map((line, index): [number, string] => [index + 1, line])
    .filter(([, line]) => !/^\s*#/.test(line));
}

/**
 * The text of a script or a file without its comment lines: what a rule counts or searches for a literal. A comment can name a
 * call that the code leaves out, or the call that a rule forbids, and a rule that read it would change its answer with no change in
 * what the workflow does.
 */
const codeText = (text: string): string =>
  codeLines(text)
    .map(([, line]) => line)
    .join('\n');

// ---------------------------------------------------------------------------------------------------------------------
// Rule 1: every `uses:` is pinned at a 40-hex commit sha, and the comment after it names the release the sha is.

const SHA_PINNED = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/;
const DOCKER_PINNED = /^docker:\/\/\S+@sha256:[0-9a-f]{64}$/;
const VERSION_COMMENT = /^v\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?$/;
const USES_LINE = /^\s*(?:-\s+)?uses:\s*(['"]?)([^\s'"#]+)\1\s*(?:#\s*(.*?))?\s*$/;

/** The `uses` values of a parsed workflow: each step's, and a job's own when it calls a reusable workflow. */
function usesValues(workflow: Workflow): string[] {
  return Object.values(workflow.jobs).flatMap((job) => [
    ...(job.uses === undefined ? [] : [job.uses]),
    ...(job.steps ?? []).flatMap((step) => (step.uses === undefined ? [] : [step.uses])),
  ]);
}

/**
 * Every `uses` key of a workflow with the 1-based line its value is written on, read from the nodes of the document: text that
 * only looks like a uses line, inside a block scalar, is not a node, so it can neither stand in for a `uses` nor hide one. An
 * alias is not followed, so an anchored `uses` counts once, where it is written.
 */
function usesNodes(text: string): [number, string][] {
  const found: [number, string][] = [];
  visit(parseDocument(text), {
    Pair(_key, pair) {
      if (
        isScalar(pair.key) &&
        pair.key.value === 'uses' &&
        isScalar(pair.value) &&
        typeof pair.value.value === 'string'
      ) {
        const offset = pair.value.range?.[0] ?? 0;
        found.push([text.slice(0, offset).split('\n').length, pair.value.value]);
      }
    },
  });
  return found;
}

/**
 * The problems of the `uses` values of one workflow. The version comment is not in the parsed document, so each `uses` node is
 * read on its own line of the text, and a `uses` written in a form that line reader does not read (a flow mapping, a value on
 * the next line) is a problem of its own. Every `uses` of the parsed workflow must be one of the nodes.
 */
function usesProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  const lines = text.split('\n');
  const nodes = usesNodes(text);
  for (const [number, value] of nodes) {
    const where = `${file}:${number}`;
    const line = lines[number - 1] ?? '';
    const match = USES_LINE.exec(line);
    if (match === null || match[2] !== value) {
      problems.push(`${where}: cannot read the uses line: ${line.trim()}`);
      continue;
    }
    const reference = match[2];
    if (reference.startsWith('./')) continue; // a local action is part of this checkout
    if (reference.startsWith('docker://')) {
      if (!DOCKER_PINNED.test(reference)) {
        problems.push(`${where}: ${reference} is not pinned by a sha256 digest`);
      }
    } else if (!SHA_PINNED.test(reference)) {
      problems.push(`${where}: ${reference} is not pinned by a 40-hex commit sha`);
    } else if (!VERSION_COMMENT.test(match[3] ?? '')) {
      problems.push(`${where}: ${reference} has no version comment such as "# v1.2.3"`);
    }
  }
  const held = new Set(nodes.map(([, value]) => value));
  for (const reference of new Set(usesValues(parseWorkflow(text)))) {
    if (!held.has(reference)) {
      problems.push(`${file}: ${reference} is a uses value that no uses node holds`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rule 2: every container image is a digest-pinned reference. The image rule is test/support/image-rule.ts, the one that
// test/gitlab-ci.test.ts reads over .gitlab-ci.yml: a digest-pinned public.ecr.aws reference (a tag beside the digest is
// documentation), or the one MCR exception, the .NET SDK image. A tag alone is never a pin, and no other registry is admitted.
// A reference may stand in an env map and reach a container by an alias, or a docker command by a variable; the readers below
// follow both, and refuse a variable no env map sets.

/** A reference to a registry host the rule knows, wherever it stands in a line. Docker Hub names with no host are caught where they are used. */
const REGISTRY_REF =
  /\b(?:public\.ecr\.aws|mcr\.microsoft\.com|ghcr\.io|docker\.io|quay\.io|gcr\.io|[0-9]{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com)\/[A-Za-z0-9._/-]+(?::[A-Za-z0-9._-]+)?(?:@sha256:[0-9a-f]{64})?/g;

/** The options of `docker run`, `create` and `pull` that take the next word as their value; any other option is read as a flag. */
const DOCKER_VALUE_OPTIONS = new Set([
  '--name',
  '--network',
  '--net',
  '--shm-size',
  '--entrypoint',
  '-e',
  '--env',
  '--env-file',
  '-v',
  '--volume',
  '--mount',
  '-p',
  '--publish',
  '-w',
  '--workdir',
  '-u',
  '--user',
  '-l',
  '--label',
  '--add-host',
  '--cap-add',
  '--cap-drop',
  '--security-opt',
  '-m',
  '--memory',
  '--cpus',
  '--platform',
  '--pull',
  '--restart',
  '--tmpfs',
  '--device',
  '-h',
  '--hostname',
  '--ulimit',
  '--log-driver',
  '--log-opt',
  '--group-add',
  '--pid',
  '--ipc',
  '--cgroupns',
  '--stop-signal',
  '--stop-timeout',
  '--health-cmd',
  '--dns',
]);

/** The options before the verb that take the next word as their value, as in `docker --log-level warn run ...`. */
const DOCKER_GLOBAL_VALUE_OPTIONS = new Set([
  '--config',
  '--context',
  '-c',
  '--host',
  '-H',
  '--log-level',
  '-l',
  '--tlscacert',
  '--tlscert',
  '--tlskey',
]);

/** The verbs that name an image, and the ones that name a container or nothing. Any other verb is returned as unread. */
const DOCKER_IMAGE_VERBS = new Set(['run', 'create', 'pull']);
const DOCKER_CONTAINER_VERBS = new Set([
  'logs',
  'stop',
  'rm',
  'kill',
  'wait',
  'inspect',
  'ps',
  'version',
  'info',
]);

/** The command-line clients of the container engines, which share the verbs and options the reader below knows. */
const CONTAINER_CLIENTS = new Set(['docker', 'podman', 'nerdctl']);

/**
 * The image of each `docker run`, `docker create` and `docker pull` in a script (and of `podman` and `nerdctl`, which take the
 * same words): the first word after the options, with or without `container` or `image` after `docker`, global options before
 * the verb, and a `$(`, `<(`, parenthesis, backtick, quote, backslash, `;`, `&`, `|` or directory in front of the word
 * `docker`. A backslash-newline continues a command and a comment line is skipped. A word that is not an image (a variable,
 * a `&&`) is returned as it stands, and so is a marker for any other verb (`build`, `compose`) and for docker-compose, so the
 * image rule refuses what the reader cannot read instead of the reader guessing.
 */
function dockerImages(script: string): string[] {
  const images: string[] = [];
  for (const line of script.replace(/\\\r?\n/g, ' ').split('\n')) {
    if (/^\s*#/.test(line)) continue;
    const words = line
      .replace(/\$\(|<\(|`|[()]|[;&|]/g, ' ')
      .trim()
      .split(/\s+/);
    words.forEach((rawWord, at) => {
      // The command word without quotes, a backslash or a directory in front of it: "docker", 'docker', \docker, /usr/bin/docker.
      const word = rawWord
        .replace(/^[\\"']+|["']+$/g, '')
        .split('/')
        .pop();
      if (word === 'docker-compose') {
        images.push('<docker-compose: the image rule reads docker run, create and pull only>');
        return;
      }
      if (word === undefined || !CONTAINER_CLIENTS.has(word)) return;
      let next = at + 1;
      while (next < words.length && words[next].startsWith('-')) {
        next += DOCKER_GLOBAL_VALUE_OPTIONS.has(words[next]) ? 2 : 1;
      }
      if (words[next] === 'container' || words[next] === 'image') next += 1;
      const verb = words[next];
      // No verb, punctuation after `docker` (`command -v docker >/dev/null`), or a verb that names a container.
      if (verb === undefined || !/^[A-Za-z$"']/.test(verb) || DOCKER_CONTAINER_VERBS.has(verb)) {
        return;
      }
      if (!DOCKER_IMAGE_VERBS.has(verb)) {
        images.push(`<docker ${verb}: the image rule reads run, create and pull only>`);
        return;
      }
      next += 1;
      while (next < words.length && words[next].startsWith('-')) {
        next += DOCKER_VALUE_OPTIONS.has(words[next]) ? 2 : 1; // `--name x` takes a word; `--name=x` and a flag do not
      }
      if (next < words.length) images.push(words[next].replace(/^["']|["';&|)]+$/g, ''));
    });
  }
  return images;
}

/** The reference a `container:` or `services:` entry names: a string, or the `image` of the object form; anything else is returned as a marker the rule refuses. */
function imageText(entry: unknown): string | undefined {
  if (entry === undefined) return undefined;
  if (typeof entry === 'string') return entry;
  const image = (entry as { image?: unknown } | null)?.image;
  return typeof image === 'string' ? image : `<unrecognized shape ${JSON.stringify(entry)}>`;
}

/**
 * An image word that is a variable, read as the env maps in scope give it: `$NAME` and `${NAME}` alone are replaced by the
 * value. A word with any other expansion in it, or a name that no map sets, stays as written, so the image rule refuses it.
 */
function resolveEnvWord(word: string, env: Readonly<Record<string, unknown>>): string {
  const match = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))$/.exec(word);
  const name = match?.[1] ?? match?.[2];
  const value = name === undefined || !Object.hasOwn(env, name) ? undefined : env[name];
  return typeof value === 'string' ? value : word;
}

/**
 * Every image reference of one workflow with where it was read: container, services, docker commands (a variable in the
 * image position is replaced by its value in the workflow, job and step env maps, the step's winning), and any registry
 * reference in a line.
 */
function imageReferences(file: string, text: string): [string, string][] {
  const references: [string, string][] = [];
  const workflow = parseWorkflow(text);
  for (const [id, job] of Object.entries(workflow.jobs)) {
    const container = imageText(job.container);
    if (container !== undefined) references.push([`${file} ${id} container`, container]);
    for (const [name, service] of Object.entries(job.services ?? {})) {
      const reference = imageText(service);
      if (reference !== undefined) references.push([`${file} ${id} services ${name}`, reference]);
    }
    for (const step of job.steps ?? []) {
      const action = step.uses;
      if (action?.startsWith('docker://') === true) {
        references.push([`${file} ${id} docker:// action`, action.slice('docker://'.length)]);
      }
      const env = { ...workflow.env, ...job.env, ...step.env };
      for (const image of dockerImages(step.run ?? '')) {
        references.push([`${file} ${id} docker command`, resolveEnvWord(image, env)]);
      }
    }
  }
  for (const [number, line] of codeLines(text)) {
    for (const reference of line.match(REGISTRY_REF) ?? []) {
      references.push([`${file}:${number}`, reference]);
    }
  }
  return references;
}

/** The problems of the image references of one workflow; a reference seen twice is judged once. */
function imageProblems(file: string, text: string): string[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const [where, reference] of imageReferences(file, text)) {
    if (seen.has(reference)) continue;
    seen.add(reference);
    const problem = imageReferenceProblem(reference);
    if (problem !== undefined) problems.push(`${where}: ${problem}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rule 3: every runs-on value is a pinned runner image. A `-latest` label moves under the jobs without a commit: GitHub moved
// `ubuntu-latest` to Ubuntu 26.04 in November 2026.

const RUNNER_PINNED =
  /^(?:ubuntu-\d{2}\.\d{2}(?:-arm)?|windows-\d{4}|macos-\d{2}(?:-intel|-large|-xlarge)?)$/;

function runsOnProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    if (job.uses !== undefined) continue; // a call of a reusable workflow runs on that workflow's runners
    const value = job['runs-on'];
    const labels = typeof value === 'string' ? [value] : Array.isArray(value) ? value : undefined;
    if (labels === undefined || labels.length === 0) {
      problems.push(`${file} ${id}: runs-on is absent or not a label: ${JSON.stringify(value)}`);
      continue;
    }
    for (const label of labels) {
      if (typeof label !== 'string' || !RUNNER_PINNED.test(label)) {
        problems.push(
          `${file} ${id}: runs-on ${JSON.stringify(label)} is not a pinned runner image such as ubuntu-24.04`,
        );
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rule 4: write permissions appear only in the jobs of GATED_WRITES: github-release and dispatch-docs in release.yml and deploy in
// docs-deploy.yml. The default token is read-only (a top-level block that grants no write), a job raises it only where
// GATED_WRITES says, such a job needs verify-tag, and every job that writes is gated by an environment. github-release waits in
// `release` for the owner's approval, which comes before the release is made. A job that writes names an environment of its own,
// with the one exception that GATED_THROUGH names by file and job: dispatch-docs names none, because it needs github-release
// directly, so it starts only after that approval was given and the release is published, and an environment of its own would
// ask for the approval a second time for the same release. The job that it is gated through must be one of its direct needs and
// must wait in WRITER_ENVIRONMENT, so a writer that stands further downstream of an environment, behind a job that has none, is
// refused. deploy holds contents: write on every push to main, and its gate is the deployment policy of the `docs` environment, an
// owner setting that no file of this repository holds: the rule checks that the job names an environment and cannot read the
// policy.

/** The scopes a `permissions:` value grants write on; `write-all` is every scope. */
function writeScopes(permissions: unknown): string[] {
  if (permissions === 'write-all') return ['*'];
  if (typeof permissions === 'object' && permissions !== null) {
    return Object.entries(permissions as Record<string, unknown>)
      .filter(([, level]) => level === 'write')
      .map(([scope]) => scope)
      .sort();
  }
  return [];
}

function permissionProblems(file: string, text: string): string[] {
  const workflow = parseWorkflow(text);
  const problems: string[] = [];
  if (workflow.permissions === undefined) {
    problems.push(`${file}: no top-level permissions block, so the default token applies`);
  }
  const top = writeScopes(workflow.permissions);
  if (top.length > 0)
    problems.push(`${file}: top-level permissions grant write on ${top.join(', ')}`);
  const allowed: Readonly<Record<string, readonly string[]>> = Object.hasOwn(GATED_WRITES, file)
    ? GATED_WRITES[file]
    : {};
  const gatedThrough: Readonly<Record<string, string>> = Object.hasOwn(GATED_THROUGH, file)
    ? GATED_THROUGH[file]
    : {};
  for (const id of Object.keys(allowed)) {
    if (workflow.jobs[id] === undefined) problems.push(`${file}: the gated job ${id} is missing`);
  }
  for (const [id, job] of Object.entries(workflow.jobs)) {
    const granted = writeScopes(job.permissions);
    const expected = [...(Object.hasOwn(allowed, id) ? allowed[id] : [])].sort();
    if (granted.join(',') !== expected.join(',')) {
      problems.push(
        `${file} ${id}: grants write on [${granted.join(', ')}], the gated set is [${expected.join(', ')}]`,
      );
    } else if (granted.length > 0) {
      if (!dependsOn(workflow, id, 'verify-tag')) {
        problems.push(`${file} ${id}: a job with a write permission must need verify-tag`);
      }
      // A status function in an if (always(), failure()) runs a job after the jobs it needs failed or were skipped, and
      // continue-on-error makes a failed job or step count as passed, so neither may stand on the way to a write.
      const hidden = [id, ...upstreamJobs(workflow, id)].filter((jobId) => {
        const upstream = workflow.jobs[jobId];
        return (
          upstream?.if !== undefined ||
          upstream?.['continue-on-error'] !== undefined ||
          (upstream?.steps ?? []).some(
            (step) => step.if !== undefined || step['continue-on-error'] !== undefined,
          )
        );
      });
      if (hidden.length > 0) {
        problems.push(
          `${file} ${id}: a write job and the jobs it needs carry no if or continue-on-error, on a job or a step, but ${hidden.join(', ')} has one; it can run the job after verify-tag failed`,
        );
      }
      // The gate is the job's own environment. The one other gate is the job that GATED_THROUGH names for it: a direct need that
      // waits in WRITER_ENVIRONMENT, so the job starts only after that job has passed (the check above keeps an if and a
      // continue-on-error off the way), and that job waited in its environment for the reviewer first.
      if (environmentOf(job) === undefined) {
        const through = Object.hasOwn(gatedThrough, id) ? gatedThrough[id] : undefined;
        const own = `${file} ${id}: a write permission without an environment of its own`;
        if (through === undefined) {
          problems.push(`${own}, and GATED_THROUGH names no job to gate it`);
        } else if (!needsOf(job).includes(through)) {
          problems.push(
            `${own}, and ${through}, the job that gates it, is not one of its direct needs`,
          );
        } else if (environmentOf(workflow.jobs[through]) !== WRITER_ENVIRONMENT) {
          problems.push(
            `${own}, and ${through}, the job that gates it, does not wait in ${WRITER_ENVIRONMENT}`,
          );
        }
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rule 5: a `schedule` event starts only the scanner jobs and the gate that reports them. Every other job excludes the event, and
// a job with no `if` that needs an excluded job is skipped with it. Any other `if` counts as running (a status function in it,
// always() or failure(), runs a job even when the jobs it needs were skipped), so a new condition goes red here until it is
// written in the form below or the job is a scanner or the gate. A status function is admitted in front of the exclusion,
// `always() && github.event_name != 'schedule'`. The ci-gate job is named instead: it runs after failed jobs on every event, a
// schedule included, where it reads the scanners' results and lets the jobs that were skipped on purpose pass.

const EXCLUDES_SCHEDULE =
  /^(?:\$\{\{\s*(?:always\(\)\s*&&\s*)?github\.event_name\s*!=\s*'schedule'\s*\}\}|(?:always\(\)\s*&&\s*)?github\.event_name\s*!=\s*'schedule')$/;

function runsOnSchedule(workflow: Workflow, id: string, path: string[] = []): boolean {
  const job = workflow.jobs[id];
  if (job === undefined || path.includes(id)) return false;
  if (job.if !== undefined) {
    return !(typeof job.if === 'string' && EXCLUDES_SCHEDULE.test(job.if.trim()));
  }
  return needsOf(job).every((need) => runsOnSchedule(workflow, need, [...path, id]));
}

function triggerNames(workflow: Workflow): string[] {
  const on = workflow.on;
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  if (typeof on === 'object' && on !== null) return Object.keys(on);
  return [];
}

/** The jobs a `schedule` event would start, in file order. */
function scheduledJobs(text: string): string[] {
  const workflow = parseWorkflow(text);
  return Object.keys(workflow.jobs).filter((id) => runsOnSchedule(workflow, id));
}

function scheduleProblems(file: string, text: string): string[] {
  if (!triggerNames(parseWorkflow(text)).includes('schedule')) return [];
  return scheduledJobs(text)
    .filter((id) => !SCANNERS.includes(id) && id !== SCHEDULE_GATE)
    .map(
      (id) =>
        `${file}: job ${id} would start on a schedule event but is not a scanner job or the gate`,
    );
}

// ---------------------------------------------------------------------------------------------------------------------
// Rules beside the five: checkout leaves no token behind, no step publishes to PyPI, no workflow runs untrusted code with a
// token, and the tool pins ci.yml repeats stay the ones .gitlab-ci.yml holds.

/**
 * True when the step uses this action, at any version. GitHub reads the owner and the name of an
 * action without regard to case, so `uses` is compared in lower case, and `action` is written in
 * lower case, without the `@`.
 */
function actionIs(step: Step, action: string): boolean {
  return step.uses?.toLowerCase().startsWith(`${action}@`) === true;
}

function checkoutProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (actionIs(step, 'actions/checkout') && step.with?.['persist-credentials'] !== false) {
        problems.push(
          `${file} ${id} step ${index}: checkout keeps its token in .git/config; set persist-credentials: false`,
        );
      }
    }
  }
  return problems;
}

/** Every string of a parsed workflow, keys and values, at any depth: what GitHub evaluates. A YAML comment is none of them. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((item) => strings(item));
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...strings(inner)]);
  }
  return [];
}

/** The body of every `${{ ... }}` expression GitHub evaluates in a workflow, in a shell comment of a run block too. */
function expressions(workflow: Workflow): string[] {
  return strings(workflow).flatMap((value) =>
    [...value.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((match) => match[1]),
  );
}

function credentialProblems(file: string, text: string): string[] {
  const workflow = parseWorkflow(text);
  const problems: string[] = [];
  for (const expression of expressions(workflow)) {
    if (/\bsecrets\b/i.test(expression)) {
      problems.push(
        `${file}: the expression ${expression.trim()} reads a secret; the workflows use github.token`,
      );
    }
  }
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (job.secrets === 'inherit') {
      problems.push(`${file} ${id}: passes every secret on to a called workflow`);
    }
  }
  return problems;
}

/**
 * The action that uploads a package to PyPI. The release publishes to no package registry, so no
 * step of any workflow uses it. It is read by `actionIs`, in lower case.
 */
const PYPI_PUBLISH_ACTION = 'pypa/gh-action-pypi-publish';

/**
 * The commands that upload a package to a registry, as the words a command starts with
 * (`dotnet nuget push` is three, and `dotnet nuget add source` is another command; each command of
 * publib and of jsii-release, its former name, is one word): no run script of any workflow holds
 * one. Maven and Gradle have no such start, see below.
 */
const REGISTRY_UPLOADS: readonly (readonly string[])[] = [
  ['uv', 'publish'],
  ['twine', 'upload'],
  ['npm', 'publish'],
  ['yarn', 'publish'],
  ['pnpm', 'publish'],
  ['nuget', 'push'],
  ['dotnet', 'nuget', 'push'],
  ['hatch', 'publish'],
  ['poetry', 'publish'],
  ['flit', 'publish'],
  ['pdm', 'publish'],
  // The publishers of publib. publib-github is not one: it makes a GitHub release.
  ['publib'],
  ['publib-npm'],
  ['publib-pypi'],
  ['publib-nuget'],
  ['publib-maven'],
  ['publib-golang'],
  // The same commands under the former name of publib, which older release workflows still call.
  ['jsii-release'],
  ['jsii-release-npm'],
  ['jsii-release-pypi'],
  ['jsii-release-maven'],
  ['jsii-release-nuget'],
  ['jsii-release-golang'],
];

/**
 * A Maven goal that uploads: `deploy` or `deploy:deploy-file`, alone or behind a plugin (`maven-deploy-plugin:3.1.1:deploy`). It
 * can stand anywhere among the words of `mvn` (`mvn -B clean deploy -DskipTests`), so it is read in each word and not at the
 * start. An option that only mentions it (`-Dmaven.deploy.skip=true`) does not start with the goal or follow a colon, and is none.
 */
const MAVEN_DEPLOY_GOAL = /(?:^|:)deploy(?:-file)?(?::|$)/;

/**
 * A Gradle task that uploads, alone or behind a project path (`:app:publish`). The reader fails
 * closed on the names it reads: any task that starts with `publish` is one. That is `publish`, one
 * publication to one repository (`publishAllPublicationsToXRepository`), and the tasks of the
 * plugins of Maven Central and of the Plugin Portal (`publishToSonatype`, `publishToMavenCentral`,
 * `publishAndReleaseToMavenCentral`, `publishPlugins`). The release of a staging repository, alone
 * or with its closing, moves the staged files to the public repository and has no such start, so
 * the pattern takes the names that start with `release` or `closeAndRelease`, or with `promote` or
 * `closeAndPromote` (the older names of a release in one plugin), and end in `Repository` or
 * `Repositories`: `releaseSonatypeStagingRepository`, `closeAndReleaseSonatypeStagingRepository`,
 * `releaseStagingRepositories`, `closeAndReleaseRepository`. A task that only finds or only closes
 * a staging repository moves nothing to the public repository and is none. Gradle also takes a
 * unique prefix of a task name and the initials of its camel-case words (`./gradlew publ`,
 * `./gradlew pTS`). An abbreviation that no longer matches the pattern (those two) is read as no
 * upload, and so is a task of another plugin with another name (`artifactoryPublish`,
 * `uploadArchives`). Those are the limits of this rule. Like a Maven goal, the task can stand
 * anywhere among the words of `gradle` or `gradlew`, so it is read in each word.
 */
const GRADLE_PUBLISH_TASK =
  /(?:^|:)(?:publish\w*|(?:release|promote|closeAnd(?:Release|Promote))\w*Repositor(?:y|ies))$/;

/**
 * A Gradle task that writes to the local cache, which is no registry: `publishToMavenLocal`, and
 * one publication to it (`publishMavenPublicationToMavenLocal`).
 */
const GRADLE_LOCAL_TASK = /ToMavenLocal$/;

/**
 * The words that stand before a command and are no part of it: `if uv publish; then` is the
 * segment `if uv publish`. `wordsOfCommand` drops them where they lead a group of words, so every
 * rule reads the command behind them (an option of theirs, as in `time -p`, ends the dropping),
 * and `afterSubstitution` reads a `case` behind them as a keyword (`then case`, `{ case`). A `(`
 * is no member. `commandGroups` ends a group at each `(`, `)` and `{` that stands alone by testing
 * the word itself, so `(cd dist && npm publish)` and `{ npm publish; }` are read behind their `(`
 * and `{`; `wordsOfCommand` meets a `{` only in a word with quotes at its edge (`"{"`), which
 * that test does not see.
 */
const SHELL_KEYWORDS: ReadonlySet<string> = new Set([
  'if',
  'then',
  'else',
  'elif',
  'do',
  'while',
  'until',
  'time',
  'nohup',
  '!',
  '{',
]);

/**
 * The options that may stand between a tool and its verb, as the reader knows them: the
 * `values` take the next word as their value (`--name=value` is one word), and the `flags`
 * stand alone. A table is all the reader knows of its tool, as the lists of uv below are for
 * uv. An option that a table does not name stays where it stands, in the place of the verb,
 * and the rules refuse it: read as one that stands alone, its value would be taken for the
 * verb, and `npm --loglevel warn ci` would read as `npm warn`. An option goes into a table
 * when a workflow needs it. Each table says where its list was read.
 */
interface OptionTable {
  readonly values: readonly string[];
  readonly flags: readonly string[];
}

/** The table of a tool that no workflow file and no row of these tests puts an option before. */
const NO_OPTIONS: OptionTable = { values: [], flags: [] };

/**
 * npm. `--workspace` (`-w`), `--prefix` and `--registry` take a word of their own: the page
 * https://docs.npmjs.com/cli/v10/using-npm/config types them as a string, a path and a URL,
 * and the registry rows plant the first three. No workflow file puts an option before an npm
 * verb. `-p` is not here: the same page has npm read it as `--parseable`, which stands alone,
 * so `npm -p ci` is refused as an option that no table names.
 */
const NPM_OPTIONS: OptionTable = {
  values: ['--workspace', '-w', '--prefix', '--registry'],
  flags: [],
};

/**
 * pip, pip3 and a version such as pip3.12, every name of PIP_COMMAND. The General Options of
 * https://pip.pypa.io/en/stable/cli/pip/ list `--python <python>`, which takes a word, and
 * `--quiet` and `--disable-pip-version-check`, which stand alone; the rows of the install and
 * command-word tests plant each of the three. No workflow file puts an option before a pip verb.
 */
const PIP_OPTIONS: OptionTable = {
  values: ['--python'],
  flags: ['--quiet', '--disable-pip-version-check'],
};

/**
 * pnpm, which takes its own options on either side of `exec` (https://pnpm.io/cli/exec).
 * https://pnpm.io/filtering writes a selector after `--filter` (or `-F`), and
 * https://pnpm.io/cli/recursive lists `-r, --recursive` and writes it with no word after it
 * (`pnpm -r publish`); the registry rows plant `--filter` and `-r`. No workflow file runs pnpm.
 */
const PNPM_OPTIONS: OptionTable = {
  values: ['--filter', '-F'],
  flags: ['-r'],
};

/** The names of python: `python`, `python3` and `python3.12`. A version stands in the name. */
const PYTHON_COMMAND = /^python3?(?:\.\d+)?$/;

/**
 * python. The options of https://docs.python.org/3/using/cmdline.html that stand before `-m`, `-c`,
 * `-` or a script: `-B`, `-E`, `-I`, `-s`, `-S`, `-u`, `-O` and `-q` stand alone, and `-W` and `-X`
 * take a word of their own (`-W error`, `-X utf8`). The workflow files put `-B` and `-I` before a
 * script and `-B` before `-m` (docs.yml, docs-deploy.yml), and `-I` before `-c` (ci.yml); the rows
 * of the registry and install tests plant each option. `wordsOfCommand` reads the table for every
 * name of PYTHON_COMMAND, as `registryUpload` does for a python that a runner hands on. An option
 * that the table does not name stays where it stands, in the place of `-m`, and the rules refuse
 * it (`--version`, `-V`, `--help` and `-h` aside, which have no verb after them): the reader cannot
 * tell whether it takes a word, so it cannot tell where `-m` stands.
 */
const PYTHON_OPTIONS: OptionTable = {
  values: ['-W', '-X'],
  flags: ['-B', '-E', '-I', '-s', '-S', '-u', '-O', '-q'],
};

/**
 * The options of python that name what it runs: `-m` with a module and `-c` with a program, each
 * in the next word, and `-`, the program on standard input (`python3 - <<'EOF'`), which takes no
 * word. They stand in the place of the verb and are no unknown option.
 */
const PYTHON_RUNS: readonly string[] = ['-m', '-c', '-'];

/**
 * The tools whose options `wordsOfCommand` reads through before their verb, by command word.
 * A name that PIP_COMMAND matches (pip3.12 among them) reads PIP_OPTIONS before this map is asked.
 * pipx has no option to name: the CLI reference
 * https://pipx.pypa.io/stable/reference/cli.html lists none before its subcommand besides
 * `-h`, `--help` and `--version`, which have no verb after them.
 */
const TOOL_OPTIONS: ReadonlyMap<string, OptionTable> = new Map([
  ['npm', NPM_OPTIONS],
  ['pip', PIP_OPTIONS],
  ['pip3', PIP_OPTIONS],
  ['pipx', NO_OPTIONS],
  ['pnpm', PNPM_OPTIONS],
]);

/**
 * uvx and `uv tool run`, which are one command (https://docs.astral.sh/uv/guides/tools/). That
 * page writes `--from`, `--with` and `--python` before the command, each with a word of its
 * own: `uvx --from httpie http`, `uvx --with mkdocs-material mkdocs --help`, `uvx --python
 * 3.10 ruff`. The registry rows plant `--from` and `--python`. No workflow file runs uvx.
 */
const UVX_OPTIONS: OptionTable = {
  values: ['--from', '--with', '--python'],
  flags: [],
};

/**
 * `uv run`. The `uv run` options of https://docs.astral.sh/uv/reference/cli/ list `--with`,
 * `--python`, `--project` and `--directory`, each with a word of its own, and `--no-sync`,
 * which stands alone. The registry rows plant `--with`. `--no-sync` is the one option that a
 * workflow file puts before the command: ci.yml and .gitlab-ci.yml both run
 * `uv run --no-sync pytest -q -ra`.
 */
const UV_RUN_OPTIONS: OptionTable = {
  values: ['--with', '--python', '--project', '--directory'],
  flags: ['--no-sync'],
};

/**
 * `pipx run`. The usage line of `pipx run` in https://pipx.pypa.io/stable/reference/cli.html
 * writes `--python PYTHON` with a word of its own; the registry rows plant it. No workflow
 * file runs pipx.
 */
const PIPX_RUN_OPTIONS: OptionTable = {
  values: ['--python'],
  flags: [],
};

/**
 * npx. https://docs.npmjs.com/cli/v10/commands/npx says that `-p` is a shorthand for
 * `--package` in npx, and writes the long form as `--package=<pkg>`; the registry rows plant
 * both spellings. No workflow file runs npx.
 */
const NPX_OPTIONS: OptionTable = {
  values: ['-p', '--package'],
  flags: [],
};

/**
 * `yarn dlx`. https://yarnpkg.com/cli/dlx lists `-p,--package` with a package as its value.
 * No workflow file runs yarn dlx.
 */
const YARN_DLX_OPTIONS: OptionTable = {
  values: ['-p', '--package'],
  flags: [],
};

/**
 * `npm exec`. The options of npm itself may stand after `exec` as well, and `--package` names
 * the package to run (`npm exec --package=foo -- bar`, on the npx page above). `-p` is not
 * here: in `npm exec` it is `--parseable`. No workflow file runs npm exec.
 */
const NPM_EXEC_OPTIONS: OptionTable = {
  values: [...NPM_OPTIONS.values, '--package'],
  flags: [],
};

/** A runner: the words that hand the command to run to another, and the options it takes. */
interface Runner {
  readonly words: readonly string[];
  readonly options: OptionTable;
}

/**
 * The runners that hand the command to run to another: `uvx twine upload`, `uv tool run twine
 * upload`, `uv run twine upload`, `pipx run twine upload`, `python3 -m twine upload`, `npx npm
 * publish`, `pnpm exec npm publish`. The words of the prefix are dropped, then the options of
 * the runner's table, and the next word is the command. `python -m` takes the module as the
 * next word, and no option stands between `pnpm dlx` and its command in a workflow file or a
 * row of these tests.
 */
const RUNNERS: readonly Runner[] = [
  { words: ['uvx'], options: UVX_OPTIONS },
  { words: ['uv', 'tool', 'run'], options: UVX_OPTIONS },
  { words: ['uv', 'run'], options: UV_RUN_OPTIONS },
  { words: ['pipx', 'run'], options: PIPX_RUN_OPTIONS },
  { words: ['python', '-m'], options: NO_OPTIONS },
  { words: ['npx'], options: NPX_OPTIONS },
  { words: ['yarn', 'dlx'], options: YARN_DLX_OPTIONS },
  { words: ['pnpm', 'dlx'], options: NO_OPTIONS },
  { words: ['pnpm', 'exec'], options: PNPM_OPTIONS },
  { words: ['npm', 'exec'], options: NPM_EXEC_OPTIONS },
];

/**
 * The words with the options of the table dropped from the front, each value option with the
 * word it takes. The words from the first option that the table does not name on are returned
 * as they are, that option first, as `afterUvOptions` does for uv. A `--` ends the options and
 * is dropped.
 */
function afterOptions(words: readonly string[], table: OptionTable): string[] {
  let at = 0;
  while (at < words.length) {
    const word = words[at];
    const equals = word.indexOf('=');
    if (word === '--') return words.slice(at + 1);
    if (table.flags.includes(word)) {
      at += 1;
    } else if (table.values.includes(word)) {
      at += 2;
    } else if (equals > 0 && table.values.includes(word.slice(0, equals))) {
      at += 1;
    } else {
      break;
    }
  }
  return words.slice(at);
}

/** What the rules say of an option that no table names, after the tool and the option. */
const UNKNOWN_OPTION = 'an option that this reader does not know stands before the verb';

/**
 * The option that stands first in `words` when no table names it, or `undefined`: the first word is
 * a word or there is none, or it is an option that has no verb after it (`--version`), or one of
 * `runs`, the options that name what the tool runs (`-m`, `-c` and `-` of python).
 */
function unknownOption(words: readonly string[], runs: readonly string[] = []): string | undefined {
  const [first] = words;
  if (first?.startsWith('-') !== true || OPTIONS_WITHOUT_VERB.includes(first)) return undefined;
  return runs.includes(first) ? undefined : first;
}

/**
 * The name of the package that a runner fetches, without the version that follows it: `npm@11`
 * and `twine==6.1.0` are `npm` and `twine`, as are `twine>=6` and `twine[keyring]`. The scope
 * of `@scope/name@1` stays in the name.
 */
function packageName(word: string): string {
  return /^@?[^@=<>!~[]+/.exec(word)?.[0] ?? word;
}

/**
 * The upload that the words of one command run, named as it is written, or `undefined` when
 * they run none. The words are those of `wordsOfCommand`. A runner (`uvx`, `uv tool run`,
 * `python3 -m`, `npx`) and the options between a tool and its verb (`npm --workspace x
 * publish`) are read through as far as the tables of the tools name the options; `yarn npm
 * publish` is npm's, and the package that a runner fetches is read by its name without its
 * version (`npx npm@11 publish`). An option that no table names stands in the place of the
 * verb, and the reader cannot tell whether the command behind it uploads, so it is returned as
 * the upload: `npm --some-option: an option that this reader does not know stands before the
 * verb`. What the words only mention (`echo "uv publish"`) is no command.
 */
function registryUpload(allWords: readonly string[]): string | undefined {
  let words = [...allWords];
  for (;;) {
    if (words[0] === 'yarn' && words[1] === 'npm') words = ['npm', ...words.slice(2)];
    let python = words;
    if (PYTHON_COMMAND.test(words[0] ?? '')) {
      words = [words[0], ...afterOptions(words.slice(1), PYTHON_OPTIONS)];
      const option = unknownOption(words.slice(1), PYTHON_RUNS);
      if (option !== undefined) return `${words[0]} ${option}: ${UNKNOWN_OPTION}`;
      python = ['python', ...words.slice(1)];
    }
    const runner = RUNNERS.find((each) => each.words.every((word, at) => python[at] === word));
    if (runner === undefined) break;
    words = afterOptions(python.slice(runner.words.length), runner.options);
    const stray = unknownOption(words);
    if (stray !== undefined) return `${runner.words.join(' ')} ${stray}: ${UNKNOWN_OPTION}`;
    if (words.length > 0) words[0] = packageName(words[0]);
  }
  for (const upload of REGISTRY_UPLOADS) {
    if (words[0] !== upload[0]) continue;
    const options = TOOL_OPTIONS.get(upload[0]) ?? NO_OPTIONS;
    const named = [upload[0]];
    let after = words.slice(1);
    for (const verb of upload.slice(1)) {
      after = afterOptions(after, options);
      const stray = unknownOption(after);
      if (stray !== undefined) return `${named.join(' ')} ${stray}: ${UNKNOWN_OPTION}`;
      if (after[0] !== verb) break;
      named.push(verb);
      after = after.slice(1);
    }
    if (named.length === upload.length) return upload.join(' ');
  }
  const [command, ...rest] = words;
  const maven = ['mvn', 'mvnw'].includes(command ?? '');
  if (maven && rest.some((word) => MAVEN_DEPLOY_GOAL.test(word))) return `${command} deploy`;
  const gradle = ['gradle', 'gradlew'].includes(command ?? '');
  const publishes = (word: string): boolean =>
    GRADLE_PUBLISH_TASK.test(word) && !GRADLE_LOCAL_TASK.test(word);
  if (gradle && rest.some(publishes)) return `${command} publish`;
  return undefined;
}

/**
 * The steps that publish to a package registry: the PyPI publish action, and a run script with one of the upload commands above.
 * This reader names the common spellings only, so it is no proof that nothing uploads: a command inside `sh -c '...'` or `xargs`,
 * one built in a variable, and one in a script file that a step runs are not read. What keeps a registry upload out of these
 * workflows is the rest of the suite: an upload needs a credential, and rule 4 (no job but github-release and dispatch-docs of
 * release.yml and the deploy job of docs-deploy.yml holds a write permission, and those write the release, the start of the docs
 * run and the gh-pages branch only) together with the rule that no workflow reads a secret leave the job's own token as the only
 * credential there is. A quote, a `$(`, `<(` or `>(`, or a here-document that a script never closes
 * is a problem too (`a double quote is never closed (it opens on line 2 of the script)`): the
 * reader reads it as the text it is, and goes on with the commands behind it. A quote inside a
 * `${...}`, a quote or a `$(` in the text of a substitution that closes, and a `$(` in the body of
 * a here-document are not reported. A segment is read as each command in it, cut at each
 * parenthesis and each `{` that stands alone (see `commandGroups`).
 */
function registryProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (actionIs(step, PYPI_PUBLISH_ACTION)) {
        problems.push(
          `${file} ${id} step ${index}: uses the PyPI publish action; the release publishes to no package registry`,
        );
      }
      const open: Unclosed[] = [];
      const segments = commandSegments(step.run ?? '', open);
      problems.push(...unclosedProblems(`${file} ${id} step ${index}`, open));
      for (const words of segments.flatMap(commandGroups)) {
        const upload = registryUpload(words);
        if (upload !== undefined) {
          problems.push(
            `${file} ${id} step ${index}: runs ${upload}; the release publishes to no package registry`,
          );
        }
      }
    }
  }
  return problems;
}

const FORBIDDEN_TRIGGERS = ['pull_request_target', 'workflow_run'];

function triggerProblems(file: string, text: string): string[] {
  return triggerNames(parseWorkflow(text))
    .filter((trigger) => FORBIDDEN_TRIGGERS.includes(trigger))
    .map(
      (trigger) =>
        `${file}: the ${trigger} trigger runs with a token on code the workflow did not review`,
    );
}

/**
 * The problems of the run scripts of one workflow that hold a `${{` expression. GitHub evaluates the expression before the
 * shell reads the script, so a value that someone else sets (a branch name, a tag, an input) would become text of the script.
 * A script reads each such value from an environment variable that the `env` of its step sets, and holds no expression of its
 * own: GitHub evaluates one in a shell comment of the script too.
 */
function runExpressionProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (typeof step.run === 'string' && step.run.includes('${{')) {
        problems.push(
          `${file} ${id} step ${index}: the run script holds a \${{ expression; pass the value in through env`,
        );
      }
    }
  }
  return problems;
}

/** A download URL that names a tool version as a literal, where the workflows write the version variable. */
const LITERAL_TOOL_VERSION = /\bastral\.sh\/uv\/\d|\/releases\/download\/v?\d/;

/** A run script that sets a tool pin for itself (`UV_VERSION=0.14.0 curl ...`, `export ...`) or writes the file that sets one for later steps. */
const TOOL_PIN_ASSIGNMENT = new RegExp(`\\b(?:${TOOL_KEYS.join('|')})=|\\bGITHUB_ENV\\b`);

/** Every `env` map of a workflow, its own, each job's and each step's, with where it was read. */
function envMaps(workflow: Workflow): [string, Readonly<Record<string, unknown>>][] {
  const maps: [string, Readonly<Record<string, unknown>>][] = [];
  if (workflow.env !== undefined) maps.push(['the workflow', workflow.env]);
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (job.env !== undefined) maps.push([id, job.env]);
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (step.env !== undefined) maps.push([`${id} step ${index}`, step.env]);
    }
  }
  return maps;
}

function couplingProblems(
  file: string,
  text: string,
  variables: Readonly<Record<string, unknown>>,
  gitlabText: string,
): string[] {
  const problems: string[] = [];
  for (const [where, env] of envMaps(parseWorkflow(text))) {
    for (const [key, value] of Object.entries(env)) {
      if (TOOL_KEYS.includes(key) && value !== variables[key]) {
        problems.push(
          `${file} ${where}: ${key} is ${String(value)}, .gitlab-ci.yml pins ${String(variables[key])}`,
        );
      }
    }
  }
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (TOOL_PIN_ASSIGNMENT.test(step.run ?? '')) {
        problems.push(
          `${file} ${id} step ${index}: a run script sets a tool pin or writes GITHUB_ENV, so it can move a pin the env maps hold`,
        );
      }
    }
  }
  // A digest counts when a line of .gitlab-ci.yml that is not a comment holds it.
  const gitlabCode = codeLines(gitlabText)
    .map(([, line]) => line)
    .join('\n');
  for (const [number, line] of codeLines(text)) {
    if (LITERAL_TOOL_VERSION.test(line)) {
      problems.push(
        `${file}:${number}: a download URL names a literal version; use the version variable`,
      );
    }
    for (const match of line.matchAll(/@sha256:([0-9a-f]{64})/g)) {
      if (!gitlabCode.includes(match[1])) {
        problems.push(`${file}:${number}: the digest ${match[1]} is not one .gitlab-ci.yml pins`);
      }
    }
  }
  return problems;
}

/**
 * The pins a workflow writes more than once: a tool pin in two env maps, or an image digest on two lines. Each is written once,
 * in the workflow's env block (a container takes the superchain image from there by alias), so two copies cannot drift apart.
 */
function pinRepeatProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  const places = new Map<string, string[]>();
  for (const [where, env] of envMaps(parseWorkflow(text))) {
    for (const key of Object.keys(env).filter((name) => TOOL_KEYS.includes(name))) {
      places.set(key, [...(places.get(key) ?? []), where]);
    }
  }
  for (const [key, where] of places) {
    if (where.length > 1) {
      problems.push(
        `${file}: ${key} is set in ${where.join(' and ')}; set each pin once, in the workflow's env block`,
      );
    }
  }
  const written = new Map<string, number[]>();
  for (const [number, line] of codeLines(text)) {
    for (const match of line.matchAll(/@sha256:([0-9a-f]{64})/g)) {
      written.set(match[1], [...(written.get(match[1]) ?? []), number]);
    }
  }
  for (const [digest, numbers] of written) {
    if (numbers.length > 1) {
      problems.push(
        `${file}: the digest ${digest.slice(0, 12)} is written on lines ${numbers.join(' and ')}; write it once, in the env block`,
      );
    }
  }
  return problems;
}

/** True when a quoted run starts at `at`: a `'`, a `"`, or the `$` of `$'...'`. */
function opensQuote(text: string, at: number): boolean {
  const char = text.charAt(at);
  return char === "'" || char === '"' || (char === '$' && text.charAt(at + 1) === "'");
}

/**
 * The index after the backslash and the line break that start at `at`, which a shell takes out of
 * a script as if neither had been written, or -1 when none starts there (a CR is a character like
 * any other to a shell, and the backslash before it quotes it). Only the scans of plain text call
 * it: a comment and a single quote are read whole, the body of a here-document is read a line at a
 * time, so that no pair stands in it, and a double quote keeps the pair in its text.
 */
function afterContinuation(text: string, at: number): number {
  if (text.charAt(at) !== '\\') return -1;
  return text.charAt(at + 1) === '\n' ? at + 2 : -1;
}

/** The number of the line of `text` that the index `at` stands in, counted from 1. */
function lineAt(text: string, at: number): number {
  return text.slice(0, at).split('\n').length;
}

/**
 * The index after the backtick run that starts at `from`, which ends at the next backtick that no
 * backslash escapes, or -1 when none stands in `text`.
 */
function afterBackticks(text: string, from: number): number {
  let at = from + 1;
  while (at < text.length) {
    if (text.charAt(at) === '`') return at + 1;
    at += text.charAt(at) === '\\' ? 2 : 1;
  }
  return -1;
}

/**
 * The text of a backtick run, without its backticks: a backslash before a backtick, a `$` or
 * another backslash in it stands for the character after it.
 */
function backtickText(run: string): string {
  return run.slice(1, -1).replace(/\\([`$\\])/g, '$1');
}

/** The plain word that starts at `at`: the characters up to a blank or a shell operator. */
function wordAt(text: string, at: number): string {
  const word = /[^\s;&|()<>]+/y;
  word.lastIndex = at;
  return word.exec(text)?.[0] ?? '';
}

/**
 * The index after the arithmetic that the `((` at `at` starts, or -1 when the `((` is no
 * arithmetic. As in bash, the second `(` is closed by its own `)`, and the `((` is arithmetic when
 * another `)` follows right behind that one, which ends it: `((1 << 2))` is arithmetic, `((cd a);
 * b)` and `((cd a); (cd b))` are two subshells. The callers read a `<<` that stands before the
 * index as a shift, which starts no here-document.
 */
function afterArithmetic(text: string, at: number): number {
  if (!text.startsWith('((', at)) return -1;
  let depth = 0;
  for (let next = at + 1; next < text.length; next += 1) {
    if (text.charAt(next) === '(') depth += 1;
    if (text.charAt(next) === ')') {
      depth -= 1;
      if (depth === 0) return text.charAt(next + 1) === ')' ? next + 2 : -1;
    }
  }
  return -1;
}

/**
 * The index after the `$(...)`, `<(...)` or `>(...)` whose `(` stands at `from`, or -1 when no `)`
 * closes it in `text`. It is read as a script is read: in a script whose spans all close, a `)`
 * ends it only outside a quote, a comment, a here-document body, the pattern of a `case` that it
 * finds (see below) and any other span. Its quotes are its own (a `"` in it opens a string that
 * the `"` of the text around it does not close); a backtick run, a `${...}` and a substitution in
 * it are read whole; a `#` that starts a word starts a comment that runs to the end of its line; a
 * backslash right before a line break is taken out with it; the body of a here-document holds no
 * quote and no parenthesis, and a `<<` inside `((...))`, the `((` of a `$((...))` included, is a
 * shift that starts none; and the `)` that ends the pattern of a `case` arm that has no `(` before
 * it closes nothing. A word `case` or `esac` is that keyword only where a command starts: at the
 * start of the text, behind `;`, `&`, `|`, a line break or a parenthesis, behind a word of
 * SHELL_KEYWORDS (`then`, `do`, `else` and `{` among them), and behind a redirection whose target
 * stands right behind its `<` or `>` (`<f`, which is read as no word; not `2>f` or `< f`), so
 * `$(echo case)` and `$(grep -c case f)` end at their `)`, and an `esac` that is an argument ends
 * no case. A substitution that no `)` closes is read as plain text by its callers: those that have
 * a `found` report it (see `reportUnclosed`), and one inside another substitution that closes is
 * not reported, as the text of the outer one is read again with no `open`.
 */
function afterSubstitution(text: string, from: number): number {
  const opened: HereDocument[] = [];
  const cases: number[] = [];
  let depth = 0;
  let wordStart = true;
  let commandStart = true;
  let arithmeticEnd = -1;
  let at = from;
  while (at < text.length) {
    const char = text.charAt(at);
    const joined = afterContinuation(text, at);
    const here = char === '<' && at >= arithmeticEnd ? hereDocumentAt(text, at) : undefined;
    let end = -1;
    if (joined >= 0) {
      at = joined;
      continue;
    }
    if (char === '\\') {
      end = at + 2;
    } else if (opensQuote(text, at)) {
      end = afterQuoted(text, at);
    } else if (char === '`') {
      end = afterBackticks(text, at);
    } else if (char === '$' && text.charAt(at + 1) === '{') {
      end = afterBraces(text, at + 1, false);
    } else if ('$<>'.includes(char) && text.charAt(at + 1) === '(') {
      end = afterSubstitution(text, at + 1);
    } else if (char === '#' && wordStart) {
      end = lineEnd(text, at);
    } else if (here !== undefined) {
      opened.push(here);
      end = here.next;
    } else if (char === '\n' && opened.length > 0) {
      end = readHereDocuments(text, at + 1, opened, () => undefined);
      opened.length = 0;
    }
    if (end >= 0) {
      at = end;
      wordStart = char === '\n';
      if (char === '\n') commandStart = true;
      else if (char !== '#' && char !== '<') commandStart = false;
    } else {
      if (wordStart && /[^\s;&|()<>]/.test(char)) {
        const word = wordAt(text, at);
        if (commandStart && word === 'case') cases.push(depth);
        if (commandStart && word === 'esac') cases.pop();
        commandStart = commandStart && SHELL_KEYWORDS.has(word);
      }
      if (char === '(') {
        if (wordStart) arithmeticEnd = Math.max(arithmeticEnd, afterArithmetic(text, at));
        depth += 1;
      }
      if (char === ')' && cases[cases.length - 1] !== depth) depth -= 1;
      at += 1;
      if (depth === 0) return at;
      wordStart = /[\s;&|)]/.test(char) || (char === '(' && wordStart);
      if (/[;&|()\n]/.test(char)) commandStart = true;
    }
  }
  return -1;
}

/**
 * Adds to `found.open` the `$(`, `<(` or `>(` that starts at `at`, when it is one that no `)`
 * closes: the caller has found no end for it.
 */
function reportUnclosed(text: string, at: number, found?: Found): void {
  const mark = text.slice(at, at + 2);
  if (mark === '$(' || mark === '<(' || mark === '>(') {
    found?.open?.push({ what: `a \`${mark}\``, line: lineAt(text, at) });
  }
}

/**
 * The index after the `${...}` whose `{` stands at `from`, or -1 when no `}` closes it. Inside it
 * a backslash makes the next character part of the text, a `"` opens a string of its own (so a
 * `}`, a `(` or a `#` in it is text, and a `'` in it is no quote), a `'` or a `$'` opens a quoted
 * run unless the `${...}` stands in double quotes (`quoted`), where the reader takes it for the
 * characters it is, as POSIX does, and a `$(...)`, a backtick run and another `${...}` are read
 * whole. Any other character is text, a `(`, an `&` and a `#` among them. What the span holds is
 * added to `found` (see `Found`) when the `${...}` is closed, and dropped when it is not.
 */
function afterBraces(text: string, from: number, quoted: boolean, found?: Found): number {
  const inside: Required<Found> = { inner: [], open: [] };
  let at = from + 1;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === '}') {
      found?.inner?.push(...inside.inner);
      found?.open?.push(...inside.open);
      return at + 1;
    }
    const quotes = char === '"' || (!quoted && opensQuote(text, at));
    let end = -1;
    if (char === '\\') {
      end = at + 2;
    } else if (quotes) {
      end = afterQuoted(text, at, inside);
    } else if (char === '`' || char === '$') {
      end = afterExpansion(text, at, quoted, inside);
      if (end < 0) reportUnclosed(text, at, inside);
    }
    at = end < 0 ? at + 1 : end;
  }
  return -1;
}

/**
 * The index after the expansion that starts at `at`, a backtick run, a `$(...)` or a `${...}`, or
 * -1 when none starts there or it is never closed. `quoted` says that it stands in double quotes.
 * The text of a `$(...)` or a backtick run that is closed, and of each one that a closed `${...}`
 * holds and no other substitution holds, is added to `found.inner`; `commandSegments` finds the
 * rest when it reads that text again. A `<(` or a `>(` in a `${...}` is text, as `afterBraces`
 * says. The text of a `$((...))` is `(...)`, in which a `<<` is a shift only inside a `((` that
 * the text itself holds; elsewhere it opens a here-document when a word follows it, and the lines
 * behind it are read one at a time like the lines of any body.
 */
function afterExpansion(text: string, at: number, quoted: boolean, found?: Found): number {
  const char = text.charAt(at);
  if (char === '`') {
    const end = afterBackticks(text, at);
    if (end >= 0) found?.inner?.push(backtickText(text.slice(at, end)));
    return end;
  }
  if (char !== '$') return -1;
  if (text.charAt(at + 1) === '{') return afterBraces(text, at + 1, quoted, found);
  if (text.charAt(at + 1) !== '(') return -1;
  const end = afterSubstitution(text, at + 1);
  if (end >= 0) found?.inner?.push(text.slice(at + 2, end - 1));
  return end;
}

/**
 * The index after the quoted run that starts at `from` (see `opensQuote`), or -1 when no closing
 * quote stands in `text`. A single quote holds everything up to the next single quote. In double
 * quotes and in `$'...'` a backslash makes the next character part of the text, and in double
 * quotes a `$(...)`, a `${...}` and a backtick run have quotes of their own: the text of each
 * substitution in one that is closed, which no other substitution holds, is added to
 * `found.inner`, and each `$(` of its own text that no `)` closes to `found.open`, when the quoted
 * run is closed, and both are dropped when it is not.
 */
function afterQuoted(text: string, from: number, found?: Found): number {
  const inside: Required<Found> = { inner: [], open: [] };
  const ansi = text.charAt(from) === '$';
  const quote = text.charAt(ansi ? from + 1 : from);
  let at = ansi ? from + 2 : from + 1;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === quote) {
      found?.inner?.push(...inside.inner);
      found?.open?.push(...inside.open);
      return at + 1;
    }
    let end = -1;
    if (char === '\\' && (ansi || quote === '"')) {
      end = at + 2;
    } else if (quote === '"' && (char === '$' || char === '`')) {
      end = afterExpansion(text, at, true, inside);
      if (end < 0) reportUnclosed(text, at, inside);
    }
    at = end < 0 ? at + 1 : end;
  }
  return -1;
}

/**
 * The index after the span that starts at `at`, or -1 when none starts there or it is never closed.
 * A span is a quoted run, a backtick run, a `$(...)`, a `${...}`, or a `<(...)` or `>(...)`. It
 * belongs to one word: a quoted run and a backtick run end at their closing mark, a `${...}` at
 * the `}` that closes it (see `afterBraces`), and a substitution at the `)` that closes it (see
 * `afterSubstitution`). The text of each `$(...)`, `<(...)`, `>(...)` and backtick run that is a
 * closed span, and of each `$(...)` or backtick run that a closed span holds and no other
 * substitution holds, is added to `found.inner`, and each `$(` of its own text that no `)` closes,
 * in a closed double-quoted run or `${...}`, to `found.open`. A span that is never closed adds
 * nothing to `found`.
 */
function afterSpan(text: string, at: number, found: Found): number {
  const char = text.charAt(at);
  if (opensQuote(text, at)) return afterQuoted(text, at, found);
  if (char === '`' || char === '$') return afterExpansion(text, at, false, found);
  if ((char === '<' || char === '>') && text.charAt(at + 1) === '(') {
    const end = afterSubstitution(text, at + 1);
    if (end >= 0) found.inner?.push(text.slice(at + 2, end - 1));
    return end;
  }
  return -1;
}

/** The index of the line break that ends the line that `at` stands in, or the length of `text`. */
function lineEnd(text: string, at: number): number {
  const stop = text.indexOf('\n', at);
  return stop < 0 ? text.length : stop;
}

/**
 * A here-document that a line starts: where its `<<` stands, its delimiter, whether tabs may stand
 * before its delimiter line (`<<-`), whether any part of the delimiter is quoted (`<<'EOF'`,
 * `<<"EOF"`, `<<\EOF` and `<<E"O"F` all are), and the index after its delimiter word.
 */
interface HereDocument {
  readonly at: number;
  readonly delimiter: string;
  readonly tabs: boolean;
  readonly quoted: boolean;
  readonly next: number;
}

/**
 * The here-document that the `<<` at `at` starts, or `undefined`: `<<EOF`, `<<-EOF` (tabs may
 * stand before its delimiter line), `<<'EOF'`, `<<"EOF"`, `<<\EOF` and `<<E"O"F`. A delimiter is
 * quoted when any part of it stands in quotes or behind a backslash. A here-string (`<<<`) starts
 * none. The callers do not ask about a `<<` that stands inside a `((...))` they have found (`(( x
 * = 1 << 2 ))`, or the `((` of a `$((...))`): it is a shift, and starts none either.
 */
function hereDocumentAt(text: string, at: number): HereDocument | undefined {
  if (!text.startsWith('<<', at) || text.charAt(at - 1) === '<' || text.charAt(at + 2) === '<') {
    return undefined;
  }
  const tabs = text.charAt(at + 2) === '-';
  let next = at + (tabs ? 3 : 2);
  while (text.charAt(next) === ' ' || text.charAt(next) === '\t') next += 1;
  let delimiter = '';
  let quoted = false;
  while (next < text.length && !/[\s;&|()<>]/.test(text.charAt(next))) {
    const char = text.charAt(next);
    const close = char === "'" || char === '"' ? text.indexOf(char, next + 1) : -1;
    if (close >= 0) {
      delimiter += text.slice(next + 1, close);
      next = close + 1;
      quoted = true;
    } else if (char === '\\') {
      delimiter += text.charAt(next + 1);
      next += 2;
      quoted = true;
    } else {
      delimiter += char;
      next += 1;
    }
  }
  return delimiter === '' ? undefined : { at, delimiter, tabs, quoted, next };
}

/** The here-document that no delimiter line ends, as `Found.open` lists it. */
function unclosedHereDocument(text: string, here: HereDocument): Unclosed {
  return {
    what: `a here-document with the delimiter ${here.delimiter}`,
    line: lineAt(text, here.at),
  };
}

/** True when `line` ends in a backslash that is no second half of a pair of backslashes. */
function endsInBackslash(line: string): boolean {
  return /(?:^|[^\\])(?:\\\\)*\\$/.test(line);
}

/**
 * Reads the bodies of the here-documents that a line started, one after the other, from the index
 * `at` of the line after it: each body runs to the line that is its delimiter. A shell reads no
 * quote in a body, so `read` is given each line of it on its own. In the body of a here-document
 * with an unquoted delimiter a backslash right before a line break is taken out with it, which
 * joins the next line to the line before the line is compared with the delimiter, and so can take
 * the delimiter line; the body of one with a quoted delimiter is read as it stands. Returns the
 * index after the last delimiter line, or the length of `text` when a delimiter line is missing,
 * and adds each here-document that has none to `found.open`.
 */
function readHereDocuments(
  text: string,
  at: number,
  opened: readonly HereDocument[],
  read: (line: string) => void,
  found?: Found,
): number {
  let next = at;
  for (const here of opened) {
    let closed = false;
    while (next < text.length && !closed) {
      let stop = lineEnd(text, next);
      let line = text.slice(next, stop);
      while (!here.quoted && stop < text.length && endsInBackslash(line)) {
        const joined = lineEnd(text, stop + 1);
        line = line.slice(0, -1) + text.slice(stop + 1, joined);
        stop = joined;
      }
      next = Math.min(stop + 1, text.length);
      closed = (here.tabs ? line.replace(/^\t+/, '') : line) === here.delimiter;
      if (!closed) read(line);
    }
    if (!closed) found?.open?.push(unclosedHereDocument(text, here));
  }
  return next;
}

/**
 * A quote, a `$(`, `<(` or `>(`, or a here-document that a script never closes: what opens it, and
 * the line it opens on.
 */
interface Unclosed {
  readonly what: string;
  readonly line: number;
}

/**
 * What a scan finds besides its pieces: substitution texts, and the quotes, the `$(`, `<(` and
 * `>(` and the here-documents that are never closed.
 */
interface Found {
  readonly inner?: string[];
  readonly open?: Unclosed[];
}

/**
 * `text` cut at each character of `cuts` that stands outside quotes and is no escaped character,
 * with each character of `own` that stands there a piece of its own, and with a comment dropped.
 * Each piece keeps its quotes and is trimmed, and an empty one is dropped. A `&` that a
 * redirection holds (`2>&1`) is cut like any other: that hides no command behind it, and one
 * before the command (`>&2 npm publish`) leaves the descriptor as the first word of the piece that
 * holds the command, which then goes unread. The blanks between a `<<` and the delimiter of its
 * here-document stay in the piece. A span (a quoted run, a
 * backtick run, a `$(...)`, a `${...}`, a `<(...)` or a `>(...)`) stays in its piece, whatever
 * separators stand in it. A single quote holds everything up to the next single quote, across
 * lines; a backslash outside quotes, in double quotes and in `$'...'` makes the next character
 * part of the text, and a backslash right before a line break outside quotes is taken out with
 * it, which joins the two lines; a `$(...)`, a `${...}` or a backtick run inside double quotes has
 * quotes of its own; and a `#` that starts a word (after a blank, a separator, a `)`, or a `(`
 * that starts a word) starts a comment, which runs to the end of its line, whatever a backslash
 * ends it with. A quote of the text, a `$(` of the text or of a closed double quote or `${...}` in
 * it, a `<(` or a `>(` of the text, and a here-document that its delimiter line never ends are
 * read as the text they are, so that none hides the commands behind it, and each is added to
 * `found.open` with its line; a quote inside a `${...}` or a substitution is not, as that span
 * ends at its own `}` or `)`, and a `$(` in the body of a here-document is not either. The text
 * of each substitution that no other substitution holds (a `<(` or `>(` in a `${...}` is text) is
 * added to `found.inner`, and `commandSegments` reads it again, with the substitutions in it. The
 * body of a here-document is read one line at a time, as a shell reads no quote in it (a line
 * that a backslash joins to the next one, when the delimiter is unquoted, counts as one), and a
 * `<<` inside a `((...))` that starts a word of the text is a shift that starts none.
 */
function splitShell(text: string, cuts: string, own: string, found: Found = {}): string[] {
  const pieces: string[] = [];
  const opened: HereDocument[] = [];
  let piece = '';
  let wordStart = true;
  let arithmeticEnd = -1;
  let at = 0;
  const finish = (): void => {
    if (piece.trim() !== '') pieces.push(piece.trim());
    piece = '';
  };
  const read = (line: string): void => {
    pieces.push(...splitShell(line, cuts, own, { inner: found.inner }));
  };
  while (at < text.length) {
    const char = text.charAt(at);
    const inside: Required<Found> = { inner: [], open: [] };
    const span = afterSpan(text, at, inside);
    const joined = afterContinuation(text, at);
    if (char === '(' && wordStart) {
      arithmeticEnd = Math.max(arithmeticEnd, afterArithmetic(text, at));
    }
    const here = char === '<' && at >= arithmeticEnd ? hereDocumentAt(text, at) : undefined;
    if (joined >= 0) {
      at = joined;
    } else if (char === '\\') {
      piece += text.slice(at, at + 2);
      at += 2;
      wordStart = false;
    } else if (span >= 0) {
      found.inner?.push(...inside.inner);
      found.open?.push(...inside.open);
      piece += text.slice(at, span);
      at = span;
      wordStart = false;
    } else if (opensQuote(text, at)) {
      found.open?.push({
        what: char === '"' ? 'a double quote' : 'a single quote',
        line: lineAt(text, at),
      });
      const stop = at + (char === '$' ? 2 : 1);
      piece += text.slice(at, stop);
      at = stop;
      wordStart = false;
    } else if (char === '#' && wordStart) {
      at = lineEnd(text, at);
    } else if (here !== undefined) {
      opened.push(here);
      piece += text.slice(at, here.next);
      at = here.next;
      wordStart = false;
    } else if (char === '\n' && opened.length > 0) {
      finish();
      at = readHereDocuments(text, at + 1, opened, read, found);
      opened.length = 0;
      wordStart = true;
    } else if (cuts.includes(char) || own.includes(char)) {
      finish();
      if (own.includes(char)) pieces.push(char);
      at += 1;
      wordStart = true;
    } else {
      reportUnclosed(text, at, found);
      piece += char;
      at += 1;
      wordStart = /\s/.test(char) || char === ')' || (char === '(' && wordStart);
    }
  }
  for (const here of opened) found.open?.push(unclosedHereDocument(text, here));
  finish();
  return pieces;
}

/**
 * The command segments of a script: the script cut at the `;`, `&`, `|` and line breaks that no
 * quote, backslash, comment or span holds, so that a separator inside a quote or a substitution
 * cuts nothing and a quote may close on a later line. A backslash right before a line break
 * outside quotes is taken out with it, which joins the two lines; at the end of a comment, in a
 * single quote and in the body of a here-document with a quoted delimiter it is read as the text
 * it is, and in double quotes the pair stays in the text. A comment, a whole line or the end of
 * one, is dropped. A parenthesis cuts nothing: it is a word of its own, see `shellWords`. The text
 * of each substitution (`$(...)` and a backtick run, in double quotes, in a `${...}` or out of
 * them, and `<(...)` and `>(...)` out of quotes and out of a `${...}`) follows as the segments of
 * a script of its own, and so does the text of each substitution in that. A quote, a `$(`, a `<(`
 * or a `>(` of the script that is never closed, and a here-document that no delimiter line ends,
 * is read as the text it is, so that none hides the commands behind it, and `open` receives it
 * with the line it opens on. A quote inside a `${...}`, a quote or a `$(` in the text of a
 * substitution that closes, and a `$(` in the body of a here-document are read alike, and `open`
 * does not receive them.
 */
function commandSegments(script: string, open?: Unclosed[]): string[] {
  const inner: string[] = [];
  const segments = splitShell(script, ';&|\n', '', { inner, open });
  return [...segments, ...inner.flatMap((text) => commandSegments(text))];
}

/**
 * The problems of the quotes, the `$(`, `<(` and `>(` and the here-documents that a script never
 * closes, each said where the script is and on which line of it it opens.
 */
function unclosedProblems(where: string, open: readonly Unclosed[]): string[] {
  return open.map(
    ({ what, line }) =>
      `${where}: ${what} is never closed (it opens on line ${line} of the script)`,
  );
}

/**
 * The options of uv that take a value as the next word, and those that stand alone, which may come before its verb (`uv -q
 * --directory sub build .`). The lists are the options of the top-level command in the `uv help` of uv 0.13, which the page
 * https://docs.astral.sh/uv/reference/cli/ shows alike (it adds the spellings `--trusted-host` and `--no-cache-dir`). `-q` and `-v`
 * repeat (`-qq`, `-vvv`). An option of another spelling is not here, and stands in place of the verb.
 */
const UV_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '--color',
  '--allow-insecure-host',
  '--trusted-host',
  '--directory',
  '--project',
  '--config-file',
  '--cache-dir',
]);
const UV_FLAG_OPTION =
  /^(?:-[qv]+|-n|--(?:quiet|verbose|system-certs|offline|no-progress|no-config|no-cache|no-cache-dir|managed-python|no-managed-python|no-python-downloads))$/;
const UV_VALUE_OPTION_SPELLED_WITH_EQUALS =
  /^--(?:color|allow-insecure-host|trusted-host|directory|project|config-file|cache-dir)=/;

/**
 * The options after which a tool has no verb to read, and which are no problem for that reason: `uv
 * --version` logs the version. The list is uv's, and holds for every tool that has a table: `npm
 * --version` and `pipx --help` are no problem either.
 */
const OPTIONS_WITHOUT_VERB: readonly string[] = ['--version', '-V', '--help', '-h'];

/** The words of a uv command after the command word, without the options that stand before its verb, each with the value it takes. */
function afterUvOptions(words: string[]): string[] {
  let at = 0;
  while (at < words.length) {
    if (UV_VALUE_OPTIONS.has(words[at])) at += 2;
    else if (UV_FLAG_OPTION.test(words[at]) || UV_VALUE_OPTION_SPELLED_WITH_EQUALS.test(words[at]))
      at += 1;
    else break;
  }
  return words.slice(at);
}

/** The words of a yarn command after the command word, without `--cwd DIR` and `workspace NAME`, which run the verb that follows. */
function afterYarnOptions(words: string[]): string[] {
  let rest = words;
  for (;;) {
    if (rest[0] === '--cwd') rest = rest.slice(2);
    else if (rest[0] === 'workspace' && rest.length >= 2) rest = rest.slice(2);
    else return rest;
  }
}

/**
 * The words of a segment, cut at the blanks outside quotes that no backslash escapes, with each
 * parenthesis outside quotes a word of its own: `(cd dist` is the words `(`, `cd` and `dist`, and
 * `npm publish)` ends in the word `)`, where the parenthesis would otherwise stay on the word
 * before it and hide the verb. A quoted run with a space or a parenthesis in it is part of one
 * word, whichever quote it is in, and the quotes stay in the word. So does a backtick run, a
 * `${...}`, a `$(...)`, a `<(...)` and a `>(...)`: `X=$(pwd) uv publish` is the words `X=$(pwd)`,
 * `uv` and `publish`. The `<<` of a here-document keeps its delimiter in its word (`<< EOF`). A
 * substitution that no `)` closes is read as plain text (see `afterSubstitution`), and
 * `commandSegments` reports one of the script itself. The commands inside a closed substitution
 * are read as segments of their own, see `commandSegments`.
 */
function shellWords(segment: string): string[] {
  return splitShell(segment, ' \t\r\n', '()');
}

/**
 * The commands of a segment, each as its words (see `wordsOfCommand`): the words of the segment
 * cut at each parenthesis and each `{` that stands alone, so that the command behind the `)` of a
 * `case` arm (`refs/tags/v*) npm publish`), behind the `)` of a function name (`publish() { npm
 * publish`), behind the `{` of a function body (`function publish { npm publish`) and behind the
 * `(` of a subshell (`(cd dist`) is read as a command of its own. A group that `wordsOfCommand`
 * empties (one of keywords, assignments and wrappers alone) is dropped; a lone `}`, `fi` or `done`
 * stays, a group of one word that no rule reads as a command. A `{` that is an argument (`echo {
 * npm publish }`) cuts too, so what stands behind it is read as a command: the reader fails
 * closed.
 */
function commandGroups(segment: string): string[][] {
  const groups: string[][] = [[]];
  for (const word of shellWords(segment)) {
    if (word === '(' || word === ')' || word === '{') groups.push([]);
    else groups[groups.length - 1].push(word);
  }
  return groups.map(wordsOfCommand).filter((words) => words.length > 0);
}

/**
 * The words of the first command of a segment (see `commandGroups`), which is the only command of
 * most segments. A version of pip such as `pip3.12` is read as pip (see `wordsOfCommand`).
 */
function commandWords(segment: string): string[] {
  return commandGroups(segment)[0] ?? [];
}

/**
 * The words of one command, the command first: the words of a group (see `commandGroups`) with
 * quotes at the edges of each word dropped, leading `NAME=value` words, shell keywords (`if`,
 * `then`, `time`, `!`) and the wrappers `sudo`, `exec`, `command` and `env` dropped in whatever
 * order they come, and a directory taken off the command word. For uv, npm, pip, pip3, pipx, pnpm
 * and python the options that stand between the tool and its verb are dropped with their values,
 * as far as the lists and tables of the tools name them, so that the verb is the second word:
 * `uv -q --directory sub build .` is `uv build .`, `npm --prefix p install` is `npm install` and
 * `python3 -B -m pip install x` is `python3 -m pip install x`. A version of pip such as `pip3.12`
 * is read as pip: `pip3.12 --quiet install x` is `pip3.12 install x`. For yarn `--cwd DIR` and
 * `workspace NAME` are dropped (`yarn workspace @cfq/core add x` is `yarn add x`) and no other
 * option is. An option that a tool's list or table does not name stays where it stands, with the
 * words after it. Any other first word is the command word, so a redirection before the command
 * (`2>/dev/null npm ci`) and an option of a wrapper or of `time` (`sudo -E npm publish`, `time -p
 * npm publish`) hide the command from the rules.
 */
function wordsOfCommand(group: readonly string[]): string[] {
  const words = group.map((word) => word.replace(/^["']+|["']+$/g, ''));
  while (
    words.length > 0 &&
    (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) ||
      ['sudo', 'exec', 'command', 'env'].includes(words[0]) ||
      SHELL_KEYWORDS.has(words[0]))
  ) {
    words.shift();
  }
  if (words.length > 0) words[0] = words[0].split('/').pop() ?? words[0];
  const [command, ...rest] = words;
  if (command === 'uv') return [command, ...afterUvOptions(rest)];
  if (command === 'yarn') return [command, ...afterYarnOptions(rest)];
  const table = PYTHON_COMMAND.test(command)
    ? PYTHON_OPTIONS
    : PIP_COMMAND.test(command)
      ? PIP_OPTIONS
      : TOOL_OPTIONS.get(command);
  if (table !== undefined) return [command, ...afterOptions(rest, table)];
  return words;
}

/**
 * The `uv build` commands of a script, each as its command segment. A comment, another command and text inside quotes that only
 * says `uv build` are none. The reader fails closed on a line of a here-document body, which it
 * reads as a command line, and on the words behind a `{` that stands alone (`echo { uv build }`).
 */
function uvBuildLines(script: string): string[] {
  return commandSegments(script).filter((segment) =>
    commandGroups(segment).some(([command, verb]) => command === 'uv' && verb === 'build'),
  );
}

/** The strings of a value that is one string or a list of them, at any depth. */
const flatStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(flatStrings) : typeof value === 'string' ? [value] : [];

/**
 * Every line of every script of a parsed GitLab file: the `script`, `before_script` and `after_script` of each job, the hidden
 * ones and the default block included, found at any depth.
 */
function gitlabScriptLines(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(gitlabScriptLines);
  if (node === null || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, value]) =>
    ['script', 'before_script', 'after_script'].includes(key)
      ? flatStrings(value)
      : gitlabScriptLines(value),
  );
}

/**
 * The `uv build` commands of the files that run commands, each as its command segment: the run
 * scripts of the GitHub workflows and the scripts of .gitlab-ci.yml, given as [file name, text].
 * Every text that is given is read: the one named `.gitlab-ci.yml` as a GitLab file, any other as a
 * workflow.
 */
function uvBuilds(texts: ReadonlyArray<readonly [string, string]>): string[] {
  return texts.flatMap(([name, text]) => {
    if (name === '.gitlab-ci.yml') {
      return gitlabScriptLines(parse(text, { merge: true })).flatMap(uvBuildLines);
    }
    return Object.values(parseWorkflow(text).jobs).flatMap((job) =>
      (job.steps ?? []).flatMap((step) => uvBuildLines(step.run ?? '')),
    );
  });
}

/**
 * What one command does against the frozen-install rules, or `undefined` when it breaks none. `unhashedJob` is true for a job of
 * UNHASHED_UV_JOBS, whose `uv pip install` may carry no `--require-hashes`.
 */
function installProblem(words: string[], unhashedJob: boolean): string | undefined {
  const [command, verb, subverb] = words;
  const python = PYTHON_COMMAND.test(command);
  // An option that the lists of uv above or the table of npm, pip, pip3, pipx or python do not
  // know stands in the place of the verb. The reader cannot tell whether the option takes a
  // value, so it cannot tell which word is the verb, and a `uv --some-option build .` with no
  // hashes, an `npm --some-option x ci` or a `python3 -Z -m pip install x` would pass: it is
  // refused, and the option is added to the list or the table when the tool has it. `-m`, `-c`
  // and `-` of python are no such option: they name what it runs. Nor are the options of
  // OPTIONS_WITHOUT_VERB (`--version`, `-V`, `--help`, `-h`), after which no verb is read.
  // A version of pip such as `pip3.12` is pip here too: PIP_COMMAND names it.
  if (
    (python || ['uv', 'npm', 'pipx'].includes(command) || PIP_COMMAND.test(command)) &&
    verb?.startsWith('-') === true &&
    !OPTIONS_WITHOUT_VERB.includes(verb) &&
    !(python && PYTHON_RUNS.includes(verb))
  ) {
    return `${command} ${verb}: ${UNKNOWN_OPTION}, so the verb is not read`;
  }
  if (command === 'yarn') {
    if (verb === undefined) return 'yarn with no command installs, and without --frozen-lockfile';
    if (verb === 'install' && !words.includes('--frozen-lockfile')) {
      return 'yarn install without --frozen-lockfile can rewrite yarn.lock';
    }
    if (['add', 'upgrade', 'upgrade-interactive', 'remove', 'global', 'import'].includes(verb)) {
      return `yarn ${verb} changes the dependencies a run installs`;
    }
  }
  if (
    command === 'uv' &&
    verb === 'pip' &&
    subverb === 'install' &&
    !unhashedJob &&
    !words.includes('--require-hashes')
  ) {
    return 'uv pip install without --require-hashes';
  }
  // uv build installs the build backend of the package it builds, and the packages that backend needs, from the registry: with
  // no hashed constraints they resolve on the day of the build, whatever the lockfiles of the repository say. The exemption of
  // the jobs that install unhashed (unhashedJob) is for uv pip install: it does not reach a build in the same job.
  if (
    command === 'uv' &&
    verb === 'build' &&
    !(words.includes('--require-hashes') && words.includes('--build-constraints'))
  ) {
    return 'uv build without --require-hashes and --build-constraints, so its build requirements resolve on the day with no hashes';
  }
  if ((PIP_COMMAND.test(command) || command === 'pipx') && verb === 'install') {
    return `${command} install; install with uv pip install --require-hashes`;
  }
  if (python && verb === '-m' && subverb === 'pip') {
    return `${command} -m pip; install with uv pip install --require-hashes`;
  }
  if (command === 'npm' && ['install', 'i', 'ci', 'add', 'update', 'exec'].includes(verb ?? '')) {
    return `npm ${verb}; install with yarn install --frozen-lockfile`;
  }
  return undefined;
}

/**
 * The problems of the install commands in the run scripts of one workflow: a yarn install is frozen, a uv pip install is
 * hash-checked (the jobs of UNHASHED_UV_JOBS aside), a uv build carries hashed build constraints in every job, and nothing
 * installs through npm or pip. The dependencies of a run are the
 * ones the lockfiles and the hashed requirements files name, so a new advisory or release cannot change what an unchanged
 * commit builds. A quote, a `$(`, `<(` or `>(`, or a here-document that a script never closes is a
 * problem too, and a segment is read as each command in it, both as in `registryProblems`.
 */
function installProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  const unhashed = Object.hasOwn(UNHASHED_UV_JOBS, file) ? UNHASHED_UV_JOBS[file] : [];
  for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
    for (const [index, step] of (job.steps ?? []).entries()) {
      const open: Unclosed[] = [];
      const segments = commandSegments(step.run ?? '', open);
      problems.push(...unclosedProblems(`${file} ${id} step ${index}`, open));
      for (const segment of segments) {
        for (const words of commandGroups(segment)) {
          const problem = installProblem(words, unhashed.includes(id));
          if (problem !== undefined) {
            problems.push(`${file} ${id} step ${index}: ${problem}: ${segment}`);
          }
        }
      }
    }
  }
  return problems;
}

/** The step keys that change whether a step runs, where it runs, or whether its failure counts. */
const MASKING_STEP_KEYS = ['if', 'continue-on-error', 'working-directory', 'shell'] as const;

/**
 * The problems of a job that must run `script`, the script of the job of the same name in .gitlab-ci.yml, as exactly one of
 * its steps: the script is the same text, and neither the step, the job nor the workflow's `defaults` can hide its failure
 * (a shell without -e and pipefail) or move it out of the repository root. The workflow default shell is `bash`: a step with
 * no shell of its own runs as `bash -e`, with no pipefail, and only the shell named `bash` runs as `bash -eo pipefail`.
 */
function portProblems(
  name: string,
  job: WorkflowJob | undefined,
  script: string,
  defaults?: Defaults,
): string[] {
  if (job === undefined) return [`${name}: the job does not exist`];
  const problems: string[] = [];
  if (job.defaults !== undefined) {
    problems.push(
      `${name}: the job sets defaults, which can change the shell or the directory the script runs in`,
    );
  }
  if (defaults?.run?.['working-directory'] !== undefined) {
    problems.push(
      `${name}: the workflow sets a default working-directory, away from the repository root`,
    );
  }
  const shell = defaults?.run?.shell;
  if (shell === undefined) {
    problems.push(
      `${name}: the workflow sets no default shell, so a step runs as bash -e, without pipefail`,
    );
  } else if (shell !== 'bash') {
    problems.push(
      `${name}: the workflow default shell is ${String(shell)}, not bash, so the script may run without -e and pipefail`,
    );
  }
  const wanted = script.trimEnd();
  const steps = (job.steps ?? []).filter((step) => (step.run ?? '').trimEnd() === wanted);
  if (steps.length !== 1) {
    problems.push(
      `${name}: ${steps.length} steps run the script of the ${name} job of .gitlab-ci.yml line for line, expected 1`,
    );
  }
  if (job['continue-on-error'] !== undefined) {
    problems.push(
      `${name}: the job sets continue-on-error, so the script cannot fail the workflow`,
    );
  }
  for (const step of steps) {
    for (const key of MASKING_STEP_KEYS) {
      if (step[key] !== undefined) {
        problems.push(
          `${name}: the step sets ${key}, which changes how the script runs or whether its failure counts`,
        );
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Planted workflows for the controls below.

const RUNNER = 'runs-on: ubuntu-24.04';

/** A workflow of `top` lines and one job per entry of `jobs`, each job's body given as lines. */
function plantedWorkflow(top: string[], jobs: Record<string, string[]>): string {
  const lines = [...top, 'jobs:'];
  for (const [id, body] of Object.entries(jobs)) {
    lines.push(`  ${id}:`, ...body.map((line) => `    ${line}`));
  }
  return `${lines.join('\n')}\n`;
}

/** A one-job workflow whose job body is `lines`, after a pinned runner. */
const plantedJob = (...lines: string[]): string =>
  plantedWorkflow([], { planted: [RUNNER, ...lines] });

/** A one-job workflow with these steps, each given as one line of YAML. */
const plantedSteps = (...steps: string[]): string =>
  plantedJob('steps:', ...steps.map((step) => `  - ${step}`));

/** The step of `job` with this name, or an error naming it. */
function stepNamed(job: WorkflowJob | undefined, name: string): Step {
  const step = job?.steps?.find((candidate) => candidate.name === name);
  if (step === undefined) throw new Error(`no step named "${name}"`);
  return step;
}

/** The script of the step of `job` with this name. */
const stepRun = (job: WorkflowJob | undefined, name: string): string =>
  stepNamed(job, name).run ?? '';

/**
 * The text of the shell function `name` in `script`: from `name() {` at the start of a line to the first line that is `}`
 * alone. The workflows write their functions that way, so the tests below run the very text the workflow runs.
 */
function shellFunction(script: string, name: string): string {
  const match = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, 'm').exec(script);
  if (match === null) throw new Error(`the script defines no function ${name}`);
  return match[0];
}

/**
 * The block of comment lines that stands directly above the first line that `isTarget` accepts, with the `#` marks and the
 * indentation taken off and the white space made one space. A blank line or a line of code ends the block, so a comment further up
 * is no part of it. The empty string when no line is accepted and when nothing stands above it.
 */
function commentAbove(text: string, isTarget: (line: string) => boolean): string {
  const lines = text.split('\n');
  const at = lines.findIndex(isTarget);
  if (at < 0) return '';
  let start = at;
  while (start > 0 && /^\s*#/.test(lines[start - 1])) start -= 1;
  return lines
    .slice(start, at)
    .map((line) => line.replace(/^\s*#\s?/, ''))
    .join(' ')
    .replace(/\s+/g, ' ');
}

interface ShellResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs `script` in `cwd` as GitHub runs a `run` step with `shell: bash`, `bash --noprofile --norc -eo pipefail {0}`
 * (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idstepsshell), with the script given
 * to -c in place of the file and `args` as $1, $2 and so on, a minimal environment (no credential, no HOME) and the C locale, so the
 * sort order and the messages are the same on every host. spawnBash adds --noprofile --norc, so no startup file is read.
 */
function runShell(script: string, cwd: string, args: string[] = []): ShellResult {
  const result = spawnBash(['-eo', 'pipefail', '-c', script, 'bash', ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? '', LC_ALL: 'C' },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Runs `body` with a scratch directory of its own, removed afterwards. */
function inScratch<T>(body: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-gha-'));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runs `script` as runShell does, with `env` added to the minimal environment and node on PATH. `standIns` is bash text that
 * defines functions named as the programs the step calls (gh): the shell prefers a function to any program of its name, so a
 * step that calls them runs whole, and nothing reaches GitHub. Every other program the step calls, node among them, is the
 * real one. No step reads JSON with a program of the host's (a tool such as jq would have to be installed), only with node.
 */
function runWithStandIns(
  script: string,
  cwd: string,
  standIns: string[],
  env: Record<string, string>,
): ShellResult {
  const text = `${standIns.join('\n')}\n${script}`;
  const result = spawnBash(['-eo', 'pipefail', '-c', text, 'bash'], {
    cwd,
    env: {
      PATH: [dirname(process.execPath), process.env.PATH ?? ''].join(':'),
      LC_ALL: 'C',
      ...env,
    },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * The outputs a step wrote to the file that GITHUB_OUTPUT names, read as the runner reads it: a `name=value` line, and a block
 * that opens with `name<<DELIMITER` and ends at the next line that is the delimiter. Throws on any other line, and on a block
 * that is never closed.
 */
function githubOutputs(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  const lines = text.split('\n');
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at];
    if (line === '') continue;
    const block = /^([A-Za-z_][A-Za-z0-9_-]*)<<(.+)$/.exec(line);
    if (block !== null) {
      const end = lines.indexOf(block[2], at + 1);
      if (end === -1) throw new Error(`the output ${block[1]} has no closing ${block[2]}`);
      found[block[1]] = lines.slice(at + 1, end).join('\n');
      at = end;
      continue;
    }
    const single = /^([A-Za-z_][A-Za-z0-9_-]*)=(.*)$/.exec(line);
    if (single === null) throw new Error(`neither an output nor a block: ${line}`);
    found[single[1]] = single[2];
  }
  return found;
}

/**
 * The title of a run: `template`, the `run-name` of a workflow, with each `${{ a || b }}` replaced by the first operand that is
 * not empty, as GitHub reads a chain of `||` (an empty string, a missing key and a missing context are all false). An operand is
 * a dotted name read from `contexts`, or a string in single quotes. Any other operand throws, so a run-name that grows past what
 * this reads fails the test and the reader grows with it.
 */
function runTitle(template: string, contexts: Readonly<Record<string, unknown>>): string {
  const valueOf = (operand: string): unknown => {
    const literal = /^'([^']*)'$/.exec(operand);
    if (literal !== null) return literal[1];
    if (!/^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/.test(operand)) {
      throw new Error(`the run-name reader does not read the operand ${operand}`);
    }
    return operand
      .split('.')
      .reduce<unknown>(
        (found, key) =>
          typeof found === 'object' && found !== null
            ? (found as Record<string, unknown>)[key]
            : undefined,
        contexts,
      );
  };
  return template.replace(/\$\{\{(.*?)\}\}/g, (_match, expression: string) => {
    for (const operand of expression.split('||')) {
      const value = valueOf(operand.trim());
      if (value !== undefined && value !== null && value !== '') return String(value);
    }
    return '';
  });
}

/** The jobs of release.yml reduced to what the permission rule reads. */
const GATED_JOBS: Record<string, string[]> = {
  'verify-tag': [RUNNER, 'permissions:', '  contents: read'],
  'github-release': [
    RUNNER,
    'needs: [verify-tag]',
    'environment: release',
    'permissions:',
    '  contents: write',
    '  actions: read',
  ],
  'dispatch-docs': [
    RUNNER,
    'needs: [verify-tag, github-release]',
    'permissions:',
    '  actions: write',
  ],
};

describe('the GitHub Actions workflows', () => {
  test('the walkers read the workflows: ci.yml and release.yml parse, each with jobs, and the files together hold more than fifty uses values', () => {
    expect(files.map(([name]) => name)).toEqual(expect.arrayContaining(['ci.yml', 'release.yml']));
    let uses = 0;
    for (const [name, text] of files) {
      const workflow = parseWorkflow(text);
      expect([name, Object.keys(workflow.jobs).length > 0]).toEqual([name, true]);
      uses += usesValues(workflow).length;
    }
    expect(uses).toBeGreaterThan(50);
  });

  test('ci.yml defines exactly the jobs listed here, and release.yml the six release jobs, in the order they run', () => {
    expect(Object.keys(ci.jobs).sort()).toEqual([...CI_JOBS].sort());
    expect(Object.keys(release.jobs)).toEqual(RELEASE_JOBS);
  });

  test('ci.yml: pacmak waits for the jobs it waits for in .gitlab-ci.yml, build alone gates the three jobs that take its artifact, and ci-gate needs every other job', () => {
    const gitlabNeeds = (name: string): string[] =>
      (gitlab[name] as { needs: (string | { job: string })[] }).needs.map((need) =>
        typeof need === 'string' ? need : need.job,
      );
    // lint and test are the one job build-lint-test here.
    const pacmak = new Set(
      gitlabNeeds('pacmak').map((need) =>
        need === 'lint' || need === 'test' ? 'build-lint-test' : need,
      ),
    );
    expect([...needsOf(ci.jobs.pacmak)].sort()).toEqual([...pacmak].sort());
    for (const name of ['cfn-lint', 'smoke-typescript', 'widgets-browser']) {
      expect([name, gitlabNeeds(name)]).toEqual([name, ['build']]);
      expect([name, needsOf(ci.jobs[name])]).toEqual([name, ['build']]);
    }
    // build is the compile, the pack and the upload; build-lint-test builds for itself and uploads nothing.
    const runs = (id: string): string =>
      (ci.jobs[id].steps ?? []).map((step) => step.run ?? '').join('\n');
    const uploads = (id: string): unknown[] =>
      (ci.jobs[id].steps ?? [])
        .filter((step) => step.uses?.startsWith('actions/upload-artifact@') === true)
        .map((step) => step.with?.name);
    expect(runs('build')).toContain('yarn build');
    expect(runs('build')).not.toMatch(/yarn (?:lint|test)/);
    expect(uploads('build')).toEqual(['build-output']);
    expect(runs('build-lint-test')).toMatch(/yarn build\b/);
    expect(uploads('build-lint-test')).toEqual([]);
    // ci-gate needs every other job, once each, and runs on every event: after a failure, and on a schedule too.
    const gate = ci.jobs['ci-gate'];
    expect(gate.if).toBe('always()');
    expect([...needsOf(gate)].sort()).toEqual(
      Object.keys(ci.jobs)
        .filter((id) => id !== 'ci-gate')
        .sort(),
    );
    expect(gate.steps).toHaveLength(1);
    expect(gate.steps?.[0].env).toEqual({
      EVENT: '${{ github.event_name }}',
      NEEDS: '${{ toJSON(needs) }}',
    });
  });

  test('every artifact that another job downloads is kept 7 days, so a re-run a few days later still finds it', () => {
    const kept = new Map<string, unknown>();
    const downloaded = new Set<string>();
    for (const job of Object.values(ci.jobs)) {
      for (const step of job.steps ?? []) {
        if (step.uses?.startsWith('actions/upload-artifact@') === true) {
          kept.set(String(step.with?.name), step.with?.['retention-days']);
        }
        if (step.uses?.startsWith('actions/download-artifact@') === true) {
          downloaded.add(String(step.with?.name));
        }
      }
    }
    expect(downloaded.size).toBeGreaterThan(5);
    for (const name of downloaded) expect([name, kept.get(name)]).toEqual([name, 7]);
  });

  test('every Node that a hosted runner sets up comes from .nvmrc, which pins one full version', () => {
    expect(read('.nvmrc').trim()).toMatch(/^\d+\.\d+\.\d+$/);
    let setups = 0;
    for (const [name, text] of files) {
      for (const [id, job] of Object.entries(parseWorkflow(text).jobs)) {
        for (const step of job.steps ?? []) {
          if (step.uses?.startsWith('actions/setup-node@') !== true) continue;
          setups += 1;
          expect([name, id, step.with?.['node-version-file'], step.with?.['node-version']]).toEqual(
            [name, id, '.nvmrc', undefined],
          );
        }
      }
    }
    expect(setups).toBeGreaterThan(5);
  });

  test('ci.yml cancels a superseded run of a pull request and no other run, and release.yml never cancels a release', () => {
    expect(ci.concurrency?.group).toBe('ci-${{ github.event_name }}-${{ github.ref }}');
    expect(ci.concurrency?.['cancel-in-progress']).toBe(
      "${{ github.event_name == 'pull_request' }}",
    );
    expect(release.concurrency?.['cancel-in-progress']).toBe(false);
  });

  test('build-lint-test leaves out the widgets browser test with a pattern that matches that one file, and widgets-browser runs it against the pinned Chrome', () => {
    const script = stepRun(ci.jobs['build-lint-test'], 'Test');
    const pattern = /--testPathIgnorePatterns='([^']+)'/.exec(script)?.[1];
    expect(pattern).toBeDefined();
    const ignore = new RegExp(pattern ?? '(?!)');
    const tests = join(root, 'packages/widgets/tests');
    expect(
      readdirSync(tests)
        .filter((name) => name.endsWith('.ts'))
        .filter((name) => ignore.test(join(tests, name))),
    ).toEqual(['browser.test.ts']);
    expect(ignore.test(join(root, 'packages/other/tests/browser.test.ts'))).toBe(false);
    const browser = ci.jobs['widgets-browser'];
    expect(stepRun(browser, 'Run the browser arm').trim()).toBe(
      'yarn workspace @cfq/widgets test tests/browser.test.ts',
    );
    expect(stepNamed(browser, 'Run the browser arm').env).toEqual({
      CFQ_BROWSER_URL: 'http://127.0.0.1:9222',
      CFQ_REQUIRE_BROWSER: '1',
    });
  });

  test('the ci-gate decision passes only when every needed job succeeded, and a schedule run also lets skipped jobs pass (planted results, run by node)', () => {
    const gate = ci.jobs['ci-gate'];
    const script = stepRun(gate, 'Require every job to have succeeded');
    const snippet = /node -e '([^']+)'/.exec(script)?.[1];
    expect(snippet).toBeDefined();
    // The step is the node call and nothing else: a `|| true` after it, or a line before it that ends the script or changes the
    // exit status, would leave the planted results below decided as they are here and the branch rule void.
    expect(script.trim()).toBe(`node -e '${snippet ?? ''}'`);
    // Nothing skips the step, moves it, changes its shell or lets its failure pass, and the job lets no failure pass either.
    const step = stepNamed(gate, 'Require every job to have succeeded');
    for (const key of MASKING_STEP_KEYS) expect([key, step[key]]).toEqual([key, undefined]);
    expect(gate['continue-on-error']).toBeUndefined();
    const decide = (needs: unknown, event?: string): ShellResult => {
      const result = spawnSync(process.execPath, ['-e', snippet ?? ''], {
        env: {
          PATH: process.env.PATH ?? '',
          NEEDS: typeof needs === 'string' ? needs : JSON.stringify(needs),
          ...(event === undefined ? {} : { EVENT: event }),
        },
        encoding: 'utf8',
      });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    };
    const ok = decide(
      {
        a: { result: 'success', outputs: {} },
        b: { result: 'success', outputs: {} },
      },
      'push',
    );
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe('a: success\nb: success\n');
    const failed = decide(
      {
        a: { result: 'success' },
        b: { result: 'failure' },
        c: { result: 'skipped' },
      },
      'push',
    );
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('These jobs did not succeed: b, c');
    // Off a schedule only the word `success` passes: a skipped or cancelled job and any other word are red, whatever the event is
    // called, and so is a run whose event is empty or not set.
    for (const event of ['push', 'pull_request', 'workflow_dispatch', 'Schedule', '', undefined]) {
      for (const result of ['skipped', 'cancelled', 'failure', 'failed', 'Success', '']) {
        const run = decide({ a: { result }, b: { result: 'success' } }, event);
        expect([event, result, run.status]).toEqual([event, result, 1]);
      }
    }
    expect(decide({ a: {}, b: { result: 'success' } }, 'push').status).toBe(1);
    expect(decide({}, 'push').status).toBe(1);
    expect(decide('not json', 'push').status).not.toBe(0);
    // On a schedule the jobs that were skipped on purpose pass. A failed or cancelled job, another word and a run in which no job
    // succeeded do not.
    const cron = decide(
      { a: { result: 'success' }, b: { result: 'skipped' }, c: { result: 'skipped' } },
      'schedule',
    );
    expect(cron.status).toBe(0);
    expect(cron.stdout).toBe('a: success\nb: skipped\nc: skipped\n');
    for (const result of ['failure', 'cancelled', 'failed', 'Skipped', '']) {
      const run = decide({ a: { result: 'success' }, b: { result } }, 'schedule');
      expect([result, run.status]).toEqual([result, 1]);
      expect(run.stderr).toContain('These jobs did not succeed: b');
    }
    const idle = decide({ a: { result: 'skipped' }, b: { result: 'skipped' } }, 'schedule');
    expect(idle.status).toBe(1);
    expect(idle.stderr).toContain('No job succeeded.');
    expect(decide({}, 'schedule').status).toBe(1);
  });

  test('the triggers are the planned ones: ci.yml on pull requests, pushes to main, dispatch and a weekly schedule, release.yml on v* tags and dispatch only', () => {
    expect([...triggerNames(ci)].sort()).toEqual([
      'pull_request',
      'push',
      'schedule',
      'workflow_dispatch',
    ]);
    const on = ci.on as { push?: { branches?: string[] }; schedule?: { cron?: string }[] };
    expect(on.push?.branches).toEqual(['main']);
    expect(on.schedule?.length).toBe(1);
    expect(on.schedule?.[0].cron).toMatch(/^\S+ \S+ \S+ \S+ \S+$/);
    expect([...triggerNames(release)].sort()).toEqual(['push', 'workflow_dispatch']);
    expect((release.on as { push?: { tags?: string[] } }).push?.tags).toEqual(['v*']);
  });

  // Rule 1.
  test('every uses: of every workflow is pinned by a 40-hex commit sha and names its release in a comment', () => {
    for (const [name, text] of files) {
      expect(usesProblems(name, text)).toEqual([]);
    }
  });

  test('the uses reader flags a tag, a branch, a short sha, a missing or wrong version comment, an unpinned docker:// action and a uses it cannot see (planted control)', () => {
    const sha = 'a'.repeat(40);
    const digest = 'b'.repeat(64);
    const problems = (value: string): string[] =>
      usesProblems('planted.yml', plantedSteps(`uses: ${value}`));
    expect(problems(`actions/checkout@${sha} # v7.0.1`)).toEqual([]);
    expect(problems(`actions/cache/restore@${sha} # v6`)).toEqual([]);
    expect(problems(`docker://alpine@sha256:${digest}`)).toEqual([]);
    expect(problems('./.github/actions/local')).toEqual([]);
    expect(problems('actions/checkout@v4 # v4')).toEqual([
      expect.stringContaining('is not pinned by a 40-hex commit sha'),
    ]);
    expect(problems('actions/checkout@main')).toEqual([
      expect.stringContaining('is not pinned by a 40-hex commit sha'),
    ]);
    expect(problems(`actions/checkout@${'a'.repeat(39)} # v4`)).toEqual([
      expect.stringContaining('is not pinned by a 40-hex commit sha'),
    ]);
    expect(problems("'actions/checkout@v4'")).toEqual([
      expect.stringContaining('is not pinned by a 40-hex commit sha'),
    ]);
    expect(problems(`actions/checkout@${sha}`)).toEqual([
      expect.stringContaining('has no version comment'),
    ]);
    expect(problems(`actions/checkout@${sha} # latest`)).toEqual([
      expect.stringContaining('has no version comment'),
    ]);
    expect(problems('docker://alpine:3.20')).toEqual([
      expect.stringContaining('is not pinned by a sha256 digest'),
    ]);
    // A uses in a flow mapping, or a value on the next line, is not on a uses line the reader can read: a problem of its own.
    expect(usesProblems('planted.yml', plantedSteps('{ uses: actions/checkout@v4 }'))).toEqual([
      expect.stringContaining('cannot read the uses line'),
    ]);
    expect(
      usesProblems(
        'planted.yml',
        plantedJob('steps:', '  - uses:', `      actions/checkout@${sha} # v7.0.1`),
      ),
    ).toEqual([expect.stringContaining('cannot read the uses line')]);
    // Text that looks like a uses line inside a block is no uses: it is not judged, and it cannot stand in for a real one.
    expect(
      usesProblems(
        'planted.yml',
        plantedJob(
          'steps:',
          `  - uses: actions/checkout@${sha} # v7.0.1`,
          '  - run: |',
          '      uses: foo/bar@v1',
        ),
      ),
    ).toEqual([]);
    // A decoy that is pinned and carries a version comment must not cancel a flow-mapped uses that has neither.
    expect(
      usesProblems(
        'planted.yml',
        plantedJob(
          'steps:',
          `  - { uses: actions/checkout@${sha} }`,
          '  - run: |',
          `      uses: actions/checkout@${sha} # v7.0.1`,
        ),
      ),
    ).toEqual([expect.stringContaining('cannot read the uses line')]);
  });

  // Rule 2.
  test('every container, services and docker command image, and every registry reference, is a digest-pinned public.ecr.aws reference', () => {
    const references = files.flatMap(([name, text]) => imageReferences(name, text));
    // The superchain image for the language jobs and the Chrome image of widgets-browser, among the references read.
    expect(references.length).toBeGreaterThanOrEqual(7);
    expect(references.map(([, reference]) => reference)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^public\.ecr\.aws\/jsii\/superchain:/),
        expect.stringMatching(/^public\.ecr\.aws\/zebrunner\/chrome:/),
      ]),
    );
    for (const [name, text] of files) {
      expect(imageProblems(name, text)).toEqual([]);
    }
  });

  test('the image reader flags a tag-only image, a Docker Hub or other-registry reference, another MCR image, an unrecognized shape and a docker command with a tag (planted control)', () => {
    const digest = 'c'.repeat(64);
    const pinned = `public.ecr.aws/jsii/superchain:1-bookworm-slim-node22@sha256:${digest}`;
    const problems = (...lines: string[]): string[] =>
      imageProblems('planted.yml', plantedJob(...lines));
    const refused = [expect.stringContaining('is not a digest-pinned public.ecr.aws reference')];
    expect(problems(`container: ${pinned}`)).toEqual([]);
    expect(problems('container:', `  image: ${pinned}`, '  options: --user root')).toEqual([]);
    expect(problems('services:', '  chrome:', `    image: ${pinned}`)).toEqual([]);
    expect(problems(`container: mcr.microsoft.com/dotnet/sdk:8.0@sha256:${digest}`)).toEqual([]);
    expect(
      problems(
        'steps:',
        `  - run: docker run --detach --name c --network host --shm-size 1g ${pinned} --flag`,
      ),
    ).toEqual([]);
    expect(problems('container: node:22')).toEqual(refused);
    expect(problems('container: public.ecr.aws/docker/library/node:22')).toEqual(refused);
    expect(problems('container:', `  image: ghcr.io/x/y@sha256:${digest}`)).toEqual(refused);
    expect(problems('services:', '  db:', '    image: postgres:16')).toEqual(refused);
    expect(problems(`container: mcr.microsoft.com/dotnet/runtime:8.0@sha256:${digest}`)).toEqual(
      refused,
    );
    expect(problems('steps:', '  - run: docker run --detach --name c node:22 sleep 1')).toEqual(
      refused,
    );
    expect(problems('env:', '  IMAGE: ghcr.io/x/y:1')).toEqual(refused);
    expect(problems('container:', '  options: --user root')).toEqual([
      expect.stringContaining('unrecognized shape'),
    ]);
    // A docker:// action is an image too, and so is a docker command in a spelling the plain one hides behind.
    expect(problems('steps:', `  - uses: docker://alpine@sha256:${digest}`)).toEqual(refused);
    expect(problems('steps:', `  - uses: docker://${pinned}`)).toEqual([]);
    expect(problems('steps:', '  - run: docker container run --rm node:22 true')).toEqual(refused);
    expect(problems('steps:', '  - run: docker build -t x .')).toEqual(refused);
    // A variable in the image position is read as the env maps give it: the workflow's, the job's and the step's, the step's
    // winning. A value that is no pin, a name no map sets and a word with more than the variable in it are refused.
    const withEnv = (envLines: string[], ...lines: string[]): string[] =>
      imageProblems(
        'planted.yml',
        plantedWorkflow(['env:', ...envLines.map((line) => `  ${line}`)], {
          planted: [RUNNER, ...lines],
        }),
      );
    const run = (command: string): string[] => ['steps:', `  - run: ${command}`];
    expect(withEnv([`IMG: ${pinned}`], ...run('docker run --detach "${IMG}" --flag'))).toEqual([]);
    expect(withEnv([`IMG: ${pinned}`], ...run('docker run --detach $IMG --flag'))).toEqual([]);
    expect(withEnv(['IMG: node:22'], ...run('docker run "${IMG}"'))).toEqual(refused);
    expect(withEnv([`IMG: ${pinned}`], ...run('docker run "${OTHER}"'))).toEqual(refused);
    expect(withEnv([`IMG: ${pinned}`], ...run('docker run "${IMG}:latest"'))).toEqual(refused);
    expect(
      withEnv(
        [`IMG: ${pinned}`],
        'steps:',
        '  - run: docker run "${IMG}"',
        '    env:',
        '      IMG: node:22',
      ),
    ).toEqual(refused);
    // An alias of an anchored value reaches a container: the parsed workflow holds the value, so the rule judges the value.
    const anchored = (value: string): string[] =>
      imageProblems(
        'planted.yml',
        plantedWorkflow(['env:', `  IMG: &img ${value}`], {
          planted: [RUNNER, 'container:', '  image: *img'],
        }),
      );
    expect(anchored(pinned)).toEqual([]);
    expect(anchored('node:22')).toEqual(refused);
  });

  test('the docker command reader finds the image after the options, through continuations, and skips comments and other verbs (planted control)', () => {
    const image = `public.ecr.aws/x/y:1@sha256:${'d'.repeat(64)}`;
    expect(
      dockerImages(
        `docker run --detach --name c --network host --shm-size 1g --entrypoint /bin/sh ${image} -c true`,
      ),
    ).toEqual([image]);
    expect(
      dockerImages(
        ['docker run --init \\', '  --name c \\', '  node:22 \\', '  --flag'].join('\n'),
      ),
    ).toEqual(['node:22']);
    expect(dockerImages('docker run --entrypoint=/bin/sh node:22')).toEqual(['node:22']);
    expect(dockerImages('docker pull "public.ecr.aws/x/y:1"')).toEqual(['public.ecr.aws/x/y:1']);
    expect(dockerImages('docker run "$IMAGE"')).toEqual(['$IMAGE']);
    expect(dockerImages('docker logs c && docker stop c')).toEqual([]);
    expect(dockerImages('# docker run node:22')).toEqual([]);
    // The spellings a plain `docker run` hides behind: a management word, global options, a substitution, a trailing `;`.
    expect(dockerImages('docker container run --rm node:22 true')).toEqual(['node:22']);
    expect(dockerImages('docker image pull node:22')).toEqual(['node:22']);
    expect(dockerImages('docker --log-level warn run node:22 true')).toEqual(['node:22']);
    expect(dockerImages('x="$(docker run node:22 true)"')).toEqual(['node:22']);
    expect(dockerImages('docker pull node:22; true')).toEqual(['node:22']);
    // A verb the reader does not read is returned as a marker, so the image rule refuses it.
    expect(dockerImages('docker build -t x .')).toEqual([
      expect.stringContaining('<docker build:'),
    ]);
    expect(dockerImages('docker compose up -d')).toEqual([
      expect.stringContaining('<docker compose:'),
    ]);
    expect(dockerImages('docker-compose up -d')).toEqual([
      expect.stringContaining('<docker-compose:'),
    ]);
    expect(dockerImages('docker "$VERB" x')).toHaveLength(1);
    // No verb at all, or punctuation after the word: nothing to read.
    expect(dockerImages('command -v docker >/dev/null 2>&1')).toEqual([]);
    expect(dockerImages('docker --version')).toEqual([]);
    expect(dockerImages('docker ps -a')).toEqual([]);
    // Spellings of the command word itself: a subshell, a process substitution, a quoted word, a path.
    expect(dockerImages('(docker run node:22 true)')).toEqual(['node:22']);
    expect(dockerImages('diff <(docker run node:22 cat f) g')).toEqual(['node:22']);
    expect(dockerImages('"docker" run node:22')).toEqual(['node:22']);
    expect(dockerImages('/usr/bin/docker run node:22')).toEqual(['node:22']);
    expect(dockerImages('ls /var/run/docker.sock')).toEqual([]);
    // A command separator glues the word `docker` to the word before it, a backslash keeps a shell alias out of the way, and
    // podman and nerdctl take the same words as docker.
    expect(dockerImages('true;docker run node:22')).toEqual(['node:22']);
    expect(dockerImages('true&&docker run node:22')).toEqual(['node:22']);
    expect(dockerImages('x|docker run node:22')).toEqual(['node:22']);
    expect(dockerImages('\\docker run node:22')).toEqual(['node:22']);
    expect(dockerImages('podman run --rm node:22 true')).toEqual(['node:22']);
    expect(dockerImages('nerdctl pull node:22')).toEqual(['node:22']);
    // The word `docker` followed by a quote, as in "$(command -v docker)" run, is returned as a marker the rule refuses.
    expect(dockerImages('"$(command -v docker)" run node:22')).toHaveLength(1);
  });

  // Rule 3.
  test('every runs-on value is a pinned runner image', () => {
    for (const [name, text] of files) {
      expect(runsOnProblems(name, text)).toEqual([]);
    }
  });

  test('the runs-on reader flags a -latest label, a self-hosted label list, an expression, an object, an absent value and accepts pinned images (planted control)', () => {
    const problems = (...lines: string[]): string[] =>
      runsOnProblems('planted.yml', plantedWorkflow([], { planted: lines }));
    expect(problems('runs-on: ubuntu-24.04')).toEqual([]);
    expect(problems('runs-on: ubuntu-24.04-arm')).toEqual([]);
    expect(problems('runs-on: windows-2022')).toEqual([]);
    expect(problems('runs-on: macos-15')).toEqual([]);
    expect(problems('uses: ./.github/workflows/reusable.yml')).toEqual([]);
    expect(problems('runs-on: ubuntu-latest')).toEqual([
      expect.stringContaining('"ubuntu-latest" is not a pinned runner image'),
    ]);
    expect(problems('runs-on: macos-latest')).toHaveLength(1);
    expect(problems('runs-on: [self-hosted, linux]')).toHaveLength(2);
    expect(problems('runs-on: ${{ matrix.os }}')).toHaveLength(1);
    expect(problems('runs-on:', '  group: builders')).toEqual([
      expect.stringContaining('absent or not a label'),
    ]);
    expect(problems('timeout-minutes: 5')).toEqual([
      expect.stringContaining('absent or not a label'),
    ]);
  });

  // Rule 4.
  test('write permissions appear only in the gated release jobs, and the default token of every workflow is read-only', () => {
    for (const [name, text] of files) {
      expect(permissionProblems(name, text)).toEqual([]);
    }
    expect(ci.permissions).toEqual({ contents: 'read' });
    expect(release.permissions).toEqual({});
    // contents: write makes the release. The job holds actions at read only, for the read of the release environment's rules: the
    // write that starts the docs run is the permission of the job of its own, which holds nothing else.
    expect(release.jobs['github-release'].permissions).toEqual({
      contents: 'write',
      actions: 'read',
    });
    expect(release.jobs[DOCS_JOB].permissions).toEqual({ actions: 'write' });
    // The writer waits for the owner's approval in its environment, before the release is made. The docs job names none: it needs
    // the writer, so it starts only after that approval, and an environment of its own would ask for it a second time.
    expect(release.jobs['github-release'].environment).toBe(WRITER_ENVIRONMENT);
    expect(release.jobs[DOCS_JOB].environment).toBeUndefined();
    // The job that pushes the docs to gh-pages waits in the environment whose deployment policy gates it. permissionProblems
    // accepts any environment name on a writer that names its own, so the name is held here. The deploy job of docs-deploy.yml
    // writes its environment in the object form, so a reader of the string form alone would see none there and the pin would hold
    // nothing; the reader itself is held by test/support/workflow-jobs.test.ts.
    expect(typeof docsDeploy.jobs.deploy.environment).toBe('object');
    expect(environmentOf(docsDeploy.jobs.deploy)).toBe(DOCS_ENVIRONMENT);
  });

  test('the permission reader flags a write outside the gated set, a write-all, a missing default block, an ungated or environment-less writer, a writer gated through a job that is not its direct need or waits in another environment, and a renamed gated job (planted control)', () => {
    const gated = (extra: Record<string, string[]> = {}): Record<string, string[]> => ({
      ...GATED_JOBS,
      ...extra,
    });
    expect(
      permissionProblems('release.yml', plantedWorkflow(['permissions: {}'], gated())),
    ).toEqual([]);
    // The same jobs in ci.yml: no job of that file may write.
    expect(permissionProblems('ci.yml', plantedWorkflow(['permissions: {}'], gated()))).toEqual([
      expect.stringContaining('github-release: grants write on [contents]'),
      expect.stringContaining('dispatch-docs: grants write on [actions]'),
    ]);
    expect(permissionProblems('release.yml', plantedWorkflow([], gated()))).toEqual([
      expect.stringContaining('no top-level permissions block'),
    ]);
    expect(
      permissionProblems('release.yml', plantedWorkflow(['permissions: write-all'], gated())),
    ).toEqual([expect.stringContaining('top-level permissions grant write on *')]);
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(['permissions:', '  contents: write'], gated()),
      ),
    ).toEqual([expect.stringContaining('top-level permissions grant write on contents')]);
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({ 'verify-tag': [RUNNER, 'permissions:', '  contents: write'] }),
        ),
      ),
    ).toEqual([expect.stringContaining('verify-tag: grants write on [contents]')]);
    // A writer that does not need verify-tag is flagged.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({
            'github-release': [
              RUNNER,
              'environment: release',
              'permissions:',
              '  contents: write',
              '  actions: read',
            ],
          }),
        ),
      ),
    ).toEqual([
      expect.stringContaining('github-release: a job with a write permission must need verify-tag'),
    ]);
    // An if with a status function runs a writer after verify-tag failed, and the writer that needs it: dispatch-docs needs
    // github-release, so both are flagged.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({
            'github-release': [
              RUNNER,
              'needs: [verify-tag]',
              'environment: release',
              'if: always()',
              'permissions:',
              '  contents: write',
              '  actions: read',
            ],
          }),
        ),
      ),
    ).toEqual([
      expect.stringContaining('github-release: a write job and the jobs it needs carry no if'),
      expect.stringContaining('dispatch-docs: a write job and the jobs it needs carry no if'),
    ]);
    // continue-on-error makes a failed verify-tag, or a failed step of it, count as passed, and so does a step-level if
    // with a status function; the writers behind it are flagged, the docs job as well as the one that makes the release.
    for (const verifyTag of [
      [RUNNER, 'permissions:', '  contents: read', 'continue-on-error: true'],
      [
        RUNNER,
        'permissions:',
        '  contents: read',
        'steps:',
        '  - run: git rev-parse HEAD',
        '    continue-on-error: true',
      ],
      [
        RUNNER,
        'permissions:',
        '  contents: read',
        'steps:',
        '  - if: always()',
        '    run: git rev-parse HEAD',
      ],
    ]) {
      expect(
        permissionProblems(
          'release.yml',
          plantedWorkflow(['permissions: {}'], gated({ 'verify-tag': verifyTag })),
        ),
      ).toEqual([
        expect.stringContaining('github-release: a write job and the jobs it needs carry no if'),
        expect.stringContaining('dispatch-docs: a write job and the jobs it needs carry no if'),
      ]);
    }
    // The same on a job in the middle of the chain, as in the real workflow, where the writer needs stage-release, which needs the
    // two builds, which need verify-tag. Here the writer needs stage, stage needs build, and build needs verify-tag: build is two
    // jobs away from the writer and is none of its direct needs. The walk reaches it only through the needs of the needs, so a
    // filter that read the direct needs alone would pass every control above and none of these. The chain with nothing on build is
    // no problem, and a job that stands beside the chain and is no part of it is not looked at.
    const chain = (
      build: string[],
      extra: Record<string, string[]> = {},
    ): Record<string, string[]> =>
      gated({
        build: [RUNNER, 'needs: [verify-tag]', ...build],
        stage: [RUNNER, 'needs: [build]'],
        'github-release': [
          RUNNER,
          'needs: [stage]',
          'environment: release',
          'permissions:',
          '  contents: write',
          '  actions: read',
        ],
        ...extra,
      });
    expect(
      permissionProblems('release.yml', plantedWorkflow(['permissions: {}'], chain([]))),
    ).toEqual([]);
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(['permissions: {}'], chain([], { beside: [RUNNER, 'if: always()'] })),
      ),
    ).toEqual([]);
    const middle: [string, string[]][] = [
      ['an if with a status function on the job', ['if: always()']],
      ['continue-on-error on the job', ['continue-on-error: true']],
      ['continue-on-error on a step', ['steps:', '  - run: echo x', '    continue-on-error: true']],
      ['an if with a status function on a step', ['steps:', '  - if: always()', '    run: echo x']],
    ];
    expect(
      middle.map(([what, build]) => [
        what,
        permissionProblems('release.yml', plantedWorkflow(['permissions: {}'], chain(build))),
      ]),
    ).toEqual(
      middle.map(([what]) => [
        what,
        [
          expect.stringContaining(
            'github-release: a write job and the jobs it needs carry no if or continue-on-error, on a job or a step, but build has one',
          ),
          expect.stringContaining(
            'dispatch-docs: a write job and the jobs it needs carry no if or continue-on-error, on a job or a step, but build has one',
          ),
        ],
      ]),
    );
    // A job named like an Object property is an ordinary job.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(['permissions: {}'], gated({ constructor: [RUNNER] })),
      ),
    ).toEqual([]);
    // A job that asks for an identity token is a write outside the gated set, whatever environment it waits behind.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({
            'publish-package': [
              RUNNER,
              'needs: [github-release]',
              'environment: release',
              'permissions:',
              '  id-token: write',
            ],
          }),
        ),
      ),
    ).toEqual([
      expect.stringContaining('publish-package: grants write on [id-token], the gated set is []'),
    ]);
    // The job that writes the release is gated by an environment, and so is the job that needs it: with no environment on the one,
    // the other has none behind it either.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({
            'github-release': [
              RUNNER,
              'needs: [verify-tag]',
              'permissions:',
              '  contents: write',
              '  actions: read',
            ],
          }),
        ),
      ),
    ).toEqual([
      expect.stringContaining('github-release: a write permission without an environment'),
      expect.stringContaining('dispatch-docs: a write permission without an environment'),
    ]);
    // The docs job has no environment of its own, and it passes only as the job that needs the writer directly: one that waits for
    // verify-tag alone, or for the jobs before the writer, has no gate behind it, and one with an environment of its own has.
    const docsJob = (...lines: string[]): Record<string, string[]> =>
      gated({ 'dispatch-docs': [RUNNER, ...lines, 'permissions:', '  actions: write'] });
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(['permissions: {}'], docsJob('needs: [verify-tag]')),
      ),
    ).toEqual([
      expect.stringContaining('dispatch-docs: a write permission without an environment'),
    ]);
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(['permissions: {}'], docsJob('needs: [verify-tag, github-release]')),
      ),
    ).toEqual([]);
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          docsJob('needs: [verify-tag]', 'environment: release'),
        ),
      ),
    ).toEqual([]);
    // The gate is a direct need and not any job upstream: with a job in between that has no environment, the writer is two jobs
    // away from the docs job and the docs job is refused, where the rule once took the environment of any job that it needed,
    // however far up (planted control).
    const behindRelay = {
      ...docsJob('needs: [verify-tag, relay]'),
      relay: [RUNNER, 'needs: [github-release]'],
    };
    expect(
      permissionProblems('release.yml', plantedWorkflow(['permissions: {}'], behindRelay)),
    ).toEqual([
      expect.stringContaining(
        'dispatch-docs: a write permission without an environment of its own, and github-release, the job that gates it, is not one of its direct needs',
      ),
    ]);
    // The job that gates it waits in the writer's environment, in either spelling. One that waits in another environment gates
    // nothing for the docs job, whatever the name, and is itself no problem: it names an environment of its own.
    const writer = (...environment: string[]): Record<string, string[]> =>
      gated({
        'github-release': [
          RUNNER,
          'needs: [verify-tag]',
          ...environment,
          'permissions:',
          '  contents: write',
          '  actions: read',
        ],
      });
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(['permissions: {}'], writer('environment: staging')),
      ),
    ).toEqual([
      expect.stringContaining(
        'dispatch-docs: a write permission without an environment of its own, and github-release, the job that gates it, does not wait in release',
      ),
    ]);
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          writer('environment:', '  name: release', '  url: https://example.com/'),
        ),
      ),
    ).toEqual([]);
    // An environment with no name gates nothing: the writer is refused as one with none, and so is the job behind it.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(['permissions: {}'], writer('environment:', '  url: https://example.com/')),
      ),
    ).toEqual([
      expect.stringContaining('github-release: a write permission without an environment'),
      expect.stringContaining('dispatch-docs: a write permission without an environment'),
    ]);
    // The exception is by file and by job. The deploy job of docs-deploy.yml with no environment of its own is refused although it
    // needs a job that waits in the writer's environment, because GATED_THROUGH names no job to gate it; with its own it passes.
    const deploy = (...lines: string[]): Record<string, string[]> => ({
      'verify-tag': [RUNNER],
      approval: [RUNNER, 'needs: [verify-tag]', 'environment: release'],
      deploy: [
        RUNNER,
        'needs: [verify-tag, approval]',
        ...lines,
        'permissions:',
        '  contents: write',
      ],
    });
    expect(
      permissionProblems('docs-deploy.yml', plantedWorkflow(['permissions: {}'], deploy())),
    ).toEqual([
      expect.stringContaining(
        'deploy: a write permission without an environment of its own, and GATED_THROUGH names no job to gate it',
      ),
    ]);
    expect(
      permissionProblems(
        'docs-deploy.yml',
        plantedWorkflow(['permissions: {}'], deploy('environment: docs')),
      ),
    ).toEqual([]);
    // A docs job that no longer holds the write is flagged as well: the gated set names the permission that the job is there to hold.
    expect(
      permissionProblems(
        'release.yml',
        plantedWorkflow(
          ['permissions: {}'],
          gated({ 'dispatch-docs': [RUNNER, 'needs: [verify-tag, github-release]'] }),
        ),
      ),
    ).toEqual([
      expect.stringContaining('dispatch-docs: grants write on [], the gated set is [actions]'),
    ]);
    const renamed = gated();
    renamed['publish-release'] = renamed['github-release'];
    delete renamed['github-release'];
    expect(
      permissionProblems('release.yml', plantedWorkflow(['permissions: {}'], renamed)),
    ).toEqual([
      expect.stringContaining('the gated job github-release is missing'),
      expect.stringContaining('dispatch-docs: a write permission without an environment'),
      expect.stringContaining('publish-release: grants write on [contents]'),
    ]);
    // The docs job renamed leaves its name missing and the new name a write outside the gated set.
    const docsRenamed = gated();
    docsRenamed['start-docs'] = docsRenamed['dispatch-docs'];
    delete docsRenamed['dispatch-docs'];
    expect(
      permissionProblems('release.yml', plantedWorkflow(['permissions: {}'], docsRenamed)),
    ).toEqual([
      expect.stringContaining('the gated job dispatch-docs is missing'),
      expect.stringContaining('start-docs: grants write on [actions], the gated set is []'),
    ]);
  });

  // Rule 5.
  test('a schedule event starts only the scanner jobs and the gate that reports them: ci.yml has the one schedule, and every other job excludes the event', () => {
    expect(scheduledJobs(textOf('ci.yml')).sort()).toEqual([...SCANNERS, SCHEDULE_GATE].sort());
    for (const [name, text] of files) {
      expect(scheduleProblems(name, text)).toEqual([]);
      if (name !== 'ci.yml') {
        expect([name, triggerNames(parseWorkflow(text)).includes('schedule')]).toEqual([
          name,
          false,
        ]);
      }
    }
    for (const id of SCANNERS) {
      expect([id, ci.jobs[id].if]).toEqual([id, undefined]);
    }
    // The gate runs whatever the jobs before it did, on every event, and the jobs it waits for skip the schedule on purpose.
    expect(ci.jobs[SCHEDULE_GATE].if).toBe('always()');
  });

  test('the schedule reader flags a job that would start on the event, one whose if is a status function, skips a job that needs an excluded one, reads both spellings of the exclusion and admits the one named gate (planted control)', () => {
    const top = ['on:', '  schedule:', '    - cron: "0 0 * * 1"'];
    const excluded = "if: github.event_name != 'schedule'";
    const text = plantedWorkflow(top, {
      'dep-audit': [RUNNER],
      'secret-scan': [RUNNER],
      build: [RUNNER, excluded],
      later: [RUNNER, 'needs: [build]'],
      wrapped: [RUNNER, "if: ${{ github.event_name != 'schedule' }}"],
      stray: [RUNNER],
      conditional: [RUNNER, "if: github.event_name == 'push'"],
      gate: [RUNNER, 'needs: [build]', 'if: always()'],
      // A status function in front of the exclusion still excludes the event; behind an `||` it does not.
      'closing-gate': [RUNNER, 'needs: [build]', "if: always() && github.event_name != 'schedule'"],
      'wrapped-gate': [RUNNER, "if: ${{ always() && github.event_name != 'schedule' }}"],
      'late-gate': [RUNNER, 'needs: [build]', "if: github.event_name != 'schedule' || always()"],
      // The one named job besides the scanners that starts on the event: it reports the run.
      'ci-gate': [RUNNER, 'needs: [build]', 'if: always()'],
    });
    expect(scheduledJobs(text)).toEqual([
      'dep-audit',
      'secret-scan',
      'stray',
      'conditional',
      'gate',
      'late-gate',
      'ci-gate',
    ]);
    expect(scheduleProblems('planted.yml', text)).toEqual([
      expect.stringContaining('job stray would start on a schedule event'),
      expect.stringContaining('job conditional would start on a schedule event'),
      expect.stringContaining('job gate would start on a schedule event'),
      expect.stringContaining('job late-gate would start on a schedule event'),
    ]);
    // Without a schedule trigger no job starts on one.
    expect(
      scheduleProblems('planted.yml', plantedWorkflow(['on: push'], { stray: [RUNNER] })),
    ).toEqual([]);
  });

  // Beside the five.
  test('checkout keeps no token, no step publishes to PyPI, no secret is read and no workflow runs on pull_request_target or workflow_run', () => {
    for (const [name, text] of files) {
      expect(checkoutProblems(name, text)).toEqual([]);
      expect(credentialProblems(name, text)).toEqual([]);
      expect(registryProblems(name, text)).toEqual([]);
      expect(triggerProblems(name, text)).toEqual([]);
    }
    // Pull requests build and test code that nobody reviewed yet: a release never starts from one, or from a calendar.
    expect(triggerNames(release)).not.toEqual(expect.arrayContaining(['pull_request']));
    expect(triggerNames(release)).not.toEqual(expect.arrayContaining(['schedule']));
  });

  test('the checkout, credential, registry and trigger readers flag a persisted token, a secret, a PyPI publish step and a dangerous trigger (planted control)', () => {
    const sha = 'e'.repeat(40);
    const checkout = (withPart: string): string =>
      plantedSteps(`{ uses: actions/checkout@${sha}${withPart} }`);
    expect(
      checkoutProblems('planted.yml', checkout(', with: { persist-credentials: false }')),
    ).toEqual([]);
    expect(checkoutProblems('planted.yml', checkout(''))).toEqual([
      expect.stringContaining('set persist-credentials: false'),
    ]);
    expect(
      checkoutProblems('planted.yml', checkout(', with: { persist-credentials: true }')),
    ).toHaveLength(1);
    expect(credentialProblems('planted.yml', plantedSteps('run: echo hello'))).toEqual([]);
    expect(
      credentialProblems('planted.yml', plantedJob('env:', '  TOKEN: ${{ secrets.TOKEN }}')),
    ).toEqual([expect.stringContaining('reads a secret')]);
    expect(
      credentialProblems('planted.yml', plantedJob('env:', "  TOKEN: ${{ secrets['TOKEN'] }}")),
    ).toEqual([expect.stringContaining('reads a secret')]);
    expect(
      credentialProblems('planted.yml', plantedJob('env:', '  ALL: ${{ toJSON(secrets) }}')),
    ).toEqual([expect.stringContaining('reads a secret')]);
    expect(
      credentialProblems(
        'planted.yml',
        plantedJob('uses: ./.github/workflows/called.yml', 'secrets: inherit'),
      ),
    ).toEqual([expect.stringContaining('passes every secret on to a called workflow')]);
    expect(
      credentialProblems(
        'planted.yml',
        plantedJob("secrets: 'inherit'", 'uses: ./.github/workflows/called.yml'),
      ),
    ).toEqual([expect.stringContaining('passes every secret on to a called workflow')]);
    expect(
      credentialProblems(
        'planted.yml',
        'jobs:\n  planted: { uses: ./called.yml, secrets: inherit }\n',
      ),
    ).toEqual([expect.stringContaining('passes every secret on to a called workflow')]);
    expect(
      credentialProblems('planted.yml', plantedJob('env:', '  TOKEN: ${{ SECRETS.TOKEN }}')),
    ).toEqual([expect.stringContaining('reads a secret')]);
    // GitHub evaluates an expression in a shell comment of a run block; a YAML comment is not evaluated.
    expect(
      credentialProblems(
        'planted.yml',
        plantedJob('steps:', '  - run: |', '      # ${{ secrets.TOKEN }}', '      echo x'),
      ),
    ).toEqual([expect.stringContaining('reads a secret')]);
    expect(
      credentialProblems(
        'planted.yml',
        plantedJob('# ${{ secrets.TOKEN }}', 'steps:', '  - run: echo x'),
      ),
    ).toEqual([]);
    // The word alone is not a read: no expression names it.
    expect(credentialProblems('planted.yml', plantedSteps('name: Scan for secrets'))).toEqual([]);
    // The PyPI publish action is refused whatever its inputs are; the checkout action and a run script are not.
    expect(registryProblems('planted.yml', plantedSteps('run: echo hello'))).toEqual([]);
    expect(
      registryProblems('planted.yml', checkout(', with: { persist-credentials: false }')),
    ).toEqual([]);
    expect(
      registryProblems(
        'planted.yml',
        plantedSteps(`{ uses: pypa/gh-action-pypi-publish@${sha}, with: { packages-dir: dist/ } }`),
      ),
    ).toEqual([expect.stringContaining('planted step 0: uses the PyPI publish action')]);
    expect(
      registryProblems('planted.yml', plantedSteps(`{ uses: pypa/gh-action-pypi-publish@${sha} }`)),
    ).toEqual([expect.stringContaining('the release publishes to no package registry')]);
    // GitHub reads the owner and the name of an action without regard to case.
    expect(
      registryProblems('planted.yml', plantedSteps(`{ uses: PyPA/GH-Action-PyPI-Publish@${sha} }`)),
    ).toEqual([expect.stringContaining('planted step 0: uses the PyPI publish action')]);
    // The upload commands are refused in a run script, however the line is written: not first on its line, after a shell
    // keyword, behind a runner, with options between the tool and its verb, and, for Maven and
    // Gradle, as a goal or a task among the words of the build command. A command that only
    // mentions one is not. That covers the uploads of every registry that RELEASE.md names (npm,
    // Maven, NuGet). Each is named as the reader reads it.
    const uploads: ReadonlyArray<readonly [string, string]> = [
      ['uv publish dist/*', 'uv publish'],
      ['twine upload dist/*', 'twine upload'],
      ['npm publish --access public', 'npm publish'],
      ['yarn publish', 'yarn publish'],
      ['pnpm publish --no-git-checks', 'pnpm publish'],
      ['nuget push pkg.nupkg -Source https://api.nuget.org/v3/index.json', 'nuget push'],
      [
        'dotnet nuget push pkg.nupkg --source https://api.nuget.org/v3/index.json',
        'dotnet nuget push',
      ],
      // Not the first word of the line, or not the first command of it.
      ['cd dist && uv publish', 'uv publish'],
      ['/home/runner/.local/bin/uv publish', 'uv publish'],
      ['UV_PUBLISH_TOKEN=x uv publish', 'uv publish'],
      ['DOTNET_NOLOGO=1 dotnet nuget push x.nupkg', 'dotnet nuget push'],
      // A quoted value with a space is one word: the assignments before the command are read.
      ['A="x y" B=1 uv publish', 'uv publish'],
      ["A='x y' twine upload dist/*", 'twine upload'],
      ['if uv publish; then echo ok; fi', 'uv publish'],
      ['while ! uv publish; do echo again; done', 'uv publish'],
      ['time uv publish', 'uv publish'],
      ['time FOO=1 uv publish', 'uv publish'],
      ['nohup uv publish', 'uv publish'],
      // A runner hands the command to another, and a runner can run a runner.
      ['python3 -m twine upload dist/*', 'twine upload'],
      ['python -m twine upload dist/*', 'twine upload'],
      ['python3.12 -m twine upload dist/*', 'twine upload'],
      ['uvx twine upload dist/*', 'twine upload'],
      ['uvx --from twine twine upload dist/*', 'twine upload'],
      ['uv tool run twine upload dist/*', 'twine upload'],
      ['uv run twine upload dist/*', 'twine upload'],
      ['uv run --with twine twine upload dist/*', 'twine upload'],
      ['uv run python -m twine upload dist/*', 'twine upload'],
      ['pipx run twine upload dist/*', 'twine upload'],
      ['yarn npm publish', 'npm publish'],
      ['yarn dlx npm publish', 'npm publish'],
      ['npx npm publish', 'npm publish'],
      ['pnpm dlx npm publish', 'npm publish'],
      ['pnpm exec npm publish', 'npm publish'],
      ['npm exec npm publish', 'npm publish'],
      // An option and its value stand between the tool and its verb.
      ['npm --workspace x publish', 'npm publish'],
      ['npm -w x publish', 'npm publish'],
      ['npm --prefix p publish', 'npm publish'],
      ['pnpm --filter x publish', 'pnpm publish'],
      ['pnpm -r publish', 'pnpm publish'],
      ['pnpm --filter x exec npm publish', 'npm publish'],
      // The global options of uv stand before its verb, some with a value, and yarn runs the verb of a workspace or a directory.
      ['uv -q publish dist/*', 'uv publish'],
      ['uv --directory sub publish', 'uv publish'],
      ['uv --color never --no-progress publish', 'uv publish'],
      ['uv --config-file=c.toml publish', 'uv publish'],
      ['uv --directory sub run twine upload dist/*', 'twine upload'],
      ['yarn workspace @cfq/core publish', 'yarn publish'],
      ['yarn --cwd sub publish', 'yarn publish'],
      ['yarn workspace pkg npm publish', 'npm publish'],
      // Maven uploads by goal, and the goal can follow other goals and options.
      ['mvn deploy', 'mvn deploy'],
      ['mvn -B clean deploy -DskipTests', 'mvn deploy'],
      ['./mvnw deploy:deploy-file -Dfile=x.jar', 'mvnw deploy'],
      ['mvn org.apache.maven.plugins:maven-deploy-plugin:3.1.1:deploy', 'mvn deploy'],
      // A value option spelled with `=` is one word, and `--` ends the options.
      ['npm --workspace=x publish', 'npm publish'],
      ['npx --package=publib publib-npm', 'publib-npm'],
      ['npm exec -- npm publish', 'npm publish'],
      ['npx -- npm publish', 'npm publish'],
      // The publishers of publib, which npx fetches, and the tools that upload a Python package.
      ['npx -p publib@latest publib-npm', 'publib-npm'],
      ['publib dist', 'publib'],
      ['publib-pypi', 'publib-pypi'],
      ['publib-nuget', 'publib-nuget'],
      ['publib-maven', 'publib-maven'],
      ['publib-golang', 'publib-golang'],
      ['hatch publish', 'hatch publish'],
      ['poetry publish', 'poetry publish'],
      ['flit publish', 'flit publish'],
      ['pdm publish', 'pdm publish'],
      // Gradle uploads by task, as Maven by goal: `publish` or one publication to one repository.
      ['gradle publish', 'gradle publish'],
      ['./gradlew publishAllPublicationsToXRepository', 'gradlew publish'],
      ['./gradlew -q :app:publish', 'gradlew publish'],
    ];
    const registryIn = (script: string): string[] =>
      registryProblems('planted.yml', plantedSteps(`run: ${script}`));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    for (const [script, named] of uploads) {
      expect([script, registryIn(script)]).toEqual([
        script,
        [expect.stringContaining(refusal(named))],
      ]);
    }
    // These name a registry command, a Maven option or a plugin without running an upload.
    for (const fine of [
      'uv build --out-dir dist',
      'uv pip install --require-hashes -r r.txt',
      'uvx ruff check',
      'python3 -m pytest',
      'npm install publish',
      'npm run publish',
      'npm --workspace x run build',
      'yarn npm audit',
      'pnpm install',
      'uv --directory sub build --out-dir dist',
      'yarn workspace @cfq/widgets vendor',
      'echo "uv publish is not run here"',
      'echo twine upload',
      'dotnet nuget add source /tmp/nupkg --name cfq-release',
      'dotnet build',
      'dotnet pack',
      'nuget restore',
      'mvn -v',
      'mvn -B verify',
      'mvn install:install-file -Dfile=x.jar',
      'mvn -Dmaven.deploy.skip=true verify',
      'mvn help:describe -Dplugin=deploy',
      // Gradle's local cache is no registry, and a build command uploads nothing.
      './gradlew publishToMavenLocal',
      'gradle build',
      'poetry build',
      'hatch build',
      // A version line has no verb to read. The options that the workflow files put before a
      // command are read through: `uv run` takes --no-sync, and python takes -B, so that its -m
      // runs the module unittest, which uploads nothing. The same line with `twine upload` for
      // `unittest` is refused, in the test of the options of python.
      'npm --version',
      'pip --version',
      'uv run --no-sync pytest -q -ra',
      'python3 -B -m unittest discover -s scripts/tests',
      'dotnet --version',
      'uv --version',
    ]) {
      expect([fine, registryIn(fine)]).toEqual([fine, []]);
    }
    // The commands of a block script are read as well, and a shell comment in one is no command. A `run: # uv publish` is a YAML
    // comment, which leaves the step with no script at all, so a control of that form could never fail: these keep the line in
    // the script, and a command beside it is found in the same shape. A command can follow a brace.
    const registryInBlock = (...lines: string[]): string[] =>
      registryProblems(
        'planted.yml',
        plantedJob('steps:', '  - run: |', ...lines.map((line) => `      ${line}`)),
      );
    expect(registryInBlock('# uv publish', 'uv build --out-dir dist')).toEqual([]);
    expect(registryInBlock('# uv publish', 'uv publish dist/*')).toEqual([
      expect.stringContaining(refusal('uv publish')),
    ]);
    expect(registryInBlock('set -eu', 'cd dist', 'twine upload *')).toEqual([
      expect.stringContaining(refusal('twine upload')),
    ]);
    expect(registryInBlock('{ uv publish; }')).toEqual([
      expect.stringContaining(refusal('uv publish')),
    ]);
    expect(registryInBlock('# note', 'dotnet nuget push x.nupkg')).toEqual([
      expect.stringContaining(refusal('dotnet nuget push')),
    ]);
    // Two uploads in one script are two problems, in the order of the script.
    expect(registryInBlock('uv publish', 'twine upload')).toEqual([
      expect.stringContaining(refusal('uv publish')),
      expect.stringContaining(refusal('twine upload')),
    ]);
    expect(
      triggerProblems('planted.yml', plantedWorkflow(['on: pull_request_target'], {})),
    ).toEqual([expect.stringContaining('pull_request_target')]);
    expect(
      triggerProblems('planted.yml', plantedWorkflow(['on: [push, workflow_run]'], {})),
    ).toEqual([expect.stringContaining('workflow_run')]);
    expect(
      triggerProblems('planted.yml', plantedWorkflow(['on: [push, pull_request]'], {})),
    ).toEqual([]);
  });

  test('the checkout reader reads the action without regard to case, as GitHub does (planted control)', () => {
    const sha = 'e'.repeat(40);
    const problems = (action: string, withPart = ''): string[] =>
      checkoutProblems('planted.yml', plantedSteps(`{ uses: ${action}@${sha}${withPart} }`));
    // A checkout that keeps its token is found whatever the case of the owner and the name.
    for (const action of ['Actions/Checkout', 'ACTIONS/CHECKOUT', 'actions/Checkout']) {
      expect([action, problems(action)]).toEqual([
        action,
        [expect.stringContaining('planted step 0: checkout keeps its token')],
      ]);
      expect([action, problems(action, ', with: { persist-credentials: false }')]).toEqual([
        action,
        [],
      ]);
    }
    // The name of another action that starts with the same letters is no checkout.
    expect(problems('Actions/Checkout-Extra')).toEqual([]);
  });

  test('the registry reader returns an option that no table names as an upload it cannot rule out, and reads through the options that the tables name (planted control)', () => {
    const registryIn = (script: string): string[] =>
      registryProblems('planted.yml', plantedSteps(`run: ${script}`));
    const sentence = 'an option that this reader does not know stands before the verb';
    const cannotRuleOut = (named: string): string => `planted step 0: runs ${named}: ${sentence}`;
    // The word after such an option is its value or the command, and the reader cannot tell
    // which, so it returns the option.
    for (const [script, named] of [
      ['npm --some-option x publish', 'npm --some-option'],
      ['pnpm --some-option x publish', 'pnpm --some-option'],
      ['npm exec --some-option x npm publish', 'npm exec --some-option'],
      ['npx --some-option x npm publish', 'npx --some-option'],
      ['uvx --some-option x twine upload dist/*', 'uvx --some-option'],
      ['uv tool run --some-option x twine upload dist/*', 'uv tool run --some-option'],
      ['uv run --some-option x twine upload dist/*', 'uv run --some-option'],
      ['pipx run --some-option x twine upload dist/*', 'pipx run --some-option'],
      ['yarn dlx --some-option x npm publish', 'yarn dlx --some-option'],
      ['pnpm dlx --some-option x npm publish', 'pnpm dlx --some-option'],
      ['pnpm exec --some-option x npm publish', 'pnpm exec --some-option'],
    ]) {
      expect([script, registryIn(script)]).toEqual([
        script,
        [expect.stringContaining(cannotRuleOut(named))],
      ]);
    }
    // The options that a table names are read through with their values, and the upload is found.
    for (const [script, named] of [
      ['npm --prefix p publish', 'npm publish'],
      ['uv run --no-sync --with twine twine upload dist/*', 'twine upload'],
      ['uvx --python 3.12 --from twine twine upload dist/*', 'twine upload'],
      ['pipx run --python 3.12 twine upload dist/*', 'twine upload'],
      ['npx -p publib publib-npm', 'publib-npm'],
      ['npm exec --package=publib -- publib-npm', 'publib-npm'],
    ]) {
      expect([script, registryIn(script)]).toEqual([
        script,
        [expect.stringContaining(`planted step 0: runs ${named};`)],
      ]);
    }
  });

  test('the registry and install readers read through the options of python before -m, and refuse any other option there, so python3 -B -m twine upload and python3 -B -m pip install x are found (planted control)', () => {
    const registryIn = (script: string): string[] =>
      registryProblems('planted.yml', plantedSteps(`run: ${script}`));
    const installIn = (script: string): string[] =>
      installProblems('planted.yml', plantedSteps(`run: ${script}`));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    const pipFound = (command: string): string =>
      `${command} -m pip; install with uv pip install --require-hashes`;
    const sentence = 'an option that this reader does not know stands before the verb';
    // The flags of the table and the two options that take a word stand before -m, and the upload
    // behind it is found, as it is behind a runner.
    for (const script of [
      'python3 -B -m twine upload dist/*',
      'python3 -E -m twine upload dist/*',
      'python3 -I -m twine upload dist/*',
      'python3 -s -m twine upload dist/*',
      'python3 -S -m twine upload dist/*',
      'python3 -u -m twine upload dist/*',
      'python3 -O -m twine upload dist/*',
      'python3 -q -m twine upload dist/*',
      'python3 -X utf8 -m twine upload dist/*',
      'python3 -W error -m twine upload dist/*',
      'python3.12 -I -B -X utf8 -m twine upload dist/*',
      'uv run python3 -B -m twine upload dist/*',
    ]) {
      expect([script, registryIn(script)]).toEqual([
        script,
        [expect.stringContaining(refusal('twine upload'))],
      ]);
    }
    // Any other option before -m is refused: the reader cannot tell whether it takes a word, so it
    // cannot tell where -m stands.
    for (const [script, named] of [
      ['python3 -Z -m twine upload dist/*', 'python3 -Z'],
      ['python3 --some-option -m twine upload dist/*', 'python3 --some-option'],
      ['python3 -B -Z -m twine upload dist/*', 'python3 -Z'],
      ['python3.12 -X utf8 -Z -m twine upload dist/*', 'python3.12 -Z'],
      ['python3 -mtwine upload dist/*', 'python3 -mtwine'],
      ['uv run python3 -Z -m twine upload dist/*', 'python3 -Z'],
    ]) {
      expect([script, registryIn(script)]).toEqual([
        script,
        [expect.stringContaining(`planted step 0: runs ${named}: ${sentence}`)],
      ]);
    }
    // The install rule finds python -m pip behind the same options.
    for (const [script, command] of [
      ['python3 -B -m pip install x', 'python3'],
      ['python3 -I -m pip install x', 'python3'],
      ['python3 -u -m pip install x', 'python3'],
      ['python3 -X utf8 -m pip install x', 'python3'],
      ['python3.12 -W error -B -m pip install x', 'python3.12'],
      ['.venv/bin/python -I -B -m pip install x', 'python'],
    ]) {
      expect([script, installIn(script)]).toEqual([
        script,
        [expect.stringContaining(pipFound(command))],
      ]);
    }
    // And refuses any other option there, since the verb is not read.
    for (const [script, named] of [
      ['python3 -Z -m pip install x', 'python3 -Z'],
      ['python3 --some-option -m pip install x', 'python3 --some-option'],
      ['python3 -B -Z -m pip install x', 'python3 -Z'],
    ]) {
      expect([script, installIn(script)]).toEqual([
        script,
        [expect.stringContaining(`${named}: ${sentence}, so the verb is not read`)],
      ]);
    }
    // The forms that the workflow files use, and the ones beside them, are no problem: the options
    // of python are read through, and `-m` and `-c` name what it runs. The table of python options
    // must not make a rule flag any of these.
    for (const fine of [
      'python3 -B -m unittest discover -s scripts/tests',
      'python3 -I -B scripts/validate_url_history.py --site-dir public',
      'python3 -B -m pytest -q',
      'python3 -X utf8 -W error script.py',
      'python3 -I -c "print(1)"',
      ".venv-shipped/bin/python -I -c 'import sys; sys.exit(0)'",
      'python3 --version',
      'python3 -V',
    ]) {
      expect([fine, registryIn(fine), installIn(fine)]).toEqual([fine, [], []]);
    }
    // The words of the command: the options of the table go, an option that is not in it stays
    // where it stands, and the word after -c is a program.
    const rows: [string, string[]][] = [
      [
        'python3 -B -m unittest discover -s scripts/tests',
        ['python3', '-m', 'unittest', 'discover', '-s', 'scripts/tests'],
      ],
      ['python3 -I -B -X utf8 -m pip install x', ['python3', '-m', 'pip', 'install', 'x']],
      ['python3 -Z -m pip install x', ['python3', '-Z', '-m', 'pip', 'install', 'x']],
      ['python3 -I -B scripts/check.py --flag', ['python3', 'scripts/check.py', '--flag']],
      ['python3 -I -c "print(1)"', ['python3', '-c', 'print(1)']],
      ['.venv/bin/python -u script.py', ['python', 'script.py']],
      ['python3 --version', ['python3', '--version']],
    ];
    expect(rows.map(([segment]) => [segment, commandWords(segment)])).toEqual(rows);
  });

  test('python3 - reads its program from standard input, so it is no unknown option before a verb and the words behind it are arguments of the program (planted control)', () => {
    const block = (...lines: string[]): string =>
      plantedJob('steps:', '  - run: |', ...lines.map((line) => `      ${line}`));
    const registryIn = (...lines: string[]): string[] =>
      registryProblems('planted.yml', block(...lines));
    const installIn = (...lines: string[]): string[] =>
      installProblems('planted.yml', block(...lines));
    // The program stands in a here-document or behind a pipe, and `-` names it, as `-m` and `-c`
    // name theirs: neither rule refuses it as an option that no table names.
    for (const lines of [
      ["python3 - <<'EOF'", 'import sys', 'print(sys.version)', 'EOF'],
      ["python3 -I - <<'EOF'", 'import sys', 'print(sys.version)', 'EOF'],
      ['.venv/bin/python - <<EOF', 'print(1)', 'EOF'],
      ["echo 'print(1)' | python3 -"],
      ['python3 - one two'],
    ]) {
      expect([lines, registryIn(...lines), installIn(...lines)]).toEqual([lines, [], []]);
    }
    // The words: the options of the table go, `-` stays where the verb stands, and the words behind
    // it are its arguments.
    const rows: [string, string[]][] = [
      ['python3 -', ['python3', '-']],
      ['python3 -I - one', ['python3', '-', 'one']],
    ];
    expect(rows.map(([segment]) => [segment, commandWords(segment)])).toEqual(rows);
  });

  test('the registry reader reads a package behind a runner by its name without the version after it, and the former name of publib is a publisher (planted control)', () => {
    const registryIn = (script: string): string[] =>
      registryProblems('planted.yml', plantedSteps(`run: ${script}`));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    // A runner fetches the package it runs, and the name of the package may carry a version.
    for (const [script, named] of [
      ['npx npm@11 publish --provenance', 'npm publish'],
      ['npx npm@latest publish', 'npm publish'],
      ['npx publib@latest', 'publib'],
      ['pnpm dlx npm@latest publish', 'npm publish'],
      ['yarn dlx npm@10 publish', 'npm publish'],
      ['npm exec npm@11 publish', 'npm publish'],
      ['uvx twine@6.1.0 upload dist/*', 'twine upload'],
      ['uvx twine==6.1.0 upload dist/*', 'twine upload'],
      ["uvx 'twine>=6' upload dist/*", 'twine upload'],
      ['uv tool run twine@6.1.0 upload dist/*', 'twine upload'],
      ['pipx run twine==6.1.0 upload dist/*', 'twine upload'],
      ['npx --package=publib@latest publib-npm@2', 'publib-npm'],
      // The former name of publib, and the commands it ships.
      ['jsii-release dist', 'jsii-release'],
      ['jsii-release-npm', 'jsii-release-npm'],
      ['jsii-release-pypi', 'jsii-release-pypi'],
      ['jsii-release-maven', 'jsii-release-maven'],
      ['jsii-release-nuget', 'jsii-release-nuget'],
      ['jsii-release-golang', 'jsii-release-golang'],
      ['npx jsii-release-npm', 'jsii-release-npm'],
      ['npx jsii-release@latest', 'jsii-release'],
    ]) {
      expect([script, registryIn(script)]).toEqual([
        script,
        [expect.stringContaining(refusal(named))],
      ]);
    }
    // A version behind a package that uploads nothing is read as well, and a scope stays in the
    // name. Reading the name without its version must not make any of these an upload.
    for (const fine of [
      'npx prettier@3 --check .',
      'npx @angular/cli@17 build',
      'npx npm@11 install',
      'uvx ruff@0.9.0 check',
      'uvx ruff==0.9.0 check',
    ]) {
      expect([fine, registryIn(fine)]).toEqual([fine, []]);
    }
  });

  test('the registry reader reads every Gradle task that publishes and every task that releases a staging repository, with or without its closing, and none that writes to the local cache or only finds a repository (planted control)', () => {
    const registryIn = (script: string): string[] =>
      registryProblems('planted.yml', plantedSteps(`run: ${script}`));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    for (const [script, named] of [
      ['./gradlew publishToSonatype closeAndReleaseSonatypeStagingRepository', 'gradlew publish'],
      ['./gradlew publishToSonatype', 'gradlew publish'],
      ['./gradlew closeAndReleaseSonatypeStagingRepository', 'gradlew publish'],
      ['./gradlew publishToMavenCentral', 'gradlew publish'],
      ['./gradlew publishAndReleaseToMavenCentral', 'gradlew publish'],
      ['./gradlew publishPlugins', 'gradlew publish'],
      ['gradle -q :app:publishToSonatype', 'gradle publish'],
      // The release of a staging repository moves the staged files to the public repository.
      ['./gradlew releaseSonatypeStagingRepository', 'gradlew publish'],
      [
        './gradlew findSonatypeStagingRepository releaseSonatypeStagingRepository',
        'gradlew publish',
      ],
      // The summary tasks that release every staging repository at once, and the tasks of the
      // Codearte nexus-staging plugin: those name no kind of repository, and its deprecated names
      // for a release say `promote`.
      ['./gradlew closeAndReleaseStagingRepositories', 'gradlew publish'],
      ['./gradlew releaseStagingRepositories', 'gradlew publish'],
      ['./gradlew closeAndReleaseRepository', 'gradlew publish'],
      ['./gradlew releaseRepository', 'gradlew publish'],
      ['./gradlew closeAndPromoteRepository', 'gradlew publish'],
      ['./gradlew promoteRepository', 'gradlew publish'],
    ]) {
      expect([script, registryIn(script)]).toEqual([
        script,
        [expect.stringContaining(refusal(named))],
      ]);
    }
    // The local cache is no registry, a word that merely holds a task name is no task, and a task
    // that only finds a staging repository uploads nothing. Reading every task that starts with
    // `publish` as an upload, or every task that ends in `Repository`, must not flag any of these.
    for (const fine of [
      './gradlew publishToMavenLocal',
      './gradlew :app:publishToMavenLocal',
      './gradlew publishMavenPublicationToMavenLocal',
      './gradlew -PpublishDryRun=true build',
      './gradlew build',
      './gradlew findSonatypeStagingRepository',
    ]) {
      expect([fine, registryIn(fine)]).toEqual([fine, []]);
    }
  });

  test('no run script of any workflow holds a ${{ expression: every value a script reads reaches it through env', () => {
    for (const [name, text] of files) {
      expect(runExpressionProblems(name, text)).toEqual([]);
    }
  });

  test('the run expression reader flags an expression in a one-line script, a block script and a shell comment, and passes a value that reaches the script through env (planted control)', () => {
    const problems = (...lines: string[]): string[] =>
      runExpressionProblems('planted.yml', plantedJob('steps:', ...lines));
    const flagged = [expect.stringContaining('the run script holds a ${{ expression')];
    expect(problems('  - run: echo "${{ github.head_ref }}"')).toEqual(flagged);
    expect(problems('  - run: |', '      set -e', '      echo "${{ inputs.tag }}"')).toEqual(
      flagged,
    );
    // GitHub evaluates an expression in a shell comment of a script too.
    expect(problems('  - run: |', '      # ${{ github.ref_name }}', '      echo x')).toEqual(
      flagged,
    );
    // The step that holds it is named by its job and its index.
    expect(problems('  - run: echo one', '  - run: echo "${{ github.ref_name }}"')).toEqual([
      expect.stringContaining('planted.yml planted step 1:'),
    ]);
    // A value that reaches the script through env is a variable of the shell, and the expression stands in the env map.
    expect(
      problems('  - env:', '      REF: ${{ github.ref_name }}', '    run: echo "${REF}"'),
    ).toEqual([]);
    expect(problems('  - name: ${{ github.ref_name }}', '    run: echo x')).toEqual([]);
    expect(problems('  - uses: ./local')).toEqual([]);
    // A shell expansion has one brace, and a YAML comment is not part of any script.
    expect(problems('  - run: echo "${HOME}" "${VAR:-x}"')).toEqual([]);
    expect(
      runExpressionProblems(
        'planted.yml',
        plantedJob('# ${{ github.ref_name }}', 'steps:', '  - run: echo x'),
      ),
    ).toEqual([]);
  });

  test('the release jobs run in the order of the plan: the two builds beside each other after verify-tag, the staging after both of them, the writer behind the release environment, and the docs dispatch last', () => {
    expect(needsOf(release.jobs['build-release'])).toEqual(['verify-tag']);
    expect(needsOf(release.jobs['build-adapter'])).toEqual(['verify-tag']);
    expect([...needsOf(release.jobs['stage-release'])].sort()).toEqual([
      'build-adapter',
      'build-release',
    ]);
    expect([...needsOf(release.jobs['github-release'])].sort()).toEqual([
      'stage-release',
      'verify-tag',
    ]);
    // The docs dispatch waits for the writer, which fails unless GitHub reports the release as published and immutable, and it
    // reads the tag from verify-tag as the writer does.
    expect([...needsOf(release.jobs[DOCS_JOB])].sort()).toEqual(['github-release', 'verify-tag']);
    // The builds do not wait for each other: no file of one is there for the other to read, and neither can run after the other.
    expect(dependsOn(release, 'build-adapter', 'build-release')).toBe(false);
    expect(dependsOn(release, 'build-release', 'build-adapter')).toBe(false);
    for (const id of [
      'build-release',
      'build-adapter',
      'stage-release',
      'github-release',
      DOCS_JOB,
    ]) {
      expect([id, dependsOn(release, id, 'verify-tag')]).toEqual([id, true]);
    }
    for (const build of ['build-release', 'build-adapter']) {
      expect([build, dependsOn(release, 'github-release', build)]).toEqual([build, true]);
      expect([build, dependsOn(release, DOCS_JOB, build)]).toEqual([build, true]);
    }
    // Nothing waits for the docs dispatch: the release is final by the time it runs, and no job can hold it back.
    for (const id of Object.keys(release.jobs)) {
      expect([id, dependsOn(release, id, DOCS_JOB)]).toEqual([id, false]);
    }
    expect(release.jobs['github-release'].environment).toBe(WRITER_ENVIRONMENT);
  });

  test('verify-tag takes a version tag with an optional alpha, beta or rc suffix and refuses any other and a number with a leading zero, pins v1.0.0 to its commit and refuses a commit outside the default branch', () => {
    const job = release.jobs['verify-tag'];
    // The gate reads origin/<default branch> and every ancestor, so the clone is full.
    expect(stepNamed(job, 'Check out the full history').with?.['fetch-depth']).toBe(0);
    const script = stepRun(job, 'Resolve the tag');
    const form = /\[\[ "\$\{tag\}" =~ (\S+) \]\]/.exec(script)?.[1];
    expect(form).toBe(
      String.raw`^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(alpha|beta|rc)\.(0|[1-9][0-9]*))?$`,
    );
    // The form, run by the shell that runs it in the workflow, on planted tags. A suffix that jsii-pacmak and the adapter's build
    // backend spell differently (-pre.1 is 1.0.0.dev1 for the one and 1.0.0rc1 for the other) is refused with every other. So is a
    // number with a leading zero, which a semver reader and PEP 440 normalize in different ways: the run would stop later, on file
    // names that do not match the tag. A number that is 0 is a number, and a number of two digits is one.
    inScratch((dir) => {
      const accepts = (tag: string): boolean =>
        runShell(`[[ "$1" =~ ${form} ]]`, dir, [tag]).status === 0;
      for (const tag of [
        'v1.0.0',
        'v1.2.3-rc.1',
        'v10.20.30-beta.12',
        'v0.0.1-alpha.2',
        'v0.0.0',
        'v1.0.0-rc.0',
        'v100.200.300-rc.10',
      ]) {
        expect([tag, accepts(tag)]).toEqual([tag, true]);
      }
      for (const tag of [
        '1.0.0',
        'v1.0',
        'v1.0.0+build',
        'v1.0.0-',
        'v1.0.0-rc_1',
        'v1.0.0 ',
        'vv1.0.0',
        'v1.0.0-rc.1\nx',
        '',
        'v1.0.0-pre.1',
        'v1.0.0-dev.1',
        'v1.0.0-post.1',
        'v1.0.0-rc',
        'v1.0.0-rc.',
        'v1.0.0-rc.a',
        'v1.0.0-rc.1.2',
        'v1.0.0-rc.1-x',
        'v1.0.0-RC.1',
        'v1.0.0-alpha.2.build-5',
        'v01.0.0',
        'v1.00.0',
        'v1.0.00',
        'v1.0.0-rc.01',
        'v1.0.0-rc.00',
        'v001.2.3',
      ]) {
        expect([tag, accepts(tag)]).toEqual([tag, false]);
      }
    });
    expect(script).toContain('expected=c62551e59cf01ad86a26b9e347be79dc71a41133');
    // The ancestor gate stands before the outputs are written, so a refused commit hands nothing on.
    const gate = script.indexOf('git merge-base --is-ancestor "${sha}" "origin/${DEFAULT_BRANCH}"');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(script.indexOf('>> "${GITHUB_OUTPUT}"'));
  });

  test('github-release makes the draft with the call that answers with its id, names the release by that id from then on, uploads each missing file to it, completes a draft that holds some of the staged files only after comparing them, re-reads the draft and the tag, and publishes only a draft whose files are the staged ones; it never overwrites, replaces or deletes', () => {
    const job = release.jobs['github-release'];
    expect(job.env?.SHA).toBe('${{ needs.verify-tag.outputs.sha }}');
    expect(job.env?.TAG).toBe('${{ needs.verify-tag.outputs.tag }}');
    const names = (job.steps ?? []).map((step) => step.name);
    // The first step reads the rules of the release environment again, before anything is downloaded: verify-tag read them at the
    // start of the run, and "Re-run failed jobs" starts this job alone and keeps that success. The first step after the download
    // compares the artifact with what stage-release recorded, before any other step reads a file of it: the tag check and the
    // release step come after.
    expect(names.indexOf(ENV_CHECK_STEP)).toBe(0);
    expect(names.indexOf(DOWNLOAD_STEP)).toBe(1);
    expect(names.indexOf(SUMS_CHECK_STEP)).toBe(2);
    expect(names.indexOf(TAG_CHECK_STEP)).toBeGreaterThan(names.indexOf(SUMS_CHECK_STEP));
    expect(names.indexOf(RELEASE_STEP)).toBeGreaterThan(names.indexOf(TAG_CHECK_STEP));
    // The full ref form: `commits/tags/<tag>` answers an annotated tag with a 422, `commits/refs/tags/<tag>` answers both kinds.
    const check = stepRun(job, TAG_CHECK_STEP);
    expect(check).toContain('gh api "repos/${GH_REPO}/commits/refs/tags/${TAG}" --jq .sha');
    expect(check).toContain('[ "${now}" != "${SHA}" ]');
    // The calls are read from the code lines of the step: its comments name the calls that were left out, and would match.
    const script = codeText(stepRun(job, RELEASE_STEP));
    // The step is held here to what no run of it shows, since a call that is never made leaves nothing in the log of the stand-in gh.
    // No call of the gh release commands is left, no release is looked up by its tag, and nothing overwrites, replaces or deletes:
    // the draft is made, read, uploaded to and edited through the API, and the edit goes to the release by its id. The calls
    // themselves, their order, their fields and the checks between them are read from the log of the stand-in in the runs of the
    // release step below, so the layout of the text is not pinned.
    expect(script).not.toMatch(/\bgh release\b/);
    expect(script).not.toContain('releases/tags/');
    expect(script).not.toMatch(/--clobber|--overwrite|--verify-tag/);
    expect(methodOptions(script)).toEqual(['--method PATCH', '--method POST']);
    expect(script).toContain(
      'gh api --method PATCH "repos/${GH_REPO}/releases/${id}" "${publish[@]}"',
    );
  });

  test('the reader of the methods that a script gives gh api reads every spelling of the option, in any case, and names a method that the script knows only when it runs (planted control)', () => {
    // gh takes the method as `--method M`, `--method=M`, `-X M`, `-XM` and `-X=M`, and reads M in any case. Its flag parser
    // also takes the short flag at the end of a cluster (`-iX M`, where -i is --include), and the shell takes a quote on each
    // side of a flag word and of M (`"--method" M`, or the words of an array that a call gets as "${verb[@]}") and joins a line
    // that ends in a backslash with the next. The check that nothing of the release deletes has to see each of them, and has to
    // see a call whose method is not a word.
    const planted: [string, string[]][] = [
      ['gh api --method DELETE repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api --method=DELETE repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api -X DELETE repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api -XDELETE repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api -X=DELETE repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api --method delete repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api -X "Delete" repos/octo/repo/releases/900', ['--method DELETE']],
      ["gh api --method 'patch' repos/octo/repo/releases/900", ['--method PATCH']],
      ['gh api repos/octo/repo/releases/900 --method DELETE', ['--method DELETE']],
      [
        'gh api -X PATCH a\ngh api --method POST b\ngh api -XPOST c',
        ['--method PATCH', '--method POST'],
      ],
      ['gh api --method "${verb}" repos/octo/repo/releases/900', ['--method ${VERB}']],
      // A quote on each side of the flag word, the words of an array that a call gets as "${verb[@]}", and the short flag at the
      // end of a cluster that starts with the bool flag -i.
      ['gh api "--method" DELETE "repos/${GH_REPO}/releases/${id}"', ['--method DELETE']],
      [
        'verb=("-X" "DELETE"); gh api "${verb[@]}" repos/octo/repo/releases/900',
        ['--method DELETE'],
      ],
      ['gh api -iX DELETE repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api -iXDELETE repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api -iX=DELETE repos/octo/repo/releases/900', ['--method DELETE']],
      // White space after the flag word: two spaces, a tab, and a backslash that ends the line, which the shell removes.
      ['gh api --method  DELETE repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api --method\tDELETE repos/octo/repo/releases/900', ['--method DELETE']],
      ['gh api --method \\\n  DELETE repos/octo/repo/releases/900', ['--method DELETE']],
      // No method: another option, a cluster that does not end in X, and a header whose name holds an X and hyphens.
      ['gh api repos/octo/repo/releases/900 --jq .sha', []],
      ['gh api repos/octo/repo/releases -F draft=true -f name=v1.0.0', []],
      ['gh api -iq .sha repos/octo/repo/releases/900', []],
      ['gh api -H "X-GitHub-Api-Version: 2022-11-28" repos/octo/repo/releases/900', []],
    ];
    for (const [text, methods] of planted) {
      expect([text, methodOptions(text)]).toEqual([text, methods]);
    }
  });

  test('the docs run of a release is started by the one step of the dispatch-docs job, which needs github-release and holds actions: write alone, with the workflow file, the ref, the input and the tag form that docs-deploy.yml accepts', () => {
    const github = release.jobs['github-release'];
    const job = release.jobs[DOCS_JOB];
    // The step stands in a job of its own, behind the job that publishes the Release and reads it back, which fails unless GitHub
    // reports the Release as immutable: a release that is not published and locked gets no docs run. The job that writes the
    // Release ends in the step that publishes it and starts nothing. The job that starts the run holds the one permission that
    // the dispatch needs, no environment, no checkout and no action: it runs the one script, with the token of that permission.
    expect((github.steps ?? []).at(-1)?.name).toBe(RELEASE_STEP);
    // No step of the job that writes the Release makes the call: each script is read without its comment lines, which may name it.
    for (const each of github.steps ?? []) {
      expect([each.name, codeText(each.run ?? '').includes('gh workflow run')]).toEqual([
        each.name,
        false,
      ]);
    }
    expect((job.steps ?? []).map((step) => step.name)).toEqual([DOCS_STEP]);
    expect(job.permissions).toEqual({ actions: 'write' });
    expect(job.environment).toBeUndefined();
    expect((job.steps ?? []).filter((step) => step.uses !== undefined)).toEqual([]);
    // The tag reaches the job as it reaches the writer: as the output of verify-tag, through env, and not derived again.
    expect(job.env).toEqual({ TAG: '${{ needs.verify-tag.outputs.tag }}' });
    expect(job.env?.TAG).toBe(github.env?.TAG);
    const step = stepNamed(job, DOCS_STEP);
    expect(step.env).toEqual({ GH_TOKEN: '${{ github.token }}' });
    // The job has no checkout and the call names no --repo, so gh takes the repository from GH_REPO, which only the workflow-level
    // env block sets. The stand-in runs below plant GH_REPO themselves, so a block that lost the line, or a job that held it alone,
    // would keep every one of them green while the real dispatch had no repository to call.
    expect(release.env?.GH_REPO).toBe('${{ github.repository }}');
    // Rule 4 keeps `if` and `continue-on-error` off every step of a job that writes. The refusal of the dispatch is handled in the
    // shell of the step instead, which writes the command to the summary and ends with exit 1, so a step that is skipped, or whose
    // failure the workflow drops, cannot let a release go with no docs run and no word. What the step does with a stable tag, a
    // prerelease and a refusal is held by its runs, in the tests below.
    expect([step.if, step['continue-on-error']]).toEqual([undefined, undefined]);
    const script = codeText(stepRun(job, DOCS_STEP));
    // The workflow file, the ref and the input of the call are those of docs-deploy.yml: the file is there, a manual run takes that
    // one input and only on that ref, and the form of tag that the step is guarded by is the form that the workflow resolves.
    const call = /gh workflow run (\S+) --ref (\S+) -f (\w+)="\$\{TAG\}"/.exec(script);
    if (call === null) {
      throw new Error('the docs step does not start a workflow with the tag as its input');
    }
    const [, file, ref, input] = call;
    const deploy = parseWorkflow(textOf(file));
    const triggers = deploy.on as {
      readonly push?: { readonly branches?: string[] };
      readonly workflow_dispatch?: { readonly inputs?: Readonly<Record<string, unknown>> };
    };
    expect(Object.keys(triggers.workflow_dispatch?.inputs ?? {})).toEqual([input]);
    expect(triggers.push?.branches).toEqual([ref]);
    const resolve = stepRun(deploy.jobs['verify-tag'], DEPLOY_RESOLVE_STEP);
    expect(resolve).toContain(`[ "\${REF}" != "refs/heads/${ref}" ]`);
    const guard = (text: string, variable: string): string | undefined =>
      new RegExp(String.raw`\[\[ "\$\{${variable}\}" =~ (\S+) \]\]`).exec(text)?.[1];
    expect(guard(resolve, 'tag')).toBe(String.raw`^v[0-9]+\.[0-9]+\.[0-9]+$`);
    expect(guard(script, 'TAG')).toBe(guard(resolve, 'tag'));
    // The pattern is the same text in both files. This reader takes it with or without the `!` before it, so which side of it
    // starts the run is held by the runs of the step, in the tests below.
    // RELEASE.md gives the owner the same command, with the tag where the step has its own.
    expect(read('RELEASE.md')).toContain(`gh workflow run ${file} --ref ${ref} -f ${input}=<tag>`);
  });

  test('docs-deploy.yml titles each run with the tag it publishes, and with the branch when it publishes main, so the run that a release starts is found in the list of runs', () => {
    const name = docsDeploy['run-name'];
    expect(typeof name).toBe('string');
    // The title is read as GitHub reads it, for the three ways a run starts: the dispatch that release.yml makes with the tag, a
    // manual run with no tag, which publishes main, and a push to main, where the `inputs` context does not exist at all. What is
    // held here is what the title shows; the words of the template are held once, in scripts/tests/test_docs_deploy_workflow.py.
    const title = (contexts: Record<string, unknown>): string => runTitle(String(name), contexts);
    const main = { ref_name: 'main' };
    const released = title({ inputs: { tag: 'v1.2.3' }, github: main });
    expect(released).toContain('v1.2.3');
    expect(released).not.toContain('main');
    expect(title({ inputs: { tag: 'v1.2.4' }, github: main })).toContain('v1.2.4');
    const published = title({ github: main });
    expect(published).toContain('main');
    expect(published).not.toContain('v1.');
    expect(title({ inputs: { tag: '' }, github: main })).toBe(published);
    // The reader reads the `||` chain and the two operand forms, and it throws on an expression it does not read, so a run-name
    // that grows a function call cannot pass for a title it was never checked on (planted control).
    expect(runTitle("a ${{ x.y || 'z' }} b", {})).toBe('a z b');
    expect(runTitle('${{ x.y || x.z }}|${{ x.z }}', { x: { y: '', z: 'q' } })).toBe('q|q');
    expect(runTitle('${{ x.y }}', {})).toBe('');
    expect(() => runTitle('${{ format("{0}", x.y) }}', {})).toThrow('does not read');
  });

  test('verify-tag reads the checks and the workflow runs and requires the ci-gate check run of GitHub Actions to have succeeded on the commit, but for the commit that v1.0.0 is pinned to', () => {
    const job = release.jobs['verify-tag'];
    expect(job.permissions).toEqual({ contents: 'read', checks: 'read', actions: 'read' });
    // The comment above the step says what the token of the job holds, all of it: the three permissions of the block above,
    // `contents` for the checkout, `checks` for the check runs, and `actions` for the workflow runs and the release environment.
    // "And nothing more" is then true of the job.
    const gateComment = commentAbove(
      textOf('release.yml'),
      (line) => line.trim() === `- name: ${CI_GATE_STEP}`,
    );
    expect(gateComment).toContain(
      "The job's token holds contents: read (the checkout), checks: read (the ci-gate check runs) and actions: read (the workflow runs behind them, and the release environment), and nothing more.",
    );
    const names = (job.steps ?? []).map((step) => step.name);
    expect(names.indexOf(CI_GATE_STEP)).toBeGreaterThan(names.indexOf('Resolve the tag'));
    // No step of the job can be skipped, and none can fail without failing the job.
    for (const each of job.steps ?? []) {
      expect([each.name, each.if, each['continue-on-error']]).toEqual([
        each.name,
        undefined,
        undefined,
      ]);
    }
    const step = stepNamed(job, CI_GATE_STEP);
    expect(step.env).toEqual({
      GH_TOKEN: '${{ github.token }}',
      SHA: '${{ steps.resolve.outputs.sha }}',
      DEFAULT_BRANCH: '${{ github.event.repository.default_branch }}',
    });
    const script = step.run ?? '';
    // The check run carries the name of the job of ci.yml, which has no `name` of its own to change it.
    expect(ci.jobs['ci-gate'].name).toBeUndefined();
    expect(script).toContain(
      'gh api "repos/${GH_REPO}/commits/${SHA}/check-runs?check_name=ci-gate&filter=latest&per_page=100"',
    );
    // Each check run is traced to the workflow run behind it, one lookup per check suite. ci.yml is named by the id that GitHub
    // gives the file, read once before anything else is asked: the path field of a run is shown to the owner and compared with
    // nothing, since GitHub's reference spells it with a ref suffix for some runs.
    expect(script).toContain('gh api "repos/${GH_REPO}/actions/runs?check_suite_id=${suite}"');
    expect(script).toContain('gh api "repos/${GH_REPO}/actions/workflows/ci.yml" --jq .id');
    expect(script.indexOf('actions/workflows/ci.yml')).toBeLessThan(script.indexOf('check-runs?'));
    expect(script).toContain('wf.workflow_id === Number(process.env.CI_WORKFLOW_ID)');
    expect(script).not.toMatch(/wf\.path\s*[!=]==?/);
    expect(script).toContain('wf.event === "push"');
    expect(script).toContain('wf.head_branch === process.env.DEFAULT_BRANCH');
    // The one commit that is let through is the one the resolving step pins v1.0.0 to, and no other commit is named.
    const pinned = /expected=([0-9a-f]{40})\b/.exec(stepRun(job, 'Resolve the tag'))?.[1];
    expect(pinned).toBe('c62551e59cf01ad86a26b9e347be79dc71a41133');
    expect(script).toContain(`if [ "\${SHA}" = "${pinned}" ]; then`);
    expect(script.match(/\b[0-9a-f]{40}\b/g)).toEqual([pinned]);
    // The release environment is read by the same job with the same token, and it is the environment the writer job waits behind.
    // The step comes after the gate step and nothing skips it, so the pinned commit is no exemption from it.
    const reviewer = stepNamed(job, ENV_CHECK_STEP);
    expect(reviewer.env).toEqual({ GH_TOKEN: '${{ github.token }}' });
    const reviewerScript = reviewer.run ?? '';
    expect(reviewerScript).toContain(
      `gh api "repos/\${GH_REPO}/environments/${WRITER_ENVIRONMENT}"`,
    );
    expect(reviewerScript).toContain('rule.type === "required_reviewers"');
    // A rule counts only when it lists a reviewer, and the release goes on only while administrators cannot bypass the rules: the
    // step reads can_admins_bypass, and the setting it tells the owner to turn off is the one that GitHub names.
    expect(reviewerScript).toContain('Array.isArray(rule.reviewers) && rule.reviewers.length > 0');
    expect(reviewerScript).toContain('JSON.stringify(environment.can_admins_bypass)');
    expect(reviewerScript).toContain('Allow administrators to bypass configured protection rules');
    expect(reviewerScript.match(/\b[0-9a-f]{40}\b/g)).toBeNull();
    expect(release.jobs['github-release'].environment).toBe(WRITER_ENVIRONMENT);
    expect(names.indexOf(ENV_CHECK_STEP)).toBeGreaterThan(names.indexOf(CI_GATE_STEP));
    // The writer job reads the same rule again, as its first step, with the same token and the same text. "Re-run failed jobs"
    // starts that job alone and keeps the success of verify-tag, so a required reviewers rule taken off the environment after
    // verify-tag read it (during the builds, or between a first run and a re-run) would let the job publish with no approval.
    const writer = stepNamed(release.jobs['github-release'], ENV_CHECK_STEP);
    expect(writer.env).toEqual(reviewer.env);
    expect(writer.run).toBe(reviewer.run);
    expect((release.jobs['github-release'].steps ?? [])[0]?.name).toBe(ENV_CHECK_STEP);
  });

  test('github-release records the sha256 of the SHA256SUMS it uploaded or checked in its log and on the summary of the run, once, before it asks whether the release is immutable', () => {
    const github = release.jobs['github-release'];
    // No job reads the digest, so it is not an output; the summary of the run is where a reader looks for it.
    expect(github.outputs).toBeUndefined();
    expect(stepNamed(github, RELEASE_STEP).id).toBeUndefined();
    // The tokens are counted in the code of the step: a comment that names a digest or the summary is no record of one.
    const script = codeText(stepRun(github, RELEASE_STEP));
    const at = (text: string): number => script.indexOf(text);
    // The staged file has one digest, taken at the start: the file that a run uploaded or compared the draft with, which is the file
    // that stage-release recorded. The file that a run downloads from a release that was published already has a digest of its
    // own, so that the digest on record for a run is never the digest of whatever is attached: that one proves nothing.
    expect(script.match(/\bsums_sha256=/g)).toHaveLength(1);
    expect(script.match(/\battached_sums_sha256=/g)).toHaveLength(1);
    expect(at('sums_sha256="$(sha256sum -- SHA256SUMS | cut -d \' \' -f 1)"')).toBeGreaterThan(0);
    expect(
      at('attached_sums_sha256="$(sha256sum -- "${dir}/SHA256SUMS" | cut -d \' \' -f 1)"'),
    ).toBeGreaterThan(at('dir="${RUNNER_TEMP}/attached"'));
    expect(script).toContain('printf \'SHA256SUMS\\t-\\t%s\\n\' "${attached_sums_sha256}"');
    // The digest is written to the log and to the summary once each, right after the edit that publishes and before the release is
    // read back and asked about its immutability: a release that is not immutable can still be changed, and this is the record to
    // compare it with. The step writes no output, and the workflow holds no reference to one.
    expect(script.match(/GITHUB_STEP_SUMMARY/g)).toHaveLength(1);
    expect(script).not.toContain('GITHUB_OUTPUT');
    expect(script.match(/echo "SHA256SUMS: \$\{sums_sha256\}"/g)).toHaveLength(1);
    const record = at('echo "SHA256SUMS: ${sums_sha256}"');
    expect(record).toBeGreaterThan(at('gh api --method PATCH'));
    expect(at('>> "${GITHUB_STEP_SUMMARY}"')).toBeGreaterThan(record);
    expect(at('>> "${GITHUB_STEP_SUMMARY}"')).toBeLessThan(at('for attempt in 1 2 3 4 5; do'));
    expect(record).toBeLessThan(at('if [ "${immutable}" != true ]; then'));
    expect(script).toContain(
      'echo "sha256 of the SHA256SUMS file that was uploaded or checked: \\`${sums_sha256}\\`"',
    );
    // A run that found the release published already says so, writes the staged digest and the attached one apart, and says when
    // they differ, in the log and on the summary; every other run writes the one digest, as before.
    expect(script).toContain(
      'echo "SHA256SUMS attached to the published release: ${attached_sums_sha256}"',
    );
    expect(script).toContain('if [ "${attached_sums_sha256}" != "${sums_sha256}" ]; then');
    expect(script).toContain(
      'echo "This run found the release published already and changed nothing."',
    );
    expect(script).toContain(
      'echo "sha256 of the SHA256SUMS file that this run staged: \\`${sums_sha256}\\`"',
    );
    expect(script).toContain(
      'echo "sha256 of the SHA256SUMS file attached to the release: \\`${attached_sums_sha256}\\`"',
    );
    expect(codeText(textOf('release.yml'))).not.toContain('steps.release.outputs');
  });

  test('the Python file names the staging matches are the names the packages build, and the staging reads every other name from package.json', () => {
    const manifest = (pkg: string): PackageManifest =>
      JSON.parse(read(`packages/${pkg}/package.json`)) as PackageManifest;
    for (const pkg of ['core', 'cdk']) {
      const normalized = manifest(pkg)
        .jsii.targets.python.distName.toLowerCase()
        .replace(/[-_.]+/g, '_');
      expect([pkg, normalized]).toEqual([pkg, `cfq_${pkg}`]);
    }
    const staging = stepRun(release.jobs['build-release'], STAGE_STEP);
    // The wheel is staged under the name the build gave it, which docs/install.md spells out for both packages.
    expect(staging).toContain('stage_one "${dist}/python" "${py_name}-*-py3-none-any.whl"');
    // Only the npm tarball is renamed in the script; no other name is written there.
    expect(staging).toContain('"cfq-${npm_name}-${version}.tgz"');
    expect(staging).not.toMatch(
      /cfq_(?:core|cdk)|cfq-(?:core|cdk)|Cfq\.(?:Core|Cdk)|cfq(?:core|cdk)|software\.amazon/,
    );
    // The adapter is the one other Python package, and this step does not touch it: another job builds it. Its wheel and its sdist
    // are matched by the merging step of stage-release, in the directory of the artifact that the build job made, under the name
    // of its pyproject.toml in the form a wheel carries, whatever its version.
    expect(staging).not.toContain('adapter');
    const adapterName = adapterIdentity().name;
    const adapterFile = adapterName.toLowerCase().replace(/[-_.]+/g, '_');
    expect(adapterFile).toBe('cfq_sqlalchemy');
    const merging = stepRun(release.jobs['stage-release'], MERGE_STEP);
    expect(merging).toContain(
      `for pattern in '${adapterFile}-*-py3-none-any.whl' '${adapterFile}-*.tar.gz'; do`,
    );
    expect(merging).toContain('for f in adapter-dist/${pattern}; do');
    // The snippet that reads the names, run on the two real manifests: six names, each the one package.json holds.
    const snippet = /node -e '([^']+)'/.exec(staging)?.[1];
    expect(snippet).toContain('p.jsii.targets');
    for (const pkg of ['core', 'cdk']) {
      const result = spawnSync(
        process.execPath,
        ['-e', snippet ?? '', join(root, `packages/${pkg}/package.json`)],
        { env: { PATH: process.env.PATH ?? '' }, encoding: 'utf8' },
      );
      const have = manifest(pkg);
      const targets = have.jsii.targets;
      expect([pkg, result.status]).toEqual([pkg, 0]);
      expect(result.stdout.trimEnd().split('\n')).toEqual([
        have.name.replace(/^@[^/]+\//, ''),
        targets.python.distName,
        targets.java.maven.groupId,
        targets.java.maven.artifactId,
        targets.dotnet.packageId,
        targets.go.packageName,
      ]);
    }
  });

  test('build-release builds and stages the jsii packages, hands the digest of each staged file on as the output of the job and the files on as the artifact jsii-assets, and holds no uv and no step of the Python adapter', () => {
    const job = release.jobs['build-release'];
    // The steps that matter, in the order they run. The versions are checked before anything is built, the assets are staged
    // after the build, and the upload is the last step.
    const order = [VERSIONS_STEP, JSII_BUILD_STEP, STAGE_STEP, JSII_UPLOAD_STEP];
    const names = (job.steps ?? []).map((step) => step.name);
    expect(
      names.filter((name): name is string => name !== undefined && order.includes(name)),
    ).toEqual(order);
    expect(names.at(-1)).toBe(JSII_UPLOAD_STEP);
    // No step of the job can be skipped, and none can fail without failing the job.
    for (const each of job.steps ?? []) {
      expect([each.name, each.if, each['continue-on-error']]).toEqual([
        each.name,
        undefined,
        undefined,
      ]);
    }
    // Another job builds the adapter, on another runner: nothing of its build, its tools or its build requirements is here.
    expect(JSON.stringify(job)).not.toMatch(/\buv\b|adapter|constraints|hatchling/i);
    // The staging step is the one the output of the job names, and the directory it stages in is the one that goes up.
    expect(stepNamed(job, STAGE_STEP).id).toBe('stage');
    expect(job.outputs).toEqual({ digests: '${{ steps.stage.outputs.digests }}' });
    const upload = stepNamed(job, JSII_UPLOAD_STEP);
    expect(upload.uses).toMatch(/^actions\/upload-artifact@/);
    expect(upload.with).toEqual({
      name: 'jsii-assets',
      path: 'jsii-assets',
      'compression-level': 0,
      'retention-days': 30,
      overwrite: true,
      'if-no-files-found': 'error',
    });
  });

  test('each artifact of release.yml is made by one step of one job and downloaded by the job that takes it on, every upload is kept 30 days, and the digests of the two builds reach stage-release as the outputs of the jobs that made them', () => {
    const uploads: [string, string, unknown][] = [];
    const downloads: [string, string][] = [];
    for (const [id, job] of Object.entries(release.jobs)) {
      for (const step of job.steps ?? []) {
        if (step.uses?.startsWith('actions/upload-artifact@') === true) {
          uploads.push([String(step.with?.name), id, step.with?.['retention-days']]);
        }
        if (step.uses?.startsWith('actions/download-artifact@') === true) {
          downloads.push([String(step.with?.name), id]);
        }
      }
    }
    // Three artifacts, each uploaded once, by the job that makes it; the retention covers the 30 days that GitHub allows for a re-run,
    // which reuses the artifacts of the failed run.
    expect(uploads.sort()).toEqual([
      ['adapter-dist', 'build-adapter', 30],
      ['jsii-assets', 'build-release', 30],
      ['release-assets', 'stage-release', 30],
    ]);
    // stage-release takes the two builds' artifacts and github-release takes the staged one; no other job downloads any.
    expect(downloads.sort()).toEqual([
      ['adapter-dist', 'stage-release'],
      ['jsii-assets', 'stage-release'],
      ['release-assets', 'github-release'],
    ]);
    // The digests of each build come from the output of that build's job, into the env of the one step that checks them.
    expect(stepNamed(release.jobs['stage-release'], MERGE_STEP).env).toEqual({
      JSII_DIGESTS: '${{ needs.build-release.outputs.digests }}',
      ADAPTER_DIGESTS: '${{ needs.build-adapter.outputs.digests }}',
    });
    // No other job reads an output of the builds.
    for (const [id, job] of Object.entries(release.jobs)) {
      if (id === 'stage-release') continue;
      expect([id, JSON.stringify(job)]).toEqual([
        id,
        expect.not.stringMatching(/needs\.build-(?:release|adapter)\.outputs/),
      ]);
    }
    // The artifact release-assets waits in the store of the run until the owner approves, and the job that uploads it is the
    // only one whose output a build cannot change, so the sha256 of the SHA256SUMS it wrote is its output. The one step that
    // reads that output is the step right after the download in github-release, which compares the artifact with it before any
    // other step of that job reads a file of it. No other step of any job reads an output of stage-release.
    expect(release.jobs['stage-release'].outputs).toEqual({
      sums_sha256: '${{ steps.merge.outputs.sums_sha256 }}',
    });
    expect(stepNamed(release.jobs['stage-release'], MERGE_STEP).id).toBe('merge');
    const checking = stepNamed(release.jobs['github-release'], SUMS_CHECK_STEP);
    expect(checking.env).toEqual({ SUMS_SHA256: '${{ needs.stage-release.outputs.sums_sha256 }}' });
    expect(checking['working-directory']).toBe('release-assets');
    expect(checking.uses).toBeUndefined();
    for (const [id, job] of Object.entries(release.jobs)) {
      expect([id, JSON.stringify({ ...job, steps: undefined })]).toEqual([
        id,
        expect.not.stringMatching(/needs\.stage-release\.outputs/),
      ]);
      for (const step of job.steps ?? []) {
        expect([
          id,
          step.name,
          JSON.stringify(step).includes('needs.stage-release.outputs'),
        ]).toEqual([id, step.name, id === 'github-release' && step.name === SUMS_CHECK_STEP]);
      }
    }
  });

  test('stage-release runs nothing that either build made or fetched: no checkout, only the two artifact actions, no package manager, no interpreter of the builds, and no permission of the token', () => {
    const job = release.jobs['stage-release'];
    expect(job.permissions).toEqual({});
    expect(job.container).toBeUndefined();
    expect(job.services).toBeUndefined();
    expect(job.environment).toBeUndefined();
    expect(job.env).toBeUndefined();
    expect((job.steps ?? []).map((step) => step.name)).toEqual([
      'Download the jsii assets',
      'Download the files of the Python adapter',
      MERGE_STEP,
      UPLOAD_STEP,
    ]);
    for (const step of job.steps ?? []) {
      expect([step.name, step.if, step['continue-on-error']]).toEqual([
        step.name,
        undefined,
        undefined,
      ]);
      if (step.uses !== undefined) {
        expect(['actions/download-artifact', 'actions/upload-artifact']).toContain(
          step.uses.split('@')[0],
        );
      }
      // The script starts none of the programs that a build runs or fetches, no shell and no file by its path. They are read as the
      // first words of its commands, the substitutions in its words included, so a message that names a tool is none.
      expect([step.name, buildToolProblems(step.run ?? '')]).toEqual([step.name, []]);
    }
    // A result of no problem proves nothing when the reader read nothing, and a list of the programs that must not start passes on
    // every program that the reader gets wrong. So the script of the merge step is held to the list of the programs that it does
    // start: the reader reads it to its end, the programs it finds are these and no others, none is known only when the script runs
    // or started by a path, and the one program that a wrapper starts is sha256sum, which xargs starts.
    const merge = scriptCommands(stepRun(job, MERGE_STEP));
    expect(merge.unreadable).toEqual([]);
    expect([...new Set(merge.heads.map((head) => head.text))].sort()).toEqual([
      '[',
      'awk',
      'cd',
      'check_artifact',
      'cp',
      'cut',
      'diff',
      'echo',
      'exit',
      'find',
      'grep',
      'local',
      'ls',
      'mkdir',
      'mv',
      'printf',
      'sha256sum',
      'sort',
      'wc',
      'xargs',
    ]);
    expect(merge.heads.filter((head) => head.dynamic || head.text.includes('/'))).toEqual([]);
    expect(merge.heads.filter((head) => head.kind !== 'command').map((head) => head.text)).toEqual([
      'sha256sum',
    ]);
    // The upload of the staged files: the directory that github-release downloads by this name.
    expect(stepNamed(job, UPLOAD_STEP).with).toEqual({
      name: 'release-assets',
      path: 'release-assets',
      'compression-level': 0,
      'retention-days': 30,
      overwrite: true,
      'if-no-files-found': 'error',
    });
  });

  test('the check of the programs that a script starts finds the ones a build runs or fetches, however they are spelled, and none that a message, a comment or an argument names (planted control)', () => {
    // [what, script, the words that the check flags, in the order they stand].
    const flagged: [string, string, string[]][] = [
      ['a runtime', 'node -e 1', ['node']],
      ['a runtime by its path', '/usr/bin/python3 -c 1', ['/usr/bin/python3']],
      ['a versioned interpreter', 'python3.12 -m build', ['python3.12']],
      [
        'a tool by a path that starts with a variable',
        '"${HOME}/.local/bin/uv" pip install x',
        ['"${HOME}/.local/bin/uv"'],
      ],
      [
        'a tool of the builds by a relative path',
        './node_modules/.bin/tsc --version',
        ['./node_modules/.bin/tsc'],
      ],
      ['a script of a downloaded directory run by a shell', 'bash adapter-dist/x', ['bash']],
      ['a shell with a command string', "sh -c 'echo hi'", ['sh']],
      ['a file sourced by a dot', '. jsii-assets/env', ['the script is not read to its end', '.']],
      ['a file sourced', 'source jsii-assets/env', ['the script is not read to its end', 'source']],
      // The text that eval runs is read as a script of its own, and a substitution in it is a command word known only when it runs.
      ['text run by eval', 'eval "$(cat x)"', ['eval', '$']],
      [
        'a trap that holds a command',
        "trap 'echo hi' EXIT",
        ['the script is not read to its end', 'trap'],
      ],
      [
        'a file of a downloaded directory run by its path',
        './release-assets/x --version',
        ['./release-assets/x'],
      ],
      ['a file run by a relative path with no dot', 'adapter-dist/x', ['adapter-dist/x']],
      ['a command word that is a variable', '"${tool}" run', ['"${tool}"']],
      ['a command word that is a substitution', '$(printf node) x', ['$(printf node)']],
      ['a program in a substitution', 'x="$(python3 -c 1)"', ['python3']],
      ['a program in a backtick substitution', 'x=`curl -s example.invalid`', ['curl']],
      ['a program in a process substitution', 'diff <(gh api x) f', ['gh']],
      ['a program after a pipe', 'echo hi | node', ['node']],
      ['a program after && and ;', 'true && go version; ls', ['go']],
      ['a program on the second line', "printf '%s\\n' hi\nnode", ['node']],
      ['a program in a subshell and a group', '(docker ps); { npm ci; }', ['docker', 'npm']],
      [
        'a program in the branches of an if',
        'if [ -f x ]; then yarn install; else pnpm i; fi',
        ['yarn', 'pnpm'],
      ],
      ['a program in the body of a loop', 'for f in a b; do tsc "${f}"; done', ['tsc']],
      ['a program in the list of a loop', 'for f in $(npm ls); do :; done', ['npm']],
      ['a program in a test', '[[ "$(java -version)" == x ]]', ['java']],
      ['a program after assignments', 'NODE_ENV=x node a.js', ['node']],
      ['a program after a redirect', '> out wget x', ['wget']],
      ['a program with a redirect fused to it', 'node>out', ['node']],
      ['a program in quotes', '"node" -e 1', ['"node"']],
      [
        'a program spelled with quotes and an escape',
        'n"o"de -e 1; \\node -e 1',
        ['n"o"de', '\\node'],
      ],
      ['a program that xargs starts', 'xargs -0 node x', ['node']],
      ['a program that env starts', 'env A=1 node', ['node']],
      ['a program after the value of an option', 'sudo -u me node', ['node']],
      ['a program after a duration', 'timeout 5 node x', ['node']],
      ['a program that nohup starts', 'nohup mvn package', ['mvn']],
      ['a program that exec starts', 'exec java -jar x', ['java']],
      ['a program looked up with command', 'command -v uv', ['uv']],
      ['a program that find runs', 'find . -exec node {} \\;', ['node']],
      ['a program that find runs in a directory', 'find . -name x -execdir tsc {} +', ['tsc']],
      ['a program after the option of time', 'time -p node build.js', ['node']],
      ['a program after a closed descriptor', '2>&- node build.js', ['node']],
      [
        'a program that sudo starts, named by a variable',
        'sudo -u me "${tool}" run',
        ['"${tool}"'],
      ],
      [
        'a file that timeout starts by its path',
        'timeout 5 ./release-assets/x',
        ['./release-assets/x'],
      ],
      ['a program in the command string of env', "env -S 'node build.js'", ['node']],
      ['a program in the command string of parallel', "parallel 'node {}'", ['node']],
      ['a program in the command string of flock', "flock lock -c 'node build.js'", ['node']],
      ['a program in the command string of su', "su -c 'node build.js' me", ['node']],
      ['a program that strace starts', 'strace -f -o out node build.js', ['node']],
      ['a program that taskset starts', 'taskset -c 0 node build.js', ['node']],
      ['a program that chroot starts', 'chroot /r node build.js', ['node']],
      [
        'a program that a wrapper starts by a grammar that the reader does not follow',
        'watch -n 5 node build.js',
        ['the script is not read to its end'],
      ],
      ['a program that a brace expansion spells', '{node,-e,1}', ['{node,-e,1}']],
      ['a program that an ANSI-C string spells', "$'\\x6eode' -e 1", ["$'\\x6eode'"]],
      ['a program in a substitution that bash reads after $((', 'echo $((node -e 1) )', ['node']],
      [
        'a here-document, which is not read',
        'cat <<EOF\nnode\nEOF',
        ['the script is not read to its end', 'node'],
      ],
      ['an open quote', 'echo "open', ['the script is not read to its end']],
      ['an open substitution', 'echo $(node', ['the script is not read to its end', 'node']],
      [
        'a case, which is not read',
        'case x in y) z;; esac',
        ['the script is not read to its end', 'the script is not read to its end'],
      ],
    ];
    // Each table is compared at once, so that a failure shows every row that differs and not only the first.
    const subject = (problem: string): string => problem.slice(0, problem.indexOf(': '));
    expect(flagged.map(([what, script]) => [what, buildToolProblems(script).map(subject)])).toEqual(
      flagged.map(([what, , words]) => [what, words]),
    );
    // Each kind of problem says what it is.
    expect(buildToolProblems('/usr/bin/python3 -c 1')).toEqual([
      '/usr/bin/python3: starts python3, a program of the builds or a tool that reaches a network',
    ]);
    expect(buildToolProblems('bash x')).toEqual(['bash: runs text or a file as a script']);
    expect(buildToolProblems('"${tool}" x')).toEqual([
      '"${tool}": a command word that is known only when the script runs',
    ]);
    expect(buildToolProblems('./x')).toEqual(['./x: starts a file by its path']);
    // The words that name a tool and start nothing: a message, a comment, an argument, a value, a list, a test and a name.
    const clean: [string, string][] = [
      ['a message that names tools', 'echo "no node here, go to gh and curl the docker"'],
      ['a message in single quotes', "echo 'run uv or npm'"],
      ['comments', '# node -e 1\necho hi # go\nls'],
      ['an argument that names a tool', 'find . -name node_modules -prune -o -print'],
      ['a search for a tool name', 'grep -q node file'],
      ['a variable that holds a tool name', 'x=node; echo "${x}"'],
      ['a loop over tool names', 'for tool in node go gh; do echo "${tool}"; done'],
      ['a test against tool names', '[[ "${a}" == node && "${b}" == gh ]]'],
      ['a copy into the staging directory', 'cp -- "${f}" "release-assets/${name}"'],
      ['a here-string of a tool name', 'read -r line <<< "node"'],
      ['an array of tool names', 'hits=(); hits+=("go" "node")'],
      ['a function named like a tool', 'go() { echo hi; }'],
      ['xargs with a tool of the system', 'find . -type f -print0 | xargs -0 sha256sum --'],
      ['find -exec with a tool of the system and a dot', 'find . -exec cp {} . \\;'],
      ['a redirect of a descriptor', 'exec 3>&1'],
      ['process substitutions', 'if ! diff <(sort a) <(sort b); then exit 1; fi'],
      ['an arithmetic expansion', 'i=$((1 + 2)); echo "${i}"'],
    ];
    expect(clean.map(([what, script]) => [what, buildToolProblems(script)])).toEqual(
      clean.map(([what]) => [what, []]),
    );
  });

  test("build-adapter runs on a runner of its own, with no container and read access only, builds the adapter with the uv the workflow pins against the hashed build requirements of the tag's commit, or of the commit the workflow runs from when the tag's commit holds none, and hands on the wheel and the sdist and their digests", () => {
    const job = release.jobs['build-adapter'];
    // A plain runner that shares nothing with the jsii build: no container, no service, no environment, no write permission.
    expect(job.container).toBeUndefined();
    expect(job.services).toBeUndefined();
    expect(job.environment).toBeUndefined();
    expect(job.permissions).toEqual({ contents: 'read' });
    expect(job.env).toEqual({ TAG: '${{ needs.verify-tag.outputs.tag }}' });
    expect(job.outputs).toEqual({ digests: '${{ steps.digests.outputs.digests }}' });
    // The steps, in the order they run, and no other: the version is checked and the build requirements are in place before uv is
    // installed, and the files go up after their digests are taken.
    expect((job.steps ?? []).map((step) => step.name)).toEqual([
      TAG_CHECKOUT_STEP,
      WORKFLOW_CHECKOUT_STEP,
      ADAPTER_VERSION_STEP,
      CONSTRAINTS_STEP,
      UV_STEP,
      ADAPTER_STEP,
      ADAPTER_DIGESTS_STEP,
      ADAPTER_UPLOAD_STEP,
    ]);
    // No step of the job can be skipped, and none can fail without failing the job.
    for (const each of job.steps ?? []) {
      expect([each.name, each.if, each['continue-on-error']]).toEqual([
        each.name,
        undefined,
        undefined,
      ]);
    }
    // Two checkouts. The first is the commit the tag names, which holds the adapter that is built, and the constraints file of that
    // commit when it has one. The second is the commit the workflow runs from (the tag's own for a pushed tag, the head of the
    // default branch for a dispatch), only for the constraints file, in a directory of its own: a tag whose commit predates the
    // file, as v1.0.0 does, is built with it all the same.
    expect(stepNamed(job, TAG_CHECKOUT_STEP).with).toEqual({
      ref: '${{ needs.verify-tag.outputs.sha }}',
      'persist-credentials': false,
    });
    expect(stepNamed(job, WORKFLOW_CHECKOUT_STEP).with).toEqual({
      ref: '${{ github.sha }}',
      path: 'workflow-commit',
      'sparse-checkout': ADAPTER_CONSTRAINTS,
      'sparse-checkout-cone-mode': false,
      'persist-credentials': false,
    });
    // The build reads the file at the path where ci.yml and .gitlab-ci.yml read it. The step that puts it there leaves the file of
    // the tag's own commit where it is, and copies the one of the workflow's commit, from the checkout of that commit and from no
    // other place, only when the tag's commit holds none.
    const placing = stepRun(job, CONSTRAINTS_STEP);
    expect(placing).toContain(
      `cp -- workflow-commit/${ADAPTER_CONSTRAINTS} ${ADAPTER_CONSTRAINTS}`,
    );
    expect(placing.match(/\bcp\b/g)).toHaveLength(1);
    expect(placing.startsWith(`if [ -f ${ADAPTER_CONSTRAINTS} ]; then`)).toBe(true);
    expect(
      placing.indexOf(`elif [ -f workflow-commit/${ADAPTER_CONSTRAINTS} ]; then`),
    ).toBeGreaterThan(0);
    expect(placing.indexOf('cp --')).toBeGreaterThan(placing.indexOf('elif'));
    // uv comes from its installer at the pinned version, which is checked against the pinned checksum before it runs, as in ci.yml.
    const install = stepRun(job, UV_STEP);
    const at = (text: string): number => install.indexOf(text);
    expect(install).toContain('https://astral.sh/uv/${UV_VERSION}/install.sh');
    expect(
      at('echo "${UV_INSTALLER_SHA256}  ${HOME}/uv-install.sh" | sha256sum -c -'),
    ).toBeGreaterThan(at('curl '));
    expect(at('sh "${HOME}/uv-install.sh"')).toBeGreaterThan(at('sha256sum -c -'));
    // The two uv pins are the ones ci.yml holds (and the coupling rule holds both to .gitlab-ci.yml). The build backend has no pin
    // in the workflow: it, and every package it pulls in, is a line of the committed constraints file.
    for (const key of ['UV_VERSION', 'UV_INSTALLER_SHA256']) {
      expect([key, release.env?.[key]]).toEqual([key, ci.env?.[key]]);
    }
    expect(release.env?.HATCHLING_VERSION).toBeUndefined();
    expect(textOf('release.yml')).not.toContain('HATCHLING');
    // The build: --require-hashes makes uv refuse a package that the constraints file does not list with a hash, the output goes
    // to adapter-dist (outside the staging directory, because uv writes a .gitignore into its output directory), and no
    // interpreter is downloaded.
    const step = stepNamed(job, ADAPTER_STEP);
    expect(step.env).toEqual({ UV_PYTHON_DOWNLOADS: 'never' });
    const build = step.run ?? '';
    expect(build).toContain(ADAPTER_BUILD_COMMAND);
    expect(build).not.toContain('release-assets');
    expect(existsSync(join(root, ADAPTER_PYPROJECT))).toBe(true);
    // What goes up is the wheel and the sdist, named by two patterns and not as the output directory, which holds a .gitignore that
    // uv wrote; the digests of the same two patterns are the output of the job.
    const upload = stepNamed(job, ADAPTER_UPLOAD_STEP);
    expect(upload.uses).toMatch(/^actions\/upload-artifact@/);
    expect(upload.with).toEqual({
      name: 'adapter-dist',
      path: 'adapter-dist/*.whl\nadapter-dist/*.tar.gz\n',
      'compression-level': 0,
      'retention-days': 30,
      overwrite: true,
      'if-no-files-found': 'error',
    });
    expect(stepNamed(job, ADAPTER_DIGESTS_STEP).id).toBe('digests');
    expect(stepNamed(job, ADAPTER_DIGESTS_STEP)['working-directory']).toBe('adapter-dist');
    expect(stepRun(job, ADAPTER_DIGESTS_STEP)).toContain('sha256sum -- *.whl *.tar.gz');
  });

  test('the adapter build that a release runs is the one every change runs, at the start of the run: one text in release.yml, in the adapter-build job of ci.yml and in the one of .gitlab-ci.yml, run in the repository root by a job that waits for nothing, and no other uv build exists; the upload step of the adapter-build job of ci.yml and the artifacts block of the one of .gitlab-ci.yml keep what it wrote for the job that installs the wheel', () => {
    // release.yml: one line of the build step is the command (the step also prints the uv version and lists the output).
    expect(uvBuildLines(stepRun(release.jobs['build-adapter'], ADAPTER_STEP))).toEqual([
      ADAPTER_BUILD_COMMAND,
    ]);
    // ci.yml: exactly one step of the job runs the command as its whole script, and neither the step, the job nor the workflow's
    // defaults can hide its failure or move it out of the repository root, where the paths of the command resolve.
    const buildJob = ci.jobs['adapter-build'];
    expect(portProblems('adapter-build', buildJob, ADAPTER_BUILD_COMMAND, ci.defaults)).toEqual([]);
    // The job waits for nothing, so a constraints file that has gone stale fails at the start of the run and not after pacmak. It
    // checks out, installs uv, builds and uploads, in that order, and takes the interpreter of the runner as the build step of
    // release.yml does: no interpreter is downloaded.
    expect(needsOf(buildJob)).toEqual([]);
    expect((buildJob.steps ?? []).map((step) => step.name)).toEqual([
      'Check out',
      UV_STEP,
      CI_ADAPTER_BUILD_STEP,
      CI_ADAPTER_UPLOAD_STEP,
    ]);
    expect(stepNamed(buildJob, CI_ADAPTER_BUILD_STEP).env).toEqual({
      UV_PYTHON_DOWNLOADS: 'never',
    });
    expect(stepRun(buildJob, CI_ADAPTER_BUILD_STEP).trimEnd()).toBe(ADAPTER_BUILD_COMMAND);
    // What the build wrote is kept for the adapter-python job, which installs the wheel from it: the directory itself (the
    // .gitignore that uv writes into it is a hidden file, which the upload leaves out), for the 7 days of every artifact that
    // another job downloads. An empty directory fails the upload.
    const keep = stepNamed(buildJob, CI_ADAPTER_UPLOAD_STEP);
    expect(keep.uses).toMatch(/^actions\/upload-artifact@/);
    expect(keep.with).toEqual({
      name: 'adapter-dist',
      path: 'adapter-dist',
      'retention-days': 7,
      overwrite: true,
      'if-no-files-found': 'error',
    });
    // .gitlab-ci.yml: the last line of the job's script is the command, after uv is installed and its version printed, and the job
    // waits for nothing, takes the default image alone and downloads no interpreter.
    const gitlabJob = gitlab['adapter-build'] as {
      script: string[];
      needs: unknown;
      inherit: unknown;
      variables: unknown;
      artifacts: unknown;
    };
    const script = gitlabJob.script;
    expect(script.filter((line) => line === ADAPTER_BUILD_COMMAND)).toHaveLength(1);
    expect(script.at(-1)).toBe(ADAPTER_BUILD_COMMAND);
    expect(script.indexOf('uv --version')).toBeGreaterThanOrEqual(0);
    expect(script.indexOf(ADAPTER_BUILD_COMMAND)).toBeGreaterThan(script.indexOf('uv --version'));
    expect(gitlabJob.needs).toEqual([]);
    expect(gitlabJob.inherit).toEqual({ default: ['image', 'interruptible'] });
    expect(gitlabJob.variables).toEqual({ UV_PYTHON_DOWNLOADS: 'never' });
    expect(gitlabJob.artifacts).toEqual({ expire_in: '1 week', paths: ['adapter-dist/'] });
    // The job that runs the adapter suite builds nothing: it waits for pacmak, and the build is not repeated behind it.
    expect(
      (ci.jobs['adapter-python'].steps ?? []).flatMap((step) => uvBuildLines(step.run ?? '')),
    ).toEqual([]);
    expect((gitlab['adapter-python'] as { script: string[] }).script.flatMap(uvBuildLines)).toEqual(
      [],
    );
    // The three are every uv build there is: a fourth, or a copy that drifted, is not the
    // command. The reader is given every workflow file and .gitlab-ci.yml, so a build in a file
    // that holds none today is counted.
    const builds = uvBuilds([...files, ['.gitlab-ci.yml', read('.gitlab-ci.yml')]]);
    expect(builds).toEqual([ADAPTER_BUILD_COMMAND, ADAPTER_BUILD_COMMAND, ADAPTER_BUILD_COMMAND]);
  });

  test('the uv build fence reads every workflow it is given and .gitlab-ci.yml, not only the two workflows that build today (planted control)', () => {
    const build = (directory: string): string => `uv build --out-dir ${directory} .`;
    const texts: [string, string][] = [
      ['release.yml', plantedSteps(`run: ${build('a')}`)],
      ['ci.yml', plantedSteps(`run: ${build('b')}`)],
      ['.gitlab-ci.yml', `job:\n  script:\n    - ${build('c')}\n`],
      ['planted.yml', plantedSteps(`run: ${build('d')}`)],
    ];
    expect(uvBuilds(texts).sort()).toEqual([build('a'), build('b'), build('c'), build('d')]);
    // A workflow that only mentions a build holds none.
    expect(uvBuilds([['planted.yml', plantedSteps('run: echo "uv build ."')]])).toEqual([]);
  });

  test('the uv build finder reads a command and not a comment, a quoted mention or another uv command, and the script finder reads every script of a GitLab file (planted control)', () => {
    expect(
      uvBuildLines(
        [
          'uv --version',
          'uv build --out-dir d .',
          '# uv build --require-hashes',
          'echo "uv build x"',
          'cd a && uv build --out-dir e . && ls',
          'uv pip install x',
          'FOO=1 uv build .',
          'uv -q --no-progress build --out-dir g .',
          'uv --directory sub --color never build .',
          'uv -q pip install x',
          // A keyword before the command does not hide it, and an echoed keyword is no command.
          'then uv build .',
          'if ! uv build .',
          'time uv build .',
          '! uv build .',
          'echo then uv build',
          // A quoted value with a space is one word, so the assignment before the command is read.
          'FOO="a b" uv build .',
          "FOO='a b' uv build .",
        ].join('\n'),
      ),
    ).toEqual([
      'uv build --out-dir d .',
      'uv build --out-dir e .',
      'FOO=1 uv build .',
      'uv -q --no-progress build --out-dir g .',
      'uv --directory sub --color never build .',
      'then uv build .',
      'if ! uv build .',
      'time uv build .',
      '! uv build .',
      'FOO="a b" uv build .',
      "FOO='a b' uv build .",
    ]);
    // The scripts of a job, of a hidden job, of the default block and of an after_script are all read, nested lists included.
    expect(
      gitlabScriptLines({
        default: { before_script: ['a'] },
        '.hidden': { script: ['b', ['c']] },
        job: { script: ['d'], after_script: ['e'], variables: { X: 'not a script' } },
        other: { image: 'x', script: 'f' },
      }),
    ).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  test('the command words of a segment drop a shell keyword in front of the command, and keep a quoted run as one word (planted control)', () => {
    // [segment, words]. Keywords, assignments and wrappers before the command go in any order.
    const rows: [string, string[]][] = [
      ['then uv build .', ['uv', 'build', '.']],
      ['if ! uv build .', ['uv', 'build', '.']],
      ['time npm ci', ['npm', 'ci']],
      ['nohup time FOO=1 uv build .', ['uv', 'build', '.']],
      ['{ uv publish', ['uv', 'publish']],
      ['echo then uv build', ['echo', 'then', 'uv', 'build']],
      // A quoted run with a space is one word in either quote; the quotes at its edges go.
      ['FOO="a b" uv build .', ['uv', 'build', '.']],
      ["FOO='a b' npm ci", ['npm', 'ci']],
      ['A="x y" B=1 uv publish', ['uv', 'publish']],
      ['echo "uv build x"', ['echo', 'uv build x']],
      ["echo 'a  b' c", ['echo', 'a  b', 'c']],
    ];
    expect(rows.map(([segment]) => [segment, commandWords(segment)])).toEqual(rows);
  });

  test('the command words of a segment have the options before the verb of uv, yarn, npm, pnpm and pip dropped with the values they take, and leave an option that is not known where it stands (planted control)', () => {
    // [segment, words]. The verb is the second word, whatever stands before it.
    const rows: [string, string[]][] = [
      ['uv build .', ['uv', 'build', '.']],
      ['uv -q build .', ['uv', 'build', '.']],
      ['uv -qq --no-progress build .', ['uv', 'build', '.']],
      ['uv --directory sub --color never build .', ['uv', 'build', '.']],
      ['uv --color=never build .', ['uv', 'build', '.']],
      ['uv --cache-dir c -n pip install x', ['uv', 'pip', 'install', 'x']],
      ['uv --frobnicate build .', ['uv', '--frobnicate', 'build', '.']],
      ['uv --version', ['uv', '--version']],
      ['yarn workspace @cfq/core add x', ['yarn', 'add', 'x']],
      ['yarn --cwd sub workspace w install', ['yarn', 'install']],
      ['yarn workspace', ['yarn', 'workspace']],
      ['npm --prefix p install', ['npm', 'install']],
      ['pip --quiet install x', ['pip', 'install', 'x']],
      ['pnpm --filter x -r publish', ['pnpm', 'publish']],
      ['npm --version', ['npm', '--version']],
      // An option that the tool's table does not name stays where it stands, with what follows.
      ['npm --loglevel warn ci', ['npm', '--loglevel', 'warn', 'ci']],
      ['npm -p ci', ['npm', '-p', 'ci']],
      ['pip --some-option x install y', ['pip', '--some-option', 'x', 'install', 'y']],
      ['pipx --some-option x install y', ['pipx', '--some-option', 'x', 'install', 'y']],
      ['sudo env A=1 /usr/bin/uv -q build', ['uv', 'build']],
      ['node -q build', ['node', '-q', 'build']],
      // A version in the name of pip, with or without a directory before it, changes nothing about the options before the verb.
      ['pip3.12 --quiet install x', ['pip3.12', 'install', 'x']],
      ['.venv/bin/pip3.12 --quiet install x', ['pip3.12', 'install', 'x']],
    ];
    expect(rows.map(([segment]) => [segment, commandWords(segment)])).toEqual(rows);
  });

  test('the command words of a segment read a version of pip as pip: the options of its table before the verb are dropped with the values they take, and an option that is not known stays where it stands (planted control)', () => {
    // [segment, words]. The rows of pip and pip3 are the control: pip3.12 reads the same table.
    const rows: [string, string[]][] = [
      ['pip --disable-pip-version-check install x', ['pip', 'install', 'x']],
      ['pip --python venv install x', ['pip', 'install', 'x']],
      ['pip3 --python venv install x', ['pip3', 'install', 'x']],
      ['pip3.12 --disable-pip-version-check install x', ['pip3.12', 'install', 'x']],
      ['pip3.12 --python venv install x', ['pip3.12', 'install', 'x']],
      ['.venv/bin/pip3.12 --python venv install x', ['pip3.12', 'install', 'x']],
      // An option that the table does not name stays where it stands, and so does a version line.
      ['pip3.12 --some-option x install y', ['pip3.12', '--some-option', 'x', 'install', 'y']],
      ['pip3.12 --version', ['pip3.12', '--version']],
    ];
    expect(rows.map(([segment]) => [segment, commandWords(segment)])).toEqual(rows);
  });

  test('a separator inside a quote cuts no command and an unquoted parenthesis is a word of its own, so FOO="a;b" uv publish, (cd dist && npm publish), (cd dir && yarn install) and (cd dir && uv build) are read as the commands they are (planted control)', () => {
    const registryIn = (script: string): string[] =>
      registryProblems('planted.yml', plantedSteps(`run: ${script}`));
    const installIn = (script: string): string[] =>
      installProblems('planted.yml', plantedSteps(`run: ${script}`));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    // The segments of a script: a separator inside a quote or after a backslash cuts nothing, one
    // outside them cuts, a comment is dropped with the quote mark it holds, and a parenthesis cuts
    // nothing either. The text of a substitution in a quote follows as a segment of its own.
    const segments: [string, string[]][] = [
      ['FOO="a;b" uv publish', ['FOO="a;b" uv publish']],
      ["FOO='a|b' uv publish", ["FOO='a|b' uv publish"]],
      ['echo "a && b" && uv build .', ['echo "a && b"', 'uv build .']],
      ['echo a\\;b; uv build .', ['echo a\\;b', 'uv build .']],
      [
        'echo "x $(echo "a;b") y"; uv build .',
        ['echo "x $(echo "a;b") y"', 'uv build .', 'echo "a;b"'],
      ],
      ["echo ok # it's fine\nuv build .", ['echo ok', 'uv build .']],
      ['(cd dist && npm publish)', ['(cd dist', 'npm publish)']],
    ];
    expect(segments.map(([script]) => [script, commandSegments(script)])).toEqual(segments);
    // The words of a segment: a parenthesis outside quotes is a word of its own, and ends a group
    // of words, so a leading `(` and a closing `)` are no word of the command, and a substitution
    // stays in its word, so the assignment of one has no command.
    const words: [string, string[]][] = [
      ['(cd dist', ['cd', 'dist']],
      ['npm publish)', ['npm', 'publish']],
      ['yarn install --frozen-lockfile)', ['yarn', 'install', '--frozen-lockfile']],
      ['uv build)', ['uv', 'build']],
      ['v=$(uv publish)', []],
      // A parenthesis inside a quote is part of its word and is no word of its own.
      ['echo "a (b) c"', ['echo', 'a (b) c']],
    ];
    expect(words.map(([segment]) => [segment, commandWords(segment)])).toEqual(words);
    // The registry rule finds each upload that the quote or the parenthesis hid.
    for (const [script, named] of [
      ['FOO="a;b" uv publish', 'uv publish'],
      ["FOO='a|b' twine upload dist/*", 'twine upload'],
      ['(cd dist && npm publish)', 'npm publish'],
      ['(cd dist && yarn publish)', 'yarn publish'],
      ['(cd dist && uv publish)', 'uv publish'],
      ['v=$(uv publish)', 'uv publish'],
    ]) {
      expect([script, registryIn(script)]).toEqual([
        script,
        [expect.stringContaining(refusal(named))],
      ]);
    }
    // A command that a quote only mentions is none, whatever it holds: a quoted separator must not
    // cut a command out of the quote (the first three), and a subshell that only builds uploads
    // nothing (the last).
    for (const fine of [
      'echo "a; uv publish"',
      "echo 'a && npm publish'",
      'echo "a | twine upload"',
      '(cd dist && npm run build)',
    ]) {
      expect([fine, registryIn(fine)]).toEqual([fine, []]);
    }
    // The install rule finds the unfrozen install and the unhashed build behind them.
    for (const [script, problem] of [
      ['FOO="a;b" yarn install', 'yarn install without --frozen-lockfile'],
      ['(cd tools/jsii-dry && yarn install)', 'yarn install without --frozen-lockfile'],
      ['(cd dir && yarn)', 'yarn with no command installs, and without --frozen-lockfile'],
      [
        '(cd adapters/python/cfq-sqlalchemy && uv build)',
        'uv build without --require-hashes and --build-constraints',
      ],
    ]) {
      expect([script, installIn(script)]).toEqual([script, [expect.stringContaining(problem)]]);
    }
    for (const fine of [
      'echo "a; yarn install"',
      '(cd tools/jsii-dry && yarn install --frozen-lockfile)',
      '(cd dir && uv build --require-hashes --build-constraints c.txt --out-dir dist .)',
    ]) {
      expect([fine, installIn(fine)]).toEqual([fine, []]);
    }
    // The uv build fence counts a build in a subshell, in a workflow and in .gitlab-ci.yml.
    const subshell = '(cd adapters/python/cfq-sqlalchemy && uv build)';
    expect(uvBuildLines(subshell)).toEqual(['uv build)']);
    expect(uvBuildLines('FOO="a;b" uv build .')).toEqual(['FOO="a;b" uv build .']);
    expect(
      uvBuilds([
        ['planted.yml', plantedSteps(`run: ${subshell}`)],
        ['.gitlab-ci.yml', `job:\n  script:\n    - ${subshell}\n`],
      ]),
    ).toEqual(['uv build)', 'uv build)']);
  });

  test('a quote that closes on a later line holds the lines between, a here-document body reads no quotes, a substitution ends at its own closing parenthesis, and a quote that is never closed is reported and hides no command (planted control)', () => {
    const block = (...lines: string[]): string =>
      plantedJob('steps:', '  - run: |', ...lines.map((line) => `      ${line}`));
    const registryIn = (...lines: string[]): string[] =>
      registryProblems('planted.yml', block(...lines));
    const installIn = (...lines: string[]): string[] =>
      installProblems('planted.yml', block(...lines));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    // The command behind each of these is read: a stray apostrophe in the body of a here-document
    // (a shell reads no quote there), a `#` that starts no word, a `$#`, a backslash inside single
    // quotes, an apostrophe in a comment, and the body of a here-document that a shell runs.
    for (const lines of [
      ['cat <<EOF', "it's done", 'EOF', 'uv publish'],
      ['bash <<EOF', 'uv publish', 'EOF'],
      ['[ $# -eq 0 ] || uv publish'],
      ['echo a#b; uv publish'],
      ["echo 'C:\\'; uv publish"],
      ["# it's a comment", 'uv publish'],
    ]) {
      expect([lines, registryIn(...lines)]).toEqual([
        lines,
        [expect.stringContaining(refusal('uv publish'))],
      ]);
    }
    // A substitution ends at its own closing parenthesis: the `)` of a comment or of the pattern of
    // a case arm in it does not close it, and the apostrophe of a comment or of a here-document
    // body does not open a quote. The command in it and the one behind it are read, and so is the
    // one in a subshell that starts with a comment.
    for (const lines of [
      ['OUT="$(case "$MODE" in', '  release)', '    uv publish', '    ;;', 'esac)"'],
      ['OUT="$(', '  # step 1) install', '  uv publish', ')"'],
      ['OUT="$(', "  # don't print the log", '  uv publish', ')"', "echo 'done'"],
      ['V=$(', "  # 1) it's the tag", '  git describe --tags', ')', 'uv publish', "# that's all"],
      ["NOTES=$(cat <<'EOF'", "1) it's faster", 'EOF', ')', 'uv publish', "# that's all"],
      ["(# it's quick", '  uv publish', ')', "# that's all"],
    ]) {
      expect([lines, registryIn(...lines)]).toEqual([
        lines,
        [expect.stringContaining(refusal('uv publish'))],
      ]);
    }
    expect(installIn('OUT="$(', '  # step 1) install', '  yarn install', ')"')).toEqual([
      expect.stringContaining('yarn install without --frozen-lockfile'),
    ]);
    // A quote in the body of a here-document that a substitution holds is no quote of the script.
    expect(registryIn("BODY=$(cat <<'EOF'", 'a 5" screen', 'EOF', ')', 'echo "done"')).toEqual([]);
    // A quote that closes on a later line holds the lines between, and the command behind its
    // closing quote is read. A command that only stands in the text of a quote is none.
    expect(registryIn('echo "a', 'end" && npm publish && echo "done"')).toEqual([
      expect.stringContaining(refusal('npm publish')),
    ]);
    expect(registryIn("node -e '", 'console.log(1); uv publish', "'")).toEqual([]);
    expect(installIn('echo "a', 'yarn install"')).toEqual([]);
    // A quote that is never closed is reported, and the commands behind it are still read.
    expect(registryIn('echo "open; uv publish')).toEqual([
      expect.stringContaining('a double quote is never closed'),
      expect.stringContaining(refusal('uv publish')),
    ]);
    expect(installIn("echo 'open; yarn install")).toEqual([
      expect.stringContaining('a single quote is never closed'),
      expect.stringContaining('yarn install without --frozen-lockfile'),
    ]);
    expect(registryIn('echo ok', 'echo "never closed', 'uv publish')).toEqual([
      expect.stringContaining('a double quote is never closed'),
      expect.stringContaining(refusal('uv publish')),
    ]);
  });

  test('the commands of a substitution, in quotes, in backticks or in <(...), are read as commands of their own, and a substitution inside a word leaves the word whole (planted control)', () => {
    const registryIn = (script: string): string[] =>
      registryProblems('planted.yml', plantedSteps(`run: ${script}`));
    const installIn = (script: string): string[] =>
      installProblems('planted.yml', plantedSteps(`run: ${script}`));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    // The segments of a script: a substitution stays in its word, and its text follows as a segment
    // of its own, whether it stands in quotes, in backticks, in <(...) or in another substitution.
    // Single quotes and a backslash hold no substitution.
    const segments: [string, string[]][] = [
      ['v=$(uv publish)', ['v=$(uv publish)', 'uv publish']],
      ['v="$(uv publish)"', ['v="$(uv publish)"', 'uv publish']],
      ['v=`uv publish`', ['v=`uv publish`', 'uv publish']],
      ['echo "$(npm publish)"', ['echo "$(npm publish)"', 'npm publish']],
      ['diff <(uv publish) x', ['diff <(uv publish) x', 'uv publish']],
      [
        'x=$(echo "$(uv publish)")',
        ['x=$(echo "$(uv publish)")', 'echo "$(uv publish)"', 'uv publish'],
      ],
      ["echo '$(npm publish)'", ["echo '$(npm publish)'"]],
      ['echo "\\$(npm publish)"', ['echo "\\$(npm publish)"']],
    ];
    expect(segments.map(([script]) => [script, commandSegments(script)])).toEqual(segments);
    // The words of a segment: the substitution is one word, so the command beside it is read.
    const words: [string, string[]][] = [
      ['X=$(pwd) uv publish', ['uv', 'publish']],
      ['npm --prefix $(pwd) ci', ['npm', 'ci']],
      ['yarn --cwd $(pwd)/sub install', ['yarn', 'install']],
      ['echo "$(npm publish)"', ['echo', '$(npm publish)']],
      ['diff <(uv publish) x', ['diff', '<(uv publish)', 'x']],
    ];
    expect(words.map(([segment]) => [segment, commandWords(segment)])).toEqual(words);
    // The registry rule finds each upload that a substitution holds, and the one beside it.
    for (const [script, named] of [
      ['v=$(uv publish)', 'uv publish'],
      ['v="$(uv publish)"', 'uv publish'],
      ['v=`uv publish`', 'uv publish'],
      ['echo "$(npm publish)"', 'npm publish'],
      ['diff <(uv publish) x', 'uv publish'],
      ['x=$(echo "$(uv publish)")', 'uv publish'],
      ['X=$(pwd) uv publish', 'uv publish'],
      ['uvx --from $(pwd)/t.whl twine upload dist/*', 'twine upload'],
    ]) {
      expect([script, registryIn(script)]).toEqual([
        script,
        [expect.stringContaining(refusal(named))],
      ]);
    }
    for (const fine of ["echo '$(npm publish)'", 'echo "\\$(npm publish)"', 'echo "$(date)"']) {
      expect([fine, registryIn(fine)]).toEqual([fine, []]);
    }
    // The install rule reads the command beside a substitution and the one inside it.
    for (const [script, problem] of [
      ['npm --prefix $(pwd) ci', 'npm ci; install with yarn install --frozen-lockfile'],
      ['yarn --cwd $(pwd)/sub install', 'yarn install without --frozen-lockfile'],
      [
        'UV_CACHE_DIR=$(pwd)/.uv uv build .',
        'uv build without --require-hashes and --build-constraints',
      ],
      ['v="$(yarn install)"', 'yarn install without --frozen-lockfile'],
    ]) {
      expect([script, installIn(script)]).toEqual([script, [expect.stringContaining(problem)]]);
    }
    expect(installIn('echo "$(date)"')).toEqual([]);
    // The uv build fence counts a build beside a substitution and one inside it.
    expect(uvBuildLines('UV_CACHE_DIR=$(pwd)/.uv uv build .')).toEqual([
      'UV_CACHE_DIR=$(pwd)/.uv uv build .',
    ]);
    expect(uvBuildLines('x=$(uv build .)')).toEqual(['uv build .']);
  });

  test('a command is read behind a # right after a parenthesis, behind a quote or a parenthesis inside ${...}, and behind a backslash that a comment, another backslash or the body of a here-document holds (planted control)', () => {
    const block = (...lines: string[]): string =>
      plantedJob('steps:', '  - run: |', ...lines.map((line) => `      ${line}`));
    const registryIn = (...lines: string[]): string[] =>
      registryProblems('planted.yml', block(...lines));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    // Each of these runs `uv publish`, and the reader finds it once and reports no quote that is
    // never closed. A `#` right after a `)` starts a comment. Inside `"${...}"` a `"` opens a
    // string of its own, which may hold a `'`, and a `(`, a `&` and a `#` in `${...}` are text. A
    // comment that ends in a backslash does not join the next line, and two backslashes are one
    // escaped backslash. The body of a here-document with a quoted delimiter joins no lines, so a
    // backslash that ends a line of it does not hide the delimiter line.
    for (const lines of [
      ["(cd dist)# it's built", 'uv publish', "# that's all"],
      ["(cd dist)# it's built", 'uv publish', "(cd docs)# it's built too"],
      [
        'case "$X" in',
        "  release)# it's the release",
        '    uv publish ;;',
        "  *)# it's the rest",
        'esac',
      ],
      ['NAME="${NAME#"\'"}"', 'uv publish', 'NAME="${NAME%"\'"}"'],
      ['MSG="${MSG:-"it\'s done"}"', 'uv publish', "echo 'x'"],
      ['SAFE="$(echo ${NAME//(/_})"', 'uv publish', 'echo "done)"'],
      ['T=${T//&#39;/x}; uv publish'],
      ['echo "${SEP:-" #"}"; uv publish'],
      ['echo hi # done \\', 'uv publish'],
      ['echo C:\\\\', 'uv publish'],
      [
        "NOTES=\"$(cat <<'EOF'",
        'a 5" screen at C:\\',
        'EOF',
        ')"',
        'uv publish',
        "cat <<'EOF'",
        'a 6" screen',
        'EOF',
      ],
    ]) {
      expect([lines, registryIn(...lines)]).toEqual([
        lines,
        [expect.stringContaining(refusal('uv publish'))],
      ]);
    }
    // The commands inside `${...}` are read as before, a continued line is one line, and a subshell
    // that starts with a comment shows the command behind it. A single quote inside a
    // double-quoted `${...}` holds nothing here, which is the POSIX reading: bash outside POSIX
    // mode, which `shell: bash` runs, reads it as a quote that has to close and rejects the script
    // when none does. The POSIX reading is deliberate: the text behind the quote stays commands for
    // the reader, where a quote that has to close could take it into a quoted run, so the reader
    // errs toward seeing more.
    for (const lines of [
      ['v="${x:-$(uv publish)}"'],
      ['echo "${x:-`uv publish`}"'],
      ['echo ${x:-a b}; uv publish'],
      ['echo "${x:-\'}"; uv publish'],
      ['uv \\', '  publish'],
      ['echo a \\', '  b; uv publish'],
      ["(# it's quick", '  uv publish', ')'],
    ]) {
      expect([lines, registryIn(...lines)]).toEqual([
        lines,
        [expect.stringContaining(refusal('uv publish'))],
      ]);
    }
    // A CR is a character like any other to a shell: a backslash before it quotes it, and the line
    // break behind it ends the command, so the next line is not joined to this one.
    expect(commandSegments('echo a \\\r\nuv publish')).toEqual(['echo a \\', 'uv publish']);
  });

  test('a word case opens a case only where a command starts, a << inside arithmetic starts no here-document, and a quote, a substitution or a here-document that is never closed is reported with the line it opens on (planted control)', () => {
    const block = (...lines: string[]): string =>
      plantedJob('steps:', '  - run: |', ...lines.map((line) => `      ${line}`));
    const registryIn = (...lines: string[]): string[] =>
      registryProblems('planted.yml', block(...lines));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    // A word `case` that is an argument, or the start of a file name, is no keyword: the `)` behind
    // it closes the substitution. A word `esac` that is an argument closes no case. A `case` that
    // starts a line, or follows `!`, `if`, `while` or `until`, is the keyword, so the `)` of its
    // first arm closes nothing. A `<<` inside `$((...))` and `((...))` is a shift, so the lines
    // behind it are no body of a here-document.
    for (const lines of [
      ['X=$(echo case) uv publish'],
      ['v="$(uv publish case)"'],
      ['X=$(cat case.txt) uv publish'],
      ['echo "$(grep -c case notes.txt; uv publish)"'],
      ['OUT="$(case $x in a) echo esac ;; b) uv publish ;; esac)"'],
      ['OUT="$(', '  case "$MODE" in', '    release)', '      uv publish ;;', '  esac', ')"'],
      ['OUT="$(! case $x in a) uv publish ;; esac)"'],
      ['OUT="$(if case $x in a) true ;; esac; then uv publish; fi)"'],
      ['OUT="$(while case $x in a) true ;; esac; do uv publish; done)"'],
      ['OUT="$(until case $x in a) false ;; esac; do uv publish; done)"'],
      ['OUT="$(', '  echo $(( 1 << 2 ))', '  uv publish', ')"'],
      ['OUT="$(', '  echo $((1<<2))', '  uv publish', ')"'],
      ['(( x = 1 << 2 ))', 'uv publish'],
      ['(( x <<= 1 ))', 'uv publish'],
    ]) {
      expect([lines, registryIn(...lines)]).toEqual([
        lines,
        [expect.stringContaining(refusal('uv publish'))],
      ]);
    }
    // The keyword is still read where a command starts: at the start of the text, behind `;`, `&`,
    // `|`, a `(` and a nested `$(`, behind `then`, `do`, `else` and `{`, and in the arm of another
    // case. The substitution ends at the `)` behind its `esac`, so its text is the whole case.
    const cased: [string, string[]][] = [
      [
        'X=$(case $x in a) echo a ;; esac)',
        ['X=$(case $x in a) echo a ;; esac)', 'case $x in a) echo a', 'esac'],
      ],
      [
        'X=$(echo a; case $x in a) echo a ;; esac)',
        ['X=$(echo a; case $x in a) echo a ;; esac)', 'echo a', 'case $x in a) echo a', 'esac'],
      ],
      [
        'X=$(true && case $x in a) echo a ;; esac)',
        ['X=$(true && case $x in a) echo a ;; esac)', 'true', 'case $x in a) echo a', 'esac'],
      ],
      [
        'X=$(true | case $x in a) echo a ;; esac)',
        ['X=$(true | case $x in a) echo a ;; esac)', 'true', 'case $x in a) echo a', 'esac'],
      ],
      [
        'X=$(if true; then case $x in a) echo a ;; esac; fi)',
        [
          'X=$(if true; then case $x in a) echo a ;; esac; fi)',
          'if true',
          'then case $x in a) echo a',
          'esac',
          'fi',
        ],
      ],
      [
        'X=$(for f in a b; do case $f in a) echo a ;; esac; done)',
        [
          'X=$(for f in a b; do case $f in a) echo a ;; esac; done)',
          'for f in a b',
          'do case $f in a) echo a',
          'esac',
          'done',
        ],
      ],
      [
        'X=$(if false; then true; else case $x in a) echo a ;; esac; fi)',
        [
          'X=$(if false; then true; else case $x in a) echo a ;; esac; fi)',
          'if false',
          'then true',
          'else case $x in a) echo a',
          'esac',
          'fi',
        ],
      ],
      [
        'X=$({ case $x in a) echo a ;; esac; })',
        ['X=$({ case $x in a) echo a ;; esac; })', '{ case $x in a) echo a', 'esac', '}'],
      ],
      [
        'X=$( (case $x in a) echo a ;; esac) )',
        ['X=$( (case $x in a) echo a ;; esac) )', '(case $x in a) echo a', 'esac)'],
      ],
      [
        'X=$(echo $(case $x in a) echo a ;; esac))',
        [
          'X=$(echo $(case $x in a) echo a ;; esac))',
          'echo $(case $x in a) echo a ;; esac)',
          'case $x in a) echo a',
          'esac',
        ],
      ],
      [
        'X=$(case $x in a) case $y in b) echo a ;; esac ;; esac)',
        [
          'X=$(case $x in a) case $y in b) echo a ;; esac ;; esac)',
          'case $x in a) case $y in b) echo a',
          'esac',
          'esac',
        ],
      ],
    ];
    expect(cased.map(([script]) => [script, commandSegments(script)])).toEqual(cased);
    // A `$(`, `<(` or `>(` that no `)` closes is reported with the line it opens on, as a quote
    // that is never closed is, and the command behind it is still read. The one exception is the
    // last of these rows: a `$(` inside double quotes whose here-document holds the `)` and the
    // closing `"`. The rest of the script is then part of the quoted run, a reader cannot tell it
    // from a string, and only the `$(` is reported. A shell takes that script for a syntax error.
    expect(registryIn('echo $(uv publish')).toEqual([
      expect.stringContaining('a `$(` is never closed (it opens on line 1 of the script)'),
      expect.stringContaining(refusal('uv publish')),
    ]);
    expect(registryIn('echo ok', 'diff <(uv publish')).toEqual([
      expect.stringContaining('a `<(` is never closed (it opens on line 2 of the script)'),
      expect.stringContaining(refusal('uv publish')),
    ]);
    expect(registryIn('echo ok', 'tee >(uv publish')).toEqual([
      expect.stringContaining('a `>(` is never closed (it opens on line 2 of the script)'),
      expect.stringContaining(refusal('uv publish')),
    ]);
    expect(registryIn('OUT="$(cat <<EOF', 'uv publish', ')"')).toEqual([
      expect.stringContaining('a `$(` is never closed (it opens on line 1 of the script)'),
    ]);
    // A quote that is never closed names its line too. The lines are counted as they are written,
    // so a line that a backslash continues does not shift the count.
    expect(registryIn('echo ok', 'echo "never closed', 'uv publish')).toEqual([
      expect.stringContaining('a double quote is never closed (it opens on line 2 of the script)'),
      expect.stringContaining(refusal('uv publish')),
    ]);
    expect(registryIn('echo a \\', '  b', "echo 'open", 'uv publish')).toEqual([
      expect.stringContaining('a single quote is never closed (it opens on line 3 of the script)'),
      expect.stringContaining(refusal('uv publish')),
    ]);
  });

  test('the commands of a segment are cut at a parenthesis or a brace that stands alone, so the arm of a case, the body of a function and a subshell show the command behind it (planted control)', () => {
    const block = (...lines: string[]): string =>
      plantedJob('steps:', '  - run: |', ...lines.map((line) => `      ${line}`));
    const registryIn = (...lines: string[]): string[] =>
      registryProblems('planted.yml', block(...lines));
    const installIn = (...lines: string[]): string[] =>
      installProblems('planted.yml', block(...lines));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    // The registry rule reads the command behind the `)` of a case arm, behind the `(` of the
    // subshell that an arm runs and behind the `{` of the body of a function, on a line of its own
    // and inside a substitution.
    const uploads: [string, string][] = [
      ['case "$GITHUB_REF" in refs/tags/v*) npm publish ;; esac', 'npm publish'],
      ['refs/tags/v*) npm publish', 'npm publish'],
      ['release) (npm publish)', 'npm publish'],
      ['publish() { npm publish; }', 'npm publish'],
      ['function publish { npm publish; }', 'npm publish'],
      ['OUT="$(case "$MODE" in release) uv publish ;; esac)"', 'uv publish'],
    ];
    for (const [line, named] of uploads) {
      expect([line, registryIn(line)]).toEqual([line, [expect.stringContaining(refusal(named))]]);
    }
    // So does the install rule, and so does the finder of the uv build commands.
    const installs: [string, string][] = [
      ['case "$X" in a) yarn install ;; esac', 'yarn install without --frozen-lockfile'],
      ['f() { npm ci; }', 'npm ci; install with yarn install --frozen-lockfile'],
    ];
    for (const [line, problem] of installs) {
      expect([line, installIn(line)]).toEqual([line, [expect.stringContaining(problem)]]);
    }
    expect(uvBuildLines('case "$X" in a) uv build . ;; esac')).toEqual([
      'case "$X" in a) uv build .',
    ]);
    expect(uvBuildLines('build() { uv build .; }')).toEqual(['build() { uv build .']);
    // The words of a segment that holds several commands are those of the first one.
    expect(commandWords('refs/tags/v*) npm publish')).toEqual(['v*']);
    // A parenthesis inside a quote is part of its word, and cuts nothing.
    for (const fine of ['echo "a) uv publish"', "echo 'f() { npm publish; }'"]) {
      expect([fine, registryIn(fine)]).toEqual([fine, []]);
    }
  });

  test('a here-document is read to its delimiter line however it is written, and one that no delimiter line ends is reported with the line it opens on (planted control)', () => {
    const block = (...lines: string[]): string =>
      plantedJob('steps:', '  - run: |', ...lines.map((line) => `      ${line}`));
    const registryIn = (...lines: string[]): string[] =>
      registryProblems('planted.yml', block(...lines));
    const refusal = (named: string): string =>
      `planted step 0: runs ${named}; the release publishes to no package registry`;
    // The body holds no quote and is read one line at a time, whether the delimiter is written
    // <<-EOF (tabs may stand before its line), <<"EOF" or <<EOF, and two here-documents on one
    // line read one body after the other. A delimiter is quoted when any part of it is, as in
    // <<'EOF', <<"EOF", <<\EOF and <<E"O"F, and the body of that here-document joins no lines: a
    // backslash that ends a line of it does not take the delimiter line behind it. In the body of
    // one with an unquoted delimiter a backslash right before a line break joins the next line,
    // and the row of <<EOF with C:\ shows the delimiter line that it takes. The last row is two
    // subshells, not arithmetic, so its << starts a here-document.
    const segments: [string, string[]][] = [
      [
        "cat <<-EOF\n\tit's tabbed\n\tEOF\nuv publish\n",
        ['cat <<-EOF', "it's tabbed", 'uv publish'],
      ],
      ['cat <<"EOF"\nit\'s $HOME\nEOF\nuv publish\n', ['cat <<"EOF"', "it's $HOME", 'uv publish']],
      [
        'cat <<A <<B\nfirst\nA\nsecond\nB\nuv publish\n',
        ['cat <<A <<B', 'first', 'second', 'uv publish'],
      ],
      ["cat <<'EOF'\nC:\\\nEOF\nuv publish\n", ["cat <<'EOF'", 'C:\\', 'uv publish']],
      ['cat <<"EOF"\nC:\\\nEOF\nuv publish\n', ['cat <<"EOF"', 'C:\\', 'uv publish']],
      ['cat <<\\EOF\nC:\\\nEOF\nuv publish\n', ['cat <<\\EOF', 'C:\\', 'uv publish']],
      ['cat <<E"O"F\nC:\\\nEOF\nuv publish\n', ['cat <<E"O"F', 'C:\\', 'uv publish']],
      ['cat <<EOF\nC:\\\nEOF\nuv publish\n', ['cat <<EOF', 'C:EOF', 'uv publish']],
      ['((cd a); (cat <<EOF\nuv publish\nEOF\n))\n', ['((cd a)', '(cat <<EOF', 'uv publish', '))']],
    ];
    expect(segments.map(([script]) => [script, commandSegments(script)])).toEqual(segments);
    // A here-document that no delimiter line ends is reported with the line it opens on, one of two
    // on a line and one at the very end of a script too, and its lines are still read as commands.
    expect(registryIn('cat <<EOF', 'uv publish')).toEqual([
      expect.stringContaining(
        'a here-document with the delimiter EOF is never closed (it opens on line 1 of the script)',
      ),
      expect.stringContaining(refusal('uv publish')),
    ]);
    expect(registryIn('echo ok', 'cat <<A <<B', 'one', 'A', 'uv publish')).toEqual([
      expect.stringContaining(
        'a here-document with the delimiter B is never closed (it opens on line 2 of the script)',
      ),
      expect.stringContaining(refusal('uv publish')),
    ]);
    expect(registryProblems('planted.yml', plantedSteps('run: cat <<EOF'))).toEqual([
      expect.stringContaining(
        'a here-document with the delimiter EOF is never closed (it opens on line 1 of the script)',
      ),
    ]);
    // A backslash that ends a line of the body of a here-document with an unquoted delimiter takes
    // the delimiter line behind it, so the here-document is never closed.
    expect(registryIn('cat <<EOF', 'C:\\', 'EOF', 'uv publish')).toEqual([
      expect.stringContaining(
        'a here-document with the delimiter EOF is never closed (it opens on line 1 of the script)',
      ),
      expect.stringContaining(refusal('uv publish')),
    ]);
  });

  test('the adapter suite is installed by three commands that each name the core wheel, the editable one text in the adapter README, in the adapter-python job of ci.yml and in the one of .gitlab-ci.yml, and nothing that tells how to install it uses --find-links', () => {
    const readme = read('adapters/python/cfq-sqlalchemy/README.md');
    // The README: the Development block holds the editable command as one of its lines.
    expect(readme.split('\n').map((line) => line.trim())).toContain(ADAPTER_INSTALL_COMMAND);
    // ci.yml: three lines of the steps of the job install, the editable one of the first run and the two of the shipped wheel (the
    // bare wheel, then the wheel with its extras).
    const ciInstalls = (ci.jobs['adapter-python'].steps ?? [])
      .flatMap((step) => (step.run ?? '').split('\n'))
      .map((line) => line.trim())
      .filter((line) => line.startsWith('uv pip install'));
    expect(ciInstalls).toEqual([
      ADAPTER_INSTALL_COMMAND,
      SHIPPED_BARE_INSTALL_COMMAND,
      SHIPPED_INSTALL_COMMAND,
    ]);
    // .gitlab-ci.yml: three lines of the script install, the same three.
    const script = (gitlab['adapter-python'] as { script: string[] }).script;
    expect(script.filter((line) => line.startsWith('uv pip install'))).toEqual([
      ADAPTER_INSTALL_COMMAND,
      SHIPPED_BARE_INSTALL_COMMAND,
      SHIPPED_INSTALL_COMMAND,
    ]);
    // A lookup through find-links leaves the name cfq-core to whatever an index answers beside the directory, whether it is asked
    // for as --find-links, as -f or by UV_FIND_LINKS or PIP_FIND_LINKS. None of the texts that tell a reader or a job how to
    // install the adapter or the core wheel holds any of them.
    const texts: [string, string][] = [
      ['the adapter README', readme],
      ['ci.yml', read(`${WORKFLOWS}/ci.yml`)],
      ['.gitlab-ci.yml', read('.gitlab-ci.yml')],
      ['docs/install.md', read('docs/install.md')],
    ];
    for (const [file, text] of texts) {
      expect([file, namesFindLinks(text)]).toEqual([file, false]);
    }
  });

  test('the adapter-python job also runs the suite against the wheel that the adapter-build job built, installed not editable into an environment of its own, imported there with no extras, and run there with the check of its conftest switched on: one text in ci.yml and .gitlab-ci.yml (planted control)', () => {
    const job = ci.jobs['adapter-python'];
    // The job waits for pacmak, whose core wheel the install names, and for the build whose wheel it installs. It takes the files
    // of that build before the first run of the suite, and runs the shipped wheel after it, as its last step.
    expect([...needsOf(job)].sort()).toEqual(['adapter-build', 'pacmak']);
    const names = (job.steps ?? []).map((step) => step.name);
    const download = stepNamed(job, CI_ADAPTER_DOWNLOAD_STEP);
    expect(download.uses).toMatch(/^actions\/download-artifact@/);
    expect(download.with).toEqual({ name: 'adapter-dist', path: 'adapter-dist' });
    expect(names.indexOf(CI_ADAPTER_DOWNLOAD_STEP)).toBeLessThan(names.indexOf(CI_SUITE_STEP));
    expect(names.indexOf(CI_SHIPPED_STEP)).toBeGreaterThan(names.indexOf(CI_SUITE_STEP));
    expect(names.at(-1)).toBe(CI_SHIPPED_STEP);
    // The step runs the commands as its whole script, in the directory of the adapter, which the paths of the commands resolve
    // from, and sets no env: a variable of its own could change what pytest runs.
    const step = stepNamed(job, CI_SHIPPED_STEP);
    expect(shippedStepProblems(step)).toEqual([]);
    expect(shippedProblems(ADAPTER_SHIPPED_COMMANDS)).toEqual([]);
    // .gitlab-ci.yml: the job waits for the same two jobs and takes both artifacts, and the commands are the end of its script.
    const gitlabJob = gitlab['adapter-python'] as { script: string[]; needs: unknown };
    expect(gitlabJob.needs).toEqual([
      { job: 'pacmak', artifacts: true },
      { job: 'adapter-build', artifacts: true },
    ]);
    expect(gitlabJob.script.slice(-ADAPTER_SHIPPED_COMMANDS.length)).toEqual(
      ADAPTER_SHIPPED_COMMANDS,
    );
    // Planted: each way for the run to pass without testing the wheel is named, and named once.
    const commands = [...ADAPTER_SHIPPED_COMMANDS];
    const without = (line: string): string[] => commands.filter((each) => each !== line);
    const replacing = (line: string, other: string): string[] =>
      commands.map((each) => (each === line ? other : each));
    const editable = (install: string): string => install.replace(' "$1', ' -e "$1');
    const planted: [string, string[], string][] = [
      [
        'an editable first install',
        replacing(SHIPPED_BARE_INSTALL_COMMAND, editable(SHIPPED_BARE_INSTALL_COMMAND)),
        'is editable',
      ],
      [
        'an editable second install',
        replacing(SHIPPED_INSTALL_COMMAND, editable(SHIPPED_INSTALL_COMMAND)),
        'is editable',
      ],
      [
        'a first install without the core wheel',
        replacing(SHIPPED_BARE_INSTALL_COMMAND, 'uv pip install --python .venv-shipped "$1"'),
        'does not name the core wheel',
      ],
      [
        'a second install without the core wheel',
        replacing(
          SHIPPED_INSTALL_COMMAND,
          'uv pip install --python .venv-shipped "$1[sqlmodel,test]"',
        ),
        'does not name the core wheel',
      ],
      [
        'an install into the first environment',
        replacing(
          SHIPPED_INSTALL_COMMAND,
          SHIPPED_INSTALL_COMMAND.replace('.venv-shipped', '.venv'),
        ),
        'does not go to the second environment',
      ],
      [
        'a second install that ends with something other than the wheel',
        replacing(SHIPPED_INSTALL_COMMAND, `${SHIPPED_INSTALL_COMMAND.split(' "$1')[0]} .`),
        'does not end with the shipped wheel',
      ],
      [
        'a first install that brings the extras, so that the import check cannot miss a dependency that only an extra names',
        replacing(SHIPPED_BARE_INSTALL_COMMAND, SHIPPED_INSTALL_COMMAND),
        'the first install is not the bare wheel',
      ],
      [
        'three installs',
        commands.flatMap((each) =>
          each === SHIPPED_INSTALL_COMMAND ? [each, editable(each)] : [each],
        ),
        '3 lines run uv pip install',
      ],
      [
        'one install, with the extras at once',
        without(SHIPPED_BARE_INSTALL_COMMAND),
        '1 lines run uv pip install',
      ],
      [
        'no check of where the package comes from',
        without(SHIPPED_ORIGIN_COMMAND),
        'nothing checks that the package is imported from the second environment',
      ],
      [
        'a check that exits 0 whatever the path is',
        replacing(
          SHIPPED_ORIGIN_COMMAND,
          `.venv-shipped/bin/python -I -c 'import sys, cfq_sqlalchemy; sys.exit(0)'`,
        ),
        'nothing checks that the package is imported from the second environment',
      ],
      [
        'a check that finds the package and does not import it',
        replacing(
          SHIPPED_ORIGIN_COMMAND,
          `.venv-shipped/bin/python -I -c 'import importlib.util, sys; origin = importlib.util.find_spec("cfq_sqlalchemy").origin; print(origin); sys.exit(0 if origin.startswith(sys.prefix) else 1)'`,
        ),
        'nothing checks that the package is imported from the second environment',
      ],
      [
        'a suite run through uv run',
        [...commands.slice(0, -1), 'uv run --no-sync pytest -q -ra', commands[commands.length - 1]],
        'uv run takes the project environment',
      ],
      [
        'a last line that is not the pytest of the second environment',
        replacing(SHIPPED_PYTEST_COMMAND, 'pytest -q -ra'),
        'the last line does not run the pytest of the second environment',
      ],
      [
        'a suite without the variable that switches on the check of the conftest',
        replacing(SHIPPED_PYTEST_COMMAND, '.venv-shipped/bin/pytest -q -ra'),
        'with CFQ_SHIPPED_WHEEL=1',
      ],
      [
        'a suite with the variable set to something else',
        replacing(SHIPPED_PYTEST_COMMAND, 'CFQ_SHIPPED_WHEEL=0 .venv-shipped/bin/pytest -q -ra'),
        'with CFQ_SHIPPED_WHEEL=1',
      ],
      ['no count of the wheels', without('test "$#" -eq 1'), 'nothing holds the glob to one wheel'],
      [
        'no test that the one name is a file',
        without('test -f "$1"'),
        'nothing holds the one name to a file',
      ],
      [
        'a glob of every wheel of the directory',
        replacing(commands[0], 'set -- ../../../adapter-dist/*.whl'),
        'is not the glob of the wheel of the adapter build',
      ],
      [
        'no second environment',
        without('uv venv .venv-shipped'),
        'the second environment is not created',
      ],
      [
        'the import check before the first install',
        [...commands.slice(0, 4), commands[5], commands[4], commands[6], commands[7]],
        'the lines are not in the order',
      ],
      [
        'the import check after the second install',
        [...commands.slice(0, 5), commands[6], commands[5], commands[7]],
        'the lines are not in the order',
      ],
    ];
    for (const [what, lines, message] of planted) {
      expect([what, shippedProblems(lines)]).toEqual([what, [expect.stringContaining(message)]]);
    }
    // The check that the conftest makes from inside the pytest process is what the variable switches on, so the adapter has to
    // hold it, and nothing of the adapter's pytest setup may put src/ on the path of that process, which would make it fail for
    // every run or hide the very mistake it looks for: the options of pytest in pyproject.toml are `testpaths` and no other (no
    // pythonpath, no import mode, no addopts), no other file configures pytest at the adapter or at the root, and no file of the
    // tests edits sys.path or sets PYTHONPATH. Pytest takes the first configuration file that it finds and merges no two (its
    // reference lists them as pytest.toml, .pytest.toml, pytest.ini, .pytest.ini, then pyproject.toml, tox.ini and setup.cfg), and
    // pyproject.toml configures it through two tables, `[tool.pytest]` and `[tool.pytest.ini_options]`: every one of those files
    // and both tables are held here.
    const adapter = 'adapters/python/cfq-sqlalchemy';
    expect(pytestOptionKeys(read(`${adapter}/pyproject.toml`))).toEqual(['testpaths']);
    for (const directory of [adapter, '.']) {
      for (const name of [
        'pytest.toml',
        '.pytest.toml',
        'pytest.ini',
        '.pytest.ini',
        'tox.ini',
        'setup.cfg',
        'conftest.py',
      ]) {
        expect([directory, name, existsSync(join(root, directory, name))]).toEqual([
          directory,
          name,
          false,
        ]);
      }
    }
    const testFiles = readdirSync(join(root, adapter, 'tests')).filter((name) =>
      name.endsWith('.py'),
    );
    expect(testFiles).toContain('conftest.py');
    for (const name of testFiles) {
      const text = read(`${adapter}/tests/${name}`);
      expect([name, SYS_PATH_EDIT.test(text)]).toEqual([name, false]);
    }
    // The check itself is `shipped_wheel_problems`, which tests/test_shipped_wheel.py runs on planted directories, so that what a
    // pin on its lines would hold is held by a run. What only this test can hold is that the hook calls it, under the variable and
    // with the prefix of the environment, and stops the run with what it returns, and that the file of those tests is there.
    expect(testFiles).toContain('test_shipped_wheel.py');
    const conftest = read(`${adapter}/tests/conftest.py`);
    expect(conftest).toContain('def pytest_sessionstart(session: pytest.Session) -> None:');
    expect(conftest).toContain('os.environ.get("CFQ_SHIPPED_WHEEL") != "1"');
    expect(conftest).toContain(
      'def shipped_wheel_problems(installed: Path, source: Path, prefix: Path) -> list[str]:',
    );
    expect(conftest).toContain(
      'problems = shipped_wheel_problems(installed, source, Path(sys.prefix))',
    );
    expect(conftest).toContain(
      'raise pytest.UsageError("CFQ_SHIPPED_WHEEL=1, but " + "; ".join(problems))',
    );
    const shippedTests = read(`${adapter}/tests/test_shipped_wheel.py`);
    expect(shippedTests).toContain('from conftest import shipped_wheel_problems');
    // Planted: the readers find what they are asked to find.
    expect(
      pytestOptionKeys(
        '[tool.pytest.ini_options]\ntestpaths = ["tests"]\npythonpath = ["src"]\n[x]\ny = 1\n',
      ),
    ).toEqual(['testpaths', 'pythonpath']);
    expect(pytestOptionKeys('[project]\nname = "x"\n')).toEqual([]);
    // The table of native TOML is read as the other one is, and both at once give the keys of both.
    expect(pytestOptionKeys('[tool.pytest]\npythonpath = ["src"]\n[x]\ny = 1\n')).toEqual([
      'pythonpath',
    ]);
    expect(
      pytestOptionKeys(
        '[tool.pytest]\naddopts = "-p no:cacheprovider"\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n',
      ),
    ).toEqual(['addopts', 'testpaths']);
    for (const edit of [
      'sys.path.insert(0, "src")',
      'sys.path.append(root)',
      'sys.path += [root]',
      'sys.path[0:0] = [root]',
      'sys.path = [root]',
      'monkeypatch.syspath_prepend(root)',
      'os.environ["PYTHONPATH"] = "src"',
      'PYTHONPATH = "src"',
    ]) {
      expect([edit, SYS_PATH_EDIT.test(edit)]).toEqual([edit, true]);
    }
    for (const fine of [
      'import sys',
      'Path(sys.prefix).resolve()',
      'a ``sys.path`` entry, PYTHONPATH)',
    ]) {
      expect([fine, SYS_PATH_EDIT.test(fine)]).toEqual([fine, false]);
    }
  });

  test('the reader of the find-links lookups reads --find-links and its abbreviations from --fi, and -f alone, attached, with = or in a short cluster, among the options of pip install (pip3 and pip3.12 too), uv pip install and uv pip sync, and the two variables that set one, and no option of another command (planted control)', () => {
    // pip and uv take the directory as `--find-links`, `--find-links=` and `-f`, and either one takes it from a variable. A
    // lookup through any of them leaves the name cfq-core to whatever an index answers beside the directory. The short option
    // may stand in a cluster (`-qf dist`, `-Uf dist`), and pip may carry a version in its name (`pip3.12`), as BUILD_TOOL_NAME
    // reads it. A cluster that holds an f is read as a lookup, the safe side. The option parser of pip takes any unambiguous
    // start of a long option, and --find-links is the only long option of pip and of pip install that starts with --fi, so
    // --find, --find-link=dist and --fi are lookups and --f is not (--force-reinstall starts with it too). uv pip sync takes -f
    // as uv pip install does, and installs as well.
    const planted: [string, boolean][] = [
      ['uv pip install --find-links dist cfq-core', true],
      ['uv pip install --find-links=dist cfq-core', true],
      ['pip install -f dist cfq-core', true],
      ['pip3 install -f dist cfq-core', true],
      ['uv pip install -f dist cfq-core', true],
      ['uv pip install -fdist cfq-core', true],
      ['uv pip install -f=dist cfq-core', true],
      ['uv pip install cfq-core -f dist', true],
      ['python3 -m pip install -f dist cfq-core', true],
      ['.venv/bin/pip install -f dist cfq-core', true],
      ['uv pip install -qf dist cfq-core', true],
      ['uv pip install -qfdist cfq-core', true],
      ['pip install -Uf dist cfq-core', true],
      ['pip3.12 install -f dist cfq-core', true],
      ['.venv/bin/pip3.12 install -qf dist cfq-core', true],
      ['pip install --find dist x', true],
      ['python3 -m pip install --find-link=dist x', true],
      ['pip install --fi dist x', true],
      ['uv pip sync -f dist requirements.txt', true],
      ['uv pip install -q \\\n  -f dist \\\n  cfq-core', true],
      ['`pip install -f dist cfq-core`', true],
      ['UV_FIND_LINKS=dist uv pip install cfq-core', true],
      ['PIP_FIND_LINKS=dist pip install cfq-core', true],
      ['env:\n  PIP_FIND_LINKS: dist', true],
      ['export UV_FIND_LINKS=dist', true],
      ['uv pip install cfq-core', false],
      ['uv pip install --python .venv ../core/dist/cfq_core-1.0.0-py3-none-any.whl -e .', false],
      ['uv pip install -r requirements.txt -c constraints.txt cfq-core', false],
      ['pip3.12 install cfq-core', false],
      ['uv pip install -qe . cfq-core', false],
      ['pip install --force-reinstall cfq-core', false],
      ['pip install --f x', false],
      ['pip install --find-x dist x', false],
      ['uv pip sync requirements.txt', false],
      ['uv pip sync --python .venv requirements.txt', false],
      ['grep --fi x log && uv pip install cfq-core', false],
      ['rm -f dist/x && uv pip install cfq-core', false],
      ['uv pip install cfq-core; tail -f log', false],
      ['if [ -f dist/x ]; then pip install cfq-core; fi', false],
      ['mvn -f pom.xml test', false],
      ['curl -fsSLO "${release}/SHA256SUMS"', false],
      ['uv build --out-dir dist .', false],
    ];
    for (const [text, found] of planted) {
      expect([text, namesFindLinks(text)]).toEqual([text, found]);
    }
  });

  test('the step that runs the suite against the wheel that a release ships holds its directory, its commands and no env, so that no variable of its own can change what pytest runs (planted control)', () => {
    const step = stepNamed(ci.jobs['adapter-python'], CI_SHIPPED_STEP);
    expect(shippedStepProblems(step)).toEqual([]);
    // PYTEST_ADDOPTS=--collect-only ends the suite with no test run and no failure, and any other variable of the step is a way
    // to change the run as well, so the step has no env at all.
    const planted: [string, Step, string][] = [
      [
        'PYTEST_ADDOPTS that only collects',
        { ...step, env: { PYTEST_ADDOPTS: '--collect-only' } },
        'sets env',
      ],
      [
        'the variable of the conftest set to 0',
        { ...step, env: { CFQ_SHIPPED_WHEEL: '0' } },
        'sets env',
      ],
      ['an empty env', { ...step, env: {} }, 'sets env'],
      ['another directory', { ...step, 'working-directory': 'adapters/python' }, 'step runs in'],
      ['no directory', { ...step, 'working-directory': undefined }, 'step runs in'],
      ['another script', { ...step, run: 'uv run pytest -q' }, 'whole script'],
    ];
    for (const [what, changed, problem] of planted) {
      expect([what, shippedStepProblems(changed)]).toEqual([
        what,
        [expect.stringContaining(problem)],
      ]);
    }
  });

  test('the reader of the options of pytest in pyproject.toml reads a key that is indented or quoted, as TOML does, and refuses a quoted key that holds an escape (planted control)', () => {
    const table = (...lines: string[]): string =>
      ['[tool.pytest.ini_options]', ...lines, ''].join('\n');
    // A bare key at the start of its line is read, as it has been.
    expect(pytestOptionKeys(table('testpaths = ["tests"]'))).toEqual(['testpaths']);
    expect(pytestOptionKeys(table('addopts="-x"', 'testpaths = ["tests"]'))).toEqual([
      'addopts',
      'testpaths',
    ]);
    // TOML ignores the indentation of a key, and a key may be a string in quotes: each of these sets addopts.
    for (const line of [
      '  addopts = "-x"',
      '\taddopts = "-x"',
      '"addopts" = "-x"',
      "'addopts' = '-x'",
      '  "addopts"="-x"',
      "\t'addopts' = '-x'",
    ]) {
      expect([line, pytestOptionKeys(table(line))]).toEqual([line, ['addopts']]);
    }
    expect(pytestOptionKeys('[tool.pytest]\n  "addopts" = "-x"\n')).toEqual(['addopts']);
    // A dotted bare key is read as the path that it spells, so a table nested in the one that is read is not taken for no key.
    expect(pytestOptionKeys(table('ini_options.addopts = "-x"'))).toEqual(['ini_options.addopts']);
    // A comment is no key, and neither is a line of a value that goes on over several lines.
    expect(pytestOptionKeys(table('# addopts = "-x"', '  # addopts = "-x"'))).toEqual([]);
    expect(pytestOptionKeys(table('testpaths = [', '  "tests",', '  "more = x",', ']'))).toEqual([
      'testpaths',
    ]);
    // A quoted key that holds an escape names another string than the one it spells, which this reader does not decode, so it
    // refuses.
    expect(() => pytestOptionKeys(table('"add\\u006fpts" = "-x"'))).toThrow('escape');
  });

  test('the install page builds the adapter wheel from a checkout with the build command of the release, on the paths of a checkout, into a new temporary directory', () => {
    // The page gives the command of the release workflow, with the constraints file and the adapter named by absolute path, so
    // that a reader runs it from any directory and gets the same hashed build. The output goes to a directory that mktemp makes,
    // which is empty: the pattern that the install names the wheel by finds the one wheel of this build.
    const checkoutRoot = '/path/to/constructs-for-quicksight';
    const expected = ADAPTER_BUILD_COMMAND.replace(
      `--build-constraints ${ADAPTER_CONSTRAINTS}`,
      `--build-constraints ${checkoutRoot}/${ADAPTER_CONSTRAINTS}`,
    ).replace(
      '--out-dir adapter-dist adapters/python/cfq-sqlalchemy',
      `--out-dir "\${adapter_dist}" ${checkoutRoot}/adapters/python/cfq-sqlalchemy`,
    );
    expect(expected).not.toBe(ADAPTER_BUILD_COMMAND);
    const builds = [...read('docs/install.md').matchAll(/```bash\n([\s\S]*?)```/g)]
      .map((match) => match[1].replace(/ \\\n\s*/g, ' '))
      .filter((fence) => fence.includes('uv build'));
    expect(builds).toHaveLength(1);
    expect(builds[0]).toContain(expected);
    expect(builds[0].split('\n')[0]).toBe('adapter_dist="$(mktemp -d)"');
  });

  test('the block of the install page that builds the adapter wheel and installs it names the one wheel it built, though an older wheel of the adapter lies in the dist directory of the checkout (stand-in uv, real mktemp, planted control)', () => {
    const fence = [...read('docs/install.md').matchAll(/```bash\n([\s\S]*?)```/g)]
      .map((match) => match[1])
      .filter((each) => each.includes('uv build'));
    expect(fence).toHaveLength(1);
    // The stand-in uv logs its arguments and, for a build, writes the wheel and the sdist that uv writes into the output directory.
    const standIn = [
      'uv() {',
      '  { printf "uv"; printf " %s" "$@"; printf "\\n"; } >> "$STUB_CALLS"',
      '  if [ "$1" = build ]; then',
      '    local out="" previous="" arg',
      '    for arg in "$@"; do',
      '      if [ "$previous" = --out-dir ]; then out="$arg"; fi',
      '      previous="$arg"',
      '    done',
      '    : > "${out}/cfq_sqlalchemy-1.0.0-py3-none-any.whl"',
      '    : > "${out}/cfq_sqlalchemy-1.0.0.tar.gz"',
      '  fi',
      '}',
    ];
    const run = (text: string, dir: string): string[] => {
      const result = runWithStandIns(text, dir, standIn, {
        STUB_CALLS: join(dir, 'calls.txt'),
        TMPDIR: join(dir, 'tmp'),
      });
      expect([result.status, result.stderr]).toEqual([0, '']);
      return readFileSync(join(dir, 'calls.txt'), 'utf8')
        .split('\n')
        .filter((line) => line !== '');
    };
    inScratch((dir) => {
      const root = join(dir, 'checkout');
      mkdirSync(join(dir, 'tmp'));
      // An earlier build left a wheel of the adapter in dist/ of the checkout, which is where the page used to build.
      const dist = join(root, 'adapters/python/cfq-sqlalchemy/dist');
      mkdirSync(dist, { recursive: true });
      writeFileSync(join(dist, 'cfq_sqlalchemy-0.9.0-py3-none-any.whl'), 'old');
      mkdirSync(join(root, 'packages/core/dist/python'), { recursive: true });
      writeFileSync(join(root, 'packages/core/dist/python/cfq_core-1.0.0-py3-none-any.whl'), '');
      const text = fence[0].split('/path/to/constructs-for-quicksight').join(root);
      const core = `${root}/packages/core/dist/python/cfq_core-1.0.0-py3-none-any.whl`;
      const calls = run(text, dir);
      expect(calls).toHaveLength(2);
      const outDir = /--out-dir (\S+) /.exec(calls[0])?.[1] ?? '';
      expect(outDir.startsWith(`${join(dir, 'tmp')}/`)).toBe(true);
      expect(calls[1]).toBe(
        `uv pip install --python .venv ${core} ${outDir}/cfq_sqlalchemy-1.0.0-py3-none-any.whl`,
      );
      expect(calls[1]).not.toContain('0.9.0');
      // The block that built into dist/ of the checkout, as the page did before, names two wheels of the adapter, and an install of
      // two wheels of one distribution is refused: the control that shows what the temporary directory is for.
      const before = text.replace('adapter_dist="$(mktemp -d)"', `adapter_dist=${dist}`);
      expect(before).not.toBe(text);
      writeFileSync(join(dir, 'calls.txt'), '');
      const old = run(before, dir);
      expect(old[1].match(/cfq_sqlalchemy-\d/g)).toHaveLength(2);
    });
  });

  test('the build requirements of the adapter are a hashed constraints file: every package pinned to a version and file hashes, every project that the build system requires, and the one that an editable build adds, among them at a version its whole requirement allows, and the header names the versions that are pinned', () => {
    const text = read(ADAPTER_CONSTRAINTS);
    // The reader throws for a line that is not a pinned requirement or a hash, for a package listed twice and for one with no hash.
    const pinned = pinnedRequirements(text);
    const backend = pinned.find((each) => each.name === 'hatchling');
    expect(backend).toBeDefined();
    expect(backend?.marker).toBeUndefined();
    // The requirements of the build system are read from the adapter's pyproject.toml (the reader throws for a spelling it does not
    // model), and each is pinned for every Python at a version that satisfies all of its specifiers, the upper bounds included.
    const requires = adapterBuildRequires();
    expect(requires.map((need) => normalizeProjectName(need.name))).toContain('hatchling');
    expect(buildRequirementProblems(requires, pinned)).toEqual([]);
    // The backend pulls in other packages, and each of them is listed too, so that uv has none left to resolve on the day.
    expect(pinned.length).toBeGreaterThan(1);
    // An editable build asks the backend for one more requirement (EDITABLE_REQUIRES), and the editable installs of both CI files pass
    // the constraints, so the file pins that project too, at a version that its whole requirement allows. Without the pin the build
    // environment of those runs takes the newest one from the index, with no hash.
    const editable = buildRequirements(`[build-system]\nrequires = ["${EDITABLE_REQUIRES}"]\n`);
    expect(editable.map((need) => normalizeProjectName(need.name))).toEqual(['editables']);
    expect(buildRequirementProblems(editable, pinned)).toEqual([]);
    // The control: a file without the pin, one that pins it for some Pythons only, and one that pins a version outside the
    // requirement are each a problem.
    const pin = pinned.find((each) => each.name === 'editables');
    expect(pin).toBeDefined();
    expect(
      buildRequirementProblems(
        editable,
        pinned.filter((each) => each.name !== 'editables'),
      ),
    ).toEqual([expect.stringContaining('pin no such project')]);
    expect(
      buildRequirementProblems(editable, [
        { ...(pin as PinnedRequirement), marker: "python_full_version < '3.11'" },
      ]),
    ).toEqual([expect.stringContaining('pinned only under a marker')]);
    expect(
      buildRequirementProblems(editable, [{ ...(pin as PinnedRequirement), version: '1.0' }]),
    ).toEqual([expect.stringContaining('outside what the requirement allows')]);
    // The header gives the command that made the file, with the version of the backend that the file pins and the requirement that an
    // editable build adds, so that moving the pin and the header together is the way to change either.
    expect(text).toContain(
      `#   printf '%s\\n' "hatchling==${backend?.version}" "${EDITABLE_REQUIRES}" | uv pip compile - --universal --python-version 3.10 --generate-hashes --no-header\n`,
    );
  });

  test('the constraints pin tomli for the Pythons below 3.11 that the adapter supports, which is what hatchling reads pyproject.toml with there, and the reader of that rule fails on a file without it (planted control)', () => {
    // The CI builds run on the Python of their image or runner, Debian bookworm's 3.11 and Ubuntu 24.04's 3.12, and download none
    // (UV_PYTHON_DOWNLOADS is never), so a file that left tomli out would pass every pipeline and stop a build on the 3.10 that
    // the adapter supports. The lowest Python of the adapter is read from its pyproject.toml, and the committed file must pin
    // tomli for every Python below 3.11, with the hashes that the reader requires of every pin.
    const pinned = pinnedRequirements(read(ADAPTER_CONSTRAINTS));
    const requiresPython = pyprojectString(read(ADAPTER_PYPROJECT), 'project', 'requires-python');
    expect(tomliProblems(pinned, requiresPython)).toEqual([]);
    // Planted: no tomli is a problem for an adapter that supports 3.10 and none for one that needs 3.11; a pin with no marker, or
    // under a marker of 3.11 or later, covers the Pythons below 3.11; a marker that stops short of them, or names newer Pythons
    // only, does not.
    const without = pinned.filter((each) => normalizeProjectName(each.name) !== 'tomli');
    const withMarker = (marker: string | undefined): PinnedRequirement[] => [
      ...without,
      { name: 'tomli', version: '2.5.0', marker, hashes: ['a'.repeat(64)] },
    ];
    expect(tomliProblems(without, '>=3.10')).toEqual([expect.stringContaining('pin no tomli')]);
    expect(tomliProblems(without, '>=3.11')).toEqual([]);
    for (const marker of [
      undefined,
      "python_full_version < '3.11'",
      "python_version < '3.11'",
      "python_full_version < '3.12'",
    ]) {
      expect([marker, tomliProblems(withMarker(marker), '>=3.10')]).toEqual([marker, []]);
    }
    for (const marker of ["python_full_version < '3.10'", "python_full_version >= '3.12'"]) {
      expect([marker, tomliProblems(withMarker(marker), '>=3.10')]).toEqual([
        marker,
        [expect.stringContaining('leaves some Python below 3.11 with no pin')],
      ]);
    }
    // A spelling of requires-python that is not `>=3.<minor>` throws, so that the day it changes this reader is read.
    for (const spelling of ['>=3.10,<4', '~=3.10', '>3.9', '3.10', '>=3', '>=3.10.1']) {
      expect(() => tomliProblems(pinned, spelling)).toThrow('does not model');
    }
  });

  test('the adapter of the commit that v1.0.0 is pinned to builds with the committed constraints, at the version of the tag: every requirement of its build system is pinned for every Python at a version the requirement allows', () => {
    // v1.0.0 is released by a dispatch, because its commit predates the workflow. That commit holds no constraints file either, so
    // the release takes the file of the head of the default branch. The adapter of that commit and the file of the head are a pair
    // that no run of CI has built, since the adapter-build job builds the adapter of the commit it runs on with the file of that
    // commit. This row holds the adapter of the pinned commit to the file, so that a change of the file that its requirement does
    // not allow fails in the change and not in the run that releases v1.0.0.
    expect(textOf('release.yml')).toContain(`expected=${V1_COMMIT}`);
    expect(adapterIdentityOf(V1_ADAPTER_PYPROJECT_TEXT)).toEqual({
      name: 'cfq-sqlalchemy',
      version: '1.0.0',
    });
    const requires = buildRequirements(V1_ADAPTER_PYPROJECT_TEXT);
    expect(requires.map((need) => need.text)).toEqual(['hatchling>=1.25']);
    const pinned = pinnedRequirements(read(ADAPTER_CONSTRAINTS));
    expect(buildRequirementProblems(requires, pinned)).toEqual([]);
    // The row can fail: a pin below the lower bound of the old requirement, or one pinned for another Python only, is a problem.
    const backend = pinned.find((each) => each.name === 'hatchling');
    expect(backend).toBeDefined();
    expect(
      buildRequirementProblems(requires, [
        { ...(backend as PinnedRequirement), version: '1.24.2' },
      ]),
    ).toEqual([expect.stringContaining('outside what the requirement allows')]);
    expect(
      buildRequirementProblems(requires, [
        { ...(backend as PinnedRequirement), marker: "python_full_version < '3.11'" },
      ]),
    ).toEqual([expect.stringContaining('pinned only under a marker')]);
  });

  test("the copy of the adapter's pyproject.toml at the commit that v1.0.0 is pinned to is that commit's file: it has the blob id the commit records, and in a clone that holds the commit git gives that id to the path", () => {
    expect(gitBlobId(V1_ADAPTER_PYPROJECT_TEXT)).toBe(V1_ADAPTER_PYPROJECT_BLOB);
    // The id of a text is the one git computes: the empty blob is the well-known one.
    expect(gitBlobId('')).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    expect(gitBlobId(`${V1_ADAPTER_PYPROJECT_TEXT} `)).not.toBe(V1_ADAPTER_PYPROJECT_BLOB);
    const present = spawnSync(
      'git',
      ['--no-optional-locks', 'cat-file', '-e', `${V1_COMMIT}^{commit}`],
      {
        cwd: root,
      },
    );
    // A tree exported without its history, such as a source archive, does not hold that commit, and the blob id above is the whole check there.
    if (present.status !== 0) return;
    const recorded = spawnSync(
      'git',
      ['--no-optional-locks', 'rev-parse', `${V1_COMMIT}:${ADAPTER_PYPROJECT}`],
      { cwd: root, encoding: 'utf8' },
    );
    expect([recorded.status, recorded.stdout.trim()]).toEqual([0, V1_ADAPTER_PYPROJECT_BLOB]);
    // The commit holds no constraints file, which is why a release of the tag takes the file of the workflow's commit: git exits
    // non-zero for a path that the commit does not hold, and zero for one that it holds (the control).
    const constraints = spawnSync(
      'git',
      ['--no-optional-locks', 'cat-file', '-e', `${V1_COMMIT}:${ADAPTER_CONSTRAINTS}`],
      { cwd: root },
    );
    expect(constraints.status).not.toBe(0);
    const held = spawnSync(
      'git',
      ['--no-optional-locks', 'cat-file', '-e', `${V1_COMMIT}:${ADAPTER_PYPROJECT}`],
      { cwd: root },
    );
    expect(held.status).toBe(0);
  });

  test('the constraints reader takes a hashed file and throws for a package without a hash, a line that is no requirement, a hash that is not sha256 of 64 digits, a hash before any package and a package listed twice (planted control)', () => {
    const digest = (seed: string): string => seed.repeat(64).slice(0, 64);
    const hashLine = (seed: string, last = false): string =>
      `    --hash=sha256:${digest(seed)}${last ? '' : ' \\'}`;
    const entry = (head: string, ...seeds: string[]): string[] => [
      `${head} \\`,
      ...seeds.map((seed, index) => hashLine(seed, index === seeds.length - 1)),
      '    # via hatchling',
    ];
    const file = (...lines: string[]): string => `# a header\n#\n${lines.join('\n')}\n`;
    // A file as uv writes it: hashes on continuation lines, a marker after a semicolon, comments between.
    expect(
      pinnedRequirements(
        file(
          ...entry('hatchling==1.33.0', 'a', 'b'),
          ...entry("tomli==2.5.0 ; python_full_version < '3.11'", 'c'),
        ),
      ),
    ).toEqual([
      {
        name: 'hatchling',
        version: '1.33.0',
        marker: undefined,
        hashes: [digest('a'), digest('b')],
      },
      {
        name: 'tomli',
        version: '2.5.0',
        marker: "python_full_version < '3.11'",
        hashes: [digest('c')],
      },
    ]);
    // The same name under two markers is two requirements, and nothing at all is an empty list.
    expect(
      pinnedRequirements(
        file(
          ...entry("x==1 ; python_full_version < '3.12'", 'a'),
          ...entry("x==2 ; python_full_version >= '3.12'", 'b'),
        ),
      ),
    ).toHaveLength(2);
    expect(pinnedRequirements('# only a header\n')).toEqual([]);
    const refused: [string, string, string][] = [
      [
        'a package with no hash',
        file('pluggy==1.7.0', '    # via hatchling'),
        'pluggy==1.7.0 has no hash',
      ],
      [
        'an unpinned requirement',
        file('pluggy>=1.7 \\', hashLine('a', true)),
        'neither a pinned requirement',
      ],
      [
        'a package with no version',
        file('pluggy \\', hashLine('a', true)),
        'neither a pinned requirement',
      ],
      [
        'a hash of another kind',
        file('pluggy==1.7.0 \\', `    --hash=sha512:${digest('a')}`),
        'neither a pinned requirement',
      ],
      [
        'a hash of 63 digits',
        file('pluggy==1.7.0 \\', `    --hash=sha256:${digest('a').slice(1)}`),
        'neither a pinned requirement',
      ],
      [
        'a hash in capitals',
        file('pluggy==1.7.0 \\', `    --hash=sha256:${digest('a').toUpperCase()}`),
        'neither a pinned requirement',
      ],
      [
        'a hash before any package',
        file(hashLine('a', true), ...entry('pluggy==1.7.0', 'b')),
        'a hash comes before any requirement',
      ],
      [
        'a package listed twice',
        file(...entry('pluggy==1.7.0', 'a'), ...entry('pluggy==1.7.1', 'b')),
        'pluggy is listed twice',
      ],
      [
        'an index option',
        file('--index-url https://example.invalid/simple', ...entry('pluggy==1.7.0', 'a')),
        'neither a pinned requirement',
      ],
    ];
    for (const [what, text, message] of refused) {
      expect([what, messageOf(() => pinnedRequirements(text))]).toEqual([
        what,
        expect.stringContaining(message),
      ]);
    }
  });

  test('the requirement check flags a required project that has no pin, one pinned for some Pythons only, and a pin below the lower bound or past the upper bound, and passes a pin inside the whole range under any spelling of the name (planted control)', () => {
    const pin = (name: string, version: string, marker?: string): PinnedRequirement => ({
      name,
      version,
      marker,
      hashes: ['a'.repeat(64)],
    });
    const needs = (...texts: string[]): BuildRequirement[] =>
      buildRequirements(
        `[build-system]\nrequires = [${texts.map((text) => JSON.stringify(text)).join(', ')}]\n`,
      );
    const problems = (requires: string[], ...pins: PinnedRequirement[]): string[] =>
      buildRequirementProblems(needs(...requires), pins);
    // Inside the range, in the spellings of PEP 440 and PEP 503 that build systems use.
    for (const [requires, name, version] of [
      ['hatchling>=1.25', 'hatchling', '1.33.0'],
      ['hatchling>=1.25,<2', 'hatchling', '1.33.0'],
      ['hatchling>=1.25.0', 'hatchling', '1.25'],
      ['hatchling', 'hatchling', '0.0.1'],
      ['hatchling~=1.25', 'hatchling', '1.33.0'],
      ['hatchling~=1.25.1', 'hatchling', '1.25.7'],
      ['hatchling==1.33.*', 'hatchling', '1.33.7'],
      ['hatchling!=1.30.0', 'hatchling', '1.33.0'],
      ['hatchling>1.25', 'hatchling', '1.25.1'],
      ['hatchling<=1.33', 'hatchling', '1.33.0'],
      ['Trove_Classifiers>=2024', 'trove-classifiers', '2026.9.21.13'],
    ] as const) {
      expect([requires, problems([requires], pin(name, version))]).toEqual([requires, []]);
    }
    // Outside it: one problem, naming the requirement and the pin.
    for (const [requires, name, version] of [
      ['hatchling>=1.40', 'hatchling', '1.33.0'],
      ['hatchling>1.33.0', 'hatchling', '1.33.0'],
      ['hatchling>=1.25,<1.30', 'hatchling', '1.33.0'],
      ['hatchling<2', 'hatchling', '2.0.0'],
      ['hatchling<=1.33', 'hatchling', '1.33.1'],
      ['hatchling~=1.25', 'hatchling', '2.0.0'],
      ['hatchling~=1.25.1', 'hatchling', '1.26.0'],
      ['hatchling==1.33.*', 'hatchling', '1.34.0'],
      ['hatchling==1.33.0', 'hatchling', '1.33.1'],
      ['hatchling!=1.33.0', 'hatchling', '1.33.0'],
      ['hatchling!=1.33.*', 'hatchling', '1.33.4'],
    ] as const) {
      expect([requires, problems([requires], pin(name, version))]).toEqual([
        requires,
        [expect.stringContaining(`${requires}: the pin ${name}==${version} is outside`)],
      ]);
    }
    // A project with no pin, and one that is pinned for some Pythons only.
    expect(problems(['hatchling>=1.25', 'setuptools>=61'], pin('hatchling', '1.33.0'))).toEqual([
      expect.stringContaining(
        'setuptools>=61: the build system requires setuptools and the constraints pin no such project',
      ),
    ]);
    expect(problems(['tomli>=2'], pin('tomli', '2.5.0', "python_full_version < '3.11'"))).toEqual([
      expect.stringContaining('tomli>=2: tomli is pinned only under a marker'),
    ]);
    // A pin under a marker beside a pin for every Python is a pin for every Python.
    expect(
      problems(
        ['tomli>=2'],
        pin('tomli', '2.5.0', "python_full_version < '3.11'"),
        pin('tomli', '2.5.0'),
      ),
    ).toEqual([]);
    // A pinned version that is no dotted numbers is not compared in silence.
    expect(() => problems(['hatchling>=1.25'], pin('hatchling', '1.33.0rc1'))).toThrow(
      'is not dotted numbers',
    );
  });

  test('the tool versions, checksums and image digests ci.yml and release.yml repeat are the ones .gitlab-ci.yml pins', () => {
    const gitlabText = read('.gitlab-ci.yml');
    const seen = new Set<string>();
    for (const [name, text] of files) {
      expect(couplingProblems(name, text, gitlab.variables, gitlabText)).toEqual([]);
      expect(pinRepeatProblems(name, text)).toEqual([]);
      for (const [, env] of envMaps(parseWorkflow(text))) {
        for (const key of Object.keys(env)) {
          if (TOOL_KEYS.includes(key)) seen.add(key);
        }
      }
    }
    expect([...seen].sort()).toEqual([...TOOL_KEYS].sort());
    // Each pin is written once, in the workflow-level env block: the six tool pins, the Chrome image and the superchain image.
    for (const key of TOOL_KEYS) {
      expect([key, Object.hasOwn(ci.env ?? {}, key)]).toEqual([key, true]);
    }
    expect(ci.env?.CHROME_IMAGE).toEqual(
      expect.stringMatching(/^public\.ecr\.aws\/zebrunner\/chrome:/),
    );
    expect(ci.env?.SUPERCHAIN_IMAGE).toEqual(
      expect.stringMatching(/^public\.ecr\.aws\/jsii\/superchain:/),
    );
    // Both files run the one superchain image, and every job of either that runs in a container takes it from there.
    expect(release.env?.SUPERCHAIN_IMAGE).toBe(ci.env?.SUPERCHAIN_IMAGE);
    for (const workflow of [ci, release]) {
      for (const [id, job] of Object.entries(workflow.jobs)) {
        if (job.container !== undefined) {
          expect([id, imageText(job.container)]).toEqual([id, workflow.env?.SUPERCHAIN_IMAGE]);
        }
      }
    }
  });

  test('the pin reader flags a tool pin set in two env maps and a digest written on two lines (planted control)', () => {
    const digest = 'a'.repeat(64);
    const once = plantedWorkflow(['env:', "  UV_VERSION: '0.13.6'"], { planted: [RUNNER] });
    expect(pinRepeatProblems('planted.yml', once)).toEqual([]);
    expect(
      pinRepeatProblems(
        'planted.yml',
        plantedWorkflow(['env:', "  UV_VERSION: '0.13.6'"], {
          planted: [RUNNER, 'env:', "  UV_VERSION: '0.13.6'"],
        }),
      ),
    ).toEqual([expect.stringContaining('UV_VERSION is set in the workflow and planted')]);
    // A key that is no tool pin may repeat.
    expect(
      pinRepeatProblems(
        'planted.yml',
        plantedWorkflow(['env:', '  CI: 1'], { planted: [RUNNER, 'env:', '  CI: 1'] }),
      ),
    ).toEqual([]);
    expect(pinRepeatProblems('planted.yml', plantedJob(`container: x@sha256:${digest}`))).toEqual(
      [],
    );
    expect(
      pinRepeatProblems(
        'planted.yml',
        plantedWorkflow([], {
          a: [RUNNER, `container: x@sha256:${digest}`],
          b: [RUNNER, `container: y@sha256:${digest}`],
        }),
      ),
    ).toEqual([expect.stringContaining('is written on lines')]);
    // A comment is no write.
    expect(
      pinRepeatProblems(
        'planted.yml',
        plantedWorkflow([`# x@sha256:${digest}`], {
          planted: [RUNNER, `container: x@sha256:${digest}`],
        }),
      ),
    ).toEqual([]);
  });

  test('every install in a run script is frozen: yarn install --frozen-lockfile, uv pip install and uv build with --require-hashes, and nothing through npm or pip', () => {
    for (const [name, text] of files) {
      expect(installProblems(name, text)).toEqual([]);
    }
    // The named exception stays tied to a job that exists; a rename of the job turns the exception into a finding.
    for (const id of UNHASHED_UV_JOBS['ci.yml']) expect(ci.jobs[id]).toBeDefined();
  });

  test('the install reader flags an unfrozen yarn install, an unhashed uv install, pip and npm installs, and passes the frozen forms (planted control)', () => {
    const problems = (script: string, file = 'planted.yml'): string[] =>
      installProblems(file, plantedSteps(`run: ${script}`));
    for (const script of [
      'yarn install --frozen-lockfile',
      'yarn install --frozen-lockfile --cache-folder .yarn-cache',
      'sudo yarn install --frozen-lockfile',
      'node --version && yarn --version',
      'yarn workspace @cfq/widgets vendor',
      'uv pip install --python venv --require-hashes --no-deps -r requirements.txt',
      'uv venv .venv && uv pip check --python .venv',
      'uv build --require-hashes --build-constraints tools/adapter-build-constraints.txt --out-dir adapter-dist adapters/python/cfq-sqlalchemy',
      'uv build --out-dir dist --build-constraints c.txt --require-hashes .',
      // The options that stand before the verb are read through, and a version or a help line has no verb to read.
      'uv -q pip install --require-hashes -r requirements.txt',
      'uv --no-progress build --require-hashes --build-constraints c.txt --out-dir dist .',
      'uv --directory sub --color never build --require-hashes --build-constraints c.txt .',
      'uv --version',
      'uv -V',
      'uv --help',
      'yarn workspace @cfq/widgets install --frozen-lockfile',
      'yarn --cwd sub install --frozen-lockfile',
      'echo "yarn add x"',
      // A version or help line has no verb to read, whatever the tool.
      'npm --version',
      'pip --version',
      'pip3 -V',
      'pipx --help',
      // The options that the workflow files put before a command are read through: `uv run` takes
      // --no-sync, and python takes -B, so that its -m names the module unittest, which installs
      // nothing. The same line with `pip install x` for `unittest` is refused, in the test of
      // the options of python.
      'uv run --no-sync pytest -q -ra',
      'python3 -B -m unittest discover -s scripts/tests',
    ]) {
      expect([script, problems(script)]).toEqual([script, []]);
    }
    // A comment line is no command.
    expect(
      installProblems(
        'planted.yml',
        plantedJob('steps:', '  - run: |', '      # npm install x', '      echo x'),
      ),
    ).toEqual([]);
    for (const script of [
      'yarn install',
      'yarn',
      'FOO=1 yarn install --cache-folder c',
      'cd x && yarn install --cache-folder c',
      'yarn add left-pad',
      'yarn global add x',
      'uv pip install -r requirements.txt',
      'uv pip install --python venv ./x.whl',
      'uv build --out-dir adapter-dist adapters/python/cfq-sqlalchemy',
      'uv build --build-constraints c.txt --out-dir dist .',
      'uv build --require-hashes --out-dir dist .',
      // The same commands with options before the verb: the verb is read, and an option that is not known is refused.
      'uv -q pip install -r requirements.txt',
      'uv --no-progress build --out-dir dist .',
      'uv --directory sub build --out-dir dist .',
      'uv --color never build --require-hashes --out-dir dist .',
      'uv --frobnicate build --require-hashes --build-constraints c.txt .',
      'uv --frobnicate',
      'yarn workspace @cfq/widgets add x',
      'yarn workspace @cfq/widgets install',
      'yarn --cwd sub install',
      'pip install x',
      'pip --quiet install x',
      'pip3 install x',
      'pip3 --disable-pip-version-check install x',
      // pip with a version in its name is pip, whether or not a directory stands in front of it.
      'pip3.12 install x',
      'pip3.12 --quiet install x',
      '.venv/bin/pip3.12 install x',
      'python3 -m pip install x',
      'pipx install x',
      'npm install',
      'npm --prefix p install',
      'npm --workspace x ci',
      'npm i x',
      'npm ci',
      'npm exec x',
      // A shell keyword in front of the command does not hide it.
      'time npm ci',
      'if ! pip install x',
      'then yarn install',
      // A quoted value with a space is one word, so the assignment before the command is read.
      "FOO='a b' npm ci",
      'FOO="a b" yarn install',
      // An option that no table names stands in the verb's place, so the verb is not read.
      'npm --loglevel warn ci',
      'npm -p ci',
      'pip --some-option x install y',
      'pipx --some-option x install y',
    ]) {
      expect([script, problems(script).length]).toEqual([script, 1]);
    }
    expect(problems('uv --frobnicate build .')).toEqual([
      expect.stringContaining(
        'uv --frobnicate: an option that this reader does not know stands before the verb',
      ),
    ]);
    expect(problems('uv -q --no-progress build .')).toEqual([
      expect.stringContaining('uv build without --require-hashes and --build-constraints'),
    ]);
    expect(problems('yarn workspace @cfq/widgets add x')).toEqual([
      expect.stringContaining('yarn add changes the dependencies a run installs'),
    ]);
    expect(problems('yarn install')).toEqual([
      expect.stringContaining('yarn install without --frozen-lockfile'),
    ]);
    expect(problems('uv pip install -r requirements.txt')).toEqual([
      expect.stringContaining('uv pip install without --require-hashes'),
    ]);
    expect(problems('uv build --out-dir dist .')).toEqual([
      expect.stringContaining('uv build without --require-hashes and --build-constraints'),
    ]);
    expect(problems('pip install x')).toEqual([
      expect.stringContaining('pip install; install with uv pip install --require-hashes'),
    ]);
    expect(problems('pip3.12 install x')).toEqual([
      expect.stringContaining('pip3.12 install; install with uv pip install --require-hashes'),
    ]);
    expect(problems('npm i x')).toEqual([
      expect.stringContaining('npm i; install with yarn install --frozen-lockfile'),
    ]);
    expect(problems('time npm ci')).toEqual([
      expect.stringContaining('npm ci; install with yarn install --frozen-lockfile'),
    ]);
    expect(problems('npm --loglevel warn ci')).toEqual([
      expect.stringContaining(
        'npm --loglevel: an option that this reader does not know stands before the verb',
      ),
    ]);
    expect(problems('pip --some-option x install y')).toEqual([
      expect.stringContaining(
        'pip --some-option: an option that this reader does not know stands before the verb',
      ),
    ]);
    // The named exception holds for its job in its file only.
    const adapter = (file: string, id: string): string[] =>
      installProblems(
        file,
        plantedWorkflow([], { [id]: [RUNNER, 'steps:', '  - run: uv pip install -e .'] }),
      );
    expect(adapter('ci.yml', 'adapter-python')).toEqual([]);
    expect(adapter('ci.yml', 'other')).toEqual([
      expect.stringContaining('uv pip install without --require-hashes'),
    ]);
    expect(adapter('release.yml', 'adapter-python')).toHaveLength(1);
    // The exemption reaches uv pip install and nothing else: a uv build in the exempt job still needs both options.
    const building = (script: string): string[] =>
      installProblems(
        'ci.yml',
        plantedWorkflow([], { 'adapter-python': [RUNNER, 'steps:', `  - run: ${script}`] }),
      );
    expect(building(ADAPTER_BUILD_COMMAND)).toEqual([]);
    expect(building('uv build --out-dir adapter-dist adapters/python/cfq-sqlalchemy')).toEqual([
      expect.stringContaining('uv build without --require-hashes and --build-constraints'),
    ]);
  });

  test('the install reader reads a version of pip as pip: an option that no table names stands in the place of its verb, and an install behind the options of its table is found (planted control)', () => {
    const problems = (script: string): string[] =>
      installProblems('planted.yml', plantedSteps(`run: ${script}`));
    const refusedOption = (command: string): string =>
      `${command} --some-option: an option that this reader does not know stands before the verb`;
    const foundInstall = (command: string): string =>
      `${command} install; install with uv pip install --require-hashes`;
    // [script, the problem it gets]. pip3.12 gets the problems that pip and pip3 get.
    const rows: [string, string][] = [
      ['pip --some-option x install y', refusedOption('pip')],
      ['pip3 --some-option x install y', refusedOption('pip3')],
      ['pip --python venv install x', foundInstall('pip')],
      ['pip3 --python venv install x', foundInstall('pip3')],
      ['pip3.12 --some-option x install y', refusedOption('pip3.12')],
      ['.venv/bin/pip3.12 --some-option x install y', refusedOption('pip3.12')],
      ['pip3.12 --python venv install x', foundInstall('pip3.12')],
      ['pip3.12 --disable-pip-version-check install x', foundInstall('pip3.12')],
      ['.venv/bin/pip3.12 --python venv install x', foundInstall('pip3.12')],
    ];
    const got = rows.map(([script]) => [script, problems(script)]);
    const want = rows.map(([script, problem]) => [script, [expect.stringContaining(problem)]]);
    expect(got).toEqual(want);
    // A version line and a help line have no verb to read, for pip3.12 as for pip.
    for (const script of ['pip --version', 'pip3.12 --version', 'pip3.12 --help']) {
      expect([script, problems(script)]).toEqual([script, []]);
    }
  });

  test('the coupling reader flags a tool pin that differs and a digest GitLab does not pin (planted control)', () => {
    const variables = { UV_VERSION: '0.13.6' };
    const digest = 'f'.repeat(64);
    const gitlabText = `image: x@sha256:${digest}`;
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob('env:', "  UV_VERSION: '0.13.6'"),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob('env:', "  UV_VERSION: '0.13.7'"),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('UV_VERSION is 0.13.7, .gitlab-ci.yml pins 0.13.6')]);
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob(`container: y@sha256:${digest}`),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob(`container: y@sha256:${'0'.repeat(64)}`),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('is not one .gitlab-ci.yml pins')]);
    // A digest that only a comment of .gitlab-ci.yml holds is not pinned there.
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob(`container: y@sha256:${digest}`),
        variables,
        `# image: x@sha256:${digest}`,
      ),
    ).toEqual([expect.stringContaining('is not one .gitlab-ci.yml pins')]);
    // The pin may be overridden at any level: the workflow, a step (a job's own env is the case above).
    expect(
      couplingProblems(
        'planted.yml',
        plantedWorkflow(['env:', "  UV_VERSION: '0.13.7'"], { planted: [RUNNER] }),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('the workflow: UV_VERSION is 0.13.7')]);
    expect(
      couplingProblems(
        'planted.yml',
        plantedJob('steps:', '  - run: echo x', '    env:', "      UV_VERSION: '0.14.0'"),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('planted step 0: UV_VERSION is 0.14.0')]);
    // A literal version in a download URL stands beside the variable and can drift from it.
    const url = (path: string): string => plantedSteps(`run: curl -LsSf https://${path}`);
    expect(
      couplingProblems('planted.yml', url('astral.sh/uv/0.13.6/install.sh'), variables, gitlabText),
    ).toEqual([expect.stringContaining('a download URL names a literal version')]);
    expect(
      couplingProblems(
        'planted.yml',
        url('github.com/o/r/releases/download/v1.2.3/x'),
        variables,
        gitlabText,
      ),
    ).toEqual([expect.stringContaining('a download URL names a literal version')]);
    expect(
      couplingProblems(
        'planted.yml',
        url('astral.sh/uv/${UV_VERSION}/install.sh'),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
    expect(
      couplingProblems(
        'planted.yml',
        url('github.com/o/r/releases/download/v${TOOL_VERSION}/x'),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
    // A run script can move a pin for itself or for later steps: an assignment, an export, or the environment file.
    for (const script of [
      'UV_VERSION=0.14.0 curl -LsSf https://astral.sh/uv/${UV_VERSION}/install.sh',
      'export OSV_SCANNER_VERSION=9.9.9',
      'echo "GITLEAKS_VERSION=9.9.9" >> "$GITHUB_ENV"',
    ]) {
      expect(
        couplingProblems('planted.yml', plantedSteps(`run: ${script}`), variables, gitlabText),
      ).toEqual([expect.stringContaining('a run script sets a tool pin or writes GITHUB_ENV')]);
    }
    expect(
      couplingProblems(
        'planted.yml',
        plantedSteps('run: echo "${UV_VERSION}"'),
        variables,
        gitlabText,
      ),
    ).toEqual([]);
  });

  test('the dep-audit job of ci.yml scans the lockfiles that the one of .gitlab-ci.yml scans: one OSV_LOCKFILES text, which names the hashed build requirements of the Python adapter', () => {
    const options = (gitlab['dep-audit'] as { variables?: { OSV_LOCKFILES?: string } }).variables
      ?.OSV_LOCKFILES;
    expect(options).toContain(`--lockfile=requirements.txt:${ADAPTER_CONSTRAINTS}`);
    expect(ci.jobs['dep-audit']?.env?.OSV_LOCKFILES).toBe(options);
  });

  test.each(['drift-check', 'schema-drift', 'dotnet-target-gate', 'scrub-generic'])(
    'the %s job runs the script of the job of the same name in .gitlab-ci.yml, line for line, and nothing hides its failure',
    (name) => {
      // The scripts that test/ci-supply-chain.test.ts runs from .gitlab-ci.yml (the net8.0 gate, the generic scrub) are the
      // ones the workflow runs, and the two regeneration jobs are exact ports.
      const expected = (gitlab[name] as { script: string[] }).script.join('\n').trimEnd();
      expect(expected.length).toBeGreaterThan(0);
      expect(portProblems(name, ci.jobs[name], expected, ci.defaults)).toEqual([]);
    },
  );

  test('the port reader flags a script one line off, a step or job that hides the failure, a workflow default shell that is not bash or is not set, and a missing job (planted control)', () => {
    const script = ['set -e', 'echo one', 'echo two'].join('\n');
    const job = (...lines: string[]): WorkflowJob =>
      parseWorkflow(plantedJob(...lines)).jobs.planted;
    const run = ['  - run: |', '      set -e', '      echo one', '      echo two'];
    // `extra` is a key of the step, written after the script at the step's own indentation.
    const stepWith = (extra: string): string[] => ['steps:', ...run, `    ${extra}`];
    // The workflow default shell that the real files set: GitHub runs the shell named bash with -e and pipefail.
    const bash: Defaults = { run: { shell: 'bash' } };
    const port = (target: WorkflowJob | undefined): string[] =>
      portProblems('p', target, script, bash);
    expect(port(job('steps:', ...run))).toEqual([]);
    expect(
      port(job('steps:', '  - run: |', '      set -e', '      echo one', '      echo three')),
    ).toEqual([expect.stringContaining('0 steps run the script')]);
    expect(port(job('steps:', ...run, ...run))).toEqual([
      expect.stringContaining('2 steps run the script'),
    ]);
    expect(port(job(...stepWith('if: always()')))).toEqual([
      expect.stringContaining('the step sets if'),
    ]);
    expect(port(job(...stepWith('continue-on-error: true')))).toEqual([
      expect.stringContaining('the step sets continue-on-error'),
    ]);
    expect(port(job(...stepWith('working-directory: sub')))).toEqual([
      expect.stringContaining('the step sets working-directory'),
    ]);
    expect(port(job(...stepWith('shell: bash {0}')))).toEqual([
      expect.stringContaining('the step sets shell'),
    ]);
    expect(port(job('continue-on-error: true', 'steps:', ...run))).toEqual([
      expect.stringContaining('the job sets continue-on-error'),
    ]);
    expect(port(undefined)).toEqual(['p: the job does not exist']);
    // The defaults block can drop -e and pipefail (a shell of `bash {0}`) or move the directory, at the job or the workflow.
    expect(port(job('defaults:', '  run:', "    shell: 'bash {0}'", 'steps:', ...run))).toEqual([
      expect.stringContaining('the job sets defaults'),
    ]);
    for (const shell of ['bash {0}', 'sh', 'pwsh']) {
      expect(portProblems('p', job('steps:', ...run), script, { run: { shell } })).toEqual([
        expect.stringContaining(`the workflow default shell is ${shell}, not bash`),
      ]);
    }
    expect(
      portProblems('p', job('steps:', ...run), script, {
        run: { shell: 'bash', 'working-directory': 'sub' },
      }),
    ).toEqual([expect.stringContaining('the workflow sets a default working-directory')]);
    // A workflow that sets no default shell runs a step as bash -e, without pipefail, whether it has no defaults block, no run
    // block or no shell in it.
    for (const defaults of [undefined, {}, { run: {} }]) {
      expect(portProblems('p', job('steps:', ...run), script, defaults)).toEqual([
        expect.stringContaining('the workflow sets no default shell'),
      ]);
    }
    // Each problem of the defaults is reported, the directory and the missing shell.
    expect(
      portProblems('p', job('steps:', ...run), script, { run: { 'working-directory': 'sub' } }),
    ).toEqual([
      expect.stringContaining('the workflow sets a default working-directory'),
      expect.stringContaining('the workflow sets no default shell'),
    ]);
  });
});

// The functions of the release scripts, taken out of release.yml as written and run in the shell the workflow runs them in
// (bash -eo pipefail), on planted files in a scratch directory. None of them reaches gh or the network: the five steps that
// call gh (the ci-gate check and the environment check of verify-tag, the tag check and the release step of github-release, and
// the docs step of dispatch-docs) are run whole, against a stand-in function that prints what the test planted or logs the call,
// and the steps that read JSON run the real node.
describe('the shell functions of release.yml, run on planted files', () => {
  const stageScript = stepRun(release.jobs['build-release'], STAGE_STEP);
  const stageFunctions = `${shellFunction(stageScript, 'stage')}\n${shellFunction(stageScript, 'stage_one')}`;
  const releaseScript = stepRun(release.jobs['github-release'], RELEASE_STEP);
  const clash = shellFunction(releaseScript, 'clash');
  const stray = shellFunction(releaseScript, 'stray');
  const flagsFor = shellFunction(releaseScript, 'flags_for');

  test('no step of release.yml runs jq: the JSON is read with gh (its own --jq) and node, so a host that runs these tests needs no other program for it', () => {
    // `--jq` is an option of gh, which evaluates the filter itself; a command named jq is the program a host may not have.
    const jqCommand = /(?<![-\w])jq(?![\w-])/;
    for (const [id, job] of Object.entries(release.jobs)) {
      for (const step of job.steps ?? []) {
        const code = (step.run ?? '').replace(/^\s*#.*$/gm, '');
        expect([id, step.name, jqCommand.test(code)]).toEqual([id, step.name, false]);
      }
    }
    // The pattern finds a jq command and leaves gh's option alone (planted control).
    expect(jqCommand.test('state="$(jq -r .x <<< "${out}")"')).toBe(true);
    expect(jqCommand.test('curl x | jq .')).toBe(true);
    expect(jqCommand.test('gh api x --jq .sha')).toBe(false);
  });

  test('the version step of build-adapter reads the [project] table of pyproject.toml and stops unless it is the tag version, and it reads the file as the reader of test/support/pyproject.ts does', () => {
    // The step is the check and nothing else, and the toolchain step of build-release holds none of it.
    const check = stepRun(release.jobs['build-adapter'], ADAPTER_VERSION_STEP);
    expect(check.startsWith('adapter="$(awk ')).toBe(true);
    expect(check).toContain('if [ "${adapter}" != "${TAG#v}" ]; then');
    expect(check).toContain('adapters/python/cfq-sqlalchemy/pyproject.toml');
    expect(stepRun(release.jobs['build-release'], VERSIONS_STEP)).not.toContain('pyproject');
    // The check, run as written on planted pyproject.toml files with the real awk of the host.
    const run = (pyproject: string, tag: string): ShellResult =>
      inScratch((dir) => {
        mkdirSync(join(dir, 'adapters/python/cfq-sqlalchemy'), { recursive: true });
        writeFileSync(join(dir, 'adapters/python/cfq-sqlalchemy/pyproject.toml'), pyproject);
        return runShell(`TAG=${tag}\n${check}`, dir);
      });
    const project = (version: string): string =>
      `[build-system]\nrequires = ["hatchling>=1.25"]\n\n[project]\nname = "cfq-sqlalchemy"\nversion = "${version}"\ndependencies = ["cfq-core"]\n\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n`;
    // The version of the tag, for a release and for a pre-release, passes.
    for (const [version, tag] of [
      ['1.0.0', 'v1.0.0'],
      ['1.1.0-rc.1', 'v1.1.0-rc.1'],
    ]) {
      const same = run(project(version), tag);
      expect([version, tag, same.status, same.stderr]).toEqual([version, tag, 0, '']);
    }
    // Another version stops the job, and the message names both.
    const other = run(project('1.0.0'), 'v1.0.1');
    expect(other.status).toBe(1);
    expect(other.stderr).toContain(
      "adapters/python/cfq-sqlalchemy/pyproject.toml is at '1.0.0', but the tag is v1.0.1.",
    );
    // A version spelled another way for the same release is another version here: the pre-release must read as the tag reads. The
    // refusal says how the version is written, because the PEP 440 spelling of the same release is the one that a reader tries.
    const respelled = run(project('1.1.0rc1'), 'v1.1.0-rc.1');
    expect(respelled.status).toBe(1);
    expect(respelled.stderr).toContain(
      "pyproject.toml is at '1.1.0rc1', but the tag is v1.1.0-rc.1.",
    );
    expect(respelled.stderr).toContain(
      "Write the version as the tag spells it without the v ('1.1.0-rc.1' for v1.1.0-rc.1, not '1.1.0rc1')",
    );
    // Only the [project] table is read: the same key of another table does not count, and a file with no version stops the job.
    const elsewhere = `[tool.other]\nversion = "1.0.0"\n\n[project]\nname = "cfq-sqlalchemy"\n\n[tool.more]\nversion = "1.0.0"\n`;
    const missing = run(elsewhere, 'v1.0.0');
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("is at '', but the tag is v1.0.0.");
    // The [project] table at the end of the file is read like any other.
    expect(run('[project]\nname = "x"\nversion = "2.0.0"', 'v2.0.0').status).toBe(0);
    // The adapter of the commit that v1.0.0 is pinned to, the one tag released by a dispatch, as that commit has it: the step reads
    // its [project] table and accepts the tag of its version, and no other.
    const pinned = run(V1_ADAPTER_PYPROJECT_TEXT, 'v1.0.0');
    expect([pinned.status, pinned.stderr]).toEqual([0, '']);
    expect(run(V1_ADAPTER_PYPROJECT_TEXT, 'v1.0.1').status).toBe(1);
    // The reader of test/support/pyproject.ts against this awk, on the planted files that both suites share (VERSION_READS and
    // VERSION_REFUSALS, which test/support/pyproject.test.ts runs the reader on as well). Where the awk prints a version, the reader
    // reads that one. Where the awk prints nothing, or a version with something left on it (a space, a comment or a carriage return
    // after the header or after the value, an empty version, a line that starts with a bracket and so ends the table), the reader
    // refuses the file with the message of the row. A reader that is more lenient than the awk passes a commit that the release
    // then stops on, after its tag is pushed and when moving the tag takes an admin.
    const awkPrints = (pyproject: string): string => {
      const stopped = run(pyproject, 'v0.0.0-none');
      const shown = /is at '([^']*)', but the tag is/.exec(stopped.stderr);
      if (shown === null) {
        throw new Error(`the version step said something else: ${stopped.stderr}`);
      }
      return shown[1];
    };
    const isVersion = (printed: string): boolean => /^[0-9][0-9A-Za-z.+-]*$/.test(printed);
    for (const [what, pyproject, version] of VERSION_READS) {
      expect([
        what,
        awkPrints(pyproject),
        pyprojectString(pyproject, 'project', 'version'),
      ]).toEqual([what, version, version]);
    }
    for (const [what, pyproject, message] of VERSION_REFUSALS) {
      expect([what, isVersion(awkPrints(pyproject))]).toEqual([what, false]);
      const refusal = messageOf(() => pyprojectString(pyproject, 'project', 'version'));
      expect([what, refusal]).toEqual([what, expect.stringContaining(message)]);
    }
    // The comparison is no list of refusals alone, and neither table is empty.
    expect(VERSION_READS.length).toBeGreaterThan(0);
    expect(VERSION_REFUSALS.length).toBeGreaterThan(0);
    // The step as the workflow has it, run on a copy of the pyproject.toml that is committed: the version it reads is the one the
    // adapter has, so the tag of that version passes and any other stops the job. The reader of test/support/pyproject.ts is
    // another program that reads the file, and this line is the workflow's own. The version is read from the copy that the step
    // reads, so the two programs have the same bytes in front of them.
    inScratch((dir) => {
      mkdirSync(join(dir, 'adapters/python/cfq-sqlalchemy'), { recursive: true });
      writeFileSync(join(dir, ADAPTER_PYPROJECT), read(ADAPTER_PYPROJECT));
      const copy = readFileSync(join(dir, ADAPTER_PYPROJECT), 'utf8');
      expect(copy).toBe(read(ADAPTER_PYPROJECT));
      const version = pyprojectString(copy, 'project', 'version');
      const same = runShell(`TAG=v${version}\n${check}`, dir);
      expect([same.status, same.stderr]).toEqual([0, '']);
      const other = runShell(`TAG=v${version}.1\n${check}`, dir);
      expect(other.status).toBe(1);
      expect(other.stderr).toContain(`is at '${version}', but the tag is v${version}.1.`);
    });
  });

  test('release.yml runs every script in the shell these tests run them in: the workflow default is bash, which GitHub runs as bash -eo pipefail, and no job or step changes it', () => {
    expect(release.defaults?.run?.shell).toBe('bash');
    expect(release.defaults?.run?.['working-directory']).toBeUndefined();
    for (const [id, job] of Object.entries(release.jobs)) {
      expect([id, job.defaults]).toEqual([id, undefined]);
      for (const step of job.steps ?? []) {
        expect([id, step.name, step.shell]).toEqual([id, step.name, undefined]);
      }
    }
  });

  test('stage copies a build output to the name it is attached under, and stops on a missing source or a name used twice', () => {
    inScratch((dir) => {
      mkdirSync(join(dir, 'jsii-assets'));
      writeFileSync(join(dir, 'core@1.0.0.jsii.tgz'), 'tarball');
      const run = (call: string): ShellResult => runShell(`${stageFunctions}\n${call}`, dir);
      const first = run('stage core@1.0.0.jsii.tgz cfq-core-1.0.0.tgz');
      expect([first.status, first.stderr]).toEqual([0, '']);
      expect(readFileSync(join(dir, 'jsii-assets/cfq-core-1.0.0.tgz'), 'utf8')).toBe('tarball');
      const twice = run('stage core@1.0.0.jsii.tgz cfq-core-1.0.0.tgz');
      expect(twice.status).toBe(1);
      expect(twice.stderr).toContain('The asset name cfq-core-1.0.0.tgz would be staged twice.');
      const missing = run('stage nowhere.tgz cfq-cdk-1.0.0.tgz');
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('The build output nowhere.tgz is missing.');
      expect(existsSync(join(dir, 'jsii-assets/cfq-cdk-1.0.0.tgz'))).toBe(false);
    });
  });

  test('stage_one stages the only file that matches a pattern under its own name, and stops on none or on two', () => {
    inScratch((dir) => {
      mkdirSync(join(dir, 'jsii-assets'));
      mkdirSync(join(dir, 'dist'));
      writeFileSync(join(dir, 'dist/cfq_core-1.0.0-py3-none-any.whl'), 'wheel');
      writeFileSync(join(dir, 'dist/cfq_core-1.0.0.tar.gz'), 'sdist');
      // A directory that matches the pattern is no file.
      mkdirSync(join(dir, 'dist/cfq_core-0.9.0-py3-none-any.whl'));
      const run = (pattern: string): ShellResult =>
        runShell(`${stageFunctions}\nstage_one dist "$1"`, dir, [pattern]);
      const wheel = run('cfq_core-*-py3-none-any.whl');
      expect([wheel.status, wheel.stderr]).toEqual([0, '']);
      expect(readFileSync(join(dir, 'jsii-assets/cfq_core-1.0.0-py3-none-any.whl'), 'utf8')).toBe(
        'wheel',
      );
      expect(run('cfq_core-*.tar.gz').status).toBe(0);
      // Nothing matches a name that is not built.
      const none = run('cfq_cdk-*.whl');
      expect(none.status).toBe(1);
      expect(none.stderr).toContain(
        'Expected exactly one file matching dist/cfq_cdk-*.whl, found 0',
      );
      // Stale files of other versions beside the right one make more than one match, and none of them is staged.
      writeFileSync(join(dir, 'dist/cfq_core-0.9.0.tar.gz'), 'old');
      writeFileSync(join(dir, 'dist/cfq_core-2.0.0.tar.gz'), 'new');
      const two = run('cfq_core-*.tar.gz');
      expect(two.status).toBe(1);
      expect(two.stderr).toContain('found 3');
      expect(existsSync(join(dir, 'jsii-assets/cfq_core-0.9.0.tar.gz'))).toBe(false);
    });
  });

  test('the output reader reads the two forms the runner reads, and refuses a line that is neither and a block that is never closed (planted control)', () => {
    expect(githubOutputs('a=1\nb<<END\nx\ny\nEND\nc=3\n')).toEqual({ a: '1', b: 'x\ny', c: '3' });
    expect(githubOutputs('')).toEqual({});
    expect(() => githubOutputs('b<<END\nx\n')).toThrow('the output b has no closing END');
    expect(() => githubOutputs('not an output\n')).toThrow('neither an output nor a block');
  });

  test('the staging step of build-release hands the sha256 of each file it staged on as the output of the job, one line each in byte order of the names, in the form the runner reads as an output (the last lines of the step, run on planted files)', () => {
    const record =
      '(cd jsii-assets && find . -maxdepth 1 -type f -printf \'%f\\0\' | LC_ALL=C sort -z | xargs -0 sha256sum --) > "${RUNNER_TEMP}/assets.sha256"';
    const start = stageScript.indexOf(record);
    expect(start).toBeGreaterThan(0);
    // The digests are taken of what is staged and of nothing that comes after: the record line and the block that writes the output
    // are the end of the step, exactly, so that no command can change a staged file after its digest is taken. Such a command
    // would show only at release time, as a file that stage-release finds not to be the one this job recorded.
    expect(stageScript.indexOf(record, start + 1)).toBe(-1);
    const tail = stageScript.slice(start);
    const endOfStep = [
      record,
      '{',
      "  echo 'digests<<DIGESTS_END'",
      '  cat "${RUNNER_TEMP}/assets.sha256"',
      "  echo 'DIGESTS_END'",
      '} >> "${GITHUB_OUTPUT}"',
    ].join('\n');
    expect(tail.trimEnd()).toBe(endOfStep);
    // A command after the block, and one inside it, make another tail (planted control).
    const tailOf = (script: string): string => script.slice(script.indexOf(record)).trimEnd();
    expect(tailOf(stageScript)).toBe(endOfStep);
    for (const planted of [
      `${stageScript.trimEnd()}\ncp x jsii-assets/extra\n`,
      stageScript.replace("  echo 'DIGESTS_END'", "  cp x jsii-assets/extra\n  echo 'DIGESTS_END'"),
    ]) {
      expect(planted).not.toBe(stageScript);
      expect(tailOf(planted)).not.toBe(endOfStep);
    }
    const names = [
      'cfq-core-1.0.0.tgz',
      'cfq-cdk-1.0.0.tgz',
      'cfq_core-1.0.0-py3-none-any.whl',
      'cfq_core-1.0.0.tar.gz',
      'Cfq.Core.1.0.0.nupkg',
      'cfqcore-go-1.0.0.tar.gz',
    ];
    const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
    inScratch((dir) => {
      for (const sub of ['jsii-assets', 'runner-temp']) mkdirSync(join(dir, sub));
      for (const name of names) writeFileSync(join(dir, 'jsii-assets', name), `${name}: bytes`);
      // A directory beside the files is no file, and no line is written for it.
      mkdirSync(join(dir, 'jsii-assets/sub'));
      const out = join(dir, 'output.txt');
      writeFileSync(out, 'earlier=1\n');
      const result = runWithStandIns(tail, dir, [], {
        RUNNER_TEMP: join(dir, 'runner-temp'),
        GITHUB_OUTPUT: out,
      });
      expect([result.status, result.stderr, result.stdout]).toEqual([0, '', '']);
      // The step appends to the file, so an output that an earlier step wrote is still there.
      expect(githubOutputs(readFileSync(out, 'utf8'))).toEqual({
        earlier: '1',
        digests: [...names]
          .sort()
          .map((name) => `${sha(`${name}: bytes`)}  ${name}`)
          .join('\n'),
      });
    });
  });

  test('the digest step of build-adapter, run as written, hands on the sha256 of the wheel and the sdist and of nothing else in the output directory, in the form the runner reads as an output, and stops when either file is missing', () => {
    const script = stepRun(release.jobs['build-adapter'], ADAPTER_DIGESTS_STEP);
    const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
    const wheel = 'cfq_sqlalchemy-1.0.0-py3-none-any.whl';
    const sdist = 'cfq_sqlalchemy-1.0.0.tar.gz';
    const run = (built: Record<string, string>): { result: ShellResult; outputs: string } =>
      inScratch((dir) => {
        for (const sub of ['adapter-dist', 'runner-temp']) mkdirSync(join(dir, sub));
        for (const [name, bytes] of Object.entries(built)) {
          writeFileSync(join(dir, 'adapter-dist', name), bytes);
        }
        const out = join(dir, 'output.txt');
        writeFileSync(out, '');
        // The step runs in the directory the build wrote to, as its working-directory says.
        const result = runWithStandIns(script, join(dir, 'adapter-dist'), [], {
          RUNNER_TEMP: join(dir, 'runner-temp'),
          GITHUB_OUTPUT: out,
        });
        return { result, outputs: readFileSync(out, 'utf8') };
      });
    // What uv build leaves in its output directory: the wheel, the sdist and a .gitignore of its own.
    const built = run({ '.gitignore': '*\n', [wheel]: 'wheel', [sdist]: 'sdist' });
    expect([built.result.status, built.result.stderr]).toEqual([0, '']);
    // One line per file: the sha256 of its bytes, two spaces, its name. The .gitignore is no part of it.
    expect(githubOutputs(built.outputs)).toEqual({
      digests: `${sha('wheel')}  ${wheel}\n${sha('sdist')}  ${sdist}`,
    });
    // An output directory without one of the two files stops the job before anything is handed on.
    for (const missing of [wheel, sdist]) {
      const files = Object.entries({ [wheel]: 'wheel', [sdist]: 'sdist' }).filter(
        ([name]) => name !== missing,
      );
      const result = run(Object.fromEntries(files));
      expect([missing, result.result.status, result.outputs]).toEqual([missing, 1, '']);
    }
  });

  test("the build requirements are the file of the tag's own commit when that commit holds one, and the file of the commit the workflow runs from when it holds none, whether the checkout of the tag lacks the file or has no tools directory; the log says which was used, and a build with neither file stops the job (the step run as written on planted checkouts)", () => {
    const script = stepRun(release.jobs['build-adapter'], CONSTRAINTS_STEP);
    const theirs =
      '# the file of the workflow commit\nhatchling==1.33.0 \\\n    --hash=sha256:aa\n';
    const own = '# the file of the tag commit\nhatchling==1.30.0 \\\n    --hash=sha256:bb\n';
    const workflowSha = 'b'.repeat(40);
    interface Setup {
      readonly workflow?: string;
      readonly tools?: boolean;
      readonly own?: string;
    }
    const run = (setup: Setup): { result: ShellResult; placed: string | undefined } =>
      inScratch((dir) => {
        mkdirSync(join(dir, 'workflow-commit/tools'), { recursive: true });
        if (setup.workflow !== undefined) {
          writeFileSync(join(dir, `workflow-commit/${ADAPTER_CONSTRAINTS}`), setup.workflow);
        }
        if (setup.tools === true || setup.own !== undefined) mkdirSync(join(dir, 'tools'));
        if (setup.own !== undefined) writeFileSync(join(dir, ADAPTER_CONSTRAINTS), setup.own);
        const result = runWithStandIns(script, dir, [], { GITHUB_SHA: workflowSha, TAG: 'v1.0.0' });
        const placed = join(dir, ADAPTER_CONSTRAINTS);
        return { result, placed: existsSync(placed) ? readFileSync(placed, 'utf8') : undefined };
      });
    /** The line that the step prints for the file it left in place: the digest of the bytes that the build uses. */
    const digestLine = (text: string): string =>
      `${createHash('sha256').update(text).digest('hex')}  ${ADAPTER_CONSTRAINTS}\n`;
    const usesOwn = `The commit of v1.0.0 holds ${ADAPTER_CONSTRAINTS}, and the build uses that file.\n`;
    const usesWorkflow = `The commit of v1.0.0 holds no ${ADAPTER_CONSTRAINTS}, so the build uses the file of the commit this workflow runs from (${workflowSha}).\n`;
    // A tag whose commit holds the file is built with it, left where it is: a dispatch builds the pair that CI built for that
    // commit, whatever the head of the default branch holds, and even when the workflow's commit holds no such file.
    const owned: [string, Setup][] = [
      [
        'a tag whose commit holds the file and the workflow commit holds another',
        { workflow: theirs, own },
      ],
      ['a tag whose commit holds the file and the workflow commit holds none', { own }],
    ];
    for (const [what, setup] of owned) {
      const kept = run(setup);
      expect([what, kept.result.status, kept.result.stderr, kept.placed]).toEqual([
        what,
        0,
        '',
        own,
      ]);
      expect([what, kept.result.stdout]).toEqual([what, `${usesOwn}${digestLine(own)}`]);
    }
    // The commit that v1.0.0 is pinned to has a tools directory and no such file: the file of the workflow commit is put there. A
    // checkout with no tools directory at all gets one.
    const missing: [string, Setup][] = [
      [
        'a tag whose commit has a tools directory and no such file',
        { workflow: theirs, tools: true },
      ],
      ['a tag whose commit has no tools directory', { workflow: theirs }],
    ];
    for (const [what, setup] of missing) {
      const placed = run(setup);
      expect([what, placed.result.status, placed.result.stderr, placed.placed]).toEqual([
        what,
        0,
        '',
        theirs,
      ]);
      // The log says which file was used, and the digest names the bytes of it.
      expect([what, placed.result.stdout]).toEqual([what, `${usesWorkflow}${digestLine(theirs)}`]);
    }
    // Neither commit holds the file: the job stops, names the tag and the commit of the workflow, puts nothing in place and
    // prints no digest.
    const neither: [string, Setup][] = [
      ['a tag whose commit has a tools directory and no such file', { tools: true }],
      ['a tag whose commit has no tools directory', {}],
    ];
    for (const [what, setup] of neither) {
      const absent = run(setup);
      expect([what, absent.result.status, absent.placed]).toEqual([what, 1, undefined]);
      expect(absent.result.stderr).toContain(
        `Neither the commit of v1.0.0 nor the commit this workflow runs from (${workflowSha}) holds ${ADAPTER_CONSTRAINTS}. Nothing is built.`,
      );
      expect([what, absent.result.stdout]).toEqual([what, '']);
    }
  });

  test('the merging step of stage-release, run as written on planted artifacts, copies the files of both builds and writes SHA256SUMS over exactly those, and refuses an artifact that is not what its job recorded, whichever job put the file there', () => {
    const merge = stepRun(release.jobs['stage-release'], MERGE_STEP);
    const jsii = ['cfq-core-1.0.0.tgz', 'cfq_core-1.0.0-py3-none-any.whl', 'cfq_core-1.0.0.tar.gz'];
    const adapter = ['cfq_sqlalchemy-1.0.0-py3-none-any.whl', 'cfq_sqlalchemy-1.0.0.tar.gz'];
    const names = [...jsii, ...adapter];
    const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
    const bytesOf = (name: string): string => `${name}: bytes`;
    /** The digests that a build job hands on for files of these names: one line each, as sha256sum writes it, in byte order. */
    const digestsOf = (files: string[]): string =>
      [...files]
        .sort()
        .map((name) => `${sha(bytesOf(name))}  ${name}`)
        .join('\n');
    interface Dirs {
      readonly jsii: string;
      readonly adapter: string;
    }
    /** What a refusal plants: the digests that a job handed on, where they are not those of the files the build made. */
    interface Handed {
      readonly jsii?: string;
      readonly adapter?: string;
    }
    /**
     * The step run on the two artifacts as the builds made them. `tamper` runs on the two directories after the digests were taken,
     * as a job of the run could change an artifact in the store, and returns the digests that the step is handed where they are
     * not those of the files the builds made.
     */
    const scenario = (
      tamper: (dirs: Dirs) => Handed = () => ({}),
    ): {
      result: ShellResult;
      assets: string[];
      sums: string[];
      sumsText: string;
      outputs: Record<string, string>;
    } =>
      inScratch((dir) => {
        const dirs: Dirs = { jsii: join(dir, 'jsii-assets'), adapter: join(dir, 'adapter-dist') };
        for (const sub of [dirs.jsii, dirs.adapter, join(dir, 'runner-temp')]) mkdirSync(sub);
        for (const name of jsii) writeFileSync(join(dirs.jsii, name), bytesOf(name));
        for (const name of adapter) writeFileSync(join(dirs.adapter, name), bytesOf(name));
        const handed = tamper(dirs);
        const out = join(dir, 'output.txt');
        writeFileSync(out, '');
        const result = runWithStandIns(merge, dir, [], {
          RUNNER_TEMP: join(dir, 'runner-temp'),
          JSII_DIGESTS: handed.jsii ?? digestsOf(jsii),
          ADAPTER_DIGESTS: handed.adapter ?? digestsOf(adapter),
          GITHUB_OUTPUT: out,
        });
        const staged = join(dir, 'release-assets');
        const file = join(staged, 'SHA256SUMS');
        const sumsText = existsSync(file) ? readFileSync(file, 'utf8') : '';
        return {
          result,
          assets: existsSync(staged) ? readdirSync(staged).sort() : [],
          sums: sumsText === '' ? [] : sumsText.trimEnd().split('\n'),
          sumsText,
          outputs: githubOutputs(readFileSync(out, 'utf8')),
        };
      });

    // Untouched artifacts: every file is copied, and SHA256SUMS has one line for each, in byte order, each the sha256 of the file
    // under its own name. The file lists itself nowhere, and nothing else is written into the directory.
    const clean = scenario();
    expect([clean.result.status, clean.result.stderr]).toEqual([0, '']);
    expect(clean.assets).toEqual(['SHA256SUMS', ...names].sort());
    expect(clean.sums.map((line) => line.slice(66))).toEqual([...names].sort());
    for (const line of clean.sums) {
      expect(line.slice(0, 64)).toBe(sha(bytesOf(line.slice(66))));
      expect(line.slice(64, 66)).toBe('  ');
    }
    // The one output of the step is the sha256 of the SHA256SUMS that it wrote, byte for byte: github-release compares the file it
    // downloads with it.
    expect(clean.outputs).toEqual({ sums_sha256: sha(clean.sumsText) });
    // Newlines after the last line of the digests are no line of their own, so a runner that keeps one in an output changes nothing.
    const trailing = scenario(() => ({
      jsii: `${digestsOf(jsii)}\n`,
      adapter: `${digestsOf(adapter)}\n\n`,
    }));
    expect([trailing.result.status, trailing.result.stderr]).toEqual([0, '']);
    expect(trailing.sums).toEqual(clean.sums);
    expect(trailing.outputs).toEqual(clean.outputs);

    // Each case changes what the step finds, after the builds recorded their digests. Each stops the job with the message it names,
    // writes no SHA256SUMS, and, but for a name that is in both artifacts, copies nothing.
    const write = (dir: string, name: string, bytes = bytesOf(name)): void =>
      writeFileSync(join(dir, name), bytes);
    /** A change of the files alone: the step is handed the digests that the builds recorded. */
    const changeFiles = (change: () => void): Handed => {
      change();
      return {};
    };
    const refusals: [string, (dirs: Dirs) => Handed, string, string | undefined][] = [
      [
        'a jsii file replaced in the artifact store after its job recorded its digest',
        ({ jsii: dir }) => changeFiles(() => write(dir, jsii[0], 'other bytes')),
        'A file of jsii-assets is not the one its job recorded.',
        undefined,
      ],
      [
        'an adapter file replaced in the artifact store after its job recorded its digest',
        ({ adapter: dir }) => changeFiles(() => write(dir, adapter[0], 'other bytes')),
        'A file of adapter-dist is not the one its job recorded.',
        undefined,
      ],
      [
        'a jsii file that the artifact lost',
        ({ jsii: dir }) => changeFiles(() => rmSync(join(dir, jsii[1]))),
        'jsii-assets holds other files than the ones its job recorded',
        `> ${jsii[1]}`,
      ],
      [
        'an adapter file that the artifact lost',
        ({ adapter: dir }) => changeFiles(() => rmSync(join(dir, adapter[1]))),
        'adapter-dist holds other files than the ones its job recorded',
        `> ${adapter[1]}`,
      ],
      [
        'a file added to the jsii artifact that its job did not record',
        ({ jsii: dir }) => changeFiles(() => write(dir, 'extra.whl', 'x')),
        'jsii-assets holds other files than the ones its job recorded',
        '< extra.whl',
      ],
      [
        'a file added to the adapter artifact that its job did not record',
        ({ adapter: dir }) => changeFiles(() => write(dir, 'extra.whl', 'x')),
        'adapter-dist holds other files than the ones its job recorded',
        '< extra.whl',
      ],
      [
        'a directory in the jsii artifact',
        ({ jsii: dir }) => changeFiles(() => mkdirSync(join(dir, 'sub'))),
        'jsii-assets holds an entry that is no regular file',
        undefined,
      ],
      [
        'a link in the adapter artifact',
        ({ adapter: dir }) =>
          changeFiles(() => symlinkSync(join(dir, adapter[0]), join(dir, 'link.whl'))),
        'adapter-dist holds an entry that is no regular file',
        undefined,
      ],
      [
        'no digests from the jsii job',
        () => ({ jsii: '' }),
        'The job that made jsii-assets handed on no digests',
        undefined,
      ],
      [
        'digests from the adapter job that are no digests',
        () => ({ adapter: 'not a digest' }),
        'The digests of adapter-dist hold a line that is not a sha256',
        undefined,
      ],
      [
        'a digest of 63 characters',
        () => ({ jsii: digestsOf(jsii).replace(/^[0-9a-f]/, '') }),
        'The digests of jsii-assets hold a line that is not a sha256',
        undefined,
      ],
      [
        'an empty line between two digests',
        () => ({ jsii: digestsOf(jsii).replace('\n', '\n\n') }),
        'The digests of jsii-assets hold a line that is not a sha256',
        undefined,
      ],
      [
        'a file name with a space in it, which its job recorded',
        ({ jsii: dir }) => {
          write(dir, 'a b.whl', 'x');
          return { jsii: `${digestsOf(jsii)}\n${sha('x')}  a b.whl` };
        },
        'The digests of jsii-assets hold a line that is not a sha256',
        undefined,
      ],
      [
        'a hidden file, which its job recorded',
        ({ jsii: dir }) => {
          write(dir, '.hidden', 'x');
          return { jsii: `${digestsOf(jsii)}\n${sha('x')}  .hidden` };
        },
        'The digests of jsii-assets hold a line that is not a sha256',
        undefined,
      ],
      // GitHub renames an asset whose name holds a character outside letters, digits, dots, hyphens and underscores, and it lists
      // the new name: the release would then hold a file that is not the one staged, so the name is refused here.
      [
        'a file name with an at sign in it, which its job recorded',
        ({ jsii: dir }) => {
          write(dir, 'a@b.whl', 'x');
          return { jsii: `${digestsOf(jsii)}\n${sha('x')}  a@b.whl` };
        },
        'The digests of jsii-assets hold a line that is not a sha256',
        undefined,
      ],
      [
        'a file name with a plus sign in it, which its job recorded',
        ({ adapter: dir }) => {
          write(dir, 'a+b.whl', 'x');
          return { adapter: `${digestsOf(adapter)}\n${sha('x')}  a+b.whl` };
        },
        'The digests of adapter-dist hold a line that is not a sha256',
        undefined,
      ],
      [
        'a SHA256SUMS in the jsii artifact, which its job recorded',
        ({ jsii: dir }) => {
          write(dir, 'SHA256SUMS', 'forged');
          return { jsii: `${digestsOf(jsii)}\n${sha('forged')}  SHA256SUMS` };
        },
        'An artifact of a build holds a SHA256SUMS file, which only this job writes.',
        undefined,
      ],
      [
        'a SHA256SUMS in the adapter artifact, which its job recorded',
        ({ adapter: dir }) => {
          write(dir, 'SHA256SUMS', 'forged');
          return { adapter: `${digestsOf(adapter)}\n${sha('forged')}  SHA256SUMS` };
        },
        'An artifact of a build holds a SHA256SUMS file, which only this job writes.',
        undefined,
      ],
      [
        'a second wheel in the adapter artifact, which its job recorded',
        ({ adapter: dir }) => {
          const older = 'cfq_sqlalchemy-0.9.0-py3-none-any.whl';
          write(dir, older);
          return { adapter: digestsOf([...adapter, older]) };
        },
        'Expected exactly one file matching adapter-dist/cfq_sqlalchemy-*-py3-none-any.whl, found 2',
        undefined,
      ],
      [
        'an adapter artifact with no sdist, which its job agrees with',
        ({ adapter: dir }) => {
          rmSync(join(dir, adapter[1]));
          return { adapter: digestsOf([adapter[0]]) };
        },
        'Expected exactly one file matching adapter-dist/cfq_sqlalchemy-*.tar.gz, found 0',
        undefined,
      ],
      [
        'another file in the adapter artifact, which its job recorded',
        ({ adapter: dir }) => {
          write(dir, 'notes.txt');
          return { adapter: digestsOf([...adapter, 'notes.txt']) };
        },
        'adapter-dist holds other files than the wheel and the sdist of the adapter',
        undefined,
      ],
      [
        'a name that both artifacts hold, which both jobs recorded',
        ({ jsii: dir }) => {
          write(dir, adapter[0]);
          return { jsii: digestsOf([...jsii, adapter[0]]) };
        },
        `The asset name ${adapter[0]} would be staged twice.`,
        undefined,
      ],
    ];
    for (const [what, tamper, message, listing] of refusals) {
      const run = scenario(tamper);
      expect([what, run.result.status]).toEqual([what, 1]);
      expect([what, run.result.stderr]).toEqual([what, expect.stringContaining(message)]);
      if (listing !== undefined) {
        expect([what, run.result.stdout]).toEqual([what, expect.stringContaining(listing)]);
      }
      // No SHA256SUMS, so nothing is uploaded under the name of the assets that a release could attach, and no output is written.
      expect([what, run.assets.includes('SHA256SUMS'), run.sums]).toEqual([what, false, []]);
      expect([what, run.outputs]).toEqual([what, {}]);
      // Both artifacts are checked before the first file is copied, but for the clash of one name, which is found while copying.
      if (!message.includes('staged twice')) expect([what, run.assets]).toEqual([what, []]);
    }
  });

  test('the first step of github-release, run as written on planted downloads, goes on only when SHA256SUMS is the one that stage-release recorded and the directory holds exactly the files it lists, each as listed', () => {
    const script = stepRun(release.jobs['github-release'], SUMS_CHECK_STEP);
    const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
    const staged: Record<string, string> = {
      'cfq-core-1.0.0.tgz': 'core tarball',
      'cfq_core-1.0.0-py3-none-any.whl': 'core wheel',
      'cfq_sqlalchemy-1.0.0-py3-none-any.whl': 'adapter wheel',
    };
    const names = Object.keys(staged);
    /** A SHA256SUMS over these files, one line each in byte order of the names, as stage-release writes it. */
    const sumsOf = (files: Record<string, string>): string =>
      `${Object.keys(files)
        .sort()
        .map((name) => `${sha(files[name])}  ${name}`)
        .join('\n')}\n`;
    const stagedSums = sumsOf(staged);
    /**
     * The step run on a download of the artifact. `change` leaves the directory as a job of the run could have left the artifact
     * in the store; `recorded` is the output of stage-release that the step is handed, which no job can change, and which is the
     * sha256 of the SHA256SUMS that stage-release wrote unless the case says otherwise.
     */
    const run = (
      change: (dir: string) => void = () => undefined,
      recorded: string = sha(stagedSums),
    ): ShellResult =>
      inScratch((dir) => {
        const assets = join(dir, 'release-assets');
        mkdirSync(assets);
        for (const [name, bytes] of Object.entries(staged))
          writeFileSync(join(assets, name), bytes);
        writeFileSync(join(assets, 'SHA256SUMS'), stagedSums);
        change(assets);
        return runWithStandIns(script, assets, [], { SUMS_SHA256: recorded });
      });

    // The artifact as stage-release uploaded it: every file is checked, nothing is printed to stderr, and the step goes on.
    const clean = run();
    expect([clean.status, clean.stderr]).toEqual([0, '']);
    for (const name of names) expect(clean.stdout).toContain(`${name}: OK`);

    // A job of the run replaced the artifact with files of its own and a SHA256SUMS that it wrote for them. Every file agrees with
    // that SHA256SUMS, and only the output of stage-release tells the two apart.
    const forged = { ...staged, [names[0]]: 'other bytes' };
    const replaced = run((dir) => {
      writeFileSync(join(dir, names[0]), forged[names[0]]);
      writeFileSync(join(dir, 'SHA256SUMS'), sumsOf(forged));
    });
    expect(replaced.status).toBe(1);
    expect(replaced.stderr).toContain('The SHA256SUMS that was downloaded has the sha256');
    expect(replaced.stderr).toContain(
      'it was replaced in the store of the run. Nothing is released.',
    );
    // Nothing of the replacement was read as good: no file was checked.
    expect(replaced.stdout).toBe('');

    // Each case changes the artifact or the recorded digest, and stops the step with the message it names.
    const nameOnly = (dir: string, name: string, bytes = 'x'): void =>
      writeFileSync(join(dir, name), bytes);
    const refusals: [string, (dir: string) => void, string | undefined, string, string?][] = [
      [
        'a listed file replaced, SHA256SUMS as it was',
        (dir) => nameOnly(dir, names[1], 'other bytes'),
        undefined,
        'A downloaded file is not the one that SHA256SUMS lists.',
        `${names[1]}: FAILED`,
      ],
      [
        'a file added that SHA256SUMS does not list, with the SHA256SUMS that was recorded',
        (dir) => nameOnly(dir, 'extra.whl'),
        undefined,
        'are not the files that SHA256SUMS lists',
        '< extra.whl',
      ],
      [
        'a hidden file added',
        (dir) => nameOnly(dir, '.hidden'),
        undefined,
        'are not the files that SHA256SUMS lists',
        '< .hidden',
      ],
      [
        'a listed file lost',
        (dir) => rmSync(join(dir, names[2])),
        undefined,
        'are not the files that SHA256SUMS lists',
        `> ${names[2]}`,
      ],
      [
        'a directory in the artifact',
        (dir) => mkdirSync(join(dir, 'sub')),
        undefined,
        'hold an entry that is no regular file: ./sub',
      ],
      [
        'a link in the artifact',
        (dir) => symlinkSync(join(dir, names[0]), join(dir, 'link.whl')),
        undefined,
        'hold an entry that is no regular file: ./link.whl',
      ],
      [
        'no SHA256SUMS in the artifact',
        (dir) => rmSync(join(dir, 'SHA256SUMS')),
        undefined,
        'hold no SHA256SUMS file',
      ],
      [
        'a SHA256SUMS that is a link to a file with the recorded bytes',
        (dir) => {
          nameOnly(dir, 'sums-elsewhere', stagedSums);
          rmSync(join(dir, 'SHA256SUMS'));
          symlinkSync(join(dir, 'sums-elsewhere'), join(dir, 'SHA256SUMS'));
        },
        undefined,
        'hold no SHA256SUMS file',
      ],
      [
        'no output of stage-release',
        () => undefined,
        '',
        'stage-release handed on no sha256 of SHA256SUMS',
      ],
      [
        'an output of stage-release that is no sha256',
        () => undefined,
        'not a digest',
        'stage-release handed on no sha256 of SHA256SUMS',
      ],
      [
        'an output of 63 digits',
        () => undefined,
        sha(stagedSums).slice(1),
        'stage-release handed on no sha256 of SHA256SUMS',
      ],
      [
        'an output in capitals',
        () => undefined,
        sha(stagedSums).toUpperCase(),
        'stage-release handed on no sha256 of SHA256SUMS',
      ],
      [
        'the output of another build of the same files',
        () => undefined,
        sha(`${stagedSums}\n`),
        'The SHA256SUMS that was downloaded has the sha256',
      ],
    ];
    for (const [what, change, recorded, message, listing] of refusals) {
      const result = run(change, recorded);
      expect([what, result.status]).toEqual([what, 1]);
      expect([what, result.stderr]).toEqual([what, expect.stringContaining(message)]);
      expect([what, result.stderr]).toEqual([
        what,
        expect.stringContaining('Nothing is released.'),
      ]);
      if (listing !== undefined) {
        expect([what, result.stdout]).toEqual([what, expect.stringContaining(listing)]);
      }
    }
  });

  test('clash names the staged files that are attached already, by whole name and not as a pattern', () => {
    inScratch((dir) => {
      for (const name of ['a.tgz', 'a.whl', 'SHA256SUMS', 'a+b.jar']) {
        writeFileSync(join(dir, name), name);
      }
      const run = (attached: string): ShellResult =>
        runShell(`attached="$1"\n${clash}\nclash`, dir, [attached]);
      const named = (attached: string): string[] => {
        const result = run(attached);
        expect(result.status).toBe(0);
        return result.stdout.split('\n').filter((line) => line !== '');
      };
      expect(named('')).toEqual([]);
      expect(named('a.tgz\nSHA256SUMS')).toEqual(['SHA256SUMS', 'a.tgz']);
      expect(named('a.tgz\na.whl\nSHA256SUMS\na+b.jar')).toEqual([
        'SHA256SUMS',
        'a+b.jar',
        'a.tgz',
        'a.whl',
      ]);
      // A prefix of a name, a name with more after it, a pattern that would match one and a spelling with a space are no match.
      for (const attached of [
        'a',
        'a.tgz.sig',
        'xa.tgz',
        'a.tg.',
        'a.*',
        'a.t',
        ' a.tgz',
        'a.tgz ',
      ]) {
        expect([attached, named(attached)]).toEqual([attached, []]);
      }
    });
  });

  test('stray names the attached files that were not staged, by whole name and not as a pattern', () => {
    inScratch((dir) => {
      for (const name of ['a.tgz', 'SHA256SUMS']) writeFileSync(join(dir, name), name);
      const run = (attached: string): ShellResult =>
        runShell(`attached="$1"\n${stray}\nstray`, dir, [attached]);
      const named = (attached: string): string[] => {
        const result = run(attached);
        expect(result.status).toBe(0);
        return result.stdout.split('\n').filter((line) => line !== '');
      };
      expect(named('')).toEqual([]);
      expect(named('a.tgz\nSHA256SUMS')).toEqual([]);
      expect(named('a.tgz\nnotes.txt')).toEqual(['notes.txt']);
      expect(named('notes.txt\na.tgz\nSHA256SUMS\nother.sig')).toEqual(['notes.txt', 'other.sig']);
      // A prefix of a staged name, a name with more after it, a pattern that would match one, a spelling with a space and the
      // names of a directory are no staged name: each is a stray.
      for (const attached of [
        'a',
        'a.tgz.sig',
        'xa.tgz',
        'a.*',
        '*',
        ' a.tgz',
        'a.tgz ',
        '.',
        '..',
      ]) {
        expect([attached, named(attached)]).toEqual([attached, [attached]]);
      }
    });
  });

  // Every message of the release step that sends the owner to delete files from the draft says the other way as well: delete the whole
  // draft and re-run the failed jobs of this run, which fills it again with every file. A message that names the files alone leaves
  // the owner to find out which of them to delete, and to wonder whether the others are the staged ones.
  test('every message of the release step that tells the owner to delete files from the draft also tells the owner to delete the whole draft and re-run the failed jobs of this run (planted control)', () => {
    const wholeDraft = 'or deletes the whole draft, and re-runs the failed jobs of this run';
    const telling = (script: string): string[] =>
      script
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => /\bowner deletes (?:the files?|those files)\b/i.test(line));
    const withoutWholeDraft = (script: string): string[] =>
      telling(script).filter((message) => !message.includes(wholeDraft));
    // Five messages tell the owner to delete files: one for a file that an upload left half there, one for a file that this build did
    // not stage, one for a changed file before anything is uploaded, and two for the last read of the draft (a changed file, an added one).
    expect(telling(releaseScript)).toHaveLength(5);
    expect(withoutWholeDraft(releaseScript)).toEqual([]);
    // The reader finds a message that names the files alone, and one that names the whole draft with no re-run (planted control).
    expect(
      withoutWholeDraft(releaseScript.replace(', or deletes the whole draft,', '')),
    ).toHaveLength(1);
    expect(
      withoutWholeDraft(
        releaseScript.replace(
          'or deletes the whole draft, and re-runs the failed jobs of this run',
          'or deletes the whole draft',
        ),
      ),
    ).toHaveLength(1);
    // The messages that already send the owner to the draft as a whole are no message of this kind.
    expect(telling('echo "The owner deletes the draft releases that are not meant."')).toEqual([]);
  });

  // The rows that name a higher published release are the defensive case: verify-tag takes only a commit from the history of the
  // default branch, so a stable tag below a published one is no way of releasing an older line, and the option only keeps such a tag
  // from taking the Latest label (the comment of flags_for and RELEASE.md say so, and the test below holds the comment).
  test.each([
    ['v1.0.0', '', '--latest'],
    ['v1.0.1', 'v1.1.0\nv1.0.0', '--latest=false'],
    ['v1.10.0', 'v1.9.0\nv1.2.0', '--latest'],
    ['v2.0.0', 'v10.0.0', '--latest=false'],
    ['v1.0.0', 'v1.0.0', '--latest'],
    ['v1.0.0', 'v1.2.0-rc.1', '--latest'],
    ['v1.1.0-rc.1', 'v1.0.0', '--prerelease'],
    ['v1.0.0-rc.1', '', '--prerelease'],
  ])('flags_for %s among %j is %s', (tag, others, expected) => {
    inScratch((dir) => {
      const result = runShell(`${flagsFor}\nflags_for "$1" "$2"`, dir, [tag, others]);
      expect([result.status, result.stdout]).toEqual([0, `${expected}\n`]);
    });
  });

  test('the comment above flags_for says that a stable tag below a published one is a defensive case, and names the page that says no older line is released', () => {
    // The block of comment lines that stands directly above `flags_for() {`, and no other comment of the script: a phrase that
    // stands in the comment of another function, or in a comment far from this one, is none of it (planted control below).
    const isFlagsFor = (line: string): boolean => /^\s*flags_for\(\) \{$/.test(line);
    const comment = commentAbove(releaseScript, isFlagsFor);
    const phrases = [
      'The second case is defensive',
      'verify-tag takes only a commit from the history of the default branch',
      'no way of releasing an older line (RELEASE.md, "After a release is published")',
      'the branch only keeps such a tag from taking the Latest label',
    ];
    for (const phrase of phrases) {
      expect([phrase, comment.includes(phrase)]).toEqual([phrase, true]);
    }
    // The comment starts at its own first line: it holds the sentence that opens it, and not the comment of the function above.
    expect(comment.startsWith('flags_for TAG OTHERS prints the one option')).toBe(true);
    expect(comment).not.toContain('stray prints the attached names');
    // Planted: a comment that holds the phrases but stands above another function is not found, a blank line ends the block, the
    // phrases moved to a comment elsewhere in the script are not the comment above the function, and a script with no function of
    // the name gives no comment.
    const phraseBlock = phrases.map((phrase) => `# ${phrase}`).join('\n');
    expect(
      commentAbove(`${phraseBlock}\nother() {\n  :\n}\nflags_for() {\n  :\n}\n`, isFlagsFor),
    ).toBe('');
    expect(commentAbove(`${phraseBlock}\n\nflags_for() {\n  :\n}\n`, isFlagsFor)).toBe('');
    expect(
      commentAbove(
        `${phraseBlock}\n# flags_for says nothing of it.\nflags_for() {\n  :\n}\n`,
        isFlagsFor,
      ),
    ).toContain(phrases[0]);
    expect(commentAbove(`# one\n\n# two\nflags_for() {\n  :\n}\n`, isFlagsFor)).toBe('two');
    expect(commentAbove('stray() {\n  :\n}\n', isFlagsFor)).toBe('');
  });

  /** A release as the stand-in gh shows it to the release step. */
  interface Planted {
    /** True for a draft, false for a published release. */
    readonly draft: boolean;
    /** The assets attached to it, name to bytes. */
    readonly attached: Record<string, string>;
    /** The notes it holds. */
    readonly notes?: string;
    /** Names of attached assets that are in the state `open`: an upload that GitHub did not finish. */
    readonly open?: string[];
  }
  /** What happens to a release between two reads of it. */
  interface Changes {
    /** Names attached as anyone with write access could attach them. */
    readonly extra?: string[];
    /** Staged names taken off. */
    readonly gone?: string[];
    /** Names whose file is swapped for another file of the same name and size, which GitHub gives an id of its own. */
    readonly swapped?: string[];
  }
  /** What happens to the release while the job runs, and what GitHub says of it once it is published. */
  interface Later {
    /** Changes to the draft after the checks at the start of the job, seen by the last read before the edit. */
    readonly before?: Changes & { readonly published?: boolean };
    /**
     * Changes to the release after the edit, seen by the reads that follow it: whether it is still a draft (`draft` for every
     * read, or `drafts` for each read in turn, the last value repeating), and the value of its `immutable` field in each read
     * (the last value repeats; `true` when the test plants nothing).
     */
    readonly after?: Changes & {
      readonly draft?: boolean;
      readonly drafts?: boolean[];
      readonly immutable?: unknown[];
    };
    /** The commit that the tag names from the edit that publishes on, when the tag moves after the last read before it. */
    readonly tagAfter?: string;
    /**
     * A name whose upload GitHub answers with an error, how many times in a row it does, and the body of the answer, which gh
     * prints on standard output as it does for any call that fails (none by default).
     */
    readonly uploadFails?: {
      readonly name: string;
      readonly times: number;
      readonly body?: string;
    };
    /**
     * A call that GitHub answers with an error: the pattern that the words of the call match, as the stand-in logs them, how many
     * calls that match it are answered first (`skip`, none by default), and how many of the calls that match it after those fail
     * (`times`, one by default). The calls after those are answered as the stand-in answers them, so a step that tries a call
     * again can recover, and a `times` that the tries of the step cannot outlast is a failure that lasts. gh prints its error on
     * standard error and exits with 1, as it does for any call that fails. The failure is for the calls that an arm of the
     * stand-in answers: a call that none of them answers is refused as it is, whatever pattern it matches.
     */
    readonly failCall?: {
      readonly match: string;
      readonly skip?: number;
      readonly times?: number;
    };
    /**
     * Set by a test of the stand-in itself, which plants a call that no arm answers and reads how the run ends: the run
     * returns, whatever the step did with the refusal. Any other run throws for such a call, wherever the step makes it. Only a
     * script that the test plants may set it: `run` throws for the step as written with it, so that a test of the step cannot
     * read a refused call as one more way for the step to end.
     */
    readonly unmodeled?: boolean;
    /**
     * The release as each read after a failed upload shows it, in order, the last one repeating: the files attached by then, and
     * the names among them that are in the state `open`.
     */
    readonly afterFailure?: {
      readonly files: Record<string, string>;
      readonly draft?: boolean;
      readonly open?: string[];
    }[];
    /** The address for uploads that GitHub gives for the release, when it is not the one of this repository. */
    readonly uploadUrl?: string;
    /** The answer to the creation of the draft, as the stand-in prints it, when it is not a draft with the id 900. */
    readonly createdAs?: string;
    /** Names of which GitHub reports no sha256. */
    readonly undigested?: string[];
    /** Releases of the same tag besides the planted one, each a draft (true) or a published release (false). */
    readonly twins?: boolean[];
    /** The tag, when it is not v1.0.0, and the tags of the published stable releases beside it. */
    readonly tag?: string;
    readonly others?: string[];
  }

  /**
   * What the tests of the release step of github-release share: the step as written, the stand-in gh that it runs against, the
   * runner of one planted release, the readers of the calls that the stand-in logged, and the files of two builds. Every test
   * makes its own, so none relies on the runs of another. The real node and awk read what the stand-in prints.
   */
  const releaseStepHarness = () => {
    const script = stepRun(release.jobs['github-release'], RELEASE_STEP);
    const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
    /** The files of one build, name to bytes, and the SHA256SUMS that lists them: the adapter's two files among the rest. */
    const build = (seed: string): Record<string, string> => {
      const files: Record<string, string> = {
        'cfq-core-1.0.0.tgz': `${seed}: npm`,
        'cfq_core-1.0.0-py3-none-any.whl': `${seed}: wheel`,
        'cfq_sqlalchemy-1.0.0-py3-none-any.whl': `${seed}: adapter wheel`,
        'cfq_sqlalchemy-1.0.0.tar.gz': `${seed}: adapter sdist`,
      };
      const sums = Object.entries(files)
        .map(([name, bytes]) => `${sha256(bytes)}  ${name}\n`)
        .join('');
      return { ...files, SHA256SUMS: sums };
    };
    /** The commit the job was told was built, and the commit the tag names when the test plants no other. */
    const built = 'a'.repeat(40);
    // The stand-in gh logs its arguments and answers the calls the step makes: the list of the releases of the repository (the
    // planted ones), the release by its id (the nth read has the nth planted answer, and the last answer repeats), the commit the
    // tag names (the one the test plants), the download of an asset by its id (the bytes the test planted for it), the creation of
    // the draft, which keeps its notes file and answers with the planted draft and its id, an upload by the address of the
    // release, which answers with an error for the name and the number of times that the test plants, and the edit that
    // publishes, which keeps the notes it is given as the notes of the release, as GitHub does. The stand-in picks the arm of a
    // call first, and an arm takes the whole shape of its call: the read of a release by its id is the word api and the path
    // with the id, digits only, and nothing after it. A call that no arm takes is refused: the stand-in names it on standard
    // error, writes it to a file of its own (the call stays in the log of the calls as well) and exits with the status 2. That
    // exit ends the run only for a call made in the shell of the step: in a `$(...)` or a pipeline it ends that subshell alone,
    // and a step may handle the failure and go on. So `run` throws for any call in that file, whatever the step did and the
    // status it ended with, so that a step cannot go on as if GitHub had answered a call that the tests do not model. A failure
    // that a test plants (failCall) is put into a call once its arm is picked, so it reaches the calls that an arm answers and no
    // other. sleep is logged, and waits for nothing. The step's own node and awk read what the stand-in prints.
    const standIn = [
      'sleep() {',
      '  printf "sleep %s\\n" "$*" >> "$STUB_CALLS"',
      '}',
      'refuse() {',
      '  echo "gh: the stand-in has no arm for the call: $*" >&2',
      '  printf "%s\\n" "$*" >> "${STUB_REFUSED:?}"',
      '  exit 2',
      '}',
      'inject() {',
      '  local hits=0 last line',
      '  if [ -z "${STUB_FAIL_MATCH:-}" ]; then return 0; fi',
      '  while IFS= read -r line; do',
      '    case "$line" in',
      '      ${STUB_FAIL_MATCH}) hits=$((hits + 1)) ;;',
      '    esac',
      '  done < "$STUB_CALLS"',
      '  last=$((${STUB_FAIL_SKIP:-0} + ${STUB_FAIL_MATCH_TIMES:-1}))',
      '  if [ "$hits" -gt "${STUB_FAIL_SKIP:-0}" ] && [ "$hits" -le "$last" ]; then',
      '    echo "gh: HTTP 500 (injected failure)" >&2',
      '    return 1',
      '  fi',
      '}',
      'gh() {',
      '  local arg count total name',
      '  printf "%s\\n" "$*" >> "$STUB_CALLS"',
      '  case "$*" in',
      '    "api --paginate "*)',
      '      inject || return 1',
      '      cat -- "${STUB_DIR:?}/releases.tsv"',
      '      ;;',
      '    "api repos/octo/repo/releases/"[0-9]*)',
      '      [[ "$#" -eq 2 && "$2" =~ ^repos/octo/repo/releases/[0-9]+$ ]] || refuse "$@"',
      '      inject || return 1',
      '      count="$(grep -c "^api repos/octo/repo/releases/[0-9]" "$STUB_CALLS")"',
      '      total="$(ls "${STUB_DIR:?}"/get-*.json | wc -l)"',
      '      if [ "$count" -gt "$total" ]; then count="$total"; fi',
      '      cat -- "${STUB_DIR:?}/get-$count.json"',
      '      ;;',
      '    "api -H Accept: application/octet-stream "*)',
      '      inject || return 1',
      '      cat -- "${STUB_DIR:?}/asset-${4##*/}"',
      '      ;;',
      '    "api --method PATCH "*)',
      '      inject || return 1',
      '      for arg in "$@"; do',
      '        case "$arg" in body=@*) cp -- "${arg#body=@}" "${STUB_DIR:?}/body.md" ;; esac',
      '      done',
      '      echo "{}"',
      '      ;;',
      '    "api --method POST repos/octo/repo/releases "*)',
      '      inject || return 1',
      '      for arg in "$@"; do',
      '        case "$arg" in body=@*) cp -- "${arg#body=@}" "${STUB_DIR:?}/body.md" ;; esac',
      '      done',
      '      cat -- "${STUB_DIR:?}/created.json"',
      '      ;;',
      '    "api --method POST -H Content-Type: application/octet-stream "*)',
      '      inject || return 1',
      '      name="${*: -1}"',
      '      name="${name##*[?]name=}"',
      '      count="$(grep -c -F -- "?name=${name}" "$STUB_CALLS")"',
      '      if [ "${STUB_FAIL_NAME:-}" = "${name}" ] && [ "$count" -le "${STUB_FAIL_TIMES:-0}" ]; then',
      '        if [ -n "${STUB_FAIL_BODY:-}" ]; then echo "${STUB_FAIL_BODY}"; fi',
      '        echo "gh: HTTP 502 (https://uploads.github.com)" >&2',
      '        return 1',
      '      fi',
      '      echo "{}"',
      '      ;;',
      '    "api "*"/commits/refs/tags/"*)',
      '      inject || return 1',
      '      if [ -n "${STUB_TAG_AFTER:-}" ] && grep -q "^api --method PATCH " "$STUB_CALLS"; then',
      '        echo "$STUB_TAG_AFTER"',
      '      else',
      '        echo "${STUB_TAG_SHA:?}"',
      '      fi',
      '      ;;',
      '    *)',
      '      refuse "$@"',
      '      ;;',
      '  esac',
      '}',
    ];
    // `text` is what runs against the stand-in: the step as written, unless a test plants a script of its own to show what the
    // stand-in does with a call. The run throws for a call that the stand-in refused, unless the test sets `unmodeled`, which
    // only a script of its own may do: the step as written never runs with it.
    const run = (
      staged: Record<string, string>,
      planted: Planted | undefined,
      tagNow = built,
      later: Later = {},
      text = script,
    ): { result: ShellResult; calls: string[]; summary: string; notes: string | undefined } =>
      inScratch((dir) => {
        if (later.unmodeled === true && text === script) {
          throw new Error(
            'the release step as written runs with unmodeled set, which turns off the refusal of a call that no arm answers',
          );
        }
        const stagedDir = join(dir, 'release-assets');
        const stub = join(dir, 'planted');
        mkdirSync(stagedDir);
        mkdirSync(stub);
        for (const [name, bytes] of Object.entries(staged)) {
          writeFileSync(join(stagedDir, name), bytes);
        }
        const tag = later.tag ?? 'v1.0.0';
        // An asset keeps the id it was first given, and a file swapped for another has an id of its own.
        const ids = new Map<string, number>();
        const idOf = (key: string): number => {
          const known = ids.get(key);
          if (known !== undefined) return known;
          const id = 100 + ids.size;
          ids.set(key, id);
          return id;
        };
        /** One read of the release: the assets as the API gives them, with the bytes of each kept for a download by its id. */
        const uploadUrl =
          later.uploadUrl ??
          'https://uploads.github.com/repos/octo/repo/releases/900/assets{?name,label}';
        const readOf = (
          draft: boolean,
          files: Record<string, string>,
          changes: Changes,
          immutable: unknown = true,
          open: string[] = [],
        ): string => {
          const swapped = changes.swapped ?? [];
          const listed = Object.entries(files)
            .filter(([name]) => !(changes.gone ?? []).includes(name))
            .map(([name, bytes]): [string, string] => [
              name,
              swapped.includes(name) ? bytes.replace(/^./, (c) => (c === 'X' ? 'Y' : 'X')) : bytes,
            ]);
          for (const name of changes.extra ?? []) listed.push([name, 'attached later']);
          const assets = listed.map(([name, bytes]) => {
            const id = idOf(swapped.includes(name) ? `${name} (swapped)` : name);
            writeFileSync(join(stub, `asset-${id}`), bytes);
            return {
              name,
              id,
              size: bytes.length,
              state: open.includes(name) ? 'open' : 'uploaded',
              digest: (later.undigested ?? []).includes(name) ? null : `sha256:${sha256(bytes)}`,
            };
          });
          return JSON.stringify({
            id: 900,
            tag_name: tag,
            draft,
            immutable,
            html_url: `https://example.test/${tag}`,
            upload_url: uploadUrl,
            assets,
          });
        };
        // The answer to the creation of the draft: a draft with no asset, and its id.
        writeFileSync(join(stub, 'created.json'), later.createdAs ?? readOf(true, {}, {}, false));
        // The reads in the order the step makes them: the release as it is planted; one for each failed upload, as the test plants
        // it; the draft just before the edit, with the files that the job attached, which are the staged files the planted draft
        // lacks (the planted ones stay as they are); and each read after the edit.
        const filled =
          planted === undefined || Object.keys(planted.attached).length === 0
            ? staged
            : { ...staged, ...planted.attached };
        const reads: string[] = [];
        if (planted !== undefined) {
          reads.push(readOf(planted.draft, planted.attached, {}, true, planted.open));
        }
        for (const failed of later.afterFailure ?? []) {
          reads.push(readOf(failed.draft !== false, failed.files, {}, false, failed.open));
        }
        const publishedAlready = planted !== undefined && !planted.draft;
        if (!publishedAlready) {
          const before = later.before ?? {};
          reads.push(readOf(before.published !== true, filled, before));
        }
        const after = later.after ?? {};
        const immutables = after.immutable ?? [true];
        const drafts = after.drafts ?? [after.draft === true];
        for (let index = 0; index < Math.max(immutables.length, drafts.length); index += 1) {
          reads.push(
            readOf(
              drafts[Math.min(index, drafts.length - 1)],
              publishedAlready ? planted.attached : filled,
              after,
              immutables[Math.min(index, immutables.length - 1)],
            ),
          );
        }
        reads.forEach((read, index) => {
          writeFileSync(join(stub, `get-${index + 1}.json`), read);
        });
        const rows = [
          ...(planted === undefined ? [] : [`900\t${planted.draft}\tfalse\t${tag}`]),
          ...(later.twins ?? []).map((draft, index) => `${901 + index}\t${draft}\tfalse\t${tag}`),
          ...(later.others ?? []).map((other, index) => `${800 + index}\tfalse\tfalse\t${other}`),
        ];
        writeFileSync(join(stub, 'releases.tsv'), rows.map((row) => `${row}\n`).join(''));
        if (planted?.notes !== undefined) writeFileSync(join(stub, 'body.md'), planted.notes);
        writeFileSync(join(dir, 'summary.txt'), '');
        const result = runWithStandIns(text, stagedDir, standIn, {
          TAG: tag,
          SHA: built,
          GH_REPO: 'octo/repo',
          RUNNER_TEMP: dir,
          GITHUB_STEP_SUMMARY: join(dir, 'summary.txt'),
          STUB_CALLS: join(dir, 'calls.txt'),
          STUB_REFUSED: join(dir, 'refused.txt'),
          STUB_DIR: stub,
          STUB_TAG_SHA: tagNow,
          STUB_TAG_AFTER: later.tagAfter ?? '',
          STUB_FAIL_NAME: later.uploadFails?.name ?? '',
          STUB_FAIL_TIMES: String(later.uploadFails?.times ?? 0),
          STUB_FAIL_BODY: later.uploadFails?.body ?? '',
          STUB_FAIL_MATCH: later.failCall?.match ?? '',
          STUB_FAIL_SKIP: String(later.failCall?.skip ?? 0),
          STUB_FAIL_MATCH_TIMES: String(later.failCall?.times ?? 1),
        });
        /** The lines of one of the files that the stand-in writes: the calls, and the calls that it refused. */
        const linesOf = (name: string): string[] =>
          existsSync(join(dir, name))
            ? readFileSync(join(dir, name), 'utf8')
                .split('\n')
                .filter((line) => line !== '')
            : [];
        const calls = linesOf('calls.txt');
        // A call that no arm answered is in the file of the refusals, and the run is read for it whatever the step did with the
        // refusal: `exit` ends a subshell alone, so a step may handle the failure and go on.
        const refused = linesOf('refused.txt');
        if (refused.length > 0 && later.unmodeled !== true) {
          const names = refused.map((call) => `gh ${call}`).join(', ');
          throw new Error(`the stand-in gh has no arm for ${names}`);
        }
        const notes = existsSync(join(stub, 'body.md'))
          ? readFileSync(join(stub, 'body.md'), 'utf8')
          : undefined;
        return { result, calls, summary: readFileSync(join(dir, 'summary.txt'), 'utf8'), notes };
      });
    /** The start of the call that makes the draft, and of each call that uploads one file to the release by its address. */
    const createPrefix = 'api --method POST repos/octo/repo/releases ';
    const uploadPrefix = 'api --method POST -H Content-Type: application/octet-stream ';
    /** The calls that change the release, by name: gh was asked to create it, to upload to it, or to publish it by its id. */
    const writes = (calls: string[]): string[] =>
      calls.flatMap((call) => {
        if (call.startsWith(createPrefix)) return ['create'];
        if (call.startsWith(uploadPrefix)) return ['upload'];
        if (call.startsWith('api --method PATCH ')) return ['publish'];
        return [];
      });
    /** The names that the job uploaded, in the order of the calls, those that failed included. */
    const uploaded = (calls: string[]): string[] =>
      calls
        .filter((call) => call.startsWith(uploadPrefix))
        .map((call) => call.slice(call.lastIndexOf('?name=') + '?name='.length));
    const staged = build('this build');
    const other = build('another build');
    /** What the job puts on the summary of the run (the file the stand-in gives it): the sha256 of the SHA256SUMS it uploaded or checked. */
    const summaryOf = (files: Record<string, string>): string =>
      `### Release v1.0.0\n\nsha256 of the SHA256SUMS file that was uploaded or checked: \`${sha256(files.SHA256SUMS)}\`\n`;
    /** The note of a run that found the release published already, when the attached SHA256SUMS is not the one it staged. */
    const differs =
      'The attached SHA256SUMS is not the one this run staged. If this workflow run published the release, the attached file was changed after that; if an earlier run published it, compare the attached file with the digest on the summary of that run.';
    /**
     * What a run that found the release published already puts on the summary: that it changed nothing, the digest of the
     * SHA256SUMS it staged and the digest of the one attached to the release, each in a paragraph of its own, and the note when
     * the two differ. The digest of the attached file alone would prove nothing, since it matches whatever is attached.
     */
    const foundPublished = (
      own: Record<string, string>,
      attached: Record<string, string>,
    ): string =>
      [
        '### Release v1.0.0',
        '',
        'This run found the release published already and changed nothing.',
        '',
        `sha256 of the SHA256SUMS file that this run staged: \`${sha256(own.SHA256SUMS)}\``,
        '',
        `sha256 of the SHA256SUMS file attached to the release: \`${sha256(attached.SHA256SUMS)}\``,
        ...(own.SHA256SUMS === attached.SHA256SUMS ? [] : ['', differs]),
        '',
      ].join('\n');
    const owner = 'Nothing is overwritten. The owner repairs a published release by hand.';
    /** The notes a run that uploads writes: the sentence about SHA256SUMS, then its own SHA256SUMS with each line indented. */
    const notesOf = (files: Record<string, string>): string =>
      [
        'Release v1.0.0.',
        '',
        'SHA256SUMS holds the sha256 of every other asset. Check the files you downloaded with "sha256sum -c --ignore-missing SHA256SUMS" in the directory that holds them.',
        '',
        ...files.SHA256SUMS.trimEnd()
          .split('\n')
          .map((line) => `    ${line}`),
        '',
      ].join('\n');
    /** The notes of a draft that an earlier run or a person left behind: for other files than these. */
    const foreign = 'Release v1.0.0.\n\nnotes for files that are not these\n';
    /** The edits that publish, and the downloads of an asset by its id, as the stand-in gh logged them. */
    const edits = (calls: string[]): string[] =>
      calls.filter((call) => call.startsWith('api --method PATCH '));
    const downloads = (calls: string[]): string[] =>
      calls.filter((call) => call.startsWith('api -H Accept: application/octet-stream '));
    /** The sleeps between two reads of the release, which wait for nothing here. */
    const sleeps = (calls: string[]): string[] => calls.filter((call) => call.startsWith('sleep '));
    /** The list of the releases the job reads to find the one of its tag, the release by its id, and the one read of the tag before the edit. */
    const listed =
      'api --paginate repos/octo/repo/releases?per_page=100 --jq .[] | [.id, .draft, .prerelease, .tag_name] | @tsv';
    const read = 'api repos/octo/repo/releases/900';
    const tagRead = 'api repos/octo/repo/commits/refs/tags/v1.0.0 --jq .sha';
    /** The edit that publishes, by id, with the tag, the title and the notes of the run, and the options of a stable Latest release. */
    const titled =
      /^api --method PATCH repos\/octo\/repo\/releases\/900 -F draft=false -f tag_name=v1\.0\.0 -f name=v1\.0\.0 -F body=@\S+\/release-notes\.md -F prerelease=false -f make_latest=true$/;
    /** The call that makes the draft: through the API, with the tag, the commit that was built, the title, the notes and the kind. */
    const createCall =
      /^api --method POST repos\/octo\/repo\/releases -F draft=true -f tag_name=v1\.0\.0 -f target_commitish=a{40} -f name=v1\.0\.0 -F body=@\S+\/release-notes\.md -F prerelease=false$/;
    /** How many times the job read the release by its id. */
    const readCount = (calls: string[]): number => calls.filter((call) => call === read).length;
    /** One word for each call that the stand-in logged, in the order of the calls, so that a test reads the order of the job's steps. */
    const shape = (calls: string[]): string[] =>
      calls.map((call) => {
        if (call === listed) return 'list';
        if (call === read) return 'read';
        if (call === tagRead) return 'tag';
        if (call.startsWith(createPrefix)) return 'create';
        if (call.startsWith(uploadPrefix)) return 'upload';
        if (call.startsWith('api --method PATCH ')) return 'publish';
        if (call.startsWith('api -H Accept: application/octet-stream ')) return 'download';
        return call;
      });
    /** The words for n uploads, one call for each file. */
    const uploadsOf = (n: number): string[] => Array<string>(n).fill('upload');
    const fileCount = Object.keys(staged).length;
    /** What a draft holds in the scenarios that plant a part of the staged files: one of them, and all but the adapter's two. */
    const one = { 'cfq-core-1.0.0.tgz': staged['cfq-core-1.0.0.tgz'] };
    const adapterNames = ['cfq_sqlalchemy-1.0.0-py3-none-any.whl', 'cfq_sqlalchemy-1.0.0.tar.gz'];
    const without = Object.fromEntries(
      Object.entries(staged).filter(([name]) => !adapterNames.includes(name)),
    );
    /** The file whose upload fails in the scenarios of a refused upload, the SHA256SUMS that goes up first, and one failure. */
    const failing = 'cfq-core-1.0.0.tgz';
    const sumsName = 'SHA256SUMS';
    const failedOnce = { name: failing, times: 1 };
    /** A commit other than the one that was built, for a tag that names it. */
    const moved = 'b'.repeat(40);
    /** The starts of a run that reach the last read of the draft before the edit: no release, an empty draft, a full one. */
    const drafts: [string, Planted | undefined][] = [
      ['no release yet', undefined],
      ['an empty draft', { draft: true, attached: {} }],
      ['a draft that holds every file', { draft: true, attached: staged }],
    ];

    return {
      adapterNames,
      built,
      createCall,
      differs,
      downloads,
      drafts,
      edits,
      failedOnce,
      failing,
      fileCount,
      foreign,
      foundPublished,
      moved,
      notesOf,
      one,
      other,
      owner,
      read,
      readCount,
      run,
      sha256,
      shape,
      sleeps,
      staged,
      summaryOf,
      sumsName,
      tagRead,
      titled,
      uploadPrefix,
      uploaded,
      uploadsOf,
      without,
      writes,
    };
  };

  test('the release step, with no release yet, makes the draft by the call that answers with its id, uploads each file to that id, publishes it by its id with the notes of this run, and reads the release and the tag again', () => {
    const {
      createCall,
      edits,
      fileCount,
      notesOf,
      run,
      sha256,
      shape,
      staged,
      summaryOf,
      titled,
      uploadPrefix,
      uploaded,
      uploadsOf,
    } = releaseStepHarness();
    // No release yet: the first run creates the draft with the call that answers with its id (no list of the releases is read
    // again), uploads each file to that id, reads the draft once more and then the tag, publishes the draft by its id with the
    // notes of this run, reads the release back, and reads the tag once more.
    const created = run(staged, undefined);
    expect([created.result.status, created.result.stderr]).toEqual([0, '']);
    expect(shape(created.calls)).toEqual([
      'list',
      'create',
      ...uploadsOf(fileCount),
      'read',
      'tag',
      'publish',
      'read',
      'tag',
    ]);
    expect(created.calls[1]).toMatch(createCall);
    // Each file goes up once, as its own call, to the upload address of the release 900, under its own name.
    expect(uploaded(created.calls)).toEqual(Object.keys(staged).sort());
    for (const call of created.calls.filter((each) => each.startsWith(uploadPrefix))) {
      const name = call.slice(call.lastIndexOf('?name=') + '?name='.length);
      expect(call).toBe(
        `${uploadPrefix}--input ${name} https://uploads.github.com/repos/octo/repo/releases/900/assets?name=${name}`,
      );
    }
    expect(created.summary).toBe(summaryOf(staged));
    expect(created.notes).toBe(notesOf(staged));
    expect(edits(created.calls)).toEqual([expect.stringMatching(titled)]);
    // The digest of the SHA256SUMS is in the log, and the job says that the release is immutable.
    expect(created.result.stdout).toContain(`SHA256SUMS: ${sha256(staged.SHA256SUMS)}\n`);
    expect(created.result.stdout).toContain(
      'The release v1.0.0 is immutable: https://example.test/v1.0.0',
    );
  });

  test('the release step fills a draft that holds none of the assets and publishes it with the notes of this run, not the notes the draft was left with', () => {
    const { edits, fileCount, foreign, notesOf, run, shape, staged, summaryOf, titled, uploadsOf } =
      releaseStepHarness();
    // A draft that holds none of the assets, because an earlier run stopped before it attached one, is filled and published. The
    // notes it was left with are for other files, so the edit sets the notes of this run, and the title.
    const refilled = run(staged, { draft: true, attached: {}, notes: foreign });
    expect([refilled.result.status, refilled.result.stderr]).toEqual([0, '']);
    expect(shape(refilled.calls)).toEqual([
      'list',
      'read',
      ...uploadsOf(fileCount),
      'read',
      'tag',
      'publish',
      'read',
      'tag',
    ]);
    expect(refilled.summary).toBe(summaryOf(staged));
    expect(refilled.notes).toBe(notesOf(staged));
    expect(edits(refilled.calls)).toEqual([expect.stringMatching(titled)]);
  });

  // A published release that holds none of the assets gets none: the job stops after it reads the release, before it writes
  // anything.
  const unrelated: [string, Record<string, string>][] = [
    ['no file', {}],
    ['a file that is none of the assets', { 'notes.txt': 'notes' }],
  ];
  test.each(unrelated)(
    'the release step stops on a published release that holds none of the assets (%s), after it reads the release',
    (_what, attached) => {
      const { owner, run, shape, staged } = releaseStepHarness();
      const stopped = run(staged, { draft: false, attached });
      expect(stopped.result.status).toBe(1);
      expect(stopped.result.stderr).toContain(
        `v1.0.0 is a published release, and none of the ${Object.keys(staged).length} assets of this build is attached to it.`,
      );
      expect(stopped.result.stderr).toContain(owner);
      expect(shape(stopped.calls)).toEqual(['list', 'read']);
      expect(stopped.summary).toBe('');
    },
  );

  test('the release step publishes a draft that holds every staged file without uploading, after it compares the files and reads the tag, with the notes of this run', () => {
    const { edits, foreign, notesOf, run, shape, staged, summaryOf, titled } = releaseStepHarness();
    // A draft that holds every asset, the files this run staged, is the draft of this build, as the draft of a failed run is when
    // its job is run again: nothing is uploaded, the attached files are compared with the staged ones, and the draft is published
    // after the draft and then the tag are read once more.
    const resumed = run(staged, { draft: true, attached: staged, notes: foreign });
    expect([resumed.result.status, resumed.result.stderr]).toEqual([0, '']);
    expect(resumed.result.stdout).toContain('Every asset is attached already');
    expect(shape(resumed.calls)).toEqual(['list', 'read', 'read', 'tag', 'publish', 'read', 'tag']);
    expect(resumed.summary).toBe(summaryOf(staged));
    // It publishes with the title and the notes of this run. The notes the draft was left with are for other files (an older
    // build's draft, refilled by this run, whose job failed before it published): this build's files must not go out under them,
    // so the edit sets the notes written from the SHA256SUMS this run staged, as it does on the upload path.
    expect(edits(resumed.calls)).toEqual([expect.stringMatching(titled)]);
    expect(resumed.notes).toBe(notesOf(staged));
  });

  test('the release step does not publish the draft of another build, whatever its files check against: every file of it differs from the staged one', () => {
    const { other, run, sha256, shape, staged, writes } = releaseStepHarness();
    // A draft of another build holds files that check out against their own SHA256SUMS. It is not published under this run's
    // tag, whatever its files check against: every file of it differs from the staged one, SHA256SUMS among them.
    const another = run(staged, { draft: true, attached: other });
    expect(another.result.status).toBe(1);
    expect(another.result.stderr).toContain(
      'The draft release of v1.0.0 holds files that are not the ones this build staged: ',
    );
    expect(another.result.stderr).toContain(
      `SHA256SUMS (sha256 ${sha256(other.SHA256SUMS)} instead of ${sha256(staged.SHA256SUMS)})`,
    );
    expect(another.result.stderr).toContain(
      'This job never replaces or deletes a file: the owner deletes the files that differ or were not staged from the draft, or deletes the whole draft, and re-runs the failed jobs of this run, which uploads the files that the draft lacks. A new run builds the files again, so it needs the draft deleted first.',
    );
    // The comparison of the last read stops the job before the tag is read.
    expect(shape(another.calls)).toEqual(['list', 'read', 'read']);
    expect(writes(another.calls)).toEqual([]);
    expect(another.summary).toBe('');
  });

  test('the release step does not publish a draft that holds a file changed under the staged SHA256SUMS: the size is the first thing that differs', () => {
    const { run, staged, writes } = releaseStepHarness();
    // The staged SHA256SUMS over a file that was changed is no draft of this build either; the size is the first thing that
    // differs.
    const altered = run(staged, {
      draft: true,
      attached: { ...staged, 'cfq-core-1.0.0.tgz': 'changed' },
    });
    expect(altered.result.status).toBe(1);
    expect(altered.result.stderr).toContain(
      `cfq-core-1.0.0.tgz (size 7 instead of ${staged['cfq-core-1.0.0.tgz'].length})`,
    );
    expect(writes(altered.calls)).toEqual([]);
    expect(altered.summary).toBe('');
  });

  test('the release step changes nothing on a published release, compares its files with its own SHA256SUMS, puts both digests on the summary, and stops on a changed file', () => {
    const { differs, foundPublished, other, run, sha256, shape, staged, writes } =
      releaseStepHarness();
    // A published release is not compared with this run's build, which may be a new one: its own files are compared with its
    // own SHA256SUMS, nothing is written, and the digest of its SHA256SUMS is handed on beside the digest of the one this run
    // staged, with a note that the two differ: the digest of whatever is attached is no reference for it. A changed file stops
    // the job.
    const kept = run(staged, { draft: false, attached: other });
    expect([kept.result.status, kept.result.stderr]).toEqual([0, '']);
    expect(writes(kept.calls)).toEqual([]);
    expect(kept.summary).toBe(foundPublished(staged, other));
    expect(kept.result.stdout).toContain(`SHA256SUMS: ${sha256(staged.SHA256SUMS)}\n`);
    expect(kept.result.stdout).toContain(
      `SHA256SUMS attached to the published release: ${sha256(other.SHA256SUMS)}\n`,
    );
    expect(kept.result.stdout).toContain(`${differs}\n`);
    // Nothing is published, so the release is not read for a last check before an edit and the tag is not read before one: its
    // SHA256SUMS is downloaded by its id, the release is read back like any release the job ends on, and the tag is read after
    // that, as it is on every path.
    expect(shape(kept.calls)).toEqual(['list', 'read', 'download', 'read', 'tag']);
    for (const name of ['cfq_core-1.0.0-py3-none-any.whl', 'cfq_sqlalchemy-1.0.0.tar.gz']) {
      const tampered = run(staged, { draft: false, attached: { ...other, [name]: 'changed' } });
      expect([name, tampered.result.status]).toEqual([name, 1]);
      expect(tampered.result.stderr).toContain(
        'The release v1.0.0 is published, and the files it holds are not the files that its attached SHA256SUMS lists.',
      );
      expect(tampered.result.stderr).toContain(
        `It holds files that differ from the ones expected: ${name} (sha256 `,
      );
      // The digests of the staged SHA256SUMS and of the one that was read are on record before the release is read back and
      // compared.
      expect([name, tampered.summary]).toEqual([name, foundPublished(staged, other)]);
    }
  });

  test('the release step stops on a published release that holds only some of the staged names, the adapter files counted with the rest, and writes nothing', () => {
    const { fileCount, one, owner, run, shape, staged, without } = releaseStepHarness();
    // Only some of the names attached to a published release: the job stops after it reads the release, and nothing is changed.
    const some = run(staged, { draft: false, attached: one });
    expect(some.result.status).toBe(1);
    expect(some.result.stderr).toContain(
      `1 of the ${fileCount} assets are attached to v1.0.0 already: cfq-core-1.0.0.tgz`,
    );
    expect(some.result.stderr).toContain(owner);
    expect(shape(some.calls)).toEqual(['list', 'read']);
    expect(some.summary).toBe('');
    // The adapter's two files count with the rest: a published release that holds the other files and not these is neither
    // complete nor empty, so the job stops after it reads the release.
    const short = run(staged, { draft: false, attached: without });
    expect(short.result.status).toBe(1);
    expect(short.result.stderr).toContain(
      `${Object.keys(without).length} of the ${fileCount} assets are attached to v1.0.0 already:`,
    );
    expect(shape(short.calls)).toEqual(['list', 'read']);
  });

  test('the release step completes a draft that holds only some of the staged files: it compares them first, uploads only the names the draft lacks, each to the release by its id, and publishes with the notes of this run', () => {
    const {
      adapterNames,
      edits,
      fileCount,
      foreign,
      notesOf,
      one,
      run,
      shape,
      staged,
      summaryOf,
      titled,
      uploaded,
      uploadsOf,
      without,
    } = releaseStepHarness();
    // A draft that holds only some of the staged files, as staged, because the run before stopped part of the way through the
    // upload, is completed: the files it holds are compared with the staged ones before anything is uploaded, only the names it
    // lacks are uploaded, each to the release by its id, and the draft is published with the notes of this run.
    const partial = run(staged, { draft: true, attached: one, notes: foreign });
    expect([partial.result.status, partial.result.stderr]).toEqual([0, '']);
    expect(uploaded(partial.calls)).toEqual(
      Object.keys(staged)
        .filter((name) => name !== 'cfq-core-1.0.0.tgz')
        .sort(),
    );
    expect(shape(partial.calls)).toEqual([
      'list',
      'read',
      ...uploadsOf(fileCount - 1),
      'read',
      'tag',
      'publish',
      'read',
      'tag',
    ]);
    expect(partial.result.stdout).toContain(
      `1 of the ${fileCount} assets are attached to the draft already, as staged: cfq-core-1.0.0.tgz\n`,
    );
    expect(partial.summary).toBe(summaryOf(staged));
    expect(partial.notes).toBe(notesOf(staged));
    expect(edits(partial.calls)).toEqual([expect.stringMatching(titled)]);
    const completed = run(staged, { draft: true, attached: without });
    expect([completed.result.status, completed.result.stderr]).toEqual([0, '']);
    expect(uploaded(completed.calls)).toEqual(adapterNames);
    expect(shape(completed.calls)).toEqual([
      'list',
      'read',
      ...uploadsOf(adapterNames.length),
      'read',
      'tag',
      'publish',
      'read',
      'tag',
    ]);
    expect(completed.result.stdout).toContain(
      `The others are uploaded: ${adapterNames.join(' ')}\n`,
    );
  });

  test('the release step stops on a partial draft whose file has another size, has other bytes of the same size, or was not finished by GitHub, before it uploads anything', () => {
    const { one, run, sha256, shape, staged, writes } = releaseStepHarness();
    // The files that the partial draft holds must be the staged ones. A file with another size, or another sha256, or one that
    // GitHub did not finish (the state open), stops the job before anything is uploaded to the draft, and nothing is published.
    const sameSize = staged['cfq-core-1.0.0.tgz'].toUpperCase();
    expect([sameSize.length, sameSize === staged['cfq-core-1.0.0.tgz']]).toEqual([
      staged['cfq-core-1.0.0.tgz'].length,
      false,
    ]);
    const partialRefusals: [string, Planted, string][] = [
      [
        'a file of another size',
        { draft: true, attached: { 'cfq-core-1.0.0.tgz': 'changed' } },
        `cfq-core-1.0.0.tgz (size 7 instead of ${staged['cfq-core-1.0.0.tgz'].length})`,
      ],
      [
        'a file of the same size and other bytes',
        { draft: true, attached: { 'cfq-core-1.0.0.tgz': sameSize } },
        `cfq-core-1.0.0.tgz (sha256 ${sha256(sameSize)} instead of ${sha256(staged['cfq-core-1.0.0.tgz'])})`,
      ],
      [
        'a file that GitHub did not finish',
        { draft: true, attached: one, open: ['cfq-core-1.0.0.tgz'] },
        'cfq-core-1.0.0.tgz (not uploaded in full (state open))',
      ],
    ];
    for (const [what, planted, named] of partialRefusals) {
      const refused = run(staged, planted);
      expect([what, refused.result.status]).toEqual([what, 1]);
      expect(refused.result.stderr).toContain(
        `The draft release of v1.0.0 holds files that are not the ones this build staged: ${named}`,
      );
      expect(refused.result.stderr).toContain(
        'Nothing is uploaded or published. The owner deletes those files from the draft, or deletes the whole draft, and re-runs the failed jobs of this run, which uploads the files that the draft lacks. A new run builds the files again, so it needs the draft deleted first.',
      );
      expect([what, shape(refused.calls), writes(refused.calls), refused.summary]).toEqual([
        what,
        ['list', 'read'],
        [],
        '',
      ]);
    }
  });

  test('the release step reads the release after an upload that GitHub refused, and sends the file once more only when it is not attached, so the second attempt is the only retry', () => {
    const {
      built,
      failedOnce,
      failing,
      fileCount,
      run,
      shape,
      staged,
      summaryOf,
      sumsName,
      uploaded,
      uploadsOf,
    } = releaseStepHarness();
    // An upload that GitHub answers with an error is not sent blindly a second time, and not given up on at once either: the
    // reply can be lost after the file is stored. The job reads the release again by its id, and a file that is not attached is
    // sent once more, so the second attempt is the only retry. The sequence is: SHA256SUMS, then the failing file, the read of
    // the release, and the rest of the files in order.
    const retried = run(staged, undefined, built, {
      uploadFails: failedOnce,
      afterFailure: [{ files: {} }],
    });
    expect([retried.result.status, retried.result.stderr]).toEqual([
      0,
      'gh: HTTP 502 (https://uploads.github.com)\n',
    ]);
    expect(uploaded(retried.calls)).toEqual([
      sumsName,
      failing,
      failing,
      ...Object.keys(staged)
        .filter((name) => name !== sumsName && name !== failing)
        .sort(),
    ]);
    expect(shape(retried.calls)).toEqual([
      'list',
      'create',
      'upload',
      'upload',
      'sleep 5',
      'read',
      ...uploadsOf(fileCount - 1),
      'read',
      'tag',
      'publish',
      'read',
      'tag',
    ]);
    expect(retried.summary).toBe(summaryOf(staged));
  });

  test('the release step counts a file as uploaded when the refused upload left it stored in full on the draft, sends nothing a second time, and goes on to the comparison of the files', () => {
    const { built, failedOnce, failing, fileCount, run, shape, staged, uploaded, uploadsOf } =
      releaseStepHarness();
    // The file may be there in full all the same: the job says so, sends nothing a second time and goes on to the comparison of
    // the files, which would stop it if the file were another one.
    const stored = run(staged, undefined, built, {
      uploadFails: failedOnce,
      afterFailure: [{ files: { [failing]: staged[failing] } }],
    });
    expect([stored.result.status, stored.result.stderr]).toEqual([
      0,
      'gh: HTTP 502 (https://uploads.github.com)\n',
    ]);
    expect(stored.result.stdout).toContain(
      `The upload of ${failing} was answered with an error, and the draft holds the file in full.\n`,
    );
    expect(uploaded(stored.calls).filter((name) => name === failing)).toEqual([failing]);
    expect(shape(stored.calls)).toEqual([
      'list',
      'create',
      'upload',
      'upload',
      'sleep 5',
      'read',
      ...uploadsOf(fileCount - 2),
      'read',
      'tag',
      'publish',
      'read',
      'tag',
    ]);
  });

  test('the release step stops, with nothing published, on a file that a refused upload left in any other state than uploaded', () => {
    const { built, failedOnce, failing, run, shape, staged, writes } = releaseStepHarness();
    // A file that GitHub holds in any other state than uploaded stops the job, with nothing published, since it can neither be
    // counted as attached nor be uploaded again under the same name.
    const halfStored = run(staged, undefined, built, {
      uploadFails: failedOnce,
      afterFailure: [{ files: { [failing]: staged[failing] }, open: [failing] }],
    });
    expect(halfStored.result.status).toBe(1);
    expect(halfStored.result.stderr).toContain(
      `The upload of ${failing} failed and left it in the state open on the draft release of v1.0.0. Nothing is published. The owner deletes the file from the draft, or deletes the whole draft, and re-runs the failed jobs of this run. A new run builds the files again, so it needs the draft deleted first.`,
    );
    expect(shape(halfStored.calls)).toEqual([
      'list',
      'create',
      'upload',
      'upload',
      'sleep 5',
      'read',
    ]);
    expect([writes(halfStored.calls).includes('publish'), halfStored.summary]).toEqual([false, '']);
  });

  test('the release step stops after the second error of an upload, and reads the release only once, between the two attempts', () => {
    const { built, failing, run, shape, staged, sumsName, uploaded, writes } = releaseStepHarness();
    // A second error stops the job after the second attempt, and it reads the release only once, between the two.
    const failedTwice = run(staged, undefined, built, {
      uploadFails: { name: failing, times: 2 },
      afterFailure: [{ files: {} }],
    });
    expect(failedTwice.result.status).toBe(1);
    expect(failedTwice.result.stderr).toContain(
      `The upload of ${failing} to the draft release of v1.0.0 failed twice. Nothing is published. The owner re-runs the failed jobs of this run, which uploads the files that the draft lacks. A new run builds the files again, so it needs the draft deleted first.`,
    );
    expect(uploaded(failedTwice.calls)).toEqual([sumsName, failing, failing]);
    expect(shape(failedTwice.calls)).toEqual([
      'list',
      'create',
      'upload',
      'upload',
      'sleep 5',
      'read',
      'upload',
    ]);
    expect([writes(failedTwice.calls).includes('publish'), failedTwice.summary]).toEqual([
      false,
      '',
    ]);
  });

  test('the release step uploads nothing more when the release is no draft any more at the read after an upload error', () => {
    const { built, failedOnce, failing, run, shape, staged } = releaseStepHarness();
    // A release that is no draft any more when the job reads it after the error gets no second upload.
    const noDraft = run(staged, undefined, built, {
      uploadFails: failedOnce,
      afterFailure: [{ files: {}, draft: false }],
    });
    expect(noDraft.result.status).toBe(1);
    expect(noDraft.result.stderr).toContain(
      `The upload of ${failing} failed, and the release v1.0.0 is no draft any more, so this job uploads nothing to it.`,
    );
    expect(shape(noDraft.calls)).toEqual(['list', 'create', 'upload', 'upload', 'sleep 5', 'read']);
  });

  test('the release step shows the body of a refused upload after each refused call, and pauses once, for five seconds, before it reads the release', () => {
    const { built, failedOnce, failing, run, staged } = releaseStepHarness();
    // GitHub answers a refused upload with a body that names the reason, and gh prints it on standard output, which the job sends
    // to a file. The job shows the body in the log after each refused call, the second included, so that a reason such as
    // already_exists is there to read, and it pauses once, for five seconds, before it reads the release. A refusal with no body
    // leaves the line of gh alone in the log, as the first case above shows (planted control).
    const refusal =
      '{"message":"Validation Failed","errors":[{"resource":"ReleaseAsset","code":"already_exists","field":"name"}]}';
    const shownBody = `GitHub answered the upload of ${failing} with:\n${refusal}\n\n`;
    const explained = run(staged, undefined, built, {
      uploadFails: { ...failedOnce, body: refusal },
      afterFailure: [{ files: {} }],
    });
    expect([explained.result.status, explained.result.stderr]).toEqual([
      0,
      `gh: HTTP 502 (https://uploads.github.com)\n${shownBody}`,
    ]);
    expect(explained.calls.filter((call) => call.startsWith('sleep'))).toEqual(['sleep 5']);
    const explainedTwice = run(staged, undefined, built, {
      uploadFails: { name: failing, times: 2, body: refusal },
      afterFailure: [{ files: {} }],
    });
    expect(explainedTwice.result.status).toBe(1);
    expect(explainedTwice.result.stderr.split(shownBody)).toHaveLength(3);
    expect(explainedTwice.calls.filter((call) => call.startsWith('sleep'))).toEqual(['sleep 5']);
  });

  // The files go to the address that GitHub gives for the release, and the token of the job goes nowhere else: an address that
  // is not on uploads.github.com, one with another scheme, one for another release, and one with a path after the assets all
  // stop the job after the draft is made and before the first upload. A draft that was found, not made, is held to the same.
  const addresses: [string, string][] = [
    ['another host', 'https://uploads.example.test/repos/octo/repo/releases/900/assets'],
    ['another scheme', 'http://uploads.github.com/repos/octo/repo/releases/900/assets'],
    ['another release', 'https://uploads.github.com/repos/octo/repo/releases/901/assets'],
    [
      'a path after the assets',
      'https://uploads.github.com/repos/octo/repo/releases/900/assets/more',
    ],
    [
      'a host that only starts alike',
      'https://uploads.github.com@evil.example/repos/octo/repo/releases/900/assets',
    ],
    ['no address', ''],
  ];
  test.each(addresses)(
    'the release step stops, before the first upload, on an address for uploads that is no address on uploads.github.com for the release (%s)',
    (what, address) => {
      const { built, run, staged, writes } = releaseStepHarness();
      for (const planted of [undefined, { draft: true, attached: {} }]) {
        const refused = run(staged, planted, built, { uploadUrl: `${address}{?name,label}` });
        const where = [what, planted === undefined ? 'made' : 'found'];
        expect([...where, refused.result.status]).toEqual([...where, 1]);
        expect(refused.result.stderr).toContain(
          `GitHub gave '${address}' as the address for uploads to the release 900 of v1.0.0, which is no address on uploads.github.com for that release. Nothing is uploaded.`,
        );
        expect([...where, writes(refused.calls)]).toEqual([
          ...where,
          planted === undefined ? ['create'] : [],
        ]);
        expect([...where, refused.summary]).toEqual([...where, '']);
      }
    },
  );

  // The answer to the creation names the release by its id and says that it is a draft: an answer with no id, or with an id
  // that is no number, one that says the release is published, and one that does not say either way all stop the job before
  // anything is uploaded, since no later call could name the release.
  const creations: [string, string, string][] = [
    [
      'an id that is no number',
      JSON.stringify({ id: 'abc', draft: true }),
      'GitHub did not answer the creation of the release of v1.0.0 with the id of a release.',
    ],
    [
      'no id',
      JSON.stringify({ draft: true }),
      'GitHub did not answer the creation of the release of v1.0.0 with the id of a release.',
    ],
    [
      'a release that is published',
      JSON.stringify({ id: 900, draft: false }),
      'GitHub made the release 900 of v1.0.0 and does not say that it is a draft.',
    ],
    [
      'no word on whether it is a draft',
      JSON.stringify({ id: 900 }),
      'GitHub does not say whether the release 900 of v1.0.0 is a draft.',
    ],
  ];
  test.each(creations)(
    'the release step stops, before anything is uploaded, on an answer to the creation that names no release by a number or does not say that it is a draft (%s)',
    (what, createdAs, message) => {
      const { built, run, staged, writes } = releaseStepHarness();
      const refused = run(staged, undefined, built, { createdAs });
      expect([what, refused.result.status]).toEqual([what, 1]);
      expect(refused.result.stderr).toContain(message);
      expect([what, writes(refused.calls), refused.summary]).toEqual([what, ['create'], '']);
    },
  );

  test('the release step never publishes a draft that holds a file this build did not stage, whichever of its staged names are attached, and leaves a published release that holds one alone', () => {
    const { foundPublished, run, shape, staged, writes } = releaseStepHarness();
    // A draft that holds a file this build did not stage is never published, on whichever path its staged names would have
    // taken: none of them attached, all of them, or some. Nothing is created, uploaded or edited, and nothing is written to the
    // summary of the run.
    const notes = { 'notes.txt': 'notes' };
    for (const attached of [
      notes,
      { ...staged, ...notes },
      { 'cfq-core-1.0.0.tgz': staged['cfq-core-1.0.0.tgz'], ...notes },
    ]) {
      const refused = run(staged, { draft: true, attached });
      expect([Object.keys(attached), refused.result.status]).toEqual([Object.keys(attached), 1]);
      expect(refused.result.stderr).toContain(
        'The draft release of v1.0.0 holds files that this build did not stage: notes.txt',
      );
      expect(refused.result.stderr).toContain(
        'Nothing is published. The owner deletes those files from the draft, or deletes the whole draft, and re-runs the failed jobs of this run. A new run builds the files again, so it needs the draft deleted first.',
      );
      expect(shape(refused.calls)).toEqual(['list', 'read']);
      expect(refused.summary).toBe('');
    }
    // A second version of the adapter's wheel on a draft is a file that this build did not stage, like any other.
    const older = run(staged, {
      draft: true,
      attached: { ...staged, 'cfq_sqlalchemy-0.9.0-py3-none-any.whl': 'old' },
    });
    expect(older.result.status).toBe(1);
    expect(older.result.stderr).toContain(
      'holds files that this build did not stage: cfq_sqlalchemy-0.9.0-py3-none-any.whl',
    );
    expect(shape(older.calls)).toEqual(['list', 'read']);
    // A published release is out of reach of that stop: it keeps the files it was published with, whatever they are, and the
    // job only checks the ones SHA256SUMS lists.
    const extra = run(staged, { draft: false, attached: { ...staged, ...notes } });
    expect([extra.result.status, extra.result.stderr]).toEqual([0, '']);
    expect(writes(extra.calls)).toEqual([]);
    // The attached SHA256SUMS is the staged one here, so the two digests are the same and no note is made of it.
    expect(extra.summary).toBe(foundPublished(staged, staged));
    expect(extra.result.stdout).not.toContain('is not the one this run staged');
  });

  test('the release step stops on a published release whose SHA256SUMS lists other names than the staged ones, and names the difference before it writes anything', () => {
    const { run, sha256, staged, writes } = releaseStepHarness();
    // The names that the attached SHA256SUMS lists must be the staged names. A published release whose SHA256SUMS lists a file this
    // build did not stage, or leaves out one that it staged, stops the job with a message of its own that names the difference
    // (the diff, with the side each name is on), before anything is written or put on record.
    const withSums = (...lines: string[]): Record<string, string> => ({
      ...staged,
      SHA256SUMS: lines.join(''),
    });
    const stagedLines = staged.SHA256SUMS.split('\n')
      .filter((line) => line !== '')
      .map((line) => `${line}\n`);
    const otherNames: [string, Record<string, string>, string][] = [
      [
        'a name that the attached SHA256SUMS lists and this build did not stage',
        withSums(...stagedLines, `${sha256('x')}  cfq-extra-1.0.0.whl\n`),
        '> cfq-extra-1.0.0.whl',
      ],
      [
        'a staged name that the attached SHA256SUMS leaves out',
        withSums(...stagedLines.slice(1)),
        `< ${stagedLines[0].slice(66).trimEnd()}`,
      ],
    ];
    for (const [what, attached, listing] of otherNames) {
      const refused = run(staged, { draft: false, attached });
      expect([what, refused.result.status]).toEqual([what, 1]);
      expect(refused.result.stderr).toContain(
        'The SHA256SUMS attached to the published release of v1.0.0 lists other files than this build staged (< is staged only, > is listed only). Nothing is changed.',
      );
      expect([what, refused.result.stdout]).toEqual([what, expect.stringContaining(listing)]);
      expect([what, writes(refused.calls), refused.summary]).toEqual([what, [], '']);
    }
  });

  test('the release step stops with the draft unpublished when the tag names another commit than the one that was built, on every path that is about to publish', () => {
    const { built, drafts, moved, run, staged, tagRead, writes } = releaseStepHarness();
    // A tag that names another commit than the one that was built, when the job is about to publish, stops it with the draft
    // unpublished: on the upload path (the files were just attached) and on the path of a draft that held every file already.
    // The edit is never made, and nothing is written to the summary.
    for (const [what, planted] of drafts) {
      const stopped = run(staged, planted, moved);
      expect([what, stopped.result.status]).toEqual([what, 1]);
      expect(stopped.result.stderr).toContain(
        `The tag v1.0.0 names ${moved} now, but ${built} was built. The draft release is not published.`,
      );
      expect(stopped.result.stderr).toContain(
        'The owner deletes the draft release and runs the workflow again.',
      );
      expect([what, writes(stopped.calls).includes('publish')]).toEqual([what, false]);
      // The read of the tag is the last call the job makes.
      expect([what, stopped.calls.slice(-1)]).toEqual([what, [tagRead]]);
      expect([what, stopped.summary]).toEqual([what, '']);
    }
  });

  test('the release step fails with the release published, and never says that it is immutable, when the tag moves after the last read before the edit', () => {
    const { built, drafts, moved, run, shape, staged, summaryOf, writes } = releaseStepHarness();
    // A tag that moves after the last read before the edit is locked on the commit it names once the release is published. The
    // read of the tag after the edit finds it, on the upload path and on the path of a draft that held every file already: the
    // job fails, says that the release is published, and never says that it is immutable. The digest of the SHA256SUMS is on
    // record, since it is written before the release is read back.
    for (const [what, planted] of drafts) {
      const lateMove = run(staged, planted, built, { tagAfter: moved });
      expect([what, lateMove.result.status]).toEqual([what, 1]);
      expect(lateMove.result.stderr).toContain(
        `The tag v1.0.0 names ${moved} now, but ${built} was built, and the release v1.0.0 is published.`,
      );
      expect(lateMove.result.stderr).toContain(
        `With release immutability on, the tag of the release is locked on ${moved}. RELEASE.md says what the owner does: the next version replaces this release.`,
      );
      expect([what, writes(lateMove.calls).includes('publish')]).toEqual([what, true]);
      expect([what, shape(lateMove.calls).slice(-1)]).toEqual([what, ['tag']]);
      expect([what, lateMove.result.stdout.includes('is immutable')]).toEqual([what, false]);
      expect([what, lateMove.summary]).toEqual([what, summaryOf(staged)]);
    }
  });

  test('the release step holds a published release that it only reads to the same rule for its tag, writes nothing, and keeps both digests on record', () => {
    const { built, foundPublished, moved, other, run, shape, staged, writes } =
      releaseStepHarness();
    // A published release that this run only reads is held to the same rule: its tag must name the commit that was built, and the
    // read after the read-back finds that it does not. Nothing is written, and both digests are on record.
    const movedPublished = run(staged, { draft: false, attached: other }, moved);
    expect(movedPublished.result.status).toBe(1);
    expect(movedPublished.result.stderr).toContain(
      `The tag v1.0.0 names ${moved} now, but ${built} was built, and the release v1.0.0 is published.`,
    );
    expect(writes(movedPublished.calls)).toEqual([]);
    expect(shape(movedPublished.calls)).toEqual(['list', 'read', 'download', 'read', 'tag']);
    expect(movedPublished.summary).toBe(foundPublished(staged, other));
    expect(movedPublished.result.stdout).not.toContain('is immutable');
  });

  test('the release step stops on a file attached to the draft while the job ran, which the last read of the draft before the edit finds, and never reads the tag after it', () => {
    const { built, drafts, read, run, staged, tagRead, writes } = releaseStepHarness();
    // A file attached to the draft while the job ran, after the check for strays, is caught by the last read of the draft before
    // the edit: on the upload path, and on the path of a draft that held every file already. The edit is never made and nothing
    // is written to the summary. A name that only contains a staged name is another file.
    for (const [what, planted] of drafts) {
      for (const name of ['notes.txt', 'cfq-core-1.0.0.tgz.bak']) {
        const added = run(staged, planted, built, { before: { extra: [name] } });
        expect([what, name, added.result.status]).toEqual([what, name, 1]);
        expect(added.result.stderr).toContain(
          `The draft release of v1.0.0 now holds files that this build did not stage: ${name}`,
        );
        // A file that was added can be taken off the draft, and the failed jobs of this run re-run: the draft keeps the files that
        // this run staged, so the re-run needs no new build.
        expect(added.result.stderr).toContain(
          'Nothing is published. The owner deletes those files from the draft, or deletes the whole draft, and re-runs the failed jobs of this run. A new run builds the files again, so it needs the draft deleted first.',
        );
        expect([what, name, writes(added.calls).includes('publish')]).toEqual([what, name, false]);
        // The last read of the draft is the last call the job makes: the tag is read after the comparison, so a stop on a file
        // never reads it.
        expect([what, name, added.calls.slice(-1)]).toEqual([what, name, [read]]);
        expect([what, name, added.calls.includes(tagRead)]).toEqual([what, name, false]);
        expect([what, name, added.summary]).toEqual([what, name, '']);
      }
    }
  });

  test('the release step stops on a staged file that is gone when it reads the draft again, and asks nothing of the draft but a re-run of the failed jobs', () => {
    const { built, drafts, run, staged, writes } = releaseStepHarness();
    for (const [what, planted] of drafts) {
      // A staged file that is gone when the job reads the draft again stops it as well. The draft is not given up for that: a run
      // that is started again finds the draft holding some of the staged files, compares them with the staged ones and uploads the
      // files that it lacks, so the closing line says that and asks nothing of the draft.
      const lost = run(staged, planted, built, {
        before: { gone: ['cfq_sqlalchemy-1.0.0.tar.gz'] },
      });
      expect([what, lost.result.status]).toEqual([what, 1]);
      expect(lost.result.stderr).toContain(
        'The draft release of v1.0.0 no longer holds files that this build staged: cfq_sqlalchemy-1.0.0.tar.gz',
      );
      expect(lost.result.stderr).toContain(
        'Nothing is published. The owner re-runs the failed jobs of this run, which uploads the files that the draft lacks. A new run builds the files again, so it needs the draft deleted first.',
      );
      expect(lost.result.stderr).not.toContain('or those files from it');
      expect(lost.result.stderr).not.toContain('never replaces or deletes');
      expect([what, writes(lost.calls).includes('publish'), lost.summary]).toEqual([
        what,
        false,
        '',
      ]);
    }
  });

  test('the release step says both when it finds a file added and another lost, and gives the closing line of the added file', () => {
    const { built, drafts, run, staged } = releaseStepHarness();
    for (const [what, planted] of drafts) {
      // A run that finds a file added and another lost says both, and the closing line is the one of the added file: that file
      // comes off the draft first, and a run that is started after that uploads the lost one.
      const both = run(staged, planted, built, {
        before: { extra: ['notes.txt'], gone: ['cfq-core-1.0.0.tgz'] },
      });
      expect([what, both.result.status]).toEqual([what, 1]);
      expect(both.result.stderr).toContain(
        'now holds files that this build did not stage: notes.txt',
      );
      expect(both.result.stderr).toContain(
        'no longer holds files that this build staged: cfq-core-1.0.0.tgz',
      );
      expect(both.result.stderr).toContain(
        'Nothing is published. The owner deletes those files from the draft, or deletes the whole draft, and re-runs the failed jobs of this run. A new run builds the files again, so it needs the draft deleted first.',
      );
      expect(both.result.stderr).not.toContain('never replaces or deletes');
    }
  });

  test('the release step stops on a file swapped for another of the same name and size, SHA256SUMS included, before the draft is published', () => {
    const { built, drafts, run, sha256, staged, writes } = releaseStepHarness();
    for (const [what, planted] of drafts) {
      // A file swapped for another of the same name and size is none of the staged files: the names and the sizes agree, and the
      // sha256 that GitHub reports does not. SHA256SUMS is swapped the same way, with digests that its files do not have. The
      // closing line says that the job replaces and deletes nothing, and that the files that differ come off the draft.
      for (const name of ['cfq-core-1.0.0.tgz', 'SHA256SUMS']) {
        const swapped = run(staged, planted, built, { before: { swapped: [name] } });
        expect([what, name, swapped.result.status]).toEqual([what, name, 1]);
        expect(swapped.result.stderr).toContain(
          `holds files that are not the ones this build staged: ${name} (sha256 `,
        );
        expect(swapped.result.stderr).toContain(`instead of ${sha256(staged[name])})`);
        expect(swapped.result.stderr).toContain(
          'Nothing is published. This job never replaces or deletes a file: the owner deletes the files that differ or were not staged from the draft, or deletes the whole draft, and re-runs the failed jobs of this run, which uploads the files that the draft lacks. A new run builds the files again, so it needs the draft deleted first.',
        );
        expect([what, name, writes(swapped.calls).includes('publish')]).toEqual([
          what,
          name,
          false,
        ]);
        expect([what, name, swapped.summary]).toEqual([what, name, '']);
      }
    }
  });

  test('the release step downloads an asset that GitHub reports no sha256 for and hashes it, and stops when what it hashes is not the staged file', () => {
    const { built, downloads, fileCount, run, shape, staged, uploadsOf, writes } =
      releaseStepHarness();
    // GitHub reports no sha256 for an asset: the job downloads that asset by its id and hashes it, once before the edit and once
    // when the release is read back, and what it hashes is the staged file, or the job stops.
    const undigested = run(staged, undefined, built, { undigested: ['cfq-core-1.0.0.tgz'] });
    expect([undigested.result.status, undigested.result.stderr]).toEqual([0, '']);
    expect(shape(undigested.calls)).toEqual([
      'list',
      'create',
      ...uploadsOf(fileCount),
      'read',
      'download',
      'tag',
      'publish',
      'read',
      'download',
      'tag',
    ]);
    const unseen = run(staged, undefined, built, {
      undigested: ['cfq-core-1.0.0.tgz'],
      before: { swapped: ['cfq-core-1.0.0.tgz'] },
    });
    expect(unseen.result.status).toBe(1);
    expect(unseen.result.stderr).toContain('cfq-core-1.0.0.tgz (sha256 ');
    expect(writes(unseen.calls)).toEqual(['create', ...uploadsOf(fileCount)]);
    expect(downloads(unseen.calls)).toHaveLength(1);
  });

  test('the release step stops before it writes anything, and names the ids, when GitHub lists a second release of the tag, a draft or a published one', () => {
    const { built, run, shape, staged, writes } = releaseStepHarness();
    // A second release of the tag, a draft or a published one, makes the tag name two releases: the job stops before it writes
    // anything, and names the ids.
    const twinned = run(staged, { draft: true, attached: {} }, built, { twins: [true] });
    expect(twinned.result.status).toBe(1);
    expect(twinned.result.stderr).toContain(
      'GitHub lists 2 releases of v1.0.0 (ids: 900 901). Nothing is changed.',
    );
    expect(twinned.result.stderr).toContain(
      'The owner deletes the draft releases that are not meant and re-runs the failed jobs of this run. A new run builds the files again, so it needs every draft of the tag deleted first.',
    );
    expect([shape(twinned.calls), twinned.summary]).toEqual([['list'], '']);
    const twinless = run(staged, undefined, built, { twins: [true, false] });
    expect(twinless.result.status).toBe(1);
    expect(twinless.result.stderr).toContain(
      'GitHub lists 2 releases of v1.0.0 (ids: 901 902). Nothing is changed.',
    );
    expect(writes(twinless.calls)).toEqual([]);
  });

  test('the release step does not publish again a draft that someone else published between the first read and the last', () => {
    const { built, run, staged, writes } = releaseStepHarness();
    // A draft that someone else published between the first read and the last is not published again.
    const taken = run(staged, { draft: true, attached: staged }, built, {
      before: { published: true },
    });
    expect(taken.result.status).toBe(1);
    expect(taken.result.stderr).toContain(
      'The release v1.0.0 is no draft any more, so this job does not publish it.',
    );
    expect([writes(taken.calls), taken.summary]).toEqual([[], '']);
  });

  test('the release step stops on an asset whose name holds a character that could pass for the end of a field, before anything is compared', () => {
    const { run, shape, staged } = releaseStepHarness();
    // An asset whose name holds a character that could pass for the end of a field stops the job before anything is compared.
    const odd = run(staged, { draft: true, attached: { 'notes txt': 'notes' } });
    expect(odd.result.status).toBe(1);
    expect(odd.result.stderr).toContain(
      'The release holds an asset with a name that this job does not handle: "notes txt"',
    );
    expect(shape(odd.calls)).toEqual(['list', 'read']);
  });

  // The options of the release follow its tag: a pre-release tag makes a pre-release that is never the Latest release, a
  // stable tag is the Latest release unless a higher stable release is published. The draft is made with the pre-release
  // field only, since a draft cannot be the Latest release, and the edit that publishes carries both fields.
  const kinds: [string, string[], string, string][] = [
    ['v1.0.0', [], '-F prerelease=false', '-F prerelease=false -f make_latest=true'],
    ['v1.0.1', ['v1.1.0'], '-F prerelease=false', '-F prerelease=false -f make_latest=false'],
    ['v1.1.0-rc.1', ['v1.0.0'], '-F prerelease=true', '-F prerelease=true -f make_latest=false'],
  ];
  test.each(kinds)(
    'the release step makes the options of the release follow its tag: the draft carries the pre-release field, the edit both fields (%s)',
    (tag, others, opening, fields) => {
      const { built, edits, run, shape, staged } = releaseStepHarness();
      const kind = run(staged, undefined, built, { tag, others });
      expect([tag, kind.result.status, kind.result.stderr]).toEqual([tag, 0, '']);
      expect([tag, shape(kind.calls)[1], kind.calls[1].endsWith(` ${opening}`)]).toEqual([
        tag,
        'create',
        true,
      ]);
      expect([tag, kind.calls[1]]).toEqual([tag, expect.stringContaining(`-f tag_name=${tag} `)]);
      expect([tag, edits(kind.calls)[0].endsWith(` ${fields}`)]).toEqual([tag, true]);
    },
  );

  // The release is published, and GitHub must call it immutable: anything else fails the job after the edit, with the release
  // left published, the digest of the SHA256SUMS on record, and a message that says why a second run of the job does not help.
  // GitHub is asked up to five times, five seconds apart, before the job gives up. That holds for a release the job published
  // and for one it only read. Each row is the value of the field and how the message prints it.
  const unlocked: [unknown, string][] = [
    [false, 'false'],
    [null, ''],
    ['', ''],
    ['True', 'True'],
    ['yes', 'yes'],
    [1, '1'],
  ];
  test.each(unlocked)(
    'the release step fails after the edit unless GitHub reports the release as immutable, with the release left published and the digest on record (immutable: %j)',
    (immutable, shown) => {
      const { built, foundPublished, other, readCount, run, sleeps, staged, summaryOf, writes } =
        releaseStepHarness();
      const after = { immutable: [immutable] };
      const mutable = run(staged, { draft: true, attached: staged }, built, { after });
      expect([shown, mutable.result.status]).toEqual([shown, 1]);
      expect(mutable.result.stderr).toContain(
        `The release v1.0.0 is published, but GitHub does not report it as immutable (immutable: ${shown}).`,
      );
      expect(mutable.result.stderr).toContain(
        'Release immutability applies only to releases that are published after it is switched on. Switching it on now does not lock v1.0.0, and running this job again reads the same release and fails the same way.',
      );
      expect(mutable.result.stderr).toContain(
        'RELEASE.md says what the owner does to make an immutable release of v1.0.0.',
      );
      expect([shown, writes(mutable.calls)]).toEqual([shown, ['publish']]);
      expect([shown, sleeps(mutable.calls)]).toEqual([shown, Array<string>(4).fill('sleep 5')]);
      // The first read, the last read before the edit, and five reads after it.
      expect([shown, readCount(mutable.calls)]).toEqual([shown, 7]);
      // The digest was put on record before GitHub was asked, so a release that stays mutable has it.
      expect([shown, mutable.summary]).toEqual([shown, summaryOf(staged)]);
      const only = run(staged, { draft: false, attached: other }, built, { after });
      expect([shown, only.result.status]).toEqual([shown, 1]);
      expect([shown, writes(only.calls)]).toEqual([shown, []]);
      expect([shown, only.summary]).toEqual([shown, foundPublished(staged, other)]);
    },
  );

  test('the release step goes on once GitHub reports the release as immutable at a later read, five seconds after the one before', () => {
    const { built, readCount, run, sleeps, staged } = releaseStepHarness();
    // GitHub can take a moment to report a release as immutable after the edit: the job reads it again, five seconds later, and
    // goes on once it says so.
    const slow = run(staged, { draft: true, attached: staged }, built, {
      after: { immutable: [false, null, true] },
    });
    expect([slow.result.status, slow.result.stderr]).toEqual([0, '']);
    expect(sleeps(slow.calls)).toEqual(['sleep 5', 'sleep 5']);
    expect(readCount(slow.calls)).toBe(5);
    expect(slow.result.stdout).toContain('The release v1.0.0 is immutable');
  });

  test('the release step fails, with the digest on record, on a file swapped for another of the same name and size between the last read and the edit', () => {
    const { built, run, sha256, staged, summaryOf, writes } = releaseStepHarness();
    // A file swapped for another of the same name and size between the last read and the edit is published, and locked: the
    // read after the edit compares the files again, so the job fails and names the file. The digest of the staged SHA256SUMS
    // is on record, and the job does not say the release is immutable.
    for (const name of ['cfq-core-1.0.0.tgz', 'SHA256SUMS']) {
      const after = { swapped: [name] };
      const swappedAfter = run(staged, { draft: true, attached: staged }, built, { after });
      expect([name, swappedAfter.result.status]).toEqual([name, 1]);
      expect(swappedAfter.result.stderr).toContain(
        'The release v1.0.0 is published, and the files it holds are not the files that this build staged.',
      );
      expect(swappedAfter.result.stderr).toContain(
        `It holds files that differ from the ones expected: ${name} (sha256 `,
      );
      expect(swappedAfter.result.stderr).toContain(`instead of ${sha256(staged[name])})`);
      expect([name, writes(swappedAfter.calls)]).toEqual([name, ['publish']]);
      expect([name, swappedAfter.summary]).toEqual([name, summaryOf(staged)]);
      expect(swappedAfter.result.stdout).not.toContain('is immutable');
    }
  });

  test('the release step names a file that is added or gone after the edit, for the release that was just published', () => {
    const { built, run, staged } = releaseStepHarness();
    // A file that is added or gone after the edit is said the same way, for the release that was just published.
    const addedAfter = run(staged, { draft: true, attached: staged }, built, {
      after: { extra: ['notes.txt'], gone: ['cfq_core-1.0.0-py3-none-any.whl'] },
    });
    expect(addedAfter.result.status).toBe(1);
    expect(addedAfter.result.stderr).toContain('It holds files that were not expected: notes.txt');
    expect(addedAfter.result.stderr).toContain(
      'It does not hold files that were expected: cfq_core-1.0.0-py3-none-any.whl',
    );
  });

  test('the release step fails when the edit leaves the release a draft: it reads again five seconds later, gives up after five reads, and never reads the tag', () => {
    const { built, readCount, run, shape, sleeps, staged, summaryOf } = releaseStepHarness();
    // An edit that leaves the release a draft is not a publication. GitHub can show the release as a draft for a moment after the
    // edit, so a read that says draft counts as not yet, as one that does not say immutable does: the job reads again five
    // seconds later, and gives up after five reads. The tag is not read for a release that is not published.
    const stillDraft = run(staged, { draft: true, attached: staged }, built, {
      after: { draft: true },
    });
    expect(stillDraft.result.status).toBe(1);
    expect(stillDraft.result.stderr).toContain(
      'The release v1.0.0 is still a draft after the edit that publishes it.',
    );
    expect(sleeps(stillDraft.calls)).toEqual(Array<string>(4).fill('sleep 5'));
    expect(readCount(stillDraft.calls)).toBe(7);
    expect(shape(stillDraft.calls).slice(-1)).toEqual(['read']);
    expect(stillDraft.summary).toBe(summaryOf(staged));
  });

  test('the release step goes on, and says that the release is immutable, when the release shows as published at the second read', () => {
    const { built, readCount, run, sleeps, staged, summaryOf } = releaseStepHarness();
    // A release that shows as published at the second read is published: the job goes on, and says that it is immutable.
    const lateDraft = run(staged, { draft: true, attached: staged }, built, {
      after: { drafts: [true, false] },
    });
    expect([lateDraft.result.status, lateDraft.result.stderr]).toEqual([0, '']);
    expect(sleeps(lateDraft.calls)).toEqual(['sleep 5']);
    expect(readCount(lateDraft.calls)).toBe(4);
    expect(lateDraft.result.stdout).toContain('The release v1.0.0 is immutable');
    expect(lateDraft.summary).toBe(summaryOf(staged));
  });

  test('the release step stops, and publishes nothing before the edit, when GitHub fails a call, at each call that it makes', () => {
    const { built, other, run, shape, staged, summaryOf, writes } = releaseStepHarness();
    // gh exits with 1 for a call that fails, and the step runs with -e. A script that took the failure for an answer (a list that
    // cannot be read taken for "no release", a failed edit taken for a published release) would go on after the call that fails,
    // and the run would show it. Each row fails the nth call of one kind in a run that makes it, that one call (`times: 1`): the
    // step stops at it, so no call of that kind comes after it, and a failure that lasted would change no row. A row names the
    // calls the run made, the calls among them that change the release, and what the summary of the run holds: the digest of the
    // SHA256SUMS is on record once the edit is made, and not before.
    const full = { draft: true, attached: staged };
    const releaseRead = 'api repos/octo/repo/releases/900';
    const tagRead = 'api repos/octo/repo/commits/refs/tags/*';
    const afterEdit = ['list', 'read', 'read', 'tag', 'publish'];
    const rows: [
      string,
      Planted | undefined,
      NonNullable<Later['failCall']>,
      string[],
      string[],
      string,
    ][] = [
      [
        'the list of the releases',
        undefined,
        { match: 'api --paginate *', times: 1 },
        ['list'],
        [],
        '',
      ],
      [
        'the creation of the draft',
        undefined,
        { match: 'api --method POST repos/octo/repo/releases *', times: 1 },
        ['list', 'create'],
        ['create'],
        '',
      ],
      [
        'the first read of the release',
        full,
        { match: releaseRead, times: 1 },
        ['list', 'read'],
        [],
        '',
      ],
      [
        'the last read of the draft before the edit',
        full,
        { match: releaseRead, skip: 1, times: 1 },
        ['list', 'read', 'read'],
        [],
        '',
      ],
      [
        'the read of the tag before the edit',
        full,
        { match: tagRead, times: 1 },
        ['list', 'read', 'read', 'tag'],
        [],
        '',
      ],
      [
        'the edit that publishes',
        full,
        { match: 'api --method PATCH *', times: 1 },
        afterEdit,
        ['publish'],
        '',
      ],
      [
        'the read of the release after the edit',
        full,
        { match: releaseRead, skip: 2, times: 1 },
        [...afterEdit, 'read'],
        ['publish'],
        summaryOf(staged),
      ],
      [
        'the read of the tag after the edit',
        full,
        { match: tagRead, skip: 1, times: 1 },
        [...afterEdit, 'read', 'tag'],
        ['publish'],
        summaryOf(staged),
      ],
      [
        'the download of the SHA256SUMS of a published release',
        { draft: false, attached: other },
        { match: 'api -H Accept: application/octet-stream *', times: 1 },
        ['list', 'read', 'download'],
        [],
        '',
      ],
    ];
    for (const [what, planted, failCall, calls, wrote, summary] of rows) {
      const failed = run(staged, planted, built, { failCall });
      expect([what, failed.result.status]).toEqual([what, 1]);
      expect(failed.result.stderr).toContain('gh: HTTP 500 (injected failure)');
      expect([what, shape(failed.calls)]).toEqual([what, calls]);
      expect([what, writes(failed.calls)]).toEqual([what, wrote]);
      expect([what, failed.summary]).toEqual([what, summary]);
      expect([what, failed.result.stdout.includes('is immutable')]).toEqual([what, false]);
    }
  });

  test('the stand-in gh fails the calls that failCall names after skip, as many as times says, and answers the others as it does without it, so that a step that tries a call again can recover (planted script)', () => {
    const { built, run } = releaseStepHarness();
    // Three tries of one call, made the way a step that tries again would make them: what each one was answered, as one word.
    const tries =
      'for attempt in 1 2 3; do if gh api --method PATCH repos/octo/repo/releases/900 > /dev/null 2>&1; then echo ok; else echo failed; fi; done';
    const answers = (failCall: NonNullable<Later['failCall']>): string[] => {
      const planted = run({}, undefined, built, { failCall }, tries);
      expect([planted.result.status, planted.result.stderr]).toEqual([0, '']);
      expect(planted.calls).toHaveLength(3);
      return planted.result.stdout.trimEnd().split('\n');
    };
    const match = 'api --method PATCH *';
    expect(answers({ match, times: 1 })).toEqual(['failed', 'ok', 'ok']);
    expect(answers({ match, times: 2 })).toEqual(['failed', 'failed', 'ok']);
    expect(answers({ match, times: 3 })).toEqual(['failed', 'failed', 'failed']);
    expect(answers({ match, skip: 1, times: 1 })).toEqual(['ok', 'failed', 'ok']);
    expect(answers({ match, skip: 1, times: 2 })).toEqual(['ok', 'failed', 'failed']);
    // One call fails when the row says no more.
    expect(answers({ match })).toEqual(['failed', 'ok', 'ok']);
    expect(answers({ match, skip: 2 })).toEqual(['ok', 'ok', 'failed']);
    // A pattern that the calls do not match fails none of them.
    expect(answers({ match: 'api --method POST *', times: 3 })).toEqual(['ok', 'ok', 'ok']);
  });

  test('the stand-in gh stops a run that makes a call that none of its arms answers, and names the call on standard error (planted script)', () => {
    const { built, run } = releaseStepHarness();
    // A call that no arm answered used to get no answer and the status 0, so a step that made one went on as if GitHub had
    // answered it. These are calls that the release step never makes, and the spellings of one that it could make. The runs
    // here are read as they end (`unmodeled`); any other run throws for such a call, as the next test shows. The read of a
    // release by its id is the word api and the path with the id and nothing after it: a call that adds a method or a field
    // after the path, or a path after the id, begins as that read and is refused all the same.
    for (const call of [
      'release delete v1.0.0',
      'api --method DELETE repos/octo/repo/releases/900',
      'api -X DELETE repos/octo/repo/releases/900',
      'api repos/octo/repo/releases/latest',
      'api repos/octo/repo/releases/900 --method DELETE',
      'api repos/octo/repo/releases/900 -X PATCH -F draft=false',
      'api repos/octo/repo/releases/900/assets',
      'api repos/octo/repo/releases/900x',
    ]) {
      const stopped = run({}, undefined, built, { unmodeled: true }, `gh ${call}\necho went on`);
      expect([call, stopped.result.status]).toEqual([call, 2]);
      expect([call, stopped.result.stderr]).toEqual([call, expect.stringContaining(call)]);
      expect([call, stopped.result.stdout]).toEqual([call, '']);
      expect([call, stopped.calls]).toEqual([call, [call]]);
    }
    // The calls that an arm answers are still answered by it (planted control).
    for (const call of [
      'api --method PATCH repos/octo/repo/releases/900 -F draft=false',
      'api repos/octo/repo/commits/refs/tags/v1.0.0 --jq .sha',
      'api repos/octo/repo/releases/900',
    ]) {
      const answered = run({}, undefined, built, {}, `gh ${call}`);
      expect([call, answered.result.status, answered.result.stderr]).toEqual([call, 0, '']);
      expect([call, answered.calls]).toEqual([call, [call]]);
    }
  });

  test('the stand-in gh refuses a call that none of its arms answers before it fails the calls that failCall names, so that a planted failure that the call matches changes nothing (planted script)', () => {
    const { built, run } = releaseStepHarness();
    // failCall plants a failure for the calls that match its pattern, as GitHub would fail them. The stand-in picks the arm
    // first and plants the failure only into a call that an arm answers. A call that no arm answers is refused as it is
    // without the failure: the status 2 and the call on standard error, not the status 1 and the HTTP error of a call that
    // GitHub answered, and a run that makes it throws like any other. Each row is a call and a pattern that the call matches.
    const rows: [string, string][] = [
      ['release delete v1.0.0', 'release delete *'],
      ['api repos/octo/repo/releases/latest', 'api repos/octo/repo/releases/*'],
      ['api repos/octo/repo/releases/900 --method DELETE', 'api repos/octo/repo/releases/900 *'],
    ];
    for (const [call, match] of rows) {
      const text = `gh ${call}\necho went on`;
      const stopped = run({}, undefined, built, { failCall: { match }, unmodeled: true }, text);
      const named = `gh: the stand-in has no arm for the call: ${call}\n`;
      expect([call, stopped.result.status]).toEqual([call, 2]);
      expect([call, stopped.result.stderr]).toEqual([call, named]);
      expect([call, stopped.result.stdout]).toEqual([call, '']);
      expect(() => run({}, undefined, built, { failCall: { match } }, text)).toThrow(`gh ${call}`);
    }
    // The failure still reaches a call that an arm answers (planted control).
    const edit = 'api --method PATCH repos/octo/repo/releases/900';
    const later = { failCall: { match: 'api --method PATCH *' } };
    const failed = run({}, undefined, built, later, `gh ${edit}`);
    expect([failed.result.status, failed.result.stderr]).toEqual([
      1,
      'gh: HTTP 500 (injected failure)\n',
    ]);
    expect(failed.calls).toEqual([edit]);
  });

  test('the stand-in gh makes a run throw for a call that none of its arms answers, in the shell of the step, in a command substitution and in a pipeline, whatever the step does with the failure (planted script)', () => {
    const { built, run } = releaseStepHarness();
    const call = 'api repos/octo/repo/releases/latest';
    // `exit` in the stand-in ends the run only when the call is made in the shell of the step. In a `$(...)` or in a pipeline it
    // ends that subshell alone, and a step that handles the failure ends with another status, or goes on: the release step
    // writes `if ! x="$(gh api ...)"; then ...; exit 1; fi`. So the run is read for the refusal itself. Each row shows by the
    // status and the output it ends with that the step handled the refusal, and the run throws for it all the same.
    const rows: [string, string, number, string][] = [
      [
        'a command substitution in the condition of an if, which the step handles',
        `if ! x="$(gh ${call})"; then\n  echo handled\n  exit 1\nfi\necho went on`,
        1,
        'handled\n',
      ],
      [
        'a command substitution that a || answers',
        `x="$(gh ${call})" || echo fallback\necho went on`,
        0,
        'fallback\nwent on\n',
      ],
      [
        'a pipeline that a || answers',
        `gh ${call} | cat || echo fallback\necho went on`,
        0,
        'fallback\nwent on\n',
      ],
      [
        'a call in the shell of the step, which the exit ends',
        `gh ${call} || echo fallback\necho went on`,
        2,
        '',
      ],
    ];
    for (const [what, text, status, stdout] of rows) {
      const seen = run({}, undefined, built, { unmodeled: true }, text);
      expect([what, seen.result.status, seen.result.stdout]).toEqual([what, status, stdout]);
      expect(() => run({}, undefined, built, {}, text)).toThrow(`gh ${call}`);
    }
  });

  test('the harness throws when the release step as written runs with unmodeled set, so that a test of the step cannot turn the refusal of an unanswered call off (planted control)', () => {
    const { built, run, staged } = releaseStepHarness();
    // `unmodeled` lets a test of the stand-in read how a run that makes a refused call ends. A test of the release step that
    // set it would read a refused call as one more way for the step to end, and nothing would say that the stand-in lacks an
    // arm for it. So `run` throws for the step as written with the flag, and only a script that a test plants may set it.
    expect(() => run(staged, undefined, built, { unmodeled: true })).toThrow('unmodeled');
    // The step as written runs without the flag, and a script of its own with it (planted control).
    expect(() => run(staged, undefined, built)).not.toThrow();
    const planted = run({}, undefined, built, { unmodeled: true }, 'gh release delete v1.0.0');
    expect(planted.result.status).toBe(2);
  });

  test('the release step names the files that the published release holds first, then the tag, and says that the release is not immutable last', () => {
    const { built, moved, run, staged } = releaseStepHarness();
    // The checks after the edit run in the order of what they put at risk. A published release that holds other files than it
    // should is the worse news, and a tag that moved is locked on a commit that was not built once the release is immutable, so a
    // release that fails more than one of the checks is named by the first of them: the files, the tag, and last the answer to
    // whether GitHub calls the release immutable.
    const swapped = { swapped: ['cfq-core-1.0.0.tgz'] };
    const files =
      'The release v1.0.0 is published, and the files it holds are not the files that this build staged.';
    const tag = `The tag v1.0.0 names ${moved} now, but ${built} was built, and the release v1.0.0 is published.`;
    const mutable = 'does not report it as immutable';
    const filesAndMutable = run(staged, { draft: true, attached: staged }, built, {
      after: { ...swapped, immutable: [false] },
    });
    expect(filesAndMutable.result.status).toBe(1);
    expect(filesAndMutable.result.stderr).toContain(files);
    expect(filesAndMutable.result.stderr).not.toContain(mutable);
    const tagAndMutable = run(staged, { draft: true, attached: staged }, built, {
      tagAfter: moved,
      after: { immutable: [false] },
    });
    expect(tagAndMutable.result.status).toBe(1);
    expect(tagAndMutable.result.stderr).toContain(tag);
    expect(tagAndMutable.result.stderr).not.toContain(mutable);
    const filesAndTag = run(staged, { draft: true, attached: staged }, built, {
      tagAfter: moved,
      after: swapped,
    });
    expect(filesAndTag.result.status).toBe(1);
    expect(filesAndTag.result.stderr).toContain(files);
    expect(filesAndTag.result.stderr).not.toContain('The tag v1.0.0 names');
  });

  test('the tag check lets the release go on only while the tag names the commit that was built (stand-in gh, planted answers)', () => {
    const script = stepRun(release.jobs['github-release'], TAG_CHECK_STEP);
    const built = 'a'.repeat(40);
    // The stand-in gh logs its arguments and prints the planted answer, as gh api does with --jq .sha.
    const standIn = [
      'gh() {',
      '  printf "%s\\n" "$*" >> "$STUB_CALLS"',
      '  echo "$STUB_ANSWER"',
      '}',
    ];
    const run = (answer: string): { result: ShellResult; calls: string[] } =>
      inScratch((dir) => {
        const result = runWithStandIns(script, dir, standIn, {
          GH_REPO: 'octo/repo',
          TAG: 'v1.0.0',
          SHA: built,
          STUB_CALLS: join(dir, 'calls.txt'),
          STUB_ANSWER: answer,
        });
        const calls = readFileSync(join(dir, 'calls.txt'), 'utf8')
          .split('\n')
          .filter((line) => line !== '');
        return { result, calls };
      });
    const same = run(built);
    expect([same.result.status, same.result.stdout]).toEqual([0, `v1.0.0 names ${built}\n`]);
    expect(same.calls).toEqual(['api repos/octo/repo/commits/refs/tags/v1.0.0 --jq .sha']);
    // A tag that was moved, an answer that is cut short or has more after it, another case and an empty answer all stop the job.
    const moved = 'b'.repeat(40);
    for (const answer of [moved, built.slice(1), `${built}0`, built.toUpperCase(), '']) {
      const refused = run(answer);
      expect([answer, refused.result.status]).toEqual([answer, 1]);
      expect(refused.result.stderr).toContain(
        `The tag v1.0.0 names ${answer} now, but ${built} was built. Nothing is released.`,
      );
    }
  });

  test('the docs step of dispatch-docs, run whole, starts docs-deploy.yml once for a stable tag and prints where its runs are listed, starts nothing for a prerelease, and fails with the command on the log and on the summary when GitHub refuses the dispatch (stand-in gh, planted tags)', () => {
    const script = stepRun(release.jobs[DOCS_JOB], DOCS_STEP);
    // The stand-in gh logs its arguments, one line to a call, and fails when the run says so, as gh does for a dispatch that GitHub
    // refuses. The step reads GH_REPO, which the workflow sets, and GITHUB_SERVER_URL, which GitHub always sets, so that the step has
    // no fallback for it, for the address of the runs, and writes the summary of the run to the file that GITHUB_STEP_SUMMARY names.
    const standIn = [
      'gh() {',
      '  printf "%s\\n" "$*" >> "$STUB_CALLS"',
      '  if [ -n "${STUB_FAIL:-}" ]; then',
      '    echo "gh: HTTP 422" >&2',
      '    return 1',
      '  fi',
      '}',
    ];
    const run = (
      tag: string,
      options: { readonly refused?: boolean; readonly text?: string } = {},
    ): { result: ShellResult; calls: string[]; summary: string | undefined } =>
      inScratch((dir) => {
        const result = runWithStandIns(options.text ?? script, dir, standIn, {
          GH_REPO: 'octo/repo',
          GITHUB_SERVER_URL: 'https://github.com',
          GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
          STUB_CALLS: join(dir, 'calls.txt'),
          ...(options.refused === true ? { STUB_FAIL: '1' } : {}),
          TAG: tag,
        });
        const written = (name: string): string | undefined =>
          existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined;
        return {
          result,
          calls: (written('calls.txt') ?? '').split('\n').filter((line) => line !== ''),
          summary: written('summary.md'),
        };
      });
    const dispatch = (tag: string): string =>
      `workflow run docs-deploy.yml --ref main -f tag=${tag}`;
    const runs = 'https://github.com/octo/repo/actions/workflows/docs-deploy.yml';
    // A stable tag starts the run: one call, with the workflow file, the ref and the tag as the input. The step ends well, says
    // so, and prints where the runs of the workflow are listed. Nothing goes on the summary or to stderr, and no workflow command
    // is written.
    for (const tag of ['v1.2.3', 'v0.0.1', 'v10.20.30']) {
      const started = run(tag);
      expect([tag, started.result.status, started.result.stderr]).toEqual([tag, 0, '']);
      expect([tag, started.calls]).toEqual([tag, [dispatch(tag)]]);
      expect(started.result.stdout).toContain(`Started docs-deploy.yml on main for ${tag}.\n`);
      expect(started.result.stdout).toContain(runs);
      expect(started.result.stdout).not.toContain('::');
      expect(started.summary).toBeUndefined();
    }
    // A prerelease starts nothing, and the step ends well and says why, with nothing on stderr. Neither does a tag that only
    // looks like a release: the pattern is anchored at both ends.
    for (const tag of ['v1.2.3-rc.1', 'v1.2.3-beta.2', 'v1.2.3-alpha.1']) {
      const skipped = run(tag);
      expect([tag, skipped.result.status, skipped.result.stderr]).toEqual([tag, 0, '']);
      expect([tag, skipped.calls, skipped.summary]).toEqual([tag, [], undefined]);
      expect(skipped.result.stdout).toContain(`${tag} is a prerelease`);
      expect(skipped.result.stdout).not.toContain('::');
      expect(skipped.result.stdout).not.toContain(runs);
    }
    for (const tag of ['v1.2', '1.2.3', 'v1.2.3.4', 'v1.2.3+build', 'xv1.2.3', 'v1.2.3x']) {
      const skipped = run(tag);
      expect([tag, skipped.result.status, skipped.calls]).toEqual([tag, 0, []]);
    }
    // A dispatch that GitHub refuses fails the step, and so the job and no other: the Release is published and locked by then,
    // and the red run is how the owner sees that the docs run is owed. The one call is made and not repeated, the log holds the
    // command that starts the run by hand, which is the call that gh refused, and so does the summary of the run. Nothing goes to
    // stdout: the step does not say that it started a run or where the runs are listed, and it writes no workflow command.
    const refused = run('v1.2.3', { refused: true });
    expect(refused.result.status).toBe(1);
    expect(refused.calls).toEqual([dispatch('v1.2.3')]);
    expect(refused.result.stderr).toContain(`Start it by hand: gh ${dispatch('v1.2.3')}`);
    expect(refused.result.stdout).toBe('');
    expect(refused.summary).toContain('### The docs of v1.2.3 are not published yet');
    expect(refused.summary).toContain(`\`gh ${dispatch('v1.2.3')}\``);
    // The runs above are not vacuous (planted control). A step that lets the refusal end it, as a call on a line of its own does,
    // ends red as well, with the status of gh and by accident: it writes no summary and says nothing of the command, so the
    // status alone does not tell it from the real step, and the summary and the log do. A step that writes both and then passes
    // is told from the real step by its status. A step whose guard is turned round starts a run for the prerelease and none for
    // the stable tag.
    const bare = 'gh workflow run docs-deploy.yml --ref main -f tag="${TAG}"\necho "Started."\n';
    const accidental = run('v1.2.3', { refused: true, text: bare });
    expect(accidental.result.status).toBe(1);
    expect(accidental.summary).toBeUndefined();
    expect(accidental.result.stderr).not.toContain('Start it by hand');
    const passing = script.replace('exit 1', 'exit 0');
    expect(passing).not.toBe(script);
    const passed = run('v1.2.3', { refused: true, text: passing });
    expect(passed.result.status).toBe(0);
    expect(passed.summary).toContain('### The docs of v1.2.3 are not published yet');
    const turned = script.replace('if ! [[', 'if [[');
    expect(turned).not.toBe(script);
    expect(run('v1.2.3', { text: turned }).calls).toEqual([]);
    expect(run('v1.2.3-rc.1', { text: turned }).calls).toEqual([dispatch('v1.2.3-rc.1')]);
  });

  test('the environment check of verify-tag, which github-release repeats as its first step, lets the release go on only while the release environment names a required reviewer (stand-in gh, real node, planted environments)', () => {
    const script = stepRun(release.jobs['verify-tag'], ENV_CHECK_STEP);
    // The two jobs run the same text, so the planted answers below are the answers of both.
    expect(stepRun(release.jobs['github-release'], ENV_CHECK_STEP)).toBe(script);
    // The stand-in gh logs its arguments and prints the planted environment, as gh api does for the call the step makes; the step
    // reads it with node. A call with no environment planted fails as it does for an environment that is not there.
    const standIn = [
      'gh() {',
      '  printf "%s\\n" "$*" >> "$STUB_CALLS"',
      '  if [ ! -f "$STUB_DIR/environment.json" ]; then',
      '    echo "gh: Not Found (HTTP 404)" >&2',
      '    return 1',
      '  fi',
      '  cat -- "$STUB_DIR/environment.json"',
      '}',
    ];
    const run = (answer: string | undefined): { result: ShellResult; calls: string[] } =>
      inScratch((dir) => {
        const stub = join(dir, 'planted');
        mkdirSync(stub);
        if (answer !== undefined) writeFileSync(join(stub, 'environment.json'), answer);
        const result = runWithStandIns(script, dir, standIn, {
          GH_REPO: 'octo/repo',
          RUNNER_TEMP: dir,
          STUB_CALLS: join(dir, 'calls.txt'),
          STUB_DIR: stub,
        });
        const calls = existsSync(join(dir, 'calls.txt'))
          ? readFileSync(join(dir, 'calls.txt'), 'utf8')
              .split('\n')
              .filter((line) => line !== '')
          : [];
        return { result, calls };
      });
    const user = { type: 'User', reviewer: { login: 'octocat' } };
    const team = { type: 'Team', reviewer: { slug: 'release-owners' } };
    const answer = (bypass: unknown, ...rules: unknown[]): string =>
      JSON.stringify({ name: 'release', can_admins_bypass: bypass, protection_rules: rules });
    /** The answer for an environment that administrators cannot bypass, the one that lets a release go on. */
    const environment = (...rules: unknown[]): string => answer(false, ...rules);
    const timer = { id: 1, type: 'wait_timer', wait_timer: 30 };
    const policy = { id: 3, type: 'branch_policy' };
    const reviewers = (...who: unknown[]): unknown => ({
      id: 2,
      type: 'required_reviewers',
      prevent_self_review: false,
      reviewers: who,
    });
    const ruled =
      'The release environment has a required_reviewers protection rule with a reviewer, and administrators cannot bypass it.\n';
    // A required_reviewers rule that lists a reviewer, beside the other rules an environment can carry, whoever the reviewers are,
    // on an environment that administrators cannot bypass: the release goes on. The rule is the evidence, and a rule that lists
    // nobody holds a job for nobody, so it does not count, and it does not matter beside a rule that lists a reviewer. The step
    // asks for the one environment, once.
    const one = run(environment(timer, reviewers(user), policy));
    expect([one.result.status, one.result.stderr, one.result.stdout]).toEqual([0, '', ruled]);
    expect(one.calls).toEqual(['api repos/octo/repo/environments/release']);
    for (const text of [
      environment(reviewers(user, team)),
      environment({ id: 2, type: 'required_reviewers', reviewers: [] }, reviewers(user)),
    ]) {
      const open = run(text);
      expect([text, open.result.status, open.result.stdout]).toEqual([text, 0, ruled]);
    }
    // No required_reviewers rule, another rule type, another spelling or case of the type, a rule with no reviewer in it (an empty
    // list, no list, a list that is none), no rule list and an answer with nothing in it all stop the release, and the step says it
    // found none.
    const without: [string, string][] = [
      ['no rules at all', environment()],
      ['a wait timer and a branch policy only', environment(timer, policy)],
      [
        'a rule type that only looks alike',
        environment({ id: 2, type: 'required_reviewer', reviewers: [user] }),
      ],
      [
        'the type in another case',
        environment({ id: 2, type: 'Required_Reviewers', reviewers: [user] }),
      ],
      [
        'a required_reviewers rule with an empty list of reviewers',
        environment({ id: 2, type: 'required_reviewers', reviewers: [] }),
      ],
      [
        'a required_reviewers rule with no list of reviewers',
        environment({ id: 2, type: 'required_reviewers' }),
      ],
      [
        'a list of reviewers that is no list',
        environment({ id: 2, type: 'required_reviewers', reviewers: 'octocat' }),
      ],
      ['no protection_rules key', JSON.stringify({ name: 'release', can_admins_bypass: false })],
      ['a null answer', 'null'],
    ];
    for (const [what, text] of without) {
      const refused = run(text);
      expect([what, refused.result.status]).toEqual([what, 1]);
      expect(refused.result.stderr).toContain(
        'The release environment has no required reviewer (required_reviewers rules with a reviewer found: 0). Nothing is released.',
      );
      expect([what, refused.result.stdout]).toEqual([what, '']);
    }
    // An environment with the right rule that administrators can bypass stops the release too, and the message names the setting
    // and what the answer held: a new environment has can_admins_bypass true, an answer that leaves the field out or holds anything
    // but the boolean false cannot show that administrators are held to the rule, and the string "false" is not the boolean.
    const bypassed: [string, string, string][] = [
      ['administrators can bypass it', answer(true, reviewers(user)), 'true'],
      [
        'the answer has no can_admins_bypass',
        JSON.stringify({ name: 'release', protection_rules: [reviewers(user)] }),
        'undefined',
      ],
      ['can_admins_bypass is null', answer(null, reviewers(user)), 'null'],
      ['can_admins_bypass is the string false', answer('false', reviewers(user)), '"false"'],
    ];
    for (const [what, text, shown] of bypassed) {
      const refused = run(text);
      expect([what, refused.result.status]).toEqual([what, 1]);
      expect(refused.result.stderr).toContain(
        `The release environment lets administrators bypass its protection rules (can_admins_bypass is ${shown}). Turn off "Allow administrators to bypass configured protection rules" in its settings. Nothing is released.`,
      );
      expect([what, refused.result.stdout]).toEqual([what, '']);
    }
    // The rule is read first: an environment with no reviewer and with bypass on says that it has no reviewer.
    const neither = run(answer(true));
    expect(neither.result.status).toBe(1);
    expect(neither.result.stderr).toContain('The release environment has no required reviewer');
    expect(neither.result.stderr).not.toContain('bypass');
    // An environment that is not there, and an answer that is no JSON, are an environment that cannot be read.
    const unread: [string, string | undefined][] = [
      ['an environment that is not there', undefined],
      ['an answer that is not JSON', 'not json'],
    ];
    for (const [what, text] of unread) {
      const refused = run(text);
      expect([what, refused.result.status]).toEqual([what, 1]);
      expect(refused.result.stderr).toContain(
        'The release environment could not be read, so it cannot be checked for a required reviewer and for administrator bypass. Nothing is released.',
      );
      expect([what, refused.result.stdout]).toEqual([what, '']);
    }
  });

  test('the verify-tag check lets a commit through only on a completed success of the ci-gate run of GitHub Actions, and exempts one commit by its full name (stand-in gh, planted answers)', () => {
    const script = stepRun(release.jobs['verify-tag'], CI_GATE_STEP);
    const pinned = 'c62551e59cf01ad86a26b9e347be79dc71a41133';
    const sha = 'a'.repeat(40);
    const CI_FILE = '.github/workflows/ci.yml';
    /** The id that GitHub gives the workflow file ci.yml: what a run must carry as its workflow_id to be a run of ci.yml. */
    const CI_ID = 436272096;
    const gate = (
      status: string,
      conclusion: string | null,
      suite: number | null = 101,
      name = 'ci-gate',
      app: unknown = { slug: 'github-actions' },
    ): unknown => ({
      name,
      status,
      conclusion,
      app,
      check_suite: suite === null ? undefined : { id: suite },
    });
    const listing = (...runs: unknown[]): unknown => ({
      total_count: runs.length,
      check_runs: runs,
    });
    /** A workflow run as GitHub lists it for a check suite: the run of ci.yml for a push to main, unless said otherwise. */
    const workflowRun = (
      id: number,
      event = 'push',
      branch = 'main',
      path = CI_FILE,
      workflowId = CI_ID,
    ): Record<string, unknown> => ({
      id,
      event,
      head_branch: branch,
      path,
      workflow_id: workflowId,
      html_url: `https://github.com/octo/repo/actions/runs/${id}`,
    });
    const runsOf = (...runs: unknown[]): unknown => ({
      total_count: runs.length,
      workflow_runs: runs,
    });
    /**
     * The listing of the check runs of a commit and the workflow runs of each check suite, by suite id, and what the read of the
     * id of ci.yml answers: its id unless said otherwise, or `fail` for a call that fails, or the text that gh would print.
     */
    interface Planted {
      readonly checks: unknown;
      readonly suites?: Readonly<Record<number, unknown>>;
      readonly ciId?: string;
    }
    // The stand-in gh logs its arguments and prints the planted answer for the call it is given: the id of the workflow file
    // ci.yml (what --jq .id prints), the check runs of the commit, or the workflow runs of one check suite, as gh api does.
    const standIn = [
      'gh() {',
      '  local path="$2"',
      '  printf "%s\\n" "$*" >> "$STUB_CALLS"',
      '  case "${path}" in',
      '    *"/actions/workflows/ci.yml")',
      '      if [ "$STUB_CI_ID" = fail ]; then return 1; fi',
      '      printf "%s\\n" "$STUB_CI_ID"',
      '      ;;',
      '    *"/check-runs?"*) cat -- "$STUB_DIR/check-runs.json" ;;',
      '    *"/actions/runs?check_suite_id="*) cat -- "$STUB_DIR/runs-${path##*check_suite_id=}.json" ;;',
      '  esac',
      '}',
    ];
    const run = (commit: string, planted: Planted): { result: ShellResult; calls: string[] } =>
      inScratch((dir) => {
        const stub = join(dir, 'planted');
        mkdirSync(stub);
        writeFileSync(
          join(stub, 'check-runs.json'),
          typeof planted.checks === 'string' ? planted.checks : JSON.stringify(planted.checks),
        );
        for (const [suite, answer] of Object.entries(planted.suites ?? {})) {
          writeFileSync(join(stub, `runs-${suite}.json`), JSON.stringify(answer));
        }
        const result = runWithStandIns(script, dir, standIn, {
          SHA: commit,
          GH_REPO: 'octo/repo',
          DEFAULT_BRANCH: 'main',
          RUNNER_TEMP: dir,
          STUB_CALLS: join(dir, 'calls.txt'),
          STUB_DIR: stub,
          STUB_CI_ID: planted.ciId ?? String(CI_ID),
        });
        const calls = existsSync(join(dir, 'calls.txt'))
          ? readFileSync(join(dir, 'calls.txt'), 'utf8')
              .split('\n')
              .filter((line) => line !== '')
          : [];
        return { result, calls };
      });
    const checkRuns = `api repos/octo/repo/commits/${sha}/check-runs?check_name=ci-gate&filter=latest&per_page=100`;
    const runsOfSuite = (suite: number): string =>
      `api repos/octo/repo/actions/runs?check_suite_id=${suite}`;
    const ciWorkflow = 'api repos/octo/repo/actions/workflows/ci.yml --jq .id';
    // The commit that v1.0.0 is pinned to has no ci-gate check run, and gh is not asked about it.
    const exempt = run(pinned, { checks: listing() });
    expect(exempt.result.status).toBe(0);
    expect(exempt.result.stdout).toContain('predates ci.yml');
    expect(exempt.calls).toEqual([]);
    // The exemption is the whole name: a shorter one, a longer one, another case and a changed digit are other commits.
    for (const near of [
      pinned.slice(0, 39),
      `${pinned}0`,
      pinned.toUpperCase(),
      `${pinned.slice(0, 39)}2`,
      ` ${pinned}`,
      '',
    ]) {
      const asked = run(near, { checks: listing() });
      // The id of ci.yml and the check runs of the commit are asked for, and nothing more.
      expect([near, asked.result.status, asked.calls.length]).toEqual([near, 1, 2]);
      expect([near, asked.calls[0]]).toEqual([near, ciWorkflow]);
    }
    // The run of ci.yml for a push to the default branch is the one that counts, and each run found is listed with its event
    // and its link. The id of ci.yml is read once, and one lookup is made, for the one check suite.
    const ok = run(sha, {
      checks: listing(gate('completed', 'success')),
      suites: { 101: runsOf(workflowRun(1001)) },
    });
    expect([ok.result.status, ok.result.stderr]).toEqual([0, '']);
    expect(ok.result.stdout).toBe(
      `ci-gate on ${sha}: completed (success)\n  completed (success): push of ${CI_FILE} on main, https://github.com/octo/repo/actions/runs/1001\n`,
    );
    expect(ok.calls).toEqual([ciWorkflow, checkRuns, runsOfSuite(101)]);
    // What decides is the id of the workflow, and the path of the run is only shown: a run of ci.yml whose path carries a ref
    // suffix, as GitHub's reference spells some, or whose path is another spelling of the file, still counts.
    for (const path of [`${CI_FILE}@refs/heads/main`, `${CI_FILE}@main`, `./${CI_FILE}`, '']) {
      const spelled = run(sha, {
        checks: listing(gate('completed', 'success')),
        suites: { 101: runsOf(workflowRun(1001, 'push', 'main', path)) },
      });
      expect([path, spelled.result.status, spelled.result.stderr]).toEqual([path, 0, '']);
    }
    // The id is read from GitHub and nowhere else: a different id for ci.yml makes the run of the first one count for nothing.
    const moved = run(sha, {
      checks: listing(gate('completed', 'success')),
      suites: { 101: runsOf(workflowRun(1001)) },
      ciId: String(CI_ID + 1),
    });
    expect(moved.result.status).toBe(1);
    expect(moved.result.stderr).toContain(
      `No ci-gate check run on ${sha} comes from a push of ${CI_FILE} to main`,
    );
    // An id that cannot be read stops the job before the check runs are asked for, with a message that says what is missing.
    for (const ciId of ['fail', '', 'null', 'ci', '12ab', '-5']) {
      const unread = run(sha, {
        checks: listing(gate('completed', 'success')),
        suites: { 101: runsOf(workflowRun(1001)) },
        ciId,
      });
      expect([ciId, unread.result.status]).toEqual([ciId, 1]);
      expect(unread.result.stderr).toContain(
        'The id of the workflow file .github/workflows/ci.yml could not be read',
      );
      expect([ciId, unread.calls]).toEqual([ciId, [ciWorkflow]]);
    }
    // A check suite is asked about once, however many ci-gate check runs it holds, and each suite has its own lookup.
    const twoSuites = run(sha, {
      checks: listing(gate('completed', 'success', 101), gate('completed', 'success', 102)),
      suites: {
        101: runsOf(workflowRun(1001)),
        102: runsOf(workflowRun(1002, 'pull_request', 'feature')),
      },
    });
    expect(twoSuites.result.status).toBe(0);
    expect(twoSuites.result.stdout).toContain(
      `ci-gate on ${sha}: completed (success), completed (success)\n`,
    );
    expect(twoSuites.calls).toEqual([ciWorkflow, checkRuns, runsOfSuite(101), runsOfSuite(102)]);
    const sameSuite = run(sha, {
      checks: listing(gate('completed', 'success', 101), gate('completed', 'success', 101)),
      suites: { 101: runsOf(workflowRun(1001)) },
    });
    expect(sameSuite.result.status).toBe(0);
    expect(sameSuite.calls).toEqual([ciWorkflow, checkRuns, runsOfSuite(101)]);
    // A run of another event, another branch or another workflow file counts for nothing, and a commit whose only ci-gate
    // check runs are such runs is refused: a schedule run of ci.yml passes the gate with most of its jobs skipped, and a job of
    // that name in any other file can be written to succeed. The message names the event and the link of every run found. The
    // workflow file is told by its id, so a run of another workflow whose path reads like ci.yml counts for nothing as well.
    const nothing: [string, unknown][] = [
      ['schedule', workflowRun(2001, 'schedule')],
      ['workflow_dispatch', workflowRun(2002, 'workflow_dispatch')],
      ['pull_request', workflowRun(2003, 'pull_request')],
      ['push to another branch', workflowRun(2004, 'push', 'feature')],
      ['push to a tag', workflowRun(2005, 'push', 'v1.0.0')],
      [
        'another workflow file',
        workflowRun(2006, 'push', 'main', '.github/workflows/other.yml', CI_ID + 1),
      ],
      [
        'another workflow whose path ends like ci.yml',
        workflowRun(2007, 'push', 'main', `x/${CI_FILE}`, CI_ID + 2),
      ],
      [
        'another workflow whose path begins like ci.yml',
        workflowRun(2008, 'push', 'main', `${CI_FILE}.bak`, CI_ID + 3),
      ],
      [
        'another workflow whose path is the path of ci.yml',
        workflowRun(2009, 'push', 'main', CI_FILE, CI_ID + 4),
      ],
    ];
    for (const [what, workflow] of nothing) {
      const refused = run(sha, {
        checks: listing(gate('completed', 'success')),
        suites: { 101: runsOf(workflow) },
      });
      expect([what, refused.result.status]).toEqual([what, 1]);
      expect(refused.result.stderr).toContain(
        `No ci-gate check run on ${sha} comes from a push of ${CI_FILE} to main`,
      );
      const found = workflow as { event: string; html_url: string };
      expect(refused.result.stderr).toContain(`${found.event} of `);
      expect(refused.result.stderr).toContain(found.html_url);
      // The remedy is one that can be done: the commit is in the history of the default branch already, so it can never head a
      // push again, and running the workflow once more would change nothing. Another tag, on a commit a push ended on, can.
      expect(refused.result.stderr).toContain(
        'Nothing is released. Tag a commit that was the head of a push to main and passed ci-gate there.',
      );
      expect(refused.result.stderr).not.toContain('run the workflow again');
    }
    // One run of ci.yml for a push to the default branch is enough, whatever other runs the commit has beside it, and each run
    // the lookup found is listed.
    const beside = run(sha, {
      checks: listing(gate('completed', 'success', 102), gate('completed', 'success', 101)),
      suites: {
        102: runsOf(workflowRun(2001, 'schedule')),
        101: runsOf(workflowRun(1001)),
      },
    });
    expect(beside.result.status).toBe(0);
    expect(beside.result.stdout).toContain('schedule of ');
    expect(beside.result.stdout).toContain('push of ');
    // A check suite with no workflow run, or none that the answer lists, leaves its gate with nothing behind it; a suite whose
    // answer is cut short or is no list stops the job.
    const none = run(sha, {
      checks: listing(gate('completed', 'success')),
      suites: { 101: runsOf() },
    });
    expect(none.result.status).toBe(1);
    expect(none.result.stderr).toContain('no workflow run was found');
    const unnamed = run(sha, { checks: listing(gate('completed', 'success', null)) });
    expect(unnamed.result.status).toBe(1);
    expect(unnamed.result.stderr).toContain('no workflow run was found');
    expect(unnamed.calls).toEqual([ciWorkflow, checkRuns]);
    const cutRuns = run(sha, {
      checks: listing(gate('completed', 'success')),
      suites: { 101: { total_count: 31, workflow_runs: [workflowRun(1001)] } },
    });
    expect(cutRuns.result.status).toBe(1);
    expect(cutRuns.result.stderr).toContain(
      'GitHub lists 31 workflow runs for a ci-gate check suite and returned 1.',
    );
    const noList = run(sha, {
      checks: listing(gate('completed', 'success')),
      suites: { 101: { message: 'Not Found' } },
    });
    expect(noList.result.status).toBe(1);
    expect(noList.result.stderr).toContain(
      'GitHub returned no list of workflow runs for a ci-gate check suite.',
    );
    // Every ci-gate check run must have succeeded, the run of the push included. A run that did not names its state, and the
    // job lists what it found. A failed run of another event stops the release too: the commit is not green.
    const mixed = run(sha, {
      checks: listing(gate('completed', 'success', 101), gate('completed', 'failure', 102)),
      suites: { 101: runsOf(workflowRun(1001)), 102: runsOf(workflowRun(2001, 'schedule')) },
    });
    expect(mixed.result.status).toBe(1);
    expect(mixed.result.stderr).toContain('completed (success), completed (failure)');
    expect(mixed.result.stderr).toContain('schedule of ');
    // The run that failed counts however old it is, and however many runs that passed come after it on the commit: the way on is
    // to re-run that run within the 30 days that GitHub allows, which the message says, or to tag a later commit.
    expect(mixed.result.stderr).toContain(
      'Nothing is released. Re-run the failed run listed below within the 30 days that GitHub allows for a re-run, or tag a later commit, and run the workflow again once every ci-gate run has succeeded.',
    );
    // Only a completed success passes, and the state of the run is named.
    const states: [string, string | null][] = [
      ['completed', 'failure'],
      ['completed', 'cancelled'],
      ['completed', 'skipped'],
      ['completed', 'neutral'],
      ['completed', 'timed_out'],
      ['completed', 'action_required'],
      ['completed', null],
      ['in_progress', null],
      ['queued', null],
      ['waiting', null],
      ['pending', null],
      ['success', 'success'],
    ];
    for (const [status, conclusion] of states) {
      const bad = run(sha, {
        checks: listing(gate(status, conclusion)),
        suites: { 101: runsOf(workflowRun(1001)) },
      });
      const named = conclusion === null ? status : `${status} (${conclusion})`;
      expect([status, conclusion, bad.result.status]).toEqual([status, conclusion, 1]);
      expect(bad.result.stderr).toContain(
        `The ci-gate check run is not a success on ${sha}: ${named}.`,
      );
    }
    // A listing with no ci-gate run of GitHub Actions in it: none at all, another name, another app, no app. No suite is asked
    // about for a run that is no gate.
    for (const answer of [
      listing(),
      listing(gate('completed', 'success', 101, 'build')),
      listing(gate('completed', 'success', 101, 'ci-gate', { slug: 'another-app' })),
      listing(gate('completed', 'success', 101, 'ci-gate', null)),
      listing({ name: 'ci-gate', status: 'completed', conclusion: 'success' }),
    ]) {
      const empty = run(sha, { checks: answer, suites: { 101: runsOf(workflowRun(1001)) } });
      expect([JSON.stringify(answer), empty.result.status]).toEqual([JSON.stringify(answer), 1]);
      expect(empty.result.stderr).toContain(
        `The commit ${sha} has no ci-gate check run of GitHub Actions.`,
      );
      // The suite of 101 is planted and would be read, so the two calls, the id of ci.yml and the check runs, are the proof that
      // it is not asked for.
      expect([JSON.stringify(answer), empty.calls]).toEqual([
        JSON.stringify(answer),
        [ciWorkflow, checkRuns],
      ]);
    }
    // A listing that is cut short, and an answer that is no listing, stop the job.
    const cut = run(sha, {
      checks: { total_count: 101, check_runs: [gate('completed', 'success')] },
      suites: { 101: runsOf(workflowRun(1001)) },
    });
    expect(cut.result.status).toBe(1);
    expect(cut.result.stderr).toContain('GitHub lists 101 ci-gate check runs and returned 1.');
    expect(run(sha, { checks: 'not json' }).result.status).not.toBe(0);
    expect(run(sha, { checks: { message: 'Not Found' } }).result.status).not.toBe(0);
  });
});
