# @cfq/cli

`cfq` drives a `@cfq/core` app without CDK: `synth` writes `cfq.out/`, `plan` turns it into
ordered QuickSight API steps, `apply` runs them, `import` turns an existing dashboard, analysis
or dataset into TypeScript source, and `validate` runs the rule engine over `cfq.out/`.

| command                                                                                                  | what it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | exit codes |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `cfq synth <entry> [--outdir cfq.out] [--timeout <seconds>]`                                             | runs the app entry and checks the assembly it wrote                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 0, 2       |
| `cfq plan --assembly cfq.out [--out cfq.out/cfq.plan.json] [--emit-inputs <dir>] [--region] [--profile]` | one describe call per resource (and a second for a new `Topic` or `TopicV2`), writes one self-contained plan file (mode 0600; `--out` must end in `.plan.json`) with every request body inlined, every placeholder resolved and a `digest` over the whole plan; `--emit-inputs <dir>` (a strict subdirectory of the assembly, created if missing, empty or holding only an earlier run's files) also writes the steps in plan order as numbered `--cli-input-json` files, a publish-step template, a `README.md` and a `.gitignore` | 0, 2       |
| `cfq apply --plan cfq.out/cfq.plan.json [--yes] [--region] [--profile]`                                  | checks the digest, then the caller's account (and an explicit `--region`) against the plan's (STS `GetCallerIdentity`, always; with no `--region` every call goes to the plan's region), executes the plan in order, waits on statuses, writes `cfq.out/cfq.apply.json` beside it (`<plan minus .plan.json>.apply.json`; `--plan` must end in `.plan.json`)                                                                                                                                                                         | 0, 2       |
| `cfq import <dashboard\|analysis\|data-set> --id <id> [--out <file.ts>] [--region] [--profile]`          | describe definition to TypeScript (printed when `--out` is absent)                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 0, 2       |
| `cfq validate --assembly cfq.out`                                                                        | rule engine over the assembly                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 0, 1, 2    |

Credentials come from the AWS SDK default chain. `--profile` picks a profile from it;
`--region` sets the region. `cfq` never deletes a resource.

A plan file inlines `DataSource` `Credentials`, and the apply result sits beside it, so neither belongs in
version control; `cfq` writes every file through a short temporary `.cfq-<random>.tmp` beside its target, which a
crashed run can leave behind. Add these four lines to your project's `.gitignore` before the first `cfq plan`:

```gitignore
cfq.out/
*.plan.json
*.apply.json
.cfq-*.tmp
```

Two `cfq` runs on one assembly directory at the same time are not supported: each writes its own temporary, so
neither corrupts the other's file, but one run may fail (a `--emit-inputs` run's clearing step removes the other
run's live temporary as a dead run's leftover, and a rename can meet a directory the other run just changed), the
last run's plan is the one left on disk, and an `--emit-inputs` directory may hold files from both runs. If two
runs raced, run `cfq plan` again, alone.

Two limits on Windows. Node defines no `O_NOFOLLOW` there, so `cfq` cannot refuse to follow a link planted at a
temporary's name (the flag is simply absent from the open; nothing fails); the guard there is the exclusive create of a
fresh random name. And the private mode 0600 `cfq` gives every file it writes is a no-op there: Windows ignores the mode
and the file takes its directory's ACL, so keep the assembly directory itself private.

## Plan

`cfq plan` makes one describe call per resource and decides create or update from it (a new `Topic` or `TopicV2` costs a
second call, described below). For a dashboard it also lists the
versions, 100 to a page (the caller needs `quicksight:ListDashboardVersions`), because `UpdateDashboard` adds a version
that `DescribeDashboard` does not return while an older one is published. A theme is not listed: `DescribeTheme` without
a version number describes the latest version, so its describe result already is the newest. A resource whose describe
result is still changing or `DELETED` refuses before any version list is read. The test for an update in flight reads
the newest version: a newest version that is `CREATION_IN_PROGRESS`
or `UPDATE_IN_PROGRESS` refuses the plan with exit 2, naming the resource, the version and the status, and writes
nothing. The publish step still reads the published version. A newest version that is `CREATION_FAILED` or
`UPDATE_FAILED` is planned as the ordinary `update-<type>` step, and the step line printed by the run carries the
failed status in brackets; the plan file does not. A library caller of `runPlan` receives the same sentence in the
result's optional `notes` member, keyed by construct path; it is not part of the plan and never enters the digest.
The update step of a `TopicV2` carries a note of its own, whatever the describe call found: UpdateTopicV2 takes a
`PublishOption` (`DRAFT` or `PUBLISH`, not required, no default stated in the API reference) that `cfq` does not send, so the
line shows `[PublishOption is not sent; whether the update is published is not measured]` and `notes` holds the same
sentence.

A `Topic` and a `TopicV2` write one arn, `topic/<TopicId>`, so one TopicId names one topic of either kind, while each describe
call asks about its own kind only. When the describe call of a `Topic` or a `TopicV2` finds none, the plan asks the other
kind's describe call for the same id (DescribeTopicV2 for a `Topic`, DescribeTopic for a `TopicV2`) and refuses, naming the
clash, when that call finds a topic: the create would otherwise fail at apply, after the steps before it had changed AWS.
The second call needs no permission beyond the first: the Service Authorization Reference lists one IAM action,
`quicksight:DescribeTopic`, for both DescribeTopic and DescribeTopicV2, so a policy written for `Topic` covers the check. A
failure of the second call refuses the plan under the check's name, with exit 2: for a `Topic` it reads `<constructPath>:
checking that no TopicV2 holds TopicId "<id>" failed at describe-topic-v2: <error name>: <message>`, and for a `TopicV2` it
names `Topic` and `describe-topic` instead.

Before the first QuickSight call the plan also refuses what `cfq apply` would refuse later: a request body whose
`AwsAccountId` is not the account of the credentials, or is missing; a `datasets` binding that does not set exactly one
of `resourceId` and `dataSetArn`, or whose `dataSetArn` is not a dataset ARN in the partition, region and account of
the plan, whether or not a placeholder reads it; a refresh schedule whose `DataSetId` is not a string; a `Flow` entry,
whatever its request body holds (the service assigns a flow its `FlowId`, so a plan could not tell a flow that exists from
one that does not; the refusal names the construct path, and the flow is created with CreateFlow or by deploying its
template); an `--out` that lies inside the `--emit-inputs` directory.

A `Space` has one more step and one more read. CreateSpace and UpdateSpace take a name and a description and nothing else,
so when the template declares `Resources` the plan adds an `update-space-resources` step after the create or the update and
before the grants. It sends `AddResources` only (UpdateSpaceResources), with each arn resolved like every other body's. For a
space that exists, the plan first reads what the space holds with `ListSpaceResources` (one call) and adds only the
resources it lacks, so a plan that adds nothing has no resources step. Besides the `quicksight:DescribeSpace` every space
gets, a plan calls `quicksight:ListSpaceResources`, and only against an existing space that declares resources (a plan calls
no other action for a space). Applying a plan that has the resources step needs `quicksight:UpdateSpaceResources`, for an
existing space and for a new space that declares resources. The call has no page token in the SDK's request or response
types, so one call reads the list. A template that holds no resource or two, a resource that is not an
`AWS::QuickSight::Space`, or a resource with no `Properties` object, is refused with the file and what it holds (the count,
or the type found), so that it never reads as a space with nothing to attach. The
service lists the operations it refused in the `FailedResourceOperations` of a successful response, so the step fails
when that list is not empty and names each resource, its arn and the service's message. The tags of a space are not sent:
CreateSpace and UpdateSpace take none and the TagResource page lists no space among the resources it tags, so a plan for a
space whose template carries tags prints a note on the space's first step, in the brackets a failed-status note uses, and
the template is the tags' one writer. The note is in the result's `notes` member and not in the plan file or the digest.

What the plan does not do. It grants permissions only: it compares nothing with the permissions a resource has, so a
principal removed from the construct keeps its access until you revoke it (for a dashboard,
`aws quicksight update-dashboard-permissions --revoke-permissions`). It compares nothing with the current definition
either, so an existing resource gets an update step on every plan, changed or not, and applying a dashboard or theme
update adds a version each time. A resource removed from a `Space` stays attached, because the plan adds resources and
never removes one (`aws quicksight update-space-resources --remove-resources` detaches it).

## Apply

`cfq apply --plan cfq.out/cfq.plan.json` (the name must end in `.plan.json`) checks the plan's `digest` (any edit since `cfq plan` wrote it
is refused), then always calls STS `GetCallerIdentity` on the credentials it resolved (`--profile`, else the
SDK default chain, `AWS_PROFILE` included) and refuses, before any QuickSight call, when that account, or an
explicit `--region`, is not the plan's, with one line on stderr and exit 2:
`cfq apply: the resolved credentials are account <a> in <r>; the plan was made for <account> in <region>`.
With no `--region`, every call goes to the plan's region and the SDK chain's region (`AWS_REGION`, a profile's
`region`) is ignored, so a plan made for one region never applies to another whatever the shell says.
It then prints the step table, asks for confirmation (or takes `--yes`), runs the steps in order and writes
`cfq.out/cfq.apply.json` beside the plan (`<plan minus .plan.json>.apply.json`, mode 0600, matched by the
`*.apply.json` gitignore line) with one row per step (`applied`, `failed`, `skipped`), the final status the
wait observed, the version number and the elapsed time; every `Credentials` value in a step body is replaced
by `"<redacted>"` in that file. The plan is one self-contained file: every request body is inlined, and
`apply` reads no other path. A plan file that holds a step for a type `cfq` does not plan (a `create-flow`,
`update-flow` or `update-flow-permissions` step, which `cfq plan` never writes) is refused when it is read, before the
first step, whatever its body holds.
The first failure stops the run (a step fails when its call or its wait fails); nothing after it is attempted (each later row says which step failed)
and the exit code is 2. The result file is written atomically (a temporary file in the same directory, renamed over the
target), so a reader never sees a partial result. If that file cannot be written (disk full, the directory removed),
whether or not any step ran, `cfq apply` exits 2 with one line naming the path, the reason and every step's
`<constructPath> <operation> <status>` (`steps: none` for a plan with no steps), so what changed in AWS is still on
stderr. A dashboard's `update-dashboard-published-version` step publishes the
`versionNumber` the preceding `update-dashboard` step recorded.

A step whose request does less than its `ok` suggests carries a `note`. The update of a `TopicV2` sends no `PublishOption`,
so after that step's `ok` `cfq apply` prints `    note: PublishOption is not sent; whether the update is published is not
measured`, the result file keeps the sentence as that step's `note`, and the MCP `apply` tool returns it in that step's row.
The `README.md` that `cfq plan --emit-inputs` writes gives the same sentence under its table, naming that step's file.
A step that failed or was skipped carries none, and neither does a create, a grant, or an update whose request body
carries `PublishOption` itself (a plan edited by hand, or a library caller of `executeStep`).

What `apply` never does: delete a resource, revoke a permission, or re-decide create-versus-update.
A dashboard update that reaches a failed status is left unpublished (the previously published
version stays live). A permission removed from the definition stays on the resource until you
revoke it with `aws quicksight update-dashboard-permissions --revoke-permissions`. A `Space`'s
`update-space-resources` step adds resources only, and fails the step, with the resources and the service's messages named,
when the response lists any `FailedResourceOperations`.

## Synth

`cfq synth app.ts` runs the entry with `ts-node`; `cfq synth app.js` runs it with node; `cfq synth
app.py` runs `python3 app.py` against the jsii-generated `cfq_core` package. In every case the
entry constructs a `QuickSightApp` and calls `synth()`; `--outdir` reaches the app through the
`CFQ_OUTDIR` environment variable, which `QuickSightApp` reads when no `outdir` prop is given.
Python entries need `cfq_core` installed in the interpreter `python3` resolves to. TypeScript entries need
`ts-node` and `typescript` installed beside `@cfq/cli` (they are optional peer dependencies, so a plain
install does not fetch them); JavaScript entries need neither. `constructs` `^10.5.0` is a peer
dependency too, because `@cfq/core` loads it.

An entry file has one of the extensions `.ts`, `.js`, `.cjs`, `.mjs` or `.py`.

The command creates the output directory before it runs the entry and compares the directory's
identity (device and inode) afterwards. An entry that replaces the directory, with a rename or a
symlink, instead of writing into it is refused with `the app replaced cfq.out instead of writing
into it`, because the plan step would otherwise read an assembly the entry never wrote there.

`--timeout <seconds>` (a positive whole number) bounds the run: when the entry has not exited by then,
its process group is killed with `SIGKILL` and the command exits 2 with `the app did not finish within
<seconds> s`. Without the flag the run has no bound.

## Import

`cfq import dashboard --id sales-dash --out sales.ts` calls `DescribeDashboardDefinition` and
writes a TypeScript app whose `cfq synth` reproduces the same definition (without `--out`, the
source is printed to stdout and nothing is written). The definition is emitted as a struct literal
(member names camelCased, map keys kept); visuals that correspond to a `Qs*` builder carry a
`// builder: QsKpi` comment so you can replace the literal with the builder by hand. Every dataset
identifier the console chose is kept, and the props carry one `dataSets` declaration per identifier
bound to the arn the describe call returned (`{ identifier, dataSetArn }`), so the imported app
deploys against the same datasets and no identifier is rewritten. `analysis` uses
`DescribeAnalysisDefinition`; `data-set` uses `DescribeDataSet` and spreads the dataset members as
construct props. Permissions and tags are not imported; they are account-local.

## Validate

`cfq validate --assembly cfq.out` runs `RuleEngine.standard().runDefinition(...)` over every resource
in the assembly without touching AWS and prints one line per finding (`<rule id> <severity>
<construct> <path>: <message>`). Exit 1 when any finding has severity `ERROR`, 0 otherwise.
App-specific rule plugins are loaded by the app at synth time, not here; this command checks the
generic rule set only. The dataset-reference rules get each dashboard's or analysis's own declarations
as their known identifiers (`RunDefinitionOptions.knownDatasetIdentifiers`, the identifiers of the
entry's `datasets` map, and `RunDefinitionOptions.datasetSchemas`, a value for each identifier whose bound `DataSet`
entry carries `outputColumns` in the manifest, the schema `synth` judged; a `dataSetArn` binding and a bound entry with no
`outputColumns` are an unknown schema, left out of `datasetSchemas` and still known), so `CFQ-DATASET-004` flags a `${cfq:dataset:<identifier>}` placeholder only when the
entry declares no such identifier, the same placeholder `cfq plan` would refuse. A dataset whose
DataPrep chain binds another dataset of the app as a parent gets the same treatment: its known
identifiers are the source table ids of its own `datasets` map, so a `${cfq:dataset:<sourceTableId>}`
placeholder its body carries is flagged only when no bound parent is registered under that id.

## Library use

`@cfq/cli` also exports `runPlan`, `runApply`, `runImport` and `runValidate` (with `readAssembly`,
`describeDefinition`, `emitSource`, `decideSteps`, `waitForStatus`, `summarize` and `RESOURCE_OPS`) for
programs such as the `@cfq/mcp` server. Their `io` argument defaults to a silent logger with no terminal,
so `runApply` from a library needs `yes: true` or it refuses.

## Integration tests

`tests/integration/apply.test.ts` runs the real synth-plan-apply cycle against a sandbox account
and deletes what it created. It runs only with `CFQ_INTEGRATION_ACCOUNT` set and otherwise prints
`SKIP` with the reason. Preconditions and cleanup are in `tests/integration/README.md`.
