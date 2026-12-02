# Architecture

constructs-for-quicksight describes Amazon QuickSight resources as constructs, checks them offline, and writes the
result as files. Two consumers turn those files into QuickSight resources: the `cfq` command line tool, which calls
the QuickSight API, and the AWS CDK adapter, which emits CloudFormation. This page explains how the packages fit
together, what happens during `synth()`, and why the pieces are split the way they are.

## Packages and how they depend on each other

| Package           | Kind                | Depends on                                                                                                                                            | Role                                                                                                               |
| ----------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `@cfq/core`       | jsii                | peer `constructs`                                                                                                                                     | Generated model, builders, expressions, DataPrep, rules, `TableSchema`, synthesis. No dependency on `aws-cdk-lib`. |
| `@cfq/cdk`        | jsii                | peers `@cfq/core`, `aws-cdk-lib` ^2.278.0, `constructs`; bundles `@cfq/widgets`                                                                       | One CloudFormation resource per core resource, and the static-asset distribution.                                  |
| `@cfq/cli`        | TypeScript          | `@cfq/core`, the AWS SDK v3 QuickSight, STS and credential-provider clients, `commander`, `canonicalize`; peers `constructs`, `ts-node`, `typescript` | The `cfq` command: `synth`, `plan`, `apply`, `import`, `validate`.                                                 |
| `@cfq/widgets`    | TypeScript          | `@cfq/core`                                                                                                                                           | The KaTeX formula page, the lineage viewer page, the payload emitters and `stage()`.                               |
| `@cfq/mcp`        | TypeScript          | `@cfq/cli`, `@cfq/core`, `@cfq/widgets`, the MCP server SDK, `zod`                                                                                    | The `cfq-mcp` stdio server.                                                                                        |
| `@cfq/schema-gen` | TypeScript, private | `yaml`                                                                                                                                                | Code generator for the model and the function catalog. Never published.                                            |
| ORM adapters      | One per language    | The generated `@cfq/core` package of that language                                                                                                    | Read an ORM's metadata and emit a `TableSchema`.                                                                   |

```text
                 schema-gen (build time only)
                      |  writes src/generated, src/expr/functions.*
                      v
   adapters ------> @cfq/core <------------- @cfq/widgets
   (TableSchema)     ^    ^   ^                  ^    ^
                     |    |   |                  |    |
                  @cfq/cdk |  @cfq/cli -------- +    |
                  (bundles |      ^                  |
                  widgets) |      |                  |
                           +---- @cfq/mcp -----------+
```

Arrows point at the dependency. `@cfq/core` depends on none of the other packages, which is what lets it ship to five
languages and run without a CDK installation.

### Why the split looks like this

- **Core has no CDK dependency.** A QuickSight definition is a JSON document. Making core depend on `aws-cdk-lib` for
  the `CfnDashboard` property types would make it unusable for anyone who is not running CDK. The generated structs
  have the same shapes as the CDK ones without that dependency, and `@cfq/cdk` copies the rendered properties into the
  matching `Cfn*` resources.
- **Core and cdk are jsii packages, the rest are not.** jsii compiles TypeScript to a package for Python, Java, .NET and
  Go. Core and cdk are the libraries a program in any of those languages builds against. The CLI, the MCP server and
  the widgets are Node tools, so they are plain TypeScript packages.
- **ORM adapters are outside jsii.** An adapter has to read native ORM types: a SQLAlchemy `Table`, a JPA metamodel, an
  EF Core `IModel`. jsii cannot express those types, so each adapter is written in its own language and depends on the
  generated core package for that language. All of them produce the same `TableSchema` JSON.
- **One core, not one per language.** A hand-maintained second core would drift from the first. The generated jsii
  packages are the only implementation; Python, Java, .NET and Go call the same compiled JavaScript.
- **Widgets depend on core, not the other way round.** The widget page may fetch only files whose names match the
  pattern core defines for formula files. Core owns the pattern, and `stage()` copies it into the page at stage time,
  because a static page served from a CDN cannot import a package.

