// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import {
  Analysis,
  DataSet,
  Folder,
  QuickSightApp,
  QuickSightResource,
  RefreshSchedule,
  ResourceType,
  Theme,
  Topic,
  TopicV2,
} from '@cfq/core';
import { StubResource, StubResourceProps } from './helpers/stub-resource';
import { QuickSightAnalysis } from '../src/analysis';
import { QuickSightTheme } from '../src/theme';
import { QuickSightTopic } from '../src/topic';
import { QuickSightTopicV2 } from '../src/topic-v2';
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
});
