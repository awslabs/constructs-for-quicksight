// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parse } from 'yaml';

import { trackedFiles } from '../scripts/license-headers';
import { spawnBash } from './support/bash';

// The files that set up the commit message convention, each read the way the tool that uses it reads it, and pinned: .cz.toml (the
// rule), .pre-commit-config.yaml (the commit-msg hook), .github/workflows/pr-title-check.yml (the check of a pull request title),
// tools/commitizen-requirements.txt (the hashed commitizen that the workflow installs), .github/dependabot.yml (the prefix of the
// titles that Dependabot writes) and CONTRIBUTING.md (the commands it gives for commitizen). A reader function per file returns what
// it finds, and planted good and bad input prove that it can fail, in the manner of test/github-actions.test.ts. The step that checks
// the title runs whole under bash on planted titles, with the cz command a stand-in that records its arguments: the real one needs a
// Python environment, and this test needs none. What the real cz does with those arguments is modeled below, from the lines of
// commitizen v4.19.0 that decide it, and was measured with the real cz 4.19.0 when the model was written.

const root = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

/**
 * The commitizen release that the hook and the workflow both run, and the commit that its tag names (`git ls-remote
 * https://github.com/commitizen-tools/commitizen 'refs/tags/v4.19.0^{}'`). pre-commit pins a hook by commit, as this repository
 * pins an action.
 */
const COMMITIZEN_VERSION = '4.19.0';
const COMMITIZEN_TAG = `v${COMMITIZEN_VERSION}`;
const COMMITIZEN_SHA = '3f5ccc87b27966d9ed21cf5ea8ec2fba38ca65ce';
const COMMITIZEN_REPO = 'https://github.com/commitizen-tools/commitizen';

const REQUIREMENTS = 'tools/commitizen-requirements.txt';
const WORKFLOW = '.github/workflows/pr-title-check.yml';
const INSTALL_STEP = 'Install commitizen';
const VALIDATE_STEP = 'Validate the PR title with commitizen';
const PULL_REQUEST_ONLY = "github.event_name == 'pull_request'";

/**
 * What the cz_conventional_commits rule of commitizen accepts, ported from schema_pattern() of commitizen v4.19.0
 * (commitizen/cz/conventional_commits/conventional_commits.py): the types are the tuple at lines 192 to 205, and the pattern is
 * lines 206 to 214, `(?s)(<types>)(\(\S+\))?!?: ([^\n\r]+)((\n\n.*)|(\s*))?$`, matched from the start of the message.
 */
const CZ_TYPES = [
  'build',
  'bump',
  'chore',
  'ci',
  'docs',
  'feat',
  'fix',
  'perf',
  'refactor',
  'revert',
  'style',
  'test',
];
const CZ_PATTERN = new RegExp(
  `^(?:${CZ_TYPES.join('|')})(?:\\(\\S+\\))?!?: [^\\n\\r]+(?:\\n\\n.*|\\s*)?$`,
  's',
);

/**
 * The messages that commitizen v4.19.0 skips without reading them unless told otherwise: the default `allowed_prefixes`
 * (commitizen/defaults.py lines 94 to 101). A message is skipped when it starts with one of them, by a plain `startswith` with no
 * word boundary (commitizen/cz/base.py lines 176 and 177), so `Mergeable docs` is skipped as well as `Merge branch 'main'`.
 */
const CZ_DEFAULT_PREFIXES = ['Merge', 'Revert', 'Pull request', 'fixup!', 'squash!', 'amend!'];

/**
 * The prefixes that the arguments of `cz check` leave in force. `--allowed-prefixes` takes every argument after it up to the next
 * option, and may take none (commitizen/cli.py lines 502 to 505, `nargs: "*"`). A list that was given is kept even when it is empty,
 * and only an absent option leaves the defaults: "we need to distinguish between None and []" (commitizen/commands/check.py lines
 * 58 to 64). So `--allowed-prefixes` with no value allows no prefix at all.
 */
function prefixesInForce(args: readonly string[]): readonly string[] {
  const at = args.indexOf('--allowed-prefixes');
  if (at < 0) return CZ_DEFAULT_PREFIXES;
  const values: string[] = [];
  for (const arg of args.slice(at + 1)) {
    if (arg.startsWith('-')) break;
    values.push(arg);
  }
  return values;
}

