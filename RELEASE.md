# Releasing

Releases are a separate, owner-gated action: nothing is published until the owner approves it, and
no agent publishes anything. The distribution channel is a GitHub Release of each tag, made by the
release workflow, and customers pin a release tag to install from it. No package registry is
published to from CI. This file records what the build produces, what the release workflow does
and needs set up once, and the steps the owner runs, or grants per release, for the registries.

## Distribution: GitHub Releases

Each release is a GitHub Release of the tag `v<version>` on github.com/awslabs/constructs-for-quicksight.
Every artifact that "What the build produces" lists is attached to it, for both `packages/core` and
`packages/cdk`, and so are the two files of the Python adapter:

- `dist/js/*.tgz`: the npm tarballs, attached as `cfq-core-<version>.tgz` and `cfq-cdk-<version>.tgz`
  (the build names them `core@<version>.jsii.tgz` and `cdk@<version>.jsii.tgz`; GitHub renames asset
  filenames that contain `@`, so they are renamed before upload)
- `dist/python/*.whl` and the sdist (`.tar.gz`)
- the Java jar and pom from `dist/java/`, with the sources and javadoc jars beside them
- `dist/dotnet/*.nupkg`
- the `dist/go/` module tree, as one archive per module (`cfqcore`, `cfqcdk`)
- the Python adapter `cfq-sqlalchemy`, from `adapters/python/cfq-sqlalchemy`: its wheel
  `cfq_sqlalchemy-<version>-py3-none-any.whl` and its sdist `cfq_sqlalchemy-<version>.tar.gz`,
  built by the workflow with uv. The version is the release's: the workflow stops unless the
  `version` in the adapter's `pyproject.toml` is the tag's, as it does for the two packages, so two
  releases never attach files of one name with different contents. For a pre-release tag the adapter's
  version is spelled as the tag spells it (`1.1.0-rc.1`), and the file names of all three Python
  packages carry the PEP 440 spelling of it (`1.1.0rc1`).
- `SHA256SUMS`: the sha256 of every asset above, as attached, so the files of a download can be
  checked with `sha256sum -c --ignore-missing SHA256SUMS`, run in the directory that holds them (the
  option skips the assets that were not downloaded, which would fail the command otherwise)

The release workflow makes the Release: it runs `yarn release:build` on the commit the tag names,
builds the adapter's wheel and sdist, renames the npm tarballs as above, writes `SHA256SUMS` over
the files under the names they are attached with, creates the Release of the tag and attaches the
files (see "Release workflow"). The
release publishes to no registry: nothing goes to PyPI, npm, a Maven repository, NuGet or a Go
module proxy. The tag in an asset URL is the version pin, and the assets and the tag of a Release
that GitHub reports as immutable cannot change. [docs/install.md](docs/install.md) shows how a
consumer installs each asset from the tag.

## Release workflow

`.github/workflows/release.yml` makes a release. It runs when a tag `v*` is pushed, and by manual
dispatch with the tag as an input; a dispatch is accepted from the default branch only. A tag is
`v<major>.<minor>.<patch>` with an optional `-alpha.<n>`, `-beta.<n>` or `-rc.<n>` suffix, where
`<n>` is a number, and a suffix makes the Release a pre-release. No number has a leading zero:
`v01.2.3` and `v1.0.0-rc.01` are refused, because a semver reader and PEP 440 normalize such a
number in different ways and the run would stop later, on names that do not match the tag.
`verify-tag` refuses any other suffix: the Python build of the jsii packages spells `-pre.<n>` as
`.dev<n>`, a development version that sorts before every pre-release of its version, while the
adapter's build backend spells it `rc<n>`, so the wheels of one Release would not install
together. The jobs run in this order:

1. `verify-tag` resolves the tag to a commit and refuses a commit that is not in the history of the
   default branch. The tag `v1.0.0` must also name the commit the workflow pins; a tag is never
   moved to make that true. The `ci-gate` check run of `ci.yml` on the commit must have succeeded:
   a check that is still running or has failed stops the job, and its state and the link of its
   run are named. A commit that has no `ci-gate` check run at all is refused as well. At least one
   such check run must come from a
   push of `ci.yml` to the default branch: a scheduled run, a run of another event or branch, and a
   job named `ci-gate` in another workflow file count for nothing, and the job names the event and
   the link of each run it found. Such a run cannot satisfy the check, but one that failed, or is
   still running, on the same commit still stops the job. A failed run counts however old it is,
   and even when a later run passed on the same commit: a scheduled run that failed in the first
   week blocks the release beside a scheduled run that passed in the second, because a scheduled
   run that passed proves only the scheduled jobs, the dependency audit and the secret scan, and
   not that the commit was built or tested. The way on is to
   re-run the failed run, which GitHub allows up to 30 days after the run, or to tag a later
   commit, and then to run the release workflow again. A commit that no push of `ci.yml` to the
   default branch ended on, such as one inside a multi-commit push, cannot be released: tag a
   commit that was the head of a push to the default branch. The one commit that predates
   `ci.yml`, the one `v1.0.0` is pinned to, has no such check run and is exempt. The job also
   reads the `release` environment and stops when it has no required reviewer, or when
   administrators can bypass its protection rules.
