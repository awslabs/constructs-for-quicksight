# Changelog

All notable changes to this project are recorded here, newest first, with the entries of each
release grouped by package.

## Versioning

Every published package is at version 1.0.0 and the two jsii libraries declare the stability
`stable`. From 1.0.0 the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); the package identifiers for Java, .NET and Go
are placeholders until a registry release is decided (see [RELEASE.md](RELEASE.md)), and the Python
names are the distribution names of the wheels attached to each Release.

## Unreleased

Changes since 1.0.0 are recorded here.

### repository

- scripts/release-check.sh: the history text no longer changes with these settings of git, each
  planted in a test. `color.ui=always` no longer puts color codes in front of the `diff --git` and
  `index` lines, so a binary change is listed by path and the run exits 4 where it exited 0.
  `diff.noprefix=true` no longer changes the path of a binary change: it is listed under its real
  path, and an allow line for that path clears it. `log.showRoot=false` no longer hides the files
  of a root commit, so a term in the one commit of a delivery repository is found.
  `log.abbrevCommit=true` no longer leaves shortened ids on the commit lines, so the blanking of
  object ids reaches them and a short term does not match one. `i18n.logOutputEncoding` no longer
  re-encodes a commit message, so a non-ASCII term in a message is found, and `core.quotePath`
  (true by default) no longer prints a non-ASCII path as octal escapes, so a non-ASCII term in a
  file name is found and a binary change at such a path is listed and cleared by its name.
  `log.decorate` and `log.excludeDecoration` no longer decide which ref names are read: the scan
  reads the name of every ref of the repository, the replace refs included, so a branch, a note
  or another ref outside `refs/tags` whose name holds a project term, a generic shape or an
  account id now ends the run with exit 1, where a run with git's default settings read no ref
  name and exited 0. A hit in a ref name is counted in a pass of its own and reads "in the name
  of K ref(s)", not "history line(s)", since `git log -p` shows no ref name. The id at the end of
  a replace ref or a bisect ref is blanked before the project terms are read, so a short term no
  longer matches it by chance. The scan reads the commits as a push sends them, so a term in a
  commit that a replace ref stands in for is found. A ref that points at a blob or a tree, which
  `git log` never reads (a lightweight tag on a blob, a replaced blob or tree), makes the run
  exit 4, and no allow line clears it. So does a ref that points at an annotated tag that no pass
  reads (a ref outside `refs/tags` that points at a tag, or the ref of a tag that points at another
  tag). A binary change whose diff header cannot be read is
  counted and makes the run exit 4, where it was dropped, and no longer takes the path and blob
  id of the commit before it or of a line of a tag message; one with a path and no blob id is
  named by that path. When the id-blanked history text cannot be copied back, the script exits 2
  with its message "the object ids could not be blanked in the history text", where it exited 1
  with no message and left a temporary file behind, and the file for that copy is removed on
  every exit. A failure to make a temporary file exits 2 with a message that the check could not
  run, where most of them exited 1 with none, and a failure to make the file for that copy removes
  the others. A failure of git while it reads the history or the refs is reported by its exit
  status and what it was reading, and git's own message is not shown, since it can name a ref.
- scripts/scrub-check.sh: `--help` prints the whole usage text from any working directory, in a
  repository or not, and a run outside a repository exits 2 with a message. A list given by a
  relative path is left out of the scan when it is a tracked file, by its literal name, and a list
  outside the repository is read. A project list given as a pipe or a socket is refused, and a list
  line of blanks or a comment after leading blanks is skipped. Each allow line is tested on its own,
  and an allowed token is removed as literal text. The scanned count holds the files the passes
  read, and a tracked path that no pass reads (a symlink, a submodule, a file missing from the
  working tree or one that cannot be read) is named on stderr and makes a run that finds nothing
  else exit 4, or 3 when the project-term pass is skipped. A `submodule.recurse` setting does not
  change what is read, and git's own messages do not name a tracked path. Every path the check
  prints, in hit lines, tool errors, the binary census and the paths not read, hides the project
  terms in it or, with no project list, masks the hosts in it. The matches in a path are masked
  together, so a host inside a longer match is masked with it, an address whose host another term
  matches included, and a path whose project term has no text to cut out, or that holds a line
  break, prints as its placeholder. Under a UTF-8 term locale the path pass reads a path that is
  not valid UTF-8, and the account-id window reads an id beside a matched placeholder or before an
  account word on its own line.
  - When git cannot open the repository (outside one, or one it refuses, such as a checkout another
    user owns) or rejects a path argument, the check exits 2 and shows git's own message. A failed
    content grep in the generic pass shows only git's `fatal:` lines.
- tools/semgrep-requirements.txt is regenerated at semgrep 1.188.0 (it was 1.184.0) with the
  command in its header. semgrep now requires opentelemetry-api~=1.45.2, so the OpenTelemetry
  packages move with it: opentelemetry-api, opentelemetry-sdk, opentelemetry-proto and the two OTLP
  exporters from 1.37.0 to 1.45.3 (GHSA-xcq7-p3pf-p88h, fixed in 1.45.1), and the instrumentation,
  semantic-conventions and util-http packages from 0.58b0 to 0.66b3. Of the 68 pins, 27 change,
  three are added (opentelemetry-exporter-http-transport, opentelemetry-exporter-otlp-common and
  opentelemetry-instrumentation-logging, each Apache-2.0) and three are removed
  (importlib-metadata, ruamel-yaml-clib and zipp). semgrep 1.188.0 still requires mcp==1.29.0 and
  wcmatch~=8.3, so their exemptions in tools/osv-scanner.toml stay; the exemption for
  opentelemetry-api 1.37.0 is dropped because that version is no longer pinned. The licenses of the
  other pins are unchanged.
- The root yarn.lock moves minimatch from 11.0.4 to 11.0.10 (GHSA-cf2h-pxjq-68xw, fixed in 11.0.7,
  and GHSA-c859-jr93-m5j4 and GHSA-hqmv-qgp3-jx75, fixed in 11.0.8) and ws from 8.22.0 to 8.23.1
  (GHSA-37g9-w4hg-h9qr, fixed in 8.23.0). Both are transitive dependencies. The `minimatch`
  resolution in package.json rises from `^11.0.1` to `^11.0.8`, the first version that fixes all
  three minimatch advisories above, and the advisory table in test/dependency-advisories.test.ts
  records them. The licenses are unchanged (BlueOak-1.0.0 for minimatch, MIT for ws), and
  tools/osv-scanner.toml gains no entry.
- schema-gen: names.ts gains two tables that say where the JSON documents are, because the types that say so are erased at runtime: JSON_DOCUMENT_MEMBERS (struct name -> the CloudFormation names of its members that are JSON documents) and JSON_DOCUMENT_WALK (the struct-typed members that lead to a struct that holds one, with the array and map layers around each, written like API_SHAPE_WALK). A request writer that respells the keys of a body needs them to leave a document as it was given. Both are built from the model alone and are empty for a model with no document; the committed model has two documents, FlowResource.FlowDefinition and KbTemplateConfiguration.Template, and two edges that lead to them. A model that holds a document as array items or a map value is refused when names.ts is emitted (`<Struct>.<Member>: a JSON document is a member type only`), as the validators already refused it: neither table could name such a document, and a writer that trusted them would respell its keys. tests/fixtures/api-shape-parity.json gains three cases that hold a document.
- schema-gen: a `oneOf` on a schema definition is generated when it has one of two shapes, with no overrides.json or variants.json entry. An object with two or more members whose `oneOf` branches are each one required member and together name every member (the shape of Agent's CustomPromptInput) is generated as the same object without the `oneOf`, and as a variant. A definition that is only a `oneOf` of closed objects with one required member each (the shape of ActionConnector's AuthenticationMetadata, AuthorizationCodeGrantCredentialsDetails and ClientCredentialsDetails) is generated as one closed object that holds the branches' members: a variant for two or more branches, and for one branch a struct whose member is required. Any other definition `oneOf` is refused, and the refusal names the definition, the resource whose schema holds it, the two shapes and what the definition does differently. The resources that hold one definition name must agree on whether it is a variant, since a variant is a property of the generated type. A definition is a variant when variants.json lists its name (which holds every resource that holds it), when its own description says so, or when its `oneOf` is read as one. When one holder is a variant by its description or its `oneOf` and another holds the definition without either, the load is refused naming the sides, and listing the name in variants.json settles it when every holder is exactly-one, and a rename.definitions entry for one side otherwise. A `oneOf` on a member, on array items, on a map value or on the resource root is refused as before.
- schema-gen: overrides.json gains a rename.definitions table that generates one resource's definition under another name, keyed by the resource's short name and the schema's name for the definition (TopicV2's DataSetReference as TopicV2DataSetReference is the shape of an entry). It exists for the two cases the loader cannot resolve alone: a definition that differs from the same-named definitions of other resources in a way the merge refuses (a different `required` list, for one), and a name jsii refuses, an I followed by a capital. The rename is made in that resource's document before the definitions merge, so the same-named definitions of the other resources keep their name and still merge. The renamed type's doc block ends with `@cloudformation <schema name>` and generate prints `renamed: definition <Name> of <Resource> is generated as <Generated>`. The loader refuses an entry for a resource or definition it does not hold, for a definition the root-struct rule already renames, for a name another type holds, and for a definition that needs no rename. Whether a shared definition needs its entry is judged on the schemas as the whole table leaves them: an entry is refused when its resource merges with the ones that keep the name, when those do not merge with each other or disagree on whether the definition is a variant (the refusal says which, and names the one that differs), and, when jsii accepts the name, when every resource that holds the definition has one. The entries are accepted in rounds, each reading the definitions with the renames accepted so far, so two definitions that refer to each other cannot keep each other's entries alive. When jsii refuses the name of a definition that several resources hold, none of them can keep it: the entries for every holder are accepted when the definitions they hold differ, and refused when they agree, since that would split a shared type that only the generator can name once. A definition that refers to a renamed one differs from the same definition of the other resources and takes an entry of its own; a load that stops at one says which entry to add, all but one of them when every holder refers to a renamed definition. A `$ref` in a patch follows the entries of the resource the patch is applied to: the patch for a definition is applied to each resource's copy with that resource's entries, and the patch for `<Short>Resource` to that resource's properties with its own. A patch filed under the schema's name reaches only the resources that keep it, whether or not jsii accepts the name, so an entry whose schema name has a patch and whose generated name has none is refused, and when no resource keeps the name the refusal names the generated name of every holder that has none. variants.json lists a definition by one name in the same way, so an entry whose schema name it lists and whose generated name it does not is refused unless the copy is a variant on its own (its description says so, or its `oneOf` is read as one) or cannot be one (listing its new name would be refused), and the refusal says to list the generated name too, or, when no resource keeps the schema's name, to list in its place the generated name of every holder that needs the listing. The type-name check that decides whether a sole holder's name needs a rename is the one the jsii compliance check uses, and the name an entry gives a type, here and in rename.hoisted, must pass it (an I followed by a capital is refused at the entry).
- schema-gen: overrides.json gains a rename.hoisted table that names a type hoisted from an inline enum or object member, keyed by the path of the member (SpaceResourceItem.ResourceType is SpaceResourceType), so a hoisted type need not take the name of a root export of @cfq/core (the Space schema's inline ResourceType would have sat beside the hand-written one). A name two generated types share is a refusal that names the entry that resolves it. When both are hoisted types, or the other is a definition that a rename.definitions entry named (a map definition is inlined and holds no name, so two hoisted types that share the name an entry gave one are read as two hoisted types), it names the fix for each, whichever of the two is built first (the entry to change for a type that has one, the entry to add for a type that has none, a definition's entry first), and says to rename the newer one, since renaming a published type changes its name for every user; when the other is a definition the schemas name or a root struct, an entry can rename only the hoisted type, so the refusal names that entry (the one to change when the type has one, the one to add when it has none), says that renaming a hoisted type that is already published changes its name for every user, and says that the other way out is to name the definition or root struct apart in the generator, a change with a red test first, since no overrides.json entry renames either (rename.definitions takes an entry only where a merge is refused or jsii refuses a name). Every refusal names an entry the same way, by its key and the name it gives the type. An entry no hoisted type takes is a refusal that names it and, when a type hoisted from a member of that name has no entry, the path the entry was probably meant to key and the advice to re-key it (when several entries end in that member name the path is named once and every one of them is listed, since the table does not say which was meant and two entries re-keyed to one path would be one key written twice), and otherwise says to check the root exports before removing it and that a definition which takes a root export's name has no overrides.json remedy; and every definition and root struct name is claimed before a struct is built. A key with a segment after the first that is not a PascalCase member name is refused when the file is read, because the builder names a type after its member and refuses any other before it reads the table: the type under array items or a map value (a path that ends in or runs through `items` or `values`) has no member to be named from, so no entry can name it and nothing is hoisted below it. The generator does not read the root exports: tests read the committed API.md and check that no name the generator invents (a hoisted type, a resource's root struct, a definition generated as `<Short>ResourceItem` or named apart by rename.definitions) is the name of a root export, and that each entry is still needed. The table renames hoisted types only: a root struct or `<Short>ResourceItem` name that a root export takes is changed in the generator, and a name rename.definitions gives is changed in its entry. Schema definitions keep the schema's name, and six of them already match a root export (ColumnSchema, JoinType, ParameterControl, ParentDataSet, SheetControlLayout and SortDirection); a test lists the six, so a seventh is a reviewed edit.
- schema-gen: overrides.json gains a json list of the members that are JSON documents, each by the path rename.hoisted uses (FlowResource.FlowDefinition and KbTemplateConfiguration.Template are the two entries). A member that has no type in its schema and is listed is generated as `any` (the JSON-document kind). Its doc block is one sentence that states the member's own contract, that a null anywhere in the document is refused and that nothing else in it is validated, and says nothing of how a request body or a template carries it (docs/limitations.md does). The validators read it for `null` and for nothing else, because CloudFormation refuses a null anywhere in a template: a `null` at the member itself is refused as a missing member where the member is required and with `expected a JSON document, got null` where it is optional, and a `null` inside the document is refused at its own path with `null is not allowed in a JSON document`. The list is what stops a schema refresh from changing a member's public type unnoticed. An untyped member that is not listed is refused and the refusal names the entry to add, and a listed path whose member has a type now, or that names no member, is refused too, because a member generated as `any` that gains a type breaks the callers that pass another kind of value. A listed member may carry a description and no other keyword, in the schema or stated by one resource that shares the definition, because no validator can check a bound on a document; one that does is refused, naming the member and the resource. `{}` as array items, as a map value or as a whole definition is refused whether or not a path is listed (a listed path for array items or a map value is refused at the node, and the refusal says that no entry can make it a document), and so is a model that holds a JSON document there. A model with no enum now writes enums.ts as an empty module, so index.ts can re-export it.
- docs/limitations.md gains a Resource types section: which of the 28 registry types have a construct, are model only, or are left out on purpose. The schema-gen README and docs/architecture.md no longer count the schemas as ten. test/limitations-resource-types.test.ts pins the section's counts and name lists to the types the generator models and to the ResourceType enum of @cfq/core.
- CI also runs on GitHub Actions: ci.yml covers the build, lint and unit tests, the drift and
  schema checks, jsii packaging, the dependency audit, secret scan, scrub and SAST jobs, cfn-lint,
  the .NET target gate, the Python adapter, the five language smoke jobs with their comparison and
  the browser widgets test, and ends in a ci-gate job that fails unless every other job succeeded.
  On the weekly schedule, which starts only the scanners, the jobs skipped on purpose pass the gate.
  The TypeScript, Java, .NET and Go adapter jobs run only in the GitLab pipeline for now.
  test/github-actions.test.ts pins the action, image, permission, secret and install rules of both
  workflow files.
- release.yml makes a GitHub Release from a `v*` tag, or from a manual dispatch of a tag: it
  builds the packages and the wheel and sdist of the Python adapter `cfq-sqlalchemy`, and once
  the owner approves in the `release` environment it makes a draft Release, attaches them and
  `SHA256SUMS` to it, and publishes it. It refuses a tag whose commit has no `ci-gate` run of `ci.yml` that
  succeeded (the commit that `v1.0.0` names, which predates `ci.yml`, is exempt), it stops unless
  the `release` environment has a required reviewer and its setting "Allow administrators to
  bypass configured protection rules" is off, it does not publish a draft that holds a file the
  build did not stage, and it fails unless GitHub reports the published Release as immutable.
  Customers pin a release tag and install its assets; no
  package registry is published to from CI, and npm, Maven Central, NuGet and Go stay owner-run.
  The owner has to claim the PyPI names `cfq-core`, `cfq-cdk` and `cfq-sqlalchemy` with a first
  upload, and anyone can register them until then. [RELEASE.md](RELEASE.md) describes each job and
  check, what a re-run does, and what the owner does when a job stops.
- The wheel and sdist of the adapter are built with a build backend and dependencies that are
  pinned to file hashes in `tools/adapter-build-constraints.txt`. The `adapter-build` job of both
  CI files builds the adapter with the command that the release uses, so a constraints file that
  has gone stale fails in the change that made it, and the `adapter-python` job runs the adapter
  suite against the wheel that job built. [RELEASE.md](RELEASE.md) says which file a tag is built
  with.
