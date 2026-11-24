// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Synthetic input for the fs-nonliteral-path rule: none of these lines is flagged. The annotation names the rule that
// must stay quiet on the line below it.
import * as fs from 'node:fs';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

const store = { writeFileSync: (_path: string, _data: string): void => undefined };

export function quiet(target: string, data: string): string {
  // ok: fs-remove-or-write-non-literal-path
  rmSync('build/output.json', { force: true });
  // ok: fs-remove-or-write-non-literal-path
  writeFileSync('build/report.txt', data);
  // ok: fs-remove-or-write-non-literal-path
  fs.unlinkSync('build/stale.json');
  // ok: fs-remove-or-write-non-literal-path
  const text = readFileSync(target, 'utf8');
  // ok: fs-remove-or-write-non-literal-path
  const found = fs.existsSync(target);
  // ok: fs-remove-or-write-non-literal-path
  store.writeFileSync(target, data);
  return `${text}${String(found)}`;
}
