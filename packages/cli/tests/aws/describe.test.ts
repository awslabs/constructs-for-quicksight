// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  AccessDeniedException,
  DescribeAnalysisCommand,
  DescribeDashboardCommand,
  DescribeDataSetCommand,
  DescribeDataSourceCommand,
  DescribeFolderCommand,
  DescribeRefreshScheduleCommand,
  DescribeSpaceCommand,
  DescribeThemeCommand,
  DescribeTopicCommand,
  DescribeTopicV2Command,
  ListSpaceResourcesCommand,
  QuickSightClient,
  ResourceNotFoundException,
} from '@aws-sdk/client-quicksight';
import type {
  ExceptionResourceType,
  ListSpaceResourcesCommandOutput,
} from '@aws-sdk/client-quicksight';
import { mockClient } from 'aws-sdk-client-mock';
import { ResourceType } from '@cfq/core';
import {
  describeResource,
  listSpaceResources,
  refuseOtherTopicKind,
  RESOURCE_OPS,
} from '../../src/aws/describe';
import {
  OPERATION_TYPES,
  refuseUnplannable,
  stepNoteOf,
  unplannableText,
  updateNoteOf,
} from '../../src/aws/resourceOps';
import { CliExitError } from '../../src/errors';
import dashboard200 from '../fixtures/responses/describe-dashboard-200.json';
import notFound from '../fixtures/responses/resource-not-found.json';

const qs = mockClient(QuickSightClient);
const client = new QuickSightClient({ region: 'us-east-1' });
const ids = { accountId: '123456789012', resourceId: 'sales-dash' };

function notFoundError(): ResourceNotFoundException {
  return new ResourceNotFoundException({
    $metadata: notFound.$metadata,
    message: notFound.Message,
    ResourceType: notFound.ResourceType as ExceptionResourceType,
  });
}

