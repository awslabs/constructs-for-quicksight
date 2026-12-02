# @cfq/core

Amazon QuickSight definitions as constructs: the generated definition model, the builders, the
calculated-field expression DSL, DataPrep v2 and v3, the rule engine and synthesis to
`--cli-input-json` files and CloudFormation templates. Depends on `constructs` only; the CDK
adapter is `@cfq/cdk`.

Built with jsii for TypeScript, Python, Java, .NET and Go. No language has a registry package yet,
so [the install page](../../docs/install.md) shows how to install from a GitHub Release, pinned by
its tag, or use the local build output in each language. The package is at version 1.0.0 and
marked `stable`.

| Read this                                | For                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| [Quickstart](../../docs/quickstart.md)   | One complete app, from `cfq synth` to `cfq apply`                        |
| [Concepts](../../docs/concepts.md)       | The assembly layout, the manifest, placeholders, findings and exit codes |
| [Rules](../../docs/rules.md)             | Every rule the standard engine runs                                      |
| [Limitations](../../docs/limitations.md) | What the library cannot do, and how each limit shows up                  |

## What is in the package

| Area                 | Entry points                                                                                                                                 | What it does                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Constructs           | `QuickSightApp`, `DataSource`, `DataSet`, `Analysis`, `Dashboard`, `Theme`, `Topic`, `Folder`, `RefreshSchedule`, `TopicV2`, `Space`, `Flow` | The resources, and the app that synthesizes them                                                       |
| Generated model      | `generated.*`                                                                                                                                | One struct and enum per QuickSight definition type, generated from the CloudFormation registry schemas |
| DataPrep             | `DataPrepV2`, `DataPrepV3`, `DataPrepSimulator`                                                                                              | Data preparation chains for a DataSet, checked at synth time                                           |
| Expressions          | `Fn`, `Field`, `Param`, `Expressions`                                                                                                        | Calculated-field expressions as a typed tree                                                           |
| Builders and visuals | `SheetBuilder`, `QsKpi`, `QsTable`, `QsLineChart` and the other `Qs*` classes                                                                | Ergonomic layers over the generated model                                                              |
| Rules                | `RuleEngine`, `RulePlugin`, `IRule`                                                                                                          | Offline checks of a definition                                                                         |
| Assembly             | `QuickSightApp.synth()`, `@cfq/core/assembly`                                                                                                | The files `cfq` and the CDK adapter read                                                               |

### Importing

TypeScript imports from `@cfq/core`. The generated model is a submodule of the root, so a KPI visual struct
is `generated.KPIVisual`. In Python the module is `cfq_core` and the same struct is
`cfq_core.generated.KPIVisual`. Java, .NET and Go use the package names on the install page.

## Constructs

`QuickSightApp` is the root construct. It owns the identity (account, region, partition) and the output
directory, and it finds every resource below it in the construct tree.

| Resource          | `ResourceType` member | Props type             |
| ----------------- | --------------------- | ---------------------- |
| `DataSource`      | `DATA_SOURCE`         | `DataSourceProps`      |
| `DataSet`         | `DATA_SET`            | `DataSetProps`         |
| `Analysis`        | `ANALYSIS`            | `AnalysisProps`        |
| `Dashboard`       | `DASHBOARD`           | `DashboardProps`       |
| `Theme`           | `THEME`               | `ThemeProps`           |
| `Topic`           | `TOPIC`               | `TopicProps`           |
| `Folder`          | `FOLDER`              | `FolderProps`          |
| `RefreshSchedule` | `REFRESH_SCHEDULE`    | `RefreshScheduleProps` |
| `TopicV2`         | `TOPIC_V2`            | `TopicV2Props`         |
| `Space`           | `SPACE`               | `SpaceProps`           |
| `Flow`            | `FLOW`                | `FlowProps`            |

Each member's string value is the resource type name that `manifest.json` carries in `resourceType`:
`ResourceType.DATA_SOURCE` is `'DataSource'`, and so on down the table.

Every resource takes a `resourceId`, the service-side id. Nothing derives it from the construct path. The one
exception is `Flow`: the service assigns a flow its id, so the `resourceId` of a `Flow` is never sent. It is the
id of the flow's entry in `manifest.json` and the source of the logical id in the template `synth()` writes, so
it must be unique among the flows of an app. The files `synth()` writes take their names from the construct path,
for every resource. `permissions` and `tags` are optional on every resource, except
that a `Flow` takes no tags. `Analysis` and `Dashboard` share the base class `DefinitionResource`.

