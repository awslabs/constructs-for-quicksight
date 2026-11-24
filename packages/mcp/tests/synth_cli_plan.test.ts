// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// The mock covers the barrel's run* exports. plan_file.ts imports confinePath and PlanPathError from the subpath
// '@cfq/cli/paths', a different module id this mock never touches, so the planPath checks under test run the cli's real
// helper, a pure path function with no AWS call. The read-back calls the cli's planDigest and constructs the cli's
// PlanDigestMismatchError, so the mock carries the real two through requireActual: the one digest implementation and
// the one class, never a stand-in that could agree with itself where the real one would not.
jest.mock('@cfq/cli', () => {
  const real = jest.requireActual<typeof import('@cfq/cli')>('@cfq/cli');
  return {
    runPlan: jest.fn(),
    runApply: jest.fn(),
    runImport: jest.fn(),
    planDigest: real.planDigest,
    PlanDigestMismatchError: real.PlanDigestMismatchError,
  };
});

import * as cli from '@cfq/cli';
import type { Plan } from '@cfq/cli';
import { connect, callTool } from './helpers/connect';
import { PLAN_SUFFIX_REFUSAL } from '../src/plan_file';

const runPlan = cli.runPlan as jest.MockedFunction<typeof cli.runPlan>;
/** The real cli, for the digests the fixtures carry and the class whose message the read-back case compares against. */
const realCli = jest.requireActual<typeof import('@cfq/cli')>('@cfq/cli');

/** A create-data-source request body as the plan inlines it. It carries Credentials so the tests can assert nothing of it comes back through the model. */
const createDataSourceInput = {
  AwsAccountId: '123456789012',
  DataSourceId: 'warehouse',
  Name: 'Warehouse',
  Type: 'REDSHIFT',
  Credentials: { CredentialPair: { Username: 'reporting', Password: 'not-a-real-password' } },
};

function planFor(assemblyDir: string): Plan {
  const body = {
    version: 1 as const,
    account: '123456789012',
    region: 'us-east-1',
    assembly: assemblyDir,
    steps: [
      {
        constructPath: 'App/Warehouse',
        operation: 'create-data-source' as const,
        input: createDataSourceInput,
        waitFor: 'CREATION_SUCCESSFUL' as const,
      },
      {
        constructPath: 'App/Sales',
        operation: 'update-dashboard-published-version' as const,
        input: null,
        waitFor: null,
      },
    ],
  };
  // The real digest: the tool recomputes it over the file it reads back and compares, so a fixture with a made-up digest
  // would be refused on the happy path.
  return { ...body, digest: realCli.planDigest({ ...body, digest: '' }) };
}

/** Stands in for the cli writer, which writes the plan file at out with mode 0600. The mode is the real writer's to set; this mock writes the bytes only. */
function writingRunPlan(plan: Plan) {
  runPlan.mockImplementation(async (opts) => {
    fs.writeFileSync(opts.out!, JSON.stringify(plan, null, 2));
    return plan;
  });
}

