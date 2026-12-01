// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import * as ts from 'typescript'; // a root devDependency; its readConfigFile admits projen's leading `//` comment line in tsconfig files

interface PackageJson {
  readonly name: string;
  readonly private?: boolean;
  readonly scripts?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly bundledDependencies?: string[];
  /** The array form, or the object form yarn 1 needs for `nohoist`. */
  readonly workspaces?: string[] | { readonly packages: string[]; readonly nohoist?: string[] };
  /** Present on the two projen jsii packages only; a plain package has no `jsii` block. */
  readonly jsii?: unknown;
  /** A projen package's jest configuration: projen writes it here, and no jest.config.js exists. */
  readonly jest?: JestConfig;
}

/**
 * The shape of a jest configuration: one config, or a `projects` list of them. jest also admits a path
 * STRING as a `projects` entry (a configuration file this test never reads), which `testMatchPatterns`
 * refuses.
 */
interface JestConfig {
  readonly testMatch?: string[];
  /** A global option: jest reads it from the top-level configuration only, never from a `projects` entry. */
  readonly maxWorkers?: number | string;
  readonly projects?: (JestConfig | string)[];
}

const root = join(__dirname, '..');
const packagesDir = join(root, 'packages');
const readJson = (path: string): PackageJson =>
  JSON.parse(readFileSync(path, 'utf8')) as PackageJson;
const requireFromHere = createRequire(__filename);

/** A plain package's jest configuration: its jest.config.js module, required; `undefined` when the module is missing. */
function readJestConfig(dir: string): JestConfig | undefined {
  const file = join(dir, 'jest.config.js');
  return existsSync(file) ? (requireFromHere(file) as JestConfig) : undefined;
}

/**
 * The jest configuration of a workspace package: a projen package (one with a `jsii` block) has no
 * jest.config.js, so its configuration is the `jest` key of its package.json, where projen writes it; a
 * plain package's is its jest.config.js module.
 */
function jestConfigOf(dir: string, pkg: PackageJson): JestConfig | undefined {
  return pkg.jsii !== undefined ? pkg.jest : readJestConfig(dir);
}

/**
 * The `testMatch` patterns of a jest configuration: the config's own, or those of every entry of its
 * `projects` list. This FAILS, never skips, on the three shapes that would
 * otherwise fall through as "nothing to assert" and pass: no configuration at all (a plain package with
 * no jest.config.js; a projen package with no `jest` key), a `projects` entry that is a path string
 * rather than a configuration object, and a configuration or entry that yields no `testMatch` pattern
 * (an empty `jest` key on a projen package is this case too). `source` names the file in the message.
 */
function testMatchPatterns(config: JestConfig | undefined, source: string): string[] {
  if (config === undefined) {
    throw new Error(`${source}: no jest configuration (module or jest key missing)`);
  }
  const entries = config.projects ?? [config];
  const patterns: string[] = [];
  for (const entry of entries) {
    if (typeof entry === 'string') {
      throw new Error(
        `${source}: projects entry "${entry}" is a path string, not a configuration object`,
      );
    }
    patterns.push(...(entry.testMatch ?? []));
  }
  if (patterns.length === 0) {
    throw new Error(`${source}: no testMatch pattern`);
  }
  return patterns;
}

const expectedPackages = ['cdk', 'cli', 'core', 'mcp', 'nx-plugin', 'schema-gen', 'widgets'];
const jsiiPackages = ['cdk', 'core'];

/**
 * The workspace packages, enumerated from the root `workspaces` globs as yarn 1 resolves them: an
 * entry ending in `/*` names every child directory of its parent, any other entry names one
 * directory, and a directory counts only when it holds a package.json (an entry whose directory has
 * none, `smoke` or `tools/parity` before it is filled, matches nothing and is not an error).
 * No list of packages is maintained here, so a workspace a later change adds under
 * `adapters/typescript/*`, `smoke` or `tools/parity` is covered when it lands.
 */
function workspacePackageDirs(): string[] {
  const declared = readJson(join(root, 'package.json')).workspaces ?? [];
  const globs = Array.isArray(declared) ? declared : declared.packages;
  const dirs: string[] = [];
  for (const glob of globs) {
    const parent = glob.endsWith('/*') ? join(root, glob.slice(0, -2)) : undefined;
    const candidates =
      parent === undefined
        ? [join(root, glob)]
        : // A `/*` entry whose parent folder is missing (a fresh clone has no adapters/typescript/ once
          // its .gitkeep goes) matches nothing, as in yarn 1; it is not an error.
          (existsSync(parent) ? readdirSync(parent, { withFileTypes: true }) : [])
            .filter((entry) => entry.isDirectory())
            .map((entry) => join(parent, entry.name));
    dirs.push(...candidates.filter((dir) => existsSync(join(dir, 'package.json'))));
  }
  return dirs.sort();
}