- CI gains a sast job: semgrep, version- and hash-pinned through uv, over committed rules with fixture-proven positives, beside dep-audit and secret-scan.
- The scrub tree pass and the release history scan exclude only the two generated API.md files instead of every packages/*/API.md, read quoted-local-part email addresses, and walk every ref (notes, stash and remote-tracking refs included) so a push --mirror publishes nothing the scan did not read.
- Public home is github.com/awslabs/constructs-for-quicksight: Go module paths, the jsii Go
  moduleName and every repository URL moved; a test pins the new home.
- Add issue and pull request templates (Markdown, usable on GitHub and the GitLab mirror); blank
  issues are disabled and the contact link points to SECURITY.md.
- Every publishable package carries LICENSE and NOTICE; @cfq/widgets ships THIRD-PARTY-LICENSES for
  its vendored assets; the Java, .NET and Go adapters carry Apache-2.0 metadata; .nvmrc and engines
  pin Node 22; two dev-dependency advisories are resolved.
- RELEASE.md describes the publication shape: a squashed single-commit delivery to the public home,
  release-check history mode run on that branch, one branch and one tag published.
- Every first-party source file carries an SPDX header, and test/license-headers.test.ts enforces it.
- The Java coordinates are software.amazon.constructsforquicksight (groupId) with packages
  software.amazon.constructsforquicksight.core and .cdk; cfq-jpa follows.
- release-check reads the full history of every branch and tag (a leak added and removed on a merged
  branch is found), scans author and committer identities, and never prints a private term in a
  path; scrub-check reports binaries it did not scan; exit 4 is new in both scripts for unscanned
  binaries.
- The CI scrub job runs the generic pass only, whatever the runner's environment holds; the
  dependency audit and secret scan run weekly on a schedule rule as well as per pipeline; a
  historical secret-scan finding is accepted through .gitleaksignore with a reason; the .NET target
  gate reads multi-target and commented elements.
- THIRD-PARTY-LICENSES is written from the installed license texts and checked byte for byte,
  including in the drift-check CI job; the dependency advisory audit runs in the dep-audit CI job,
  not inside the unit tests, and its three advisory exemptions (deepmerge, mcp,
  wcmatch) are pinned by name and expiry; each dependency resolution names the advisory it answers.
- Distribution is a GitHub Release of each tag with every language's build artifacts attached, and
  the wheel and sdist of the Python adapter `cfq-sqlalchemy`; customers pin the tag in the asset
  URL, and publishing to npm, Maven Central and NuGet is documented as a later, owner-gated step.
  docs/install.md gains an install-from-release section per language. For Python it sets the tag
  and the version once and writes a requirements file named by the version, with one line for each
  wheel, the adapter's included, each at its tag-pinned URL and pinned to its digest in
  `SHA256SUMS`; one `pip install -r` installs the file. The file lists the core wheel beside the
  others, so that a dependency on `cfq-core` is met from the Release and never looked up by name on
  PyPI, where this project publishes nothing. A wheel that the Release does not list stops the
  command that writes the file, which leaves the file that was there as it was, and the install
  command stops, with a message, on a file of that version that is missing or empty, so nothing is
  installed unpinned and the file of an earlier version is never installed in its place. The
  environment is made with `python3 -m venv --clear .venv`, because pip keeps a package of the same
  version that an environment already holds, and then the wheel of the Release is not the one that
  runs. That command comes after the check of the file, so a run that stops leaves `.venv` as it
  was, and the block stops while `.venv` is the active environment. For .NET it saves a
  `nuget.config` that reads `Cfq.*` from the downloaded packages and every other package from
  nuget.org. The page also tells the reader to confirm that GitHub reports the Release as immutable
  (`gh api ... --jq .immutable`, or a `node -e` read of the public API when the GitHub CLI is not
  installed; immutability applies only to the Releases published after the setting was on) and to
  keep the requirements file, because the digest comes from the same Release as the wheel. It says
  that the wheels and sdists of the Python packages carry the PEP 440 spelling of the version
  (`1.1.0rc1` for `v1.1.0-rc.1`) where the files of the other languages keep the tag's, and that
  the adapter wheel carries the version of the Release. The checksum command in the page, in
  RELEASE.md and in the notes of each Release is `sha256sum -c --ignore-missing SHA256SUMS`, so the
  assets that were not downloaded do not fail it. The Python install from a checkout names the
  local core wheel in the same command as the wheel that needs it, with no `--find-links` lookup,
  and builds the adapter wheel with the hashed build command of the release workflow. The adapter
  README and the first run of the adapter jobs of both CI files install the adapter editable, with
  the core wheel and the editable install in one command and the pinned build requirements of a
  release (`--build-constraints`, without `--require-hashes`, and with no wheel of the adapter).
  The second run installs the wheel that the adapter-build job built into an environment of its
  own, first with no extras and then with them, and runs the suite there.
  [RELEASE.md](RELEASE.md) says how the install page moves from one release to the next.
- docs/validated-runs.md records the end-to-end runs against a sandbox account (quickstart, CDK
  route, integration arm, measurement program); the integration README carries the observed
  dashboard version status.
- docs/limitations.md names MEAS-16 as the one open measurement; MEAS-15 and MEAS-17 are recorded.
- scrub-check's account-id pass learns owner/number key spellings, CDK_DEPLOY_ACCOUNT, bare "AWS"
  principals (array and YAML forms), sourceAccountId-style prefixes, SQS queue URLs, URL-encoded ARNs,
  and a two-line key/id window; scrub-check and release-check read yarn.lock files as text with the
  checksum fields removed instead of excluding them, and the two public npm registry hosts are
  allow-listed tokens.
- `yarn lint` also type-checks `src/expr/` of @cfq/core under `noUncheckedIndexedAccess` and `noImplicitOverride`. The
  package's lint task runs `tsc --noEmit -p tsconfig.strict-expr.json` after the type check of the dev project, and
  the config is generated by projen from `.projenrc.ts` and extends `tsconfig.dev.json`, so a strict error that is
  reintroduced there fails the Lint step of the GitHub workflow and the lint job of the GitLab pipeline. The rest of
  `src/` is not covered, and the jsii compile is unchanged.
- Commit messages and pull request titles follow Conventional Commits, and `.cz.toml` sets the
  rule for commitizen. The `pr-title-check` workflow fails a pull request whose title breaks it,
  with no exception for a title that starts with a prefix commitizen skips by default (`Merge`,
  `Revert`, `fixup!` and the others). That check governs `main` only where a branch rule requires
  the status check "Validate PR title" and squash merging is the only merge method, with the pull
  request title as the default commit message; RELEASE.md lists both settings. Commit messages are
  checked only by the optional commit-msg hook that `.pre-commit-config.yaml` installs for
  pre-commit, which keeps those skips and is pinned to the same commitizen release by commit, and
  the GitLab pipeline has no title check. The workflow installs commitizen from
  `tools/commitizen-requirements.txt`, every package pinned to a version and its file hashes, with
  uv and `--require-hashes`; the dep-audit job scans that file with the other pinned tool sets.
  `.github/dependabot.yml` has an entry for the directory of every manifest, so the pull requests
  of Dependabot's security updates carry the prefix `ci` or `build`; its
  `open-pull-requests-limit` of 0 leaves version updates off. Nothing here runs `cz bump` or
  writes the changelog, which stays as it was, and CONTRIBUTING.md says how to write a message.
  test/commit-conventions.test.ts pins the files, runs the guard of the title check on planted
  titles, and holds the entries of dependabot.yml to the manifests that git tracks.
- The pages under docs/ are published as a versioned site with MkDocs and the Material theme
  (mkdocs.yml, docs-site/, docs/.nav.yml): one version for each release tag and one for main, on the
  gh-pages branch. The Docs workflow builds the site strictly and checks its URL history and its
  versions on every pull request, and the Docs deploy workflow publishes it. The two API references
  are pages of the site, built from packages/core/API.md and packages/cdk/API.md, and a link from a
  page to a file outside docs/ points at that file on GitHub. The tools are pinned to versions and
  file hashes in tools/docs-requirements.txt.
- docs-site/ tests the documentation's examples. verify_docs.py reads every page under docs/ and the
  root README.md. It checks each fence's language and `doctest` marker (a fence in a blockquote
  takes the language and closing checks and no marker), every `cfq` command line against the command tree that
  packages/cli/src declares (the lines of an output sample show what a command printed, so they are
  not read as commands), and every XML block that is not marked illustrative. pytest docs-site/tests
  runs the shell blocks of every page except the root README.md through the built CLI in an offline
  session and compares the output samples; ts_examples.py compiles each TypeScript block that is not
  marked illustrative against the built packages. A fence in a blockquote is never run or compiled.
  docs/doctests.md is the contract, the docs-examples workflow runs all three, and
  tools/docs-test-requirements.txt pins their Python tools by hash.
- schema-gen: docText removes tags until none is left and writes each `<` left after the entities
  are decoded as `&lt;`, so text that a description writes with entities stays text in the
  generated JSDoc. The generated model does not change.
- docs-site: the reader of the CLI sources reads a `//` comment between a receiver and `.command(`
  through its line end, so a run of slashes has one reading and the search stays linear.
- Four tests read their inputs exactly: the CLI's --version case escapes every regular-expression
  character of the version, the plan test names input files with fileStem and shortenFileName as
  the plan writer does, the nuget.config check removes comments until none is left, and the
  retired-pattern check in test/gitlab-ci.test.ts reads a quoted -c argument one way.

### @cfq/core

- The generated validators read a JSON document, `FlowResource.flowDefinition` and `KbTemplateConfiguration.template`, for `null` and for nothing else, and say one thing about it: `null is not allowed in a JSON document`, at the path of the `null`, whether the `null` is the member itself (required or optional) or sits at any depth below it. A required document that is left out, or given as `undefined`, is `missing required member`, and an optional one that is left out is not read. An object that two places of a document share is read once, so its nulls are reported once, at the first path in key order, and a document that holds one object under two keys at each of 40 levels costs 41 visits and not one per path.
- `Flow` is a construct for `AWS::QuickSight::Flow`, the flow CreateFlow and UpdateFlow write, with `ResourceType.FLOW` and `FlowProps`. `name` (1 to 128 characters) and `flowDefinition` are required, and `description` (0 to 1024 characters, an empty string included) is optional; `name` and `description` may not be only whitespace and may not hold `{`, `}`, `"`, `\`, `<` or `>`, the pattern the CreateFlow page states. `flowDefinition` is a JSON document: any JSON value, written as it was given on the create request, the update request and the template, with its keys untouched. It is copied when the `Flow` is built and held to plain data then, so a function, a symbol, a bigint, a number that is not finite, an undefined array entry, a `Date`, a `Map`, any other class instance and a cycle are refused by `new Flow(...)` with their path, and a `null` in it, or the document itself being `null`, is refused at synth by the generated validator, at the path of the `null`, and `QuickSightFlow` runs that validator when a CDK app synthesizes. Text that starts like a dataset placeholder, `${cfq:dataset:`, may not appear in a key or a string of the document: the scan that refuses an unresolved dataset placeholder reads a flow's document too, and refuses the create request, the update request and the template when they are rendered. No rendering carries a `FlowId`: CreateFlow takes none and answers with the `FlowId` and the arn the service chose, and the registry schema marks `FlowId` read-only, so `resourceId` is never sent to the service: it is the id of the flow's entry in `manifest.json` and the source of the logical id in the template `synth()` writes, so it must be unique among the flows of an app, and the files `synth()` writes take their names from the construct path. `arn` throws, and no resource can depend on a flow. CreateFlow takes the grants inline and the template carries them, and UpdateFlowPermissions names the flow in its path, so `toPermissionsCliInput()` is empty and no permissions file is written. A flow has no tags, because neither CreateFlow nor the resource has a Tags member. An absent `description` is left out of every rendering, and UpdateFlow says to omit it to keep the existing one, so removing the prop does not clear a deployed description. The `ClientToken` of both requests is left to the caller.
- `Space` is a construct for `AWS::QuickSight::Space`, the space CreateSpace and UpdateSpace write, with `ResourceType.SPACE`, `SpaceProps` and `SpaceResourceBinding`. `name` is required and at most 128 characters, and `description` at most 512: the bounds of the registry schema and the validator, where the CreateSpace page allows 1000 for each. The id is the SpaceId, held to the CreateSpace page's pattern (`[0-9a-zA-Z-_=.+]`, which the registry schema does not state) and to the 256-character bound that the page and the registry schema both state. `resources` lists the attached resources, each a `resourceType` (`TOPIC`, `DASHBOARD`, `KNOWLEDGE_BASE`, `ACTION_CONNECTOR` or `DATA_SET`) and exactly one of `resource`, a `DataSet`, `Dashboard`, `Topic` or `TopicV2` of the app that adds a `dependsOn` edge and is written with its own arn, and `resourceArn`, written as given; a knowledge base and an action connector have no construct and take an arn only. The constructor reads `name`, `description` and `resources` from the props once and copies each entry before it checks it, so an entry that holds its members as getters, or a proxy, cannot show the check one value and the writer another; every one of those reads, the length of the list and each entry's shape, prototype and members included, is made through the refusal, so a getter, a proxy trap or a revoked proxy that throws is refused by name and leaves no node; an entry that is not a plain object (an instance of any class, whether it holds its members as getters or as own properties, an array, `null`, or an object whose members sit on its prototype) is refused with its index and named as the serializer names it, and an object with no prototype, or an object literal made in another realm, is a plain object and is accepted. The grants and the tags are not in the create request, and the rules judge a definition that holds neither, so the constructor holds them to the registry's bounds (at most 200 tags, 1 to 20 actions in a grant, taken from the generated validator). A resource listed twice, by construct or by arn, is written once in the template. A `resourceArn` that names a DataSet, a Dashboard or a Topic or TopicV2 of the same app, or something below one (`dashboard/<id>/version/<n>`, `dataset/<id>/ingestion/<id>`), is refused with `InAppDataSetArnError` (the member path `resources[<i>].resourceArn`, the remedy ``use `resource:` for an in-app <kind>``): by the constructor when that resource is already in the app, and by `synth()` when it is built later. What an arn names is read from the declared `resourceType` (`DATA_SET` reads `dataset/<id>`, `DASHBOARD` reads `dashboard/<id>`, `TOPIC` reads `topic/<id>`), and an arn whose resource segment is `dataset/`, `dashboard/` or `topic/` must be given under the type that segment stands for: the constructor refuses another type, naming the entry's index, the type and the segment, because the in-app check would otherwise never read it. Under one of those three types any other value is refused too, as no arn of the type's kind (`resourceArn must be a <kind> arn for resourceType <type>`): an arn of another kind (an analysis arn under `DASHBOARD`), a bare id or another service's arn would attach the resource under the wrong `ResourceType`, as a `resource` of the wrong kind would, and a value that is one whole CDK token or dynamic reference is written as given. A `KNOWLEDGE_BASE` or an `ACTION_CONNECTOR` arn is never judged against the app. The in-app judgment is one method of the `Space`, which its constructor, `synth()` and the CDK adapter all call, so an app that lacks its account or its region (or both) is judged by the id alone in each, as it is for every in-app check, and all three use one text: the constructor and `synth()` throw `InAppDataSetArnError`, and the adapter throws it when it is built and reports the same text in CDK's validation error when the CDK app synthesizes. `synth()` refuses by name a resource that claims the `Space` type and is not this package's `Space` (a second loaded copy of the package, or a subclass of the protected base), as it does for a `DataSource` that is not this package's, and does not fail with a bare `TypeError` on the in-app check such a resource lacks. A hand-written arn adds no `dependsOn` edge, so the manifest would not order the resource before the space. CreateSpace takes the id, a name and a description, and UpdateSpace takes a name and a description (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateSpace.html and https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateSpace.html); both bodies are flat and neither takes resources, permissions or tags, so the create request and the update request are the same two members and no table reshapes them. The grants are `toPermissionsCliInput()`, which is UpdateSpacePermissions, and the template carries the resources, the grants and the tags, because the CloudFormation resource has all three as properties. UpdateSpaceResources takes `AddResources` and `RemoveResources` (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateSpaceResources.html), and `cfq plan` and `cfq apply` send `AddResources` only, so a resource removed from the construct stays attached (see @cfq/cli). The tags have no request: CreateSpace and UpdateSpace take none, and the TagResource page lists no space among the resources it tags (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TagResource.html), so the template is the one writer of a space's tags. A tag value may be empty and a space may have no tags: the Space variants of the registry schema. The arn kind is `space`, from the Arn pattern of the registry schema and the Service Authorization Reference. The synth rule CFQ-SCHEMA-001 counts `SpaceId` among the identity members the request supplies outside the definition.
- `TopicV2` is a construct for `AWS::QuickSight::TopicV2`, the topic CreateTopicV2 and UpdateTopicV2 write, with `ResourceType.TOPIC_V2`, `TopicV2Props` and `TopicV2DataSet`. `name` is required (1 to 128 characters: the API pages mark `Topic.Name` required where the CloudFormation schema does not). `description`, `customInstructions` (at most 5000 characters, the bound of the registry schema and the validator; written as given on the update request and the template, and on the create request too unless it is the empty string, which a create leaves out as a Topic's does because no page cited says CreateTopicV2 accepts one, so `cfq apply`, which derives its update step from the create request, sends it on neither step; the UpdateTopicV2 page states no clearing contract), `dataSets` (each entry a `dataSet` construct, which adds a `dependsOn` edge, or a `dataSetArn`, with an optional `dataSetName`; an empty list is refused because the minimum is 1, and a list of more than 32 because the registry schema allows 32 (the TopicV2Details page allows 100), both at construction), `dataSetRelations` (the generated `DataSetRelation`, at most 32 for the same reason, an empty list written as given because the registry schema's minimum is 0, plain data checked for a left and a right endpoint with an arn and 1 to 5 column names, where each arn must equal the arn that one of the `dataSets` entries renders: an endpoint that no entry lists, and any relation on a topic with no `dataSets`, is refused at construction, on the CDK route as on the CLI route; the TopicV2Details page describes the relations as "The relations between the data sets that the topic is associated with." and does not say whether the service accepts another endpoint, which is not measured) and `folderArns` (create only, at most one: the CreateTopicV2 page says so where the CloudFormation schema allows 20) are optional. The create and update requests nest Name, Description, DataSets and DataSetRelations under `Topic` and leave CustomInstructions beside it (the create request also leaves FolderArns and Tags beside it, the update request neither), from a new `TopicV2` entry in `api-names.json` (and its hand-written rows in the parity fixture); the template keeps them flat. CreateTopicV2 takes no Permissions, so the grants are `toPermissionsCliInput()`, which is the UpdateTopicPermissionsV2 request, while the template carries them because the CloudFormation resource has the property. The arn kind is `topic`: the Service Authorization Reference lists one topic resource type and maps the V2 operations to the IAM actions of the V1 ones, and no API or CloudFormation page shows an example arn. A `dataSetArn` that names a DataSet of the same app is refused at synth with `InAppDataSetArnError`, as for a Topic (`QuickSightStack` never calls `synth()`, so a stack does not run that check); a relation endpoint needs no pass of its own, because the constructor requires it to be an arn the `dataSets` entries render, so one that names a DataSet of the same app is either a `dataSet:` entry's arn, which orders that data set first, or a hand-written entry's, which synth refuses as that entry. A Topic and a TopicV2 with one `resourceId` are refused at synth too, and by `QuickSightStack` before it adapts anything, because both write the arn `topic/<TopicId>`. The constructor reads every prop once except `resourceId`, which the base constructor reads more than once, and every member of a `dataSets` entry once, and checks and stores what it read, so an entry whose members are getters is held to what they returned. UpdateTopicV2's `PublishOption` has no member in the CloudFormation schema and is not written; `cfq plan` prints a note beside the update step, and `cfq apply` prints it after the step's `ok`, records it as the step's `note` in the result file and returns it in the MCP `apply` row, because whether an update without it publishes the topic is not measured (the API and AWS CLI references list `DRAFT` and `PUBLISH` for it and state no default).
- `QuickSightApp.synth()` no longer refuses two `RefreshSchedule`s that share a `resourceId` and refresh different data sets. A schedule's `resourceId` is its ScheduleId, and AWS scopes a schedule to its data set (the registry schema's primary identifier is `AwsAccountId`, `DataSetId` and `Schedule/ScheduleId`), so such a pair is two schedules. The rule that refused it keyed every resource by its type and its id, so an app that deploys was refused, and `cfq synth` stopped on it. The rule now keys a schedule by the `DataSetId` it renders, whether the schedule is bound through `dataSet:` or names a bare id, and its ScheduleId; it still refuses two schedules on one data set and names the data set (`resourceId "daily" is used by two RefreshSchedule resources on data set "sales": A, B`). It is `duplicateResourceIdText` in `@cfq/core/assembly`, and `QuickSightStack` calls the same function.
- BREAKING: the `constructs` peer range moves from `^10.0.0` to `^10.5.0`. The `@cfq/cdk` section
  has the reason.
- FilterSpec gains rangeMinParameter, rangeMaxParameter, rangeMinDefaultExpression and
  rangeMaxDefaultExpression: a TimeRange filter may bind its two ends to DateTime parameters, both or
  neither. One filter group is emitted with RangeMinimumValue and RangeMaximumValue reading the
  parameters and both ends included (IncludeMinimum and IncludeMaximum true), both parameter
  declarations are contributed, on each dashboard the filter reaches, with their rolling-date
  defaults (as a parameter-bound Time filter's is; a dashboard it does not reach declares an end only
  when something there reads it, see the reach rule below), and a pair-bound declaration may carry visuals with its control: the control becomes one
  date-picker parameter control per end, so the group keeps its sheet and visual scope.
  `filterTimeRange` adds that control when the spec gives none, also when it names visuals.
  `controlSheets: []` keeps both pickers off every sheet from any language, and `control: undefined`
  asks for no control at all in TypeScript. An end whose
  own parameter declaration carries a control (`ParameterSpec.control`) keeps that control on the
  sheets the declaration names, or on every sheet when it leaves `sheets` unset, and keeps the date picker on
  any other sheet, titled with the declaration's `controlTitle` when the declaration places its
  control on a sheet of the dashboard and has one. The declaration's `sheets` place its control and
  remove no picker from the sheets they leave out; `controlSheets` on the filter does. Each end name
  must be letters and digits only (the CFQ-PARAMS-002 pattern), and is refused by its member name
  otherwise. The pair is refused on every other filter kind, on OR groups and OR sub-filters, on
  multi-dataset filters, and one end without the other. A refusal that sends a spec that sets one
  end to a TimeRange filter says which end that filter still has to bind, and one that sends a
  default member alone to a TimeRange filter names both parameters, since the two ends are one
  range. The pair is also refused with a `title`, which
  nothing would show since the pair writes no filter control, and with a `defaultExpression`,
  which each end's own default member replaces; a pair that carries both is refused once, for
  both. To title an end's date picker, declare
  that parameter as a DATETIME parameter with a control and a `controlTitle`, and name the sheets
  of the filter's pickers in its own `sheets` when there are any (the sheets the filter applies to
  that its `controlSheets` also allow: a picker lands on a sheet that both lists name, which is the
  rule for a pair, and for a plain filter's own filter control `controlSheets` places nothing, a
  known limitation), since a declaration that leaves `sheets` unset puts its
  control on every sheet; a declaration that holds no default takes the filter's default member for
  that end. The refusals that read a `title` count an empty one as none. A TimeRange filter still takes no parameter or
  value member, and its refusal of a `parameter` now says to set rangeMinParameter and
  rangeMaxParameter to read the ends from parameters, and what to do with a `defaultExpression` or a
  `title` that the pair then refuses, and with a `value`, which the TimeRange kind itself refuses.
  A `value` on a TimeRange filter that carries
  the date picker `filterTimeRange` adds is also told to give the filter a title, which a filter
  control needs, so that the filter left once the value is dropped is not refused for it next.
  An end that has no control, no action that sets it and no default is
  refused naming rangeMinDefaultExpression or rangeMaxDefaultExpression when one filter alone
  declares that end. When several filters declare the end alike, the refusal asks to declare the parameter once,
  as a DATETIME parameter, with a control or a default, to add an action that sets it, or to give
  every filter the same control or the same default other than a MIN or MAX of a column; it leaves
  out the same default when a filter of a kind other than Time binds the parameter through
  `parameter`, since such a filter gives the parameter no default of its own, and the same control,
  saying why, when `controlSheets` keeps the control of the filter it names off every sheet that the
  filter applies to. When a
  dashboard or a dataset declares it and no default member of a filter reaches it, the refusal asks
  for a default of each declaration, naming who declares the end. A Time filter that alone makes
  its parameter is asked for its own `defaultExpression`, as a pair is asked for its member. Every
  refusal that asks for a new declaration of a pair end asks for a DATETIME parameter, since a
  declaration that names no type is a String parameter and a pair end refuses that; the type of a
  declared end is read before its default is settled, so an author who is told to change the
  default, or to give the declaration a control, is not refused for the type after doing so. When
  `controlSheets` leaves out every sheet that a filter with a control applies
  to, the control sits on no sheet, and the refusal asks to name a sheet in `controlSheets` where it
  would otherwise ask for a control that the filter already has; for a parameter or an end that
  several filters declare alike, which is asked for no control on the filter, it says instead why it does
  not offer the same control on every filter. A filter is named in these
  refusals by its column, else its title, else its OR group; a multi-dataset filter, which reads no
  `column`, by its title, else the first column it maps (the datasets in key order). In these
  refusals an empty title or column counts as none, and a filter left with no name is called `(no column)`, never
  `undefined`.
  A dashboard or a dataset that declares an end gives that end its default, and a default member
  that a filter sets for the same end settles it. A declaration that holds no default of any kind
  takes the member's default and keeps its control, its title and its sheets, and one that holds an
  equal default (the same expression, and for a default that reads a column the same dataset) is
  left as it is. A declaration whose own default differs is refused when the dashboard builds, in
  one refusal that names the filter, the member, the declaration's default and who declares the
  end, and asks to remove that default so that the filter's default applies, or to make it equal to
  the member. When the declaration belongs to a dataset that other dashboards of the family read
  without the filter, the refusal names those dashboards, since either change moves their default
  too. The other dashboards are looked up only for an end that is refused, from their datasets and
  sheets as they stand, so a build that refuses nothing reads no other dashboard, and a dashboard
  that is still a draft, with no title or sheet yet, does not stop the build of another. When the
  declaration has no control and one of those dashboards binds the end with a filter of its own
  that places no control for it, the refusal also asks to give the declaration a control, and names
  that dashboard, since removing the default alone would leave it with nothing that sets the end.
  Filters that set different members for one declared end are refused together, each named,
  and when that declaration also holds a default of its own the refusal asks to remove it, or to
  make it equal to the one value, in the same step. A default that reads a column reads one
  dataset, so the refusal prints the dataset beside each such member and says that filters on
  different datasets cannot share one, where it would otherwise ask for the value they already
  have; when the two ends of chained pairs meet in one end, it names the member each filter sets.
  A dashboard that a filter's pair reaches therefore cannot give the end a default other than the
  filter's member. A filter reaches a dashboard by the rule that scopes its group onto the
  dashboard's sheets: a filter that leaves `sheets` unset is on every sheet, so it reaches every
  dashboard. A pair, or a Category, Numeric or Time filter that binds one `parameter`, whose
  `sheets` is an empty list is on no sheet, so it reaches no dashboard, also when a filter of one
  dataset names `visuals` beside it: it writes no group or control on any of them, whatever its
  `controlSheets` name, and declares nothing on one where nothing reads what it binds; a filter of
  several datasets still writes its `_filter_*` calculated field, which reads only its columns, on
  each dataset it maps. A filter that names `sheets` reaches the dashboards that have one of them,
  the generated overview among them, so a filter that names only the overview reaches every
  dashboard. A filter that names `visuals` is the exception: its group is scoped through the sheets
  the dashboard has besides the overview, so naming the overview adds no sheet to it, and a filter
  that names `visuals` and only the overview, or the overview and sheets the dashboard lacks, does
  not reach that dashboard. A plain filter, one that binds no parameter, with a `control` is scoped
  by its `sheets` too, and its control follows that scope: a cross-sheet control when the scope
  holds more than one sheet or `sheets` is unset, and the control of the filter's own kind, with
  its title, when it holds one. `controlSheets` keeps the pickers off a sheet that the group
  is on and plays no part in reach, and no control or picker is placed on the generated overview. A
  filter that binds a pair or a parameter and whose `sheets` name no sheet of the dashboard writes
  no group or control there, and a declaration of the dashboard or of a dataset
  is left as written. Such a filter declares an end, or the `parameter` of a Time, Category or
  Numeric filter, on that dashboard only when something there reads it: a calculated field, a sheet
  (its visuals, texts and actions), a control or a filter group. A read may not be one when it is a
  `${name}` in a text (whether the service reads such a text is not confirmed), or when it is under a
  disabled action or a disabled filter group (the parameter that the action sets or takes its value
  from, a `<<$name>>` in its URL or another of its texts, the parameter that a filter of the group
  binds, or an expression under either), since a disabled action never runs and a disabled filter
  group filters nothing; every other read is certain. What is declared that way then has to be
  settable there, by a default, a control or an action that sets it, and is refused, with advice
  that works on that dashboard, when it is not: a declaration of the parameter there with a control
  or a default, of the type the filter needs where it needs one, an action that sets it, or, for a
  Time filter or a pair, a default on the filter. The declaration of a Category or a Numeric filter
  takes no default, so none is offered for one. The refusal says which readers read the parameter
  for certain and which may read it. An end that nothing there reads is not declared, and nothing
  is refused. An end that only pairs bind is the exception when only reads that may not be ones
  name it: it is declared with the default its pair gives it, or with NOW() when the pair gives none
  or the pairs that bind it give it different defaults, and is never refused for those reads. The
  parameter of a Time filter with no default that nothing there sets is refused whatever reads it,
  as before this change, and so is the `parameter` of a Category or a Numeric filter. When a filter
  reaches the dashboard through the overview alone, no control of its own can land there, so the
  refusal offers a default, a control on a declaration, or an action that sets the parameter, and
  not a control on the filter, unless several filters declare the parameter alike: it then asks for
  the same control on every filter that binds it.
- A filter bound to a parameter through `parameter` is checked for something that sets the parameter
  on the dashboards that its group reaches, by the rule above, and on a dashboard it does not reach
  only for a parameter that something there reads. Before this change the check read every filter of
  every dataset the dashboard builds, so it refused a dashboard that no filter of the dataset
  reaches, for a `parameter` that nothing there reads and whose picker never lands there, and
  advised a control that could not work; a family that it refused for that builds now.
- BREAKING: the refusal of a parameter that nothing can set reads "which has no control, no action
  that sets it and no default", and its advice also offers "add an action that sets it": an action
  on the dashboard that sets the parameter settles it as a control does.
- BREAKING: a dataset that declares the parameter of its own Dropdown or List filter multi-valued is
  refused with a text about the dataset ("Dataset 'Orders' declares parameter 'Brand'
  multi-valued, and its own Dropdown filter on 'x' binds it single-select ..."), the same on every
  dashboard that holds the dataset, whether or not the filter writes a control there. So is a
  dataset that a multi-dataset Dropdown or List filter maps and that declares the filter's parameter
  multi-valued, with a text that names both datasets.
- A filter bound to a declared parameter is checked against that parameter's type where the filter
  writes, which is on a dashboard with a sheet that the filter names. On another dashboard it is
  checked against the declarations of its own datasets. Any other declaration of the parameter
  there, another dataset's, the dashboard's own or the one that the builder makes for a filter or a
  pair that reaches the dashboard, is the dashboard's business: it is checked only when a calculated
  field of one of the filter's own datasets reads the parameter, and the refusal then begins with
  the dashboard's name and says that the filter reaches no sheet of it. It asks for a declaration of
  the type that the filter needs. The refusal also names, in a clause each, what else of the
  declaration the declaration builder refuses under that type. A `defaultValue` that one of the
  types the filter takes cannot read, or `defaultValues`, which only a String reads, is asked to be
  replaced by a value of the type, and so is a static default of a DateTime that is no ISO 8601
  date-time or `now()`. Under a DateTime the `defaultValues` are asked to be replaced by a
  `defaultValue` that is an ISO 8601 date-time or `now()`. The values of a Dropdown or a List are
  asked to be replaced by values of the type, with the new default among them, when the default is
  asked to change and none of them could serve as the new one. A control that the type does not
  allow is asked to be replaced by one that it does and that the declaration builds with: a
  DateTimePicker under a DateTime filter, and under a Numeric filter a TextField, with a Dropdown
  or a List when `valuesFrom` links the values to a column. The values or the range that no control
  of the type reads, the `dynamic` members and `defaultFromColumn` are asked to be taken out, and a
  `multiSelect` of true under a DateTime to be false. Each calculated field on a dataset of the
  dashboard that reads the parameter, directly or through other fields of its dataset, and that the
  new type breaks is named, with the ask that it read the parameter as that type, whether or not the
  filter owns the dataset. A field is typed as the validators type it at the next build, over the
  columns and the other fields of its dataset, in two states only: with every declaration that the
  refusal asks to change given the new type at once (the joint retype), and with every declaration
  as declared. A read of a field that the validators type has the type that they give that field's
  text, and nothing is pinned to another type; a read of a field that they refuse may have any type
  that a field can have (STRING, INTEGER, DECIMAL, DATETIME or BOOLEAN), the same one at every read
  of that field. A field is named for a declaration when, under some type that the filter takes, the
  break of one of its parts is that declaration's. The break starts at a part that the validators
  refuse under the joint retype, whatever type the refused reads have, while they type every part
  inside it. It is the declaration's when some set of the groups of reads that change the part,
  given their declared types, lets the validators type it, and the same set without the
  declaration's own reads and the reads of the fields that carry it, which may leave none, does not.
  Of the reads that change the part, a group is those of one declaration, or those of the fields
  that carry one. A part inside it that types as declared under the joint retype changes nothing,
  and keeps that type whichever of its reads are given their declared types, since no follow leaves
  some declarations as declared and gives others the new type. A read of a field that carries
  several is given its declared type only when every group that it is in is. So the refusal that
  asks for both ends of a pair names a field for an end only when the break of one of its parts is
  that end's, and a field whose breaks all belong to the other end is left out of the clause of this
  one. A field that fails because a field that it reads fails is named too, when that field is named
  for the declaration, with that field, since the text cannot know the type that the field it reads
  has once the author has changed it: such a field can need no change of its own. A field that reads
  the parameter through other fields of its dataset is named with the fields that it reads and that
  carry the read, whether or not it reads the parameter itself ("calculated field 'read_cap' (which
  reads 'Cap' through 'picked') must read 'Cap' as a value of that type"). A field carries the read
  when it is named for the parameter, or when it types under the joint retype with another type than
  it has as declared and the parameter is credited with that change in the same way: some set of the
  groups of reads that change it, given their declared types, gives the field the type that it has
  as declared, and the same set without the parameter's own reads and the reads of the fields that
  carry it does not. A field that reads the
  parameter only through fields that do not carry the read is not named for it, and neither is a
  field whose type follows the parameter's, such as `ifelse(isNull(${Cap}), ${Cap}, ${Cap})`, which
  types under the joint retype: the field that reads it is named when the new type breaks it. A
  field that reads the parameter itself says so when its own read breaks as well: it reads the
  parameter through at least one of those fields, and, with every read of such a field free to have
  any type that a field can have, some part of it is still refused and the parameter's own read is
  credited with that ("calculated field 'f' (which reads 'Cap' itself and through 'cap_flag') must
  read 'Cap' as a value of that type"). A free read is never restored, so a part that holds it and
  the parameter's own read breaks with that field, and not with the own read, when giving the
  parameter's own reads in the part their declared type leaves the part's types as they are. The
  types of a field's parts are searched over at most 65,536
  combinations of the types of the parts inside them for each type that the filter takes, in the
  search that names the field, and again in each check of whether it reads a declaration itself,
  and the reads of a part over at most twelve groups. When the search that names a field would pass
  either bound, or the field reads a field answered this way, the field is named for each
  declaration that the refusal asks to change and that it reads, itself or through a field that
  carries it, and, when one of the fields that it reads carries a declaration, it is said to read
  that declaration itself when its own text reads it. So such a field can be named for a declaration
  whose change it would type under. A check of whether a field reads a declaration itself is made
  only for a field named through a field that carries the declaration and whose own text reads it;
  when only that check would pass a bound, the field is said to read the declaration itself, and its
  names stay as its search gave them. A parameter that the dashboard and
  a dataset declare alike is one declaration with two declarers: the refusal asks for it once, and
  for the type and each value in every declaration of it, since a change of one is refused at the
  next build for two declarations that differ. A declaration that holds none of these is asked for
  its type alone.
- BREAKING: a parameter that Numeric filters bind through `parameter`, and that no dashboard or
  dataset declares, is declared on a dashboard as an Integer parameter when every column that those
  filters compare there is an Integer column, and as a Decimal parameter otherwise. The type is
  decided once for the name on each dashboard, from the Numeric filters that bind it and reach the
  dashboard when one does, and otherwise from every Numeric filter of the dashboard's datasets that
  binds it, so a Numeric filter that writes nothing on a dashboard has no say in the type of one
  that does. A filter on one column compares that column of its dataset, a column that a join adds
  included, and a multi-dataset filter compares the column that it maps on each dataset the
  dashboard holds. So two Numeric filters on an Integer column and a Decimal one that both reach a
  dashboard declare one Decimal parameter there and build. 1.0.0 declared the parameter as a String
  parameter, a type that a Numeric filter cannot read, and did not check that declaration against
  the filter. A declaration of the parameter on the dashboard or a dataset stands, as in 1.0.0, and
  is how to give the parameter a type of your choice.
- BREAKING: a Numeric filter and a Category filter that bind one parameter that nothing declares are
  refused on a dashboard where both declare it, since the Category filter declares a String
  parameter and the Numeric filter an Integer or Decimal one. The refusal asks to declare the
  parameter once, as an Integer or Decimal parameter, on that dashboard, and to add an action on
  the dashboard that sets the parameter, where one of the filters that bind it reaches the
  dashboard, neither a control of theirs on a sheet of the dashboard nor a default in the
  declaration that they make sets it, and nothing else on the dashboard sets it. 1.0.0 declared one
  String parameter for both and built.
- BREAKING: on a dashboard that a Time, TimeRange or Numeric filter does not reach (it names only
  sheets the dashboard does not have), the declaration that the builder makes there for another
  filter that reaches the dashboard and binds the same parameter is checked against the first filter
  wherever a calculated field of one of the first filter's own datasets reads the parameter, and the
  dashboard is refused when that declaration has a type the filter cannot read: a Category filter's
  String declaration, read by a field on the dataset of a Numeric filter that binds the same
  parameter, say. 1.0.0 did not check that declaration against a Numeric filter, so where such a
  dashboard built it carried the String declaration; for a Time filter it refused the two
  declarations, which differ in type. The refusal names the filter that made the declaration. When
  one type fits every filter that is checked there against a declaration of the parameter (each
  filter that reaches the dashboard, and each that does not but whose parameter a calculated field
  on one of its own datasets reads), it asks to declare the parameter once on the dashboard with
  that type (as an Integer or Decimal parameter, for a Numeric filter beside a Category filter), and
  to add an action on the dashboard that sets the parameter, where one of the filters that bind it
  reaches the dashboard, neither a control of theirs on a sheet of the dashboard nor a default in
  the declaration that they make sets it, and nothing else on the dashboard sets it. When none does,
  it says that the filter is checked against that declaration, names each of those filters with the
  types it needs, and offers one way for each type, as the refusal of two declarations of one
  parameter that filters make does; the entry below describes the ways.
- BREAKING: the refusal of two declarations of one parameter that filters make on a dashboard where
  nothing else declares it, when the two differ in type, asks to declare the parameter once on the
  dashboard with a type that the filters checked there against a declaration of it take: each filter
  that reaches the dashboard, and each that does not but whose parameter a calculated field on one
  of its own datasets reads (for two declarations that filters which do not reach make, the filters
  that make them). That is a DATETIME parameter for a Time filter or a range-end pair, and an
  Integer or Decimal parameter for a Numeric filter; the type of a Category filter's parameter is
  not checked. The refusal also asks to add an action on the dashboard that sets the parameter,
  where one of the filters that bind it reaches the dashboard, neither a control of theirs on a
  sheet of the dashboard nor a default in the declaration that they make sets it, and nothing else
  on the dashboard sets it. When no one type fits all of them, a Time filter beside a Numeric
  filter for one, it names each of them with the types it needs, and offers one way for each type
  that one of them needs: bind every filter that does not take the type to another parameter (a
  TimeRange filter is named by the end that binds the parameter, `rangeMinParameter` or
  `rangeMaxParameter`); add an action on the dashboard that sets that other parameter, where one of
  the filters bound to it reaches the dashboard and neither a control of theirs on a sheet of the
  dashboard nor a default in the declaration that they make sets it; add an action that sets the
  parameter itself, where the filters left on it are checked for something that sets it and have no
  such control or default, and nothing else on the dashboard sets it; and, where a filter left on
  the parameter would declare it in another type (a Category filter makes a String one), declare
  the parameter once with that type as well. A filter that reaches no sheet of the dashboard and
  that nothing there checks is not counted. 1.0.0 asked to "declare it once, or make the two
  declarations identical". A refusal of two declarations that the dashboard and its datasets make
  still asks that, and so does a refusal of two declarations that filters make and that differ in
  other members only, unless no filter that reaches the dashboard makes either of them: those two
  get the advice above.
- BREAKING: the refusal of a parameter that nothing can set, on a dashboard that the filter reaches,
  names the type of the declaration that it asks for by the filter's kind: as a DATETIME parameter
  for a Time filter or a range end, and as an Integer or Decimal parameter for a Numeric filter; a
  Category filter's parameter is asked for with no type, and so is the end of a pair that a
  dashboard or a dataset declares, since the type of that declaration is checked first. Before this
  change the refusal asked for a declaration with no type for every kind, that is, a String
  parameter, which a Time or Numeric filter then refuses. Where the parameter's declaration is the
  one that a Numeric filter makes, which carries no default, the default is asked of a declaration
  of that type ("declare the parameter as an Integer or Decimal parameter with a control
  (ParameterSpec.control) or a default, or add an action that sets it"). Where several filters feed
  one declaration, the refusal asks for the same control or the same default on every filter that
  binds the parameter only where that works: it leaves out the same default when a filter of a kind
  other than Time binds the parameter through `parameter`, since such a filter gives the parameter
  no default of its own, and the same control, saying why, when `controlSheets` keeps the named
  filter's control off every sheet that the filter applies to.
- BREAKING: a refusal that names a declaration which a filter made names the filter by its kind,
  its column and its dataset, "declared by the Time filter on 'order_date' of dataset 'Orders'",
  where 1.0.0 wrote "declared by the filter on dataset 'Orders'". This holds for the refusal of two
  declarations of one parameter that differ, and for the refusals that check a declaration a filter
  made against another filter. A filter is named by its column, else its title, else its OR group,
  and a multi-dataset filter by its title, else the first column it maps; a filter that names no
  kind is a Category filter. The dashboard's own declaration is still "the dashboard", and a
  dataset's is still "dataset 'Orders'".
- BREAKING: the refusal of a filter that several datasets declare with column types that disagree
  names every declaring dataset: a dataset that holds no column of that name among its own columns
  is listed with the type null, and the text says which ones hold none ("where 'B' holds no column
  named 'region' of its own"). 1.0.0 left them out of the list.
- BREAKING: a plain filter, one that binds no parameter, with a `control` is scoped by its `sheets`,
  as every other filter is. 1.0.0 scoped its group to every sheet whatever `sheets` named, and
  `sheets` placed only its control, so such a filter now stops filtering the sheets it does not
  name, and one whose `sheets` name no sheet of a dashboard, an empty list included, writes no
  group and no control there. Its control follows the number of sheets in its scope on each
  dashboard. Scoped to more than one sheet, or with `sheets` unset, the filter carries its
  DefaultFilterControlConfiguration and each of those sheets but the generated overview shows a
  cross-sheet control. Scoped to one sheet other than the generated overview, the filter carries no
  DefaultFilterControlConfiguration, which the service documents as applying only to a filter scoped
  to multiple sheets, and the sheet shows the control of the filter's own kind
  (FilterDropDownControl, FilterListControl, FilterDateTimePickerControl,
  FilterRelativeDateTimeControl, FilterTextFieldControl or FilterSliderControl) with the filter's
  title and the options its default control would have. On such a scope a Time filter's date picker
  has no read-only selected-date control beside it. Scoped to the generated overview alone, the
  filter carries no DefaultFilterControlConfiguration either, filters the overview and shows no
  control, since the overview takes none. `FilterBuilder.filterControl` returns that control of the
  filter's own kind for a filter scoped to one sheet other than the generated overview, and
  `FilterBuilder.filterGroup` refuses a filter with a control that names `sheets` when no
  `sheetIds` are given, as it already refused one without a control.
- BREAKING: the refusal of a filter that names `visuals` and carries a `control` states the reason
  this library has. It read "a filter with a control applies on every sheet", and now reads
  `Filter on 'region': visuals and control cannot be set together; a filter control is written only for a filter that applies to every visual of its sheets. Drop the control or the visuals.`
  followed by a parenthesis on the date picker that `filterTime` and `filterTimeRange` add (they add
  it to a filter that names `visuals` only when it binds a range's two end parameters, so a control
  seen there was passed by the caller). Both ways out build: without the control the filter keeps
  its visual scope, and without the visuals it is scoped to its sheets with its control on each of
  them but the generated overview.
- BREAKING: the refusal of two parameters whose generated control ids are one asks for a rename and
  says how to make it. 1.0.0 said "Rename one parameter, or give its control an id of its own", and
  the two controls are ones the family builder adds, whose ids nothing sets, so the text now asks
  for the rename alone. It gives the formula of a generated id and lists each member that a rename
  has to reach: the declaration, `param()` of a dashboard or a dataset, the name that `new Param()`
  takes, the `parameter`, `rangeMinParameter` and `rangeMaxParameter` of a filter, the
  `sourceParameter` of a control, the `sourceParameterName` of a control or an action, the
  `destinationParameterName` of an action, and each `${name}`, `$name` or `<<$name>>` that an
  expression or a text reads. The new name must be letters and digits only, the pattern
  CFQ-PARAMS-002 requires of a declaration, and its lower case must differ from the other
  parameter's: a declaration that holds another character builds, and `QuickSightApp.synth()`
  refuses it. The text then deals with each control that a sheet declares itself under the id that
  the renamed parameter's control had there. A control that reads a parameter for which the family
  builder adds a control on that sheet is dropped, since the sheet would hold two controls for that
  parameter. A control whose id another control holds once the rename is made, on that sheet or on
  another, is given an id of its own, since the service rejects a repeated `ParameterControlId`.
  Any other control keeps the old id. On each sheet whose control layout names the old id, the text
  asks for the new id of the renamed parameter's control to be named there, with the id of the
  family builder's control for each dropped control and the id of each control that was given an id
  of its own, and for the old id to be taken out unless a control on the sheet still holds it: the
  new id in place of an id that a control still holds builds and leaves that control unplaced.
- BREAKING: a parameter declared with `control: ParameterControlType.TEXT_FIELD` gets its text field
  control on every sheet its declaration reaches (all of them, or those its `sheets` names) other
  than the generated overview and a sheet where a filter that binds it places a Dropdown or List
  control of its own for it, and `ParamBuilder.standaloneControl` returns it as `textField`, with
  the control id and title the other kinds take. 1.0.0 returned no control for a TextField, and the
  family builder added no text field control for it. An app that added its own sheet control for
  such a parameter now gets two controls for it, or, when its own control uses the generated id, the
  refusal
  `Dashboard 'D': parameter control id 'note-x-param-control' is used on sheet 'sheet_x' and again on the same sheet; the service rejects a repeated ParameterControlId. One is the control the family builder adds for parameter 'Note', and the other is one the sheet declares itself for parameter 'Note', for which the family builder already adds a control on that sheet. Drop the control that the sheet declares under 'note-x-param-control'.`
  Drop the app's own control, or, to keep the 1.0.0 output, declare the parameter with no `control`.
  Two such parameters whose names give one control id, 'Note' and 'NOTE' say, got no control from
  their declarations before this change; they are now refused with the rename refusal of the entry
  above on a sheet that both declarations reach.
- BREAKING: the refusal of a parameter control id that two controls use names a change that builds,
  by what the two controls are, and says what a control layout then needs. 1.0.0 stopped at one
  sentence that named no change,
  `Dashboard 'D': parameter control id 'shared-ctrl' is used on sheet 'sheet_a' and again on sheet 'sheet_b'; the service rejects a repeated ParameterControlId.`
  and for two controls on one sheet it named that sheet twice ("on sheet 'sheet_x' and again on
  sheet 'sheet_x'"). The refusal still opens with that sentence, now with "again on the same sheet"
  for two controls on one sheet, and the advice follows it. A control that a sheet declares itself
  and that reads a parameter whose control the family builder already adds on that sheet repeats
  that control, and the refusal says to drop it, both of them when both repeat one. Where neither
  control repeats one, it says to give a control an id of its own. Two controls that the family
  builder adds for one parameter on two sheets whose keys give one id are told to give one of the
  sheets another key, in its sheet() call and in each member that names it by its key, and, where
  its control layout names the ids of the controls that the family builder adds on it, to name
  their new ids there instead. Where a sheet's control layout names the id, the refusal also says
  what the layout needs, since the family builder never adds a control of its own to a layout that
  an app wrote. Where a drop takes the id from the sheet, it says to take the id out of the layout
  and to name there instead the control that the family builder adds for the parameter of each
  dropped control, unless the layout names it already. Where another control on the sheet keeps
  the id, it says to name the other id there as well: the control of the family builder for the
  dropped control's parameter, unless the layout names it already, or the id that a control is
  given of its own. Every other control that holds the id is told the same way: the ones that the
  sheet of the second control declares after it, the ones that later sheets declare or the family
  builder adds, and the ones that the second sheet declares under the id of a control that the
  family builder adds there. One that repeats a control that the family builder adds on its sheet
  is dropped too, named by its sheet, the parameter it reads and the id. At most one control keeps
  the id: the first one that the family builder adds, since only another key for its sheet moves
  its id, else the first declared one that repeats no such control. Every other declared control
  is given an id of its own, and the text says why: another control on its sheet keeps the id, or
  a control on another sheet holds it. A sheet's control layout gets one step in the text, worded
  as a condition on the layout the reader has and read in the order written: where a control on
  the sheet still holds the id, the id stays and the other names come as well; where none does,
  the id is taken out and they come instead, so no text says "instead" and "as well" for one id
  on one sheet. Another key for a sheet moves the id of every control that the family builder adds
  on it, the controls of its filters as well as those of its parameters, so a control that the
  sheet declares under one of those ids keeps it when no other sheet holds it. The text then names
  the second sheet as the one that gets the other key, since only that key builds with such a
  control there. The key sentence carries the exception where it says "instead", as "name their
  new ids there instead, except an id that a control the sheet declares keeps.", so the exception
  reads as one to that sentence and to nothing else. A sentence of its own follows it, "Also name
  there ...", with the new id of each control that the sheet declares under a moved id and that
  is given an id of its own (as a parameter-control element where the moved id is a filter
  control's), and the control that the family builder adds for the parameter of each control
  dropped under a moved id that no declared control keeps, if that layout does not already name
  it. A sheet with both kinds of control gets one sentence that names both,
  `Also name there the new id of each control that the sheet declares under one of those ids and that gets an id of its own and the new id of the control that the family builder adds for the parameter of each control that the sheet declares under one of those ids and that is dropped, if that layout does not already name it.`
  Each sentence that gives a sheet another key also says "The new key must give an id that no
  other sheet's key gives.", since a key that gives the id of another sheet's key is refused
  again, as are two new keys that give one id. Where a declared control keeps a moved id, the
  layout keeps it and names the new id of the family builder's control as well, as a
  filter-control element where that control is a filter control, with the kept id a
  parameter-control element. Where a later sheet holds a second control that the family builder
  adds under the id, that sheet gets another key too, and the text says so: its key sentence
  carries the same exception and the same "Also name there" sentence for the ids that its key
  moves, and a sentence follows for each control that the sheet declares under one of them. A
  dropped control that reads the parameter of the control that holds the id needs no step in the
  layout, which places that control already. Each change that a text names builds as the text
  words it, in the order the text names it.
- ParameterSpec gains minimumValue, maximumValue and stepSize, and a parameter declared with
  `control: ParameterControlType.SLIDER` and all three gets its slider control on every sheet its
  declaration reaches: `ParamBuilder.standaloneControl` returns it as `slider`, with the control id
  and title the other kinds take and the three range members. A slider needs all three, each a
  finite number, with minimumValue below maximumValue, stepSize above zero, and, for an Integer
  parameter, integers a number holds exactly; any other control, and a parameter with no control,
  refuses them.
- BREAKING: a parameter declared with `control: ParameterControlType.SLIDER` is refused where it
  is declared (`DashboardDefinitionBuilder.parameter`, `DatasetDefinition.parameter`,
  `ParamBuilder.declaration`, `ParamBuilder.standaloneControl` and `validateParameterSpec`)
  unless it gives minimumValue, maximumValue and stepSize, each a finite number, with
  minimumValue below maximumValue, stepSize above zero, and, for an Integer parameter, integers
  a number holds exactly (at most 9007199254740991 in size). With none of the three, the words are
  `Parameter 'Count': a Slider control needs minimumValue, maximumValue, and stepSize, and minimumValue, maximumValue, and stepSize are not given.`
  and each other refusal names the member and its value. 1.0.0 accepted such a parameter where it
  was declared and built no slider for it. Give the slider its range, or declare another control.
  An app that added its own slider control for such a parameter gets two once the range is given, as
  the TextField entry says of a text field; drop the app's own control then.
- BREAKING: a parameter declared with `control: ParameterControlType.TEXT_FIELD` or
  `control: ParameterControlType.SLIDER` and `multiSelect: true`, or the deprecated `multi: true`,
  is refused where it is declared (in each place that refuses a Slider with no range), with the words
  `Parameter 'Note': a TextField control holds a single value, so multiSelect cannot be true.`
  It is refused for that before its range members are read, so a Slider with no range members gets
  this refusal and not the one for its missing range. 1.0.0 accepted such a parameter where it was
  declared and built no text field or slider for it, and a dashboard that built declared it
  multi-valued. Declare the parameter single-valued, or give it a Dropdown or List control, which
  takes multiSelect and no range.
- BREAKING: a parameter declared with `control: ParameterControlType.SLIDER` is refused where it
  is declared when its `defaultValue` lies outside minimumValue to maximumValue, both included,
  read as an integer for an Integer parameter and as a decimal for a Decimal one:
  `Parameter 'Count': default '50' is outside the Slider control's range, 1 to 10; the control could not offer it again once changed.`
  1.0.0 had no range members to check a default against: it declared such a parameter with its
  default and built no control for it. Give a default within the range, or none. A default between
  two steps of the slider is not refused here.
- BREAKING: an Integer or Decimal parameter's `defaultValue` is read where the parameter is
  declared (in each place that refuses a Slider with no range), whatever its control, and a default
  its type cannot read is refused there with the words `ParamBuilder.declaration` gave, such as
  `Parameter 'N': default '2.5' is not an integer; an Integer parameter takes digits with an optional sign, with no fraction or exponent`
  1.0.0 accepted such a parameter where it was declared and refused it with these words only
  when its declaration was built. Give a default the type reads, or none.
- BREAKING: a Time filter's `defaultExpression` is read the way the default member of a pair is,
  on the dashboards the filter reaches, when a dashboard or a dataset declares the parameter that
  the filter binds. A declaration that holds no default takes the filter's, one that holds an equal
  default is left as it is, and one that holds another default is refused when the dashboard
  builds, in the refusal that a pair's member gets: it names the filter, the declaration's default
  and who declares the parameter, and asks to remove that default so that the filter's applies, or
  to make the two equal. 1.0.0 built a Time filter with a `defaultExpression` beside a declaration
  that held another default, declared the declaration's default and ignored the filter's without a
  word. To keep that output, remove the `defaultExpression` of the filter; to have the filter's
  default apply, remove the default of the declaration. A Time filter whose `sheets` name no sheet
  of a dashboard is not read there, and the declaration is left as written.
- An OR group's `datasets` map is read by no builder path, and by the validator only for the keys
  that its `nullLabels` must name. Before this change the library checked a map beside an OR group
  as a multi-dataset filter's (a `title` when it maps two or more datasets, a non-empty column name
  with no brace for each), wrote an unread `_filter_*` calculated field for a valid one in
  `CalcFields.fromDatasets` and in the shared-filter planning, and threw a TypeError there for an
  empty map with no title, which the validator accepted. The group is written as its sheet-level
  filter alone, so none of them reads the map now: no check of its columns, no title requirement and
  no calculated field. The checks of `nullLabels` are unchanged, and they still read the map's keys:
  a `nullLabels` key that names no dataset of the map is refused. A spec that built before this
  change and still builds gets the same group, without the unread field.
  `filterTime` and `filterTimeRange` add no date picker to an OR group. Before this change they
  added one and then refused the group for its control, so neither could declare a group, except
  through a spec that set `control: undefined`, which took the picker off; either does now, and the
  group is refused for its own settings only. A `value` on a group declared through `filterTime` or
  `filterTimeRange` is refused by name, since an OR group is sheet-level and would drop it, and the
  checks that ask a Time, Numeric or RelativeDate filter for a value or a parameter skip an OR
  group.
- BREAKING: `filterColumn`, and `validateFilterSpec`, refuse an OR group whose `filterType` is
  `TIME` and that carries a `value`, by name, with the words
  `OR group 'g' cannot carry value: an OR group is sheet-level, and value is a per-filter setting that would be dropped`.
  1.0.0 built that group and dropped the `value` without a word, writing the group as if the spec
  carried none. Drop the `value` from the spec. A `TIME_RANGE` group with a `value` was already
  refused before this change. The other kinds of an OR group still accept and drop a value member,
  as they did: a Category group's `value`, `values` and `numericValue`, a Numeric group's `value`
  and `numericValue`, and a RelativeDate group's `relativeValue`, which `filterRelativeDate` sets to
  30 when the spec gives none. A Numeric group with a `value`, or with no value member at all, is
  accepted now: 1.0.0 refused it only for the `numericValue` that it lacked, and it builds as the
  group of its sub-filters, as every Numeric group does. A RelativeDate group declared through
  `filterColumn` with no `relativeValue`, which was refused before this change, is accepted now too.
- BREAKING: `FilterBuilder.multiDatasetFilterGroups` refuses a spec that carries an `orGroup`, with
  the words
  `OR group 'g' cannot be written as a multi-dataset group: an OR group is declared with filterColumn and is single-dataset, and it reads no 'datasets' map; FilterBuilder.orGroupFilter writes its group`.
  1.0.0 built a group for such a spec when its map named one dataset, or named several and the spec
  had a `title`: one ALL_DATASETS group of the spec's own filter type (Category for a spec of the
  default type) on the unified `_filter_` column, made from the spec's own settings and not from the
  OR group's sub-filters, so it never implemented the OR group. A dashboard build is unchanged,
  since it writes an OR group as its sheet-level group and never passed one to this call. A caller
  of the call itself declares the group with `filterColumn` on the dataset it filters, or writes its
  group with `FilterBuilder.orGroupFilter`.
- BREAKING: a filter whose `datasets` map is empty is refused where the filter is declared (by
  `filterColumn`, `filterTime`, `filterTimeRange`, `filterRelativeDate` and `validateFilterSpec`),
  with a message that opens with the words the dashboard build used,
  `Multi-dataset filter requires 'datasets'`. 1.0.0 refused it only when a dashboard built the
  dataset that holds the filter, so the refusal adds nothing for a caller that builds a dashboard
  from that dataset. It reaches the filter that no dashboard build ever read: one on a dataset left
  out of the dashboards built, and one that a caller reads through `toSpec()` without building,
  which was accepted and did nothing. `CalcFields.fromDatasets` did not accept an untitled one
  either: it threw a TypeError, which the refusal now replaces with a message that says the map is
  empty and what to do about it. Delete such a filter, since it never produced one, or map each
  dataset to its column, with a `title` when it maps more than one. An OR group, which reads no map,
  is not newly refused.
- The request-body writer writes a JSON document as it was given. `toApiJson` knows no struct, so it respelled every object it met: the keys of `FlowResource.flowDefinition` and `KbTemplateConfiguration.template`, which are the document's own, would have become PascalCase, and a key that is no member name (`my-key`, an empty string) would have been refused. `toApiBody` now starts at the root struct of the resource and follows the generated JSON_DOCUMENT_WALK edges, array and map layers included, to the members of JSON_DOCUMENT_MEMBERS, and copies each document with its keys, its nulls and its nesting untouched; a member set to `undefined` is left out, as `JSON.stringify` leaves it out. What JSON cannot carry is refused with its path, as it is outside a document: a function, a symbol, a bigint, a number that is not finite, an undefined array entry, a `Date`, a `Map`, a class instance, a `MapKeys` and a cycle. A `null` in a document is kept for the validators to refuse, since CloudFormation refuses it in a template. The writer is internal to the package. Flow is the one construct whose resource holds a document (the next entries), and no construct writes a KnowledgeBase yet, so no other request body changes: the other callers of `toApiBody` are DataSource, RefreshSchedule, Topic, TopicV2 and Space, which hold none. A name that is no resource is refused before the model is read, so a document given under the struct name (`FlowResource` for `Flow`) gets the unknown-resource error and not a complaint about its keys. Two limits: `toApiJson` called on its own, with no resource, still respells a document, and so does a value that sits at another layer than its table names (an object where the table says array); and `fromApiJson` in the data-prep reader lower-cases the keys it meets in the opposite direction, so a Flow or KnowledgeBase read back through it would need the same walk (no code path does that).
- `toCfnJson` writes the template properties of a resource from the root struct of the resource, as `toApiBody` writes a request body but without the API's respellings and nests: a JSON document is written as it was given and every other struct is respelled, so a construct whose resource holds a document writes its template without `toApiJson` respelling the keys of the document. `toApiBody` is `toCfnJson` followed by `applyApiShape`, and tests pin that equality on the RefreshSchedule, Topic and TopicV2 parity cases, where the request and the template differ, and on Flow's. The writer is internal to the package. The test that failed when a resource with a construct led to a document now lists the constructs that lead to one, each with rows that run a rich document through the create request, the update request, the template and the definition and read it back byte for byte; Flow is the one listed, and a construct for a resource that holds a document fails the test until it is.
- The doc comments of the generated model list the bounds a member has for some resource types only, one tag per keyword with each value and the types that state it: `@minLength 0 for Brand, Space; 1 for ActionConnector, Analysis, ...` on Tag.value, and the same for ResourcePermission.actions (`@maxItems`), ResourcePermission.principal (`@pattern`) and CustomInstructions.customInstructionsString (`@maxLength`). The tags beside them are the bounds every type agrees on, which are all a validator applies when it is given no resource type.
- The generated model gains AWS::QuickSight::ActionConnector from its registry schema of 2026-11-30: the ActionConnectorResource root struct, the AuthConfig struct, the AuthenticationMetadata variant, the APIKeyConnectionMetadata, AuthorizationCodeGrantMetadata, AuthorizationCodeGrantDetails, AuthorizationCodeGrantCredentialsDetails, BasicAuthConnectionMetadata, ClientCredentialsGrantMetadata, ClientCredentialsGrantDetails, ClientCredentialsDetails, IamConnectionMetadata and NoneConnectionMetadata structs, and the ActionConnectorType, AuthorizationCodeGrantCredentialsSource, ClientCredentialsSource and ConnectionAuthType enums, with their validators. The schema writes AuthenticationMetadata as a definition that is only a `oneOf` of six closed objects with one required member each, and AuthorizationCodeGrantCredentialsDetails and ClientCredentialsDetails the same way with one branch. The generator reads the first as a variant and the other two as a struct whose one member is required, so none of them needs an overrides.json or variants.json entry. The schema names one definition IAMConnectionMetadata; jsii reads an I followed by a capital as a behavioral interface and refuses it as a type name, so the rename.definitions table of overrides.json generates it as IamConnectionMetadata. The registry's pattern for ActionConnector's Name, `^[A-Za-z0-9](?:[\w- ]*[A-Za-z0-9])?$`, does not compile as a Unicode regular expression, because its hyphen follows a class escape; the patch table of overrides.json writes the hyphen escaped, which accepts the same names. ActionConnector's limits on ResourcePermission.actions, ResourcePermission.principal and Tag.value are per-resource constraint variants, and no existing limit changes. ActionConnector has no construct yet.
- The generated model gains AWS::QuickSight::Agent from its registry schema of 2026-11-30: the AgentResource root struct, the AgentTag, CustomPromptInput, CustomPromptInputParameters, CustomPromptInterface and CustomPromptProfile structs, the AgentLifecycle and AgentStatus enums and their validators. The schema writes CustomPromptInput as an object whose `oneOf` says that one of ExistingPrompt and NewPrompt is set; it is generated as a variant, the type the model already has for that. Agent has no construct yet.
- The generated model gains AWS::QuickSight::TopicV2 from its registry schema of 2026-11-30: the TopicV2Resource root struct, the TopicV2Details, DataSetRelation and DataSetRelationEndpoint structs and the TopicV2DataSetReference struct, with their validators. TopicV2's DataSetReference requires only DataSetArn, where the one that Analysis, Dashboard and Template share also requires DataSetPlaceholder, so the rename.definitions table of overrides.json generates TopicV2's as TopicV2DataSetReference and the shared type keeps its name. TopicV2's limits on CustomInstructions.customInstructionsString, ResourcePermission.actions and Tag.value are per-resource constraint variants. The `TopicV2` construct, which has its own entry in this section, is built on them. Validation changes with it: TopicV2 limits a custom instruction string to 5000 characters where Topic allows 10000, so the maximum length of CustomInstructions.customInstructionsString is no longer among the constraints every type shares. It moved to the per-resource variants. A validator given a resource type still enforces that type's own maximum; a validator called without a resource type no longer checks a maximum for it.
- The generated model gains AWS::QuickSight::Flow from its registry schema of 2026-11-30: the FlowResource root struct, the Permission and StepAliasMapping structs and the FlowPublishState enum, with their validators. FlowResource.flowDefinition, which the schema leaves untyped and requires, is a JSON document: `any`, passed through as given and validated for its presence and for a `null` at any depth, the member itself included.
- The generated model gains AWS::QuickSight::KnowledgeBase from its registry schema of 2026-11-30: the KnowledgeBaseResource root struct, the AccessControlConfiguration, AudioExtractionConfiguration, ImageExtractionConfiguration, VideoExtractionConfiguration, MediaExtractionConfiguration, KnowledgeBaseConfiguration and KbTemplateConfiguration structs, the AudioExtractionStatus, ImageExtractionStatus, VideoExtractionStatus, VideoExtractionType and DataSetStatus enums and their validators, with KnowledgeBase's limits on ResourcePermission.actions and Tag.value joining the per-resource constraint variants. KbTemplateConfiguration.template, which the schema leaves untyped, is a JSON document: `any`, passed through as given and validated for nothing but a refusal of `null` at any depth. KnowledgeBase has no construct yet.
- The generated model gains AWS::QuickSight::Brand from its registry schema of 2026-11-30: the BrandResource root struct, the BrandDefinition, ApplicationTheme, BrandColorPalette, Palette, BrandElementStyle and NavbarStyle structs, the BrandStatus and VersionStatus enums and their validators. Brand allows an empty Tag.value, like Space, so its limit is a per-resource constraint variant (the Space entry says what that changes in validation). Brand has no construct yet.
- The generated model gains AWS::QuickSight::Space from its registry schema of 2026-11-30: the SpaceResource root struct, the SpaceResourceItem struct (the schema's SpaceResource definition, generated under another name because the root struct holds that one), the SpaceResourceType enum (the schema's inline ResourceType, named by the rename.hoisted table of overrides.json because @cfq/core already exports a ResourceType of its own, the enum of the resource types that have a construct) and their validators, with Space's own limits on Tag.value and ResourcePermission.actions kept as per-resource constraint variants. The `Space` construct, which has its own entry in this section, is built on them. Validation changes with it: Space and Brand allow an empty Tag.value where every other type requires one character, so the minimum length of Tag.value is no longer among the constraints every type shares. It moved to the per-resource variants. A validator given a resource type still enforces that type's own minimum; a validator called without a resource type no longer rejects an empty tag value for any type.
- The generated model gains the visual-messages definitions VisualCustomActionDefaults, VisualHighlightOperation, VisualHighlightTrigger, VisualMessageConfiguration and VisualMessages, and the optional members AssetOptions.customActionDefaults, AssetOptions.visualMessages and SheetDefinition.customActionDefaults, from the registry schemas of 2026-11-30.
- expr: the parser follows QuickSight's operator ladder. NOT and a minus sign are prefixes on a primary, so
  `NOT a = b` reads `(NOT a) = b` and `-2^2` reads `(-2)^2`; `=` and `<>` bind looser than `<`, `<=`, `>` and
  `>=`, so `a < b = c` reads `(a < b) = c`, while `a = b = c` is still refused; `%` joins the multiplicative
  level; `^` has its own level above it and is left-associative. `BinaryOperator` gains `MOD` and `POW`: they
  render in parentheses like the other arithmetic operators (a negated base of `^` closes in its own pair,
  `((-{a}) ^ 2)` and `((-2) ^ 2)`, and a negation of a power keeps its pair, `-(2 ^ 2)`, because `-2 ^ 2` is 4), write
  LaTeX (`mod(a, b)` and an exponent) and type by the existing arithmetic rule, except that `^` always types DECIMAL.
- BREAKING: expr: for number, BOOLEAN and NULL operands `mod()` now types like `%`: DECIMAL when either operand is
  DECIMAL and INTEGER otherwise, a BOOLEAN operand reading as INTEGER and a NULL taking the other operand's type.
  1.0.0 gave it the first operand's type when that is INTEGER or DECIMAL, and DECIMAL otherwise, so `mod({qty}, 1.5)`
  was INTEGER although 5 mod 1.5 is 0.5, and `mod({flag}, 2)` and `mod(NULL, 2)` were DECIMAL. A STRING or DATETIME
  operand keeps the 1.0.0 type: `%` refuses such an operand and `mod()` does not. Everything that reads the type changes
  with it: `intToDecimal` and `decimalToInt` (`decimalToInt(mod({flag}, 2))` and `decimalToInt(mod(NULL, 2))` were
  accepted and are now refused, `decimalToInt(mod({qty}, 1.5))` was refused and is now accepted, and
  `intToDecimal(mod({qty}, 1.5))` goes the other way), the `sum` family, the widened type of an `ifelse` or `switch`
  with a `mod()` branch, and the column types a DataPrep step reads.
- BREAKING: expr: two spellings that 1.0.0 accepted are refused. A unary plus (`+a`, `a * +b`) is a syntax error,
  and only a space, tab, carriage return and line feed separate tokens, so a no-break space, form feed, line
  separator, byte order mark (U+FEFF) or any other character that JavaScript's `\s` matches is refused between
  tokens. A character the parser refuses is named in one of three ways: a printable ASCII character is quoted
  (`Unexpected character '#'`); a separator, or a control, format, surrogate, private-use or unassigned character, is
  named by its code point alone (`Unexpected character U+00A0`); any other character is quoted and followed by its
  code point (`Unexpected character 'é' (U+00E9)`). 1.0.0 quoted every such character as written. When the character
  has the Unicode White_Space property, the message ends with
  `only a space, tab, carriage return or line feed separates tokens`. That property and `\s` differ at two code points:
  U+0085 (next line) has the property and so carries the hint, and U+FEFF does not and carries none.
- BREAKING: expr: a text written `NOT x > y` used to read `NOT (x > y)` and now reads `(NOT x) > y`. A `x` that is
  not BOOLEAN (a number, a STRING or a DATETIME) is refused: the expression validator reports CFQ-EXPR-014 (NOT over
  a non-boolean operand), and synth reports that as CFQ-EXPR-020 for a dashboard or analysis calculated field and
  CFQ-DATAPREP-006 at the dataset step (CFQ-EXPR-021 when the chain is not simulated). `NOT {s} = 'x'`, a string
  equality, is the likeliest real text to hit this. A BOOLEAN or NULL `x` is not reported by NOT itself and the result
  can change: `NOT {flag} > {other}` now compares the negated `{flag}` with `{other}`, and the comparison that NOT now
  feeds can be refused: `NOT NULL = 'x'` was accepted in 1.0.0, which skips a comparison with a NULL operand, and is now
  refused as BOOLEAN against STRING. Write `NOT (x > y)` wherever the old reading was meant.
- BREAKING: `BinaryOperator` gains `MOD` and `POW`, so a parsed tree can now hold them: code that switches over the
  operator needs cases for both, and a .NET consumer should be rebuilt after adding them. They are appended after `OR`,
  so the numeric values of the 1.0.0 members, which a .NET build fixes at compile time, are unchanged.
- expr: the lexer follows QuickSight's expression grammar for numbers, comments and parameters. A number takes an
  exponent (`1e5`, `1.5e-3`) and a suffix `d` or `u`, each letter in either case; a plus sign in the exponent
  (`1e+5`) or an exponent on a number that starts with a dot (`.5e3`) is still refused. The literal keeps the text
  as written and types DECIMAL for a dot, an exponent or `d`, and INTEGER otherwise. `Lit.numValue` writes a value below
  1e-6 as JavaScript spells it (`1e-7`), where it refused one; a value of 1e21 or more is still refused, because
  JavaScript spells it with a plus sign in the exponent. A comment is `/* ... */` or
  `//`. A `//` comment ends before the next line feed or carriage return: a lone carriage return ends it, and so
  does the carriage return of a CR LF pair, while U+2028 and U+2029 do not end it and are comment text. A block
  comment does not nest, and one that is never closed is refused as a single diagnostic at its opener
  (`Unterminated comment`). A parameter is also written `$name` or `$aws:name`; both parse as a parameter (named
  `name` and `aws:name`) and render in the braced form, `${name}` and `${aws:name}`. A name with the `aws:` prefix
  can never be declared (CFQ-PARAMS-002 allows letters and digits only), so a read of one is reported as an
  undeclared parameter; the type check, CFQ-EXPR-002, CFQ-PARAMS-001 and the dashboard builder's parameter check add
  the note `an aws: name; no parameter declaration can hold it` and do not advise declaring it. CFQ-EXPR-001 and
  CFQ-EXPR-002 add the note `the name holds '{'; a '}' may be missing before it` when the unknown name holds an opening
  brace, because a closing brace left out of `{Sales + {Cost}` joins two references into the one name `Sales + {Cost`.
  The number forms follow the same reading of the grammar as the rest of this entry: the plain lower-case forms are
  exercised wherever expressions parse, and the upper-case and edge forms are the ones listed next as not confirmed.
  Several readings here have not been confirmed against the service and change if it reads them differently: the
  upper-case `E`, `D` and `U` of a number, a `u` suffix after a dot, an exponent right after a dot (`1.e5`) or before a
  suffix (`1e5d`), that a block comment does not nest, that a lone carriage return ends a `//` comment and that U+000B,
  U+000C, U+0085, U+2028 and U+2029 do not (code after one of them inside a comment is read as comment text, where the
  same character between tokens is refused), the two escapes of a string literal and the reading of any other backslash
  in one as an ordinary character, the two escapes of a braced name, in `{...}` and in `${...}`, a bare `$name` whose
  name starts with an underscore, a rolling date that stands across several lines, and the refusal of a DataPrep v2
  join column whose name holds an opening brace and no closing brace. Reading an unclosed block comment as running to
  the end of the text, in every reader, is this library's own rule and not a reading of the grammar.
