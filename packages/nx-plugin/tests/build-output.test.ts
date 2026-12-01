// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PACKAGE_ROOT } from '../src/package-info';

// generators.json names, for each generator, a factory and a schema under lib/, and package.json names the
// entry point and its declarations. The factories and the entry point are TypeScript that tsc compiles. A
// schema is a JSON file, and tsc writes it to the output directory only because tsconfig.json includes
// src/**/*.json and sets resolveJsonModule; nothing else copies it. This test builds the package with its own
// tsconfig.json into a scratch directory, which leaves the real lib/ as it is, and checks that every file
// those two manifests name exists in the output.

const TSC = require.resolve('typescript/bin/tsc');
const BUILD_TIMEOUT_MS = 180_000;
const MAX_BUILD_OUTPUT_BYTES = 16 * 1024 * 1024;

interface Collection {
  generators: Record<string, { factory: string; schema: string }>;
}

interface Manifest {
  main: string;
  types: string;
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const collection = readJson(join(PACKAGE_ROOT, 'generators.json')) as Collection;
const manifest = readJson(join(PACKAGE_ROOT, 'package.json')) as Manifest;

/** `./lib/generators/init/generator` or `lib/index.js` as the path that the file has in the output directory. */
const inOutput = (named: string): string => named.replace(/^(\.\/)?lib\//, '');

/** Every file that generators.json and package.json name, as a path in the output directory. */
const EXPECTED: string[] = [inOutput(manifest.main), inOutput(manifest.types)];
for (const { factory, schema } of Object.values(collection.generators)) {
  EXPECTED.push(`${inOutput(factory)}.js`, `${inOutput(factory)}.d.ts`, inOutput(schema));
}

/** The files of EXPECTED that `directory` does not hold. */
const missingFrom = (directory: string): string[] =>
  EXPECTED.filter((file) => !existsSync(join(directory, file)));

describe('the build output', () => {
  let out = '';

  jest.setTimeout(BUILD_TIMEOUT_MS);

  beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), 'cfq-nx-build-'));
    const args = [TSC, '-p', join(PACKAGE_ROOT, 'tsconfig.json'), '--outDir', out];
    const run = spawnSync(process.execPath, args, {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      timeout: BUILD_TIMEOUT_MS,
      maxBuffer: MAX_BUILD_OUTPUT_BYTES,
    });
    if (run.status !== 0) {
      const how = run.error?.message ?? `status ${String(run.status ?? run.signal)}`;
      throw new Error(`tsc failed (${how}):\n${run.stdout}${run.stderr}`);
    }
  });

  afterAll(() => {
    if (out !== '') {
      rmSync(out, { recursive: true, force: true });
    }
  });

  test('holds every file that generators.json and package.json name', () => {
    expect(missingFrom(out)).toEqual([]);
  });

  test.each(Object.entries(collection.generators))(
    '%s has the schema that its source directory holds',
    (id, { schema }) => {
      const source = join(PACKAGE_ROOT, 'src', 'generators', id, 'schema.json');
      expect(readJson(join(out, inOutput(schema)))).toEqual(readJson(source));
    },
  );

  test('the check lists every file of a directory that the build did not write (planted control)', () => {
    const empty = mkdtempSync(join(tmpdir(), 'cfq-nx-empty-'));
    try {
      expect(EXPECTED).toContain('generators/init/schema.json');
      expect(missingFrom(empty)).toEqual(EXPECTED);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
