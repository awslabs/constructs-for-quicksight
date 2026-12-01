// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '@cfq/core';
import { resolvePlaceholders } from '../../src/placeholders';
import { toPermissionsInput, toUpdateInput, UPDATE_MEMBERS } from '../../src/plan/updateInput';
import type { UpdateMembers } from '../../src/plan/updateInput';
import sales from '../fixtures/assembly/app%2FSales.cli-input.json';
import orders from '../fixtures/assembly/app%2FOrders.cli-input.json';

describe('derived bodies and members the create body does not own', () => {
  const identity = { account: '123456789012', region: 'us-east-1', partition: 'aws' };

  it('derived bodies carry no member the create body does not own', () => {
    const fileText =
      '{"AwsAccountId":"{{account}}","DashboardId":"d","Name":"n","__proto__":{"Definition":{"Sheets":[]},"Permissions":[{"Principal":"arn:aws:quicksight:us-east-1:123456789012:user/default/x","Actions":["quicksight:DescribeDashboard"]}]}}';
    const create = resolvePlaceholders(JSON.parse(fileText), identity, 'dashboard.cli-input.json');
    expect(Object.keys(toUpdateInput(ResourceType.DASHBOARD, create)).sort()).toEqual([
      'AwsAccountId',
      'DashboardId',
      'Name',
    ]);
    expect(toPermissionsInput(ResourceType.DASHBOARD, create)).toBeNull();
    expect(JSON.stringify(create)).toContain('"__proto__"');
  });

  it('reads create members as own properties only', () => {
    const create = Object.assign(
      Object.create({
        Definition: { Sheets: [] },
        Permissions: [{ Principal: 'p', Actions: ['a'] }],
      }) as Record<string, unknown>,
      { AwsAccountId: '123456789012', DashboardId: 'd' },
    );
    expect(Object.keys(toUpdateInput(ResourceType.DASHBOARD, create))).toEqual([
      'AwsAccountId',
      'DashboardId',
    ]);
    expect(toPermissionsInput(ResourceType.DASHBOARD, create)).toBeNull();
  });
});

