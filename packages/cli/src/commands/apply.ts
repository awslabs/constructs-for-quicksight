// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { Command } from 'commander';
import { QuickSightApp, ResourceType } from '@cfq/core';
import { writePrivate } from '@cfq/core/assembly';
import { executeStep, StepResult, summarize } from '../apply/execute';
import { readPlan } from '../apply/readPlan';
import { resolveWaitOptions, type WaitOptions } from '../apply/waiter';
import { createAwsContext } from '../aws/context';
import { RESOURCE_OPS } from '../aws/resourceOps';
import {
  ApplyResultWriteError,
  CliExitError,
  ExitCode,
  PlanIdentityError,
  refuse,
} from '../errors';
import { partitionOf } from '../placeholders';
import type { PlanStep } from '../plan/types';
import { stableJson } from '../plan/writePlan';
import { Io, ioOf, silentIo } from '../run';

const DASHBOARD_OPS = RESOURCE_OPS[ResourceType.DASHBOARD];

export interface ApplyOptions {
  plan: string;
  yes?: boolean;
  region?: string;
  profile?: string;
  /**
   * The status waiter's options for every step that waits (a library caller's; the binary sets
   * none). Resolved and bounded once, before the identity check, so a bad value is refused before
   * the first request.
   */
  waiter?: WaitOptions;
  /**
   * The sha256 (lowercase hex) the plan file's bytes must have. runApply checks it on the one read it makes, before
   * the digest, the identity call or any step, and refuses (exit 2, "plan file differs from the one named by the
   * call") when it differs, so a caller that checked the file earlier applies those bytes or nothing. The binary
   * sets none.
   */
  expectedSha256?: string;
}

/**
 * The console URL for an applied dashboard: core's QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN with
 * its substitutions. The partition comes from the ARN the service returned, so no partition is
 * hard-coded here; the pattern resolves to the public host for partition `aws`.
 */
export function consoleUrl(
  region: string,
  account: string,
  dashboardId: string,
  arn?: string,
): string {
  const partition = (arn && partitionOf(arn)) || 'aws';
  return QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN.replace('${region}', region)
    .replace('${partition}', partition)
    .replace('${account}', account)
    .replace('${id}', dashboardId);
}

/**
 * The result of an apply: `version`, `plan`, `steps`, `applyResultPath` and `applyResultSha256`,
 * plus the account, region, times and outcome the result file records. The last two members are
 * what writeApplyResult returned, filled by runApply after the write; the file on disk holds
 * everything else.
 */
export interface ApplyResult {
  readonly version: 1;
  readonly plan: string;
  readonly account: string;
  readonly region: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outcome: 'succeeded' | 'failed';
  readonly steps: StepResult[];
  /** The path writeApplyResult wrote (`<planPath minus .plan.json>.apply.json`); not in the file. */
  readonly applyResultPath: string;
  /** The sha256 of the bytes writeApplyResult wrote; not in the file (a file cannot carry its own sha256). */
  readonly applyResultSha256: string;
}

/** What the result file holds: an ApplyResult without the two members that describe the file itself. */
export type ApplyResultBody = Omit<ApplyResult, 'applyResultPath' | 'applyResultSha256'>;

const PLAN_SUFFIX = '.plan.json';

/** The refusal for a `--plan` outside the `*.plan.json` gitignore pattern: the `--out` sentence with the option name swapped. */
export const PLAN_SUFFIX_MESSAGE =
  '--plan must end in .plan.json (the gitignore guidance covers *.plan.json)';

/**
 * `<planPath minus .plan.json>.apply.json`: `cfq.out/cfq.plan.json` gives `cfq.out/cfq.apply.json`
 * and `prod.plan.json` gives `prod.apply.json`, so the `*.apply.json` gitignore line matches it.
 * A plan name without the suffix is refused (exit 2) with the fixed message, and only the
 * trailing suffix is stripped (`endsWith` plus `slice`, never a `replace`), so a directory
 * segment spelled `x.plan.json/` is untouched. The suffix check is the first check on the path,
 * on the string as given and before any read, and it also refuses a bare `.plan.json` (a suffix
 * with no stem), so the result path can never be the empty stem plus `.apply.json`. The suffix is
 * stripped from the string as given: no `path.resolve`, which would rewrite a `..` or a link the
 * kernel resolves otherwise, so the result sits beside the plan exactly as the plan was named.
 */
export function applyResultPath(planPath: string): string {
  if (!planPath.endsWith(PLAN_SUFFIX) || path.basename(planPath) === PLAN_SUFFIX) {
    refuse(PLAN_SUFFIX_MESSAGE);
  }
  return `${planPath.slice(0, -PLAN_SUFFIX.length)}.apply.json`;
}