`QuickSightAppProps` has six optional members.

| Member              | Default                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| `outdir`            | `CFQ_OUTDIR`, else `cfq.out`. An empty string is refused, and so is an empty `CFQ_OUTDIR`       |
| `awsAccountId`      | Absent: renderings carry `{{account}}` for an adapter to fill. When given, it must be 12 digits |
| `region`            | Absent: renderings carry `{{region}}`. An empty string is refused                               |
| `partition`         | `aws`                                                                                           |
| `consoleUrlPattern` | `QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN`                                                     |
| `rules`             | `RuleEngine.standard()`                                                                         |

```ts
import { Permissions, QuickSightActions, QuickSightApp } from '@cfq/core';

const app = new QuickSightApp({
  awsAccountId: '123456789012',
  region: 'us-east-1',
  outdir: 'cfq.out',
});

// A grant for one user, ready to pass as `permissions` on a resource.
const readers = [
  Permissions.user(app.identity, 'default', 'analyst', QuickSightActions.DASHBOARD_READER),
];

const assembly = app.synth();
console.log(assembly.directory, assembly.warnings.length);
```

`Permissions` has the statics `user`, `group`, `namespacePrincipal`, `principal` and `merge`. `merge`
refuses a repeated principal instead of combining the entries. `QuickSightActions` holds fourteen
action sets, such as `DASHBOARD_OWNER`, `DASHBOARD_READER`, `DATA_SET_OWNER` and `FOLDER_VIEWER`. An
action name outside `quicksight:` plus letters and digits is refused.

`synth()` renders every resource in memory, runs the rule engine, and only then writes. An error finding
stops the write and throws. See [Concepts](../../docs/concepts.md) for the files and their order.

## DataPrep v2 and v3

A `DataSet` can carry a data preparation chain in its `dataPrep` prop. The two versions differ in what they
put into the request.

|                 | v2 (`DataPrepV2`)                                                                                                       | v3 (`DataPrepV3`)                                                                                                                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Request members | `LogicalTableMap`                                                                                                       | `DataPrepConfiguration` and `SemanticModelConfiguration`                                                                                                                                              |
| Builder         | `DataPrepV2.builder()`                                                                                                  | `DataPrepV3.builder()`                                                                                                                                                                                |
| Steps           | `project`, `rename`, `cast`, `createColumns`, `filter`, `tag`, `untag`, `overrideParameter`, `rawOperation`, and `join` | `importStep`, `joinStep`, `appendStep`, `castColumnTypesStep`, `renameColumnsStep`, `createColumnsStep`, `filtersStep`, `aggregateStep`, `projectStep`, `pivotStep`, `unpivotStep`, and `destination` |
| Sources         | The DataSet's own physical table, plus the right side of a join                                                         | `physicalTable` and `parentDataSet`                                                                                                                                                                   |
| Finish          | `toDataPrep()`                                                                                                          | `toDataPrep()`                                                                                                                                                                                        |

Both implement `IDataPrep`: a `version` (`DataPrepVersion`), a `requiresSpice` flag, and
`toDataSetProperties`. `requiresSpice` is true for a v3 Append, Aggregate, Pivot or Unpivot step and for a
v2 cast that sets a sub type. A `DataSet` with `importMode: 'DIRECT_QUERY'` refuses such a chain when you
construct it.

### What is simulated

`DataPrepSimulator.run(input, chain, options)` walks the chain against the input table's columns. Each
step reads the schema the previous step left. The first step it cannot accept ends the walk. The result is a
`SimulationResult`: the schema reached, the findings, and `refusedAt` (a `DataPrepRefusal` with `stepIndex`,
`stepId`, `kind`, `ruleId` and `message`) when a step was refused.

```ts
import { DataPrepSimulator, DataPrepV2, QsType, type TableSchema } from '@cfq/core';

const sales: TableSchema = {
  name: 'sales',
  columns: [
    { name: 'amount', qsType: QsType.DECIMAL },
    { name: 'region', qsType: QsType.STRING },
  ],
};

const chain = DataPrepV2.builder()
  .project(['amount', 'region'])
  .rename('region', 'Region')
  .toDataPrep();

const result = new DataPrepSimulator().run(sales, chain);
console.log(
  result.schema.map((c) => c.name),
  result.refusedAt,
);
```

