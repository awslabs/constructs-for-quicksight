// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as ts from 'typescript';
import { dashboardGenerator } from '../src/generators/dashboard/generator';
import { textOf, workspaceWithApp } from './helpers/workspace';

// The dashboard test that the generator writes is jest code for somebody else's project, and
// compile-check.test.ts only type-checks it. This test runs it. It renders the program and its test for a
// sample name, compiles both to CommonJS, and runs the test with a second jest in a scratch directory, with
// @cfq/core mapped to its built output. The clearMocks, resetMocks and restoreMocks options of jest each wipe
// a spy before every test, so the run is repeated with each of them on. The projen jest configuration sets
// clearMocks, so a project that follows it runs the generated test that way.
// It needs `yarn build` first, which compiles @cfq/core into lib/; without it the first test fails and says so.

const REPO = resolve(__dirname, '..', '..', '..');
const CORE = join(REPO, 'packages', 'core', 'lib', 'index.js');
// The command-line script of jest sits in bin/, one directory above the build/ directory of the package entry.
const JEST = join(dirname(require.resolve('jest')), '..', 'bin', 'jest.js');
const SAMPLE = 'sales-overview';
const TIMEOUT_MS = 300_000;

/** The shape the generated test once had: a test reads a spy's calls after the hook that made them. */
const LATE_READ = [
  "describe('a late read', () => {",
  '  let logged;',
  '  beforeAll(() => {',
  "    logged = jest.spyOn(console, 'log').mockImplementation(() => undefined);",
  "    console.log('line');",
  '  });',
  "  it('sees the call', () => {",
  '    expect(logged.mock.calls).toHaveLength(1);',
  '  });',
  '});',
  '',
].join('\n');

interface Run {
  /** The exit status of jest: 0 when every test passed. */
  readonly status: number | null;
  /** The titles of the tests that passed. */
  readonly passed: string[];
  /** The titles of the tests that failed. */
  readonly failed: string[];
  /** What explains a failure: the messages of the failed tests, and of a test file that did not run. */
  readonly problems: string[];
}

interface JestReport {
  testResults: {
    message: string;
    assertionResults: { title: string; status: string; failureMessages: string[] }[];
  }[];
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The text of a TypeScript file as CommonJS JavaScript, which is what a project's own jest transform hands to jest. */
function compiled(text: string): string {
  const compilerOptions = {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  };
  return ts.transpileModule(text, { compilerOptions }).outputText;
}

/** The files as CommonJS JavaScript under the same names, with .js in place of .ts. */
function javascript(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(files).map(([name, text]) => [name.replace(/\.ts$/, '.js'), compiled(text)]),
  );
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

/** The titles of the `it` calls of a rendered test, which are the titles that jest reports for the tests it runs. */
function titlesOf(text: string): string[] {
  return [...text.matchAll(/^\s*it\('([^']+)'/gm)].map((found) => found[1]);
}

/**
 * Runs jest on the given JavaScript files, written side by side in a new scratch directory, with `options`
 * added to the jest configuration. @cfq/core is mapped to its built output, and nothing is transformed.
 */
function runJest(files: Record<string, string>, options: Record<string, boolean> = {}): Run {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-nx-run-'));
  scratch.push(dir);
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name), text);
  }
  writeFileSync(join(dir, 'package.json'), '{ "private": true }\n');
  const config = join(dir, 'jest.config.json');
  writeFileSync(
    config,
    JSON.stringify({
      rootDir: dir,
      testMatch: ['<rootDir>/*.test.js'],
      transform: {},
      moduleNameMapper: { '^@cfq/core$': CORE },
      cacheDirectory: join(dir, 'cache'),
      watchman: false,
      ...options,
    }),
  );
  const report = join(dir, 'report.json');
  const run = spawnSync(
    process.execPath,
    [JEST, '--config', config, '--runInBand', '--json', `--outputFile=${report}`],
    { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: TIMEOUT_MS },
  );
  if (run.error !== undefined) {
    throw run.error;
  }
  if (!existsSync(report)) {
    throw new Error(
      `jest wrote no report (status ${String(run.status)}):\n${run.stdout}\n${run.stderr}`,
    );
  }
  const results = (JSON.parse(readFileSync(report, 'utf8')) as JestReport).testResults;
  const assertions = results.flatMap((file) => file.assertionResults);
  const notRun = results.filter((file) => file.assertionResults.length === 0);
  return {
    status: run.status,
    passed: assertions.filter((one) => one.status === 'passed').map((one) => one.title),
    failed: assertions.filter((one) => one.status === 'failed').map((one) => one.title),
    problems: [
      ...assertions.flatMap((one) => one.failureMessages),
      ...notRun.map((file) => file.message),
    ],
  };
}

const OPTIONS: [string, Record<string, boolean>][] = [
  ['the jest defaults', {}],
  ['clearMocks', { clearMocks: true }],
  ['resetMocks', { resetMocks: true }],
  ['restoreMocks', { restoreMocks: true }],
];

describe('the rendered dashboard test, run by jest', () => {
  let rendered: Record<string, string> = {};
  let titles: string[] = [];

  beforeAll(async () => {
    rendered = await render();
    titles = titlesOf(rendered[`${SAMPLE}.test.ts`]);
  });

  test('the built @cfq/core exists (run yarn build at the repository root first)', () => {
    expect([CORE].filter((path) => !existsSync(path))).toEqual([]);
  });

  test('the rendered test has the two tests that a run is checked against', () => {
    expect(titles).toHaveLength(2);
    expect(titles).toContain('prints the resource count and no rule warning');
  });

  test.each(OPTIONS)(
    'every test of the rendered file passes with %s',
    (_label, options) => {
      const run = runJest(javascript(rendered), options);
      expect(run.problems).toEqual([]);
      expect(run.failed).toEqual([]);
      expect(run.passed).toEqual(titles);
      expect(run.status).toBe(0);
    },
    TIMEOUT_MS,
  );

  test(
    'the run reports a failing test (can-fail control): a count that the program does not print',
    () => {
      const name = `${SAMPLE}.test.ts`;
      const broken = rendered[name].replace('^3 resources in', '^4 resources in');
      expect(broken).not.toBe(rendered[name]);
      const run = runJest(javascript({ ...rendered, [name]: broken }));
      expect(run.status).not.toBe(0);
      expect(run.failed).toEqual(['prints the resource count and no rule warning']);
      expect(run.passed).toHaveLength(1);
    },
    TIMEOUT_MS,
  );

  test.each(['clearMocks', 'resetMocks'])(
    'the run applies %s (control): a late read of a spy passes without it and fails with it',
    (option) => {
      const files = { 'late-read.test.js': LATE_READ };
      expect(runJest(files).failed).toEqual([]);
      expect(runJest(files, { [option]: true }).failed).toEqual(['sees the call']);
    },
    TIMEOUT_MS,
  );
});
