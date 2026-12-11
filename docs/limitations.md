# Limitations

What the library and its tools cannot do, where each limit shows up, and what you see when you reach it.
The package is at version 1.0.0 and marked `stable`; the API follows Semantic Versioning.

Finding ids (`CFQ-...`) are listed in [Rules](./rules.md). Exit codes are explained in
[Concepts](./concepts.md). An error class name means a TypeScript consumer can import the class from
`@cfq/core/errors`; in the other four languages the same text arrives as the jsii runtime error, so match
on the message.

The ids `CFQ-EXPR-000` to `CFQ-EXPR-014` belong to the expression validator. They are not rows of Rules: the
validator runs inside the two rules `CFQ-EXPR-020` (calculated fields) and `CFQ-EXPR-021` (dataset
transforms), which are listed there, and its findings are reported through them.

## The model and the catalog

| Limitation                                                                                                                                                                                                                                                                                                                       | Where it bites                              | How you see it                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The generated model is only as current as its schema snapshot. A QuickSight property added after the snapshot has no member.                                                                                                                                                                                                     | Building a definition with a new property.  | The member is missing from the `generated` types, so the compiler rejects it (TypeScript) or the attribute does not exist (the other languages). The `schema-drift` and `schema-refresh` CI jobs report the gap. Regenerating closes it. See [the schema-gen README](../packages/schema-gen/README.md).                                                                                                                        |
| The function catalog is built from the QuickSight documentation. A function the documentation omits or misdescribes is unbuildable or mistyped until the catalog is corrected.                                                                                                                                                   | Calculated fields and DataPrep expressions. | `Fn` has no static builder for the function. Use `new Raw('...')`, which renders any text. A parsed `Raw` is reported as unverified with `CFQ-EXPR-009`, a warning.                                                                                                                                                                                                                                                            |
| Validation is offline and schema-level. A definition can pass every rule and still be rejected by the service for a constraint nobody documented.                                                                                                                                                                                | `cfq apply`, or a CDK deployment.           | The service call fails. `cfq apply` stops at the first failed step, names the resource and the operation, writes the result file, and exits 2. A new rule is the fix.                                                                                                                                                                                                                                                          |
| Sibling calculated fields may reference one another at most 256 deep (a reference chain, not one expression's nesting), and an expression is typed through at most 512 levels of sibling bodies. A calculated field validated by itself is counted from its own first level, so the field and a reference to it get one verdict. | A long chain of calculated fields.          | CFQ-EXPR-014 with `Calculated fields nest deeper than 256 levels: <first> -> ... -> <last>`, `Expressions nest deeper than 512 levels through calculated field <first>`, or, for an expression that names no calculated field and nests deeper than 512 levels, `Expression nests deeper than 512 levels`. A tree built without the parser that ends the stack is refused as `Expression nests too deeply to be typed` at `$`. |
| `mod()` does not check the type of its arguments. `mod('a', 2)`, `mod({label}, 2)` and `mod({shipped}, 2)` are accepted and typed DECIMAL, where the `%` operator refuses a STRING or DATETIME operand.                                                                                                                          | `mod()` over a string or a date.            | No finding for the call. The same operation written with `%` is refused: `Incompatible type for arithmetic: left operand is STRING`. No measurement says that the service refuses `mod()` over such an operand, so the library keeps the type it gave in 1.0.0.                                                                                                                                                                |

For a NUMERIC_RANGE filter, `rangeMin` and `rangeMax` set both the starting selection and the slider's full extent; a viewer can
narrow the range but not widen it. A Slider needs `rangeMin` below `rangeMax`, and a NUMERIC_RANGE filter takes no parameter.

A TIME_RANGE filter takes no `parameter` and no `value`, and the viewer sets its range in the control. To read the two ends from
DateTime parameters instead, set `rangeMinParameter` and `rangeMaxParameter` together, under two different names of letters and digits;
`rangeMinDefaultExpression` and `rangeMaxDefaultExpression` give each parameter its rolling-date default. The filter then emits one
filter group whose time range filter reads the two parameters and includes both ends, and each dashboard the filter reaches declares both parameters (a dashboard it does not reach declares an end only when something there reads it).
A parameter that a dashboard or a dataset declares keeps its own declaration, its control and its title included. A declaration that
holds no default takes the default of the filter's member for that end, and one that holds an equal default (the same expression and,
for a default that reads a column, the same dataset) is left as it is. A declaration whose own default differs from the member is
refused when the dashboard builds. The refusal names the filter, the member, the declaration's default and who declares the end, and asks
to remove that default so that the filter's default applies, or to make it equal to the member; it never asks to remove the
declaration. So a dashboard that the filter's pair reaches cannot give the end a default other than the filter's member. Filters that
set different members for one declared end are refused together, each named; the refusal asks for one value in every filter and, when
the declaration holds a default of its own, to remove it or make it equal to that value in the same step. A default that reads a column
reads one dataset, so filters on different datasets cannot share one, and the refusal prints the dataset beside each such member. A
dashboard that the pair does not reach, because its group is scoped onto none of the dashboard's sheets, keeps the declaration as it
is written. Reach follows the rule that scopes the filter's group onto the dashboard's sheets: a filter that leaves `sheets` unset
reaches every dashboard. A pair, or a Category, Numeric or Time filter that binds one `parameter`, whose `sheets` is an empty list is on
no sheet, so it reaches no dashboard, also when a filter of one dataset names `visuals` beside it: it writes no group or control on any
of them, whatever its `controlSheets` name, and declares nothing on one where nothing reads what it binds; a filter of several datasets
still writes its `_filter_*` calculated field, which reads only its columns, on each dataset it maps. A filter that names `sheets`
reaches the dashboards that have one of them, the generated overview included, so a filter that names only the overview reaches every
dashboard. A filter that names `visuals` is the exception: its group is scoped through the sheets the dashboard has besides the
overview, so naming the overview adds no sheet to it, and a filter that names `visuals` and only the overview, or the overview and
sheets the dashboard lacks, does not reach that dashboard. A plain filter, one that binds no parameter, with a `control` is scoped by
its `sheets` too, and its control follows that scope: a cross-sheet control, which shows the filter's default control, when the scope
holds more than one sheet of the dashboard or `sheets` is unset, and the control of the filter's own kind, with its title, when it holds
one sheet other than the generated overview: the service documents a filter's default control as applying only to a filter scoped to multiple sheets.
A plain filter with a `control` whose `sheets` name only the generated overview filters the overview and shows no control.
When a filter reaches the dashboard through the overview alone, no control of its own can land there, so the refusal offers a default,
a control on a declaration, or an action that sets the parameter, and not a control on the filter, unless several filters declare the
parameter alike: it then asks for the same control on every filter that binds it. `controlSheets` keeps the pickers off a sheet that the group is on, and
plays no part in reach; no control or picker is placed on the generated overview. The check of an end with no control and
no default reads the filters that reach the dashboard in the same way, and a filter that does not reach the dashboard only for an end or
the `parameter` that the filters which do not reach it declare there because something there reads it. That declaration has to be settable there as well, by a
default, a control or an action that sets it, unless only pairs bind it and only a `${name}` in a text or a read under a disabled action
or filter group names it: such an end is declared with the default that its pairs give it, or with NOW() when they give none or give it different defaults, and is never refused for that
read. When a declaration that has to be settable is not, the dashboard is refused: the refusal names the filter, the parameter and what
reads it, and says that the filter reaches no sheet of the dashboard and, when the filter has a control, that the control does not count,
since its picker lands only on sheets that the dashboard does not have. It asks for a declaration of the parameter there, of the type that
the filter needs where it needs one, with a control or a default, for an action that sets it, or, unless a filter of a kind other than Time
binds the parameter through `parameter`, for a default on the filter: `rangeMinDefaultExpression` or `rangeMaxDefaultExpression` for an
end that one pair alone binds, `defaultExpression` for the parameter of a Time filter that alone binds it, and the same default, other
than a MIN or MAX of a column, on every filter when several bind it. It never asks for a control on the filter.
A filter that binds a pair writes no filter control, so it takes no `title`, and `sheets` and `visuals` keep their scope beside a control:
`DATE_TIME_PICKER` adds one date picker parameter control per end, titled with the parameter's name. `filterTimeRange` adds that control
when the spec gives none, also when it names `visuals`. `controlSheets: []` keeps both pickers off every sheet, and every language can
write that, where `control: undefined` asks for no control at all in TypeScript only. A Time filter that binds one `parameter` and
names `visuals` gets no default picker, as in 1.0.0; pass `control: DATE_TIME_PICKER` for one. Where the control of a filter that binds one
`parameter` and a control that a declaration of that parameter places both reach a sheet, the sheet keeps the filter's control, which takes
its title from the filter and not from the declaration's `controlTitle`, since the filters' controls are placed before the declarations'
and a sheet keeps the first control made for a parameter; an end of a pair follows the opposite rule, next. An end whose own declaration
carries a control (`ParameterSpec.control`) keeps that control on the sheets the
declaration names in `sheets`, or on every sheet when it leaves `sheets` unset. The declaration's `sheets` place its control and remove no picker
from the sheets they leave out: on any other sheet the end keeps the date picker, which takes the declaration's `controlTitle` when the
declaration places its control on a sheet of the dashboard and has one, so the parameter shows under one title; to title an end's picker,
declare that parameter as a DATETIME parameter with a control and a `controlTitle`, and name the sheets of the filter's pickers in its own
`sheets` when there are any (the sheets the filter applies to that its `controlSheets` also allow), since a declaration that leaves
`sheets` unset puts its control on every sheet. The declaration takes the filter's default
member for that end when it holds no default of its own. `controlSheets` on the filter is a list of sheet keys that show the control,
among the sheets the filter applies to: a control shows only on a sheet that both this list and `sheets` name, or on a sheet of this list
when the filter leaves `sheets` unset. The pickers of both ends follow that rule, and an empty list shows them on none. Known limitation: that
intersection places the pickers of a bound `parameter` and of a pair; a plain filter's own filter control is not placed by `controlSheets`.
With no control, or with `controlSheets: []`, each end needs a default, a control from another source, or an action on the dashboard
that sets it, and every refusal of an end that nothing sets offers to add such an action; the refusal names `rangeMinDefaultExpression`
or `rangeMaxDefaultExpression` for an end that one filter alone declares.
For an end that several filters declare alike, it asks to declare the parameter once, of the type that the filter it names needs where it needs one, with
a control or a default, to add an action that sets it, or to give every filter the same control or the same default other than a MIN or MAX of a column.
It does not offer the same default when a filter of a kind other than Time binds the parameter through `parameter`, nor, saying why, the
same control when `controlSheets` keeps the control of the filter it names off every sheet that the filter applies to. For an end a dashboard or a dataset declares that no default member of a filter reaches, it asks for a
default of each declaration, named by its owner. A Time filter that alone makes its parameter is asked for its own `defaultExpression`,
as a pair is asked for its member. When `controlSheets` leaves out every sheet that a filter with a control applies to, the control sits
on no sheet, and the refusal asks to name a sheet in `controlSheets` where it would otherwise ask for a control that the filter already
has; for a parameter or an end that several filters declare alike, which is asked for no control on the filter, it says instead why it does not
offer the same control on every filter.
Only a TIME_RANGE filter declared on a column takes the pair:
other filter kinds, an OR group, an OR sub-filter, and a multi-dataset filter (one with `datasets`) refuse it, and so does a pair with
one end missing. A refusal that sends a spec that sets one end to a TimeRange filter names the end that filter still has to bind, and
one that sends a default member alone to a TimeRange filter names both parameters. An OR group's `datasets` map is read by no builder path, so its columns are not checked and it adds no
calculated field; only its keys are read, by the checks of `nullLabels`. A Time filter's own `defaultExpression` beside a dashboard's or a
dataset's declaration of its parameter is read as a pair's default member is: the declaration takes it when it holds no default, an
equal default is left as it is, and any other is refused when the dashboard builds.
Datasets that declare the same pair identically share one group, where the field of that name of each of them is DATETIME, or is a
calculated, dataset calculated or dashboard field that declares no type; pairs on a field of another type, or on a name that a dataset
holds no field of, are refused with the field change that builds, whether several datasets declare the pair or one does. Pairs that
differ in `sheets` alone keep a group each, under an id that carries their sheets and their dataset's identifier: the pairs of several
datasets always, and the pairs of one dataset where their groups differ on the dashboard.

