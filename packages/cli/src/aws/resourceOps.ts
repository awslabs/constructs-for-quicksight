// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '@cfq/core';
import { refuse } from '../errors';

export type OpSuffix =
  | 'data-source'
  | 'data-set'
  | 'analysis'
  | 'dashboard'
  | 'theme'
  | 'topic'
  | 'folder'
  | 'refresh-schedule'
  | 'topic-v2'
  | 'space'
  | 'flow';

/**
 * One entry per resource type: the operation names plan.json carries (`create`, `update`,
 * `permissions?`) plus what the API tracks.
 */
export interface ResourceOps {
  /** `create-<opSuffix>`: the operation name in plan.json, also `aws quicksight create-<opSuffix>`. */
  readonly create: string;
  /** `update-<opSuffix>`. */
  readonly update: string;
  /**
   * `update-<opSuffix>-permissions` when `Update<Type>Permissions` exists; absent for refresh schedules. A row whose AWS CLI
   * subcommand is spelled otherwise carries that spelling (`update-topic-permissions-v2` for TopicV2), because `cfq plan
   * --emit-inputs` tells the user to run each step's operation as `aws quicksight <operation>`.
   */
  readonly permissions?: string;
  readonly opSuffix: OpSuffix;
  /** Request member that carries the id (`DashboardId`); a refresh schedule's id sits inside `Schedule`. */
  readonly idMember: string;
  /** Whether a describe call reports a lifecycle status worth waiting on. */
  readonly tracksStatus: boolean;
  /** Whether an update creates a new version (dashboards and themes). */
  readonly versioned: boolean;
  /** Whether the Create* request accepts `Permissions`. False for Topic, TopicV2 and Space (CreateTopic, CreateTopicV2 and CreateSpace accept none). */
  readonly createAcceptsPermissions: boolean;
  /**
   * A sentence about what this type's update step does not do. `cfq plan` prints it in brackets beside the update step, `cfq
   * apply` prints it after that step's `ok` and the `--emit-inputs` README says it under its table, so a success is not read as
   * more than the request said; a step whose own body sends what the sentence says is not sent gets none (`stepNoteOf`).
   */
  readonly updateNote?: string;
  /**
   * `update-<opSuffix>-resources` when `Update<Type>Resources` attaches resources the Create* request does not take: the
   * operation name in plan.json, also `aws quicksight update-<opSuffix>-resources`. Only a Space has one.
   */
  readonly resources?: string;
  /**
   * Whether `cfq plan` and `cfq apply` handle this type. False for a flow, whose id the service assigns: no request `cfq`
   * synthesizes carries it, so `cfq` could not tell a flow that exists from one that does not. A type that is not plannable has
   * no step in any plan: `runPlan`, `decideSteps`, `readPlan` and `executeStep` refuse it by this flag, read by type, so a request
   * that happens to hold the id member changes nothing. The operation names stay in the row, because `typeOfOperation` and the
   * refusals read them back.
   */
  readonly plannable: boolean;
}

interface RowFlags {
  readonly permissions: boolean;
  /** The grant step's operation name when it is not `update-<opSuffix>-permissions`; read only when `permissions` is true. */
  readonly permissionsOperation?: string;
  readonly tracksStatus: boolean;
  readonly versioned: boolean;
  readonly createAcceptsPermissions?: boolean;
  readonly updateNote?: string;
  readonly resources?: boolean;
  readonly plannable?: boolean;
}

function row(opSuffix: OpSuffix, idMember: string, f: RowFlags): ResourceOps {
  return {
    create: `create-${opSuffix}`,
    update: `update-${opSuffix}`,
    ...(f.permissions
      ? { permissions: f.permissionsOperation ?? `update-${opSuffix}-permissions` }
      : {}),
    ...(f.resources ? { resources: `update-${opSuffix}-resources` } : {}),
    opSuffix,
    idMember,
    tracksStatus: f.tracksStatus,
    versioned: f.versioned,
    createAcceptsPermissions: f.createAcceptsPermissions ?? f.permissions,
    ...(f.updateNote === undefined ? {} : { updateNote: f.updateNote }),
    plannable: f.plannable ?? true,
  };
}