/** Every `*.test.ts` under `dir`, recursively; `[]` for a missing directory. */
function testFilesUnder(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return testFilesUnder(join(dir, entry.name));
    }
    return entry.name.endsWith('.test.ts') ? [join(dir, entry.name)] : [];
  });
}

/** Repository-relative names of the enumerated workspace packages (`packages/core`, ...). */
const workspaceNames = workspacePackageDirs().map((dir) => relative(root, dir));

/** The shape of the part of projen's `.projen/tasks.json` this test reads. */
interface TasksJson {
  readonly tasks?: Record<string, { readonly steps?: ReadonlyArray<{ readonly exec?: string }> }>;
}

/**
 * What is wrong with a jsii package's projen tasks: the `compile` step must be `jsii --fail-on-warnings`,
 * the `watch` step `jsii -w --fail-on-warnings`, and a `lint` task must exist. These are the three things
 * `configureJsii()` in .projenrc.ts sets, so a jsii project block that forgets to call it fails here.
 */
function jsiiTaskProblems(tasks: TasksJson): string[] {
  const execs = (name: string): string[] | undefined =>
    tasks.tasks?.[name]?.steps?.map((step) => step.exec ?? '');
  const problems: string[] = [];
  if (JSON.stringify(execs('compile')) !== JSON.stringify(['jsii --fail-on-warnings'])) {
    problems.push(`compile steps are ${JSON.stringify(execs('compile'))}`);
  }
  if (JSON.stringify(execs('watch')) !== JSON.stringify(['jsii -w --fail-on-warnings'])) {
    problems.push(`watch steps are ${JSON.stringify(execs('watch'))}`);
  }
  if (tasks.tasks?.lint === undefined) {
    problems.push('no lint task');
  }
  return problems;
}

/**
 * What is wrong with the lint task of @cfq/core: it must run the dev type check first and then the strict check of src/expr/
 * (`tsconfig.strict-expr.json`), so that `yarn workspaces run lint`, which the root lint script ends with, fails on a strict error.
 */
function strictLintProblems(tasks: TasksJson): string[] {
  const wanted = ['tsc --noEmit -p tsconfig.dev.json', 'tsc --noEmit -p tsconfig.strict-expr.json'];
  const execs = tasks.tasks?.lint?.steps?.map((step) => step.exec ?? '') ?? [];
  return JSON.stringify(execs) === JSON.stringify(wanted)
    ? []
    : [`lint steps are ${JSON.stringify(execs)}`];
}

/** The workspace names of a root `build` script, in the order its `&&` chain runs them. */
function buildChain(script: string): string[] {
  return script.split('&&').flatMap((step) => {
    const match = /^\s*yarn workspace (\S+) /.exec(step);
    return match === null ? [] : [match[1]];
  });
}

/**
 * The sibling `@cfq/*` packages named in `dependencies`, `bundledDependencies` and `peerDependencies`
 * must be built EARLIER in the root build chain than the package that names them, or a fresh checkout's
 * `yarn build` compiles the dependent before its dependency's `lib/` exists. `graph` maps a package name
 * to the siblings it names. A package missing from the chain while a dependent is in it is a problem too.
 */
function buildOrderProblems(script: string, graph: Record<string, string[]>): string[] {
  const chain = buildChain(script);
  const problems: string[] = [];
  for (const [name, siblings] of Object.entries(graph)) {
    if (!chain.includes(name)) continue;
    for (const sibling of siblings) {
      if (!chain.includes(sibling) || chain.indexOf(sibling) > chain.indexOf(name)) {
        problems.push(`${sibling} must be built before ${name}`);
      }
    }
  }
  return problems;
}

/** Each workspace package's `@cfq/*` siblings, read from its package.json. */
function siblingGraph(): Record<string, string[]> {
  const graph: Record<string, string[]> = {};
  for (const name of workspaceNames) {
    const pkg = readJson(join(root, name, 'package.json'));
    const named = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...(pkg.bundledDependencies ?? []),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ];
    graph[pkg.name] = [...new Set(named.filter((dep) => dep.startsWith('@cfq/')))];
  }
  return graph;
}

