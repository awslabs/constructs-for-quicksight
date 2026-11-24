// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = join(__dirname, '..');
const script = 'scripts/scrub-check.sh';
const denylist = 'scripts/scrub-denylist.txt';

// An internal-shaped registry host and a stand-in project term, spelled from fragments so this file never holds the plain form.
const internalRegistry = ['npm', 'internal', 'a2z', 'com'].join('.');
const projectWord = ['zqx', 'proj'].join('');
const placeholderId = ['1111', '2222', '3333'].join('');
const realLookingId = ['4040', '5050', '6060'].join('');

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
}

/** A throwaway git repository holding the real script and denylist plus the given tracked files. */
function repoWith(files: Record<string, string>, terms: string[] = [projectWord]): string {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-scrub-yarn-'));
  dirs.push(dir);
  git(dir, 'init', '-q');
  mkdirSync(join(dir, 'scripts'));
  cpSync(join(repoRoot, script), join(dir, script));
  cpSync(join(repoRoot, denylist), join(dir, denylist));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  git(dir, 'add', '-A');
  // A stand-in project-term list with an UNANCHORED word, so the project-term pass runs, a clean repository exits 0, and a
  // base64 string that happens to hold the word is a chance hit the pass must not report in a checksum field.
  writeFileSync(join(dir, 'scripts/scrub-denylist.local.txt'), `${terms.join('\n')}\n`);
  return dir;
}

