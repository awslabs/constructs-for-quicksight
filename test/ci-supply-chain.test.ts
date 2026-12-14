// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { trackedFiles } from '../scripts/license-headers';
import { spawnBash } from './support/bash';
import {
  ADAPTER_PYPROJECT,
  projectDependencies,
  pyprojectTable,
  pyprojectValue,
} from './support/pyproject';

const root = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

interface Job {
  readonly stage?: string;
  readonly needs?: unknown[];
  readonly variables?: Record<string, string>;
  readonly script: string[];
  readonly allow_failure?: unknown;
  readonly rules?: unknown[];
}

const ciText = read('.gitlab-ci.yml');
const pipeline = parse(ciText, { merge: true }) as Record<string, unknown>;
const job = (name: string): Job => pipeline[name] as Job;
const scriptText = (name: string): string => (job(name).script ?? []).join('\n');

/**
 * The options a step of ci.yml runs with, since its default shell is bash: GitHub runs such a step as
 * `bash --noprofile --norc -eo pipefail {0}`
 * (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idstepsshell). The dotnet-target-gate
 * and scrub-generic jobs of .gitlab-ci.yml, which these tests run, are run line for line by steps of the jobs of the same names in
 * ci.yml. spawnBash adds the first two options; these are the rest, ahead of the -c that stands in for the script file.
 */
const STEP_OPTIONS = ['-eo', 'pipefail'] as const;