2. `build-release` runs `yarn release:build` on that commit in the jsii superchain image and stages
   the assets under the names above. The names of the two packages come from each package's
   `package.json`. It hands the sha256 of each staged file on as the output of the job, and the
   files as an artifact.
3. `build-adapter` runs beside `build-release`, on a runner of its own, and builds the Python
   adapter's wheel and sdist with uv. What it fetches and runs shares no machine, no container and
   no directory with the jsii build or with the staging. The uv version is pinned in the workflow,
   and the build backend and every package it pulls in are pinned to a version and to file hashes
   in `tools/adapter-build-constraints.txt`, which uv requires (it refuses a package with no hash
   there), so the same commit gives the same files. That file is the one of the commit of the tag
   when that commit holds one, whether the tag was pushed or the workflow was dispatched. Every
   change runs the same build command in the `adapter-build` job of `ci.yml` and `.gitlab-ci.yml`,
   a job that waits for nothing, and every release but `v1.0.0` needs a passing `ci-gate` run on the
   commit of its tag, so the adapter and the file of such a release are the pair that run built,
   and a constraints file that has gone stale fails at the start of the run of the change that made
   it and not when a release is cut. The `adapter-python` job of the same two files installs the wheel that the
   `adapter-build` job made, not editable and with the core wheel in the same command, into an
   environment of its own, checks that the package is imported from that environment, and runs the
   adapter suite there, so a file that the wheel leaves out fails in the change that dropped it and
   not after the release. The commit that `v1.0.0` is pinned to predates the file, so `v1.0.0` is
   released by a dispatch, and for a tag whose commit holds no such file the job takes the file of
   the commit the workflow runs from, which is the head of the default branch for a dispatch. That one
   pair, the adapter of `v1.0.0` with the file of the head, is built by no run of CI: its adapter
   asks for `hatchling>=1.25` and is at version `1.0.0`, and `test/github-actions.test.ts` holds
   that adapter to the committed file on every change, so a stale file fails there and not in the
   release run. The log of the job says which of the two files the build used, and its sha256. The
   adapter's version must be the tag's, as the versions of the two packages must, written as the
   tag spells it without the `v` (`1.1.0-rc.1` for `v1.1.0-rc.1`): the job compares the two as
   text, so the PEP 440 spelling `1.1.0rc1` stops it, and the wheel and the sdist carry the PEP 440
   spelling of the tag's version. The job hands the two files on as an artifact, and their sha256
   as the output of the job.
4. `stage-release` merges the two artifacts and writes `SHA256SUMS` over exactly the files it
   merged. It runs no code from either build. Every job of a run can reach the artifacts of the
   run, and no job can change the output of another, so the job checks each artifact against the
   digests that the job which made it handed on: a file that is not the one its job recorded stops
   it, whichever job put it there. So do a file that was added or lost, an entry that is no regular
   file, a `SHA256SUMS` that a build made, a name that both artifacts hold, and an adapter artifact
   that holds anything but its wheel and its sdist, one of each. It hands the sha256 of the
   `SHA256SUMS` it wrote on as the output of the job.
5. `github-release` waits for approval in the `release` environment, makes the Release of the tag as
   a draft, attaches the files that the draft lacks and publishes it. The subsection "What
   github-release checks", below the list, says what the job checks, in what order, and what the
   checks leave open. The job writes the Release and starts no workflow: it holds
   `contents: write`, and `actions` at read only.
6. `dispatch-docs` runs once `github-release` has passed, which means that GitHub reports the
   Release as published and immutable, and starts the docs run of the release: it dispatches
   `docs-deploy.yml` on `main` with the tag as the input, for `v<major>.<minor>.<patch>` only, so a
   pre-release starts no docs run. The dispatch needs `actions: write`, and the job holds that
   permission and nothing else: it has no checkout and no action, it runs nothing of the tag, and
   it names no environment, since the owner approved `github-release` in the `release` environment
   already. The job reports only that GitHub accepted the dispatch, not how the docs run ends, and
   a docs run that fails leaves the Release published. A dispatch that GitHub refuses fails
   `dispatch-docs` and no other job: `github-release` stays passed and the Release stays final, and
   the red run is how the owner sees that the docs run is owed. The job puts the command that
   starts the docs run by hand on the summary of the run before it stops.

### What github-release checks

