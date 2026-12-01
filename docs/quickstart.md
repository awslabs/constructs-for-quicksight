# Quickstart

This page builds one QuickSight dashboard from TypeScript, writes it to disk, checks it, and deploys it. The app has one data
source, one data set with a data-preparation chain, and one dashboard with a single KPI. You run four `cfq` commands. Only the
last two touch AWS.

## Before you start

- Node.js 22.13 or later, the `engines` requirement of this repository.
- `@cfq/core` and `@cfq/cli` installed in your project. The packages are not on a registry yet, so the steps depend on how you
  get them. [install.md](install.md) has them for each language.
- `constructs` `^10.5.0`, which `@cfq/core` loads.
- `ts-node` and `typescript`, which `cfq synth` needs to run a `.ts` entry. They are optional peer dependencies of `@cfq/cli`, so
  a plain install does not fetch them. A `.js` entry needs neither.
- AWS credentials for `cfq plan` and `cfq apply` only. They come from the AWS SDK default chain. `cfq synth` and `cfq validate`
  never call AWS.

Until the packages are published, nothing puts `cfq` on your `PATH`. After `yarn build` in your checkout, define it as a shell alias
for the built CLI, as [install.md](install.md) describes. Do not run it with `npx cfq`: nothing publishes that name yet, so `npx`
would fetch a package someone else owns.

```bash
alias cfq='node /path/to/constructs-for-quicksight/packages/cli/lib/bin/cfq.js'
```

## 1. Write the app

Save this as `app.ts`. It uses the placeholder account `123456789012`. Replace it with the account you plan to deploy to before
you run `cfq synth`. `synth()` writes the account into the manifest and into every ARN, so if you change it later, run `cfq synth`
again before `cfq plan`.

<!-- doctest: save-as=app.ts -->

```typescript
import {
  Dashboard,
  DataPrepV2,
  DataSet,
  DataSource,
  Expressions,
  Permissions,
  QsType,
  QuickSightActions,
  QuickSightApp,
  generated,
} from '@cfq/core';

// The app holds the resources. `cfq synth` sets CFQ_OUTDIR; run on its own, the app writes to ./cfq.out.
const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });

const warehouse = new DataSource(app, 'Warehouse', {
  resourceId: 'warehouse',
  name: 'Warehouse',
  typeProp: 'ATHENA',
  parameters: { athenaParameters: { workGroup: 'primary' } },
});

// A physical table plus a DataPrep v2 chain: keep rows with a positive amount, then add a column.
const sales = new DataSet(app, 'Sales', {
  resourceId: 'sales',
  name: 'Sales',
  dataSource: warehouse,
  catalog: 'AwsDataCatalog',
  schemaName: 'sales_db',
  table: {
    name: 'sales',
    columns: [
      { name: 'amount', qsType: QsType.DECIMAL },
      { name: 'region', qsType: QsType.STRING },
    ],
  },
  dataPrep: DataPrepV2.builder()
    .filter(Expressions.parse('{amount} > 0'))
    .createColumns([{ name: 'net_amount', expr: Expressions.parse('{amount} * 0.9') }])
    .toDataPrep(),
});

// One sheet with one KPI and a grid layout that places it. The visual names the data set by the identifier declared in dataSets.
new Dashboard(app, 'SalesOverview', {
  resourceId: 'sales-overview',
  name: 'Sales overview',
  dataSets: [{ identifier: 'sales', dataSet: sales }],
  permissions: [
    Permissions.user(app.identity, 'default', 'analyst', QuickSightActions.DASHBOARD_READER),
  ],
  definition: {
    dataSetIdentifierDeclarations: [],
    sheets: [
      {
        sheetId: 'overview',
        name: 'Overview',
        visuals: [
          {
            kpiVisual: {
              visualId: 'kpi-net-amount',
              chartConfiguration: {
                fieldWells: {
                  values: [
                    {
                      numericalMeasureField: {
                        fieldId: 'net-amount-sum',
                        column: { dataSetIdentifier: 'sales', columnName: 'net_amount' },
                        aggregationFunction: {
                          simpleNumericalAggregation:
                            generated.SimpleNumericalAggregationFunction.SUM,
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
        layouts: [
          {
            configuration: {
              gridLayout: {
                elements: [
                  {
                    elementId: 'kpi-net-amount',
                    elementType: generated.LayoutElementType.VISUAL,
                    columnSpan: 12,
                    rowSpan: 6,
                  },
                ],
              },
            },
          },
        ],
      },
    ],
  },
});

// Validates every resource, then writes the assembly. An error finding throws and writes nothing.
const { directory, manifest, warnings } = app.synth();
console.log(`${manifest.resources.length} resources in ${directory}`);
for (const w of warnings) {
  console.log(`${w.ruleId} ${w.severity} ${w.path}: ${w.message}`);
}
```