The adapters, the cdk package, the CLI and the MCP server each have a README with usage details; this page covers how
they connect.

## Layout of `@cfq/core`

| Directory under `packages/core/src` | Contents                                                                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generated/`                        | The model: one struct per CloudFormation property type and one enum per enumerated string, plus validators and name tables. Written by `@cfq/schema-gen`.                                                                             |
| `expr/`                             | The expression layer: a typed builder per calculated-field function (`Fn`), the parser and renderer, type inference and the expression validator. The function catalog is `functions.json`, written by `@cfq/schema-gen`.             |
| `dataprep/`                         | `DataPrepV2` and `DataPrepV3` chains, their builders, and `DataPrepSimulator`.                                                                                                                                                        |
| `rules/`                            | `RuleEngine` and the rules it runs; `docs/rules.md` is generated from it.                                                                                                                                                             |
| `builders/`, `visuals/`             | The ergonomic layer: dataset definitions, dashboard and sheet builders, filters, parameters, and one wrapper class per visual type.                                                                                                   |
| `constructs/`                       | `QuickSightApp` and the resource constructs: `DataSource`, `DataSet`, `Analysis`, `Dashboard`, `Theme`, `Topic`, `Folder`, `RefreshSchedule`, `TopicV2`, `Space`, `Flow`, plus `Permissions`. Also the code that writes the assembly. |
| `formula/`                          | The formula-file naming rules shared with the widgets.                                                                                                                                                                                |
| `assembly/`                         | The private file writer and the manifest reader the CLI imports.                                                                                                                                                                      |

`DataPrepV2` stays supported beside `DataPrepV3`: v3 adds steps that v2 lacks, and it does not replace v2.

The generated model is exported as the jsii submodule `generated`, so a generated struct and a hand-written class that
share a name stay apart (`generated.KPIVisual` in TypeScript, `cfq_core.generated.KPIVisual` in Python). Two
TypeScript-only subpaths are not part of the jsii assembly: `@cfq/core/errors` (the error classes) and
`@cfq/core/assembly` (the file writer and manifest reader). A consumer in another language sees an error as its message
text, except `DataPrepStepError`, which is also on the package root. `@cfq/core/formula` is a third subpath for Node code, but unlike the other two it exposes `FormulaFile`, which the
package root also exports, so the class is in the jsii assembly and available in every language. The subpath lets
`@cfq/widgets` import it without loading the root, whose re-exports pull in the `constructs` peer. `@cfq/core/expr-batch`
is a fourth TypeScript-only subpath: the kept-scope entries (`createSiblingScope`, `inferInScope`, `validateInScope`)
that `@cfq/mcp` uses so one tool call types each sibling calculated field once.

## The synth pipeline

`QuickSightApp.synth()` turns a construct tree into a directory. The steps, in order:

1. **Build the tree.** The program creates a `QuickSightApp` and adds resource constructs under it. Each construct
   holds the generated model for one QuickSight resource and rejects obviously invalid input when it is constructed.
2. **Simulate DataPrep.** A `DataSet` with a DataPrep chain runs `DataPrepSimulator` over the chain and its input
   schema. The result is the dataset's output schema, or a refusal that names the step. The simulation runs once per
   dataset and the result is reused. A dataset that was refused has no output schema.
3. **Validate.** The app validates every dataset first, then builds the rule context for each dashboard and analysis
   from the output schemas of the datasets they bind. A dashboard bound to a refused dataset gets its own finding
   instead of an exception. `RuleEngine` runs its rules over each definition and collects findings with a rule id and a
   severity. The ids and summaries are listed in [rules.md](rules.md).
4. **Resolve placeholders.** A definition names the datasets it binds with `${cfq:dataset:<identifier>}` placeholders.
   When the app was given an account and region, core resolves them at synth. When it was not, the placeholders stay in
   the files for `cfq plan` or the CDK adapter to fill. A placeholder that no resolver can fill is a finding.
5. **Write the assembly.** Everything is rendered in memory first. The directory is touched only when nothing can refuse
   any more. The previous run is cleared by reading its manifest, never by emptying the directory, and a non-empty
   directory with no readable manifest is refused. Each file is written through a temporary file in the same
   directory, created exclusively and renamed into place, with mode 0600. An interim manifest with `complete: false` and no
   resources goes first, and the full manifest with `complete: true` is renamed last, so a reader never sees a complete
   manifest that names files not yet written. A pending-run sidecar marks the directory unfinished until the last write.

The directory is a small assembly, in the same spirit as a CDK cloud assembly:

```text
cfq.out/
  manifest.json                      resources in dependency order, identity, bindings, output columns, findings
  .gitignore                         holds a single "*"
  <stem>.cli-input.json              the QuickSight API request body for one resource
  <stem>.template.json               the CloudFormation properties for the same resource
  <stem>.permissions.cli-input.json  only for a resource that has permissions
