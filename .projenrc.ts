// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { awscdk, cdk, javascript, TextFile } from 'projen';

/**
 * The repository root is a plain yarn-workspaces package.json that projen does not manage.
 * Each project below is a root-less projen project (no `parent`) with an `outdir`, so it
 * writes its generated files into its own package directory and nowhere else. Run with
 * `yarn projen` from the repository root after any edit here.
 */

/**
 * The Go module both jsii packages publish into (`targets.go.moduleName`), with `cfqcore` and
 * `cfqcdk` as its packages. A path under the project's public GitHub
 * namespace; nothing is published to it yet; the Go adapters and the smoke program reference this value.
 */
const GO_MODULE = 'github.com/awslabs/constructs-for-quicksight-go';

/** The release version written into both jsii libraries' package.json (release is false, so projen has no bump task). */
const VERSION = '1.0.0';

/** Paths the development tsconfig leaves out; configureJsii() re-applies them after construction. */
const jsiiDevExcludes = ['lib', 'dist', 'coverage', 'test-reports', 'errors.d.ts'];

/** The `lib` every jsii package pins, in tsconfig.json (the jsii compile) and tsconfig.dev.json (lint and jest). */
const jsiiLib = ['es2022'];

/** The one jest testMatch the root workspaces test accepts for a projen package. */
const jsiiTestMatch = '<rootDir>/test/**/*.test.ts';

const jsiiDefaults = {
  defaultReleaseBranch: 'main',
  author: 'Amazon.com, Inc. or its affiliates',
  authorOrganization: true,
  // Placeholders until publishing is decided (see RELEASE.md).
  authorAddress: 'https://github.com/awslabs/constructs-for-quicksight',
  repositoryUrl: 'https://github.com/awslabs/constructs-for-quicksight.git',
  license: 'Apache-2.0',
  copyrightOwner: 'Amazon.com, Inc. or its affiliates',
  stability: cdk.Stability.STABLE,
  npmAccess: javascript.NpmAccess.PUBLIC,
  packageManager: javascript.NodePackageManager.YARN_CLASSIC,
  minNodeVersion: '22.13.0',
  // jsii 5.9 compiles with TypeScript 5.9; the root pins the same ~5.9.3 so both resolve to one copy.
  jsiiVersion: '~5.9.0',
  typescriptVersion: '~5.9.3',
  projenVersion: '0.104.11',
  // The one jest testMatch the root test/workspaces.test.ts accepts for a projen package is
  // `<rootDir>/test/**/*.test.ts` (its prefix check for a jsii package is `<rootDir>/test/`). Both jsii packages keep projen's default testdir, test/. This option puts
  // that pattern first, but projen appends its own two defaults after it, so configureJsii() below
  // removes them. `updateSnapshot: NEVER` keeps projen from adding `--updateSnapshot` to the `test`
  // task: with the GitHub build workflow off, nothing else would catch a snapshot rewritten in CI,
  // so a changed snapshot fails the run.
  jestOptions: {
    jestVersion: '^30.0.0',
    // maxWorkers bounds the jest processes of both jsii packages the way jest.preset.js bounds the plain ones (jest's
    // default is one worker per core less one, and each ts-jest worker holds a compiler); @cfq/cdk lowers it to two.
    jestConfig: { testMatch: [jsiiTestMatch], maxWorkers: 4 },
    updateSnapshot: javascript.UpdateSnapshot.NEVER,
  },
  // projen 0.104.11 writes the development tsconfig to test/tsconfig.json by default and includes
  // only the test directory. The repository uses packages/<pkg>/tsconfig.dev.json, covering src/ and
  // the tests, as the file the lint task and jest run under and the file that carries the lib pin,
  // so the option restores that name; the default `**/*.ts` include is concatenated with the two
  // below, and the excludes keep compiled output and generated declarations out of the check. The
  // file extends the compile's tsconfig.json, so it inherits its target (ES2022). These are
  // constructor options, so they live here and not in configureJsii(); the lint task that reads the
  // file is added there.
  tsconfigDevFile: 'tsconfig.dev.json',
  tsconfigDev: {
    include: ['src/**/*.ts', 'test/**/*.ts'],
    exclude: jsiiDevExcludes,
    compilerOptions: { lib: [...jsiiLib] },
  },
  // The root owns eslint, prettier, CI and release; projen owns compile, test and packaging only.
  github: false,
  release: false,
  buildWorkflow: false,
  depsUpgrade: false,
  // jsii-docgen writes API.md from each package's .jsii assembly. It reads the assemblies of the package's dependencies from the
  // package's own node_modules, so the root package.json lists those dependencies in workspaces.nohoist.
  docgen: true,
  eslint: false,
  prettier: false,
  sampleCode: false,
  projenrcJs: false,
  projenrcTs: false,
  projenrcJson: false,
  // jsii warns JSII6 unless the development copy of a jsii-typed peer is pinned to the peer range's
  // floor; the compile below is held to zero warnings, so the pin is on.
  peerDependencyOptions: { pinnedDevDependency: true },
} satisfies Partial<cdk.JsiiProjectOptions>;

