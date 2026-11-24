// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
// The one realpath confinement helper and its error class come from the cli's SDK-free subpath, never the barrel,
// which loads the AWS SDK. This file stays on the server's no-network module list, and the no-network test allows
// exactly this specifier.
import { confinePath, PlanPathError } from '@cfq/cli/paths';

/** The cli's class, re-exported: this package renames nothing and throws the same class for its own plan-path refusals, so a client branches on one name. */
export { PlanPathError };

/** Any plan file name ends in this; the repository .gitignore covers `*.plan.json`. */
export const PLAN_SUFFIX = '.plan.json';
/** The default plan name beside the manifest (the cli's PlanOptions.out default is the same path). */
export const DEFAULT_PLAN_NAME = 'cfq.plan.json';
/** The fixed text for a planPath that does not end in .plan.json or is a bare .plan.json with no stem. It is the first check synth_cli_plan and apply make on the path. */
export const PLAN_SUFFIX_REFUSAL =
  'planPath must end in .plan.json (the gitignore guidance covers *.plan.json)';

/** Ends in .plan.json AND has a stem before it: a bare `.plan.json` would make the apply-result path the empty stem plus .apply.json. */
export function hasPlanSuffix(planPath: string): boolean {
  return planPath.endsWith(PLAN_SUFFIX) && path.basename(planPath) !== PLAN_SUFFIX;
}

/**
 * The default planPath, cfq.plan.json, is applied first, so the default and an explicit relative name take one path
 * through this function. The suffix is checked next, on the string as given, with the fixed text, before any other check.
 * Only a relative planPath is then joined onto assemblyDir, as assemblyDir + path.sep + planPath; an absolute one is
 * passed on as given. The join is by concatenation, never path.resolve() or path.join(), which would collapse a `..` the
 * confinement walk must see. synth_cli_plan creates a file under the assembly it was given, so a relative planPath is
 * relative to that assembly; apply only reads a path the user names in full and refuses a relative one.
 *
 * assemblyDir is absolute by the time it reaches this function: checkAssemblyDir refuses a relative one, because the
 * server's current directory is wherever its host started it and no MCP tool reads it.
 *
 * The candidate must then resolve, through the cli's confinePath, to a strict descendant of assemblyDir. confinePath
 * creates nothing: it walks every component with lstat, refuses a symlink below the real root, rejoins a missing tail
 * onto the real path of the deepest existing ancestor and refuses a tail holding `..` or `.`.
 *
 * An existing file at the resolved path is never overwritten unless it is a plan (JSON with a top-level "steps" key).
 * That is a pre-check made here by reading the returned path, before runPlan is called, so on a refusal no runPlan call
 * is made and no temporary file is written. An existing plan is replaced by the cli writer's rename. A non-plan file
 * placed at the target between this read and that rename would be replaced as well; nothing here closes that window.
 *
 * Nothing is caught or renamed: confinePath throws the cli's own PlanPathError, whose message is the text a host reads
 * and whose name a client branches on.
 */
export function resolvePlanPath(assemblyDir: string, planPath?: string): string {
  const given = planPath ?? DEFAULT_PLAN_NAME;
  if (!hasPlanSuffix(given)) throw new PlanPathError(PLAN_SUFFIX_REFUSAL);
  const candidate = path.isAbsolute(given) ? given : `${assemblyDir}${path.sep}${given}`;
  const resolved = confinePath(assemblyDir, candidate, PLAN_SUFFIX);
  // lstat first, as the walk does (confinePath has refused every link below the root, so nothing is followed here), so a
  // directory or an unreadable file is named for what it is and never reported as "not JSON".
  const st = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (st !== undefined) {
    if (st.isDirectory()) {
      throw new PlanPathError(
        `${resolved} exists and is a directory, not a plan; refusing to overwrite it`,
      );
    }
    let text: string;
    try {
      text = fs.readFileSync(resolved, 'utf8');
    } catch (e) {
      throw new PlanPathError(
        `${resolved} exists and could not be read (${(e as Error).message}); refusing to overwrite it`,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new PlanPathError(
        `${resolved} exists and is not a plan (not JSON); refusing to overwrite it`,
      );
    }
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      !('steps' in parsed)
    ) {
      throw new PlanPathError(
        `${resolved} exists and is not a plan (no "steps" key); refusing to overwrite it`,
      );
    }
  }
  return resolved;
}

export function sha256Of(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** The bytes of a plan file and their sha256; the two members a client hands back to apply. */
export function readPlanFile(file: string): { bytes: Buffer; sha256: string } {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    throw new PlanPathError(`no plan file at ${file}`);
  }
  return { bytes, sha256: sha256Of(bytes) };
}