```

The stem is the construct path, percent-encoded so that two paths never share a name. A stem longer than 200 bytes is
shortened with a hash, and two stems that differ only by ASCII case are refused because a case-insensitive file system
would merge them. [concepts.md](concepts.md) describes the manifest fields, the placeholders and the findings model in
detail.

The assembly has two consumers. The CLI reads the files and the manifest. The CDK adapter does not read the directory:
`QuickSightStack` takes the in-memory `QuickSightApp`, walks its resources, and creates one `Cfn*` resource for each.
Both therefore see the same resources in the same dependency order.

## The CLI: plan and apply

The CLI works on an assembly and never on a live construct tree.

- **synth.** `cfq synth <entry>` runs the app entry in a child process with `CFQ_OUTDIR` set, then reads the
  assembly back and checks that the manifest is newer than the run. An entry can be TypeScript, JavaScript or Python.
- **plan.** `cfq plan` makes one describe call per resource (a second for a new `Topic` or `TopicV2`, to see whether the
  other kind holds the id) and decides `create-*` or `update-*` from the answer. It
  writes a single plan file that holds every request body, with placeholders filled from the manifest and the
  caller's account and region, and a digest over the whole plan. The plan is the review point: it contains everything
  `apply` will send.
- **apply.** `cfq apply` checks the digest, then the caller's identity with STS `GetCallerIdentity`, and refuses a
  plan whose account or region differs. It runs the steps in order, waits for each resource to reach a final status,
  and writes a result file beside the plan. It never deletes a resource and never revokes a permission.
- **import.** `cfq import` goes the other way: it describes an existing dashboard, analysis or dataset and writes
  TypeScript that builds the equivalent core objects.
- **validate.** `cfq validate` runs the rule engine over an assembly. It reads each dataset's schema from the output
  columns recorded in the manifest, which is the schema synth judged, not the physical input columns.

Splitting plan from apply keeps the decision (create or update, which request bodies) separate from the effect. A plan
file can be read, diffed and approved before anything reaches AWS. `plan --emit-inputs` also writes the steps as
numbered `--cli-input-json` files, for people who prefer to run `aws quicksight` themselves. See
[the CLI README](../packages/cli/README.md) for flags and exit codes.

## The MCP server

`cfq-mcp` is a stdio Model Context Protocol server. Each tool is a thin call into core or the CLI, and the server keeps
no state of its own. Offline tools (`validate_definition`, `check_expression`, `infer_types`, `simulate_dataprep`,
the lineage and formula tools) make no network call. `synth_cli_plan` and `import_dashboard` make read-only describe
calls. The `apply` tool is registered only when the server starts with `--allow-apply`.

The plan file is the only artifact the server passes around. `synth_cli_plan` returns the plan's path and sha256, and
`apply` takes both back and refuses on a mismatch, so an agent applies the plan that was shown to it and no other.
Tool inputs and outputs are in [the MCP README](../packages/mcp/README.md).

## Widgets and the static-asset flow

A QuickSight custom-content visual shows a web page inside a dashboard. `@cfq/widgets` holds two such pages:

- `katex_widget.html` renders a formula file as a table, a tree or a pipeline.
- `lineage_viewer.html` draws dataset lineage from a payload carried in its URL fragment. The viewer page caps the inflated payload at 256 KiB and the lane, step, dashboard, topic and dataset counts (`LINEAGE_LIMITS` in `@cfq/widgets`); a payload over a cap is shown as not a lineage payload.

The flow from dashboard definition to a rendered widget crosses three packages:

1. Core builds the formula payload for a dashboard (`FormulaPayload`) and stops there. Formula files are named
   `<slug>-<12 hex>.json`, where the hex is the start of the SHA-256 of the bytes.
2. `@cfq/widgets` provides `stage(outDir)`, which writes a `static/` tree with both pages under content-hashed names
   and the vendored libraries (KaTeX, D3, pako), plus an empty `formulas/` directory. `stage()` injects core's
   formula-file pattern into the widget page and recomputes the page's Content-Security-Policy hash.
3. `@cfq/cdk` `StaticAssets` uploads that tree to an S3 bucket behind CloudFront with origin access control, and
   exposes `widgetUrl` and `lineageViewerUrl`. The dashboard adapter substitutes `${katex_widget_url}`,
   `${formulas_base_url}` and `${lineage_viewer_url}` in the definition's `ContentUrl` and text-box `Content` values.

The lineage viewer receives its data in the URL fragment as zlib-compressed, base64url-encoded JSON. QuickSight limits
a `ContentUrl` to 2048 characters, so the encoder refuses a longer URL and reports the remaining budget. The URL
budget needs both the payload and the viewer URL, so the consumer that holds both packages computes it: the CDK
adapter, or an application that imports both. Core cannot, because it does not import the widgets.

Both pages restrict what they load. The widget fetches only files that match the formula-file pattern and carries a
Content-Security-Policy that allows nothing by default. The viewer has its own strict policy. The
[widgets README](../packages/widgets/README.md) lists the parameters and limits.

## ORM adapters and `TableSchema`

`TableSchema` is a small struct in core: a table name, columns (name, QuickSight input column type, nullable,
description), a primary key, and provenance. A `DataSet` accepts one as its physical table and derives its input
columns from it. A change to an ORM model therefore shows up at synth time as a changed schema, not at deploy time as
a rejected request.

Each adapter does one thing: read the ORM's metadata and emit a `TableSchema`, as JSON or as the generated core
objects of its language. The adapters share rules so that every language describes the same table the same way:

- A column type with no QuickSight counterpart is refused with a message that names the table, column and source type.
  No adapter guesses `STRING`. A per-column override map is the remedy, and an override key that names no real column
  is itself an error.
- Columns are emitted in one canonical order: primary key columns first, then the rest sorted by name in UTF-16 code
  unit order.
- The JSON is byte-identical across languages. A shared golden file is compared byte for byte by each adapter's tests.

[The adapters README](../adapters/README.md) holds the full rules and the per-ORM entry points.

## The generated model

The model in `packages/core/src/generated` and the function catalog in `packages/core/src/expr` are not hand-written.

- `@cfq/schema-gen fetch` downloads into `packages/schema-gen/schemas/` the public CloudFormation registry schemas of
  the `AWS::QuickSight::*` types in `QUICKSIGHT_TYPES` (`packages/schema-gen/src/types.ts`) and records each schema's
  URL and SHA-256 in `packages/core/src/generated/SCHEMA_VERSIONS.json`. The Resource types section of
  [limitations](limitations.md) says which registry types that list covers and which it leaves out.
- `generate` turns those schemas into the structs, enums, validators and name tables. `generate:functions` turns
  `functions-source.yaml`, a catalog of the documented calculated-field functions, into `functions.json` and the typed
  `Fn` builders.
- Both generators are deterministic. CI regenerates them and fails if the committed output differs, so the committed
  files always match their inputs.

Picking up a new QuickSight release is one regeneration: the manual `schema-refresh` CI job fetches the schemas and
runs `generate`, then leaves the result as job artifacts. It commits nothing. A maintainer reviews the diff and commits
the schemas, the version record and the generated files together. If a new upstream shape is one the generator does not
understand, it stops and names the type and member, and the fix goes into the override files or the generator. The
runbook is in [the schema-gen README](../packages/schema-gen/README.md).

## What was tried and rejected

- **Wrapping a Python core with jsii.** jsii compiles TypeScript only.
- **Hand-writing the model.** A hand-written model covers the subset someone wrote. A model generated from the public
  schema covers every visual and property, and a new QuickSight release is one regeneration. The hand-written classes
  stay as an ergonomic layer that adds defaults, naming and validation.
- **Two hand-maintained cores, one in TypeScript and one in Python.** They drift by construction.
- **Depending on `aws-cdk-lib` from core.** It would make core unusable without CDK.
- **Putting the ORM adapters inside jsii.** jsii cannot express native ORM types, and an adapter's job is to read them.
- **Implementing DataPrep rules from guesses.** Each v3 rule rests on the public API documentation or on a recorded
  measurement. Where neither exists the simulator refuses the step instead of guessing. The measurement records are in
  [measurements](measurements/README.md).

## Constraints that shape the design

- The model is only as current as the registry schema snapshot it was generated from. A QuickSight feature newer than
  the snapshot needs a regeneration, or the `Raw` expression and raw visual escape hatches in the meantime.
- Validation is offline and checks the definition against the schema and the rules. It does not call the service, so
  a request can pass every rule and still be refused by QuickSight.
- Plan decides create or update at plan time. A resource created between `plan` and `apply` is not seen.

[limitations.md](limitations.md) lists every known limitation and how it shows up to a user.

## Testing

| Where               | What it checks                                                                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@cfq/core`         | Jest tests, with a coverage gate: 90 percent of lines overall and 95 percent in `src/expr` and `src/dataprep`. Each rule has a must-flag and a must-not-flag fixture. The generated model and the function catalog are regenerated and compared. |
| `@cfq/cdk`          | `aws-cdk-lib/assertions` template tests, `cfn-lint` over the synthesized templates, and a cdk-nag pass.                                                                                                                                          |
| Five-language smoke | One program per language builds the same dashboard through the pacmak output, and CI requires the five results to be equal.                                                                                                                      |
| `@cfq/cli`          | Unit tests over recorded `describe-*` fixtures. An integration arm runs against a sandbox account and skips without credentials.                                                                                                                 |
| `@cfq/widgets`      | A Node `vm` harness that runs the widget script against a fake DOM, a real-KaTeX arm, and a headless-browser arm that runs in CI.                                                                                                                |
| Adapters            | A fixture model per ORM with its expected `TableSchema`, plus a byte-exact writer test per language.                                                                                                                                             |
| Repository          | Tests of the repository itself: workspace layout, the pipeline file, the release script, and the information-boundary scan.                                                                                                                      |

