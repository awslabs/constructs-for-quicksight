// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Stack, Stage } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { Construct } from 'constructs';
import {
  Dashboard,
  DataSet,
  FormulaPayloadBody,
  QuickSightApp,
  QuickSightResource,
  RefreshSchedule,
  ResourceType,
  Space,
  Topic,
  TopicV2,
  generated,
} from '@cfq/core';
import { StubResource } from './helpers/stub-resource';
import { QuickSightStack } from '../src/quicksight-stack';
import { QuickSightDashboard } from '../src/dashboard';
import { QuickSightSpace } from '../src/space';
import { StaticAssets } from '../src/static-assets';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a CloudFormation Sheets array as a test states it
function chainApp(sheets: any[] = []) {
  const app = new QuickSightApp({
    awsAccountId: '123456789012',
    region: 'us-east-1',
    outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
  });
  const rs = new StubResource(app, 'Rs', {
    resourceType: ResourceType.DATA_SOURCE,
    resourceId: 'rs',
    cfnType: 'AWS::QuickSight::DataSource',
    properties: { AwsAccountId: '123456789012', DataSourceId: 'rs', Name: 'Rs', Type: 'REDSHIFT' },
  });
  const sales = new StubResource(app, 'Sales', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    dependencies: [rs],
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'sales',
      ImportMode: 'SPICE',
      PhysicalTableMap: {
        main: {
          CustomSql: {
            DataSourceArn: rs.arn,
            Name: 'm',
            SqlQuery: 'select 1',
            Columns: [],
          },
        },
      },
    },
  });
  const dash = new StubResource(app, 'Dash', {
    resourceType: ResourceType.DASHBOARD,
    resourceId: 'dash',
    cfnType: 'AWS::QuickSight::Dashboard',
    dependencies: [sales],
    properties: {
      AwsAccountId: '123456789012',
      DashboardId: 'dash',
      Name: 'Dash',
      Definition: {
        DataSetIdentifierDeclarations: [{ Identifier: 'Sales', DataSetArn: sales.arn }],
        Sheets: sheets,
      },
    },
  });
  return { app, rs, sales, dash };
}
const env = { account: '123456789012', region: 'us-east-1' };

