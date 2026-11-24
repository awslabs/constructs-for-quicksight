// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = join(__dirname, '..');
const read = (name: string): string => readFileSync(join(root, name), 'utf8');

interface JsiiTargets {
  python: { distName: string; module: string };
  java: { package: string; maven: { groupId: string; artifactId: string } };
  dotnet: { namespace: string; packageId: string };
  go: { moduleName: string; packageName: string };
}

/** The identifiers one jsii package declares for the four non-TypeScript languages, spelled as the README spells them. */
function jsiiIdentifiers(packageDir: string): string[] {
  const manifest = JSON.parse(read(join(packageDir, 'package.json'))) as {
    name: string;
    jsii: { targets: JsiiTargets };
  };
  const { python, java, dotnet, go } = manifest.jsii.targets;
  return [
    manifest.name,
    python.distName,
    python.module,
    `${java.maven.groupId}:${java.maven.artifactId}`,
    java.package,
    dotnet.packageId,
    dotnet.namespace,
    `${go.moduleName}/${go.packageName}`,
  ];
}

/** The identifiers that a document does not carry as a whole backticked span. */
function missingFrom(document: string, identifiers: string[]): string[] {
  return identifiers.filter((identifier) => !document.includes(`\`${identifier}\``));
}

describe('repository documents', () => {
  test.each([
    'LICENSE',
    'NOTICE',
    'README.md',
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'CODE_OF_CONDUCT.md',
    'SECURITY.md',
  ])('%s exists', (name) => {
    expect(existsSync(join(root, name))).toBe(true);
  });

  test('LICENSE is the Apache License 2.0 text', () => {
    const license = read('LICENSE');
    expect(license).toMatch(/^\s*Apache License\s*\n\s*Version 2\.0, January 2004/);
    expect(license).toContain('http://www.apache.org/licenses/');
  });

  test('NOTICE carries the copyright line', () => {
    expect(read('NOTICE')).toContain(
      'Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.',
    );
  });

  test('README names the two consumption modes', () => {
    const readme = read('README.md');
    expect(readme).toContain('### As CDK constructs');
    expect(readme).toContain('### As generated configuration for the AWS CLI');
  });

  test('CODE_OF_CONDUCT names the public AWS open-source contact address', () => {
    expect(read('CODE_OF_CONDUCT.md')).toContain('opensource-codeofconduct@amazon.com');
  });

  test('README carries the gitignore block as one fenced block of exactly four lines, as the repository ignores them', () => {
    // The block is a fenced code block of
    // exactly `cfq.out/`, `*.plan.json`, `*.apply.json` and `.cfq-*.tmp`, in that order, and the README holds
    // exactly one fence containing `cfq.out/`; the cli package copies the fence into packages/cli/README.md and
    // its test extracts and diffs the two, pinned on the four-line block. A plan inlines Credentials and the
    // apply result is written beside it (the trailing `.plan.json` replaced); the fourth line covers the cli
    // writer's temporary that a crashed run leaves beside a plan written outside the assembly directory, where
    // the assembly's own `.gitignore` cannot reach; there is no `cfq init` to write the lines, so the
    // quickstart carries them and the repository's own .gitignore has the same four (synth's own `.gitignore`
    // of `*` in the assembly is the first line of defense; these stay as belt and braces).
    const readme = read('README.md');
    const fences = readme.match(/```gitignore\n[\s\S]*?```/g) ?? [];
    expect(fences).toHaveLength(1);
    expect(fences[0]).toBe('```gitignore\ncfq.out/\n*.plan.json\n*.apply.json\n.cfq-*.tmp\n```');
    const fencesWithIgnoreDir = (readme.match(/```[\s\S]*?```/g) ?? []).filter((f) =>
      f.includes('cfq.out/'),
    );
    expect(fencesWithIgnoreDir).toHaveLength(1);
    const gitignore = read('.gitignore').split('\n');
    expect(gitignore).toContain('cfq.out/');
    expect(gitignore).toContain('*.plan.json');
    expect(gitignore).toContain('*.apply.json');
    expect(gitignore).toContain('.cfq-*.tmp');
  });

  test.each(['packages/core', 'packages/cdk'])(
    'README and docs/install.md carry every identifier %s declares for its jsii targets',
    (packageDir) => {
      const identifiers = jsiiIdentifiers(packageDir);
      expect(identifiers).toHaveLength(8);
      expect(missingFrom(read('README.md'), identifiers)).toEqual([]);
      expect(missingFrom(read('docs/install.md'), identifiers)).toEqual([]);
    },
  );

  test('the identifier check reports an identifier a document does not carry', () => {
    // Planted controls: an empty document misses all eight; a document that backticks every
    // identifier misses none; a document that backticks only the first misses the rest, though
    // it spells them all in plain text; and an identifier renamed to a prefix of its old spelling
    // is still reported against a document that carries the old one.
    const identifiers = jsiiIdentifiers('packages/core');
    expect(missingFrom('', identifiers)).toEqual(identifiers);
    expect(missingFrom(identifiers.map((id) => `\`${id}\``).join(' '), identifiers)).toEqual([]);
    expect(missingFrom(`${identifiers.join(' ')} \`${identifiers[0]}\``, identifiers)).toEqual(
      identifiers.slice(1),
    );
    expect(missingFrom('`Cfq.Core` `cfq_core`', ['Cfq', 'cfq'])).toEqual(['Cfq', 'cfq']);
  });

  test('README says the --emit-inputs publish step is a template, as the cli README does', () => {
    const readme = read('README.md').replace(/\s+/g, ' ');
    const publishStep = /--emit-inputs.{0,700}update-dashboard-published-version.{0,300}template/;
    expect(readme).toMatch(publishStep);
    expect(readme).not.toMatch(/steps in order as resolved/);
    expect(read('packages/cli/README.md')).toContain('a publish-step template');
  });

  describe('RELEASE.md step 3', () => {
    // The marker is spelled in two halves so that this file never carries it whole: the check this
    // test pins searches the whole tree for it.
    const marker = `Port ${'from:'}`;
    const argv = ['grep', '-n', '-F', marker, '--', ':(exclude)RELEASE.md'];
    const scratch: string[] = [];
    afterAll(() => {
      for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
    });

    /** A throwaway repository whose tracked files are `files`, with nothing committed. */
    function repoOf(files: Record<string, string>): string {
      const dir = mkdtempSync(join(tmpdir(), 'repo-files-'));
      scratch.push(dir);
      expect(spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir }).status).toBe(0);
      for (const [name, body] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, name)), { recursive: true });
        writeFileSync(join(dir, name), body);
      }
      expect(spawnSync('git', ['add', '-A'], { cwd: dir }).status).toBe(0);
      return dir;
    }

    test('quotes a grep that excludes RELEASE.md and does not match its own sentence', () => {
      const commands = [...read('RELEASE.md').matchAll(/`(git grep [^`]*)`/g)]
        .map((found) => found[1])
        .filter((command) => command.includes(marker));
      expect(commands).toEqual([`git grep -n -F '${marker}' -- ':(exclude)RELEASE.md'`]);
      const run = spawnSync('git', argv, { cwd: root, encoding: 'utf8' });
      const hits = run.stdout.split('\n').filter((line) => line.startsWith('RELEASE.md:'));
      expect(hits).toEqual([]);
    });

    test('finds a planted comment and never the RELEASE.md sentence (planted control)', () => {
      const sentence = `\`git grep -n -F '${marker}' -- ':(exclude)RELEASE.md'\` is empty`;
      const comment = `// ${marker} ../x.ts\n`;
      const planted = repoOf({ 'RELEASE.md': sentence, 'src/planted.ts': comment });
      const found = spawnSync('git', argv, { cwd: planted, encoding: 'utf8' });
      expect(found.status).toBe(0);
      expect(found.stdout.trim().split('\n')).toHaveLength(1);
      expect(found.stdout.startsWith('src/planted.ts:1:')).toBe(true);
      const alone = repoOf({ 'RELEASE.md': sentence });
      const clean = spawnSync('git', argv, { cwd: alone, encoding: 'utf8' });
      expect(clean.status).toBe(1);
      expect(clean.stdout).toBe('');
    });
  });

  describe('the architecture and concepts pages', () => {
    const flat = (name: string): string => read(name).replace(/\s+/g, ' ');

    test('architecture.md names the lineage viewer caps and where they are defined', () => {
      const sentence =
        'The viewer page caps the inflated payload at 256 KiB and the lane, step, dashboard, ' +
        'topic and dataset counts (`LINEAGE_LIMITS` in `@cfq/widgets`); a payload over a cap ' +
        'is shown as not a lineage payload.';
      expect(flat('docs/architecture.md')).toContain(sentence);
    });

    test('both pages say that DataPrep v2 stays supported beside v3', () => {
      const architecture = flat('docs/architecture.md');
      expect(architecture).toContain('`DataPrepV2` stays supported beside `DataPrepV3`');
      expect(flat('docs/concepts.md')).toContain('v2 or v3; both are supported');
    });
  });

  test('the docs index lists the smoke programs and the measurement records, and both pages exist', () => {
    const index = read('docs/README.md');
    expect(existsSync(join(root, 'smoke/README.md'))).toBe(true);
    expect(existsSync(join(root, 'docs/measurements/MEAS-15.md'))).toBe(true);
    expect(index).toContain('(../smoke/README.md)');
    expect(index).toContain('(measurements/README.md)');
  });

  test('CONTRIBUTING says the widgets vendor step runs before the mcp and widgets suites', () => {
    const tests = read('CONTRIBUTING.md').split('## Tests')[1].split('## Documentation')[0];
    expect(tests).toContain('yarn workspace @cfq/widgets vendor');
    expect(tests).toMatch(/mcp/);
    expect(tests).toMatch(/before/);
  });

  test('README states the version and stability of the packages, and the changelog exists', () => {
    const core = JSON.parse(read('packages/core/package.json')) as {
      version: string;
      stability: string;
    };
    expect(read('README.md')).toContain(`version ${core.version}, stability \`${core.stability}\``);
    expect(read('CHANGELOG.md')).toContain(`## ${core.version}: initial public tree`);
  });
});