/**
 * The per-project tweaks every cdk.JsiiProject in this repository needs. Every jsii project calls
 * this once, right after it is constructed and before `synth()`; a later jsii project (such as
 * `@cfq/cdk`) calls it too instead of repeating the steps. The constructor-time half (jestOptions,
 * the dev tsconfig file and its options) is in `jsiiDefaults` above.
 */
function configureJsii(p: cdk.JsiiProject): void {
  // projen's JsiiProject declares jsii-diff and jsii-pacmak with no version ("*") after the `devDeps`
  // option is applied, so the option cannot pin them (measured 2026-10-23: the regenerated files
  // were byte-identical). Declared again here, they replace the unversioned entries, so an unfrozen
  // install cannot pull any release. The pin is the release the lockfile resolves (1.142.0, read
  // from node_modules 2026-10-23).
  p.addDevDeps('jsii-diff@^1.142.0', 'jsii-pacmak@^1.142.0');

  // projen adds its own default testMatch patterns after the one passed in jestOptions, so the
  // rendered jest config would carry three patterns, two of which admit a test beside its source
  // under src/ and which the root workspaces test refuses. Keep the single required pattern. The
  // list is private in projen's typings (no public way to remove a pattern), hence the cast.
  const jestTestMatch = (p.jest as unknown as { testMatch: string[] }).testMatch;
  jestTestMatch.splice(0, jestTestMatch.length, jsiiTestMatch);

  // The shared development-tsconfig settings are applied again here, after construction, so a
  // project that passes its own `tsconfigDev` in its options (the cdk block can add
  // `esModuleInterop` that way) cannot replace them: the constructor option is a whole-object
  // replacement, while these calls add to what the project ended up with. The excludes keep compiled
  // output and generated declarations out of the check (addExclude ignores a pattern already
  // present), and the override puts the ES2022 lib pin back in tsconfig.dev.json, where the lint task
  // and jest read it. `tsconfigDevFile` stays a constructor option in jsiiDefaults: the file name
  // cannot change after construction.
  for (const pattern of jsiiDevExcludes) {
    p.tsconfigDev.addExclude(pattern);
  }
  p.tsconfigDev.file.addOverride('compilerOptions.lib', [...jsiiLib]);

  // Zero warnings is the bar for the jsii compile; projen's default
  // `jsii --silence-warnings=reserved-word`, in both the compile and the watch task, would hide the
  // one class of warning that makes the library rename members for the target languages.
  p.compileTask.reset('jsii --fail-on-warnings');
  p.watchTask.reset('jsii -w --fail-on-warnings');

  // The per-package type check of src/ and the tests: the `lint`
  // script every workspace carries, so `yarn workspaces run lint` at the root has one target per
  // package and type-checks them all the same way. The plain packages' reason (ts-jest
  // transpile-only under isolatedModules) applies here too: the generated tsconfig.dev.json sets
  // `isolatedModules: true` and ts-jest runs under it, so jest reports no type error and the script
  // is the type check. projen's tsconfig.dev.json includes src/ and the test directory; projen's
  // tsconfig.json, the one the jsii compile runs under (ES2022, measured 2026-10-23), covers src/
  // alone.
  p.addTask('lint', {
    description:
      'Type-check src/ and the tests: the lint script every workspace carries for yarn workspaces run lint.',
    exec: 'tsc --noEmit -p tsconfig.dev.json',
  });
}