/**
 * Whether `cz check`, given these arguments, accepts a message: a message that starts with an allowed prefix passes unread, and any
 * other must match the rule (commitizen/cz/base.py lines 176 to 193). An empty message, which `--allow-abort` admits, is not modeled.
 */
const czAccepts = (args: readonly string[], message: string): boolean =>
  prefixesInForce(args).some((prefix) => message.startsWith(prefix)) || CZ_PATTERN.test(message);

/**
 * The arguments of `cz check` in the commit-msg hook, which are those of the hook definition at the pinned commit (commitizen's
 * .pre-commit-hooks.yaml lines 7 and 8: `entry: cz check`, `args: [--allow-abort, --commit-msg-file]`), because
 * .pre-commit-config.yaml adds none. There is no `--allowed-prefixes`, so the defaults stand, and merge and fixup commits need them.
 */
const HOOK_ARGS = ['check', '--allow-abort', '--commit-msg-file'];

/**
 * The `key = "value"` settings of the [tool.commitizen] table of a .cz.toml. Every other line must be blank, a comment or a table
 * header, so a setting of another form (an array, a number) throws and is never skipped.
 */
function commitizenSettings(text: string): Record<string, string> {
  const settings: Record<string, string> = {};
  let inTable = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header !== null) {
      inTable = header[1] === 'tool.commitizen';
      continue;
    }
    const setting = /^([A-Za-z_][A-Za-z0-9_]*) = "([^"]*)"$/.exec(line);
    if (setting === null) throw new Error(`neither a table header nor a string setting: ${line}`);
    if (inTable) settings[setting[1]] = setting[2];
  }
  return settings;
}

/** One requirement of a hashed requirements file: a package pinned to a version, the marker that limits it, and its file hashes. */
interface PinnedRequirement {
  readonly name: string;
  readonly version: string;
  readonly marker: string | undefined;
  readonly hashes: string[];
}

/**
 * The requirements of a file that `uv pip compile --generate-hashes` wrote: a `name==version` line, with a marker after ` ; ` where
 * one applies, then one `--hash=sha256:<64 hex digits>` line for each file of that version. Comment lines and the backslashes that
 * end a line are skipped. Throws, naming the line or the package, on any other line, on a hash that comes before the first
 * requirement, and on a requirement with no hash: `uv pip install --require-hashes` takes no such package.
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
      found.push({ name: pin[1], version: pin[2], marker: pin[3], hashes: [] });
    } else {
      throw new Error(`neither a pinned requirement nor a sha256 hash: ${line}`);
    }
  }
  const bare = found.find((each) => each.hashes.length === 0);
  if (bare !== undefined) throw new Error(`${bare.name}==${bare.version} has no hash`);
  return found;
}

interface Step {
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly run?: string;
}

interface Workflow {
  readonly on?: unknown;
  readonly permissions?: unknown;
  readonly concurrency?: unknown;
  readonly defaults?: unknown;
  readonly jobs: Readonly<Record<string, { readonly steps: readonly Step[] }>>;
}

const workflow = (): Workflow => parse(read(WORKFLOW)) as Workflow;

/** The one step of the workflow with this name. */
function stepNamed(name: string): Step {
  const found = Object.values(workflow().jobs)
    .flatMap((job) => job.steps)
    .filter((step) => step.name === name);
  if (found.length !== 1) throw new Error(`${found.length} steps are named "${name}", expected 1`);
  return found[0];
}

