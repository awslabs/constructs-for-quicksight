// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type {
  UpdateAnalysisCommandInput,
  UpdateDashboardCommandInput,
  UpdateDataSetCommandInput,
  UpdateDataSourceCommandInput,
  UpdateFlowCommandInput,
  UpdateFolderCommandInput,
  UpdateRefreshScheduleCommandInput,
  UpdateSpaceCommandInput,
  UpdateThemeCommandInput,
  UpdateTopicCommandInput,
  UpdateTopicV2CommandInput,
} from '@aws-sdk/client-quicksight';
import { ResourceType } from '@cfq/core';
import { refuseUnplannable, RESOURCE_OPS } from '../aws/resourceOps';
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
  readonly [ResourceType.SPACE]: readonly (keyof UpdateSpaceCommandInput)[];
  readonly [ResourceType.FLOW]: readonly (keyof UpdateFlowCommandInput)[];
}

/**
 * Body members each Update* operation accepts, copied from the API reference pages
 * (UpdateDataSource, UpdateDataSet, UpdateAnalysis, UpdateDashboard, UpdateTheme,
 * UpdateTopic, UpdateFolder, UpdateRefreshSchedule, UpdateTopicV2, UpdateSpace, UpdateFlow). Path parameters
 * (AwsAccountId and the id) are handled separately. UpdateTopicV2 also takes a PublishOption
 * that no create request carries, so it is not projected. UpdateSpace takes the two members
 * CreateSpace takes besides the id, so its row is those two. UpdateFlow takes a ClientToken the
 * create request does not carry, so it is not projected either.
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
  [ResourceType.SPACE]: ['Name', 'Description'],
  [ResourceType.FLOW]: ['Name', 'Description', 'FlowDefinition'],
};

/** A member the input owns; one reached only through the prototype chain reads as absent. */
function own(input: Record<string, unknown>, member: string): unknown {
  return Object.hasOwn(input, member) ? input[member] : undefined;
}

/**
 * Path members every request carries: the account and the resource id (two for a refresh schedule). A type that is not plannable
 * (a flow) has no request cfq derives, so it is refused by its type whatever members the input holds.
 */
