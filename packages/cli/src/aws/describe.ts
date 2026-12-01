// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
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
import { ResourceType } from '@cfq/core';
import { refuse } from '../errors';
import { RESOURCE_OPS } from './resourceOps';

export { RESOURCE_OPS };

export const RESOURCE_STATUSES = [
  'CREATION_IN_PROGRESS',
  'CREATION_SUCCESSFUL',
  'CREATION_FAILED',
  'UPDATE_IN_PROGRESS',
  'UPDATE_SUCCESSFUL',
  'UPDATE_FAILED',
  'DELETED',
] as const;
export type ResourceStatus = (typeof RESOURCE_STATUSES)[number];

export interface ResourceError {
  readonly type?: string;
  readonly message?: string;
}
export interface Observed {
  readonly status: ResourceStatus | null;
  readonly versionNumber?: number;
  readonly errors: ResourceError[];
}
export type DescribeResult = { exists: true; observed: Observed } | { exists: false };

export interface ResourceIds {
  readonly accountId: string;
  readonly resourceId: string;
  /** Required for RefreshSchedule, whose API path is `/data-sets/{DataSetId}/refresh-schedules/{ScheduleId}`. */
  readonly dataSetId?: string;
}

export function asResourceStatus(raw: unknown, where: string): ResourceStatus | null {
  if (raw === undefined || raw === null) return null;
  if ((RESOURCE_STATUSES as readonly string[]).includes(raw as string)) {
    return raw as ResourceStatus;
  }
  return refuse(`${where}: unknown resource status "${String(raw)}"`);
}

function errorsOf(list: unknown): ResourceError[] {
  if (!Array.isArray(list)) return [];
  return list.map((e) => ({ type: e?.Type, message: e?.Message }));
}

/** A resource a space holds, as ListSpaceResources reports it: its type and its arn. */
export interface AttachedResource {
  readonly resourceType: string;
  readonly resourceArn: string;
}

/**
 * The resources a space holds now. ListSpaceResources takes the account and the space and no page token, so one call reads them all.
 * Read at the bytes of @aws-sdk/client-quicksight 3.1157.0, dist-types/models/models_4.d.ts: the request type
 * `ListSpaceResourcesRequest` (lines 7782-7793) has `AwsAccountId` and `SpaceId` and nothing else, the response type
 * `ListSpaceResourcesResponse` (lines 7823-7844) has `spaceId`, `spaceArn`, `SpaceResources` and `RequestId` and no `NextToken`, and
 * dist-types/pagination holds no paginator for a space operation. An item is spelled as the SDK spells it, `ResourceType` and
 * `ResourceDetails.resourceArn` (`SpaceResourceSummary`, lines 7798-7819; `SpaceQuickSightResourceDetails`, lines 3409-3428), which is
 * what is read here and what `update-space-resources` writes (`SpaceResourceOperation`, models_5.d.ts lines 5307-5318).
 * A resource the response lists without an arn is left out: it cannot be compared with the arn a template declares.
 */
export async function listSpaceResources(
  client: QuickSightClient,
  accountId: string,
  spaceId: string,
): Promise<AttachedResource[]> {
  const out = await client.send(
    new ListSpaceResourcesCommand({ AwsAccountId: accountId, SpaceId: spaceId }),
  );
  return (out.SpaceResources ?? []).flatMap((r) => {
    const arn = r.ResourceDetails?.resourceArn;
    return typeof r.ResourceType === 'string' && typeof arn === 'string'
      ? [{ resourceType: r.ResourceType, resourceArn: arn }]
      : [];
  });
}

export async function describeResource(
  client: QuickSightClient,
  type: ResourceType,
  ids: ResourceIds,
  versionNumber?: number,
): Promise<DescribeResult> {
  const where = `${type} ${ids.resourceId}`;
  try {
    const observed = await describeRaw(client, type, ids, versionNumber, where);
    return { exists: true, observed };
  } catch (err) {
    if (err instanceof ResourceNotFoundException) return { exists: false };
    throw err;
  }
}

/**
 * The other kind of topic, by resource type. A Topic and a TopicV2 write one arn, `topic/<TopicId>`, so one TopicId names one
 * topic of either kind, while each describe call asks about its own kind only.
 */
const OTHER_TOPIC_KIND: ReadonlyMap<ResourceType, ResourceType> = new Map([
  [ResourceType.TOPIC, ResourceType.TOPIC_V2],
  [ResourceType.TOPIC_V2, ResourceType.TOPIC],
]);

/**
 * For a Topic or a TopicV2 whose own describe call found none: asks the other kind's describe call for the same id, and refuses,
 * naming the clash, when that one finds a topic. Without it the plan creates a topic over an existing topic of the other kind
 * (`create-topic-v2` for the id of a Topic, or the reverse), and the create fails at apply, after the steps before it have
 * changed AWS. Any other type is left alone. A failure of the second call is refused as the check it is, naming the kind asked
 * about and the TopicId before the call that failed, because the reader of a plan for a Topic asked for no TopicV2.
 *
 * The second call needs no permission beyond the first's: the Service Authorization Reference maps both DescribeTopic and
 * DescribeTopicV2 to the one IAM action `quicksight:DescribeTopic`
 * (https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonquicksight.html, "API operations defined by
 * Amazon QuickSight"), so a policy written for Topic covers the check on both sides.
 */