describe('QuickSightStack', () => {
  test('adapts every core resource, one Cfn each, in dependency order', () => {
    const { app, rs, sales, dash } = chainApp();
    const stack = new QuickSightStack(new App(), 'QS', { app, env });
    expect(stack.adapters.map((a) => a.source)).toEqual([rs, sales, dash]);
    const t = Template.fromStack(stack);
    t.resourceCountIs('AWS::QuickSight::DataSource', 1);
    t.resourceCountIs('AWS::QuickSight::DataSet', 1);
    t.resourceCountIs('AWS::QuickSight::Dashboard', 1);
    const dsId = Object.keys(t.findResources('AWS::QuickSight::DataSet'))[0];
    const rsId = Object.keys(t.findResources('AWS::QuickSight::DataSource'))[0];
    t.hasResource('AWS::QuickSight::Dashboard', { DependsOn: [dsId] });
    t.hasResource('AWS::QuickSight::DataSet', { DependsOn: [rsId] });
    expect(stack.adapterFor(dash)).toBeInstanceOf(QuickSightDashboard);
  });

  test('its order equals the core manifest order for a chain', () => {
    const { app } = chainApp();
    const stack = new QuickSightStack(new App(), 'QS', { app, env });
    const manifest = app.synth().manifest;
    expect(manifest.version).toBe(1);
    expect(stack.adapters.map((a) => a.source.node.path)).toEqual(
      manifest.resources.map((r) => r.constructPath),
    );
  });

  test("resolves ${cfq:dataset:<identifier>} through the dashboard's declarations to the DataSet adapter it created, with no account or region on the core app", () => {
    // identity.awsAccountId and region are unset on the core app
    const app = new QuickSightApp({
      outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
    });
    const sales = new StubResource(app, 'Sales', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'dev-sales',
      cfnType: 'AWS::QuickSight::DataSet',
      properties: { DataSetId: 'dev-sales', ImportMode: 'SPICE', PhysicalTableMap: {} },
    });
    // identifier 'Sales' (the construct id, the declaration's default) binds to the stage-prefixed resourceId 'dev-sales'
    new StubResource(app, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      dependencies: [sales],
      declarations: [{ identifier: 'Sales', dataSet: sales }],
      properties: {
        DashboardId: 'dash',
        Name: 'Dash',
        Definition: {
          DataSetIdentifierDeclarations: [
            { Identifier: 'Sales', DataSetArn: '${cfq:dataset:Sales}' },
          ],
          Sheets: [],
        },
      },
    });
    const stack = new QuickSightStack(new App(), 'QS', { app, env });
    const t = Template.fromStack(stack);
    const dsId = Object.keys(t.findResources('AWS::QuickSight::DataSet'))[0];
    t.hasResourceProperties('AWS::QuickSight::Dashboard', {
      AwsAccountId: '123456789012', // the stack's env, the only account there is
      Definition: {
        DataSetIdentifierDeclarations: [
          { Identifier: 'Sales', DataSetArn: { 'Fn::GetAtt': [dsId, 'Arn'] } },
        ],
        Sheets: [],
      },
    });
    expect(JSON.stringify(t.toJSON())).not.toContain('${cfq:dataset:');
  });

  // A real TopicV2 through the stack: the arn its dataSet: entry renders, written again as a relation endpoint, is the arn the
  // adapter rewrites, so both become the data set's Fn::GetAtt and the topic depends on it. The second row has no account or
  // region on the core app, as the dashboard placeholder test has, so that arn holds {{account}} and {{region}} until it is rewritten.
  const identities: [string, { awsAccountId?: string; region?: string }][] = [
    [
      'an account and region on the core app',
      { awsAccountId: '123456789012', region: 'us-east-1' },
    ],
    ['no account or region on the core app', {}],
  ];
  test.each(identities)(
    'adapts a real TopicV2 with %s: a dataSet: entry and a relation endpoint equal to its arn become Fn::GetAtt, with a DependsOn',
    (_name, identity) => {
      const app = new QuickSightApp({
        ...identity,
        outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
      });
      const orders = new StubResource(app, 'Orders', {
        resourceType: ResourceType.DATA_SET,
        resourceId: 'orders',
        cfnType: 'AWS::QuickSight::DataSet',
        properties: { DataSetId: 'orders', ImportMode: 'SPICE', PhysicalTableMap: {} },
      });
      // The stub stands for a DataSet, as it does in the tests above; a TopicV2 takes any data set resource of its app.
      const ordersRef = orders as unknown as DataSet;
      const customers = 'arn:aws:quicksight:us-east-1:123456789012:dataset/customers';
      new TopicV2(app, 'Ask', {
        resourceId: 'ask',
        name: 'Ask',
        dataSets: [{ dataSet: ordersRef, dataSetName: 'Orders' }, { dataSetArn: customers }],
        dataSetRelations: [
          {
            left: { dataSetArn: orders.arn, columnNames: ['customer_id'] },
            right: { dataSetArn: customers, columnNames: ['customer_id'] },
          },
        ],
      });
      const t = Template.fromStack(new QuickSightStack(new App(), 'QS', { app, env }));
      const ordersId = Object.keys(t.findResources('AWS::QuickSight::DataSet'))[0];
      const ordersArn = { 'Fn::GetAtt': [ordersId, 'Arn'] };
      t.hasResourceProperties('AWS::QuickSight::TopicV2', {
        AwsAccountId: '123456789012', // the stack's env, the only account there is
        TopicId: 'ask',
        Name: 'Ask',
        DataSets: [{ DataSetArn: ordersArn, DataSetName: 'Orders' }, { DataSetArn: customers }],
        DataSetRelations: [
          {
            Left: { ColumnNames: ['customer_id'], DataSetArn: ordersArn },
            Right: { ColumnNames: ['customer_id'], DataSetArn: customers },
          },
        ],
      });
      t.hasResource('AWS::QuickSight::TopicV2', { DependsOn: [ordersId] });
      // The core arn of the data set is written nowhere: neither the literal one nor the one with {{account}} and {{region}}.
      const text = JSON.stringify(t.toJSON());
      expect(text).not.toContain(orders.arn);
      expect(text).not.toContain('{{account}}');
      expect(text).not.toContain('{{region}}');
    },
  );

  test("passes staticAssets, consoleUrlPattern, placeholders and the dashboard's lineage entry to every dashboard", () => {
    // The fixture freezes its CloudFormation output at construction, so the sheets are stated up front.
    const { app, dash } = chainApp([
      {
        SheetId: 's',
        Visuals: [
          {
            CustomContentVisual: {
              VisualId: 'v',
              ChartConfiguration: {
                ContentUrl: '${katex_widget_url}?table=../formulas/a-0123456789ab.json',
              },
            },
          },
          {
            // bare: core writes no fragment
            CustomContentVisual: {
              VisualId: 'w',
              ChartConfiguration: { ContentUrl: '${lineage_viewer_url}' },
            },
          },
        ],
        TextBoxes: [{ SheetTextBoxId: 't', Content: '${dashboard_self_url} ${logo_html_url}' }],
      },
    ]);
    const payload: FormulaPayloadBody = {
      d: [],
      dashboards: [{ name: 'Dash', id: 'dash', sheets: [], formulas: [] }],
      topics: [],
      cadences: [],
    };
    const cdkApp = new App();
    const stack = new QuickSightStack(cdkApp, 'QS', {
      app,
      env,
      staticAssets: new StaticAssets(new Stack(cdkApp, 'Shared', { env }), 'Assets'),
      consoleUrlPattern: 'https://bi.example.com/d/${id}',
      placeholders: { '${logo_html_url}': 'https://example.com/logo.html' },
      lineage: { dash: { payload } }, // keyed by the dashboard's resourceId
    });
    const dashboard = stack.adapterFor(dash) as QuickSightDashboard;
    expect(dashboard.consoleUrl).toBe('https://bi.example.com/d/dash');
    const [resource] = Object.values(
      Template.fromStack(stack).findResources('AWS::QuickSight::Dashboard'),
    );
    expect(resource.Properties.Definition.Sheets[0].TextBoxes[0].Content).toBe(
      'https://bi.example.com/d/dash https://example.com/logo.html',
    );
    expect(JSON.stringify(resource.Properties.Definition.Sheets[0].Visuals[0])).toMatch(
      /\/static\/katex-[0-9a-f]{12}\.html\?table=\.\.\/formulas\/a-0123456789ab\.json/,
    );
    // the swimlane URL the adapter built from the lineage entry
    expect(JSON.stringify(resource.Properties.Definition.Sheets[0].Visuals[1])).toMatch(
      /\/static\/lineage-[0-9a-f]{12}\.html#v=1&l=/,
    );
    // the assets live in the Shared stack, so the dashboard reaches the distribution domain through an export
    expect(JSON.stringify(resource.Properties.Definition.Sheets[0].Visuals[0])).toContain(
      'Fn::ImportValue',
    );
    expect(stack.dependencies.map((s) => s.node.id)).toEqual(['Shared']);
  });

  test('uses the core path as the adapter id for nested scopes', () => {
    const app = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
    });
    const a = new Construct(app, 'A');
    const b = new Construct(app, 'B');
    new StubResource(a, 'Sales', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'a-sales',
      cfnType: 'AWS::QuickSight::DataSet',
      properties: { AwsAccountId: '123456789012', DataSetId: 'a-sales' },
    });
    new StubResource(b, 'Sales', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'b-sales',
      cfnType: 'AWS::QuickSight::DataSet',
      properties: { AwsAccountId: '123456789012', DataSetId: 'b-sales' },
    });
    const stack = new QuickSightStack(new App(), 'QS', { app, env });
    expect(stack.adapters.map((x) => x.node.id).sort()).toEqual(['A-Sales', 'B-Sales']);
    Template.fromStack(stack).resourceCountIs('AWS::QuickSight::DataSet', 2);
  });

  test('adapts a Space after the resources it binds, writes each arn it binds as the Arn of that resource, leaves an arn written for a resource with no construct, and depends on the bound ones only', () => {
    const { app, rs, sales, dash } = chainApp();
    const knowledgeBase = 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/docs';
    const hub = new Space(app, 'Hub', {
      resourceId: 'hub',
      name: 'Hub',
      description: 'Ask about sales',
      resources: [
        { resourceType: 'DATA_SET', resource: sales as unknown as DataSet },
        { resourceType: 'DASHBOARD', resource: dash as unknown as Dashboard },
        { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
      ],
    });
    const stack = new QuickSightStack(new App(), 'QS', { app, env });
    // The space is last: it depends on the data set and the dashboard, which depend on the data source.
    expect(stack.adapters.map((a) => a.source)).toEqual([rs, sales, dash, hub]);
    expect(stack.adapterFor(hub)).toBeInstanceOf(QuickSightSpace);
    const t = Template.fromStack(stack);
    t.resourceCountIs('AWS::QuickSight::Space', 1);
    const dsId = Object.keys(t.findResources('AWS::QuickSight::DataSet'))[0];
    const dashId = Object.keys(t.findResources('AWS::QuickSight::Dashboard'))[0];
    t.hasResourceProperties('AWS::QuickSight::Space', {
      SpaceId: 'hub',
      Name: 'Hub',
      Description: 'Ask about sales',
      Resources: [
        { ResourceArn: { 'Fn::GetAtt': [dsId, 'Arn'] }, ResourceType: 'DATA_SET' },
        { ResourceArn: { 'Fn::GetAtt': [dashId, 'Arn'] }, ResourceType: 'DASHBOARD' },
        { ResourceArn: knowledgeBase, ResourceType: 'KNOWLEDGE_BASE' },
      ],
    });
    const [rendered] = Object.values(t.findResources('AWS::QuickSight::Space'));
    expect([...rendered.DependsOn].sort()).toEqual([dashId, dsId].sort());
  });

  test('refuses a Space whose hand-written ARN names a resource built after it: the Space constructor could not see it and the stack never calls synth()', () => {
    const app = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
    });
    new Space(app, 'Hub', {
      resourceId: 'hub',
      name: 'Hub',
      resources: [
        {
          resourceType: 'TOPIC',
          resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:topic/late',
        },
      ],
    });
    new TopicV2(app, 'Late', { resourceId: 'late', name: 'Late' });
    // Without the check the stack would render both, with no `DependsOn` between them. The text is core's, which calls a TopicV2
    // a Topic (the one `resource:` takes it as), and the error is core's class.
    let caught: unknown;
    try {
      new QuickSightStack(new App(), 'QS', { app, env });
    } catch (e) {
      caught = e;
    }
    expect(caught).toMatchObject({
      name: 'InAppDataSetArnError',
      message: 'Hub resources[0].resourceArn: use `resource:` for an in-app Topic',
      identifier: 'resources[0].resourceArn',
      resourceId: 'late',
      constructPath: 'Hub',
    });
  });

  test('refuses at the CDK synth a Space whose hand-written ARN names a resource built after the stack, with the construct path: the check at construction could not see it', () => {
    const newApp = (): QuickSightApp =>
      new QuickSightApp({
        awsAccountId: '123456789012',
        region: 'us-east-1',
        outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
      });
    const newSpace = (app: QuickSightApp): Space =>
      new Space(app, 'Hub', {
        resourceId: 'hub',
        name: 'Hub',
        resources: [
          {
            resourceType: 'TOPIC',
            resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:topic/late',
          },
        ],
      });
    const app = newApp();
    newSpace(app);
    const cdkApp = new App();
    // Nothing the arn names exists yet, so the stack adapts the space. The TopicV2 below is built after the stack: the stack never
    // adapts it, and the check made when the adapter was built never saw it. The validation the adapter registered reads the core
    // app again when the CDK app synthesizes, and CDK reports it under the path of the adapter.
    new QuickSightStack(cdkApp, 'QS', { app, env });
    new TopicV2(app, 'Late', { resourceId: 'late', name: 'Late' });
    expect(() => cdkApp.synth()).toThrow(
      /Validation failed with the following errors:[\s\S]*\[QS\/Hub\] Hub resources\[0\]\.resourceArn: use `resource:` for an in-app Topic/,
    );
    // Control, same shape with no resource built after the stack: it synthesizes.
    const quietApp = newApp();
    newSpace(quietApp);
    const quietCdk = new App();
    new QuickSightStack(quietCdk, 'QS', { app: quietApp, env });
    expect(() => quietCdk.synth()).not.toThrow();
  });

  test('refuses a hand-written ARN of a dashboard built after the Space in an app with no account and no region, where the dashboard arn holds placeholders', () => {
    // The order that matters: no identity, a Space with the arn written out, then the dashboard it names, then the stack. The
    // dashboard's own arn is `arn:aws:quicksight:{{region}}:{{account}}:dashboard/sales`, so comparing arn strings never matched
    // it and the stack rendered both with no `DependsOn`; core decides such an app by the trailing id, and so does the adapter.
    const app = new QuickSightApp({ outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')) });
    new Space(app, 'Hub', {
      resourceId: 'hub',
      name: 'Hub',
      resources: [
        {
          resourceType: 'DASHBOARD',
          resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:dashboard/sales',
        },
      ],
    });
    new StubResource(app, 'Sales', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'sales',
      cfnType: 'AWS::QuickSight::Dashboard',
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'sales',
        Name: 'Sales',
        Definition: { DataSetIdentifierDeclarations: [], Sheets: [] },
      },
    });
    expect(() => new QuickSightStack(new App(), 'QS', { app, env })).toThrow(
      'Hub resources[0].resourceArn: use `resource:` for an in-app Dashboard',
    );
  });

  test('refuses a dependency cycle', () => {
    const app = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
    });
    const deps: QuickSightResource[] = [];
    const x = new StubResource(app, 'X', {
      resourceType: ResourceType.FOLDER,
      resourceId: 'x',
      cfnType: 'AWS::QuickSight::Folder',
      dependencies: deps,
      properties: { AwsAccountId: '123456789012', FolderId: 'x' },
    });
    const y = new StubResource(app, 'Y', {
      resourceType: ResourceType.FOLDER,
      resourceId: 'y',
      cfnType: 'AWS::QuickSight::Folder',
      dependencies: [x],
      properties: { AwsAccountId: '123456789012', FolderId: 'y' },
    });
    deps.push(y);
    expect(() => new QuickSightStack(new App(), 'QS', { app, env })).toThrow(
      /QS: dependency cycle among QuickSight resources: X -> Y -> X$/,
    );
  });

  test('the cycle error names one actual cycle by construct path, not what depends on it', () => {
    const app = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
    });
    const scopeA = new Construct(app, 'A');
    const scopeB = new Construct(app, 'B');
    const deps: QuickSightResource[] = [];
    const folder = (scope: Construct, id: string, dependencies: QuickSightResource[]) => {
      const resourceId = `${scope.node.id}-${id}`.toLowerCase();
      return new StubResource(scope, id, {
        resourceType: ResourceType.FOLDER,
        resourceId,
        cfnType: 'AWS::QuickSight::Folder',
        dependencies,
        properties: { AwsAccountId: '123456789012', FolderId: resourceId },
      });
    };
    // A/X and B/X share the id X; Z depends on A/X and is downstream of the cycle, not in it
    const ax = folder(scopeA, 'X', deps);
    const bx = folder(scopeB, 'X', [ax]);
    folder(scopeB, 'Z', [ax]);
    deps.push(bx);
    let message = '';
    try {
      new QuickSightStack(new App(), 'QS', { app, env });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe('QS: dependency cycle among QuickSight resources: A/X -> B/X -> A/X');
    expect(message).not.toContain('Z');
  });

  test('refuses two resources that write one arn before it adapts anything, with core texts: a Topic and a TopicV2 with one resourceId, whichever is first, and two of one type', () => {
    // A and B are stub resources of the given types; B takes `secondId`, A always 'sales'.
    const appOf = (first: ResourceType, second: ResourceType, secondId = 'sales') => {
      const app = new QuickSightApp({
        awsAccountId: '123456789012',
        region: 'us-east-1',
        outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
      });
      const stub = (id: string, resourceType: ResourceType, resourceId: string) =>
        new StubResource(app, id, {
          resourceType,
          resourceId,
          cfnType: `AWS::QuickSight::${resourceType}`,
          properties: {
            AwsAccountId: '123456789012',
            [resourceType === ResourceType.FOLDER ? 'FolderId' : 'TopicId']: resourceId,
            Name: resourceId,
          },
        });
      stub('A', first, 'sales');
      stub('B', second, secondId);
      return app;
    };
    // The refusal's message, or '' when the stack was built; a refused stack holds no adapter of either resource.
    const outcome = (app: QuickSightApp): string => {
      const cdkApp = new App();
      try {
        new QuickSightStack(cdkApp, 'QS', { app, env });
      } catch (e) {
        const created = (cdkApp.node.tryFindChild('QS')?.node.children ?? []).map((c) => c.node.id);
        expect(created.filter((id) => id === 'A' || id === 'B')).toEqual([]);
        return (e as Error).message;
      }
      return '';
    };
    // The texts of core's manifest.test.ts, under the stack's path: both types write the arn topic/<TopicId>.
    expect(outcome(appOf(ResourceType.TOPIC, ResourceType.TOPIC_V2))).toBe(
      'QS: resourceId "sales" is used by a Topic and a TopicV2, which write one arn: A, B',
    );
    expect(outcome(appOf(ResourceType.TOPIC_V2, ResourceType.TOPIC))).toBe(
      'QS: resourceId "sales" is used by a TopicV2 and a Topic, which write one arn: A, B',
    );
    expect(outcome(appOf(ResourceType.TOPIC_V2, ResourceType.TOPIC_V2))).toBe(
      'QS: resourceId "sales" is used by two TopicV2 resources: A, B',
    );
    expect(outcome(appOf(ResourceType.FOLDER, ResourceType.FOLDER))).toBe(
      'QS: resourceId "sales" is used by two Folder resources: A, B',
    );
    // The controls: a Topic and a TopicV2 with two ids are two topics, and a Folder is no topic, so neither app is refused.
    expect(outcome(appOf(ResourceType.TOPIC, ResourceType.TOPIC_V2, 'sales-v2'))).toBe('');
    expect(outcome(appOf(ResourceType.TOPIC, ResourceType.FOLDER))).toBe('');
  });

  describe("the rule for two resources that write one AWS resource is core's, and the stack words it in core's text", () => {
    const external = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    const metadata = {
      datasetName: 'Orders',
      columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
    } as generated.DatasetMetadata;
    // Each route gets an app of its own, so neither runs over an app the other has adapted or written.
    const newApp = () =>
      new QuickSightApp({
        awsAccountId: '123456789012',
        region: 'us-east-1',
        outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
      });
    const topic = (app: QuickSightApp, id: string, resourceId: string) =>
      new Topic(app, id, {
        resourceId,
        name: 'Sales',
        dataSets: [{ dataSetArn: external, metadata }],
      });
    const topicV2 = (app: QuickSightApp, id: string, resourceId: string) =>
      new TopicV2(app, id, { resourceId, name: 'Sales', dataSets: [{ dataSetArn: external }] });
    const daily = (app: QuickSightApp, id: string, dataSetId: string) =>
      new RefreshSchedule(app, id, {
        resourceId: 'daily',
        dataSetId,
        refreshType: 'FULL_REFRESH',
        interval: 'DAILY',
        timeOfTheDay: '14:00',
      });
    /** What a route threw, or '' when it threw nothing. */
    const messageOf = (run: () => unknown): string => {
      try {
        run();
      } catch (e) {
        return (e as Error).message;
      }
      return '';
    };
    const stackOf = (app: QuickSightApp) => new QuickSightStack(new App(), 'QS', { app, env });

    const refusals: [string, (app: QuickSightApp) => void, string][] = [
      [
        'a Topic then a TopicV2 with one id',
        (app) => {
          topic(app, 'A', 'sales');
          topicV2(app, 'B', 'sales');
        },
        'resourceId "sales" is used by a Topic and a TopicV2, which write one arn: A, B',
      ],
      [
        'a TopicV2 then a Topic with one id',
        (app) => {
          topicV2(app, 'A', 'sales');
          topic(app, 'B', 'sales');
        },
        'resourceId "sales" is used by a TopicV2 and a Topic, which write one arn: A, B',
      ],
      [
        'two TopicV2 with one id',
        (app) => {
          topicV2(app, 'A', 'sales');
          topicV2(app, 'B', 'sales');
        },
        'resourceId "sales" is used by two TopicV2 resources: A, B',
      ],
      [
        'two refresh schedules with one ScheduleId on one data set',
        (app) => {
          daily(app, 'A', 'sales');
          daily(app, 'B', 'sales');
        },
        'resourceId "daily" is used by two RefreshSchedule resources on data set "sales": A, B',
      ],
    ];
    test.each(refusals)(
      'refuses %s: the stack\'s message is "QS: " and the message app.synth() throws',
      (_name, build, expected) => {
        const forSynth = newApp();
        build(forSynth);
        const forStack = newApp();
        build(forStack);
        const synthMessage = messageOf(() => forSynth.synth());
        expect(synthMessage).toBe(expected);
        expect(messageOf(() => stackOf(forStack))).toBe(`QS: ${synthMessage}`);
      },
    );

    test('accepts one ScheduleId on two data sets on both routes, and emits both schedules (the control: two data sets, one ScheduleId)', () => {
      const build = (app: QuickSightApp) => {
        daily(app, 'A', 'sales');
        daily(app, 'B', 'orders');
      };
      const forSynth = newApp();
      build(forSynth);
      expect(() => forSynth.synth()).not.toThrow();
      const forStack = newApp();
      build(forStack);
      const template = Template.fromStack(stackOf(forStack));
      template.resourceCountIs('AWS::QuickSight::RefreshSchedule', 2);
      for (const dataSetId of ['sales', 'orders']) {
        template.hasResourceProperties('AWS::QuickSight::RefreshSchedule', {
          DataSetId: dataSetId,
          Schedule: { ScheduleId: 'daily' },
        });
      }
    });

    test('accepts a Topic and a TopicV2 with two ids on both routes (the control: two topics)', () => {
      const build = (app: QuickSightApp) => {
        topic(app, 'A', 'sales');
        topicV2(app, 'B', 'sales-v2');
      };
      const forSynth = newApp();
      build(forSynth);
      expect(messageOf(() => forSynth.synth())).toBe('');
      const forStack = newApp();
      build(forStack);
      expect(messageOf(() => stackOf(forStack))).toBe('');
    });
  });

  test('its order is code-unit order of the construct path, the order core writes to the manifest', () => {
    const app = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
    });
    // Independent siblings whose code-unit order differs from a locale order: 'B1' sorts before 'a2' by code unit
    // (0x42 < 0x61), after it by locale; 'A/x' is first either way.
    const folder = (scope: Construct, id: string) =>
      new StubResource(scope, id, {
        resourceType: ResourceType.FOLDER,
        resourceId: id.toLowerCase(),
        cfnType: 'AWS::QuickSight::Folder',
        properties: { AwsAccountId: '123456789012', FolderId: id.toLowerCase() },
      });
    folder(app, 'a2');
    folder(app, 'B1');
    folder(new Construct(app, 'A'), 'x');
    const stack = new QuickSightStack(new App(), 'QS', { app, env });
    const paths = stack.adapters.map((a) => a.source.node.path);
    expect(paths).toEqual(['A/x', 'B1', 'a2']);
    expect(paths).toEqual(app.synth().manifest.resources.map((r) => r.constructPath));
    // the control: a locale comparison would have ordered them differently
    expect([...paths].sort((l, r) => l.localeCompare(r))).not.toEqual(paths);
  });

  test('lineage is read by own key and every key must be a dashboard resourceId of the app', () => {
    const dashboardApp = () => {
      const app = new QuickSightApp({
        awsAccountId: '123456789012',
        region: 'us-east-1',
        outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
      });
      const dashboard = (id: string, resourceId: string, url?: string) =>
        new StubResource(app, id, {
          resourceType: ResourceType.DASHBOARD,
          resourceId,
          cfnType: 'AWS::QuickSight::Dashboard',
          properties: {
            AwsAccountId: '123456789012',
            DashboardId: resourceId,
            Name: resourceId,
            Definition: {
              DataSetIdentifierDeclarations: [],
              Sheets:
                url === undefined
                  ? []
                  : [
                      {
                        SheetId: 's',
                        Visuals: [
                          {
                            CustomContentVisual: {
                              VisualId: 'v',
                              ChartConfiguration: { ContentUrl: url },
                            },
                          },
                        ],
                      },
                    ],
            },
          },
        });
      // a valid DashboardId that is also a member of Object.prototype, with no lineage entry of its own
      dashboard('Plain', 'constructor');
      dashboard('Dash', 'dash', '${lineage_viewer_url}');
      return app;
    };
    const payload: FormulaPayloadBody = {
      d: [],
      dashboards: [{ name: 'Dash', id: 'dash', sheets: [], formulas: [] }],
      topics: [],
      cadences: [],
    };
    const cdkApp = new App();
    const assets = new StaticAssets(new Stack(cdkApp, 'Shared', { env }), 'Assets');
    const stack = new QuickSightStack(cdkApp, 'QS', {
      app: dashboardApp(),
      env,
      staticAssets: assets,
      lineage: { dash: { payload } },
    });
    expect(stack.adapters).toHaveLength(2);
    // a construct id is the named mistake: it is not a resourceId
    const wrongKey = () =>
      new QuickSightStack(new App(), 'QS2', {
        app: dashboardApp(),
        env,
        lineage: { Dash: { payload } },
      });
    expect(wrongKey).toThrow(
      /QS2: lineage names "Dash", which is not the resourceId of a dashboard of this app;/,
    );
    // the message lists the valid ids
    expect(wrongKey).toThrow(/"constructor"/);
    expect(wrongKey).toThrow(/"dash"/);
  });

  test('a second stack over the same core app is refused before it creates anything', () => {
    const { app } = chainApp();
    const cdkApp = new App();
    const first = new QuickSightStack(cdkApp, 'Dev', { app, env });
    let second: QuickSightStack | undefined;
    expect(() => {
      second = new QuickSightStack(cdkApp, 'Prod', { app, env });
    }).toThrow(
      /Prod: core app already adapted by Dev \(Rs\); one QuickSightStack per core App per CDK App/,
    );
    expect(second).toBeUndefined();
    const created = (cdkApp.node.tryFindChild('Prod')?.node.children ?? []).map((c) => c.node.id);
    expect(created.filter((id) => ['Rs', 'Sales', 'Dash'].includes(id))).toEqual([]);
    expect(first.adapters).toHaveLength(3);
  });

  test('two stacks over two core apps stay apart: no cross-stack reference between them', () => {
    const one = chainApp();
    const two = chainApp();
    const cdkApp = new App();
    const dev = new QuickSightStack(cdkApp, 'Dev', { app: one.app, env });
    const prod = new QuickSightStack(cdkApp, 'Prod', { app: two.app, env });
    const text = (s: Stack) => JSON.stringify(Template.fromStack(s).toJSON());
    expect(text(dev)).not.toContain('Fn::ImportValue');
    expect(text(prod)).not.toContain('Fn::ImportValue');
    expect(dev.dependencies).toEqual([]);
    expect(prod.dependencies).toEqual([]);
  });

  test('a stack outside any Stage synthesizes', () => {
    const { app } = chainApp();
    const cdkApp = new App();
    const stack = new QuickSightStack(cdkApp, 'NoStage', { app, env });
    expect(Stage.of(stack)).toBe(cdkApp);
    expect(() => Template.fromStack(stack)).not.toThrow();
    expect(stack.adapters).toHaveLength(3);
  });

  test('adapterFor refuses a resource not in the app', () => {
    const { app } = chainApp();
    const other = chainApp();
    const stack = new QuickSightStack(new App(), 'QS', { app, env });
    expect(() => stack.adapterFor(other.dash)).toThrow(
      /QS: Dash is not a resource of this stack's QuickSightApp/,
    );
  });
});