What each part does:

- `QuickSightApp` is the root construct. It holds the account, the region and the output directory. Every resource takes the
  app as its scope.
- Every resource needs a `resourceId`. That is the id QuickSight will know the resource by. Nothing derives it from the construct
  id.
- `DataSet` takes either `dataSource` (a construct) or `dataSourceArn`, and either `table` or `physicalTable`. The `table` here
  is a `TableSchema`. An ORM adapter can produce one for you; see [adapters/README.md](../adapters/README.md).
- `dataPrep` takes a chain from `DataPrepV2.builder()`. The chain is simulated when you synthesize, so a step that reads a
  column the table does not have is reported before anything reaches AWS. [concepts.md](concepts.md) covers what a refusal looks
  like.
- `Dashboard` binds the data set by the identifier in `dataSets`. The definition itself is the generated `DashboardVersionDefinition`
  struct in camelCase. `dataSetIdentifierDeclarations` stays empty because the binding supplies the declaration.
- The sheet's `layouts` entry places the KPI on the grid. Without it, rule `CFQ-LAYOUT-005` warns that the visual has no layout element.
- `Permissions.user` builds a grant. `synth()` writes grants to their own file. `cfq apply` only ever adds them.

## 2. Synthesize

```sh
cfq synth app.ts
```

`cfq synth` runs the entry with `ts-node`, passes the output directory to it in `CFQ_OUTDIR`, and then reads the assembly back.
The default directory is `cfq.out`. Use `--outdir <dir>` to change it. The command prints the app's own output and then the count:

<!-- doctest: output -->

```text
3 resources in /path/to/cfq.out
3 resource(s) in /path/to/cfq.out
```

The first line is the `console.log` in the program. The second is the command's. This app has a layout for its one visual and
produces no warnings. If the rules find warnings in your own app, the program prints one line per warning after the first line.

The directory now holds one set of files per resource, plus the manifest:

| File                                | What it is                                                                              |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| `manifest.json`                     | Every resource in dependency order, with the file names and the findings. Written last. |
| `manifest.run.json`                 | The hash of every file this run wrote, so a reader can tell two runs apart.             |
| `<path>.cli-input.json`             | The body of the QuickSight `create-*` call for that resource.                           |
| `<path>.template.json`              | The same resource as a CloudFormation template.                                         |
| `<path>.permissions.cli-input.json` | The permissions call. Only for a resource that has permissions.                         |
| `.gitignore`                        | One line, `*`, so the directory is never committed.                                     |

Here `<path>` is the construct path: `Warehouse`, `Sales` and `SalesOverview`. Every file has mode 0600 because a data source
request can carry credentials. [concepts.md](concepts.md) explains the layout, the manifest fields and what happens when a run
stops half way.

Synthesis is all or nothing. If any resource has an error finding, `synth()` throws, the entry exits with a non-zero code, `cfq synth`
exits 2, and nothing is written. Warnings do not stop it; `synth()` returns them and the program above prints them.

## 3. Validate

```sh
cfq validate --assembly cfq.out
```

This runs the standard rule set over every resource in the assembly without calling AWS. It prints one line per finding and a
summary:

```text
<rule id> <severity> <construct> <path>: <message>
<n> finding(s), <n> error(s) across <n> resource(s)
```

A run can list warnings. For example, `CFQ-LAYOUT-005` reports a visual that has no matching layout element on its sheet. The exit
code is 0 when there are no error findings, 1 when there is at least one, and 2 when the command cannot read the assembly. The
rule table is in [rules.md](rules.md).

`cfq synth` already ran these rules on the app. `cfq validate` is for an assembly that someone else produced, or one that came out
of CI.

## 4. Plan

<!-- doctest: illustrative reason="calls AWS and needs credentials" -->