```ts
import { ColumnType, DataRole, DatasetDefinition, FilterControlType } from '@cfq/core';

const dataset = new DatasetDefinition({ name: 'orders' }).column({
  name: 'order_date',
  columnType: ColumnType.DATETIME,
  friendlyName: 'Order Date',
  dataRole: DataRole.DIMENSION,
  description: 'The date the order was placed',
});

dataset.filterTimeRange({
  column: 'order_date',
  rangeMinParameter: 'StartDate',
  rangeMaxParameter: 'EndDate',
  rangeMinDefaultExpression: "addDateTime(-1, 'MM', truncDate('MM', now()))",
  rangeMaxDefaultExpression: "addDateTime(-1, 'SS', truncDate('MM', now()))",
  control: FilterControlType.DATE_TIME_PICKER,
  sheets: ['sales'],
  visuals: ['visual-a', 'visual-b'],
});
```

## Resource types

The registry lists 28 `AWS::QuickSight::*` types in the 2026-11-30 snapshot. The generated model covers 17 of them, every one that is BI content.

- Eleven have a construct in `@cfq/core`: DataSource, DataSet, Analysis, Dashboard, Theme, Topic, Folder, RefreshSchedule, TopicV2, Space and Flow.
- Six are model only: Template, VPCConnection, Brand, KnowledgeBase, Agent and ActionConnector. The
  `generated` submodule has their structs and enums. There is no construct for them, so `QuickSightApp` cannot hold one and
  `cfq` has nothing to plan or apply.
