// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  charmaps,
  cOrder,
  createLocaleHost,
  eLower,
  eUpper,
  expectedFold,
  foldGuardProblem,
  foldProbeLine,
  foldsOnHost,
  hostC,
  hostChosen,
  hostLocaleListing,
  hostNonC,
  probedLocales,
  seenLocales,
  type Observe,
} from './support/locale-host';

const repoRoot = join(__dirname, '..');
const script = 'scripts/release-check.sh';
const localList = 'scripts/scrub-denylist.local.txt';
const denylist = 'scripts/scrub-denylist.txt';
const projectTerm = 'exampleprojectname';
const localListBody = `# sample: ${projectTerm}\n\\b${projectTerm}\\b\n`;

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});
// The fake-host harness is shared with test/scrub-check.test.ts.
const { stubLocaleEnv, noLocaleEnv, fakeHost } = createLocaleHost((dir) => dirs.push(dir));

// The identity of every commit that these tests make. commitBytes writes the same name and address into the bytes that it computes.
const identity = { name: 't', email: 't@example.invalid' };

// An empty configuration file in a directory of its own, and the variables that make git read it in place of the configuration of
// the machine. A setting of the user or of the system changes what git prints or stores, and these tests compute both: log.decorate
// puts the names of refs on a commit line, core.abbrev lengthens the ids of an index line, and commit.gpgSign signs a commit, so its
// id is not the one that was computed. GIT_CONFIG_GLOBAL and GIT_CONFIG_NOSYSTEM leave the files of the machine out in git 2.32 and
// later. An older git reads neither, so HOME and XDG_CONFIG_HOME name the empty directory as well, which is where every version
// looks for the configuration of the user.
const emptyConfigDir = mkdtempSync(join(tmpdir(), 'cfq-gitconfig-'));
dirs.push(emptyConfigDir);
const emptyConfig = join(emptyConfigDir, 'config');
writeFileSync(emptyConfig, '');
const noMachineConfig: NodeJS.ProcessEnv = {
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_CONFIG_NOSYSTEM: '1',
  HOME: emptyConfigDir,
  XDG_CONFIG_HOME: emptyConfigDir,
};

/**
 * The environment of a git command of these tests: no configuration of the machine, the identity above, and `extra` over both. It
 * starts from `base`, the environment of the process unless a test names another to show what the machine would have added.
 */
