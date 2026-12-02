// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '@cfq/core';
import type { DescribeResult, ResourceStatus } from '../aws/describe';
import { refuseUnplannable, RESOURCE_OPS } from '../aws/resourceOps';
import { refuse } from '../errors';
import type { Operation, PlanStep } from './types';

/** The resolved request bodies a resource's steps may carry; each chosen step inlines one of them. */
export interface StepInputs {
  readonly create: object;
  readonly update: object;
  readonly permissions: object | null;
  /**
   * The request that attaches the resources the template declares, for a type that has one (a Space); null or absent when there is
   * nothing to attach. For a resource that exists the caller has already left out what it holds, so a step is chosen whenever this
   * is set.
   */
  readonly resources?: object | null;
}

/**
 * The newest version of a dashboard, which is not the published one: `UpdateDashboard` adds a version that
 * `DescribeDashboard` without a version number does not return while an older one is published. A theme needs none of
 * this: `DescribeTheme` without a version number describes the latest version, so its describe result already is the
 * newest version.
 */
export interface LatestVersion {
  readonly versionNumber: number;
  readonly status: ResourceStatus | null;
}

const PENDING = new Set(['CREATION_IN_PROGRESS', 'UPDATE_IN_PROGRESS']);
const FAILED = new Set(['CREATION_FAILED', 'UPDATE_FAILED']);

/**
 * The refusals the describe result alone decides: a resource that is still changing, or reads DELETED. A resource that
 * does not exist passes. `runPlan` calls it before it reads a dashboard's version list, so a deleted dashboard is told
 * to choose a new id and never meets a failing listing first; `decideSteps` calls it again, so the table never plans
 * over either state whoever calls it.
 */
export function refuseUnsettled(constructPath: string, describe: DescribeResult): void {
  if (!describe.exists) return;
  const status = describe.observed.status;
  if (status && PENDING.has(status)) {
    refuse(`${constructPath}: resource is ${status}; plan again when it settles`);
  }
  if (status === 'DELETED') {
    refuse(
      `${constructPath}: resource is DELETED; choose a new id or wait for the deletion to finish`,
    );
  }
}

/**
 * Pure decision table: describe outcome -> ordered steps. A resource that is still
 * changing, or reads DELETED, refuses: an update issued on top of an in-flight
 * change fails with ConflictException at apply, and a DELETED resource's id may or
 * may not be reusable; both are for the user to look at, not for the plan to guess.
 * "Still changing" is read from `latest` when the caller has the newest version of a
 * dashboard, because an update in flight sits on a version newer than the
 * published one the describe result carries; the publish step keeps the published read.
 * A type that is not plannable (a flow) has no step whatever the describe result says,
 * and is refused by its type, naming `constructPath`, before the result is read.
 */
export function decideSteps(
  type: ResourceType,
  constructPath: string,
  describe: DescribeResult,
  inputs: StepInputs,
  latest?: LatestVersion,
): PlanStep[] {
  refuseUnplannable(type, constructPath);
  const ops = RESOURCE_OPS[type];
  const permissionsStep = (): PlanStep | undefined =>
    ops.permissions && inputs.permissions
      ? {
          constructPath,
          operation: ops.permissions as Operation,
          input: inputs.permissions,
          waitFor: null,
        }
      : undefined;
  // The resources of a space come before its grants: the space is whole when its principals can first see it, and a step that
  // fails leaves it private to its creator.
  const resourcesStep = (): PlanStep | undefined =>
    ops.resources && inputs.resources
      ? {
          constructPath,
          operation: ops.resources as Operation,
          input: inputs.resources,
          waitFor: null,
        }
      : undefined;

  if (!describe.exists) {
    const steps: PlanStep[] = [
      {
        constructPath,
        operation: ops.create as Operation,
        input: inputs.create,
        waitFor: ops.tracksStatus ? 'CREATION_SUCCESSFUL' : null,
      },
    ];
    const attach = resourcesStep();
    if (attach) steps.push(attach);
    // Every Create* request carries Permissions except CreateTopic, CreateTopicV2 and CreateSpace, so a topic, a TopicV2 and a space
    // need a grant after their create (`createAcceptsPermissions` in resourceOps.ts).
    const grant = ops.createAcceptsPermissions ? undefined : permissionsStep();
    if (grant) steps.push(grant);
    return steps;
  }
  refuseUnsettled(constructPath, describe);
  if (latest?.status && PENDING.has(latest.status)) {
    refuse(
      `${constructPath}: ${ops.opSuffix} version ${latest.versionNumber} is ${latest.status}; plan again when it settles`,
    );
  }

  const steps: PlanStep[] = [
    {
      constructPath,
      operation: ops.update as Operation,
      input: inputs.update,
      waitFor: ops.tracksStatus ? 'UPDATE_SUCCESSFUL' : null,
    },
  ];
  if (type === ResourceType.DASHBOARD) {
    steps.push({
      constructPath,
      operation: 'update-dashboard-published-version',
      input: null,
      waitFor: null,
    });
  }
  const attach = resourcesStep();
  if (attach) steps.push(attach);
  const grant = permissionsStep();
  if (grant) steps.push(grant);
  return steps;
}

/**
 * The sentence for the first step of a space whose template declares tags, which no request the plan sends carries: CreateSpace
 * and UpdateSpace take none, and the TagResource page lists no space among the resources it tags (data set, data source,
 * dashboard, template, topic and user). `keys` are the tag keys from `unsentTagKeys`; undefined when there are none.
 */
export function unsentTagsNote(keys: readonly string[]): string | undefined {
  if (keys.length === 0) return undefined;
  return `cfq apply will not send the tags (${keys.join(', ')}): CreateSpace and UpdateSpace take none and TagResource lists no space, so only the template writes them`;
}

/**
 * The sentence for the update step of a resource whose newest version, or whose status where it has no versions, is
 * CREATION_FAILED or UPDATE_FAILED: the plan still updates it (a new update is how a failed one is replaced), and the
 * service may refuse the update over a failed version on some paths, so the reader of the run is told which state the
 * update is planned over. The newest version is read before the published one, so a settled newest version hides an
 * older failure. Undefined for an absent resource, a resource with no status and a settled one.
 */
export function failedStatusNote(
  type: ResourceType,
  describe: DescribeResult,
  latest?: LatestVersion,
): string | undefined {
  if (!describe.exists) return undefined;
  const label = RESOURCE_OPS[type].opSuffix;
  if (latest?.status) {
    return FAILED.has(latest.status)
      ? `${label} version ${latest.versionNumber} is ${latest.status}; the update is planned over it`
      : undefined;
  }
  const status = describe.observed.status;
  return status && FAILED.has(status)
    ? `${label} status is ${status}; the update is planned over it`
    : undefined;
}
