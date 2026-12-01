// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CreateDataSetCommand,
  CreateDataSourceCommand,
  CreateTopicV2Command,
  DescribeDashboardCommand,
  DescribeDataSourceCommand,
  QuickSightClient,
  UpdateDashboardCommand,
  UpdateDashboardPermissionsCommand,
  UpdateDashboardPublishedVersionCommand,
  UpdateTopicV2Command,
} from '@aws-sdk/client-quicksight';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { mockClient } from 'aws-sdk-client-mock';
import {
  ApplyResult,
  applyResultPath,
  redactCredentials,
  runApply,
  writeApplyResult,
} from '../../src/commands/apply';
import { ApplyResultWriteError, CliExitError } from '../../src/errors';
import { planDigest, stableJson } from '../../src/plan/writePlan';
import { Io, runCli } from '../../src/run';

// The real provider factory, wrapped so a row can read the options it was given: aws-sdk-client-mock
// replaces `send` on the client prototype, so nothing on a client shows which profile its
// credentials came from.
jest.mock('@aws-sdk/credential-providers', () => {
  const actual = jest.requireActual<typeof import('@aws-sdk/credential-providers')>(
    '@aws-sdk/credential-providers',
  );
  return { ...actual, fromNodeProviderChain: jest.fn(actual.fromNodeProviderChain) };
});

const qs = mockClient(QuickSightClient);
const sts = mockClient(STSClient);
const ARN = 'arn:aws:quicksight:us-east-1:123456789012:dashboard/sales-dash';
const SUFFIX_TEXT = '--plan must end in .plan.json (the gitignore guidance covers *.plan.json)';

function io(answer = 'y', tty = true): Io & { out: string[]; err: string[]; asked: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  return {
    out,
    err,
    asked,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    stdinIsTTY: tty,
    prompt: async (q) => {
      asked.push(q);
      return answer;
    },
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Writes a plan with its digest recomputed over its content, as `cfq plan` does. */
function writeHashed(file: string, body: Record<string, unknown>): void {
  const rest = { ...body };
  delete rest.digest;
  fs.writeFileSync(file, stableJson({ ...rest, digest: planDigest(rest as never) }));
}

/** A plan as `cfq plan` writes it: one file named *.plan.json, every request body inlined in `input`. */
function writePlanFixture(dir: string): string {
  const plan = {
    version: 1,
    account: '123456789012',
    region: 'us-east-1',
    assembly: 'cfq.out',
    steps: [
      {
        constructPath: 'app/Orders',
        operation: 'create-data-set',
        input: {
          AwsAccountId: '123456789012',
          DataSetId: 'orders-ds',
          Name: 'Orders',
          ImportMode: 'DIRECT_QUERY',
          PhysicalTableMap: {},
        },
        waitFor: null,
      },
      {
        constructPath: 'app/Sales',
        operation: 'update-dashboard',
        input: {
          AwsAccountId: '123456789012',
          DashboardId: 'sales-dash',
          Name: 'Sales',
          Definition: {},
        },
        waitFor: 'UPDATE_SUCCESSFUL',
      },
      {
        constructPath: 'app/Sales',
        operation: 'update-dashboard-published-version',
        input: null,
        waitFor: null,
      },
      {
        constructPath: 'app/Sales',
        operation: 'update-dashboard-permissions',
        input: {
          AwsAccountId: '123456789012',
          DashboardId: 'sales-dash',
          GrantPermissions: [{ Principal: 'p', Actions: ['quicksight:DescribeDashboard'] }],
        },
        waitFor: null,
      },
    ],
  };
  const file = path.join(dir, 'cfq.plan.json');
  writeHashed(file, plan);
  return file;
}

describe('redactCredentials with a __proto__ key', () => {
  it('keeps a key named __proto__ as an own data member and redacts Credentials under it', () => {
    const input = JSON.parse('{"__proto__":{"Credentials":{"Password":"x"}},"Name":"n"}');
    const out = redactCredentials(input) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(['__proto__', 'Name']);
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')!.value).toEqual({
      Credentials: '<redacted>',
    });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });
});

