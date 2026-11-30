# Releasing

Releases are a separate, owner-gated action: nothing is published until the owner approves it, and
no agent publishes anything. The distribution channel is a GitHub Release of each tag, made by the
release workflow, which then uploads the two Python packages to PyPI. No other registry is
published to from CI. This file records what the build produces, what the release workflow does
and needs set up once, and the steps the owner runs, or grants per release, for the other
registries.

## Distribution: GitHub Releases

Each release is a GitHub Release of the tag `v<version>` on github.com/awslabs/constructs-for-quicksight.
Every artifact that "What the build produces" lists is attached to it, for both `packages/core` and
`packages/cdk`:

- `dist/js/*.tgz`: the npm tarballs, attached as `cfq-core-<version>.tgz` and `cfq-cdk-<version>.tgz`
  (the build names them `core@<version>.jsii.tgz` and `cdk@<version>.jsii.tgz`; GitHub renames asset
  filenames that contain `@`, so they are renamed before upload)
- `dist/python/*.whl` and the sdist (`.tar.gz`)
- the Java jar and pom from `dist/java/`, with the sources and javadoc jars beside them
- `dist/dotnet/*.nupkg`
- the `dist/go/` module tree, as one archive per module (`cfqcore`, `cfqcdk`)
- `SHA256SUMS`: the sha256 of every asset above, as attached, so a download can be checked with
  `sha256sum -c SHA256SUMS`

The release workflow makes the Release: it runs `yarn release:build` on the commit the tag names,
renames the npm tarballs as above, writes `SHA256SUMS` over the files under the names they are
attached with, creates the Release of the tag and attaches the files (see "Release workflow"). PyPI
is the only registry it publishes to, for the two Python packages; nothing goes to npm, a Maven
repository, NuGet or a Go module proxy. [docs/install.md](docs/install.md) shows how a consumer
installs each asset.

## Release workflow

`.github/workflows/release.yml` makes a release. It runs when a tag `v*` is pushed, and by manual
dispatch with the tag as an input; a dispatch is accepted from the default branch only. A tag is
`v<major>.<minor>.<patch>` with an optional `-<prerelease>` suffix, and a suffix makes the Release
a pre-release. Its jobs run in this order:

1. `verify-tag` resolves the tag to a commit and refuses a commit that is not in the history of the
   default branch. The tag `v1.0.0` must also name the commit the workflow pins; a tag is never
   moved to make that true. The `ci-gate` check run of `ci.yml` on the commit must have succeeded:
   a check that is still running or has failed stops the job and its state is named, and the
   workflow is run again once the check has succeeded. The one commit that predates `ci.yml`, the
   one `v1.0.0` is pinned to, has no such check run and is exempt.
2. `build-release` runs `yarn release:build` on that commit in the jsii superchain image and stages
   the assets under the names above, reading each name from the package's `package.json`, with a
   `SHA256SUMS` file over exactly those names.
3. `github-release` waits for approval in the `pypi` environment, then creates the Release as a
   draft, attaches the assets, checks that every one is attached at its full size and publishes the
   Release, so no one sees a Release without its files. It records the sha256 of the `SHA256SUMS`
   file it uploaded or checked.
4. `publish-pypi` waits for the same approval and downloads the four Python files from the Release.
   Its copy of `SHA256SUMS` must hash to the sha256 that `github-release` recorded, so a Release
   edited between the two approvals publishes nothing. It then checks the files against
   `SHA256SUMS`, compares what PyPI already holds of each version with the same file, and uploads
   `cfq-core` and then `cfq-cdk` to PyPI through trusted publishing.

The reviewer of the `pypi` environment approves twice: before the Release is created, and again
before anything reaches PyPI. The checks of "Before any publish" that need the private project-term
list cannot run in CI, so the owner works through that list before the first approval. A failed
`github-release` or `publish-pypi` is re-run with "Re-run failed jobs", never by re-tagging:

- `github-release` never overwrites an asset. A re-run that finds every asset attached uploads
  nothing: it downloads the attached files, checks them against the attached `SHA256SUMS` and
  publishes the Release if it is still a draft, after checking that the draft's `SHA256SUMS` is
  byte-equal to the one this run staged, so a draft of another build stops the job. A published
  Release that carries none of this build's asset names also stops the job. If only some of the
  asset names are attached, the job stops, because a file would have to be replaced. In each
  stopped case the owner deletes the draft Release of the tag and runs the workflow again, or
  repairs a published Release by hand; with release immutability on, the assets of a published
  Release cannot be changed, so the repair is a new version.
- `publish-pypi` takes its files from the Release, so PyPI receives the bytes the Release carries
  on every run. A file PyPI already holds is skipped only when it is the same file: the job stops
  before any upload when PyPI holds a file of the same name with another sha256, or a file the
  Release does not carry. A run that stopped between the two packages is finished by running the
  job again.

