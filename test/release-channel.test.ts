// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  adapterProject,
  buildRequirements,
  pyprojectString,
  pyprojectTable,
  pyprojectValue,
} from './support/pyproject';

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

/** The URL under which the assets of the release of `@cfq/core`'s version are attached: the tag is the version pin. */
const assetBase = (): string =>
  `https://github.com/awslabs/constructs-for-quicksight/releases/download/v${manifestOf('core').version}`;

/** The URL of the Python wheel of a package under the tag of the release, named as the release stages it. */
const wheelUrl = (pkg: string): string => {
  const manifest = manifestOf(pkg);
  return `${assetBase()}/${wheelFile(manifest.jsii.targets.python.distName, manifest.version)}`;
};

/** The URL of the Python adapter's wheel under the tag of the release. */
const adapterWheelUrl = (): string => {
  const adapter = adapterProject();
  return `${assetBase()}/${wheelFile(adapter.name, adapter.version)}`;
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

  test('the distribution section says the tag in an asset URL is the version pin and a published Release cannot change', () => {
    expect(distribution).toContain('The tag in an asset URL is the version pin');
    expect(distribution).toContain('the assets of a published Release cannot change');
  });

  test('the distribution section lists the wheel and the sdist of the Python adapter under the names its pyproject.toml sets, at the version of the release', () => {
    const adapter = adapterProject();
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
    const release = manifestOf('core').version;
    expect(manifestOf('cdk').version).toBe(release);
    expect(adapterProject().version).toBe(release);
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

  test('no step or setting of a PyPI upload is left in RELEASE.md, and the section names PyPI only for what the workflow does not do and what it fetches', () => {
    // The spellings of an upload are what is banned: the section may still say that the workflow uses no PyPI environment or
    // publisher, and where the hashed build requirements of the adapter come from, which the bare word would have refused.
    for (const gone of [
      'publish-pypi',
      'gh-action-pypi-publish',
      'pending publisher',
      'trusted publishing',
      'uv publish',
      'twine upload',
      'pypi.org',
    ]) {
      expect([gone, release.includes(gone)]).toEqual([gone, false]);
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

  test('the reviewer approves once, for the one job that waits on the release environment, and no secret is stored', () => {
    const gated = Object.entries(workflow.jobs)
      .filter(([, job]) => job.environment === 'release')
      .map(([id]) => id);
    expect(gated).toEqual(['github-release']);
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
    // The file is the workflow commit's, so the tag that predates it is built too.
    expect(section).toContain(
      'That file is the one of the commit the workflow runs from: the commit of the tag for a pushed tag, the head of the default branch for a dispatch.',
    );
    expect(section).toContain(
      'The commit that `v1.0.0` is pinned to predates the file, and it is built with it all the same.',
    );
    // The same command runs on every change, in both CI files, so a stale file fails in the change that made it.
    expect(section).toContain(
      'Every change runs the same build command in the `adapter-python` job of `ci.yml` and `.gitlab-ci.yml`, so a constraints file that has gone stale fails in the change that made it and not when a release is cut.',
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
    const adapter = adapterProject();
    const fileOf = (pkg: string): string => {
      const manifest = manifestOf(pkg);
      return wheelFile(manifest.jsii.targets.python.distName, manifest.version);
    };
    const wheels: [string, string][] = [
      ['core_sha', fileOf('core')],
      ['cdk_sha', fileOf('cdk')],
      ['sqlalchemy_sha', wheelFile(adapter.name, adapter.version)],
    ];
    for (const [variable, file] of wheels) {
      expect(python).toContain(`${variable}="$(awk '$2 == "${file}" { print $1 }' SHA256SUMS)"`);
      // The :? form stops the shell when the variable is empty, so a wheel with no digest is never installed unpinned.
      expect(python).toContain('#sha256=${' + variable + ':?}');
    }
  });

  test('every pip command of the Python install names the core wheel, and every wheel URL in it carries a #sha256= fragment', () => {
    const fences = [
      ...subsectionOf(sectionOf(install, 'Install from a GitHub Release'), 'Python').matchAll(
        /```bash\n([\s\S]*?)```/g,
      ),
    ].map((match) => match[1]);
    const installs = fences.filter((fence) => fence.includes('pip install'));
    // The core wheel alone, the core and cdk wheels together, and the core and adapter wheels together.
    expect(installs).toHaveLength(3);
    for (const command of installs) {
      expect(command).toContain(`${wheelUrl('core')}#sha256=`);
      expect(command.match(/\.whl(?!#sha256=)/g)).toBeNull();
    }
  });

  test('the Python install names both wheels by their tag-pinned URL, cfq-core first, under the file names the packages build', () => {
    expect(python).not.toBe('');
    // The tag is v<version> of the release, which the three packages share (asserted above), and the file names carry it.
    for (const pkg of ['core', 'cdk']) {
      expect(python).toContain(`${wheelUrl(pkg)}#sha256=`);
    }
    expect(python).toContain(`pip install "${wheelUrl('core')}#sha256=\${core_sha:?}"`);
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
    expect(python).toContain(`${adapter}#sha256=`);
    expect(python.indexOf(adapter)).toBeGreaterThan(python.indexOf(wheelUrl('cdk')));
    const adapterAt = python.indexOf(adapter);
    expect(python.slice(python.lastIndexOf('pip install', adapterAt), adapterAt)).toContain(
      wheelUrl('core'),
    );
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
    const installs = [...checkout.matchAll(/```bash\n([\s\S]*?)```/g)]
      .map((match) => match[1])
      .filter((fence) => fence.includes('uv pip install'));
    // The core wheel alone, and the core and cdk wheels together, cfq-core first.
    expect(installs).toHaveLength(2);
    for (const command of installs) expect(command).toContain(core);
    const together = installs.find((command) => command.includes(cdk));
    expect(together).toBeDefined();
    expect(together?.indexOf(core)).toBeLessThan(together?.indexOf(cdk) ?? -1);
    // The adapter goes in one command with the core wheel as well.
    expect(flat(checkout)).toContain(
      'The ORM adapter `cfq-sqlalchemy` is installed the same way: its wheel and the core wheel go in one command',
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
      'gh api repos/awslabs/constructs-for-quicksight/releases/tags/v1.0.0 --jq .immutable',
    );
    expect(section).toContain('prints `true` for a Release that is immutable');
    // GitHub's documentation names the label that the Release page shows for an immutable Release.
    expect(section).toContain('which the Release page shows as an Immutable label below its title');
    expect(section).toContain(
      'Release immutability applies only to the Releases that were published after the setting was switched on',
    );
    expect(section).toContain('do not install from it');
    expect(section).toContain('`SHA256SUMS`');
    expect(section).toContain('sha256sum -c --ignore-missing SHA256SUMS');
    expect(python).toContain('sha256sum -c --ignore-missing SHA256SUMS');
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

describe('the pyproject reader the release tests share', () => {
  const doc = [
    '[build-system]',
    'requires = ["hatchling>=1.25"]',
    'build-backend = "hatchling.build"',
    '',
    '[project]',
    'name = "demo"',
    'version = "1.2.3"',
    'dependencies = ["x"]',
    '',
    '[tool.other]',
    'name = "other"',
    'version = "9.9.9"',
    '',
  ].join('\n');

  test('a table is read up to the next header, and only its own keys are read', () => {
    expect(pyprojectString(doc, 'project', 'name')).toBe('demo');
    expect(pyprojectString(doc, 'project', 'version')).toBe('1.2.3');
    expect(pyprojectString(doc, 'tool.other', 'version')).toBe('9.9.9');
    expect(pyprojectValue(doc, 'build-system', 'requires')).toBe('["hatchling>=1.25"]');
    expect(pyprojectTable(doc, 'project')).not.toContain('9.9.9');
    expect(pyprojectTable(doc, 'project')).not.toContain('hatchling');
  });

  test('the last table of a file is read to its end, with or without a final newline', () => {
    for (const text of [
      '[project]\nname = "demo"\nversion = "1.2.3"',
      '[project]\nname = "demo"\nversion = "1.2.3"\n',
    ]) {
      expect(pyprojectString(text, 'project', 'version')).toBe('1.2.3');
    }
  });

  test('a missing table or key throws, and the message names it', () => {
    expect(() => pyprojectString(doc, 'project', 'license')).toThrow(
      'pyproject.toml has no license key in its [project] table',
    );
    expect(() => pyprojectString(doc, 'dependency-groups', 'name')).toThrow(
      'pyproject.toml has no [dependency-groups] table',
    );
    // A key that only another table holds is a missing key of this one.
    expect(() =>
      pyprojectString(
        '[project]\nname = "demo"\n[tool.other]\nversion = "9.9.9"\n',
        'project',
        'version',
      ),
    ).toThrow('no version key in its [project] table');
  });

  test('a value that is no quoted string is refused as a string, and a key that is no plain key is refused', () => {
    expect(() => pyprojectString(doc, 'project', 'dependencies')).toThrow(
      'the dependencies key of the [project] table of pyproject.toml is not a quoted string',
    );
    expect(() => pyprojectValue(doc, 'project', 'na.*')).toThrow('is not a plain TOML key');
  });

  test('a header and a value are read as the release reads them, whole lines with nothing trimmed (planted control)', () => {
    // The awk of release.yml compares the header line as it is and strips a closing quote and nothing else. A space or a carriage
    // return after the header or after the value makes the line another one there, so the reader refuses what the release does
    // not read, and CI cannot pass a commit on which the release stops after its tag is pushed. The workflow's own awk is run on
    // the same kind of file in test/github-actions.test.ts.
    const noTable = 'pyproject.toml has no [project] table';
    const noKey = 'pyproject.toml has no version key in its [project] table';
    const notQuoted =
      'the version key of the [project] table of pyproject.toml is not a quoted string';
    const refused: [string, string, string][] = [
      ['a space after the header', '[project] \nversion = "1.2.3"\n', noTable],
      ['carriage returns throughout', '[project]\r\nversion = "1.2.3"\r\n', noTable],
      ['a space after the value', '[project]\nversion = "1.2.3" \n', notQuoted],
      ['a carriage return after the value', '[project]\nversion = "1.2.3"\r\n', notQuoted],
      ['a comment after the value', '[project]\nversion = "1.2.3" # why\n', notQuoted],
      ['single quotes', "[project]\nversion = '1.2.3'\n", notQuoted],
      ['no spaces around the equals sign', '[project]\nversion="1.2.3"\n', noKey],
      ['an indented key', '[project]\n  version = "1.2.3"\n', noKey],
    ];
    const thrown = (text: string): string => {
      try {
        pyprojectString(text, 'project', 'version');
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };
    for (const [what, text, message] of refused) {
      expect([what, thrown(text)]).toEqual([what, expect.stringContaining(message)]);
    }
    // A value is the rest of its line as the file spells it, and the same file without the extra characters reads as before.
    expect(pyprojectValue('[project]\nversion = "1.2.3" \n', 'project', 'version')).toBe(
      '"1.2.3" ',
    );
    expect(pyprojectString('[project]\nversion = "1.2.3"\n', 'project', 'version')).toBe('1.2.3');
  });

  test('the adapter project reads from the committed file: a name, a version and the requirements of its build system', () => {
    const adapter = adapterProject();
    expect(adapter.name).toBe('cfq-sqlalchemy');
    expect(adapter.version).toMatch(/^\d+\.\d+\.\d+/);
    // The file names hatchling as its build backend, so the backend is among what the build system requires.
    expect(adapter.buildRequires.map((need) => need.name)).toContain('hatchling');
  });

  /** A pyproject.toml of one table, with `requires` as the file spells it. */
  const withRequires = (requires: string): string =>
    `[build-system]\nrequires = ${requires}\nbuild-backend = "x"\n`;

  test('the requires of the build system is read as names and version specifiers', () => {
    expect(buildRequirements(withRequires('["hatchling>=1.25"]'))).toEqual([
      {
        text: 'hatchling>=1.25',
        name: 'hatchling',
        specifiers: [{ operator: '>=', version: '1.25' }],
      },
    ]);
    // Several requirements; two specifiers; spaces around operators; a name alone; a wildcard; compatible release; PEP 503 names.
    expect(
      buildRequirements(withRequires('["a>=1,<2", "B_c ~= 1.4.2", "d", "e==3.*", "f != 4.0"]')),
    ).toEqual([
      {
        text: 'a>=1,<2',
        name: 'a',
        specifiers: [
          { operator: '>=', version: '1' },
          { operator: '<', version: '2' },
        ],
      },
      { text: 'B_c ~= 1.4.2', name: 'B_c', specifiers: [{ operator: '~=', version: '1.4.2' }] },
      { text: 'd', name: 'd', specifiers: [] },
      { text: 'e==3.*', name: 'e', specifiers: [{ operator: '==', version: '3.*' }] },
      { text: 'f != 4.0', name: 'f', specifiers: [{ operator: '!=', version: '4.0' }] },
    ]);
  });

  test('a requires that this reader does not model is refused, naming what it holds: extras, markers, urls, pre-releases, a list over lines, a comment, an empty list and other quotes (planted control)', () => {
    const unmodeled = 'which test/support/pyproject.ts does not read';
    const notStrings = 'holds more than double-quoted strings';
    const refused: [string, string, string][] = [
      ['extras', '["x[y]>=1"]', unmodeled],
      ['a marker', `["x>=1; python_version<'3.11'"]`, unmodeled],
      ['a url', '["x @ https://example.invalid/x.whl"]', unmodeled],
      ['a pre-release', '["x>=1.0rc1"]', unmodeled],
      ['an epoch', '["x>=1!2"]', unmodeled],
      ['a specifier with no version', '["x>="]', unmodeled],
      ['a name that starts with an operator', '[">=1"]', 'cannot read the build requirement'],
      ['~= before one part', '["x~=1"]', 'puts ~= before a version of one part'],
      ['.* after >=', '["x>=1.*"]', 'puts .* after >='],
      ['a list over several lines', '[', 'is not a list on one line'],
      ['a comment after the list', '["x>=1"]  # why', 'is not a list on one line'],
      ['an empty list', '[]', 'is empty'],
      ['an item that is no string', '["x>=1", y]', notStrings],
      ['single quotes', "['x>=1']", notStrings],
    ];
    const thrown = (requires: string): string => {
      try {
        buildRequirements(withRequires(requires));
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };
    for (const [what, requires, message] of refused) {
      expect([what, thrown(requires)]).toEqual([what, expect.stringContaining(message)]);
    }
    expect(() => buildRequirements('[project]\nname = "x"\n')).toThrow(
      'pyproject.toml has no [build-system] table',
    );
    expect(() => buildRequirements('[build-system]\nbuild-backend = "x"\n')).toThrow(
      'pyproject.toml has no requires key in its [build-system] table',
    );
  });
});