- Eleven are left out on purpose, because they administer an account or record a job and are not BI content:
  ApprovalPolicy, Assignment, CustomPermissions, Customization, DLPSetting, Group, LimitsProfile and
  OAuthClientApplication administer an account, and AssetBundleExportJob, AssetBundleImportJob and Ingestion record a job.

## JSON documents

A member that its schema leaves untyped, such as the definition of a Flow or the template of a KnowledgeBase, is a JSON document: `any`
in the model, whose doc says that a `null` anywhere in it is refused and that nothing else in it is validated. CloudFormation refuses a
null anywhere in a template, which is why. Whether a document is written as it was given depends on the writer, and the doc says nothing
of it.

The request body that `toApiBody` writes carries it as it was given: the writer respells the members around the document and none inside
it (DataSource, RefreshSchedule, Topic, TopicV2, Space and Flow write their request bodies with it). `toCfnJson` is the same walk for a
template, without the API's respellings and nests, and Flow writes its template with it, so a Flow's template carries the document as it
was given too. The template conversion (`toApiJson`) starts from no resource and respells a document like any other value, and so does a
request body built with `toApiJson` and `applyApiShape`, as those of Analysis, Dashboard, DataSet, Folder and Theme are. A test in
`@cfq/core` lists the constructs that lead to a document, each with the rows that prove it, and fails for a construct that leads to one
and is not listed. Flow and KnowledgeBase are the two resources whose documents the generated tables name, and a construct for one of
them has to prove that both its template and its request body keep the document as it was given. Flow has that proof, and KnowledgeBase
has no construct.

