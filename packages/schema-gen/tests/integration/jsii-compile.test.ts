// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const CORE = path.resolve(__dirname, '..', '..', '..', 'core');
const LOG = path.join(CORE, 'jsii-compile.log');
const GENERATED_DIR = path.join(CORE, 'src', 'generated');

// jest reads testTimeout from the global configuration, not from a project entry, so the jsii
// project sets its own bound here. The compile takes seconds; the bound that can bite is core's own
// 180 s in its jsii-targets test.
jest.setTimeout(600000);

const GENERATED = '@cfq/core.generated';

interface AssemblyType {
  readonly kind: string;
  readonly namespace?: string;
  readonly datatype?: boolean;
  readonly locationInModule?: { readonly filename: string };
  readonly properties?: readonly { readonly name: string; readonly optional?: boolean }[];
  readonly members?: readonly { readonly name: string }[];
}
interface Assembly {
  readonly types: Record<string, AssemblyType>;
  readonly submodules?: Record<string, unknown>;
}

/** The names a generated file declares with `export <keyword> Name ` at the start of a line. */
function declaredNames(file: string, keyword: 'interface' | 'enum'): string[] {
  const text = fs.readFileSync(path.join(GENERATED_DIR, file), 'utf8');
  return [...text.matchAll(new RegExp(`^export ${keyword} (\\w+) `, 'gm'))].map((m) => m[1]!);
}

/** The fields of a `spawnSync` result that the failure message reads. */
interface JsiiRun {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error?: Error;
}

/**
 * The jsii bin of the package being compiled. The package that is compiled owns the binary, as core's
 * own jsii test resolves it, so a change in how yarn hoists devDependencies cannot make this test
 * compile with a different jsii than core's build uses. jsii's `exports` hides bin/, so the path is
 * built from the package root.
 */
function resolveJsiiBin(packageRoot: string): string {
  const manifest = require.resolve('jsii/package.json', { paths: [packageRoot] });
  return path.join(path.dirname(manifest), 'bin', 'jsii');
}

/** The message of a failed compile: how the process ended, then the error and warning lines. */
function failureMessage(run: JsiiRun, output: string, log: string): string {
  const how = `status=${run.status} signal=${run.signal} error=${run.error?.message ?? 'none'}`;
  const lines = output
    .split('\n')
    .filter((l) => /(error|warning)/i.test(l))
    .slice(0, 20)
    .join('\n');
  return `jsii failed (${how}); full output in ${log}. First error and warning lines:\n${lines}`;
}

/**
 * jsii's closing "Errors: N | Warnings: N | Time: T" line. Only the two counts are pinned; the time
 * is information and its format is jsii's.
 */
function readSummary(output: string, log: string): string {
  const summary = output.split('\n').find((l) => l.startsWith('Errors: '));
  if (summary === undefined) {
    throw new Error(`jsii printed no "Errors: " summary line; the output is in ${log}`);
  }
  if (!/Errors: 0 \| Warnings: 0\b/.test(summary)) {
    throw new Error(`jsii summary is not zero errors and zero warnings: "${summary}"; see ${log}`);
  }
  return summary;
}

