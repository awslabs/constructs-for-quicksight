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

/** The text of the `### ` subsection of `section` that starts with `heading`, up to the next `### ` heading. */
const subsectionOf = (section: string, heading: string): string => {
  const start = section.indexOf(`\n### ${heading}\n`);
  if (start === -1) return '';
  const rest = section.slice(start + 5);
  const next = rest.indexOf('\n### ');
  return next === -1 ? rest : rest.slice(0, next);
};

const flat = (text: string): string => text.replace(/\s+/g, ' ');

/** What these tests read of a package.json: its version, and the Python distribution name. */
interface PackageManifest {
  readonly version: string;
  readonly jsii: { readonly targets: { readonly python: { readonly distName: string } } };
}

/** What these tests read of release.yml: its jobs, and the environment each one waits on. */
interface ReleaseWorkflow {
  readonly jobs: Readonly<Record<string, { readonly environment?: string }>>;
}

const manifestOf = (pkg: string): PackageManifest =>
  JSON.parse(read(`packages/${pkg}/package.json`)) as PackageManifest;

/** A distribution name in the form a wheel file name carries: lower case, with `_` for each run of `-`, `_` and `.`. */
const wheelName = (distribution: string): string =>
  distribution.toLowerCase().replace(/[-_.]+/g, '_');

/** The URL under which the assets of the release of `@cfq/core`'s version are attached: the tag is the version pin. */
const assetBase = (): string =>
  `https://github.com/awslabs/constructs-for-quicksight/releases/download/v${manifestOf('core').version}`;

/**
 * The URL of the Python wheel of a package under the tag of its version. The file name is the one the release stages: the
 * distribution name in the form a wheel carries, the version, and the tag of a pure Python wheel.
 */
const wheelUrl = (pkg: string): string => {
  const manifest = manifestOf(pkg);
  return `${assetBase()}/${wheelName(manifest.jsii.targets.python.distName)}-${manifest.version}-py3-none-any.whl`;
};

/** What these tests read of the Python adapter's pyproject.toml: the project name and version. */
const adapterProject = (): { readonly name: string; readonly version: string } => {
  const project =
    /^\[project\]\n([\s\S]*?)^\[/m.exec(
      read('adapters/python/cfq-sqlalchemy/pyproject.toml'),
    )?.[1] ?? '';
  return {
    name: /^name = "([^"]+)"$/m.exec(project)?.[1] ?? '',
    version: /^version = "([^"]+)"$/m.exec(project)?.[1] ?? '',
  };
};