A `Flow` takes its document as `flowDefinition`, which is required. The constructor copies it, so an object changed afterward changes
nothing that is written, and an object that two keys share is written as two copies. Each kind of value is refused or carried as
follows:

- `undefined`, or no `flowDefinition` at all, is refused by `new Flow(...)` with `<construct path>: flowDefinition is required`.
- A value JSON cannot carry is refused by `new Flow(...)`: a function, a symbol, a bigint, `NaN`, `Infinity`, `-Infinity`, an array
  entry that is `undefined` (a hole of a sparse array too), a `Date` (an invalid one too), a `Map`, any other class instance, and an
  object that holds itself. The message names the member, the path of the value inside the document and what it is:
  `<construct path>: flowDefinition must be plain data (objects, arrays and scalars); flowDefinition: $.a[1] is an undefined array entry; ...`.
  A model that did not come through the constructor is refused the same way by `toApiBody` and `toCfnJson`, in the words of a JSON
  document: `toApiJson: $.flowDefinition.a[1] is an undefined array entry; ...`.
- `null`, as the document or anywhere inside it, is carried by the constructor and by every rendering, and refused by the generated
  validator (`CFQ-SCHEMA-001`) at `synth()` and in `validate()`: `null is not allowed in a JSON document`, at the path of the `null`,
  which is `/FlowDefinition` for the document itself and `/FlowDefinition/steps/0/next` for one inside it. `QuickSightFlow` runs that
  one rule for a flow when a CDK app synthesizes, through the app's rule set as `synth()` does, so an app whose rule set leaves it out
  is checked by neither. A required `flowDefinition` that is left out is `missing required member`, not this.
- Text that starts like a dataset placeholder, `${cfq:dataset:`, may not appear anywhere in a document, in a key or in a string. The
  create request, the update request and the template refuse it when they are rendered, by `synth()` and by a CDK adapter alike, and
  `synth()` and `validate()` report a string earlier, with `CFQ-DATASET-004`. Both errors are about a DataSet binding, which does not
  apply to a flow: it binds no DataSet.