describe('cfq apply', () => {
  let dir: string;
  let planFile: string;
  let resultFile: string;
  beforeEach(() => {
    jest.mocked(fromNodeProviderChain).mockClear();
    qs.reset();
    sts.reset();
    sts.on(GetCallerIdentityCommand).resolves({ Account: '123456789012' });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-apply-'));
    planFile = writePlanFixture(dir);
    resultFile = path.join(dir, 'cfq.apply.json'); // <planPath minus .plan.json>.apply.json
    qs.on(CreateDataSetCommand).resolves({
      Arn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders-ds',
    });
    qs.on(UpdateDashboardCommand).resolves({ Arn: ARN, VersionArn: `${ARN}/version/2` });
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 2 } },
    });
    qs.on(UpdateDashboardPublishedVersionCommand).resolves({ DashboardArn: ARN });
    qs.on(UpdateDashboardPermissionsCommand).resolves({ DashboardArn: ARN });
  });

  it('refuses a bad waiter option before the first request: no identity read, no QuickSight call, no result file', async () => {
    const p = runApply({ plan: planFile, yes: true, waiter: { factor: 0.5 } });
    await expect(p).rejects.toBeInstanceOf(CliExitError);
    await expect(p).rejects.toThrow(/factor must be >= 1, got 0\.5/);
    expect(sts.commandCalls(GetCallerIdentityCommand)).toHaveLength(0);
    expect(qs.calls()).toHaveLength(0);
    expect(fs.existsSync(resultFile)).toBe(false);
  });

  it('runs every step in order with --yes, writes <planPath minus .plan.json>.apply.json (mode 0600) and exits 0', async () => {
    const o = io();
    const code = await runCli(['apply', '--plan', planFile, '--yes'], o);
    expect(code).toBe(0);
    expect(o.asked).toHaveLength(0);
    expect(applyResultPath(planFile)).toBe(resultFile);
    expect(fs.readdirSync(dir).sort()).toEqual(['cfq.apply.json', 'cfq.plan.json']);
    expect(fs.statSync(resultFile).mode & 0o777).toBe(0o600);
    // the identity is always read from STS, with no --profile given
    expect(sts.commandCalls(GetCallerIdentityCommand)).toHaveLength(1);
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    expect(result.plan).toBe(planFile);
    expect(result.outcome).toBe('succeeded');
    expect(result.steps.map((s: { status: string }) => s.status)).toEqual([
      'applied',
      'applied',
      'applied',
      'applied',
    ]);
    expect(result.steps[1].step.operation).toBe('update-dashboard');
    expect(result.steps[1].versionNumber).toBe(2);
    expect(result.steps[1].finalStatus).toBe('CREATION_SUCCESSFUL');
    expect(
      qs.commandCalls(UpdateDashboardPublishedVersionCommand)[0].args[0].input.VersionNumber,
    ).toBe(2);
    expect(o.out.join('')).toContain(
      'https://us-east-1.quicksight.aws.amazon.com/sn/dashboards/sales-dash',
    );
    // One link, printed after the dashboard update: the publish and permissions steps of the same dashboard print none, because
    // the link follows the two names the dashboard row declares for a create and an update, matched whole.
    expect(o.out.join('').split('/sn/dashboards/sales-dash')).toHaveLength(2);
    // No dashboard row declares an update note, so none is printed for this plan.
    expect(o.out.join('')).not.toContain('note:');
  });

  it("prints the note a row declares for its update step after that step's ok, and none after a create: a TopicV2 update says PublishOption is not sent, so the ok is not read as a publish", async () => {
    const topicPlan = path.join(dir, 'topic.plan.json');
    const input = { AwsAccountId: '123456789012', TopicId: 'ask', Topic: { Name: 'Ask' } };
    writeHashed(topicPlan, {
      version: 1,
      account: '123456789012',
      region: 'us-east-1',
      assembly: 'cfq.out',
      steps: [
        { constructPath: 'app/Ask', operation: 'create-topic-v2', input, waitFor: null },
        { constructPath: 'app/Ask', operation: 'update-topic-v2', input, waitFor: null },
      ],
    });
    const arn = 'arn:aws:quicksight:us-east-1:123456789012:topic/ask';
    qs.on(CreateTopicV2Command).resolves({ Arn: arn, TopicId: 'ask' });
    qs.on(UpdateTopicV2Command).resolves({ Arn: arn, TopicId: 'ask' });
    const o = io();
    expect(await runCli(['apply', '--plan', topicPlan, '--yes'], o)).toBe(0);
    const text = o.out.join('');
    // The create's ok is followed by the next step at once; the update's ok is followed by its note.
    expect(text).toContain('[1/2] create-topic-v2 app/Ask ... ok\n[2/2] update-topic-v2 app/Ask');
    expect(text).toContain(
      ' ok\n    note: PublishOption is not sent; whether the update is published is not measured\n',
    );
    expect(text.split('note:')).toHaveLength(2);
    // The result file keeps the note with the step it belongs to, where the MCP apply tool's rows and a later reader find it.
    const recorded = JSON.parse(fs.readFileSync(applyResultPath(topicPlan), 'utf8')) as {
      steps: { step: { operation: string }; note?: string }[];
    };
    expect(recorded.steps.map((s) => [s.step.operation, s.note])).toEqual([
      ['create-topic-v2', undefined],
      [
        'update-topic-v2',
        'PublishOption is not sent; whether the update is published is not measured',
      ],
    ]);
  });

  it('asks for confirmation on a TTY and proceeds on y', async () => {
    const o = io('y', true);
    expect(await runCli(['apply', '--plan', planFile], o)).toBe(0);
    expect(o.asked[0]).toMatch(
      /Apply 4 steps to account 123456789012 in region us-east-1\? \[y\/N\] /,
    );
  });

  it('refuses on any other answer and makes no call', async () => {
    const o = io('n', true);
    expect(await runCli(['apply', '--plan', planFile], o)).toBe(2);
    expect(o.err.join('')).toMatch(/no changes made/);
    expect(qs.calls()).toHaveLength(0);
  });

  it('refuses without --yes when stdin is not a TTY', async () => {
    const o = io('y', false);
    expect(await runCli(['apply', '--plan', planFile], o)).toBe(2);
    expect(o.err.join('')).toMatch(
      /stdin is not a terminal; pass --yes to apply without confirmation/,
    );
    expect(qs.calls()).toHaveLength(0);
  });

  it('stops at the first failure, marks the rest skipped, writes the result and exits 2', async () => {
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: {
        Version: {
          Status: 'CREATION_FAILED',
          VersionNumber: 2,
          Errors: [{ Type: 'INTERNAL_FAILURE', Message: 'bad' }],
        },
      },
    });
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o)).toBe(2);
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    expect(result.outcome).toBe('failed');
    expect(result.steps.map((s: { status: string }) => s.status)).toEqual([
      'applied',
      'failed',
      'skipped',
      'skipped',
    ]);
    expect(result.steps[1].error).toMatch(/^WaitFailedError: /);
    // the publish step is skipped with the failed update named as its reason, never attempted
    expect(result.steps[2].error).toBe(
      'not attempted: step 2 update-dashboard for app/Sales failed',
    );
    expect(qs.commandCalls(UpdateDashboardPublishedVersionCommand)).toHaveLength(0);
    expect(o.err.join('')).toMatch(/app\/Sales update-dashboard failed: .*CREATION_FAILED/s);
  });

  it('refuses with the fixed one line when --profile resolves to another account than the plan', async () => {
    sts.on(GetCallerIdentityCommand).resolves({ Account: 'other-account' });
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes', '--profile', 'other'], o)).toBe(2);
    expect(o.err).toEqual([
      'cfq apply: the resolved credentials are account other-account in us-east-1; the plan was made for 123456789012 in us-east-1\n',
    ]);
    expect(qs.calls()).toHaveLength(0);
    // the profile reached the credential provider factory, once, before the identity call
    expect(fromNodeProviderChain).toHaveBeenCalledTimes(1);
    expect(fromNodeProviderChain).toHaveBeenCalledWith({ profile: 'other' });
    // the library throws the named class; the MCP apply tool maps it to isError with the same text
    await expect(runApply({ plan: planFile, yes: true })).rejects.toMatchObject({
      name: 'PlanIdentityError',
      account: 'other-account',
      region: 'us-east-1',
      planAccount: '123456789012',
      planRegion: 'us-east-1',
    });
  });

  it('refuses the same way with no --profile when the default chain resolves to another account', async () => {
    sts.on(GetCallerIdentityCommand).resolves({ Account: 'other-account' });
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o)).toBe(2);
    expect(o.err).toEqual([
      'cfq apply: the resolved credentials are account other-account in us-east-1; the plan was made for 123456789012 in us-east-1\n',
    ]);
    expect(sts.commandCalls(GetCallerIdentityCommand)).toHaveLength(1);
    expect(qs.calls()).toHaveLength(0);
    expect(fs.existsSync(resultFile)).toBe(false);
    // no --profile: the provider chain is built with no profile option at all
    expect(fromNodeProviderChain).toHaveBeenCalledWith({});
  });

  it("refuses an explicit --region that differs from the plan region, after the one STS call and before any QuickSight call; with no --region, Plan.region is used and the chain's AWS_REGION is ignored", async () => {
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes', '--region', 'eu-west-1'], o)).toBe(
      2,
    );
    // <r> is the region the run would have used: the explicit one here, never undefined
    expect(o.err).toEqual([
      'cfq apply: the resolved credentials are account 123456789012 in eu-west-1; the plan was made for 123456789012 in us-east-1\n',
    ]);
    expect(sts.commandCalls(GetCallerIdentityCommand)).toHaveLength(1);
    expect(qs.calls()).toHaveLength(0);
    const saved = { ...process.env };
    process.env.AWS_REGION = 'eu-west-1';
    process.env.AWS_DEFAULT_REGION = 'eu-west-1';
    try {
      const o2 = io();
      // the chain names another region and is ignored: every call goes to the plan's us-east-1
      expect(await runCli(['apply', '--plan', planFile, '--yes'], o2)).toBe(0);
      expect(o2.err).toEqual([]);
      expect(qs.commandCalls(UpdateDashboardCommand)).toHaveLength(1);
      // the mocked `send` hides the client, so read the configured region off the client that made the call
      const quicksightClient = qs.commandCalls(UpdateDashboardCommand)[0]
        .thisValue as QuickSightClient;
      expect(await quicksightClient.config.region()).toBe('us-east-1');
      const stsClient = sts.commandCalls(GetCallerIdentityCommand).slice(-1)[0]
        .thisValue as STSClient;
      expect(await stsClient.config.region()).toBe('us-east-1');
      delete process.env.AWS_REGION;
      delete process.env.AWS_DEFAULT_REGION;
      // a chain naming no region at all (a CI runner) is not a refusal either: Plan.region is the region
      expect(await runCli(['apply', '--plan', planFile, '--yes'], io())).toBe(0);
    } finally {
      process.env = saved;
    }
  });

  it('a mistyped --region reads the one-line refusal, and the identity call still goes to the plan region', async () => {
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes', '--region', 'us-east1'], o)).toBe(2);
    expect(o.err).toEqual([
      'cfq apply: the resolved credentials are account 123456789012 in us-east1; the plan was made for 123456789012 in us-east-1\n',
    ]);
    const calls = sts.commandCalls(GetCallerIdentityCommand);
    expect(calls).toHaveLength(1);
    // the account does not depend on the region, so the request is never aimed at a host that may not exist
    expect(await (calls[0].thisValue as STSClient).config.region()).toBe('us-east-1');
    expect(qs.calls()).toHaveLength(0);
    expect(fs.existsSync(resultFile)).toBe(false);
  });

  describe('a usage error is a CommanderError runCli maps to exit 2, with the text on Io stderr', () => {
    let exitSpy: jest.SpyInstance;
    beforeEach(() => {
      // A call to process.exit would end the test worker; the spy turns it into a failure of the row.
      exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('process.exit called');
      }) as never);
    });
    afterEach(() => {
      exitSpy.mockRestore();
    });

    it.each([
      ['no --plan', ['apply'], "error: required option '--plan <file>' not specified\n"],
      [
        'an unknown option',
        ['apply', '--plan', 'x.plan.json', '--bogus'],
        "error: unknown option '--bogus'\n",
      ],
      [
        '--region with no value',
        ['apply', '--plan', 'x.plan.json', '--region'],
        "error: option '--region <region>' argument missing\n",
      ],
    ])('cfq apply with %s', async (_title, argv, text) => {
      const o = io();
      expect(await runCli(argv, o)).toBe(2);
      expect(o.err.join('')).toBe(text);
      expect(o.out).toEqual([]);
      expect(exitSpy).not.toHaveBeenCalled();
      expect(sts.calls()).toHaveLength(0);
      expect(qs.calls()).toHaveLength(0);
    });
  });

  it('refuses a plan whose digest does not match its content, before any call (an edit after cfq plan wrote it)', async () => {
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    plan.steps[1].input.Name = 'Tampered';
    fs.writeFileSync(planFile, stableJson(plan)); // the old digest stays
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o)).toBe(2);
    expect(o.err.join('')).toBe(
      `cfq.plan.json: digest does not match the plan content (edited after cfq plan wrote it): the plan carries ${plan.digest}, the content hashes to ${planDigest(plan)}; run cfq plan again\n`,
    );
    expect(sts.calls()).toHaveLength(0);
    expect(qs.calls()).toHaveLength(0);
    await expect(runApply({ plan: planFile, yes: true })).rejects.toMatchObject({
      name: 'PlanDigestMismatchError',
      expected: plan.digest,
      actual: planDigest(plan),
    });
    // the digest covers every top-level member, not steps alone
    const again = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    writeHashed(planFile, again);
    const asOther = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    asOther.region = 'eu-west-1';
    fs.writeFileSync(planFile, stableJson(asOther));
    const o3 = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o3)).toBe(2);
    // the message, not the exit code alone: the old digest no longer matches the edited region
    expect(o3.err.join('')).toBe(
      `cfq.plan.json: digest does not match the plan content (edited after cfq plan wrote it): the plan carries ${asOther.digest}, the content hashes to ${planDigest(asOther)}; run cfq plan again\n`,
    );
    expect(sts.calls()).toHaveLength(0);
  });

  it('reports a plan file that carries no digest with PlanDigestMismatchError, an empty expected digest and the recomputed one as actual', async () => {
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    delete plan.digest;
    fs.writeFileSync(planFile, stableJson(plan));
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o)).toBe(2);
    expect(o.err.join('')).toBe(`cfq.plan.json carries no digest; actual ${planDigest(plan)}\n`);
    await expect(runApply({ plan: planFile, yes: true })).rejects.toMatchObject({
      name: 'PlanDigestMismatchError',
      expected: '',
      actual: planDigest(plan),
    });
    expect(sts.calls()).toHaveLength(0);
  });

  it('reports a plan file that is not JSON, or not an object, with PlanDigestMismatchError and an empty expected and actual, never a parse error of its own', async () => {
    for (const bytes of ['{ not json', '[1, 2]', 'null']) {
      fs.writeFileSync(planFile, bytes);
      await expect(runApply({ plan: planFile, yes: true })).rejects.toMatchObject({
        name: 'PlanDigestMismatchError',
        expected: '',
        actual: '',
      });
    }
    const o = io();
    fs.writeFileSync(planFile, '{ not json');
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o)).toBe(2);
    expect(o.err.join('')).toBe('cfq.plan.json is not a plan file (not JSON / not an object)\n');
    expect(qs.calls()).toHaveLength(0);
  });

  it('refuses a plan file whose bytes do not hash to expectedSha256, before the identity call and any QuickSight call, naming no hash; the matching sha256 applies', async () => {
    const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex');
    const checked = sha(fs.readFileSync(planFile));
    // A file swapped after it was checked reads as bytes whose hash is not the one named by the call.
    const swapped = sha('another plan');
    const p = runApply({ plan: planFile, yes: true, expectedSha256: swapped });
    await expect(p).rejects.toBeInstanceOf(CliExitError);
    await expect(p).rejects.toThrow('plan file differs from the one named by the call');
    const e = await p.catch((err: Error) => err);
    expect((e as Error).message).not.toMatch(/[0-9a-f]{64}/);
    expect(sts.calls()).toHaveLength(0);
    expect(qs.calls()).toHaveLength(0);
    expect(fs.existsSync(resultFile)).toBe(false);
    const result = await runApply({ plan: planFile, yes: true, expectedSha256: checked });
    expect(result.outcome).toBe('succeeded');
    expect(sts.commandCalls(GetCallerIdentityCommand)).toHaveLength(1);
    expect(qs.calls().length).toBeGreaterThan(0);
  });

  it('apply --plan-sha256 refuses an edited plan whose digest was recomputed', async () => {
    const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex');
    const pinned = sha(fs.readFileSync(planFile));
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    plan.steps[0].input.Name = 'Edited';
    writeHashed(planFile, plan); // an editor recomputes the digest, so the digest alone accepts the file
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes', '--plan-sha256', pinned], o)).toBe(
      2,
    );
    expect(o.err.join('')).toContain('plan file differs from the one named by the call');
    expect(sts.calls()).toHaveLength(0);
    expect(qs.calls()).toHaveLength(0);
    expect(fs.existsSync(resultFile)).toBe(false);
  });

  it('a malformed --plan-sha256 is a usage refusal before anything is read', async () => {
    const missing = path.join(dir, 'absent.plan.json');
    for (const bad of ['zz', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64)]) {
      const o = io();
      expect(await runCli(['apply', '--plan', missing, '--yes', '--plan-sha256', bad], o)).toBe(2);
      // the refusal names the option, not the unreadable plan file: nothing was read
      expect(o.err.join('')).toMatch(/--plan-sha256 must be 64 hexadecimal characters/);
      expect(o.err.join('')).not.toContain('absent.plan.json');
    }
    expect(sts.calls()).toHaveLength(0);
    expect(qs.calls()).toHaveLength(0);
  });

  it('apply without --plan-sha256 still runs on the digest alone', async () => {
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    plan.steps[0].input.Name = 'Edited';
    writeHashed(planFile, plan);
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o)).toBe(0);
    expect(qs.commandCalls(CreateDataSetCommand)).toHaveLength(1);
  });

  it('refuses a plan whose step input is a path instead of an inlined body, before any call', async () => {
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    plan.steps[1].input = 'inputs/02-app%2FSales.update-dashboard.json';
    writeHashed(planFile, plan); // a hand-edited plan with a matching digest: the shape check is what refuses it
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o)).toBe(2);
    expect(o.err.join('')).toMatch(
      /step 2 update-dashboard: input must be the inlined request body \(a JSON object\), not a path; cfq apply reads only the plan file/,
    );
    expect(qs.calls()).toHaveLength(0);
  });

  it('refuses a publish step that does not follow its update', async () => {
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    plan.steps.splice(1, 1);
    writeHashed(planFile, plan);
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o)).toBe(2);
    expect(o.err.join('')).toMatch(
      /step 2 update-dashboard-published-version must directly follow update-dashboard for app\/Sales/,
    );
  });

  it('redacts every Credentials value in the result file while the request carried it; the result is src.apply.json beside src.plan.json', async () => {
    const credentials = {
      CredentialPair: { Username: 'reporting', Password: 'not-a-real-secret' },
    };
    const body = {
      AwsAccountId: '123456789012',
      DataSourceId: 'warehouse',
      Name: 'Warehouse',
      Type: 'POSTGRESQL',
      Credentials: credentials,
    };
    const file = path.join(dir, 'src.plan.json');
    writeHashed(file, {
      version: 1,
      account: '123456789012',
      region: 'us-east-1',
      assembly: 'cfq.out',
      steps: [
        {
          constructPath: 'app/Src',
          operation: 'create-data-source',
          input: body,
          waitFor: 'CREATION_SUCCESSFUL',
        },
      ],
    });
    qs.on(CreateDataSourceCommand).resolves({
      Arn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/warehouse',
    });
    qs.on(DescribeDataSourceCommand).resolves({ DataSource: { Status: 'CREATION_SUCCESSFUL' } });
    expect(await runCli(['apply', '--plan', file, '--yes'], io())).toBe(0);
    expect(qs.commandCalls(CreateDataSourceCommand)[0].args[0].input.Credentials).toEqual(
      credentials,
    );
    const result = path.join(dir, 'src.apply.json');
    const written = fs.readFileSync(result, 'utf8');
    expect(JSON.parse(written).steps[0].step.input.Credentials).toBe('<redacted>');
    expect(written).not.toContain('not-a-real-secret');
    expect(fs.statSync(result).mode & 0o777).toBe(0o600);
  });

  it('writeApplyResult is the one writer: it returns the result path and the sha256 of the bytes it wrote, redacted, and the file holds neither applyResultPath nor applyResultSha256', () => {
    const file = path.join(dir, 'w.plan.json');
    const result = {
      version: 1 as const,
      plan: file,
      account: '123456789012',
      region: 'us-east-1',
      startedAt: 't0',
      finishedAt: 't1',
      outcome: 'succeeded' as const,
      steps: [
        {
          step: {
            constructPath: 'app/Src',
            operation: 'create-data-source' as const,
            input: { Credentials: { CredentialPair: { Password: 'not-a-real-secret' } } },
            waitFor: null,
          },
          status: 'applied' as const,
          elapsedMs: 1,
        },
      ],
    };
    const out = writeApplyResult(file, result);
    expect(out.path).toBe(path.join(dir, 'w.apply.json'));
    const bytes = fs.readFileSync(out.path);
    expect(out.sha256).toBe(crypto.createHash('sha256').update(bytes).digest('hex'));
    expect(bytes.toString('utf8')).not.toContain('not-a-real-secret');
    expect(fs.statSync(out.path).mode & 0o777).toBe(0o600);
    // a full ApplyResult is accepted too, and its two file members are dropped before serializing: a file cannot carry its own sha256
    const full: ApplyResult = {
      ...result,
      applyResultPath: 'elsewhere.apply.json',
      applyResultSha256: 'f'.repeat(64),
    };
    const again = writeApplyResult(file, full);
    expect(again.sha256).toBe(out.sha256);
    expect(JSON.parse(fs.readFileSync(out.path, 'utf8'))).not.toHaveProperty('applyResultPath');
    // only the trailing .plan.json is stripped, and a --plan without it is refused with the fixed text
    expect(applyResultPath(path.join(dir, 'x.plan.json', 'prod.plan.json'))).toBe(
      path.join(dir, 'x.plan.json', 'prod.apply.json'),
    );
    expect(() => applyResultPath(path.join(dir, 'renamed.json'))).toThrow(SUFFIX_TEXT);
    expect(() => applyResultPath(path.join(dir, 'x.plan.json', 'plan.json'))).toThrow(SUFFIX_TEXT);
    // a bare .plan.json (a suffix with no stem) refuses with the same text, so the result path is never the empty stem plus .apply.json; the suffix is stripped from the string as given, so a relative bad name draws the suffix text too
    expect(() => applyResultPath(path.join(dir, '.plan.json'))).toThrow(SUFFIX_TEXT);
    expect(() => applyResultPath('.plan.json')).toThrow(SUFFIX_TEXT);
    expect(() => applyResultPath('plan.json')).toThrow(SUFFIX_TEXT);
  });

  it("writeApplyResult writes atomically through writePrivate: the bytes go to .cfq-<random>.tmp in the same directory, opened O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY at 0600, fsync'd and renamed over the target, so a failed rename leaves no half-written result and no .cfq-*.tmp entry", () => {
    // No jest.spyOn on the `import * as fs` namespace: under esModuleInterop the namespace members are getters and apply.ts holds
    // its own binding, so a spy would measure nothing. The failing rename is made real instead: a DIRECTORY at the target path
    // makes rename(2) fail with EISDIR after the temporary was written.
    const file = path.join(dir, 'atomic.plan.json');
    const result = {
      version: 1 as const,
      plan: file,
      account: '123456789012',
      region: 'us-east-1',
      startedAt: 't0',
      finishedAt: 't1',
      outcome: 'succeeded' as const,
      steps: [
        {
          step: {
            constructPath: 'app/Src',
            operation: 'create-data-source' as const,
            input: { Name: 'x' },
            waitFor: null,
          },
          status: 'applied' as const,
          elapsedMs: 1,
        },
      ],
    };
    const out = writeApplyResult(file, result);
    expect(out.path).toBe(path.join(dir, 'atomic.apply.json'));
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('atomic'))).toEqual([
      'atomic.apply.json',
    ]);
    // the temporary was renamed away: no `.cfq-*.tmp` entry in the directory (its name is not derived from the target, so a prefix filter on `atomic` would not see it)
    expect(fs.readdirSync(dir).some((f) => f.startsWith('.cfq-') && f.endsWith('.tmp'))).toBe(
      false,
    );
    expect(fs.statSync(out.path).mode & 0o777).toBe(0o600); // the temporary's creation mode, carried by the rename
    // a second write over an existing result replaces it whole (the rename), never through a truncate-then-write
    const again = writeApplyResult(file, { ...result, finishedAt: 't2' });
    expect(JSON.parse(fs.readFileSync(again.path, 'utf8')).finishedAt).toBe('t2');
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('atomic'))).toEqual([
      'atomic.apply.json',
    ]);
    // a rename that fails: a directory at the target (holding a prior file, which stands in for "a prior result stays whole") makes
    // the rename fail with EISDIR; the temporary was written beside it and is unlinked in the finally, so no .tmp entry remains
    const blocked = path.join(dir, 'blocked.plan.json');
    fs.mkdirSync(path.join(dir, 'blocked.apply.json'));
    fs.writeFileSync(path.join(dir, 'blocked.apply.json', 'prior.json'), '{"prior":true}');
    expect(() => writeApplyResult(blocked, { ...result, plan: blocked })).toThrow(
      expect.objectContaining({ code: 'EISDIR' }),
    );
    expect(fs.readFileSync(path.join(dir, 'blocked.apply.json', 'prior.json'), 'utf8')).toBe(
      '{"prior":true}',
    ); // untouched
    // the directory alone (the plan file itself was never written for this name)
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('blocked'))).toEqual([
      'blocked.apply.json',
    ]);
    // no `.cfq-*.tmp` entry left behind: unlinked in the finally
    expect(fs.readdirSync(dir).some((f) => f.startsWith('.cfq-') && f.endsWith('.tmp'))).toBe(
      false,
    );
  });

  it('runApply fills applyResultPath and applyResultSha256 from its one writeApplyResult call, on success and on failure, returns a failed result rather than throwing, and the file holds neither', async () => {
    const ok = await runApply({ plan: planFile, yes: true });
    expect(ok.outcome).toBe('succeeded');
    expect(ok.applyResultPath).toBe(resultFile);
    const bytes = fs.readFileSync(resultFile);
    expect(ok.applyResultSha256).toBe(crypto.createHash('sha256').update(bytes).digest('hex'));
    const onDisk = JSON.parse(bytes.toString('utf8'));
    expect(Object.keys(onDisk).sort()).toEqual([
      'account',
      'finishedAt',
      'outcome',
      'plan',
      'region',
      'startedAt',
      'steps',
      'version',
    ]);
    // once a step has run, runApply throws for one cause only, a failed result write; a step whose call or wait fails is
    // 'failed', every later step 'skipped', the result is RETURNED with the two members filled, and the binary (not the
    // library) turns it into exit 2
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: {
        Version: {
          Status: 'CREATION_FAILED',
          VersionNumber: 2,
          Errors: [{ Type: 'INTERNAL_FAILURE', Message: 'bad' }],
        },
      },
    });
    const failed = await runApply({ plan: planFile, yes: true });
    expect(failed.outcome).toBe('failed');
    expect(failed.steps.some((s) => s.status === 'failed')).toBe(true); // a failed result has a failed step
    expect(
      failed.steps
        .slice(failed.steps.findIndex((s) => s.status === 'failed') + 1)
        .every((s) => s.status === 'skipped'),
    ).toBe(true);
    expect(failed.applyResultPath).toBe(resultFile);
    expect(failed.applyResultSha256).toBe(
      crypto.createHash('sha256').update(fs.readFileSync(resultFile)).digest('hex'),
    );
    expect(failed.applyResultSha256).not.toBe(ok.applyResultSha256);
  });

  it('throws ApplyResultWriteError carrying every step summary, the errno code and the one-line digest whenever the result file cannot be written; the binary prints that line and exits 2', async () => {
    // A real failing write, not a jest.spyOn on the `import * as fs` namespace (the namespace members are getters and apply.ts
    // holds its own binding, so a spy would never fire): a directory at the result path makes the rename of the temporary fail
    // with EISDIR, an errno-bearing failure, after every step ran (the plan is read, never written, and the steps are SDK
    // calls, so nothing before the result write touches the disk).
    fs.mkdirSync(resultFile);
    const triples = [
      'app/Orders create-data-set applied',
      'app/Sales update-dashboard applied',
      'app/Sales update-dashboard-published-version applied',
      'app/Sales update-dashboard-permissions applied',
    ];
    const escaped = escapeRegExp(resultFile);
    await expect(runApply({ plan: planFile, yes: true })).rejects.toMatchObject({
      name: 'ApplyResultWriteError',
      path: resultFile,
      reason: expect.stringMatching(/^EISDIR: /), // `reason`, not `cause`: ES2022's Error.cause?: unknown is already a member of Error
      code: 'EISDIR', // the underlying error's errno code, so a caller branches on it and not on the message
      cause: expect.objectContaining({ code: 'EISDIR' }), // constructed as super(msg, { cause: e }), so the original error rides in Error.cause
      summaries: triples.map((t) => {
        const [constructPath, operation, status] = t.split(' ');
        return { constructPath, operation, status };
      }),
      message: expect.stringMatching(
        new RegExp(
          `^apply result could not be written to ${escaped}: EISDIR: [^\\n]*; steps: ${triples.join(', ')}$`,
        ),
      ),
    });
    let caught: unknown;
    try {
      await runApply({ plan: planFile, yes: true });
    } catch (e) {
      caught = e;
    }
    const err = caught as ApplyResultWriteError;
    expect(err.summaries[0]).not.toHaveProperty('step'); // body-free: StepSummary rows, never StepResult
    expect(err.message).not.toContain('\n');
    // every step did run before the write failed: the record of what changed in AWS is in the error, not lost to a missing file
    expect(qs.commandCalls(UpdateDashboardPublishedVersionCommand)).toHaveLength(2);
    expect(fs.statSync(resultFile).isDirectory()).toBe(true); // the blocking directory is as it was; no result file was written
    // no half-written result and no `.cfq-*.tmp` entry: the temporary is unlinked in the finally
    expect(fs.readdirSync(dir).sort()).toEqual(['cfq.apply.json', 'cfq.plan.json']);
    const o = io();
    expect(await runCli(['apply', '--plan', planFile, '--yes'], o)).toBe(2);
    // the message alone, one line, no `cfq: ` prefix, as the two other library classes; Node's EISDIR text names a random
    // temporary, so the line is matched, not compared with the message of an earlier run
    expect(o.err).toHaveLength(1);
    expect(o.err[0]).toMatch(
      new RegExp(
        `^apply result could not be written to ${escaped}: EISDIR: [^\\n]*; steps: ${triples.join(', ')}\\n$`,
      ),
    );
  });

  it('throws ApplyResultWriteError for a zero-step plan too, with empty summaries and `steps: none`: the rule is whenever the write fails, not after a step ran', async () => {
    const empty = path.join(dir, 'empty.plan.json');
    const emptyResult = path.join(dir, 'empty.apply.json');
    writeHashed(empty, {
      version: 1,
      account: '123456789012',
      region: 'us-east-1',
      assembly: 'cfq.out',
      steps: [],
    });
    fs.mkdirSync(emptyResult); // the same real failure as above: the rename over a directory fails with EISDIR
    await expect(runApply({ plan: empty, yes: true })).rejects.toMatchObject({
      name: 'ApplyResultWriteError',
      code: 'EISDIR',
      summaries: [],
      message: expect.stringMatching(
        new RegExp(
          `^apply result could not be written to ${escapeRegExp(emptyResult)}: EISDIR: [^\\n]*; steps: none$`,
        ),
      ),
    });
    // a zero-step plan must not return a result whose two members name a file that is not there
    expect(fs.statSync(emptyResult).isDirectory()).toBe(true);
    expect(fs.readdirSync(dir).some((f) => f.startsWith('.cfq-') && f.endsWith('.tmp'))).toBe(
      false,
    );
    expect(qs.calls()).toHaveLength(0);
    // and with a working target a zero-step plan applies: an empty result file, mode 0600, and both members filled
    fs.rmdirSync(emptyResult);
    const ok = await runApply({ plan: empty, yes: true });
    expect(ok.steps).toEqual([]);
    expect(ok.applyResultPath).toBe(emptyResult);
    expect(fs.statSync(ok.applyResultPath).mode & 0o777).toBe(0o600);
  });
});
