// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';

/** How long one git command may run. A fetch that deepens a shallow clone can take minutes. */
export const GIT_TIMEOUT_MS = 300_000;

/**
 * Runs git in a repository and returns its status and trimmed stdout; a failure is a status, never a throw.
 * Git never prompts for credentials, so a fetch against an unreachable remote fails instead of waiting.
 */
export function git(cwd: string, ...args: string[]): { status: number | null; stdout: string } {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: GIT_TIMEOUT_MS,
  });
  return { status: result.status, stdout: (result.stdout ?? '').trim() };
}

/** True when the checkout holds only part of the history. */
export function isShallow(cwd: string): boolean {
  return git(cwd, 'rev-parse', '--is-shallow-repository').stdout === 'true';
}

/**
 * Why cited commits cannot be resolved in a checkout, or undefined when they can. A shallow checkout does not
 * hold the cited commits, so it is deepened once; if it is still shallow the check fails with one message
 * instead of reporting every citation as something that is not a commit. `what` names the citations in that
 * message, for example `commit ids` or `tips`.
 */
export function historyProblem(cwd: string, what = 'commit ids'): string | undefined {
  if (!isShallow(cwd)) return undefined;
  git(cwd, 'fetch', '--quiet', '--unshallow');
  if (!isShallow(cwd)) return undefined;
  return `the checkout is shallow, so ${what} cannot be resolved; set GIT_DEPTH: 0 on this job`;
}