/**
 * The one writer of the result file: redaction inside, mode 0600, and the path and sha256 of the
 * bytes returned, which runApply copies onto the ApplyResult it returns, so the MCP apply tool
 * reads them from there instead of writing a second copy. A full ApplyResult is assignable to the
 * parameter; its two file members are dropped before serializing, so the file never holds them.
 */
export function writeApplyResult(
  planPath: string,
  result: ApplyResultBody,
): { readonly path: string; readonly sha256: string } {
  const file = applyResultPath(planPath);
  const body: Record<string, unknown> = { ...result };
  delete body.applyResultPath;
  delete body.applyResultSha256;
  const bytes = stableJson(redactCredentials(body));
  // Atomic, through writePrivate (core's, the one writer of every file under an assembly): the
  // bytes go to a temporary `.cfq-<random>.tmp` in the same directory, opened
  // O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY at mode 0600, fsync'd and renamed over the target,
  // and unlinked in a `finally` on any failure, so a reader never sees a partial result and a
  // failed write leaves neither a half-written target nor a stray temporary. The error
  // propagates to runApply, which throws ApplyResultWriteError around it. This function adds no
  // writing algorithm of its own.
  writePrivate(file, bytes);
  return { path: file, sha256: crypto.createHash('sha256').update(bytes, 'utf8').digest('hex') };
}

/** An own data property, so a key such as `__proto__` is a key and not the prototype. */
function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Deep copy with every value under a key named `Credentials` replaced by "<redacted>": the plan already holds the
 * credential, and the result file must not hold it a second time. Every key is copied as an own data property, so a
 * key such as `__proto__` is kept and not dropped.
 */
export function redactCredentials<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redactCredentials) as unknown as T;
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      define(out, k, k === 'Credentials' ? '<redacted>' : redactCredentials(v));
    }
    return out as T;
  }
  return value;
}

export function formatStepTable(steps: PlanStep[]): string {
  const width = Math.max(...steps.map((s) => s.operation.length));
  return (
    steps
      .map(
        (s, i) =>
          `${String(i + 1).padStart(3)}  ${s.operation.padEnd(width)}  ${s.constructPath}${s.waitFor ? `  (wait for ${s.waitFor})` : ''}`,
      )
      .join('\n') + '\n'
  );
}

