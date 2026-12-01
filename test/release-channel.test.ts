// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { adapterIdentity } from './support/pyproject';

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

/** The body of every fenced block of a text, whatever language the fence names: a command is as much one in a `sh` block as in a `bash` one. */
const fencesOf = (text: string): string[] =>
  [...text.matchAll(/```[\w-]*\n([\s\S]*?)```/g)].map((match) => match[1]);

/** A pip install command, as `pip install`, `pip3 install`, `python3 -m pip install` or `uv pip install` spell it. */
const PIP_INSTALL = /\bpip3?\s+install\b/;

/** A word that names one of the three Python distributions to an index, with or without extras or a version specifier. */
const DISTRIBUTION_BY_NAME = /^cfq-(?:core|cdk|sqlalchemy)(?:[[<>=!~].*)?$/;

/**
 * True when a text holds a pip install command, in any spelling of PIP_INSTALL and with backslash continuations joined, that names
 * one of the three distributions as a word of its own, so that pip looks the name up in an index. The value of an option (`--python
 * .venv`) is no obstacle: every word after `install` is read. A word followed by `@` is a direct reference to a URL, which no index
 * serves, and a path or URL names a wheel file with underscores, so neither counts.
 */
const installsByName = (text: string): boolean =>
  text
    .replace(/\\\r?\n/g, ' ')
    .split('\n')
    .some((line) => {
      const found = /\bpip3?\s+install\s+(.*)$/.exec(line);
      if (found === null) return false;
      const words = found[1].split(/\s+/).map((word) => word.replace(/^["']|["']$/g, ''));
      return words.some(
        (word, index) => DISTRIBUTION_BY_NAME.test(word) && words[index + 1] !== '@',
      );
    });

/** What these tests read of a package.json: its version, and the Python distribution name. */
interface PackageManifest {
  readonly version: string;
  readonly jsii: { readonly targets: { readonly python: { readonly distName: string } } };
}

/** One job of release.yml as these tests read it: the environment it waits on, as GitHub spells it, and the jobs it needs. */
interface ReleaseJob {
  /** A name, or an object with a `name:` (the form that also takes a `url:`): both make the job wait on that environment. */
  readonly environment?: string | { readonly name: string };
  readonly needs?: string | readonly string[];
}

/** What these tests read of release.yml: its jobs, the environment each one waits on and the jobs it needs. */
interface ReleaseWorkflow {
  readonly jobs: Readonly<Record<string, ReleaseJob>>;
}

/** The name of the environment a job waits on, however it is written, or `undefined` for a job that waits on none. */
const environmentOf = (job: ReleaseJob): string | undefined =>
  typeof job.environment === 'string' ? job.environment : job.environment?.name;

/** Every job that waits on an environment, as [job, environment]: the jobs of a workflow whose approval a person gives. */
const jobsWaitingOnAnEnvironment = (jobs: ReleaseWorkflow['jobs']): [string, string][] =>
  Object.entries(jobs).flatMap(([id, job]): [string, string][] => {
    const name = environmentOf(job);
    return name === undefined ? [] : [[id, name]];
  });

const manifestOf = (pkg: string): PackageManifest =>
  JSON.parse(read(`packages/${pkg}/package.json`)) as PackageManifest;

/** A distribution name in the form a wheel file name carries: lower case, with `_` for each run of `-`, `_` and `.`. */
const wheelName = (distribution: string): string =>
  distribution.toLowerCase().replace(/[-_.]+/g, '_');

/** The labels of a semver pre-release as a PEP 440 version writes them. */
const PRE_RELEASE_LABELS: Readonly<Record<string, string>> = { alpha: 'a', beta: 'b', rc: 'rc' };

/**
 * A version as the names of the Python files carry it. A plain X.Y.Z is written the same in a tag and in a file name. A
 * pre-release is not: 1.1.0-rc.1 is written 1.1.0rc1 (PEP 440), by the build of the jsii packages and by the adapter's build
 * backend alike. The three labels spelled out here are the ones this repository releases under; any other suffix throws, so a
 * spelling this test does not know cannot pass for a file name the release does not make.
 */
const pythonVersion = (version: string): string => {
  const match = /^(\d+\.\d+\.\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(version);
  if (match === null) {
    throw new Error(
      `The version ${version} has a pre-release suffix that these tests cannot spell as a PEP 440 file name; teach pythonVersion the spelling`,
    );
  }
  return match[2] === undefined
    ? match[1]
    : `${match[1]}${PRE_RELEASE_LABELS[match[2]]}${match[3]}`;
};

/** The file name of the wheel of a Python distribution at a version: the distribution in wheel form, the version, and the tag of a pure Python wheel. */
const wheelFile = (distribution: string, version: string): string =>
  `${wheelName(distribution)}-${pythonVersion(version)}-py3-none-any.whl`;

/**
 * The version of the newest release that a changelog records: the first heading `## <version>: <title>` of a plain X.Y.Z, in
 * the order the file is kept in, newest first. `## Unreleased` and `## Versioning` are no release. A pre-release heading is none
 * either: the install page tells a reader to install the newest stable release, and a pre-release has no stand-in on it but the
 * paragraph that says how its files are spelled. Throws when the text has no such heading.
 */
const releasedVersionOf = (changelog: string): string => {
  const found = /^## (\d+\.\d+\.\d+): /m.exec(changelog);
  if (found === null) {
    throw new Error('the changelog has no heading of a released version ("## <version>: <title>")');
  }
  return found[1];
};

/**
 * The version that the install page installs: the newest release that CHANGELOG.md records. It is never the version that the
 * packages declare. The version of the packages is raised before the release exists, and a page that follows it points readers
 * at a Release that is not there yet (or at a pre-release) from the commit that raises it until the owner approves the run. The
 * page and the changelog move together, in the commit that follows a published release (see "After a release is published" in
 * RELEASE.md).
 */
const releasedVersion = (): string => releasedVersionOf(read('CHANGELOG.md'));

/** The URL under which the assets of the newest release are attached: the tag is the version pin. */
const assetBase = (): string =>
  `https://github.com/awslabs/constructs-for-quicksight/releases/download/v${releasedVersion()}`;

/** The URL of the Python wheel of a package under the tag of the newest release, named as the release stages it. */
const wheelUrl = (pkg: string): string => {
  const manifest = manifestOf(pkg);
  return `${assetBase()}/${wheelFile(manifest.jsii.targets.python.distName, releasedVersion())}`;
};

/** The URL of the Python adapter's wheel under the tag of the newest release. */
const adapterWheelUrl = (): string =>
  `${assetBase()}/${wheelFile(adapterIdentity().name, releasedVersion())}`;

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
    // A download of some of the assets is checked beside its SHA256SUMS: the option skips the files that were not downloaded.
    expect(distribution).toContain('sha256sum -c --ignore-missing SHA256SUMS');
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

  test('the distribution section says the tag in an asset URL is the version pin, and that only a Release that GitHub reports as immutable cannot change', () => {
    expect(distribution).toContain('The tag in an asset URL is the version pin');
    expect(distribution).toContain(
      'the assets and the tag of a Release that GitHub reports as immutable cannot change',
    );
    // The page of the install says the same (below). A Release that was published before the setting was on can still be changed,
    // so neither text says it of every published Release, or of a Release for as long as the setting is on.
    expect(distribution).not.toContain('the assets of a published Release cannot change');
    expect(distribution).not.toContain('with release immutability on, the assets');
  });

  test('the distribution section lists the wheel and the sdist of the Python adapter under the names its pyproject.toml sets, at the version of the release', () => {
    const adapter = adapterIdentity();
    expect(adapter.name).toBe('cfq-sqlalchemy');
    const file = wheelName(adapter.name);
    expect(distribution).toContain(
      'the Python adapter `cfq-sqlalchemy`, from `adapters/python/cfq-sqlalchemy`',
    );
    expect(distribution).toContain(`\`${file}-<version>-py3-none-any.whl\``);
    expect(distribution).toContain(`\`${file}-<version>.tar.gz\``);
    expect(distribution).toContain(
      "The version is the release's: the workflow stops unless the `version` in the adapter's `pyproject.toml` is the tag's",
    );
    expect(distribution).toContain('carry the PEP 440 spelling of it');
  });

  test('the three Python packages carry the version of the release, which is the one of the tag', () => {
    // The workflow stops unless each of the three says the tag's version, so a file name is made by one release only.
    const packageVersion = manifestOf('core').version;
    expect(manifestOf('cdk').version).toBe(packageVersion);
    expect(adapterIdentity().version).toBe(packageVersion);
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

  test('the numbered list of jobs follows the needs of the workflow: it names every job once, and each job comes after the jobs it needs', () => {
    // The list says "Its jobs run in this order", so the order is read against the graph of the workflow and not as a sentence.
    const listed = [...sectionOf(release, 'Release workflow').matchAll(/^\d+\. `([a-z-]+)`/gm)].map(
      (match) => match[1],
    );
    expect([...listed].sort()).toEqual([...jobIds].sort());
    const needsOf = (id: string): string[] => {
      const needs = workflow.jobs[id].needs;
      if (needs === undefined) return [];
      return typeof needs === 'string' ? [needs] : [...needs];
    };
    expect(jobIds.flatMap(needsOf).length).toBeGreaterThan(0);
    for (const id of listed) {
      for (const need of needsOf(id)) {
        expect([id, need, listed.indexOf(need) < listed.indexOf(id)]).toEqual([id, need, true]);
      }
    }
  });

  test('no step or setting of a PyPI upload is left in RELEASE.md, and the section names PyPI only for what the workflow does not do and what it fetches', () => {
    // The spellings of an upload are what is banned: the section may still say that the workflow uses no PyPI environment or
    // publisher, and where the hashed build requirements of the adapter come from, which the bare word would have refused. The
    // upload commands, the publish action and the address of the index are banned everywhere in the file. The words of a
    // registration of a publisher are banned outside the section "PyPI names", which says why none is kept.
    const names = sectionOf(release, 'PyPI names');
    expect(names).not.toBe('');
    for (const gone of [
      'publish-pypi',
      'gh-action-pypi-publish',
      'uv publish',
      'twine upload',
      '//pypi.org',
    ]) {
      expect([gone, release.includes(gone)]).toEqual([gone, false]);
    }
    for (const gone of ['pending publisher', 'trusted publishing']) {
      expect([gone, release.replace(names, '').includes(gone)]).toEqual([gone, false]);
    }
    expect(flat(release)).not.toContain('`pypi` environment');
    // What the workflow does not use is said once, with the reason an old tag still matters.
    expect(section).toContain(
      'The workflow does not use an environment named `pypi` or a PyPI publisher, because nothing in it publishes to PyPI.',
    );
    expect(section).toContain(
      'GitHub creates an environment that a job names when none exists, without a reviewer or a deployment policy',
    );
    expect(section).toContain(
      'so the owner tags only a commit that carries the `verify-tag` job of this workflow, and removes any PyPI publisher that was set up for the earlier one',
    );
  });

  test('RELEASE.md says the PyPI names are the owner to claim, that nothing here claims one, why the install page names the core wheel in every command, and why no pending publisher is registered ahead of a claim', () => {
    const names = flat(sectionOf(release, 'PyPI names'));
    expect(names).not.toBe('');
    // It follows the registry steps, which hold no step for PyPI.
    expect(release.indexOf('## Registry releases (later, owner-gated)')).toBeLessThan(
      release.indexOf('## PyPI names'),
    );
    expect(names).toContain(
      'This project publishes nothing to PyPI, and no step in this repository claims a name there.',
    );
    expect(names).toContain(
      'Until the owner claims the names `cfq-core`, `cfq-cdk` and `cfq-sqlalchemy`, anyone can register them, and a lookup of one by name returns whatever its registrant uploaded.',
    );
    // The two dependencies by name are why the install page names the core wheel in every command.
    expect(names).toContain('`cfq-cdk` and `cfq-sqlalchemy` depend on `cfq-core` by name');
    expect(names).toContain(
      '[docs/install.md](docs/install.md) therefore names the core wheel and the digest of each wheel in every command',
    );
    // Claiming is the owner's first upload, and it is no step of the workflow or of this file.
    expect(names).toContain(
      "Claiming a name takes a first upload to PyPI under the owner's account.",
    );
    expect(names).toContain('neither a step of the release workflow nor a step of this file');
    // A pending publisher claims nothing, which is why none is kept: the primary source is cited.
    expect(names).toContain(
      'PyPI creates the project, and holds the name, only when the publisher is first used to upload, and another user who registers the name first invalidates it',
    );
    expect(names).toContain(
      '(https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/)',
    );
    expect(names).toContain('such a registration would hold no name, so none is kept');
    // The changelog says the same in one sentence.
    expect(flat(read('CHANGELOG.md'))).toContain(
      'RELEASE.md also says that the owner has to claim the PyPI names `cfq-core`, `cfq-cdk` and `cfq-sqlalchemy` with a first upload, that anyone can register them until then, and that no pending publisher is registered ahead of the claim, because PyPI creates a project and holds its name only once the publisher is first used to upload.',
    );
    // No page that tells a reader how to install gives one of the three as a name to install. The install page names one only in
    // the sentence of its warning that refuses the command, never in a fenced block, and the other pages hold no such command.
    for (const page of [
      'README.md',
      'packages/core/README.md',
      'adapters/python/cfq-sqlalchemy/README.md',
    ]) {
      expect([page, installsByName(read(page))]).toEqual([page, false]);
    }
    for (const block of fencesOf(read('docs/install.md'))) {
      expect([block, installsByName(block)]).toEqual([block, false]);
    }
    // The reader finds the name wherever it stands in the command (planted control): after the value of an option, with a version
    // or extras, quoted, and on a line that continues another. It passes a wheel path, a direct reference and a path to a project.
    for (const command of [
      'pip install cfq-core',
      'pip3 install cfq-cdk==1.0.0',
      'python3 -m pip install --upgrade "cfq-sqlalchemy"',
      'uv pip install --python .venv cfq-sqlalchemy',
      'uv pip install --python .venv \\\n  ../core.whl \\\n  cfq-cdk[extra]>=1',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, true]);
    }
    for (const command of [
      'uv pip install --python .venv ../../../packages/core/dist/python/cfq_core-*.whl',
      'pip install "cfq-core @ https://example.test/cfq_core-1.0.0-py3-none-any.whl#sha256=ab"',
      "uv pip install --python .venv -e '.[sqlmodel,test]' adapters/python/cfq-sqlalchemy",
      'cfq-core is a name that nobody here has claimed',
    ]) {
      expect([command, installsByName(command)]).toEqual([command, false]);
    }
  });

  test('the reviewer approves once, for the one job that waits on the release environment, no job waits on another environment, and no secret is stored', () => {
    // Every job that names an environment, by either spelling. GitHub creates an environment that a job names when none exists, with
    // no reviewer and no deployment policy, so a second job on an environment (of any name) would be a step that nobody approves.
    expect(jobsWaitingOnAnEnvironment(workflow.jobs)).toEqual([['github-release', 'release']]);
    // The reader sees both spellings, and the list does not stop at the name `release` (planted control): a job on `pypi` written
    // as an object is found, where a filter on the string `release` finds nothing.
    const planted: ReleaseWorkflow['jobs'] = {
      a: { environment: 'release' },
      b: { environment: { name: 'pypi' } },
      c: {},
    };
    expect(jobsWaitingOnAnEnvironment(planted)).toEqual([
      ['a', 'release'],
      ['b', 'pypi'],
    ]);
    expect(
      Object.entries(planted)
        .filter(([, job]) => job.environment === 'release')
        .map(([id]) => id),
    ).toEqual(['a']);
    expect(environmentOf({})).toBeUndefined();
    expect(section).toContain('`release` environment');
    expect(section).toContain('approves once');
    expect(section).toContain('No secret is stored');
  });

  test('it says what a re-run does and records the settings outside the repository', () => {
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

  test('it says a scheduled or dispatched run cannot satisfy the ci-gate check but a failed one still stops the job, and what to tag when no push ended on the commit', () => {
    expect(section).toContain(
      'Such a run cannot satisfy the check, but one that failed, or is still running, on the same commit still stops the job.',
    );
    // The commit is in the history of the default branch already, so it can never be pushed as a head again: the way out is another tag.
    expect(section).toContain('tag a commit that was the head of a push to the default branch');
  });

  test('it says the jsii build and the adapter build run side by side, the adapter on a runner of its own with hashed build requirements of the commit the workflow runs from, at the tag version, that stage-release checks each artifact against the digests of the job that made it, and what the publishing step does with the notes, the tag and the attached names', () => {
    expect(section).toContain(
      '`build-release` runs `yarn release:build` on that commit in the jsii superchain image and stages the assets under the names above',
    );
    expect(section).toContain(
      'It hands the sha256 of each staged file on as the output of the job, and the files as an artifact.',
    );
    expect(section).toContain(
      "`build-adapter` runs beside `build-release`, on a runner of its own, and builds the Python adapter's wheel and sdist with uv",
    );
    // What the adapter build fetches and runs is on another machine than the jsii build and the staging, so the sentence that used to
    // promise that it could change nothing unnoticed is a plain fact now.
    expect(section).toContain(
      'What it fetches and runs shares no machine, no container and no directory with the jsii build or with the staging.',
    );
    expect(section).not.toContain('can change a staged jsii file unnoticed');
    expect(section).toContain(
      'The uv version is pinned in the workflow, and the build backend and every package it pulls in are pinned to a version and to file hashes in `tools/adapter-build-constraints.txt`',
    );
    // The file is the workflow commit's, so the tag that predates it is built too, by a dispatch, with the file of the head.
    expect(section).toContain(
      'That file is the one of the commit the workflow runs from: the commit of the tag for a pushed tag, the head of the default branch for a dispatch.',
    );
    expect(section).toContain(
      'The commit that `v1.0.0` is pinned to predates the file, so `v1.0.0` is released by a dispatch, and it is built with the file of the head all the same.',
    );
    // The same command runs on every change, in both CI files, in a job that waits for nothing. What that promises is scoped to a
    // pushed tag, whose adapter and file are those of one commit, the pair the run of that commit built. A dispatch pairs the
    // adapter of the tag with the file of the head, which no run of CI built, so the promise is not made for it: the one dispatched
    // tag is held to the file by a test, and for another a stale file fails the build-adapter job of the release run.
    expect(section).toContain(
      'Every change runs the same build command in the `adapter-build` job of `ci.yml` and `.gitlab-ci.yml`, a job that waits for nothing, and a release needs a passing `ci-gate` run on the commit of its tag. For a pushed tag the adapter and the file are those of that commit, the pair that run built, so a constraints file that has gone stale fails at the start of the run of the change that made it and not when a release is cut.',
    );
    expect(section).toContain(
      'A dispatch pairs the adapter of the tag with the file of the head, a pair that no run of CI built, and a stale file then fails the `build-adapter` job of the release run itself, before anything is attached or published.',
    );
    expect(section).toContain(
      'For `v1.0.0`, whose adapter asks for `hatchling>=1.25` and is at version `1.0.0`, `test/github-actions.test.ts` holds that adapter to the committed file on every change.',
    );
    expect(section).not.toContain('a job that waits for nothing, so a constraints file');
    expect(flat(read('CHANGELOG.md'))).toContain(
      'for a pushed tag, which is built with the file of its own commit, a constraints file that has gone stale fails at the start of the run of the change that made it',
    );
    expect(section).toContain(
      "The adapter's version must be the tag's, as the versions of the two packages must",
    );
    expect(section).toContain(
      'The job hands the two files on as an artifact, and their sha256 as the output of the job.',
    );
    // The merging job runs nothing of the builds, and every artifact is checked against the output of the job that made it.
    expect(section).toContain(
      '`stage-release` merges the two artifacts and writes `SHA256SUMS` over exactly the files it merged. It runs no code from either build.',
    );
    expect(section).toContain(
      'Every job of a run can reach the artifacts of the run, and no job can change the output of another, so the job checks each artifact against the digests that the job which made it handed on: a file that is not the one its job recorded stops it, whichever job put it there.',
    );
    expect(section).toContain(
      'an adapter artifact that holds anything but its wheel and its sdist, one of each',
    );
    // The staged artifact waits in the store of the run until the owner approves, so the sha256 of its SHA256SUMS is an output of
    // the job, and the first step of the writing job compares the download with it. (github-actions.test.ts pins the structure.)
    expect(section).toContain(
      'It hands the sha256 of the `SHA256SUMS` it wrote on as the output of the job.',
    );
    expect(section).toContain(
      'its first step compares the downloaded `SHA256SUMS` with the sha256 that `stage-release` handed on, and stops the job unless the directory holds exactly the files that `SHA256SUMS` lists, each with its listed sha256',
    );
    expect(section).toContain('in its log and on the summary of the run');
    // The Release is found once among the Releases of the repository and named by its id from then on.
    expect(section).toContain(
      'finds the Release of the tag among the Releases of the repository (it stops when GitHub lists more than one)',
    );
    expect(section).toContain('It names the Release by its id from the first read on.');
    expect(section).toContain('reads the tag and the draft once more and publishes the Release');
    // What is attached is compared with what was staged, by name, size and sha256, just before the publication.
    expect(section).toContain(
      'it compares every attached file with the staged one: the name, the size and the sha256 that GitHub reports for the asset, `SHA256SUMS` included',
    );
    // The edit that publishes has no condition on the files, so the promise ends at the last read: a swap after it is published
    // and locked, and the read after the edit is what fails the job. (github-actions.test.ts plants that swap.)
    expect(section).toContain(
      'so that a file swapped for another of the same name and size is refused. The publishing edit has no condition on the files, so a swap between that last read and the edit is published and locked',
    );
    expect(section).toContain(
      'The read after the edit compares the files again, so the job fails and names the file, and with release immutability on, the repair is a new version.',
    );
    expect(release).not.toContain('never published and locked');
    expect(read('CHANGELOG.md')).not.toContain('not published and locked.');
    // A run that finds the Release published already changes nothing and records both digests.
    expect(section).toContain(
      'A run that finds the Release published already changes nothing, and also records the sha256 of the `SHA256SUMS` attached to the Release, with a note when that differs from the one it staged.',
    );
    // The tag, the title and the notes are set on every publishing edit, the re-run that finds every file attached included.
    expect(section).toContain(
      'Every run that publishes a draft sets the tag, the title and the notes it writes from its own `SHA256SUMS`',
    );
    expect(section).toContain(
      "so this build's files are never published under the notes of an older build",
    );
    expect(section).toContain('reads the tag once more and stops');
    // A file attached to the draft while the job runs, or swapped for another of the same name and size, would be published and
    // locked by immutability. GitHub reports a sha256 for each asset, and the job hashes the asset itself when it reports none.
    expect(section).toContain(
      'reads the draft once more by its id and stops, with the draft left unpublished, unless it holds exactly the staged files, each with the staged size and sha256',
    );
    expect(section).toContain('for an asset with none, the job downloads the asset and hashes it');
    expect(section).toContain(
      'reads the Release back, compares its files again and fails unless GitHub reports it as immutable',
    );
  });

  test('it says a Release that is not immutable fails every re-run, what the owner does then, and the documents that route rests on', () => {
    expect(section).toContain(
      'A Release that GitHub does not report as immutable fails the job, and a re-run does not cure it.',
    );
    // The setting does not reach a Release that was published without it, so switching it on later locks nothing.
    expect(section).toContain(
      'Release immutability applies only to the Releases published after it is switched on, so switching it on afterwards does not lock a Release that was published without it',
    );
    expect(section).toContain('a re-run reads the same Release and fails the same way');
    // The repair of a published Release by hand is a new version only for a Release that GitHub reports as immutable: one that
    // was published without the setting can still be repaired by hand.
    expect(section).toContain(
      'the assets of a Release that GitHub reports as immutable cannot be changed, so the repair of such a Release is a new version',
    );
    expect(section).not.toContain('the assets of a published Release cannot be changed');
    // The failure has two readings, since the job asks for about twenty seconds only: the flag is read again before anything is
    // deleted, the digests are compared with the right reference, and the delete comes last.
    expect(section).toContain(
      'so a failure means either that someone switched it off since, or that GitHub had not yet reported the flag when the job gave up: the job asks up to five times, about twenty seconds in all',
    );
    expect(section).toContain('The owner works through these steps in order and deletes last');
    expect(section).toContain(
      'Read the flag again, with `gh api repos/awslabs/constructs-for-quicksight/releases/tags/<tag> --jq .immutable`',
    );
    expect(section).toContain('`true` means that the Release is locked: nothing is deleted');
    expect(section.indexOf('Read the flag again')).toBeLessThan(
      section.indexOf('Make sure that "Enable release immutability" is on.'),
    );
    expect(section.indexOf('Make sure that "Enable release immutability" is on.')).toBeLessThan(
      section.indexOf('Delete the Release of the tag but not the tag'),
    );
    // The reference for the attached SHA256SUMS is the attempt that published the Release. The digest of the file that a later
    // attempt read back from the Release matches whatever is attached, so it is no reference.
    expect(section).toContain(
      'with the digest that the job wrote to its log and to the summary of the run, before it asked, in the attempt that published the Release',
    );
    expect(section).toContain(
      'the digest of the attached file that a re-run read back from a Release that was published already is no reference, because it matches whatever is attached',
    );
    expect(section).toContain(
      'Delete the Release of the tag but not the tag (`gh release delete <tag>` keeps the tag unless `--cleanup-tag` is given)',
    );
    expect(section).toContain(
      'and re-run the failed jobs of the same workflow run, which reuses its build',
    );
    // A build that is made again need not give the same bytes, so the rebuild can change the digests under one tag.
    expect(section).toContain(
      'A build that is made again need not produce the same bytes, so the new Release can carry other digests under the same tag than the one that was deleted',
    );
    expect(section).toContain(
      'the owner cuts the next patch version instead of rebuilding the tag',
    );
    expect(section).toContain(
      'GitHub allows a re-run up to 30 days after the run; after that the workflow is run again from the default branch',
    );
    expect(section).toContain(
      'The re-run finds no Release, creates a draft, attaches the files and publishes it with the setting on.',
    );
    // The route cites the pages it rests on, each read when the route was written.
    for (const page of [
      'https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes',
      'https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs',
      'https://cli.github.com/manual/gh_release_delete',
    ]) {
      expect([page, release.includes(page)]).toEqual([page, true]);
    }
    // The setting is on for this repository, so the failure is a setting that was turned off or a flag that came late.
    expect(section).toContain('This repository has the setting on, so a failure means either');
    expect(section).not.toContain('so the failure means that someone switched it off since');
  });

  test('it says a failed ci-gate run counts however old it is, that a scheduled green proves only the scheduled jobs, that a commit with no ci-gate run is refused, and that re-running it or tagging a later commit is the way on', () => {
    expect(section).toContain(
      'A failed run counts however old it is, and even when a later run passed on the same commit: a scheduled run that failed in the first week blocks the release beside a scheduled run that passed in the second, because a scheduled run that passed proves only the scheduled jobs, the dependency audit and the secret scan, and not that the commit was built or tested.',
    );
    expect(section).toContain(
      'A commit that has no `ci-gate` check run at all is refused as well.',
    );
    expect(section).toContain(
      'The way on is to re-run the failed run, which GitHub allows up to 30 days after the run, or to tag a later commit, and then to run the release workflow again.',
    );
  });

  test('it lists the release environment, release immutability and a tag ruleset that blocks creating, moving and deleting a tag as settings that are in place, not as steps to perform', () => {
    expect(section).toContain(
      "Three settings outside the repository's files are in place, and the workflow relies on all three",
    );
    expect(section).toContain(
      'The `release` environment exists on GitHub. It has a required reviewer, the repository owner, and deployment policies for the default branch and the tags `v*`.',
    );
    expect(section).toContain('"Enable release immutability"');
    expect(section).toContain('Release immutability is on');
    // Present tense: no instruction to set anything up is left, and the one step of the run that waits for a person is the approval.
    for (const gone of [
      'sets up three things',
      'switched on before the first Release is published',
    ]) {
      expect([gone, section.includes(gone)]).toEqual([gone, false]);
    }
    // The approval is the one step of the workflow run that waits for a person; the checks that CI cannot run and the push of the
    // tag are the owner's before the run, so the sentence no longer says that the approval is the only step a person takes.
    expect(section).toContain(
      "The one step of the workflow run that waits for a person is the owner's approval of the `release` environment, which `github-release` waits for once the builds are done.",
    );
    expect(section).toContain(
      'The checks of "Before any publish" that need the private project-term list, and the push of the `v*` tag, are done by the owner before the run starts.',
    );
    expect(section).not.toContain('the one step that is left to a person');
    expect(section).not.toContain('The one step that is left to a person');
    // Both settings are read back by the workflow, so a repository that has lost one releases nothing or says so.
    expect(section).toContain(
      '`verify-tag` reads the environment and stops the release when it has no required reviewer',
    );
    expect(section).toContain(
      '`github-release` reads the published Release back and fails when GitHub does not report it as immutable',
    );
    expect(section).toContain('The tag ruleset `v-tags-owner-only` covers the tags `v*`');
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

  test('the owner works through the private-term checks before approving each release, not before a first approval', () => {
    // Each release has its own approval, so the checks that CI cannot run are needed before every one of them.
    expect(section).toContain('works through that list before approving each release');
    expect(section).not.toContain('before the first approval');
  });

  test('the version step of "Before any publish" names the adapter pyproject.toml beside .projenrc.ts, and what stops when they differ', () => {
    const checklist = flat(sectionOf(release, 'Before any publish'));
    expect(checklist).toContain('The version is set in `.projenrc.ts`');
    expect(checklist).toContain(
      'and in the `[project]` table of `adapters/python/cfq-sqlalchemy/pyproject.toml`',
    );
    expect(checklist).toContain(
      "The release workflow stops unless that file says the tag's version",
    );
    expect(checklist).toContain(
      'fails on a commit where it is not the version of the two packages',
    );
    // The same step says that the install page and the changelog do not move with the version.
    expect(checklist).toContain(
      'The install page and the changelog stay at the previous release until this one is published (see "After a release is published")',
    );
  });

  test('RELEASE.md says what is done after a release is published: the changelog heading and the install page move together, and a pre-release moves neither', () => {
    const after = flat(sectionOf(release, 'After a release is published'));
    expect(after).not.toBe('');
    expect(release.indexOf('## Before any publish')).toBeLessThan(
      release.indexOf('## After a release is published'),
    );
    expect(after).toContain(
      'The commit that raises the version for the next release leaves both alone',
    );
    expect(after).toContain(
      'When `github-release` has passed for a stable release, which means that GitHub reports the Release as immutable, one commit records it',
    );
    expect(after).toContain('rename `## Unreleased` to `## <version>: <title>`');
    expect(after).toContain(
      'change every version to the new one: the asset URLs, the tarball and wheel names, the Maven and NuGet versions, and the version in the `gh api` line',
    );
    // The test that holds the page to the changelog is named, with what it reads.
    expect(after).toContain(
      'takes the version that the install page must carry from the newest `## <version>: <title>` heading of the changelog',
    );
    expect(after).toContain('A pre-release changes neither file');
  });
});

describe('docs/install.md installs from a GitHub Release', () => {
  const install = read('docs/install.md');
  const section = flat(sectionOf(install, 'Install from a GitHub Release'));
  const python = flat(subsectionOf(sectionOf(install, 'Install from a GitHub Release'), 'Python'));
  const pythonFences = fencesOf(
    subsectionOf(sectionOf(install, 'Install from a GitHub Release'), 'Python'),
  );
  /** The blocks of the Python subsection that run pip, whatever language their fence names: one command each. */
  const pipCommands = pythonFences.filter((fence) => PIP_INSTALL.test(fence));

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

  test('PyPI is named in docs/install.md by the warning of the Python subsection alone, and the spans that ban the word stay clear of it', () => {
    // The warning stands beside the commands it protects. The bans of this file (the opening paragraph of install.md below, the
    // two READMEs and the workflow section of RELEASE.md above) read other spans, so the one place that names PyPI is this one.
    const pythonText = subsectionOf(sectionOf(install, 'Install from a GitHub Release'), 'Python');
    expect(pythonText).toContain('PyPI');
    expect(install.replace(pythonText, '')).not.toContain('PyPI');
  });

  test('the Python install warns that the project publishes nothing to PyPI, so a name looked up there is not the project, and says every command names the core wheel', () => {
    // cfq-cdk and cfq-sqlalchemy depend on cfq-core by name. With no registry release, an install that leaves that name to pip
    // fetches whatever another party registered under it, so the section says why the core wheel is named in every command.
    expect(python).toContain('This project publishes nothing to PyPI');
    expect(python).toContain('the names `cfq-core`, `cfq-cdk` and `cfq-sqlalchemy`');
    expect(python).toContain('fetches whatever another party has registered under that name');
    expect(python).toContain(
      'every command below names the core wheel beside the wheel it installs',
    );
    expect(python).toContain(
      'Never install one of these wheels without the core wheel in the same command.',
    );
  });

  test('the Python install reads the digest of each wheel from SHA256SUMS by its file name, and a wheel with no line there stops the command', () => {
    const adapter = adapterIdentity();
    const released = releasedVersion();
    const fileOf = (pkg: string): string =>
      wheelFile(manifestOf(pkg).jsii.targets.python.distName, released);
    const wheels: [string, string][] = [
      ['core_sha', fileOf('core')],
      ['cdk_sha', fileOf('cdk')],
      ['sqlalchemy_sha', wheelFile(adapter.name, released)],
    ];
    for (const [variable, file] of wheels) {
      expect(python).toContain(`${variable}="$(awk '$2 == "${file}" { print $1 }' SHA256SUMS)"`);
      // The :? form stops the shell when the variable is empty, so a wheel with no digest is never installed unpinned. The URL of
      // the wheel is followed by the variable of its own wheel: a pair, not two presences, so a digest of another file is no pin.
      expect(python).toContain(`${assetBase()}/${file}#sha256=\${${variable}:?}`);
    }
    // Every fragment of every block, in whatever language the fence names, is one of those pairs (or the placeholder of the example
    // of a requirements file, where the reader writes the digest out), and nothing else: no fragment with a digest written in, none
    // with a variable that has no :? stop, none behind the URL of another wheel.
    const variableOf = new Map(
      wheels.map(([variable, file]): [string, string] => [`${assetBase()}/${file}`, variable]),
    );
    const body = pythonFences.join('\n');
    const pairs = [
      ...body.matchAll(/(https:\/\/[^\s"#]+\.whl)#sha256=(?:\$\{(\w+):\?\}|<digest>)/g),
    ];
    expect(pairs.length).toBeGreaterThanOrEqual(4);
    expect(pairs).toHaveLength([...body.matchAll(/#sha256=/g)].length);
    for (const [, url, variable] of pairs) {
      if (variable !== undefined) expect([url, variable]).toEqual([url, variableOf.get(url)]);
    }
  });

  test('every pip command of the Python install names the core wheel, and every wheel URL in a block of it carries a #sha256= fragment', () => {
    // The core wheel alone, the core and cdk wheels together, and the core and adapter wheels together. The blocks are read in
    // any language: a pip command in a `sh` block is as much a command as one in a `bash` block.
    expect(pipCommands).toHaveLength(3);
    for (const command of pipCommands) {
      expect(command).toContain(`${wheelUrl('core')}#sha256=`);
    }
    for (const fence of pythonFences) {
      expect([fence, fence.match(/https:\/\/\S+?\.whl(?!#sha256=)/g)]).toEqual([fence, null]);
    }
  });

  test('the Python install names the wheels by their tag-pinned URL, the core wheel first in every command that installs another, under the file names the packages build', () => {
    expect(python).not.toBe('');
    // The tag is v<version> of the newest release, and the file names carry it.
    for (const pkg of ['core', 'cdk']) {
      expect(python).toContain(`${wheelUrl(pkg)}#sha256=`);
    }
    expect(python).toContain(`pip install "${wheelUrl('core')}#sha256=\${core_sha:?}"`);
    // The CDK wheel is installed in a command that names the core wheel as well, so its dependency is met from the Release. The
    // order is read in each command that holds the wheel, not at the first place that the URL occurs in the section.
    const withCdk = pipCommands.filter((command) => command.includes(wheelUrl('cdk')));
    expect(withCdk).toHaveLength(1);
    for (const command of withCdk) {
      expect(command.indexOf(wheelUrl('core'))).toBeGreaterThanOrEqual(0);
      expect(command.indexOf(wheelUrl('core'))).toBeLessThan(command.indexOf(wheelUrl('cdk')));
    }
  });

  test('the Python section installs the SQLAlchemy adapter wheel by its tag-pinned URL, after the core and cdk wheels, in a command that names the core wheel first', () => {
    const adapter = adapterWheelUrl();
    expect(python).toContain(`${adapter}#sha256=`);
    expect(python.indexOf(adapter)).toBeGreaterThan(python.indexOf(wheelUrl('cdk')));
    const withAdapter = pipCommands.filter((command) => command.includes(adapter));
    expect(withAdapter).toHaveLength(1);
    for (const command of withAdapter) {
      expect(command.indexOf(wheelUrl('core'))).toBeGreaterThanOrEqual(0);
      expect(command.indexOf(wheelUrl('core'))).toBeLessThan(command.indexOf(adapter));
    }
    expect(python).toContain('`cfq-sqlalchemy` is installed after `cfq-core`');
  });

  test('the Python install from a checkout names the local core wheel in the same command as every wheel it installs, and leaves no name to a lookup through find-links', () => {
    const checkout = subsectionOf(sectionOf(install, 'Use the packages from a checkout'), 'Python');
    expect(checkout).not.toBe('');
    // cfq-cdk and cfq-sqlalchemy depend on cfq-core by name: a separate command with --find-links leaves that name to whatever
    // an index answers beside the directory, so the core wheel goes into the command of the wheel that needs it.
    expect(flat(checkout)).toContain(
      'Name the local core wheel in the same command as the wheel you install',
    );
    expect(checkout).not.toContain('--find-links');
    const core = '/path/to/constructs-for-quicksight/packages/core/dist/python/cfq_core-*.whl';
    const cdk = '/path/to/constructs-for-quicksight/packages/cdk/dist/python/cfq_cdk-*.whl';
    const adapter =
      '/path/to/constructs-for-quicksight/adapters/python/cfq-sqlalchemy/dist/cfq_sqlalchemy-*.whl';
    const installs = fencesOf(checkout).filter((fence) => PIP_INSTALL.test(fence));
    // The core wheel alone, the core and cdk wheels together, and the core and adapter wheels together, cfq-core first.
    expect(installs).toHaveLength(3);
    for (const command of installs) expect(command).toContain(core);
    for (const wheel of [cdk, adapter]) {
      const together = installs.find((command) => command.includes(wheel));
      expect(together).toBeDefined();
      expect(together?.indexOf(core)).toBeLessThan(together?.indexOf(wheel) ?? -1);
    }
    // The adapter is no part of the output of yarn pacmak, so the page builds its wheel first. The command of that build is the
    // one of the release workflow (test/github-actions.test.ts holds the two to one text), and the wheel it writes is the one the
    // install names. The editable install of the adapter's own README is named for working on the adapter.
    expect(flat(checkout)).toContain(
      'The ORM adapter `cfq-sqlalchemy` is not part of `yarn pacmak`, so a checkout has no wheel for it until you build one.',
    );
    const adapterCommand = installs.find((command) => command.includes(adapter)) ?? '';
    expect(adapterCommand.indexOf('uv build')).toBeGreaterThanOrEqual(0);
    expect(adapterCommand.indexOf('uv build')).toBeLessThan(adapterCommand.indexOf(adapter));
    expect(adapterCommand).toContain(
      '--out-dir /path/to/constructs-for-quicksight/adapters/python/cfq-sqlalchemy/dist',
    );
    expect(flat(checkout)).toContain(
      'To work on the adapter itself, use the editable install in its README',
    );
    // The warning that explains why is the one of the Release section, which is the one place that names PyPI.
    expect(flat(checkout)).toContain(
      'the warning in the Python section of "Install from a GitHub Release" applies here as well',
    );
    expect(checkout).not.toContain('PyPI');
  });

  test('the section says the tag in the URL is the version pin, only an immutable Release cannot change and how to confirm that, and the files are checked against SHA256SUMS', () => {
    expect(section).toContain(
      'The tag in the URL is the version pin, and the assets and the tag of a Release that GitHub reports as immutable cannot change.',
    );
    // The sentence of the first version said that every published Release is locked, which holds only for the Releases that were
    // published after the setting was on.
    expect(section).not.toContain("a published Release's assets cannot change");
    expect(section).toContain(
      `gh api repos/awslabs/constructs-for-quicksight/releases/tags/v${releasedVersion()} --jq .immutable`,
    );
    expect(section).toContain('prints `true` for a Release that is immutable');
    // GitHub's documentation names the label that the Release page shows for an immutable Release.
    expect(section).toContain('which the Release page shows as an Immutable label below its title');
    expect(section).toContain(
      'Release immutability applies only to the Releases that were published after the setting was switched on',
    );
    expect(section).toContain('do not install from it');
    // The version in the commands is the newest release's, and the page says that it stands for the version the reader downloaded.
    expect(section).toContain(`\`${releasedVersion()}\` stands for the version you downloaded`);
    expect(section).toContain('`SHA256SUMS`');
    expect(section).toContain('sha256sum -c --ignore-missing SHA256SUMS');
    expect(python).toContain('sha256sum -c --ignore-missing SHA256SUMS');
  });

  test('every version in a command of the Release section is the newest release, so an update of the page that stopped half way fails here', () => {
    const released = releasedVersion();
    const fences = fencesOf(sectionOf(install, 'Install from a GitHub Release'));
    // The version check of the immutable flag, the SHA256SUMS download and the Python commands, the TypeScript command, the Maven
    // and NuGet commands, and the Go commands are fenced blocks: none of them may be left out of the read.
    expect(fences.length).toBeGreaterThanOrEqual(10);
    const versions = new Set(fences.flatMap((fence) => fence.match(/\d+\.\d+\.\d+/g) ?? []));
    expect([...versions]).toEqual([released]);
  });

  test('the newest release is the first heading of a plain version in the changelog, and the heading of a pre-release or of the unreleased changes is none (planted control)', () => {
    const changelog = (...headings: string[]): string =>
      `# Changelog\n\n${headings.map((heading) => `## ${heading}\n\ntext\n`).join('\n')}`;
    expect(releasedVersionOf(changelog('Unreleased', '1.1.0: later', '1.0.0: first'))).toBe(
      '1.1.0',
    );
    // A pre-release heading above it, and the other headings of the file, are no release.
    expect(
      releasedVersionOf(
        changelog(
          'Versioning',
          'Unreleased',
          '1.2.0-rc.1: candidate',
          '1.1.0: later',
          '1.0.0: first',
        ),
      ),
    ).toBe('1.1.0');
    expect(releasedVersionOf(read('CHANGELOG.md'))).toBe(releasedVersion());
    // No heading of a release at all is an error, not a guess.
    expect(() => releasedVersionOf(changelog('Unreleased', '1.2.0-rc.1: candidate'))).toThrow(
      'the changelog has no heading of a released version',
    );
  });

  test('the Python install says the digest in a fragment is no pin of its own and has the reader record the lines in a requirements file of their own', () => {
    expect(python).toContain(
      'so the fragment shows that the wheel and the `SHA256SUMS` of the Release agree; it is not a pin to bytes that you checked yourself',
    );
    expect(python).toContain('record the lines in a requirements file of your own');
    expect(python).toContain(`cfq-core @ ${wheelUrl('core')}#sha256=<digest>`);
    // The example is a text block: a bash block with a pip install in it would be one of the install commands that the test above counts.
    expect(python).toContain('```text');
  });

  test('the Python install says that a pre-release tag spells the version of the wheels in PEP 440 and that the adapter wheel carries the version of the Release, not a version of its own', () => {
    // The example of the page is the spelling that the release makes, not one written by hand.
    expect(wheelFile('cfq-core', '1.1.0-rc.1')).toBe('cfq_core-1.1.0rc1-py3-none-any.whl');
    expect(python).toContain(
      'For a pre-release tag such as `v1.1.0-rc.1`, the wheel names carry the PEP 440 spelling of the version (`cfq_core-1.1.0rc1-py3-none-any.whl`), while the other assets carry the spelling of the tag',
    );
    expect(python).toContain(
      'a name spelled as the tag spells it finds no line in `SHA256SUMS`, and the `${...:?}` stops the command',
    );
    // The adapter is released at the version of the tag: the workflow stops unless its pyproject.toml says so.
    expect(python).toContain(
      'Its wheel carries the version of the Release, as the other wheels do: the release workflow stops unless the version of the adapter is the one of the tag.',
    );
    expect(python).not.toContain("adapter's own version");
  });

  test('release asset names carry no "@", which GitHub renames on upload', () => {
    const urls = section.match(/<release>\/\S+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).not.toContain('@');
    expect(section).toContain(`<release>/cfq-core-${releasedVersion()}.tgz`);
    expect(section).toContain(`<release>/cfq-cdk-${releasedVersion()}.tgz`);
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

describe('the Python file names of a release', () => {
  test('a plain version is written the same in a tag and in a file name, and a pre-release in the PEP 440 form', () => {
    expect(pythonVersion('1.0.0')).toBe('1.0.0');
    expect(pythonVersion('10.20.30')).toBe('10.20.30');
    expect(pythonVersion('1.1.0-rc.1')).toBe('1.1.0rc1');
    expect(pythonVersion('1.1.0-beta.12')).toBe('1.1.0b12');
    expect(pythonVersion('2.0.0-alpha.3')).toBe('2.0.0a3');
    expect(wheelFile('cfq-sqlalchemy', '1.1.0-rc.1')).toBe(
      'cfq_sqlalchemy-1.1.0rc1-py3-none-any.whl',
    );
  });

  test('a suffix this test does not know how to spell is refused, not passed through', () => {
    for (const version of [
      '1.1.0-pre.1',
      '1.1.0-rc',
      '1.1.0-rc.1.2',
      '1.1',
      'v1.1.0',
      '1.1.0+build',
    ]) {
      expect(() => pythonVersion(version)).toThrow('cannot spell as a PEP 440 file name');
    }
  });
});
