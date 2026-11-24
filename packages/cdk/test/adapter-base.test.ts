// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, CfnResource, Stack, Stage } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CfnDataSet, CfnTheme } from 'aws-cdk-lib/aws-quicksight';
import { QuickSightApp, ResourceType } from '@cfq/core';
import { StubResource } from './helpers/stub-resource';
import { TestAdapter, TypedDataSetAdapter, TypedThemeAdapter } from './helpers/test-adapter';

function coreApp(): QuickSightApp {
  return new QuickSightApp({
    awsAccountId: '123456789012',
    region: 'us-east-1',
    outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
  });
}

function cdkStack(app = new App()): Stack {
  return new Stack(app, 'TestStack', { env: { account: '111122223333', region: 'us-west-2' } });
}

const permissions = [
  {
    principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/readers',
    actions: ['quicksight:DescribeDataSet'],
  },
];

function dataSet(core: QuickSightApp, id = 'Sales') {
  return new StubResource(core, id, {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    permissions,
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'sales',
      Name: 'Sales',
      ImportMode: 'SPICE',
      PhysicalTableMap: {
        main: {
          CustomSql: {
            SqlQuery: 'select 1',
            Name: 'x',
            DataSourceArn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/rs',
            Columns: [],
          },
        },
      },
      Permissions: [{ Principal: permissions[0].principal, Actions: permissions[0].actions }],
      Tags: [{ Key: 'team', Value: 'bi' }],
    },
  });
}

