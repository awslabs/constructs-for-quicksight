// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// packages/cli/src/apply/execute.ts
import {
  CreateAnalysisCommand,
  type CreateAnalysisCommandInput,
  CreateDashboardCommand,
  type CreateDashboardCommandInput,
  CreateDataSetCommand,
  type CreateDataSetCommandInput,
  CreateDataSourceCommand,
  type CreateDataSourceCommandInput,
  CreateFolderCommand,
  type CreateFolderCommandInput,
  CreateRefreshScheduleCommand,
  type CreateRefreshScheduleCommandInput,
  CreateSpaceCommand,
  type CreateSpaceCommandInput,
  CreateThemeCommand,
  type CreateThemeCommandInput,
  CreateTopicCommand,
  type CreateTopicCommandInput,
  CreateTopicV2Command,
  type CreateTopicV2CommandInput,
  QuickSightClient,
  UpdateAnalysisCommand,
  type UpdateAnalysisCommandInput,
  UpdateAnalysisPermissionsCommand,
  type UpdateAnalysisPermissionsCommandInput,
  UpdateDashboardCommand,
  type UpdateDashboardCommandInput,
  UpdateDashboardPermissionsCommand,
  type UpdateDashboardPermissionsCommandInput,
  UpdateDashboardPublishedVersionCommand,
  UpdateDataSetCommand,
  type UpdateDataSetCommandInput,
  UpdateDataSetPermissionsCommand,
  type UpdateDataSetPermissionsCommandInput,
  UpdateDataSourceCommand,
  type UpdateDataSourceCommandInput,
  UpdateDataSourcePermissionsCommand,
  type UpdateDataSourcePermissionsCommandInput,
  UpdateFolderCommand,
  type UpdateFolderCommandInput,
  UpdateFolderPermissionsCommand,
  type UpdateFolderPermissionsCommandInput,
  UpdateRefreshScheduleCommand,
  type UpdateRefreshScheduleCommandInput,
  UpdateSpaceCommand,
  type UpdateSpaceCommandInput,
  UpdateSpacePermissionsCommand,
  type UpdateSpacePermissionsCommandInput,
  UpdateSpaceResourcesCommand,
  type UpdateSpaceResourcesCommandInput,
  UpdateThemeCommand,
  type UpdateThemeCommandInput,
  UpdateThemePermissionsCommand,
  type UpdateThemePermissionsCommandInput,
  UpdateTopicCommand,
  type UpdateTopicCommandInput,
  UpdateTopicPermissionsCommand,
  type UpdateTopicPermissionsCommandInput,
  UpdateTopicPermissionsV2Command,
  type UpdateTopicPermissionsV2CommandInput,
  UpdateTopicV2Command,
  type UpdateTopicV2CommandInput,
} from '@aws-sdk/client-quicksight';
import { ResourceType } from '@cfq/core';
import { describeResource, type Observed, type ResourceStatus } from '../aws/describe';
import {
  OPERATION_TYPES,
  refuseUnplannable,
  RESOURCE_OPS,
  stepNoteOf,
  unplannableText,
} from '../aws/resourceOps';
import { refuse } from '../errors';
import type { Operation, PlanStep } from '../plan/types';
import { resourceIdOf } from '../plan/updateInput';
import { WaitFailedError, waitForStatus, type WaitOptions } from './waiter';

/** The result of one step, plus what the applier needs between steps. */
export interface StepResult {
  readonly step: PlanStep;
  readonly status: 'applied' | 'skipped' | 'failed';
  /** `<error name>: <message>` when status is failed; the reason when a step was skipped. */
  readonly error?: string;
  /** The status the wait observed, when the step waited. */
  readonly finalStatus?: ResourceStatus;
  /**
   * Parsed from the trailing /version/<n> of the VersionArn a create-dashboard or update-dashboard
   * response carries (the service returns no VersionNumber field); the publish step reads it from
   * the preceding result.
   */
  readonly versionNumber?: number;
  readonly resourceId?: string;
  readonly arn?: string;
  /**
   * What the step did not do, from the row of its type (`ResourceOps.updateNote`), on an applied update step only: the update of
   * a TopicV2 sends no PublishOption, and whether that publishes the topic is not measured. An update whose body carries
   * PublishOption itself (a hand-edited plan, a library caller) has none (`stepNoteOf`). `cfq apply` prints it after the
   * step's `ok`, the result file keeps it with the step, and `summarize` hands it on, so the MCP apply tool's rows carry it too.
   */
  readonly note?: string;
  readonly elapsedMs: number;
}