/** The lines of a run script that are commands: no blank line and no comment. */
const commandLines = (script: string | undefined): string[] =>
  (script ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

/** The character with a code point, written by number so that no control character stands in this file. */
const char = (code: number): string => String.fromCodePoint(code);

/**
 * The validate step run whole by bash, as the runner runs a step with `shell: bash` (spawnBash gives the --noprofile --norc of
 * that invocation, and this call its -eo pipefail), with `cz` a function that records each call: a line `cz-call`, then each
 * argument on a line of its own after `cz-arg:`, so that what cz was given can be read back exactly. The shell prefers a function
 * to any program of its name, so the step runs to its last line and nothing else is needed. The title reaches the step through
 * the environment variable the workflow names, as it does on the runner.
 */
function runValidateStep(title: string, locale: string): { status: number | null; output: string } {
  const stub = `cz() { printf 'cz-call\\n'; printf 'cz-arg:%s\\n' "$@"; }`;
  const script = `${stub}\n${stepNamed(VALIDATE_STEP).run ?? ''}`;
  const result = spawnBash(['-eo', 'pipefail', '-c', script, 'bash'], {
    env: { PATH: process.env.PATH ?? '', LC_ALL: locale, PR_TITLE: title },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** The calls of the stand-in cz that an output records, each as the list of its arguments. */
function czCalls(output: string): string[][] {
  const calls: string[][] = [];
  for (const line of output.split('\n')) {
    if (line === 'cz-call') calls.push([]);
    else if (line.startsWith('cz-arg:')) calls.at(-1)?.push(line.slice('cz-arg:'.length));
  }
  return calls;
}

/** Titles the guard passes on to cz check, among them the code points that stand next to a refused range. */
const PASSING_TITLES: readonly (readonly [string, string])[] = [
  ['a plain conventional title', 'ci: check commit message conventions with commitizen'],
  ['a scope, a bang and punctuation', 'fix(cdk)!: keep the sheet order, 100% of the time'],
  ['a ## and a :: that are no command marker', 'docs: explain the ## heading and the :: operator'],
  ['an accented letter (UTF-8 C3 A9)', `feat: caf${char(0xe9)}`],
  ['a no-break space (UTF-8 C2 A0, just above C1)', `feat: a${char(0xa0)}b`],
  ['U+2027 (UTF-8 E2 80 A7, just below U+2028)', `feat: a${char(0x2027)}b`],
  ['U+202A (UTF-8 E2 80 AA, just above U+2029)', `feat: a${char(0x202a)}b`],
  ['an emoji', `feat: ${char(0x1f600)} party`],
];

/** Titles the guard refuses; each holds the word zz-injected, which must not reach the output. */
const REFUSED_TITLES: readonly (readonly [string, string])[] = [
  ['a line feed', 'ci: x\nzz-injected'],
  ['a carriage return', 'ci: x\rzz-injected'],
  ['the command marker', 'ci: x ##[warning]zz-injected'],
  ['a tab', 'ci: x\tzz-injected'],
  ['an escape', `ci: x${char(0x1b)}[31mzz-injected`],
  ['a delete character', `ci: x${char(0x7f)}zz-injected`],
  ['U+0080, the lowest C1 character', `ci: x${char(0x80)}zz-injected`],
  ['U+0085, the next line character', `ci: x${char(0x85)}zz-injected`],
  ['U+009F, the highest C1 character', `ci: x${char(0x9f)}zz-injected`],
  ['U+2028, the line separator', `ci: x${char(0x2028)}zz-injected`],
  ['U+2029, the paragraph separator', `ci: x${char(0x2029)}zz-injected`],
];

/**
 * Titles that commitizen skips by default and the workflow must not: each starts with a default prefix, and none is a conventional
 * message. Measured with commitizen 4.19.0 on Python 3.12.15 and on 3.10.22: `cz check --message T` exits 0 on every one of them, and
 * `cz check --allowed-prefixes --message T` exits 14, the exit of a refused message.
 */
const SKIPPED_TITLES: readonly string[] = [
  'Mergeable docs',
  "Merge branch 'main' into feature",
  'Revert the sheet-order fix',
  'Revert "fix(cdk): x"',
  'Pull request for review',
  'fixup! wip',
  'squash! x',
  'amend! ci: x',
];

/** The locales that the guard must not depend on: it sets its own, and the runner's is what the rest of the step keeps. */
const LOCALES = ['C', 'C.UTF-8'];

/**
 * What is wrong with the commands that a document gives for commitizen: every `uvx` command that fetches commitizen names the
 * release that the repository pins, one of them runs the title check with the options of the workflow, and pre-commit is never run
 * through `uvx`, whose environment sits in the uv cache and is gone, hook and all, after `uv cache clean`.
 */
function documentedCommandProblems(text: string, version: string, titleCheck: string): string[] {
  const problems: string[] = [];
  const uvx = text.split('\n').filter((line) => /^\s*uvx\b/.test(line));
  const fetches = uvx.filter((line) => /--from\s+commitizen\b/.test(line));
  if (fetches.length === 0) problems.push('no uvx command fetches commitizen');
  for (const line of fetches) {
    if (!line.includes(` --from commitizen==${version} `)) {
      problems.push(`not pinned to ${version}: ${line.trim()}`);
    }
  }
  if (!fetches.some((line) => line.includes(` ${titleCheck} "`))) {
    problems.push(`no uvx command runs ${titleCheck}`);
  }
  for (const line of uvx.filter((each) => /\bpre-commit\b/.test(each))) {
    problems.push(`pre-commit through uvx: ${line.trim()}`);
  }
  return problems;
}

/** The sha and the tag of the `rev:` line that carries the comment `pre-commit autoupdate --freeze` writes after it, on that line. */
const frozenRev = (text: string): string[] | undefined =>
  /^\s+rev: ([0-9a-f]{40})[^\S\n]+# frozen: (v\S+)$/m.exec(text)?.slice(1);

interface DependabotEntry {
  readonly 'package-ecosystem'?: string;
  readonly directory?: string;
  readonly directories?: unknown;
  readonly schedule?: { readonly interval?: string };
  readonly 'commit-message'?: { readonly prefix?: string };
  readonly 'open-pull-requests-limit'?: number;
  readonly 'target-branch'?: unknown;
}

interface DependabotFile {
  readonly version?: number;
  readonly updates?: readonly DependabotEntry[];
}

const dependabot = (): DependabotFile => parse(read('.github/dependabot.yml')) as DependabotFile;

/**
 * The `<ecosystem> <directory>` of every manifest among `files`, with the directory written as dependabot.yml writes it: `/` for the
 * root and `/a/b` below it, sorted and each once. A package.json that one of the `workspaces` patterns names (a plain directory, or
 * `parent/*`) is read through the root package.json and needs no entry of its own. The manifests of pip are a pyproject.toml and a
 * requirements or constraints text file, those of nuget a project file, and those of GitHub Actions the workflows, whose directory
 * is the root.
 */
function manifestEntries(files: readonly string[], workspaces: readonly string[]): string[] {
  const directories = (manifest: RegExp): string[] =>
    files.filter((file) => manifest.test(file)).map((file) => posix.dirname(file));
  const slash = (directory: string): string => (directory === '.' ? '/' : `/${directory}`);
  const member = (directory: string): boolean =>
    workspaces.some((pattern) =>
      pattern.endsWith('/*')
        ? posix.dirname(directory) === pattern.slice(0, -2)
        : directory === pattern,
    );
  const found = [
    ...(files.some((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file))
      ? ['github-actions /']
      : []),
    ...directories(/(^|\/)package\.json$/)
      .filter((directory) => !member(directory))
      .map((directory) => `npm ${slash(directory)}`),
    ...directories(/(^|\/)pom\.xml$/).map((directory) => `maven ${slash(directory)}`),
    ...directories(/(^|\/)(pyproject\.toml|[^/]*(requirements|constraints)[^/]*\.txt)$/).map(
      (directory) => `pip ${slash(directory)}`,
    ),
    ...directories(/(^|\/)go\.mod$/).map((directory) => `gomod ${slash(directory)}`),
    ...directories(/\.csproj$/).map((directory) => `nuget ${slash(directory)}`),
  ];
  return [...new Set(found)].sort();
}

describe('.cz.toml', () => {
  test('sets the conventional commits rule and the tag shape, and no key of the release half of commitizen', () => {
    expect(commitizenSettings(read('.cz.toml'))).toEqual({
      name: 'cz_conventional_commits',
      tag_format: 'v$version',
    });
  });

  test('the settings reader returns a key it should not find, and refuses a setting it cannot read (planted control)', () => {
    expect(
      commitizenSettings(
        '[tool.commitizen]\nname = "cz_conventional_commits"\nversion = "1.0.0"\n',
      ),
    ).toEqual({ name: 'cz_conventional_commits', version: '1.0.0' });
    // Another table is not the commitizen table.
    expect(commitizenSettings('[other]\nname = "x"\n')).toEqual({});
    expect(() => commitizenSettings('[tool.commitizen]\nversion_files = [\n  "a",\n]\n')).toThrow(
      'neither a table header nor a string setting',
    );
  });
});

describe('.pre-commit-config.yaml', () => {
  const text = read('.pre-commit-config.yaml');
  const config = parse(text) as { default_install_hook_types?: unknown; repos?: unknown };

  test('installs the commit-msg hook with a plain `pre-commit install`', () => {
    expect(config.default_install_hook_types).toEqual(['pre-commit', 'commit-msg']);
  });

  test('has the one hook, commitizen at the commit of the pinned tag, from the one repository, with no args and no entry of its own', () => {
    // So commitizen's own definition of the hook applies, with its arguments and its default prefixes (see HOOK_ARGS).
    expect(config.repos).toEqual([
      {
        repo: COMMITIZEN_REPO,
        rev: COMMITIZEN_SHA,
        hooks: [{ id: 'commitizen', stages: ['commit-msg'] }],
      },
    ]);
  });

  test('names the tag that the sha is, in the comment that `pre-commit autoupdate --freeze` writes', () => {
    expect(frozenRev(text)).toEqual([COMMITIZEN_SHA, COMMITIZEN_TAG]);
  });

  test('reads the comment after any whitespace, and no other form of it (planted control)', () => {
    const sha = 'a'.repeat(40);
    // `pre-commit autoupdate --freeze` writes two spaces before the comment; the file here has one.
    for (const gap of [' ', '  ', '\t']) {
      expect(frozenRev(`    rev: ${sha}${gap}# frozen: v1.2.3\n`)).toEqual([sha, 'v1.2.3']);
    }
    expect(frozenRev(`    rev: ${sha}# frozen: v1.2.3\n`)).toBeUndefined();
    expect(frozenRev(`    rev: ${sha}\n# frozen: v1.2.3\n`)).toBeUndefined();
    expect(frozenRev(`    rev: ${sha}\n`)).toBeUndefined();
    expect(frozenRev('    rev: v1.2.3 # frozen: v1.2.3\n')).toBeUndefined();
  });

  test('is installed through pre-commit as a uv tool, and never through uvx, whose environment is in the uv cache', () => {
    expect(text).toContain('uv tool install --python 3.12 pre-commit');
    expect(text).not.toContain('uvx pre-commit');
  });
});

describe(REQUIREMENTS, () => {
  test('pins commitizen to the release of the hook, for every Python', () => {
    const commitizen = pinnedRequirements(read(REQUIREMENTS)).filter(
      (pin) => pin.name === 'commitizen',
    );
    expect(commitizen.map(({ version, marker }) => [version, marker])).toEqual([
      [COMMITIZEN_VERSION, undefined],
    ]);
  });

  test('holds nothing but pinned requirements, each with the sha256 of every file of its version', () => {
    // The reader throws on any other line and on a requirement with no hash.
    expect(pinnedRequirements(read(REQUIREMENTS)).length).toBeGreaterThan(10);
  });

  test('the requirements reader refuses a package with no hash, an unpinned line and a hash before any package (planted control)', () => {
    const hash = `--hash=sha256:${'a'.repeat(64)}`;
    const good = [
      'a==1.0 \\',
      `    ${hash} \\`,
      `    ${hash}`,
      '    # via b',
      "b==2.1 ; python_full_version < '3.11' \\",
      `    ${hash}`,
      '',
    ].join('\n');
    expect(pinnedRequirements(good)).toEqual([
      { name: 'a', version: '1.0', marker: undefined, hashes: ['a'.repeat(64), 'a'.repeat(64)] },
      {
        name: 'b',
        version: '2.1',
        marker: "python_full_version < '3.11'",
        hashes: ['a'.repeat(64)],
      },
    ]);
    expect(() => pinnedRequirements('a==1.0\n')).toThrow('a==1.0 has no hash');
    expect(() => pinnedRequirements('a>=1.0\n')).toThrow(
      'neither a pinned requirement nor a sha256 hash',
    );
    expect(() => pinnedRequirements(`${hash}\n`)).toThrow('a hash comes before any requirement');
  });
});

describe('the pr-title-check workflow', () => {
  test('runs on pull requests to main and on merge queue entries, with a read-only token and one run per pull request', () => {
    const { on, permissions, concurrency, defaults } = workflow();
    expect(on).toEqual({
      pull_request: {
        types: ['opened', 'edited', 'synchronize', 'reopened'],
        branches: ['main'],
      },
      merge_group: null,
    });
    expect(permissions).toEqual({ contents: 'read' });
    expect(concurrency).toEqual({
      group: '${{ github.workflow }}-${{ github.ref }}',
      'cancel-in-progress':
        "${{ github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/tags/') }}",
    });
    // The guard uses bash syntax ($'..', [[:cntrl:]]), and `shell: bash` is the shell the test runs it under.
    expect(defaults).toEqual({ run: { shell: 'bash' } });
  });

  test('has the one job, and every step of it runs on a pull request event only, so a merge queue entry passes without a second check', () => {
    const jobs = Object.entries(workflow().jobs);
    expect(jobs.map(([id]) => id)).toEqual(['pr-title']);
    const steps = jobs[0][1].steps;
    expect(steps.map((step) => step.name)).toEqual(['Check out', INSTALL_STEP, VALIDATE_STEP]);
    for (const step of steps) expect([step.name, step.if]).toEqual([step.name, PULL_REQUEST_ONLY]);
  });

  test('installs commitizen with uv from the hashed requirements file, checks the environment, and puts it on the PATH', () => {
    expect(commandLines(stepNamed(INSTALL_STEP).run)).toEqual([
      'curl -LsSf -o "${HOME}/uv-install.sh" "https://astral.sh/uv/${UV_VERSION}/install.sh"',
      'echo "${UV_INSTALLER_SHA256}  ${HOME}/uv-install.sh" | sha256sum -c -',
      'sh "${HOME}/uv-install.sh"',
      'export PATH="${HOME}/.local/bin:${PATH}"',
      'uv venv --python python3 "${HOME}/commitizen-venv"',
      'uv pip install --python "${HOME}/commitizen-venv" --require-hashes --no-deps -r tools/commitizen-requirements.txt',
      'uv pip check --python "${HOME}/commitizen-venv"',
      'echo "${HOME}/commitizen-venv/bin" >> "${GITHUB_PATH}"',
    ]);
  });

  test('hands the title to the validate step through env alone, and ends the step with cz check on it, allowing no prefix', () => {
    const step = stepNamed(VALIDATE_STEP);
    expect(step.env).toEqual({ PR_TITLE: '${{ github.event.pull_request.title }}' });
    const commands = commandLines(step.run);
    // `--allowed-prefixes` with no value is the empty list, which commitizen keeps (see prefixesInForce).
    expect(commands.at(-1)).toBe('cz check --allowed-prefixes --message "$PR_TITLE"');
    expect(commands).toContain('echo "Checking: $PR_TITLE"');
  });

  describe('the guard of the validate step, run whole under bash on planted titles', () => {
    for (const locale of LOCALES) {
      for (const [label, title] of PASSING_TITLES) {
        test(`${locale}: passes ${label} on to cz check`, () => {
          const { status, output } = runValidateStep(title, locale);
          expect(status).toBe(0);
          expect(output).toContain(`Checking: ${title}`);
          expect(czCalls(output)).toEqual([
            ['version'],
            ['check', '--allowed-prefixes', '--message', title],
          ]);
        });
      }
      for (const [label, title] of REFUSED_TITLES) {
        test(`${locale}: refuses ${label}, and never prints the title`, () => {
          const { status, output } = runValidateStep(title, locale);
          expect(status).toBe(1);
          expect(output).toContain('::error::the pull request title holds a line break');
          expect(output).not.toContain('zz-injected');
          expect(output).not.toContain('Checking:');
          expect(czCalls(output)).toEqual([]);
        });
      }
    }
  });
});

describe('the title rule', () => {
  test('accepts every type, with a scope, a bang or a body, and refuses the titles that the rule refuses (planted control)', () => {
    for (const type of CZ_TYPES) {
      expect([type, CZ_PATTERN.test(`${type}: a subject`)]).toEqual([type, true]);
    }
    for (const title of [
      'fix(cdk): a subject',
      'feat!: a subject',
      'feat(core)!: a subject',
      'docs: a subject\n\nthe body\nof two lines',
    ]) {
      expect([title, CZ_PATTERN.test(title)]).toEqual([title, true]);
    }
    for (const title of [
      // The title that Dependabot writes when no prefix is set.
      'Bump lodash from 4.17.20 to 4.17.21',
      'deps: bump lodash from 4.17.20 to 4.17.21',
      'Build: a subject',
      'fix:a subject',
      'fix: ',
      'fix(): a subject',
      'a subject',
    ]) {
      expect([title, CZ_PATTERN.test(title)]).toEqual([title, false]);
    }
  });
});

describe('the prefixes that commitizen skips', () => {
  test('the defaults skip a title by its first characters, with no word boundary, and the rule alone refuses each planted title (planted control)', () => {
    for (const title of SKIPPED_TITLES) {
      expect([title, czAccepts(['check', '--message', title], title)]).toEqual([title, true]);
      expect([title, CZ_PATTERN.test(title)]).toEqual([title, false]);
    }
  });

  test('reads --allowed-prefixes as commitizen does: no value allows none, a value replaces the defaults, no option keeps them (planted control)', () => {
    const title = 'Mergeable docs';
    expect(czAccepts(['check', '--message', title], title)).toBe(true);
    expect(czAccepts(['check', '--allowed-prefixes', '--message', title], title)).toBe(false);
    expect(czAccepts(['check', '--message', title, '--allowed-prefixes'], title)).toBe(false);
    expect(czAccepts(['check', '--allowed-prefixes', 'Mergeable', '--message', title], title)).toBe(
      true,
    );
    expect(
      czAccepts(['check', '--allowed-prefixes', 'Merge', '--message', 'Revert x'], 'Revert x'),
    ).toBe(false);
    // A conventional message passes whatever the option says.
    expect(czAccepts(['check', '--allowed-prefixes', '--message', 'ci: x'], 'ci: x')).toBe(true);
  });

  test.each(SKIPPED_TITLES)('the workflow refuses %s, which the commit-msg hook skips', (title) => {
    const { status, output } = runValidateStep(title, 'C');
    expect(status).toBe(0);
    const check = czCalls(output).at(-1) ?? [];
    expect([title, czAccepts(check, title)]).toEqual([title, false]);
    expect([title, czAccepts(HOOK_ARGS, title)]).toEqual([title, true]);
  });

  test('a conventional title passes the workflow and the hook, and a title that is neither conventional nor skipped fails both', () => {
    for (const [title, accepted] of [
      ['ci: check the title', true],
      ['update stuff', false],
      ['Bump foo from 1.0 to 1.1', false],
    ] as const) {
      const check = czCalls(runValidateStep(title, 'C').output).at(-1) ?? [];
      expect([title, czAccepts(check, title), czAccepts(HOOK_ARGS, title)]).toEqual([
        title,
        accepted,
        accepted,
      ]);
    }
  });
});

describe('CONTRIBUTING.md', () => {
  const text = read('CONTRIBUTING.md');
  const flat = text.replace(/\s+/g, ' ');
  // The check of the workflow without its title: `cz check --allowed-prefixes --message`.
  const titleCheck = (commandLines(stepNamed(VALIDATE_STEP).run).at(-1) ?? '').replace(
    ' "$PR_TITLE"',
    '',
  );
  const problems = (document: string): string[] =>
    documentedCommandProblems(document, COMMITIZEN_VERSION, titleCheck);

  test('gives its uvx commands with the commitizen release that the repository pins, and the title check as the workflow runs it', () => {
    expect(titleCheck).toBe('cz check --allowed-prefixes --message');
    expect(problems(text)).toEqual([]);
  });

  test('installs pre-commit as a uv tool under a Python that commitizen runs on, then installs the hook, and says which Python that is', () => {
    const python = /^uv tool install --python 3\.(\d+) pre-commit$/m.exec(text);
    expect(Number(python?.[1])).toBeGreaterThanOrEqual(10);
    expect(text).toMatch(/^pre-commit install$/m);
    expect(flat).toContain(`Commitizen ${COMMITIZEN_VERSION} needs Python 3.10 or later`);
  });

  test('names every prefix that commitizen skips by default, so that the page stays true to the list modeled here', () => {
    for (const prefix of CZ_DEFAULT_PREFIXES) {
      expect([prefix, text.includes(`\`${prefix}\``)]).toEqual([prefix, true]);
    }
  });

  test('says that the title check governs what lands on main when the squash-merge default uses the pull request title', () => {
    expect(flat).toContain(
      "The check governs what lands on `main` when the repository's squash-merge default uses the pull request title as the commit subject.",
    );
  });

  test('the reader of the documented commands refuses an unpinned or mispinned command, a title check without the options of the workflow, and pre-commit through uvx (planted control)', () => {
    const good = [
      'uvx --from commitizen==4.19.0 cz commit',
      'uvx --from commitizen==4.19.0 cz check --allowed-prefixes --message "docs: x"',
    ].join('\n');
    expect(problems(good)).toEqual([]);
    expect(problems(good.replace('==4.19.0 cz commit', ' cz commit'))).toEqual([
      expect.stringContaining('not pinned to 4.19.0'),
    ]);
    expect(problems(good.replace('==4.19.0 cz commit', '==4.18.0 cz commit'))).toEqual([
      expect.stringContaining('not pinned to 4.19.0'),
    ]);
    expect(problems(good.replace('--allowed-prefixes ', ''))).toEqual([
      expect.stringContaining('no uvx command runs cz check --allowed-prefixes --message'),
    ]);
    expect(problems(`${good}\nuvx pre-commit install`)).toEqual([
      expect.stringContaining('pre-commit through uvx'),
    ]);
    expect(problems('no command here')).toEqual([
      expect.stringContaining('no uvx command fetches commitizen'),
      expect.stringContaining('no uvx command runs'),
    ]);
  });
});

// Dependabot's own documentation, for the two settings that this file relies on:
//   https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/configure-security-updates
//   https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/manage-your-dependency-security/customizing-dependabot-security-prs
//   https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference
describe('.github/dependabot.yml', () => {
  test('is a version 2 file with an entry for each ecosystem and directory, named once', () => {
    const { version, updates = [] } = dependabot();
    expect(version).toBe(2);
    const pairs = updates.map((entry) => `${entry['package-ecosystem']} ${entry.directory}`);
    expect(pairs.length).toBeGreaterThan(5);
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  test('gives every entry the prefix of its ecosystem, ci for the workflows and build for the packages, and turns version updates off', () => {
    for (const entry of dependabot().updates ?? []) {
      const where = `${entry['package-ecosystem']} ${entry.directory}`;
      const prefix = entry['package-ecosystem'] === 'github-actions' ? 'ci' : 'build';
      expect([where, entry['commit-message']]).toEqual([where, { prefix }]);
      expect([where, entry['open-pull-requests-limit']]).toEqual([where, 0]);
      // The two keys that GitHub requires, and the two it asks a security update's entry to leave out.
      expect([where, typeof entry.directory, typeof entry.schedule?.interval]).toEqual([
        where,
        'string',
        'string',
      ]);
      expect([where, entry.directories, entry['target-branch']]).toEqual([
        where,
        undefined,
        undefined,
      ]);
    }
  });

  test('every prefix is a type that the rule accepts, and a title built from it passes', () => {
    const prefixes = new Set((dependabot().updates ?? []).map((e) => e['commit-message']?.prefix));
    expect([...prefixes].sort()).toEqual(['build', 'ci']);
    for (const prefix of prefixes) {
      expect([prefix, CZ_TYPES.includes(prefix ?? '')]).toEqual([prefix, true]);
      for (const text of [
        'bump example from 1.0.0 to 1.1.0',
        'bump example from 1.0.0 to 1.1.0 in /some/directory',
        'bump the example group across 1 directory with 2 updates',
      ]) {
        const title = `${prefix}: ${text}`;
        expect([title, CZ_PATTERN.test(title)]).toEqual([title, true]);
      }
    }
  });

  test('has an entry for the directory of every manifest that git tracks, and for no directory without one', () => {
    const { workspaces } = JSON.parse(read('package.json')) as {
      workspaces: { packages: string[] };
    };
    const entries = (dependabot().updates ?? [])
      .map((entry) => `${entry['package-ecosystem']} ${entry.directory}`)
      .sort();
    expect(entries).toEqual(manifestEntries(trackedFiles(root), workspaces.packages));
  });

  test('the manifest reader reads a workspace member through the root and every other manifest by its own directory (planted control)', () => {
    const files = [
      'package.json',
      'packages/a/package.json',
      'packages/a/src/package.json',
      'smoke/package.json',
      'tools/x/package.json',
      'adapters/java/p/pom.xml',
      'tools/semgrep-requirements.txt',
      'tools/notes.txt',
      'p/pyproject.toml',
      'm/go.mod',
      'd/src/A/A.csproj',
      'd/A.sln',
      '.github/workflows/ci.yml',
    ];
    expect(manifestEntries(files, ['packages/*', 'smoke'])).toEqual([
      'github-actions /',
      'gomod /m',
      'maven /adapters/java/p',
      'npm /',
      'npm /packages/a/src',
      'npm /tools/x',
      'nuget /d/src/A',
      'pip /p',
      'pip /tools',
    ]);
    // No workflow file, no GitHub Actions entry; a workspace pattern that names nothing leaves each package.json its own entry.
    expect(manifestEntries(['package.json', 'smoke/package.json'], [])).toEqual([
      'npm /',
      'npm /smoke',
    ]);
  });
});