/** The enumerated workspace packages that projen manages: those with a `.projen/tasks.json`. */
const projenWorkspaceNames = workspaceNames.filter((name) =>
  existsSync(join(root, name, '.projen', 'tasks.json')),
);

describe('workspaces under packages/', () => {
  test('are exactly the seven packages', () => {
    expect(readdirSync(packagesDir).sort()).toEqual(expectedPackages);
  });

  test('the root workspaces list is the expected list, in its order', () => {
    const declared = readJson(join(root, 'package.json')).workspaces;
    expect(Array.isArray(declared) ? declared : declared?.packages).toEqual([
      'packages/*',
      'adapters/typescript/*',
      'smoke',
      'tools/parity',
    ]);
  });

  test('the bundled @cfq/widgets of @cfq/cdk is not hoisted, so npm pack finds it under the package', () => {
    // Under yarn 1 a workspace package is a symlink in the root node_modules unless it is listed in `nohoist`; `npm pack`
    // (which jsii-pacmak runs) bundles only what sits under the package's own node_modules, so a hoisted widgets is left out of
    // the jsii tarball. The object form of `workspaces` is the only form that accepts `nohoist`.
    const declared = readJson(join(root, 'package.json')).workspaces;
    expect(Array.isArray(declared)).toBe(false);
    const cdk = readJson(join(packagesDir, 'cdk', 'package.json'));
    for (const bundled of cdk.bundledDependencies ?? []) {
      const entry = `@cfq/cdk/${bundled}`;
      const nohoist = Array.isArray(declared) ? [] : (declared?.nohoist ?? []);
      expect([bundled, nohoist.includes(entry)]).toEqual([bundled, true]);
    }
    expect(cdk.bundledDependencies).toContain('@cfq/widgets');
  });

  test('the globs resolve to at least the seven packages under packages/', () => {
    // The denominator of every enumerated case below: the seven packages under `packages/` always
    // resolve, and the other root globs (`adapters/typescript/*`, `smoke`, `tools/parity`) add the
    // workspaces that carry a package.json today; one added later joins the enumeration with no edit here.
    expect(workspaceNames).toEqual(
      expect.arrayContaining(expectedPackages.map((dir) => `packages/${dir}`)),
    );
  });

  test.each(expectedPackages)('packages/%s has the matching @cfq/ scope name', (dir) => {
    expect(readJson(join(packagesDir, dir, 'package.json')).name).toBe(`@cfq/${dir}`);
  });

  test.each(workspaceNames)('%s has build, lint and test scripts', (name) => {
    // The root `yarn build`, `yarn workspaces run test` and `yarn workspaces run lint` name these
    // scripts; a workspace without one of them fails every workspace after it. Every workspace the
    // root globs resolve to is checked, the adapters, smoke and tools/parity included.
    const pkg = readJson(join(root, name, 'package.json'));
    expect(Object.keys(pkg.scripts ?? {})).toEqual(
      expect.arrayContaining(['build', 'lint', 'test']),
    );
  });

  test('the enumeration finds both projen packages', () => {
    // The denominator of the case below: a zero-length enumeration would pass it vacuously.
    expect(projenWorkspaceNames).toEqual(jsiiPackages.map((dir) => `packages/${dir}`));
  });

  test.each(projenWorkspaceNames)(
    '%s compiles with jsii --fail-on-warnings, watches the same way, and has a lint task',
    (name) => {
      const tasks = JSON.parse(
        readFileSync(join(root, name, '.projen', 'tasks.json'), 'utf8'),
      ) as TasksJson;
      expect(jsiiTaskProblems(tasks)).toEqual([]);
    },
  );

  test('the jsii task check catches a project block that skipped configureJsii', () => {
    // Planted control on a copy of the real tasks.json: projen's own defaults (the silenced reserved-word
    // warning, no lint task) must each be reported, and the unmodified copy must be clean.
    const real = JSON.parse(
      readFileSync(join(root, 'packages', 'core', '.projen', 'tasks.json'), 'utf8'),
    ) as TasksJson;
    expect(jsiiTaskProblems(real)).toEqual([]);
    const silenced = JSON.stringify(real).replaceAll(
      '--fail-on-warnings',
      '--silence-warnings=reserved-word',
    );
    expect(jsiiTaskProblems(JSON.parse(silenced) as TasksJson)).toHaveLength(2);
    const withoutLint = Object.entries(real.tasks ?? {}).filter(([task]) => task !== 'lint');
    expect(jsiiTaskProblems({ tasks: Object.fromEntries(withoutLint) })).toEqual(['no lint task']);
  });

  test('the lint task of @cfq/core also type-checks src/expr/ under the two strict flags, and the root lint script reaches it', () => {
    // A strict error reintroduced into src/expr/ fails the package's lint task, which the root lint script runs last, so the Lint
    // step of the GitHub workflow and the lint job of the GitLab pipeline fail with it.
    const real = JSON.parse(
      readFileSync(join(root, 'packages', 'core', '.projen', 'tasks.json'), 'utf8'),
    ) as TasksJson;
    expect(strictLintProblems(real)).toEqual([]);
    const strict = ts.readConfigFile(
      join(packagesDir, 'core', 'tsconfig.strict-expr.json'),
      ts.sys.readFile,
    );
    expect(strict.error).toBeUndefined();
    expect(strict.config).toMatchObject({
      extends: './tsconfig.dev.json',
      compilerOptions: { noUncheckedIndexedAccess: true, noImplicitOverride: true },
      include: ['src/expr/**/*.ts'],
    });
    expect(readJson(join(root, 'package.json')).scripts?.lint).toMatch(
      /&& yarn workspaces run lint$/,
    );
    // Planted control: a lint task that lost the strict step, or that runs it first, is reported.
    const [dev, strictStep] = real.tasks?.lint?.steps ?? [];
    expect(strictLintProblems({ tasks: { lint: { steps: [dev] } } })).toHaveLength(1);
    expect(strictLintProblems({ tasks: { lint: { steps: [strictStep, dev] } } })).toHaveLength(1);
  });

  test('the root build script builds every sibling a package names before that package', () => {
    // @cfq/cdk bundles @cfq/widgets and depends on @cfq/core, and widgets depends on
    // core: the build order core, widgets, cdk is what keeps a fresh checkout's `yarn build` from compiling
    // a dependent before its dependency's lib/ exists (TS2307). The graph is read from the package.json files.
    const script = readJson(join(root, 'package.json')).scripts?.build ?? '';
    expect(buildChain(script)).toEqual(
      expect.arrayContaining(['@cfq/core', '@cfq/widgets', '@cfq/cdk']),
    );
    expect(buildOrderProblems(script, siblingGraph())).toEqual([]);
  });

  test('the build order check catches a dependent built before its dependency', () => {
    // Planted control: the committed script against the real package graph is clean; the
    // same script with the widgets and cdk steps swapped, or with widgets missing, is reported.
    const script = readJson(join(root, 'package.json')).scripts?.build ?? '';
    const planGraph = {
      '@cfq/core': [],
      '@cfq/widgets': ['@cfq/core'],
      '@cfq/cdk': ['@cfq/core', '@cfq/widgets'],
    };
    expect(buildOrderProblems(script, planGraph)).toEqual([]);
    const swapped = script
      .replace('@cfq/widgets build', '@cfq/TMP build')
      .replace('@cfq/cdk compile', '@cfq/widgets build')
      .replace('@cfq/TMP build', '@cfq/cdk compile');
    expect(buildOrderProblems(swapped, planGraph)).toEqual([
      '@cfq/widgets must be built before @cfq/cdk',
    ]);
    const missing = script.replace(' && yarn workspace @cfq/widgets build', '');
    expect(buildOrderProblems(missing, planGraph)).toEqual([
      '@cfq/widgets must be built before @cfq/cdk',
    ]);
  });

  test('schema-gen is private and the others are not', () => {
    for (const dir of expectedPackages) {
      const pkg = readJson(join(packagesDir, dir, 'package.json'));
      expect(pkg.private ?? false).toBe(dir === 'schema-gen');
    }
  });

  test.each(jsiiPackages)(
    '%s pins jsii ~5.9.0 and the same TypeScript ~5.9.3 as the root',
    (dir) => {
      const pkg = readJson(join(packagesDir, dir, 'package.json'));
      const rootPkg = readJson(join(root, 'package.json'));
      expect(pkg.devDependencies?.jsii).toBe('~5.9.0');
      expect(pkg.devDependencies?.typescript).toBe('~5.9.3');
      expect(rootPkg.devDependencies?.typescript).toBe('~5.9.3');
    },
  );

  test.each(jsiiPackages)(
    '%s pins lib es2022 in both projen tsconfigs, as tsconfig.base.json does',
    (dir) => {
      // The `lib` setting is a per-package pin. tsconfig.base.json
      // (test/tsconfig-base.test.ts reads it) and each jsii package's projen tsconfigs pin lib: ["es2022"], so
      // Error.cause reads type-check. Two files carry it (the one jsiiLib constant of .projenrc.ts): tsconfig.json,
      // which the jsii compile runs under through jsii.tsconfig (strict; ES2022 target, because jsii refuses an
      // ES2020 tsconfig), and tsconfig.dev.json, which the lint task and jest run under. projen writes both
      // with a leading `//` comment line, which JSON.parse and require refuse, so they are read with TypeScript's own
      // reader, as every read of a projen tsconfig in this repository is. widgets' ["es2022", "dom"] is checked by its own test.
      for (const file of ['tsconfig.json', 'tsconfig.dev.json']) {
        const parsed = ts.readConfigFile(join(packagesDir, dir, file), ts.sys.readFile);
        expect(parsed.error).toBeUndefined();
        const options = (parsed.config as { compilerOptions: { lib?: string[]; target?: string } })
          .compilerOptions;
        expect(options.lib).toEqual(['es2022']);
        if (file === 'tsconfig.json') {
          expect(options.target).toBe('ES2022');
        }
      }
    },
  );

  test.each(jsiiPackages)(
    '%s sets its projen jest testMatch to the one accepted pattern',
    (dir) => {
      // projen writes `<rootDir>/@(src|test)/**/*(*.)@(spec|test).ts?(x)` by
      // default, which this test does NOT accept; .projenrc.ts sets jestOptions.jestConfig.testMatch to this
      // one pattern for core and cdk (both keep projen's test/). The enumerated case below reads the
      // directory back from the pattern's prefix and checks it on disk.
      const pkg = readJson(join(packagesDir, dir, 'package.json'));
      expect(pkg.jest?.testMatch).toEqual(['<rootDir>/test/**/*.test.ts']);
    },
  );

  test.each(workspaceNames)(
    '%s keeps its jest tests under the directory its testMatch names, which holds at least one *.test.ts',
    (name) => {
      // EVERY plain workspace package keeps its tests under tests/, smoke and
      // tools/parity included, and the two jsii packages keep projen's test/. ONE read path per package
      // kind: a jsii package's testMatch is read from the `jest` key of package.json, where projen writes
      // it (it has no jest.config.js), and every pattern has to start <rootDir>/test/; a plain package's
      // testMatch comes from its jest.config.js, a module, so it is required rather than parsed, a config
      // that splits into `projects` (schema-gen's) is read entry by entry, and every pattern has
      // to start <rootDir>/tests/. `testMatchPatterns` throws, so this case FAILS and never skips, when
      // the configuration is missing, when a `projects` entry is a path string, or when no pattern is
      // found (the four refusal cases below prove each branch on a fixture). The
      // directory has to hold at least one *.test.ts file: a test directory that exists and holds none
      // is a silently empty suite too.
      const dir = join(root, name);
      const pkg = readJson(join(dir, 'package.json'));
      const jsii = pkg.jsii !== undefined;
      const source = jsii ? `${name}/package.json (jest key)` : `${name}/jest.config.js`;
      const patterns = testMatchPatterns(jestConfigOf(dir, pkg), source);
      const testdir = jsii ? 'test' : 'tests';
      for (const pattern of patterns) {
        expect(pattern.startsWith(`<rootDir>/${testdir}/`)).toBe(true);
      }
      expect(testFilesUnder(join(dir, testdir)).length).toBeGreaterThan(0);
    },
  );

  describe('the testMatch read fails, never skips, on a configuration it cannot assert', () => {
    // Before this check, a package with no pattern, a `projects` entry that is a
    // path string, or no configuration module at all fell through the enumerated case as "nothing to
    // assert" and passed. Each branch is proven here on a throwaway fixture package, so a later edit
    // that softens `testMatchPatterns` back into a skip goes red.
    const fixtures: string[] = [];
    afterAll(() => {
      for (const dir of fixtures) {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    /** A throwaway plain package directory holding the given jest.config.js body, or no config at all. */
    function plainPackage(configBody?: string): string {
      const dir = mkdtempSync(join(tmpdir(), 'cfq-workspaces-'));
      fixtures.push(dir);
      if (configBody !== undefined) {
        writeFileSync(join(dir, 'jest.config.js'), configBody);
      }
      return dir;
    }

    test('a plain package with no jest.config.js is refused as a missing configuration', () => {
      const dir = plainPackage();
      expect(() => testMatchPatterns(readJestConfig(dir), 'fixture')).toThrow(
        'no jest configuration',
      );
    });

    test('a projects entry that is a path string is refused', () => {
      const dir = plainPackage(
        "module.exports = { projects: ['<rootDir>/jest.unit.config.js'] };\n",
      );
      expect(() => testMatchPatterns(readJestConfig(dir), 'fixture')).toThrow('is a path string');
    });

    test('a configuration that yields no testMatch pattern is refused, alone or as a projects entry', () => {
      const bare = plainPackage("module.exports = { testEnvironment: 'node' };\n");
      expect(() => testMatchPatterns(readJestConfig(bare), 'fixture')).toThrow(
        'no testMatch pattern',
      );
      const emptyEntry = plainPackage('module.exports = { projects: [{ testMatch: [] }] };\n');
      expect(() => testMatchPatterns(readJestConfig(emptyEntry), 'fixture')).toThrow(
        'no testMatch pattern',
      );
    });

    test('a projen package is read from the jest key of its package.json: a missing key and an empty key are refused, the pinned pattern passes', () => {
      // projen writes the configuration into package.json and no jest.config.js exists, so the key is
      // the object the refusals apply to: a missing key is a missing configuration, an empty key
      // yields no pattern, and the pinned pattern passes.
      // The pinned-pattern read goes through jestConfigOf too, against a directory that holds no
      // jest.config.js: a jestConfigOf that ignored `jsii` and fell through to the module read would
      // return undefined here and fail, so the key path itself is what this case proves.
      const projen = { name: '@cfq/fixture', jsii: {} };
      const pinned = ['<rootDir>/test/**/*.test.ts'];
      expect(() => testMatchPatterns(jestConfigOf('/nonexistent', projen), 'fixture')).toThrow(
        'no jest configuration',
      );
      expect(() => testMatchPatterns({ ...projen, jest: {} }.jest, 'fixture')).toThrow(
        'no testMatch pattern',
      );
      expect(jestConfigOf('/nonexistent', { ...projen, jest: { testMatch: pinned } })).toEqual({
        testMatch: pinned,
      });
      expect(
        testMatchPatterns(
          jestConfigOf('/nonexistent', { ...projen, jest: { testMatch: pinned } }),
          'fixture',
        ),
      ).toEqual(pinned);
    });
  });

  test.each(expectedPackages.filter((d) => !jsiiPackages.includes(d)))(
    '%s extends tsconfig.base.json and uses the shared jest preset',
    (dir) => {
      const tsconfig = JSON.parse(
        readFileSync(join(packagesDir, dir, 'tsconfig.json'), 'utf8'),
      ) as { extends: string };
      expect(tsconfig.extends).toBe('../../tsconfig.base.json');
      expect(existsSync(join(packagesDir, dir, 'jest.config.js'))).toBe(true);
      expect(readFileSync(join(packagesDir, dir, 'jest.config.js'), 'utf8')).toContain(
        "require('../../jest.preset.js')",
      );
    },
  );
});

describe('the adapters directory', () => {
  test('holds no placeholder file beside the populated adapter packages', () => {
    expect(existsSync(join(root, 'adapters', 'typescript', '.gitkeep'))).toBe(false);
  });
});

describe('packaging of the plain packages', () => {
  interface Manifest {
    readonly scripts?: Record<string, string>;
    readonly dependencies?: Record<string, string>;
    readonly peerDependencies?: Record<string, string>;
    readonly peerDependenciesMeta?: Record<string, { readonly optional?: boolean }>;
  }
  const manifestOf = (dir: string): Manifest =>
    JSON.parse(readFileSync(join(packagesDir, dir, 'package.json'), 'utf8')) as Manifest;
  /** A tsconfig file as TypeScript reads it (projen and the cli write a leading `//` comment line). */
  const tsconfigOf = (dir: string, file: string) =>
    ts.readConfigFile(join(packagesDir, dir, file), ts.sys.readFile).config as {
      extends?: string;
      compilerOptions?: { types?: string[]; rootDir?: string; noEmit?: boolean };
    };

  test('no package accepts any version of a sibling workspace package', () => {
    // A `*` range accepts every release of the sibling once it is published, majors included; the workspace link is the same
    // copy either way, so the looser range buys nothing. The repo's convention is `^1.0.0` (or the exact `1.0.0`). Every
    // workspace is read, the adapters, the smoke workspace and the parity tool included.
    expect(workspaceNames.length).toBeGreaterThan(expectedPackages.length);
    for (const dir of workspaceNames) {
      const manifest = JSON.parse(
        readFileSync(join(root, dir, 'package.json'), 'utf8'),
      ) as Manifest;
      for (const [section, deps] of [
        ['dependencies', manifest.dependencies],
        ['peerDependencies', manifest.peerDependencies],
      ] as const) {
        for (const [name, range] of Object.entries(deps ?? {})) {
          if (name.startsWith('@cfq/')) {
            expect([dir, section, name, range === '*']).toEqual([dir, section, name, false]);
          }
        }
      }
    }
    // The enumeration reaches the workspaces outside packages/.
    expect(workspaceNames).toEqual(
      expect.arrayContaining(['adapters/typescript/common', 'smoke', 'tools/parity']),
    );
  });

  /** A range that names a floor and no ceiling: `>=5.0.0`, or a caret range (the same major forward). A tilde or exact pin is not. */
  const isOpenRange = (range: string): boolean => /^(>=|\^)\d+(\.\d+){0,2}$/.test(range);

  test('the cli pins core, declares constructs, and declares ts-node and typescript as optional peers with open ranges', () => {
    const cli = manifestOf('cli');
    expect(cli.dependencies?.['@cfq/core']).toBe('^1.0.0');
    expect(cli.peerDependencies?.constructs).toBe('^10.5.0');
    for (const name of ['ts-node', 'typescript']) {
      expect([name, cli.peerDependencies?.[name] !== undefined]).toEqual([name, true]);
      expect([name, cli.peerDependenciesMeta?.[name]?.optional]).toEqual([name, true]);
      // npm 7 and later enforce an optional peer's range whenever the package is installed, so a pin to the repository's own
      // TypeScript would refuse the install for a consumer on another release; ts-node needs some TypeScript, not this one.
      expect([name, isOpenRange(cli.peerDependencies?.[name] ?? '')]).toEqual([name, true]);
    }
    expect(cli.peerDependencies?.typescript).toBe('>=5.0.0');
    expect(cli.peerDependencies?.['ts-node']).toBe('^10.9.0');
    // The repository's own compiler stays pinned where it is built and tested.
    const manifest = JSON.parse(readFileSync(join(packagesDir, 'cli', 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    expect(manifest.devDependencies.typescript).toBe('~5.9.3');
    expect(manifest.devDependencies['ts-node']).toBeDefined();
    // Planted controls.
    for (const closed of ['~5.9.3', '5.9.3', '>=5.0.0 <6', '', '*']) {
      expect([closed, isOpenRange(closed)]).toEqual([closed, false]);
    }
    for (const open of ['>=5.0.0', '^10.9.0', '>=5']) {
      expect([open, isOpenRange(open)]).toEqual([open, true]);
    }
  });

  test('the cli ignores only its own lib/ directory in jest, and its test project extends the build project', () => {
    const jest = readJestConfig(join(packagesDir, 'cli')) as {
      testPathIgnorePatterns?: string[];
    };
    expect(jest.testPathIgnorePatterns).toContain('<rootDir>/lib/');
    // An unanchored '/lib/' matches any checkout path that holds that segment, such as /var/lib/.
    expect(jest.testPathIgnorePatterns).not.toContain('/lib/');
    const build = tsconfigOf('cli', 'tsconfig.json');
    expect(build.compilerOptions?.types).toEqual(['node']);
    const testProject = tsconfigOf('cli', 'tsconfig.test.json');
    expect(testProject.extends).toBe('./tsconfig.json');
    expect(testProject.compilerOptions?.types).toEqual(['node', 'jest']);
    expect(testProject.compilerOptions?.noEmit).toBe(true);
  });

  test('the mcp lint never emits, its build runs no chmod, and it pins cli and core exactly', () => {
    const mcp = manifestOf('mcp');
    expect(mcp.scripts?.lint).toContain('--noEmit');
    expect(mcp.scripts?.build).not.toMatch(/chmod/);
    expect(mcp.dependencies?.['@cfq/cli']).toBe('1.0.0');
    expect(mcp.dependencies?.['@cfq/core']).toBe('1.0.0');
    // The output directory is dist/, which the root .gitignore covers (a `dist/` rule at any depth).
    expect(readFileSync(join(root, '.gitignore'), 'utf8').split('\n')).toContain('dist/');
  });

  /** The lines of a README that run a @cfq package through npx with no version or with -y (an unreviewed install). */
  function unpinnedNpx(text: string): string[] {
    return text
      .split('\n')
      .filter(
        (line) =>
          /\bnpx\s+(?:-y|--yes)\b[^\n]*@cfq\//.test(line) ||
          /\bnpx\s+(?:-[a-z]+\s+)*@cfq\/[\w-]+(?:\s|$|["'`])/.test(line) ||
          /"(?:-y|--yes)"\s*,\s*"@cfq\/[\w-]+"/.test(line),
      );
  }

  test('no README runs a @cfq package through npx unpinned or with -y', () => {
    const readmes = [
      join(root, 'README.md'),
      ...['packages', 'adapters/typescript', 'tools'].flatMap((parent) =>
        readdirSync(join(root, parent), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(root, parent, entry.name, 'README.md')),
      ),
      join(root, 'smoke', 'README.md'),
    ].filter((file) => existsSync(file));
    expect(readmes.length).toBeGreaterThan(5);
    for (const file of readmes) {
      expect([relative(root, file), unpinnedNpx(readFileSync(file, 'utf8'))]).toEqual([
        relative(root, file),
        [],
      ]);
    }
    // Planted controls: the shapes the rule refuses are found, and the pinned form is not.
    expect(
      unpinnedNpx('"args": ["-y", "@cfq/mcp"]\nclaude mcp add x -- npx -y @cfq/mcp'),
    ).toHaveLength(2);
    expect(unpinnedNpx('npx @cfq/mcp --allow-apply')).toHaveLength(1);
    expect(unpinnedNpx('npx --yes @cfq/cli synth')).toHaveLength(1);
    expect(unpinnedNpx('npx @cfq/mcp@1.2.3 --allow-apply')).toEqual([]);
  });
});

describe('the shared jest configuration bounds every jest process', () => {
  // jest starts one worker per core less one by default, and each ts-jest worker holds a compiler: on a large machine that
  // many workers exhaust memory. The bound lives in the configuration, so a local run and the CI job take the same one and no
  // command line carries a flag.
  test('the preset and the root configuration carry an integer bound of four', () => {
    const preset = requireFromHere(join(root, 'jest.preset.js')) as JestConfig;
    expect(preset.maxWorkers).toBe(4);
    const rootConfig = requireFromHere(join(root, 'jest.config.js')) as JestConfig;
    expect(rootConfig.maxWorkers).toBe(4);
  });

  test.each(workspaceNames)(
    '%s sets maxWorkers at the top level of its jest configuration (two for the cdk suite, four elsewhere)',
    (name) => {
      const dir = join(root, name);
      const config = jestConfigOf(dir, readJson(join(dir, 'package.json')));
      // A `projects` list takes its worker count from the top level, never from an entry, so the top level is what is read.
      expect([name, config?.maxWorkers]).toEqual([name, name === 'packages/cdk' ? 2 : 4]);
    },
  );

  test('every workspace test script runs bare: no worker flag, no argument, a known jest shape', () => {
    const shapes = /^(jest|projen test|yarn build && jest|jest --selectProjects unit)$/;
    for (const name of workspaceNames) {
      const script = readJson(join(root, name, 'package.json')).scripts?.test;
      expect([name, typeof script]).toEqual([name, 'string']);
      expect([name, /--maxWorkers|\$@|\$1/.test(script ?? '')]).toEqual([name, false]);
      expect([name, shapes.test(script ?? '')]).toEqual([name, true]);
    }
    // Planted controls.
    expect(shapes.test('jest --maxWorkers=4')).toBe(false);
    expect(shapes.test('node --test')).toBe(false);
    expect(shapes.test('jest && tsc')).toBe(false);
  });
});

describe('coverage thresholds in .projenrc.ts', () => {
  const source = readFileSync(join(root, '.projenrc.ts'), 'utf8');
  const code = source
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n');

  test('the cdk package has its own named entry, and raising the core figure does not move it', () => {
    expect(code).toMatch(/const CDK_COVERAGE_THRESHOLD = \{ lines: 90 \};/);
    expect(code).toContain('coverageThreshold: CDK_COVERAGE_THRESHOLD');
    expect(code).not.toContain('COVERAGE_THRESHOLD.global');
    // The schedule comment says what step 2 changes, and that the cdk entry is outside it.
    expect(source).toContain('step 2 does not move it');
    const cdk = readJson(join(packagesDir, 'cdk', 'package.json')).jest as unknown as {
      coverageThreshold: unknown;
    };
    // projen writes the option under `global`.
    expect(cdk.coverageThreshold).toEqual({ global: { lines: 90 } });
  });
});
