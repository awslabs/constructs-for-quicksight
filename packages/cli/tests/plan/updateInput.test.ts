// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '@cfq/core';
import { resolvePlaceholders } from '../../src/placeholders';
import {
  resourceIdOf,
  toPermissionsInput,
  toResourcesInput,
  toUpdateInput,
  unsentTagKeys,
  UPDATE_MEMBERS,
  withoutAttached,
} from '../../src/plan/updateInput';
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

  it('refuses a flow input by its type, whatever it holds: the service assigns the FlowId, so a FlowId in the input changes nothing', () => {
    const refusal =
      /^Flow is not planned or applied by cfq: the service assigns a flow its FlowId when CreateFlow answers/;
    const bodies = [
      { AwsAccountId: '123456789012', Name: 'Onboarding', FlowDefinition: { nodes: [] } },
      {
        AwsAccountId: '123456789012',
        FlowId: 'a-flow-id',
        Name: 'Onboarding',
        FlowDefinition: { nodes: [] },
      },
    ];
    for (const create of bodies) {
      expect(() => toUpdateInput(ResourceType.FLOW, create)).toThrow(refusal);
      expect(() => resourceIdOf(ResourceType.FLOW, create)).toThrow(refusal);
      // A grant for no flow is refused the same way, not planned.
      expect(() =>
        toPermissionsInput(ResourceType.FLOW, {
          ...create,
          Permissions: [{ Principal: 'p', Actions: ['quicksight:DescribeFlow'] }],
        }),
      ).toThrow(refusal);
    }
    // Control: a type whose id the caller holds is refused for the missing id alone, with no reason added.
    expect(() => toUpdateInput(ResourceType.DASHBOARD, { AwsAccountId: 'a', Name: 'x' })).toThrow(
      /^Dashboard input has no DashboardId$/,
    );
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
  // shows as a member missing from the update body. `onlyCreate` holds the members the update body must drop: those only the
  // create request takes, and, for a Space, the template members (`Resources`, `Permissions`, `Tags`) that neither request
  // takes; they must not survive.
  const ID_MEMBER: Record<string, string> = {
    [ResourceType.DATA_SOURCE]: 'DataSourceId',
    [ResourceType.DATA_SET]: 'DataSetId',
    [ResourceType.ANALYSIS]: 'AnalysisId',
    [ResourceType.DASHBOARD]: 'DashboardId',
    [ResourceType.THEME]: 'ThemeId',
    [ResourceType.TOPIC]: 'TopicId',
    [ResourceType.FOLDER]: 'FolderId',
    [ResourceType.TOPIC_V2]: 'TopicId',
    [ResourceType.SPACE]: 'SpaceId',
    // A flow has no row: it is not plannable, so no input of that type is projected (the test above refuses it).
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
    // CreateSpace and UpdateSpace both take Name and Description. Neither takes the members the template carries, so an input
    // handed in with them does not carry them into the update.
    [ResourceType.SPACE, ['Name', 'Description'], ['Resources', 'Permissions', 'Tags']],
    // A flow has no row for the same reason: no input of that type is projected. Its UPDATE_MEMBERS entry stays, typed against
    // UpdateFlow, and is listed below.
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
    expect(UPDATE_MEMBERS[ResourceType.FLOW]).toEqual(['Name', 'Description', 'FlowDefinition']);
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

describe('the requests a Space has beyond its create request', () => {
  const where = 'app%2FHub.template.json';
  const create = { AwsAccountId: '123456789012', SpaceId: 'hub', Name: 'Hub' };
  const orders = 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders';
  const docs = 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/docs';
  /** A per-resource template file as the synthesizer writes it: one resource, under its logical id. */
  const template = (properties: Record<string, unknown>): Record<string, unknown> => ({
    Resources: { Hub: { Type: 'AWS::QuickSight::Space', Properties: properties } },
  });
  const at = (arn: string, type: string) => ({ ResourceArn: arn, ResourceType: type });
  const add = (arn: string, type: string) => ({
    ResourceType: type,
    ResourceDetails: { resourceArn: arn },
  });

  describe('toResourcesInput', () => {
    it('builds the UpdateSpaceResources request from the template: the ids of the create request and AddResources, in the order listed, and no RemoveResources', () => {
      const out = toResourcesInput(
        ResourceType.SPACE,
        create,
        template({ Name: 'Hub', Resources: [at(orders, 'DATA_SET'), at(docs, 'KNOWLEDGE_BASE')] }),
        where,
      );
      expect(out).toEqual({
        AwsAccountId: '123456789012',
        SpaceId: 'hub',
        AddResources: [add(orders, 'DATA_SET'), add(docs, 'KNOWLEDGE_BASE')],
      });
      expect(out).not.toHaveProperty('RemoveResources');
    });

    it('returns the arns as the template wrote them, placeholders included, for the plan to resolve', () => {
      const placeholder = 'arn:aws:quicksight:{{region}}:{{account}}:dataset/orders';
      expect(
        toResourcesInput(
          ResourceType.SPACE,
          create,
          template({ Resources: [at(placeholder, 'DATA_SET')] }),
          where,
        ),
      ).toMatchObject({ AddResources: [add(placeholder, 'DATA_SET')] });
    });

    it('adds a resource listed twice once, at the place of its first listing, and keeps a type-and-arn pair that differs', () => {
      const out = toResourcesInput(
        ResourceType.SPACE,
        create,
        template({
          Resources: [
            at(orders, 'DATA_SET'),
            at(docs, 'KNOWLEDGE_BASE'),
            at(orders, 'DATA_SET'),
            at(orders, 'TOPIC'),
          ],
        }),
        where,
      );
      expect(out?.AddResources).toEqual([
        add(orders, 'DATA_SET'),
        add(docs, 'KNOWLEDGE_BASE'),
        add(orders, 'TOPIC'),
      ]);
    });

    it('returns null when the one resource of the template declares nothing to add, and for every type that has no such request', () => {
      for (const t of [template({ Name: 'Hub' }), template({ Name: 'Hub', Resources: [] })]) {
        expect(toResourcesInput(ResourceType.SPACE, create, t, where)).toBeNull();
      }
      // The same template for a type with no resources request: nothing is built from it, whatever its shape (a type with no such
      // request does not read the file, so a shape that is refused for a Space is not for them).
      const withResources = template({ Resources: [at(orders, 'DATA_SET')] });
      for (const type of [ResourceType.TOPIC_V2, ResourceType.TOPIC, ResourceType.DASHBOARD]) {
        expect(toResourcesInput(type, create, withResources, where)).toBeNull();
        expect(toResourcesInput(type, create, { Resources: {} }, where)).toBeNull();
      }
    });

    // One resource that attaches resources, and a second that would too. A template joined from two files holds both, and neither
    // is "the" space.
    const resourceWith = (arn: string, type: string) => ({
      Type: 'AWS::QuickSight::Space',
      Properties: { Resources: [at(arn, type)] },
    });
    const wrongShapes: Array<[string, Record<string, unknown>, string]> = [
      ['no Resources member', {}, 'expected one resource under Resources, found 0'],
      ['an empty Resources', { Resources: {} }, 'expected one resource under Resources, found 0'],
      [
        'a Resources that is an empty list',
        { Resources: [] },
        'expected one resource under Resources, found 0',
      ],
      // The empty list above cannot tell a list from a map: `Object.values([])` is empty either way. A list of one valid space
      // can: a reader that took the list for a map would find one resource under the key "0" and attach its resources.
      [
        'a Resources that is a list of one valid space',
        { Resources: [resourceWith(orders, 'DATA_SET')] },
        'expected one resource under Resources, found 0',
      ],
      [
        'two resources with no Properties',
        { Resources: { A: {}, B: {} } },
        'expected one resource under Resources, found 2',
      ],
      [
        'two resources that both attach resources',
        {
          Resources: {
            Hub: resourceWith(orders, 'DATA_SET'),
            Other: resourceWith(docs, 'KNOWLEDGE_BASE'),
          },
        },
        'expected one resource under Resources, found 2',
      ],
      [
        'one resource with no Properties',
        { Resources: { Hub: { Type: 'AWS::QuickSight::Space' } } },
        'the resource under Resources has no Properties object',
      ],
      [
        'one resource whose Properties is a list',
        { Resources: { Hub: { Type: 'AWS::QuickSight::Space', Properties: [] } } },
        'the resource under Resources has no Properties object',
      ],
      // The count is one and the Properties is an object, so only the Type tells these from a space. A resource of another type has
      // no `Resources` member to read, and without the Type check it plans "nothing to attach" and exits 0.
      [
        'one resource of another type, with no Resources member',
        { Resources: { Hub: { Type: 'AWS::QuickSight::Topic', Properties: { Name: 'Hub' } } } },
        'the resource under Resources is not an AWS::QuickSight::Space: its Type is "AWS::QuickSight::Topic"',
      ],
      [
        'one resource of another type, whose Properties declare Resources too',
        {
          Resources: {
            Hub: { ...resourceWith(orders, 'DATA_SET'), Type: 'AWS::QuickSight::Topic' },
          },
        },
        'the resource under Resources is not an AWS::QuickSight::Space: its Type is "AWS::QuickSight::Topic"',
      ],
      [
        'one resource with no Type',
        { Resources: { Hub: { Properties: { Name: 'Hub' } } } },
        'the resource under Resources is not an AWS::QuickSight::Space: it has no string Type',
      ],
      [
        'one resource whose Type is not a string',
        { Resources: { Hub: { Type: 7, Properties: { Name: 'Hub' } } } },
        'the resource under Resources is not an AWS::QuickSight::Space: it has no string Type',
      ],
    ];

    it.each(wrongShapes)(
      'refuses a template with %s, naming the file and what it holds, because it would otherwise read as a space with nothing to attach',
      (_label, shape, tail) => {
        expect(() => toResourcesInput(ResourceType.SPACE, create, shape, where)).toThrow(
          `${where}: ${tail}`,
        );
      },
    );

    it('reads the one resource of a template whatever its logical id, and refuses the two-resource shape above only for its count', () => {
      for (const logicalId of ['Hub', 'AnythingElse']) {
        expect(
          toResourcesInput(
            ResourceType.SPACE,
            create,
            { Resources: { [logicalId]: resourceWith(orders, 'DATA_SET') } },
            where,
          ),
        ).toMatchObject({ AddResources: [add(orders, 'DATA_SET')] });
      }
    });

    it('refuses a Resources that is no array or an entry without a string ResourceType and ResourceArn, naming the file and the entry', () => {
      expect(() =>
        toResourcesInput(ResourceType.SPACE, create, template({ Resources: 'orders' }), where),
      ).toThrow(`${where}: Properties.Resources must be an array`);
      // A null is not an absent member: it is refused as a Resources that is no array, where an absent one has nothing to attach.
      expect(() =>
        toResourcesInput(ResourceType.SPACE, create, template({ Resources: null }), where),
      ).toThrow(`${where}: Properties.Resources must be an array`);
      const bad: unknown[] = [
        null,
        'orders',
        [],
        {},
        { ResourceArn: orders },
        { ResourceType: 'DATA_SET' },
        { ResourceArn: 7, ResourceType: 'DATA_SET' },
      ];
      for (const entry of bad) {
        expect(() =>
          toResourcesInput(
            ResourceType.SPACE,
            create,
            template({ Resources: [at(docs, 'KNOWLEDGE_BASE'), entry] }),
            where,
          ),
        ).toThrow(
          `${where}: Properties.Resources[1] must carry a string ResourceType and a string ResourceArn`,
        );
      }
    });

    it('needs the id of the create request, as every derived request does', () => {
      expect(() =>
        toResourcesInput(
          ResourceType.SPACE,
          { AwsAccountId: '123456789012' },
          template({ Resources: [at(orders, 'DATA_SET')] }),
          where,
        ),
      ).toThrow('Space input has no SpaceId');
    });
  });

  describe('withoutAttached', () => {
    const input = {
      AwsAccountId: '123456789012',
      SpaceId: 'hub',
      AddResources: [add(orders, 'DATA_SET'), add(docs, 'KNOWLEDGE_BASE')],
    };

    it('leaves out the resources the space holds, matched by type and arn, and keeps the ids and the order', () => {
      expect(
        withoutAttached(input, [{ resourceType: 'KNOWLEDGE_BASE', resourceArn: docs }]),
      ).toEqual({ ...input, AddResources: [add(orders, 'DATA_SET')] });
    });

    it('keeps everything when the space holds none, and a resource it holds under another type or another arn', () => {
      expect(withoutAttached(input, [])).toEqual(input);
      expect(
        withoutAttached(input, [
          { resourceType: 'TOPIC', resourceArn: orders },
          { resourceType: 'DATA_SET', resourceArn: `${orders}-2` },
        ]),
      ).toEqual(input);
    });

    it('returns null when the space holds all of them, so there is no step', () => {
      expect(
        withoutAttached(input, [
          { resourceType: 'DATA_SET', resourceArn: orders },
          { resourceType: 'KNOWLEDGE_BASE', resourceArn: docs },
          { resourceType: 'DASHBOARD', resourceArn: 'arn:aws:quicksight:us-east-1:1:dashboard/x' },
        ]),
      ).toBeNull();
    });

    it('refuses a request with no AddResources array, naming where, and does not read it as a space with nothing missing', () => {
      const where = 'app/Hub: the update-space-resources request';
      const ids = { AwsAccountId: '123456789012', SpaceId: 'hub' };
      for (const bad of [ids, { ...ids, AddResources: 'orders' }, { ...ids, AddResources: null }]) {
        expect(() => withoutAttached(bad, [], where)).toThrow(
          `${where}: AddResources must be an array of the resources to add`,
        );
      }
      // An empty list is a request with nothing to add, which is a space with nothing missing.
      expect(withoutAttached({ ...ids, AddResources: [] }, [], where)).toBeNull();
    });
  });

  describe('unsentTagKeys', () => {
    const tags = [
      { Key: 'team', Value: 'bi' },
      { Key: 'stage', Value: '' },
    ];

    it('lists the keys of the tags a Space template declares, in order, an empty value included', () => {
      expect(unsentTagKeys(ResourceType.SPACE, template({ Name: 'Hub', Tags: tags }))).toEqual([
        'team',
        'stage',
      ]);
    });

    it('is empty for a Space with no tags, for a template of another shape, and for every other type, whose create request carries them', () => {
      expect(unsentTagKeys(ResourceType.SPACE, template({ Name: 'Hub' }))).toEqual([]);
      expect(unsentTagKeys(ResourceType.SPACE, template({ Tags: [] }))).toEqual([]);
      expect(unsentTagKeys(ResourceType.SPACE, template({ Tags: 'team' }))).toEqual([]);
      expect(unsentTagKeys(ResourceType.SPACE, {})).toEqual([]);
      for (const type of [ResourceType.TOPIC_V2, ResourceType.FOLDER, ResourceType.DASHBOARD]) {
        expect(unsentTagKeys(type, template({ Tags: tags }))).toEqual([]);
      }
    });
  });
});