describe('the compile test helpers', () => {
  const log = '/work/jsii-compile.log';
  const base: JsiiRun = { status: 1, signal: null };

  it('resolves the jsii bin from the package being compiled', () => {
    expect(resolveJsiiBin(CORE).endsWith(path.join('jsii', 'bin', 'jsii'))).toBe(true);
  });

  it('throws when the package has no jsii to resolve (planted: a directory outside every node_modules)', () => {
    expect(() => resolveJsiiBin(os.tmpdir())).toThrow(/jsii/);
  });

  it('reports the status, the signal and the spawn error, not "exited null"', () => {
    const killed = failureMessage({ ...base, status: null, signal: 'SIGKILL' }, '', log);
    expect(killed).toContain('status=null');
    expect(killed).toContain('signal=SIGKILL');
    const spawn = failureMessage(
      { ...base, status: null, error: new Error('spawnSync node ENOBUFS') },
      '',
      log,
    );
    expect(spawn).toContain('ENOBUFS');
    expect(spawn).toContain(log);
  });

  it('keeps error and warning lines in the excerpt, which explains a --fail-on-warnings failure', () => {
    const output = [
      'info: compiling',
      'warning JSII5016: something deprecated',
      'error JSII9999: broken',
      'Errors: 0 | Warnings: 1 | Time: 1.0s',
    ].join('\n');
    const msg = failureMessage(base, output, log);
    expect(msg).toContain('warning JSII5016');
    expect(msg).toContain('error JSII9999');
    expect(msg).not.toContain('info: compiling');
  });

  it('accepts the zero summary whatever follows it, so a time format change cannot fail it', () => {
    expect(readSummary('a\nErrors: 0 | Warnings: 0 | Time: 3.10s\n', log)).toMatch(/^Errors: 0/);
    expect(readSummary('Errors: 0 | Warnings: 0\n', log)).toMatch(/^Errors: 0/);
    expect(readSummary('Errors: 0 | Warnings: 0 | Time: 2m 3s (slow)\n', log)).toMatch(/^Errors/);
  });

  it('rejects a non-zero count and names the output file when the summary is missing', () => {
    expect(() => readSummary('Errors: 0 | Warnings: 2 | Time: 1s\n', log)).toThrow(/Warnings: 2/);
    expect(() => readSummary('nothing useful\n', log)).toThrow(log);
  });
});

