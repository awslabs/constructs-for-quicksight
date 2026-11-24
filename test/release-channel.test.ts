// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');

/** The text of the `## ` section that starts with `heading`, up to the next `## ` heading. */
const sectionOf = (doc: string, heading: string): string => {
  const start = doc.indexOf(`\n## ${heading}`);
  if (start === -1) return '';
  const rest = doc.slice(start + 4);
  const next = rest.indexOf('\n## ');
  return next === -1 ? rest : rest.slice(0, next);
};

const flat = (text: string): string => text.replace(/\s+/g, ' ');

describe('GitHub Releases are the distribution channel', () => {
  const release = read('RELEASE.md');
  const distribution = flat(sectionOf(release, 'Distribution: GitHub Releases'));
  const registries = flat(sectionOf(release, 'Registry releases (later, owner-gated)'));

  test('RELEASE.md opens its publishing sections with the GitHub Release channel', () => {
    expect(distribution).not.toBe('');
    expect(release.indexOf('## Distribution: GitHub Releases')).toBeLessThan(
      release.indexOf('## Registry releases (later, owner-gated)'),
    );
    expect(distribution).toContain('GitHub Release');
    expect(distribution).toContain('github.com/awslabs/constructs-for-quicksight');
  });

  test('the distribution section lists every asset kind and the sha256 checksums file', () => {
    for (const asset of [
      'dist/js/*.tgz',
      'dist/python/*.whl',
      'sdist',
      'dist/java/',
      'jar',
      'pom',
      'dist/dotnet/*.nupkg',
      'dist/go/',
    ]) {
      expect(distribution).toContain(asset);
    }
    expect(distribution).toMatch(/SHA256SUMS/);
    expect(distribution).toMatch(/sha256/i);
  });

  test('no registry publish is part of the distribution, and each registry sits under the later section', () => {
    expect(distribution).toMatch(/no registry publish|nothing is published to a registry/i);
    expect(registries).not.toBe('');
    for (const registry of [
      'npm publish',
      'uv publish',
      'Maven Central',
      'dotnet nuget push',
      'Go',
    ]) {
      expect(registries).toContain(registry);
      expect(distribution).not.toContain(registry === 'Go' ? 'go proxy' : registry);
    }
    expect(registries).toMatch(/namespace/i);
    expect(registries).toMatch(/owner/i);
  });

  test('the old per-registry heading is gone', () => {
    expect(release).not.toContain('## Publishing steps (owner, per registry; none run by CI)');
  });
});

describe('docs/install.md installs from a GitHub Release', () => {
  const install = read('docs/install.md');
  const section = flat(sectionOf(install, 'Install from a GitHub Release'));

  test('the section exists, covers each language, and precedes the build-from-checkout route', () => {
    expect(section).not.toBe('');
    expect(install.indexOf('## Install from a GitHub Release')).toBeLessThan(
      install.indexOf('## Build the packages'),
    );
    expect(section).toContain('npm install');
    expect(section).toContain('uv pip install');
    expect(section).toContain('mvn install:install-file');
    expect(section).toContain('software.amazon.constructsforquicksight');
    expect(section).toContain('dotnet nuget add source');
    expect(section).toContain('dotnet add package');
    expect(section).toContain(
      'go mod edit -replace github.com/awslabs/constructs-for-quicksight-go/cfqcore=',
    );
  });

  test('release asset names carry no "@", which GitHub renames on upload', () => {
    const urls = section.match(/<release>\/\S+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).not.toContain('@');
    expect(section).toContain('<release>/cfq-core-1.0.0.tgz');
    expect(section).toContain('<release>/cfq-cdk-1.0.0.tgz');
    const distribution = flat(sectionOf(read('RELEASE.md'), 'Distribution: GitHub Releases'));
    expect(distribution).toContain('cfq-core-<version>.tgz');
    expect(distribution).toContain('cfq-cdk-<version>.tgz');
    expect(distribution).toContain('names they are attached with');
  });

  test('the opening paragraph no longer calls the names placeholders awaiting a publish decision', () => {
    const opening = flat(install.slice(0, install.indexOf('## Requirements')));
    expect(opening).toContain('GitHub Release');
    expect(opening).not.toContain('until publishing is decided');
  });
});

describe('README points at the Release assets', () => {
  test('the README sentences name the Release assets', () => {
    const readme = flat(read('README.md'));
    expect(readme).toContain('GitHub Release');
    expect(readme).not.toContain('Nothing is published to a package registry yet, so build');
    expect(readme).not.toContain('Until the packages are published');
  });
});
