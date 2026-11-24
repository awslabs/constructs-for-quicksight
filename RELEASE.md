# Releasing

Releases are a separate, owner-gated action, and no CI job or agent publishes anything. For now
the distribution channel is a GitHub Release of each tag; publishing to a package registry is a
later step. This file records what the build produces, how a Release is made from it, and the
registry steps the owner runs, or grants per release, when a registry release is wanted.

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

No registry publish is part of this channel: nothing goes to npm, PyPI, a Maven repository, NuGet or
a Go module proxy. To cut the release, the owner runs `yarn release:build` on the commit being
released (see "Before any publish"), downloads the `release-build` job artifacts or uses the local
`dist/` directories, renames the npm tarballs as above, writes `SHA256SUMS` over the files under the
names they are attached with, creates the Release of the
tag and attaches the files. The release workflow of the awslabs repository may do the same once it
exists. [docs/install.md](docs/install.md) shows how a consumer installs each asset.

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

The package names are placeholders until a registry release is decided; [docs/install.md](docs/install.md) lists
them. Changing one is a `.projenrc.ts` edit, a regeneration, and a new `expected/` smoke run.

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
5. `yarn release:build` has been run on that commit and `SHA256SUMS` recorded in the release notes.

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

## Registry releases (later, owner-gated)

Not part of the current channel. When a registry release is wanted, the owner runs these per
registry; none run by CI. The Maven step waits for the namespace sign-off on the groupId.

- npm: `npm publish packages/core/dist/js/*.tgz --access public`, then `cdk`.
- PyPI: `uv publish packages/core/dist/python/*` with a project-scoped token.
- Maven Central: deploy `dist/java/` through the Central Publisher Portal with signed artifacts
  (`gpg` key held by the owner); the pom carries the license and SCM metadata projen writes.
- NuGet: `dotnet nuget push packages/core/dist/dotnet/*.nupkg --source https://api.nuget.org/v3/index.json`.
- Go: Go modules are fetched from a repository, not uploaded; publish `dist/go/` to the module
  repository named by `publishToGo.moduleName` and tag it `cfqcore/v<version>`. The module path
  names the `awslabs` GitHub organization, where the repository lives.

The repository tag for a release is `v<version>` on the commit that carries the version (nothing reads it; the Go module tag above is separate).

Each step needs a credential only the owner holds and is a visible action in the owner's name, so it
stays the owner's. A release that fails partway is finished per registry, never retried by
re-tagging.