const core = new cdk.JsiiProject({
  ...jsiiDefaults,
  name: '@cfq/core',
  outdir: 'packages/core',
  description:
    'Amazon QuickSight definitions as constructs: generated model, builders, expressions, DataPrep, rules and synthesis, with no CDK dependency',
  // The constructs floor. The @cfq/cdk block below declares the same one as constructsVersion.
  peerDeps: ['constructs@^10.5.0'],
  // The render/parse round-trip property test draws its expression trees with fast-check.
  devDeps: ['fast-check@^3.15.0'],
  // `lib` is pinned PER PACKAGE. The one constant (`jsiiLib`) is applied in two files: the
  // committed tsconfig.json (the `tsconfig` option below) and tsconfig.dev.json (`tsconfigDev` in
  // jsiiDefaults, re-applied by configureJsii()). Measured 2026-10-23: jsii 5.9
  // requires an ES2022 tsconfig (target ES2022 and lib ["es2022"]) under strict validation and
  // refused an ES2020 override (JSII4000), so the compile uses projen's tracked
  // packages/core/tsconfig.json (rendered by this `tsconfig` option) through `jsii.tsconfig`
  // (strict), and tsconfig.dev.json (rendered by `tsconfigDev` in jsiiDefaults; the lint task and
  // jest run under it) carries lib es2022 and, by `extends`, the same target. There is no separate
  // tsconfig.jsii.json. The `Object.defineProperty` mechanism for `cause` stays on purpose:
  // CfqError (its options parameter spelled inline) and DataPrepStepError.fromParent set `cause`
  // without naming ErrorOptions or passing a second argument to Error, so src/ does not depend on
  // which lib a compile runs under.
  tsconfig: { compilerOptions: { lib: [...jsiiLib] } },
  publishToPypi: { distName: 'cfq-core', module: 'cfq_core' },
  publishToMaven: {
    javaPackage: 'software.amazon.constructsforquicksight.core',
    mavenGroupId: 'software.amazon.constructsforquicksight',
    mavenArtifactId: 'cfq-core',
  },
  publishToNuget: { dotNetNamespace: 'Cfq.Core', packageId: 'Cfq.Core' },
  publishToGo: { moduleName: GO_MODULE, packageName: 'cfqcore' },
});

configureJsii(core);

// A stricter type check of the expression subsystem alone, src/expr/, under the two compiler flags that the other TypeScript
// settings leave off: `noUncheckedIndexedAccess` and `noImplicitOverride`. The file extends tsconfig.dev.json, so the target, the
// `lib` and the types stay the dev project's, and the check is a step of the lint task: `yarn workspaces run lint`, which the
// root lint script ends with, runs it in the Lint step of the GitHub workflow and in the lint job of the GitLab pipeline, so a
// strict error reintroduced into src/expr/ fails both. It is not part of the jsii compile, and it stays out of the npm package.
new javascript.TypescriptConfig(core, {
  fileName: 'tsconfig.strict-expr.json',
  extends: javascript.TypescriptConfigExtends.fromPaths(['./tsconfig.dev.json']),
  include: ['src/expr/**/*.ts'],
  compilerOptions: { noUncheckedIndexedAccess: true, noImplicitOverride: true },
});
core.tasks.tryFind('lint')!.exec('tsc --noEmit -p tsconfig.strict-expr.json');
core.addPackageIgnore('/tsconfig.strict-expr.json');

