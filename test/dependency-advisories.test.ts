// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const root = join(__dirname, '..');
const text = (rel: string): string => readFileSync(join(root, rel), 'utf8');

interface Pin {
  /** The range the root package.json `resolutions` holds. */
  readonly range: string;
  /** The first version that no advisory below covers. */
  readonly floor: readonly [number, number, number];
  /** The advisories each pin answers, as published on the GitHub advisory database. */
  readonly advisories: readonly string[];
  /** The packages that pull the dependency in; yarn.lock shows more than one parent for each, so the pin is root-wide. */
  readonly parents: readonly string[];
}

/**
 * Every root resolution, with the advisories it answers and the packages that depend on the pinned
 * one. `yarn why` lists several parents for each name (jest's reporters, config, runtime and
 * test-exclude for glob; eslint, its config-array, typescript-estree, aws-cdk-lib, glob, nx, its
 * devkit and test-exclude for minimatch), so no pin can be scoped to one parent's path. This table
 * is the record of why the pin exists: drop a pin when every parent resolves above its floor on its
 * own. A parent that bundles its own copy is a parent in yarn.lock only: the resolution does not
 * reach that copy, and the test on the bundled copy below reads it from the installed package.
 */
const PINS: Record<string, Pin> = {
  glob: {
    range: '^14.0.2',
    floor: [14, 0, 2],
    advisories: ['GHSA-3g3m-2fjr-6pw4'],
    parents: ['jest', '@jest/reporters', 'jest-config', 'jest-runtime', 'test-exclude'],
  },
  minimatch: {
    range: '^11.0.8',
    floor: [11, 0, 8],
    advisories: [
      'GHSA-g3hv-75wg-m249', // first clean version 11.0.1
      'GHSA-c859-jr93-m5j4', // first clean version 11.0.8
      'GHSA-cf2h-pxjq-68xw', // first clean version 11.0.7
      'GHSA-hqmv-qgp3-jx75', // first clean version 11.0.8
    ],
    parents: [
      'eslint',
      '@eslint/config-array',
      '@typescript-eslint/typescript-estree',
      'aws-cdk-lib', // bundled copy, 11.0.9 in 2.278.0; the resolution does not reach it
      'glob',
      'nx', // pins 11.0.8 exactly; the resolution overrides it
      '@nx/devkit', // pins 11.0.8 exactly; the resolution overrides it
      'test-exclude',
    ],
  },
};

const atLeast = (version: string, floor: readonly [number, number, number]): boolean => {
  const parts = version.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (parts[i] !== floor[i]) return parts[i] > floor[i];
  }
  return true;
};

/** Every `version` yarn.lock resolves for a package name, over all of its entries. */
function resolvedVersions(name: string): string[] {
  const versions: string[] = [];
  const entry = new RegExp(`^"?${name}@[^\\n]*:\\n  version "([^"]+)"`, 'gm');
  for (const match of text('yarn.lock').matchAll(entry)) versions.push(match[1]);
  return versions;
}

describe('dev-dependency advisories resolved through transitive pins', () => {
  const resolutions = (): Record<string, string> =>
    (JSON.parse(text('package.json')) as { resolutions?: Record<string, string> }).resolutions ??
    {};

  test('every root resolution is recorded here with its advisory ids and its parents', () => {
    expect(Object.keys(resolutions()).sort()).toEqual(Object.keys(PINS).sort());
    for (const pin of Object.values(PINS)) {
      expect(pin.advisories.length).toBeGreaterThan(0);
      for (const advisory of pin.advisories) {
        expect(advisory).toMatch(/^GHSA(-[2-9cfghjmpqrvwx]{4}){3}$/);
      }
      expect(pin.parents.length).toBeGreaterThan(1);
    }
  });

  test('the root package.json pins each name at the recorded range', () => {
    expect(resolutions()).toEqual(
      Object.fromEntries(Object.entries(PINS).map(([name, pin]) => [name, pin.range])),
    );
  });

  test.each(Object.keys(PINS))(
    'yarn.lock resolves every %s entry at or above the floor',
    (name) => {
      const versions = resolvedVersions(name);
      expect(versions.length).toBeGreaterThan(0);
      expect(versions.filter((v) => !atLeast(v, PINS[name].floor))).toEqual([]);
    },
  );
});

