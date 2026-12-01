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

- CI also runs on GitHub Actions: ci.yml covers the build, lint and unit tests, the drift and
  schema checks, jsii packaging, the dependency audit, secret scan, scrub and SAST jobs, cfn-lint,
  the .NET target gate, the Python adapter, the five language smoke jobs with their comparison and
  the browser widgets test, and ends in a ci-gate job that fails unless every other job succeeded.
  On the weekly schedule, which starts only the scanners, the jobs skipped on purpose pass the gate.
  The TypeScript, Java, .NET and Go adapter jobs run only in the GitLab pipeline for now.
  test/github-actions.test.ts pins the action, image, permission, secret and install rules of both
  workflow files.
- release.yml makes a release from a `v*` tag, or from a manual dispatch of a tag: it builds the
  packages and the wheel and sdist of the Python adapter `cfq-sqlalchemy`, creates the GitHub
  Release as a draft, attaches the assets and `SHA256SUMS`, and publishes the Release. The Release
  waits for a required reviewer of the `release` environment, and the workflow stops before the
  build when that environment has no required reviewer. The tag's commit must have a ci-gate
  check run that succeeded, and at least one such check run must come from a push of ci.yml to the
  default branch. A scheduled run, or a job of that name in another workflow file, counts for
  nothing and cannot satisfy the check, but a ci-gate run of any event that failed on the same
  commit still stops the release, however old that run is, and the message names the way on: re-run
  it within the 30 days that GitHub allows, or tag a later commit. The commit that v1.0.0 names,
  which predates ci.yml, is exempt.
  A draft Release that holds a file the build did not stage is not published. Every draft the run
  publishes, whether it uploaded the files or found them attached already, gets the run's own tag,
  title and notes. The Release is found once among the releases of the repository, and every read
  after that and the edit that publishes it name it by its id; a second release of the tag stops
  the job. Just before the edit the tag and the draft are read again, and every attached file must
  be the staged one by name, size and the sha256 that GitHub reports for it, `SHA256SUMS`
  included, so a file swapped for another of the same name and size is not published and locked.
  The published Release is read back, compared again and must be reported as immutable (GitHub is
  asked up to five times). A Release that was published without immutability stays mutable when
  the setting is switched on later, so a re-run fails on it too, and RELEASE.md gives the way out.
  The Python adapter is built in a job of its own, on its own runner, so nothing its build runs
  shares a machine or a directory with the jsii build or with the staging. A third job merges the
  two artifacts and writes `SHA256SUMS`; it runs no code from either build, and it checks each
  artifact against the digests that the job which made it handed on as its output, so a file that
  was replaced, added or lost in the artifact store stops the release. The adapter's build backend
  and its dependencies are pinned to file hashes in `tools/adapter-build-constraints.txt`, which uv
  requires. The file is taken from the commit the workflow runs from, so the commit that `v1.0.0`
  names, which predates it, is built too. Every change builds the adapter with the same command in
  the `adapter-python` job of both CI files, so a constraints file that has gone stale fails there
  and not when a release is cut. The adapter's version must be the tag's. The workflow
  reads JSON with node and gh, not jq, and puts the digest of `SHA256SUMS` in its log and on the
  summary of the run before it asks about immutability. Customers pin a release
  tag and install its assets; no package registry is published to from CI, and npm, Maven Central,
  NuGet and Go stay owner-run.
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
  not inside the unit tests, and its four advisory exemptions (aws-cdk-lib, deepmerge, katex, yaml)
  are pinned by name and expiry; each dependency resolution names the advisory it answers.
- Distribution is a GitHub Release of each tag with every language's build artifacts attached, and
  the wheel and sdist of the Python adapter `cfq-sqlalchemy`; customers pin the tag in the asset
  URL, and publishing to npm, Maven Central and NuGet is documented as a later, owner-gated step.
  docs/install.md gains an install-from-release section per language, with the tag-pinned wheel
  URLs for Python, the adapter's included, each pinned to its digest in `SHA256SUMS`. Every Python
  command names the core wheel as well, so that a dependency on `cfq-core` is met from the Release
  and never looked up by name on PyPI, where this project publishes nothing. The Python install
  from a checkout names the local core wheel in the same command as the wheel that needs it, with
  no `--find-links` lookup. The page also tells the reader to confirm that GitHub reports the
  Release as immutable (`gh api ... --jq .immutable`; immutability applies only to the Releases
  published after the setting was on) and to record the digest-pinned wheel lines in a requirements
  file of their own, because the digest comes from the same Release as the wheel. The checksum
  command in the page, in RELEASE.md and in the notes of each Release is
  `sha256sum -c --ignore-missing SHA256SUMS`, so the assets that were not downloaded do not fail it.
- docs/validated-runs.md records the end-to-end runs against a sandbox account (quickstart, CDK
  route, integration arm, measurement program); the integration README carries the observed
  dashboard version status.
- docs/limitations.md names MEAS-16 as the one open measurement; MEAS-15 and MEAS-17 are recorded.
- scrub-check's account-id pass learns owner/number key spellings, CDK_DEPLOY_ACCOUNT, bare "AWS"
  principals (array and YAML forms), sourceAccountId-style prefixes, SQS queue URLs, URL-encoded ARNs,
  and a two-line key/id window; scrub-check and release-check read yarn.lock files as text with the
  checksum fields removed instead of excluding them, and the two public npm registry hosts are
  allow-listed tokens.

### @cfq/core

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
  separator or any other Unicode space between tokens is refused. A character the parser refuses is named by its
  code point when it is a space, a separator or does not print (`Unexpected character U+00A0`), which includes
  control and format characters that 1.0.0 already refused but quoted as written.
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
  through Field, so a brace in either is refused by name instead of being emitted as expression
  structure; validateFilterSpec refuses an empty or brace-bearing mapped column at spec entry.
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
  parameter-bound filter whose parameter has no control and no default is refused instead of
  building a dashboard nothing drives.
- Changed: filter group and filter ids derived from a sheet key that holds `sheet_` after its start
  are regenerated (`x_sheet_a` now yields `x-sheet-a`); a deployed dashboard with such a key gets new
  filter ids on its next update.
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

### @cfq/cdk

- Placeholders are substituted in one pass (a value is never rescanned for later placeholders); a
  bare or `${name}` placeholder key must match `^[a-z][a-z0-9_]*$`; leftover-placeholder detection
  reports only the placeholder shape, so a CloudFormation `${AWS::Region}` or a capitalized
  parameter reference is no longer reported; a dashboard definition without Name is refused at
  synth; an embedded dataset placeholder inside a longer string is emitted as a Fn::Join; the unused
  `findDataSet` lookup is removed from the internal registry.
- Console URLs are filled in one pass, as core does.

### @cfq/cli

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