describe('synth_cli_plan', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  let assemblyDir: string;
  beforeEach(async () => {
    h = await connect();
    assemblyDir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-assembly-')),
    );
    fs.writeFileSync(
      path.join(assemblyDir, 'manifest.json'),
      JSON.stringify({ version: 1, identity: { partition: 'aws' }, resources: [] }),
    );
    runPlan.mockReset();
  });
  afterEach(async () => {
    await h.close();
    fs.rmSync(assemblyDir, { recursive: true, force: true });
  });

  test('writes the plan at <assemblyDir>/cfq.plan.json through runPlan and returns { planPath, planSha256, steps } with no body', async () => {
    const plan = planFor(assemblyDir);
    writingRunPlan(plan);
    const r = await callTool(h.client, 'synth_cli_plan', {
      assemblyDir,
      region: 'us-east-1',
      profile: 'sandbox',
    });
    expect(r.isError).toBeUndefined();
    const planPath = path.join(assemblyDir, 'cfq.plan.json');
    const bytes = fs.readFileSync(planPath);
    expect(r.structuredContent).toEqual({
      planPath,
      planSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      steps: [
        { constructPath: 'App/Warehouse', operation: 'create-data-source' },
        { constructPath: 'App/Sales', operation: 'update-dashboard-published-version' },
      ],
    });
    const text = JSON.stringify(r.structuredContent) + r.content.map((c) => c.text).join('');
    expect(text).not.toContain('Credentials');
    expect(text).not.toContain('AwsAccountId');
    expect(text).not.toContain('not-a-real-password');
    expect(runPlan).toHaveBeenCalledTimes(1);
    expect(runPlan).toHaveBeenCalledWith({
      assembly: assemblyDir,
      out: planPath,
      region: 'us-east-1',
      profile: 'sandbox',
    });
    expect(JSON.parse(bytes.toString('utf8'))).toEqual(plan); // the file is the whole plan, bodies inlined; its 0600 mode is the cli writer's
    expect(fs.readdirSync(assemblyDir).sort()).toEqual(['cfq.plan.json', 'manifest.json']);
  });

  test('an explicit planPath inside the assembly is honored', async () => {
    writingRunPlan(planFor(assemblyDir));
    const planPath = path.join(assemblyDir, 'sales.plan.json');
    const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir, planPath });
    expect((r.structuredContent as { planPath: string }).planPath).toBe(planPath);
    expect(runPlan).toHaveBeenCalledWith({
      assembly: assemblyDir,
      out: planPath,
      region: undefined,
      profile: undefined,
    });
    expect(fs.existsSync(planPath)).toBe(true);
  });

  test('passes the path confinePath returned to runPlan as out and returns it, never the planPath string: an assembly reached through a symlink in its own path resolves to the real directory, while a symlinked directory inside the assembly is refused', async () => {
    // The alias sits beside the real assembly, in its parent directory: a parent prefix that neither equals nor lies
    // under the real assembly, so the link that is the assembly's own last component is admitted.
    const aliasDir = path.join(
      path.dirname(assemblyDir),
      `cfq-mcp-alias-${crypto.randomBytes(4).toString('hex')}`,
    );
    fs.symlinkSync(assemblyDir, aliasDir);
    try {
      writingRunPlan(planFor(assemblyDir));
      const r = await callTool(h.client, 'synth_cli_plan', {
        assemblyDir: aliasDir,
        planPath: path.join(aliasDir, 'x.plan.json'),
      });
      expect(r.isError).toBeUndefined();
      const returned = path.join(assemblyDir, 'x.plan.json'); // the realpath of the root plus the stem, not <aliasDir>/x.plan.json
      expect((r.structuredContent as { planPath: string }).planPath).toBe(returned);
      expect(runPlan).toHaveBeenCalledWith({
        assembly: aliasDir,
        out: returned,
        region: undefined,
        profile: undefined,
      });
      expect(fs.existsSync(returned)).toBe(true);
      // Below the root a link is never followed: this is a refusal, and runPlan is not called for it.
      fs.mkdirSync(path.join(assemblyDir, 'real'));
      fs.symlinkSync(path.join(assemblyDir, 'real'), path.join(assemblyDir, 'inner'));
      const refused = await callTool(h.client, 'synth_cli_plan', {
        assemblyDir,
        planPath: path.join(assemblyDir, 'inner', 'y.plan.json'),
      });
      expect(refused.isError).toBe(true);
      expect((refused.structuredContent as { error: { name: string } }).error.name).toBe(
        'PlanPathError',
      );
      expect(runPlan).toHaveBeenCalledTimes(1);
      expect(fs.readdirSync(path.join(assemblyDir, 'real'))).toEqual([]);
    } finally {
      fs.unlinkSync(aliasDir);
    }
  });

  test("a second call on the same assembly succeeds and the plan is replaced: an existing plan file at planPath is replaced by the cli writer's rename, not refused", async () => {
    const plan = planFor(assemblyDir);
    writingRunPlan(plan);
    const first = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect(first.isError).toBeUndefined();
    const planPath = path.join(assemblyDir, 'cfq.plan.json');
    const firstBytes = fs.readFileSync(planPath, 'utf8');
    // The second plan differs (one step), so the replacement is observable in the file and in the returned sha256.
    const body = { ...plan, steps: plan.steps.slice(0, 1), digest: '' };
    const shorter: Plan = { ...body, digest: realCli.planDigest(body) };
    writingRunPlan(shorter);
    const second = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect(second.isError).toBeUndefined(); // the existing file holds a "steps" key, so the not-a-plan refusal does not fire
    expect((second.structuredContent as { planPath: string }).planPath).toBe(planPath);
    expect(fs.readFileSync(planPath, 'utf8')).not.toBe(firstBytes);
    expect(JSON.parse(fs.readFileSync(planPath, 'utf8')).steps).toHaveLength(1);
    expect((second.structuredContent as { planSha256: string }).planSha256).not.toBe(
      (first.structuredContent as { planSha256: string }).planSha256,
    );
    expect(runPlan).toHaveBeenCalledTimes(2);
    expect(fs.readdirSync(assemblyDir).sort()).toEqual(['cfq.plan.json', 'manifest.json']);
  });

  test("reads the plan file back into one buffer, hashes it, parses the same buffer, recomputes planDigest over the parsed content and refuses with the cli's PlanDigestMismatchError when it is not the digest runPlan returned, so planSha256, the steps and the digest come from the same bytes", async () => {
    const plan = planFor(assemblyDir);
    const planPath = path.join(assemblyDir, 'cfq.plan.json');
    // The stand-in writes the plan and then replaces the file before returning: the two writes stand for runPlan's rename
    // and a second writer's, in that order, inside the window between runPlan's return and the tool's read-back. The mock
    // is where the race is staged; the tool itself has no hook between the two.
    const replaced: Plan = { ...plan, steps: plan.steps.slice(0, 1), digest: '1'.repeat(64) };
    runPlan.mockImplementation(async (opts) => {
      fs.writeFileSync(opts.out!, JSON.stringify(plan, null, 2));
      fs.writeFileSync(opts.out!, JSON.stringify(replaced, null, 2));
      return plan;
    });
    const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect(r.isError).toBe(true);
    // The class is the cli's and so is its message: the name travels in structuredContent.error.name and the message alone
    // is the text, never a text of this package's.
    const message = new realCli.PlanDigestMismatchError(
      planPath,
      plan.digest,
      realCli.planDigest(replaced),
    ).message;
    expect(r.structuredContent).toEqual({ error: { name: 'PlanDigestMismatchError', message } });
    expect(r.content).toEqual([{ type: 'text', text: message }]);
    expect(runPlan).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(planPath, 'utf8')).toBe(JSON.stringify(replaced, null, 2)); // the tool writes nothing and removes nothing: the file on disk is the other writer's
    // A file whose `digest` member still equals the returned digest but whose content no longer hashes to it is refused too:
    // the check recomputes over the parsed content and never trusts the member.
    const edited: Plan = { ...plan, steps: plan.steps.slice(0, 1) };
    runPlan.mockImplementation(async (opts) => {
      fs.writeFileSync(opts.out!, JSON.stringify(edited, null, 2));
      return plan;
    });
    const tampered = await callTool(h.client, 'synth_cli_plan', {
      assemblyDir,
      planPath: path.join(assemblyDir, 'edited.plan.json'),
    });
    expect((tampered.structuredContent as { error: { name: string } }).error.name).toBe(
      'PlanDigestMismatchError',
    );
    // A file that is no longer JSON at the read-back has no digest to recompute: the same class, `actual` the empty string.
    runPlan.mockImplementation(async (opts) => {
      fs.writeFileSync(opts.out!, 'not json any more');
      return plan;
    });
    const tornPath = path.join(assemblyDir, 'torn.plan.json');
    const torn = await callTool(h.client, 'synth_cli_plan', { assemblyDir, planPath: tornPath });
    expect((torn.structuredContent as { error: { name: string } }).error.name).toBe(
      'PlanDigestMismatchError',
    );
    // The three constructor arguments are the returned path, the digest runPlan returned and the empty string.
    expect((torn.structuredContent as { error: { message: string } }).error.message).toBe(
      new realCli.PlanDigestMismatchError(tornPath, plan.digest, '').message,
    );
    // The unchanged file passes, and the steps returned are the ones parsed from the buffer the sha256 was taken over.
    writingRunPlan(plan);
    const ok = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect(ok.isError).toBeUndefined();
    expect((ok.structuredContent as { steps: unknown[] }).steps).toHaveLength(2);
  });

  test('refuses a planPath outside the assembly, or without the .plan.json suffix, or a bare .plan.json, without calling runPlan; the suffix text is the fixed one and comes first', async () => {
    for (const planPath of [
      path.join(os.tmpdir(), 'x.plan.json'),
      path.join(assemblyDir, 'plan.json'),
      path.join(assemblyDir, '.plan.json'),
    ]) {
      const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir, planPath });
      expect(r.isError).toBe(true);
      expect((r.structuredContent as { error: { name: string } }).error.name).toBe('PlanPathError');
    }
    // The two suffix failures carry the fixed text as the one text content; an outside path with a bad name draws it too,
    // because the suffix check runs before the walk.
    for (const planPath of [
      path.join(assemblyDir, 'plan.json'),
      path.join(assemblyDir, '.plan.json'),
      path.join(os.tmpdir(), 'plan.json'),
    ]) {
      const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir, planPath });
      expect(r.content).toEqual([{ type: 'text', text: PLAN_SUFFIX_REFUSAL }]);
    }
    expect(runPlan).not.toHaveBeenCalled();
  });

  test('refuses a planPath that escapes the assembly through a symlink', async () => {
    const outside = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-outside-')),
    );
    try {
      fs.symlinkSync(outside, path.join(assemblyDir, 'link'));
      const r = await callTool(h.client, 'synth_cli_plan', {
        assemblyDir,
        planPath: path.join(assemblyDir, 'link', 'x.plan.json'),
      });
      expect((r.structuredContent as { error: { name: string } }).error.name).toBe('PlanPathError');
      expect(runPlan).not.toHaveBeenCalled();
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('refuses to overwrite a file at planPath that is not a plan, leaving it as it was: a pre-check before runPlan is called, so no runPlan call and no temporary file follow it', async () => {
    const planPath = path.join(assemblyDir, 'cfq.plan.json');
    fs.writeFileSync(planPath, 'notes, not a plan');
    const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect((r.structuredContent as { error: { name: string; message: string } }).error.name).toBe(
      'PlanPathError',
    );
    expect(fs.readFileSync(planPath, 'utf8')).toBe('notes, not a plan');
    expect(runPlan).not.toHaveBeenCalled(); // nothing written, no `.cfq-<random>.tmp` temporary ever made
    expect(fs.readdirSync(assemblyDir).sort()).toEqual(['cfq.plan.json', 'manifest.json']);
    // The window between the pre-check and the cli writer's rename is not closed: a non-plan file placed at planPath after
    // the pre-check and before the rename is replaced by the rename. This test stages no such race.
  });

  test('overwrites an existing plan file (a "steps" key) at planPath', async () => {
    const planPath = path.join(assemblyDir, 'cfq.plan.json');
    fs.writeFileSync(planPath, JSON.stringify({ version: 1, steps: [] }));
    writingRunPlan(planFor(assemblyDir));
    const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect(r.isError).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(planPath, 'utf8')).steps).toHaveLength(2);
  });

  test('refuses a relative assemblyDir with AssemblyPathError and the text `assemblyDir must be an absolute path, got <x>`, first, before the default, the join, the walk and the manifest check, never calling runPlan and reading no current directory', async () => {
    writingRunPlan(planFor(assemblyDir));
    // A relative string is refused as such: the tool never learns which directory it would have named, so the test needs no
    // real one and reads no current directory itself. The text is <x> as passed.
    const rel = ['relative', 'cfq.out'].join(path.sep);
    expect(path.isAbsolute(rel)).toBe(false);
    const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir: rel });
    expect(r.isError).toBe(true);
    expect((r.structuredContent as { error: { name: string; message: string } }).error).toEqual({
      name: 'AssemblyPathError',
      message: `assemblyDir must be an absolute path, got ${rel}`,
    });
    expect(r.content).toEqual([
      { type: 'text', text: `assemblyDir must be an absolute path, got ${rel}` },
    ]);
    // The check comes before the default and the suffix check: a relative assemblyDir with a bad planPath draws the assemblyDir text.
    const withBadPlan = await callTool(h.client, 'synth_cli_plan', {
      assemblyDir: rel,
      planPath: 'plan.json',
    });
    expect(
      (withBadPlan.structuredContent as { error: { name: string; message: string } }).error,
    ).toEqual({
      name: 'AssemblyPathError',
      message: `assemblyDir must be an absolute path, got ${rel}`,
    });
    // And before the manifest check: a relative name that leads nowhere is refused for being relative.
    const missing = await callTool(h.client, 'synth_cli_plan', {
      assemblyDir: 'no-such-cfq.out',
    });
    expect(
      (missing.structuredContent as { error: { name: string; message: string } }).error,
    ).toEqual({
      name: 'AssemblyPathError',
      message: 'assemblyDir must be an absolute path, got no-such-cfq.out',
    });
    expect(runPlan).not.toHaveBeenCalled();
    expect(fs.readdirSync(assemblyDir)).toEqual(['manifest.json']); // nothing written anywhere
    // An absolute assemblyDir is the happy path, so the refusal is about the relative form and nothing else.
    const ok = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect(ok.isError).toBeUndefined();
    expect(runPlan).toHaveBeenCalledTimes(1);
  });

  test('refuses a directory with no manifest.json', async () => {
    fs.unlinkSync(path.join(assemblyDir, 'manifest.json'));
    const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect((r.structuredContent as { error: { name: string; message: string } }).error).toEqual({
      name: 'AssemblyPathError',
      message: `${assemblyDir} has no manifest.json; run cfq synth first`,
    });
  });

  test("a runPlan refusal or AWS SDK error keeps its name and its text (the identity refusal, a failure of the STS GetCallerIdentity call, and the manifest reader's refusal texts arrive this way)", async () => {
    const e = new Error('User is not authorized to perform: quicksight:DescribeDashboard');
    e.name = 'AccessDeniedException';
    runPlan.mockRejectedValue(e);
    const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect(r.isError).toBe(true);
    expect((r.structuredContent as { error: { name: string } }).error.name).toBe(
      'AccessDeniedException',
    );
    expect(fs.existsSync(path.join(assemblyDir, 'cfq.plan.json'))).toBe(false);
    // runPlan reads the assembly through the cli's reader, which refuses an unparsable manifest.json with a named text, and
    // a manifest that parses but fails a shape check with its own text, each a plain Error (name `Error`). The text reaches
    // the caller byte for byte and the name beside it; this tool adds no reader of its own (checkAssemblyDir probes only
    // that manifest.json exists).
    for (const text of [
      `${assemblyDir}${path.sep}manifest.json is not valid JSON; remove the directory's cfq files yourself or choose another outdir`,
      `${assemblyDir}${path.sep}manifest.json found but not recognized; remove the directory's cfq files yourself or choose another outdir`,
    ]) {
      const reader = new Error(text);
      runPlan.mockRejectedValue(reader);
      const refused = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
      expect(refused.structuredContent).toEqual({
        error: { name: 'Error', message: reader.message },
      });
      expect(refused.content).toEqual([{ type: 'text', text: reader.message }]);
    }
    // Every reader, this tool's runPlan included, refuses a manifest that names a file which is absent, with the cli's
    // AssemblyReadError (a library class extending Error; name set to the class name and nothing else). The tool adds no
    // reader of its own, so the name and the text arrive as the mocked runPlan threw them.
    const missing = new Error(
      'manifest names Sales.dataset.json but the file is missing; re-run synth',
    );
    missing.name = 'AssemblyReadError';
    runPlan.mockRejectedValue(missing);
    const absent = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect(absent.isError).toBe(true);
    expect(absent.structuredContent).toEqual({
      error: { name: 'AssemblyReadError', message: missing.message },
    });
    expect(absent.content).toEqual([{ type: 'text', text: missing.message }]);
    expect(fs.existsSync(path.join(assemblyDir, 'cfq.plan.json'))).toBe(false);
  });

  test('a runPlan that returns without writing the file is an error naming the path, not a success with a bogus sha', async () => {
    runPlan.mockResolvedValue(planFor(assemblyDir)); // writes nothing
    const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir });
    expect((r.structuredContent as { error: { name: string } }).error.name).toBe('PlanPathError');
  });

  test('malformed input: unknown key is refused by the SDK', async () => {
    const r = await callTool(h.client, 'synth_cli_plan', { assemblyDir, regon: 'us-east-1' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
  });
});