A `DataSet` runs the same simulation at synth time. A refused chain becomes one error finding with a
`CFQ-DATAPREP-*` id, and a dashboard that binds the DataSet gets `CFQ-DATASET-009`. Every rule id is in
[Rules](../../docs/rules.md).

### What is not simulated

The simulator refuses what it cannot model rather than guess. Pivot and Unpivot steps, and parent columns
of type SEMISTRUCT, are refused with `CFQ-DATAPREP-018`. A custom `IDataPrep` that is not a `DataPrepV2` or
`DataPrepV3` is refused with `CFQ-DATAPREP-016`. The rules for v3 steps rest on measurements of the service.
[Limitations](../../docs/limitations.md) says what that means for you.

## Builders and visuals

The generated model has one struct per visual and property. The builders and the `Qs*` visual classes sit
on top of it and add defaults, naming and layout. You can mix them with raw generated structs.

| Layer           | Classes                                                                                                                                                                                                                 | Use it for                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Visuals         | `QsKpi`, `QsTable`, `QsPivotTable`, `QsLineChart`, `QsBarChart`, `QsComboChart`, `QsWaterfall`, `QsGaugeChart`, `QsHeatMap`, `QsScatterPlot`, `QsTreeMap`, `QsWordCloud`, `QsInsight`, `QsCustomContent`, `QsRawVisual` | One visual each, with its field wells and formatting |
| Text visuals    | `QsPageTitle`, `QsSectionHeader`, `QsSourceDataDate`                                                                                                                                                                    | Titles and headers                                   |
| Layout          | `QsGridLayout`, `LayoutRef`, `Col`, `QsSheet`, `SheetBuilder`                                                                                                                                                           | Placing visuals on a grid and building the sheet     |
| Controls        | `ParameterControl`, `SheetControlLayout`                                                                                                                                                                                | Parameter controls on a sheet                        |
| Dataset helpers | `DatasetDefinition`, `FieldRef`, `ParamBuilder`, `FilterBuilder`, `CalcFields`                                                                                                                                          | Describing columns, parameters and filters once      |
| Dashboards      | `DashboardDefinitionBuilder`, `DashboardFamilyBuilder`, `DatasetMap`                                                                                                                                                    | Assembling a definition from sheets                  |

`SheetBuilder` fixes ids as visuals are added and tracks the layout, so a sheet is a short chain of calls.

```ts
import { ColumnType, DataRole, SheetBuilder } from '@cfq/core';

const sheet = new SheetBuilder({ sheetId: 'overview', name: 'Overview', datasetId: 'sales' })
  .title('Sales overview')
  .kpi({
    title: 'Total sales',
    value: {
      column: 'amount',
      agg: 'SUM',
      colType: ColumnType.DECIMAL,
      dataRole: DataRole.MEASURE,
      datasetSource: 'sales',
    },
  })
  .toSheet();
```

`SheetBuilder` refuses a visual added twice, a visual that does not fit the grid, and an id already taken.
A refused call places nothing, so you can catch the error and keep using the builder.

## Rule engine

`RuleEngine.standard()` returns a new engine with every standard rule. `synth()` runs it, and so do
`cfq validate` and the MCP `validate_definition` tool.

| Member                                                         | What it does                                                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `run(ctx)`                                                     | Runs every rule against a `RuleContext` and returns the findings in rule order                        |
| `runDefinition(resourceType, resourceId, definition, options)` | Runs the rules on a plain definition object, with no construct. `options` is a `RunDefinitionOptions` |
| `withPlugin(plugin)`                                           | Returns a new engine with the plugin's rules added                                                    |
| `RuleEngine.ENGINE_RULE_ID`                                    | `CFQ-ENGINE-000`, the engine's own refusal                                                            |

`RunDefinitionOptions` has three optional members: `schema`, `datasetSchemas` (columns by dataset
identifier), and `knownDatasetIdentifiers` (the identifiers `CFQ-DATASET-004` accepts; it defaults to the
keys of `datasetSchemas`).

The engine reads PascalCase keys only. A definition with another top-level key gets
`CFQ-ENGINE-000` alone and no rule runs. A rule that throws becomes one error finding, and the other
rules still run. A rule that returns a finding under another id or severity than its own is reported, and
the engine never lowers a severity.

