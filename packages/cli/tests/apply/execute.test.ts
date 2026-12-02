// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// packages/cli/tests/apply/execute.test.ts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CreateDashboardCommand,
  CreateDataSetCommand,
  CreateSpaceCommand,
  CreateTopicCommand,
  CreateTopicV2Command,
  DescribeDashboardCommand,
  DescribeSpaceCommand,
  DescribeThemeCommand,
  QuickSightClient,
  ResourceNotFoundException,
  UpdateAnalysisPermissionsCommand,
  UpdateDashboardCommand,
  UpdateDashboardPermissionsCommand,
  UpdateDashboardPublishedVersionCommand,
  UpdateDataSetPermissionsCommand,
  UpdateDataSourcePermissionsCommand,
  UpdateFolderPermissionsCommand,
  UpdateSpaceCommand,
  UpdateSpacePermissionsCommand,
  UpdateSpaceResourcesCommand,
  UpdateThemeCommand,
  UpdateThemePermissionsCommand,
  UpdateTopicCommand,
  UpdateTopicPermissionsCommand,
  UpdateTopicPermissionsV2Command,
  UpdateTopicV2Command,
} from '@aws-sdk/client-quicksight';
import { mockClient } from 'aws-sdk-client-mock';
import { ResourceType } from '@cfq/core';
import {
  executeStep,
  NOT_FOUND_GRACE_POLLS,
  parseVersionNumber,
  type StepOutcome,
  type StepResult,
  summarize,
  typeOfOperation,
} from '../../src/apply/execute';
import { applyResultPath, writeApplyResult } from '../../src/commands/apply';
import { RESOURCE_OPS } from '../../src/aws/resourceOps';
import type { Operation, PlanStep } from '../../src/plan/types';

const qs = mockClient(QuickSightClient);
const client = new QuickSightClient({ region: 'us-east-1' });
const fast = { sleep: async () => {}, random: () => 0 };
const ctx = () => ({ client, accountId: '123456789012', waiter: fast });
const ARN = 'arn:aws:quicksight:us-east-1:123456789012:dashboard/sales-dash';

const dashBody = { AwsAccountId: '123456789012', DashboardId: 'sales-dash', Name: 'Sales' };
// input is the inlined request body; null only for the publish step
const step = (
  operation: PlanStep['operation'],
  waitFor: PlanStep['waitFor'] = null,
  input: object | null = dashBody,
  constructPath = 'app/Sales',
): PlanStep => ({ constructPath, operation, input, waitFor });