- An object member set to `undefined` is left out of every rendering, as `JSON.stringify` leaves it out.
- Everything else JSON carries is carried as given: a string, a number, a boolean, an array, an object, an empty one of either, keys that
  are no member name, an empty key, and keys named like a member (`Name`, `permissions`). The create request, the update request and the
  template that `synth()` writes hold the same bytes, and no key is respelled, refused or dropped. The template of a CDK stack differs in
  the ways listed under Data sources and the CDK adapter below.

## DataPrep

| Limitation                                                                                                                                                                                             | Where it bites                                           | How you see it                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The DataPrep v3 rules rest on measurements of the service taken on 2026-11-03; every record is under docs/measurements/.                                                                               | Any v3 chain, and v2 casts, joins and expressions.       | The rule ids `CFQ-DATAPREP-001` to `-023` are the surface. The questions behind them are in [the measurement index](./measurements/MEAS-INDEX.md); sixteen are recorded, eight of them partially (MEAS-1, MEAS-3, MEAS-5, MEAS-7, MEAS-8, MEAS-9, MEAS-10 and MEAS-13), and MEAS-16 is open. The integration test arm re-runs the measured cases and is the only detector of a change. |
| After a projection, the simulator models one direct rename that re-introduces a projected name; a rename chain or another operation on the dropped source in between is refused with CFQ-DATAPREP-001. | A v2 chain that projects, then renames a dropped column. | `CFQ-DATAPREP-001`.                                                                                                                                                                                                                                                                                                                                                                    |
| Pivot, Unpivot and parent columns of type SEMISTRUCT are not simulated.                                                                                                                                | A v3 chain that uses them.                               | Synth refuses with `CFQ-DATAPREP-018` and the simulation stops at that step.                                                                                                                                                                                                                                                                                                           |
| An aggregate function with no recorded result type is refused.                                                                                                                                         | A v3 Aggregate step.                                     | `CFQ-DATAPREP-017`.                                                                                                                                                                                                                                                                                                                                                                    |
| Only chains built from this package's `DataPrepV2` and `DataPrepV3` are simulated.                                                                                                                     | A custom `IDataPrep`.                                    | `CFQ-DATAPREP-016`.                                                                                                                                                                                                                                                                                                                                                                    |
| A chain that needs SPICE cannot run in direct query mode. A v3 Append, Aggregate, Pivot or Unpivot step, and a v2 cast that sets a sub type, need SPICE.                                               | A `DataSet` with `importMode: 'DIRECT_QUERY'`.           | The `DataSet` constructor refuses the chain.                                                                                                                                                                                                                                                                                                                                           |
| A refused chain stops at the first bad step.                                                                                                                                                           | Any chain.                                               | One error finding and a `DataPrepRefusal` (`stepIndex`, `stepId`, `kind`, `ruleId`, `message`). A Dashboard or Analysis that binds the DataSet also gets `CFQ-DATASET-009`. `cfq synth` exits 2 on a refusal, and `cfq validate` exits 1 on any error finding.                                                                                                                         |
| A parent-only v3 chain takes no physical-table props.                                                                                                                                                  | A `DataSet` whose chain has only parent DataSet sources. | `DataSetPropsError`. The same class refuses `dataPrep` with no `table` where the chain has a physical source.                                                                                                                                                                                                                                                                          |

## Data sources and the CDK adapter

