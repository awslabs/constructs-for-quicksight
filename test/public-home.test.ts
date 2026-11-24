// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(__dirname, '..');
const HOME_ORG = 'awslabs';
const REPO = 'constructs-for-quicksight';
const HOME_PATH = `github.com/${HOME_ORG}/${REPO}`;

/** Directories an installed and built source tree grows; none of them is repository content. */
const generatedDirs = new Set([
  '.git',
  'node_modules',
  'dist',
  'lib',
  'coverage',
  'test-reports',
  'cdk.out',
  'build',
]);

/** Every file under `dir` outside the generated directories, as paths relative to `base`. */
function walk(base: string, dir = ''): string[] {
  return readdirSync(join(base, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) return generatedDirs.has(entry.name) ? [] : walk(base, rel);
    return entry.isFile() ? [rel] : [];
  });
}

/**
 * Every tracked file, as paths relative to the repository root: `git ls-files` in a checkout, and a
 * walk of the tree (outside the generated directories) in a source archive extract, which has no .git.
 */
function trackedFiles(): string[] {
  const listed = spawnSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (listed.status === 0) return listed.stdout.split('\0').filter((name) => name.length > 0);
  return walk(root);
}

/** The text of a file, or undefined for a binary file or one that is not readable. */
function textOf(path: string): string | undefined {
  try {
    const buffer = readFileSync(path);
    return buffer.includes(0) ? undefined : buffer.toString('utf8');
  } catch {
    return undefined;
  }
}

/** One line per `github.com/<org>/constructs-for-quicksight...` occurrence whose org is not the home. */
function foreignHomes(files: string[], base: string): string[] {
  const found: string[] = [];
  const pattern = /github\.com\/([A-Za-z0-9_.-]+)\/constructs-for-quicksight/g;
  for (const file of files) {
    const text = textOf(join(base, file));
    if (text === undefined) continue;
    for (const match of text.matchAll(pattern)) {
      if (match[1] !== HOME_ORG) found.push(`${file}: github.com/${match[1]}/${REPO}`);
    }
  }
  return found;
}

describe('public home', () => {
  test('the walker reads files: a planted foreign path is found', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfq-public-home-'));
    try {
      writeFileSync(
        join(dir, 'planted.txt'),
        `see github.com/someone-else/${REPO}-go for details\n`,
      );
      writeFileSync(join(dir, 'clean.txt'), `see ${HOME_PATH} for details\n`);
      expect(foreignHomes(['planted.txt', 'clean.txt'], dir)).toEqual([
        `planted.txt: github.com/someone-else/${REPO}`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('every repository path in a tracked text file names the public home org', () => {
    const files = trackedFiles();
    expect(files.length).toBeGreaterThan(100);
    expect(foreignHomes(files, root)).toEqual([]);
  });

  test('the owner URLs in the build config and the dry-run package name the home org', () => {
    const owners: string[] = [];
    for (const file of ['tools/jsii-dry/package.json', '.projenrc.ts']) {
      const text = textOf(join(root, file)) ?? '';
      for (const match of text.matchAll(/https:\/\/github\.com\/([A-Za-z0-9_.-]+)(?=["'/])/g)) {
        if (match[1] !== HOME_ORG) owners.push(`${file}: ${match[0]}`);
      }
    }
    expect(owners).toEqual([]);
  });

  test('every go.mod module line of this repository starts with the public home path', () => {
    // smoke/go is a consumer program with a placeholder module name of its own; the paths it
    // imports and requires are covered by the import test below and by the foreign-home walk.
    const modules = trackedFiles().filter(
      (name) => (name === 'go.mod' || name.endsWith('/go.mod')) && name !== 'smoke/go/go.mod',
    );
    expect(modules.length).toBeGreaterThanOrEqual(3);
    const bad: string[] = [];
    for (const file of modules) {
      const text = textOf(join(root, file)) ?? '';
      const line = text.split('\n').find((l) => l.startsWith('module '));
      if (line === undefined || !line.startsWith(`module ${HOME_PATH}`)) {
        bad.push(`${file}: ${line ?? '(no module line)'}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test('every Go import of this repository starts with the public home path', () => {
    const bad: string[] = [];
    const sources = trackedFiles().filter((name) => name.endsWith('.go'));
    expect(sources.length).toBeGreaterThan(0);
    for (const file of sources) {
      for (const line of (textOf(join(root, file)) ?? '').split('\n')) {
        const match = /"([^"]*constructs-for-quicksight[^"]*)"/.exec(line);
        if (match !== null && !match[1].startsWith(HOME_PATH)) bad.push(`${file}: ${match[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test.each(['packages/core/package.json', 'packages/cdk/package.json'])(
    '%s reads the public home in repository, homepage and the Go module name',
    (file) => {
      const manifest = JSON.parse(readFileSync(join(root, file), 'utf8')) as {
        repository: { url: string };
        homepage?: string;
        bugs?: { url: string };
        jsii: { targets: { go: { moduleName: string } } };
      };
      expect(manifest.repository.url).toBe(`https://${HOME_PATH}.git`);
      if (manifest.homepage !== undefined) {
        expect(manifest.homepage.startsWith(`https://${HOME_PATH}`)).toBe(true);
      }
      if (manifest.bugs !== undefined) {
        expect(manifest.bugs.url.startsWith(`https://${HOME_PATH}`)).toBe(true);
      }
      expect(manifest.jsii.targets.go.moduleName.startsWith(HOME_PATH)).toBe(true);
    },
  );
});