/** A StepResult with the body gone: what the MCP apply tool returns per step. */
export interface StepSummary {
  readonly constructPath: string;
  readonly operation: Operation;
  readonly status: StepResult['status'];
  readonly error?: string;
  readonly versionNumber?: number;
  readonly finalStatus?: ResourceStatus;
  /** The step's `note`, when it has one. */
  readonly note?: string;
}

/** The one function that builds a StepSummary: constructPath and operation lifted from the step, input and waitFor dropped, undefined members omitted. */
export function summarize(result: StepResult): StepSummary {
  const summary: StepSummary = {
    constructPath: result.step.constructPath,
    operation: result.step.operation,
    status: result.status,
  };
  return {
    ...summary,
    ...(result.error !== undefined ? { error: result.error } : {}),
    ...(result.versionNumber !== undefined ? { versionNumber: result.versionNumber } : {}),
    ...(result.finalStatus !== undefined ? { finalStatus: result.finalStatus } : {}),
    ...(result.note !== undefined ? { note: result.note } : {}),
  };
}

export interface StepContext {
  readonly client: QuickSightClient;
  readonly accountId: string;
  readonly previous?: StepResult;
  readonly waiter?: WaitOptions;
  /** Clock for `elapsedMs`; defaults to `Date.now`. */
  readonly now?: () => number;
}

type Sender = (client: QuickSightClient, input: object) => Promise<object>;

/**
 * The sender of a type that is not plannable (a flow): it builds no command and sends nothing. `readPlan` and `run` refuse a step
 * for such a type first; this is the last place a request for it could be made, and it makes none, so no flow request exists in
 * this file whatever step reaches it.
 */
const refusesUnplannable =
  (type: ResourceType): Sender =>
  () =>
    refuse(unplannableText(type));

const CREATE: Record<ResourceType, Sender> = {
  [ResourceType.DATA_SOURCE]: (c, i) =>
    c.send(new CreateDataSourceCommand(i as CreateDataSourceCommandInput)),
  [ResourceType.DATA_SET]: (c, i) =>
    c.send(new CreateDataSetCommand(i as CreateDataSetCommandInput)),
  [ResourceType.ANALYSIS]: (c, i) =>
    c.send(new CreateAnalysisCommand(i as CreateAnalysisCommandInput)),
  [ResourceType.DASHBOARD]: (c, i) =>
    c.send(new CreateDashboardCommand(i as CreateDashboardCommandInput)),
  [ResourceType.THEME]: (c, i) => c.send(new CreateThemeCommand(i as CreateThemeCommandInput)),
  [ResourceType.TOPIC]: (c, i) => c.send(new CreateTopicCommand(i as CreateTopicCommandInput)),
  [ResourceType.FOLDER]: (c, i) => c.send(new CreateFolderCommand(i as CreateFolderCommandInput)),
  [ResourceType.REFRESH_SCHEDULE]: (c, i) =>
    c.send(new CreateRefreshScheduleCommand(i as CreateRefreshScheduleCommandInput)),
  [ResourceType.TOPIC_V2]: (c, i) =>
    c.send(new CreateTopicV2Command(i as CreateTopicV2CommandInput)),
  [ResourceType.SPACE]: (c, i) => c.send(new CreateSpaceCommand(i as CreateSpaceCommandInput)),
  // A flow is not plannable: no plan holds a flow step, `readPlan` refuses a hand-written one, and `run` refuses one handed to
  // `executeStep` by its type, whatever its body holds. This sender is the last line, and it sends nothing.
  [ResourceType.FLOW]: refusesUnplannable(ResourceType.FLOW),
};

const UPDATE: Record<ResourceType, Sender> = {
  [ResourceType.DATA_SOURCE]: (c, i) =>
    c.send(new UpdateDataSourceCommand(i as UpdateDataSourceCommandInput)),
  [ResourceType.DATA_SET]: (c, i) =>
    c.send(new UpdateDataSetCommand(i as UpdateDataSetCommandInput)),
  [ResourceType.ANALYSIS]: (c, i) =>
    c.send(new UpdateAnalysisCommand(i as UpdateAnalysisCommandInput)),
  [ResourceType.DASHBOARD]: (c, i) =>
    c.send(new UpdateDashboardCommand(i as UpdateDashboardCommandInput)),
  [ResourceType.THEME]: (c, i) => c.send(new UpdateThemeCommand(i as UpdateThemeCommandInput)),
  [ResourceType.TOPIC]: (c, i) => c.send(new UpdateTopicCommand(i as UpdateTopicCommandInput)),
  [ResourceType.FOLDER]: (c, i) => c.send(new UpdateFolderCommand(i as UpdateFolderCommandInput)),
  [ResourceType.REFRESH_SCHEDULE]: (c, i) =>
    c.send(new UpdateRefreshScheduleCommand(i as UpdateRefreshScheduleCommandInput)),
  [ResourceType.TOPIC_V2]: (c, i) =>
    c.send(new UpdateTopicV2Command(i as UpdateTopicV2CommandInput)),
  [ResourceType.SPACE]: (c, i) => c.send(new UpdateSpaceCommand(i as UpdateSpaceCommandInput)),
  [ResourceType.FLOW]: refusesUnplannable(ResourceType.FLOW),
};