This subsection is the one description of what the job checks, in what order, and of the one window
that the checks leave; the comments in `release.yml` point to this subsection, and the changelog
points to this file. The artifact the job downloads has been in the store of the run since
`stage-release` uploaded it, and a job of the run could replace it there while the job waits, so
the step right after the download compares the downloaded `SHA256SUMS` with the sha256 that
`stage-release` handed on, and stops the job unless the directory holds exactly the files that
`SHA256SUMS` lists, each with its listed sha256. Then it
finds the Release of the tag among the Releases of the repository (it stops when GitHub lists more
than one) or creates it as a draft, attaches the assets that the draft lacks, reads the draft and
the tag once more and publishes the Release, so no one sees a Release without its files. It names
the Release by its id from the first read on. The draft is made with the call that answers with its
id, and every upload names the Release by that id.

The job never overwrites an asset, replaces one or deletes one, and GitHub refuses an upload under
a name that is attached already. A re-run that finds every asset attached uploads nothing: it
compares the attached files with the staged ones and publishes the Release if it is still a draft.
A draft that holds only some of the staged files, because the run before stopped part of the way
through the upload, is completed: the job checks that the files it holds are the staged ones, by
name, size and sha256, and uploads only the files that the draft lacks. A draft whose `SHA256SUMS`
is not the one this run staged is the draft of another build, and stops the job before anything is
uploaded to it, as does a draft with a file that is not uploaded in full (an interrupted upload can
leave one); a Release that is published already is compared with its own attached `SHA256SUMS`
instead. A published Release that carries only some of this build's asset names, or none of them,
also stops the job. A draft that holds a file this build did not stage stops the job too, whether
or not the staged names are attached to it, so a file added by hand is never published with the
Release; so does a draft that gained such a file, or holds a changed one, when it is read for the
last time before the job publishes it. A draft that lost a staged file meanwhile stops the job as
well, and a re-run of the failed jobs uploads that file.

The last read of the draft comes just before the publishing edit. It compares every attached
file with the staged one: the name, the size and the sha256 that GitHub reports for the asset,
`SHA256SUMS` included (for an asset with none, the job downloads the asset and hashes it). The job
stops, with the draft left unpublished, unless exactly the staged files are attached, so a file
that someone attached to the draft, or swapped for another of the same name and size, before that
read does not reach the Release. After that read, and as the last call before the edit, the job
reads the tag once more and stops, with the draft left unpublished, if the tag names another
commit than the one that was built. The edit sets the tag, the title and the notes, which it
writes from the run's own `SHA256SUMS`, on every run that publishes a draft, a re-run that finds
every file attached already included, so notes that an earlier run or a person left on the draft
do not reach the published Release.

The publishing edit has no condition on the files, so a swap between that last read and the edit
is published and locked; the window is a few seconds, and it grows by one download for each asset
that GitHub reports no sha256 for. After the edit the job records the sha256 of the `SHA256SUMS`
file it uploaded or checked, in its log and on the summary of the run, and then reads the Release
back, compares its files again, reads the tag again, and fails unless the files are the staged
ones, the tag still names the commit that was built and GitHub reports the Release as immutable. A
swap in the window shows there, and the job fails and names the file; a tag that moved in the
window shows there too. With release immutability on, the Release is then locked with that file or
that tag, so the repair is a new version. A run that finds the Release published already changes
nothing, and also records the sha256 of the `SHA256SUMS` attached to the Release, with a note when
that differs from the one it staged.

### When github-release stops

The reviewer of the `release` environment approves once, before the Release is created. The checks
of "Before any publish" that need the private project-term list cannot run in CI, so the owner
works through that list before approving each release. A failed `github-release` is re-run with
"Re-run failed jobs", never by re-tagging:

- When a file is in the way, the owner deletes that file from the draft Release of the tag, or
  deletes the whole draft, and re-runs the failed jobs of the same run, which uploads the files
  that the draft lacks (every file, when the whole draft is gone). A new run builds the files again
  and need not produce the same bytes, so it needs the draft Release deleted first. A published
  Release that stops the job is repaired by hand, and the assets of a Release that GitHub reports
  as immutable cannot be changed, so the repair of such a Release is a new version.
