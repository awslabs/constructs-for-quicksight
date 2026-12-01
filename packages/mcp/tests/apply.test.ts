// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// The run* exports are mocked. summarize, decideSteps and planDigest are the cli's real functions, so the summaries the
// tool returns and the plans the schema is checked against come from the cli, never from a copy kept in this file.
jest.mock('@cfq/cli', () => {
  const real = jest.requireActual<typeof import('@cfq/cli')>('@cfq/cli');
  return {
    runPlan: jest.fn(),
    runApply: jest.fn(),
    runImport: jest.fn(),
    summarize: real.summarize,
    decideSteps: real.decideSteps,
    planDigest: real.planDigest,
  };
});

import * as cli from '@cfq/cli';
import type { ApplyResult, DescribeResult, Plan, StepResult } from '@cfq/cli';
import { ResourceType } from '@cfq/core';
import { connect, callTool } from './helpers/connect';
import { PLAN_SUFFIX_REFUSAL } from '../src/plan_file';
import { planSchema } from '../src/tools/apply';

const runApply = cli.runApply as jest.MockedFunction<typeof cli.runApply>;

/** The fixed identity refusal as the cli's PlanIdentityError carries it; the region is the one the run would use. */
const identitySentence =
  'cfq apply: the resolved credentials are account 111122223333 in us-east-1; the plan was made for 123456789012 in us-east-1';

/** A create-data-source request body as the plan inlines it, with Credentials, so the tests can assert what never leaves the server. */
const createDataSourceInput = {
  AwsAccountId: '123456789012',
  DataSourceId: 'warehouse',
  Name: 'Warehouse',
  Type: 'REDSHIFT',
  Credentials: { CredentialPair: { Username: 'reporting', Password: 'not-a-real-password' } },
};

function planWith(
  input: { [key: string]: unknown } | null,
  assembly: string,
  operation = 'create-data-source',
): Plan {
  return {
    version: 1,
    account: '123456789012',
    region: 'us-east-1',
    assembly,
    steps: [
      {
        constructPath: 'App/Warehouse',
        operation: operation as Plan['steps'][number]['operation'],
        input,
        waitFor: operation.startsWith('create') ? 'CREATION_SUCCESSFUL' : null,
      },
    ],
    digest: '0'.repeat(64), // runApply verifies the digest; the mock does not
  };
}