function scrub(dir: string): { status: number | null; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CFQ_SCRUB_DENYLIST;
  const result = spawnSync('bash', [script], { cwd: dir, encoding: 'utf8', env });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function lock(...entries: string[]): string {
  return ['# yarn lockfile v1', '', ...entries, ''].join('\n');
}

describe('yarn.lock in the tree scan', () => {
  it('a yarn.lock resolved host outside the public registries is a finding', () => {
    const body = lock(
      'left-pad@^1.3.0:',
      '  version "1.3.0"',
      `  resolved "https://${internalRegistry}/left-pad/-/left-pad-1.3.0.tgz#0123456789abcdef"`,
    );
    const run = scrub(repoWith({ 'yarn.lock': body, 'README.md': 'plain text\n' }));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('yarn.lock:5:');
  });

  it('a project term in a resolved host is a finding, named by its list index only', () => {
    const body = lock(
      'left-pad@^1.3.0:',
      '  version "1.3.0"',
      `  resolved "https://${projectWord}.registry.example/left-pad/-/left-pad-1.3.0.tgz#0123456789abcdef"`,
    );
    const run = scrub(repoWith({ 'yarn.lock': body, 'README.md': 'plain text\n' }));
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/yarn\.lock:5:\d+/);
    expect(run.stdout).not.toContain(projectWord);
    expect(run.stderr).not.toContain(projectWord);
  });

  it('a checksum line that embeds a term-looking substring stays quiet', () => {
    // Base64 integrity strings are long and random, so a short project word occurs in one by chance; a host-shaped substring
    // is planted too. The checksum token is stripped from each line before the term scan, so neither is read.
    const body = lock(
      'left-pad@^1.3.0:',
      '  version "1.3.0"',
      '  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#0123456789abcdef"',
      `  integrity sha512-Qk9${projectWord}Zt/aB+c4Rm7==`,
      `  integrity sha512-Hq2.${['a2z', 'com'].join('.')}Xv/9+==`,
    );
    const run = scrub(repoWith({ 'yarn.lock': body, 'README.md': 'plain text\n' }));
    expect(run.stdout).not.toContain('yarn.lock:');
    expect(run.status).toBe(0);
    // Control: the same word in a tracked file that is not a lockfile is a finding, so the stand-in term is live.
    const control = scrub(repoWith({ 'notes.md': `AAA${projectWord}BBB\n` }));
    expect(control.status).toBe(1);
    expect(control.stdout).toContain('notes.md:1:');
  });

  it('public-registry yarn.lock entries stay quiet, and so does the real lockfile', () => {
    const body = lock(
      'left-pad@^1.3.0:',
      '  version "1.3.0"',
      '  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#0123456789abcdef"',
      '',
      'right-pad@^1.0.0:',
      '  version "1.0.0"',
      '  resolved "https://registry.npmjs.org/right-pad/-/right-pad-1.0.0.tgz#fedcba9876543210"',
    );
    const planted = scrub(repoWith({ 'yarn.lock': body, 'README.md': 'plain text\n' }));
    expect(planted.stdout).not.toContain('yarn.lock:');
    expect(planted.status).toBe(0);

    // The real tree's lockfiles, in the same run shape: every resolved host in them is public.
    const real = scrub(
      repoWith({
        'yarn.lock': readFileSync(join(repoRoot, 'yarn.lock'), 'utf8'),
        'tools/jsii-dry/yarn.lock': readFileSync(
          join(repoRoot, 'tools/jsii-dry/yarn.lock'),
          'utf8',
        ),
      }),
    );
    expect(real.stdout).not.toContain('yarn.lock:');
    expect(real.status).toBe(0);
  });

  it('an internal host beside a public one on a single yarn.lock line still flags', () => {
    // Both hosts share one line, so the allow filter has to remove only the public token.
    const body = lock(
      'left-pad@^1.3.0:',
      '  version "1.3.0"',
      `  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#0123456789abcdef" "https://${internalRegistry}/left-pad"`,
    );
    const run = scrub(repoWith({ 'yarn.lock': body, 'README.md': 'plain text\n' }));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('yarn.lock:5:');
  });

  it('a lockfile below the root is scanned the same way', () => {
    const body = lock(
      'left-pad@^1.3.0:',
      '  version "1.3.0"',
      `  resolved "https://${internalRegistry}/left-pad/-/left-pad-1.3.0.tgz#0123456789abcdef"`,
    );
    const run = scrub(repoWith({ 'tools/x/yarn.lock': body, 'README.md': 'plain text\n' }));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('tools/x/yarn.lock:5:');
  });

  it('a registry field with no scheme is read as a host too', () => {
    const body = lock(
      'left-pad@^1.3.0:',
      '  version "1.3.0"',
      `  registry ${internalRegistry}/left-pad`,
    );
    const run = scrub(repoWith({ 'yarn.lock': body, 'README.md': 'plain text\n' }));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('yarn.lock:5:');
  });

  it('the constant words of the lockfile format read nothing: a term anchored on the field word, scheme or version never fires', () => {
    // Each term matches the raw lockfile line (so the git grep pre-filter hits) but only the removed field word and scheme.
    const terms = ['^\\s*resolved\\s+"https', '^\\s*version\\s+"\\d', '^\\s*integrity\\s+sha512'];
    const body = lock(
      'left-pad@^1.3.0:',
      '  version "1.3.0"',
      '  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#0123456789abcdef"',
      '  integrity sha512-Qk9abcdefZt/aB+c4Rm7==',
    );
    const quiet = scrub(repoWith({ 'yarn.lock': body, 'README.md': 'plain text\n' }, terms));
    expect(quiet.stdout).toBe('');
    expect(quiet.status).toBe(0);
    // Control: the same three lines in a file that is not a lockfile fire all three terms, so the terms are live.
    const control = scrub(repoWith({ 'notes.md': body }, terms));
    expect(control.status).toBe(1);
    expect(control.stdout.split('\n').filter(Boolean)).toHaveLength(3);
  });

  it('a private-scope package name is read: the entry header, a dependency line and a public-registry tarball path', () => {
    const scoped = `@${projectWord}/core`;
    const body = lock(
      `"${scoped}@^1.0.0":`,
      '  version "1.0.0"',
      `  resolved "https://registry.yarnpkg.com/${scoped}/-/core-1.0.0.tgz#0123456789abcdef"`,
      '',
      'consumer@^2.0.0:',
      '  version "2.0.0"',
      '  dependencies:',
      `    "${scoped}" "^1.0.0"`,
    );
    const run = scrub(repoWith({ 'yarn.lock': body, 'README.md': 'plain text\n' }));
    expect(run.status).toBe(1);
    const lines = run.stdout
      .split('\n')
      .filter(Boolean)
      .map((hit) => hit.split(':')[1])
      .sort();
    // Header (3), tarball path (5) and dependency line (10); the project term is named by its index only.
    expect(lines).toEqual(['10', '3', '5']);
    expect(run.stdout).not.toContain(projectWord);
    // Control: the same lockfile with an unrelated scope is quiet.
    const quiet = scrub(
      repoWith({ 'yarn.lock': body.split(projectWord).join('plainscope'), 'README.md': 'x\n' }),
    );
    expect(quiet.status).toBe(0);
  });

  it('a Berry-format lockfile is read: a project term in an entry or a resolution fires, a checksum value does not', () => {
    const berry = (checksum: string): string =>
      [
        '__metadata:',
        '  version: 6',
        '  cacheKey: 8',
        '',
        `"@${projectWord}/core@npm:^1.0.0":`,
        '  version: 1.0.0',
        `  resolution: "@${projectWord}/core@npm:1.0.0"`,
        `  checksum: 10c0/${checksum}`,
        '  languageName: node',
        '  linkType: hard',
        '',
      ].join('\n');
    const hex = `${'a1'.repeat(20)}c0ffee${'b2'.repeat(40)}`;
    const flagged = scrub(
      repoWith({ 'yarn.lock': berry(hex), 'README.md': 'x\n' }, [projectWord, 'c0ffee']),
    );
    expect(flagged.status).toBe(1);
    const hits = flagged.stdout
      .split('\n')
      .filter(Boolean)
      .map((hit) => hit.split(':').slice(0, 2).join(':'))
      .sort();
    // The header (line 5) and the resolution (line 7); the checksum on line 8 holds the second term and is not a hit.
    expect(hits).toEqual(['yarn.lock:5', 'yarn.lock:7']);
    const quietBody = berry(hex).split(projectWord).join('plainscope');
    const quiet = scrub(repoWith({ 'yarn.lock': quietBody, 'README.md': 'x\n' }, ['c0ffee']));
    expect(quiet.stdout).toBe('');
    expect(quiet.status).toBe(0);
    // Control: the second term in a non-lockfile is a finding.
    expect(scrub(repoWith({ 'notes.md': 'x c0ffee y\n' }, ['c0ffee'])).status).toBe(1);
  });

  it('the account-id pass still reads the whole lockfile', () => {
    const planted = lock(
      'left-pad@^1.3.0:',
      '  version "1.3.0"',
      '  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#0123456789abcdef"',
      `  # awsAccountId ${realLookingId}`,
    );
    const flagged = scrub(repoWith({ 'yarn.lock': planted, 'README.md': 'plain text\n' }));
    expect(flagged.status).toBe(1);
    expect(flagged.stdout).toContain('yarn.lock:6:');
    const quiet = scrub(repoWith({ 'yarn.lock': planted.replace(realLookingId, placeholderId) }));
    expect(quiet.stdout).not.toContain('yarn.lock:');
    expect(quiet.status).toBe(0);
  });
});
