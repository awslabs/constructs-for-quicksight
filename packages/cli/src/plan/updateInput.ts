// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type {
  UpdateAnalysisCommandInput,
  UpdateDashboardCommandInput,
  UpdateDataSetCommandInput,
  UpdateDataSourceCommandInput,
  UpdateFolderCommandInput,
  UpdateRefreshScheduleCommandInput,
  UpdateThemeCommandInput,
  UpdateTopicCommandInput,
  UpdateTopicV2CommandInput,
} from '@aws-sdk/client-quicksight';
import { ResourceType } from '@cfq/core';
import { RESOURCE_OPS } from '../aws/resourceOps';
import { refuse } from '../errors';

/**
 * The members of one Update* operation's request, each row typed against the SDK's input for that operation, so a
 * member the request does not have, from a misspelling or an SDK rename, fails to compile instead of being dropped
 * from every update body.
 */
export interface UpdateMembers {
  readonly [ResourceType.DATA_SOURCE]: readonly (keyof UpdateDataSourceCommandInput)[];
  readonly [ResourceType.DATA_SET]: readonly (keyof UpdateDataSetCommandInput)[];
  readonly [ResourceType.ANALYSIS]: readonly (keyof UpdateAnalysisCommandInput)[];
  readonly [ResourceType.DASHBOARD]: readonly (keyof UpdateDashboardCommandInput)[];
  readonly [ResourceType.THEME]: readonly (keyof UpdateThemeCommandInput)[];
  readonly [ResourceType.TOPIC]: readonly (keyof UpdateTopicCommandInput)[];
  readonly [ResourceType.FOLDER]: readonly (keyof UpdateFolderCommandInput)[];
  readonly [ResourceType.REFRESH_SCHEDULE]: readonly (keyof UpdateRefreshScheduleCommandInput)[];
  readonly [ResourceType.TOPIC_V2]: readonly (keyof UpdateTopicV2CommandInput)[];
}

/**
 * Body members each Update* operation accepts, copied from the API reference pages
 * (UpdateDataSource, UpdateDataSet, UpdateAnalysis, UpdateDashboard, UpdateTheme,
 * UpdateTopic, UpdateFolder, UpdateRefreshSchedule, UpdateTopicV2). Path parameters
 * (AwsAccountId and the id) are handled separately. UpdateTopicV2 also takes a PublishOption
 * that no create request carries, so it is not projected.
 */
export const UPDATE_MEMBERS: UpdateMembers = {
  [ResourceType.DATA_SOURCE]: [
    'Name',
    'Credentials',
    'DataSourceParameters',
    'SslProperties',
    'VpcConnectionProperties',
  ],
  [ResourceType.DATA_SET]: [
    'Name',
    'ImportMode',
    'PhysicalTableMap',
    'ColumnGroups',
    'ColumnLevelPermissionRules',
    'DataPrepConfiguration',
    'DatasetParameters',
    'DataSetUsageConfiguration',
    'FieldFolders',
    'LogicalTableMap',
    'PerformanceConfiguration',
    'RowLevelPermissionDataSet',
    'RowLevelPermissionTagConfiguration',
    'SemanticModelConfiguration',
  ],
  [ResourceType.ANALYSIS]: [
    'Name',
    'Definition',
    'Parameters',
    'SourceEntity',
    'ThemeArn',
    'ValidationStrategy',
  ],
  [ResourceType.DASHBOARD]: [
    'Name',
    'DashboardPublishOptions',
    'Definition',
    'Parameters',
    'SourceEntity',
    'ThemeArn',
    'ValidationStrategy',
    'VersionDescription',
  ],
  [ResourceType.THEME]: ['BaseThemeId', 'Configuration', 'Name', 'VersionDescription'],
  [ResourceType.TOPIC]: ['Topic', 'CustomInstructions'],
  [ResourceType.FOLDER]: ['Name'],
  [ResourceType.REFRESH_SCHEDULE]: ['Schedule'],
  [ResourceType.TOPIC_V2]: ['Topic', 'CustomInstructions'],
};

/** A member the input owns; one reached only through the prototype chain reads as absent. */
function own(input: Record<string, unknown>, member: string): unknown {
  return Object.hasOwn(input, member) ? input[member] : undefined;
}

/** Path members every request carries: the account and the resource id (two for a refresh schedule). */
export function idMembersOf(
  type: ResourceType,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const ops = RESOURCE_OPS[type];
  const out: Record<string, unknown> = { AwsAccountId: own(input, 'AwsAccountId') };
  if (type === ResourceType.REFRESH_SCHEDULE) {
    const dataSetId = own(input, 'DataSetId');
    if (dataSetId === undefined || dataSetId === null || dataSetId === '') {
      refuse('RefreshSchedule input has no DataSetId');
    }
    if (typeof dataSetId !== 'string') refuse('RefreshSchedule input DataSetId must be a string');
    out['DataSetId'] = dataSetId;
    return out; // ScheduleId travels inside Schedule
  }
  const resourceId = own(input, ops.idMember);
  if (!resourceId) refuse(`${type} input has no ${ops.idMember}`);
  out[ops.idMember] = resourceId;
  return out;
}

export function resourceIdOf(type: ResourceType, input: Record<string, unknown>): string {
  if (type === ResourceType.REFRESH_SCHEDULE) {
    const schedule = own(input, 'Schedule') as Record<string, unknown> | undefined;
    const id =
      schedule === undefined || schedule === null ? undefined : own(schedule, 'ScheduleId');
    if (typeof id !== 'string') refuse('RefreshSchedule input has no Schedule.ScheduleId');
    return id;
  }
  const id = own(input, RESOURCE_OPS[type].idMember);
  if (typeof id !== 'string') refuse(`${type} input has no ${RESOURCE_OPS[type].idMember}`);
  return id;
}

export function toUpdateInput(
  type: ResourceType,
  createInput: Record<string, unknown>,
): Record<string, unknown> {
  const out = idMembersOf(type, createInput);
  for (const member of UPDATE_MEMBERS[type] as readonly string[]) {
    const value = own(createInput, member);
    if (value !== undefined) out[member] = value;
  }
  return out;
}

export function toPermissionsInput(
  type: ResourceType,
  createInput: Record<string, unknown>,
): Record<string, unknown> | null {
  if (!RESOURCE_OPS[type].permissions) return null;
  const permissions = own(createInput, 'Permissions');
  if (!Array.isArray(permissions) || permissions.length === 0) return null;
  return { ...idMembersOf(type, createInput), GrantPermissions: permissions };
}
