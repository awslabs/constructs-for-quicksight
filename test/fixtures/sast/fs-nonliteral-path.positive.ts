// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Synthetic input for the fs-nonliteral-path rule: every flagged call is marked with the semgrep test annotation.
import * as fs from 'node:fs';
import { rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function flagged(target: string, name: string, data: string): void {
  // ruleid: fs-remove-or-write-non-literal-path
  rmSync(target, { recursive: true, force: true });
  // ruleid: fs-remove-or-write-non-literal-path
  unlinkSync(join(target, name));
  // ruleid: fs-remove-or-write-non-literal-path
  writeFileSync(`${target}/${name}`, data);
  // ruleid: fs-remove-or-write-non-literal-path
  fs.writeFileSync(target, data);
  // ruleid: fs-remove-or-write-non-literal-path
  fs.rmSync(name);
  // ruleid: fs-remove-or-write-non-literal-path
  fs.appendFileSync(target, data);
  // ruleid: fs-remove-or-write-non-literal-path
  void fs.promises.writeFile(target, data);
}