/** The URL of the adapter's wheel under the tag of the release: its file name carries the adapter's own version. */
const adapterWheelUrl = (): string => {
  const adapter = adapterProject();
  return `${assetBase()}/${wheelName(adapter.name)}-${adapter.version}-py3-none-any.whl`;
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

  test('the release publishes to no registry, and the registry steps sit under the later section', () => {
    expect(distribution).toContain('The release publishes to no registry');
    expect(registries).not.toBe('');
    for (const registry of ['npm publish', 'Maven Central', 'dotnet nuget push', 'Go']) {
      expect(registries).toContain(registry);
      expect(distribution).not.toContain(registry === 'Go' ? 'go proxy' : registry);
    }
    // No step publishes the Python packages, by CI or by hand.
    expect(registries).not.toContain('uv publish');
    expect(registries).toMatch(/namespace/i);
    expect(registries).toMatch(/owner/i);
  });

  test('the distribution section says the tag in an asset URL is the version pin and a published Release cannot change', () => {
    expect(distribution).toContain('The tag in an asset URL is the version pin');
    expect(distribution).toContain('the assets of a published Release cannot change');
  });

  test('the distribution section lists the wheel and the sdist of the Python adapter under the names its pyproject.toml sets', () => {
    const adapter = adapterProject();
    expect(adapter.name).toBe('cfq-sqlalchemy');
    const file = wheelName(adapter.name);
    expect(distribution).toContain(
      'the Python adapter `cfq-sqlalchemy`, from `adapters/python/cfq-sqlalchemy`',
    );
    expect(distribution).toContain(`\`${file}-<adapter version>-py3-none-any.whl\``);
    expect(distribution).toContain(`\`${file}-<adapter version>.tar.gz\``);
    expect(distribution).toContain("the adapter's own and need not be the release's");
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

  test('no step or setting of a PyPI upload is left in RELEASE.md', () => {
    for (const gone of ['publish-pypi', 'pending publisher', 'trusted publishing', 'pypi.org']) {
      expect([gone, release.includes(gone)]).toEqual([gone, false]);
    }
    expect(flat(release)).not.toContain('`pypi` environment');
    expect(section.toLowerCase()).not.toContain('pypi');
  });

  test('the reviewer approves once, for the one job that waits on the release environment, and no secret is stored', () => {
    const gated = Object.entries(workflow.jobs)
      .filter(([, job]) => job.environment === 'release')
      .map(([id]) => id);
    expect(gated).toEqual(['github-release']);
    expect(section).toContain('`release` environment');
    expect(section).toContain('approves once');
    expect(section).toContain('No secret is stored');
  });

  test('it says what a re-run does and records the one-time setup outside the repository', () => {
    expect(section).toContain('Re-run failed jobs');
    expect(section).toContain('never overwrites an asset');
    expect(section).toContain('required reviewer');
  });

  test('it says what is checked before the release is made: a ci-gate run of a push to the default branch, and no file the build did not stage', () => {
    expect(section).toContain('`ci-gate` check run of `ci.yml`');
    expect(section).toContain('a push of `ci.yml` to the default branch');
    expect(section).toContain('count for nothing');
    expect(section).toContain('holds a file this build did not stage');
  });

  test('it says the build makes the adapter files with pinned tools, and what the publishing step does with the notes and the tag', () => {
    expect(section).toContain("builds the Python adapter's wheel and sdist with uv");
    expect(section).toContain(
      'the uv version and the hatchling version that builds the adapter are pinned in the workflow',
    );
    expect(section).toContain('reads the tag again and publishes the Release');
    expect(section).toContain(
      'publishes the Release with the title and the notes it writes from its own `SHA256SUMS`',
    );
    expect(section).toContain('reads the tag once more and stops');
  });

  test('its one-time setup lists the release environment, release immutability and a tag ruleset that blocks creating, moving and deleting a tag', () => {
    expect(section).toContain('The owner sets up three things outside the repository, once');
    expect(section).toContain('an environment named `release` with a required reviewer');
    expect(section).toContain('"Enable release immutability"');
    expect(section).toContain('tag ruleset for `v*`');
    // A tag that can be moved runs the workflow file of the commit it names now, so updating and deleting are blocked as well.
    for (const rule of ['"Restrict creations"', '"Restrict updates"', '"Restrict deletions"']) {
      expect(section).toContain(rule);
    }
    expect(section).toContain('the repository admin role as its only bypass actor');
    expect(section).toContain('no one moves or deletes one');
    expect(section).toContain(
      'A tag that was moved runs the `release.yml` of the commit it names now',
    );
  });
});

describe('docs/install.md installs from a GitHub Release', () => {
  const install = read('docs/install.md');
  const section = flat(sectionOf(install, 'Install from a GitHub Release'));
  const python = flat(subsectionOf(sectionOf(install, 'Install from a GitHub Release'), 'Python'));

  test('there is no registry section: the Release section stands first and precedes the build-from-checkout route', () => {
    expect(install).not.toContain('## Install from PyPI');
    expect(install).not.toContain('cfq-core==');
    expect(section).not.toBe('');
    expect(install.indexOf('## Install from a GitHub Release')).toBeLessThan(
      install.indexOf('## Build the packages'),
    );
  });

  test('the section covers each language', () => {
    expect(section).toContain('npm install');
    expect(section).toContain('pip install');
    expect(section).toContain('mvn install:install-file');
    expect(section).toContain('software.amazon.constructsforquicksight');
    expect(section).toContain('dotnet nuget add source');
    expect(section).toContain('dotnet add package');
    expect(section).toContain(
      'go mod edit -replace github.com/awslabs/constructs-for-quicksight-go/cfqcore=',
    );
  });

  test('the Python install names both wheels by their tag-pinned URL, cfq-core first, under the file names the packages build', () => {
    expect(python).not.toBe('');
    // The tag is v<version> of the package, and the file name carries the same version.
    for (const pkg of ['core', 'cdk']) {
      expect(python).toContain(wheelUrl(pkg));
      expect(wheelUrl(pkg)).toContain(`/v${manifestOf(pkg).version}/`);
    }
    expect(python).toContain(`pip install ${wheelUrl('core')}`);
    expect(python.indexOf(wheelUrl('core'))).toBeLessThan(python.indexOf(wheelUrl('cdk')));
    // The CDK wheel is installed in a command that names the core wheel as well, so its dependency is met from the Release.
    const cdkAt = python.indexOf(wheelUrl('cdk'));
    expect(cdkAt).toBeGreaterThan(0);
    expect(python.slice(python.lastIndexOf('pip install', cdkAt), cdkAt)).toContain(
      wheelUrl('core'),
    );
  });

  test('the Python section installs the SQLAlchemy adapter wheel by its tag-pinned URL, after the core and cdk wheels, in a command that names the core wheel too', () => {
    const adapter = adapterWheelUrl();
    // The tag is the release's; the file name carries the adapter's own version.
    expect(adapter).toContain(
      `/v${manifestOf('core').version}/cfq_sqlalchemy-${adapterProject().version}-`,
    );
    expect(python).toContain(adapter);
    expect(python.indexOf(adapter)).toBeGreaterThan(python.indexOf(wheelUrl('cdk')));
    const adapterAt = python.indexOf(adapter);
    expect(python.slice(python.lastIndexOf('pip install', adapterAt), adapterAt)).toContain(
      wheelUrl('core'),
    );
    expect(python).toContain('`cfq-sqlalchemy` is installed after `cfq-core`');
  });

  test('the section says the tag in the URL is the version pin, a published Release cannot change, and the files are checked against SHA256SUMS', () => {
    expect(section).toContain(
      "The tag in the URL is the version pin, and a published Release's assets cannot change.",
    );
    expect(section).toContain('`SHA256SUMS`');
    expect(section).toContain('sha256sum -c --ignore-missing SHA256SUMS');
    expect(python).toContain('sha256sum -c --ignore-missing SHA256SUMS');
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

  test('the opening paragraph names the GitHub Release and the tag as the pin, and says no registry is published to', () => {
    const opening = flat(install.slice(0, install.indexOf('## Requirements')));
    expect(opening).toContain('GitHub Release');
    expect(opening).toContain('publishes to no package registry');
    expect(opening).toContain('pinned by the release tag');
    expect(opening).not.toContain('PyPI');
    expect(opening).not.toContain('until publishing is decided');
    expect(opening).not.toContain(
      'Nothing from this repository is published to a package registry',
    );
  });
});

describe('the READMEs point at the Release assets and at no registry', () => {
  test('the root README names the GitHub Release and its tag, and no registry upload', () => {
    const readme = flat(read('README.md'));
    expect(readme).toContain('GitHub Release');
    expect(readme).toContain('you pin that tag to install from it');
    expect(readme).not.toContain('PyPI');
    expect(readme).not.toContain('Nothing is published to a package registry');
    expect(readme).not.toContain('Until the packages are published');
  });

  test('the core README says to install from a Release, pinned by its tag', () => {
    const core = flat(read('packages/core/README.md'));
    expect(core).toContain('install from a GitHub Release, pinned by its tag');
    expect(core).not.toContain('PyPI');
  });
});