| Limitation                                                                                                                           | Where it bites                                                                                                                                                                        | How you see it                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The checks that compare CloudFormation and CLI shapes for a `DataSource` run only in `cfq synth`.                                    | A `DataSource` deployed through `QuickSightDataSource` or `QuickSightStack`.                                                                                                          | `CFQ-DATASOURCE-001` to `-004` appear in `cfq synth` and never in the CDK adapter, so a data source that `cfq synth` refuses can still deploy through CDK. Run `cfq synth` on the core app first when you want those checks. See [the CDK README](../packages/cdk/README.md). |
| Every rule finding of [Rules](./rules.md) is reported by `cfq synth` and `cfq validate`, never by an adapter.                        | A resource that `cfq synth` refuses, deployed through CDK.                                                                                                                            | The adapters never call `validate()`, so a resource that `cfq synth` refuses (a `Dashboard` with 21 sheets, by `CFQ-SCHEMA-001`, say) is adapted anyway. Run `cfq synth` on the core app first. See [the CDK README](../packages/cdk/README.md).                              |
| A hand-written arn or id that names a data set of the app is refused only by `cfq synth`, as `InAppDataSetArnError`.                 | A `Topic` or `TopicV2` `dataSetArn`, a `RefreshSchedule` `dataSetId`, a parent arn in a data set chain, or a `Dashboard` or `Analysis` `dataSetArn` naming a data set built after it. | The adapters add no dependency for such an arn, so CloudFormation may create the resource before its data set. Bind the data set with `dataSet:`, or run `cfq synth` first. See [the CDK README](../packages/cdk/README.md).                                                  |
| `QuickSightStack` refuses two resources that would write one AWS resource, and only the stack does.                                  | A Topic and a TopicV2, or two of one type, with one `resourceId`.                                                                                                                     | An error at construction, in the wording of `cfq synth`; two refresh schedules of different data sets are two resources and pass. `QuickSight*` constructs used one at a time are not checked, so their `resourceId`s are the caller's concern.                               |
| The CDK adapter refuses a core resource that lacks a member its CloudFormation type requires.                                        | A `DataSource` without `Name` or `Type`.                                                                                                                                              | An error at construction that names the member.                                                                                                                                                                                                                               |
| Every adapter copies what core's `toCloudFormation()` renders, and every resource it depends on must be adapted in the same CDK app. | A dashboard whose data set is not adapted.                                                                                                                                            | Synth fails.                                                                                                                                                                                                                                                                  |
| `tags` and `folderArns` on a `TopicV2` are create-only, and the CloudFormation page lists both as "Update requires: Replacement".    | Editing either on a topic already deployed through the CDK adapter.                                                                                                                   | The stack update cannot deploy the edit: CloudFormation documents that it does not perform an update that replaces a custom-named resource, and the TopicId stays as it was. Give the topic a new `resourceId` to change either one.                                          |
| aws-cdk-lib's resolver leaves a `__proto__` key out of a `Flow` document, and reads token-shaped text in it as a token.              | A `Flow` deployed through `QuickSightFlow` or `QuickSightStack`.                                                                                                                      | The template has no `__proto__` member, though `cfq synth` writes it, and nothing says so. Token-shaped text (`${Token[...]}`) fails the synth when no such token exists, else becomes its value. Keep both out of the document, or deploy the template `cfq synth` writes.   |

## Plan and apply

