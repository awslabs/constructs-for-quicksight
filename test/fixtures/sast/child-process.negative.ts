// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Synthetic input for the child-process rule: none of these calls is flagged. The annotation names the rule that
// must stay quiet on the line below it.
import * as cp from 'node:child_process';
import { execFileSync, execSync, spawn } from 'node:child_process';

export function quiet(name: string, args: string[]): string {
  // ok: child-process-non-literal-command-or-shell
  execSync('echo fixed');
  // ok: child-process-non-literal-command-or-shell
  spawn('echo', args);
  // ok: child-process-non-literal-command-or-shell
  spawn('echo', [name], { shell: false });
  // ok: child-process-non-literal-command-or-shell
  execFileSync('echo', [name]);
  // ok: child-process-non-literal-command-or-shell
  cp.spawn('echo', args, { stdio: 'ignore' });
  // A regular expression's exec method is not a child process.
  // ok: child-process-non-literal-command-or-shell
  return /a+/.exec(name)?.[0] ?? '';
}