- A Release that GitHub does not report as immutable fails the job, and a re-run does not cure
  it. Release immutability applies only to the Releases published after it is switched on, so
  switching it on afterwards does not lock a Release that was published without it: its assets
  and its tag can still be changed, and a re-run reads the same Release and fails the same way.
  This repository has the setting on, so a failure means either that someone switched it off
  since, or that GitHub had not yet reported the flag when the job gave up: the job asks up to
  five times, about twenty seconds in all. The owner works through these steps in order and
  deletes last:

  1. Read the flag again, with
     `gh api repos/awslabs/constructs-for-quicksight/releases/tags/<tag> --jq .immutable`, or
     from the Immutable label that the Release page shows below its title. `true` means that
     the Release is locked: nothing is deleted, and "Re-run failed jobs" passes.
  2. Make sure that "Enable release immutability" is on.
  3. Compare the `SHA256SUMS` attached to the Release with the digest that the job wrote to its
     log and to the summary of the run, before it asked, in the attempt that published the
     Release. A re-run of the failed jobs stages the same file, so the `SHA256SUMS:` line of its
     log carries the same digest; the digest of the attached file that a re-run read back from
     a Release that was published already is no reference, because it matches whatever is
     attached. A difference means that files were changed while the Release was mutable.
  4. Delete the Release of the tag but not the tag (`gh release delete <tag>` keeps the tag
     unless `--cleanup-tag` is given), and re-run the failed jobs of the same workflow run,
     which reuses its build. GitHub allows a re-run up to 30 days after the run; after that the
     workflow is run again from the default branch, which builds the tag again. The re-run finds
     no Release, creates a draft, attaches the files and publishes it with the setting on. A
     build that is made again need not produce the same bytes, so the new Release can carry
     other digests under the same tag than the one that was deleted, and a reader who recorded
     the digests of the deleted Release sees a mismatch. When the deleted Release was public for
     more than a short time, the owner cuts the next patch version instead of rebuilding the
     tag.

  The sources are the GitHub documentation of
  [release immutability](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes)
  ("immutability will only apply to future releases") and of
  [re-running workflows and jobs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
  ("up to 30 days after its initial run"), and the manual of
  [`gh release delete`](https://cli.github.com/manual/gh_release_delete) (`--cleanup-tag` deletes
  the tag in addition to the release).

- A stop after `github-release` has passed does not touch the Release: it is published and
  immutable by then (the log shows the line that says so), so it is final, and only the docs
  dispatch can still be owed. The dispatch is the job `dispatch-docs`, which runs after
  `github-release` and names no environment. A dispatch that GitHub refuses, because of an error of
  the API, a `docs-deploy.yml` that was renamed or disabled on `main`, or an input that was
  renamed, fails `dispatch-docs` and no other job: `github-release` stays passed, the red run is how
  the owner sees that the docs run is owed, and the summary of the run holds the command below. The
  commit that records the Release (see "After a release is published") does not wait for it. A
  canceled run or a lost runner can stop `dispatch-docs` as well, and `github-release` stays passed.
  Re-running `dispatch-docs` needs no approval, since the job names no environment, and it changes
  nothing about the Release; "Re-run failed jobs" runs it alone, and the owner deletes and re-tags
  nothing. Once the cause is gone, the owner re-runs `dispatch-docs` or starts the docs run on
  `main` with the tag as the input: `gh workflow run docs-deploy.yml --ref main -f tag=<tag>`.

### Settings outside the repository

Three settings outside the repository's files are in place, and the workflow relies on all three:

- The `release` environment exists on GitHub. It has a required reviewer, the repository owner, and
  deployment policies for the default branch and the tags `v*`. `verify-tag` reads the environment
  and stops the release when it has no required reviewer, or when administrators can bypass its
  protection rules (the first of the four settings below). `github-release` reads it again as its
  first step, before it downloads anything, because "Re-run failed jobs" starts that job alone and
  keeps the success of `verify-tag`: a required reviewer taken off the environment in between, or
  administrators allowed to bypass it in between, would otherwise let the job create, upload and
  publish with nobody's approval.
- Release immutability is on: under Releases in the repository settings, "Enable release
  immutability". It applies to the Releases published after it is on, and it locks the assets and
  the tag of each of them. `github-release` reads the published Release back and fails when GitHub
  does not report it as immutable. A read-back that finds the Release not reported as immutable
  means that someone has switched the setting off since, or that GitHub had not yet reported the
  flag when the job gave up; "When github-release stops" says what the owner does then.
- The tag ruleset `v-tags-owner-only` covers the tags `v*` with the rules "Restrict creations",
  "Restrict updates" and "Restrict deletions", and the repository admin role as its only bypass
  actor, so that no one else starts a release by pushing a tag, and no one moves or deletes one. A
  tag that was moved runs the `release.yml` of the commit it names now, and the checks of
  `verify-tag` do not bind a file that someone else wrote.

Four more settings are the owner's to make, once, in the repository settings. No job here can make
any of them, and the release workflow reads only the first:

- On the `release` environment, "Allow administrators to bypass configured protection rules" is
  off. GitHub creates an environment with that setting on, and while it is on, a repository
  administrator can start the waiting `github-release` job without the reviewer's approval.
  `verify-tag` and `github-release` read the setting beside the rule, and stop the release, with a
  message that names the setting, unless it is off.
- An environment named `pypi` is kept as a blocker. The workflow does not use an environment named
  `pypi` or a PyPI publisher, because nothing in it publishes to PyPI. The release workflow of
  earlier commits did, from a job in an environment of that name. A tag runs the `release.yml` of
  the commit it names, so a tag on such a commit would run that workflow, with none of the checks
  above, and GitHub creates an environment that a job names when none exists, without a reviewer or
  a deployment policy. The tag ruleset leaves the creation of a `v*` tag to the repository admin
  role, and a rule that the owner tags only a commit that carries the `verify-tag` job of this
  workflow would depend on one person remembering it. So the owner keeps the environment with a
  deployment policy that admits no branch and no tag and, if the owner wants it, a required
  reviewer, and a job of an earlier workflow that names it cannot run. The owner also removes any
  PyPI publisher that was set up for the earlier one: that is a setting of the owner's PyPI
  account, which no job here can read.
- GitHub Pages serves the branch `gh-pages` from its root (Settings, Pages). The first deploy of
  `docs-deploy.yml` creates the branch, so the owner makes the setting after that run. No job reads
  it.
- The `docs` environment has a deployment policy that admits `main` only. GitHub creates an
  environment that a job names when none exists, with no protection rule, and the `deploy` job of
  `docs-deploy.yml` names `docs` and holds `contents: write` on every push to `main`, so the policy
  is the gate of that job. A required reviewer on the environment would be asked to approve every
  run, a run that stands down and publishes nothing included. No job reads the policy.

Two more settings outside the repository's files decide whether the title check of
`pr-title-check.yml` holds anything back, and the release workflow reads neither: a branch rule on
`main` that requires the status check "Validate PR title", and squash merging as the only merge
method, with the pull request title as the default commit message. Without the rule, the check
reports on a pull request and nothing waits for it. Without squash-only merging, the commit
messages that land on `main` are not the checked titles.

The one step of the workflow run that waits for a person is the owner's approval of the `release`
environment, which `github-release` waits for once the builds are done. The checks of "Before any
publish" that need the private project-term list, and the push of the `v*` tag, are done by the
owner before the run starts.

No secret is stored for the workflow: the jobs use their own token.

## What the build produces

`yarn release:build` compiles both jsii packages, runs `jsii-pacmak` for every target, and checks
the result (`scripts/release-check.sh`). For each of `packages/core` and `packages/cdk`:

- `dist/js/<name>@<version>.jsii.tgz`: the npm tarball, where `<name>` is the package name without
  its scope (`core@1.0.0.jsii.tgz` for `@cfq/core`, `cdk@1.0.0.jsii.tgz` for `@cfq/cdk`)
- `dist/python/<module>-<version>-py3-none-any.whl` and `.tar.gz`: Python wheel and sdist
  (`cfq-core` / `cfq_core`, `cfq-cdk` / `cfq_cdk`)
- `dist/java/software/amazon/constructsforquicksight/<artifact>/<version>/`: a Maven repository
  layout (`software.amazon.constructsforquicksight:cfq-core`,
  `software.amazon.constructsforquicksight:cfq-cdk`) with jar, sources, javadoc and pom
- `dist/dotnet/<PackageId>.<version>.nupkg`: NuGet (`Cfq.Core`, `Cfq.Cdk`)
- `dist/go/<package>/`: a Go module directory (`cfqcore`, `cfqcdk`) under the module path
  `github.com/awslabs/constructs-for-quicksight-go`
- `dist/SHA256SUMS`: checksums over the above, written by the check

The names are part of the file names and URLs of the Release assets, so renaming one changes the
URLs that customers pin. The Java, .NET and Go package names are placeholders until a registry
release is decided; [docs/install.md](docs/install.md) lists them all. Changing one is a
`.projenrc.ts` edit, a regeneration, and a new `expected/` smoke run.

`yarn release:build` does not build the Python adapter. The release workflow builds its wheel and
sdist from `adapters/python/cfq-sqlalchemy`, and they take their names from its `pyproject.toml`.

## Before any publish

1. The five smoke jobs and `smoke-compare` are green on the commit being released.
2. `yarn scrub-check` and `yarn scrub-selftest` exit 0 on that commit with the private project-term list present
   (`CFQ_SCRUB_DENYLIST` in the environment, or `scripts/scrub-denylist.local.txt`); the pipeline's `scrub-generic` job runs only the generic pass,
   so both run by hand from the owner's checkout, and an exit 3 skip is not clean. The
   committed `scripts/scrub-denylist.txt` (generic shapes) and the private list have been reviewed by the owner.
   The project-term history scan (`scripts/release-check.sh`, the first check of this gate) does not run here: the
   development history is not published, so the scan runs once on the squashed branch, in step 2 of
   "Publishing the history" below. No pipeline reads the private list. A missing list is exit 2: that gate runs by hand and never skips.
3. Every `Port from:` comment that points at files outside this repository has been stripped (they are
   port-time provenance, not release content); `git grep -n -F 'Port from:' -- ':(exclude)RELEASE.md'` is
   empty (this file is excluded because this sentence names the marker, and `-F` reads it as a fixed string).
4. The version is set in `.projenrc.ts` (the `VERSION` constant, written into both package.json files by `yarn projen`; the artifacts carry it)
   and in the `[project]` table of `adapters/python/cfq-sqlalchemy/pyproject.toml` (`version`, spelled as the tag spells it). The release
   workflow stops unless that file says the tag's version, and `test/release-channel.test.ts` fails on a commit where it is not the
   version of the two packages. The same commit changes the version in the checkout half of `docs/install.md`: the output table of
   "Build the packages" and the commands of "Use the packages from a checkout" describe the artifacts that this commit builds, and the
   same test fails on a commit where one of them names another version than the packages. The same commit changes the version in the
   three sentences that say which version the packages are at: "Package identifiers" in `docs/install.md`, the sentence in
   `packages/core/README.md` and the one in `docs/limitations.md`. They describe the packages of the tree and not a Release, and jsii
   packs `packages/core/README.md` into the npm tarball, the Python wheel and the NuGet package, so that sentence is part of the
   artifacts that this commit builds; the test fails on a commit where one of these sentences names another version than the packages.
   The Release half of the install page, the changelog and the status lines stay at the previous release until this one is published
   (see "After a release is published").
5. `yarn release:build` has been run on that commit and `SHA256SUMS` recorded in the release notes
   (the release workflow does both).

## Publishing the history

The development repository keeps its full history and stays the development record; that history is not published. The
public home receives a squashed delivery: one initial commit on an orphan branch, tagged `v1.0.0`. The owner runs these
steps, in order, on the day the public branch is planned:

1. Make the delivery repository, a new directory outside the development clone that holds only the squashed branch.
   From the development clone, at the commit being released: `git archive <commit> | tar -x -C <new directory>`.
   Then in the new directory: `git init`, `git checkout --orphan publish`, `git add -A`, and
   `git commit -m "Initial release"`.
2. In the delivery repository, run the history gate against that branch, with the private list kept outside the
   repository: `scripts/release-check.sh --project-terms <the private list kept outside the repository> --branch publish`.
   The scan reads every ref of the repository it runs in (branches, tags, notes, stash and remote-tracking refs), whatever `--branch` names, so it covers
   the squashed history only because the delivery repository holds only the squashed branch. It exits 0 only when no
   project term, host or account id occurs there. The scan reads the history with `git log` in the `fuller` format
   and without mailmap rewriting, over every ref, so the author and committer identity of every commit
   is scanned as recorded, and a merged side branch is walked in full. The project terms are read with the object ids of the
   commit, Merge and index lines blanked, since an id is hex and no text, and a short term spelled only with hex digits, in either case,
   would be found in one by chance. A hit names the list index and a count, and never the term. A count of history lines
   (`occurs in K history line(s)`) is fixed in the development clone: fix the tree and repeat from step 1. A count of ref names
   (`occurs in the name of K ref(s)`) has no line of the history behind it, since `git log -p` shows no ref name: delete or
   rename each such ref in the delivery repository (`git branch -m`, `git tag -d` or `git update-ref -d`), then run the gate
   again. An internal address in an identity is cleared only by the squashed
   single commit with the public noreply identity, which is what step 1 makes. The scan exits 4 when nothing
   matched but the history holds a binary change that no pass can read, or a ref points at a blob or a tree, which
   `git log` never reads, or at an annotated tag that no pass reads (the scan reads the one tag that each ref under `refs/tags`
   points at, so a tag that only a ref outside `refs/tags` points at, and the inner tag of a tag of a tag, are left unread); review
   those files and objects by hand first.
   It reads the same history the generic pass reads (without yarn.lock, the generated API pages, the planted fixtures
   and the committed list), counts both the `Binary files a/x and b/x differ` and the `Binary files differ` forms,
   and prints each one as `binary change not scanned: <path> sha256 <sha256 of the blob>`. To clear a reviewed exit 4,
   open each listed file, and once it is fine, add the line `<sha256>  <path>` (two spaces) to
   `scripts/release-binary-allowlist.txt`, or to the file `CFQ_RELEASE_BINARY_ALLOWLIST` names; lines starting with
   `#` are comments. A pair clears only that exact blob at that path, so a changed file stops the gate again. The
   gate then prints `cleared by the allow list` for it and exits 0 when nothing else is left. Review every listed
   file by hand before adding its line.
   Three kinds of exit 4 have no allow line to add. The first is a binary change that the scan cannot review: its line reads
   `binary change with no readable diff header`, `binary change at <path> names no blob id; it cannot be hashed` or
   `binary change at <path> (blob <id>) could not be hashed`, so there is no sha256 and path pair to write down. It is counted
   on every run and keeps the exit at 4. Look at the file by hand (`git log --all --root --numstat --format=` lists the changed
   paths, and a binary file shows `-` in both count columns), then make the delivery repository again from step 1 without it.
   The second is a ref that points at a blob or a tree. Its line reads
   `ref N in the output of git for-each-ref points at a blob or a tree and must be reviewed by hand`, where N is the position of
   the ref in the output of `git for-each-ref` and never its name. Read the object with `git cat-file -p`, then delete the ref
   with `git tag -d` or `git update-ref -d`; the delivery repository needs no such ref, and an allow line does not clear it.
   The third is a ref that points at an annotated tag that no pass reads: a ref outside `refs/tags` that points at a tag, or the
   ref of a tag that points at another tag, since the scan does not look for a ref of the inner tag. Its line reads
   `ref N in the output of git for-each-ref points at an annotated tag that no pass reads and must be reviewed by hand`, where N is
   the position of the ref as above. Read the tag with `git cat-file -p`, then delete the ref with `git tag -d` or
   `git update-ref -d`; for a tag that points at another tag, tag the commit itself with `git tag -a` instead. The delivery
   repository needs no such ref, and an allow line does not clear it.
3. Audit the identity on the whole range, author and committer, before any push:
   `git log --format='%an <%ae>%n%cn <%ce>' <base>..<tip> | sort | uniq -c` must print one line, the public noreply
   identity. Run it again before every push, not only once.
   The history gate also reads the tagger name and email of every annotated tag under `refs/tags` and applies the identity pass to
   them, so an annotated tag made with an internal address fails it, and it stops with exit 4 on an annotated tag that it does not
   read (see step 2). For a tag made after the gate, audit the tagger
   too: `git for-each-ref --format='%(refname) %(taggername) <%(taggeremail)>' refs/tags` must show only the public
   noreply identity for annotated tags. A lightweight tag carries no tagger and no message, so it needs no audit.
   Create the release tag as a lightweight tag, or as an annotated tag made with the noreply identity.
4. Re-point the pins that cite a commit (the `docs-commit-cites` checks) to the squash commit.
   `docs/validated-runs.md` keeps its development tips as measured: list each in
   `test/validated-runs.allowlist.txt` with what it is (the run never ran on the squash commit), and run
   `test/validated-runs.test.ts` and `test/docs-commit-cites.test.ts` on the branch you will push.
   The cites test accepts a hex run in the docs that is a listed development tip or an abbreviation of
   one (the `### Tip <8-hex>` headings), so those tokens need no entry in
   `test/docs-commit-cites.allowlist.txt`, which refuses a token that is a commit.
5. Tag the squash commit `v1.0.0`, replacing any earlier local tag of that name.
6. Push one branch and one tag: the squashed branch as `main`, and `v1.0.0`. Nothing else reaches the public remote:
   one branch, one tag.

## After a release is published

The install page and the changelog name the newest release, and they change only once that release
exists, so that a reader is never pointed at a Release that is not there. The commit that raises the
version for the next release leaves them alone, except for the checkout half of `docs/install.md`
and the sentences that say which version the packages are at (step 4 of "Before any publish"): the
Release half of the install page keeps the commands of the previous release, the status lines keep
that release, and `CHANGELOG.md` keeps its `## Unreleased` heading. When `github-release` has passed for a stable release, which means that GitHub reports the
Release as immutable, one commit records it. A failed or canceled `dispatch-docs`, the job that
starts the docs run after `github-release`, does not hold that commit back, a dispatch that GitHub
refused included: the Release is final once `github-release` has passed (see "When
github-release stops"). The commit makes these changes:

1. In `CHANGELOG.md`, rename `## Unreleased` to `## <version>: <title>`, and start a new
   `## Unreleased` section above it whose first line is "Changes since <version> are recorded
   here." The section of a release states each peer floor of the packages (`constructs` and
   `aws-cdk-lib`) as a line "Peer dependency on `<dependency>` `<range>`". `## Unreleased` states
   the floors that the next release will have, so the section that is renamed already holds them.
   Give the new `## Unreleased` section the same two lines, with the ranges that the packages
   declare now. In the "Versioning" paragraph, change the version in the sentence that says every
   published package is at it.
2. In the commands of "Install from a GitHub Release" in `docs/install.md`, change every version to
   the new one: the asset URLs and tarball names, the `tag` and `version` of the Python block, the
   Maven and NuGet versions, the version in the `gh api` and `node -e` lines that read the immutable
   flag, and the version in the sentence that says what the version in the commands stands for. In
   the Requirements table of the same page, change the Release that each floor cell names to the
   new one, and the floor of that Release to the one that the changelog states for the new release.
3. Change the version in the `Status` line of `README.md`.

The job `dispatch-docs` also starts the docs run, so check that run too. Open the run of
`docs-deploy.yml` for the tag under Actions and confirm that it passed: the job reports only that
GitHub accepted the dispatch, so a docs run that failed leaves the Release published and the
version out of the site. A dispatch that GitHub refuses fails `dispatch-docs` instead: the run of
`release.yml` is red although the Release is published and immutable, the summary of that run
holds the command below, and there is no docs run to open. A pre-release starts no docs run. To
publish the docs of a stable release again, dispatch `docs-deploy.yml` on `main` with the tag as
the input, for example with `gh workflow run docs-deploy.yml --ref main -f tag=<tag>`.

`test/release-channel.test.ts` takes the version that the install page must carry from the highest
`## <version>: <title>` heading of the changelog that is a plain `X.Y.Z`, and fails when a command
of that section, or one of the sentences of steps 1 and 3, carries another version, so an update
that stopped half way is found in the commit that made it. It also fails when a floor cell of the
Requirements table (step 2) names another Release than that one, or gives a floor for it other than
the one that the section of that release states, or when a package declares a peer range that the
lines of `## Unreleased` do not state, so that a range that moves without its line is found in the
commit that moved it. A pre-release changes none of these
files: the install page documents the highest stable release, and the heading of a pre-release is
not read as one. The workflow releases the line that the default branch carries, and no older one:
`verify-tag` takes only a commit from the history of the default branch, so a patch that is
branched from an earlier tag after a higher release exists, such as `1.0.1` made from `v1.0.0`
after `1.1.0`, is refused. A fix for an earlier release goes out in the next version of the line
that the branch carries. Releasing an older line would need a change to `verify-tag` and to the
rule above that the install page follows the highest release.

What a tagged tree looks like: the commit that a tag names is the commit that raised the version,
so it is made before the Release exists and before the commit above. In that tree the changes of
the release are listed under `## Unreleased` in `CHANGELOG.md`, the Release half of the install
page and the status lines name the previous release, and the packages, the checkout half of the
install page, the sentences that say which version the packages are at, and the artifacts carry the
new version. The tag is immutable, so the tree keeps that state for good, and the commit above, on the default branch, is the first one that records the
release; a reader who wants the changes of a release reads the changelog there. That is the price of
the rule that the install page never points at a Release that is not there. The alternative was
weighed and not taken: rename the heading in the commit that raises the version, and keep the
version of the install page in a one-line marker that this step bumps. It would make the changelog
of a tagged tree describe its own release, but the page would then point at a published Release
only as long as a person bumps the marker, where now it rests on a heading that is renamed after
`github-release` has passed, which is what the test reads.

## Weekly supply-chain audit (owner, one-time setup)

The `dep-audit` and `secret-scan` jobs run on every pipeline and are meant to run weekly as well, so a new advisory shows up
without a commit. The repository does not create that schedule: it is a project setting, a manual setup step. Create a pipeline
schedule on the default branch in the project's CI/CD settings, weekly. The pipeline file keeps every other job off a
`schedule` pipeline, so the schedule runs these two jobs and nothing else. A finding in the git history is accepted through
`.gitleaksignore`, as SECURITY.md describes.

The GitHub Actions workflow carries its own weekly schedule for the same two scanners, so no setup is needed on the GitHub
side. GitHub disables a schedule in a public repository after 60 days without repository activity, so that scan can stop
without a sign; the weekly schedule of the GitLab mirror is the backstop, which is one more reason this GitLab setup step
is not optional.

## Registry releases (later, owner-gated)

Not part of the release workflow, which publishes to no registry. When a release to a registry is
wanted, the owner runs these per registry; none run by CI. The Maven step waits for the namespace
sign-off on the groupId.

- npm: `npm publish packages/core/dist/js/*.tgz --access public`, then `cdk`.
- Maven Central: deploy `dist/java/` through the Central Publisher Portal with signed artifacts
  (`gpg` key held by the owner); the pom carries the license and SCM metadata projen writes.
- NuGet: `dotnet nuget push packages/core/dist/dotnet/*.nupkg --source https://api.nuget.org/v3/index.json`.
- Go: Go modules are fetched from a repository, not uploaded; publish `dist/go/` to the module
  repository named by `publishToGo.moduleName` and tag it `cfqcore/v<version>`. The module path
  names the `awslabs` GitHub organization, where the repository lives.

The repository tag for a release is `v<version>` on the commit that carries the version; the release workflow starts from it, and the Go module tag above is separate.

Each step needs a credential only the owner holds and is a visible action in the owner's name, so it
stays the owner's. A release that fails partway is finished per registry, never retried by
re-tagging.

## PyPI names

This project publishes nothing to PyPI, and no step in this repository claims a name there. Until
the owner claims the names `cfq-core`, `cfq-cdk` and `cfq-sqlalchemy`, anyone can register them,
and a lookup of one by name returns whatever its registrant uploaded. `cfq-cdk` and
`cfq-sqlalchemy` depend on `cfq-core` by name, so an install that leaves that dependency to pip
fetches `cfq-core` from an index as well. [docs/install.md](docs/install.md) therefore writes a
requirements file that lists the core wheel and the digest of each wheel, and no page tells a
reader to install one of the three names by name.

Claiming a name takes a first upload to PyPI under the owner's account. That is a decision and an
action in the owner's name, so it is neither a step of the release workflow nor a step of this
file. The release workflow registers no publisher either. A pending publisher, the registration
that PyPI offers for a project that does not exist yet, does not claim a name: PyPI creates the
project, and holds the name, only when the publisher is first used to upload, and another user who
registers the name first invalidates it
([PyPI documentation](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/)).
With a workflow that uploads nothing, such a registration would hold no name, so none is kept.