The CI `drift-check` job runs `yarn projen`, builds, regenerates the model, the function catalog and `docs/rules.md`,
and fails on any change to a tracked file.

The CI `jsii-dry` job checks that a set of declarations shaped like `@cfq/core`'s translates to the other languages.
`tools/jsii-dry` (package `@cfq/dry`) is not a workspace. Its `src/index.ts` declares classes, interfaces, enums and
structs with bodies that only throw, and a stub of the generated model types they refer to. Most follow core's
hand-written public types by name, but the stub is a compile fixture, not a mirror of core: it declares an `ImportMode`
enum and a `QsVisualProps` struct that core does not have, and its `DataSetProps.importMode` is a required `ImportMode`
where core's is an optional string. It is also a subset, not every public type of `@cfq/core`; core's own jsii build
compiles the rest. The job
installs that directory on its own and compiles it with `jsii --fail-on-warnings`, using the same jsii and TypeScript
versions as `packages/core` and a `tsconfig.jsii.json` that mirrors core's compiler options. A declaration jsii cannot
express for every target, such as a public class that extends `Error` or a member named with a reserved word, fails this
job without waiting for a full core build. The job also fails when `git status --porcelain` under `tools/jsii-dry` is not
empty after the compile, that is when the compile changed a tracked file or left a new untracked one. The generated
model and `@cfq/cdk` are compiled by their own packages. The
[tool's README](../tools/jsii-dry/README.md) has the local command.
