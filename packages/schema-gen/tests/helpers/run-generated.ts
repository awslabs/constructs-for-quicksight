// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';

/** Writes generated TypeScript files to a temp dir, transpiles them to CommonJS and requires the named module. Caller removes the dir. */
export function loadGenerated(
  files: Record<string, string>,
  entry: string,
): { dir: string; mod: Record<string, (...a: unknown[]) => unknown> } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-gen-'));
  for (const [name, text] of Object.entries(files)) {
    const js = ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    fs.writeFileSync(path.join(dir, name.replace(/\.ts$/, '.js')), js);
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(path.join(dir, entry.replace(/\.ts$/, '.js'))) as Record<
    string,
    (...a: unknown[]) => unknown
  >;
  return { dir, mod };
}