const gitEnv = (
  extra: Record<string, string> = {},
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv => ({
  ...base,
  ...noMachineConfig,
  GIT_AUTHOR_NAME: identity.name,
  GIT_AUTHOR_EMAIL: identity.email,
  GIT_COMMITTER_NAME: identity.name,
  GIT_COMMITTER_EMAIL: identity.email,
  ...extra,
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: gitEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
}

/** A throwaway repository on branch main with the script, one commit per entry of `history`, then an untracked local list. */
function repoWithHistory(
  history: Record<string, string | Buffer>[],
  localTerms: string | null = localListBody,
  withDenylist = true,
): string {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-release-'));
  dirs.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  mkdirSync(join(dir, 'scripts'));
  cpSync(join(repoRoot, script), join(dir, script));
  if (withDenylist) {
    cpSync(join(repoRoot, denylist), join(dir, denylist));
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'scripts');
  for (const [i, files] of history.entries()) {
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', `step ${i}`);
  }
  if (localTerms !== null) {
    writeFileSync(join(dir, localList), localTerms);
  }
  return dir;
}

function release(
  dir: string,
  args: string[] = [],
  env: Record<string, string> = {},
  scriptPath: string = script,
): Run {
  const base: NodeJS.ProcessEnv = { ...process.env };
  delete base.CFQ_SCRUB_DENYLIST;
  const result = spawnSync('bash', [scriptPath, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...base, ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const realGrep = spawnSync('sh', ['-c', 'command -v grep'], { encoding: 'utf8' }).stdout.trim();

/**
 * Environment for a grep stub first on PATH: every call goes to the real grep, the preflight probe
 * `-qP a` included, except a call whose argument string holds `failOn`, which exits 2.
 */
function stubGrepEnv(failOn: string): Record<string, string> {
  const stubDir = mkdtempSync(join(tmpdir(), 'cfq-stub-'));
  dirs.push(stubDir);
  const body = [
    '#!/bin/sh',
    `case "$*" in '-qP a') exec "$STUB_REAL_GREP" "$@" ;; esac`,
    'case "$*" in *"$STUB_FAIL_MATCH"*) exit 2 ;; esac',
    'exec "$STUB_REAL_GREP" "$@"',
    '',
  ].join('\n');
  writeFileSync(join(stubDir, 'grep'), body);
  chmodSync(join(stubDir, 'grep'), 0o755);
  return {
    PATH: `${stubDir}:${process.env.PATH ?? ''}`,
    STUB_REAL_GREP: realGrep,
    STUB_FAIL_MATCH: failOn,
  };
}

/** The script text with one exact piece replaced; throws when the piece is not there exactly once. */
function mutate(source: string, from: string, to: string): string {
  const parts = source.split(from);
  if (parts.length !== 2) {
    throw new Error(`mutation anchor found ${parts.length - 1} times: ${from}`);
  }
  return parts.join(to);
}

// A UTF-8 byte order mark, built from its code point (an editor would materialize a literal escape).
const bom = String.fromCharCode(0xfeff);

describe('scripts/release-check.sh', () => {
  test('flags a project term that was committed and removed again, by term index and count only', () => {
    const dir = repoWithHistory([
      { 'notes.md': `built for ${projectTerm} dashboards\n` },
      { 'notes.md': 'built for dashboards\n' },
    ]);
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 2 of the list occurs in');
    expect(run.stderr).not.toContain(projectTerm);
    expect(run.stdout).toBe('');
  });

  test('passes a history that never held a term and names the scan it ran', () => {
    const run = release(repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]));
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(
      'release-check: history scan over 2 commits reachable from main and every other ref of the repository',
    );
    expect(run.stderr).toContain('release-check: 1 project terms scanned');
  });

  test('names the branch it scanned as the one to push, and says so in the header', () => {
    const run = release(repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]));
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(
      'release-check: history scan over 2 commits reachable from main and every other ref of the repository (run it on the branch you will push)',
    );
    const header = readFileSync(join(repoRoot, script), 'utf8').split('\n').slice(0, 40).join('\n');
    expect(header).toContain('run on the branch you will push');
  });

  test("RELEASE.md's history section describes the squashed delivery to the public home", () => {
    const doc = readFileSync(join(repoRoot, 'RELEASE.md'), 'utf8');
    const start = doc.indexOf('## Publishing the history');
    expect(start).toBeGreaterThan(-1);
    const rest = doc.slice(start + 3);
    const next = rest.indexOf('\n## ');
    const section = next === -1 ? rest : rest.slice(0, next);
    expect(section).toContain('git checkout --orphan publish');
    expect(section).toContain('scripts/release-check.sh --project-terms');
    expect(section).toContain('--branch publish');
    expect(section).toContain('the private list kept outside the repository');
    expect(section).toContain(
      "git log --format='%an <%ae>%n%cn <%ce>' <base>..<tip> | sort | uniq -c",
    );
    expect(section).toContain('one branch, one tag');
    expect(section).toContain('author and committer identity of every commit');
    expect(section).toContain('exits 4');
    expect(section).toContain('v1.0.0');
    expect(section).toContain('development record');
    expect(section).toContain('docs-commit-cites');
  });

  test('RELEASE.md runs the history gate on a delivery repository that holds only the squashed branch', () => {
    const doc = readFileSync(join(repoRoot, 'RELEASE.md'), 'utf8');
    // The old gate text read the development history as the published one and prescribed purging it.
    expect(doc).not.toContain('history is purged');
    expect(doc).not.toContain('from a checkout of the default branch');
    const start = doc.indexOf('## Publishing the history');
    const rest = doc.slice(start + 3);
    const next = rest.indexOf('\n## ');
    const section = next === -1 ? rest : rest.slice(0, next);
    // The scan reads every local branch and tag, so the squash is made in a new repository, not in the development clone.
    expect(section).toContain('git init');
    expect(section).toContain('git archive');
    expect(section).toContain('only the squashed branch');
    expect(section.indexOf('git init')).toBeLessThan(section.indexOf('scripts/release-check.sh'));
    // Item 2 of the gate points at the section instead of carrying its own history wording.
    const before = doc.slice(doc.indexOf('## Before any publish'), start);
    expect(before).toContain('Publishing the history');
  });

  // The generic shapes and the account-id shapes of scripts/scrub-check.sh, read over the history. The values
  // are assembled from fragments: this file is a tracked file that `yarn scrub-check` scans.
  const historyHost = ['leaked', 'a2z', 'com'].join('.');
  const historyId = ['9876', '5432', '1098'].join('');
  const allowedHost = ['docs', 'aws', 'amazon', 'com'].join('.');

  test('flags an internal host that was committed and removed again, by pattern only and never the host', () => {
    const run = release(
      repoWithHistory([
        { 'notes.md': `see https://${historyHost}/x\n` },
        { 'notes.md': 'see nothing\n' },
      ]),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(
      /release-check: generic term \d+ of scripts\/scrub-denylist\.txt occurs in \d+ history line\(s\) of main/,
    );
    expect(run.stderr).not.toContain(historyHost);
    expect(run.stdout).toBe('');
  });

  test('flags a non-placeholder account id that was committed and removed, never printing its digits', () => {
    const run = release(
      repoWithHistory([
        { 'cfg.json': `{"awsAccountId": "${historyId}"}\n` },
        { 'cfg.json': '{}\n' },
      ]),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      'release-check: an account id in context that is not a documentation placeholder occurs in',
    );
    expect(run.stderr).not.toContain(historyId);
    expect(run.stdout).toBe('');
    const placeholder = release(
      repoWithHistory([{ 'cfg.json': '{"awsAccountId": "123456789012"}\n' }]),
    );
    expect(placeholder.status).toBe(0);
  });

  // The lockfile history is read with its checksum tokens, field words and URL schemes removed: what is left (names, hosts, paths) goes
  // through the generic terms and the allow lines as free text, its whole diff goes through the account-id shape, and the checksum
  // fields (long base64 strings that match a term by accident) are never matched.
  const lockBody = (...fields: string[]): string =>
    `# yarn lockfile v1\n\npkg@^1.0.0:\n  version "1.0.0"\n${fields.map((f) => `  ${f}\n`).join('')}`;
  const lockTarball = (host: string): string =>
    `resolved "https://${host}/pkg/-/pkg-1.0.0.tgz#0123456789abcdef"`;

  test('a yarn.lock host that reached history and was removed is still a history finding', () => {
    const run = release(
      repoWithHistory([
        { 'yarn.lock': lockBody(lockTarball(historyHost)) },
        { 'yarn.lock': '# yarn lockfile v1\n' },
      ]),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(
      /release-check: generic term \d+ of scripts\/scrub-denylist\.txt occurs in \d+ history line\(s\) of main/,
    );
    expect(run.stderr).not.toContain(historyHost);
    expect(run.stdout).toBe('');
  });

  test('a nested lockfile and a registry field are read like the root resolved field', () => {
    const nested = release(
      repoWithHistory([{ 'tools/x/yarn.lock': lockBody(lockTarball(historyHost)) }]),
    );
    expect(nested.status).toBe(1);
    const registry = release(
      repoWithHistory([{ 'yarn.lock': lockBody(`registry ${historyHost}/pkg`) }]),
    );
    expect(registry.status).toBe(1);
  });

  test('public registries in a lockfile stay quiet, and so does a checksum line that embeds a host-shaped substring', () => {
    const run = release(
      repoWithHistory([
        {
          'yarn.lock': lockBody(
            lockTarball('registry.yarnpkg.com'),
            lockTarball('registry.npmjs.org'),
            `integrity sha512-Qk9${historyHost}Zt/aB+c4Rm7==`,
          ),
        },
      ]),
    );
    expect(run.stderr).not.toMatch(/generic term \d+ of/);
    expect(run.status).toBe(0);
    // Control: the same host-shaped text in a file that is not a lockfile is a finding.
    const control = release(repoWithHistory([{ 'notes.md': `Qk9${historyHost}Zt\n` }]));
    expect(control.status).toBe(1);
  });

  test('an internal host beside a public one on a single lockfile line still fires', () => {
    const run = release(
      repoWithHistory([
        {
          'yarn.lock': lockBody(
            `${lockTarball('registry.yarnpkg.com')} "https://${historyHost}/p"`,
          ),
        },
      ]),
    );
    expect(run.status).toBe(1);
  });

  test('the account-id shape reads the whole lockfile history, a bare principal included, and placeholders stay quiet', () => {
    const flagged = release(
      repoWithHistory([
        {
          'yarn.lock': lockBody(lockTarball('registry.yarnpkg.com'), `# awsAccountId ${historyId}`),
        },
        { 'yarn.lock': '# yarn lockfile v1\n' },
      ]),
    );
    expect(flagged.status).toBe(1);
    expect(flagged.stderr).toContain(
      'an account id in context that is not a documentation placeholder',
    );
    expect(flagged.stderr).not.toContain(historyId);
    const principal = release(
      repoWithHistory([{ 'policy.json': `{"Principal": {"AWS": "${historyId}"}}\n` }]),
    );
    expect(principal.status).toBe(1);
    const placeholders = release(
      repoWithHistory([
        {
          'policy.json': '{"Principal": {"AWS": "123456789012"}}\n',
          'queue.txt': 'https://sqs.us-east-1.amazonaws.com/123456789012/q\n',
          'link.txt': 'arn%3Aaws%3Aiam%3A%3A123456789012%3Aroot\n',
        },
      ]),
    );
    expect(placeholders.status).toBe(0);
  });

  describe('the account-id arms and the two-line window over the history', () => {
    const placeholderId = '111122223333';
    /** The count N of "occurs in N history match(es)", or null when the message is absent. */
    const matchCount = (run: Run): number | null => {
      const found = /not a documentation placeholder occurs in (\d+) history match/.exec(
        run.stderr,
      );
      return found === null ? null : Number(found[1]);
    };
    const windowCount = (run: Run): number | null => {
      const found =
        /after an account key, not a documentation placeholder, occurs in (\d+) history window/.exec(
          run.stderr,
        );
      return found === null ? null : Number(found[1]);
    };

    test('every single-line arm added after the first six fires on a live id and stays quiet on the placeholder', () => {
      const files = (id: string): Record<string, string> => ({
        'owner.md': `ownerAccountId: ${id}\n`,
        'source.md': `sourceAccountId: ${id}\n`,
        'number.md': `account_number = "${id}"\n`,
        'deploy.sh': `export CDK_DEPLOY_ACCOUNT=${id}\n`,
        'principal-array.json': `{"Principal": {"AWS": ["${id}"]}}\n`,
        'principal.yml': `Principal:\n  AWS: ${id}\n`,
        'queue.md': `https://sqs.us-east-1.amazonaws.com/${id}/jobs\n`,
        'encoded.md': `arn%3Aaws%3Aiam%3A%3A${id}%3Arole%2Fdeploy\n`,
      });
      const live = release(repoWithHistory([files(historyId)]));
      expect(live.status).toBe(1);
      expect(matchCount(live)).toBe(Object.keys(files(historyId)).length);
      expect(live.stderr).not.toContain(historyId);
      const quiet = release(repoWithHistory([files(placeholderId)]));
      expect([quiet.status, matchCount(quiet)]).toEqual([0, null]);
    });

    test('an id that reached history and was removed is still found, whatever the key prefix', () => {
      const run = release(
        repoWithHistory([{ 'x.md': `crossAccountId: ${historyId}\n` }, { 'x.md': 'gone\n' }]),
      );
      expect(run.status).toBe(1);
    });

    test('a key line and an id on the next line are a window finding, and a placeholder or a gap is not', () => {
      const yaml = release(
        repoWithHistory([{ 'a.yml': `deploy:\n  accountId:\n    "${historyId}"\n` }]),
      );
      expect(yaml.status).toBe(1);
      expect(windowCount(yaml)).toBe(1);
      expect(yaml.stderr).not.toContain(historyId);
      const wrapped = release(
        repoWithHistory([
          { 'p.json': `{\n  "Principal": {\n    "AWS": [\n      "${historyId}"\n    ]\n  }\n}\n` },
        ]),
      );
      expect([wrapped.status, windowCount(wrapped)]).toEqual([1, 1]);
      const placeholder = release(
        repoWithHistory([{ 'a.yml': `accountId:\n  "${placeholderId}"\n` }]),
      );
      expect([placeholder.status, windowCount(placeholder)]).toEqual([0, null]);
      const gap = release(
        repoWithHistory([
          { 'a.md': `account:\nsome text\n${historyId}\nmore\naccount:\nx\nx\n${historyId}\n` },
        ]),
      );
      expect([gap.status, windowCount(gap)]).toEqual([0, null]);
      const digitKey = release(repoWithHistory([{ 'a.md': `Step 3 account:\n${historyId}\n` }]));
      expect([digitKey.status, windowCount(digitKey)]).toEqual([0, null]);
    });

    test('an ARN or queue URL on the line after a key is counted once (match arm), not again by the window', () => {
      const run = release(
        repoWithHistory([
          {
            'p.yml': `Principal:\n  AWS:\n    - arn:aws:iam::${historyId}:root\n`,
            'q.yml': `account:\n  https://sqs.us-east-1.amazonaws.com/${historyId}/jobs\n`,
          },
        ]),
      );
      expect([run.status, matchCount(run), windowCount(run)]).toEqual([1, 2, null]);
      const bare = release(repoWithHistory([{ 'b.yml': `account:\n  ${historyId}\n` }]));
      expect([bare.status, windowCount(bare)]).toEqual([1, 1]);
    });

    test('key prefixes that hold a digit (s3_, ec2) are account keys', () => {
      const files = (id: string): Record<string, string> => ({
        's3.md': `s3_account_id = "${id}"\n`,
        'ec2.md': `ec2AccountId: ${id}\n`,
      });
      const live = release(repoWithHistory([files(historyId)]));
      expect([live.status, matchCount(live)]).toEqual([1, 2]);
      const quiet = release(repoWithHistory([files(placeholderId)]));
      expect([quiet.status, matchCount(quiet)]).toEqual([0, null]);
    });

    test('a bare number with no key above it stays quiet, and a key above a long hex hash is not a finding', () => {
      const run = release(
        repoWithHistory([
          {
            'bare.md': `Totals follow.\n${historyId}\n`,
            'hash.md': `account:\n${'a1b2c3d4'.repeat(5)}\n`,
          },
        ]),
      );
      expect([run.status, windowCount(run)]).toEqual([0, null]);
    });
  });

  describe('a lockfile is read as text once its checksums are removed', () => {
    const lockLines = (...entries: string[]): string =>
      ['# yarn lockfile v1', '', ...entries, ''].join('\n');
    // Both the generic and the project-term pass read the lockfile as reduced text (checksum tokens removed), as scrub-check does.
    const genericHit = (run: Run): boolean => /generic term \d+ of/.test(run.stderr);

    test('a host in a lockfile line that is not a resolved or registry field (a dependency URL, a Berry resolution) is a finding', () => {
      const v1 = lockLines(
        'consumer@^2.0.0:',
        '  version "2.0.0"',
        '  dependencies:',
        `    "pkg" "https://${historyHost}/pkg.tgz"`,
      );
      const berry = [
        '__metadata:',
        '  version: 6',
        '',
        '"pkg@npm:^1.0.0":',
        '  version: 1.0.0',
        `  resolution: "pkg@https://${historyHost}/pkg.tgz"`,
        '  languageName: node',
        '',
      ].join('\n');
      for (const body of [v1, berry]) {
        const run = release(repoWithHistory([{ 'yarn.lock': body }]));
        expect([run.status, genericHit(run)]).toEqual([1, true]);
        expect(run.stderr).not.toContain(historyHost);
      }
    });

    test('a Berry checksum value that embeds a host-shaped substring is not read', () => {
      const body = [
        '__metadata:',
        '  version: 6',
        '',
        '"pkg@npm:^1.0.0":',
        '  version: 1.0.0',
        `  checksum: 10c0/${'a1'.repeat(10)}${historyHost}${'b2'.repeat(10)}`,
        '  languageName: node',
        '',
      ].join('\n');
      const run = release(repoWithHistory([{ 'yarn.lock': body }]));
      expect([run.status, genericHit(run)]).toEqual([0, false]);
      // Control: the same value on a line that is not a checksum field is a finding.
      const control = release(
        repoWithHistory([{ 'yarn.lock': body.replace('checksum:', 'note:') }]),
      );
      expect([control.status, genericHit(control)]).toEqual([1, true]);
    });

    test('a project term inside a checksum value is not a finding, while the same term in a name or in any other file is', () => {
      const checksum = `  integrity sha512-ab/${projectTerm}/cd==`;
      const body = lockLines('pkg@^1.0.0:', '  version "1.0.0"', checksum);
      const quiet = release(repoWithHistory([{ 'yarn.lock': body }]));
      expect(quiet.status).toBe(0);
      // Controls: the raw value in a non-lockfile fires, and the term in a lockfile name line fires.
      const raw = release(repoWithHistory([{ 'notes.md': `${checksum}\n` }]));
      expect([raw.status, raw.stderr]).toEqual([1, expect.stringContaining('project term 2')]);
      const named = release(
        repoWithHistory([{ 'yarn.lock': lockLines(`"@${projectTerm}/pkg@^1.0.0":`, checksum) }]),
      );
      expect([named.status, named.stderr]).toEqual([1, expect.stringContaining('project term 2')]);
    });

    test('a lockfile under test/fixtures/scrub is left alone, as scrub-check leaves it', () => {
      const body = lockLines(
        'pkg@^1.0.0:',
        `  dependencies "https://${historyHost}/p"`,
        `  account_id "${historyId}"`,
      );
      const fixture = release(repoWithHistory([{ 'test/fixtures/scrub/yarn.lock': body }]));
      expect(fixture.status).toBe(0);
      const real = release(repoWithHistory([{ 'tools/yarn.lock': body }]));
      expect(real.status).toBe(1);
    });

    test('a lockfile diff header does not reach the term text, and a nested lockfile is read like the root one', () => {
      const nested = release(
        repoWithHistory([{ 'tools/x/yarn.lock': lockLines('pkg@^1.0.0:', '  version "1.0.0"') }]),
      );
      expect([nested.status, genericHit(nested)]).toEqual([0, false]);
      const leaked = release(
        repoWithHistory([
          {
            'tools/x/yarn.lock': lockLines(
              'pkg@^1.0.0:',
              `  dependencies "https://${historyHost}/p"`,
            ),
          },
        ]),
      );
      expect([leaked.status, genericHit(leaked)]).toEqual([1, true]);
    });
  });

  test('the allow lines apply to the history, a leak beside an allowed host still fires, and a longer host that merely starts with an allowed one is its own token', () => {
    const allowed = release(
      repoWithHistory([{ 'notes.md': `https://${allowedHost}/quicksight/x\n` }]),
    );
    expect(allowed.status).toBe(0);
    expect(allowed.stderr).toContain(
      'generic terms and the account-id shape scanned against the history of main',
    );
    const beside = release(
      repoWithHistory([{ 'notes.md': `${allowedHost} and ${historyHost}\n` }]),
    );
    expect(beside.status).toBe(1);
    // The tail of an allowed host is anchored: the same text followed by more labels is not the allowed host.
    const longer = release(repoWithHistory([{ 'notes.md': `${allowedHost}.example\n` }]));
    expect(longer.status).toBe(1);
  });

  test('the generic pass skips the two generated API.md files and test/fixtures/scrub as scrub-check.sh does, reads yarn.lock with its checksums removed, and the project-term pass still reads them', () => {
    const host = `see https://${historyHost}/x\n`;
    const excluded = release(
      repoWithHistory([
        {
          'packages/core/API.md': host,
          'packages/cdk/API.md': host,
          'test/fixtures/scrub/positive.txt': host,
        },
      ]),
    );
    expect(excluded.status).toBe(0);
    // A hand-written API.md in any other package is scanned.
    const handWritten = release(repoWithHistory([{ 'packages/other/API.md': host }]));
    expect(handWritten.status).toBe(1);
    // A host in a lockfile comment is free text once the checksum tokens are gone, so it is a finding.
    const lockComment = release(repoWithHistory([{ 'yarn.lock': `# ${host}` }]));
    expect(lockComment.status).toBe(1);
    const control = release(repoWithHistory([{ 'notes.md': host }]));
    expect(control.status).toBe(1);
    const term = release(
      repoWithHistory([{ 'packages/core/API.md': `built for ${projectTerm} dashboards\n` }]),
    );
    expect(term.status).toBe(1);
    expect(term.stderr).toContain('release-check: project term 2 of the list occurs in');
  });

  test('the host, address and account-id constants of the history scan are byte for byte the ones scripts/scrub-check.sh uses', () => {
    const constant = (text: string, name: string): string => {
      const found = new RegExp(`^${name}=(.*)$`, 'm').exec(text);
      if (found === null) {
        throw new Error(`no ${name} in the script`);
      }
      return found[1];
    };
    const scrubText = readFileSync(join(repoRoot, 'scripts/scrub-check.sh'), 'utf8');
    const releaseText = readFileSync(join(repoRoot, script), 'utf8');
    for (const name of [
      'HOST_TOKEN',
      'EMAIL_TOKEN',
      'TOKEN_EXTRACT',
      'PLACEHOLDERS',
      'account_shape',
      'LOCK_REDUCE_SED',
      'window_key',
      'key_ere',
      'id_ere',
    ]) {
      const copy = constant(releaseText, name);
      expect([name, copy.length > 20]).toEqual([name, true]);
      expect([name, copy]).toEqual([name, constant(scrubText, name)]);
    }
    // Control: one byte of drift in a copy is seen.
    expect(
      constant(mutate(releaseText, "PLACEHOLDERS='0000", "PLACEHOLDERS='0001"), 'PLACEHOLDERS'),
    ).not.toEqual(constant(scrubText, 'PLACEHOLDERS'));
  });

  test('refuses to run when the committed generic list is missing; the gate cannot skip', () => {
    const run = release(
      repoWithHistory([{ 'notes.md': 'built for dashboards\n' }], localListBody, false),
    );
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('scrub-denylist.txt');
    expect(run.stderr).toContain('missing');
  });

  test('a private term that sits only in a tag is found, and a deleted tag is not', () => {
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    git(dir, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(dir, 'notes.md'), `built for ${projectTerm} dashboards\n`);
    git(dir, 'add', 'notes.md');
    git(dir, 'commit', '-q', '-m', 'side work');
    git(dir, 'tag', 'v9');
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'branch', '-D', 'side');
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 2 of the list occurs in');
    // The count includes the commit only the tag reaches (scripts, step 0, side work).
    expect(run.stderr).toContain('release-check: history scan over 3 commits reachable from main');
    expect(run.stderr).not.toContain(projectTerm);
    git(dir, 'tag', '-d', 'v9');
    expect(release(dir).status).toBe(0);
  });

  test('a private term that sits only in another local branch is found', () => {
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    git(dir, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(dir, 'notes.md'), `built for ${projectTerm} dashboards\n`);
    git(dir, 'add', 'notes.md');
    git(dir, 'commit', '-q', '-m', 'side work');
    git(dir, 'checkout', '-q', 'main');
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 2 of the list occurs in');
  });

  /** Run git in `cwd` with a fixed identity and return its trimmed stdout. */
  function gitOut(cwd: string, ...args: string[]): string {
    const result = spawnSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: gitEnv(),
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    }
    return result.stdout.trim();
  }

  test('a term reachable only from a notes ref is a history finding', () => {
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    expect(release(dir).status).toBe(0);
    git(dir, 'notes', 'add', '-m', `reviewed for ${projectTerm}`, 'HEAD');
    // Control: the note is on refs/notes/commits only, no branch or tag reaches it.
    expect(gitOut(dir, 'for-each-ref', '--format=%(refname)', 'refs/notes')).toBe(
      'refs/notes/commits',
    );
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 2 of the list occurs in');
    expect(run.stderr).not.toContain(projectTerm);
  });

  test('a term on a remote-tracking ref is a history finding', () => {
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    git(dir, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(dir, 'notes.md'), `built for ${projectTerm} dashboards\n`);
    git(dir, 'add', 'notes.md');
    git(dir, 'commit', '-q', '-m', 'side work');
    const tip = gitOut(dir, 'rev-parse', 'HEAD');
    git(dir, 'update-ref', 'refs/remotes/origin/side', tip);
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'branch', '-q', '-D', 'side');
    expect(gitOut(dir, 'for-each-ref', '--format=%(refname)', 'refs/heads')).toBe(
      'refs/heads/main',
    );
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 2 of the list occurs in');
  });

  test('a stashed term is a history finding', () => {
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    writeFileSync(join(dir, 'notes.md'), `built for ${projectTerm} dashboards\n`);
    const stash = gitOut(dir, 'stash', 'create');
    expect(stash).toMatch(/^[0-9a-f]{40}$/);
    git(dir, 'update-ref', 'refs/stash', stash);
    git(dir, 'checkout', '-q', '--', 'notes.md');
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 2 of the list occurs in');
  });

  test('the scope line names every ref', () => {
    const run = release(repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]));
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(
      'release-check: history scan over 2 commits reachable from main and every other ref of the repository (run it on the branch you will push)',
    );
    const header = readFileSync(join(repoRoot, script), 'utf8').split('\n').slice(0, 60).join('\n');
    expect(header).toContain('every ref of the repository');
    expect(header).toContain('reflogs');
  });

  test('a private term in the message of an annotated tag on a clean commit is found', () => {
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    git(dir, 'tag', '-a', '-m', `release for ${projectTerm}`, 'v1');
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 2 of the list occurs in');
    expect(run.stderr).not.toContain(projectTerm);
    git(dir, 'tag', '-d', 'v1');
    git(dir, 'tag', 'v2');
    expect(release(dir).status).toBe(0);
  });

  // The object ids of the commit lines, the Merge lines and the index lines of `git log -p` are no text, and the project-term pass
  // reads the history with them blanked. A term of four hex letters with no word boundary is found in an id by chance (about one
  // commit id in 1,771), so without the blanking the result of a run would depend on the second that a commit was made. Each
  // repository below is made so that one kind of id holds the term, on any day: the id of an object is the sha1 of its header and
  // its bytes, so the date of a commit, or the bytes of a file, are searched until the id holds the term.
  const idTerm = 'deaf';
  const idList = `${idTerm}\n`;
  /** The id that git gives an object: the hash of "<type> <size>", a NUL byte and the bytes (sha1, or sha256 in a repository of that format). */
  const objectId = (type: string, body: string, algorithm: 'sha1' | 'sha256' = 'sha1'): string =>
    createHash(algorithm)
      .update(`${type} ${Buffer.byteLength(body)}\0`)
      .update(body)
      .digest('hex');
  /** The bytes of a commit as git stores them, with the identity of gitEnv() and one date for the author and the committer. */
  const commitBytes = (tree: string, parents: string[], epoch: number, message: string): string =>
    [
      `tree ${tree}`,
      ...parents.map((parent) => `parent ${parent}`),
      `author ${identity.name} <${identity.email}> ${epoch} +0000`,
      `committer ${identity.name} <${identity.email}> ${epoch} +0000`,
      '',
      message,
      '',
    ].join('\n');
  /** The first number from 0 up for which `holds` is true. A search that finds nothing is an error and no endless loop. */
  const firstWhere = (holds: (candidate: number) => boolean): number => {
    for (let candidate = 0; candidate < 2_000_000; candidate += 1) {
      if (holds(candidate)) return candidate;
    }
    throw new Error('no candidate makes an id that holds the term');
  };
  /** The bytes of a file, the first of which has a blob id whose first seven digits (as an index line shows it) hold the term. */
  const fileWhoseIdHoldsTheTerm = (lead: string): string =>
    `${lead} ${firstWhere((n) => objectId('blob', `${lead} ${n}\n`).slice(0, 7).includes(idTerm))}\n`;
  /** Commits what is staged on the second at which the id of the commit satisfies `holds`, and returns the id. */
  const commitWhere = (
    dir: string,
    message: string,
    holds: (id: string) => boolean,
    algorithm: 'sha1' | 'sha256' = 'sha1',
  ): string => {
    const tree = gitOut(dir, 'write-tree');
    const parents = [gitOut(dir, 'rev-parse', 'HEAD')];
    const epoch =
      1_700_000_000 +
      firstWhere((n) =>
        holds(
          objectId('commit', commitBytes(tree, parents, 1_700_000_000 + n, message), algorithm),
        ),
      );
    const date = `@${epoch} +0000`;
    const result = spawnSync('git', ['commit', '-q', '-m', message], {
      cwd: dir,
      encoding: 'utf8',
      env: gitEnv({ GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }),
    });
    if (result.status !== 0) throw new Error(`git commit failed: ${result.stderr}`);
    const id = gitOut(dir, 'rev-parse', 'HEAD');
    // Control: git made the commit that was computed, so the id holds the term as the search found.
    expect(id).toBe(objectId('commit', commitBytes(tree, parents, epoch, message), algorithm));
    return id;
  };
  /** The text that the history scan reads, as `git log` prints it. */
  const historyText = (dir: string): string =>
    gitOut(dir, 'log', '-p', '--cc', '--format=fuller', '--no-mailmap', '--all');

  /** A directory with a commit-msg hook that replaces the message of each commit with a line of its own, for core.hooksPath. */
  const hookDirectory = (): string => {
    const hooks = mkdtempSync(join(tmpdir(), 'cfq-hooks-'));
    dirs.push(hooks);
    const hook = join(hooks, 'commit-msg');
    writeFileSync(hook, '#!/bin/sh\nprintf "rewritten by a hook\\n" > "$1"\n');
    chmodSync(hook, 0o755);
    return hooks;
  };

  test('the git commands of these tests read no configuration of the machine: a configuration that decorates log lines, lengthens ids, signs commits and rewrites a message with a hook changes a command that reads it and no command that gitEnv builds (planted control)', () => {
    // The four settings that the tests of the ids cannot stand: log.decorate puts the names of refs on a commit line, core.abbrev
    // makes the ids of an index line longer than the seven digits that the tests compute, commit.gpgSign makes every commit fail or
    // carry a signature, and core.hooksPath names a commit-msg hook that rewrites the message. A commit that fails, is signed or has
    // another message is not the commit that was computed, so its id is not the one that was computed. They are planted as the
    // configuration of the user of a machine, in a HOME of their own, one at a time and then together.
    const settings: [string, string][] = [
      ['log.decorate', '[log]\n\tdecorate = short\n'],
      ['core.abbrev', '[core]\n\tabbrev = 12\n'],
      ['commit.gpgSign', '[commit]\n\tgpgSign = true\n'],
      ['core.hooksPath', `[core]\n\thooksPath = ${hookDirectory()}\n`],
    ];
    const cases: [string, string][] = [
      ...settings,
      ['all four', settings.map(([, text]) => text).join('')],
    ];
    interface Probe {
      decorated: boolean;
      abbrev: number;
      committed: boolean;
      message: string;
    }
    /**
     * What a git that runs in `dir` with `env` prints on a commit line, how long it abbreviates an id, whether it commits, and the
     * message that the newest commit has after that.
     */
    const probe = (dir: string, env: NodeJS.ProcessEnv): Probe => {
      const run = (...args: string[]): ReturnType<typeof spawnSync> =>
        spawnSync('git', args, { cwd: dir, encoding: 'utf8', env });
      const log = String(run('log', '-1', '--format=fuller').stdout);
      const abbrev = String(run('rev-parse', '--short', 'HEAD').stdout).trim().length;
      const committed = run('commit', '-q', '--allow-empty', '-m', 'probe').status === 0;
      return {
        decorated: /^commit [0-9a-f]{40,64} \(/m.test(log),
        abbrev,
        committed,
        message: String(run('log', '-1', '--format=%s').stdout).trim(),
      };
    };
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }], null);
    const clean: Probe = { decorated: false, abbrev: 7, committed: true, message: 'probe' };
    expect(probe(dir, gitEnv())).toEqual(clean);
    for (const [name, body] of cases) {
      const home = mkdtempSync(join(tmpdir(), 'cfq-machine-'));
      dirs.push(home);
      writeFileSync(join(home, '.gitconfig'), body);
      // The machine: the environment of this process, with the configuration of the user in this HOME and no variable that names
      // another file.
      const machine: NodeJS.ProcessEnv = { ...process.env, HOME: home };
      delete machine.GIT_CONFIG_GLOBAL;
      delete machine.GIT_CONFIG_SYSTEM;
      delete machine.GIT_CONFIG_NOSYSTEM;
      delete machine.XDG_CONFIG_HOME;
      // Control: a command that reads that machine, with the identity and nothing else, is changed by the setting (each of the four
      // shows in one field of the probe). The environment that gitEnv builds from the same machine is not changed.
      const reading = probe(dir, {
        ...machine,
        GIT_AUTHOR_NAME: identity.name,
        GIT_AUTHOR_EMAIL: identity.email,
        GIT_COMMITTER_NAME: identity.name,
        GIT_COMMITTER_EMAIL: identity.email,
      });
      expect([name, reading]).not.toEqual([name, clean]);
      expect([name, probe(dir, gitEnv({}, machine))]).toEqual([name, clean]);
    }
  });

  test('the helpers of this file make and read commits on a machine whose configuration decorates, abbreviates, signs and runs a hook, and no command of the file builds its own environment from the process (planted control)', () => {
    const home = mkdtempSync(join(tmpdir(), 'cfq-machine-'));
    dirs.push(home);
    const hooks = hookDirectory();
    writeFileSync(
      join(home, '.gitconfig'),
      `[log]\n\tdecorate = short\n[core]\n\tabbrev = 12\n\thooksPath = ${hooks}\n[commit]\n\tgpgSign = true\n`,
    );
    const touched = [
      'HOME',
      'GIT_CONFIG_GLOBAL',
      'GIT_CONFIG_SYSTEM',
      'GIT_CONFIG_NOSYSTEM',
      'XDG_CONFIG_HOME',
    ];
    const saved = touched.map((key): [string, string | undefined] => [key, process.env[key]]);
    try {
      // The process runs on that machine: its HOME holds the configuration, and no variable names another file.
      process.env.HOME = home;
      for (const key of touched.slice(1)) delete process.env[key];
      // Control: a git that nothing wraps reads the configuration. It is given this environment on purpose: the process object that
      // a test sees is a copy that jest makes, so a command that is started with no `env` has the environment of the real process
      // and not the HOME that is set above, and this control would read the HOME of the machine that runs the tests.
      const bare = (key: string): string =>
        spawnSync('git', ['config', '--global', '--get', key], {
          encoding: 'utf8',
          env: { ...process.env },
        }).stdout.trim();
      expect([bare('commit.gpgSign'), bare('core.hooksPath')]).toEqual(['true', hooks]);
      // The helpers run as they do in every test above: git() makes the commits of the repository, commitWhere makes one more and
      // checks, as it does, that git stored the commit that was computed, and gitOut() reads the log back.
      const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }], null);
      writeFileSync(join(dir, 'more.md'), 'built for dashboards too\n');
      git(dir, 'add', 'more.md');
      const id = commitWhere(dir, 'dashboards', () => true);
      const log = gitOut(dir, 'log', '-p', '--format=fuller', '-2');
      expect(log).toContain(`commit ${id}\n`);
      expect(log).toMatch(/^index 0{7}\.\.[0-9a-f]{7}$/m);
      expect(log).not.toMatch(/^index [0-9a-f]{8,}/m);
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    // No command of the file builds its environment from the process and an identity of its own: gitEnv() is the one place.
    const source = readFileSync(__filename, 'utf8');
    expect(source.match(/\.\.\.process\.env,\s*GIT_(AUTHOR|COMMITTER)_/g)).toBeNull();
  });
  /** The lines of a text that start with `prefix` and hold the term. */
  const linesWithTheTerm = (text: string, prefix: string): string[] =>
    text.split('\n').filter((line) => line.startsWith(prefix) && line.includes(idTerm));
  /** What is left of the history text when the ids of the commit, Merge and index lines are taken out, in lower case as the scan folds it. */
  const withoutIds = (text: string): string =>
    text.replace(/^(commit|index|Merge:) .*$/gm, '').toLowerCase();

  test('a term of four hex letters is no finding when it sits only in the id of a commit, in either case', () => {
    const dir = repoWithHistory([], null);
    writeFileSync(join(dir, 'notes.md'), 'built for dashboards\n');
    git(dir, 'add', 'notes.md');
    const id = commitWhere(dir, 'dashboards', (each) => each.includes(idTerm));
    writeFileSync(join(dir, localList), idList);
    // Control: the commit line of the text that the script reads holds the term, and nothing but ids does (the files of the history
    // and its messages never spell it).
    expect(linesWithTheTerm(historyText(dir), 'commit ')).toContain(`commit ${id}`);
    expect(withoutIds(historyText(dir))).not.toContain(idTerm.toLowerCase());
    const run = release(dir);
    expect([run.status, run.stderr.includes('occurs in')]).toEqual([0, false]);
    // The same list in capitals: the scan folds case, as the test of the lines that a person wrote below shows, so a capital term
    // is no more found in the id than the one in lower case.
    writeFileSync(join(dir, localList), `${idTerm.toUpperCase()}\n`);
    const capitals = release(dir);
    expect([capitals.status, capitals.stderr.includes('occurs in')]).toEqual([0, false]);
  });

  test('a term of four hex letters is no finding when it sits only in the blob ids of an index line', () => {
    const dir = repoWithHistory([], null);
    const body = fileWhoseIdHoldsTheTerm('built for dashboards');
    writeFileSync(join(dir, 'notes.md'), body);
    git(dir, 'add', 'notes.md');
    git(dir, 'commit', '-q', '-m', 'dashboards');
    writeFileSync(join(dir, localList), idList);
    // Control: an index line of the text that the script reads holds the term, in the first seven digits of the blob id.
    const text = historyText(dir);
    expect(linesWithTheTerm(text, 'index ')).toContain(
      `index 0000000..${objectId('blob', body).slice(0, 7)}`,
    );
    expect(withoutIds(text)).not.toContain(idTerm.toLowerCase());
    const run = release(dir);
    expect([run.status, run.stderr.includes('occurs in')]).toEqual([0, false]);
  });

  test('a term of four hex letters is no finding when it sits only in the abbreviated parents of a Merge line', () => {
    const dir = repoWithHistory([], null);
    // A side branch whose commit has the term in the first seven digits of its id, which a Merge line shows, and a main whose
    // commit has none, merged with a merge commit.
    git(dir, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(dir, 'side.md'), 'built on a side branch\n');
    git(dir, 'add', 'side.md');
    const sideId = commitWhere(dir, 'side work', (each) => each.slice(0, 7).includes(idTerm));
    git(dir, 'checkout', '-q', 'main');
    writeFileSync(join(dir, 'main.md'), 'built on main\n');
    git(dir, 'add', 'main.md');
    git(dir, 'commit', '-q', '-m', 'main work');
    git(dir, 'merge', '-q', '--no-ff', '-m', 'merge', 'side');
    writeFileSync(join(dir, localList), idList);
    const text = historyText(dir);
    // Control: the merge commit has a Merge line, and it names the side commit by an abbreviation that holds the term.
    expect(linesWithTheTerm(text, 'Merge: ')).toHaveLength(1);
    expect(linesWithTheTerm(text, 'Merge: ')[0]).toContain(sideId.slice(0, 7));
    expect(withoutIds(text)).not.toContain(idTerm.toLowerCase());
    const run = release(dir);
    expect([run.status, run.stderr.includes('occurs in')]).toEqual([0, false]);
  });

  test('a term of four hex letters is no finding when it sits only in the blob ids of the index line of a combined diff', () => {
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }], null);
    // Two branches change one file, so the merge conflicts and its resolution is a combined diff. The index line of a combined diff
    // lists the abbreviated blob of each parent, a comma apart, and then the blob of the result: the first parent's blob holds the term.
    const mine = fileWhoseIdHoldsTheTerm('changed on main');
    git(dir, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(dir, 'notes.md'), 'changed on the side branch\n');
    git(dir, 'commit', '-q', '-a', '-m', 'side work');
    git(dir, 'checkout', '-q', 'main');
    writeFileSync(join(dir, 'notes.md'), mine);
    git(dir, 'commit', '-q', '-a', '-m', 'main work');
    const merge = spawnSync('git', ['merge', '-q', 'side'], {
      cwd: dir,
      encoding: 'utf8',
      env: gitEnv(),
    });
    expect(merge.status).toBe(1);
    writeFileSync(join(dir, 'notes.md'), 'resolved by hand\n');
    git(dir, 'add', 'notes.md');
    git(dir, 'commit', '-q', '-m', 'merge');
    writeFileSync(join(dir, localList), idList);
    const text = historyText(dir);
    // Control: a line of the combined diff has two blobs before the two dots, and the first of them holds the term.
    const combined = linesWithTheTerm(text, 'index ').filter((line) =>
      /^index [0-9a-f]+,[0-9a-f]+\.\./.test(line),
    );
    expect(combined).toHaveLength(1);
    expect(combined[0].split(',')[0]).toContain(idTerm);
    expect(withoutIds(text)).not.toContain(idTerm.toLowerCase());
    const run = release(dir);
    expect([run.status, run.stderr.includes('occurs in')]).toEqual([0, false]);
  });

  // A repository that keeps sha256 ids has 64 digits on a commit line. Git 2.29 and later makes one; a git that does not skips the test.
  const sha256Probe = mkdtempSync(join(tmpdir(), 'cfq-sha256-'));
  dirs.push(sha256Probe);
  const sha256Repositories =
    spawnSync('git', ['init', '-q', '--object-format=sha256', sha256Probe]).status === 0;

  (sha256Repositories ? test : test.skip)(
    'a term of four hex letters is no finding when it sits only in the last digits of a 64-digit commit id',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'cfq-release-'));
      dirs.push(dir);
      git(dir, 'init', '-q', '-b', 'main', '--object-format=sha256');
      mkdirSync(join(dir, 'scripts'));
      cpSync(join(repoRoot, script), join(dir, script));
      cpSync(join(repoRoot, denylist), join(dir, denylist));
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'scripts');
      writeFileSync(join(dir, 'notes.md'), 'built for dashboards\n');
      git(dir, 'add', 'notes.md');
      // The term is in the digits after the fortieth, which a rule for the 40 digits of a sha1 id would leave.
      const id = commitWhere(
        dir,
        'dashboards',
        (each) => each.slice(40).includes(idTerm),
        'sha256',
      );
      writeFileSync(join(dir, localList), idList);
      expect(id).toMatch(/^[0-9a-f]{64}$/);
      expect(linesWithTheTerm(historyText(dir), 'commit ')).toContain(`commit ${id}`);
      const run = release(dir);
      expect([run.status, run.stderr.includes('occurs in')]).toEqual([0, false]);
    },
  );

  test('the term is still found where it is text: in a path, in the lines of a file and in the message of a commit', () => {
    // The blanking takes out ids and nothing else, so each place that a person writes the term in stays a finding.
    for (const [place, files, message] of [
      ['a path', { [`${idTerm}-notes.md`]: 'built for dashboards\n' }, 'step'],
      ['a line of a file', { 'notes.md': `built for ${idTerm} dashboards\n` }, 'step'],
      ['a commit message', { 'notes.md': 'built for dashboards\n' }, `built for ${idTerm}`],
    ] as [string, Record<string, string>, string][]) {
      const dir = repoWithHistory([], null);
      for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', message);
      writeFileSync(join(dir, localList), idList);
      const run = release(dir);
      expect([
        place,
        run.status,
        run.stderr.includes('project term 1 of the list occurs in'),
      ]).toEqual([place, 1, true]);
    }
    // The scan folds case: the term in capitals in the list is found in the line that a person wrote in lower case. That makes the
    // capital term of the test of the commit id a check, since a scan that did not fold case would never find it in an id either.
    const capitalised = repoWithHistory([{ 'notes.md': `built for ${idTerm} dashboards\n` }], null);
    writeFileSync(join(capitalised, localList), `${idTerm.toUpperCase()}\n`);
    const cap = release(capitalised);
    expect([cap.status, cap.stderr.includes('project term 1 of the list occurs in')]).toEqual([
      1,
      true,
    ]);
    // A ref name that decorates a commit line (log.decorate set in the repository) is text on the line of an id, so that line is
    // read with its id blanked and not dropped.
    const decorated = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }], null);
    git(decorated, 'config', 'log.decorate', 'short');
    git(decorated, 'branch', `${idTerm}-branch`);
    writeFileSync(join(decorated, localList), idList);
    expect(historyText(decorated)).toMatch(
      new RegExp(`^commit [0-9a-f]{40} \\(.*${idTerm}-branch`, 'm'),
    );
    const run = release(decorated);
    expect([run.status, run.stderr.includes('project term 1 of the list occurs in')]).toEqual([
      1,
      true,
    ]);
  });

  test('RELEASE.md says that the project terms are read with the object ids blanked, and the script holds the rule that does it', () => {
    const doc = readFileSync(join(repoRoot, 'RELEASE.md'), 'utf8').replace(/\s+/g, ' ');
    expect(doc).toContain(
      'The project terms are read with the object ids of the commit, Merge and index lines blanked',
    );
    expect(doc).toContain('since an id is hex and no text');
    // The sentence names every term that an id can hold: hex digits (so not the letters a to f alone), in either case.
    expect(doc).toContain(
      'and a short term spelled only with hex digits, in either case, would be found in one by chance',
    );
    expect(doc).not.toContain('spelled with the letters');
    // The changelog says it too, under the scripts.
    expect(readFileSync(join(repoRoot, 'CHANGELOG.md'), 'utf8').replace(/\s+/g, ' ')).toContain(
      'The project-term pass of release-check.sh reads `git log` with the ids on commit, Merge and index lines blanked, so a short term spelled only with hex digits, in either case, no longer matches an id by chance',
    );
    const text = readFileSync(join(repoRoot, script), 'utf8');
    expect(text).toContain("ID_BLANK_SED='s/^(commit )[0-9a-f]{40,64}/\\1/;");
    expect(text).toContain('blank_ids "$project_scan"');
    // The generic and account-id passes and the binary-hunk list read the text whole: the generic shapes cannot match an id.
    expect(text).not.toContain('blank_ids "$generic_scan"');
    expect(text).not.toContain('blank_ids "$account_scan"');
  });

  // The identity tests. The internal address is assembled from fragments: this file is scanned by yarn scrub-check.
  const internalAddress = `someone@${['example', 'a2z', 'com'].join('.')}`;
  const noreply = '1234+someone@users.noreply.github.com';

  /** A commit with its own author and committer identity (name, address); `extra` wins over the identity of gitEnv(). */
  function commitAs(dir: string, author: string, committer: string, message: string): void {
    writeFileSync(join(dir, 'notes.md'), `${message}\n`);
    git(dir, 'add', 'notes.md');
    const result = spawnSync('git', ['commit', '-q', '-m', message], {
      cwd: dir,
      encoding: 'utf8',
      env: gitEnv({
        GIT_AUTHOR_NAME: 'n',
        GIT_AUTHOR_EMAIL: author,
        GIT_COMMITTER_NAME: 'n',
        GIT_COMMITTER_EMAIL: committer,
      }),
    });
    if (result.status !== 0) {
      throw new Error(`git commit failed: ${result.stderr}`);
    }
  }

  test('a leak added on a side branch, removed there, merged with --no-ff and the branch deleted is found', () => {
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    git(dir, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(dir, 'notes.md'), `see https://${historyHost}/x\n`);
    git(dir, 'add', 'notes.md');
    git(dir, 'commit', '-q', '-m', 'add');
    writeFileSync(join(dir, 'notes.md'), 'built for dashboards\n');
    git(dir, 'add', 'notes.md');
    git(dir, 'commit', '-q', '-m', 'remove');
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
    git(dir, 'branch', '-D', 'side');
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(
      /release-check: generic term \d+ of scripts\/scrub-denylist\.txt occurs in \d+ history line\(s\) of main/,
    );
    expect(run.stderr).not.toContain(historyHost);
    // Control: the same script without --full-history misses it (git follows one parent of the merge).
    const source = readFileSync(join(repoRoot, script), 'utf8');
    writeFileSync(
      join(dir, 'scripts', 'release-check-simplified.sh'),
      mutate(source, ' --full-history', ''),
    );
    const missed = release(dir, [], {}, 'scripts/release-check-simplified.sh');
    expect(missed.status).toBe(0);
  });

  test('an internal author address fails the history gate and the message names the squash remedy; a noreply identity passes', () => {
    const red = repoWithHistory([]);
    commitAs(red, internalAddress, noreply, 'work');
    const flagged = release(red);
    expect(flagged.status).toBe(1);
    expect(flagged.stderr).toContain('release-check: generic term');
    expect(flagged.stderr).toContain('squashed single commit with the public noreply identity');
    expect(flagged.stderr).toContain('RELEASE.md');
    expect(flagged.stderr).not.toContain(internalAddress);
    const green = repoWithHistory([]);
    commitAs(green, noreply, noreply, 'work');
    const ok = release(green);
    expect(ok.status).toBe(0);
    expect(ok.stderr).not.toContain('squashed single commit');
  });

  test('an internal committer address with a noreply author fails the gate', () => {
    const dir = repoWithHistory([]);
    commitAs(dir, noreply, internalAddress, 'work');
    expect(release(dir).status).toBe(1);
  });

  test('a tagger with a non-noreply email fails the gate, and a noreply tagger or a lightweight tag passes', () => {
    const tagAs = (dir: string, email: string, ...args: string[]): void => {
      const result = spawnSync('git', ['tag', ...args], {
        cwd: dir,
        encoding: 'utf8',
        env: gitEnv({ GIT_COMMITTER_NAME: 'n', GIT_COMMITTER_EMAIL: email }),
      });
      if (result.status !== 0) {
        throw new Error(`git tag failed: ${result.stderr}`);
      }
    };
    const red = repoWithHistory([]);
    commitAs(red, noreply, noreply, 'work');
    tagAs(red, internalAddress, '-a', '-m', 'release', 'v1');
    const flagged = release(red);
    expect(flagged.status).toBe(1);
    expect(flagged.stderr).toContain('release-check: generic term');
    expect(flagged.stderr).toContain('squashed single commit with the public noreply identity');
    expect(flagged.stderr).not.toContain(internalAddress);
    const green = repoWithHistory([]);
    commitAs(green, noreply, noreply, 'work');
    tagAs(green, noreply, '-a', '-m', 'release', 'v1');
    tagAs(green, internalAddress, 'v2');
    expect(release(green).status).toBe(0);
  });

  test('a mailmap that rewrites an internal author to a noreply address does not hide it', () => {
    const dir = repoWithHistory([]);
    // The mapping lives outside the tree, so its own text never enters the history diff; only the log rewrite can hide the address.
    const mapDir = mkdtempSync(join(tmpdir(), 'cfq-mailmap-'));
    dirs.push(mapDir);
    const mapFile = join(mapDir, 'map');
    writeFileSync(mapFile, `n <${noreply}> <${internalAddress}>\n`);
    git(dir, 'config', 'mailmap.file', mapFile);
    git(dir, 'config', 'log.mailmap', 'true');
    commitAs(dir, internalAddress, noreply, 'work');
    const flagged = release(dir);
    expect(flagged.status).toBe(1);
    // Control: the same script without either --no-mailmap lets the mapping rewrite the address, and the run passes.
    const source = readFileSync(join(repoRoot, script), 'utf8');
    expect(source.split(' --no-mailmap').length).toBeGreaterThan(2);
    writeFileSync(
      join(dir, 'scripts', 'release-check-mailmapped.sh'),
      source.split(' --no-mailmap').join(''),
    );
    const hidden = release(dir, [], {}, 'scripts/release-check-mailmapped.sh');
    expect(hidden.status).toBe(0);
  });

  test('an internal identity on a commit that touches only an excluded path still fails the gate', () => {
    const dir = repoWithHistory([]);
    writeFileSync(join(dir, 'yarn.lock'), '# lock\n');
    git(dir, 'add', 'yarn.lock');
    const result = spawnSync('git', ['commit', '-q', '-m', 'lock'], {
      cwd: dir,
      encoding: 'utf8',
      env: gitEnv({
        GIT_AUTHOR_NAME: 'n',
        GIT_AUTHOR_EMAIL: internalAddress,
        GIT_COMMITTER_NAME: 'n',
        GIT_COMMITTER_EMAIL: noreply,
      }),
    });
    expect(result.status).toBe(0);
    const flagged = release(dir);
    expect(flagged.status).toBe(1);
    expect(flagged.stderr).toContain('squashed single commit with the public noreply identity');
    expect(flagged.stderr).not.toContain(internalAddress);
  });

  test('a binary file in the history is listed as not scanned and exits 4 when nothing else is found; a hit still exits 1', () => {
    const binary = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0x00]);
    const dir = repoWithHistory([{ 'blob.bin': binary }]);
    const run = release(dir);
    expect(run.status).toBe(4);
    expect(run.stderr).toMatch(
      /release-check: \d+ binary diff hunk\(s\) in the history were not scanned/,
    );
    expect(run.stderr).toContain('exit 4');
    const hit = repoWithHistory([{ 'blob.bin': binary }, { 'notes.md': `${projectTerm}\n` }]);
    expect(release(hit).status).toBe(1);
    expect(release(repoWithHistory([{ 'notes.md': 'built for dashboards\n' }])).status).toBe(0);
  });

  test('a planted binary lists its path and sha256 and is cleared by the allow list', () => {
    const binary = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0x00, 0x7f]);
    const sha = createHash('sha256').update(binary).digest('hex');
    const dir = repoWithHistory([{ 'assets/blob.bin': binary }]);
    const run = release(dir);
    expect(run.status).toBe(4);
    expect(run.stderr).toContain(`assets/blob.bin sha256 ${sha}`);
    const allow = join(dir, 'scripts/release-binary-allowlist.txt');
    // A reviewed entry names the sha256 and the path; a different sha256 for the same path clears nothing.
    writeFileSync(allow, `# reviewed\n${'0'.repeat(64)}  assets/blob.bin\n`);
    expect(release(dir).status).toBe(4);
    writeFileSync(allow, `# reviewed\n${sha}  assets/blob.bin\n`);
    const cleared = release(dir);
    expect(cleared.status).toBe(0);
    expect(cleared.stderr).toContain('cleared by the allow list');
    // A second binary that is not listed still stops the gate, and an unreadable named list is a tooling error.
    const other = repoWithHistory([
      { 'assets/blob.bin': binary },
      { 'assets/two.bin': Buffer.from([0, 1, 2, 3]) },
    ]);
    writeFileSync(join(other, 'scripts/release-binary-allowlist.txt'), `${sha}  assets/blob.bin\n`);
    const partial = release(other);
    expect(partial.status).toBe(4);
    expect(partial.stderr).toContain('not scanned: assets/two.bin sha256');
    expect(partial.stderr).not.toContain('not scanned: assets/blob.bin');
    const unreadable = release(dir, [], { CFQ_RELEASE_BINARY_ALLOWLIST: join(dir, 'nosuch.txt') });
    expect(unreadable.status).toBe(2);
  });

  test('refuses to run with no project-term source; the gate cannot skip', () => {
    const run = release(repoWithHistory([], null));
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('no project-term source');
  });

  test('--branch names the branch to read and a missing branch is a tooling error', () => {
    const dir = repoWithHistory([{ 'notes.md': `${projectTerm}\n` }]);
    expect(release(dir, ['--branch', 'main']).status).toBe(1);
    expect(release(dir, ['--branch', 'nosuch']).status).toBe(2);
  });

  test('refuses an unknown option as a usage error, and a positional that is not a package directory with the artifact check refusal', () => {
    // The loop's `-*)` branch refuses an option it does not know. Its `*)` branch collects a positional, which the
    // artifact check reads as a package directory: a path that does not exist is refused by that check, never read as an option.
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    const option = release(dir, ['--bogus']);
    expect(option.status).toBe(2);
    expect(option.stderr).toContain('unknown option --bogus');
    const positional = release(dir, ['extra']);
    expect(positional.status).toBe(2);
    expect(positional.stderr).not.toContain('unknown option');
    expect(positional.stderr).toContain(
      'release-check: extra is not a package directory (no package.json)',
    );
  });

  test('exits 2 when the history cannot be read, never 0', () => {
    // `git log` failed with 128 and the old pipeline read that as "no match" whenever grep also found
    // nothing. A history whose notes.md blob is gone makes `git log -p` fail after the commit is found.
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    const blob = spawnSync('git', ['rev-parse', 'HEAD:notes.md'], {
      cwd: dir,
      encoding: 'utf8',
    }).stdout.trim();
    rmSync(join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
    const run = release(dir);
    expect(run.status).toBe(2);
    expect(run.stderr).not.toContain('project terms scanned');
    // The message keeps git log's status and its own error lines (git log never receives a term),
    // so the reason is on record.
    expect(run.stderr).toMatch(
      /release-check: git log failed on main \(exit \d+\); the history was not read/,
    );
    expect(run.stderr).toMatch(/(fatal|error):/i);
  });

  test('a branch named like a tracked directory reads the branch, and the "--" guards are what make it so', () => {
    // A directory `docs` AND a branch `docs`: without `--` after the name, rev-list and log refuse it as
    // ambiguous (both revision and filename). The old case had no such branch, so it failed on the
    // missing branch and proved nothing about the guards.
    const dir = repoWithHistory([{ 'docs/readme.md': 'built for dashboards\n' }]);
    git(dir, 'branch', 'docs');
    const run = release(dir, ['--branch', 'docs']);
    expect(run.stderr).toContain('release-check: history scan over');
    expect(run.status).toBe(0);
    // Control: the pre-`--` form of the script, planted as a copy, exits 2 on the same repository.
    const source = readFileSync(join(repoRoot, script), 'utf8');
    const bare = mutate(
      mutate(
        source,
        'git rev-list --count "$branch" --all --',
        'git rev-list --count "$branch" --all',
      ),
      'git log -p --no-textconv --no-ext-diff --cc --format=fuller --no-mailmap "$branch" --all --',
      'git log -p --no-textconv --no-ext-diff --cc --format=fuller --no-mailmap "$branch" --all',
    );
    writeFileSync(join(dir, 'scripts', 'release-check-bare.sh'), bare);
    const planted = release(dir, ['--branch', 'docs'], {}, 'scripts/release-check-bare.sh');
    expect(planted.status).toBe(2);
    expect(planted.stderr).toContain('ambiguous');
  });

  test('strips a UTF-8 byte order mark on line 1 of the list', () => {
    // A BOM in front of the first term made it match nothing: the term never fired.
    const term = repoWithHistory(
      [{ 'notes.md': `built for ${projectTerm} dashboards\n` }],
      `${bom}\\b${projectTerm}\\b\n`,
    );
    const flagged = release(term);
    expect(flagged.status).toBe(1);
    expect(flagged.stderr).toContain('release-check: project term 1 of the list occurs in');
    // A BOM in front of the only comment: it counted as a scanned term and the gate passed on nothing.
    const commentOnly = repoWithHistory(
      [{ 'notes.md': `built for ${projectTerm} dashboards\n` }],
      `${bom}# only a comment\n`,
    );
    const nothing = release(commentOnly);
    expect(nothing.status).toBe(2);
    expect(nothing.stderr).toContain('release-check: no project term scanned');
  });

  test.each(['C', 'C.UTF-8'])(
    'refuses a UTF-16 list and a list whose line 1 is not valid UTF-8, exit 2, under LC_ALL=%s',
    (locale) => {
      // The BOM strip handles UTF-8 only. A UTF-16LE list (PowerShell `>`, Out-File) kept
      // `\xFF\xFE` on line 1 and a NUL after every character, so a line-1 comment counted as a
      // scanned term and the outcome depended on the locale.
      const dir = repoWithHistory([{ 'notes.md': `built for ${projectTerm} dashboards\n` }], null);
      const env = { LC_ALL: locale };
      const utf16 = Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(`# only a comment\n\\b${projectTerm}\\b\n`, 'utf16le'),
      ]);
      writeFileSync(join(dir, localList), utf16);
      const wide = release(dir, [], env);
      expect(wide.status).toBe(2);
      expect(wide.stderr).toContain('NUL byte');
      // No NUL, but line 1 starts with a byte that is not valid UTF-8 (a Latin-1 save); a non-ASCII
      // line 1 that IS valid is accepted (the next test).
      writeFileSync(
        join(dir, localList),
        Buffer.concat([Buffer.from([0xe9]), Buffer.from(`\\b${projectTerm}\\b\n`)]),
      );
      const high = release(dir, [], env);
      expect(high.status).toBe(2);
      expect(high.stderr).toContain('line 1 of the list');
      expect(high.stderr).not.toContain(projectTerm);
      // The UTF-8 byte order mark is still stripped, so a list that starts with one runs.
      writeFileSync(join(dir, localList), `${bom}\\b${projectTerm}\\b\n`);
      expect(release(dir, [], env).status).toBe(1);
    },
  );

  test.each(['C', 'C.UTF-8'])(
    'checks the whole list for valid UTF-8: accepts a non-ASCII letter on line 1, refuses a Windows-1252 byte on line 5 by line number, under LC_ALL=%s',
    (locale) => {
      // A first-byte probe refused a valid UTF-8 list whose line 1 starts with a non-ASCII letter
      // and missed an invalid byte on any later line, which compiles as a raw byte under the C
      // locale and never matches (fail-open).
      const dir = repoWithHistory([{ 'notes.md': `built for ${projectTerm} dashboards\n` }], null);
      const env = { LC_ALL: locale };
      const eAcute = String.fromCharCode(0xc9);
      writeFileSync(join(dir, localList), `${eAcute}|\\b${projectTerm}\\b\n`);
      const accepted = release(dir, [], env);
      expect(accepted.status).toBe(1);
      expect(accepted.stderr).toContain('release-check: project term 1 of the list occurs in');
      // Line 5 holds the single byte 0xe9, the Windows-1252 spelling of a letter, inside a comment: refused, line named, bytes not.
      writeFileSync(
        join(dir, localList),
        Buffer.concat([
          Buffer.from(`# stand-in\n\\b${projectTerm}\\b\n# a\n# b\n# caf`),
          Buffer.from([0xe9]),
          Buffer.from('\n'),
        ]),
      );
      const refused = release(dir, [], env);
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain('line 5 of the list');
      expect(refused.stderr).not.toContain(projectTerm);
      // One oracle: the grep -P line pattern decides on every host; iconv is not consulted.
      expect(readFileSync(join(repoRoot, script), 'utf8')).not.toContain('iconv');
    },
  );

  // See test/scrub-check.test.ts. The history scan ran its term greps in byte mode, so `É` never
  // matched `é`. The fake-host harness (the locale and grep stand-ins, the observer, the host
  // probes) is test/support/locale-host.ts, shared with test/scrub-check.test.ts.
  const releaseTools = [
    'bash',
    'git',
    'grep',
    'mktemp',
    'rm',
    'cat',
    'sed',
    'awk',
    'sort',
    'cut',
    'sha256sum',
  ];
  const watchTermGreps: Observe = { tool: 'grep', when: '-c -i -P -e' };

  test.each(['C', 'C.UTF-8'])(
    'a list with a non-ASCII term folds case over the history, or is refused on a host where no UTF-8 locale does: É in the list hits é in a commit, under LC_ALL=%s',
    (locale) => {
      const dir = repoWithHistory([{ 'notes.md': `caf${eLower} au lait\n` }], `${eUpper}\n`);
      const run = release(dir, [], { LC_ALL: locale });
      // The expectation is derived the way the host-locale case further down derives its own:
      // where some candidate folds case on this machine the term hits; where none does (no C.UTF-8
      // or C.utf8 that loads, no listed UTF-8 locale) the list is refused. Under CFQ_EXPECT_FOLD
      // (the CI test job) the refusal arm fails and the choice must equal it.
      console.info(
        `release-check case-folding arm under LC_ALL=${locale}: chosen ${hostChosen() ?? 'none (refusal)'}`,
      );
      expect(foldGuardProblem(hostChosen(), expectedFold())).toBeNull();
      if (hostChosen() === null) {
        expect(run.status).toBe(2);
        expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
      } else {
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('release-check: project term 1 of the list occurs in');
      }
    },
  );

  test('a list with a non-ASCII byte is refused when no UTF-8 locale is installed, naming the line; the other lists are not', () => {
    const dir = repoWithHistory([{ 'notes.md': `caf${eLower} au lait ${projectTerm}\n` }], null);
    // A fake host where no UTF-8 locale folds case (C.UTF-8 and C.utf8 are candidates whatever
    // `locale -a` lists, so only a host whose probe fails for every candidate can refuse; the real
    // machine's own locales decide nothing here).
    const none = fakeHost([]);
    writeFileSync(join(dir, localList), `# a\n# b\n${eUpper}\n`);
    const refused = release(dir, [], none);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
    expect(refused.stderr).toContain('line 3 of the list');
    expect(refused.stderr).not.toContain(eUpper);
    writeFileSync(join(dir, localList), `${eUpper}\n`);
    const empty = release(dir, [], { ...stubLocaleEnv('', undefined, []), LC_ALL: 'C' });
    expect(empty.status).toBe(2);
    expect(empty.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
    // Controls: an ASCII-only list needs no locale, and a UTF-8 byte order mark on line 1 is stripped, not a non-ASCII byte.
    writeFileSync(join(dir, localList), `\\b${projectTerm}\\b\n`);
    expect(release(dir, [], none).status).toBe(1);
    writeFileSync(join(dir, localList), `${bom}\\b${projectTerm}\\b\n`);
    expect(release(dir, [], none).status).toBe(1);
    // Either spelling of the UTF-8 C locale admits the list, whatever `locale -a` lists: glibc spells it `C.utf8`, other systems
    // `C.UTF-8`. The real machine must hold the name for the É to hit é, so the hit is expected only where the host folds under it.
    writeFileSync(join(dir, localList), `${eUpper}\n`);
    for (const name of ['C.utf8', 'C.UTF-8']) {
      const ok = release(dir, [], fakeHost([name]));
      expect([name, ok.stderr.includes('need a UTF-8 locale')]).toEqual([name, false]);
      expect([name, ok.status]).toEqual([name, foldsOnHost(name) ? 1 : 0]);
    }
  });

  // See test/scrub-check.test.ts. ONE candidate order on every host, whether or not a `locale`
  // command exists: C.UTF-8, C.utf8, the ambient UTF-8 charmap (LC_ALL, then LC_CTYPE, then LANG),
  // then every `locale -a` entry ending in .UTF-8 or .utf8 (a `locale -a` that exits non-zero
  // contributes nothing); a name is tried once; the first that passes the case-folding probe wins.
  // The table runs on a FAKE host (the grep stub answers the probe from `folds` and logs each
  // probe, and it also logs the LC_ALL of every term grep), so the order is pinned the same on the
  // development host, the CI image and a laptop.
  type Order = [
    name: string,
    listing: string,
    folds: string[],
    vars: Record<string, string>,
    probed: string[],
    chosen: string | null,
  ];
  test.each<Order>([
    [
      'only en_US.UTF-8 is listed (macOS)',
      'C\nen_US.UTF-8\nPOSIX\n',
      ['en_US.UTF-8'],
      {},
      [...cOrder, 'en_US.UTF-8'],
      'en_US.UTF-8',
    ],
    [
      'C.utf8 folds: it wins over a listed en_US.UTF-8',
      'en_US.UTF-8\nC.utf8\n',
      ['C.utf8', 'en_US.UTF-8'],
      {},
      cOrder,
      'C.utf8',
    ],
    [
      'C.UTF-8 folds: the first probe wins over a listed de_DE.utf8',
      'de_DE.utf8\nC.UTF-8\n',
      ['C.UTF-8', 'de_DE.utf8'],
      {},
      ['C.UTF-8'],
      'C.UTF-8',
    ],
    [
      'the first of two listed non-C entries',
      'de_DE.utf8\nen_US.UTF-8\n',
      ['de_DE.utf8', 'en_US.UTF-8'],
      {},
      [...cOrder, 'de_DE.utf8'],
      'de_DE.utf8',
    ],
    [
      'a non-UTF-8 charmap is never probed',
      'en_US.ISO-8859-1\nen_US.UTF-8\n',
      ['en_US.ISO-8859-1', 'en_US.UTF-8'],
      {},
      [...cOrder, 'en_US.UTF-8'],
      'en_US.UTF-8',
    ],
    [
      'only non-UTF-8 charmaps are listed: refused',
      'C\nen_US.ISO-8859-1\nPOSIX\n',
      ['en_US.ISO-8859-1'],
      {},
      cOrder,
      null,
    ],
    [
      'a listed name that does not fold is skipped',
      'xx_XX.UTF-8\nde_DE.utf8\n',
      ['de_DE.utf8'],
      {},
      [...cOrder, 'xx_XX.UTF-8', 'de_DE.utf8'],
      'de_DE.utf8',
    ],
    [
      'a listed name that does not fold, with none left: refused',
      'xx_XX.UTF-8\n',
      [],
      {},
      [...cOrder, 'xx_XX.UTF-8'],
      null,
    ],
    [
      'a listed name already tried is probed once',
      'C.utf8\nen_US.UTF-8\n',
      ['en_US.UTF-8'],
      {},
      [...cOrder, 'en_US.UTF-8'],
      'en_US.UTF-8',
    ],
    [
      'the ambient UTF-8 charmap comes before the listing',
      'en_US.UTF-8\n',
      ['fr_FR.UTF-8', 'en_US.UTF-8'],
      { LC_ALL: 'fr_FR.UTF-8' },
      [...cOrder, 'fr_FR.UTF-8'],
      'fr_FR.UTF-8',
    ],
    [
      'LC_CTYPE outranks LANG as the ambient charmap',
      'C\n',
      ['de_DE.utf8', 'en_US.UTF-8'],
      charmaps('', 'de_DE.utf8', 'en_US.UTF-8'),
      [...cOrder, 'de_DE.utf8'],
      'de_DE.utf8',
    ],
    [
      'LC_ALL=C outranks a UTF-8 LANG: LANG is no candidate (the same with or without a locale command)',
      'C\nPOSIX\n',
      ['en_US.UTF-8'],
      charmaps('C', '', 'en_US.UTF-8'),
      cOrder,
      null,
    ],
    [
      'an ambient charmap that is a fixed candidate is probed once',
      'C\n',
      [],
      { LC_ALL: 'C.UTF-8' },
      cOrder,
      null,
    ],
  ])('candidate order, %s', (_name, listing, folds, vars, probed, chosen) => {
    const dir = repoWithHistory(
      [{ 'notes.md': `built for ${projectTerm} dashboards\n` }],
      `${eUpper}|\\b${projectTerm}\\b\n`,
    );
    const env = { ...fakeHost(folds, listing, watchTermGreps), ...vars };
    const run = release(dir, [], env);
    expect(probedLocales(env)).toEqual(probed);
    if (chosen === null) {
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
      expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
      expect(seenLocales(env)).toEqual([]);
    } else {
      expect(run.stderr).not.toContain('non-ASCII terms need a UTF-8 locale');
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('release-check: project term 1 of the list occurs in');
      expect(seenLocales(env)).toEqual([chosen]);
    }
  });

  test('a `locale -a` that exits non-zero contributes no candidate, however much it printed', () => {
    const dir = repoWithHistory(
      [{ 'notes.md': `built for ${projectTerm} dashboards\n` }],
      `${eUpper}|\\b${projectTerm}\\b\n`,
    );
    const env = fakeHost(['en_US.UTF-8']);
    const stubDir = (env.PATH ?? '').split(':')[0];
    writeFileSync(join(stubDir, 'locale'), '#!/bin/sh\nprintf "en_US.UTF-8\\n"\nexit 1\n');
    const run = release(dir, [], env);
    expect(probedLocales(env)).toEqual(cOrder);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
    // The refusal says why the installed locales were never listed.
    expect(run.stderr).toContain(
      '(each candidate failed a case-folding probe); locale -a exited non-zero, so the installed locales were not listed)',
    );
  });

  // The same on the machine that runs the tests, with ITS locales (see test/scrub-check.test.ts).
  // The expected name is derived from the host's own `locale -a` and a probe this test runs itself.
  // The stub lists what the host's `locale -a` listed, '' after a non-zero exit, as the
  // derivation does; and the test has ONE title on every machine: the arm this host takes is
  // decided inside it, from what hostNonC() and hostC() return, and logged.
  test('on this host the term greps run under the first of C.UTF-8, C.utf8 and the listed UTF-8 locales that folds case, or the list is refused', () => {
    const dir = repoWithHistory(
      [{ 'notes.md': `caf${eLower} au lait ${projectTerm}\n` }],
      `${eUpper}|\\b${projectTerm}\\b\n`,
    );
    const nonC = hostNonC();
    const cName = hostC();
    const arm =
      nonC !== null
        ? `a non-C UTF-8 locale (${nonC})`
        : cName !== null
          ? `only ${cName}`
          : 'no UTF-8 locale';
    const chosen = hostChosen();
    console.info(
      `release-check host-locale arm taken on this host: ${arm}; chosen ${chosen ?? 'none'}`,
    );
    expect(foldGuardProblem(chosen, expectedFold())).toBeNull();
    const env = { ...stubLocaleEnv(hostLocaleListing(), watchTermGreps), LC_ALL: 'C' };
    const run = release(dir, [], env);
    if (chosen === null) {
      expect([arm, run.status]).toEqual([arm, 2]);
      expect(run.stderr).toContain('no UTF-8 locale on this host folds case');
    } else {
      expect([arm, run.status]).toEqual([arm, 1]);
      expect(run.stderr).toContain('release-check: project term 1 of the list occurs in');
      expect(seenLocales(env)).toEqual([chosen]);
    }
    // With a non-C locale installed: when the C names do not fold (a fake probe says so), that locale carries a REAL fold.
    if (nonC !== null) {
      writeFileSync(join(dir, localList), `${eUpper}\n`);
      const viaNonC = release(dir, [], fakeHost([nonC], `C\n${nonC}\nPOSIX\n`));
      expect(viaNonC.status).toBe(1);
      expect(viaNonC.stderr).toContain('release-check: project term 1 of the list occurs in');
    }
  });

  test('with no locale command (musl, busybox) a UTF-8 charmap in LC_ALL, LC_CTYPE or LANG is accepted, else the refusal names the missing command', () => {
    const dir = repoWithHistory(
      [{ 'notes.md': `built for ${projectTerm} dashboards\n` }],
      `${eUpper}|\\b${projectTerm}\\b\n`,
    );
    // The effective charmap is the first non-empty of LC_ALL, LC_CTYPE, LANG, as the C library
    // reads them. C.UTF-8 and C.utf8 are tried first here too, so a host with GNU grep and no
    // `locale` binary is usable through C.UTF-8, and the charmap variables come after them on the
    // fake host's probe.
    const accepted: [string, string[], Record<string, string>, string[], string][] = [
      [
        'C.UTF-8 loads: no locale command is needed',
        ['C.UTF-8'],
        charmaps('', '', ''),
        ['C.UTF-8'],
        'C.UTF-8',
      ],
      ['C.utf8 loads', ['C.utf8'], charmaps('', '', ''), cOrder, 'C.utf8'],
      [
        'LANG',
        ['en_US.UTF-8'],
        charmaps('', '', 'en_US.UTF-8'),
        [...cOrder, 'en_US.UTF-8'],
        'en_US.UTF-8',
      ],
      [
        'LC_CTYPE over LANG',
        ['de_DE.utf8'],
        charmaps('', 'de_DE.utf8', 'C'),
        [...cOrder, 'de_DE.utf8'],
        'de_DE.utf8',
      ],
      [
        'LC_ALL over both',
        ['fr_FR.UTF-8'],
        charmaps('fr_FR.UTF-8', 'C', 'C'),
        [...cOrder, 'fr_FR.UTF-8'],
        'fr_FR.UTF-8',
      ],
    ];
    for (const [name, folds, vars, probed, expected] of accepted) {
      const env = noLocaleEnv(releaseTools, watchTermGreps, folds);
      const run = release(dir, [], { ...env, ...vars });
      expect([name, run.status, run.stderr.includes('need a UTF-8 locale')]).toEqual([
        name,
        1,
        false,
      ]);
      expect([name, seenLocales(env)]).toEqual([name, [expected]]);
      expect([name, probedLocales(env)]).toEqual([name, probed]);
    }
    // Refused: no candidate folds case. A UTF-8 name that no variable carries is never probed (the fake host would accept it).
    const refused: [string, Record<string, string>][] = [
      ['no variable names a charmap', charmaps('', '', '')],
      ['a non-UTF-8 LANG', charmaps('', '', 'C')],
      ['LC_ALL=C outranks a UTF-8 LANG', charmaps('C', '', 'en_US.UTF-8')],
    ];
    for (const [name, vars] of refused) {
      const env = noLocaleEnv(releaseTools, undefined, ['en_US.UTF-8']);
      const run = release(dir, [], { ...env, ...vars });
      expect([name, probedLocales(env)]).toEqual([name, cOrder]);
      expect([name, run.status]).toEqual([name, 2]);
      expect(run.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
      expect(run.stderr).toContain('the locale command is not installed');
      expect(run.stderr).not.toContain('locale -a lists');
    }
    // Control: an ASCII-only list needs no locale command at all.
    writeFileSync(join(dir, localList), `\\b${projectTerm}\\b\n`);
    const ascii = release(dir, [], { ...noLocaleEnv(releaseTools), ...charmaps('', '', '') });
    expect(ascii.status).toBe(1);
  });

  // Only a TERM line counts as "the list holds a non-ASCII byte" (not a comment, the sample
  // directive or an allow line).
  test('a UTF-8 comment, sample directive or allow line is accepted on a host with no UTF-8 locale; a non-ASCII term still names its own line', () => {
    const accented = String.fromCharCode(0xe9);
    const dir = repoWithHistory(
      [{ 'notes.md': `built for ${projectTerm} dashboards\n` }],
      `# caf${accented} notes\n# sample: caf${accented}\n!caf${accented}[.]example\n\\b${projectTerm}\\b\n`,
    );
    const none = fakeHost([]);
    const run = release(dir, [], none);
    expect(run.stderr).not.toContain('non-ASCII terms need a UTF-8 locale');
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 4 of the list occurs in');
    // The same comment above a non-ASCII TERM: refused, and the line named is the term's (line 2), not the comment's.
    writeFileSync(join(dir, localList), `# caf${accented}\n${eUpper}\n`);
    const refused = release(dir, [], none);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('line 2 of the list');
    expect(refused.stderr).not.toContain('line 1 of the list');
  });

  // See test/scrub-check.test.ts. The planted copy disarms the byte-order-mark refusal.
  test('a byte order mark on a later line counts as non-ASCII even when the byte-order-mark refusal is disarmed', () => {
    const joined = `\\b${projectTerm}\\b\n# second file\n${bom}\\b${projectTerm}x\\b\n`;
    const none = fakeHost([]);
    const committed = release(
      repoWithHistory([{ 'notes.md': 'nothing here\n' }], joined),
      [],
      none,
    );
    expect(committed.status).toBe(2);
    expect(committed.stderr).toContain('byte order mark');
    const planted = repoWithHistory([{ 'notes.md': 'nothing here\n' }], joined);
    writeFileSync(
      join(planted, script),
      mutate(
        readFileSync(join(repoRoot, script), 'utf8'),
        '! { [ "$bom_line" -eq 1 ] && [ "$bom_off" -eq 0 ]; }',
        '[ "$bom_line" -eq 0 ]',
      ),
    );
    const run = release(planted, [], none);
    expect(run.status).toBe(2);
    expect(run.stderr).not.toContain('byte order mark');
    expect(run.stderr).toContain('non-ASCII terms need a UTF-8 locale on this host');
    expect(run.stderr).toContain('line 3 of the list');
    // Line 1's mark is still stripped, not counted: the same host accepts a list that starts with one.
    writeFileSync(join(planted, localList), `${bom}\\b${projectTerm}\\b\n`);
    expect(release(planted, [], none).status).toBe(0);
  });

  // The fake probe answers exactly the call the script makes (arguments and stdin; see
  // test/support/locale-host.ts), so the script's probe is pinned here byte for byte, and a copy
  // whose probe is weakened to `a` against `A` is shown NOT to be answered by the fake host (its
  // probe log stays empty), where the committed script's is.
  test('the case-folding probe is a lower-case e-acute against an upper-case one under the candidate locale (static)', () => {
    expect(readFileSync(join(repoRoot, script), 'utf8')).toContain(foldProbeLine);
  });

  test('a copy of the script whose probe is weakened to a against A is not answered by the fake host', () => {
    const dir = repoWithHistory(
      [{ 'notes.md': `built for ${projectTerm} dashboards\n` }],
      `${eUpper}|\\b${projectTerm}\\b\n`,
    );
    const committedEnv = fakeHost(['C.UTF-8']);
    expect(release(dir, [], committedEnv).status).toBe(1);
    expect(probedLocales(committedEnv)).toEqual(['C.UTF-8']);
    writeFileSync(
      join(dir, 'scripts', 'release-check-weak.sh'),
      mutate(
        readFileSync(join(repoRoot, script), 'utf8'),
        foldProbeLine,
        "printf '%s\\n' a | LC_ALL=$1 grep -q -i -P A 2>/dev/null",
      ),
    );
    const weakEnv = fakeHost(['C.UTF-8']);
    release(dir, [], weakEnv, 'scripts/release-check-weak.sh');
    expect(probedLocales(weakEnv)).toEqual([]);
  });

  // The term grep over the history reads it as text (`-a`), like scrub-check's list greps. What a
  // history line holding an invalid UTF-8 byte does under a UTF-8 locale depends on the grep: older
  // GNU greps fail a -P search on it (exit 2, "invalid UTF-8 byte sequence", fail-closed), grep 3.9
  // and later match it (PCRE2_MATCH_INVALID_UTF). The case below pins the development host grep's behavior and
  // says so; the static case pins the flag itself.
  test('the history term grep carries -a, so a history line is text whatever its bytes (static)', () => {
    expect(readFileSync(join(repoRoot, script), 'utf8')).toContain(
      'grep -a -c -i -P -e "$line" "$project_scan"',
    );
  });

  test('on the development host grep (GNU grep 3.8, measured 2026-10-23) a history line with an invalid UTF-8 byte is searched and counted under a UTF-8 locale', () => {
    const accented = String.fromCharCode(0xe9);
    const dir = repoWithHistory(
      [
        {
          'notes.md': Buffer.concat([
            Buffer.from('caf'),
            Buffer.from([0xe9]),
            Buffer.from(` built for ${projectTerm}\n`),
          ]),
        },
      ],
      `${accented}|\\b${projectTerm}\\b\n`,
    );
    // A grep that fails the -P search on such a line (older GNU greps) would exit 2 here, fail-closed; this one counts the line.
    const run = release(dir, [], stubLocaleEnv('C\nC.UTF-8\n'));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      'release-check: project term 1 of the list occurs in 1 history line(s) of main',
    );
    expect(run.stderr).not.toContain('Binary file');
  });

  test.each(['C', 'C.UTF-8'])(
    'refuses a UTF-8 byte order mark on any line but the first, naming the line, under LC_ALL=%s',
    (locale) => {
      // A concatenated list carries one BOM per file; a BOM-led comment counted as a scanned term
      // and a BOM-led term matched nothing. Line 1's BOM is still stripped.
      const dir = repoWithHistory([{ 'notes.md': `built for ${projectTerm} dashboards\n` }], null);
      const env = { LC_ALL: locale };
      writeFileSync(
        join(dir, localList),
        `\\b${projectTerm}\\b\n# second file\n${bom}# only a comment\n`,
      );
      const run = release(dir, [], env);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('line 3 of the list');
      expect(run.stderr).toContain('byte order mark');
      expect(run.stderr).not.toContain('no project term scanned');
      writeFileSync(join(dir, localList), `${bom}# a\n${bom}# b\n`);
      const both = release(dir, [], env);
      expect(both.status).toBe(2);
      expect(both.stderr).toContain('line 2 of the list');
      writeFileSync(join(dir, localList), `${bom}\\b${projectTerm}\\b\n`);
      expect(release(dir, [], env).status).toBe(1);
      // A mark in the MIDDLE of a line (`cat a.txt b.txt` where a.txt lacks a final newline) is
      // refused too.
      writeFileSync(join(dir, localList), `\\b${projectTerm}\\b${bom}\\b${projectTerm}x\\b\n`);
      const mid = release(dir, [], env);
      expect(mid.status).toBe(2);
      expect(mid.stderr).toContain('line 1 of the list');
      expect(mid.stderr).toContain('byte order mark');
      writeFileSync(join(dir, localList), `# a\n# b${bom}\n\\b${projectTerm}\\b\n`);
      const later = release(dir, [], env);
      expect(later.status).toBe(2);
      expect(later.stderr).toContain('line 2 of the list');
    },
  );

  // See test/scrub-check.test.ts. A byte escape in a term is a code point in PCRE UTF mode, so it
  // is refused under a UTF-8 locale and accepted under C.
  test('a byte escape in a term is refused under a UTF-8 locale and accepted under C', () => {
    const dir = repoWithHistory([{ 'notes.md': `caf${eLower} au lait\n` }], null);
    const forcing = String.fromCharCode(0x416);
    const escaped = 'caf\\xC3\\xA9';
    writeFileSync(join(dir, localList), `${escaped}\n${forcing}\n`);
    const refused = release(dir, [], { LC_ALL: 'C' });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('line 1 of the list');
    expect(refused.stderr).toContain('byte escape');
    expect(refused.stderr).toContain('write the character itself');
    for (const spelling of ['caf\\x{E9}', 'caf\\x{0100}', 'caf\\xe9']) {
      writeFileSync(join(dir, localList), `${spelling}\n${forcing}\n`);
      expect([spelling, release(dir, [], { LC_ALL: 'C' }).status]).toEqual([spelling, 2]);
    }
    // The terms that must pass spell the letter Z, not A. Z is no hex digit, so no commit id of this throwaway repository can hold the
    // term, and these cases do not depend on the blanking of ids (ID_BLANK_SED) that release-check.sh applies to the text of
    // `git log -p`. A term that spells "cafA" would be found in an id that holds "cafa" (four hex digits), about one in 900, if that
    // blanking did not run.
    for (const ok of ['caf\\x5A', 'caf\\x{5A}', 'caf\\x7F']) {
      writeFileSync(join(dir, localList), `${ok}\n${forcing}\n`);
      expect([ok, release(dir, [], { LC_ALL: 'C' }).status]).toEqual([ok, 0]);
    }
    writeFileSync(join(dir, localList), `${escaped}\n`);
    const ascii = release(dir, [], { LC_ALL: 'C' });
    expect(ascii.status).toBe(1);
    expect(ascii.stderr).toContain('release-check: project term 1 of the list occurs in');
  });

  // See test/scrub-check.test.ts. Octal escapes `\200`-`\377` and `\o{...}` at or above 0x80 are
  // refused under a UTF-8 locale; only an escape preceded by an EVEN number of backslashes counts;
  // leading zeros do not hide one. The run is on a fake host whose C.utf8 folds case, so a refusal
  // here is the byte-escape refusal and nothing else.
  test('octal and \\o{} byte escapes are refused under a UTF-8 locale, ASCII ones pass, an escaped backslash is no escape, an ASCII list keeps them', () => {
    const dir = repoWithHistory([{ 'notes.md': `caf${eLower} au lait\n` }], null);
    const forcing = String.fromCharCode(0x416);
    const env = fakeHost(['C.utf8'], 'C\nC.utf8\nPOSIX\n');
    const run = (term: string): Run => {
      writeFileSync(join(dir, localList), `${term}\n${forcing}\n`);
      return release(dir, [], env);
    };
    const refused = [
      'caf\\303\\251',
      'caf\\200',
      'caf\\377',
      'caf\\o{200}',
      'caf\\o{0377}',
      'caf\\o{1000}',
      'caf\\x{0080}', // leading zeros
      'caf\\x{00E9}',
    ];
    for (const term of refused) {
      const result = run(term);
      expect([term, result.status, result.stderr.includes('byte escape')]).toEqual([term, 2, true]);
      expect(result.stderr).toContain('line 1 of the list');
    }
    // \132 and \x{005A} spell Z, not A, for the reason given in the test of the byte escape under C.
    const accepted = [
      'caf\\132',
      'caf\\177',
      'caf\\o{41}',
      'caf\\o{177}',
      'caf\\o{0100}',
      'caf\\x{005A}',
    ];
    for (const term of accepted) {
      const result = run(term);
      expect([term, result.status]).toEqual([term, 0]);
      expect(result.stderr).not.toContain('byte escape');
    }
    // An ASCII list runs under C and keeps its octal escapes: the bytes match.
    writeFileSync(join(dir, localList), 'caf\\303\\251\n');
    const ascii = release(dir, [], env);
    expect(ascii.status).toBe(1);
    expect(ascii.stderr).toContain('release-check: project term 1 of the list occurs in');
  });

  test('an escape counts only after an even number of backslashes: \\\\xC3 is a literal backslash and passes, \\\\\\xC3 is an escape and is refused', () => {
    const dir = repoWithHistory([{ 'notes.md': `caf${eLower} au lait\n` }], null);
    const forcing = String.fromCharCode(0x416);
    const env = fakeHost(['C.utf8'], 'C\nC.utf8\nPOSIX\n');
    const run = (term: string): Run => {
      writeFileSync(join(dir, localList), `${term}\n${forcing}\n`);
      return release(dir, [], env);
    };
    const refused = [
      'caf\\\\\\xC3', // three backslashes: an odd count, so the x is an escape
      'caf\\\\\\303',
      'caf\\\\\\x{E9}',
      'caf\\\\\\\\\\xC3', // five
    ];
    for (const term of refused) {
      const result = run(term);
      expect([term, result.status, result.stderr.includes('byte escape')]).toEqual([term, 2, true]);
    }
    const accepted = [
      'caf\\\\xC3', // two backslashes: a literal backslash, then xC3
      'caf\\\\303',
      'caf\\\\x{E9}',
      'caf\\\\\\\\xC3', // four
    ];
    for (const term of accepted) {
      const result = run(term);
      expect([term, result.status]).toEqual([term, 0]);
      expect(result.stderr).not.toContain('byte escape');
    }
  });

  // The octal class of BYTE_ESCAPE covers a leading 2 to 7, so \400-\777 (never a byte; U+0100
  // and up in PCRE UTF mode) is refused like \x{100}+ and \o{400}+ (a leading 8 or 9 is no octal
  // digit). Same fake host as the octal cases above.
  test('\\400 to \\777 are refused under a UTF-8 locale with the other code-point spellings; \\177, \\132 (the letter Z) and a literal backslash before 400 pass', () => {
    const dir = repoWithHistory([{ 'notes.md': `caf${eLower} au lait\n` }], null);
    const forcing = String.fromCharCode(0x416);
    const env = fakeHost(['C.utf8'], 'C\nC.utf8\nPOSIX\n');
    const run = (term: string): Run => {
      writeFileSync(join(dir, localList), `${term}\n${forcing}\n`);
      return release(dir, [], env);
    };
    for (const term of ['caf\\400', 'caf\\777', 'caf\\512', 'caf\\\\\\400']) {
      const result = run(term);
      expect([term, result.status, result.stderr.includes('byte escape')]).toEqual([term, 2, true]);
      expect(result.stderr).toContain('line 1 of the list');
    }
    // \132 spells Z, not A, for the reason given in the test of the byte escape under C.
    for (const term of ['caf\\177', 'caf\\132', 'caf\\\\400']) {
      const result = run(term);
      expect([term, result.status]).toEqual([term, 0]);
      expect(result.stderr).not.toContain('byte escape');
    }
  });

  // Each grep of the list checks that can return 2 is its own branch, told apart by a piece of its
  // pattern.
  const listCheckBranches: { name: string; failOn: string; message: string; from: string }[] = [
    {
      name: 'the UTF-8 test of the list',
      failOn: '\\xC2-\\xDF',
      // One wording for the same step in both scripts: "<step> failed (the check could not run)".
      message: 'release-check: the UTF-8 test of the list failed (the check could not run)',
      from: '*) echo "release-check: the UTF-8 test of the list failed (the check could not run)" >&2; exit 2 ;;',
    },
    {
      name: 'the byte-order-mark test of the list',
      failOn: '-n -b -o -P \\xEF\\xBB\\xBF',
      message:
        'release-check: the byte-order-mark test of the list failed (the check could not run)',
      from: '*) echo "release-check: the byte-order-mark test of the list failed (the check could not run)" >&2; exit 2 ;;',
    },
    // The non-ASCII test is not a grep (it is a `case` on each term line, in the read loop), so it
    // has no exit-2 branch and no stub case.
  ];
  test.each(listCheckBranches)(
    'exits 2 when grep fails in $name, and the swallowing form of that guard would not',
    ({ failOn, message, from }) => {
      const env = stubGrepEnv(failOn);
      const run = release(
        repoWithHistory([{ 'notes.md': `built for ${projectTerm} dashboards\n` }]),
        [],
        env,
      );
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(message);
      const planted = repoWithHistory([{ 'notes.md': `built for ${projectTerm} dashboards\n` }]);
      writeFileSync(
        join(planted, script),
        mutate(readFileSync(join(repoRoot, script), 'utf8'), from, '*) ;;'),
      );
      expect(release(planted, [], env).status).not.toBe(2);
    },
  );

  test('probes sed: a sed that cannot run /I stops the history scan with a message that names sed', () => {
    // The generic pass removes an allowed token with `sed -E .../I`. A sed without the I flag (BSD) would
    // exit 2 at the first history line pairing a generic hit with an allowed host, so the preflight refuses first.
    const stubDir = mkdtempSync(join(tmpdir(), 'cfq-stub-'));
    dirs.push(stubDir);
    writeFileSync(join(stubDir, 'sed'), '#!/bin/sh\nexit 2\n');
    chmodSync(join(stubDir, 'sed'), 0o755);
    const dir = repoWithHistory([
      { 'notes.md': 'see https://docs.aws.amazon.com/quicksight/ for dashboards\n' },
    ]);
    const run = release(dir, [], { PATH: `${stubDir}:${process.env.PATH ?? ''}` });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('release-check: sed /I unavailable');
    expect(run.stderr).not.toContain('history scan over');
  });

  test('artifact check does not need sed: a sed that cannot run /I does not stop it', () => {
    const stubDir = mkdtempSync(join(tmpdir(), 'cfq-stub-'));
    dirs.push(stubDir);
    writeFileSync(join(stubDir, 'sed'), '#!/bin/sh\nexit 2\n');
    chmodSync(join(stubDir, 'sed'), 0o755);
    const run = release(repoRoot, ['no-such-package-dir'], {
      PATH: `${stubDir}:${process.env.PATH ?? ''}`,
    });
    expect(run.stderr).not.toContain('sed /I unavailable');
  });

  test('exits 2 when grep fails on a term, naming its index, and the swallowing form would not', () => {
    const dir = repoWithHistory([{ 'notes.md': `built for ${projectTerm} dashboards\n` }]);
    const env = stubGrepEnv('-c -i -P -e');
    const run = release(dir, [], env);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('release-check: grep failed (exit 2) on term 2');
    // The planted pre-fix shape: the failure arm swallowed.
    const planted = repoWithHistory([{ 'notes.md': `built for ${projectTerm} dashboards\n` }]);
    writeFileSync(
      join(planted, script),
      mutate(
        readFileSync(join(repoRoot, script), 'utf8'),
        '*) echo "release-check: grep failed (exit $rc) on term $n" >&2; exit 2 ;;',
        '*) ;;',
      ),
    );
    expect(release(planted, [], env).status).not.toBe(2);
  });

  test('a forced grep failure in the identity pass exits 2 instead of passing silently', () => {
    const dir = repoWithHistory([{ 'notes.md': 'built for dashboards\n' }]);
    const env = stubGrepEnv('^(Author|Commit|Tagger): ');
    const run = release(dir, [], env);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('release-check: grep failed (exit 2) on the identity lines');
  });

  test('a planted textconv driver changes nothing scanned', () => {
    const dir = repoWithHistory([
      { '.gitattributes': '*.md diff=hide\n' },
      { 'notes.md': `built for ${projectTerm} dashboards\n` },
    ]);
    git(dir, 'config', 'diff.hide.textconv', 'echo clean #');
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 2 of the list occurs in');
  });

  test('reads a CRLF term list: a trailing carriage return does not hide the term', () => {
    const crlfList = `# sample: ${projectTerm}\r\n\\b${projectTerm}\\b\r\n`;
    const dir = repoWithHistory(
      [{ 'notes.md': `built for ${projectTerm} dashboards\n` }],
      crlfList,
    );
    const run = release(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('release-check: project term 2 of the list occurs in');
  });

  test('a list holding no term exits 2: scanning zero terms is not a pass', () => {
    const dir = repoWithHistory(
      [{ 'notes.md': `built for ${projectTerm} dashboards\n` }],
      `# sample: ${projectTerm}\n!allowed[.]example\n`,
    );
    const run = release(dir);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('release-check: no project term scanned');
  });

  test('exits 2 when grep cannot run PCRE, never 0 or 1', () => {
    const stubDir = mkdtempSync(join(tmpdir(), 'cfq-stub-'));
    dirs.push(stubDir);
    writeFileSync(join(stubDir, 'grep'), '#!/bin/sh\nexit 2\n');
    chmodSync(join(stubDir, 'grep'), 0o755);
    const dir = repoWithHistory([{ 'notes.md': `built for ${projectTerm} dashboards\n` }]);
    const run = release(dir, [], { PATH: `${stubDir}:${process.env.PATH ?? ''}` });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('release-check: PCRE grep unavailable');
  });

  test('refuses a shallow clone and reads a full one', () => {
    // A shallow clone holds the last N commits, so the history scan would read part of the history and pass.
    const source = repoWithHistory([{ 'a.txt': 'one\n' }, { 'a.txt': 'two\n' }]);
    const parent = mkdtempSync(join(tmpdir(), 'cfq-release-clone-'));
    dirs.push(parent);
    const terms = join(source, localList);
    git(parent, 'clone', '-q', '--depth', '1', `file://${source}`, 'shallow');
    const shallow = join(parent, 'shallow');
    const probe = spawnSync('git', ['rev-parse', '--is-shallow-repository'], {
      cwd: shallow,
      encoding: 'utf8',
    });
    expect(probe.stdout.trim()).toBe('true');
    const refused = release(shallow, ['--project-terms', terms, '--branch', 'main']);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('shallow clone');
    expect(refused.stderr).not.toContain('history scan over');

    // Control: the same invocation on a full clone reads all three commits and passes.
    git(parent, 'clone', '-q', `file://${source}`, 'full');
    const read = release(join(parent, 'full'), ['--project-terms', terms, '--branch', 'main']);
    expect(read.stderr).not.toContain('shallow clone');
    expect(read.stderr).toContain('release-check: history scan over 3 commits reachable from main');
    expect(read.status).toBe(0);
  });
});

