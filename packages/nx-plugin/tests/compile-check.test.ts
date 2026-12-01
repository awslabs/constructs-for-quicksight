// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dashboardGenerator } from '../src/generators/dashboard/generator';
import { textOf, workspaceWithApp } from './helpers/workspace';

// The dashboard templates are TypeScript that lands in somebody else's project, so no tsc run of this
// package ever sees it. This test renders the templates for a sample name into a scratch directory and
// type-checks them with the repository's strict compiler settings (tsconfig.base.json) against the BUILT
// declarations of @cfq/core and @cfq/cdk, so a change to the public API that the templates use fails here.
// It needs `yarn build` first, which compiles both packages into lib/; without it the first test fails and says so.

const REPO = resolve(__dirname, '..', '..', '..');
const CORE_TYPES = join(REPO, 'packages', 'core', 'lib', 'index.d.ts');
const CDK_TYPES = join(REPO, 'packages', 'cdk', 'lib', 'index.d.ts');
const TSC = require.resolve('typescript/bin/tsc');
const SAMPLE = 'sales-overview';
const TIMEOUT_MS = 300_000;

/** Both declaration entry points, loaded by one file that names a type of each. */
const DECLARATIONS = [
  "import type { QuickSightApp } from '@cfq/core';",
  "import type { QuickSightStack } from '@cfq/cdk';",
  'export type Loaded = [QuickSightApp, QuickSightStack];',
  '',
].join('\n');

interface Check {
  /** The exit status of tsc: 0 when it found nothing to report. */
  readonly status: number | null;
  /** The first line of each diagnostic, as tsc printed it. */
  readonly errors: string[];
  /** Every file the program read, as tsc listed them. */
  readonly listed: string[];
  /** Everything tsc printed, the lines that continue a diagnostic included. */
  readonly output: string;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Type-checks the given files, written side by side in a new scratch directory, under the repository's
 * base settings with `@cfq/core` and `@cfq/cdk` mapped to their built declarations.
 */
function typeCheck(
  files: Record<string, string>,
  declarations: { core: string; cdk: string } = { core: CORE_TYPES, cdk: CDK_TYPES },
): Check {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-nx-compile-'));
  scratch.push(dir);
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name), text);
  }
  writeFileSync(join(dir, 'package.json'), '{ "private": true }\n');
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      extends: join(REPO, 'tsconfig.base.json'),
      compilerOptions: {
        noEmit: true,
        types: ['node', 'jest'],
        typeRoots: [join(REPO, 'node_modules', '@types')],
        paths: { '@cfq/core': [declarations.core], '@cfq/cdk': [declarations.cdk] },
      },
      include: ['*.ts'],
    }),
  );
  const run = spawnSync(
    process.execPath,
    [TSC, '-p', join(dir, 'tsconfig.json'), '--listFiles', '--pretty', 'false'],
    {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: TIMEOUT_MS,
      env: {
        ...process.env,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=6144`.trim(),
      },
    },
  );
  if (run.error !== undefined) {
    throw run.error;
  }
  const output = `${run.stdout}\n${run.stderr}`;
  const lines = output.split('\n');
  return {
    status: run.status,
    errors: lines.filter((line) => /error TS\d+/.test(line)),
    listed: lines.filter((line) => line.startsWith('/')),
    output,
  };
}

/** The files the dashboard generator writes for the sample name, keyed by file name. */
async function render(): Promise<Record<string, string>> {
  const tree = workspaceWithApp();
  await dashboardGenerator(tree, { name: SAMPLE, project: 'app' });
  const base = 'apps/app/src/dashboards';
  return {
    [`${SAMPLE}.ts`]: textOf(tree, `${base}/${SAMPLE}.ts`),
    [`${SAMPLE}.test.ts`]: textOf(tree, `${base}/${SAMPLE}.test.ts`),
  };
}

describe('the rendered dashboard templates', () => {
  test('the built @cfq/core and @cfq/cdk declarations exist (run yarn build at the repository root first)', () => {
    expect([CORE_TYPES, CDK_TYPES].filter((path) => !existsSync(path))).toEqual([]);
  });

  test(
    'type-check against the built declarations under the repository compiler settings',
    async () => {
      const result = typeCheck({ ...(await render()), 'declarations.ts': DECLARATIONS });
      expect(result.errors).toEqual([]);
      expect(result.status).toBe(0);
      // The denominator: the run read both rendered files, the two declaration entry points and the
      // jest and node types, so a run over nothing cannot pass.
      for (const suffix of [
        `/${SAMPLE}.ts`,
        `/${SAMPLE}.test.ts`,
        '/packages/core/lib/index.d.ts',
        '/packages/cdk/lib/index.d.ts',
        '/@types/jest/index.d.ts',
        '/@types/node/index.d.ts',
      ]) {
        expect([suffix, result.listed.some((path) => path.endsWith(suffix))]).toEqual([
          suffix,
          true,
        ]);
      }
    },
    TIMEOUT_MS,
  );

  test(
    'a planted broken template fails the check (can-fail control): a name that @cfq/core does not export',
    async () => {
      const rendered = await render();
      const program = rendered[`${SAMPLE}.ts`].replace(/\bQuickSightApp(?=,)/, 'QuickSightApps');
      expect(program).not.toBe(rendered[`${SAMPLE}.ts`]);
      const result = typeCheck({ ...rendered, [`${SAMPLE}.ts`]: program });
      expect(result.status).not.toBe(0);
      expect(result.output).toMatch(/error TS\d+: .*QuickSightApps/);
    },
    TIMEOUT_MS,
  );

  test(
    'a planted broken template fails the check (can-fail control): a required property left out',
    async () => {
      const rendered = await render();
      const line = `  resourceId: '${SAMPLE}',\n`;
      expect(rendered[`${SAMPLE}.ts`]).toContain(line);
      const program = rendered[`${SAMPLE}.ts`].replace(line, '');
      const result = typeCheck({ ...rendered, [`${SAMPLE}.ts`]: program });
      expect(result.status).not.toBe(0);
      expect(result.output).toMatch(/Property 'resourceId' is missing/);
    },
    TIMEOUT_MS,
  );

  test(
    'the check reads the declarations: with @cfq/core mapped to a file that is not there it fails to resolve it',
    async () => {
      const result = typeCheck(await render(), {
        core: join(REPO, 'packages', 'core', 'lib', 'no-such-file.d.ts'),
        cdk: CDK_TYPES,
      });
      expect(result.status).not.toBe(0);
      expect(result.output).toMatch(/error TS2307: .*@cfq\/core/);
    },
    TIMEOUT_MS,
  );
});
