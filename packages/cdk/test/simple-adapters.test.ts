// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import {
  Analysis,
  Dashboard,
  DataSet,
  Folder,
  QuickSightApp,
  QuickSightResource,
  RefreshSchedule,
  ResourceType,
  Space,
  Theme,
  Topic,
  TopicV2,
} from '@cfq/core';
import { StubResource, StubResourceProps } from './helpers/stub-resource';
import { QuickSightAnalysis } from '../src/analysis';
import { QuickSightDashboard } from '../src/dashboard';
import { QuickSightTheme } from '../src/theme';
import { QuickSightTopic } from '../src/topic';
import { QuickSightTopicV2 } from '../src/topic-v2';
import { QuickSightSpace } from '../src/space';
import { QuickSightFolder } from '../src/folder';
import { QuickSightRefreshSchedule } from '../src/refresh-schedule';
import { QuickSightDataSet } from '../src/data-set';

const core = () =>
  new QuickSightApp({
    awsAccountId: '123456789012',
    region: 'us-east-1',
    outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
  });
const cdk = () =>
  new Stack(new App(), 'TestStack', { env: { account: '123456789012', region: 'us-east-1' } });
const stub = (app: QuickSightApp, id: string, p: StubResourceProps) => new StubResource(app, id, p);

test('QuickSightAnalysis emits the analysis with its Definition and theme ARN rewritten', () => {
  const stack = cdk();
  const app = core();
  const theme = stub(app, 'Theme', {
    resourceType: ResourceType.THEME,
    resourceId: 'midnight-plus',
    cfnType: 'AWS::QuickSight::Theme',
    properties: {
      AwsAccountId: '123456789012',
      ThemeId: 'midnight-plus',
      Name: 'Midnight+',
      BaseThemeId: 'MIDNIGHT',
      Configuration: {},
    },
  });
  const definition = {
    DataSetIdentifierDeclarations: [],
    Sheets: [{ SheetId: 's1', Name: 'Sheet 1' }],
  };
  const analysis = stub(app, 'An', {
    resourceType: ResourceType.ANALYSIS,
    resourceId: 'an',
    cfnType: 'AWS::QuickSight::Analysis',
    dependencies: [theme],
    properties: {
      AwsAccountId: '123456789012',
      AnalysisId: 'an',
      Name: 'An',
      ThemeArn: theme.arn,
      Definition: definition,
    },
  });
  new QuickSightTheme(stack, 'Theme', { source: theme as unknown as Theme });
  const a = new QuickSightAnalysis(stack, 'An', { source: analysis as unknown as Analysis });
  expect(a.cfn.cfnResourceType).toBe('AWS::QuickSight::Analysis');
  const t = Template.fromStack(stack);
  const themeId = Object.keys(t.findResources('AWS::QuickSight::Theme'))[0];
  t.hasResourceProperties('AWS::QuickSight::Analysis', {
    AnalysisId: 'an',
    ThemeArn: { 'Fn::GetAtt': [themeId, 'Arn'] },
    Definition: analysis.toDefinition(),
  });
  t.hasResource('AWS::QuickSight::Analysis', { DependsOn: [themeId] });
});

test('QuickSightTheme emits BaseThemeId, Configuration and Permissions as written', () => {
  const stack = cdk();
  const props = {
    AwsAccountId: '123456789012',
    ThemeId: 't',
    Name: 'T',
    BaseThemeId: 'MIDNIGHT',
    Configuration: {
      UIColorPalette: { PrimaryBackground: '#000000' },
      Sheet: { Tile: { Border: { Show: false } } },
    },
    Permissions: [
      {
        Principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/admins',
        Actions: ['quicksight:DescribeTheme'],
      },
    ],
  };
  new QuickSightTheme(stack, 'T', {
    source: stub(core(), 'T', {
      resourceType: ResourceType.THEME,
      resourceId: 't',
      cfnType: 'AWS::QuickSight::Theme',
      properties: props,
    }) as unknown as Theme,
  });
  Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::Theme', props);
});

