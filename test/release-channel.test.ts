// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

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

/** What these tests read of a package.json: the Python distribution name, which is the PyPI project name. */
interface PackageManifest {
  readonly jsii: { readonly targets: { readonly python: { readonly distName: string } } };
}

/** What these tests read of release.yml: its jobs, and the environment each one waits on. */
interface ReleaseWorkflow {
  readonly jobs: Readonly<Record<string, { readonly environment?: string }>>;
}

const pythonDistName = (pkg: string): string => {
  const manifest = JSON.parse(read(`packages/${pkg}/package.json`)) as PackageManifest;
  return manifest.jsii.targets.python.distName;
};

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

  test('PyPI is the only registry the release publishes to, and the others sit under the later section', () => {
    expect(distribution).toContain('PyPI is the only registry');
    expect(registries).not.toBe('');
    for (const registry of ['npm publish', 'Maven Central', 'dotnet nuget push', 'Go']) {
      expect(registries).toContain(registry);
      expect(distribution).not.toContain(registry === 'Go' ? 'go proxy' : registry);
    }
    // The Python packages are published by the release workflow, so no manual PyPI step is left.
    expect(registries).not.toContain('uv publish');
    expect(registries).toMatch(/namespace/i);
    expect(registries).toMatch(/owner/i);
  });

  test('the old per-registry heading is gone', () => {
    expect(release).not.toContain('## Publishing steps (owner, per registry; none run by CI)');
  });
});

describe('RELEASE.md describes the release workflow', () => {
  const release = read('RELEASE.md');
  const section = flat(sectionOf(release, 'Release workflow'));
  const workflow = parse(read('.github/workflows/release.yml')) as ReleaseWorkflow;
  const jobIds = Object.keys(workflow.jobs);

  test('the section sits after the distribution and before the build description', () => {
    expect(section).not.toBe('');
    expect(release.indexOf('## Distribution: GitHub Releases')).toBeLessThan(
      release.indexOf('## Release workflow'),
    );
    expect(release.indexOf('## Release workflow')).toBeLessThan(
      release.indexOf('## What the build produces'),
    );
  });

  test('it names the workflow file and every job of that file', () => {
    expect(section).toContain('.github/workflows/release.yml');
    expect(jobIds.length).toBeGreaterThan(0);
    for (const id of jobIds) expect(section).toContain(`\`${id}\``);
  });

  test('its PyPI projects are the Python distribution names of the two packages', () => {
    for (const pkg of ['core', 'cdk']) expect(section).toContain(`\`${pythonDistName(pkg)}\``);
  });

  test('the reviewer approves once per job that waits on the pypi environment, and no secret is stored', () => {
    const gated = Object.entries(workflow.jobs)
      .filter(([, job]) => job.environment === 'pypi')
      .map(([id]) => id);
    expect(gated).toEqual(['github-release', 'publish-pypi']);
    expect(section).toContain('`pypi` environment');
    expect(section).toContain('approves twice');
    expect(section).toContain('trusted publishing');
    expect(section).toContain('No secret is stored');
  });

  test('it says what a re-run does and records the one-time setup outside the repository', () => {
    expect(section).toContain('Re-run failed jobs');
    expect(section).toContain('never overwrites an asset');
    expect(section).toContain('pending publisher');
    expect(section).toContain('required reviewer');
  });

  test('it says what is checked before a file reaches PyPI: the CI gate of the commit, the digest of SHA256SUMS between the two approvals, and the files PyPI holds already', () => {
    expect(section).toContain('`ci-gate` check run of `ci.yml`');
    expect(section).toContain('sha256 that `github-release` recorded');
    expect(section).toContain('publishes nothing');
    expect(section).toContain('another sha256');
  });

  test('its one-time setup lists the pending publisher, the environment, release immutability and a tag ruleset, and says a pending publisher reserves no name', () => {
    expect(section).toContain('The owner sets up four things outside the repository, once');
    expect(section).toContain('does not reserve the project name');
    expect(section).toContain('"Enable release immutability"');
    expect(section).toContain('tag ruleset for `v*`');
    expect(section).toContain('"Restrict creations"');
  });

  test('its PyPI setup has the owner check that both names are free right before the pending publishers, start the first run at once, and confirm ownership before anything is announced', () => {
    for (const pkg of ['core', 'cdk']) {
      expect(section).toContain(`https://pypi.org/pypi/${pythonDistName(pkg)}/json`);
    }
    expect(section).toContain('confirm that both names are still free');
    expect(section).toContain('answer 404');
    expect(section).toContain('Start the first release run right away');
    expect(section).toContain(
      "confirm on PyPI that both projects exist and that the owner's account owns them",
    );
  });
});

describe('docs/install.md installs from PyPI and from a GitHub Release', () => {
  const install = read('docs/install.md');
  const pypi = flat(sectionOf(install, 'Install from PyPI'));
  const section = flat(sectionOf(install, 'Install from a GitHub Release'));

  test('the PyPI section exists, names both projects with a pinned version, and precedes the Release section', () => {
    expect(pypi).not.toBe('');
    expect(install.indexOf('## Install from PyPI')).toBeLessThan(
      install.indexOf('## Install from a GitHub Release'),
    );
    for (const pkg of ['core', 'cdk']) expect(pypi).toContain(`\`${pythonDistName(pkg)}\``);
    expect(pypi).toContain('uv pip install --python .venv cfq-core==1.0.0');
    expect(pypi).toContain('cfq-cdk==1.0.0');
  });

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

  test('the opening paragraph names PyPI and no longer says nothing is on a registry', () => {
    const opening = flat(install.slice(0, install.indexOf('## Requirements')));
    expect(opening).toContain('GitHub Release');
    expect(opening).toContain('PyPI');
    expect(opening).not.toContain('until publishing is decided');
    expect(opening).not.toContain(
      'Nothing from this repository is published to a package registry',
    );
  });

  test('the packages are said to be on PyPI from the first release run on, and not before it', () => {
    expect(pypi).toContain('from the first release run on');
    const opening = flat(install.slice(0, install.indexOf('## Requirements')));
    expect(opening).toContain('From the first release run on');
  });
});

describe('README points at PyPI and the Release assets', () => {
  test('the README sentences name PyPI and the Release assets', () => {
    const readme = flat(read('README.md'));
    expect(readme).toContain('GitHub Release');
    expect(readme).toContain('PyPI');
    expect(readme).not.toContain('Nothing is published to a package registry');
    expect(readme).not.toContain('Until the packages are published');
  });

  test('the READMEs say the Python packages are on PyPI from the first release run on', () => {
    expect(flat(read('README.md'))).toContain(
      'from the first release run on its Python packages are available on PyPI',
    );
    expect(flat(read('packages/core/README.md'))).toContain('From the first release run on');
  });
});