export const RESOURCE_OPS: Record<ResourceType, ResourceOps> = {
  [ResourceType.DATA_SOURCE]: row('data-source', 'DataSourceId', {
    permissions: true,
    tracksStatus: true,
    versioned: false,
  }),
  [ResourceType.DATA_SET]: row('data-set', 'DataSetId', {
    permissions: true,
    tracksStatus: false,
    versioned: false,
  }),
  [ResourceType.ANALYSIS]: row('analysis', 'AnalysisId', {
    permissions: true,
    tracksStatus: true,
    versioned: false,
  }),
  [ResourceType.DASHBOARD]: row('dashboard', 'DashboardId', {
    permissions: true,
    tracksStatus: true,
    versioned: true,
  }),
  [ResourceType.THEME]: row('theme', 'ThemeId', {
    permissions: true,
    tracksStatus: true,
    versioned: true,
  }),
  [ResourceType.TOPIC]: row('topic', 'TopicId', {
    permissions: true,
    tracksStatus: false,
    versioned: false,
    createAcceptsPermissions: false,
  }),
  [ResourceType.FOLDER]: row('folder', 'FolderId', {
    permissions: true,
    tracksStatus: false,
    versioned: false,
  }),
  [ResourceType.REFRESH_SCHEDULE]: row('refresh-schedule', 'ScheduleId', {
    permissions: false,
    tracksStatus: false,
    versioned: false,
  }),
  // The create and update names are derived from the suffix like every other row's. The grant is the UpdateTopicPermissionsV2
  // request, and its step carries the name the AWS CLI gives that operation: the runbook `cfq plan --emit-inputs` writes runs
  // each step's operation as an `aws quicksight` subcommand, so a name derived from the suffix would name no such command.
  // OPERATION_TYPES maps each declared name whole, so this one is never read as Topic's `update-topic-permissions`. UpdateTopicV2
  // also takes a PublishOption (DRAFT or PUBLISH, "Required: No", no default stated) that no create request carries and the
  // CloudFormation schema has no member for; the update request does not send it, so its note says what is not measured.
  [ResourceType.TOPIC_V2]: row('topic-v2', 'TopicId', {
    permissions: true,
    permissionsOperation: 'update-topic-permissions-v2',
    tracksStatus: false,
    versioned: false,
    createAcceptsPermissions: false,
    updateNote: 'PublishOption is not sent; whether the update is published is not measured',
  }),
  // CreateSpace takes the id, a name and a description, so a created space is granted in a second step, UpdateSpacePermissions, and
  // has its resources attached in a third, UpdateSpaceResources (`update-space-resources` in plan.json and for the AWS CLI). Its
  // tags have no step: CreateSpace and UpdateSpace take none, and TagResource lists no space among the resources it tags, so the
  // plan says the tags are not sent and the template writes them.
  [ResourceType.SPACE]: row('space', 'SpaceId', {
    permissions: true,
    tracksStatus: false,
    versioned: false,
    createAcceptsPermissions: false,
    resources: true,
  }),
  // The service assigns a flow's FlowId when CreateFlow answers, so no request cfq synthesizes carries one, and cfq could not tell
  // a flow that exists from one that does not: a plan would create another flow on every apply, and a body that did carry a
  // FlowId would still send CreateFlow, which takes none. So a flow is not plannable, and the code that decides a step, reads a
  // plan file or executes a step refuses it by this flag. `idMember` names the member the service's own requests take; CreateFlow
  // takes the grants inline and UpdateFlowPermissions is the request for an existing flow, which no plan can name.
  [ResourceType.FLOW]: row('flow', 'FlowId', {
    permissions: true,
    tracksStatus: false,
    versioned: false,
    plannable: false,
  }),
};

/**
 * Every operation name a plan step may carry, each mapped to the resource type it works on: the create, update, permissions and
 * resources names the rows above declare, and the dashboard publish step. The plan reader accepts exactly these names and `cfq apply`
 * finds a step's type here, so no name is ever parsed: a row may spell its grant as the AWS CLI does (`update-topic-permissions-v2`)
 * and no name is read as the neighbor it extends.
 */
export const OPERATION_TYPES: ReadonlyMap<string, ResourceType> = new Map<string, ResourceType>([
  ...(Object.keys(RESOURCE_OPS) as ResourceType[]).flatMap((type) => {
    const ops = RESOURCE_OPS[type];
    const names = [
      ops.create,
      ops.update,
      ...(ops.permissions ? [ops.permissions] : []),
      ...(ops.resources ? [ops.resources] : []),
    ];
    return names.map((name): [string, ResourceType] => [name, type]);
  }),
  ['update-dashboard-published-version', ResourceType.DASHBOARD],
]);

/**
 * The note the row of a step's type declares for its update, found by the step's whole operation name (never parsed): the
 * update step of a type that has a note gets it, and every other step, a grant or a create included, gets none.
 */
export function updateNoteOf(operation: string): string | undefined {
  const type = OPERATION_TYPES.get(operation);
  if (type === undefined) return undefined;
  const ops = RESOURCE_OPS[type];
  return operation === ops.update ? ops.updateNote : undefined;
}

/**
 * The note `updateNoteOf` finds for a step's operation, unless the step's own body carries `PublishOption`, the member the one
 * declared note (TopicV2's) says is not sent. `cfq plan` never writes that member into an update body (`UPDATE_MEMBERS` in
 * plan/updateInput.ts has none), but a plan edited by hand and a library caller of `executeStep` can, and a body is sent and
 * written out whole, so such a step gets no note: it would say that what was sent was not. A step with no body (the publish
 * step) keeps what `updateNoteOf` finds. `executeStep` and the `--emit-inputs` README both take the note from here.
 */
export function stepNoteOf(operation: string, input: object | null): string | undefined {
  const note = updateNoteOf(operation);
  if (note === undefined || input === null) return note;
  return Object.hasOwn(input, 'PublishOption') ? undefined : note;
}

/** Why each type with `plannable: false` is not plannable: the clause every refusal of it ends with. */
const UNPLANNABLE_REASON: Partial<Record<ResourceType, string>> = {
  [ResourceType.FLOW]:
    'the service assigns a flow its FlowId when CreateFlow answers, so cfq cannot tell an existing flow from a new one and a plan would create another flow on every apply; create the flow with CreateFlow or deploy its template, and keep it out of the app cfq plans',
};

/** The sentence every refusal of a type with `plannable: false` carries, with no place in front of it. */
export function unplannableText(type: ResourceType): string {
  const reason = UNPLANNABLE_REASON[type];
  return `${type} is not planned or applied by cfq${reason === undefined ? '' : `: ${reason}`}`;
}

/**
 * Refuses a type whose row says `plannable: false`, and returns for every other type. `where` is what the refusal names first (a
 * construct path, a step); without it the refusal is the sentence alone.
 */
export function refuseUnplannable(type: ResourceType, where?: string): void {
  if (!RESOURCE_OPS[type].plannable) {
    refuse(where === undefined ? unplannableText(type) : `${where}: ${unplannableText(type)}`);
  }
}