// The artifact arm, `release-check.sh <package-dir>`. The cases above cover the history scan.
const releaseCheck = join(repoRoot, script);

function distWith(files: string[]): string {
  const pkg = mkdtempSync(join(tmpdir(), 'cfq-release-'));
  dirs.push(pkg);
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: '@cfq/core',
      version: '0.0.0',
      jsii: {
        targets: {
          python: { distName: 'cfq-core', module: 'cfq_core' },
          java: {
            maven: { groupId: 'software.amazon.constructsforquicksight', artifactId: 'cfq-core' },
          },
          dotnet: { packageId: 'Cfq.Core' },
          go: {
            moduleName: 'github.com/awslabs/constructs-for-quicksight-go',
            packageName: 'cfqcore',
          },
        },
      },
    }),
  );
  for (const f of files) {
    mkdirSync(join(pkg, 'dist', f.split('/').slice(0, -1).join('/')), { recursive: true });
    writeFileSync(join(pkg, 'dist', f), 'x');
  }
  return pkg;
}
const complete = [
  'js/core@0.0.0.jsii.tgz',
  'python/cfq_core-0.0.0-py3-none-any.whl',
  'python/cfq_core-0.0.0.tar.gz',
  'java/software/amazon/constructsforquicksight/cfq-core/0.0.0/cfq-core-0.0.0.jar',
  'java/software/amazon/constructsforquicksight/cfq-core/0.0.0/cfq-core-0.0.0.pom',
  'dotnet/Cfq.Core.0.0.0.nupkg',
  'go/cfqcore/go.mod',
];

