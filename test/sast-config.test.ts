// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const root = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

describe('the static-analysis (sast) configuration', () => {
  /**
   * The problems of a hashed requirements file: a requirement that does not pin `==version`, a requirement with no
   * sha256, a hash that is not 64 hex digits, and any line that is none of requirement, hash, comment or blank.
   */
  function pinProblems(text: string): string[] {
    const problems: string[] = [];
    let current: { name: string; hashes: number } | undefined;
    const close = (): void => {
      if (current !== undefined && current.hashes === 0)
        problems.push(`${current.name} has no hash`);
    };
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) continue;
      const requirement = /^([A-Za-z0-9_.-]+)==[0-9][A-Za-z0-9.!+_-]*(?: ;[^\\]*)?(?: \\)?$/.exec(
        line,
      );
      const hash = /^--hash=sha256:([0-9a-f]*)(?: \\)?$/.exec(line);
      if (requirement !== null) {
        close();
        current = { name: requirement[1], hashes: 0 };
      } else if (hash !== null) {
        if (hash[1].length !== 64) problems.push(`${current?.name ?? '?'} has a malformed hash`);
        if (current !== undefined) current.hashes += 1;
        else problems.push('a hash before any requirement');
      } else {
        problems.push(`unrecognized line: ${line.slice(0, 40)}`);
      }
    }
    close();
    return problems;
  }

  test('the semgrep requirements are version- and hash-pinned', () => {
    const text = read('tools/semgrep-requirements.txt');
    // The tool itself is pinned to one exact version, and every package it pulls in is pinned the same way.
    expect(text).toMatch(/^semgrep==\d+\.\d+\.\d+ \\$/m);
    expect(pinProblems(text)).toEqual([]);
    // Planted controls: an unpinned requirement, a requirement with no hash, a hash of the wrong length and a stray
    // option line are each found.
    const good = '0'.repeat(64);
    expect(pinProblems(`a>=1.0 \\\n    --hash=sha256:${good}\n`)).toEqual([
      expect.stringContaining('unrecognized line: a>=1.0'),
      'a hash before any requirement',
    ]);
    expect(pinProblems(`a==1.0\nb==2.0 \\\n    --hash=sha256:${good}\n`)).toEqual([
      'a has no hash',
    ]);
    expect(pinProblems('a==1.0 \\\n    --hash=sha256:abc\n')).toEqual(['a has a malformed hash']);
    expect(
      pinProblems(`--index-url https://example.invalid\na==1.0 \\\n    --hash=sha256:${good}\n`),
    ).toEqual([expect.stringContaining('unrecognized line: --index-url')]);
    expect(
      pinProblems(`a==1.0 ; python_full_version < '3.12' \\\n    --hash=sha256:${good}\n`),
    ).toEqual([]);
  });

  /** The problems of one parsed rule file: a missing required field, an empty include list, or a missing fixture. */
  function ruleProblems(file: string, text: string, fixtures: (path: string) => string): string[] {
    const problems: string[] = [];
    const doc = parse(text) as { rules?: Array<Record<string, unknown>> } | null;
    const rules = doc?.rules;
    if (!Array.isArray(rules) || rules.length === 0) return [`${file} has no rules`];
    const stem = file.replace(/^.*\//, '').replace(/\.ya?ml$/, '');
    for (const rule of rules) {
      const id = typeof rule.id === 'string' && rule.id !== '' ? rule.id : undefined;
      const name = id ?? '(no id)';
      if (id === undefined) problems.push(`${file}: a rule has no id`);
      if (!['ERROR', 'WARNING', 'INFO'].includes(String(rule.severity)))
        problems.push(`${name} has no valid severity`);
      if (!Array.isArray(rule.languages) || rule.languages.length === 0)
        problems.push(`${name} has no languages`);
      if (typeof rule.message !== 'string' || rule.message.trim() === '')
        problems.push(`${name} has no message`);
      const include = (rule.paths as { include?: unknown } | undefined)?.include;
      if (!Array.isArray(include) || include.length === 0)
        problems.push(`${name} names no include path`);
      if (id === undefined) continue;
      // Each rule has a positive and a negative fixture named after the rule file, and each fixture carries the
      // semgrep test annotation for the rule: `ruleid:` over what must be flagged, `ok:` over what must not.
      for (const [kind, marker] of [
        ['positive', 'ruleid'],
        ['negative', 'ok'],
      ] as const) {
        const path = `test/fixtures/sast/${stem}.${kind}.ts`;
        let body: string;
        try {
          body = fixtures(path);
        } catch {
          problems.push(`${name} has no ${kind} fixture at ${path}`);
          continue;
        }
        if (!new RegExp(`//\\s*${marker}:\\s*${id}\\s*$`, 'm').test(body))
          problems.push(`${path} has no ${marker} annotation for ${id}`);
      }
    }
    return problems;
  }

  test('every rule has id, severity, languages, message, paths and a fixture pair', () => {
    const files = readdirSync(join(root, 'tools/semgrep')).filter((f) => /\.ya?ml$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    // The committed rule set names each risk it covers; a rule file that goes missing is a failure, not a pass.
    expect(files).toEqual(
      expect.arrayContaining([
        'child-process.yml',
        'eval-function.yml',
        'fs-nonliteral-path.yml',
        'http-env-url.yml',
      ]),
    );
    for (const f of files) {
      expect(ruleProblems(`tools/semgrep/${f}`, read(`tools/semgrep/${f}`), read)).toEqual([]);
    }
    // Planted controls: each defect is named, and a complete rule with its fixtures reads clean.
    const complete = [
      'rules:',
      '  - id: demo-rule',
      '    severity: ERROR',
      '    languages: [typescript]',
      '    message: demo',
      '    pattern: demo()',
      '    paths:',
      '      include: ["src/**"]',
      '',
    ].join('\n');
    const fixtureSet = (path: string): string => {
      if (path.endsWith('demo.positive.ts')) return '// ruleid: demo-rule\ndemo();\n';
      if (path.endsWith('demo.negative.ts')) return '// ok: demo-rule\nother();\n';
      throw new Error('missing');
    };
    expect(ruleProblems('tools/semgrep/demo.yml', complete, fixtureSet)).toEqual([]);
    expect(ruleProblems('tools/semgrep/demo.yml', complete, () => '')).toEqual([
      'test/fixtures/sast/demo.positive.ts has no ruleid annotation for demo-rule',
      'test/fixtures/sast/demo.negative.ts has no ok annotation for demo-rule',
    ]);
    expect(
      ruleProblems('tools/semgrep/demo.yml', complete, () => {
        throw new Error('missing');
      }),
    ).toEqual([
      'demo-rule has no positive fixture at test/fixtures/sast/demo.positive.ts',
      'demo-rule has no negative fixture at test/fixtures/sast/demo.negative.ts',
    ]);
    const bare = 'rules:\n  - id: bare\n    pattern: x()\n';
    expect(ruleProblems('tools/semgrep/bare.yml', bare, fixtureSet)).toEqual(
      expect.arrayContaining([
        'bare has no valid severity',
        'bare has no languages',
        'bare has no message',
        'bare names no include path',
      ]),
    );
    expect(ruleProblems('tools/semgrep/none.yml', 'rules: []\n', fixtureSet)).toEqual([
      'tools/semgrep/none.yml has no rules',
    ]);
    expect(
      ruleProblems('tools/semgrep/noid.yml', 'rules:\n  - severity: ERROR\n', fixtureSet),
    ).toEqual(expect.arrayContaining(['tools/semgrep/noid.yml: a rule has no id']));
  });

  /**
   * The problems of the pipeline file around the `sast` job: the job is missing or in the wrong stage, the uv installer is
   * not downloaded, checked and run in that order through the top-level variables, a literal uv version is spelled, the
   * semgrep install does not require hashes from the committed requirements file, the scan is not run offline from the
   * committed rules with a failing exit, or the header does not list the job in the test stage and state its egress.
   */
  function sastJobProblems(ci: string): string[] {
    const problems: string[] = [];
    const lines = ci.split('\n');
    const headerLines: string[] = [];
    for (const line of lines) {
      if (!line.startsWith('#')) break;
      headerLines.push(line.replace(/^# ?/, ''));
    }
    const header = headerLines.join('\n');
    const inventory = /(?:^|[\s,])test \(([^)]*)\)/.exec(header.replace(/\n/g, ' '))?.[1] ?? '';
    if (!inventory.split(/,\s*/).includes('sast'))
      problems.push('the stages comment does not list sast under test');
    const paragraph = header.split(/\n\n/).find((p) => p.includes('`sast`')) ?? '';
    if (!/egress/.test(paragraph) || !/astral\.sh/.test(paragraph) || !/PyPI/.test(paragraph))
      problems.push('the header does not state the egress of the sast job (astral.sh and PyPI)');

    const doc = parse(ci, { merge: true }) as Record<string, unknown>;
    const job = doc.sast as
      { stage?: string; needs?: unknown; script?: unknown; before_script?: unknown } | undefined;
    if (job === undefined) return [...problems, 'there is no sast job'];
    if (job.stage !== 'test') problems.push('the sast job is not in the test stage');
    if (!Array.isArray(job.needs) || job.needs.length !== 0)
      problems.push('the sast job does not write needs: []');
    const script = [
      ...(Array.isArray(job.before_script) ? (job.before_script as string[]) : []),
      ...(Array.isArray(job.script) ? (job.script as string[]) : []),
    ];
    const index = (test: (line: string) => boolean): number => script.findIndex(test);
    const download = index(
      (l) =>
        l.includes('curl ') &&
        l.includes('-o "$HOME/uv-install.sh"') &&
        l.includes('https://astral.sh/uv/${UV_VERSION}/install.sh'),
    );
    const check = index(
      (l) =>
        l.includes('${UV_INSTALLER_SHA256}  $HOME/uv-install.sh') && l.includes('sha256sum -c'),
    );
    const run = index((l) => l === 'sh "$HOME/uv-install.sh"');
    if (download < 0) problems.push('the uv installer is not downloaded through ${UV_VERSION}');
    if (check <= download)
      problems.push('the installer is not checked against the sha256 variable');
    if (run <= check) problems.push('the installer is not run after its check');
    const text = script.join('\n');
    if (/astral\.sh\/uv\/\d|\buv==\d|\buv\/\d+\.\d+/.test(text))
      problems.push('a literal uv version is spelled in the job');
    if (/curl[^\n|]*\|\s*(?:ba)?sh\b/.test(text)) problems.push('curl is piped into a shell');
    if (
      !script.some(
        (l) =>
          l.includes('uv pip install') &&
          l.includes('--require-hashes') &&
          l.includes('-r tools/semgrep-requirements.txt'),
      )
    )
      problems.push('semgrep is not installed with --require-hashes from the requirements file');
    const scan = script.find((l) => /(^|\s)semgrep\s/.test(l) && l.includes('--config'));
    if (scan === undefined) problems.push('no semgrep scan line');
    else {
      if (!/--config tools\/semgrep(\s|$)/.test(scan))
        problems.push('the scan does not read the committed rules');
      if (!scan.includes('--metrics=off')) problems.push('the scan does not turn metrics off');
      if (!/(^|\s)--error(\s|$)/.test(scan)) problems.push('the scan does not fail on a finding');
    }
    // The fixtures are excluded from the scan, so a separate step runs the rules over them and compares the findings with
    // the annotations; without it a rule that matches nothing keeps the job green.
    const scanAt = script.findIndex((l) => /(^|\s)semgrep\s/.test(l) && l.includes('--config'));
    const checkAt = script.findIndex((l) => l === 'python3 tools/check-sast-fixtures.py');
    if (checkAt < 0 || checkAt < scanAt)
      problems.push('the fixtures are not checked against the rules after the scan');
    if (!script.includes('python3 tools/check-sast-fixtures.py --self-test'))
      problems.push('the fixture check is not self-tested');
    return problems;
  }

  test('the sast job reads the uv variables and is named in the stages comment', () => {
    const real = read('.gitlab-ci.yml');
    expect(sastJobProblems(real)).toEqual([]);
    // Planted controls: a complete miniature file reads clean, and each defect is named when it is introduced.
    const good = [
      '# Stages and their jobs: build (build), test (lint, sast)',
      '#',
      '# The `sast` job installs uv from astral.sh and semgrep from PyPI; those two are its egress.',
      '',
      'stages: [test]',
      'sast:',
      '  stage: test',
      '  needs: []',
      '  script:',
      '    - curl -LsSf -o "$HOME/uv-install.sh" "https://astral.sh/uv/${UV_VERSION}/install.sh"',
      '    - echo "${UV_INSTALLER_SHA256}  $HOME/uv-install.sh" | sha256sum -c -',
      '    - sh "$HOME/uv-install.sh"',
      '    - uv pip install --python venv --require-hashes -r tools/semgrep-requirements.txt',
      '    - semgrep --config tools/semgrep --metrics=off --error packages',
      '    - python3 tools/check-sast-fixtures.py --self-test',
      '    - python3 tools/check-sast-fixtures.py',
      '',
    ].join('\n');
    expect(sastJobProblems(good)).toEqual([]);
    const without = (from: string, to: string): string[] => sastJobProblems(good.replace(from, to));
    expect(without('(lint, sast)', '(lint)')).toEqual([
      'the stages comment does not list sast under test',
    ]);
    expect(without(' those two are its egress', '')).toEqual([
      'the header does not state the egress of the sast job (astral.sh and PyPI)',
    ]);
    expect(without('${UV_VERSION}', '0.13.6')).toEqual([
      'the uv installer is not downloaded through ${UV_VERSION}',
      'a literal uv version is spelled in the job',
    ]);
    expect(without('${UV_INSTALLER_SHA256}', 'abc')).toEqual([
      'the installer is not checked against the sha256 variable',
    ]);
    expect(sastJobProblems(good.replace('    - sh "$HOME/uv-install.sh"\n', ''))).toEqual([
      'the installer is not run after its check',
    ]);
    expect(without('--require-hashes ', '')).toEqual([
      'semgrep is not installed with --require-hashes from the requirements file',
    ]);
    expect(without('--metrics=off ', '')).toEqual(['the scan does not turn metrics off']);
    expect(without(' --error', '')).toEqual(['the scan does not fail on a finding']);
    expect(without('--config tools/semgrep', '--config p/default')).toEqual([
      'the scan does not read the committed rules',
    ]);
    expect(without('  stage: test', '  stage: build')).toEqual([
      'the sast job is not in the test stage',
    ]);
    expect(sastJobProblems(good.replace('sast:', 'other:'))).toEqual(['there is no sast job']);
    expect(
      sastJobProblems(good.replace('    - python3 tools/check-sast-fixtures.py\n', '')),
    ).toEqual(['the fixtures are not checked against the rules after the scan']);
    expect(
      sastJobProblems(good.replace('    - python3 tools/check-sast-fixtures.py --self-test\n', '')),
    ).toEqual(['the fixture check is not self-tested']);
  });

  test('every pinned requirements or constraints file under tools is scanned by dep-audit', () => {
    const ci = parse(read('.gitlab-ci.yml'), { merge: true }) as Record<
      string,
      { variables?: { OSV_LOCKFILES?: string } }
    >;
    const options = ci['dep-audit'].variables?.OSV_LOCKFILES ?? '';
    const scanned = [...options.matchAll(/--lockfile=requirements\.txt:(\S+)/g)].map((m) => m[1]);
    const pinned = readdirSync(join(root, 'tools'))
      .filter((f) => /-(requirements|constraints)\.txt$/.test(f))
      .map((f) => `tools/${f}`);
    expect(pinned).toEqual(
      expect.arrayContaining([
        'tools/semgrep-requirements.txt',
        'tools/adapter-build-constraints.txt',
      ]),
    );
    expect(scanned.sort()).toEqual(pinned.sort());
  });
});
