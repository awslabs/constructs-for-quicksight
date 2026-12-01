// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';

// Generation reads this package's schemas and JSON inputs and the SCHEMA_VERSIONS.json beside the generated code, and nothing of
// @cfq/core besides: not its API reference (packages/core/API.md), which jsii-docgen writes from the compiled package. A generator
// that named types by the root exports it read there would rename a published type whenever the root namespace gained or lost a
// name; the hoist rename table in overrides.json is the reviewed record of every such rename instead. The rows run the generator's
// command line from a copy of the two package directories, laid out as the repository lays them out, so the generator finds every
// input it reads by its own paths: once with no API reference beside core's generated code, and once with a planted one. A copy is
// made, and the reference planted, before the generator's modules are loaded, so a read when a module loads sees what the run does.
// Both rows record the path of every file the copy touches, from that load to the end of the run, and none may end in API.md: a
// read that the output does not show, because the file is absent or the answer is the same either way, still shows in the record,
// and so does a path resolved against the working directory, which finds the real reference in this repository whatever the copy
// holds.

const PKG = path.resolve(__dirname, '..');
const CORE = path.resolve(PKG, '..', 'core');
const GENERATED = path.join(CORE, 'src', 'generated');

/** A copy runs the whole generator over the committed schemas, more than the default five seconds. */
const TIMEOUT = 120_000;

// The module object the copy requires, not the `import * as fs` namespace above: that namespace's members are getters, and a spy
// on it never sees a call the copy makes through the module itself.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const nodeFs = require('node:fs') as unknown as Record<string, (...args: unknown[]) => unknown>;

/** The calls that open or ask about a file by its path, so a read of an API reference by any of them shows. */
const PATH_READERS = [
  'readFileSync',
  'existsSync',
  'statSync',
  'lstatSync',
  'accessSync',
  'openSync',
  'copyFileSync',
];

type Call = { readonly name: string; readonly path: string };

/** Records the path each of PATH_READERS is called with until `stop`, and lets the call through. */
function recordReads(): { readonly calls: Call[]; readonly stop: () => void } {
  const calls: Call[] = [];
  const spies = PATH_READERS.map((name) => {
    const original = nodeFs[name]!;
    return jest.spyOn(nodeFs, name).mockImplementation((...args: unknown[]) => {
      const first = args[0];
      if (typeof first === 'string' || Buffer.isBuffer(first) || first instanceof URL) {
        calls.push({ name, path: String(first) });
      }
      return original.apply(nodeFs, args);
    });
  });
  return { calls, stop: () => spies.forEach((spy) => spy.mockRestore()) };
}

const isApiReference = (call: Call): boolean => path.basename(call.path) === 'API.md';

/** Copies every file directly in `from` to `to`; `transform` may rewrite a file's name and text. */
function copyFiles(
  from: string,
  to: string,
  transform: (name: string, text: string) => [string, string] = (name, text) => [name, text],
): void {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const [name, text] = transform(
      entry.name,
      fs.readFileSync(path.join(from, entry.name), 'utf8'),
    );
    fs.writeFileSync(path.join(to, name), text);
  }
}

/**
 * Makes a copy of the generator under `root` as the repository lays it out: packages/schema-gen with its source transpiled to
 * CommonJS, its schemas and its top-level JSON files, and packages/core/src/generated with the committed generated files. Nothing
 * else of packages/core is copied, and nothing is loaded: the caller plants what the run should find, then loads the copy.
 */
function copyGenerator(root: string): void {
  const pkg = path.join(root, 'packages', 'schema-gen');
  copyFiles(path.join(PKG, 'src'), path.join(pkg, 'src'), (name, text) =>
    name.endsWith('.ts')
      ? [
          name.replace(/\.ts$/, '.js'),
          ts.transpileModule(text, {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
          }).outputText,
        ]
      : [name, text],
  );
  copyFiles(path.join(PKG, 'schemas'), path.join(pkg, 'schemas'));
  for (const name of fs.readdirSync(PKG).filter((n) => n.endsWith('.json'))) {
    fs.copyFileSync(path.join(PKG, name), path.join(pkg, name));
  }
  copyFiles(GENERATED, path.join(root, 'packages', 'core', 'src', 'generated'));
}