describe('QuickSightResourceAdapter', () => {
  test('emits the core resource type with the stack account and the core id', () => {
    const core = coreApp();
    const stack = cdkStack();
    new TestAdapter(stack, 'Sales', dataSet(core), 'DataSetId');
    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::QuickSight::DataSet', 1);
    template.hasResourceProperties('AWS::QuickSight::DataSet', {
      AwsAccountId: '111122223333', // the stack's, not the core app's 123456789012
      DataSetId: 'sales',
      Name: 'Sales',
      ImportMode: 'SPICE',
    });
  });

  test('keeps permission principals and tags as the core wrote them', () => {
    const core = coreApp();
    const stack = cdkStack();
    new TestAdapter(stack, 'Sales', dataSet(core), 'DataSetId');
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::DataSet', {
      Permissions: [
        {
          Principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/readers',
          Actions: ['quicksight:DescribeDataSet'],
        },
      ],
      Tags: [{ Key: 'team', Value: 'bi' }],
    });
  });

  test('does not mutate the core object', () => {
    const core = coreApp();
    const stack = cdkStack();
    const ds = dataSet(core);
    const before = JSON.stringify(ds.toCloudFormation());
    new TestAdapter(stack, 'Sales', ds, 'DataSetId');
    Template.fromStack(stack);
    expect(JSON.stringify(ds.toCloudFormation())).toBe(before);
  });

  test('refuses a core id property that disagrees with resourceId', () => {
    const core = coreApp();
    const stack = cdkStack();
    const bad = new StubResource(core, 'Bad', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'sales',
      cfnType: 'AWS::QuickSight::DataSet',
      properties: { AwsAccountId: '123456789012', DataSetId: 'other' },
    });
    expect(() => new TestAdapter(stack, 'Bad', bad, 'DataSetId')).toThrow(
      /TestStack\/Bad: core DataSetId "other" does not equal resourceId "sales"/,
    );
  });

  test('adds DependsOn and rewrites the dependency ARN to Fn::GetAtt in the same stack', () => {
    const core = coreApp();
    const stack = cdkStack();
    const ds = dataSet(core);
    const dash = new StubResource(core, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      dependencies: [ds],
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Name: 'Dash',
        Definition: {
          DataSetIdentifierDeclarations: [{ Identifier: 'Sales', DataSetArn: ds.arn }],
          Sheets: [],
        },
      },
    });
    // dependent first, dependency second: the registry must cope with either order
    new TestAdapter(stack, 'Dash', dash, 'DashboardId');
    new TestAdapter(stack, 'Sales', ds, 'DataSetId');
    const template = Template.fromStack(stack);
    const dsLogicalId = Object.keys(template.findResources('AWS::QuickSight::DataSet'))[0];
    template.hasResource('AWS::QuickSight::Dashboard', { DependsOn: [dsLogicalId] });
    template.hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: {
        DataSetIdentifierDeclarations: [
          { Identifier: 'Sales', DataSetArn: { 'Fn::GetAtt': [dsLogicalId, 'Arn'] } },
        ],
        Sheets: [],
      },
    });
  });

  test('wires a dependency adapted in another stack as a stack dependency and an export', () => {
    const core = coreApp();
    const app = new App();
    const stackA = new Stack(app, 'A', { env: { account: '111122223333', region: 'us-west-2' } });
    const stackB = new Stack(app, 'B', { env: { account: '111122223333', region: 'us-west-2' } });
    const ds = dataSet(core);
    const dash = new StubResource(core, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      dependencies: [ds],
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Definition: {
          DataSetIdentifierDeclarations: [{ Identifier: 'Sales', DataSetArn: ds.arn }],
        },
      },
    });
    new TestAdapter(stackA, 'Sales', ds, 'DataSetId');
    new TestAdapter(stackB, 'Dash', dash, 'DashboardId');
    expect(stackB.dependencies).toContain(stackA);
    Template.fromStack(stackB).hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: {
        DataSetIdentifierDeclarations: [
          {
            Identifier: 'Sales',
            DataSetArn: { 'Fn::ImportValue': Match.stringLikeRegexp('^A:ExportsOutputFnGetAtt') },
          },
        ],
      },
    });
    Template.fromStack(stackB).hasResource('AWS::QuickSight::Dashboard', {
      DependsOn: Match.absent(),
    });
  });

  test('fails synth when a dependency has no adapter anywhere in the app', () => {
    const core = coreApp();
    const app = new App();
    const stack = cdkStack(app);
    const ds = dataSet(core);
    const dash = new StubResource(core, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      dependencies: [ds],
      properties: { AwsAccountId: '123456789012', DashboardId: 'dash', Definition: {} },
    });
    new TestAdapter(stack, 'Dash', dash, 'DashboardId');
    expect(() => app.synth()).toThrow(
      /TestStack\/Dash: dependency Sales \(DataSet sales\) has no adapter in this CDK app; adapt it with a QuickSight\* construct or QuickSightStack/,
    );
  });

  test("resolves a ${cfq:dataset:<identifier>} placeholder through the resource's declarations to the bound DataSet adapter", () => {
    const core = coreApp();
    const stack = cdkStack();
    const ds = dataSet(core); // construct id 'Sales', resourceId 'sales'
    const dash = new StubResource(core, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      // No dependencies entry: the placeholder alone names the data set, as a definition core did not resolve would.
      // The declaration binds the identifier 'Sales' (the construct id, the identifier's default) to resourceId
      // 'sales'; the two differ, which is allowed.
      declarations: [{ identifier: 'Sales', dataSet: ds }],
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Definition: {
          DataSetIdentifierDeclarations: [
            { Identifier: 'Sales', DataSetArn: '${cfq:dataset:Sales}' },
          ],
          Sheets: [],
        },
      },
    });
    new TestAdapter(stack, 'Dash', dash, 'DashboardId');
    new TestAdapter(stack, 'Sales', ds, 'DataSetId');
    const template = Template.fromStack(stack);
    const dsLogicalId = Object.keys(template.findResources('AWS::QuickSight::DataSet'))[0];
    template.hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: {
        DataSetIdentifierDeclarations: [
          { Identifier: 'Sales', DataSetArn: { 'Fn::GetAtt': [dsLogicalId, 'Arn'] } },
        ],
        Sheets: [],
      },
    });
    expect(JSON.stringify(template.toJSON())).not.toContain('${cfq:dataset:');
  });

  test('a dataset placeholder inside a longer string becomes a Fn::Join with the ARN token kept whole', () => {
    const core = coreApp();
    const stack = cdkStack();
    const ds = dataSet(core);
    const dash = new StubResource(core, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      declarations: [{ identifier: 'Sales', dataSet: ds }],
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Definition: {
          DataSetIdentifierDeclarations: [
            { Identifier: 'Sales', DataSetArn: 'prefix-${cfq:dataset:Sales}-suffix' },
          ],
          Sheets: [],
        },
      },
    });
    new TestAdapter(stack, 'Dash', dash, 'DashboardId');
    new TestAdapter(stack, 'Sales', ds, 'DataSetId');
    const template = Template.fromStack(stack);
    const dsLogicalId = Object.keys(template.findResources('AWS::QuickSight::DataSet'))[0];
    template.hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: {
        DataSetIdentifierDeclarations: [
          {
            Identifier: 'Sales',
            DataSetArn: {
              'Fn::Join': ['', ['prefix-', { 'Fn::GetAtt': [dsLogicalId, 'Arn'] }, '-suffix']],
            },
          },
        ],
        Sheets: [],
      },
    });
    expect(JSON.stringify(template.toJSON())).not.toContain('${cfq:dataset:');
  });

  test('refuses a placeholder whose identifier the resource does not declare', () => {
    const core = coreApp();
    const app = new App();
    const stack = cdkStack(app);
    // Whether a DataSet with resourceId 'orders' is adapted makes no difference: the map has no 'orders' key.
    new TestAdapter(stack, 'Sales', dataSet(core), 'DataSetId');
    const dash = new StubResource(core, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Definition: {
          DataSetIdentifierDeclarations: [
            { Identifier: 'orders', DataSetArn: '${cfq:dataset:orders}' },
          ],
        },
      },
    });
    new TestAdapter(stack, 'Dash', dash, 'DashboardId');
    expect(() => app.synth()).toThrow(
      /TestStack\/Dash: \$\{cfq:dataset:orders\} is not a declaration of Dash \(no DataSetDeclaration has identifier "orders"\); declare it in dataSets or fix the definition/,
    );
  });

  test('refuses a dataset placeholder whose declared DataSet is not adapted in the CDK app', () => {
    const core = coreApp();
    const app = new App();
    const stack = cdkStack(app);
    const orders = new StubResource(core, 'Orders', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'orders',
      cfnType: 'AWS::QuickSight::DataSet',
      properties: { AwsAccountId: '123456789012', DataSetId: 'orders' },
    });
    const dash = new StubResource(core, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      declarations: [{ identifier: 'Orders', dataSet: orders }],
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Definition: {
          DataSetIdentifierDeclarations: [
            { Identifier: 'Orders', DataSetArn: '${cfq:dataset:Orders}' },
          ],
        },
      },
    });
    new TestAdapter(stack, 'Dash', dash, 'DashboardId'); // Orders is declared but never adapted
    expect(() => app.synth()).toThrow(
      /TestStack\/Dash: \$\{cfq:dataset:Orders\} binds to the DataSet with resourceId "orders", which is not adapted in this CDK app; adapt it with QuickSightDataSet or QuickSightStack/,
    );
  });

  test("fills a bound parent's ${cfq:dataset:<sourceTableId>} placeholder in a DataSet body from the parent adapter", () => {
    // A v3 chain binding a parent through ParentDataSet.dataSet leaves the placeholder in the serialized
    // SourceTableMap, keyed by the source table id the parent is registered under ('orders_src' here), never by the
    // parent's resourceId ('orders').
    const core = coreApp();
    const stack = cdkStack();
    const orders = new StubResource(core, 'Orders', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'orders',
      cfnType: 'AWS::QuickSight::DataSet',
      properties: { AwsAccountId: '123456789012', DataSetId: 'orders' },
    });
    const child = new StubResource(core, 'Child', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'child',
      cfnType: 'AWS::QuickSight::DataSet',
      dependencies: [orders], // a bound parent is a dependsOn edge
      declarations: [{ identifier: 'orders_src', dataSet: orders }], // the fixture's boundParents()
      properties: {
        AwsAccountId: '123456789012',
        DataSetId: 'child',
        // A parent-only body carries an empty map, never an absent member.
        PhysicalTableMap: {},
        DataPrepConfiguration: {
          SourceTableMap: {
            orders_src: { DataSet: { DataSetArn: '${cfq:dataset:orders_src}' } },
          },
        },
      },
    });
    new TestAdapter(stack, 'Orders', orders, 'DataSetId');
    new TestAdapter(stack, 'Child', child, 'DataSetId');
    const template = Template.fromStack(stack);
    const ordersLogicalId = Object.keys(
      template.findResources('AWS::QuickSight::DataSet', { Properties: { DataSetId: 'orders' } }),
    )[0];
    template.hasResourceProperties('AWS::QuickSight::DataSet', {
      DataSetId: 'child',
      // exact: objectLike would admit any map
      PhysicalTableMap: Match.exact({}),
      DataPrepConfiguration: {
        SourceTableMap: {
          orders_src: { DataSet: { DataSetArn: { 'Fn::GetAtt': [ordersLogicalId, 'Arn'] } } },
        },
      },
    });
    template.hasResource('AWS::QuickSight::DataSet', {
      Properties: { DataSetId: 'child' },
      DependsOn: [ordersLogicalId],
    });
  });

  test('adapts a core app with no awsAccountId or region with the stack account and resolved references', () => {
    // identity.awsAccountId and identity.region are unset
    const core = new QuickSightApp({
      outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
    });
    const stack = cdkStack();
    const ds = new StubResource(core, 'Sales', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'sales',
      cfnType: 'AWS::QuickSight::DataSet',
      // core renders no AwsAccountId when the app has none
      properties: { DataSetId: 'sales', Name: 'Sales', ImportMode: 'SPICE', PhysicalTableMap: {} },
    });
    const dash = new StubResource(core, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      dependencies: [ds],
      // an explicit identifier equal to the resourceId is one allowed choice, not the rule
      declarations: [{ identifier: 'sales', dataSet: ds }],
      properties: {
        DashboardId: 'dash',
        Definition: {
          DataSetIdentifierDeclarations: [
            { Identifier: 'sales', DataSetArn: '${cfq:dataset:sales}' },
          ],
        },
      },
    });
    new TestAdapter(stack, 'Sales', ds, 'DataSetId');
    new TestAdapter(stack, 'Dash', dash, 'DashboardId');
    const template = Template.fromStack(stack);
    const dsLogicalId = Object.keys(template.findResources('AWS::QuickSight::DataSet'))[0];
    template.hasResourceProperties('AWS::QuickSight::DataSet', {
      AwsAccountId: '111122223333',
      DataSetId: 'sales',
    });
    template.hasResourceProperties('AWS::QuickSight::Dashboard', {
      AwsAccountId: '111122223333',
      Definition: {
        DataSetIdentifierDeclarations: [
          { Identifier: 'sales', DataSetArn: { 'Fn::GetAtt': [dsLogicalId, 'Arn'] } },
        ],
      },
    });
    template.hasResource('AWS::QuickSight::Dashboard', { DependsOn: [dsLogicalId] });
  });

  test('renders an empty Configuration of a Theme through a typed L1', () => {
    const core = coreApp();
    const stack = cdkStack();
    const theme = new StubResource(core, 'Midnight', {
      resourceType: ResourceType.THEME,
      resourceId: 'midnight',
      cfnType: 'AWS::QuickSight::Theme',
      properties: {
        AwsAccountId: '123456789012',
        ThemeId: 'midnight',
        Name: 'Midnight',
        BaseThemeId: 'MIDNIGHT',
        Configuration: {},
      },
    });
    const adapter = new TypedThemeAdapter(stack, 'Midnight', theme);
    expect(adapter.cfn).toBeInstanceOf(CfnTheme);
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::Theme', {
      AwsAccountId: '111122223333',
      ThemeId: 'midnight',
      Configuration: Match.exact({}),
    });
  });

  test('renders both empty maps of a DataPrepConfiguration and a nested body through a typed L1', () => {
    const core = coreApp();
    const stack = cdkStack();
    const v3 = new StubResource(core, 'V3', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'v3',
      cfnType: 'AWS::QuickSight::DataSet',
      properties: {
        AwsAccountId: '123456789012',
        DataSetId: 'v3',
        Name: 'V3',
        ImportMode: 'SPICE',
        PhysicalTableMap: {
          main: {
            CustomSql: {
              DataSourceArn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/rs',
              Name: 'main',
              SqlQuery: 'select 1 as n',
              Columns: [{ Name: 'n', Type: 'INTEGER' }],
            },
          },
        },
        DataPrepConfiguration: {
          SourceTableMap: {},
          TransformStepMap: {},
          DestinationTableMap: { output: { Alias: 'V3' } },
        },
      },
    });
    const adapter = new TypedDataSetAdapter(stack, 'V3', v3);
    expect(adapter.cfn).toBeInstanceOf(CfnDataSet);
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::DataSet', {
      AwsAccountId: '111122223333',
      DataSetId: 'v3',
      PhysicalTableMap: {
        main: {
          CustomSql: {
            DataSourceArn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/rs',
            Name: 'main',
            SqlQuery: 'select 1 as n',
            Columns: [{ Name: 'n', Type: 'INTEGER' }],
          },
        },
      },
      DataPrepConfiguration: {
        SourceTableMap: Match.exact({}),
        TransformStepMap: Match.exact({}),
        DestinationTableMap: { output: { Alias: 'V3' } },
      },
    });
  });

  test('adds no id and checks none for a resource without an id property', () => {
    const core = coreApp();
    const stack = cdkStack();
    const schedule = new StubResource(core, 'Daily', {
      resourceType: ResourceType.REFRESH_SCHEDULE,
      resourceId: 'daily',
      cfnType: 'AWS::QuickSight::RefreshSchedule',
      properties: {
        AwsAccountId: '123456789012',
        DataSetId: 'sales',
        Schedule: { ScheduleId: 'daily', RefreshType: 'FULL_REFRESH' },
      },
    });
    new TestAdapter(stack, 'Daily', schedule, '');
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::RefreshSchedule', {
      AwsAccountId: '111122223333',
      DataSetId: 'sales',
      Schedule: { ScheduleId: 'daily', RefreshType: 'FULL_REFRESH' },
    });
  });

  test('uses the declared ARN of an external dataset as given', () => {
    const core = coreApp();
    const stack = cdkStack();
    const external = 'arn:aws:quicksight:us-east-1:123456789012:dataset/shared';
    const dash = new StubResource(core, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      declarations: [{ identifier: 'Shared', dataSetArn: external }],
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Definition: {
          DataSetIdentifierDeclarations: [
            { Identifier: 'Shared', DataSetArn: '${cfq:dataset:Shared}' },
          ],
        },
      },
    });
    new TestAdapter(stack, 'Dash', dash, 'DashboardId');
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: {
        DataSetIdentifierDeclarations: [{ Identifier: 'Shared', DataSetArn: external }],
      },
    });
  });

  test('refuses a second adaptation of one core resource before any L1 exists', () => {
    const core = coreApp();
    const stack = cdkStack();
    const ds = dataSet(core);
    new TestAdapter(stack, 'First', ds, 'DataSetId');
    expect(() => new TestAdapter(stack, 'Second', ds, 'DataSetId')).toThrow(
      /core resource Sales is already adapted by TestStack\/First; TestStack\/Second cannot adapt it again/,
    );
    expect(stack.node.tryFindChild('Second')).toBeUndefined();
    expect(
      stack.node.findAll().filter((c) => CfnResource.isCfnResource(c as CfnResource)),
    ).toHaveLength(1);
    Template.fromStack(stack).resourceCountIs('AWS::QuickSight::DataSet', 1);
  });

  describe('two stages, each adapting its own QuickSightApp with the same ids', () => {
    const env = { account: '111122223333', region: 'us-west-2' };

    function adaptStage(app: App, name: string, withDataSet: boolean) {
      const core = coreApp();
      const stack = new Stack(new Stage(app, name, { env }), 'S', { env });
      const ds = dataSet(core);
      const dash = new StubResource(core, 'Dash', {
        resourceType: ResourceType.DASHBOARD,
        resourceId: 'dash',
        cfnType: 'AWS::QuickSight::Dashboard',
        dependencies: [ds],
        declarations: [{ identifier: 'Sales', dataSet: ds }],
        properties: {
          AwsAccountId: '123456789012',
          DashboardId: 'dash',
          Definition: {
            DataSetIdentifierDeclarations: [
              { Identifier: 'Sales', DataSetArn: '${cfq:dataset:Sales}' },
            ],
          },
        },
      });
      new TestAdapter(stack, 'Dash', dash, 'DashboardId');
      if (withDataSet) new TestAdapter(stack, `${name}Sales`, ds, 'DataSetId');
      return stack;
    }

    test('synthesize two independent adapter sets, each dashboard bound to its own DataSet', () => {
      const app = new App();
      const dev = adaptStage(app, 'Dev', true);
      const prod = adaptStage(app, 'Prod', true);
      for (const [stack, name] of [
        [dev, 'Dev'],
        [prod, 'Prod'],
      ] as const) {
        const template = Template.fromStack(stack);
        const dsLogicalId = Object.keys(template.findResources('AWS::QuickSight::DataSet'))[0];
        expect(dsLogicalId).toContain(`${name}Sales`);
        template.hasResourceProperties('AWS::QuickSight::Dashboard', {
          Definition: {
            DataSetIdentifierDeclarations: [
              { Identifier: 'Sales', DataSetArn: { 'Fn::GetAtt': [dsLogicalId, 'Arn'] } },
            ],
          },
        });
        expect(stack.dependencies).toHaveLength(0);
      }
    });

    test('never bind a dashboard to the other stage DataSet when its own is not adapted', () => {
      const app = new App();
      adaptStage(app, 'Dev', true);
      adaptStage(app, 'Prod', false);
      expect(() => app.synth()).toThrow(
        /Prod\/S\/Dash: \$\{cfq:dataset:Sales\} binds to the DataSet with resourceId "sales", which is not adapted in this CDK app/,
      );
    });

    test('keep the no-adapter validation on a dependency that only the other stage adapted', () => {
      const app = new App();
      adaptStage(app, 'Dev', true);
      const core = coreApp();
      const stack = new Stack(new Stage(app, 'Prod', { env }), 'S', { env });
      const dash = new StubResource(core, 'Dash', {
        resourceType: ResourceType.DASHBOARD,
        resourceId: 'dash',
        cfnType: 'AWS::QuickSight::Dashboard',
        dependencies: [dataSet(core)],
        properties: { AwsAccountId: '123456789012', DashboardId: 'dash', Definition: {} },
      });
      new TestAdapter(stack, 'Dash', dash, 'DashboardId');
      expect(() => app.synth()).toThrow(
        /Prod\/S\/Dash: dependency Sales \(DataSet sales\) has no adapter in this CDK app/,
      );
    });
  });
});