const PERMISSIONS: Partial<Record<ResourceType, Sender>> = {
  [ResourceType.DATA_SOURCE]: (c, i) =>
    c.send(new UpdateDataSourcePermissionsCommand(i as UpdateDataSourcePermissionsCommandInput)),
  [ResourceType.DATA_SET]: (c, i) =>
    c.send(new UpdateDataSetPermissionsCommand(i as UpdateDataSetPermissionsCommandInput)),
  [ResourceType.ANALYSIS]: (c, i) =>
    c.send(new UpdateAnalysisPermissionsCommand(i as UpdateAnalysisPermissionsCommandInput)),
  [ResourceType.DASHBOARD]: (c, i) =>
    c.send(new UpdateDashboardPermissionsCommand(i as UpdateDashboardPermissionsCommandInput)),
  [ResourceType.THEME]: (c, i) =>
    c.send(new UpdateThemePermissionsCommand(i as UpdateThemePermissionsCommandInput)),
  [ResourceType.TOPIC]: (c, i) =>
    c.send(new UpdateTopicPermissionsCommand(i as UpdateTopicPermissionsCommandInput)),
  [ResourceType.FOLDER]: (c, i) =>
    c.send(new UpdateFolderPermissionsCommand(i as UpdateFolderPermissionsCommandInput)),
  // A TopicV2 is granted through its own permissions operation (PUT .../topicsV2/{TopicId}/permissions), not UpdateTopicPermissions.
  [ResourceType.TOPIC_V2]: (c, i) =>
    c.send(new UpdateTopicPermissionsV2Command(i as UpdateTopicPermissionsV2CommandInput)),
  // A Space's grants are UpdateSpacePermissions; CreateSpace takes none, so a created space is granted in a second step.
  [ResourceType.SPACE]: (c, i) =>
    c.send(new UpdateSpacePermissionsCommand(i as UpdateSpacePermissionsCommandInput)),
  [ResourceType.FLOW]: refusesUnplannable(ResourceType.FLOW),
};

/** The requests that attach resources to a resource the Create* request does not take them for; only a Space has one. */
const RESOURCES: Partial<Record<ResourceType, Sender>> = {
  [ResourceType.SPACE]: (c, i) =>
    c.send(new UpdateSpaceResourcesCommand(i as UpdateSpaceResourcesCommandInput)),
};

/** One member of the `FailedResourceOperations` list an UpdateSpaceResources response carries. */
interface FailedResourceOperation {
  readonly ResourceType?: string;
  readonly ResourceDetails?: { readonly resourceArn?: string };
  readonly ErrorMessage?: string;
}

/** The resource type of an operation name: a lookup of the names the RESOURCE_OPS rows declare, never a parse of the name. */
export function typeOfOperation(op: Operation): ResourceType {
  const found = OPERATION_TYPES.get(op);
  if (!found) refuse(`unknown operation "${op}"`);
  return found;
}

export function parseVersionNumber(versionArn: string): number {
  const m = /\/version\/(\d+)$/.exec(versionArn);
  if (!m) refuse(`VersionArn "${versionArn}" has no /version/<n> suffix`);
  return Number(m[1]);
}

/** The publish step's precondition: a preceding update-dashboard for the same construct. */
function precedingUpdate(step: PlanStep, ctx: StepContext): StepResult {
  const prev = ctx.previous;
  if (
    !prev ||
    prev.step.operation !== 'update-dashboard' ||
    prev.step.constructPath !== step.constructPath
  ) {
    refuse(
      `expected the preceding update-dashboard for ${step.constructPath}, found ${prev ? `${prev.step.operation} for ${prev.step.constructPath}` : 'nothing'}`,
    );
  }
  return prev;
}

