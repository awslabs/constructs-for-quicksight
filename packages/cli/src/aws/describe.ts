// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  DescribeAnalysisCommand,
  DescribeDashboardCommand,
  DescribeDataSetCommand,
  DescribeDataSourceCommand,
  DescribeFolderCommand,
  DescribeRefreshScheduleCommand,
  DescribeThemeCommand,
  DescribeTopicCommand,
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
    case ResourceType.FOLDER:
      await client.send(new DescribeFolderCommand({ AwsAccountId: A, FolderId: ids.resourceId }));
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