export async function refuseOtherTopicKind(
  client: QuickSightClient,
  type: ResourceType,
  ids: ResourceIds,
  constructPath: string,
): Promise<void> {
  const other = OTHER_TOPIC_KIND.get(type);
  if (other === undefined) return;
  let found: DescribeResult;
  try {
    found = await describeResource(client, other, ids);
  } catch (err) {
    return refuse(
      `${constructPath}: checking that no ${other} holds TopicId "${ids.resourceId}" failed at describe-${RESOURCE_OPS[other].opSuffix}: ${(err as Error).name}: ${(err as Error).message}`,
    );
  }
  if (found.exists) {
    refuse(
      `${constructPath}: no ${type} with TopicId "${ids.resourceId}" exists, but a ${other} with that TopicId does; a Topic and a TopicV2 write one arn, topic/<TopicId>, so choose a new resourceId or keep the construct a ${other}`,
    );
  }
}

async function describeRaw(
  client: QuickSightClient,
  type: ResourceType,
  ids: ResourceIds,
  versionNumber: number | undefined,
  where: string,
): Promise<Observed> {
  const A = ids.accountId;
  switch (type) {
    case ResourceType.DASHBOARD: {
      const out = await client.send(
        new DescribeDashboardCommand({
          AwsAccountId: A,
          DashboardId: ids.resourceId,
          ...(versionNumber ? { VersionNumber: versionNumber } : {}),
        }),
      );
      const v = out.Dashboard?.Version;
      return {
        status: asResourceStatus(v?.Status, where),
        versionNumber: v?.VersionNumber,
        errors: errorsOf(v?.Errors),
      };
    }
    case ResourceType.ANALYSIS: {
      const out = await client.send(
        new DescribeAnalysisCommand({ AwsAccountId: A, AnalysisId: ids.resourceId }),
      );
      return {
        status: asResourceStatus(out.Analysis?.Status, where),
        versionNumber: undefined,
        errors: errorsOf(out.Analysis?.Errors),
      };
    }
    case ResourceType.DATA_SOURCE: {
      const out = await client.send(
        new DescribeDataSourceCommand({ AwsAccountId: A, DataSourceId: ids.resourceId }),
      );
      const e = out.DataSource?.ErrorInfo;
      return {
        status: asResourceStatus(out.DataSource?.Status, where),
        versionNumber: undefined,
        errors: e ? [{ type: e.Type, message: e.Message }] : [],
      };
    }
    case ResourceType.THEME: {
      const out = await client.send(
        new DescribeThemeCommand({
          AwsAccountId: A,
          ThemeId: ids.resourceId,
          ...(versionNumber ? { VersionNumber: versionNumber } : {}),
        }),
      );
      const v = out.Theme?.Version;
      return {
        status: asResourceStatus(v?.Status, where),
        versionNumber: v?.VersionNumber,
        errors: errorsOf(v?.Errors),
      };
    }
    case ResourceType.DATA_SET:
      await client.send(new DescribeDataSetCommand({ AwsAccountId: A, DataSetId: ids.resourceId }));
      return { status: null, versionNumber: undefined, errors: [] };
    case ResourceType.TOPIC:
      await client.send(new DescribeTopicCommand({ AwsAccountId: A, TopicId: ids.resourceId }));
      return { status: null, versionNumber: undefined, errors: [] };
    case ResourceType.TOPIC_V2:
      await client.send(new DescribeTopicV2Command({ AwsAccountId: A, TopicId: ids.resourceId }));
      return { status: null, versionNumber: undefined, errors: [] };
    case ResourceType.FOLDER:
      await client.send(new DescribeFolderCommand({ AwsAccountId: A, FolderId: ids.resourceId }));
      return { status: null, versionNumber: undefined, errors: [] };
    case ResourceType.SPACE:
      await client.send(new DescribeSpaceCommand({ AwsAccountId: A, SpaceId: ids.resourceId }));
      return { status: null, versionNumber: undefined, errors: [] };
    case ResourceType.REFRESH_SCHEDULE: {
      if (!ids.dataSetId) refuse(`${where}: dataSetId is required to describe a refresh schedule`);
      await client.send(
        new DescribeRefreshScheduleCommand({
          AwsAccountId: A,
          DataSetId: ids.dataSetId,
          ScheduleId: ids.resourceId,
        }),
      );
      return { status: null, versionNumber: undefined, errors: [] };
    }
    default:
      // The manifest's resourceType is read from JSON; a value outside the enum is refused by name here, before the planner
      // could read it as an existing resource with nothing observed.
      return refuse(`${where}: unsupported resource type '${String(type)}'`);
  }
}