describe('packages/core compiles under jsii with the generated model', () => {
  let assembly: Assembly;
  let output: string;

  beforeAll(() => {
    // No --silence-warnings: the jsii compile is held to zero warnings.
    // The bin is resolved from core, the package being compiled, as core's own test does, and
    // --fail-on-warnings is the flag core's compile task passes, so a warning fails the compile; the
    // warning-line filter below is the second guard.
    const jsiiBin = resolveJsiiBin(CORE);
    const run = spawnSync(process.execPath, [jsiiBin, '--fail-on-warnings'], {
      cwd: CORE,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    output = `${run.stdout}\n${run.stderr}`;
    // Always written, before any assertion reads the output: a `warning JSII` line with exit 0 fails the first case below, and the
    // CI job uploads this file as its on_failure artifact. `*.log` is ignored by git.
    fs.writeFileSync(LOG, output);
    if (run.status !== 0 || run.error !== undefined) {
      throw new Error(failureMessage(run, output, LOG));
    }
    assembly = JSON.parse(fs.readFileSync(path.join(CORE, '.jsii'), 'utf8')) as Assembly;
  });

  it('compiles with zero warnings and zero errors', () => {
    const diagnostics = output.split('\n').filter((l) => /(warning|error) JSII\d+/.test(l));
    expect(diagnostics).toEqual([]);
    const summary = readSummary(output, LOG);
    // The compile time goes into the run's log as information, where a slow compile can be read against core's 180 s bound.
    process.stdout.write(`jsii compile of packages/core: ${summary}\n`);
  });

  it('exposes the generated model as the submodule generated, not at the root, and in no other submodule', () => {
    const submodules = Object.keys(assembly.submodules ?? {});
    expect(submodules).toContain(GENERATED);
    // The invariant is that no type declared under src/generated/ sits outside the `generated` submodule:
    // the filter below keeps every fqn that does not start with it, so another submodule's type AND a type
    // at the root both land in `strays` (the generator emits no other submodule today). The next test reads
    // the root alone; the overlap is on purpose, so a break at the root fails both with their own names.
    const strays = Object.entries(assembly.types)
      .filter(([, t]) => t.locationInModule?.filename.startsWith('src/generated/'))
      .map(([fqn]) => fqn)
      .filter((fqn) => !fqn.startsWith(`${GENERATED}.`));
    expect(strays).toEqual([]);
    expect(assembly.types[`${GENERATED}.KPIVisual`]).toBeDefined();
    expect(assembly.types[`${GENERATED}.KPIVisual`]!.namespace).toBe('generated');
    expect(assembly.types['@cfq/core.KPIVisual']).toBeUndefined();
  });

  it('puts no generated type at the root, whatever name a hand-written root type shares with one', () => {
    // The root ColumnSchema (src/types.ts) and the generated ColumnSchema share a simple name and
    // differ in FQN, which jsii allows; so the test reads where each root type was declared.
    const atRoot = Object.entries(assembly.types)
      .filter(([fqn]) => /^@cfq\/core\.[^.]+$/.test(fqn))
      .filter(([, t]) => t.locationInModule?.filename.startsWith('src/generated/'))
      .map(([fqn]) => fqn);
    expect(atRoot).toEqual([]);
    expect(assembly.types['@cfq/core.ColumnSchema']?.locationInModule?.filename).toBe(
      'src/types.ts',
    );
    expect(assembly.types[`${GENERATED}.ColumnSchema`]?.locationInModule?.filename).toBe(
      'src/generated/model.ts',
    );
  });

  it('classifies generated interfaces as structs (datatype) and enums as enums', () => {
    for (const name of [
      'KPIVisual',
      'SheetDefinition',
      'DashboardVersionDefinition',
      'TransformOperation',
      'LogicalTable',
      'DashboardResource',
    ]) {
      const t = assembly.types[`${GENERATED}.${name}`];
      expect(t).toBeDefined();
      expect(t!.kind).toBe('interface');
      expect(t!.datatype).toBe(true);
    }
    for (const name of ['InputColumnDataType', 'SheetContentType', 'DayOfWeek']) {
      expect(assembly.types[`${GENERATED}.${name}`]!.kind).toBe('enum');
    }
  });

  it('carries the renamed members and no reserved originals', () => {
    const range = assembly.types[`${GENERATED}.PercentVisibleRange`]!;
    const names = range.properties!.map((p) => p.name);
    expect(names).toContain('fromProp');
    expect(names).not.toContain('from');
    const dataSource = assembly.types[`${GENERATED}.DataSourceResource`]!.properties!.map(
      (p) => p.name,
    );
    expect(dataSource).toContain('typeProp');
    expect(dataSource).not.toContain('type');
    const sheet = assembly.types[`${GENERATED}.SheetDefinition`]!;
    expect(sheet.properties!.find((p) => p.name === 'sheetId')!.optional).toBeUndefined();
    expect(sheet.properties!.find((p) => p.name === 'visuals')!.optional).toBe(true);
  });

  it('exposes exactly the generated interfaces and enums under the submodule and nothing else', () => {
    const interfaces = declaredNames('model.ts', 'interface');
    const enums = declaredNames('enums.ts', 'enum');
    expect(interfaces.length).toBeGreaterThan(0);
    expect(enums.length).toBeGreaterThan(0);
    const declared = [...interfaces, ...enums];
    expect(new Set(declared).size).toBe(declared.length);
    const want = new Set(declared);
    const have = Object.keys(assembly.types)
      .filter((fqn) => fqn.startsWith(`${GENERATED}.`))
      .map((fqn) => fqn.slice(GENERATED.length + 1));
    expect({
      missing: declared.filter((n) => !have.includes(n)),
      extra: have.filter((n) => !want.has(n)),
    }).toEqual({ missing: [], extra: [] });
    // A readable second guard: the internal tables and validators never become types under the
    // submodule. It reads only the generated FQNs, so a hand-written root type that shares one of
    // these words is not caught by it.
    const fqns = Object.keys(assembly.types).filter((f) => f.startsWith(`${GENERATED}.`));
    expect(
      fqns.some((f) =>
        /MEMBER_NAMES|API_MEMBER_OVERRIDES|API_RESHAPES|ApiReshape|RESOURCE_METADATA|SchemaViolation|ResourceMetadata|ConstraintSet/.test(
          f,
        ),
      ),
    ).toBe(false);
  });
});