describe('scripts/release-check.sh <package-dir> (the artifact arm)', () => {
  test('passes on a complete dist and writes SHA256SUMS', () => {
    const pkg = distWith(complete);
    const r = spawnSync('bash', [releaseCheck, pkg], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(existsSync(join(pkg, 'dist', 'SHA256SUMS'))).toBe(true);
    const sums = readFileSync(join(pkg, 'dist', 'SHA256SUMS'), 'utf8');
    expect(sums.split('\n').filter(Boolean)).toHaveLength(complete.length);
  });
  test('fails naming the first missing artifact in the order the check reads them', () => {
    const run = (without: (f: string) => boolean) =>
      spawnSync('bash', [releaseCheck, distWith(complete.filter((f) => !without(f)))], {
        encoding: 'utf8',
      });
    const one = run((f) => f.startsWith('dotnet/'));
    expect(one.status).toBe(1);
    expect(one.stderr).toContain('release-check: missing dist/dotnet/Cfq.Core.0.0.0.nupkg');
    // Two missing: dotnet (read late) and the jar (read earlier). The earlier one is named, and the later one is not.
    const two = run((f) => f.startsWith('dotnet/') || f.endsWith('.jar'));
    expect(two.status).toBe(1);
    expect(two.stderr).toContain(
      'missing dist/java/software/amazon/constructsforquicksight/cfq-core/0.0.0/cfq-core-0.0.0.jar',
    );
    expect(two.stderr).not.toContain('nupkg');
    // The first artifact read is the js tarball, ahead of every other one.
    const js = run((f) => f.startsWith('js/') || f.startsWith('go/'));
    expect(js.stderr).toContain('missing dist/js/core@0.0.0.jsii.tgz');
    expect(js.stderr).not.toContain('go.mod');
  });
  test('a missing artifact leaves no SHA256SUMS behind, a stale one included', () => {
    const pkg = distWith(complete.filter((f) => !f.startsWith('go/')));
    writeFileSync(join(pkg, 'dist', 'SHA256SUMS'), 'stale\n');
    const r = spawnSync('bash', [releaseCheck, pkg], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(existsSync(join(pkg, 'dist', 'SHA256SUMS'))).toBe(false);
    expect(readdirSync(join(pkg, 'dist')).filter((n) => n.includes('SHA256SUMS'))).toEqual([]);
  });
  test('a second run over an existing SHA256SUMS lists exactly the artifacts, never itself', () => {
    const pkg = distWith(complete);
    const first = spawnSync('bash', [releaseCheck, pkg], { encoding: 'utf8' });
    expect(first.status).toBe(0);
    const before = readFileSync(join(pkg, 'dist', 'SHA256SUMS'), 'utf8');
    const second = spawnSync('bash', [releaseCheck, pkg], { encoding: 'utf8' });
    expect(second.status).toBe(0);
    const after = readFileSync(join(pkg, 'dist', 'SHA256SUMS'), 'utf8');
    expect(after).toBe(before);
    const names = after
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(/\s+/)[1]);
    expect(names).toEqual(complete);
    expect(names).not.toContain('SHA256SUMS');
    // No temporary file is left beside the sums.
    expect(readdirSync(join(pkg, 'dist')).filter((n) => n.startsWith('.SHA256SUMS'))).toEqual([]);
  });
  test('a package directory given relative to a directory other than the repository root is resolved there', () => {
    const pkg = distWith(complete);
    const r = spawnSync('bash', [releaseCheck, basename(pkg)], {
      encoding: 'utf8',
      cwd: dirname(pkg),
    });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(existsSync(join(pkg, 'dist', 'SHA256SUMS'))).toBe(true);
  });
  test('a package that is not a jsii package, or lacks a target field, exits 2 naming the field, with no stack trace', () => {
    const plain = mkdtempSync(join(tmpdir(), 'cfq-release-'));
    dirs.push(plain);
    writeFileSync(join(plain, 'package.json'), JSON.stringify({ name: 'plain', version: '1.0.0' }));
    const none = spawnSync('bash', [releaseCheck, plain], { encoding: 'utf8' });
    expect(none.status).toBe(2);
    expect(none.stderr).toContain('no jsii.targets.python.distName');
    expect(none.stderr).not.toMatch(/at .*\(.*:\d+:\d+\)|TypeError/);
    const partial = distWith(complete);
    const manifest = JSON.parse(readFileSync(join(partial, 'package.json'), 'utf8'));
    delete manifest.jsii.targets.dotnet;
    writeFileSync(join(partial, 'package.json'), JSON.stringify(manifest));
    const missingField = spawnSync('bash', [releaseCheck, partial], { encoding: 'utf8' });
    expect(missingField.status).toBe(2);
    expect(missingField.stderr).toContain('no jsii.targets.dotnet.packageId');
    const broken = mkdtempSync(join(tmpdir(), 'cfq-release-'));
    dirs.push(broken);
    writeFileSync(join(broken, 'package.json'), '{ not json');
    const unreadable = spawnSync('bash', [releaseCheck, broken], { encoding: 'utf8' });
    expect(unreadable.status).toBe(2);
    expect(unreadable.stderr).toContain('package.json cannot be read');
  });
  test('the Python artifacts are matched by name and must be exactly one file each', () => {
    // A wheel of another version beside the current one makes two matches: the check cannot tell which one the release is.
    const stale = spawnSync(
      'bash',
      [releaseCheck, distWith([...complete, 'python/cfq_core-0.0.0rc1-py3-none-any.whl'])],
      { encoding: 'utf8' },
    );
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain(
      'expected exactly one dist/python/cfq_core-*-py3-none-any.whl, found 2',
    );
    // The version in the file name is whatever jsii-pacmak wrote (PEP 440 form), so a normalized pre-release name passes.
    const normalized = distWith([
      ...complete.filter((f) => !f.startsWith('python/')),
      'python/cfq_core-1.2.3b1-py3-none-any.whl',
      'python/cfq_core-1.2.3b1.tar.gz',
    ]);
    const ok = spawnSync('bash', [releaseCheck, normalized], { encoding: 'utf8' });
    expect(ok.status).toBe(0);
    // A distName with dashes, dots or capitals is normalized the PEP 503 way.
    const odd = distWith(complete);
    const manifest = JSON.parse(readFileSync(join(odd, 'package.json'), 'utf8'));
    manifest.jsii.targets.python.distName = 'Cfq.Core--Lib';
    writeFileSync(join(odd, 'package.json'), JSON.stringify(manifest));
    const nameOnly = spawnSync('bash', [releaseCheck, odd], { encoding: 'utf8' });
    expect(nameOnly.status).toBe(1);
    expect(nameOnly.stderr).toContain('dist/python/cfq_core_lib-*-py3-none-any.whl');
  });
  // Planted tarballs built with tar. `files` maps a member path to its content; an array names members whose content is `{}`.
  // No members at all leaves the 'x' placeholder the other cases use (not an archive).
  const withBundle = (files: string[] | Record<string, string>): string => {
    const members = Array.isArray(files) ? Object.fromEntries(files.map((f) => [f, '{}'])) : files;
    const pkg = distWith(complete);
    const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
    manifest.bundledDependencies = ['@cfq/widgets'];
    writeFileSync(join(pkg, 'package.json'), JSON.stringify(manifest));
    const staging = mkdtempSync(join(tmpdir(), 'cfq-tgz-'));
    dirs.push(staging);
    for (const [member, content] of Object.entries(members)) {
      mkdirSync(join(staging, dirname(member)), { recursive: true });
      writeFileSync(join(staging, member), content);
    }
    if (Object.keys(members).length > 0) {
      const made = spawnSync(
        'tar',
        ['-czf', join(pkg, 'dist', 'js', 'core@0.0.0.jsii.tgz'), '-C', staging, 'package'],
        { encoding: 'utf8' },
      );
      expect(made.status).toBe(0);
    }
    return pkg;
  };
  const widgets = 'package/node_modules/@cfq/widgets';
  const widgetsManifest = JSON.stringify({ name: '@cfq/widgets', main: 'lib/index.js' });

  test('a bundled dependency must be inside the js tarball, and a tarball without it fails the check', () => {
    const missingPkg = withBundle(['package/package.json']);
    const missing = spawnSync('bash', [releaseCheck, missingPkg], { encoding: 'utf8' });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('does not bundle @cfq/widgets');
    expect(missing.stderr).toContain('nohoist');
    // No sums are left by the failed run.
    expect(existsSync(join(missingPkg, 'dist', 'SHA256SUMS'))).toBe(false);
    const present = withBundle({
      'package/package.json': '{}',
      [`${widgets}/package.json`]: widgetsManifest,
      [`${widgets}/lib/index.js`]: '',
    });
    const ok = spawnSync('bash', [releaseCheck, present], { encoding: 'utf8' });
    expect(ok.stderr).toBe('');
    expect(ok.status).toBe(0);
    // A file with a longer name that merely starts the same way does not count.
    const lookalike = spawnSync(
      'bash',
      [releaseCheck, withBundle([`${widgets}/package.json.bak`])],
      { encoding: 'utf8' },
    );
    expect(lookalike.status).toBe(1);
    const notAnArchive = spawnSync('bash', [releaseCheck, withBundle([])], { encoding: 'utf8' });
    expect(notAnArchive.status).toBe(1);
    expect(notAnArchive.stderr).toContain('cannot be listed');
    expect(existsSync(join(present, 'dist', 'SHA256SUMS'))).toBe(true);
  });

  describe('a bundled package ships its entry point and every file its vendor manifest lists', () => {
    const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
    const vendorManifest = JSON.stringify({
      versions: { d3: '7.9.0' },
      files: {
        'd3.min.js': sha256('x'),
        'katex/katex.min.js': sha256('x'),
        'katex/fonts/F.woff2': sha256('x'),
      },
    });
    const fullBundle: Record<string, string> = {
      'package/package.json': '{}',
      [`${widgets}/package.json`]: JSON.stringify({
        name: '@cfq/widgets',
        main: 'lib/index.js',
        scripts: { vendor: 'tsx scripts/vendor-assets.ts' },
      }),
      [`${widgets}/lib/index.js`]: 'module.exports = {};\n',
      [`${widgets}/assets/vendor-manifest.json`]: vendorManifest,
      [`${widgets}/assets/vendor/d3.min.js`]: 'x',
      [`${widgets}/assets/vendor/katex/katex.min.js`]: 'x',
      [`${widgets}/assets/vendor/katex/fonts/F.woff2`]: 'x',
      [`${widgets}/THIRD-PARTY-LICENSES`]: 'd3.min.js\nkatex/katex.min.js\nkatex/fonts/F.woff2\n',
    };
    const without = (...names: string[]): Record<string, string> =>
      Object.fromEntries(Object.entries(fullBundle).filter(([name]) => !names.includes(name)));
    const run = (files: Record<string, string>) => {
      const pkg = withBundle(files);
      return {
        pkg,
        result: spawnSync('bash', [releaseCheck, pkg], { encoding: 'utf8' }),
      };
    };

    test('a complete tarball passes and writes the sums', () => {
      const { pkg, result } = run(fullBundle);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(existsSync(join(pkg, 'dist', 'SHA256SUMS'))).toBe(true);
    });

    test('a tarball missing one file the manifest lists fails, naming that file and the vendor step', () => {
      const { pkg, result } = run(without(`${widgets}/assets/vendor/d3.min.js`));
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${widgets}/assets/vendor/d3.min.js`);
      expect(result.stderr).toContain('vendor');
      expect(existsSync(join(pkg, 'dist', 'SHA256SUMS'))).toBe(false);
      // Each other listed file, taken out alone, is found the same way.
      for (const name of ['katex/katex.min.js', 'katex/fonts/F.woff2']) {
        const other = run(without(`${widgets}/assets/vendor/${name}`));
        expect([name, other.result.status]).toEqual([name, 1]);
        expect(other.result.stderr).toContain(`${widgets}/assets/vendor/${name}`);
      }
    });

    test('with two files missing, the first one in the manifest order is named and the second is not', () => {
      const { result } = run(
        without(
          `${widgets}/assets/vendor/katex/katex.min.js`,
          `${widgets}/assets/vendor/katex/fonts/F.woff2`,
        ),
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${widgets}/assets/vendor/katex/katex.min.js`);
      expect(result.stderr).not.toContain('F.woff2');
    });

    test('a file whose name only starts like a listed one does not count', () => {
      const lookalike = {
        ...without(`${widgets}/assets/vendor/d3.min.js`),
        [`${widgets}/assets/vendor/d3.min.js.map`]: 'x',
      };
      const { result } = run(lookalike);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${widgets}/assets/vendor/d3.min.js`);
    });

    test('a tarball missing the entry point named by main fails naming it', () => {
      const { result } = run(without(`${widgets}/lib/index.js`));
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${widgets}/lib/index.js`);
    });

    test('an entry point written without its extension is found as the file node would load', () => {
      const files = {
        ...fullBundle,
        [`${widgets}/package.json`]: JSON.stringify({
          name: '@cfq/widgets',
          main: './lib/index',
          scripts: { vendor: 'x' },
        }),
      };
      const { result } = run(files);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
    });

    test('a package that declares a vendor step must carry its manifest', () => {
      const { result } = run(without(`${widgets}/assets/vendor-manifest.json`));
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${widgets}/assets/vendor-manifest.json`);
    });

    test('a manifest that is not JSON, or lists no files, fails', () => {
      for (const body of ['{ not json', JSON.stringify({ files: {} }), JSON.stringify({})]) {
        const { result } = run({ ...fullBundle, [`${widgets}/assets/vendor-manifest.json`]: body });
        expect([body, result.status]).toEqual([body, 1]);
        expect(result.stderr).toContain('vendor-manifest.json');
      }
    });

    test('a vendored file whose bytes differ from the manifest sha256 fails, naming that file', () => {
      const stale = {
        ...fullBundle,
        [`${widgets}/assets/vendor/katex/katex.min.js`]: 'stale copy',
      };
      const { pkg, result } = run(stale);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${widgets}/assets/vendor/katex/katex.min.js`);
      expect(result.stderr).toContain(sha256('stale copy'));
      expect(result.stderr).toContain(sha256('x'));
      expect(existsSync(join(pkg, 'dist', 'SHA256SUMS'))).toBe(false);
    });

    test('a manifest entry that is not a sha256 fails', () => {
      for (const sum of ['', 'a'.repeat(63), 'g'.repeat(64), 7]) {
        const body = JSON.stringify({ files: { 'd3.min.js': sum } });
        const { result } = run({ ...fullBundle, [`${widgets}/assets/vendor-manifest.json`]: body });
        expect([String(sum), result.status]).toEqual([String(sum), 1]);
        expect(result.stderr).toContain('vendor-manifest.json');
      }
    });

    test('the manifest in the tarball triggers the check when the vendor script is absent or renamed', () => {
      const renamed = {
        ...fullBundle,
        [`${widgets}/package.json`]: JSON.stringify({
          name: '@cfq/widgets',
          main: 'lib/index.js',
          scripts: { 'vendor-assets': 'tsx scripts/vendor-assets.ts' },
        }),
      };
      // Complete, the renamed script still passes.
      const ok = run(renamed);
      expect(ok.result.stderr).toBe('');
      expect(ok.result.status).toBe(0);
      // A tarball with the manifest and none of the vendored files no longer passes.
      const empty = run(
        Object.fromEntries(
          Object.entries(renamed).filter(([name]) => !name.includes('/assets/vendor/')),
        ),
      );
      expect(empty.result.status).toBe(1);
      expect(empty.result.stderr).toContain(`${widgets}/assets/vendor/d3.min.js`);
      // Stale content under a renamed script fails on the hash.
      const stale = run({ ...renamed, [`${widgets}/assets/vendor/d3.min.js`]: 'old' });
      expect(stale.result.status).toBe(1);
      expect(stale.result.stderr).toContain(sha256('old'));
    });

    test('a vendoring package must ship THIRD-PARTY-LICENSES, and the file must name every vendored file', () => {
      const missing = run(without(`${widgets}/THIRD-PARTY-LICENSES`));
      expect(missing.result.status).toBe(1);
      expect(missing.result.stderr).toContain(`${widgets}/THIRD-PARTY-LICENSES`);
      expect(existsSync(join(missing.pkg, 'dist', 'SHA256SUMS'))).toBe(false);
      for (const name of ['d3.min.js', 'katex/katex.min.js', 'katex/fonts/F.woff2']) {
        const body = fullBundle[`${widgets}/THIRD-PARTY-LICENSES`]
          .split('\n')
          .filter((line) => line !== name)
          .join('\n');
        const partial = run({ ...fullBundle, [`${widgets}/THIRD-PARTY-LICENSES`]: body });
        expect([name, partial.result.status]).toEqual([name, 1]);
        expect(partial.result.stderr).toContain('THIRD-PARTY-LICENSES');
        expect(partial.result.stderr).toContain(name);
      }
    });

    test('the notice names a vendored file as a whole line or a path ending in it, never as part of another name', () => {
      const notice = (body: string) => ({
        ...fullBundle,
        [`${widgets}/THIRD-PARTY-LICENSES`]: body,
      });
      const tail = 'katex/katex.min.js\nkatex/fonts/F.woff2\n';
      for (const near of ['d3.min.js.map', 'old-d3.min.js', 'xd3.min.js', 'd3.min.json']) {
        const r = run(notice(`${near}\n${tail}`));
        expect([near, r.result.status]).toEqual([near, 1]);
        expect(r.result.stderr).toContain('does not name the vendored file d3.min.js');
      }
      for (const named of [
        'd3.min.js',
        '  d3.min.js  ',
        '  assets/vendor/d3.min.js',
        '\td3.min.js\r',
      ]) {
        const r = run(notice(`${named}\n${tail}`));
        expect([named, r.result.status]).toEqual([named, 0]);
      }
    });

    test('the vendored notice must be a whole trimmed line', () => {
      const tail = 'katex/katex.min.js\nkatex/fonts/F.woff2\n';
      for (const sentence of [
        'see d3.min.js for the license',
        'd3.min.js (MIT)',
        'file: d3.min.js',
      ]) {
        const r = run({
          ...fullBundle,
          [`${widgets}/THIRD-PARTY-LICENSES`]: `${sentence}\n${tail}`,
        });
        expect([sentence, r.result.status]).toEqual([sentence, 1]);
        expect(r.result.stderr).toContain('does not name the vendored file d3.min.js');
      }
      const r = run({
        ...fullBundle,
        [`${widgets}/THIRD-PARTY-LICENSES`]: ` \t d3.min.js \t\r\n${tail}`,
      });
      expect(r.result.status).toBe(0);
    });

    test('a bundled package with no vendor step is held to its entry point only', () => {
      const plain = {
        'package/package.json': '{}',
        [`${widgets}/package.json`]: widgetsManifest,
        [`${widgets}/lib/index.js`]: '',
      };
      const { result } = run(plain);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
    });
  });
  test('the artifact check refuses the options of the history scan and a second directory, exit 2', () => {
    const pkg = distWith(complete);
    const branch = spawnSync('bash', [releaseCheck, pkg, '--branch', 'main'], { encoding: 'utf8' });
    expect(branch.status).toBe(2);
    expect(branch.stderr).toContain('belong to the history scan');
    const terms = spawnSync('bash', [releaseCheck, '--project-terms', '/dev/null', pkg], {
      encoding: 'utf8',
    });
    expect(terms.status).toBe(2);
    expect(terms.stderr).toContain('belong to the history scan');
    const two = spawnSync('bash', [releaseCheck, pkg, pkg], { encoding: 'utf8' });
    expect(two.status).toBe(2);
    expect(two.stderr).toContain('one package directory at a time');
    // Nothing was written by a refused run.
    expect(existsSync(join(pkg, 'dist', 'SHA256SUMS'))).toBe(false);
  });
  test('the artifact check needs no PCRE grep and no git repository', () => {
    const pkg = distWith(complete);
    const stubDir = mkdtempSync(join(tmpdir(), 'cfq-nogrep-'));
    dirs.push(stubDir);
    writeFileSync(join(stubDir, 'grep'), '#!/bin/sh\nexit 2\n');
    chmodSync(join(stubDir, 'grep'), 0o755);
    const r = spawnSync('bash', [releaseCheck, pkg], {
      encoding: 'utf8',
      cwd: tmpdir(),
      env: { ...process.env, PATH: `${stubDir}:${process.env.PATH ?? ''}` },
    });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });
  test('every osv-scanner ignore names at least one advisory id', () => {
    const text = readFileSync(join(repoRoot, 'tools/osv-scanner.toml'), 'utf8');
    const blocks = text.split('[[PackageOverrides]]').slice(1);
    const ignores = blocks.filter((b) => b.includes('[PackageOverrides.vulnerability]'));
    expect(ignores.length).toBe(3);
    for (const block of ignores) {
      const name = /^name = "([^"]+)"/m.exec(block)?.[1] ?? '';
      const reason = /^reason = "([^"]{20,})"$/m.exec(block)?.[1] ?? '';
      const found = reason.match(/\bGHSA(-[2-9cfghjmpqrvwx]{4}){3}\b/g) ?? [];
      expect({ name, ids: found.length > 0 }).toEqual({ name, ids: true });
    }
  });
  test('a directory without package.json is not a package: the arm refuses it, exit 2', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-release-'));
    dirs.push(dir);
    const r = spawnSync('bash', [releaseCheck, dir], { encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(
      `release-check: ${dir} is not a package directory (no package.json)`,
    );
  });
});