/**
 * What `run` may report for an applied step: the members of `StepResult` that describe the resource
 * the step touched, and nothing else. `step`, `status`, `error`, `note` and `elapsedMs` are `executeStep`'s
 * alone, so a `run` that returned a `status` would not compile.
 */
export type StepOutcome = Pick<StepResult, 'arn' | 'resourceId' | 'versionNumber' | 'finalStatus'>;

/** What the step changed in AWS before its wait failed; the `failed` result carries it. */
type Sent = Pick<StepResult, 'arn' | 'resourceId' | 'versionNumber'>;

/**
 * Thrown by `run` when the Create or Update request SUCCEEDED and the wait on it failed (a failure
 * status, a timeout, a not-found past the grace, a describe error). It carries what was sent, so a
 * `failed` step still records the arn, the resource id and the version of a resource that exists in
 * AWS, and the wait's own error as `reason` (not `cause`: `Error.cause` is `unknown` and typed
 * narrower here would need an override).
 */
class WaitAfterSendError extends Error {
  constructor(
    public readonly sent: Sent,
    public readonly reason: Error,
  ) {
    super(reason.message);
    this.name = 'WaitAfterSendError';
  }
}

/**
 * How many consecutive not-found observations right after a CREATE are read as "still appearing"
 * (read-after-create consistency) before the step is refused as disappeared. An UPDATE has no grace:
 * its resource existed when the request was accepted.
 */
export const NOT_FOUND_GRACE_POLLS = 3;

export async function executeStep(step: PlanStep, ctx: StepContext): Promise<StepResult> {
  const now = ctx.now ?? Date.now;
  const started = now();
  try {
    // When the preceding update-dashboard was skipped or failed, the publish step is skipped with
    // that reason and never attempted. A wrong predecessor is a malformed plan: the step fails. The
    // checked predecessor is handed to `run`, so the check runs once.
    let prev: StepResult | undefined;
    if (step.operation === 'update-dashboard-published-version') {
      prev = precedingUpdate(step, ctx);
      if (prev.status !== 'applied') {
        return {
          step,
          status: 'skipped',
          error: `previous update-dashboard was ${prev.status}; not publishing`,
          elapsedMs: now() - started,
        };
      }
    }
    const out = await run(step, ctx, prev);
    // What this type's update does not do, from the row that declares it, goes with the applied step, so an `ok` is not read as
    // more than the request said wherever the result is read: the printed run, the result file or the MCP rows. A body that
    // carries PublishOption itself gets none (`stepNoteOf`).
    const note = stepNoteOf(step.operation, step.input);
    return {
      step,
      status: 'applied',
      ...out,
      ...(note === undefined ? {} : { note }),
      elapsedMs: now() - started,
    };
  } catch (err) {
    // A wait that failed after a successful send keeps what was sent and the status the wait saw.
    const sent = err instanceof WaitAfterSendError ? err.sent : {};
    const reason = err instanceof WaitAfterSendError ? err.reason : (err as Error);
    const finalStatus =
      reason instanceof WaitFailedError && reason.status !== null
        ? { finalStatus: reason.status }
        : {};
    return {
      step,
      status: 'failed',
      error: `${reason.name ?? 'Error'}: ${reason.message ?? String(err)}`,
      ...sent,
      ...finalStatus,
      elapsedMs: now() - started,
    };
  }
}