/**
 * A package that lists a dependency in `bundleDependencies` ships its own copy inside its tarball.
 * Neither yarn.lock nor the root `resolutions` reach that copy, so PINS cannot answer for it, and
 * the installed copy is read instead. The aws-cdk-lib is the one node finds from the cdk
 * workspace: its own node_modules first, then the root one. If a later aws-cdk-lib stops bundling
 * minimatch, the nested manifest is gone and this test fails on the read; retire it then, because
 * the pin above reaches every minimatch that yarn.lock resolves.
 */
describe('the minimatch that aws-cdk-lib bundles', () => {
  const awsCdkLibDirs = ['packages/cdk/node_modules/aws-cdk-lib', 'node_modules/aws-cdk-lib'];

  test('must reach the minimatch floor of PINS; if it does not, raise the aws-cdk-lib floor in .projenrc.ts to a release that bundles a patched copy', () => {
    const host = awsCdkLibDirs.find((dir) => existsSync(join(root, dir, 'package.json')));
    expect(host).toBeDefined();
    const manifest = `${host}/node_modules/minimatch/package.json`;
    const bundled = (JSON.parse(text(manifest)) as { version: string }).version;
    expect([bundled].filter((v) => !atLeast(v, PINS.minimatch.floor))).toEqual([]);
  });
});

describe('the advisory audit of the production dependencies', () => {
  test('this file reads the lockfile and runs no registry audit (no network in the unit tests)', () => {
    const source = text('test/dependency-advisories.test.ts');
    // Built from pieces so that the patterns do not match this test's own text.
    const spawn = new RegExp(['child', 'process'].join('_'));
    const audit = new RegExp(['yarn', 'audit'].join(' '));
    const spawnCall = new RegExp(['spawn', 'Sync'].join(''));
    expect([spawn.test(source), audit.test(source), spawnCall.test(source)]).toEqual([
      false,
      false,
      false,
    ]);
  });

  test('the dep-audit CI job scans the root yarn.lock for advisories', () => {
    const pipeline = parse(text('.gitlab-ci.yml'), { merge: true }) as Record<
      string,
      { variables?: Record<string, string>; script?: string[] }
    >;
    const job = pipeline['dep-audit'];
    expect(job.variables?.OSV_LOCKFILES).toContain('--lockfile=yarn.lock ');
    expect((job.script ?? []).join('\n')).toContain('${OSV_LOCKFILES}');
  });

  test('the advisory ignores of tools/osv-scanner.toml are the four named packages, each expiring on one date, the PyPI ones at the version that semgrep pins', () => {
    // The job scans every dependency group, but an ignore removes a package's advisories from that scan.
    // Adding a name or moving a date has to change this table. The three PyPI entries, mcp,
    // opentelemetry-api and wcmatch, belong to semgrep's pinned set and are held by its own version pins:
    // each names the version that tools/semgrep-requirements.txt pins, read from there, so a copy of the
    // package at another version in another scanned lockfile is not covered by it.
    const semgrepText = text('tools/semgrep-requirements.txt');
    const pinned = (name: string): string =>
      new RegExp(`^${name}==(\\S+)`, 'm').exec(semgrepText)?.[1] ?? 'not pinned';
    const label = (m: RegExpMatchArray): string =>
      m[2] === undefined ? `${m[1]} until ${m[3]}` : `${m[1]} ${m[2]} until ${m[3]}`;
    const ignored = [
      ...text('tools/osv-scanner.toml').matchAll(
        /\[\[PackageOverrides\]\]\nname = "([^"]+)"\necosystem = "(?:npm|PyPI)"\n(?:version = "([^"]+)"\n)?effectiveUntil = (\S+)\n(?:reason = [^\n]*\n)?\[PackageOverrides\.vulnerability\]\nignore = true/g,
      ),
    ].map(label);
    expect(ignored.sort()).toEqual([
      'deepmerge until 2027-02-01',
      `mcp ${pinned('mcp')} until 2027-02-01`,
      `opentelemetry-api ${pinned('opentelemetry-api')} until 2027-02-01`,
      `wcmatch ${pinned('wcmatch')} until 2027-02-01`,
    ]);
    // Every ignore block is matched: the count of vulnerability-ignore tables equals the count above.
    const tables = text('tools/osv-scanner.toml').split('[PackageOverrides.vulnerability]');
    expect(tables.length - 1).toBe(ignored.length);
  });
});