- BREAKING: expr: every reader of expression text skips comments, as the parser does, so a reference, a quote or a
  call name inside one is read by nobody: `ExpressionTokens.columnReferences`, `parameterReferences`,
  `maskStringLiterals` (which now returns the text with each comment blanked to spaces) and `renameReferences` (which
  leaves a comment as written), the DataPrep readers, the position helpers `codeIndex` and `quoteMayHaveShifted`, and
  the aggregate and parameter rules.
  `columnReferences('{a} /* {b} */')` was `['a', 'b']` in 1.0.0, whose parser accepted that text, and is now `['a']`. A
  block comment that is never closed runs to the end of the text, which the parser refuses with one diagnostic, so no
  reader takes a word of it for code. `parameterReferences` also reads the bare `$name` and `$aws:name` forms, in
  expressions only: CFQ-PARAMS-004 reads a title, a URL or an action's text for the braced `${name}` form alone,
  wherever it stands, so "Sales ($K)" counts as no read of a parameter, and `{"region": ${p}}` and `'${p}'` count as
  reads of `p`: plain text has no string literal or comment to hide one. A
  `Raw` whose text ends inside a `//` comment gets one line feed after it where a parent writes it (an operand, an
  argument, a list item, a sort key), so the comment cannot swallow what the parent writes next; rendered on its own, a
  `Raw` is its text.
