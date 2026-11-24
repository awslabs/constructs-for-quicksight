// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const OUTPUT_NAME = /^[A-Za-z0-9._-]+$/;

type Producer = () => { [name: string]: { [key: string]: unknown } };

/** Loads the caller's entry module (a .ts file; the CLI runs under tsx) and writes <name>.json per returned definition. */
export function runEntry(entryPath: string, outDir: string): string[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(resolve(entryPath)) as { dashboards?: Producer; datasets?: Producer };
  if (typeof mod.dashboards !== 'function' && typeof mod.datasets !== 'function') {
    throw new Error(
      `${entryPath} must export dashboards() and/or datasets() returning { [name]: definition }`,
    );
  }
  mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  for (const producer of [mod.dashboards, mod.datasets]) {
    if (!producer) continue;
    for (const [name, body] of Object.entries(producer())) {
      if (!OUTPUT_NAME.test(name)) {
        throw new Error(
          `${entryPath}: refusing output name ${JSON.stringify(name)}: use [A-Za-z0-9._-]`,
        );
      }
      const file = `${name}.json`;
      writeFileSync(join(outDir, file), JSON.stringify(body, null, 2) + '\n');
      written.push(file);
    }
  }
  return written;
}