/** Loads the generator copied under `root` and returns its command line. */
function loadGenerator(root: string): (argv: string[]) => number {
  const entry = path.join(root, 'packages', 'schema-gen', 'src', 'generate.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const cli = require(entry) as { main: (argv: string[]) => number };
  return (argv) => cli.main(argv);
}

/** What the command line returned and printed, or what it threw. */
function run(
  main: (argv: string[]) => number,
  argv: string[],
): { code: number | string; out: string } {
  const out: string[] = [];
  const stdout = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out.push(String(chunk));
    return true;
  });
  const stderr = jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    out.push(String(chunk));
    return true;
  });
  try {
    return { code: main(argv), out: out.join('') };
  } catch (err) {
    return { code: err instanceof Error ? err.message : String(err), out: out.join('') };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

/** Loads the copy under `root` and runs `argv` on it, with every path the copy touches recorded from the first module to the end. */
function runRecorded(root: string, argv: string[]): ReturnType<typeof run> & { calls: Call[] } {
  const reads = recordReads();
  try {
    return { ...run(loadGenerator(root), argv), calls: reads.calls };
  } finally {
    reads.stop();
  }
}

describe('generate --check from a copy of the package', () => {
  let scratch: string;
  beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-generate-copy-'));
  });
  afterAll(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it(
    'catches a planted change to a generated file, so the copy is checked and not skipped (control)',
    () => {
      const root = path.join(scratch, 'planted-drift');
      copyGenerator(root);
      // The committed API reference sits where a generator that reads one looks for it, so this row holds either way.
      fs.copyFileSync(path.join(CORE, 'API.md'), path.join(root, 'packages', 'core', 'API.md'));
      const enums = path.join(root, 'packages', 'core', 'src', 'generated', 'enums.ts');
      fs.appendFileSync(enums, '// planted\n');
      const result = run(loadGenerator(root), ['--check']);
      expect(result.code).toBe(1);
      expect(result.out).toContain('enums.ts');
    },
    TIMEOUT,
  );

  it('records the paths of an API reference that a read asks for, by every call that asks (control)', () => {
    const target = path.join(scratch, 'recorder', 'API.md');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'a reference');
    const reads = recordReads();
    try {
      nodeFs.existsSync!(target);
      nodeFs.statSync!(target);
      nodeFs.readFileSync!(target);
      nodeFs.closeSync!(nodeFs.openSync!(target, 'r'));
    } finally {
      reads.stop();
    }
    const asked = new Set(reads.calls.filter((c) => c.path === target).map((c) => c.name));
    expect([...asked].sort()).toEqual(['existsSync', 'openSync', 'readFileSync', 'statSync']);
    expect(reads.calls.filter(isApiReference).length).toBeGreaterThanOrEqual(4);
    // And a recorder that is stopped records nothing more, so a later row starts from its own record.
    const before = reads.calls.length;
    nodeFs.existsSync!(target);
    expect(reads.calls).toHaveLength(before);
  });

  it(
    'finds the committed output current with no API reference of @cfq/core to read, and reads none',
    () => {
      const root = path.join(scratch, 'no-reference');
      copyGenerator(root);
      expect(fs.existsSync(path.join(root, 'packages', 'core', 'API.md'))).toBe(false);
      const result = runRecorded(root, ['--check']);
      expect([result.code, result.out]).toEqual([
        0,
        expect.stringContaining('generated output is current'),
      ]);
      // The record is of the copy's own reads: it holds the file the generator is known to read from the generated code's directory.
      expect(result.calls.some((c) => c.path.endsWith('SCHEMA_VERSIONS.json'))).toBe(true);
      expect(result.calls.filter(isApiReference)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'finds the committed output current whatever an API reference beside it lists, and reads none',
    () => {
      const root = path.join(scratch, 'planted-reference');
      copyGenerator(root);
      // A reference that lists the own names of two hoisted types as root exports and leaves ResourceType out: a generator that
      // named hoisted types by the root namespace would rename BrandStatus and Interval and give Space its plain ResourceType.
      // It is in place before the generator's modules load.
      fs.writeFileSync(
        path.join(root, 'packages', 'core', 'API.md'),
        [
          '# API Reference <a name="API Reference" id="api-reference"></a>',
          '### BrandStatus <a name="BrandStatus" id="@cfq/core.BrandStatus"></a>',
          '### Interval <a name="Interval" id="@cfq/core.Interval"></a>',
          '',
        ].join('\n'),
      );
      const result = runRecorded(root, ['--check']);
      expect([result.code, result.out]).toEqual([
        0,
        expect.stringContaining('generated output is current'),
      ]);
      expect(result.calls.some((c) => c.path.endsWith('SCHEMA_VERSIONS.json'))).toBe(true);
      expect(result.calls.filter(isApiReference)).toEqual([]);
    },
    TIMEOUT,
  );
});