describe('the supply-chain jobs of .gitlab-ci.yml', () => {
  const variables = pipeline.variables as Record<string, string>;

  test('each scanner is pinned by version and sha256 in top-level variables', () => {
    expect(variables.OSV_SCANNER_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(variables.OSV_SCANNER_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(variables.GITLEAKS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(variables.GITLEAKS_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  test('dep-audit checks the download against its sha256 before it runs the scanner, with licenses and the repository config', () => {
    const j = job('dep-audit');
    expect(j).toBeDefined();
    const lines = j.script;
    const check = lines.findIndex(
      (l) => l.includes('${OSV_SCANNER_SHA256}') && l.includes('sha256sum -c'),
    );
    const run = lines.findIndex((l) => /\.\/osv-scanner\b.*\bscan\b/.test(l));
    expect(check).toBeGreaterThanOrEqual(0);
    expect(run).toBeGreaterThan(check);
    expect(lines[run]).toContain('--licenses');
    expect(lines[run]).toContain('tools/osv-scanner.toml');
    expect(lines.join('\n')).toContain('${OSV_SCANNER_VERSION}');
    expect(j.allow_failure).toBeUndefined();
  });

  test('secret-scan reads the whole history, checks its download and uses the repository config', () => {
    const j = job('secret-scan');
    expect(j).toBeDefined();
    expect(j.variables?.GIT_DEPTH).toBe('0');
    const lines = j.script;
    const check = lines.findIndex(
      (l) => l.includes('${GITLEAKS_SHA256}') && l.includes('sha256sum -c'),
    );
    const run = lines.findIndex((l) => /\.\/gitleaks\b.*\bgit\b/.test(l));
    expect(check).toBeGreaterThanOrEqual(0);
    expect(run).toBeGreaterThan(check);
    expect(lines[run]).toContain('tools/gitleaks.toml');
    expect(lines.join('\n')).toContain('${GITLEAKS_VERSION}');
    expect(j.allow_failure).toBeUndefined();
  });

  test('both audit jobs also run on a schedule, and fail the pipeline when they fail', () => {
    for (const name of ['dep-audit', 'secret-scan']) {
      expect([name, job(name).stage]).toEqual([name, 'test']);
      expect([name, job(name).needs]).toEqual([name, []]);
      expect([name, job(name).rules]).toEqual([name, undefined]);
    }
    // No rules: the jobs run on every pipeline source, a schedule included. SECURITY.md names the weekly schedule.
    expect(read('SECURITY.md')).toMatch(/dep-audit/);
    expect(read('SECURITY.md')).toMatch(/secret-scan/);
    expect(read('SECURITY.md')).toMatch(/weekly/i);
  });

  test('on a schedule pipeline only the two audit jobs run: every other job excludes the schedule source', () => {
    // Never on a schedule, and otherwise only where GitLab's implicit `only: [branches, tags]` ran the job: a merge request
    // event pipeline must not start these jobs, so a push to a branch with an open MR still runs one pipeline.
    const notOnSchedule = [
      { if: '$CI_PIPELINE_SOURCE == "schedule"', when: 'never' },
      { if: '$CI_COMMIT_BRANCH || $CI_COMMIT_TAG' },
    ];
    const auditJobs = ['dep-audit', 'secret-scan'];
    const names = Object.keys(pipeline).filter(
      (k) => !k.startsWith('.') && typeof pipeline[k] === 'object' && (pipeline[k] as Job).script,
    );
    expect(names.length).toBeGreaterThan(20);
    for (const name of names) {
      if (auditJobs.includes(name)) {
        expect([name, job(name).rules]).toEqual([name, undefined]);
      } else if (name === 'schema-refresh') {
        // Manual and allowed to fail: a schedule pipeline lists it unplayed and nothing runs.
        expect([name, (pipeline[name] as { when?: string }).when]).toEqual([name, 'manual']);
      } else if (name === 'release-build') {
        expect([name, job(name).rules?.[0]]).toEqual([
          name,
          { if: '$CI_PIPELINE_SOURCE == "schedule"', when: 'never' },
        ]);
      } else {
        expect([name, job(name).rules]).toEqual([name, notOnSchedule]);
      }
    }
    expect(ciText).not.toMatch(/^workflow:/m);
  });

  test('the docs say the weekly schedule is a manual project setting and name the audit jobs it runs', () => {
    const release = read('RELEASE.md').replace(/\s+/g, ' ');
    expect(release).toMatch(/pipeline schedule/i);
    expect(release).toMatch(/dep-audit/);
    expect(release).toMatch(/secret-scan/);
    expect(release).toMatch(/not created by the repository|by hand|manual setup/i);
    expect(read('SECURITY.md').replace(/\s+/g, ' ')).toMatch(/schedule is a project setting/i);
  });

  test('SECURITY.md documents the .gitleaksignore route for a finding in history, with a reason per entry', () => {
    const text = read('SECURITY.md').replace(/\s+/g, ' ');
    expect(text).toContain('.gitleaksignore');
    expect(text).toMatch(/fingerprint/i);
    expect(text).toMatch(/comment line with the reason/i);
    expect(text).toMatch(/rotated first/);
  });

  describe('the net8.0 gate, run as a script', () => {
    const run = (files: Record<string, string>): { status: number | null; out: string } => {
      const dir = mkdtempSync(join(tmpdir(), 'cfq-gate-'));
      try {
        for (const [path, body] of Object.entries(files)) {
          mkdirSync(dirname(join(dir, path)), { recursive: true });
          writeFileSync(join(dir, path), body);
        }
        const env = { PATH: process.env.PATH ?? '', HOME: dir, GIT_CEILING_DIRECTORIES: tmpdir() };
        execFileSync('git', ['init', '-q'], { cwd: dir, env });
        execFileSync('git', ['add', '-A'], { cwd: dir, env });
        const r = spawnBash([...STEP_OPTIONS, '-c', scriptText('dotnet-target-gate')], {
          cwd: dir,
          env,
        });
        return { status: r.status, out: `${r.stdout}${r.stderr}` };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const tf = (v: string): string =>
      `<Project><PropertyGroup><TargetFramework>${v}</TargetFramework></PropertyGroup></Project>`;
    const bare = '<Project><PropertyGroup></PropertyGroup></Project>';
    const A = 'adapters/dotnet/X';

    test('a project that inherits net8.0 from a Directory.Build.props passes', () => {
      const r = run({
        [`${A}/Directory.Build.props`]: tf('net8.0'),
        [`${A}/src/X/X.csproj`]: bare,
      });
      expect(r.status).toBe(0);
    });

    test('a project that names net8.0 itself passes', () => {
      expect(run({ [`${A}/X.csproj`]: tf('net8.0') }).status).toBe(0);
    });

    test('a project whose own or inherited target is anything else fails', () => {
      expect(run({ [`${A}/X.csproj`]: tf('net6.0') }).status).toBe(1);
      const inherited = run({
        [`${A}/Directory.Build.props`]: tf('net6.0'),
        [`${A}/src/X.csproj`]: bare,
      });
      expect(inherited.status).toBe(1);
      expect(inherited.out).toContain('X.csproj');
    });

    test('a project with no target anywhere above it fails', () => {
      expect(run({ [`${A}/X.csproj`]: bare }).status).toBe(1);
    });

    test('a plural TargetFrameworks element fails, in the project and in the props file it inherits from', () => {
      const plural = (v: string): string =>
        `<Project><PropertyGroup><TargetFrameworks>${v}</TargetFrameworks></PropertyGroup></Project>`;
      const own = run({ [`${A}/X.csproj`]: plural('net6.0;net8.0') });
      expect(own.status).toBe(1);
      expect(own.out).toContain('X.csproj');
      const inherited = run({
        [`${A}/Directory.Build.props`]: plural('net6.0;net8.0'),
        [`${A}/src/X.csproj`]: bare,
      });
      expect(inherited.status).toBe(1);
      const shadowed = run({
        [`${A}/Directory.Build.props`]: tf('net8.0'),
        [`${A}/src/X.csproj`]: plural('net6.0;net8.0'),
      });
      expect(shadowed.status).toBe(1);
    });

    test('a commented-out element does not count as a target', () => {
      const commented = `<Project><PropertyGroup><!-- <TargetFramework>net8.0</TargetFramework> --></PropertyGroup></Project>`;
      expect(run({ [`${A}/X.csproj`]: commented }).status).toBe(1);
      const multiline =
        '<Project><PropertyGroup>\n<!--\n<TargetFramework>net8.0</TargetFramework>\n-->\n</PropertyGroup></Project>';
      expect(run({ [`${A}/X.csproj`]: multiline }).status).toBe(1);
      // A comment beside the real element does not hide it.
      const beside = `<Project><PropertyGroup><!-- note --><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`;
      expect(run({ [`${A}/X.csproj`]: beside }).status).toBe(0);
    });

    test('an element with a condition is not read as a target', () => {
      const conditional =
        "<Project><PropertyGroup><TargetFramework Condition=\"'$(X)' == '1'\">net8.0</TargetFramework></PropertyGroup></Project>";
      expect(run({ [`${A}/X.csproj`]: conditional }).status).toBe(1);
    });

    test('a Directory.Build.props at the repository root is read', () => {
      expect(
        run({ 'Directory.Build.props': tf('net8.0'), [`${A}/src/X.csproj`]: bare }).status,
      ).toBe(0);
      expect(
        run({ 'Directory.Build.props': tf('net6.0'), [`${A}/src/X.csproj`]: bare }).status,
      ).toBe(1);
    });

    test("a smoke project pinned to the superchain image SDK is not this gate's business", () => {
      const r = run({ [`${A}/X.csproj`]: tf('net8.0'), 'smoke/dotnet/Smoke.csproj': tf('net6.0') });
      expect(r.status).toBe(0);
    });

    test('the repository itself passes', () => {
      // PATH alone, with no HOME: the machine's HOME would bring its git config to the gate's git, which the planted cases keep out
      // with a HOME of their own. So git reads no global or XDG config here, and a checkout that only a global safe.directory entry
      // lets git read would fail for that reason, not for its target frameworks.
      const r = spawnBash([...STEP_OPTIONS, '-c', scriptText('dotnet-target-gate')], {
        cwd: root,
        env: { PATH: process.env.PATH ?? '' },
      });
      expect([r.status, r.stdout + r.stderr]).toEqual([0, expect.any(String)]);
    });
  });

  test('the contributor documents say the pipeline has a scan job', () => {
    for (const path of ['CONTRIBUTING.md', 'RELEASE.md', 'scripts/scrub-check.sh']) {
      const text = read(path).replace(/\s+/g, ' ');
      expect([path, /no CI job runs it|pipeline has no scan job/.test(text)]).toEqual([
        path,
        false,
      ]);
    }
    expect(read('CONTRIBUTING.md')).toContain('scrub-generic');
    expect(read('RELEASE.md')).toContain('scrub-generic');
  });

  test('scrub-generic runs the generic scan alone and treats only exit 0 and the documented skip, exit 3, as a pass', () => {
    const text = scriptText('scrub-generic');
    expect(text).toContain('scripts/scrub-check.sh --generic-only');
    expect(text).toMatch(/-eq 3/);
    expect(text).not.toContain('CFQ_SCRUB_DENYLIST');
    expect(text).not.toContain('--project-terms');
  });

  describe('the scrub-generic job, run as a script in a throwaway repository', () => {
    const hostWithGenericShape = ['internal', 'a2z', 'com'].join('.');
    const privateText = 'LEAKTERM-ALPHA-PRIVATE\nLEAKTERM-BETA-PRIVATE';

    const runJob = (
      files: Record<string, string>,
      options: { env?: Record<string, string>; keepDenylist?: boolean; command?: string[] } = {},
    ): { status: number | null; out: string } => {
      const dir = mkdtempSync(join(tmpdir(), 'cfq-scrub-job-'));
      try {
        const all: Record<string, string> = { ...files };
        all['scripts/scrub-check.sh'] = read('scripts/scrub-check.sh');
        if (options.keepDenylist !== false) {
          all['scripts/scrub-denylist.txt'] = read('scripts/scrub-denylist.txt');
        }
        for (const [path, body] of Object.entries(all)) {
          mkdirSync(dirname(join(dir, path)), { recursive: true });
          writeFileSync(join(dir, path), body);
        }
        const env = {
          PATH: process.env.PATH ?? '',
          HOME: dir,
          GIT_CEILING_DIRECTORIES: tmpdir(),
          ...(options.env ?? {}),
        };
        execFileSync('git', ['init', '-q'], { cwd: dir, env });
        // The local list, when a case plants one, stays untracked, as it is in a working clone.
        execFileSync('git', ['add', '-A', ':!scripts/scrub-denylist.local.txt'], { cwd: dir, env });
        const command = options.command;
        const r = command
          ? spawnSync(command[0], command.slice(1), { cwd: dir, env, encoding: 'utf8' })
          : spawnBash([...STEP_OPTIONS, '-c', scriptText('scrub-generic')], { cwd: dir, env });
        return { status: r.status, out: `${r.stdout}${r.stderr}` };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test('a planted generic hit fails the job and prints the masked match, not the host', () => {
      const r = runJob({ 'a.md': `see ${hostWithGenericShape} for details\n` });
      expect(r.status).toBe(1);
      expect(r.out).toContain('a.md:1:[masked].a2z.com');
      expect(r.out).not.toContain(hostWithGenericShape);
    });

    test('a clean tree passes the job with the documented skip', () => {
      const r = runJob({ 'a.md': 'nothing to see\n' });
      expect(r.status).toBe(0);
      expect(r.out).toContain('scrub-check exit 3');
    });

    test('a missing generic denylist fails the job with exit 2', () => {
      const r = runJob({ 'a.md': 'nothing to see\n' }, { keepDenylist: false });
      expect(r.status).toBe(2);
    });

    test('a CFQ_SCRUB_DENYLIST variable holding text never reaches the job output', () => {
      const r = runJob(
        { 'a.md': 'nothing to see\n' },
        { env: { CFQ_SCRUB_DENYLIST: privateText } },
      );
      expect(r.out).not.toContain('LEAKTERM');
      expect(r.status).toBe(0);
    });

    test('a CFQ_SCRUB_DENYLIST file variable does not turn the project-term pass on', () => {
      const list = mkdtempSync(join(tmpdir(), 'cfq-scrub-list-'));
      try {
        const file = join(list, 'terms.txt');
        writeFileSync(file, 'zzprojectterm\n');
        const r = runJob(
          { 'a.md': 'a zzprojectterm here\n' },
          { env: { CFQ_SCRUB_DENYLIST: file } },
        );
        expect(r.status).toBe(0);
        expect(r.out).toContain('scrub-check exit 3');
      } finally {
        rmSync(list, { recursive: true, force: true });
      }
    });

    test('an untracked local term list is not read by the job either', () => {
      const r = runJob({
        'a.md': 'a zzprojectterm here\n',
        'scripts/scrub-denylist.local.txt': 'zzprojectterm\n',
      });
      expect(r.status).toBe(0);
      expect(r.out).toContain('scrub-check exit 3');
    });

    test('--generic-only cannot be combined with --project-terms', () => {
      const r = runJob(
        { 'a.md': 'nothing to see\n' },
        {
          command: [
            'bash',
            'scripts/scrub-check.sh',
            '--generic-only',
            '--project-terms',
            '/dev/null',
          ],
        },
      );
      expect(r.status).toBe(2);
      expect(r.out).toContain('cannot be combined');
    });
  });

  test('the smoke compare job fails on a difference: no smoke job swallows an exit code', () => {
    for (const name of [
      'smoke-typescript',
      'smoke-python',
      'smoke-java',
      'smoke-dotnet',
      'smoke-go',
      'smoke-compare',
    ]) {
      expect([name, scriptText(name)]).toEqual([name, expect.not.stringContaining('|| true')]);
    }
    expect(job('smoke-compare').script[0]).toBe('yarn workspace @cfq/smoke run compare:all');
  });
});

describe('the scanner configuration files', () => {
  test('tools/osv-scanner.toml names the license allowlist in a line the job reads', () => {
    const text = read('tools/osv-scanner.toml');
    const line = /^# allowed-licenses: (.+)$/m.exec(text)?.[1];
    expect(line).toBeDefined();
    expect((line as string).split(',').sort()).toEqual(
      [
        '0BSD',
        'Apache-2.0',
        'BSD-2-Clause',
        'BSD-3-Clause',
        'BlueOak-1.0.0',
        'CC-BY-4.0',
        'CC0-1.0',
        'CNRI-Python',
        'ISC',
        'LGPL-2.1-or-later',
        'MIT',
        'MIT-0',
        'MPL-2.0',
        'PSF-2.0',
        'Python-2.0',
        'Unlicense',
        'Zlib',
      ].sort(),
    );
    expect(scriptText('dep-audit')).toContain('allowed-licenses');
  });

  test('dep-audit scans named lockfiles that exist, not every manifest of the tree', () => {
    const run = job('dep-audit').script.find((l: string) =>
      /\.\/osv-scanner\b.*\bscan\b/.test(l),
    ) as string;
    expect(run).not.toMatch(/\s(-r|--recursive)\b/);
    expect(run).toContain('${OSV_LOCKFILES}');
    const options = job('dep-audit').variables?.OSV_LOCKFILES as string;
    const lockfiles = [...options.matchAll(/--lockfile=(\S+)/g)].map((m) => m[1]);
    expect(lockfiles.length).toBeGreaterThan(0);
    for (const spec of lockfiles) {
      const path = spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec;
      expect([spec, existsSync(join(root, path))]).toEqual([spec, true]);
    }
    // Lockfile-bearing files of the tree the job names: the root and tool yarn.lock files, the cfn-lint and semgrep requirements,
    // and the hashed build requirements of the Python adapter, so the packages a release builds with are scanned too.
    expect(lockfiles).toEqual(
      expect.arrayContaining([
        'yarn.lock',
        'tools/jsii-dry/yarn.lock',
        'requirements.txt:tools/cfn-lint-requirements.txt',
        'requirements.txt:tools/semgrep-requirements.txt',
        'requirements.txt:tools/adapter-build-constraints.txt',
      ]),
    );
  });

  /** The first paragraph of a TOML file's top comment, as one line of text. */
  function headerParagraph(text: string): string {
    const lines: string[] = [];
    for (const line of text.split('\n')) {
      if (!line.startsWith('# ')) break;
      lines.push(line.slice(2));
    }
    return lines.join(' ');
  }

  /** The sentence of that paragraph that names the manifests the job does not scan. */
  function notScannedSentence(text: string): string | undefined {
    const sentences = headerParagraph(text).split(/\.\s+/);
    return sentences.find((sentence) => sentence.includes('not scanned'));
  }

  /** The paths that are neither a lockfile the job scans nor named in the sentence. */
  function unnamedPaths(paths: string[], scanned: string[], sentence: string): string[] {
    return paths.filter((path) => !scanned.includes(path) && !sentence.includes(path));
  }

  /** The paths of the lockfile options of dep-audit (a spec is a path or format:path). */
  function scannedLockfilePaths(): string[] {
    const options = job('dep-audit').variables?.OSV_LOCKFILES as string;
    const specs = [...options.matchAll(/--lockfile=(\S+)/g)].map((m) => m[1]);
    return specs.map((spec) => spec.slice(spec.indexOf(':') + 1));
  }

  /** Whether a pyproject.toml has a [project] table with a non-empty dependencies list. */
  function declaresDependencies(text: string): boolean {
    if (!text.split('\n').includes('[project]')) return false;
    return /^dependencies = \[(?!\])/m.test(pyprojectTable(text, 'project'));
  }

  /** Every tracked pyproject.toml under adapters/ that declares dependencies. */
  function adapterManifestsWithDependencies(): string[] {
    const manifests = trackedFiles(root).filter(
      (path) => path.startsWith('adapters/') && path.endsWith('/pyproject.toml'),
    );
    return manifests.filter((path) => declaresDependencies(read(path)));
  }

  test('osv-scanner.toml names every adapter pyproject.toml that declares dependencies', () => {
    // Control: the reader stops at the first paragraph, and the check reports a path that is
    // neither scanned nor named while it passes one that is.
    const planted = '# Intro. Some are not scanned: a.\n#\n# Later: not scanned: b.\n';
    expect(notScannedSentence(planted)).toBe('Some are not scanned: a.');
    expect(notScannedSentence('# Intro.\n#\n# Later: not scanned: b.\n')).toBeUndefined();
    const paths = ['a/p.toml', 'b/p.toml', 'c/p.toml'];
    expect(unnamedPaths(paths, ['c/p.toml'], 'a/p.toml is not scanned')).toEqual(['b/p.toml']);
    // An adapter pyproject.toml that declares dependencies is a lockfile the job scans, or the
    // sentence of the header that says what the job leaves out names it.
    const sentence = notScannedSentence(read('tools/osv-scanner.toml'));
    expect(sentence).toBeDefined();
    const manifests = adapterManifestsWithDependencies();
    // Control: the walk finds the Python adapter, so an empty list cannot pass.
    expect(manifests).toContain(ADAPTER_PYPROJECT);
    const unnamed = unnamedPaths(manifests, scannedLockfilePaths(), sentence as string);
    expect(unnamed).toEqual([]);
  });

  /**
   * The version ranges that a pyproject.toml declares, each list beside the place that holds it:
   * the dependencies of its [project] table that carry a range, then the list of every key of its
   * [project.optional-dependencies] table, in the order of the file. A line of that table that is
   * neither blank nor `key = value` at its first column is refused, so that no extra goes unread.
   */
  function declaredRanges(text: string): [string, string[]][] {
    const table = 'project.optional-dependencies';
    const runtime = projectDependencies(text)
      .filter((need) => need.specifiers.length > 0)
      .map((need) => need.text);
    const extras = pyprojectTable(text, table)
      .split('\n')
      .filter((line) => line !== '')
      .map((line): [string, string[]] => {
        const key = /^([A-Za-z0-9_-]+) = /.exec(line)?.[1];
        if (key === undefined) {
          throw new Error(
            `the [${table}] table holds a line that is no key = value: ${JSON.stringify(line)}`,
          );
        }
        const value = pyprojectValue(text, table, key);
        return [`${table}.${key}`, [...value.matchAll(/"([^"]+)"/g)].map((m) => m[1])];
      });
    return [['project.dependencies', runtime], ...extras];
  }

  /** The ranges of a pyproject.toml that the sentence does not quote, as the file spells them. */
  function unquotedRanges(text: string, sentence: string): string[] {
    return declaredRanges(text)
      .flatMap(([, ranges]) => ranges)
      .filter((range) => !sentence.includes(range));
  }

  test('osv-scanner.toml quotes the ranges that the adapter pyproject.toml declares', () => {
    // Control: the reading takes every key of the extras table, not named keys, so the range of
    // an extra that a sentence leaves out is reported while the ranges it quotes pass. The
    // planted docs extra is a key the adapter does not have, between two that the sentence quotes.
    const planted = [
      '[project]',
      'dependencies = ["a>=1"]',
      '',
      '[project.optional-dependencies]',
      'sqlmodel = ["s>=2"]',
      'docs = ["d>=3"]',
      'test = ["t>=4"]',
      '',
    ].join('\n');
    expect(unquotedRanges(planted, 'a>=1, s>=2 and t>=4 are not scanned')).toEqual(['d>=3']);
    const text = read(ADAPTER_PYPROJECT);
    const places = declaredRanges(text);
    // Each place holds a range, so that reading none of them is no pass. The runtime list is the
    // first place, so a second one means that an extra was read.
    expect(places.length).toBeGreaterThan(1);
    for (const [place, ranges] of places) {
      expect([place, ranges.length > 0]).toEqual([place, true]);
    }
    const sentence = notScannedSentence(read('tools/osv-scanner.toml'));
    expect(sentence).toBeDefined();
    expect(unquotedRanges(text, sentence as string)).toEqual([]);
  });

  test('tools/osv-scanner.toml is well formed and every override expires or names a license', () => {
    const text = read('tools/osv-scanner.toml');
    expect(tomlProblems(text)).toEqual([]);
    const blocks = text.split(/^\[\[PackageOverrides\]\]$/m).slice(1);
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) {
      expect(b).toMatch(/^reason = ".+"$/m);
      expect(b).toMatch(/^ecosystem = "(npm|PyPI)"$/m);
      const ignoresVulns = /^\[PackageOverrides\.vulnerability\]$/m.test(b);
      if (ignoresVulns) expect(b).toMatch(/^effectiveUntil = 20\d\d-\d\d-\d\d$/m);
      else expect(b).toMatch(/^override = \[".+"\]$/m);
    }
  });

  /** A small TOML check: every non-blank, non-comment line is a table header or a key = value pair, and tables close. */
  function tomlProblems(text: string): string[] {
    const problems: string[] = [];
    text.split('\n').forEach((raw, i) => {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) return;
      if (/^\[\[?[A-Za-z][A-Za-z0-9_.-]*\]?\]$/.test(line)) return;
      if (/^[A-Za-z][A-Za-z0-9_-]* = \S/.test(line)) return;
      if (/^'''.*'''(,)?$/.test(line) || line === ']' || line === '[') return;
      problems.push(`${i + 1}: ${line}`);
    });
    const literal = text.match(/'''/g)?.length ?? 0;
    if (literal % 2 !== 0) problems.push('unbalanced triple quotes');
    return problems;
  }

  test('tools/gitleaks.toml extends the default rules and carries the account-id rule with its allowed ids', () => {
    expect(existsSync(join(root, 'tools/gitleaks.toml'))).toBe(true);
    const text = read('tools/gitleaks.toml');
    expect(tomlProblems(text)).toEqual([]);
    expect(text).toMatch(/^useDefault = true$/m);
    expect(text).toMatch(/^\[\[rules\]\]$/m);
    for (const id of [
      '000000000000',
      '111111111111',
      '111122223333',
      '123456789012',
      '444455556666',
      '777788889999',
    ]) {
      expect(text).toContain(id);
    }
  });

  test('one placeholder account-id list: tools/gitleaks.toml and scripts/scrub-check.sh carry the same set', () => {
    const canonical = [
      '000000000000',
      '111111111111',
      '111122223333',
      '123456789012',
      '444455556666',
      '777788889999',
    ];
    for (const path of ['scripts/scrub-check.sh', 'scripts/release-check.sh']) {
      const list = /^PLACEHOLDERS='([^']+)'$/m.exec(read(path))?.[1];
      expect([path, list !== undefined]).toEqual([path, true]);
      expect([path, (list as string).split('|').sort()]).toEqual([path, canonical]);
    }
    const gitleaks = [...read('tools/gitleaks.toml').matchAll(/'''\^(\d{12})\$'''/g)].map(
      (m) => m[1],
    );
    expect(gitleaks.sort()).toEqual(canonical);
  });

  test('the TOML check flags a malformed line (planted control)', () => {
    expect(tomlProblems('[a]\nkey = 1\n')).toEqual([]);
    expect(tomlProblems('[a\nkey = 1\n')).toHaveLength(1);
    expect(tomlProblems("x = '''\n")).not.toEqual([]);
  });
});

describe('job names cited by the contributor docs', () => {
  const docs = [
    'CONTRIBUTING.md',
    'docs/architecture.md',
    'packages/schema-gen/README.md',
    'packages/widgets/CONTRIBUTING.md',
    'adapters/README.md',
    'packages/cdk/README.md',
  ];
  const names = (text: string): string[] => {
    const out = new Set<string>();
    for (const m of text.matchAll(/`([a-z][a-z0-9-]*)`(?: CI)? job\b/g)) out.add(m[1]);
    for (const m of text.matchAll(/\bjob `([a-z][a-z0-9-]*)`/g)) out.add(m[1]);
    for (const m of text.matchAll(/\bCI jobs? ([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/g)) out.add(m[1]);
    for (const m of text.matchAll(/\bCI jobs[^.\n]*/g)) {
      for (const n of m[0].matchAll(/`([a-z][a-z0-9-]*)`/g)) out.add(n[1]);
    }
    return [...out];
  };

  test('every job name a doc cites exists in .gitlab-ci.yml', () => {
    const cited = docs.flatMap((d) => names(read(d)).map((n) => `${d}: ${n}`));
    expect(cited.length).toBeGreaterThan(5);
    const missing = cited.filter((c) => pipeline[c.split(': ')[1]] === undefined);
    expect(missing).toEqual([]);
  });

  test('the citation reader finds the planted names and a name absent from the file is reported (control)', () => {
    expect(
      names('The `drift-check` job and the CI job schema-drift and CI jobs `a-b` and `c-d`.'),
    ).toEqual(['drift-check', 'schema-drift', 'a-b', 'c-d']);
    expect(pipeline['no-such-job']).toBeUndefined();
  });
});