```sh
cfq plan --assembly cfq.out --region us-east-1
```

Add `--profile <name>` to pick a profile from your AWS configuration. The plan makes one describe call per resource (a second for a new `Topic` or `TopicV2`), decides
whether each is a create or an update, and writes one self-contained file, `cfq.out/cfq.plan.json`, with mode 0600. Every
request body is inlined, every placeholder is resolved, and a `digest` covers the whole plan.

The plan refuses before the first QuickSight call if a request body names an account other than the one your credentials belong to.
That is why the account in the app must be the real one.

The plan file inlines data source credentials and the apply result sits beside it. Add these lines to your project's `.gitignore`
before you commit anything:

```gitignore
cfq.out/
*.plan.json
*.apply.json
.cfq-*.tmp
```

The plan compares nothing with the permissions or the definition a resource has today. An existing resource gets an update step on
every plan, and applying a dashboard or theme update adds a version each time.

## 5. Apply

<!-- doctest: illustrative reason="changes AWS and needs credentials and the digest cfq plan printed" -->

```sh
cfq apply --plan cfq.out/cfq.plan.json --plan-sha256 <the hex cfq plan printed>
```

`cfq apply` does these things in this order:

1. Checks the plan's `digest`. An edit that leaves the digest stale is refused. The digest is an integrity check, not a key: an
   editor can recompute it. `--plan-sha256` binds the file to the one `cfq plan` wrote, and `cfq apply` refuses any other bytes.
   A value that is not 64 hex characters exits 2 before the file is read. Without the option, only the digest is checked.
2. Calls STS `GetCallerIdentity` on the credentials it resolved and compares the account with the plan's. An explicit `--region`
   is compared too. On a mismatch it stops before any QuickSight call, prints one line, and exits 2:

   ```text
   cfq apply: the resolved credentials are account <a> in <r>; the plan was made for <account> in <region>
   ```

3. Prints the step table and asks you to confirm. `--yes` skips the question.
4. Runs the steps in plan order and waits on each resource's status.
5. Writes `cfq.out/cfq.apply.json` beside the plan, with one row per step. Every `Credentials` value in that file is replaced by
   `"<redacted>"`.

The first failed step stops the run. Nothing after it is attempted, and the exit code is 2. Steps before the failure stay applied;
`cfq.apply.json` records each step as `applied`, `failed` or `skipped`, so read it to see what changed in AWS.

`cfq apply` never deletes a resource, revokes a permission, or changes its mind between create and update. If you remove a grant
from the app, the principal keeps its access until you revoke it yourself, for example with
`aws quicksight update-dashboard-permissions --revoke-permissions`.

## The CDK route

If you deploy with the AWS CDK, skip `cfq plan` and `cfq apply`. `@cfq/cdk` turns the same app into one CloudFormation stack.
Delete the `app.synth()` call and its output lines from `app.ts`, put `export` in front of `const app`, and add a second file:

<!-- doctest: illustrative reason="imports app from ./app, which exports it only after the edit the text above describes" -->

```typescript
import { App } from 'aws-cdk-lib';
import { QuickSightStack } from '@cfq/cdk';
import { app } from './app';

const cdkApp = new App();
new QuickSightStack(cdkApp, 'QuickSight', {
  app,
  env: { account: '123456789012', region: 'us-east-1' },
});
```

`QuickSightStack` creates one `AWS::QuickSight::*` resource per core resource, in dependency order, with `DependsOn` and `Fn::GetAtt`
references between them. Run it with `cdk deploy` as usual. `@cfq/cdk` needs `aws-cdk-lib` `^2.278.0` and `constructs` `^10.5.0`
as peers. The [cdk README](../packages/cdk/README.md) covers static assets for the KaTeX widget, placeholders, and the checks the
CDK route does not run.

## Where to go next

- [concepts.md](concepts.md): the assembly, the manifest, placeholders, findings and exit codes.
- [limitations.md](limitations.md): what the library does not do and how each limit shows up.
- [architecture.md](architecture.md): how the packages fit together.
- [packages/core/README.md](../packages/core/README.md): the construct, data-preparation and expression APIs.
- [packages/cli/README.md](../packages/cli/README.md): every `cfq` command and option.
- [rules.md](rules.md): every validation rule.
