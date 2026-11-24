// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Synthetic input for the child-process rule: every flagged call is marked with the semgrep test annotation.
import * as cp from 'node:child_process';
import { exec, execSync, spawn } from 'node:child_process';

export function flagged(command: string, name: string, args: string[]): void {
  // ruleid: child-process-non-literal-command-or-shell
  exec(command);
  // ruleid: child-process-non-literal-command-or-shell
  execSync(`echo ${name}`);
  // ruleid: child-process-non-literal-command-or-shell
  spawn(command, args);
  // ruleid: child-process-non-literal-command-or-shell
  spawn('echo', args, { shell: true });
  // ruleid: child-process-non-literal-command-or-shell
  cp.execSync('echo ' + name);
}