A plugin is an object with a `rules` array of `IRule` (`id`, `severity`, `summary`, `check(ctx)`). Use
your own vendor word in the id, as in `ACME-LAYOUT-001`. An id that starts with `CFQ-` is refused, and so
is a repeated id.

```ts
import { QuickSightApp, RuleEngine, RuleSeverity, type IRule, type RulePlugin } from '@cfq/core';

const noUntitledSheets: IRule = {
  id: 'ACME-LAYOUT-001',
  severity: RuleSeverity.WARNING,
  summary: 'Every sheet has a name.',
  check: (ctx) => {
    const sheets: Array<{ Name?: string }> = ctx.definition.Sheets ?? [];
    return sheets
      .filter((s) => !s.Name)
      .map((s, i) => ({
        ruleId: 'ACME-LAYOUT-001',
        severity: RuleSeverity.WARNING,
        path: `Sheets/${i}`,
        message: 'The sheet has no name.',
      }));
  },
};

const plugin: RulePlugin = { rules: [noUntitledSheets] };
const app = new QuickSightApp({ rules: RuleEngine.standard().withPlugin(plugin) });
```

A plugin runs when your app calls `synth()`. `cfq validate` reads an assembly from disk and runs the
standard rules only.

## Synth outputs

`synth()` writes the assembly directory and returns a `CloudAssembly` with `directory`, `manifest` and
`warnings`. For each resource it writes a `<stem>.cli-input.json` for the QuickSight CLI and a
`<stem>.template.json` for CloudFormation, plus a `<stem>.permissions.cli-input.json` when the resource has
permissions. `manifest.json` lists the resources in dependency order and is written last. Every file is
mode 0600. [Concepts](../../docs/concepts.md) has the manifest fields, the placeholders and the rules for
rerunning into an existing directory.

`@cfq/core/assembly` is a TypeScript-only subpath with the helpers that read and write an assembly, such
as `readAssemblyManifest` and `writePrivate`. `@cfq/cli` and `@cfq/cdk` use it. A jsii consumer does not
need it.

## Errors

Errors that construction can throw are classes in `@cfq/core/errors`. jsii does not allow a public class
that extends `Error`, so the subpath is TypeScript-only and is not in the Python, Java, .NET or Go
packages. The one exception is `DataPrepStepError`: it declares no base class (it is an `Error` through its prototype at run
time), so it is also exported from the package root and the type is present in every language binding. A thrown error
does not cross as that type outside TypeScript: it surfaces as the binding's jsii runtime error carrying the message, which
begins with `DataPrepStepError:` and holds the rule id. The Python smoke program records this
(`dataPrepStepErrorCatch` in its `error-name.json`: the exported class does not derive from `Exception`, and a thrown
one arrives as `RuntimeError`). In Python, catch `Exception` and match the message text; an `except` arm naming the class
raises `TypeError`. Catching by type is verified in TypeScript only.

```ts
import { ValidationError } from '@cfq/core/errors';
import { QuickSightApp } from '@cfq/core';

const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
// ... construct resources under `app` ...

try {
  app.synth();
} catch (e) {
  if (e instanceof ValidationError) {
    console.error(e.message); // "<n> finding(s)", then one line per finding
  }
  throw e;
}
```

| Class                                                                                          | Thrown when                                                                                |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `ValidationError`                                                                              | `synth()` meets an error finding. The message is `<n> finding(s)` and one line per finding |
| `DataPrepStepError`                                                                            | A DataPrep chain is refused while you build a DataSet or a builder step                    |
| `DataSetPropsError`                                                                            | `DataSetProps` has a shape that could never be judged, such as `dataPrep` with no `table`  |
| `DuplicateDatasetIdentifierError`                                                              | Two declarations of one Dashboard or Analysis use the same identifier                      |
| `InvalidDatasetIdentifierError`                                                                | An identifier is outside `^[A-Za-z0-9._-]{1,128}$`                                         |
| `InAppDataSetArnError`                                                                         | An arn names a DataSet of this app, or in a Space a Dashboard or Topic. Bind it instead    |
| `DependencyCycleError`                                                                         | Resources reference each other in a cycle. The message is the cycle, `A -> B -> A`         |
| `CaseFoldCollisionError`                                                                       | Two construct paths would write one file name on a case-insensitive file system            |
| `ExpressionError`, with `UnknownFunctionError`, `ParseError`, `ExpressionTypeError`            | An expression is unknown, malformed or ill-typed                                           |
| `DuplicateVisualIdError`, `UnplacedVisualError`, `VisualPlacementError`, `DuplicateSheetError` | A sheet breaks an id or placement rule                                                     |