export function idMembersOf(
  type: ResourceType,
  input: Record<string, unknown>,
): Record<string, unknown> {
  refuseUnplannable(type);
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

/** The id the request names; refused by type for a type that is not plannable, like `idMembersOf`. */
export function resourceIdOf(type: ResourceType, input: Record<string, unknown>): string {
  refuseUnplannable(type);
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

/** A plain JSON object: an object that is neither null nor an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The `Properties` of the one resource a per-resource template file holds, `{ Resources: { <logical id>: { Type, Properties } } }`,
 * or undefined when the file has another shape. The synthesizer writes one resource to each file.
 */
function templateProperties(
  template: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const resources = own(template, 'Resources');
  if (!isObject(resources)) return undefined;
  const held = Object.values(resources);
  if (held.length !== 1 || !isObject(held[0])) return undefined;
  const properties = own(held[0], 'Properties');
  return isObject(properties) ? properties : undefined;
}

/**
 * The CloudFormation type core writes for a resource of `type`, `AWS::QuickSight::<ResourceType>`: `toCloudFormation()` writes it
 * the same way for every type, so the template of a Space holds `AWS::QuickSight::Space`.
 */
function cfnTypeOf(type: ResourceType): string {
  return `AWS::QuickSight::${type}`;
}

/**
 * The `Properties` of the one resource a per-resource template file holds, or a refusal naming `where` and what the file holds
 * instead: none or two resources under `Resources` (the count is in the text), a resource whose `Type` is not `cfnType` (the type
 * it holds is in the text), or a resource whose `Properties` is no object. For a request built from the template, where a file of
 * another shape would otherwise read as "nothing to add" and drop every resource the space should have, with the plan written and
 * the exit code 0: a single resource of another type has no `Resources` member to read, so the count alone would let it through.
 */
function requiredTemplateProperties(
  template: Record<string, unknown>,
  where: string,
  cfnType: string,
): Record<string, unknown> {
  const resources = own(template, 'Resources');
  const held = isObject(resources) ? Object.values(resources) : [];
  if (held.length !== 1) {
    refuse(`${where}: expected one resource under Resources, found ${held.length}`);
  }
  const resource = held[0];
  if (isObject(resource) && own(resource, 'Type') !== cfnType) {
    const found = own(resource, 'Type');
    const what =
      typeof found === 'string' ? `its Type is ${JSON.stringify(found)}` : 'it has no string Type';
    refuse(`${where}: the resource under Resources is not an ${cfnType}: ${what}`);
  }
  const properties = isObject(resource) ? own(resource, 'Properties') : undefined;
  if (!isObject(properties)) {
    refuse(`${where}: the resource under Resources has no Properties object`);
  }
  return properties;
}

/**
 * The `update-<type>-resources` request for the resources the template declares, or null when the type has no such request or the
 * template declares none. A Space's resources are a member of its template (`Resources`, each `{ ResourceArn, ResourceType }`) and
 * of no create or update request, so the request is built from the template in the shape UpdateSpaceResources takes: `AddResources`
 * only, each entry `{ ResourceType, ResourceDetails: { resourceArn } }`, and never `RemoveResources`, so a resource taken out of the
 * construct stays attached. A resource listed twice is added once, in the order of its first listing. `where` names the template
 * file, for a refusal; the arns are returned as the template wrote them, placeholders included, for the caller to resolve. Null is
 * for one resource of the type whose `Properties` has no `Resources` member, or an empty list; a template that holds no resource or
 * two, a resource of another type, a resource with no `Properties` object and a `Resources` that is no array are refused, so a file
 * of the wrong shape never reads as a space with nothing to attach.
 */
export function toResourcesInput(
  type: ResourceType,
  createInput: Record<string, unknown>,
  template: Record<string, unknown>,
  where: string,
): Record<string, unknown> | null {
  if (!RESOURCE_OPS[type].resources) return null;
  const declared = own(requiredTemplateProperties(template, where, cfnTypeOf(type)), 'Resources');
  if (declared === undefined) return null;
  if (!Array.isArray(declared)) refuse(`${where}: Properties.Resources must be an array`);
  const seen = new Set<string>();
  const add: Array<Record<string, unknown>> = [];
  declared.forEach((entry: unknown, i: number) => {
    const arn = isObject(entry) ? own(entry, 'ResourceArn') : undefined;
    const kind = isObject(entry) ? own(entry, 'ResourceType') : undefined;
    if (typeof arn !== 'string' || typeof kind !== 'string') {
      refuse(
        `${where}: Properties.Resources[${i}] must carry a string ResourceType and a string ResourceArn`,
      );
    }
    const key = JSON.stringify([kind, arn]);
    if (seen.has(key)) return;
    seen.add(key);
    add.push({ ResourceType: kind, ResourceDetails: { resourceArn: arn } });
  });
  if (add.length === 0) return null;
  return { ...idMembersOf(type, createInput), AddResources: add };
}

/**
 * The resources of `input`, an `update-<type>-resources` request, that `attached` does not hold, or null when it holds them all.
 * `attached` is what the service lists for the resource, as `ResourceType` and `resourceArn` pairs; a resource is held when both
 * are equal. The plan sends only what is missing, because the service may refuse to add a resource a space holds already, and a
 * plan that has nothing to add has no step. A request with no `AddResources` array is refused, naming `where`: `toResourcesInput`
 * always writes one, so reading its absence as "nothing is missing" would drop the step the space needs.
 */
export function withoutAttached(
  input: Record<string, unknown>,
  attached: ReadonlyArray<{ readonly resourceType: string; readonly resourceArn: string }>,
  where = 'the resources request',
): Record<string, unknown> | null {
  const held = new Set(attached.map((a) => JSON.stringify([a.resourceType, a.resourceArn])));
  const declared = own(input, 'AddResources');
  if (!Array.isArray(declared)) {
    refuse(`${where}: AddResources must be an array of the resources to add`);
  }
  const missing = declared.filter((entry: unknown) => {
    const details = isObject(entry) ? own(entry, 'ResourceDetails') : undefined;
    const arn = isObject(details) ? own(details, 'resourceArn') : undefined;
    const kind = isObject(entry) ? own(entry, 'ResourceType') : undefined;
    return !held.has(JSON.stringify([kind, arn]));
  });
  return missing.length === 0 ? null : { ...input, AddResources: missing };
}

/**
 * The keys of the tags the template declares for a type whose tags no request of the plan carries, in the template's order; empty
 * for every other type and for a template with no tags. A Space is the one such type: CreateSpace and UpdateSpace take no tags,
 * and the TagResource page lists no space among the resources it tags (data set, data source, dashboard, template, topic and
 * user), so its `Tags` are the template's alone.
 */
export function unsentTagKeys(type: ResourceType, template: Record<string, unknown>): string[] {
  if (type !== ResourceType.SPACE) return [];
  const tags = own(templateProperties(template) ?? {}, 'Tags');
  if (!Array.isArray(tags)) return [];
  return tags.flatMap((tag: unknown) => {
    const key = isObject(tag) ? own(tag, 'Key') : undefined;
    return typeof key === 'string' ? [key] : [];
  });
}