| Limitation                                                                                                                | Where it bites                                                           | How you see it                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cfq plan` decides create or update from a describe call at plan time.                                                    | A resource created between `plan` and `apply`.                           | The apply step fails on a conflict instead of overwriting the resource. `cfq apply` exits 2. Run `cfq plan` again.                                                                                                                                                                                                                                                           |
| A plan for a new `Topic` stops where `DescribeTopicV2` is not offered, and 1.0.0 planned it.                              | Planning a new `Topic` where `DescribeTopicV2` is not offered.           | `cfq plan` asks `DescribeTopicV2` whether a TopicV2 holds the TopicId, because a Topic and a TopicV2 write one arn and a create would fail at apply. Only a not-found answer means none does: any other error of that call stops the plan with `checking that no TopicV2 holds TopicId "<id>" failed at describe-topic-v2`, and what such a region answers is not measured.  |
| `cfq plan` assumes that a TopicId names one topic of either kind, and that each describe call finds only its own kind.    | Planning a `Topic` or a `TopicV2`.                                       | Neither is measured. The Service Authorization Reference lists one topic arn, `topic/<TopicId>`, for the operations of both kinds, and when the construct's own describe call finds no topic, `cfq plan` asks the other kind's. If the kinds keep separate ids, a valid plan is refused; if one call finds both kinds, a topic of the other kind is planned as an update.    |
| `cfq` cannot plan or apply a `Flow`: the service assigns its `FlowId`, so no request `cfq` writes carries one.            | An app that holds a `Flow`, and a plan file that holds a flow step.      | `cfq plan` refuses the flow's entry before the first QuickSight call, as `<construct path>: Flow is not planned or applied by cfq: ...`, whatever its request body holds. `cfq apply` refuses a plan file with a flow step when it reads the file, before the first step. Keep the flow in an app of its own, and create it with CreateFlow or deploy its template.          |
| A plan is bound to the account and region it was built for.                                                               | `cfq apply` with other credentials, or an explicit different `--region`. | `cfq plan` refuses an assembly whose recorded identity names another account. `cfq apply` always reads the caller's account with STS `GetCallerIdentity` and exits 2 before the first step with `cfq apply: the resolved credentials are account <a> in <r>; the plan was made for <account> in <region>`. An assembly with no recorded identity is bound only at plan time. |
| An edited plan is refused when the edit breaks the digest, and always when `--plan-sha256` is given.                      | `cfq apply` after any change to the plan file.                           | The digest is recomputable by whoever edits the file, so alone it catches accidents. `cfq plan` prints the file's sha256; `cfq apply --plan-sha256 <hex>` refuses any other bytes and exits 2.                                                                                                                                                                               |
| `cfq apply` never deletes a resource, revokes a permission, or re-decides create versus update.                           | Removing something from the app.                                         | The AWS resource stays, and a resource removed from a `Space` stays attached to it. Delete it, revoke permissions and detach space resources with the AWS CLI, for example `aws quicksight update-dashboard-permissions --revoke-permissions` or `aws quicksight update-space-resources --remove-resources`.                                                                 |
| The tags of a `Space` are written by the template and by no request `cfq plan` sends.                                     | A `Space` with `tags`, planned and applied with `cfq`.                   | CreateSpace and UpdateSpace take no tags and the TagResource page lists no space, so `cfq apply` creates the space, adds its resources and grants its permissions, and leaves it with no tags. `cfq plan` says so in a note on the space's first step. `cfq synth` writes the tags into the template, which CloudFormation and the CDK adapter deploy.                       |
| The plan compares nothing with the current definition.                                                                    | Re-planning an unchanged app.                                            | Every existing resource gets an update step on every plan, and each dashboard or theme update adds a version.                                                                                                                                                                                                                                                                |
| `cfq apply` sends `tags` and `folderArns` only when it creates a resource, whatever its type.                             | Editing either on a resource that already exists.                        | The update step that `cfq plan` writes carries neither member for any type (UpdateTopicV2, for one, takes only `Topic`, `CustomInstructions` and `PublishOption`), so the edit is not applied and nothing reports it: the resource keeps the tags and folders it was created with.                                                                                           |
| `cfq` does not send `PublishOption` on the update of a `TopicV2`.                                                         | Updating a `TopicV2` that already exists.                                | The UpdateTopicV2 page lists `PublishOption` (`DRAFT` or `PUBLISH`, not required) and states no default, so whether an update without it publishes the topic or leaves a draft is not measured. `cfq plan` prints a note beside the step and `cfq apply` prints it after the step's `ok` and records it as the step's `note` in the result file and the MCP `apply` row.     |
| `cfq apply` never sends an empty `customInstructions` of a `Topic` or a `TopicV2`.                                        | Clearing a deployed prompt by setting it to an empty string.             | The create request leaves an empty prompt out, and the update step is projected from the create request, so no request `cfq apply` sends carries it. Of the files `cfq synth` writes, only the template keeps it, so a stack update is the route that can clear a deployed prompt; for a `TopicV2` the UpdateTopicV2 page states no meaning for an empty prompt.             |
| Two `cfq` runs on one assembly directory at the same time are not supported.                                              | CI jobs or shells that share a directory.                                | One run may fail, the last run's plan is the one left on disk, and an `--emit-inputs` directory may hold files from both runs. Run `cfq plan` again, alone.                                                                                                                                                                                                                  |
| On Windows, `cfq` cannot refuse to follow a link planted at a temporary file's name, and the 0600 file mode does nothing. | Windows hosts.                                                           | No error. The guard is the exclusive create of a random name, and files take the directory's access list, so keep the assembly directory private.                                                                                                                                                                                                                            |
| A plan file inlines `DataSource` credentials, and the result file sits beside it.                                         | Version control.                                                         | Nothing stops you from committing them. Add `cfq.out/`, `*.plan.json`, `*.apply.json` and `.cfq-*.tmp` to `.gitignore`. See [the CLI README](../packages/cli/README.md).                                                                                                                                                                                                     |
| `.ts` entries need `ts-node` and `typescript`, and `.py` entries need `cfq_core` installed for the `python3` that runs.   | `cfq synth`.                                                             | The entry fails to start. Other file extensions are refused.                                                                                                                                                                                                                                                                                                                 |

## The MCP server

| Limitation                                                                                         | Where it bites                                                                                             | How you see it                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The `apply` tool acts on an AWS account and cannot be made safer than the credentials it is given. | An assistant with the tool enabled.                                                                        | The tool exists only when you start the server with `--allow-apply`. It writes one audit line per step to standard error.                                                            |
| The result file is the only record of what ran.                                                    | A full disk or a removed directory.                                                                        | The runner throws with every step's summary in the error instead of returning a path that does not exist. The tool returns `ApplyResultWriteError` and writes the audit lines first. |
| Inputs over the size cap are refused.                                                              | Large arguments of any kind sent to a tool (definitions, chains, calculated-field maps, expression lists). | `InputTooLargeError`.                                                                                                                                                                |

[The MCP README](../packages/mcp/README.md) has the tool table and the region rules.

## ORM adapters

All adapters follow the rules in [the adapters README](../adapters/README.md), so a dashboard sees the same
columns whichever language described the table.

| Limitation                                                                                                                                                           | Where it bites                                                                                                   | How you see it                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A column whose type is custom, opaque or not in the adapter's type table is refused. No adapter guesses `STRING`. The one exception is UUID, which maps to `STRING`. | Binary and other storage types.                                                                                  | `unmapped column type: table "<t>", column "<c>", source type "<s>"`. The first column in canonical order that fails is named. Supply the QuickSight type for that column with an override.                                                |
| Unsigned 64-bit storage types are refused because they overflow QuickSight's signed 64-bit `INTEGER`.                                                                | `ulong`, a Go `uint64`, MySQL `BIGINT UNSIGNED`, the DDL text `bigint unsigned`, and the same in the other ORMs. | The same refusal text. Override the column to `DECIMAL` if its values fit.                                                                                                                                                                 |
| Time-of-day storage types are refused. QuickSight has no time-only type, and no measurement shows how a time-only column declared `DATETIME` is ingested.            | `LocalTime`, `TimeOnly`, `time` columns.                                                                         | The same refusal text. Choose a type with an override.                                                                                                                                                                                     |
| `serial` in DDL text means two different types, so it depends on the database dialect, and no adapter reads the dialect from its ORM.                                | JPA `columnDefinition`, EF Core `HasColumnType`, GORM `type:` tags.                                              | Under MySQL or MariaDB, `serial` is refused as unsigned. Under another known dialect the language type decides. With no dialect, or an unknown one, it is refused. Pass the dialect hint your ORM adapter accepts, or override the column. |
| Associations are refused. No adapter follows a join column.                                                                                                          | Relations between tables.                                                                                        | The relation does not appear in the table schema. Build a join in DataPrep instead.                                                                                                                                                        |
| An override key that names no column of the table is refused.                                                                                                        | A misspelled column name in an override.                                                                         | An error that names the key.                                                                                                                                                                                                               |

[The adapter fixtures README](../adapters/testdata/README.md) lists the fixture tables and the exact
refusals each language must produce.

## Widgets

| Limitation                                                                              | Where it bites                          | How you see it                                                                                      |
| --------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------- |
| The widgets depend on pinned third-party libraries (KaTeX, pako and d3).                | Upgrading any of them.                  | The vendor step refuses a version outside the measured one. A major upgrade is a deliberate change. |
| The KaTeX widget labels the source lane "Redshift" and the DataPrep lane "DataPrep V3". | A graph whose sources are not Redshift. | The labels still show. They are the page's own strings.                                             |

[The widgets README](../packages/widgets/README.md) has the full list of limits.

## Design choices that cause limits

| Choice                                                                           | Consequence                                                                                                                                                             |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The core is TypeScript compiled by jsii.                                         | Python, Java, .NET and Go call the same code through the jsii runtime. There is no native Python, Java, .NET or Go implementation of the core.                          |
| Error classes extend `Error`, and jsii refuses a public class that does.         | `@cfq/core/errors` exists for TypeScript only, except that `DataPrepStepError` declares no base class and is exported from the package root in every binding.           |
| The generated model comes from the public registry schemas.                      | It covers every visual and property in the snapshot, not only the subset one application used.                                                                          |
| `@cfq/core` depends on `constructs` only.                                        | The core does not use `aws-cdk-lib` types. Only `@cfq/cdk` does.                                                                                                        |
| The ORM adapters are separate packages per language, over one JSON table schema. | jsii cannot express native ORM types. An adapter exists for each of the ORMs listed in [the adapters README](../adapters/README.md), and other ORMs need a new adapter. |