describe('helpers', () => {
  it('parses the version number from a VersionArn', () => {
    expect(parseVersionNumber(`${ARN}/version/7`)).toBe(7);
    expect(() => parseVersionNumber(ARN)).toThrow(/no \/version\/<n> suffix/);
  });
  it('maps operations to resource types', () => {
    expect(typeOfOperation('create-data-set')).toBe(ResourceType.DATA_SET);
    expect(typeOfOperation('update-dashboard-published-version')).toBe(ResourceType.DASHBOARD);
    // The V2 names do not collide with the V1 ones in either direction.
    expect(typeOfOperation('create-topic-v2')).toBe(ResourceType.TOPIC_V2);
    expect(typeOfOperation('update-topic-v2')).toBe(ResourceType.TOPIC_V2);
    expect(typeOfOperation('create-topic')).toBe(ResourceType.TOPIC);
    expect(typeOfOperation('update-topic')).toBe(ResourceType.TOPIC);
    // TopicV2's grant carries the AWS CLI's spelling, which extends Topic's grant: each name maps to its own type, whole.
    expect(typeOfOperation('update-topic-permissions-v2')).toBe(ResourceType.TOPIC_V2);
    expect(typeOfOperation('update-topic-permissions')).toBe(ResourceType.TOPIC);
    expect(typeOfOperation('create-space')).toBe(ResourceType.SPACE);
    expect(typeOfOperation('update-space')).toBe(ResourceType.SPACE);
    expect(typeOfOperation('update-space-permissions')).toBe(ResourceType.SPACE);
    // The resources suffix is read like the permissions one: it does not leave `space-resources` as an unknown type.
    expect(typeOfOperation('update-space-resources')).toBe(ResourceType.SPACE);
    // A flow row declares its names like every other row, though no plan holds a flow step.
    expect(typeOfOperation('create-flow')).toBe(ResourceType.FLOW);
    expect(typeOfOperation('update-flow')).toBe(ResourceType.FLOW);
    expect(typeOfOperation('update-flow-permissions')).toBe(ResourceType.FLOW);
  });
  it.each([
    // Near misses of the TopicV2 grant, and of a name no row declares.
    'update-topic-permissions-v3',
    'update-topic-permissions-v',
    'update-nothing',
    // A refresh schedule has no permissions operation, so no row declares one for it.
    'update-refresh-schedule-permissions',
    // The grant spelled from the suffix, as the other rows' are, is not what the AWS CLI calls UpdateTopicPermissionsV2.
    `update-${RESOURCE_OPS[ResourceType.TOPIC_V2].opSuffix}-permissions`,
  ])('refuses %s: no row declares it, and nothing is parsed out of the name', (op) => {
    expect(() => typeOfOperation(op as never)).toThrow(`unknown operation "${op}"`);
  });
  it('types a grant only for a row that declares one: TopicV2 has the AWS CLI spelling and a refresh schedule has none', () => {
    const topicV2: Operation = 'update-topic-permissions-v2';
    // @ts-expect-error no row declares a permissions operation for a refresh schedule, so the Operation type does not admit it
    const refreshSchedule: Operation = 'update-refresh-schedule-permissions';
    expect([topicV2, refreshSchedule]).toEqual([
      'update-topic-permissions-v2',
      'update-refresh-schedule-permissions',
    ]);
  });
  it('summarize lifts constructPath and operation and drops the body and waitFor (the body-free shape the MCP apply returns)', () => {
    const s = step('update-dashboard', 'UPDATE_SUCCESSFUL', { ...dashBody, Definition: {} });
    const summary = summarize({
      step: s,
      status: 'applied',
      versionNumber: 4,
      finalStatus: 'CREATION_SUCCESSFUL',
      resourceId: 'sales-dash',
      arn: ARN,
      elapsedMs: 12,
    });
    expect(summary).toEqual({
      constructPath: 'app/Sales',
      operation: 'update-dashboard',
      status: 'applied',
      versionNumber: 4,
      finalStatus: 'CREATION_SUCCESSFUL',
    });
    expect(Object.keys(summary).sort()).toEqual([
      'constructPath',
      'finalStatus',
      'operation',
      'status',
      'versionNumber',
    ]);
    expect(
      summarize({
        step: s,
        status: 'skipped',
        error: 'not attempted: step 1 failed',
        elapsedMs: 0,
      }),
    ).toEqual({
      constructPath: 'app/Sales',
      operation: 'update-dashboard',
      status: 'skipped',
      error: 'not attempted: step 1 failed',
    });
  });
});