describe('toUpdateInput', () => {
  it('keeps the id, the account and the members UpdateDashboard accepts, and drops the rest', () => {
    const out = toUpdateInput(ResourceType.DASHBOARD, sales as Record<string, unknown>);
    expect(Object.keys(out).sort()).toEqual([
      'AwsAccountId',
      'DashboardId',
      'Definition',
      'Name',
      'ValidationStrategy',
    ]);
    expect(out).not.toHaveProperty('Permissions');
    expect(out).not.toHaveProperty('Tags');
  });

  it('keeps DataSetId and ImportMode for a dataset', () => {
    const out = toUpdateInput(ResourceType.DATA_SET, orders as Record<string, unknown>);
    expect(Object.keys(out).sort()).toEqual([
      'AwsAccountId',
      'DataSetId',
      'ImportMode',
      'Name',
      'PhysicalTableMap',
    ]);
  });

  it('keeps DataSetId and Schedule for a refresh schedule', () => {
    const out = toUpdateInput(ResourceType.REFRESH_SCHEDULE, {
      AwsAccountId: '123456789012',
      DataSetId: 'orders-ds',
      Schedule: { ScheduleId: 'nightly', RefreshType: 'FULL_REFRESH' },
    });
    expect(Object.keys(out).sort()).toEqual(['AwsAccountId', 'DataSetId', 'Schedule']);
  });

  it('refuses an input without the id member', () => {
    expect(() =>
      toUpdateInput(ResourceType.DASHBOARD, { AwsAccountId: '123456789012', Name: 'x' }),
    ).toThrow(/Dashboard input has no DashboardId/);
  });

  it('refuses a refresh schedule whose DataSetId is missing, empty or not a string', () => {
    const schedule = { ScheduleId: 'nightly' };
    for (const bad of [undefined, '']) {
      expect(() =>
        toUpdateInput(ResourceType.REFRESH_SCHEDULE, {
          AwsAccountId: '123456789012',
          DataSetId: bad,
          Schedule: schedule,
        }),
      ).toThrow(/RefreshSchedule input has no DataSetId/);
    }
    for (const bad of [123, true, { id: 'x' }, ['x']]) {
      expect(() =>
        toUpdateInput(ResourceType.REFRESH_SCHEDULE, {
          AwsAccountId: '123456789012',
          DataSetId: bad,
          Schedule: schedule,
        }),
      ).toThrow(/RefreshSchedule input DataSetId must be a string/);
    }
  });

  // Each row lists, from the API reference pages of the Create and Update requests, the members both requests accept
  // (the path members aside), written out here and not derived from UPDATE_MEMBERS, so a member missing from the table
  // shows as a member missing from the update body. `onlyCreate` holds members the create request has and the update
  // request does not; they must not survive.
  const ID_MEMBER: Record<string, string> = {
    [ResourceType.DATA_SOURCE]: 'DataSourceId',
    [ResourceType.DATA_SET]: 'DataSetId',
    [ResourceType.ANALYSIS]: 'AnalysisId',
    [ResourceType.DASHBOARD]: 'DashboardId',
    [ResourceType.THEME]: 'ThemeId',
    [ResourceType.TOPIC]: 'TopicId',
    [ResourceType.FOLDER]: 'FolderId',
    [ResourceType.TOPIC_V2]: 'TopicId',
  };
  const SHARED: ReadonlyArray<readonly [ResourceType, readonly string[], readonly string[]]> = [
    [
      ResourceType.DATA_SOURCE,
      ['Name', 'DataSourceParameters', 'Credentials', 'VpcConnectionProperties', 'SslProperties'],
      ['Type', 'Permissions', 'Tags', 'FolderArns'],
    ],
    [
      ResourceType.DATA_SET,
      [
        'Name',
        'PhysicalTableMap',
        'LogicalTableMap',
        'ImportMode',
        'ColumnGroups',
        'FieldFolders',
        'RowLevelPermissionDataSet',
        'RowLevelPermissionTagConfiguration',
        'ColumnLevelPermissionRules',
        'DataSetUsageConfiguration',
        'DatasetParameters',
        'PerformanceConfiguration',
        'DataPrepConfiguration',
        'SemanticModelConfiguration',
      ],
      ['Permissions', 'Tags', 'FolderArns', 'UseAs'],
    ],
    [
      ResourceType.ANALYSIS,
      ['Name', 'Parameters', 'SourceEntity', 'ThemeArn', 'Definition', 'ValidationStrategy'],
      ['Permissions', 'Tags', 'FolderArns'],
    ],
    [
      ResourceType.DASHBOARD,
      [
        'Name',
        'Parameters',
        'SourceEntity',
        'VersionDescription',
        'DashboardPublishOptions',
        'ThemeArn',
        'Definition',
        'ValidationStrategy',
      ],
      ['Permissions', 'Tags', 'FolderArns', 'LinkSharingConfiguration', 'LinkEntities'],
    ],
    [
      ResourceType.THEME,
      ['Name', 'BaseThemeId', 'VersionDescription', 'Configuration'],
      ['Permissions', 'Tags'],
    ],
    [ResourceType.TOPIC, ['Topic', 'CustomInstructions'], ['Tags', 'FolderArns']],
    [
      ResourceType.FOLDER,
      ['Name'],
      ['FolderType', 'ParentFolderArn', 'Permissions', 'Tags', 'SharingModel'],
    ],
    [ResourceType.REFRESH_SCHEDULE, ['Schedule'], []],
    // UpdateTopicV2 also takes PublishOption, which no create request carries, so it is not projected.
    [ResourceType.TOPIC_V2, ['Topic', 'CustomInstructions'], ['Tags', 'FolderArns']],
  ];

  it.each(SHARED)(
    'projection survival, %s: every member the create and update requests share reaches the update body unchanged, and nothing else does',
    (type, shared, onlyCreate) => {
      const create: Record<string, unknown> = { AwsAccountId: '123456789012' };
      if (type === ResourceType.REFRESH_SCHEDULE) create['DataSetId'] = 'orders-ds';
      else create[ID_MEMBER[type]] = 'the-id';
      const expectedIds = Object.keys(create).sort();
      for (const m of shared) create[m] = { member: m };
      for (const m of onlyCreate) create[m] = { member: m };
      const out = toUpdateInput(type, create);
      for (const m of shared) expect(out[m]).toBe(create[m]);
      for (const m of onlyCreate) expect(out).not.toHaveProperty(m);
      expect(Object.keys(out).sort()).toEqual([...expectedIds, ...shared].sort());
    },
  );

  it('types each UPDATE_MEMBERS row against its Update<Type> request, so a member the request does not have fails to compile', () => {
    // @ts-expect-error NoSuchMember is not a member of UpdateDashboardCommandInput
    const stale: UpdateMembers[ResourceType.DASHBOARD] = ['NoSuchMember'];
    expect(stale).toEqual(['NoSuchMember']); // the row exists only to be type-checked; the directive above is the assertion
    const fine: UpdateMembers[ResourceType.DASHBOARD] = ['Name', 'Definition'];
    expect(fine).toHaveLength(2);
  });

  it('lists the documented members per type', () => {
    expect(UPDATE_MEMBERS[ResourceType.DASHBOARD]).toEqual([
      'Name',
      'DashboardPublishOptions',
      'Definition',
      'Parameters',
      'SourceEntity',
      'ThemeArn',
      'ValidationStrategy',
      'VersionDescription',
    ]);
    expect(UPDATE_MEMBERS[ResourceType.FOLDER]).toEqual(['Name']);
  });
});

describe('toPermissionsInput', () => {
  it('turns Permissions into GrantPermissions with the ids', () => {
    expect(toPermissionsInput(ResourceType.DASHBOARD, sales as Record<string, unknown>)).toEqual({
      AwsAccountId: '{{account}}',
      DashboardId: 'sales-dash',
      GrantPermissions: (sales as { Permissions: unknown }).Permissions,
    });
  });

  it('returns null when there are no permissions or the type has none', () => {
    expect(
      toPermissionsInput(ResourceType.DASHBOARD, {
        AwsAccountId: 'a',
        DashboardId: 'd',
        Permissions: [],
      }),
    ).toBeNull();
    expect(
      toPermissionsInput(ResourceType.DASHBOARD, { AwsAccountId: 'a', DashboardId: 'd' }),
    ).toBeNull();
    expect(
      toPermissionsInput(ResourceType.REFRESH_SCHEDULE, {
        AwsAccountId: 'a',
        DataSetId: 'x',
        Schedule: { ScheduleId: 's' },
        Permissions: [{}],
      }),
    ).toBeNull();
  });
});