In the other four languages a thrown error arrives as the jsii runtime error with the same `message`
text, so match the text. The no-throw paths return the same information as data and work in every
language: `QuickSightResource.validate()`, `RuleEngine.run`, and `DataPrepSimulator.run`.

## Function builders in the jsii targets

Every documented function has one static builder on `Fn`. The builder is named after the function
except where a jsii target language cannot use the name. These builders differ from the function
they render:

| Function           | Builder           |
| ------------------ | ----------------- |
| `switch`           | `switchCase`      |
| `in`               | `inList`          |
| `var`              | `variance`        |
| `distinct_count`   | `distinctCount`   |
| `distinct_countIf` | `distinctCountIf` |
| `toString`         | `toStr`           |

`toStr` renders the function `toString`: a static method named `toString` collides with
`System.Object.ToString` in the .NET target, which the C# compiler refuses. The rendered
expression text is unchanged by any of these names. The two alias functions, `percentile` and
`percentileOver`, have builders of the same names and render their own names.

## Values returned to a jsii consumer

A struct value that a jsii consumer reads is a plain object. The jsii kernel marks each struct it
returns, and it cannot mark a frozen object, so a grant in `permissions`, a row of
`DefinitionResource.SYNTH_RULE_ROWS` and `Dashboard.DEFAULT_PUBLISH_OPTIONS` are not frozen. The
arrays that hold them are frozen, so a `push` throws. Editing a grant you were handed, or
`Dashboard.DEFAULT_PUBLISH_OPTIONS`, changes nothing the construct renders: every rendering reads a
private copy (the grants a copy taken at construction, the publish defaults a deep-frozen copy
taken when the module loads), and each read of `permissions` returns a new copy of what is
rendered.

## Expressions

Calculated-field expressions are built as a tree and rendered to QuickSight expression text.

```ts
import {
  BinaryOp,
  BinaryOperator,
  Field,
  Fn,
  Level,
  Param,
  SortDirection,
  SortKey,
} from '@cfq/core';

const sales = new Field('Sales');
const year = new Field('Order Year');
const selected = Fn.parseInt(new Param('Year'));
const current = Fn.sumIf(sales, new BinaryOp(BinaryOperator.EQ, year, selected));
const share = Fn.percentOfTotal(Fn.sum(sales));
const ranked = Fn.rank(
  [new SortKey(Fn.sum(sales), SortDirection.DESC)],
  [new Field('Region')],
  Level.POST_AGG_FILTER,
);

current.render(); // sumIf({Sales}, {Order Year} = parseInt(${Year}))
share.render(); // percentOfTotal(sum({Sales}))
ranked.render(); // rank([sum({Sales}) DESC], [{Region}], POST_AGG_FILTER)
```

Every documented function has one static builder on `Fn`, generated from `src/expr/functions.json`
(128 functions; `verified: true` marks the entries whose documentation page was read and matched).
A function the catalog lacks has no builder; `new Raw('...')` renders any text and is reported as
unverified. The builders whose names differ from the functions they render are listed under
"Function builders in the jsii targets" above.

`TypeInference.infer(expr, schema, parameters)` returns the result `QsType` or throws
`ExpressionTypeError` (a TypeScript-only class from `@cfq/core/errors`) with the path of the failing
node. `ExpressionValidator.validate(expr, context)` returns `RuleFinding`s with ids `CFQ-EXPR-000`
to `CFQ-EXPR-014` (`ExprRules.IDS`). The standard engine runs the validator inside the rules
`CFQ-EXPR-020` and `CFQ-EXPR-021`, the two expression rows of [Rules](../../docs/rules.md); the lower
ids are the validator's own and have no row there.

`Expressions.parse(text)` reads expression text into the same tree, so text from an existing
dashboard can be typed and validated too. `Expressions.parseWithDiagnostics(text)` returns a
`ParseResult` whose `errors` are `{ message, position }` structs, so a syntax error is read without
a throw. Literals are built with `Lit.strValue`, `Lit.numValue`, `Lit.boolValue` and `Lit.nullValue`.

## Limitations

The library reads a pinned schema snapshot, checks definitions offline, and refuses some storage and
DataPrep shapes outright. [Limitations](../../docs/limitations.md) lists each one, where it bites, and the
finding id or error class you see.
