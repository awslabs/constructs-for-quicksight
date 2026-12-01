# @cfq/mcp

`cfq-mcp` is a Model Context Protocol server over stdio that exposes constructs-for-quicksight as
tools: offline validation of QuickSight definitions, calculated-field type checking, DataPrep chain
simulation, dataset-lineage payloads, URLs and markdown tables for the lineage viewer, formula rendering with the
KaTeX the formula widget loads, plan building, import of existing resources, and (opt-in) apply.

## Tools

| tool                  | input                                                                               | output                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | AWS access                                        |
| --------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `validate_definition` | `{ resourceType, resourceId, definition, schema?, datasetSchemas? }`                | `{ findings: RuleFinding[] }`; `datasetSchemas` is keyed by DataSetIdentifier; column entries are `{ name, qsType, nullable?, description? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | none                                              |
| `check_expression`    | `{ expression, schema, parameters?, calculatedFields?, analysisContext? }`          | `{ qsType, findings }`; a syntax error is a finding with rule id `CFQ-EXPR-000` and path `expression[<position>]`; `calculatedFields` are sibling expressions as text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | none                                              |
| `infer_types`         | `{ expressions, schema, parameters?, calculatedFields?, analysisContext? }`         | `{ types }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | none                                              |
| `simulate_dataprep`   | `{ input: TableSchema, chain: { version: 'v2' \| 'v3', json: { ... } }, options? }` | `SimulationResult`: `{ schema, findings, refusedAt? }`; `chain.json` is a `LogicalTableMap` for `v2`, an object holding `DataPrepConfiguration` plus `SemanticModelConfiguration` for `v3`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | none                                              |
| `synth_cli_plan`      | `{ assemblyDir, region?, profile?, planPath? }`                                     | `{ planPath, planSha256, steps: [{ constructPath, operation }] }`; writes the plan (every request body inlined) to `planPath`, default `<assemblyDir>/cfq.plan.json`, mode 0600; reads it back into one buffer, recomputes its digest and refuses (`PlanDigestMismatchError`, the cli's class) when it is not the plan's, so `planSha256`, `steps` and the digest describe one file                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | read-only `describe-*`; writes the plan file only |
| `import_dashboard`    | `{ id, kind, region?, profile?, inline?, outDir? }`                                 | `{ source }`; a source over 64 KiB is written under the out root, or returned inline when the call passes `inline: true` (not with `outDir`), up to a hard ceiling of 4 MiB; file output (`outDir`) needs the server started with `--out-root <dir>`, and every output path is confined under that directory and the tool refuses a path outside it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | read-only `describe-*`                            |
| `lineage_payload`     | `{ body, dashboardId, datasetNames? }`                                              | `{ swimlane, fragment }`: `swimlane` is the three-key payload the lineage viewer reads, `fragment` the encoded `#v=1&l=...` URL fragment; `body` is the formula payload body, `datasetNames` selects datasets by name and must name at least one when given                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | none                                              |
| `lineage_url`         | `{ body, dashboardId, viewerUrl, assumedViewerUrlLength?, datasetNames? }`          | `{ url, budget: { used, remaining, tight, limit } }`; `tight` means under 256 characters to spare; `datasetNames` narrows as in `lineage_payload`; `viewerUrl` is a literal https URL, a bare `${placeholder}` or a CDK token string whose text around the token is an https URL (a token needs `assumedViewerUrlLength`); over 2048 characters the result is `isError` (`ContentUrlTooLongError`) and still carries `budget`                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | none                                              |
| `render_formula`      | `{ tex, displayMode?, inline?, outDir? }`                                           | `{ prepared, html }` up to 4096 bytes or with `inline: true` (not with `outDir`); larger output goes to `<sha256>.html` under the absolute `outDir` as `{ file: { name, sha256, bytes, replaced? } }`; TeX over 64 KiB is refused, a page over 1 MiB is a `finding`; rendering that does not finish within 2 s, or runs out of memory (256 MiB worker heap), is terminated and returned as a `finding`; at most 2 renders run at once per server, later calls wait inside the call's time budget (up to 4 may wait), and a call past that is an error named `RenderBusyError`, to be retried, not a `finding`; file output (`outDir`) is available only when the server is started with `--out-root <dir>`; every output path is confined under that directory and the tool refuses a path outside it; KaTeX refusals are `{ prepared, finding }`; a KaTeX off the manifest's version or sha256 is refused | none                                              |
| `lineage_markdown`    | `{ body }` or `{ bodies }`                                                          | `{ markdown }`: two tables read from the formula payload bodies alone, each dataset with its source tables, joins and dashboards, and each dashboard with its datasets; give exactly one of `body` or `bodies` (a dataset shared by several dashboards is one row listing each)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | none                                              |
| `apply`               | `{ planPath, planSha256, region?, profile? }`                                       | `{ applyResultPath, applyResultSha256, results: StepSummary[] }`; each summary is `{ constructPath, operation, status, error?, versionNumber?, finalStatus?, note? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | writes; only with `--allow-apply`                 |

### render_formula and lineage_markdown

Both tools are offline and make no network call.

`render_formula` takes `{ tex, displayMode?, inline?, outDir? }` and renders the TeX with the KaTeX
copy that `@cfq/widgets` vendors, the same version the formula widget page loads: `trust` off,
`strict` set to `error`, and a fresh macro set for every call. It returns `{ prepared, html }` when the
output is under 4 KB or the caller passed `inline: true`. Larger output is written to
`<sha256>.html` under `outDir`, confined the way `synth_cli_plan` confines its plan file, and comes
back as `{ file: { name, sha256, bytes } }`, so a large page never lands in the model's
context by default. `outDir` must be an absolute path whatever the size of the output, and
`inline: true` cannot be given with it; both are input errors. File output (`outDir`) is available only
when the server is started with `--out-root <dir>`; every output path is confined under that
directory and the tool refuses a path outside it. A render that does not finish in time, or runs out
of memory, is a `finding`. At most 2 renders run at once per server; later calls wait inside the
call's time budget, and a call past 4 waiting is an error named `RenderBusyError`, to be retried. The file is written to a temporary
in `outDir` and renamed onto its name, so an interrupted write leaves no half-written page. The name
is the hash of the content: a file of that name with the same bytes is reused, and one with other
bytes is a broken earlier write and is replaced, which the result marks with `replaced: true`. TeX
over 64 KiB is refused, and a rendered page over 1 MiB is returned as a finding that names both
sizes. Rendering that does not finish within 2 s is terminated and returned as a finding. TeX that
KaTeX refuses is not a failure of the tool: the result is
`{ finding: { message }, prepared }` with KaTeX's message. The KaTeX script is checked against the
vendor manifest before it runs: its sha256 must equal the manifest's entry and its version must equal
`versions.katex`; otherwise the tool is refused, and the refusal names both values.

`lineage_markdown` takes `{ body }` or `{ bodies }` (exactly one), the formula payload body of
`lineage_payload` or several of them, and returns `{ markdown }`: the dataset table (source steps,
joins, dashboards) and the dashboard table (datasets), rendered by `LineageMarkdown` in
`@cfq/widgets` from the bodies alone. With `bodies`, a dataset shared by several dashboards is one
row listing each of them, and the 5 MiB input limit applies to the array as a whole. It needs no
list of families and no schema names. Cell text is escaped so a pipe, a backslash or a backtick in
a name cannot change the table's shape; names are CommonMark text, so markup in a name renders as
markup.

`lineage_payload` and `lineage_url` take an optional `datasetNames` that must name at least one
dataset; an empty list is an input error. `lineage_url` returns the whole budget, `used`,
`remaining`, `tight` and `limit`, on success and on the over-limit error alike.

Every failure is a tool result with `isError: true`. `structuredContent` then holds `{ findings }`
(validation failed), a `SimulationResult` whose `refusedAt` is set, or `{ error: { name, message } }`, where
`name` is the thrown error's name; for AWS calls that is the service error name (`ResourceNotFoundException`,
`AccessDeniedException`), for a `planPath` the assembly does not confine it is `PlanPathError`, for a manifest that names a file which is absent it is `AssemblyReadError` (the cli's reader refusal, text `manifest names <name> but the file is missing; re-run synth`), and for a plan `synth_cli_plan` read back whose recomputed digest is not the plan's it is `PlanDigestMismatchError` (the cli's class, the same one `apply` reports for an edited plan, whose message for a plan file that is not JSON or carries no digest is `<planFile> carries no digest; actual <actual>`). An `apply`
whose step failed is not a tool failure: `{ applyResultPath, applyResultSha256, results }` comes back as a
normal result, the failed step's row carrying `status: 'failed'` and its `error`, the later rows `skipped`,
and the result file on disk. An `apply` whose result file could not be written, whether or not any step ran, is
`isError` with `name` `ApplyResultWriteError`, a one-line text carrying every step's `<constructPath> <operation>
<status>` (`steps: none` for a plan with no steps), `error.summaries`, the full list of step summaries, and `error.code`,
the errno code of the failed write when there is one (`ENOSPC`, `EACCES`), so what ran is still reported, as text and
as data; one audit line per summary is written to stderr before that result returns, so the audit log holds too. Any
tool's arguments over 5 MiB of JSON are refused with `InputTooLargeError` before the tool runs; one expression text
over 250,000 bytes is refused with `ExpressionTooLargeError`; `infer_types` takes at most 1,000 expressions per call, and a `check_expression` or `infer_types` call that passes 10 s of wall time stops with a named error.
Arguments that do not match a tool's schema come back as an `isError` result whose text starts with
`Input validation error`.

No tool result carries a request body. `synth_cli_plan` writes the plan to disk and returns its path,
the sha256 of its bytes and a body-free step list; `assemblyDir` must be absolute (a relative one is refused: the
server's working directory is whatever the host launched it with, so the tool reads none and names no directory the
caller did not); `planPath` defaults to `cfq.plan.json` and must end in
`.plan.json` with a name before it (that check comes first; a bare `.plan.json` is refused too), a relative `planPath` is
taken under `assemblyDir` and an absolute one as given (this tool creates under the assembly it was given; `apply`, which
only reads a path you name in full, refuses a relative one, and the difference is deliberate), and the path must stay under
`assemblyDir` (a `planPath` whose missing tail climbs through `..` is refused, and so is any symlink in the path at or
below `assemblyDir`, dangling or not; a symlink in `assemblyDir`'s own path is resolved), the plan is written at the path
the confinement returned and that path is what comes back, an existing plan file there is replaced (a second call
succeeds; two calls running at once on one assembly are unsupported, as two concurrent `cfq` runs are: the last to finish
leaves its plan on disk), and an existing file there that is not a plan is refused before the plan is built (the check runs before
`runPlan`; a non-plan file placed there between that check and the write is replaced). `apply` refuses a `planPath` that does not end in `.plan.json`, or is a bare
`.plan.json` (`planPath must end in .plan.json (the gitignore guidance covers *.plan.json)`), reads only that file, refuses it when its sha256 differs from `planSha256` or when
its `digest` does not match its contents, always resolves the caller identity with STS `GetCallerIdentity`
(`profile`, else the default credential chain) before the first step and refuses when that account differs
from the plan's, and never reads a path the plan names. Every call goes to the plan's region: `region` is
optional, and when given it must equal the plan's (refused otherwise; the SDK environment's region is never
consulted, so the server needs no region configured). The refusal text names the account and the region the
run would have used. It returns body-free summaries; the full result, every `Credentials` value replaced by
`"<redacted>"`, is written beside the plan as `<planPath minus .plan.json>.apply.json` (`cfq.plan.json` gives
`cfq.apply.json`), mode 0600. A plan file inlines `DataSource` `Credentials`: keep `cfq.out/`, `*.plan.json`,
`*.apply.json` and `.cfq-*.tmp` out of version control (the four lines of the root and cli README gitignore guidance; the
last covers a temporary a crashed run left beside a plan written outside the assembly directory).

`apply` writes one JSON line per step to stderr:
`{"ts","tool":"apply","constructPath","operation","status","finalStatus"?,"error"?}`, on the failure path too: when the
result file could not be written, the same line is written for every step that ran before the `ApplyResultWriteError`
result returns.
The server keeps no state between calls except each server instance's count of running renders; the plan file is the only artifact. Hand the
`planPath` and `planSha256` that `synth_cli_plan` returned to `apply` as they are.

## Run

Run it from a checkout. Nothing publishes `@cfq/mcp` yet, so an unversioned npx run of that name today
either fails or runs a package somebody else owns under it, with your AWS credentials in its environment.

```
yarn install && yarn build
node /absolute/path/to/packages/mcp/dist/bin.js                # offline tools plus read-only synth_cli_plan and import_dashboard
node /absolute/path/to/packages/mcp/dist/bin.js --allow-apply  # also registers apply
node /absolute/path/to/packages/mcp/dist/bin.js --out-root /absolute/out/dir  # render_formula and import_dashboard may write files under it
```

The usage line is `cfq-mcp [--allow-apply] [--out-root <absolute dir>]`. File output (`outDir`)
is available only when the server is started with `--out-root <dir>`; every output path is
confined under that directory and the tool refuses a path outside it; a filesystem root is refused as --out-root. With the flag set, the ready line
appends `; out-root=<real path>`. For `import_dashboard`, a source over 64 KiB is written under the out
root, or returned inline with `inline: true` up to a hard ceiling of 4 MiB. The old flag name
`--formula-out-root` is refused with a usage error (exit 64).

After a release exists, run a pinned version: `npx @cfq/mcp@<version>`, with the version you reviewed.
Do not use an unversioned name, which fetches whatever is newest on every launch, and do not pass `-y`,
which skips the prompt npx shows before it installs a package it has not seen.

AWS credentials come from the usual SDK sources (environment, `AWS_PROFILE`, the shared config files).
The region does not: a profile's `region` setting is never read. Each tool takes it from these places,
first match wins:

- `apply`: the plan's region (the optional `region` argument must equal it).
- `synth_cli_plan`: the `region` argument, then the region in the manifest identity, then `AWS_REGION`, then `AWS_DEFAULT_REGION`.
- `import_dashboard`: the `region` argument, then `AWS_REGION`, then `AWS_DEFAULT_REGION`.
- the offline tools: none.

So with only `AWS_PROFILE` set and the region in the shared config file, `import_dashboard` needs a
`region` argument or one of the two variables. The server itself holds no credentials and, apart from the count of running renders, no state.

## Configure Claude Desktop and Claude Code

Claude Desktop reads `claude_desktop_config.json`; Claude Code reads a project `.mcp.json` or the
output of `claude mcp add`. Both take the same `mcpServers` object.

Offline and read-only (recommended default):

```json
{
  "mcpServers": {
    "cfq": {
      "command": "node",
      "args": ["/absolute/path/to/packages/mcp/dist/bin.js"],
      "env": { "AWS_PROFILE": "sandbox", "AWS_REGION": "us-east-1" }
    }
  }
}
```

With `apply` enabled. Use a profile whose credentials you are willing to let an assistant act with;
the tool cannot be made safer than the credentials it is given:

```json
{
  "mcpServers": {
    "cfq-apply": {
      "command": "node",
      "args": ["/absolute/path/to/packages/mcp/dist/bin.js", "--allow-apply"],
      "env": { "AWS_PROFILE": "sandbox", "AWS_REGION": "us-east-1" }
    }
  }
}
```

Claude Code one-liner equivalent of the first block:

```
claude mcp add cfq -e AWS_PROFILE=sandbox -e AWS_REGION=us-east-1 -- node /absolute/path/to/packages/mcp/dist/bin.js
```

The blocks above run the checkout after `yarn build`. Once a release exists, replace `node` and the path
with `npx` and `["@cfq/mcp@<version>"]` (a pinned version, no `-y`).

## Develop

```
yarn workspace @cfq/mcp test        # builds dist/, then runs jest (in-memory and stdio suites)
yarn workspace @cfq/mcp lint        # tsc --noEmit over src and tests: a type error in a test file fails here, not in test
```

Tests that touch `@cfq/cli` mock it; nothing in this package's test suite calls AWS.
