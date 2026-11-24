// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Stack, Stage } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { Construct } from 'constructs';
import { FormulaPayloadBody, QuickSightApp, QuickSightResource, ResourceType } from '@cfq/core';
import { StubResource } from './helpers/stub-resource';
import { QuickSightStack } from '../src/quicksight-stack';
import { QuickSightDashboard } from '../src/dashboard';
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