async function run(step: PlanStep, ctx: StepContext, checked?: StepResult): Promise<StepOutcome> {
  const type = typeOfOperation(step.operation);
  // A step for a type that is not plannable is refused by its type before its body is read: `readPlan` has already refused one in
  // a plan file, so this is a step built by hand and handed to `executeStep`, and a FlowId in its body does not get it through.
  refuseUnplannable(type, `${step.operation} for ${step.constructPath}`);
  const ops = RESOURCE_OPS[type];

  if (step.operation === 'update-dashboard-published-version') {
    const prev = checked ?? precedingUpdate(step, ctx);
    if (!prev.versionNumber || !prev.resourceId) {
      refuse('previous update-dashboard recorded no version number');
    }
    const out = await ctx.client.send(
      new UpdateDashboardPublishedVersionCommand({
        AwsAccountId: ctx.accountId,
        DashboardId: prev.resourceId,
        VersionNumber: prev.versionNumber,
      }),
    );
    return {
      arn: out.DashboardArn,
      versionNumber: prev.versionNumber,
      resourceId: prev.resourceId,
    };
  }

  // The body is the request `cfq plan` inlined into the step; the plan reader has already checked its shape.
  const body = step.input;
  if (!body) refuse(`${step.operation} for ${step.constructPath}: no request body`);
  const fields = body as Record<string, unknown>;
  const resourceId = resourceIdOf(type, fields);
  const dataSetId =
    type === ResourceType.REFRESH_SCHEDULE ? String(fields['DataSetId']) : undefined;

  // The step is the create, the update, the grant or the resources attachment its row declares, and nothing else: the lookup above
  // refused any other name.
  if (step.operation === ops.permissions) {
    const send = PERMISSIONS[type];
    if (!send) refuse(`${type} has no permissions operation`);
    const out = await send(ctx.client, body);
    return { arn: arnOf(out), resourceId };
  }

  if (step.operation === ops.resources) {
    const send = RESOURCES[type];
    if (!send) refuse(`${type} has no resources operation`);
    const out = await send(ctx.client, body);
    // UpdateSpaceResources answers 200 for a resource it could not attach and lists it in the response, so a thrown error is not
    // the only failure: a step that attached some of its resources has not done what the plan said, and fails here, naming each
    // resource it left out, instead of reporting an applied step over a space that lacks them.
    const failed =
      (out as { FailedResourceOperations?: readonly FailedResourceOperation[] })
        .FailedResourceOperations ?? [];
    if (failed.length > 0) {
      const named = failed
        .map(
          (f) =>
            `${f.ResourceType ?? 'resource'} ${f.ResourceDetails?.resourceArn ?? '(no arn)'}: ${f.ErrorMessage ?? 'no message'}`,
        )
        .join('; ');
      refuse(
        `${type} ${resourceId}: UpdateSpaceResources could not add ${failed.length} resource(s): ${named}`,
      );
    }
    return { arn: arnOf(out), resourceId };
  }

  const isCreate = step.operation === ops.create;
  const out = await (isCreate ? CREATE : UPDATE)[type](ctx.client, body);
  // A versioned type (dashboard, theme) is awaited on the exact version the response named, parsed
  // from VersionArn: on an update the published version is still the old one, so a describe
  // without VersionNumber would succeed against the wrong thing, record the OLD number, and the
  // publish step would republish it. An update response with no VersionArn is therefore refused
  // before anything is waited on or recorded; a create's first version is the one a describe
  // without VersionNumber returns, so a create keeps going without it.
  const versionArn = (out as { VersionArn?: string }).VersionArn;
  if (ops.versioned && !isCreate && !versionArn) {
    refuse(`${type} ${resourceId}: update response carried no VersionArn`);
  }
  const newVersion = ops.versioned && versionArn ? parseVersionNumber(versionArn) : undefined;
  const sent: Sent = { arn: arnOf(out), resourceId, versionNumber: newVersion };

  if (!step.waitFor) return sent;

  // Right after a create the first describes may not see the resource yet; up to
  // NOT_FOUND_GRACE_POLLS such observations are read as pending, the next one as disappeared. An
  // update's resource existed when the request was accepted, so its first not-found is final.
  let notFound = 0;
  let observed: Observed;
  try {
    observed = await waitForStatus(async () => {
      const d = await describeResource(
        ctx.client,
        type,
        { accountId: ctx.accountId, resourceId, dataSetId },
        newVersion,
      );
      if (d.exists) return d.observed;
      notFound += 1;
      if (isCreate && notFound <= NOT_FOUND_GRACE_POLLS) {
        return { status: 'CREATION_IN_PROGRESS', errors: [] };
      }
      return refuse(`${type} ${resourceId} disappeared while waiting`);
    }, ctx.waiter);
  } catch (err) {
    throw new WaitAfterSendError(sent, err as Error);
  }
  // The number parsed from the response is the one of record; the observed one only fills in for
  // a create whose response carried no VersionArn.
  return {
    ...sent,
    versionNumber: newVersion ?? observed.versionNumber,
    finalStatus: observed.status ?? undefined,
  };
}

const ARN_MEMBERS = [
  'Arn',
  'DashboardArn',
  'AnalysisArn',
  'ThemeArn',
  'DataSetArn',
  'DataSourceArn',
  'TopicArn',
  // The Space responses spell the arn with a lowercase first letter, like their `spaceId`.
  'spaceArn',
] as const;

function arnOf(out: unknown): string | undefined {
  const o = out as Record<string, unknown>;
  for (const member of ARN_MEMBERS) {
    const value = o[member];
    if (typeof value === 'string') return value;
  }
  return undefined;
}
