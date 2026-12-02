# Concepts

This page explains the ideas behind the quickstart: what an app is, what `synth()` writes and why, how placeholders get filled,
what a finding or a refusal is, and what each command returns. Read the [quickstart](quickstart.md) first if you have not run
the tools yet.

## The app and its resources

A `QuickSightApp` is a [constructs](https://github.com/aws/constructs) root. You create resources as its children. There are eleven
resource types, and each is a class in `@cfq/core`.

| `resourceType` in `manifest.json` | Class             | Notes                                                  |
| --------------------------------- | ----------------- | ------------------------------------------------------ |
| `DataSource`                      | `DataSource`      | Needs `typeProp`, the QuickSight data source type.     |
| `DataSet`                         | `DataSet`         | Takes a physical table and an optional DataPrep chain. |
| `Analysis`                        | `Analysis`        | A definition resource, like a dashboard.               |
| `Dashboard`                       | `Dashboard`       | A definition resource.                                 |
| `Theme`                           | `Theme`           |                                                        |
| `Topic`                           | `Topic`           |                                                        |
| `Folder`                          | `Folder`          |                                                        |
| `RefreshSchedule`                 | `RefreshSchedule` |                                                        |
| `TopicV2`                         | `TopicV2`         | The V2 topic: CreateTopicV2 and UpdateTopicV2.         |
| `Space`                           | `Space`           | A space. `cfq apply` adds its resources, not its tags. |
| `Flow`                            | `Flow`            | CreateFlow and UpdateFlow; the service assigns its id. |

A `DataSet` takes a DataPrep chain of either version (v2 or v3; both are supported). Every resource takes a `resourceId`, which is the id the service knows it by (a `Flow` is the exception: the service assigns
its id, so the `resourceId` of a `Flow` is never sent; it is the id of the flow's entry in `manifest.json` and the source of the
logical id in the template that `synth()` writes, so it must be unique among the app's flows), plus optional `permissions` and `tags` (a
`Flow` has no tags). The files `synth()` writes take their names from the construct path, whatever the `resourceId`. A resource
that is built wrongly refuses at construction: it throws and leaves no node in the tree, so a caught error leaves the app as it
was.

The app has three settings that shape every ARN it writes.

| Setting        | Default | Notes                                                                                                |
| -------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `awsAccountId` | none    | Twelve digits. When it is absent, renderings carry the text `{{account}}` for an adapter to fill in. |
| `region`       | none    | When it is absent, renderings carry `{{region}}`.                                                    |
| `partition`    | `aws`   |                                                                                                      |

`outdir` is where `synth()` writes. It defaults to the `CFQ_OUTDIR` environment variable and then to `cfq.out`. An empty string is
refused, whether it comes from the prop or from the variable.

## The assembly

`app.synth()` turns the construct tree into a directory, the assembly. It returns `{ directory, manifest, warnings }`.

### Files

| File                                | Content                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------- |
| `manifest.json`                     | The index of everything else.                                           |
| `<stem>.cli-input.json`             | The body of the QuickSight `create-*` call for one resource.            |
| `<stem>.template.json`              | The same resource as a CloudFormation template with one resource in it. |
| `<stem>.permissions.cli-input.json` | The permissions call. Present only for a resource that has permissions. |
| `.gitignore`                        | The single line `*`.                                                    |

`<stem>` comes from the construct path. Each byte outside `A-Z a-z 0-9 . _ -` is written as `%XX` with uppercase hex, so
`App/Sales-Dash` and `App-Sales/Dash` never share a file. A stem longer than 200 bytes becomes its first 150 bytes, a dash, and the
first 12 hex characters of the SHA-256 of the full name. The manifest records the real file names, and readers open those names
and never re-derive them.

### Manifest

`manifest.json` holds a `version` that is always `1`, an optional `identity` (the account, region and partition the app was built
with), a `complete` flag, and a `resources` array. Each entry has these fields.

| Field           | Meaning                                                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `constructPath` | The resource's path in the construct tree.                                                                                                                                                      |
| `resourceType`  | One of the values in the first column of the resource table above.                                                                                                                              |
| `resourceId`    | The service-side id.                                                                                                                                                                            |
| `files`         | `cliInput` and `template`, plus `permissionsCliInput` when the resource has grants. Names relative to the assembly.                                                                             |
| `dependsOn`     | The construct paths that must exist first, sorted.                                                                                                                                              |
| `findings`      | The warnings found for this resource. Error findings stop synthesis, so none are stored.                                                                                                        |
| `datasets`      | Dashboards and analyses: each data set identifier mapped to `{ resourceId }` or `{ dataSetArn }`. A data set whose v3 chain has an in-app parent carries the same map keyed by source table id. |
| `outputColumns` | Data sets only: the columns the data set exposes after its DataPrep chain. Absent, never an empty list, when the columns cannot be read.                                                        |

`resources` is in dependency order. The order is a topological sort that breaks ties by construct path, compared by UTF-16 code
unit, so it is identical on every run and in every language runtime. A dependency cycle is refused and the error lists the paths in
order. Two resources may not share a `resourceId` when they would write one AWS resource: two of one type (two `RefreshSchedule`s only when they refresh one data set), or a `Topic` and a `TopicV2`
(they write one arn). A `RefreshSchedule`'s `resourceId` is its ScheduleId, which AWS
scopes to its data set, so two schedules of different data sets may share one.

### How a run writes it

The order of writes is what lets a reader tell a finished assembly from a broken one.

1. Everything is validated and rendered in memory. If any resource has an error finding, `synth()` throws a `ValidationError`
   and the directory is not touched.
2. The existing directory is checked before anything is removed. A directory that is not empty and holds no `manifest.json` is
   refused unless every entry in it is a `cfq` file, so `synth()` will not clear a directory it does not own. A name the run will
   write that exists and is not a regular file (a directory, a link) is refused too. A refusal here leaves the directory as it was.
3. If the directory holds a previous `manifest.json`, the sidecar `.cfq-pending.json` is written now, before the first removal. It
   lists the files this run will write and the old files it is about to remove. The old manifest still says `complete: true`, but
   the sidecar makes a reader refuse the directory, so the old manifest is never trusted beside half-removed files.
4. The previous run's files are removed. The names come from the old `manifest.json` and from the old sidecar, never from a
   directory listing. The one exception is a sweep of `.cfq-<random>.tmp` leftovers, which are removed by their name shape, as
   regular files only. `*.plan.json` and `*.apply.json` files survive the clearing, and the old `manifest.json` is replaced, not
   removed.
5. The directory is created if it is missing, and the sidecar is written again with the final list of names.
6. An interim `manifest.json` with `complete: false` and no resources is written, then `.gitignore`, then every resource file.
7. The full `manifest.json` with `complete: true` is written.
8. The sidecar is removed.

The guarantee at each point: before step 3 nothing in the directory has changed. From step 3 until step 8 the sidecar exists, so a run
that dies anywhere in that span leaves a directory that readers refuse. That includes a run that dies after step 7, when the manifest
already says `complete: true`. A reader that finds the sidecar, or a manifest with `complete: false`, refuses the directory with the
message "holds an unfinished assembly: the previous synth did not finish; run synth again". The next `synth()` reads the sidecar and
removes the files it lists.

Every file is written through a temporary `.cfq-<random>.tmp` beside the target. The temporary is opened exclusively with mode 0600
and without following links, fsynced, and renamed over the target. A reader sees the old file or the whole new one. The mode is 0600
whatever the umask, because a data source request can carry credentials. A reader running as another user cannot open the assembly.
That is a documented limit. On Windows the mode is not applied, so keep the directory itself private.

`synth()` refuses `''`, `.`, `/` and a drive root as the output directory.

## Placeholders

A placeholder is text in a definition that is replaced later, at plan or deploy time. Four kinds exist.

| Placeholder                                                            | Where it comes from                                         | Filled by                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `${cfq:dataset:<identifier>}`                                          | A dashboard or analysis declaration with no ARN of its own. | The binding in the resource's `dataSets` prop. `cfq plan` reads it back from the manifest entry's `datasets` map, and the CDK adapter from the bound data set's adapter. A placeholder that no binding can fill is reported by rule `CFQ-DATASET-004`, and `cfq plan` refuses it. In a data set, `${cfq:dataset:<sourceTableId>}` names a v3 parent and resolves through that data set's bound parents. |
| `{{account}}`, `{{region}}`                                            | An app created without `awsAccountId` or `region`.          | The adapter: `cfq plan` takes them from the plan's identity (`{{partition}}` too, which the CLI accepts), the CDK stack from its own account and region. `cfq plan` refuses any other `{{name}}`, a CloudFormation `{{resolve:...}}` included.                                                                                                                                                          |
| `${katex_widget_url}`, `${formulas_base_url}`, `${lineage_viewer_url}` | Dashboard text that points at the widget pages.             | `@cfq/cdk`, from `StaticAssets` (and from `lineage`, for the viewer URL).                                                                                                                                                                                                                                                                                                                               |
| `${dashboard_self_url}`                                                | A dashboard's own console URL.                              | `@cfq/core`, from `consoleUrlPattern`. An `Analysis` refuses it, because it has no console URL.                                                                                                                                                                                                                                                                                                         |

Any other `${name}` is yours. Give its value in the resource's `placeholders` prop. A key has the shape `${name}` with letters,
digits and underscores and no leading digit. The substitution runs once over the string values of the definition. A replacement is
literal text and is not scanned again, and member names are never touched. The four names above are reserved in the CDK adapter and
cannot be used as `placeholders` keys there. QuickSight parameter references in expressions are not placeholders.

The CDK reference lists the CDK-side placeholders and their constants: [packages/cdk/README.md](../packages/cdk/README.md).

## Findings and refusals

### Findings

A finding is a record with four fields: `ruleId`, `severity`, `path` and `message`. `severity` is `error` or `warning`. A finding comes
from a validation rule, from the expression validator, from the DataPrep simulator, or from the synthesizer itself.

- An error finding means the definition would be refused by the service or would not mean what you wrote. It stops `synth()`.
- A warning is reported and never blocks. `synth()` returns warnings, stores them in the manifest, and `cfq validate` prints them.

Rule ids have the form `CFQ-<FAMILY>-<n>`. The families are ENGINE, CONTROLS, DATASET, EXPR, FORMAT, HIERARCHY, LAYOUT,
MEASURE, PARAMS, SCHEMA, DATAPREP and DATASOURCE. [rules.md](rules.md) lists every rule with its severity and the test that pins it.

`CFQ-ENGINE-000` is the engine's own refusal. When a definition's top-level keys are not in the CloudFormation spelling (`Sheets`, not
`sheets`), the engine reports this one finding and runs no other rule.

`RuleEngine.standard()` runs the standard rules, and `withPlugin` adds your own. A plugin id uses your own prefix, for example
`ACME-LAYOUT-001`. The `CFQ-` prefix belongs to core, and the engine refuses a plugin id that starts with it. Plugin rules run at
synth time when you pass the engine as the app's `rules`. `cfq validate` runs the standard rules only.

### Refusals

A refusal is a step or a construct that the library will not pass. There are two forms.

**Thrown.** Impossible input throws. The error classes live in `@cfq/core/errors`, a TypeScript-only subpath. In Python, Java, .NET
and Go you see the message text, not the class, except that `DataPrepStepError` is also on the package root, so the type is present in every language; a thrown error does not cross as that type outside TypeScript, it surfaces as the binding's jsii runtime error carrying the message (in Python a `RuntimeError` whose text begins `DataPrepStepError:`, so match the message, not the class), and catching it by this type is verified in TypeScript only. When it throws depends on the class.

- At construction, a resource that is given an impossible input throws and removes its node from the tree: `DataSetPropsError`,
  `DuplicateDatasetIdentifierError`, `InvalidDatasetIdentifierError` and `InAppDataSetArnError`, along with plain `Error` for
  checks such as an empty `resourceId` or an over-long name.
- While you build a definition, the builders and the expression parser throw: `ExpressionError` (with `UnknownFunctionError`,
  `ParseError` and `ExpressionTypeError`, for example from `Expressions.parse`), `DuplicateVisualIdError`, `UnplacedVisualError`,
  `VisualPlacementError`, `DuplicateSheetError`, and `DataPrepStepError` from the DataPrep builders.
- At `synth()`, the checks that need the whole tree throw: `ValidationError` for any error finding, `DependencyCycleError`,
  `CaseFoldCollisionError` (two resources that would write the same file name once case is ignored) and `InAppDataSetArnError` for an in-app data set ARN
  written by hand, or, in a `Space`, an in-app data set, dashboard or topic ARN or one below it (a `Space` throws it at construction too,
  when the resource is already in the app). Nothing is written when one of these throws.

**In a DataPrep chain.** A chain is simulated step by step when you synthesize. The simulator stops at the first step it will not pass.
It reports one error finding and one `DataPrepRefusal` record:

| Field       | Meaning                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------- |
| `stepIndex` | The position of the refused step. `-1` for a refusal of the whole chain.                                          |
| `stepId`    | The step's id, never empty. The finding's path is `dataprep/<stepId>`. A chain-level refusal uses the id `chain`. |
| `kind`      | Optional. The v2 operation member or the v3 step kind.                                                            |
| `ruleId`    | The `CFQ-DATAPREP-nnn` rule that refused.                                                                         |
| `message`   | The step's message alone, without the rule id in front.                                                           |

`DataSet.dataPrepRefusal` returns this record, or `undefined`. A dashboard or analysis bound to a data set whose chain was refused gets
one more finding, `CFQ-DATASET-009`, that names the cause. `DataSet.outputColumns()` throws `DataPrepStepError` for a refused chain.

The simulator also refuses what it has no measurement for. `CFQ-DATAPREP-018` covers Pivot and Unpivot steps and SEMISTRUCT parent
columns, so a chain that uses them is refused at synth because the simulator has no measurement of how the service treats them. [limitations.md](limitations.md)
lists these limits.

## Commands and exit codes

| Command                              | Exit 0                                       | Exit 1                      | Exit 2                                                                                                                                                                                                                     |
| ------------------------------------ | -------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cfq synth <entry> [--outdir <dir>]` | The entry ran and wrote a finished assembly. |                             | The entry is missing, has an unsupported extension, exits non-zero (an error finding included), writes no manifest or a stale one, or writes an assembly the CLI cannot read.                                              |
| `cfq plan --assembly <dir> ...`      | The plan file was written.                   |                             | Any refusal: unreadable assembly, identity or binding mismatch, a resource still changing, a bad `--out`. Nothing is written.                                                                                              |
| `cfq apply --plan <file> ...`        | Every step was applied.                      |                             | Any refusal or failure: a digest mismatch, an identity or region mismatch, a declined confirmation, or a failed step. Steps before a failed one stay applied; `cfq.apply.json` records each as applied, failed or skipped. |
| `cfq import <kind> --id <id> ...`    | The source was printed or written.           |                             | Any failure.                                                                                                                                                                                                               |
| `cfq validate --assembly <dir>`      | No error findings.                           | At least one error finding. | The assembly cannot be read.                                                                                                                                                                                               |

An unknown command is exit 2, and `--help` and `--version` are exit 0. The mapping lives in one place in `@cfq/cli`: findings are 1,
and every refusal that leaves nothing applied is 2. [packages/cli/README.md](../packages/cli/README.md) has the options.

## What nothing here does

- `synth` and `validate` never call AWS.
- `cfq plan` only reads. It makes describe calls and writes a file.
- `cfq apply` never deletes a resource, never revokes a permission, and never changes the create-or-update decision the plan made.
  The library has no undo path. Removing a resource or a grant is your AWS CLI call.
- `synth` never removes a file it did not write, apart from the `.cfq-<random>.tmp` leftovers of a dead run. Other files outside the
  previous manifest and the sidecar are left alone, and a directory that is not an assembly is refused.
