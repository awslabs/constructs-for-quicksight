// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GIT_TIMEOUT_MS, git, historyProblem, isShallow } from './helpers/git-history';
import { readTipAllowlist } from './helpers/tip-allowlist';

const root = join(__dirname, '..');

/** Every tracked Markdown file under docs/. */
function docFiles(cwd: string): string[] {
  const listed = git(cwd, 'ls-files', '-z', '--', 'docs');
  expect(listed.status).toBe(0);
  return listed.stdout
    .split('\0')
    .map((name) => name.trim())
    .filter((name) => name.endsWith('.md'));
}

/**
 * The 7-to-40 character hex runs of one text that hold at least one letter, so a plain number such as
 * a job id or a byte count is not read as an abbreviated commit id. A run is bounded by non-word
 * characters, so a 64-character digest is not cut into pieces.
 */
function hexRuns(text: string): string[] {
  return (text.match(/\b[0-9a-f]{7,40}\b/g) ?? []).filter((run) => /[a-f]/.test(run));
}

/** The allowlist file: one `<token> <what the token is>` line each; the description is required. */
function allowlist(): Map<string, string> {
  const entries = new Map<string, string>();
  const text = readFileSync(join(__dirname, 'docs-commit-cites.allowlist.txt'), 'utf8');
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const [token, ...description] = line.trim().split(/\s+/);
    entries.set(token, description.join(' '));
  }
  return entries;
}

/**
 * The development tips listed in the validated-runs tip allowlist. On a squashed delivery branch they name
 * no commit, so a hex run in the docs that is one of them, or an abbreviation of one (such as a heading
 * id), is accepted as the recorded tip of a measured run.
 */
function developmentTips(): string[] {
  return [...readTipAllowlist().keys()];
}

/** The id git resolves a run to, or undefined when the run names no commit. */
function commitOf(cwd: string, run: string): string | undefined {
  const resolved = git(cwd, 'rev-parse', '--verify', '--quiet', `${run}^{commit}`);
  return resolved.status === 0 ? resolved.stdout : undefined;
}

/**
 * What is wrong with one hex run found in the docs: it names a commit that is not an ancestor of HEAD,
 * or it names nothing git knows and the allowlist does not say what it is.
 */
function problemWith(
  cwd: string,
  run: string,
  allowed: Map<string, string>,
  tips: string[] = developmentTips(),
): string | undefined {
  const commit = commitOf(cwd, run);
  if (commit !== undefined) {
    const ancestor = git(cwd, 'merge-base', '--is-ancestor', commit, 'HEAD');
    if (ancestor.status === 0) return undefined;
    // A commit that exists but is not in HEAD's history passes only when it is itself a listed tip; a run
    // that merely prefixes a listed tip is a different commit.
    return tips.includes(commit) ? undefined : `${run} is a commit that is not an ancestor of HEAD`;
  }
  if (allowed.has(run) || tips.some((tip) => tip.startsWith(run))) return undefined;
  return `${run} is not a commit and is not in the allowlist`;
}

/** Every problem with the commit ids cited in the docs of a checkout; a shallow checkout reports only its own. */
function citeProblems(cwd: string, allowed: Map<string, string>): string[] {
  const history = historyProblem(cwd);
  if (history !== undefined) return [history];
  const problems: string[] = [];
  for (const name of docFiles(cwd)) {
    for (const run of new Set(hexRuns(readFileSync(join(cwd, name), 'utf8')))) {
      const problem = problemWith(cwd, run, allowed);
      if (problem !== undefined) problems.push(`${name}: ${problem}`);
    }
  }
  return problems;
}