test('QuickSightTopic rewrites its data set ARNs and depends on them', () => {
  const stack = cdk();
  const app = core();
  const ds = stub(app, 'Sales', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'sales',
      ImportMode: 'SPICE',
      PhysicalTableMap: {},
    },
  });
  const topic = stub(app, 'Topic', {
    resourceType: ResourceType.TOPIC,
    resourceId: 'topic',
    cfnType: 'AWS::QuickSight::Topic',
    dependencies: [ds],
    properties: {
      AwsAccountId: '123456789012',
      TopicId: 'topic',
      Name: 'Sales topic',
      DataSets: [{ DatasetArn: ds.arn, DatasetName: 'Sales' }],
    },
  });
  new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
  new QuickSightTopic(stack, 'Topic', { source: topic as unknown as Topic });
  const t = Template.fromStack(stack);
  const dsId = Object.keys(t.findResources('AWS::QuickSight::DataSet'))[0];
  t.hasResourceProperties('AWS::QuickSight::Topic', {
    TopicId: 'topic',
    DataSets: [{ DatasetArn: { 'Fn::GetAtt': [dsId, 'Arn'] }, DatasetName: 'Sales' }],
  });
  t.hasResource('AWS::QuickSight::Topic', { DependsOn: [dsId] });
});

test('QuickSightTopicV2 emits the raw properties, rewrites the data set ARNs inside DataSets and DataSetRelations, and depends on the data set', () => {
  const stack = cdk();
  const app = core();
  const ds = stub(app, 'Sales', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'sales',
      ImportMode: 'SPICE',
      PhysicalTableMap: {},
    },
  });
  const folderArn = 'arn:aws:quicksight:us-east-1:123456789012:folder/reports';
  const grants = [
    {
      Principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/analysts',
      Actions: ['quicksight:DescribeTopic'],
    },
  ];
  const topic = stub(app, 'TopicV2', {
    resourceType: ResourceType.TOPIC_V2,
    resourceId: 'topic-v2',
    cfnType: 'AWS::QuickSight::TopicV2',
    dependencies: [ds],
    properties: {
      AwsAccountId: '123456789012',
      TopicId: 'topic-v2',
      Name: 'Sales topic',
      Description: 'Ask about sales',
      DataSets: [
        { DataSetArn: ds.arn, DataSetName: 'Sales' },
        { DataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x' },
      ],
      DataSetRelations: [
        {
          Left: { ColumnNames: ['id'], DataSetArn: ds.arn },
          Right: {
            ColumnNames: ['id'],
            DataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x',
          },
        },
      ],
      CustomInstructions: { CustomInstructionsString: 'Answer briefly' },
      FolderArns: [folderArn],
      Permissions: grants,
    },
  });
  new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
  const adapter = new QuickSightTopicV2(stack, 'TopicV2', { source: topic as unknown as TopicV2 });
  expect(adapter.cfn.cfnResourceType).toBe('AWS::QuickSight::TopicV2');
  const t = Template.fromStack(stack);
  const dsId = Object.keys(t.findResources('AWS::QuickSight::DataSet'))[0];
  t.hasResourceProperties('AWS::QuickSight::TopicV2', {
    TopicId: 'topic-v2',
    Name: 'Sales topic',
    Description: 'Ask about sales',
    DataSets: [
      { DataSetArn: { 'Fn::GetAtt': [dsId, 'Arn'] }, DataSetName: 'Sales' },
      { DataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x' },
    ],
    DataSetRelations: [
      {
        Left: { ColumnNames: ['id'], DataSetArn: { 'Fn::GetAtt': [dsId, 'Arn'] } },
        Right: {
          ColumnNames: ['id'],
          DataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x',
        },
      },
    ],
    CustomInstructions: { CustomInstructionsString: 'Answer briefly' },
    FolderArns: [folderArn],
    Permissions: grants,
  });
  t.hasResource('AWS::QuickSight::TopicV2', { DependsOn: [dsId] });
});