// The TypeScript-only error classes live in
// src/errors.ts, which src/index.ts never exports, so they stay out of the .jsii assembly; TypeScript
// consumers import them from the secondary entry point `@cfq/core/errors`. The non-jsii file-name
// helpers (`fileStem`, `shortenFileName`) and the duplicate-id rule (`duplicateResourceIdText`) live in src/assembly/index.ts,
// never exported from src/index.ts either, as the second TypeScript-only entry point
// `@cfq/core/assembly` that `@cfq/cli` and `@cfq/cdk` import. `@cfq/cdk` takes `duplicateResourceIdText` from it because
// `QuickSightStack` never calls `synth()` and has to refuse two resources that write one AWS resource with the rule `synth()` runs.
// `@cfq/core/formula` is the third: the formula file-name
// rules, which `@cfq/widgets` imports without loading the root, whose re-exports pull in the `constructs`
// peer. `@cfq/core/expr-batch` is the fourth: the kept-scope batch entries `@cfq/mcp` imports, so a packed
// `@cfq/mcp` reaches them through the map. An `exports` field blocks every subpath it does not
// list, so the map names the package root, the four entry points and the two files the jsii runtimes
// load as well (aws-cdk-lib lists the four other than `./assembly`). jsii ignores `exports`.
core.package.addField('exports', {
  '.': './lib/index.js',
  './errors': './lib/errors.js',
  './assembly': './lib/assembly/index.js',
  './formula': './lib/formula/index.js',
  './expr-batch': './lib/expr/batch.js',
  './package.json': './package.json',
  './.jsii': './.jsii',
});
// A consumer on `moduleResolution: node` (node10) ignores `exports`, so a root shim resolves
// `@cfq/core/errors` for it. A shim, not `typesVersions`, because jsii writes its own `typesVersions`.
// No shim for `./assembly`: its consumers, the cli and the cdk package, resolve under node16.
const LICENSE_LINES = [
  '// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.',
  '// SPDX-License-Identifier: Apache-2.0',
  '',
];
new TextFile(core, 'errors.js', {
  lines: [...LICENSE_LINES, "'use strict';", "module.exports = require('./lib/errors');", ''],
});
new TextFile(core, 'errors.d.ts', {
  lines: [...LICENSE_LINES, "export * from './lib/errors';", ''],
});
// The root NOTICE, byte for byte, in each jsii package (projen already writes the LICENSE); test/license-metadata.test.ts
// compares the copies. The trailing empty line carries the file's final newline.
const NOTICE_LINES = readFileSync(join(__dirname, 'NOTICE'), 'utf8').split('\n');
new TextFile(core, 'NOTICE', { lines: NOTICE_LINES });
// The six files under src/generated and the function catalog pair under src/expr are written by @cfq/schema-gen; diff
// tooling collapses them.
core.gitattributes.addAttributes('/src/generated/*.ts', 'linguist-generated');
core.gitattributes.addAttributes('/src/expr/functions.json', 'linguist-generated');
core.gitattributes.addAttributes('/src/expr/functions.ts', 'linguist-generated');

// Coverage gate. This constant is the one place the numbers live; projen writes it into
// packages/core/package.json under "jest", and every `yarn test` of @cfq/core fails under it.
//
// Schedule:
//   step 1 (now): global 90; src/expr and src/dataprep 95.
//   step 2 (unscheduled, no date or condition is set): global becomes 95 and './src/rules/'
//           joins at 95. That is one commit changing this constant and CONTRIBUTING.md, nothing else.
//           The cdk package has its own entry, CDK_COVERAGE_THRESHOLD below: the core figures say
//           nothing about the cdk suite, so step 2 does not move it.
//
// Jest measures files matched by a path entry on their own and removes them from the global figure.
// Machine output is excluded from the denominator: src/generated and the function catalog's
// src/expr/functions.ts (written by @cfq/schema-gen, see the gitattributes lines above), which would
// otherwise count toward the 95% src/expr figure with every catalog builder no test calls.
const COVERAGE_THRESHOLD = {
  global: { lines: 90 },
  './src/expr/': { lines: 95 },
  './src/dataprep/': { lines: 95 },
};
// The cdk package's line threshold, a figure of its own: its change is its own commit and follows the cdk suite.
const CDK_COVERAGE_THRESHOLD = { lines: 90 };
core.jest!.config.coverageThreshold = COVERAGE_THRESHOLD;
// projen's default reporters plus json-summary, whose coverage-summary.json is where the CI test job reads core's line
// coverage figure for the merge request percentage.
core.jest!.config.coverageReporters = [
  'json',
  'lcov',
  'clover',
  'cobertura',
  'text',
  'json-summary',
];
core.jest!.config.collectCoverageFrom = [
  'src/**/*.ts',
  '!src/generated/**',
  '!src/expr/functions.ts',
];

core.addTask('gen:rules-table', {
  description: 'Regenerate docs/rules.md from RuleEngine.standard(); drift-checked in CI',
  exec: 'node scripts/rules-table.js',
});
core.package.addField('version', VERSION);
core.synth();

