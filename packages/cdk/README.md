# @cfq/cdk

CDK v2 adapter for `@cfq/core`. Each `QuickSight*` construct takes one core resource and emits the
matching `AWS::QuickSight::*` CloudFormation resource with `DependsOn` and ARN references derived from
the core dependency graph. `StaticAssets` publishes the KaTeX and lineage widgets and per-dashboard
formula JSON through S3 and CloudFront. `QuickSightStack` adapts a whole `QuickSightApp`.

Peer dependencies: `aws-cdk-lib ^2.278.0` (the range in `package.json`; `StaticAssets` calls
`S3BucketOrigin.withOriginAccessControl`), `constructs ^10.5.0` and `@cfq/core ^1.0.0`. Nothing in
`@cfq/core` imports `aws-cdk-lib`. `@cfq/widgets` is bundled into the package, so you do not install it.

## Example

`QuickSightStack` adapts a whole `QuickSightApp`. In this example `./app` exports the `QuickSightApp`
that the [quickstart](../../docs/quickstart.md) builds. The quickstart's CDK section says what to
change in that file:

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

The same lines are in `packages/cdk/test/fixtures/quickstart-stack/stack.ts`, which the package's
tests build.

## Static assets

`StaticAssets` creates (or takes) an S3 bucket, a log bucket, and a CloudFront distribution that reads
the bucket through origin access control, then deploys the tree `stage()` from `@cfq/widgets` lays out
under `static/`: the two pages under content-hashed names and their vendored libraries. `widgetUrl` is
`https://<distribution domain>/static/katex-<12hex>.html` and `lineageViewerUrl` its `lineage-<12hex>.html`
sibling; pass `certificate` and `domainNames` for your own domain (that also raises the viewer TLS floor
to 1.2, which CloudFront does not allow on its default certificate), `webAclId` to attach a WAF and
`geoRestriction` to limit the countries served.
Formula JSON goes under `formulas/` (`formulasBaseUrl`); the widget fetches only
`../formulas/<slug>-<12hex>.json` (core's `FormulaFile.PATTERN`). The prefixes and the placeholder
literals are statics of `CdkConstants`.

The buckets are never public: every request to them is signed by CloudFront, and the bucket policy
admits only this distribution. The distribution itself answers any browser, because QuickSight loads
the widget page in the viewer's browser; it serves widget code and formula files only. Two things a
caller-provided bucket changes: an imported `bucket` gets no bucket policy from this construct (grant the
distribution's origin access control read on it yourself), and a caller's `logBucket` needs
`objectOwnership: OBJECT_WRITER`, because CloudFront standard logging writes with ACLs. Pages under
`static/` are never pruned on a redeploy (their names are content hashes, and a deployed dashboard may
still point at an older one); a dashboard adapter depends on `assets.deployment` so the page it names
exists first.

## Formula files

For a dashboard built by `DashboardFamilyBuilder` (`@cfq/core`), pass the builder's output as it is:
`assets.addDashboardFormulas(output)`; for a whole family,
`for (const output of family.toDashboards()) assets.addDashboardFormulas(output)`, one call per element.
The method takes the typed `FamilyDashboardOutput`, so the same call compiles in TypeScript, Python, Java,
C# and Go. The key it deploys is `output.formulaFileName`, the file the definition the builder produced
already names in its widget `ContentUrl`, and the bytes are `FormulaPayload.compactJson(output.formulaPayload)`,
the bytes that name's hash was taken over. It refuses, naming the dashboard, an output whose payload no longer
serializes to `output.formulaFileName` (a payload edited after the builder named it, which would leave the
dashboard pointing at a file that is never uploaded). The file name does not depend on member order: the
serializer sorts object keys at every depth, so an output that went to Python, Java, C# or Go and came back
rebuilt in that language's member order names the same file.

`addFormulaJson(name, body)` takes a plain map for a body you produced yourself and returns the widget URL
for it. The body must hold resolved values; a CDK token anywhere in it (a string, list or number token, a
`Lazy` or any other `IResolvable`, or an object key) is refused, naming the member, because the file name
hashes the token's placeholder text while the upload carries the deploy-time value. `addDashboardFormulas`
refuses a token the same way.

No bucket is pruned, neither one you pass as `bucket` nor the one the construct creates, by the `formulas/`
deployment or the `static/` one. Content-hashed names make leftover files harmless, so two `StaticAssets` can
share a bucket, and they stay until you remove them. The dashboards that name the formula files are deployed
by a stack that runs after the one holding `StaticAssets`; a prune would delete the old file while the live
dashboard still points at it, giving 404s until the dashboard stack updates (and for good if that update
rolls back).

## Adapting a whole app

`new QuickSightStack(cdkApp, 'QS', { app: coreApp, staticAssets, env })` creates one CloudFormation
resource per core resource in dependency order (the same order `coreApp.synth()` writes to the manifest),
with `DependsOn` and `Fn::GetAtt` ARN references between them; a `${cfq:dataset:<identifier>}` placeholder
left in a definition resolves through that dashboard's own dataset declarations (the identifier to the
`DataSet`'s `resourceId`) to the `Fn::GetAtt ... Arn` of that data set's adapter; a `${cfq:dataset:<sourceTableId>}`
left in a data set's `SourceTableMap` by a bound v3 parent resolves the same way through that data set's own
bound parents (the source table id to the parent's `resourceId`); and the stack's account and
region stand in wherever the core app left its own unset. Pass `lineage: { [dashboardResourceId]: { payload } }`
for every dashboard whose definition carries `${lineage_viewer_url}`; the adapter builds the swimlane URL. For a
single resource use the matching `QuickSight*` construct; its dependencies must be adapted somewhere in
the same CDK app or synth fails.

The adapters copy what core's `toCloudFormation()` renders. Core's CloudFormation-versus-CLI DataSource
checks (`CFQ-DATASOURCE-001` to `-004`) run only in `cfq synth`, so a `DataSource` that `cfq synth` refuses
still deploys through `QuickSightDataSource` (and `QuickSightStack`); run `cfq synth` on the core app first
when you want those checks. An adapter does refuse, at construction and by name, a core resource missing a
member its CloudFormation type requires beyond the id (a `DataSource` without `Name` or `Type`). `QuickSightSpace`
also refuses a `Resources` arn written by hand that names a DataSet, a Dashboard, a Topic or a TopicV2 of the app, or a path
below one (`<arn>/version/2`), because an arn written out adds no `DependsOn` and the stack never calls `synth()`, where core
makes the same refusal; bind the resource with `resource:` on the core `Space`. The judgment is core's own, not a second one:
the declared `resourceType` decides what an arn can name, an app that lacks its account or its region is judged by the id
alone, and the text is core's. The adapter makes it when it is built, where it throws core's `InAppDataSetArnError`, and again
when the CDK app synthesizes, so a resource built after the adapter is caught too; there CDK reports the same text in its own
validation error (`Validation failed with the following errors`, then the construct path and the text), because a validation
returns messages and not errors.

Two more groups of checks are made by `coreApp.synth()` (`cfq synth`), which this route never calls. The first is
the findings that each resource's `validate()` reports, which `synth()` calls and the adapters do not (`cfq validate`
runs the same rules over an assembly): the rules of [the rules list](../../docs/rules.md). That includes
`CFQ-SCHEMA-001`, which holds each resource to the CloudFormation registry schema and its counts and lengths (a
`Dashboard` may hold at most 20 sheets, for one). The second, which only `synth()` makes, is the
check that a hand-written arn or id does not name a data set of the same app
(`InAppDataSetArnError`), for the members that have no check at construction: the `dataSetArn` of a `Topic` or a
`TopicV2`, the `dataSetId` of a `RefreshSchedule`, a parent arn in a data set chain, and a `dataSetArn` declaration of
a `Dashboard` or an `Analysis` that names a data set built after it. The adapters add no dependency for such an arn,
so CloudFormation may create the resource before its data set; bind the data set with `dataSet:`, or run `cfq synth`
first.

Two checks do run on this route. A `TopicV2` refuses, when it is constructed, a `dataSetRelations` endpoint that its
`dataSets` do not list and a list of more than 32 data sets or 32 relations. `QuickSightStack` refuses two resources that would write one AWS resource before it adapts anything,
in the wording `coreApp.synth()` uses, from the same rule: a `Topic` and a `TopicV2` with one `resourceId` (they write one
arn), and two resources of one type with one `resourceId`. A `RefreshSchedule`'s `resourceId` is its ScheduleId, which AWS
scopes to its data set, so two schedules clash only when they refresh the same data set; with different data sets they are two
resources, as they are in AWS, and neither route refuses them. `QuickSight*` constructs used one at a time, without the
stack, are not checked, and each stack compares only the resources of its own core app: two `QuickSightStack`s over two
core apps are not compared with each other, even when both deploy to one account and region.

An adapter's construct id is the core resource's full path joined by `-`, so two resources named `Sales`
under different core scopes stay apart; two paths that would share one id are refused by `constructs`.

## Placeholders

A dashboard definition may carry placeholders in `ContentUrl` and text-box `Content` values. Two are
filled from `staticAssets`: `${katex_widget_url}` (`widgetUrl`) and `${formulas_base_url}` (`formulasBaseUrl`).
`${lineage_viewer_url}` is filled with the whole swimlane URL, the viewer page (`lineageViewerUrl`) plus the
`#v=1&l=` fragment the adapter builds from `lineage.payload` (your `FamilyDashboardOutput.formulaPayload`,
which carries the one dashboard the swimlane is drawn for) through `@cfq/widgets`' `lineagePayload()` and
`url()`; pass `lineage.assumedViewerUrlLength` to size the budget when the distribution domain is a token
(the default assumes the `*.cloudfront.net` form), a tight budget (under 256 characters left of 2048) is a
synth warning, and a URL past 2048 fails synth. The literals are
`CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER` and its two siblings. `${dashboard_self_url}`
(`CdkConstants.DASHBOARD_SELF_URL_PLACEHOLDER`) is filled from the console URL pattern: the
`consoleUrlPattern` prop, else the core app's `consoleUrlPattern`, else
`CdkConstants.DEFAULT_CONSOLE_URL_PATTERN` (core's `https://${region}.quicksight.${partition}.amazon.com/sn/dashboards/${id}`),
with `${region}`, `${partition}` and `${account}` taken from the stack the dashboard deploys into. Any other
`${name}`, `${logo_html_url}` among them, is filled from `placeholders`; the four reserved names may not
appear as `placeholders` keys (the construct refuses them). A key is `${name}` or the bare `name`, and
`name` must match `^[a-z][a-z0-9_]*$`; any other key is refused by name. Substitution is one pass: a
value is never scanned again, so a value that spells another placeholder (`${other}`) is written out as that
text. A value may name the four reserved placeholders, which are expanded once inside it. A placeholder left in
either field after substitution fails synth with its JSON path and what to pass; only the placeholder shape
is reported, so CloudFormation's `${AWS::Region}` and a capitalized `${Param}` reference are not. QuickSight
parameter references in expressions are not placeholders and are never touched. A `${cfq:dataset:<identifier>}`
placeholder inside a longer string is emitted as a `Fn::Join` that keeps the data set's ARN a token.

## cdk-nag findings and suppressions

`AwsSolutionsChecks` passes over the fixture stacks; `docs/cdk-nag.md` lists the suppressions `StaticAssets` writes itself and the ones left to the consumer.

## Running cfn-lint

Run `yarn workspace @cfq/widgets vendor` first (the fixture stacks stage the vendored widget files), then
`yarn workspace @cfq/cdk synth-fixtures`, which writes the fixture stacks to `packages/cdk/cdk.out/`. CI runs
`cfn-lint --ignore-checks W3005 packages/cdk/cdk.out/*.template.json` over them with the cfn-lint version
and dependency hashes pinned in `tools/cfn-lint-requirements.txt` (install that file with
`uv pip install --require-hashes --no-deps -r tools/cfn-lint-requirements.txt` into a virtual environment).
`W3005` is ignored because the adapters add an explicit `DependsOn` for every core dependency
even where an `Fn::GetAtt` already orders the two resources.
