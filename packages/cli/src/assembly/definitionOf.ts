// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '@cfq/core';
import { RESOURCE_OPS } from '../aws/resourceOps';
import { refuse } from '../errors';

/** Which member of the create request carries the body the rule engine reads; null means the whole input minus identity. */
const DEFINITION_MEMBER: Record<ResourceType, string | null> = {
  [ResourceType.DASHBOARD]: 'Definition',
  [ResourceType.ANALYSIS]: 'Definition',
  [ResourceType.THEME]: 'Configuration',
  [ResourceType.TOPIC]: 'Topic',
  [ResourceType.TOPIC_V2]: 'Topic',
  [ResourceType.REFRESH_SCHEDULE]: 'Schedule',
  [ResourceType.DATA_SOURCE]: null,
  [ResourceType.DATA_SET]: null,
  [ResourceType.FOLDER]: null,
  [ResourceType.SPACE]: null,
  // A flow's request is its body: Name, Description and FlowDefinition, the members the registry schema validates.
  [ResourceType.FLOW]: null,
};

const IDENTITY_MEMBERS = new Set([
  'AwsAccountId',
  'Permissions',
  'Tags',
  'FolderArns',
  'LinkSharingConfiguration',
  'LinkEntities',
]);

/**
 * `resourceId` is the manifest entry's id. A refusal names it first, because the id the request carries can sit
 * in the very member that is missing (a RefreshSchedule's `ScheduleId` lives inside `Schedule`); the request's
 * own id is the fallback for a caller that has no entry.
 */
export function definitionOf(
  type: ResourceType,
  cliInput: Record<string, unknown>,
  resourceId?: string,
): Record<string, unknown> {
  const ops = RESOURCE_OPS[type];
  const id =
    resourceId ??
    (type === ResourceType.REFRESH_SCHEDULE
      ? (cliInput['Schedule'] as Record<string, unknown> | undefined)?.['ScheduleId']
      : cliInput[ops.idMember]);
  const member = DEFINITION_MEMBER[type];
  if (member) {
    const body = cliInput[member];
    if (typeof body !== 'object' || body === null)
      refuse(`${type} ${id === undefined ? '(no id)' : String(id)}: input has no ${member}`);
    return body as Record<string, unknown>;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cliInput)) {
    if (IDENTITY_MEMBERS.has(k) || k === ops.idMember) continue;
    // own data property, so a key such as `__proto__` is a key and not the prototype
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}
