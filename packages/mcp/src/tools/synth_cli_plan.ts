// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as z from 'zod/v4';
// planDigest and PlanDigestMismatchError are values here: the read-back recomputes with the one digest implementation and
// throws the one class. This file is a network tool, so the barrel import is admitted.
import { PlanDigestMismatchError, planDigest, runPlan } from '@cfq/cli';
import type { Plan } from '@cfq/cli';
import { defineTool } from './types';
import { awsOptionsShape } from '../schemas';
import { ok } from '../result';
import { readPlanFile, resolvePlanPath } from '../plan_file';

export class AssemblyPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssemblyPathError';
  }
}

/**
 * assemblyDir must be absolute. A relative one is refused with AssemblyPathError and the text
 * `assemblyDir must be an absolute path, got <x>`, <x> the string as passed, before the default, the join and the
 * confinement walk. This tool reads no current directory: the server's is wherever its host started it, so a relative
 * name made absolute against it would confine a plan under a directory the caller never named. (The cfq binary
 * does make its relative arguments absolute against the shell's directory; a tool argument has no such directory.)
 * The manifest probe then runs on the directory as given. Returns that directory, which every later step uses.
 */
export function checkAssemblyDir(assemblyDir: string): string {
  if (!path.isAbsolute(assemblyDir)) {
    throw new AssemblyPathError(`assemblyDir must be an absolute path, got ${assemblyDir}`);
  }
  // Joined by the separator, never path.join, which folds a `..` in assemblyDir: the probe reads the directory as given.
  if (!fs.existsSync(`${assemblyDir}${path.sep}manifest.json`)) {
    throw new AssemblyPathError(`${assemblyDir} has no manifest.json; run cfq synth first`);
  }
  return assemblyDir;
}

export const synthCliPlanTool = defineTool({
  name: 'synth_cli_plan',
  title: 'Build an apply plan from a synthesized assembly',
  description:
    'Reads a cfq.out assembly, decides one create-* or update-* step per resource from a read-only describe-* call per resource using the caller AWS credentials, ' +
    'and writes the plan (every request body inlined) to planPath, default <assemblyDir>/cfq.plan.json; assemblyDir must be absolute, and planPath must be under assemblyDir and end in .plan.json. ' +
    'Returns the path, the sha256 of the file, and a body-free step list; no request body is returned. Hand planPath and planSha256 to apply. ' +
    'Reads the file back into one buffer, recomputes its digest and refuses (PlanDigestMismatchError) when it is not the digest of the plan it built, so the sha256, the step list and the digest returned describe one file.',
  inputSchema: z.strictObject({
    assemblyDir: z.string().min(1),
    planPath: z.string().min(1).optional(),
    ...awsOptionsShape,
  }),
  network: 'read',
  requiresAllowApply: false,
  async handler({ assemblyDir, planPath, region, profile }) {
    const assembly = checkAssemblyDir(assemblyDir);
    // The default name, the suffix, the join of a relative planPath, the confinement to a strict descendant of the
    // assembly, then the not-a-plan pre-check on the returned path. All of it happens before runPlan is called.
    const out = resolvePlanPath(assembly, planPath);
    // runPlan records Plan.account from STS GetCallerIdentity, refuses an account or region that differs from
    // Manifest.identity, computes Plan.digest and writes the serialized Plan at `out`, mode 0600, through the cli's
    // private writer (a temporary file and a rename). An existing plan file is replaced. Every refusal propagates to
    // guarded() as { error } with its message as the text.
    const plan: Plan = await runPlan({ assembly, out, region, profile });
    const { bytes, sha256 } = readPlanFile(out);
    // The sha256 is over the file on disk, so the step list and the digest must come from the same bytes: if another
    // writer replaced the file between runPlan's rename and this read, the three would describe two plans. The one buffer
    // is parsed, planDigest is recomputed over the parsed content and compared with the digest runPlan returned, and the
    // steps returned are the parsed buffer's. A second read of the file would reopen the window. Comparing the file's own
    // `digest` member instead would pass a file whose content no longer matches its member, so the digest is recomputed.
    // The refusal is the cli's PlanDigestMismatchError(planFile, expected, actual). A buffer that does not parse to an
    // object has nothing to recompute over: the same class, with `actual` the empty string.
    let onDisk: unknown;
    try {
      onDisk = JSON.parse(bytes.toString('utf8'));
    } catch {
      onDisk = undefined;
    }
    const parsed =
      onDisk !== null && typeof onDisk === 'object' && !Array.isArray(onDisk)
        ? (onDisk as Plan)
        : undefined;
    const actual = parsed === undefined ? '' : planDigest(parsed);
    if (parsed === undefined || actual !== plan.digest) {
      throw new PlanDigestMismatchError(out, plan.digest, actual);
    }
    return ok({
      planPath: out,
      planSha256: sha256,
      steps: parsed.steps.map((s) => ({ constructPath: s.constructPath, operation: s.operation })),
    });
  },
});