/** Writes a plan as cfq.plan.json and returns what a client hands to apply. */
function writePlan(dir: string, plan: unknown): { planPath: string; planSha256: string } {
  const planPath = path.join(dir, 'cfq.plan.json');
  const bytes = Buffer.from(JSON.stringify(plan, null, 2));
  fs.writeFileSync(planPath, bytes, { mode: 0o600 });
  return { planPath, planSha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

/**
 * runApply's return value for a plan file: one StepResult per step, plus what its one result-file write
 * produced. Stands in for that write: creates <planFile minus .plan.json>.apply.json (only the trailing
 * suffix stripped) holding the result body and fills applyResultPath and applyResultSha256 from the bytes
 * written. The real writer redacts Credentials and sets mode 0600; this stand-in writes the bytes as given.
 * The body carries the cli's extra members (account, region, startedAt, finishedAt, outcome) because the
 * exported ApplyResult type requires them; the tool reads none of them.
 */
function applied(planFile: string, steps: StepResult[]): ApplyResult {
  const onDisk = {
    version: 1 as const,
    plan: planFile,
    account: '123456789012',
    region: 'us-east-1',
    startedAt: '2026-10-22T10:00:00.000Z',
    finishedAt: '2026-10-22T10:00:05.000Z',
    outcome: steps.some((s) => s.status === 'failed')
      ? ('failed' as const)
      : ('succeeded' as const),
    steps,
  };
  const applyResultPath = planFile.slice(0, -'.plan.json'.length) + '.apply.json';
  const bytes = Buffer.from(JSON.stringify(onDisk, null, 2));
  fs.writeFileSync(applyResultPath, bytes);
  return {
    ...onDisk,
    applyResultPath,
    applyResultSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

describe('apply', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-apply-'))); // stands in for the assembly directory the plan names
    runApply.mockReset();
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('apply is absent from tools/list without --allow-apply and present with it', async () => {
    const off = await connect({ allowApply: false });
    try {
      expect((await off.client.listTools()).tools.map((t) => t.name)).not.toContain('apply');
    } finally {
      await off.close();
    }
    const on = await connect({ allowApply: true });
    try {
      expect((await on.client.listTools()).tools.map((t) => t.name)).toContain('apply');
    } finally {
      await on.close();
    }
  });

  test('calling apply without the flag never reaches runApply', async () => {
    const h = await connect({ allowApply: false });
    try {
      const { planPath, planSha256 } = writePlan(dir, planWith(createDataSourceInput, dir));
      const outcome = await h.client
        .callTool({ name: 'apply', arguments: { planPath, planSha256 } })
        .then(
          (r) => r,
          (e) => e,
        );
      if (!(outcome instanceof Error))
        expect((outcome as { isError?: boolean }).isError).toBe(true);
      expect(runApply).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  test('reads the plan file, runs it, returns body-free summaries plus the result file path and sha256 runApply carried, and one audit line per step', async () => {
    const h = await connect({ allowApply: true });
    try {
      const plan = planWith(createDataSourceInput, dir);
      const { planPath, planSha256 } = writePlan(dir, plan);
      const steps: StepResult[] = [
        {
          step: plan.steps[0],
          status: 'applied',
          finalStatus: 'CREATION_SUCCESSFUL',
          versionNumber: 1,
          elapsedMs: 0,
        },
      ];
      runApply.mockImplementation(async (opts) => applied(opts.plan, steps));
      const r = await callTool(h.client, 'apply', { planPath, planSha256, region: 'us-east-1' });
      expect(r.isError).toBeUndefined();
      // <planPath minus .plan.json>.apply.json, only the trailing suffix stripped, so cfq.plan.json gives cfq.apply.json (the gitignore line *.apply.json matches it).
      const applyResultPath = path.join(dir, 'cfq.apply.json');
      const resultBytes = fs.readFileSync(applyResultPath);
      expect(r.structuredContent).toEqual({
        applyResultPath,
        applyResultSha256: crypto.createHash('sha256').update(resultBytes).digest('hex'),
        planSha256, // the sha256 of the plan bytes that ran: runApply refuses any other bytes
        results: [
          {
            constructPath: 'App/Warehouse',
            operation: 'create-data-source',
            status: 'applied',
            finalStatus: 'CREATION_SUCCESSFUL',
            versionNumber: 1,
          },
        ],
      });
      const text = JSON.stringify(r.structuredContent) + r.content.map((c) => c.text).join('');
      expect(text).not.toContain('Credentials');
      expect(text).not.toContain('AwsAccountId');
      expect(text).not.toContain('not-a-real-password');
      // The file on disk is the one runApply's write produced; it holds version, plan and steps and neither of the two
      // members the tool returned, which runApply filled after the write. The tool wrote nothing: the mock exports no
      // writeApplyResult, so a call from the tool would have thrown, and the directory holds exactly the two files.
      const onDisk = JSON.parse(resultBytes.toString('utf8')) as { [key: string]: unknown };
      expect(onDisk.version).toBe(1);
      expect(onDisk.plan).toBe(planPath);
      expect((onDisk.steps as StepResult[])[0].versionNumber).toBe(1);
      expect(onDisk).not.toHaveProperty('applyResultPath');
      expect(onDisk).not.toHaveProperty('applyResultSha256');
      // runApply read the one file it was given, with the confirmation skipped; the explicit region equals the plan's, so it is accepted.
      expect(runApply).toHaveBeenCalledTimes(1);
      expect(runApply).toHaveBeenCalledWith({
        plan: planPath,
        yes: true,
        region: 'us-east-1',
        profile: undefined,
        expectedSha256: planSha256,
      });
      expect(fs.readdirSync(dir).sort()).toEqual(['cfq.apply.json', 'cfq.plan.json']);
      const lines = h.stderr.lines().map((l) => JSON.parse(l) as { [key: string]: unknown });
      expect(lines).toHaveLength(1);
      expect(lines[0].ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(lines[0]).toEqual({
        ts: lines[0].ts,
        tool: 'apply',
        constructPath: 'App/Warehouse',
        operation: 'create-data-source',
        status: 'applied',
        finalStatus: 'CREATION_SUCCESSFUL',
      });
    } finally {
      await h.close();
    }
  });

  test('a failed step comes back as a normal result (runApply returned it, the result file exists), its row carries the status and its audit line the error', async () => {
    const h = await connect({ allowApply: true });
    try {
      const plan = planWith(createDataSourceInput, dir);
      const { planPath, planSha256 } = writePlan(dir, plan);
      const failed: StepResult = {
        step: plan.steps[0],
        status: 'failed',
        error: 'InvalidParameterValueException: Type is invalid',
        elapsedMs: 0,
      };
      runApply.mockImplementation(async (opts) => applied(opts.plan, [failed]));
      const r = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r.isError).toBeUndefined(); // not isError: only the pre-step refusals are; a client reads the statuses in results
      expect((r.structuredContent as { applyResultPath: string }).applyResultPath).toBe(
        planPath.replace(/\.plan\.json$/, '.apply.json'),
      );
      expect((r.structuredContent as { results: unknown[] }).results).toEqual([
        {
          constructPath: 'App/Warehouse',
          operation: 'create-data-source',
          status: 'failed',
          error: 'InvalidParameterValueException: Type is invalid',
        },
      ]);
      const line = JSON.parse(h.stderr.lines()[0]) as { [key: string]: unknown };
      expect(line.status).toBe('failed');
      expect(line.error).toBe('InvalidParameterValueException: Type is invalid');
      expect(line.finalStatus).toBeUndefined();
    } finally {
      await h.close();
    }
  });

  test("an applied step's note rides its row: a TopicV2 update says PublishOption is not sent, so a client does not read the ok as a publish", async () => {
    const h = await connect({ allowApply: true });
    try {
      const note = 'PublishOption is not sent; whether the update is published is not measured';
      const input = { AwsAccountId: '123456789012', TopicId: 'ask', Topic: { Name: 'Ask' } };
      const plan = planWith(input, dir, 'update-topic-v2');
      const { planPath, planSha256 } = writePlan(dir, plan);
      const steps: StepResult[] = [{ step: plan.steps[0], status: 'applied', note, elapsedMs: 0 }];
      runApply.mockImplementation(async (opts) => applied(opts.plan, steps));
      const r = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r.isError).toBeUndefined();
      expect((r.structuredContent as { results: unknown[] }).results).toEqual([
        { constructPath: 'App/Warehouse', operation: 'update-topic-v2', status: 'applied', note },
      ]);
      // runApply is mocked, so the result file here is the stand-in's; the cli's apply tests read the note back from the file
      // its real writeApplyResult wrote.
    } finally {
      await h.close();
    }
  });

  test('refuses a planSha256 that does not match the file, before calling runApply, writing nothing', async () => {
    const h = await connect({ allowApply: true });
    try {
      const { planPath } = writePlan(dir, planWith(createDataSourceInput, dir));
      const r = await callTool(h.client, 'apply', { planPath, planSha256: 'a'.repeat(64) });
      expect(r.isError).toBe(true);
      expect((r.structuredContent as { error: { name: string; message: string } }).error.name).toBe(
        'PlanSha256MismatchError',
      );
      // The text names no hash, the actual one least of all: it is the value that would pass the check on the next call.
      const text = r.content.map((c) => c.text).join('');
      expect(text).toBe(
        'the plan file differs from the one synth_cli_plan reported; run synth_cli_plan again and pass its planSha256',
      );
      expect(text + JSON.stringify(r.structuredContent)).not.toMatch(/[0-9a-f]{64}/);
      expect(runApply).not.toHaveBeenCalled();
      // the tool itself writes nothing
      expect(h.stderr.lines()).toHaveLength(0);
      expect(fs.existsSync(path.join(dir, 'cfq.apply.json'))).toBe(false);
    } finally {
      await h.close();
    }
  });

  test('refuses a stale plan shape before calling runApply: a step input that is a path string, a plan with no digest, a version 2', async () => {
    const h = await connect({ allowApply: true });
    try {
      const base = planWith(null, dir);
      const stale: unknown[] = [
        {
          ...base,
          steps: [
            {
              constructPath: 'App/Warehouse',
              operation: 'create-data-source',
              input: 'App%2FWarehouse.cli-input.json', // an older shape: a path string where the body belongs
              waitFor: 'CREATION_SUCCESSFUL',
            },
          ],
        },
        (({ digest: _d, ...rest }) => rest)(base), // an older shape: no digest
        { ...base, version: 2 },
      ];
      for (const plan of stale) {
        const { planPath, planSha256 } = writePlan(dir, plan);
        const r = await callTool(h.client, 'apply', { planPath, planSha256 });
        expect(r.isError).toBe(true);
        expect((r.structuredContent as { error: { name: string } }).error.name).toBe(
          'PlanShapeError',
        );
      }
      expect(runApply).not.toHaveBeenCalled();
      expect(h.stderr.lines()).toHaveLength(0);
    } finally {
      await h.close();
    }
  });

  test("runApply's PlanIdentityError (the STS GetCallerIdentity check) passes through by name, with the fixed sentence as the isError text", async () => {
    const h = await connect({ allowApply: true });
    try {
      const { planPath, planSha256 } = writePlan(dir, planWith(createDataSourceInput, dir));
      // runApply resolves the credentials (profile, else the default chain), calls GetCallerIdentity and throws an error
      // named PlanIdentityError whose message is the fixed sentence. This test pins that the tool returns the sentence
      // alone, byte for byte, never "PlanIdentityError: <sentence>".
      const e = new Error(identitySentence);
      e.name = 'PlanIdentityError';
      runApply.mockRejectedValue(e);
      const r = await callTool(h.client, 'apply', {
        planPath,
        planSha256,
        profile: 'other-account',
      });
      expect(r.isError).toBe(true);
      expect(r.content).toEqual([{ type: 'text', text: identitySentence }]);
      expect(r.structuredContent).toEqual({
        error: { name: 'PlanIdentityError', message: identitySentence },
      });
      expect(runApply).toHaveBeenCalledWith({
        plan: planPath,
        yes: true,
        region: undefined,
        profile: 'other-account',
        expectedSha256: planSha256,
      });
      // the tool itself writes nothing
      expect(fs.existsSync(path.join(dir, 'cfq.apply.json'))).toBe(false);
      expect(h.stderr.lines()).toHaveLength(0);
    } finally {
      await h.close();
    }
  });

  test("runApply's PlanDigestMismatchError passes through by name with its message as the text, with no result file written", async () => {
    const h = await connect({ allowApply: true });
    try {
      const { planPath, planSha256 } = writePlan(dir, planWith(createDataSourceInput, dir));
      // The cli's class sets name only, so the tool matches it by name.
      const e = new Error('plan digest does not match its contents');
      e.name = 'PlanDigestMismatchError';
      runApply.mockRejectedValue(e);
      const r = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r.isError).toBe(true);
      expect(r.content).toEqual([
        { type: 'text', text: 'plan digest does not match its contents' },
      ]);
      expect((r.structuredContent as { error: { name: string } }).error.name).toBe(
        'PlanDigestMismatchError',
      );
      // The same class for a plan file that is not JSON or carries no string digest: runApply builds it with an empty
      // expected digest and the message `<planFile> carries no digest; actual <actual>`. The tool returns the message alone.
      const noDigest = new Error(`${planPath} carries no digest; actual ${'0'.repeat(64)}`);
      noDigest.name = 'PlanDigestMismatchError';
      runApply.mockRejectedValue(noDigest);
      const r2 = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r2.isError).toBe(true);
      expect(r2.content).toEqual([{ type: 'text', text: noDigest.message }]);
      expect(r2.structuredContent).toEqual({
        error: { name: 'PlanDigestMismatchError', message: noDigest.message },
      });
      // the tool itself writes nothing
      expect(fs.existsSync(path.join(dir, 'cfq.apply.json'))).toBe(false);
      expect(h.stderr.lines()).toHaveLength(0);
    } finally {
      await h.close();
    }
  });

  test("runApply's ApplyResultWriteError (the result file could not be written) is isError by name: the one-line message as the text, the full summaries and the errno code in structuredContent.error, and one audit line per summary first", async () => {
    const h = await connect({ allowApply: true });
    try {
      const { planPath, planSha256 } = writePlan(dir, planWith(createDataSourceInput, dir));
      const applyResultPath = planPath.slice(0, -'.plan.json'.length) + '.apply.json';
      // The cli's error sets name beside path, reason, code and summaries; its message is one line with one
      // `<constructPath> <operation> <status>` triple per step. The tool matches it by name, returns the message alone
      // as the text, copies its summaries and code into structuredContent.error, and writes the audit lines first.
      const message = `apply result could not be written to ${applyResultPath}: ENOSPC: no space left on device; steps: App/Warehouse create-data-source applied`;
      const summaries = [
        {
          constructPath: 'App/Warehouse',
          operation: 'create-data-source',
          status: 'applied',
          finalStatus: 'CREATION_SUCCESSFUL',
          versionNumber: 1,
        },
      ];
      const underlying = Object.assign(new Error('ENOSPC: no space left on device'), {
        code: 'ENOSPC',
      });
      const e = Object.assign(new Error(message, { cause: underlying }), {
        path: applyResultPath,
        reason: 'ENOSPC: no space left on device',
        code: 'ENOSPC',
        summaries,
      });
      e.name = 'ApplyResultWriteError';
      runApply.mockRejectedValue(e);
      const r = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r.isError).toBe(true);
      expect(r.content).toEqual([{ type: 'text', text: message }]); // the digest rides in the text: a text-only host learns what ran although no file exists
      expect(r.structuredContent).toEqual({
        error: { name: 'ApplyResultWriteError', message, summaries, code: 'ENOSPC' },
      }); // path, reason and cause stay out of the structured result (path and reason are in the text)
      expect(runApply).toHaveBeenCalledWith({
        plan: planPath,
        yes: true,
        region: undefined,
        profile: undefined,
        expectedSha256: planSha256,
      });
      expect(fs.existsSync(applyResultPath)).toBe(false); // the write failed in the cli; the tool writes nothing of its own
      // one audit line per entry of error.summaries, in the success path's per-operation shape, written before the isError returns
      const lines = h.stderr.lines().map((l) => JSON.parse(l) as { [key: string]: unknown });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toEqual({
        ts: lines[0].ts,
        tool: 'apply',
        constructPath: 'App/Warehouse',
        operation: 'create-data-source',
        status: 'applied',
        finalStatus: 'CREATION_SUCCESSFUL',
      });
      // a zero-step plan whose write failed is the same shape with an empty list: no summaries, no audit line, and no code when the error carries none
      const empty = Object.assign(
        new Error(
          `apply result could not be written to ${applyResultPath}: disk gone; steps: none`,
        ),
        { path: applyResultPath, reason: 'disk gone', summaries: [] },
      );
      empty.name = 'ApplyResultWriteError';
      runApply.mockRejectedValue(empty);
      const r2 = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r2.structuredContent).toEqual({
        error: { name: 'ApplyResultWriteError', message: empty.message, summaries: [] },
      });
      expect(
        (r2.structuredContent as { error: { [key: string]: unknown } }).error,
      ).not.toHaveProperty('code');
      expect(h.stderr.lines()).toHaveLength(1); // still the one line of the first call
      // another thrown class with a `summaries` member is NOT given the field, and gets no audit line: the copy is by name, for the one class
      const other = Object.assign(new Error('other'), { summaries, code: 'EOTHER' });
      other.name = 'SomeOtherError';
      runApply.mockRejectedValue(other);
      const r3 = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r3.structuredContent).toEqual({ error: { name: 'SomeOtherError', message: 'other' } });
      expect(h.stderr.lines()).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  test('a null input (update-dashboard-published-version) is accepted; its VersionNumber comes from the preceding step at apply time', async () => {
    const h = await connect({ allowApply: true });
    try {
      const plan = planWith(null, dir, 'update-dashboard-published-version');
      const { planPath, planSha256 } = writePlan(dir, plan);
      runApply.mockImplementation(async (opts) =>
        applied(opts.plan, [{ step: plan.steps[0], status: 'applied', elapsedMs: 0 }]),
      );
      const r = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r.isError).toBeUndefined();
      expect(runApply).toHaveBeenCalledTimes(1);
    } finally {
      await h.close();
    }
  });

  test('refuses a relative planPath (unlike synth_cli_plan, which joins one onto its assemblyDir: apply only reads a path the user names in full), a planPath without the .plan.json suffix or a bare .plan.json (with the fixed text, checked first), and a missing file, before calling runApply', async () => {
    const h = await connect({ allowApply: true });
    try {
      for (const planPath of [
        'cfq.plan.json',
        path.join(dir, 'plan.json'),
        path.join(dir, '.plan.json'),
        path.join(dir, 'missing.plan.json'),
      ]) {
        const r = await callTool(h.client, 'apply', { planPath, planSha256: '0'.repeat(64) });
        expect(r.isError).toBe(true);
        expect((r.structuredContent as { error: { name: string } }).error.name).toBe(
          'PlanPathError',
        );
      }
      // The suffix refusal's text is the cli's `--plan` sentence with the parameter name swapped, byte for byte, as the
      // one text content. The cli barrel on this tree exports no applyResultPath to read that sentence from, so the
      // relation is pinned as the literal sentence here.
      expect(PLAN_SUFFIX_REFUSAL).toBe(
        'planPath must end in .plan.json (the gitignore guidance covers *.plan.json)',
      );
      for (const planPath of [
        path.join(dir, 'plan.json'),
        path.join(dir, '.plan.json'),
        'plan.json',
      ]) {
        // the last: relative AND a bad name draws the suffix text, because that check comes before isAbsolute
        const suffix = await callTool(h.client, 'apply', { planPath, planSha256: '0'.repeat(64) });
        expect(suffix.content).toEqual([{ type: 'text', text: PLAN_SUFFIX_REFUSAL }]);
      }
      const relative = await callTool(h.client, 'apply', {
        planPath: 'cfq.plan.json',
        planSha256: '0'.repeat(64),
      });
      expect(relative.content[0].text).toMatch(/must be an absolute path/); // the suffix passed; the isAbsolute check is next
      expect(fs.existsSync(path.join(dir, 'plan.json'))).toBe(false); // nothing read, nothing written
      expect(runApply).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  test("runApply's refusal of bytes that do not hash to expectedSha256 (a file swapped after the first read) is isError with the cli text, and no audit line", async () => {
    const h = await connect({ allowApply: true });
    try {
      const { planPath, planSha256 } = writePlan(dir, planWith(createDataSourceInput, dir));
      const e = new Error('plan file differs from the one named by the call');
      e.name = 'CliExitError';
      runApply.mockRejectedValue(e);
      const r = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r.isError).toBe(true);
      expect(r.content).toEqual([
        { type: 'text', text: 'plan file differs from the one named by the call' },
      ]);
      expect(runApply).toHaveBeenCalledTimes(1);
      expect(runApply.mock.calls[0][0].expectedSha256).toBe(planSha256);
      expect(h.stderr.lines()).toHaveLength(0);
      expect(fs.existsSync(path.join(dir, 'cfq.apply.json'))).toBe(false);
    } finally {
      await h.close();
    }
  });

  test('a plan file that is not JSON reads "<basename>: not JSON", never the engine message, which quotes the input around the bad character (a planted placeholder credential)', async () => {
    const h = await connect({ allowApply: true });
    try {
      const planted = 'placeholder-not-a-secret';
      const bytes = Buffer.from(
        `{ "steps": [ { "input": { "Credentials": { "CredentialPair": { "Password": ${planted}, "Username": "reporting" } } } } ] }`,
      );
      // Control: on this runtime the engine's own message quotes a slice of the input around the bad character (here
      // `...assword": placeholde...`), so the assertions below can fail.
      const quoted = 'placeholde';
      expect(() => JSON.parse(bytes.toString('utf8'))).toThrow(quoted);
      const planPath = path.join(dir, 'cfq.plan.json');
      fs.writeFileSync(planPath, bytes, { mode: 0o600 });
      const planSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      const r = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r.isError).toBe(true);
      expect(r.content).toEqual([{ type: 'text', text: 'cfq.plan.json: not JSON' }]);
      expect((r.structuredContent as { error: { name: string; message: string } }).error).toEqual({
        name: 'PlanShapeError',
        message: 'cfq.plan.json: not JSON',
      });
      const everything = JSON.stringify(r) + h.stderr.lines().join('');
      expect(everything).not.toContain(quoted);
      expect(everything).not.toContain('assword');
      expect(runApply).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  test('a shape error built from the schema names members and types, never a value (a planted placeholder in a wrongly typed member)', async () => {
    const h = await connect({ allowApply: true });
    try {
      const planted = 'placeholder-not-a-secret';
      const bad = { ...planWith(createDataSourceInput, dir), account: { Password: planted } };
      const { planPath, planSha256 } = writePlan(dir, bad);
      const r = await callTool(h.client, 'apply', { planPath, planSha256 });
      expect(r.isError).toBe(true);
      expect((r.structuredContent as { error: { name: string } }).error.name).toBe(
        'PlanShapeError',
      );
      expect(JSON.stringify(r)).not.toContain(planted);
      expect(runApply).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  describe('planSchema against plans the cli itself produced', () => {
    const accountBody = { AwsAccountId: '123456789012' };
    const inputs = {
      create: { ...accountBody, DashboardId: 'sales', Name: 'Sales' },
      update: { ...accountBody, DashboardId: 'sales', Name: 'Sales' },
      permissions: { ...accountBody, DashboardId: 'sales', GrantPermissions: [] },
    };
    /** Assembled the way runPlan assembles it: decideSteps for the steps, planDigest over the body without digest. */
    function realPlan(exists: boolean): Plan {
      const described: DescribeResult = exists
        ? {
            exists: true,
            observed: { status: 'CREATION_SUCCESSFUL', versionNumber: 2, errors: [] },
          }
        : { exists: false };
      const steps = cli.decideSteps(ResourceType.DASHBOARD, 'App/Sales', described, inputs);
      const body = {
        version: 1 as const,
        account: '123456789012',
        region: 'us-east-1',
        assembly: dir,
        steps,
      };
      return { ...body, digest: cli.planDigest(body) };
    }

    test('both the create plan and the update, publish and permissions plan, as serialized, pass the schema', () => {
      for (const exists of [false, true]) {
        const plan = realPlan(exists);
        const parsed = planSchema.safeParse(JSON.parse(JSON.stringify(plan)));
        expect(parsed.success).toBe(true);
      }
      expect(realPlan(true).steps.map((s) => s.operation)).toEqual([
        'update-dashboard',
        'update-dashboard-published-version',
        'update-dashboard-permissions',
      ]);
    });

    test('a member the writer may add later is admitted at the top level and per step, while the stale shapes stay refused', () => {
      const plan = JSON.parse(JSON.stringify(realPlan(true))) as Record<string, unknown>;
      const steps = plan.steps as Record<string, unknown>[];
      const withExtras = {
        ...plan,
        generatedBy: 'cfq',
        steps: steps.map((s) => ({ ...s, note: 'extra' })),
      };
      expect(planSchema.safeParse(withExtras).success).toBe(true);
      const noDigest = { ...plan };
      delete noDigest.digest;
      expect(planSchema.safeParse(noDigest).success).toBe(false);
      expect(planSchema.safeParse({ ...plan, version: 2 }).success).toBe(false);
      expect(
        planSchema.safeParse({
          ...plan,
          steps: [{ ...steps[0], input: 'App%2FSales.cli-input.json' }],
        }).success,
      ).toBe(false);
    });

    test('a plan file built that way reaches runApply through the tool', async () => {
      const h = await connect({ allowApply: true });
      try {
        const plan = realPlan(true);
        const { planPath, planSha256 } = writePlan(dir, plan);
        runApply.mockImplementation(async (opts) =>
          applied(
            opts.plan,
            plan.steps.map((step) => ({ step, status: 'applied' as const, elapsedMs: 0 })),
          ),
        );
        const r = await callTool(h.client, 'apply', { planPath, planSha256 });
        expect(r.isError).toBeUndefined();
        expect((r.structuredContent as { results: unknown[] }).results).toHaveLength(3);
        expect(runApply).toHaveBeenCalledTimes(1);
      } finally {
        await h.close();
      }
    });
  });

  test('no placeholder marker from an unfinished merge remains under src (a planted marker in a scratch directory is found by the same scan)', () => {
    const marker = ['STU', 'B: dropped at fo', 'ld'].join('');
    const filesUnder = (root: string): string[] =>
      fs
        .readdirSync(root, { withFileTypes: true })
        .flatMap((e) =>
          e.isDirectory() ? filesUnder(path.join(root, e.name)) : [path.join(root, e.name)],
        );
    const holders = (root: string): string[] =>
      filesUnder(root).filter((f) => fs.readFileSync(f, 'utf8').includes(marker));
    fs.writeFileSync(path.join(dir, 'planted.ts'), `// ${marker}\n`);
    expect(holders(dir)).toEqual([path.join(dir, 'planted.ts')]);
    const src = path.join(__dirname, '..', 'src');
    expect(filesUnder(src).length).toBeGreaterThan(5);
    expect(holders(src)).toEqual([]);
  });

  // Characterization: green on the current code. runApply is the cli's real function in the first three cases, so the
  // refusals are the cli's own and each one comes before any AWS call. The hooks below remove credentials and
  // metadata access from the environment, so a refusal that came after a credentials lookup would fail the case.
  describe('refusals that hold before any AWS call', () => {
    const real = jest.requireActual<typeof import('@cfq/cli')>('@cfq/cli');
    const disarmed = {
      AWS_EC2_METADATA_DISABLED: '1',
      AWS_CONFIG_FILE: '/dev/null',
      AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
    };
    const cleared = ['AWS_PROFILE', 'AWS_ACCESS_KEY_ID'];
    const saved: { [key: string]: string | undefined } = {};

    beforeAll(() => {
      for (const key of [...Object.keys(disarmed), ...cleared]) saved[key] = process.env[key];
      Object.assign(process.env, disarmed);
      for (const key of cleared) delete process.env[key];
    });

    afterAll(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    /** A plan whose digest is genuine, built the way runPlan builds it. */
    function genuine(): Plan {
      const body = {
        version: 1 as const,
        account: '123456789012',
        region: 'us-east-1',
        assembly: dir,
        steps: planWith(createDataSourceInput, dir).steps,
      };
      return { ...body, digest: real.planDigest(body) };
    }

    test('payload check: an edit to the plan body after it was written, with the file hash handed back to match the edited bytes, is refused by the digest check', async () => {
      const h = await connect({ allowApply: true });
      try {
        const plan = genuine();
        const edited = JSON.parse(JSON.stringify(plan)) as Plan;
        (edited.steps[0].input as { [key: string]: unknown }).Name = 'Tampered'; // digest left as written
        const { planPath, planSha256 } = writePlan(dir, edited);
        runApply.mockImplementation(real.runApply);
        const r = await callTool(h.client, 'apply', { planPath, planSha256 });
        expect(r.isError).toBe(true);
        expect((r.structuredContent as { error: { name: string } }).error.name).toBe(
          'PlanDigestMismatchError',
        );
        expect(r.content[0].text).toMatch(/digest does not match the plan content/);
        expect(h.stderr.lines()).toHaveLength(0);
        expect(fs.existsSync(path.join(dir, 'cfq.apply.json'))).toBe(false); // no result file: no step ran
      } finally {
        await h.close();
      }
    });

    test('payload check: a request body that names another account, under a digest the editor recomputed, is refused by the plan reader before any AWS call', async () => {
      const h = await connect({ allowApply: true });
      try {
        const body = {
          version: 1 as const,
          account: '123456789012',
          region: 'us-east-1',
          assembly: dir,
          steps: planWith({ ...createDataSourceInput, AwsAccountId: '444455556666' }, dir).steps,
        };
        const plan: Plan = { ...body, digest: real.planDigest(body) }; // digest is self-consistent
        const { planPath, planSha256 } = writePlan(dir, plan);
        runApply.mockImplementation(real.runApply);
        const r = await callTool(h.client, 'apply', { planPath, planSha256 });
        expect(r.isError).toBe(true);
        expect((r.structuredContent as { error: { name: string } }).error.name).toBe(
          'CliExitError',
        );
        expect(r.content[0].text).toMatch(
          /the request body names account "444455556666"; the plan account is 123456789012/,
        );
        expect(h.stderr.lines()).toHaveLength(0);
        expect(fs.existsSync(path.join(dir, 'cfq.apply.json'))).toBe(false);
      } finally {
        await h.close();
      }
    });

    test('payload check: a request body with no AwsAccountId is refused by the plan reader the same way', async () => {
      const h = await connect({ allowApply: true });
      try {
        const noAccount: { [key: string]: unknown } = { ...createDataSourceInput };
        delete noAccount.AwsAccountId;
        const body = {
          version: 1 as const,
          account: '123456789012',
          region: 'us-east-1',
          assembly: dir,
          steps: planWith(noAccount, dir).steps,
        };
        const plan: Plan = { ...body, digest: real.planDigest(body) };
        const { planPath, planSha256 } = writePlan(dir, plan);
        runApply.mockImplementation(real.runApply);
        const r = await callTool(h.client, 'apply', { planPath, planSha256 });
        expect(r.isError).toBe(true);
        expect((r.structuredContent as { error: { name: string } }).error.name).toBe(
          'CliExitError',
        );
        expect(r.content[0].text).toMatch(/the request body carries no AwsAccountId/);
        expect(h.stderr.lines()).toHaveLength(0);
        expect(fs.existsSync(path.join(dir, 'cfq.apply.json'))).toBe(false);
      } finally {
        await h.close();
      }
    });

    test('payload check: a plan whose assembly and construct paths point outside the assembly directory: the handler passes runApply the plan path alone and a decoy directory is unchanged', async () => {
      const h = await connect({ allowApply: true });
      const decoy = fs.realpathSync.native(
        fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-apply-decoy-')),
      );
      try {
        const marker = path.join(decoy, 'marker.txt');
        fs.writeFileSync(marker, 'untouched');
        const base = planWith(createDataSourceInput, decoy);
        const plan: Plan = {
          ...base,
          steps: [{ ...base.steps[0], constructPath: `../../${path.basename(decoy)}/marker.txt` }],
        };
        const { planPath, planSha256 } = writePlan(dir, plan);
        runApply.mockImplementation(async (opts) =>
          applied(
            opts.plan,
            plan.steps.map((step) => ({ step, status: 'applied' as const, elapsedMs: 0 })),
          ),
        );
        const r = await callTool(h.client, 'apply', { planPath, planSha256 });
        expect(r.isError).toBeUndefined();
        expect(runApply).toHaveBeenCalledTimes(1);
        expect(runApply).toHaveBeenCalledWith({
          plan: planPath,
          yes: true,
          region: undefined,
          profile: undefined,
          expectedSha256: planSha256,
        });
        expect(fs.readdirSync(decoy)).toEqual(['marker.txt']); // nothing written beside the decoy file
        expect(fs.readFileSync(marker, 'utf8')).toBe('untouched');
      } finally {
        fs.rmSync(decoy, { recursive: true, force: true });
        await h.close();
      }
    });
  });

  test('malformed input: a planSha256 that is not 64 lowercase hex characters is refused by the SDK', async () => {
    const h = await connect({ allowApply: true });
    try {
      const { planPath } = writePlan(dir, planWith(createDataSourceInput, dir));
      const r = await callTool(h.client, 'apply', { planPath, planSha256: 'ABC' });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/Input validation error/);
    } finally {
      await h.close();
    }
  });
});