test('QuickSightSpace emits the raw properties, rewrites the ARNs of the resources it binds, leaves an ARN given by hand, and depends on the bound resources', () => {
  const stack = cdk();
  const app = core();
  const dataSet = (id: string, name: string) =>
    stub(app, name, {
      resourceType: ResourceType.DATA_SET,
      resourceId: id,
      cfnType: 'AWS::QuickSight::DataSet',
      properties: {
        AwsAccountId: '123456789012',
        DataSetId: id,
        ImportMode: 'SPICE',
        PhysicalTableMap: {},
      },
    });
  const orders = dataSet('orders', 'Orders');
  const items = dataSet('items', 'Items');
  const knowledgeBase = 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/docs';
  const analysts = 'arn:aws:quicksight:us-east-1:123456789012:group/default/analysts';
  const grants = [{ Principal: analysts, Actions: ['quicksight:DescribeSpace'] }];
  // A core Space, as the adapter takes it: it judges the Space's own entries, so a stand-in that only renders is not adapted.
  const space = new Space(app, 'Hub', {
    resourceId: 'hub',
    name: 'Sales hub',
    description: 'Ask about sales',
    resources: [
      { resourceType: 'DATA_SET', resource: orders as unknown as DataSet },
      { resourceType: 'DATA_SET', resource: items as unknown as DataSet },
      { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
    ],
    permissions: [{ principal: analysts, actions: ['quicksight:DescribeSpace'] }],
    tags: { team: 'bi' },
  });
  new QuickSightDataSet(stack, 'Orders', { source: orders as unknown as DataSet });
  new QuickSightDataSet(stack, 'Items', { source: items as unknown as DataSet });
  const adapter = new QuickSightSpace(stack, 'Hub', { source: space });
  expect(adapter.cfn.cfnResourceType).toBe('AWS::QuickSight::Space');
  const t = Template.fromStack(stack);
  const ids = Object.keys(t.findResources('AWS::QuickSight::DataSet'));
  const ordersId = ids.find((k) => k.startsWith('Orders'))!;
  const itemsId = ids.find((k) => k.startsWith('Items'))!;
  t.hasResourceProperties('AWS::QuickSight::Space', {
    SpaceId: 'hub',
    Name: 'Sales hub',
    Description: 'Ask about sales',
    Resources: [
      { ResourceArn: { 'Fn::GetAtt': [ordersId, 'Arn'] }, ResourceType: 'DATA_SET' },
      { ResourceArn: { 'Fn::GetAtt': [itemsId, 'Arn'] }, ResourceType: 'DATA_SET' },
      { ResourceArn: knowledgeBase, ResourceType: 'KNOWLEDGE_BASE' },
    ],
    Permissions: grants,
    Tags: [{ Key: 'team', Value: 'bi' }],
  });
  const [rendered] = Object.values(t.findResources('AWS::QuickSight::Space'));
  expect([...rendered.DependsOn].sort()).toEqual([itemsId, ordersId].sort());
});

test('QuickSightSpace rewrites the ARN of a Dashboard, a Topic and a TopicV2 it binds with resource: to the Arn attribute of each, and depends on all three', () => {
  const stack = cdk();
  const app = core();
  // The other kinds a Space binds by construct; the emit test above binds data sets only. Each is adapted in the stack, because the
  // base adapter rewrites the arn of a dependency through that dependency's own adapter.
  const dashboard = stub(app, 'Sales', {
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
  const topic = stub(app, 'Ask', {
    resourceType: ResourceType.TOPIC,
    resourceId: 'ask',
    cfnType: 'AWS::QuickSight::Topic',
    properties: { AwsAccountId: '123456789012', TopicId: 'ask', Name: 'Ask' },
  });
  // A TopicV2's arn renders kind `topic` like a Topic's, and a Space gives both the type TOPIC.
  const topicV2 = stub(app, 'AskV2', {
    resourceType: ResourceType.TOPIC_V2,
    resourceId: 'ask-v2',
    cfnType: 'AWS::QuickSight::TopicV2',
    properties: { AwsAccountId: '123456789012', TopicId: 'ask-v2', Name: 'Ask v2' },
  });
  const space = new Space(app, 'Hub', {
    resourceId: 'hub',
    name: 'Hub',
    resources: [
      { resourceType: 'DASHBOARD', resource: dashboard as unknown as Dashboard },
      { resourceType: 'TOPIC', resource: topic as unknown as Topic },
      { resourceType: 'TOPIC', resource: topicV2 as unknown as TopicV2 },
    ],
  });
  new QuickSightDashboard(stack, 'Sales', { source: dashboard as unknown as Dashboard });
  new QuickSightTopic(stack, 'Ask', { source: topic as unknown as Topic });
  new QuickSightTopicV2(stack, 'AskV2', { source: topicV2 as unknown as TopicV2 });
  new QuickSightSpace(stack, 'Hub', { source: space });
  const t = Template.fromStack(stack);
  const idOf = (type: string) => Object.keys(t.findResources(type))[0];
  const dashboardId = idOf('AWS::QuickSight::Dashboard');
  const topicId = idOf('AWS::QuickSight::Topic');
  const topicV2Id = idOf('AWS::QuickSight::TopicV2');
  t.hasResourceProperties('AWS::QuickSight::Space', {
    SpaceId: 'hub',
    Name: 'Hub',
    Resources: [
      { ResourceArn: { 'Fn::GetAtt': [dashboardId, 'Arn'] }, ResourceType: 'DASHBOARD' },
      { ResourceArn: { 'Fn::GetAtt': [topicId, 'Arn'] }, ResourceType: 'TOPIC' },
      { ResourceArn: { 'Fn::GetAtt': [topicV2Id, 'Arn'] }, ResourceType: 'TOPIC' },
    ],
  });
  const [rendered] = Object.values(t.findResources('AWS::QuickSight::Space'));
  expect([...rendered.DependsOn].sort()).toEqual([dashboardId, topicId, topicV2Id].sort());
});

// The in-app resources the refusal tests below name: a dashboard, a data set, a TopicV2 and an Analysis, as stand-ins that state
// their own rendering. The adapter reads only each one's type and id.
const inApp = (app: QuickSightApp) => ({
  dashboard: stub(app, 'Sales', {
    resourceType: ResourceType.DASHBOARD,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::Dashboard',
    properties: { AwsAccountId: '123456789012', DashboardId: 'sales', Name: 'Sales' },
  }),
  dataSet: stub(app, 'Orders', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'orders',
    cfnType: 'AWS::QuickSight::DataSet',
    properties: { AwsAccountId: '123456789012', DataSetId: 'orders', PhysicalTableMap: {} },
  }),
  topic: new TopicV2(app, 'Ask', { resourceId: 'ask', name: 'Ask' }),
  analysis: stub(app, 'Explore', {
    resourceType: ResourceType.ANALYSIS,
    resourceId: 'explore',
    cfnType: 'AWS::QuickSight::Analysis',
    properties: { AwsAccountId: '123456789012', AnalysisId: 'explore', Name: 'Explore' },
  }),
});
/** A core Space with one hand-written entry, built before the in-app resources it names, as core's constructor sees only what exists. */
const spaceOf = (app: QuickSightApp, id: string, resourceType: string, resourceArn: string) =>
  new Space(app, id, { resourceId: id, name: id, resources: [{ resourceType, resourceArn }] });
const arnAt = (tail: string) => `arn:aws:quicksight:us-east-1:123456789012:${tail}`;

test('QuickSightSpace refuses an ARN written by hand that is the ARN of a resource of the app, or a path below it, and leaves no node in the stack', () => {
  const stack = cdk();
  const app = core();
  // The spaces are built before the dashboard: core's constructor sees the resources the tree holds and so would refuse these
  // itself, and the adapter's turn comes for a resource built after the space.
  const exact = spaceOf(app, 'Exact', 'DASHBOARD', arnAt('dashboard/sales'));
  const version = spaceOf(app, 'Version', 'DASHBOARD', arnAt('dashboard/sales/version/2'));
  const elsewhere = 'arn:aws:quicksight:us-east-1:444455556666:dashboard/sales';
  const lookalike = 'arn:aws:quicksight:us-east-1:123456789012:dashboard/sales2';
  const other = spaceOf(app, 'Elsewhere', 'DASHBOARD', elsewhere);
  const similar = spaceOf(app, 'Lookalike', 'DASHBOARD', lookalike);
  inApp(app);
  // The arn of the dashboard and a version of it, written out: the space has no dependency on the dashboard, so no `DependsOn`
  // orders the two and CloudFormation could create the space first. The stack never calls core's `synth()`, which refuses the pair.
  for (const [id, source] of [
    ['Exact', exact],
    ['Version', version],
  ] as const) {
    let caught: unknown;
    try {
      new QuickSightSpace(stack, id, { source });
    } catch (e) {
      caught = e;
    }
    // Core's error class and text, not a stand-in for them.
    expect(caught).toMatchObject({
      name: 'InAppDataSetArnError',
      message: `${id} resources[0].resourceArn: use \`resource:\` for an in-app Dashboard`,
      identifier: 'resources[0].resourceArn',
      resourceId: 'sales',
      constructPath: id,
    });
    expect(stack.node.tryFindChild(id)).toBeUndefined();
  }
  // Not the app's resource: another account's dashboard, and one whose id only starts like it. Both are adapted as given.
  new QuickSightSpace(stack, 'Elsewhere', { source: other });
  new QuickSightSpace(stack, 'Lookalike', { source: similar });
  const t = Template.fromStack(stack);
  const arns = Object.values(t.findResources('AWS::QuickSight::Space')).map(
    (r) => r.Properties.Resources[0].ResourceArn,
  );
  expect(arns.sort()).toEqual([elsewhere, lookalike].sort());
});

test('QuickSightSpace refuses the ARN of a dashboard version under DASHBOARD, and adapts the ARN of a knowledge base or an action connector whose id is the id of a resource of the app', () => {
  const stack = cdk();
  const app = core();
  const underSales = arnAt('dashboard/sales/version/2');
  const asDashboard = spaceOf(app, 'AsDashboard', 'DASHBOARD', underSales);
  // Core's constructor refuses a type that does not match the segment of the arn (a dashboard version under TOPIC or
  // KNOWLEDGE_BASE is refused there, by its type: see the mismatch rows of core's space tests) and an arn of another kind under a
  // type that has a construct (core's wrong-kind test), so the entries that the type alone keeps from being judged are the two
  // with no construct, which core accepts and the adapter must too.
  const asKnowledgeBase = spaceOf(
    app,
    'AsKnowledgeBase',
    'KNOWLEDGE_BASE',
    arnAt('knowledgebase/sales'),
  );
  const asConnector = spaceOf(
    app,
    'AsConnector',
    'ACTION_CONNECTOR',
    arnAt('actionconnector/sales'),
  );
  // An arn of another kind under DASHBOARD, whose id is an in-app resource's, is refused by core's constructor for its kind, with
  // no remedy that names `resource:` (an Analysis is not a kind `resource:` takes), so the adapter is never given one.
  expect(() => spaceOf(app, 'AnalysisArn', 'DASHBOARD', arnAt('analysis/explore'))).toThrow(
    'AnalysisArn: resources[0]: resourceArn must be a dashboard arn for resourceType DASHBOARD',
  );
  inApp(app);
  expect(() => new QuickSightSpace(stack, 'AsDashboard', { source: asDashboard })).toThrow(
    'AsDashboard resources[0].resourceArn: use `resource:` for an in-app Dashboard',
  );
  for (const [id, source] of [
    ['AsKnowledgeBase', asKnowledgeBase],
    ['AsConnector', asConnector],
  ] as const) {
    expect(() => new QuickSightSpace(stack, id, { source })).not.toThrow();
    expect(stack.node.tryFindChild(id)).toBeDefined();
  }
});

test('QuickSightSpace names a TopicV2 as core does, "Topic", and a data set "DataSet": the remedy comes from the one table core refuses by', () => {
  const stack = cdk();
  const app = core();
  const forTopic = spaceOf(app, 'ForTopic', 'TOPIC', arnAt('topic/ask'));
  const forDataSet = spaceOf(app, 'ForDataSet', 'DATA_SET', arnAt('dataset/orders'));
  inApp(app);
  expect(() => new QuickSightSpace(stack, 'ForTopic', { source: forTopic })).toThrow(
    'ForTopic resources[0].resourceArn: use `resource:` for an in-app Topic',
  );
  expect(() => new QuickSightSpace(stack, 'ForDataSet', { source: forDataSet })).toThrow(
    'ForDataSet resources[0].resourceArn: use `resource:` for an in-app DataSet',
  );
});

test('QuickSightSpace adapts a Space of an app that holds a refresh schedule, whose arn core refuses to derive and which no arn of a space entry can name', () => {
  const stack = cdk();
  const app = core();
  // `RefreshSchedule.arnKind()` is `dataset` and its `arn` getter throws: the matcher reads a resource's type and id and never its
  // arn, so the schedule is never matched as a data set and never throws. (A comparison of rendered arns would read it.) The entry
  // names `dataset/daily`, the id of the schedule itself, so a matcher that took the schedule for a data set, by its id or by its
  // `dataset` arn kind, would refuse it; an id that nothing holds could not tell the two apart.
  const hub = spaceOf(app, 'Hub', 'DATA_SET', arnAt('dataset/daily'));
  new RefreshSchedule(app, 'Daily', {
    resourceId: 'daily',
    dataSetId: 'orders',
    refreshType: 'FULL_REFRESH',
    interval: 'DAILY',
    timeOfTheDay: '14:00',
  });
  expect(() => new QuickSightSpace(stack, 'Hub', { source: hub })).not.toThrow();
});

test('QuickSightSpace refuses a concrete ARN of a resource of an app with no account and no region, where the resource arn holds placeholders and never equals the one written', () => {
  const stack = cdk();
  // No identity: the dashboard's own arn reads `arn:aws:quicksight:{{region}}:{{account}}:dashboard/sales`, so a comparison of two
  // arn strings never matches. Core judges such an app by the id alone, and so does the adapter, which makes core's judgment.
  const app = new QuickSightApp({ outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')) });
  const hub = spaceOf(app, 'Hub', 'DASHBOARD', arnAt('dashboard/sales'));
  const { dashboard } = inApp(app);
  expect(dashboard.arn).toBe('arn:aws:quicksight:{{region}}:{{account}}:dashboard/sales');
  expect(() => new QuickSightSpace(stack, 'Hub', { source: hub })).toThrow(
    'Hub resources[0].resourceArn: use `resource:` for an in-app Dashboard',
  );
  expect(stack.node.tryFindChild('Hub')).toBeUndefined();
});

test('QuickSightSpace refuses at synth an ARN of a resource built after the adapter, because the stack never calls core synth() and the check at construction cannot see it', () => {
  const cdkApp = new App();
  const stack = new Stack(cdkApp, 'TestStack', {
    env: { account: '123456789012', region: 'us-east-1' },
  });
  const app = core();
  const hub = spaceOf(app, 'Hub', 'TOPIC', arnAt('topic/late'));
  // Nothing the arn names exists yet, so the adapter is built.
  new QuickSightSpace(stack, 'Hub', { source: hub });
  new TopicV2(app, 'Late', { resourceId: 'late', name: 'Late' });
  // The CDK app synthesizes: the validation reads the core app again and finds the topic, with core's text. A validation returns
  // messages, so CDK reports them as one validation error that lists the construct path before the text, the shape the README
  // describes.
  expect(() => cdkApp.synth()).toThrow(
    /Validation failed with the following errors:[\s\S]*\[TestStack\/Hub\] Hub resources\[0\]\.resourceArn: use `resource:` for an in-app Topic/,
  );
  // Control, same shape with no resource built after the adapter: it synthesizes.
  const quietApp = new App();
  const quiet = new Stack(quietApp, 'Quiet', {
    env: { account: '123456789012', region: 'us-east-1' },
  });
  const coreQuiet = core();
  new QuickSightSpace(quiet, 'Hub', {
    source: spaceOf(coreQuiet, 'Hub', 'TOPIC', arnAt('topic/late')),
  });
  expect(() => quietApp.synth()).not.toThrow();
});

test('QuickSightSpace refuses a Space-typed resource that is not a core Space, which has no in-app arn check to run, names a @cfq/core that does not match as one cause, and leaves no node in the stack', () => {
  const stack = cdk();
  const app = core();
  const foreign = stub(app, 'Foreign', {
    resourceType: ResourceType.SPACE,
    resourceId: 'foreign',
    cfnType: 'AWS::QuickSight::Space',
    properties: { AwsAccountId: '123456789012', SpaceId: 'foreign', Name: 'Foreign' },
  });
  expect(
    () => new QuickSightSpace(stack, 'Foreign', { source: foreign as unknown as Space }),
  ).toThrow(
    'Foreign: QuickSightSpace adapts a core Space, and this Space resource is not one: it has no in-app arn check to run (it is not a Space of @cfq/core, or the @cfq/core in use and this @cfq/cdk are versions that do not match: the check is an internal member of Space)',
  );
  expect(stack.node.tryFindChild('Foreign')).toBeUndefined();
});

test('QuickSightFolder emits the folder and depends on its parent folder', () => {
  const stack = cdk();
  const app = core();
  const parent = stub(app, 'Parent', {
    resourceType: ResourceType.FOLDER,
    resourceId: 'parent',
    cfnType: 'AWS::QuickSight::Folder',
    properties: {
      AwsAccountId: '123456789012',
      FolderId: 'parent',
      Name: 'Parent',
      FolderType: 'SHARED',
    },
  });
  const child = stub(app, 'Child', {
    resourceType: ResourceType.FOLDER,
    resourceId: 'child',
    cfnType: 'AWS::QuickSight::Folder',
    dependencies: [parent],
    properties: {
      AwsAccountId: '123456789012',
      FolderId: 'child',
      Name: 'Child',
      FolderType: 'SHARED',
      ParentFolderArn: parent.arn,
    },
  });
  new QuickSightFolder(stack, 'Parent', { source: parent as unknown as Folder });
  const f = new QuickSightFolder(stack, 'Child', { source: child as unknown as Folder });
  expect(f.cfn.cfnResourceType).toBe('AWS::QuickSight::Folder');
  const t = Template.fromStack(stack);
  const parentId = Object.keys(t.findResources('AWS::QuickSight::Folder')).find((k) =>
    k.startsWith('Parent'),
  )!;
  t.hasResourceProperties('AWS::QuickSight::Folder', {
    FolderId: 'child',
    Name: 'Child',
    FolderType: 'SHARED',
    ParentFolderArn: { 'Fn::GetAtt': [parentId, 'Arn'] },
  });
  t.hasResource('AWS::QuickSight::Folder', {
    Properties: { FolderId: 'child' },
    DependsOn: [parentId],
  });
});

test('QuickSightTheme renders an empty Configuration as an empty object', () => {
  const stack = cdk();
  new QuickSightTheme(stack, 'Bare', {
    source: stub(core(), 'Bare', {
      resourceType: ResourceType.THEME,
      resourceId: 'bare',
      cfnType: 'AWS::QuickSight::Theme',
      properties: {
        AwsAccountId: '123456789012',
        ThemeId: 'bare',
        Name: 'Bare',
        BaseThemeId: 'MIDNIGHT',
        Configuration: {},
      },
    }) as unknown as Theme,
  });
  const themes = Template.fromStack(stack).findResources('AWS::QuickSight::Theme');
  const [theme] = Object.values(themes);
  expect(theme.Properties.Configuration).toEqual({});
});

test('QuickSightRefreshSchedule emits DataSetId and Schedule and depends on the data set', () => {
  const stack = cdk();
  const app = core();
  const ds = stub(app, 'Sales', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'sales',
      ImportMode: 'SPICE',
      PhysicalTableMap: {},
    },
  });
  const schedule = {
    ScheduleId: 'daily',
    RefreshType: 'FULL_REFRESH',
    ScheduleFrequency: { Interval: 'DAILY', TimeOfTheDay: '14:00', TimeZone: 'UTC' },
  };
  const rs = stub(app, 'Daily', {
    resourceType: ResourceType.REFRESH_SCHEDULE,
    resourceId: 'daily',
    cfnType: 'AWS::QuickSight::RefreshSchedule',
    dependencies: [ds],
    properties: { AwsAccountId: '123456789012', DataSetId: 'sales', Schedule: schedule },
  });
  new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
  new QuickSightRefreshSchedule(stack, 'Daily', { source: rs as unknown as RefreshSchedule });
  const t = Template.fromStack(stack);
  const dsId = Object.keys(t.findResources('AWS::QuickSight::DataSet'))[0];
  t.hasResourceProperties('AWS::QuickSight::RefreshSchedule', {
    DataSetId: 'sales',
    Schedule: schedule,
  });
  t.hasResource('AWS::QuickSight::RefreshSchedule', { DependsOn: [dsId] });
});

test('QuickSightRefreshSchedule refuses a ScheduleId that disagrees with resourceId', () => {
  const stack = cdk();
  const rs = stub(core(), 'Daily', {
    resourceType: ResourceType.REFRESH_SCHEDULE,
    resourceId: 'daily',
    cfnType: 'AWS::QuickSight::RefreshSchedule',
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'sales',
      Schedule: { ScheduleId: 'weekly' },
    },
  });
  expect(
    () =>
      new QuickSightRefreshSchedule(stack, 'Daily', { source: rs as unknown as RefreshSchedule }),
  ).toThrow(
    /TestStack\/Daily: core Schedule.ScheduleId "weekly" does not equal resourceId "daily"/,
  );
});

test('QuickSightTheme refuses a theme without the Configuration its L1 requires, by name', () => {
  const stack = cdk();
  const bare = stub(core(), 'NoConfig', {
    resourceType: ResourceType.THEME,
    resourceId: 'no-config',
    cfnType: 'AWS::QuickSight::Theme',
    properties: {
      AwsAccountId: '123456789012',
      ThemeId: 'no-config',
      Name: 'No config',
      BaseThemeId: 'MIDNIGHT',
    },
  }) as unknown as Theme;
  expect(() => new QuickSightTheme(stack, 'NoConfig', { source: bare })).toThrow(
    /^TestStack\/NoConfig: core Theme NoConfig has no Configuration, which AWS::QuickSight::Theme requires/,
  );
});

test('each adapter refuses a source of another type', () => {
  const stack = cdk();
  const app = core();
  const ds = stub(app, 'Sales', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    properties: { AwsAccountId: '123456789012', DataSetId: 'sales' },
  }) as unknown as QuickSightResource;
  expect(() => new QuickSightAnalysis(stack, 'A', { source: ds as Analysis })).toThrow(
    /QuickSightAnalysis adapts an Analysis, got DataSet/,
  );
  expect(() => new QuickSightTheme(stack, 'B', { source: ds as Theme })).toThrow(
    /QuickSightTheme adapts a Theme, got DataSet/,
  );
  expect(() => new QuickSightTopic(stack, 'C', { source: ds as Topic })).toThrow(
    /QuickSightTopic adapts a Topic, got DataSet/,
  );
  expect(() => new QuickSightFolder(stack, 'D', { source: ds as Folder })).toThrow(
    /QuickSightFolder adapts a Folder, got DataSet/,
  );
  expect(
    () => new QuickSightRefreshSchedule(stack, 'E', { source: ds as RefreshSchedule }),
  ).toThrow(/QuickSightRefreshSchedule adapts a RefreshSchedule, got DataSet/);
  expect(() => new QuickSightTopicV2(stack, 'F', { source: ds as TopicV2 })).toThrow(
    /QuickSightTopicV2 adapts a TopicV2, got DataSet/,
  );
  expect(() => new QuickSightSpace(stack, 'G', { source: ds as Space })).toThrow(
    /QuickSightSpace adapts a Space, got DataSet/,
  );
});