The owner sets up four things outside the repository, once:

- On PyPI, a pending publisher for each of the projects `cfq-core` and `cfq-cdk`, naming this
  repository, the workflow file `release.yml` and the environment `pypi`. A pending publisher does
  not reserve the project name until a run uses it, and another user who registers the name first
  invalidates it. This step comes last, once the workflow is on the default branch of the public
  repository and the three settings below are in place:
  - Immediately before creating the publishers, confirm that both names are still free:
    `https://pypi.org/pypi/cfq-core/json` and `https://pypi.org/pypi/cfq-cdk/json` each answer 404
    while no project holds the name.
  - Start the first release run right away. Nothing holds either name until that run uploads to it.
  - Before any text announces the packages, confirm on PyPI that both projects exist and that the
    owner's account owns them.
- On GitHub, an environment named `pypi` with a required reviewer and deployment branches limited
  to the default branch and the tags `v*`.
- On GitHub, release immutability: under Releases in the repository settings, "Enable release
  immutability", switched on before the first Release is published. It applies to the Releases
  published after it is on, and it locks the assets and the tag of each of them.
- On GitHub, a tag ruleset for `v*` with the rule "Restrict creations" and the owner as its only
  bypass actor, so that no one else starts a release by pushing a tag.

No secret is stored for the workflow: the jobs use their own token, and PyPI is reached with an
OIDC identity.

## What the build produces

`yarn release:build` compiles both jsii packages, runs `jsii-pacmak` for every target, and checks
the result (`scripts/release-check.sh`). For each of `packages/core` and `packages/cdk`:

- `dist/js/<name>@<version>.jsii.tgz`: the npm tarball, where `<name>` is the package name without
  its scope (`core@1.0.0.jsii.tgz` for `@cfq/core`, `cdk@1.0.0.jsii.tgz` for `@cfq/cdk`)
- `dist/python/<module>-<version>-py3-none-any.whl` and `.tar.gz`: PyPI wheel and sdist
  (`cfq-core` / `cfq_core`, `cfq-cdk` / `cfq_cdk`)
- `dist/java/software/amazon/constructsforquicksight/<artifact>/<version>/`: a Maven repository
  layout (`software.amazon.constructsforquicksight:cfq-core`,
  `software.amazon.constructsforquicksight:cfq-cdk`) with jar, sources, javadoc and pom
- `dist/dotnet/<PackageId>.<version>.nupkg`: NuGet (`Cfq.Core`, `Cfq.Cdk`)
- `dist/go/<package>/`: a Go module directory (`cfqcore`, `cfqcdk`) under the module path
  `github.com/awslabs/constructs-for-quicksight-go`
- `dist/SHA256SUMS`: checksums over the above, written by the check

The Python names are the PyPI project names, so renaming one after its first upload means a new
project. The other package names are placeholders until a registry release is decided;
[docs/install.md](docs/install.md) lists them all. Changing one is a `.projenrc.ts` edit, a
regeneration, and a new `expected/` smoke run.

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
4. The version is set in `.projenrc.ts` (the `VERSION` constant, written into both package.json files by `yarn projen`; the artifacts carry it).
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
   is scanned as recorded, and a merged side branch is walked in full. A hit names the list index and a line count; fix the tree in
   the development clone and repeat from step 1. An internal address in an identity is cleared only by the squashed
   single commit with the public noreply identity, which is what step 1 makes. The scan exits 4 when nothing
   matched but the history holds a binary change that no pass can read; review those files by hand first.
   It reads the same history the generic pass reads (without yarn.lock, the generated API pages, the planted fixtures
   and the committed list), counts both the `Binary files a/x and b/x differ` and the `Binary files differ` forms,
   and prints each one as `binary change not scanned: <path> sha256 <sha256 of the blob>`. To clear a reviewed exit 4,
   open each listed file, and once it is fine, add the line `<sha256>  <path>` (two spaces) to
   `scripts/release-binary-allowlist.txt`, or to the file `CFQ_RELEASE_BINARY_ALLOWLIST` names; lines starting with
   `#` are comments. A pair clears only that exact blob at that path, so a changed file stops the gate again. The
   gate then prints `cleared by the allow list` for it and exits 0 when nothing else is left. Review every listed
   file by hand before adding its line.
3. Audit the identity on the whole range, author and committer, before any push:
   `git log --format='%an <%ae>%n%cn <%ce>' <base>..<tip> | sort | uniq -c` must print one line, the public noreply
   identity. Run it again before every push, not only once.
   The history gate also reads the tagger name and email of every annotated tag and applies the identity pass to
   them, so an annotated tag made with an internal address fails it. For a tag made after the gate, audit the tagger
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

Not part of the release workflow, which uploads only the Python packages, to PyPI. When a release
to another registry is wanted, the owner runs these per registry; none run by CI. The Maven step
waits for the namespace sign-off on the groupId.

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
