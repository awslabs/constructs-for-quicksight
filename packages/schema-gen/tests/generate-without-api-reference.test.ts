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
// input it reads by its own paths: once with no API reference beside core's generated code, and once with a planted one.

const PKG = path.resolve(__dirname, '..');
const CORE = path.resolve(PKG, '..', 'core');
const GENERATED = path.join(CORE, 'src', 'generated');

/** A copy runs the whole generator over the committed schemas, more than the default five seconds. */
const TIMEOUT = 120_000;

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
 * A copy of the generator under `root` as the repository lays it out: packages/schema-gen with its source transpiled to CommonJS,
 * its schemas and its top-level JSON files, and packages/core/src/generated with the committed generated files. Nothing else of
 * packages/core is copied. Returns the generator's command line.
 */
function copyGenerator(root: string): (argv: string[]) => number {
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
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const cli = require(path.join(pkg, 'src', 'generate.js')) as { main: (argv: string[]) => number };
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
      const main = copyGenerator(root);
      // The committed API reference sits where a generator that reads one looks for it, so this row holds either way.
      fs.copyFileSync(path.join(CORE, 'API.md'), path.join(root, 'packages', 'core', 'API.md'));
      const enums = path.join(root, 'packages', 'core', 'src', 'generated', 'enums.ts');
      fs.appendFileSync(enums, '// planted\n');
      const result = run(main, ['--check']);
      expect(result.code).toBe(1);
      expect(result.out).toContain('enums.ts');
    },
    TIMEOUT,
  );

  it(
    'finds the committed output current with no API reference of @cfq/core to read',
    () => {
      const root = path.join(scratch, 'no-reference');
      const main = copyGenerator(root);
      expect(fs.existsSync(path.join(root, 'packages', 'core', 'API.md'))).toBe(false);
      const result = run(main, ['--check']);
      expect([result.code, result.out]).toEqual([
        0,
        expect.stringContaining('generated output is current'),
      ]);
    },
    TIMEOUT,
  );

  it(
    'finds the committed output current whatever an API reference beside it lists',
    () => {
      const root = path.join(scratch, 'planted-reference');
      const main = copyGenerator(root);
      // A reference that lists the own names of two hoisted types as root exports and leaves ResourceType out: a generator that
      // named hoisted types by the root namespace would rename BrandStatus and Interval and give Space its plain ResourceType.
      fs.writeFileSync(
        path.join(root, 'packages', 'core', 'API.md'),
        [
          '# API Reference <a name="API Reference" id="api-reference"></a>',
          '### BrandStatus <a name="BrandStatus" id="@cfq/core.BrandStatus"></a>',
          '### Interval <a name="Interval" id="@cfq/core.Interval"></a>',
          '',
        ].join('\n'),
      );
      const result = run(main, ['--check']);
      expect([result.code, result.out]).toEqual([
        0,
        expect.stringContaining('generated output is current'),
      ]);
    },
    TIMEOUT,
  );
});