describe('executeStep', () => {
  beforeEach(() => qs.reset());

  it('create-dashboard: sends the body, parses versionNumber from VersionArn, waits on DescribeDashboard with that version, returns the arn', async () => {
    qs.on(CreateDashboardCommand).resolves({
      Arn: ARN,
      VersionArn: `${ARN}/version/1`,
      CreationStatus: 'CREATION_IN_PROGRESS',
    });
    qs.on(DescribeDashboardCommand)
      .resolvesOnce({
        Dashboard: { Version: { Status: 'CREATION_IN_PROGRESS', VersionNumber: 1 } },
      })
      .resolvesOnce({
        Dashboard: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 1 } },
      });
    const body = { ...dashBody, Definition: {} };
    const s = step('create-dashboard', 'CREATION_SUCCESSFUL', body);
    const r = await executeStep(s, ctx());
    expect(r).toMatchObject({
      step: s,
      status: 'applied',
      arn: ARN,
      versionNumber: 1,
      finalStatus: 'CREATION_SUCCESSFUL',
    });
    expect(qs.commandCalls(CreateDashboardCommand)[0].args[0].input).toEqual(body);
    // the waiter describes the exact version the response named, for a create as for an update
    expect(qs.commandCalls(DescribeDashboardCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DashboardId: 'sales-dash',
      VersionNumber: 1,
    });
  });

  it('update-dashboard: waits on the new version number parsed from VersionArn and records it as versionNumber', async () => {
    qs.on(UpdateDashboardCommand).resolves({
      Arn: ARN,
      VersionArn: `${ARN}/version/4`,
      CreationStatus: 'CREATION_IN_PROGRESS',
    });
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 4 } },
    });
    const r = await executeStep(step('update-dashboard', 'UPDATE_SUCCESSFUL'), ctx());
    expect(r).toMatchObject({
      status: 'applied',
      versionNumber: 4,
      finalStatus: 'CREATION_SUCCESSFUL',
    });
    expect(qs.commandCalls(DescribeDashboardCommand)[0].args[0].input.VersionNumber).toBe(4);
  });

  it("update-dashboard-published-version: publishes the preceding step's versionNumber", async () => {
    qs.on(UpdateDashboardPublishedVersionCommand).resolves({
      DashboardArn: ARN,
      DashboardId: 'sales-dash',
    });
    const previous = {
      step: step('update-dashboard', 'UPDATE_SUCCESSFUL'),
      status: 'applied' as const,
      versionNumber: 4,
      resourceId: 'sales-dash',
      elapsedMs: 1,
    };
    const r = await executeStep(step('update-dashboard-published-version', null, null), {
      ...ctx(),
      previous,
    });
    expect(r.status).toBe('applied');
    expect(qs.commandCalls(UpdateDashboardPublishedVersionCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DashboardId: 'sales-dash',
      VersionNumber: 4,
    });
  });

  it('does not publish when the waited status is a failure: the publish step is skipped with that reason', async () => {
    qs.on(UpdateDashboardCommand).resolves({ Arn: ARN, VersionArn: `${ARN}/version/5` });
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: {
        Version: {
          Status: 'CREATION_FAILED',
          VersionNumber: 5,
          Errors: [{ Type: 'SOURCE_NOT_FOUND', Message: 'gone' }],
        },
      },
    });
    const r = await executeStep(step('update-dashboard', 'UPDATE_SUCCESSFUL'), ctx());
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/^WaitFailedError: .*CREATION_FAILED.*SOURCE_NOT_FOUND: gone/s);
    // the applier stops here; were the publish step reached, it would be skipped, never attempted
    const publish = await executeStep(step('update-dashboard-published-version', null, null), {
      ...ctx(),
      previous: r,
    });
    expect(publish.status).toBe('skipped');
    expect(publish.error).toMatch(/previous update-dashboard was failed; not publishing/);
    expect(qs.commandCalls(UpdateDashboardPublishedVersionCommand)).toHaveLength(0);
  });

  it('skips the publish step when the preceding update-dashboard was skipped', async () => {
    const previous = {
      step: step('update-dashboard', 'UPDATE_SUCCESSFUL'),
      status: 'skipped' as const,
      elapsedMs: 0,
    };
    const publish = await executeStep(step('update-dashboard-published-version', null, null), {
      ...ctx(),
      previous,
    });
    expect(publish).toMatchObject({
      status: 'skipped',
      error: 'previous update-dashboard was skipped; not publishing',
    });
    expect(qs.commandCalls(UpdateDashboardPublishedVersionCommand)).toHaveLength(0);
  });

  it('fails a publish step whose previous step is for another construct (a malformed plan)', async () => {
    const previous = {
      step: step('update-dashboard', 'UPDATE_SUCCESSFUL', dashBody, 'app/Other'),
      status: 'applied' as const,
      versionNumber: 2,
      resourceId: 'o',
      elapsedMs: 1,
    };
    const r = await executeStep(step('update-dashboard-published-version', null, null), {
      ...ctx(),
      previous,
    });
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/expected the preceding update-dashboard for app\/Sales/);
  });

  it('update-dashboard-permissions sends GrantPermissions', async () => {
    qs.on(UpdateDashboardPermissionsCommand).resolves({ DashboardArn: ARN });
    const body = {
      AwsAccountId: '123456789012',
      DashboardId: 'sales-dash',
      GrantPermissions: [{ Principal: 'p', Actions: ['quicksight:DescribeDashboard'] }],
    };
    const r = await executeStep(step('update-dashboard-permissions', null, body), ctx());
    expect(r.status).toBe('applied');
    expect(qs.commandCalls(UpdateDashboardPermissionsCommand)[0].args[0].input).toEqual(body);
  });

  it('create-data-set with waitFor null does not describe', async () => {
    qs.on(CreateDataSetCommand).resolves({
      Arn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders-ds',
    });
    const r = await executeStep(
      {
        constructPath: 'app/Orders',
        operation: 'create-data-set',
        input: { AwsAccountId: '123456789012', DataSetId: 'orders-ds' },
        waitFor: null,
      },
      ctx(),
    );
    expect(r).toMatchObject({
      status: 'applied',
      arn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders-ds',
    });
    expect(r.finalStatus).toBeUndefined();
    expect(qs.commandCalls(DescribeDashboardCommand)).toHaveLength(0);
  });

  it('records an SDK error as a failed step with its name', async () => {
    qs.on(CreateDataSetCommand).rejects(
      Object.assign(new Error('already there'), { name: 'ResourceExistsException' }),
    );
    const r = await executeStep(
      {
        constructPath: 'app/Orders',
        operation: 'create-data-set',
        input: { AwsAccountId: '123456789012', DataSetId: 'orders-ds' },
        waitFor: null,
      },
      ctx(),
    );
    expect(r).toMatchObject({ status: 'failed', error: 'ResourceExistsException: already there' });
  });

  it('fails a non-publish step whose input is null', async () => {
    const r = await executeStep(step('update-dashboard', 'UPDATE_SUCCESSFUL', null), ctx());
    expect(r).toMatchObject({
      status: 'failed',
      error: 'CliExitError: update-dashboard for app/Sales: no request body',
    });
  });

  it('refuses an update whose response carries no VersionArn before anything is waited on: the old version would otherwise be waited on, recorded and republished', async () => {
    qs.on(UpdateDashboardCommand).resolves({ Arn: ARN, CreationStatus: 'CREATION_IN_PROGRESS' });
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 3 } },
    });
    const r = await executeStep(step('update-dashboard', 'UPDATE_SUCCESSFUL'), ctx());
    expect(r).toMatchObject({
      status: 'failed',
      error: 'CliExitError: Dashboard sales-dash: update response carried no VersionArn',
    });
    expect(r.versionNumber).toBeUndefined();
    expect(r.finalStatus).toBeUndefined();
    expect(qs.commandCalls(DescribeDashboardCommand)).toHaveLength(0);
    // The publish step that would follow is skipped, never attempted.
    const publish = await executeStep(step('update-dashboard-published-version', null, null), {
      ...ctx(),
      previous: r,
    });
    expect(publish.status).toBe('skipped');
    expect(qs.commandCalls(UpdateDashboardPublishedVersionCommand)).toHaveLength(0);
  });

  it('records the version parsed from the update response as the one of record and hands it to the publish step, whatever the describe reports', async () => {
    qs.on(UpdateDashboardCommand).resolves({ Arn: ARN, VersionArn: `${ARN}/version/4` });
    // A describe that reports another number (a stale read) does not displace the parsed one.
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 3 } },
    });
    qs.on(UpdateDashboardPublishedVersionCommand).resolves({ DashboardArn: ARN });
    const r = await executeStep(step('update-dashboard', 'UPDATE_SUCCESSFUL'), ctx());
    expect(r).toMatchObject({ status: 'applied', versionNumber: 4, arn: ARN });
    expect(qs.commandCalls(DescribeDashboardCommand)[0].args[0].input.VersionNumber).toBe(4);
    const publish = await executeStep(step('update-dashboard-published-version', null, null), {
      ...ctx(),
      previous: r,
    });
    expect(publish).toMatchObject({ status: 'applied', versionNumber: 4, arn: ARN });
    expect(
      qs.commandCalls(UpdateDashboardPublishedVersionCommand)[0].args[0].input.VersionNumber,
    ).toBe(4);
  });

  it('a create whose response carries no VersionArn keeps going: the describe runs without a VersionNumber (the first version is the one it returns) and the observed number is recorded', async () => {
    qs.on(CreateDashboardCommand).resolves({ Arn: ARN, CreationStatus: 'CREATION_IN_PROGRESS' });
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 1 } },
    });
    const r = await executeStep(step('create-dashboard', 'CREATION_SUCCESSFUL'), ctx());
    expect(r).toMatchObject({ status: 'applied', versionNumber: 1, arn: ARN });
    expect(qs.commandCalls(DescribeDashboardCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DashboardId: 'sales-dash',
    });
  });

  it('a wait that ends in a failure status keeps what was sent: the failed result carries arn, resourceId, versionNumber and the observed finalStatus', async () => {
    qs.on(CreateDashboardCommand).resolves({ Arn: ARN, VersionArn: `${ARN}/version/1` });
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: {
        Version: {
          Status: 'CREATION_FAILED',
          VersionNumber: 1,
          Errors: [{ Type: 'DATA_SET_NOT_FOUND', Message: 'orders-ds missing' }],
        },
      },
    });
    const r = await executeStep(step('create-dashboard', 'CREATION_SUCCESSFUL'), ctx());
    expect(r).toMatchObject({
      status: 'failed',
      arn: ARN,
      resourceId: 'sales-dash',
      versionNumber: 1,
      finalStatus: 'CREATION_FAILED',
    });
    expect(r.error).toMatch(/^WaitFailedError: resource reached CREATION_FAILED/);
    expect(summarize(r)).toMatchObject({
      status: 'failed',
      versionNumber: 1,
      finalStatus: 'CREATION_FAILED',
    });
  });

  it('a wait that times out keeps what was sent too, with no finalStatus (the timeout error carries none), and both shapes survive the apply result file as written and read back', async () => {
    {
      qs.on(CreateDashboardCommand).resolves({ Arn: ARN, VersionArn: `${ARN}/version/1` });
      qs.on(DescribeDashboardCommand).resolves({
        Dashboard: { Version: { Status: 'CREATION_IN_PROGRESS', VersionNumber: 1 } },
      });
      const timedOut = await executeStep(step('create-dashboard', 'CREATION_SUCCESSFUL'), {
        ...ctx(),
        waiter: { ...fast, timeoutMs: 0 },
      });
      expect(timedOut).toMatchObject({
        status: 'failed',
        arn: ARN,
        resourceId: 'sales-dash',
        versionNumber: 1,
      });
      expect(timedOut.finalStatus).toBeUndefined();
      expect(timedOut.error).toMatch(/^WaitTimeoutError: resource is still CREATION_IN_PROGRESS/);

      qs.on(DescribeDashboardCommand).resolves({
        Dashboard: { Version: { Status: 'CREATION_FAILED', VersionNumber: 1 } },
      });
      const failed = await executeStep(step('create-dashboard', 'CREATION_SUCCESSFUL'), ctx());

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-exec-'));
      try {
        const planFile = path.join(dir, 'x.plan.json');
        writeApplyResult(planFile, {
          version: 1,
          plan: planFile,
          account: '123456789012',
          region: 'us-east-1',
          startedAt: 't0',
          finishedAt: 't1',
          outcome: 'failed',
          steps: [failed, timedOut],
        });
        const back = JSON.parse(fs.readFileSync(applyResultPath(planFile), 'utf8')) as {
          steps: StepResult[];
        };
        expect(back.steps[0]).toMatchObject({
          status: 'failed',
          arn: ARN,
          resourceId: 'sales-dash',
          versionNumber: 1,
          finalStatus: 'CREATION_FAILED',
        });
        expect(back.steps[1]).toMatchObject({
          status: 'failed',
          arn: ARN,
          resourceId: 'sales-dash',
          versionNumber: 1,
        });
        expect(back.steps[1]).not.toHaveProperty('finalStatus');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it(`reads a not-found on the first polls after a create as pending (read-after-create), up to ${NOT_FOUND_GRACE_POLLS} polls`, async () => {
    const notFound = () => new ResourceNotFoundException({ $metadata: {}, message: 'not yet' });
    qs.on(CreateDashboardCommand).resolves({ Arn: ARN, VersionArn: `${ARN}/version/1` });
    qs.on(DescribeDashboardCommand)
      .rejectsOnce(notFound())
      .rejectsOnce(notFound())
      .resolves({ Dashboard: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 1 } } });
    const r = await executeStep(step('create-dashboard', 'CREATION_SUCCESSFUL'), ctx());
    expect(r).toMatchObject({
      status: 'applied',
      versionNumber: 1,
      finalStatus: 'CREATION_SUCCESSFUL',
    });
    expect(qs.commandCalls(DescribeDashboardCommand)).toHaveLength(3);
  });

  it(`refuses a create as disappeared only after ${NOT_FOUND_GRACE_POLLS} not-found polls, keeping what was sent`, async () => {
    qs.on(CreateDashboardCommand).resolves({ Arn: ARN, VersionArn: `${ARN}/version/1` });
    qs.on(DescribeDashboardCommand).rejects(
      new ResourceNotFoundException({ $metadata: {}, message: 'gone' }),
    );
    const r = await executeStep(step('create-dashboard', 'CREATION_SUCCESSFUL'), ctx());
    expect(r).toMatchObject({
      status: 'failed',
      error: 'CliExitError: Dashboard sales-dash disappeared while waiting',
      arn: ARN,
      resourceId: 'sales-dash',
      versionNumber: 1,
    });
    expect(qs.commandCalls(DescribeDashboardCommand)).toHaveLength(NOT_FOUND_GRACE_POLLS + 1);
  });

  it('refuses an update as disappeared on the first not-found: its resource existed when the request was accepted', async () => {
    qs.on(UpdateDashboardCommand).resolves({ Arn: ARN, VersionArn: `${ARN}/version/4` });
    qs.on(DescribeDashboardCommand).rejects(
      new ResourceNotFoundException({ $metadata: {}, message: 'gone' }),
    );
    const r = await executeStep(step('update-dashboard', 'UPDATE_SUCCESSFUL'), ctx());
    expect(r).toMatchObject({
      status: 'failed',
      error: 'CliExitError: Dashboard sales-dash disappeared while waiting',
      versionNumber: 4,
    });
    expect(qs.commandCalls(DescribeDashboardCommand)).toHaveLength(1);
  });

  it('a step outcome cannot carry a status: the type refuses it', () => {
    // @ts-expect-error status is executeStep's alone; run() cannot overwrite it
    const bad: StepOutcome = { status: 'skipped' };
    const good: StepOutcome = { arn: ARN, resourceId: 'sales-dash' };
    expect(bad).toBeDefined();
    expect(good.arn).toBe(ARN);
  });

  it.each([
    [
      ResourceType.DATA_SOURCE,
      'update-data-source-permissions',
      UpdateDataSourcePermissionsCommand,
      'DataSourceId',
      'DataSourceArn',
    ],
    [
      ResourceType.DATA_SET,
      'update-data-set-permissions',
      UpdateDataSetPermissionsCommand,
      'DataSetId',
      'DataSetArn',
    ],
    [
      ResourceType.ANALYSIS,
      'update-analysis-permissions',
      UpdateAnalysisPermissionsCommand,
      'AnalysisId',
      'AnalysisArn',
    ],
    [
      ResourceType.DASHBOARD,
      'update-dashboard-permissions',
      UpdateDashboardPermissionsCommand,
      'DashboardId',
      'DashboardArn',
    ],
    [
      ResourceType.THEME,
      'update-theme-permissions',
      UpdateThemePermissionsCommand,
      'ThemeId',
      'ThemeArn',
    ],
    [
      ResourceType.TOPIC,
      'update-topic-permissions',
      UpdateTopicPermissionsCommand,
      'TopicId',
      'TopicArn',
    ],
    [
      ResourceType.FOLDER,
      'update-folder-permissions',
      UpdateFolderPermissionsCommand,
      'FolderId',
      'Arn',
    ],
    [
      ResourceType.TOPIC_V2,
      'update-topic-permissions-v2',
      UpdateTopicPermissionsV2Command,
      'TopicId',
      'TopicArn',
    ],
    // The Space responses spell the arn with a lowercase first letter.
    [
      ResourceType.SPACE,
      'update-space-permissions',
      UpdateSpacePermissionsCommand,
      'SpaceId',
      'spaceArn',
    ],
  ] as const)(
    '%s permissions: the response arn is read from %s',
    async (type, operation, Command, idMember, arnMember) => {
      // The nine classes differ only in their input and output types; the mock is keyed on the class object itself.
      const command = Command as unknown as typeof UpdateDashboardPermissionsCommand;
      const arn = `arn:aws:quicksight:us-east-1:123456789012:${type.toLowerCase()}/id-1`;
      qs.on(command).resolves({ [arnMember]: arn } as never);
      const body = {
        AwsAccountId: '123456789012',
        [idMember]: 'id-1',
        GrantPermissions: [{ Principal: 'p', Actions: ['quicksight:Describe'] }],
      };
      const op = operation as unknown as PlanStep['operation'];
      const r = await executeStep(step(op, null, body), ctx());
      expect(r).toMatchObject({ status: 'applied', arn, resourceId: 'id-1' });
      expect(qs.commandCalls(command)[0].args[0].input).toEqual(body);
    },
  );

  it.each([
    ['create-topic', CreateTopicCommand],
    ['update-topic', UpdateTopicCommand],
    ['update-topic-permissions', UpdateTopicPermissionsCommand],
    ['create-topic-v2', CreateTopicV2Command],
    ['update-topic-v2', UpdateTopicV2Command],
    ['update-topic-permissions-v2', UpdateTopicPermissionsV2Command],
  ] as const)(
    'the topic step %s sends its own command once and none of its five neighbors',
    async (operation, Command) => {
      // The six classes differ only in their input and output types; the mock is keyed on the class object itself.
      const asClass = (c: unknown): typeof UpdateDashboardPermissionsCommand =>
        c as typeof UpdateDashboardPermissionsCommand;
      const topicCommands = [
        CreateTopicCommand,
        UpdateTopicCommand,
        UpdateTopicPermissionsCommand,
        CreateTopicV2Command,
        UpdateTopicV2Command,
        UpdateTopicPermissionsV2Command,
      ];
      qs.on(asClass(Command)).resolves({ TopicId: 'ask' } as never);
      const body = { AwsAccountId: '123456789012', TopicId: 'ask' };
      const r = await executeStep(step(operation, null, body), ctx());
      expect(r).toMatchObject({ status: 'applied', resourceId: 'ask' });
      for (const other of topicCommands) {
        expect(qs.commandCalls(asClass(other))).toHaveLength(other === Command ? 1 : 0);
      }
      expect(qs.commandCalls(asClass(Command))[0].args[0].input).toEqual(body);
    },
  );

  it('records the note its row declares on an applied update step and on no other result: a TopicV2 update carries the PublishOption note and the summary hands it on, while its create, its grant, a failed update, the Topic update and a TopicV2 update whose body carries PublishOption itself carry none', async () => {
    const note = 'PublishOption is not sent; whether the update is published is not measured';
    const body = { AwsAccountId: '123456789012', TopicId: 'ask', Topic: { Name: 'Ask' } };
    const asClass = (c: unknown): typeof UpdateDashboardPermissionsCommand =>
      c as typeof UpdateDashboardPermissionsCommand;
    const applied = async (operation: PlanStep['operation'], Command: unknown) => {
      qs.reset();
      qs.on(asClass(Command)).resolves({ TopicId: 'ask' } as never);
      return executeStep(step(operation, null, body), ctx());
    };
    const update = await applied('update-topic-v2', UpdateTopicV2Command);
    expect(update).toMatchObject({ status: 'applied', note });
    expect(summarize(update)).toEqual({
      constructPath: 'app/Sales',
      operation: 'update-topic-v2',
      status: 'applied',
      note,
    });
    for (const [operation, Command] of [
      ['create-topic-v2', CreateTopicV2Command],
      ['update-topic-permissions-v2', UpdateTopicPermissionsV2Command],
      ['update-topic', UpdateTopicCommand],
    ] as const) {
      const result = await applied(operation, Command);
      expect(result.status).toBe('applied');
      expect('note' in result).toBe(false);
      expect('note' in summarize(result)).toBe(false);
    }
    // A body that carries PublishOption itself (a plan edited by hand, a library caller) is sent whole, so no note says it is not.
    const published = { ...body, PublishOption: 'PUBLISH' };
    qs.reset();
    qs.on(UpdateTopicV2Command).resolves({ TopicId: 'ask' } as never);
    const sends = await executeStep(step('update-topic-v2', null, published), ctx());
    expect(sends.status).toBe('applied');
    expect('note' in sends).toBe(false);
    expect('note' in summarize(sends)).toBe(false);
    expect(qs.commandCalls(UpdateTopicV2Command)[0].args[0].input).toEqual(published);
    qs.reset();
    qs.on(UpdateTopicV2Command).rejects(new Error('boom'));
    const failed = await executeStep(step('update-topic-v2', null, body), ctx());
    expect(failed.status).toBe('failed');
    expect('note' in failed).toBe(false);
  });

  it('create-space and update-space: each request goes to its own command as given, the arn is read from spaceArn and no wait follows', async () => {
    const arn = 'arn:aws:quicksight:us-east-1:123456789012:space/hub';
    const body = {
      AwsAccountId: '123456789012',
      SpaceId: 'hub',
      Name: 'Hub',
      Description: 'Ask about sales',
    };
    qs.on(CreateSpaceCommand).resolves({ spaceId: 'hub', spaceArn: arn });
    const created = await executeStep(step('create-space', null, body, 'app/Hub'), ctx());
    expect(created).toMatchObject({ status: 'applied', arn, resourceId: 'hub' });
    expect(created.finalStatus).toBeUndefined();
    expect(qs.commandCalls(CreateSpaceCommand)[0].args[0].input).toEqual(body);
    qs.on(UpdateSpaceCommand).resolves({ spaceId: 'hub', spaceArn: arn });
    const updated = await executeStep(step('update-space', null, body, 'app/Hub'), ctx());
    expect(updated).toMatchObject({ status: 'applied', arn, resourceId: 'hub' });
    expect(qs.commandCalls(UpdateSpaceCommand)[0].args[0].input).toEqual(body);
    // Neither request went to the other's command, no describe of the space was sent (a Space step waits on none), and neither
    // sent the resources or the grants, which are steps of their own.
    expect(qs.commandCalls(CreateSpaceCommand)).toHaveLength(1);
    expect(qs.commandCalls(UpdateSpaceCommand)).toHaveLength(1);
    expect(qs.commandCalls(DescribeSpaceCommand)).toHaveLength(0);
    expect(qs.commandCalls(UpdateSpaceResourcesCommand)).toHaveLength(0);
    expect(qs.commandCalls(UpdateSpacePermissionsCommand)).toHaveLength(0);
  });

  it('update-space-resources: the request goes to UpdateSpaceResources as given, the arn is read from spaceArn, no wait follows, and nothing else is sent', async () => {
    const arn = 'arn:aws:quicksight:us-east-1:123456789012:space/hub';
    const body = {
      AwsAccountId: '123456789012',
      SpaceId: 'hub',
      AddResources: [
        {
          ResourceType: 'DATA_SET',
          ResourceDetails: {
            resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders',
          },
        },
      ],
    };
    qs.on(UpdateSpaceResourcesCommand).resolves({ spaceId: 'hub', spaceArn: arn });
    const r = await executeStep(step('update-space-resources', null, body, 'app/Hub'), ctx());
    expect(r).toMatchObject({ status: 'applied', arn, resourceId: 'hub' });
    expect(r.finalStatus).toBeUndefined();
    expect(qs.commandCalls(UpdateSpaceResourcesCommand)).toHaveLength(1);
    expect(qs.commandCalls(UpdateSpaceResourcesCommand)[0].args[0].input).toEqual(body);
    // The step is a request of its own: no create, no update, no grant and no describe went with it.
    expect(qs.calls()).toHaveLength(1);
  });

  it('update-space-resources: an answer that lists a resource it could not add fails the step and names each one, because the service answers 200 for it', async () => {
    const orders = 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders';
    const docs = 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/docs';
    const body = {
      AwsAccountId: '123456789012',
      SpaceId: 'hub',
      AddResources: [
        { ResourceType: 'DATA_SET', ResourceDetails: { resourceArn: orders } },
        { ResourceType: 'KNOWLEDGE_BASE', ResourceDetails: { resourceArn: docs } },
      ],
    };
    qs.on(UpdateSpaceResourcesCommand).resolves({
      spaceId: 'hub',
      spaceArn: 'arn:aws:quicksight:us-east-1:123456789012:space/hub',
      FailedResourceOperations: [
        {
          ResourceType: 'DATA_SET',
          ResourceDetails: { resourceArn: orders },
          ErrorMessage: 'the data set does not exist',
        },
        { ResourceType: 'KNOWLEDGE_BASE', ErrorMessage: 'no access' },
      ],
    });
    const r = await executeStep(step('update-space-resources', null, body, 'app/Hub'), ctx());
    expect(r.status).toBe('failed');
    expect(r.error).toBe(
      `CliExitError: Space hub: UpdateSpaceResources could not add 2 resource(s): DATA_SET ${orders}: the data set does not exist; KNOWLEDGE_BASE (no arn): no access`,
    );
    // An empty list is the success it looks like, and so is an absent one (the first row above).
    qs.reset();
    qs.on(UpdateSpaceResourcesCommand).resolves({ spaceId: 'hub', FailedResourceOperations: [] });
    expect(
      (await executeStep(step('update-space-resources', null, body, 'app/Hub'), ctx())).status,
    ).toBe('applied');
  });

  // A flow is not plannable: the service assigns its FlowId, so no plan holds a flow step. A step built by hand and handed to
  // executeStep is refused by its type and sends nothing, and a FlowId in its body does not get it through to CreateFlow.
  const FLOW_BODY = {
    AwsAccountId: '123456789012',
    Name: 'Onboarding',
    FlowDefinition: { nodes: [] },
  };
  const GRANT = [{ Principal: 'p', Actions: ['quicksight:DescribeFlow'] }];
  it.each([
    ['create-flow', 'with no FlowId', FLOW_BODY],
    ['create-flow', 'with a FlowId', { ...FLOW_BODY, FlowId: 'a-flow-id' }],
    ['update-flow', 'with a FlowId', { ...FLOW_BODY, FlowId: 'a-flow-id' }],
    [
      'update-flow-permissions',
      'with a FlowId',
      { AwsAccountId: '123456789012', FlowId: 'a-flow-id', GrantPermissions: GRANT },
    ],
  ] as const)(
    '%s %s: the step fails by its type and nothing is sent',
    async (operation, _what, body) => {
      const r = await executeStep(step(operation, null, body, 'app/Onboarding'), ctx());
      expect(r.status).toBe('failed');
      expect(r.error).toContain(
        `${operation} for app/Onboarding: Flow is not planned or applied by cfq: the service assigns a flow its FlowId when CreateFlow answers`,
      );
      expect(qs.calls()).toHaveLength(0);
    },
  );

  it('measures elapsedMs with the injected clock', async () => {
    qs.on(UpdateDashboardPermissionsCommand).resolves({ DashboardArn: ARN });
    const now = jest.fn().mockReturnValueOnce(1_000).mockReturnValueOnce(1_250);
    const r = await executeStep(step('update-dashboard-permissions', null, dashBody), {
      ...ctx(),
      now: now as () => number,
    });
    expect(r.elapsedMs).toBe(250);
    expect(now).toHaveBeenCalledTimes(2);
  });

  it('update-theme: waits on the version parsed from the theme response and records it', async () => {
    const themeArn = 'arn:aws:quicksight:us-east-1:123456789012:theme/brand';
    qs.on(UpdateThemeCommand).resolves({ Arn: themeArn, VersionArn: `${themeArn}/version/3` });
    qs.on(DescribeThemeCommand).resolves({
      Theme: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 3 } },
    });
    const body = { AwsAccountId: '123456789012', ThemeId: 'brand', Name: 'Brand' };
    const r = await executeStep(step('update-theme', 'UPDATE_SUCCESSFUL', body), ctx());
    expect(r).toMatchObject({
      status: 'applied',
      arn: themeArn,
      resourceId: 'brand',
      versionNumber: 3,
      finalStatus: 'CREATION_SUCCESSFUL',
    });
    expect(qs.commandCalls(DescribeThemeCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      ThemeId: 'brand',
      VersionNumber: 3,
    });
  });
});
