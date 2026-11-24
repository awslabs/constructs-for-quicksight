// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as path from 'node:path';
import * as z from 'zod/v4';
import { runApply, summarize } from '@cfq/cli';
import type { ApplyResult, StepSummary } from '@cfq/cli';
import { defineTool } from './types';
import { awsOptionsShape, jsonObjectSchema } from '../schemas';
import { failError, ok } from '../result';
import { PLAN_SUFFIX_REFUSAL, PlanPathError, hasPlanSuffix, readPlanFile } from '../plan_file';

/**
 * The cli's Plan. `operation` is kept a plain string here: the per-resource-type operation union is the cli's to spell.
 * `input` is the inlined request body (an object) or null for update-dashboard-published-version; a string there is a
 * stale path shape and a missing digest a stale plan; both are refused by this schema after the file is read, so apply
 * never reads a path the plan names.
 */
export const planSchema = z.looseObject({
  // Strict where a refusal depends on it: the literal version, the digest (a plan without one is a stale shape) and the
  // type of each step's input (a string there is the stale path shape). Every other member is typed and an extra key is
  // admitted, so a member the cli's writer adds later does not turn every real apply into a PlanShapeError; the cli's
  // own readPlan is the strict reader of the plan.
  version: z.literal(1),
  account: z.string().min(1),
  region: z.string().min(1),
  assembly: z.string().min(1),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  steps: z.array(
    z.looseObject({
      constructPath: z.string().min(1),
      operation: z.string().min(1),
      input: z.union([jsonObjectSchema, z.null()]),
      waitFor: z.union([
        z.literal('CREATION_SUCCESSFUL'),
        z.literal('UPDATE_SUCCESSFUL'),
        z.null(),
      ]),
    }),
  ),
});

/**
 * The refusal text names no hash: the value that would pass the check on the next call stays on `actual` for a log and
 * never reaches the text a model reads, so a changed plan cannot be applied by retrying with the reported value.
 */
export class PlanSha256MismatchError extends Error {
  readonly expected: string;
  readonly actual: string;
  constructor(expected: string, actual: string) {
    super(
      'the plan file differs from the one synth_cli_plan reported; run synth_cli_plan again and pass its planSha256',
    );
    this.name = 'PlanSha256MismatchError';
    this.expected = expected;
    this.actual = actual;
  }
}

/**
 * The file parsed but is not a Plan (a stale shape, or not a plan at all). The message is built by the caller from
 * names and positions only: never the text of a parser's error, which can quote the input around the bad character.
 */
export class PlanShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanShapeError';
  }
}

/*
 * The two refusals runApply throws (PlanDigestMismatchError, PlanIdentityError, each setting `name` only) need no mapping
 * of their own: they propagate to guarded(), whose failError puts the name in structuredContent.error.name and makes the
 * message alone the text, so the identity refusal's fixed sentence reaches the host byte for byte. Nothing here uses
 * instanceof on them: two copies of @cfq/cli in one process would fail it, the same reason core's errors are matched with
 * is<Name>; a client branches on error.name.
 */

/**
 * One JSON object per line on stderr, the one per-operation shape: written for the StepSummary of every StepResult
 * runApply returns, and for every entry of an ApplyResultWriteError's summaries before that isError returns, so the audit
 * record holds when the result file does not. ts is the time the line is written.
 *
 * Known limit: the cli's Io has no per-step callback (stdout, stderr, stdinIsTTY, prompt only), so the lines are written
 * in one batch after runApply returns or throws, and ts is that moment, not the moment each AWS change happened. A process
 * killed mid-apply leaves no audit line; the result file, which runApply writes once at the end, is not written either.
 */
export function auditLine(row: StepSummary, ts: string): string {
  const line: { [key: string]: unknown } = {
    ts,
    tool: 'apply',
    constructPath: row.constructPath,
    operation: row.operation,
    status: row.status,
  };
  if (row.finalStatus !== undefined) line.finalStatus = row.finalStatus;
  if (row.error !== undefined) line.error = row.error;
  return JSON.stringify(line) + '\n';
}

