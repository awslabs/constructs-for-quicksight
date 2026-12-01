# constructs-for-quicksight

Amazon QuickSight dashboards, analyses, datasets, themes and topics are nested JSON documents.
This repository is a library for authoring them as code: typed builders over the CloudFormation
`AWS::QuickSight::*` definition model, a calculated-field expression DSL with type inference,
DataPrep v2 and v3 step chains with an offline simulator, a rule engine that checks definitions
before deploy, and adapters that turn ORM metadata into dataset schemas.

The core is TypeScript compiled with jsii, so one API is available in TypeScript, Python, Java,
.NET and Go. Validation is offline and schema-level: a definition can pass every rule and still be
refused by the service (see [Limitations and non-goals](#limitations-and-non-goals)).

Status: version 1.0.0, stability `stable`. Each release is a GitHub Release of a tag with every
language's build artifacts attached, and you pin that tag to install from it; see
[Install](docs/install.md) for how to install from a Release, or build and use the packages from a
checkout.

## Two ways to consume

### As CDK constructs

`@cfq/cdk` wraps every core resource in a construct that emits the matching `aws-cdk-lib`
`Cfn*` resource. Define the dashboard once with the `@cfq/core` builders and deploy it with the
CDK app and pipeline you already have.

### As generated configuration for the AWS CLI

`@cfq/core` has no CDK dependency. `cfq synth` runs your app entry with `CFQ_OUTDIR` set, and the
app's `synth()` writes the `cfq.out/` directory. It holds, per resource, one `--cli-input-json`
request body, one single-resource CloudFormation template and, when the resource has permissions,
a permissions request body. It also holds a manifest with the dependency order and a `.gitignore`
of `*`. Apply the files with `cfq apply`, which runs the plan through the AWS SDK with the
service's consistency waits, with `aws cloudformation deploy`, or with the AWS CLI directly:
`cfq plan --emit-inputs <dir>` writes the plan's steps in order as numbered
`aws quicksight <operation> --cli-input-json` files into `<dir>`, a subdirectory of the assembly
directory that it creates, with a `README.md` that lists them and their waits. Every file is the
step's resolved request body except the `update-dashboard-published-version` step, which is a
template: its `VersionNumber` is `0` and must be replaced with the version number that the
preceding `update-dashboard` response returned before the service accepts it. A `cfq.out/` file
is a direct CLI input only when the app had an account and region at synth time.

> [!IMPORTANT]
> A plan file inlines data source credentials, the apply result is written beside it, and a run
> that crashes can leave a `.cfq-<random>.tmp` temporary beside a plan written outside `cfq.out/`.
> None of them belongs in version control. Add these four lines to your project's `.gitignore`
> before the first `cfq plan`.

```gitignore
cfq.out/
*.plan.json
*.apply.json
.cfq-*.tmp
```

## Packages

The two jsii libraries carry one identifier per language. The Python names are the distribution
names of the wheels attached to each Release. The Java, .NET and Go names are placeholders until a
registry release is decided; [Install](docs/install.md) lists them with the install and build
steps.

| Language   | `@cfq/core`                                               | `@cfq/cdk`                                               |
| ---------- | --------------------------------------------------------- | -------------------------------------------------------- |
| TypeScript | `@cfq/core`                                               | `@cfq/cdk`                                               |
| Python     | `cfq-core` (module `cfq_core`)                            | `cfq-cdk` (module `cfq_cdk`)                             |
| Java       | `software.amazon.constructsforquicksight:cfq-core`        | `software.amazon.constructsforquicksight:cfq-cdk`        |
| .NET       | `Cfq.Core`                                                | `Cfq.Cdk`                                                |
| Go         | `github.com/awslabs/constructs-for-quicksight-go/cfqcore` | `github.com/awslabs/constructs-for-quicksight-go/cfqcdk` |

The Java packages are `software.amazon.constructsforquicksight.core` and
`software.amazon.constructsforquicksight.cdk`.

The command line, the MCP server and the widgets are plain TypeScript and run on Node 22.13 or
later. The ORM adapters are written in the language of the ORM they read and run on that language's
runtime; [adapters/README.md](adapters/README.md) names the runtimes.

| Package                                          | What it is                                                                                           |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| [`@cfq/cli`](packages/cli/README.md)             | The `cfq` command: `synth`, `plan`, `apply`, `import` and `validate`.                                |
| [`@cfq/mcp`](packages/mcp/README.md)             | The `cfq-mcp` stdio server. Its README lists the 11 tools; `apply` exists only with `--allow-apply`. |
| [`@cfq/nx-plugin`](packages/nx-plugin/README.md) | The Nx generators: `init` adds the packages to a project, `dashboard` writes a starter dashboard.    |
| [`@cfq/widgets`](packages/widgets/README.md)     | The KaTeX and lineage pages for a QuickSight custom-content visual. `@cfq/cdk` bundles it.           |
| [ORM adapters](adapters/README.md)               | SQLAlchemy, Prisma, Drizzle, TypeORM, JPA and Hibernate, EF Core, GORM and ent to a dataset schema.  |

## Quick start

Install from a GitHub Release as [Install](docs/install.md) describes, or build the packages from a
checkout as shown here.

> [!IMPORTANT]
> You need Node 22.13 or later (`.nvmrc` pins 22) and yarn 1 (classic), plus `constructs` `^10.5.0`
> beside `@cfq/core`. To run a `.ts` entry, `cfq synth` also needs `ts-node` and `typescript`
> beside `@cfq/cli`. They are optional peer dependencies, so a plain install does not fetch them;
> a `.js` entry needs neither. `cfq plan` and `cfq apply` read AWS credentials from the SDK default
> chain. `cfq synth` and `cfq validate` never call AWS.

From the repository root, install and build:

```bash
yarn install
yarn build
```

When you run from a checkout, `cfq` is a shell alias for
`node /path/to/constructs-for-quicksight/packages/cli/lib/bin/cfq.js`, which the
[install page](docs/install.md) sets up.

Write an app that builds a `QuickSightApp`. The tested program is
[`smoke/typescript/quickstart.ts`](smoke/typescript/quickstart.ts), the same app that the
[quickstart](docs/quickstart.md) builds step by step. Its first half declares the app, a data
source and a data set with a DataPrep v2 chain:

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
```

The file goes on to declare a `Dashboard` with one KPI, then calls `app.synth()`, which validates
every resource and writes the assembly. Save the full program as `app.ts` and run:

```bash
cfq synth app.ts
cfq validate --assembly cfq.out
cfq plan --assembly cfq.out --region us-east-1
```

For the full program, `cfq synth` prints the program's own output, then the command's count. These
are the two lines [the quickstart](docs/quickstart.md) records:

```text
3 resources in /path/to/cfq.out
3 resource(s) in /path/to/cfq.out
```

`cfq validate` prints one line per finding, then `<n> finding(s), <n> error(s) across <n> resource(s)`.
`cfq plan` writes `cfq.out/cfq.plan.json` and prints `wrote <file> (<n> steps)`.

`cfq plan` takes the region from `--region`, else from the region the app was built with (the
manifest identity), else from `AWS_REGION` or `AWS_DEFAULT_REGION`. The quickstart app sets a
region, so `--region` is optional there. `cfq apply --plan cfq.out/cfq.plan.json` checks the plan's
digest and then the caller's account (STS `GetCallerIdentity`) before any QuickSight call, asks for
confirmation unless you pass `--yes`, and never deletes a resource or revokes a permission.

## Documentation

The [documentation index](docs/README.md) lists every page. The main ones:

- [Install](docs/install.md): package identifiers per language and how to build them.
- [Quickstart](docs/quickstart.md): a complete app, from synth to apply.
- [Concepts](docs/concepts.md): the assembly layout, manifest, placeholders and findings.
- [Rules](docs/rules.md): every rule the engine runs, with its severity.
- [Limitations](docs/limitations.md): what the library does not do and how that shows up.
- [Architecture](docs/architecture.md): how the packages fit together.
- API reference: [`@cfq/core`](packages/core/API.md) and [`@cfq/cdk`](packages/cdk/API.md), generated from the jsii assemblies.
- [Changelog](CHANGELOG.md).

## Limitations and non-goals

- Validation is offline and schema-level. A definition can pass every rule and still be refused by
  the service, and `cfq apply` then stops at the first failed step.
- `cfq plan` compares nothing with the deployed state, so every existing resource gets an update
  step on every plan.
- `cfq apply` never deletes a resource or revokes a permission. Remove those with the AWS CLI.
- The generated model is as current as its schema snapshot. A QuickSight property added after the
  snapshot has no member until the model is regenerated.
- On Windows the 0600 file mode does nothing, so keep the assembly directory private.

The [limitations page](docs/limitations.md) lists the rest and how each one shows up.

## Repository layout

`packages/core` and `packages/cdk` are jsii libraries managed by projen from the root
`.projenrc.ts`. `packages/cli`, `packages/widgets`, `packages/mcp`, `packages/nx-plugin` and
`packages/schema-gen` are plain TypeScript packages sharing `tsconfig.base.json`.
`adapters/<language>/` holds the ORM adapters, each in its own language, with the helpers the
TypeScript adapters share in `adapters/typescript/common` and the Go wire helpers in
`adapters/go/cfqwire`. `smoke/` holds the five-language smoke programs and `tools/parity/` the
parity tool; both are yarn workspaces. `docs/` holds the documentation and `docs/measurements/` the
records of service behavior that some rules cite. The API reference for the two jsii libraries is
generated: [`packages/core/API.md`](packages/core/API.md) and
[`packages/cdk/API.md`](packages/cdk/API.md).

## Developing

Node 22 and yarn 1 (classic). `yarn install`, then `yarn build`, `yarn test`, `yarn lint`.
After editing `.projenrc.ts` run `yarn projen`; never edit a file that starts with the projen
marker comment. `yarn scrub-check` runs the information-boundary scan by hand through
`scripts/scrub-check.sh`, before a push and before a release. See [CONTRIBUTING.md](CONTRIBUTING.md)
and [RELEASE.md](RELEASE.md).

## Getting help

Open an issue before a larger change, as [CONTRIBUTING.md](CONTRIBUTING.md) asks. Report a
vulnerability through the routes in [SECURITY.md](SECURITY.md), not in a public issue.

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).