describe('commit ids cited in docs', () => {
  const allowed = allowlist();
  const runsByFile = new Map(
    docFiles(root).map((name) => [name, new Set(hexRuns(readFileSync(join(root, name), 'utf8')))]),
  );

  test('the docs were found', () => {
    expect(runsByFile.has('docs/rules.md')).toBe(true);
    expect(runsByFile.has('docs/measurements/README.md')).toBe(true);
  });

  test('every hex run that resolves to a commit is an ancestor of HEAD; the others are allowlisted', () => {
    expect(citeProblems(root, allowed)).toEqual([]);
  });

  test('every allowlist line has a description and no allowlisted token is a commit', () => {
    const problems: string[] = [];
    for (const [token, description] of allowed) {
      if (description === '') problems.push(`${token} has no description`);
      if (commitOf(root, token) !== undefined) problems.push(`${token} is a commit`);
    }
    expect(problems).toEqual([]);
  });

  test('every allowlist token still appears in a doc', () => {
    const cited = new Set([...runsByFile.values()].flatMap((runs) => [...runs]));
    expect([...allowed.keys()].filter((token) => !cited.has(token))).toEqual([]);
  });

  test('the checker flags a planted dangling id and accepts an allowlisted placeholder', () => {
    const placeholder = ['0123', '456789', 'ab'].join('');
    const planted = new Map([[placeholder, 'a placeholder']]);
    expect(problemWith(root, placeholder, planted)).toBeUndefined();
    expect(problemWith(root, placeholder, new Map())).toMatch(/not in the allowlist/);
    const head = git(root, 'rev-parse', 'HEAD').stdout;
    expect(problemWith(root, head, new Map())).toBeUndefined();
    expect(hexRuns(`job ${'1'.repeat(8)} and ${'e'.repeat(7)}`)).toEqual(['e'.repeat(7)]);
  });

  test('a run that is a listed development tip, or an abbreviation of one, is accepted', () => {
    const full = ['0123456789abcdef', '0123456789abcdef', '01234567'].join('');
    expect(full).toHaveLength(40);
    expect(problemWith(root, full, new Map(), [full])).toBeUndefined();
    expect(problemWith(root, full.slice(0, 8), new Map(), [full])).toBeUndefined();
    expect(problemWith(root, full, new Map(), [])).toMatch(/not in the allowlist/);
    expect(problemWith(root, 'fedcba9876', new Map(), [full])).toMatch(/not in the allowlist/);
  });

  describe('the commit branch with a real non-ancestor commit', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'docs-cites-commit-'));
    afterAll(() => rmSync(scratch, { recursive: true, force: true }));

    const commit = (message: string): void => {
      const made = git(
        scratch,
        '-c',
        'user.name=test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--quiet',
        '--allow-empty',
        '-m',
        message,
      );
      expect(made.status).toBe(0);
    };

    // The history: an ancestor of HEAD, and a commit on a side branch that HEAD does not contain.
    expect(git(scratch, 'init', '--quiet').status).toBe(0);
    commit('ancestor');
    const ancestor = git(scratch, 'rev-parse', 'HEAD').stdout;
    commit('side');
    const side = git(scratch, 'rev-parse', 'HEAD').stdout;
    expect(git(scratch, 'checkout', '--quiet', '--detach', ancestor).status).toBe(0);
    expect(git(scratch, 'merge-base', '--is-ancestor', side, 'HEAD').status).not.toBe(0);

    test('a non-ancestor commit that merely prefixes a listed tip is flagged', () => {
      const run = side.slice(0, 12);
      const listed = run + '0'.repeat(28);
      expect(listed).toHaveLength(40);
      expect(listed).not.toBe(side);
      expect(problemWith(scratch, run, new Map(), [listed])).toMatch(/not an ancestor of HEAD/);
      expect(problemWith(scratch, side, new Map(), [listed])).toMatch(/not an ancestor of HEAD/);
    });

    test('a non-ancestor commit that is itself a listed tip is accepted, and an ancestor needs no listing', () => {
      expect(problemWith(scratch, side, new Map(), [side])).toBeUndefined();
      expect(problemWith(scratch, ancestor, new Map(), [])).toBeUndefined();
      expect(problemWith(scratch, side, new Map(), [])).toMatch(/not an ancestor of HEAD/);
    });
  });

  describe('the shared git helper', () => {
    test('allows a 300 second timeout, and a failing command is a status, never a throw', () => {
      expect(GIT_TIMEOUT_MS).toBe(300_000);
      const failed = git(root, 'rev-parse', '--verify', '--quiet', 'refs/heads/no-such-branch');
      expect(failed.status).not.toBe(0);
      expect(failed.stdout).toBe('');
    });

    test('never prompts for credentials', () => {
      const before = process.env.GIT_TERMINAL_PROMPT;
      process.env.GIT_TERMINAL_PROMPT = '1';
      try {
        const env = git(root, '-c', 'alias.show-env=!echo "$GIT_TERMINAL_PROMPT"', 'show-env');
        expect(env.stdout).toBe('0');
      } finally {
        if (before === undefined) delete process.env.GIT_TERMINAL_PROMPT;
        else process.env.GIT_TERMINAL_PROMPT = before;
      }
    });

    test('the checkout under test is not shallow, so there is no history problem', () => {
      expect(historyProblem(root)).toBeUndefined();
      expect(isShallow(root)).toBe(false);
    });
  });

  describe('in a shallow checkout', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'docs-cites-'));
    afterAll(() => rmSync(scratch, { recursive: true, force: true }));

    const shallowClone = (name: string): string => {
      const dir = join(scratch, name);
      const cloned = git(scratch, 'clone', '--quiet', '--depth', '1', `file://${root}`, dir);
      expect(cloned.status).toBe(0);
      expect(isShallow(dir)).toBe(true);
      return dir;
    };

    test('a shallow clone that cannot be deepened fails with one message and names no id as a non-commit', () => {
      const dir = shallowClone('no-remote');
      expect(git(dir, 'remote', 'remove', 'origin').status).toBe(0);
      const problems = citeProblems(dir, allowed);
      expect(problems).toEqual([
        'the checkout is shallow, so commit ids cannot be resolved; set GIT_DEPTH: 0 on this job',
      ]);
      expect(problems.some((problem) => problem.includes('is not a commit'))).toBe(false);
    });

    test('a shallow clone that can be deepened has no history problem once historyProblem has deepened it', () => {
      const dir = shallowClone('helper-order');
      expect(historyProblem(dir)).toBeUndefined();
      expect(isShallow(dir)).toBe(false);
    });

    test('a shallow clone that can be deepened is deepened once and then checked like a full one', () => {
      const dir = shallowClone('with-remote');
      expect(citeProblems(dir, allowed)).toEqual([]);
      expect(isShallow(dir)).toBe(false);
    });
  });
});