export const applyTool = defineTool({
  name: 'apply',
  title: 'Apply a plan to an AWS account',
  description:
    'Executes the plan file synth_cli_plan wrote against the caller AWS account: one create-* or update-* call per step with the service eventual-consistency waits. ' +
    "Refuses (nothing read) a planPath that does not end in .plan.json. Reads only the file at planPath, refuses it when its sha256 differs from planSha256 or when its digest does not match its contents, and always resolves the caller identity with STS GetCallerIdentity (profile, else the default credential chain) before the first step, refusing when that account differs from the plan's; every call goes to the plan's region unless region is given, and a region that differs from the plan's is refused; never reads a path the plan names. " +
    'runApply reads the file once more and refuses, before any AWS call, unless its bytes hash to planSha256, so a file swapped after the first read is never applied. ' +
    'Returns body-free step summaries and the planSha256 of the bytes that ran; the full result, with Credentials redacted, is written beside the plan as <planPath minus .plan.json>.apply.json (cfq.plan.json gives cfq.apply.json). Writes one audit line per step to stderr. Registered only when the server was started with --allow-apply.',
  inputSchema: z.strictObject({
    planPath: z.string().min(1),
    planSha256: z.string().regex(/^[0-9a-f]{64}$/),
    ...awsOptionsShape,
  }),
  network: 'write',
  requiresAllowApply: true,
  async handler({ planPath, planSha256, region, profile }, ctx) {
    // The suffix check is the first check on the path (a bare .plan.json refuses too), before isAbsolute and before any read.
    if (!hasPlanSuffix(planPath)) throw new PlanPathError(PLAN_SUFFIX_REFUSAL); // the fixed text; nothing read
    if (!path.isAbsolute(planPath))
      throw new PlanPathError(`planPath must be an absolute path, got ${planPath}`); // the same sentence synth_cli_plan's checkAssemblyDir uses for a relative assemblyDir
    // This read serves the early refusals (sha256, shape) so a bad file draws its named error before runApply. It is not the
    // read that runs: runApply reads the file again and, given expectedSha256, refuses unless the bytes it read hash to
    // planSha256. Both reads therefore saw the bytes that hash to planSha256, so the plan that runs is the plan checked here.
    const { bytes, sha256 } = readPlanFile(planPath);
    if (sha256 !== planSha256) throw new PlanSha256MismatchError(planSha256, sha256);
    const base = path.basename(planPath);
    let json: unknown;
    try {
      json = JSON.parse(bytes.toString('utf8'));
    } catch {
      // The engine's message quotes a slice of the input on Node 20+, and a plan inlines DataSource Credentials: say only
      // that the file is not JSON.
      throw new PlanShapeError(`${base}: not JSON`);
    }
    const parsed = planSchema.safeParse(json);
    if (!parsed.success) throw new PlanShapeError(`${base} is not a plan: ${parsed.error.message}`);
    // runApply recomputes Plan.digest and throws PlanDigestMismatchError on a mismatch, then always calls STS
    // GetCallerIdentity on the credentials it resolved (profile, else the default chain) and throws PlanIdentityError when
    // the account differs from Plan.account, or when an explicit region differs from Plan.region (with no region every call
    // goes to Plan.region and the chain's region is ignored), before any step runs. Both propagate to guarded(), which
    // returns { error: { name, message } } with the message alone as the text. yes: the CLI's confirmation skip; the host
    // already confirmed by calling a tool that exists only under --allow-apply.
    let result: ApplyResult;
    try {
      result = await runApply({
        plan: planPath,
        yes: true,
        region,
        profile,
        expectedSha256: planSha256,
      });
    } catch (e) {
      // The one throw once the pre-step refusals are past is ApplyResultWriteError (whenever the result file write failed,
      // a zero-step plan included). It carries the full StepSummary list in structuredContent.error.summaries beside name
      // and message, so a client reads the statuses structurally and not from the text's digest, and its errno code in
      // structuredContent.error.code when it carries one. Before the isError returns, one audit line per summary goes to
      // stderr in the success path's shape, so the audit log records what ran although no result file exists. Matched by
      // name, never instanceof, and not imported as a value in this file; every other throw goes to guarded() as before,
      // is given neither field, and writes no audit line (nothing ran for it).
      if (
        e instanceof Error &&
        e.name === 'ApplyResultWriteError' &&
        Array.isArray((e as { summaries?: unknown }).summaries)
      ) {
        const summaries = (e as Error & { summaries: StepSummary[] }).summaries;
        for (const row of summaries) ctx.stderr.write(auditLine(row, new Date().toISOString()));
        const base = failError(e);
        const error = base.structuredContent!.error as { name: string; message: string };
        const code = (e as { code?: unknown }).code;
        return {
          ...base,
          structuredContent: {
            error: { ...error, summaries, ...(typeof code === 'string' ? { code } : {}) },
          },
        };
      }
      throw e;
    }
    for (const step of result.steps)
      ctx.stderr.write(auditLine(summarize(step), new Date().toISOString()));
    // The result file is runApply's: its one write produced <planPath minus .plan.json>.apply.json (Credentials redacted,
    // mode 0600) and filled applyResultPath and applyResultSha256 on the ApplyResult. Nothing is written here. A failed
    // result (a step with status 'failed', the later steps 'skipped') is a normal result, not isError: runApply returned it
    // rather than throwing, the file exists, and the StepSummary rows carry the statuses. The body is body-free rows built
    // by summarize (StepSummary drops step.input and waitFor); no zod outputSchema is declared, so the annotation pins the names.
    // planSha256 is the sha256 of the plan bytes that ran: runApply refused unless the file it read hashed to it.
    const body: {
      applyResultPath: string;
      applyResultSha256: string;
      planSha256: string;
      results: StepSummary[];
    } = {
      applyResultPath: result.applyResultPath,
      applyResultSha256: result.applyResultSha256,
      planSha256,
      results: result.steps.map(summarize),
    };
    return ok(body);
  },
});
