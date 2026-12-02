// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { OPERATION_TYPES, RESOURCE_OPS, unplannableText } from '../aws/resourceOps';
import { PlanDigestMismatchError, refuse } from '../errors';
import type { Plan, PlanStep } from '../plan/types';
import { planDigest } from '../plan/writePlan';

/** The refusal for a plan file whose bytes do not hash to the `expectedSha256` the caller named. It carries no hash. */
export const PLAN_FILE_DIFFERS_MESSAGE = 'plan file differs from the one named by the call';

/**
 * Reads and validates a plan. Every request body is inlined in `PlanStep.input`, so this is the
 * only file `cfq apply` ever reads; a step whose input is a string is an older plan or a hand
 * edit and is refused rather than followed. The digest is checked first, over the whole Plan less
 * `digest`, right after the file is known to hold a JSON object, so any edit after `cfq plan` wrote
 * the file is a PlanDigestMismatchError before the shape is looked at. The digest is a plain sha256
 * that a script can recompute, so the shape checks after it are the guard on a hand-edited plan: every
 * step is an object with a `constructPath`, and every request body names the plan's own account.
 *
 * `expectedSha256`, when given, is checked against the sha256 of the very bytes this function reads and parses: one
 * read, one hash, one parse. A mismatch is the fixed refusal below, before the digest or the shape is looked at, so a
 * caller that checked a file earlier (the MCP apply tool) applies the bytes it checked or nothing. The text names no
 * hash.
 */
export function readPlan(file: string, expectedSha256?: string): Plan {
  const base = path.basename(file);
  if (!fs.existsSync(file)) refuse(`${base}: not found`);
  // A file that cannot be read (EACCES, EISDIR, a file removed since the check above) is its own
  // refusal with the errno code: it says nothing about the content, so it must not read as an edit.
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | null)?.code;
    refuse(`${base}: cannot be read (${typeof code === 'string' ? code : 'unknown'})`);
  }
  if (
    expectedSha256 !== undefined &&
    crypto.createHash('sha256').update(bytes).digest('hex') !== expectedSha256.toLowerCase()
  ) {
    refuse(PLAN_FILE_DIFFERS_MESSAGE);
  }
  const text = bytes.toString('utf8');
  // A plan file that is not JSON, or not an object, is reported with the one digest class
  // (expected and actual both the empty string), never a parse error of its own, so the binary and
  // the MCP tool map it as they map an edited file; the class words it as "is not a plan file".
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PlanDigestMismatchError(base, '', '');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new PlanDigestMismatchError(base, '', '');
  }
  const raw = parsed as Partial<Plan>;
  // No string digest is the same class with an empty expected digest: `<planFile> carries no digest; actual <actual>`.
  if (typeof raw.digest !== 'string') {
    throw new PlanDigestMismatchError(base, '', planDigest(raw as Plan));
  }
  // The one digest implementation, planDigest; a mismatch is the named class the binary maps to
  // exit 2 and the MCP tool to isError. It runs before the version, account, region and steps
  // checks, so an edit to any of them reads as an edit and not as a malformed plan.
  const actual = planDigest(raw as Plan);
  if (actual !== raw.digest) throw new PlanDigestMismatchError(base, raw.digest, actual);
  if (raw.version !== 1) {
    refuse(`${base}: plan version ${String(raw.version)} is not supported (expected 1)`);
  }
  if (typeof raw.account !== 'string' || typeof raw.region !== 'string') {
    refuse(`${base}: account and region are required`);
  }
  if (!Array.isArray(raw.steps)) refuse(`${base}: "steps" must be an array`);
  const plan = raw as Plan;
  (plan.steps as unknown[]).forEach((candidate, i) => {
    const n = i + 1;
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
      refuse(`step ${n}: must be a JSON object`);
    }
    const step = candidate as PlanStep;
    if (typeof step.constructPath !== 'string' || step.constructPath === '') {
      refuse(`step ${n}: constructPath must be a non-empty string`);
    }
    // Every operation name a plan may carry is one OPERATION_TYPES declares: the rows of RESOURCE_OPS plus the dashboard publish step.
    const stepType = OPERATION_TYPES.get(step.operation);
    if (stepType === undefined) {
      refuse(`step ${n}: unknown operation "${step.operation}"`);
    }
    // `cfq plan` writes no step for a type that is not plannable (a flow), so a plan that holds one was edited by hand. It is refused
    // here, by the type's own flag and before the shape of its body is looked at, so the plan is refused when it is read and not
    // after the steps before it have run, and a body that carries the id member does not get it through.
    if (!RESOURCE_OPS[stepType].plannable) {
      refuse(`step ${n} ${step.operation}: ${unplannableText(stepType)}`);
    }
    if (step.operation === 'update-dashboard-published-version') {
      const prev = plan.steps[i - 1];
      if (
        !prev ||
        prev.operation !== 'update-dashboard' ||
        prev.constructPath !== step.constructPath
      ) {
        refuse(
          `step ${n} update-dashboard-published-version must directly follow update-dashboard for ${step.constructPath}`,
        );
      }
      if (step.input !== null) {
        refuse(
          `step ${n}: the publish step takes no input; its VersionNumber comes from the preceding step's result`,
        );
      }
      return;
    }
    if (typeof step.input !== 'object' || step.input === null || Array.isArray(step.input)) {
      refuse(
        `step ${n} ${step.operation}: input must be the inlined request body (a JSON object), not a path; cfq apply reads only the plan file`,
      );
    }
    // executeStep sends the body as it stands, and the identity check covers only the plan's own
    // account. Every create, update, permissions and resources request in RESOURCE_OPS takes a required
    // AwsAccountId, so a body that names another account, or none, would fail mid-run with
    // AccessDenied after earlier steps had already changed AWS. The publish step is exempt: it
    // has no body, and the executor takes its account from the plan.
    const bodyAccount = (step.input as Record<string, unknown>)['AwsAccountId'];
    if (bodyAccount === undefined) {
      refuse(
        `step ${n} ${step.operation}: the request body carries no AwsAccountId; the plan account is ${plan.account}`,
      );
    }
    if (bodyAccount !== plan.account) {
      refuse(
        `step ${n} ${step.operation}: the request body names account ${JSON.stringify(bodyAccount)}; the plan account is ${plan.account}`,
      );
    }
  });
  return plan;
}