export async function runApply(opts: ApplyOptions, io: Io = silentIo()): Promise<ApplyResult> {
  applyResultPath(opts.plan); // a --plan without the .plan.json suffix is refused before anything is read
  // sha256 (when expectedSha256 is given) and digest checked inside, on the one read: PlanDigestMismatchError on an edit after cfq plan wrote it
  const plan = readPlan(opts.plan, opts.expectedSha256);
  // The waiter's options are resolved and bounded here, once, before the identity check and the
  // first request: a bad value from a library caller is refused with nothing changed, never after
  // the first waited step has created or updated its resource.
  const waiter = resolveWaitOptions(opts.waiter);
  // STS GetCallerIdentity is always called on the credentials this run resolved (--profile, else
  // the SDK default chain). Every call goes to Plan.region, so the identity call never depends on
  // --region: a mistyped region (`us-east1`) must not become a request to a host that does not
  // exist, with a network error in place of the refusal. --region, when given, must equal
  // Plan.region and is compared on its own below; the SDK chain's region (AWS_REGION, a profile's
  // region, or none at all on a CI runner) is never read. An account, or an explicit region, that
  // is not the plan's is the fixed one-line refusal, before the first step; <r> in it is the
  // region this run would have used, never undefined.
  const region = opts.region ?? plan.region;
  const ctx = await createAwsContext({ region: plan.region, profile: opts.profile });
  if (ctx.identity.account !== plan.account || region !== plan.region) {
    throw new PlanIdentityError(ctx.identity.account, region, plan.account, plan.region);
  }

  io.stdout(formatStepTable(plan.steps));
  if (!opts.yes) {
    if (!io.stdinIsTTY) {
      refuse('stdin is not a terminal; pass --yes to apply without confirmation; no changes made');
    }
    const answer = (
      await io.prompt(
        `Apply ${plan.steps.length} steps to account ${plan.account} in region ${plan.region}? [y/N] `,
      )
    )
      .trim()
      .toLowerCase();
    if (answer !== 'y' && answer !== 'yes') refuse('declined; no changes made');
  }

  const startedAt = new Date().toISOString();
  const results: StepResult[] = [];
  let failedStep: string | undefined;
  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    if (failedStep) {
      // Every step after the first failure is skipped with that failure as its reason (the publish step included).
      results.push({
        step,
        status: 'skipped',
        error: `not attempted: ${failedStep} failed`,
        elapsedMs: 0,
      });
      continue;
    }
    io.stdout(`[${i + 1}/${plan.steps.length}] ${step.operation} ${step.constructPath} ...`);
    const r = await executeStep(step, {
      client: ctx.quicksight,
      accountId: plan.account,
      previous: results[i - 1],
      waiter,
    });
    results.push(r);
    if (r.status === 'failed') {
      failedStep = `step ${i + 1} ${step.operation} for ${step.constructPath}`;
      io.stdout(' failed\n');
      io.stderr(`cfq: ${step.constructPath} ${step.operation} failed: ${r.error}\n`);
    } else if (r.status === 'skipped') {
      io.stdout(` skipped (${r.error})\n`);
    } else {
      io.stdout(
        ` ok${r.finalStatus ? ` (${r.finalStatus})` : ''}${r.versionNumber ? ` version ${r.versionNumber}` : ''}\n`,
      );
      // The console link follows a dashboard create or update: the two names the dashboard row declares, matched whole.
      if (
        (step.operation === DASHBOARD_OPS.create || step.operation === DASHBOARD_OPS.update) &&
        r.resourceId
      ) {
        io.stdout(`    ${consoleUrl(plan.region, plan.account, r.resourceId, r.arn)}\n`);
      }
      // What the update of this type does not do (a TopicV2's PublishOption), as `executeStep` recorded it on the result, so the `ok`
      // above is not read as more than the request said.
      if (r.note !== undefined) io.stdout(`    note: ${r.note}\n`);
    }
  }
  const failed = failedStep !== undefined;

  const body: ApplyResultBody = {
    version: 1,
    plan: opts.plan, // as given, never path.resolve'd: resolving could record a path the kernel resolves differently
    account: plan.account,
    region: plan.region,
    startedAt,
    finishedAt: new Date().toISOString(),
    outcome: failed ? 'failed' : 'succeeded',
    steps: results,
  };
  // <planPath minus .plan.json>.apply.json through the one writer, once, always, on failure too: mode 0600,
  // Credentials redacted in every step body (the plan file holds them already), written atomically. The
  // returned path and sha256 ride on the result, so the MCP apply tool reads them from here and never
  // writes a second copy. Whenever the write itself fails (ENOSPC, EACCES on the plan's directory, the
  // directory removed mid-apply), a zero-step plan included, this is the one throw once the pre-step
  // refusals are past: ApplyResultWriteError carries the body-free summary of every step, the underlying
  // error's errno code and the error itself as Error.cause, so what changed in AWS reaches stderr and the
  // MCP isError text instead of a result naming a file that is not there.
  let written: { readonly path: string; readonly sha256: string };
  try {
    written = writeApplyResult(opts.plan, body);
  } catch (e) {
    throw new ApplyResultWriteError(applyResultPath(opts.plan), e, results.map(summarize));
  }
  io.stdout(`wrote ${written.path}\n`);
  return { ...body, applyResultPath: written.path, applyResultSha256: written.sha256 };
}

export function registerApplyCommand(program: Command): void {
  program
    .command('apply')
    .description('Execute a plan.json in order, waiting on resource statuses; never deletes')
    .requiredOption(
      '--plan <file>',
      'the plan file written by cfq plan (cfq.out/cfq.plan.json by default; the name must end in .plan.json)',
    )
    .option('--yes', 'apply without the confirmation prompt')
    .option(
      '--region <region>',
      'the region to apply in; it must equal the plan region (default: the plan region; the SDK chain region is ignored)',
    )
    .option(
      '--profile <profile>',
      'AWS profile from the default credential chain; the account STS reports for it must equal the plan account (checked with or without this option)',
    )
    .option(
      '--plan-sha256 <hex>',
      'the sha256 cfq plan printed for the plan file; the file is refused when its bytes differ (the digest alone is recomputable by whoever edits the file)',
    )
    .action(async (opts: ApplyOptions & { planSha256?: string }, cmd: Command) => {
      const { planSha256, ...rest } = opts;
      if (planSha256 !== undefined && !/^[0-9a-fA-F]{64}$/.test(planSha256)) {
        throw new CliExitError(
          '--plan-sha256 must be 64 hexadecimal characters (the sha256 cfq plan printed)',
          ExitCode.FAILURE,
        );
      }
      const result = await runApply(
        planSha256 === undefined ? rest : { ...rest, expectedSha256: planSha256 },
        ioOf(cmd),
      );
      // The library returns a failed apply (a step with status 'failed') with its result file written;
      // the binary is what maps it to exit 2. outcome is 'failed' exactly when some step's status is 'failed'.
      if (result.outcome === 'failed') {
        throw new CliExitError(`apply failed; see ${result.applyResultPath}`, ExitCode.FAILURE);
      }
    });
}