describe('describeResource', () => {
  beforeEach(() => qs.reset());

  it('reads a dashboard version status and number from the recorded 200', async () => {
    qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
    const r = await describeResource(client, ResourceType.DASHBOARD, ids);
    expect(r).toEqual({
      exists: true,
      observed: { status: 'CREATION_SUCCESSFUL', versionNumber: 3, errors: [] },
    });
    expect(qs.commandCalls(DescribeDashboardCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DashboardId: 'sales-dash',
    });
  });

  it('passes VersionNumber through when given', async () => {
    qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
    await describeResource(client, ResourceType.DASHBOARD, ids, 3);
    expect(qs.commandCalls(DescribeDashboardCommand)[0].args[0].input.VersionNumber).toBe(3);
  });

  it('maps the recorded ResourceNotFoundException to exists: false', async () => {
    qs.on(DescribeDashboardCommand).rejects(notFoundError());
    expect(await describeResource(client, ResourceType.DASHBOARD, ids)).toEqual({ exists: false });
  });

  it('rejects with AccessDeniedException instead of reading it as absent', async () => {
    qs.on(DescribeDashboardCommand).rejects(
      new AccessDeniedException({ $metadata: { httpStatusCode: 401 }, message: 'no' }),
    );
    await expect(describeResource(client, ResourceType.DASHBOARD, ids)).rejects.toBeInstanceOf(
      AccessDeniedException,
    );
  });

  it('collects version errors when the status is a failure', async () => {
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: {
        Version: {
          Status: 'CREATION_FAILED',
          VersionNumber: 4,
          Errors: [{ Type: 'DATA_SET_NOT_FOUND', Message: 'orders-ds missing' }],
        },
      },
    });
    const r = await describeResource(client, ResourceType.DASHBOARD, ids);
    expect(r).toEqual({
      exists: true,
      observed: {
        status: 'CREATION_FAILED',
        versionNumber: 4,
        errors: [{ type: 'DATA_SET_NOT_FOUND', message: 'orders-ds missing' }],
      },
    });
  });

  it('reads Analysis.Status for analyses', async () => {
    qs.on(DescribeAnalysisCommand).resolves({ Analysis: { Status: 'UPDATE_IN_PROGRESS' } });
    const r = await describeResource(client, ResourceType.ANALYSIS, {
      accountId: '123456789012',
      resourceId: 'a1',
    });
    expect(r).toEqual({
      exists: true,
      observed: { status: 'UPDATE_IN_PROGRESS', versionNumber: undefined, errors: [] },
    });
  });

  it('returns a null status for a dataset, which has none', async () => {
    qs.on(DescribeDataSetCommand).resolves({ DataSet: { DataSetId: 'orders-ds' } });
    const r = await describeResource(client, ResourceType.DATA_SET, {
      accountId: '123456789012',
      resourceId: 'orders-ds',
    });
    expect(r).toEqual({
      exists: true,
      observed: { status: null, versionNumber: undefined, errors: [] },
    });
  });

  it('reads Theme.Version.Status and passes VersionNumber through: the applier waits on the exact new theme version', async () => {
    qs.on(DescribeThemeCommand).resolves({
      Theme: { Version: { Status: 'UPDATE_SUCCESSFUL', VersionNumber: 7, Errors: [] } },
    });
    const themeIds = { accountId: '123456789012', resourceId: 'brand' };
    const r = await describeResource(client, ResourceType.THEME, themeIds, 7);
    expect(r).toEqual({
      exists: true,
      observed: { status: 'UPDATE_SUCCESSFUL', versionNumber: 7, errors: [] },
    });
    expect(qs.commandCalls(DescribeThemeCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      ThemeId: 'brand',
      VersionNumber: 7,
    });
    // Without a version the request carries none, and the described version is whatever the API returned.
    qs.reset();
    qs.on(DescribeThemeCommand).resolves({
      Theme: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 1 } },
    });
    const latest = await describeResource(client, ResourceType.THEME, themeIds);
    expect(latest).toEqual({
      exists: true,
      observed: { status: 'CREATION_SUCCESSFUL', versionNumber: 1, errors: [] },
    });
    expect(qs.commandCalls(DescribeThemeCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      ThemeId: 'brand',
    });
  });

  it('maps a data source ErrorInfo to one error on CREATION_FAILED, and to none when absent', async () => {
    qs.on(DescribeDataSourceCommand).resolves({
      DataSource: {
        Status: 'CREATION_FAILED',
        ErrorInfo: { Type: 'ENGINE_VERSION_NOT_SUPPORTED', Message: 'engine too old' },
      },
    });
    const dsIds = { accountId: '123456789012', resourceId: 'warehouse' };
    expect(await describeResource(client, ResourceType.DATA_SOURCE, dsIds)).toEqual({
      exists: true,
      observed: {
        status: 'CREATION_FAILED',
        versionNumber: undefined,
        errors: [{ type: 'ENGINE_VERSION_NOT_SUPPORTED', message: 'engine too old' }],
      },
    });
    expect(qs.commandCalls(DescribeDataSourceCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DataSourceId: 'warehouse',
    });
    qs.reset();
    qs.on(DescribeDataSourceCommand).resolves({ DataSource: { Status: 'CREATION_SUCCESSFUL' } });
    expect(await describeResource(client, ResourceType.DATA_SOURCE, dsIds)).toEqual({
      exists: true,
      observed: { status: 'CREATION_SUCCESSFUL', versionNumber: undefined, errors: [] },
    });
  });

  it('describes a topic and a folder by id with a null status, which neither reports', async () => {
    qs.on(DescribeTopicCommand).resolves({ TopicId: 'sales-topic' });
    qs.on(DescribeFolderCommand).resolves({ Folder: { FolderId: 'shared' } });
    const topic = await describeResource(client, ResourceType.TOPIC, {
      accountId: '123456789012',
      resourceId: 'sales-topic',
    });
    const folder = await describeResource(client, ResourceType.FOLDER, {
      accountId: '123456789012',
      resourceId: 'shared',
    });
    const none = { exists: true, observed: { status: null, versionNumber: undefined, errors: [] } };
    expect(topic).toEqual(none);
    expect(folder).toEqual(none);
    expect(qs.commandCalls(DescribeTopicCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      TopicId: 'sales-topic',
    });
    expect(qs.commandCalls(DescribeFolderCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      FolderId: 'shared',
    });
  });

  it('describes a TopicV2 through DescribeTopicV2 with a null status, and reads a missing one as absent', async () => {
    qs.on(DescribeTopicV2Command).resolves({ TopicId: 'sales-topic-v2' });
    expect(
      await describeResource(client, ResourceType.TOPIC_V2, {
        accountId: '123456789012',
        resourceId: 'sales-topic-v2',
      }),
    ).toEqual({
      exists: true,
      observed: { status: null, versionNumber: undefined, errors: [] },
    });
    expect(qs.commandCalls(DescribeTopicV2Command)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      TopicId: 'sales-topic-v2',
    });
    // The V1 describe is never called for a V2 topic.
    expect(qs.commandCalls(DescribeTopicCommand)).toHaveLength(0);
    qs.reset();
    qs.on(DescribeTopicV2Command).rejects(notFoundError());
    expect(
      await describeResource(client, ResourceType.TOPIC_V2, {
        accountId: '123456789012',
        resourceId: 'sales-topic-v2',
      }),
    ).toEqual({ exists: false });
  });

  describe('refuseOtherTopicKind: a Topic and a TopicV2 write one arn, so one TopicId names one topic of either kind', () => {
    const topicIds = { accountId: '123456789012', resourceId: 'ask-topic' };
    const clash = (own: string, other: string): string =>
      `app/Ask: no ${own} with TopicId "ask-topic" exists, but a ${other} with that TopicId does; a Topic and a TopicV2 write one arn, topic/<TopicId>, so choose a new resourceId or keep the construct a ${other}`;

    it('refuses a TopicV2 whose id names an existing Topic, and a Topic whose id names an existing TopicV2, naming the clash and asking the other kind alone', async () => {
      qs.on(DescribeTopicCommand).resolves({ TopicId: 'ask-topic' });
      const p = refuseOtherTopicKind(client, ResourceType.TOPIC_V2, topicIds, 'app/Ask');
      await expect(p).rejects.toBeInstanceOf(CliExitError);
      await expect(p).rejects.toThrow(clash('TopicV2', 'Topic'));
      expect(qs.commandCalls(DescribeTopicCommand)[0].args[0].input).toEqual({
        AwsAccountId: '123456789012',
        TopicId: 'ask-topic',
      });
      expect(qs.commandCalls(DescribeTopicV2Command)).toHaveLength(0);
      qs.reset();
      qs.on(DescribeTopicV2Command).resolves({ TopicId: 'ask-topic' });
      await expect(
        refuseOtherTopicKind(client, ResourceType.TOPIC, topicIds, 'app/Ask'),
      ).rejects.toThrow(clash('Topic', 'TopicV2'));
      expect(qs.commandCalls(DescribeTopicCommand)).toHaveLength(0);
    });

    it('passes when the other kind is absent too, and leaves every other type alone with no call', async () => {
      qs.on(DescribeTopicCommand).rejects(notFoundError());
      qs.on(DescribeTopicV2Command).rejects(notFoundError());
      await expect(
        refuseOtherTopicKind(client, ResourceType.TOPIC_V2, topicIds, 'app/Ask'),
      ).resolves.toBeUndefined();
      await expect(
        refuseOtherTopicKind(client, ResourceType.TOPIC, topicIds, 'app/Ask'),
      ).resolves.toBeUndefined();
      const before = qs.calls().length;
      for (const type of [ResourceType.DATA_SET, ResourceType.DASHBOARD, ResourceType.FOLDER]) {
        await expect(
          refuseOtherTopicKind(client, type, topicIds, 'app/Other'),
        ).resolves.toBeUndefined();
      }
      expect(qs.calls()).toHaveLength(before);
    });

    it("refuses a failure of the other kind's describe call as the check it is, naming the kind and the TopicId before the call that failed, in both directions", async () => {
      const denied = () =>
        new AccessDeniedException({ $metadata: { httpStatusCode: 401 }, message: 'no' });
      qs.on(DescribeTopicCommand).rejects(denied());
      const fromTopicV2 = refuseOtherTopicKind(client, ResourceType.TOPIC_V2, topicIds, 'app/Ask');
      await expect(fromTopicV2).rejects.toBeInstanceOf(CliExitError);
      await expect(fromTopicV2).rejects.toThrow(
        'app/Ask: checking that no Topic holds TopicId "ask-topic" failed at describe-topic: AccessDeniedException: no',
      );
      // The V1 direction: a Topic construct asks DescribeTopicV2, and its failure names the TopicV2 check the same way.
      qs.reset();
      qs.on(DescribeTopicV2Command).rejects(denied());
      const fromTopic = refuseOtherTopicKind(client, ResourceType.TOPIC, topicIds, 'app/Ask');
      await expect(fromTopic).rejects.toBeInstanceOf(CliExitError);
      await expect(fromTopic).rejects.toThrow(
        'app/Ask: checking that no TopicV2 holds TopicId "ask-topic" failed at describe-topic-v2: AccessDeniedException: no',
      );
      expect(qs.commandCalls(DescribeTopicCommand)).toHaveLength(0);
    });
  });

  it('declares an update note for the one row that has something to say, found by the whole operation name and for the update step alone', () => {
    const note = 'PublishOption is not sent; whether the update is published is not measured';
    expect(RESOURCE_OPS[ResourceType.TOPIC_V2].updateNote).toBe(note);
    expect(updateNoteOf('update-topic-v2')).toBe(note);
    // The create, the grant and every other type's update carry none, and neither does a name no row declares.
    for (const operation of [
      'create-topic-v2',
      'update-topic-permissions-v2',
      'update-topic',
      'update-topic-permissions',
      'update-dashboard',
      'update-dashboard-published-version',
      'update-topic-v2-draft',
    ]) {
      expect(updateNoteOf(operation)).toBeUndefined();
    }
    for (const [type, ops] of Object.entries(RESOURCE_OPS)) {
      expect(ops.updateNote === undefined).toBe(type !== ResourceType.TOPIC_V2);
    }
  });

  it('withholds the update note only from a step whose own body carries the member the note says is not sent', () => {
    const note = 'PublishOption is not sent; whether the update is published is not measured';
    const body = { AwsAccountId: '123456789012', TopicId: 'ask' };
    expect(stepNoteOf('update-topic-v2', body)).toBe(note);
    expect(stepNoteOf('update-topic-v2', { ...body, PublishOption: 'PUBLISH' })).toBeUndefined();
    expect(stepNoteOf('update-topic-v2', { ...body, PublishOption: 'DRAFT' })).toBeUndefined();
    // A step with no body sends nothing, and the publish step, whose body is null, has no note to give.
    expect(stepNoteOf('update-topic-v2', null)).toBe(note);
    expect(stepNoteOf('update-dashboard-published-version', null)).toBeUndefined();
    // Another type's update has no note whatever its body holds.
    expect(stepNoteOf('update-topic', { ...body, PublishOption: 'PUBLISH' })).toBeUndefined();
  });

  it('describes a Space through DescribeSpace with a null status, and reads a missing one as absent', async () => {
    qs.on(DescribeSpaceCommand).resolves({});
    expect(
      await describeResource(client, ResourceType.SPACE, {
        accountId: '123456789012',
        resourceId: 'sales-hub',
      }),
    ).toEqual({
      exists: true,
      observed: { status: null, versionNumber: undefined, errors: [] },
    });
    expect(qs.commandCalls(DescribeSpaceCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      SpaceId: 'sales-hub',
    });
    qs.reset();
    qs.on(DescribeSpaceCommand).rejects(notFoundError());
    expect(
      await describeResource(client, ResourceType.SPACE, {
        accountId: '123456789012',
        resourceId: 'sales-hub',
      }),
    ).toEqual({ exists: false });
  });

  it('lists what a Space holds through ListSpaceResources, one call with the account and the space, as type and arn pairs, and leaves out one the response lists without an arn', async () => {
    const orders = 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders';
    const docs = 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/docs';
    qs.on(ListSpaceResourcesCommand).resolves({
      spaceId: 'sales-hub',
      SpaceResources: [
        {
          ResourceType: 'DATA_SET',
          ResourceDetails: { resourceArn: orders },
          ResourceName: 'Orders',
        },
        { ResourceType: 'KNOWLEDGE_BASE', ResourceDetails: { resourceArn: docs } },
        // A member of the union this build does not know has no arn to compare.
        { ResourceType: 'TOPIC', ResourceDetails: { $unknown: ['other', 'x'] } },
        { ResourceType: 'DASHBOARD', ResourceDetails: undefined },
      ],
    });
    expect(await listSpaceResources(client, '123456789012', 'sales-hub')).toEqual([
      { resourceType: 'DATA_SET', resourceArn: orders },
      { resourceType: 'KNOWLEDGE_BASE', resourceArn: docs },
    ]);
    expect(qs.commandCalls(ListSpaceResourcesCommand)).toHaveLength(1);
    expect(qs.commandCalls(ListSpaceResourcesCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      SpaceId: 'sales-hub',
    });
    // An empty space, and a response with no list at all, hold nothing.
    qs.reset();
    qs.on(ListSpaceResourcesCommand).resolves({ spaceId: 'sales-hub', SpaceResources: [] });
    expect(await listSpaceResources(client, '123456789012', 'sales-hub')).toEqual([]);
    qs.reset();
    qs.on(ListSpaceResourcesCommand).resolves({ spaceId: 'sales-hub' });
    expect(await listSpaceResources(client, '123456789012', 'sales-hub')).toEqual([]);
  });

  it('reads the SDK members the pinned @aws-sdk/client-quicksight spells for a ListSpaceResources item, ResourceType and ResourceDetails.resourceArn, and the list under SpaceResources', async () => {
    // Typed against the SDK's own output, so a member the SDK does not have (a lower-case `resourceType`, a `SpaceResource`) fails
    // to compile here: the response type has SpaceResources of SpaceResourceSummary, whose members are ResourceType and
    // ResourceDetails, a union whose one member is `resourceArn` (models_4.d.ts 7798-7819, 7823-7844, 3409-3428).
    const response: Omit<ListSpaceResourcesCommandOutput, '$metadata'> = {
      spaceId: 'sales-hub',
      SpaceResources: [
        {
          ResourceType: 'TOPIC',
          ResourceDetails: { resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:topic/ask' },
        },
      ],
    };
    qs.on(ListSpaceResourcesCommand).resolves(response);
    expect(await listSpaceResources(client, '123456789012', 'sales-hub')).toEqual([
      { resourceType: 'TOPIC', resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:topic/ask' },
    ]);
    // The SDK's response type has no page token, so the type of one is a key the output does not have. When a later SDK adds one,
    // this directive is unused and the type-check of the tests fails, which is the signal that this reader has to follow it.
    // @ts-expect-error NextToken is not a member of ListSpaceResourcesCommandOutput
    const token: ListSpaceResourcesCommandOutput['NextToken'] = undefined;
    expect(token).toBeUndefined();
  });

  it('lets a ListSpaceResources failure through to the caller, which names it', async () => {
    qs.on(ListSpaceResourcesCommand).rejects(new Error('denied'));
    await expect(listSpaceResources(client, '123456789012', 'sales-hub')).rejects.toThrow('denied');
  });

  it('maps ResourceNotFoundException to exists: false for a type other than Dashboard', async () => {
    qs.on(DescribeDataSourceCommand).rejects(notFoundError());
    qs.on(DescribeTopicCommand).rejects(notFoundError());
    expect(
      await describeResource(client, ResourceType.DATA_SOURCE, {
        accountId: '123456789012',
        resourceId: 'warehouse',
      }),
    ).toEqual({ exists: false });
    expect(
      await describeResource(client, ResourceType.TOPIC, {
        accountId: '123456789012',
        resourceId: 'sales-topic',
      }),
    ).toEqual({ exists: false });
  });

  it('refuses a resource type outside the enum by name, before any call, instead of reporting it as present', async () => {
    const p = describeResource(client, 'Widget' as unknown as ResourceType, ids);
    await expect(p).rejects.toBeInstanceOf(CliExitError);
    await expect(p).rejects.toThrow("Widget sales-dash: unsupported resource type 'Widget'");
    expect(qs.calls()).toHaveLength(0);
  });

  it('refuses to describe a Flow, before any call: cfq holds no FlowId to ask about', async () => {
    // The service assigns a flow's id when CreateFlow answers, so no resource id cfq holds names a flow. The type is outside the
    // describe table on purpose; a describe for it would be a deliberate change, with the plan that needs it.
    const p = describeResource(client, ResourceType.FLOW, ids);
    await expect(p).rejects.toBeInstanceOf(CliExitError);
    await expect(p).rejects.toThrow("Flow sales-dash: unsupported resource type 'Flow'");
    expect(qs.calls()).toHaveLength(0);
  });

  it('refuses a status string outside the documented set', async () => {
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: { Version: { Status: 'SOMETHING_NEW' as never } },
    });
    await expect(describeResource(client, ResourceType.DASHBOARD, ids)).rejects.toThrow(
      /unknown resource status "SOMETHING_NEW"/,
    );
  });

  it('needs a dataSetId for a refresh schedule and sends both ids', async () => {
    qs.on(DescribeRefreshScheduleCommand).resolves({
      RefreshSchedule: { ScheduleId: 'nightly' } as never,
    });
    await expect(
      describeResource(client, ResourceType.REFRESH_SCHEDULE, {
        accountId: '123456789012',
        resourceId: 'nightly',
      }),
    ).rejects.toThrow(/RefreshSchedule nightly: dataSetId is required/);
    await describeResource(client, ResourceType.REFRESH_SCHEDULE, {
      accountId: '123456789012',
      resourceId: 'nightly',
      dataSetId: 'orders-ds',
    });
    expect(qs.commandCalls(DescribeRefreshScheduleCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DataSetId: 'orders-ds',
      ScheduleId: 'nightly',
    });
  });

  it('has one ops row per ResourceType with the plan.json operation names', () => {
    expect(Object.keys(RESOURCE_OPS).sort()).toEqual([
      'Analysis',
      'Dashboard',
      'DataSet',
      'DataSource',
      'Flow',
      'Folder',
      'RefreshSchedule',
      'Space',
      'Theme',
      'Topic',
      'TopicV2',
    ]);
    expect(RESOURCE_OPS[ResourceType.DATA_SET]).toMatchObject({
      opSuffix: 'data-set',
      create: 'create-data-set',
      update: 'update-data-set',
      permissions: 'update-data-set-permissions',
    });
    expect(RESOURCE_OPS[ResourceType.REFRESH_SCHEDULE].permissions).toBeUndefined();
    expect(RESOURCE_OPS[ResourceType.TOPIC]).toMatchObject({
      permissions: 'update-topic-permissions',
      createAcceptsPermissions: false,
    });
    expect(RESOURCE_OPS[ResourceType.TOPIC_V2]).toMatchObject({
      opSuffix: 'topic-v2',
      create: 'create-topic-v2',
      update: 'update-topic-v2',
      // The AWS CLI's name for UpdateTopicPermissionsV2, not the suffix form the other rows derive: the runbook `cfq plan
      // --emit-inputs` writes runs it as `aws quicksight <operation>`.
      permissions: 'update-topic-permissions-v2',
      idMember: 'TopicId',
      createAcceptsPermissions: false,
    });
    expect(RESOURCE_OPS[ResourceType.SPACE]).toMatchObject({
      opSuffix: 'space',
      create: 'create-space',
      update: 'update-space',
      permissions: 'update-space-permissions',
      // The AWS CLI's own name for UpdateSpaceResources, written out and not derived, so a rename of the suffix shows here.
      resources: 'update-space-resources',
      idMember: 'SpaceId',
      tracksStatus: false,
      versioned: false,
      createAcceptsPermissions: false,
    });
    // A Space is the one type with a request that attaches resources after its create.
    expect(
      Object.entries(RESOURCE_OPS)
        .filter(([, ops]) => ops.resources !== undefined)
        .map(([type]) => type),
    ).toEqual(['Space']);
    // The id member is the one the service's own requests take; no request cfq synthesizes holds it for a flow, so a flow is not plannable.
    expect(RESOURCE_OPS[ResourceType.FLOW]).toMatchObject({
      opSuffix: 'flow',
      create: 'create-flow',
      update: 'update-flow',
      permissions: 'update-flow-permissions',
      idMember: 'FlowId',
      tracksStatus: false,
      versioned: false,
      createAcceptsPermissions: true,
      plannable: false,
    });
    expect(RESOURCE_OPS[ResourceType.DASHBOARD].createAcceptsPermissions).toBe(true);
  });

  it('declares each of the 34 operation names once, written out here and not derived: a row with a grant has three, a space four, the refresh schedule two, and the dashboard publish step one', () => {
    // Sorted by name as strings. `update-topic-permissions-v2` (TopicV2) sits beside `update-topic-permissions` (Topic), and the
    // table maps each whole: a name extended by another is never read as the one it extends.
    const declared = [...OPERATION_TYPES.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
    expect(declared).toEqual([
      ['create-analysis', ResourceType.ANALYSIS],
      ['create-dashboard', ResourceType.DASHBOARD],
      ['create-data-set', ResourceType.DATA_SET],
      ['create-data-source', ResourceType.DATA_SOURCE],
      ['create-flow', ResourceType.FLOW],
      ['create-folder', ResourceType.FOLDER],
      ['create-refresh-schedule', ResourceType.REFRESH_SCHEDULE],
      ['create-space', ResourceType.SPACE],
      ['create-theme', ResourceType.THEME],
      ['create-topic', ResourceType.TOPIC],
      ['create-topic-v2', ResourceType.TOPIC_V2],
      ['update-analysis', ResourceType.ANALYSIS],
      ['update-analysis-permissions', ResourceType.ANALYSIS],
      ['update-dashboard', ResourceType.DASHBOARD],
      ['update-dashboard-permissions', ResourceType.DASHBOARD],
      ['update-dashboard-published-version', ResourceType.DASHBOARD],
      ['update-data-set', ResourceType.DATA_SET],
      ['update-data-set-permissions', ResourceType.DATA_SET],
      ['update-data-source', ResourceType.DATA_SOURCE],
      ['update-data-source-permissions', ResourceType.DATA_SOURCE],
      ['update-flow', ResourceType.FLOW],
      ['update-flow-permissions', ResourceType.FLOW],
      ['update-folder', ResourceType.FOLDER],
      ['update-folder-permissions', ResourceType.FOLDER],
      ['update-refresh-schedule', ResourceType.REFRESH_SCHEDULE],
      ['update-space', ResourceType.SPACE],
      ['update-space-permissions', ResourceType.SPACE],
      ['update-space-resources', ResourceType.SPACE],
      ['update-theme', ResourceType.THEME],
      ['update-theme-permissions', ResourceType.THEME],
      ['update-topic', ResourceType.TOPIC],
      ['update-topic-permissions', ResourceType.TOPIC],
      ['update-topic-permissions-v2', ResourceType.TOPIC_V2],
      ['update-topic-v2', ResourceType.TOPIC_V2],
    ]);
    // The table is built from the rows: every create, update, permissions and resources name a row carries is in it, for its own type.
    for (const [type, ops] of Object.entries(RESOURCE_OPS)) {
      for (const name of [
        ops.create,
        ops.update,
        ...(ops.permissions ? [ops.permissions] : []),
        ...(ops.resources ? [ops.resources] : []),
      ]) {
        expect(OPERATION_TYPES.get(name)).toBe(type);
      }
    }
  });

  it('marks every type plannable but a flow, and says why in the one sentence every refusal of a flow carries', () => {
    const types = Object.keys(RESOURCE_OPS) as ResourceType[];
    expect(types.filter((type) => !RESOURCE_OPS[type].plannable)).toEqual([ResourceType.FLOW]);
    expect(types.filter((type) => RESOURCE_OPS[type].plannable)).toContain(ResourceType.DASHBOARD);
    expect(unplannableText(ResourceType.FLOW)).toBe(
      'Flow is not planned or applied by cfq: the service assigns a flow its FlowId when CreateFlow answers, so cfq cannot tell an existing flow from a new one and a plan would create another flow on every apply; create the flow with CreateFlow or deploy its template, and keep it out of the app cfq plans',
    );
    // The refusal names its place first when it is given one, and is the sentence alone when it is not; a plannable type passes.
    expect(() => refuseUnplannable(ResourceType.FLOW, 'app/Onboarding')).toThrow(
      `app/Onboarding: ${unplannableText(ResourceType.FLOW)}`,
    );
    expect(() => refuseUnplannable(ResourceType.FLOW)).toThrow(unplannableText(ResourceType.FLOW));
    expect(() => refuseUnplannable(ResourceType.DASHBOARD, 'app/Sales')).not.toThrow();
  });
});