// awscdk.AwsCdkConstructLibrary is projen's JsiiProject subclass for a CDK construct library, so
// jsiiDefaults spreads into it unchanged. It declares aws-cdk-lib and constructs itself: a peer at
// ^<cdkVersion> and ^<constructsVersion> and a development copy pinned to each floor, so the package
// compiles against the oldest release it claims to support and the floor cannot drift between the two.
const cdkAdapter = new awscdk.AwsCdkConstructLibrary({
  ...jsiiDefaults,
  name: '@cfq/cdk',
  outdir: 'packages/cdk',
  description:
    'AWS CDK v2 adapter for @cfq/core: constructs that emit the matching aws-cdk-lib Cfn* resources and the static-asset distribution',
  // The single aws-cdk-lib floor. 2.260.0 is the first release that carries the fixes for the six
  // advisories that were open against 2.156.0, but aws-cdk-lib ships its own copy of minimatch
  // inside the package, and the `minimatch` resolution in the root package.json does not reach it.
  // Every release from 2.260.0 through 2.277.0 declares and bundles a 10.x copy, and every 10.x is
  // inside the ranges of GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4, so the floor is 2.278.0, the
  // first release that bundles minimatch 11. It requires constructs ^10.5.0, which is the
  // constructs floor. The core block above declares the same constructs floor in peerDeps. The two
  // must match: each package pins its own copy of constructs, and with two different copies the
  // classes of @cfq/core no longer type-check in @cfq/cdk. StaticAssets uses
  // S3BucketOrigin.withOriginAccessControl, which 2.156.0 added.
  cdkVersion: '2.278.0',
  constructsVersion: '10.5.0',
  // jsii 5.9 requires an ES2022 tsconfig under strict validation (measured on core), so the
  // same lib pin applies here; see the comment on the core block above.
  tsconfig: { compilerOptions: { lib: [...jsiiLib] } },
  // The cdk tests live under packages/cdk/test/, projen's default testdir and the same one core
  // keeps, with the shared jestOptions testMatch.
  // jsii requires a dependency on another jsii module to be a peer, and compiles only against dev
  // dependencies, so @cfq/core is listed in both. @cfq/widgets is not a jsii module, so it is bundled:
  // StaticAssets stages its files at synth and every language target's tarball must carry them. Yarn
  // classic has no workspace: protocol, so the workspace packages are named by the range their
  // package.json carries (^1.0.0) and yarn links the workspace copy. `npm pack` (which jsii-pacmak runs)
  // bundles only what sits under the package's own node_modules, and yarn 1 hoists a workspace link to the
  // root unless it is listed in `nohoist`: the root package.json lists "@cfq/cdk/@cfq/widgets" for that,
  // and scripts/release-check.sh reads the finished tarball for package/node_modules/@cfq/widgets/package.json.
  peerDeps: ['@cfq/core@^1.0.0'],
  devDeps: ['@cfq/core@^1.0.0', 'cdk-nag@^2.28.0', 'ts-node@^10.9.2'],
  bundledDeps: ['@cfq/widgets@^1.0.0'],
  // The line threshold the package test task and the chain measure, CDK_COVERAGE_THRESHOLD above: raising core's figures
  // does not move it. Single-file jest runs pass --coverage=false. Two workers: four ts-jest workers of this suite alone
  // exhausted a CI runner pod's memory.
  jestOptions: {
    ...jsiiDefaults.jestOptions,
    jestConfig: {
      ...jsiiDefaults.jestOptions.jestConfig,
      coverageThreshold: CDK_COVERAGE_THRESHOLD,
      maxWorkers: 2,
    },
  },
  publishToPypi: { distName: 'cfq-cdk', module: 'cfq_cdk' },
  publishToMaven: {
    javaPackage: 'software.amazon.constructsforquicksight.cdk',
    mavenGroupId: 'software.amazon.constructsforquicksight',
    mavenArtifactId: 'cfq-cdk',
  },
  publishToNuget: { dotNetNamespace: 'Cfq.Cdk', packageId: 'Cfq.Cdk' },
  publishToGo: { moduleName: GO_MODULE, packageName: 'cfqcdk' },
});

configureJsii(cdkAdapter);

new TextFile(cdkAdapter, 'NOTICE', { lines: NOTICE_LINES });

cdkAdapter.addTask('synth-fixtures', {
  description: 'Synthesize the test fixture stacks into cdk.out for cfn-lint',
  exec: 'ts-node --project tsconfig.dev.json test/fixtures/synth.ts',
});
cdkAdapter.gitignore.exclude('cdk.out/');

cdkAdapter.package.addField('version', VERSION);
cdkAdapter.synth();