- expr: a string literal reads two escapes, a backslash before a backslash (one backslash) and a backslash before the
  literal's own quote (that quote); this is the library's choice, not confirmed against the service. Any other backslash
  is an ordinary character, so `'C:\temp'` is the text
  `C:\temp`; 1.0.0 refused every other backslash. A literal that ends in a backslash writes it doubled: in `'C:\temp\'`
  the last quote is escaped, so the literal never closes, and the parser's message says so
  (`a backslash before ' escapes it; write 'a\\' for a literal ending in a backslash`). `Lit.strValue` writes a
  backslash as two, so a value that holds one is written instead of refused; a control character, U+2028, U+2029 and a
  lone surrogate are still refused.
- BREAKING: expr: a braced name runs to the first closing brace that no backslash escapes, and it reads two escapes: a
  backslash before a closing brace (that brace) and a backslash before a backslash (one backslash); these two are the
  library's choice, not confirmed against the service. So a name that ends
  in a backslash or holds two in a row writes them doubled: `{Path\}` was the column `Path\` in 1.0.0 and is now an
  unclosed reference; write `{Path\\}`. The parser's message for that spelling says so
  (`a backslash before } escapes it; write {a\\} for a name ending in a backslash`), and the DataPrep refusal of an
  expression text and the CFQ-PARAMS-003 report of a rolling date carry the same advice. A lone backslash inside a name
  is unchanged. An opening brace needs no escape
  and may stand in a name: `{a{b}` is the one reference `a{b`, where 1.0.0 refused it as an unclosed brace. `Field` and
  `Param` accept an opening brace as it is and a closing brace rendered escaped (`{a\}b}`), and write a backslash doubled
  only where a single one would be read as an escape. `ExpressionTokens.columnReferences`, `parameterReferences` and
  `renameReferences` read and write names with the escapes, so renaming to a name that holds a brace is allowed. A 1.0.0
  text with two backslashes in a row inside a reference now reads them as one (`{a\\b}` is the column `a\b`, where
  1.0.0 read `a\\b`), and a `MIN({column})` or `MAX({column})` rolling date reads its column the same way. A rolling
  date takes the parser's white space but no comment: a space, tab, carriage return and line feed separate its parts
  and are ignored between them, but they count inside a quoted period, so `truncDate(' MM', now())` is refused where
  1.0.0 ignored white space everywhere; a no-break space, which 1.0.0 accepted, is refused; a comment of either kind
  is refused, as in 1.0.0, and a block comment that is never closed is refused with the parser's own message
  (`Unterminated comment`) and its position.
  A DataPrep v2 join column whose name holds a brace or needs an escape is refused (CFQ-DATAPREP-005), because the ON
  clause is read back without escapes.
- expr: the parser refuses a plus sign in front of an operand with its own reason
  (`a unary plus is not supported; write the operand alone`). The type check says how to write the other reading of a
  `NOT` that a comparison reads as the leftmost operand of its left side, directly or through arithmetic
  (`NOT x + 1 > 0`), with the operator of that comparison (`NOT applies to its operand alone; write NOT (x = y)` for
  `NOT x = y`, `NOT (x <> y)` for `<>`, and so on for `<`, `<=`, `>` and `>=`). It says so when it refuses the `NOT`
  itself (`NOT {n} = 1` over a number) and when it refuses the comparison that the `NOT` now feeds (`NOT {flag} = 'x'`
  over a BOOLEAN flag: `Incompatible types in comparison: BOOLEAN = STRING`). A logical operator between the `NOT` and
  the comparison, a `NOT` on the right of the comparison (`1 = NOT x`) and a `NOT` under a minus sign (`-NOT x > 0`)
  get no hint.
- BREAKING: expr: the parser takes the case of a keyword from QuickSight's expression grammar, as the differences between this
  parser and the grammar were measured by a consumer of this library: a keyword is read in one case and never in a mix.
  `AND`, `OR`, `NOT`, `TRUE`, `FALSE` and `NULL`, and the bare words of a level, a period and a
  comparison mode, are read all in upper case or all in lower case; `ASC`, `DESC` and the date-part tokens are read in upper
  case only. Function names stay case-insensitive. A bare word that is one of these keywords in any other spelling is refused
  where it stands, whether it is an operand, a whole expression or a name before a parenthesis, and a column with such a name
  is written in braces: `{Null}`, `{Week}`, `{desc}`. Four sets of spellings read differently from 1.0.0, and no other
  spelling of these words does. (1) The lower-case spelling of 13 words was a field and is a keyword
  now: `pre_filter`, `pre_agg`, `post_agg_filter`, `year`, `quarter`, `month`, `week`, `day`, `hour`, `minute`, `seconds`,
  `case_sensitive` and `case_insensitive`. The tree holds the upper-case word, so `week` is the keyword `WEEK`; `sum(month)` is
  refused, as a keyword is no value, where it read a column named `month`; and a column named like one of these words is
  written in braces, `{month}`. (2) Every spelling of `ASC` and `DESC` but the upper-case one (7 and 15 spellings, among them
  `asc`, `desc`, `Asc` and `Desc`) was a sort direction after a list item, or a field as a bare word, and is refused now:
  `rank([{a} desc])` and a bare `desc` are syntax errors. (3) Every spelling of `AND`, `OR`, `NOT`, `TRUE`, `FALSE` and `NULL`
  that mixes upper and lower case (72 spellings: 6 of `AND`, 2 of `OR`, 6 of `NOT`, 14 of `TRUE`, 30 of `FALSE` and 14 of
  `NULL`) was an operator or a literal and is refused now: `And`, `aNd`, `ANd`, `anD`, `AnD`, `aND`; `Or`, `oR`; `Not`, `nOt`,
  `NOt`, `noT`, `NoT`, `nOT`; and the mixed spellings of the three literals. So `Not {a}`, `{a} And {b}`, `{a} And ({b})`,
  `Not({a})` and `{a} = True` are syntax errors, and `'x' And 'y'` is refused as a string literal next to a word. (4) A mixed
  spelling of the 13 words of set (1), such as `Week` or `Pre_agg`, and every spelling of a date-part token but the upper-case
  one (`YYYY`, `Q`, `MM`, `DD`, `WD`, `WK`, `HH`, `MI`, `SS` and `MS`), such as `mm`, was a field and is refused now. A bare
  upper-case `MM` is still read as a keyword; the date-part tokens are written quoted wherever a function takes one. A call
  shape keeps its own message in every spelling: a comma (`And(x, y)`, `Not(x, y)`), `And(x)` or `Or(x)` with no operand on its
  left, and `Not(x)` after an operand. A refusal at one of these words names the spellings that count, quoted, and the braced
  form of a column with that name: `{a} And {b}` is refused with
  `Unexpected 'And' at position 4: 'And' is a keyword only as 'AND' or 'and'; a column named And is written {And}`, and
  `rank([{a} desc])` with
  `Unexpected 'desc' at position 10: 'desc' is a keyword only as 'DESC', after an item of a list in square brackets; a column named desc is written {desc}`,
  which also tells the writer of `rank({a} desc)` that the sort key needs its brackets. A date-part token is written quoted
  wherever a function takes one, and a bare `MM` is refused by the validator too, so the refusal of a token in another spelling
  names the quoted form: `extract(mm, {d})` is refused with
  `Unexpected 'mm' at position 8: a date part is written quoted, 'MM'; a column named mm is written {mm}`. Beside a string literal the usual
  reason, a missing operator or comma or an unescaped quote, stands, and the note follows it only where the one-case
  spelling would pass: `'x' And 'y'` carries the note, and `'x' Not 'y'` does not, because `NOT` may not follow a literal in
  any case. `{a} > 0 Or not({b} = 1)` is refused at the `Or`. The rules that parse an expression see the change: CFQ-DATASET-006
  reports an ON clause with such a word, `{k} = Null` among them, as one that does not parse, CFQ-PARAMS-003 does the same for
  a MIN or MAX rolling date, CFQ-EXPR-020 and CFQ-EXPR-021 report such a calculated field or transform expression, and the
  DataPrep simulator refuses the text (CFQ-EXPR-000). CFQ-DATASET-006 also reports a keyword that stands as an ON operand,
  `{o_id} = month` or `{o_id} = MONTH`, with the braces hint of CFQ-EXPR-014: a lower-case `month` is a keyword now where it was
  a field at 1.0.0, and the rule takes key pairs from fields only, so it would have said nothing. A lower-case `month`, `week` or
  another of the 13 words is a keyword, so the expression validator refuses `sum(month)` as CFQ-EXPR-014, with a hint that names
  the schema's own column of that name as the schema writes it (`{month}`), and accepts `periodToDateSum({a}, {d}, month)`.
  CFQ-FORMAT-002, CFQ-FORMAT-003, CFQ-MEASURE-001 and CFQ-DATASET-003 read expression text without parsing it, so no
  spelling changes what they find. What the service makes of a bare word in a spelling the grammar does not take has not been
  confirmed: the case rule is the grammar's, and refusing the other spellings is this library's choice. A validator may refuse a
  text that the service accepts, as long as the refusal names the fix, and it may never
  silently change what an accepted text means, so this library refuses the word and names the braced form; the refusal
  changes if the service reads such a word differently. These texts are refused now, each with the message it draws (the
  position is the word's index in the text):
  - `coalesce({price}, Null)` in a DataPrep created column:
    `Unexpected 'Null' at position 18: 'Null' is a keyword only as 'NULL' or 'null'; a column named Null is written {Null} (at position 18 of the expression text)`
  - `{Flag} = True` in a calculated field (CFQ-EXPR-020 puts `calculated field 'F': ` before the message):
    `Unexpected 'True' at position 9: 'True' is a keyword only as 'TRUE' or 'true'; a column named True is written {True}`
  - `True` as a whole calculated field, with the same prefix:
    `Unexpected 'True' at position 0: 'True' is a keyword only as 'TRUE' or 'true'; a column named True is written {True}`
  - the ON clause `{k} = Null` (CFQ-DATASET-006):
    `ON clause does not parse: Unexpected 'Null' at position 6: 'Null' is a keyword only as 'NULL' or 'null'; a column named Null is written {Null} (at position 6 of the expression text)`
  - the ON clauses `{o_id} = month` and `{o_id} = MONTH` (CFQ-DATASET-006), where an operand outputs a column `month`:
    `ON clause reads the keyword MONTH where a column belongs (a column is written in braces: {month})`
  - `sumOver(sum({Sales}), [year, month])` and `rank([month DESC])` (CFQ-EXPR-014), over a schema that holds the columns `year`
    and `month`: `A keyword is not a value expression (a column is written in braces: {year})` at `$.args[1].items[0]`, and
    `A keyword is not a value expression (a column is written in braces: {month})` at `$.args[0].items[0].expr`.
  - `extract(mm, {Order Date})`, which 1.0.0 refused too, as CFQ-EXPR-007 (`Function 'extract' argument period must be a literal`),
    so the id and the message change:
    `Unexpected 'mm' at position 8: a date part is written quoted, 'MM'; a column named mm is written {mm}`
- BREAKING: CFQ-DATASET-006 reads the ON clause of a join as an expression. A clause the parser refuses (a block comment that
  is never closed, a chain such as `{a} = {b} = {c}`, a character the grammar refuses) is reported as
  `ON clause does not parse` with the parser's message and position, and its reads and key pairs are not judged; the rule
  passed such a clause before, and the service refuses it at creation. A key pair is now an `=` of two fields that the
  parsed clause reaches through AND only. A pair with parentheses around a side, which was missed, now counts, and a
  condition under OR, NOT, a call or another comparison, which was counted whenever its two references stood side by
  side, is no longer a join key.
- BREAKING: CFQ-PARAMS-003 reports a MIN or MAX rolling date that the parser refuses, with the parser's message and position,
  where it skipped the text and passed the definition: a no-break space between the name and its parenthesis, a block comment
  that is never closed, and the 1.0.0 spelling `MAX({Dept\})`.
- CFQ-DATASET-007 reports a cycle of created columns, two that read each other or one that reads itself, as a column that
  reads itself through the columns of its operation (`docs reading (MEAS-3)`: no request asked the service about a cycle),
  where it said the table does not carry the column at that point.
- docs/rules.md says which text spellings CFQ-PARAMS-001 and CFQ-PARAMS-004 count: a `<<$name>>` in a text must name a
  declared parameter, and a `${name}` in a text counts as a use for CFQ-PARAMS-004 only.
- CFQ-FORMAT-002 and CFQ-FORMAT-003 find the references of each aggregate call by position instead of counting U+0001
  marker characters, so a U+0001 that the expression itself holds no longer takes a reference's place, and they read a
  text made of many unclosed or nested calls in linear time.
- An expression tree built through the catalog refuses past 1,000 levels with a named error at construction, the parser's bound, instead of overflowing the stack in render or `toString`.
- A v3 FiltersStep refuses a ConditionExpression that is not a string with CFQ-DATAPREP-005 instead of shipping it unchecked.
- The assembly reader exposes the run sidecar (run nonce and file hashes) to TypeScript consumers; the concurrent-synth check itself is unchanged.
- Name and id lengths are counted in code points, as the service counts them; resource ids are
  checked against the per-type pattern; Theme snapshots its props at construction; App refuses an
  empty region or partition before the pattern check; a placeholder value must be a string; two
  permission principals that may name the same principal (one through a placeholder) are refused.
- The list argument of in() and its family is typed Expr (a Field or a calculated field is admitted,
  as the service does); the internal RulesDoc type is no longer exported; a function name is matched
  with an ASCII-only case fold, so a non-ASCII look-alike is an unknown function.
- ParameterRef defaults multiSelect to false as documented, whatever the parameter's value shape.
- BREAKING: `ParameterRef` refuses a name that no parameter declaration can hold, anything but letters and digits (the
  CFQ-PARAMS-002 pattern), when it is constructed. 1.0.0 built any name and refused only an empty one or one with a
  brace, and only when `expr()` or `param()` ran, so a name such as `Region_2` or `a-b` was built and rendered. The
  `Param` node and the parser still accept any non-empty name, so `$aws:user` parses.
- Finding messages never cut a quoted value inside a surrogate pair.
- The nesting walk behind CFQ-EXPR-004/005 memoizes each sibling calculated field's inner aggregate
  list per tree, so an expression naming a large sibling many times is checked in time linear in its
  own size.
- A chain of sibling calculated-field references deeper than 256 is refused as CFQ-EXPR-014
  (`Calculated fields nest deeper than 256 levels: ...`) instead of ending in a RangeError; the
  per-link cycle probe is O(1).
- expr: sibling calculated fields are walked under a 256-name chain cap and a 512-level walk cap, an
  expression's own levels are capped at 512 (`Expression nests deeper than 512 levels`), NOT over a
  numeric operand is refused, and a tree deep enough to end the stack is refused as CFQ-EXPR-014
  instead of throwing.
- NOT over a STRING, DATETIME or numeric operand is refused (CFQ-EXPR-014 / CFQ-DATAPREP-006); NOT
  over NULL or BOOLEAN types as BOOLEAN. MEAS-15 measured the numeric case: the service refuses it,
  and the type check follows the measurement.
- A pivot table refuses two field wells on one field id; a grid layout element outside the 36-column
  grid is refused; sheets emit only known visual members.
- DataPrep v2/v3: every step shape omits undefined members, drops a null in an optional member and
  refuses a null in a required member by the step's own check, and refuses an empty step id and a
  duplicate step id; two v3 steps with one Alias are refused by the builder's distinct-Alias rule
  (packages/core/src/dataprep/v3/aliases.ts); the service accepts such a recipe (MEAS-17), and
  whether the rule stays is open; the simulator refuses a join on a missing table
  (CFQ-DATAPREP-004) instead of throwing; join column names are rendered through Field; unpivot
  column ids are derived like every other id.
- A multi-dataset filter column name (FilterSpec.datasets values) and a KPI alias column are rendered
  through Field, so a name is written as a reference instead of being emitted as expression structure
  (a KPI alias over a column whose name holds a closing brace is written escaped, `{a\}b}`, and one that
  holds an opening brace is written as it is, `{a{b}`); validateFilterSpec refuses an empty or
  brace-bearing mapped column at spec entry, and `FilterBuilder.multiDatasetFilterTransforms`, which
  `CalcFields.fromDatasets` calls, now runs `validateFilterSpec` on each multi-dataset spec too, so a spec that the
  group and whole-dashboard entry points refuse (a mapped column that holds a brace, or a filter over two or more
  datasets with no title) is refused there as well.
- Filter controls are checked against the control types the service accepts per filter kind (MEAS-16
  requested); every filter kind emits DefaultFilterControlConfiguration through one path; a
  TIME_RANGE filter no longer accepts a parameter or a value; a filter spec cannot combine orGroup
  with control, parameter or visuals.
- Dashboard column maps include joined columns and dataset calculated fields; a parameter control is
  built only when both parameter and control are set; registered filter specs and toSpec() results
  are deep copies; FieldRef.suffixed() is idempotent and deprecated.
- A DataSet with a DataPrep v2 chain (LogicalTableMap) no longer writes an Id on its InputColumns,
  which the service refuses ("cannot have Id in legacy data preparation experience"); v3 bodies keep
  their ids. The documented quickstart deploys again. (The same holds for a DataSet with no chain.)
- Filter controls: a parameter on a NumericRange filter is refused (nothing bound it); a Slider needs
  rangeMin below rangeMax; a TimeRange filter's refusal names what the spec supports; a
  parameter-bound filter whose parameter has no control, no action that sets it and no default is
  refused instead of building a dashboard nothing drives.
- Changed: filter group and filter ids derived from a sheet key that holds `sheet_` after its start
  are regenerated (`x_sheet_a` now yields `x-sheet-a`); a deployed dashboard with such a key gets new
  filter ids on its next update.
- Changed: a filter that binds a `parameter`, or a range-end pair, that names only sheets a dashboard
  does not have is checked on that dashboard only against what its own datasets declare, and against
  any other declaration of its parameter there (another dataset's, the dashboard's own, or the
  builder's for a filter or a pair that reaches the dashboard) only when a calculated field of one of
  its own datasets reads it (for the multi-valued check, only against its own datasets: the one that
  declares the filter and each one that a multi-dataset filter maps), and it declares its parameter
  there only when something there reads it. A dashboard that 1.0.0 refused for such a filter builds
  now.
- Range-end pairs that several datasets declare on one column fold into one group, or are split into
  a group each by their `sheets`, only where the field of that name of every declaring dataset is
  DATETIME, or is a calculated, dataset calculated or dashboard field that declares no type. The
  field can be a column, a joined column, a calculated field, a dataset calculated field or a
  dashboard field of that dataset, found by its name and never by a friendly name. A pair's two ends
  are DATETIME parameters, which is why the field is checked. A pair that one dataset
  declares alone meets the same check in `FilterBuilder.filtersFromDatasets` and in the family
  builder's `buildDashboard`, which refuse it when its dataset holds no field of that name, or holds
  it with a declared type other than DATETIME. Pairs that do not pass are refused with the field
  types of their datasets and the change that builds, a DATETIME field of that name on every
  declaring dataset, named before any other change; the way of `sheets` of its own on each
  dataset's pair is offered only where every declaring dataset passes. A dataset beside the pairs
  that holds a field of that name and declares no pair on it is told the same pair where a pair
  takes the field, and a rename of the field only where a pair is refused on it. Pairs that bind one
  column and differ only in `sheets`, whether of several datasets, or of one dataset where their
  groups differ on the dashboard, keep a group of their
  own, under an id that carries their sheets and the identifier of their dataset
  (`order-date-sales-orders-group`). When such an id is another split pair's id, or the id of a
  group of another shape (a plain filter on order_date_sales beside a pair on order_date over
  ['sales'] of the identifier 'all'), the refusal names both and asks for another identifier or
  another sheet key; two pairs of one dataset whose sheet lists make one id (`['sheet_sales']` and
  `['sales']`, or `['sales_ops']` and `['sales', 'ops']`) are asked for sheets whose ids differ.
  Alike pairs of two datasets on one sheet, beside a third dataset's pair on another sheet, build a
  group each on a dashboard that has both sheets; on a dashboard that has only their sheet, the third
  dataset is one that the group would also filter, and the refusal says that it declares a pair
  scoped to other sheets. Where pairs that are alike but for their `sheets` are refused beside such a
  dataset, the advice is the two ways that build: the same `sheets` on every pair on the column,
  which folds them into one group over all of them, or `sheets` of its own on each dataset's pair
  (the public `planSharedPlainFilters`, which does not split, advises the first way alone); a pair
  that also differs in other members is named with them, and the advice is the same members and
  `sheets` on every pair. No refusal of declarations that are all pairs advises a multi-dataset
  filter, which a pair cannot be declared as; declarations of several datasets on one column that
  mix a pair with a filter that is not a pair differ, and are refused with the advice that filters
  get, which names a multi-dataset filter. `FilterBuilder.planSharedPlainFilters` keeps its three
  parameters and its result: it returns a plan, which cannot carry the split, so it refuses pairs
  that differ in `sheets` like any declarations that differ. `FilterBuilder.filterGroup` refuses a
  pair that applies on the dashboard when the column of that name among the `columns` it is given
  declares a type other than DATETIME, and reads those `columns` alone, so a name they do not hold
  is built, not refused.
- DataPrep rules follow the service as measured on 2026-11-03 (records MEAS-1 to MEAS-14, eight of
  them partial): a v2 projection may name the column that a later rename of a dropped column
  introduces; a v2 calculated column may read a column created later in the same operation; a v2
  join accepts a STRING left key against an INTEGER right key; the v2 cast table accepts every cast
  to STRING or DATETIME and refuses a DATETIME source cast to INTEGER or DECIMAL (six pairs keep the
  earlier table); names that differ only by letter case are two columns; a v3 join ON clause names
  source columns; v3 aggregate result types are filled in for COUNT, DISTINCT_COUNT, SUM, AVERAGE,
  MAX, MIN and LIST; the v3 FIXED cast sub type is refused; DataSetUsageConfiguration and
  FieldFolders are accepted beside a DataPrepConfiguration; a window call over a partitioned
  aggregate is refused at every level.
- Fixed: the data-prep simulator refuses a rename onto a name a projection kept pending when that
  name is already in the schema, and a later projection drops pending names it leaves out, so the
  simulated schema matches the one the service builds.
- A whole CDK token is accepted as the app region or partition (a token mixed with literal text is
  refused); ARN comparison reads dynamic references in every slot with one parser, so a same-dataset
  ARN with a {{resolve:...}} region is no longer a conflict and a token-partition principal beside
  its literal twin is a duplicate.
- Concurrent synths into one outdir are detected: each run writes a manifest.run.json sidecar with
  the hash of every file it wrote, and the reader refuses an assembly whose files do not match their
  run; Manifest.complete is part of the public struct; the outdir refusal covers every spelling of a
  filesystem root, drive roots included; the assembly reader's ordering and cycle detection are
  O(n log n).
- `DataPrepV2.fromJson` refuses a `ProjectedColumns` or `StringStaticValues` value that is not an
  array, a non-map `NewDefaultValues`, and a malformed member, with `CFQ-DATAPREP-005` instead of a
  TypeError or a silent one-character-per-column misparse.
- The expression type-inference exposes a module-internal batch scope so one tool call types each
  sibling calculated field once (no jsii surface change).
- A joined column keeps its declared aggregation semantic, so `sum()` over a joined RATE column is
  refused instead of shipping silently.
- `DataPrepStepError` is exported from the package root and so is present in every language binding;
  `DataPrepV2Builder` step methods throw it, naming the step index, step kind and rule id, instead
  of an internal error type. It declares no base class (jsii refuses a public class that extends
  `Error`) and is an `Error` at run time through its prototype; the constructor takes the optional
  step kind last. Its message text for a v2 builder refusal changes shape, and it is no longer an
  `instanceof CfqError`.
- BREAKING: CFQ-DATASET-004 reports a string that starts a `${cfq:dataset:` placeholder and has no
  closing brace, at the string's path, as docs/limitations.md says it does; the rule passed such a
  string before, and every rendering refused it. Its summary in docs/rules.md says so.
- A request or a template that still carries a dataset placeholder is refused with a message that
  quotes the placeholder, or the text from an opening that has no closing brace, cut at 200
  characters and shown as `<redacted>` at or below a `Credentials` member, as rule findings quote
  values; each key and string is read on its own.
- The refusal's messages change, for code that matches on them. A placeholder that names no bound
  dataset is refused as `<construct path>: <rendering> still carries the dataset placeholder
<placeholder>; "<identifier>" is not an identifier this resource binds to a DataSet in the app
and no real ARN was given (rule CFQ-DATASET-004 reports it at synth), at <pointer>`, and text
  that starts a placeholder with no closing brace as `<construct path>: <rendering> still carries
<text>, which starts a dataset placeholder with no closing brace (rule CFQ-DATASET-004 reports
it at synth), at <pointer>`. For text in a key, both messages leave out the rule and end with
  `, in the key at <pointer>`; a key at or below `Credentials` reads `<redacted>` in that pointer.
- CFQ-DATASET-004 and that refusal read a string made of many `${cfq:dataset:` openings in time
  linear in its length.
- A resource id made of many `${Token[` openings is checked in time linear in its length, with the
  same results as before.
- Principal comparison (knownFieldsAgree and mayNameSamePrincipal) reads an arn made of many `{{`
  or `${` openings in linear time, with the same results as before.
- isRefusedOutdir reads a path that ends in a long run of separators in linear time, with the same
  results as before.
- The rules table doubles each backslash in a summary before it escapes pipes, so a backslash
  before a pipe cannot end the cell early.

### @cfq/cdk

- `QuickSightFlow` adapts a core `Flow` as `AWS::QuickSight::Flow`, and `QuickSightStack` creates it for `ResourceType.FLOW`. `cfn` is a raw-properties `CfnResource` of type `AWS::QuickSight::Flow` and not the typed `CfnFlow` that `aws-cdk-lib` 2.278.0 ships, because the constructor of `CfnFlow` throws on a `flowDefinition` that is `null`, and a flow whose document is `null` has to reach the synth, where it is refused at its path like every other `null` in the document. The template carries core's properties as written, `FlowDefinition` as the document was given and `Permissions` included, and no `FlowId`, which the service assigns. aws-cdk-lib's token resolver does not carry every document as given, and `docs/limitations.md` lists how: it leaves out a `__proto__` key and reads token-shaped text such as `${Token[...]}` as a token. The adapter copies core's properties and runs no generated validator of its own, so it runs the schema rule over the core flow, through the app's rule set as `QuickSightApp.synth()` does, when the CDK app synthesizes: a `null` in the document fails the synth at the path of the `null`, where CloudFormation would refuse it at deploy.
- `QuickSightSpace` adapts a core `Space` as `AWS::QuickSight::Space`, and `QuickSightStack` creates it for `ResourceType.SPACE`. The adapter is a raw-properties `CfnSpace`, like `QuickSightTopic`, and `cfn` is that typed L1: the template carries core's properties as written, `Resources`, `Permissions` and `Tags` included, and the ARNs of the resources it binds are rewritten to `Fn::GetAtt` with a `DependsOn`. A `Resources` arn written by hand that names a DataSet, a Dashboard, a Topic or a TopicV2 of the app, or a path below one (`<arn>/version/2`), is refused when the adapter is built, with the space's path, `resources[<i>].resourceArn` and the remedy ``use `resource:` for an in-app <kind>``, and no node is left in the stack: a hand-written arn adds no `DependsOn`, so CloudFormation could create the space beside the resource it names, and `QuickSightStack` never calls `synth()`, where core makes the same refusal. The judgment is the core `Space`'s own (an underscore-prefixed internal method that jsii leaves out of the assembly), not a second one: it reads every entry, skips an entry bound with `resource:`, reads the segment of the declared `resourceType` only, judges an app that lacks its account or its region by the id alone (a comparison of rendered arns never matched there, because the dashboard's own arn holds `{{region}}` or `{{account}}`, or both), names a TopicV2 "Topic" as core does, and, when the adapter is built, throws core's `InAppDataSetArnError`. It runs again as a node validation when the CDK app synthesizes, so a resource built after the adapter is caught too; a validation returns messages and not errors, so there the error is CDK's validation error (`Validation failed with the following errors`, then the construct path and core's text), and core's error class is the construction-time one. A Space-typed resource that is not a core `Space` is refused, because it has no such check to run, and the message names a `@cfq/core` that does not match this `@cfq/cdk` as one possible cause: the check is an internal member of `Space` that `@cfq/cdk` calls, and its peer range allows any `@cfq/core` 1.x.
- `QuickSightTopicV2` adapts a core `TopicV2` as `AWS::QuickSight::TopicV2`, and `QuickSightStack` creates it for `ResourceType.TOPIC_V2`. The adapter is a raw-properties `CfnTopicV2`, like `QuickSightTopic`, and `cfn` is that typed L1: the template carries core's properties as written, `DataSetRelations`, `CustomInstructions`, `FolderArns` and `Permissions` included, and the ARNs of the data sets it binds are rewritten to `Fn::GetAtt` with a `DependsOn`, inside `DataSets` and `DataSetRelations` alike. `QuickSightStack` refuses two resources that would write one AWS resource (a Topic and a TopicV2 with one `resourceId`, two resources of one type other than refresh schedules with one, or two refresh schedules of one data set with one ScheduleId) before it adapts anything, by calling the rule `QuickSightApp.synth()` calls (`duplicateResourceIdText` of `@cfq/core/assembly`) and wording the refusal as `synth()` does, because a stack never calls `synth()`; two schedules with one ScheduleId on different data sets are two resources and are not refused; the rule findings of `validate()` (which `cfq validate` also reports) and the in-app arn check for a hand-written `dataSetArn` or `dataSetId` are not made by a stack, and the CDK README and docs/limitations.md say so.
- BREAKING: the peer ranges of `@cfq/cdk` move from `^2.156.0` and `^10.0.0` to `^2.278.0` and
  `^10.5.0`, and the `constructs` peer range of `@cfq/core` and `@cfq/cli` moves from `^10.0.0` to
  `^10.5.0`, so consumers must move to versions inside the new ranges. The minimum supported
  `aws-cdk-lib` is now 2.278.0 and the minimum supported `constructs` is now 10.5.0, the lowest
  version that `aws-cdk-lib` 2.278.0 accepts as its `constructs` peer. The six advisories that
  were open against the old floor, 2.156.0, are each fixed in a release before 2.278.0:
  GHSA-v4mq-x674-ff73 in 2.177.0, GHSA-qq4x-c6h6-rfxh in 2.187.0, GHSA-5pq3-h73f-66hr in 2.189.0,
  GHSA-999r-qq7v-r334 in 2.246.0, GHSA-464c-974j-9xm6 in 2.253.0 and GHSA-vcrf-j523-4mrf in
  2.260.0. `aws-cdk-lib` also ships its own copy of minimatch inside the package, and the
  `minimatch` resolution in package.json (`^11.0.8`) does not move that copy. Every release from
  2.260.0 through 2.277.0 bundles a minimatch from the 10.x line, and every 10.x release is inside
  the ranges of GHSA-g3hv-75wg-m249 (fixed in 11.0.1) and GHSA-c859-jr93-m5j4 (fixed in 11.0.8).
  2.278.0 is the first release that bundles minimatch 11 (11.0.9), so it is the lowest floor that
  clears all eight advisories.
- Peer dependency on `aws-cdk-lib` `^2.278.0`.
- Peer dependency on `constructs` `^10.5.0`, also declared by `@cfq/core` and `@cfq/cli`.
- Placeholders are substituted in one pass (a value is never rescanned for later placeholders); a
  bare or `${name}` placeholder key must match `^[a-z][a-z0-9_]*$`; leftover-placeholder detection
  reports only the placeholder shape, so a CloudFormation `${AWS::Region}` or a capitalized
  parameter reference is no longer reported; a dashboard definition without Name is refused at
  synth; an embedded dataset placeholder inside a longer string is emitted as a Fn::Join; the unused
  `findDataSet` lookup is removed from the internal registry.
- Console URLs are filled in one pass, as core does.

### @cfq/cli

- A flow is not plannable (`plannable: false` on its row of `RESOURCE_OPS`), and the code that decides a step, reads a plan file or executes a step refuses the type by that flag, whatever a request holds: `cfq plan` refuses a `Flow` entry with its construct path and the reason before the first QuickSight call, `cfq apply` refuses a plan file that holds a flow step when it reads the file, before any step runs, and `decideSteps` and `executeStep` refuse the type too. The service assigns a flow its `FlowId` when CreateFlow answers, so no request `cfq` synthesizes carries one, and without an id a plan could not tell a flow that exists from one that does not and would create another on every apply; a body that did carry a `FlowId` would still send CreateFlow, which takes none, and create a flow on every apply. Keep a Flow in an app of its own, and create it with CreateFlow or deploy its template. `cfq plan` refuses the whole assembly and does not skip the flow with a note: a plan that left the flow out would read as the plan of the whole app, and a script that checks only the exit status would apply it with the flow neither created nor updated. `cfq validate` reads a flow like any other resource. The operation table gains the `create-flow`, `update-flow` and `update-flow-permissions` rows (UpdateFlow projects `Name`, `Description` and `FlowDefinition`; the service's own `ClientToken` is not written), and `cfq` describes no flow, since it holds no id to ask about.
- `cfq plan` and `cfq apply` handle a `Space` resource: create-space and update-space send CreateSpace and UpdateSpace (the update projects `Name` and `Description` from the create request, which holds nothing else), the grant step sends UpdateSpacePermissions after a create because CreateSpace takes no Permissions, and the existence read is DescribeSpace. The Space responses spell their arn `spaceArn`, which the applier now reads. A space's resources are sent after the create or the update, before the grants: `update-space-resources` sends UpdateSpaceResources (the AWS CLI's `update-space-resources`) with `AddResources` only, built from the `Resources` of the template with their arns resolved like every other body's. For a space that exists, `cfq plan` reads ListSpaceResources (one call) and adds only the resources the space does not hold yet, so a re-plan that adds nothing has no resources step. Besides the `DescribeSpace` every space gets, a plan calls `quicksight:ListSpaceResources`, and only against an existing space that declares resources; applying needs `quicksight:UpdateSpaceResources`, for an existing space and for a new one with resources. ListSpaceResources has no page token in the SDK's request or response types (`@aws-sdk/client-quicksight` 3.1157.0, `ListSpaceResourcesRequest` and `ListSpaceResourcesResponse`), so one call reads the list. A template that holds no resource or two, a resource that is not an `AWS::QuickSight::Space`, or a resource with no `Properties` object, is refused with the file and what it holds (the count, or the type found), where it would otherwise read as a space with nothing to attach; a request with no `AddResources` array is refused where it would read as nothing missing. UpdateSpaceResources lists the operations the service refused in `FailedResourceOperations` of its response, so the step reads that list and fails when it is not empty, naming each resource, its arn and the service's message; the steps after it are skipped, as after any failed step. Nothing removes a resource: one dropped from the construct stays attached. The tags are not sent, because CreateSpace and UpdateSpace take none and the TagResource page lists no space among the resources it tags, so a plan for a space whose template carries tags prints a note on the space's first step (`cfq apply will not send the tags (<keys>): ...`), and the template is the tags' one writer.
- `cfq plan` and `cfq apply` handle a `TopicV2` resource: create-topic-v2 and update-topic-v2 send CreateTopicV2 and UpdateTopicV2 (the update projects `Topic` and `CustomInstructions` from the create request), the grant step sends UpdateTopicPermissionsV2 after a create because CreateTopicV2 takes no Permissions, and the existence read is DescribeTopicV2. The plan label of the grant step is `update-topic-permissions-v2`, the AWS CLI's name for UpdateTopicPermissionsV2 and not the suffix form the other types derive, so a step of the `--emit-inputs` runbook runs as written with `aws quicksight update-topic-permissions-v2 --cli-input-json file://<file>`. When DescribeTopicV2 finds no topic for an id, `cfq plan` also asks DescribeTopic for it, and the reverse for a Topic, and refuses with the clash named, because a Topic and a TopicV2 write one arn and the create would otherwise fail at apply after earlier steps had changed AWS. The second call needs no permission beyond the first, because the Service Authorization Reference maps DescribeTopic and DescribeTopicV2 to one action, `quicksight:DescribeTopic`; a failure of it is refused as the check (`checking that no TopicV2 holds TopicId "<id>" failed at describe-topic-v2: ...`), and `cfq plan` makes two describe calls for a new Topic or TopicV2. The update step of a TopicV2 carries a note, printed in brackets by `cfq plan` and after the step's `ok` by `cfq apply`, and carried by `StepResult.note` and `StepSummary.note` into the step's row of the result file and of the MCP `apply` tool: PublishOption is not sent, and whether the update is published is not measured. An update whose request body carries PublishOption itself, from a plan edited by hand or a library caller of `executeStep`, carries no note.
- `cfq plan` now stops on a new `Topic` in a region or partition where `DescribeTopicV2` is not offered; 1.0.0 planned it there. A Topic and a TopicV2 write one arn, so when `DescribeTopic` finds no Topic for an id, `cfq plan` asks `DescribeTopicV2` whether a TopicV2 holds the id, and only a not-found answer means none does. Any other error of that call, from a region that does not offer it or from a call that fails for another reason, stops the plan with `checking that no TopicV2 holds TopicId "<id>" failed at describe-topic-v2: ...`: what such a region answers is not measured, and a guess of absent would let the create fail at apply after earlier steps had changed AWS. A Topic that already exists is not affected: the second call runs only when the first finds none.
- The `@aws-sdk/client-quicksight` range moves from `^3.600.0` to `^3.1101.0`. The CLI now imports the TopicV2 commands, and the published client has CreateTopicV2, UpdateTopicV2, DescribeTopicV2 and UpdateTopicPermissionsV2 from 3.1101.0 on (3.1100.0 has none of them), so a copy of the client below 3.1101.0, which the old range admitted, cannot compile the CLI. The lockfile keeps 3.1157.0.
- `cfq plan --emit-inputs` checks every step before it removes or writes a file, so a refused plan leaves the directory as the earlier run left it. In 1.0.0 a step was checked when its file was written, after the earlier run's files were removed, so a refusal left the directory with part of the new run. The checks are the two of 1.0.0, a step with no request body and a publish step that does not directly follow its update, and a new one, a step with an unknown operation, whether or not the step waits. The README it writes now also says, under its table, the note of a step that has one, in the words `cfq apply` prints after that step's `ok` (the update of a TopicV2 does not send PublishOption, and whether that publishes the topic is not measured); a step whose body carries PublishOption itself has none.
- BREAKING: the `constructs` peer range moves from `^10.0.0` to `^10.5.0`. The `@cfq/cdk` section
  has the reason.
- cfq synth decides assembly freshness by the run sidecar's per-run nonce instead of a one-second mtime window; the mtime check remains only as the fallback for apps on a core that predates the sidecar.
- `cfq import` emits a map key named `__proto__` as a computed own member, so the generated source carries the key as data instead of silently setting the literal's prototype.
- Reading an assembly compares every file the CLI reads against the hash the run sidecar recorded, so a file swapped between the manifest check and the read is refused as a concurrent synth instead of being consumed.
- The placeholder walk, the apply-result redaction, the import case conversion and the definition
  copy keep a key named `__proto__` as an own data member (the core convention), and the derived
  update and permissions bodies read create members as own properties only, so a cli-input with such
  a key can no longer carry a Definition or Permissions into the update and permissions steps while
  hiding them from the create body.
- cfq synth refuses an app that replaces cfq.out instead of writing into it (directory identity is
  checked before and after the run); a new --timeout <seconds> flag kills a hanging app and reports
  it as a timeout.
- `cfq plan` prints the plan file's sha256 and `cfq apply` accepts `--plan-sha256`, matching the MCP
  apply tool's byte pin; the digest alone is an unkeyed integrity check.
- `cfq plan` fills `${cfq:...}` placeholders in linear time, also in a text made of many unclosed
  `${cfq:` openings, with the same replacements and refusals as before.

### @cfq/mcp

- --out-root refuses a filesystem root, and file output holds the confined directory open by handle for the write (openat-style through /proc/self/fd on Linux; identity re-checked around the write elsewhere), closing the window in which a path component could be swapped for a symlink.
- Every tool refuses an argument object over 5 MiB of JSON before it runs (InputTooLargeError naming
  the tool; the per-field caps are folded into this one gate); an expression text over 250,000 bytes
  is ExpressionTooLargeError; infer_types takes at most 1,000 expressions per call.
- render_formula renders in a worker thread bounded by RENDER_TIMEOUT_MS (2 s) and returns a finding on
  timeout; an oversize page is measured inside the worker.
- render_formula and import_dashboard write files only under the directory given by the new
  `--formula-out-root` server flag (renamed `--out-root`) (OutDirError otherwise); import_dashboard
  returns a source over 64 KiB as a file, not inline.
- import_dashboard takes `inline: true` to return a large source without a file root, up to a hard
  ceiling of 4 MiB; the render worker has a memory limit and a per-server concurrency bound (2 at
  once; later calls queue, up to 4, inside the call's time budget, and a call past the queue bound
  is a RenderBusyError); the render timer starts once the worker is ready.
- BREAKING: the file-output flag `--formula-out-root` is `--out-root` and
  `ServerOptions.formulaOutRoot` is `outRoot`; the old spellings are refused with a usage error
  (exit 64 on the CLI; a UsageError from buildServer), and `--out-root` governs import_dashboard
  too.
- check_expression and infer_types stop with a named error when a call passes 10 s of wall time,
  instead of working without bound.

### @cfq/widgets

- The vendored KaTeX moves from 0.16.33 to 0.18.2, the first version that fixes GHSA-238p-pmpm-9mq7,
  and that advisory's acknowledgement leaves tools/osv-scanner.toml. KaTeX 0.18 renames its internal
  CSS classes with a `katex-` prefix; the classes the widget page styles and queries (`katex`,
  `colorbox`, `boxpad`) are unchanged, so the page works as it is, while a consumer's custom styles
  that reach other KaTeX internals must move to the prefixed names. The vendor pin,
  assets/vendor-manifest.json and THIRD-PARTY-LICENSES move with the version.
- LineageMarkdown escapes raw HTML and entity references in table cells (backslash-escaped < and &), so a dataset or dashboard name renders as text instead of markup.
- LineageMarkdown escapes a backslash before a pipe by parity (a plain cell makes every backslash
  literal first), so a name holding `\|` can no longer split a table row; inside a code span an odd
  run of backslashes before a pipe renders one backslash short, a GFM limit.
- The lineage viewer caps the inflated payload (256 KiB) and the lane, step, dashboard, topic and
  dataset counts, and requires string labels and layers, so a crafted 2,041-character link can no
  longer freeze the tab; the page's CSP hash and staged name change.
- prepareLatex's `\chipref` and `\text` scans are linear on unclosed openers; the widget page's CSP
  hash and staged name change.
- SwimlanePayload.budget()/url() now refuse a CDK token viewer URL whose literal text is not an https
  URL that reads back unchanged (the check used to run only for fully literal URLs); a token URL with
  no path after the host is refused too.
- inlineScripts, externalScripts and inlineStyles read a tag name as an HTML tokenizer does: the
  name must be followed by HTML whitespace, `/` or `>`, so `</script >` and `</script foo="bar">`
  end an element and `<script-loader>` and `<style-guide>` no longer open one. For example,
  `inlineScripts('<script>a</script <b><script>b</script>')` now returns `['a', 'b']`, where it
  returned `['a</script <b><script>b']`. The staged pages hold only plain tags, so their hashes and
  staged names do not change.

### @cfq/nx-plugin

- New package: Nx generators for a workspace that uses `@cfq/core` and `@cfq/cdk`. No release attaches
  the plugin tarball yet, so install it from a checkout of this repository, as the package README
  describes. It runs on Nx 23, 24 and 25. `dashboard` writes a starter program and a jest test for one
  dashboard, and never overwrites a file.
- `init` adds `@cfq/core` and `@cfq/cdk` to a project (`--withCdk=false` leaves out `@cfq/cdk`). The
  entries are the URLs of the Release assets of the version that `--version` names or, with
  `--checkout=<absolute path>`, `file:` entries for the tarballs that a checkout built, which keeps the
  packages on the same source as the plugin. `init` refuses a run with neither option, because no
  release attaches the plugin yet and the version of the plugin names no release that holds the
  packages it was built with; a checkout whose tarballs are not built or whose dashboard templates are
  not the plugin's; and a checkout given together with `--version`.
- `init` writes the project's own package.json only where the workspace's package manager installs it
  as a member: the `packages` list of pnpm-workspace.yaml for pnpm, the `workspaces` field of
  package.json for npm, yarn and bun, and only the one of the two that belongs to the package manager
  that `cli.packageManager` of nx.json pins or, without a pin, that the workspace's lockfile names. In
  every other case it writes the workspace package.json. One log line names the file and the reason.
- `init` adds no peer dependencies. It warns about a missing `constructs` or `aws-cdk-lib`, about an
  entry of the nearest package.json that allows versions below the floor of the range (every such
  entry of that file, so the range is a floor check), and about an entry that it could not compare
  with the range, such as a URL, a tag or a `workspace:` spec. The ranges are the ones in the source
  the plugin was built from, and each warning says so.
- With `--withCdk=false`, `init` leaves an existing `@cfq/cdk` entry as it is and warns when it is on
  another release than the run. When the project's own package.json is the file it writes and lists no
  `@cfq/cdk`, it also warns about `@cfq/core` and `@cfq/cdk` entries of the workspace package.json that
  are not on the release of the run. It does not write that file, and the warning says to edit or
  remove the entries there.

### ORM adapters

- The prisma, typeorm and drizzle adapters list unknown override keys in UTF-16 code-unit order,
  and prisma reads overrides by their own entries only, so a column named constructor, toString or
  `__proto__` takes its type from the type map.
- cfq-jpa no longer ships Hibernate ORM: hibernate-core is a provided-scope dependency your
  application supplies (6.2 or later).
- BREAKING: the multi-table override maps of cfq-jpa (fromHibernateMetadata, fromEntityManagerFactory)
  and Cfq.EfCore (FromModel) are keyed `<schema>.<table>` wherever the table's effective schema is
  named (an explicit schema, hibernate.default_schema, EF's default schema), as cfq-sqlalchemy
  already keys MetaData.schema tables; a bare key for such a table is refused as unknown, and a bare
  key names only a table with no schema. One JSON-column rule: a column the ORM itself types as JSON
  maps to JSON (ent field.JSON, GORM GormDataType() answering json, Hibernate JSON JDBC types and the
  metamodel JSON type code, EF primitive collections on providers that store them as JSON text; a
  native array column is refused and points at the overrides map); JSON spelled only as DDL text on a
  string stays STRING. Cfq.EfCore lists unknown column keys in ordinal order; one canonical column
  order helper contract in every language; cfq-ent refuses two fields stored in one column, naming
  both; cfq-gorm names the Go kind, not the serial word, when the kind caused a refusal under an
  allowlisted dialect.
- The TypeORM adapter refuses the `unsigned big int` column type unconditionally; it previously
  mapped to the signed 64-bit INTEGER unless the `unsigned` flag was also set.

### scripts

- release-check.sh scans history with the generic pass and over every tag and branch; the account-id
  shapes cover hyphenated spellings, region and id pairs and amazonaws.com host labels; the path
  grammar admits colons; skipped binaries are listed with their digests; gov and cn regions are
  recognized.
- The project-term pass of release-check.sh reads `git log` with the ids on commit, Merge and
  index lines blanked, so a short term spelled only with hex digits, in either case, no longer
  matches an id by chance.

### smoke

- The smoke comparator keeps a key named `__proto__` as an own member, and `smoke:all` runs the five
  smoke programs and the comparator.
- The Python, Go, Java and .NET smoke programs match the TypeScript output discipline: stale outputs
  are removed first, the error probe runs before anything is written, and a failed run leaves no
  definition.json behind.
- The Python smoke program probes whether a thrown DataPrepStepError is catchable as the exported class and records the answer beside the error-name probe.

### tools/parity

- The comparator compares intrinsics structurally (no collapse), renders ignored array elements and
  missing members distinctly, refuses nested fixture directories and output names outside
  [A-Za-z0-9._-].

## 1.0.0: initial public tree

The release is a GitHub Release of the tag `v1.0.0`, with every language's build artifacts attached
and a `SHA256SUMS` file beside them. Customers pin the tag to install from it, and no registry
release exists.

### @cfq/core

- Generated definition model for the `AWS::QuickSight::*` resources, with enums.
- `QuickSightApp` and the resource constructs (`DataSource`, `DataSet`, `Analysis`, `Dashboard`,
  `Theme`, `Topic`, `Folder`, `RefreshSchedule`), `Permissions` and `QuickSightActions`.
- Synthesis to a cloud assembly: one `--cli-input-json` body and one CloudFormation template per
  resource, plus a manifest with the dependency order.
- Calculated-field expression DSL: `Fn` builders for the documented functions, `Expressions.parse`,
  type inference and the `CFQ-EXPR` rules.
- DataPrep v2 and v3 step builders with an offline simulator that refuses what it cannot simulate
  (`DataPrepRefusal`).
- Dashboard builders and visual classes.
- Rule engine (`RuleEngine.standard()`, `withPlugin`) and the generated rule table in
  [docs/rules.md](docs/rules.md).
- `FormulaFile`, the formula file-name and serialization rules, exported from the package root and
  so part of every language binding; `@cfq/core/formula` is a TypeScript subpath for the same class.
- TypeScript-only subpaths `@cfq/core/errors` and `@cfq/core/assembly`, outside the jsii assembly.

### @cfq/cdk

- `QuickSight*` constructs that emit the matching `Cfn*` resources, and `QuickSightStack` for a
  whole `QuickSightApp`.
- `StaticAssets` for the KaTeX and lineage pages and per-dashboard formula files, behind S3 and
  CloudFront.
- `Placeholders`, `CdkConstants` and cdk-nag guidance in
  [packages/cdk/docs/cdk-nag.md](packages/cdk/docs/cdk-nag.md).
- Peer dependency on `aws-cdk-lib` `^2.156.0`.
- Peer dependency on `constructs` `^10.0.0`, also declared by `@cfq/core` and `@cfq/cli`.

### @cfq/cli

- The `cfq` binary with `synth`, `plan`, `apply`, `import` and `validate`.
- Plan files with inlined request bodies and a whole-plan digest; `apply` checks the caller's
  identity and never deletes a resource.
- Library exports and the SDK-free `@cfq/cli/paths` subpath.

### @cfq/mcp

- The `cfq-mcp` stdio server with offline validation, expression checking, DataPrep simulation,
  plan building, dashboard import, lineage tools and an opt-in `apply`.

### @cfq/widgets

- The KaTeX widget page and the lineage viewer page for a QuickSight custom-content visual, and the
  emitters that stage them.

### ORM adapters

- TypeScript: `@cfq/adapter-prisma`, `@cfq/adapter-drizzle`, `@cfq/adapter-typeorm`, with
  `@cfq/adapter-common`.
- Python: `cfq-sqlalchemy`.
- Java: `cfq-jpa`.
- .NET: `Cfq.EfCore`.
- Go: `cfqgorm`, `cfqent` and `cfqwire`.
