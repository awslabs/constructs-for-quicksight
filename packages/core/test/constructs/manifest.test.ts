// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Construct } from 'constructs';
import {
  fileStem,
  isPlainManifestName,
  isReservedName,
  readAssemblyManifest,
  shortenFileName,
  writePrivate,
} from '../../src/assembly';
import { readAssemblyManifest as readAssemblyManifestFromLeaf } from '../../src/assembly/reader';
import { Analysis } from '../../src/constructs/analysis';
import { QuickSightApp } from '../../src/constructs/app';
import { Dashboard } from '../../src/constructs/dashboard';
import { DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { DefinitionResource } from '../../src/constructs/definition-resource';
import { Flow } from '../../src/constructs/flow';
import { Folder } from '../../src/constructs/folder';
import { orderResources } from '../../src/constructs/manifest';
import { Permissions, QuickSightActions } from '../../src/constructs/permissions';
import { RefreshSchedule } from '../../src/constructs/refresh-schedule';
import { QuickSightResource, ResourceType } from '../../src/constructs/resource';
import type { QuickSightResourceProps } from '../../src/constructs/resource';
import { Space } from '../../src/constructs/space';
import { Theme } from '../../src/constructs/theme';
import { Topic } from '../../src/constructs/topic';
import { TopicV2 } from '../../src/constructs/topic-v2';
import { DataPrepSimulator, DataPrepVersion } from '../../src/dataprep';
import type { IDataPrep, ParentDataSet } from '../../src/dataprep';
import {
  CaseFoldCollisionError,
  DependencyCycleError,
  InAppDataSetArnError,
  ValidationError,
} from '../../src/errors';
import type { DataSetRelation, DatasetMetadata } from '../../src/generated';
import { RuleEngine } from '../../src/rules';
import { QsType, RuleSeverity } from '../../src/types';
import type { RuleFinding } from '../../src/types';

/**
 * The logical id of the one resource in a per-resource template: the ASCII letters and digits of the resource id (at most 200)
 * followed by 8 hex of the sha256 of the whole id, so two ids that fold to one alphanumeric string stay two names. Spelled out
 * here rather than imported, so the test reads the rule and not the function under test.
 */
const logicalId = (resourceId: string): string =>
  resourceId.replace(/[^A-Za-z0-9]/g, '').slice(0, 200) +
  createHash('sha256').update(resourceId).digest('hex').slice(0, 8);

function twoDatasetDashboard(
  outdir: string,
  rules?: RuleEngine,
  identity: { awsAccountId?: string; region?: string } = {
    awsAccountId: '123456789012',
    region: 'us-east-1',
  },
) {
  const app = new QuickSightApp({ outdir, ...identity, rules });
  const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
  // Declared out of apply order on purpose: the dashboard first, its inputs after.
  const dashboardScope = new Folder(app, 'Reports', { resourceId: 'Reports' });
  const source = new DataSource(app, 'Warehouse', {
    resourceId: 'Warehouse',
    name: 'Warehouse',
    typeProp: 'REDSHIFT',
  });
  const orders = new DataSet(app, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: source,
    table,
  });
  const returns = new DataSet(app, 'Returns', {
    resourceId: 'Returns',
    name: 'Returns',
    dataSource: source,
    table,
  });
  const dashboard = new Dashboard(dashboardScope, 'Sales', {
    resourceId: 'Sales',
    name: 'Sales',
    definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    dataSets: [
      { identifier: 'Orders', dataSet: orders },
      { identifier: 'Returns', dataSet: returns },
    ],
    permissions: [
      Permissions.namespacePrincipal(app.identity, 'default', QuickSightActions.DASHBOARD_READER),
    ],
  });
  return { app, source, orders, returns, dashboard, dashboardScope };
}

describe('@cfq/core/assembly file-name helpers and writer', () => {
  // The paths every importer of the encoder (this package and the cli) encodes to the same bytes: a slash, the slash moved
  // (the two must not collide), a space and a non-ASCII letter (UTF-8 bytes, uppercase hex).
  it('fileStem percent-encodes / and every byte outside [A-Za-z0-9._-], so the mapping is injective, and never shortens', () => {
    expect(fileStem('App/Sales-Dash')).toBe('App%2FSales-Dash');
    expect(fileStem('App-Sales/Dash')).toBe('App-Sales%2FDash');
    expect(fileStem('Sales Dash')).toBe('Sales%20Dash');
    expect(fileStem('Café')).toBe('Caf%C3%A9');
    expect(fileStem('Reports/Sales')).toBe('Reports%2FSales');
    expect(fileStem('a.b_c-D9')).toBe('a.b_c-D9');
    // Encoding alone: 70 'é' encode to 420 characters ('%C3%A9' each) and come back whole; shortening is shortenFileName's.
    expect(fileStem('Deep/' + 'é'.repeat(70))).toBe('Deep%2F' + '%C3%A9'.repeat(70));
  });
  it('shortenFileName shortens a name over 200 bytes to its first 150 bytes, a dash and 12 hex of the sha256 of the full name, and the composition is the file name', () => {
    const deep = 'Deep/' + 'é'.repeat(70);
    const full = 'Deep%2F' + '%C3%A9'.repeat(70);
    // Over the limit; the hash is over the full encoded string, so the name is stable.
    const stem = shortenFileName(fileStem(deep));
    expect(stem).toBe(
      `${full.slice(0, 150)}-${createHash('sha256').update(full).digest('hex').slice(0, 12)}`,
    );
    expect(Buffer.byteLength(stem)).toBe(163);
    expect(shortenFileName(fileStem(deep))).toBe(stem);
    // 200 bytes exactly is not shortened; 201 is.
    expect(shortenFileName('x'.repeat(200))).toBe('x'.repeat(200));
    expect(shortenFileName('x'.repeat(201))).toMatch(/^x{150}-[0-9a-f]{12}$/);
  });
  // writePrivate is the ONE private file writer; @cfq/cli imports it from the same subpath, so its tests live with the other
  // two assembly exports. Each test makes and removes its own scratch directory.
  it('writePrivate replaces the target through a temporary renamed over it, accepts a string or a Buffer, writes mode 0600 and leaves no temporary behind', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'cfq-wp-'));
    try {
      const target = join(scratch, 'out.json');
      writeFileSync(target, 'old\n');
      writePrivate(target, 'new\n');
      expect(readFileSync(target, 'utf8')).toBe('new\n');
      writePrivate(target, Buffer.from('bytes\n'));
      expect(readFileSync(target, 'utf8')).toBe('bytes\n');
      expect(statSync(target).mode & 0o777).toBe(0o600);
      expect(readdirSync(scratch)).toEqual(['out.json']);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  it('writePrivate unlinks its temporary when the rename fails, and rethrows', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'cfq-wp-'));
    try {
      // A rename of a file over a directory fails; the temporary was created by then and must not survive.
      mkdirSync(join(scratch, 'taken'));
      expect(() => writePrivate(join(scratch, 'taken'), 'x\n')).toThrow(/EISDIR|EPERM/);
      expect(readdirSync(scratch)).toEqual(['taken']);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  it('writePrivate fails the open on a link planted at the temporary name, writes through nothing and leaves the planted link alone (O_EXCL and O_NOFOLLOW)', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'cfq-wp-'));
    // The temporary name is random, so the test fixes it: the same 8 bytes on every draw.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const crypto = require('node:crypto') as typeof import('node:crypto');
    const draw = jest
      .spyOn(crypto, 'randomBytes')
      .mockImplementation((() => Buffer.from('0123456789abcdef', 'hex')) as never);
    try {
      writeFileSync(join(scratch, 'victim.txt'), 'victim\n');
      symlinkSync(join(scratch, 'victim.txt'), join(scratch, '.cfq-0123456789abcdef.tmp'));
      expect(() => writePrivate(join(scratch, 'out.json'), 'new\n')).toThrow(/EEXIST/);
      expect(readFileSync(join(scratch, 'victim.txt'), 'utf8')).toBe('victim\n');
      expect(existsSync(join(scratch, 'out.json'))).toBe(false);
      // The open failed before the writer owned the name, so it unlinks nothing: the planted link is still there.
      expect(lstatSync(join(scratch, '.cfq-0123456789abcdef.tmp')).isSymbolicLink()).toBe(true);
    } finally {
      draw.mockRestore();
      await rm(scratch, { recursive: true, force: true });
    }
  });
  it('answers the path-safety questions through predicates: reserved names compare as a case-insensitive file system does, and only the encoder alphabet is a plain name', () => {
    for (const reserved of [
      'manifest.json',
      'Manifest.JSON',
      '.gitignore',
      '.cfq-pending.json',
      'manifest.run.json',
    ]) {
      expect(isReservedName(reserved)).toBe(true);
    }
    for (const free of ['a.json', 'manifest.json.bak', 'x.plan.json']) {
      expect(isReservedName(free)).toBe(false);
    }
    for (const plain of ['a.cli-input.json', 'a..b.cli-input.json', 'App%2FDash.template.json']) {
      expect(isPlainManifestName(plain)).toBe(true);
    }
    for (const unsafe of ['.', '..', '../x', 'a/b', 'a\\b', '', 'a b', 'é.json']) {
      expect(isPlainManifestName(unsafe)).toBe(false);
    }
  });
  it('does not export the reserved-name set or the file-name pattern as objects: nothing an importer can reach is a Set or a RegExp, so no importer can edit the rules the clearing step trusts', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const subpath = require('../../src/assembly') as { [key: string]: unknown };
    expect(subpath.RESERVED_NAMES).toBeUndefined();
    expect(subpath.MANIFEST_FILE_NAME).toBeUndefined();
    const objects = Object.values(subpath).filter((v) => v instanceof Set || v instanceof RegExp);
    expect(objects).toEqual([]);
    // The predicates keep answering the same way after an importer's attempts, because there is nothing to attempt on.
    expect(isReservedName('manifest.json')).toBe(true);
    expect(isPlainManifestName('../x')).toBe(false);
  });
  // The one mapping the child and the planted-path row below both run: the files under `<core>/src`, as package-relative paths with
  // forward slashes. It compares against the package's own `src` directory and never searches a path for the text `/src/`.
  const UNDER_SRC_SOURCE = [
    'const underSrc = (core, files) => files',
    "  .filter((f) => f.startsWith(path.join(core, 'src') + path.sep))",
    '  .map((f) => path.relative(core, f).split(path.sep).join("/"));',
  ].join('\n');
  it('maps a module under a checkout that sits below a directory named src to its package-relative path, and ignores everything outside core/src', () => {
    // Segment lists, joined with the host's path module inside the child, so the planted paths use the host's separator.
    const core = ['home', 'u', 'src', 'repo', 'packages', 'core'];
    const planted = [
      [...core, 'src', 'x.ts'],
      [...core, 'src', 'assembly', 'reader.ts'],
      [...core, 'node_modules', 'dep', 'src', 'y.js'],
      ['home', 'u', 'src', 'repo', 'packages', 'other', 'src', 'z.ts'],
    ];
    const run = spawnSync(
      process.execPath,
      [
        '-e',
        [
          "const path = require('path');",
          UNDER_SRC_SOURCE,
          'const abs = (segments) => path.join(path.sep, ...segments);',
          `const planted = ${JSON.stringify(planted)}.map(abs);`,
          `process.stdout.write(JSON.stringify(underSrc(abs(${JSON.stringify(core)}), planted)));`,
        ].join('\n'),
      ],
      { encoding: 'utf8' },
    );
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(['src/x.ts', 'src/assembly/reader.ts']);
  });
  // Runs the child with the package copy at `core` as its working directory and returns the package-relative paths of the
  // modules under `<core>/src` it loaded. The filter compares against the real path, so a checkout whose own path holds `/src/`
  // and the path separator of the host do not matter.
  const loadedUnderSrc = (core: string): string[] => {
    const script = [
      "const path = require('path');",
      UNDER_SRC_SOURCE,
      "const api = require('./src/assembly');",
      "if (typeof api.readAssemblyManifest !== 'function') throw new Error('no reader');",
      'process.stdout.write(JSON.stringify(underSrc(process.cwd(), Object.keys(require.cache))));',
    ].join('\n');
    const run = spawnSync(
      process.execPath,
      ['-r', require.resolve('ts-node/register/transpile-only'), '-e', script],
      {
        cwd: core,
        encoding: 'utf8',
        env: { ...process.env, TS_NODE_PROJECT: join(core, 'tsconfig.json') },
      },
    );
    if (run.status !== 0) {
      throw new Error(`the child process exited ${run.status}: ${run.stderr}`);
    }
    return (JSON.parse(run.stdout) as string[]).sort();
  };
  it('loads in a fresh process first and alone: requiring the assembly subpath runs the two leaves, the reader and the duplicate-id rule, and no construct module', () => {
    expect(loadedUnderSrc(join(__dirname, '..', '..'))).toEqual([
      'src/assembly/index.ts',
      'src/assembly/reader.ts',
      'src/assembly/resource-ids.ts',
    ]);
  });
  it('gives the same answer from a checkout whose own path contains /src/', () => {
    const core = join(__dirname, '..', '..');
    const base = mkdtempSync(join(tmpdir(), 'cfq-load-'));
    try {
      // A copy of the assembly subpath and the tsconfig, under <tmp>/src/x/: every copied module's absolute path then holds
      // `/src/` twice, which cut the old filter at its first `/src/`.
      const copy = join(base, 'src', 'x');
      mkdirSync(join(copy, 'src'), { recursive: true });
      cpSync(join(core, 'src', 'assembly'), join(copy, 'src', 'assembly'), { recursive: true });
      cpSync(join(core, 'tsconfig.json'), join(copy, 'tsconfig.json'));
      expect(loadedUnderSrc(copy)).toEqual([
        'src/assembly/index.ts',
        'src/assembly/reader.ts',
        'src/assembly/resource-ids.ts',
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('orderResources', () => {
  it('puts every dependency before its dependents and breaks ties by construct path', () => {
    const { app, source, orders, returns, dashboard, dashboardScope } =
      twoDatasetDashboard('unused');
    const expected = [
      dashboardScope.node.path,
      source.node.path,
      orders.node.path,
      returns.node.path,
      dashboard.node.path,
    ];
    expect(orderResources(app.resources()).map((r) => r.node.path)).toEqual(expected);
    // The tie-break is the construct path, not the order the resources are handed in: Reports precedes Warehouse either way.
    expect(orderResources(app.resources().reverse()).map((r) => r.node.path)).toEqual(expected);
  });
  it('refuses a cycle and names it', () => {
    const app = new QuickSightApp();
    const a = new Folder(app, 'A', {
      resourceId: 'A',
      parentFolderArn: 'arn:aws:quicksight:us-east-1:123456789012:folder/placeholder',
    });
    const b = new Folder(app, 'B', { resourceId: 'B', parentFolder: a });
    // Simulate a reference cycle: A depends on B through a test-only override of referencedResources.
    (a as unknown as { referencedResources(): unknown[] }).referencedResources = () => [b];
    expect(() => orderResources(app.resources())).toThrow(DependencyCycleError);
    expect(() => orderResources(app.resources())).toThrow('A -> B -> A');
    let caught: unknown;
    try {
      orderResources(app.resources());
    } catch (e) {
      caught = e;
    }
    expect(DependencyCycleError.isDependencyCycleError(caught)).toBe(true);
    expect((caught as DependencyCycleError).cycle).toEqual(['A', 'B', 'A']);
    // The name is the class name and the message is the cycle alone, with no `DependencyCycleError: ` prefix.
    expect((caught as Error).name).toBe('DependencyCycleError');
    expect((caught as Error).message).toBe('A -> B -> A');
    expect(DependencyCycleError.isDependencyCycleError(new Error('A -> B -> A'))).toBe(false);
    expect(DependencyCycleError.isDependencyCycleError(null)).toBe(false);
  });
});

/**
 * The two members of a v3 chain that the DataSet construct reads structurally, beside the IDataPrep interface: `parentDataSets`
 * and `sources`. The stub below is typed against it, so a stub whose shape drifts from what the construct reads stops compiling.
 * The tests drive the same bytes the v3 builder writes: `parentDataSets` holds the root
 * structs as given, `sources` the SourceTableMap (a physical source under `physicalTableId`, a parent under `dataSet`), and the
 * serialized SourceTable carries the parent under the generated member `DataSet` beside `PhysicalTableId`, its `DataSetArn` the
 * placeholder `${cfq:dataset:<sourceTableId>}` for a bound parent and the arn as given for an external one.
 */
interface V3ChainMembers {
  readonly parentDataSets?: { [sourceTableId: string]: ParentDataSet };
  readonly sources?: {
    [sourceTableId: string]: { physicalTableId?: string; dataSet?: object };
  };
}

const v3WithParents = (parents: {
  [sourceTableId: string]: ParentDataSet;
}): IDataPrep & V3ChainMembers => {
  let serialized: { [key: string]: unknown } | undefined;
  const arnOf = (id: string, p: ParentDataSet) =>
    p.dataSet ? '${cfq:dataset:' + id + '}' : p.dataSetArn;
  return {
    version: DataPrepVersion.V3,
    requiresSpice: false,
    parentDataSets: parents,
    sources: {
      main: { physicalTableId: 'main' },
      ...Object.fromEntries(
        Object.entries(parents).map(([id, p]) => [
          id,
          { dataSet: { dataSetArn: arnOf(id, p), inputColumns: p.inputColumns ?? [] } },
        ]),
      ),
    },
    // One memoized object from every call, as a real chain may return: the construct must clone before it fills a placeholder.
    toDataSetProperties: (physicalTableId) =>
      (serialized ??= {
        DataPrepConfiguration: {
          SourceTableMap: {
            main: { PhysicalTableId: physicalTableId },
            ...Object.fromEntries(
              Object.entries(parents).map(([id, p]) => [
                id,
                {
                  DataSet: {
                    DataSetArn: arnOf(id, p),
                    // The request spelling of each input column, as a real chain lowers it.
                    InputColumns: (p.inputColumns ?? []).map((c) => ({
                      ...(c.id === undefined ? {} : { Id: c.id }),
                      Name: c.name,
                      Type: c.typeProp,
                      ...(c.subType === undefined ? {} : { SubType: c.subType }),
                    })),
                  },
                },
              ]),
            ),
          },
          TransformStepMap: {
            import: { ImportTableStep: { Alias: 'orders', Source: { SourceTableId: 'main' } } },
          },
          DestinationTableMap: {
            out: { Alias: 'orders', Source: { TransformOperationId: 'import' } },
          },
        },
        SemanticModelConfiguration: {
          TableMap: { out: { Alias: 'orders', DestinationTableId: 'out' } },
        },
      }),
  };
};

describe('QuickSightApp.synth', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cfq-synth-'));
  });
  // The test's own temporary parent, removed with the promise API; the product never removes a directory.
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('writes manifest, cli-input, template and permissions files in dependency order', () => {
    const { app, dashboard } = twoDatasetDashboard(join(dir, 'cfq.out'));
    const assembly = app.synth();
    expect(assembly.directory).toBe(join(dir, 'cfq.out'));
    expect(assembly.warnings).toEqual([]);
    const manifest = JSON.parse(readFileSync(join(assembly.directory, 'manifest.json'), 'utf8'));
    // The file carries the completion member, which the returned `Manifest` does not declare.
    expect(manifest).toEqual({ ...assembly.manifest, complete: true });
    expect(manifest.version).toBe(1);
    expect(manifest.identity).toEqual({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      partition: 'aws',
    });
    expect(manifest.resources.map((r: { constructPath: string }) => r.constructPath)).toEqual([
      'Reports',
      'Warehouse',
      'Orders',
      'Returns',
      'Reports/Sales',
    ]);
    const entry = manifest.resources[4];
    expect(entry).toEqual({
      constructPath: 'Reports/Sales',
      resourceType: 'Dashboard',
      resourceId: 'Sales',
      files: {
        cliInput: 'Reports%2FSales.cli-input.json',
        template: 'Reports%2FSales.template.json',
        permissionsCliInput: 'Reports%2FSales.permissions.cli-input.json',
      },
      dependsOn: ['Orders', 'Returns'],
      findings: [],
      datasets: { Orders: { resourceId: 'Orders' }, Returns: { resourceId: 'Returns' } },
    });
    expect(entry).not.toHaveProperty('type');
    expect(entry).not.toHaveProperty('outputColumns');
    expect(manifest.resources[0].files).not.toHaveProperty('permissionsCliInput');
    expect(manifest.resources[0]).not.toHaveProperty('datasets');
    expect(manifest.resources[0]).not.toHaveProperty('outputColumns');
    // A DataSet entry carries its output schema and no datasets map.
    expect(manifest.resources[2]).not.toHaveProperty('datasets');
    expect(manifest.resources[2].outputColumns).toEqual([{ name: 'amount', qsType: 'DECIMAL' }]);
    // Every reader opens the manifest's path, never a re-derived name; the test does too.
    const cli = JSON.parse(readFileSync(join(assembly.directory, entry.files.cliInput), 'utf8'));
    expect(cli.DashboardId).toBe('Sales');
    expect(cli.Definition.DataSetIdentifierDeclarations).toHaveLength(2);
    const template = JSON.parse(
      readFileSync(join(assembly.directory, entry.files.template), 'utf8'),
    );
    expect(Object.keys(template)).toEqual(['Resources']);
    expect(Object.keys(template.Resources)).toEqual([logicalId('Sales')]);
    expect(template.Resources[logicalId('Sales')].Type).toBe('AWS::QuickSight::Dashboard');
    expect(template.Resources[logicalId('Sales')].Properties.Definition).toEqual(
      dashboard.toDefinition(),
    );
    const perms = JSON.parse(
      readFileSync(join(assembly.directory, entry.files.permissionsCliInput), 'utf8'),
    );
    expect(perms.GrantPermissions).toHaveLength(1);
    expect(readFileSync(join(assembly.directory, 'manifest.json'), 'utf8').endsWith('\n')).toBe(
      true,
    );
  });
  it('writes a .gitignore holding the one line * into the assembly, whatever the directory is named', () => {
    const { app } = twoDatasetDashboard(join(dir, 'build', 'qs'));
    const assembly = app.synth();
    expect(readFileSync(join(assembly.directory, '.gitignore'), 'utf8')).toBe('*\n');
    // The manifest names no such file: readers open the manifest's paths and skip .gitignore by name.
    expect(JSON.stringify(assembly.manifest)).not.toContain('.gitignore');
  });
  it('refuses two construct paths whose final file stems are equal after ASCII lowercasing, before writing anything', () => {
    const app = new QuickSightApp({ outdir: join(dir, 'fold') });
    new Folder(app, 'Sales', { resourceId: 'sales-upper' });
    new Folder(app, 'sales', { resourceId: 'sales-lower' });
    expect(() => app.synth()).toThrow(CaseFoldCollisionError);
    let caught: unknown;
    try {
      app.synth();
    } catch (e) {
      caught = e;
    }
    expect(CaseFoldCollisionError.isCaseFoldCollisionError(caught)).toBe(true);
    // The error keeps the construct paths, the names the user can act on, not the stems.
    expect((caught as CaseFoldCollisionError).paths).toEqual(['Sales', 'sales']);
    expect((caught as Error).name).toBe('CaseFoldCollisionError');
    expect((caught as Error).message).toBe(
      'Sales, sales (both would write the file sales.cli-input.json)',
    );
    expect(existsSync(join(dir, 'fold'))).toBe(false);
    // ASCII lowercasing of the stems, not a Unicode fold: the stems are pure ASCII, so a pair that differs only in a
    // non-ASCII letter's case encodes to different %XX bytes (Caf%C3%89 against Caf%C3%A9) and is two files.
    const accents = new QuickSightApp({ outdir: join(dir, 'fold2') });
    new Folder(accents, 'CafÉ', { resourceId: 'a' });
    new Folder(accents, 'Café', { resourceId: 'b' });
    expect(() => accents.synth()).not.toThrow();
    expect(existsSync(join(dir, 'fold2', 'Caf%C3%89.cli-input.json'))).toBe(true);
    expect(existsSync(join(dir, 'fold2', 'Caf%C3%A9.cli-input.json'))).toBe(true);
    // The comparison is over the FINAL stem: two long paths that differ only in ASCII case past the shortening point get
    // different hash suffixes (the hash is over the full encoded name) and are two files too.
    const long = new QuickSightApp({ outdir: join(dir, 'fold3') });
    new Folder(long, 'x'.repeat(200) + 'a', { resourceId: 'c' });
    new Folder(long, 'x'.repeat(200) + 'A', { resourceId: 'd' });
    const names = long.synth().manifest.resources.map((r) => r.files.cliInput);
    // Two DISTINCT file names, each present on disk (a length check alone would pass with two entries naming one file).
    expect(new Set(names).size).toBe(2);
    for (const name of names) {
      expect(name).toMatch(/^x{150}-[0-9a-f]{12}\.cli-input\.json$/);
      expect(existsSync(join(dir, 'fold3', name))).toBe(true);
    }
  });
  it('refuses a repeated final file name, whatever the suffix and the case, naming both construct paths and the file, before writing anything', () => {
    const identity = { awsAccountId: '123456789012', region: 'us-east-1' };
    const outdir = join(dir, 'final-names');
    const app = new QuickSightApp({ outdir, ...identity });
    const grant = Permissions.namespacePrincipal(
      app.identity,
      'default',
      QuickSightActions.DASHBOARD_READER,
    );
    // `Warehouse` with permissions writes `Warehouse.permissions.cli-input.json`, and the construct `Warehouse.permissions` writes
    // the same name for its own request: two bodies for one name, though no two stems are equal.
    new DataSource(app, 'Warehouse', {
      resourceId: 'wh',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
      permissions: [grant],
    });
    new DataSource(app, 'Warehouse.permissions', {
      resourceId: 'wh-perms',
      name: 'Warehouse permissions',
      typeProp: 'REDSHIFT',
    });
    let caught: unknown;
    try {
      app.synth();
    } catch (e) {
      caught = e;
    }
    expect(CaseFoldCollisionError.isCaseFoldCollisionError(caught)).toBe(true);
    expect((caught as CaseFoldCollisionError).paths).toEqual([
      'Warehouse',
      'Warehouse.permissions',
    ]);
    expect((caught as Error).message).toBe(
      'Warehouse, Warehouse.permissions (both would write the file Warehouse.permissions.cli-input.json)',
    );
    expect(existsSync(outdir)).toBe(false);
    // The same across ASCII case, which a case-insensitive file system merges.
    const folded = new QuickSightApp({ outdir: join(dir, 'final-names-case'), ...identity });
    new DataSource(folded, 'Warehouse', {
      resourceId: 'wh',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
      permissions: [grant],
    });
    new DataSource(folded, 'warehouse.PERMISSIONS', {
      resourceId: 'wh-perms',
      name: 'Warehouse permissions',
      typeProp: 'REDSHIFT',
    });
    expect(() => folded.synth()).toThrow(
      'Warehouse, warehouse.PERMISSIONS (both would write the file warehouse.PERMISSIONS.cli-input.json)',
    );
    expect(existsSync(join(dir, 'final-names-case'))).toBe(false);
    // Control: without the permissions on `Warehouse` no name is repeated, and every file is written.
    const ok = new QuickSightApp({ outdir: join(dir, 'final-names-ok'), ...identity });
    new DataSource(ok, 'Warehouse', { resourceId: 'wh', name: 'Warehouse', typeProp: 'REDSHIFT' });
    new DataSource(ok, 'Warehouse.permissions', {
      resourceId: 'wh-perms',
      name: 'Warehouse permissions',
      typeProp: 'REDSHIFT',
    });
    const assembly = ok.synth();
    expect(assembly.manifest.resources.map((r) => r.files.cliInput)).toEqual([
      'Warehouse.cli-input.json',
      'Warehouse.permissions.cli-input.json',
    ]);
    for (const entry of assembly.manifest.resources) {
      expect(existsSync(join(assembly.directory, entry.files.cliInput))).toBe(true);
      expect(existsSync(join(assembly.directory, entry.files.template))).toBe(true);
    }
  });
  it('names the one resource of a per-resource template by an alphanumeric logical id: the alphanumerics of the resource id and 8 hex of the sha256 of the whole id', () => {
    const app = new QuickSightApp({
      outdir: join(dir, 'logical-ids'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    // Ids a CloudFormation logical id cannot spell (a dash, an underscore, a dot), three that fold to one alphanumeric string, and
    // one far over any limit.
    const ids = ['sales-dash', 'orders_v2', 'a.b', 'a-b', 'ab', 'x'.repeat(300)];
    ids.forEach((id, i) => {
      new DataSource(app, `Source${i}`, {
        resourceId: id,
        name: `Source ${i}`,
        typeProp: 'REDSHIFT',
      });
    });
    const assembly = app.synth();
    const seen = new Set<string>();
    for (const id of ids) {
      const entry = assembly.manifest.resources.find((r) => r.resourceId === id);
      const template = JSON.parse(
        readFileSync(
          join(assembly.directory, (entry as { files: { template: string } }).files.template),
          'utf8',
        ),
      );
      const [name] = Object.keys(template.Resources);
      expect(Object.keys(template.Resources)).toEqual([logicalId(id)]);
      expect(name).toMatch(/^[A-Za-z0-9]{9,255}$/);
      expect(template.Resources[name].Properties.DataSourceId).toBe(id);
      seen.add(name);
    }
    // 'a.b', 'a-b' and 'ab' share their alphanumerics and are three names.
    expect(seen.size).toBe(ids.length);
    expect(logicalId('x'.repeat(300))).toHaveLength(208);
  });
  it('orders a dashboard after the in-app analysis its linkEntities names, whichever of the two construct paths sorts first and whichever was built first, and adds no edge for an arn elsewhere', () => {
    const definition = { sheets: [], dataSetIdentifierDeclarations: [] };
    const arn = (account: string, id: string) =>
      `arn:aws:quicksight:us-east-1:${account}:analysis/${id}`;
    for (const [dashboardId, analysisId] of [
      ['Alpha', 'Zeta'],
      ['Zeta', 'Alpha'],
    ]) {
      for (const analysisFirst of [true, false]) {
        const name = `link-${dashboardId}-${analysisFirst}`;
        const app = new QuickSightApp({
          outdir: join(dir, name),
          awsAccountId: '123456789012',
          region: 'us-east-1',
        });
        const makeAnalysis = () =>
          new Analysis(app, analysisId, { resourceId: analysisId, name: analysisId, definition });
        const makeDashboard = () =>
          new Dashboard(app, dashboardId, {
            resourceId: dashboardId,
            name: dashboardId,
            definition,
            linkEntities: [arn('123456789012', analysisId), arn('1', 'elsewhere')],
          });
        let analysis: Analysis;
        let dashboard: Dashboard;
        if (analysisFirst) {
          analysis = makeAnalysis();
          dashboard = makeDashboard();
        } else {
          dashboard = makeDashboard();
          analysis = makeAnalysis();
        }
        // The edge is read when asked, so the order the two were built in decides nothing; the arn elsewhere adds none.
        expect(dashboard.dependencies()).toEqual([analysis]);
        const assembly = app.synth();
        // Without the edge 'Alpha' would be first whatever it is; with it the analysis precedes the dashboard.
        expect(assembly.manifest.resources.map((r) => r.constructPath)).toEqual([
          analysisId,
          dashboardId,
        ]);
        expect(assembly.manifest.resources[1].dependsOn).toEqual([analysisId]);
      }
    }
    // An app with no identity writes the placeholder arn, which the analysis renders too.
    const bare = new QuickSightApp({ outdir: join(dir, 'link-bare') });
    const explore = new Analysis(bare, 'Explore', {
      resourceId: 'Explore',
      name: 'Explore',
      definition,
    });
    const linking = new Dashboard(bare, 'Alpha', {
      resourceId: 'Alpha',
      name: 'Alpha',
      definition,
      linkEntities: [explore.arn],
    });
    expect(linking.dependencies()).toEqual([explore]);
    // Under an incomplete identity a hand-written arn of the in-app analysis orders it too: the trailing id decides, as it does
    // for a data set. The same id in another account is still an edge here (the app cannot tell the account), and under a
    // complete identity it is not.
    const literal = new Dashboard(bare, 'Beta', {
      resourceId: 'Beta',
      name: 'Beta',
      definition,
      linkEntities: [arn('999', 'Explore')],
    });
    expect(literal.dependencies()).toEqual([explore]);
    const full = new QuickSightApp({
      outdir: join(dir, 'link-full'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const fullExplore = new Analysis(full, 'Explore', {
      resourceId: 'Explore',
      name: 'Explore',
      definition,
    });
    const elsewhere = new Dashboard(full, 'Gamma', {
      resourceId: 'Gamma',
      name: 'Gamma',
      definition,
      linkEntities: [arn('999', 'Explore')],
    });
    expect(elsewhere.dependencies()).toEqual([]);
    const here = new Dashboard(full, 'Delta', {
      resourceId: 'Delta',
      name: 'Delta',
      definition,
      linkEntities: [arn('123456789012', 'Explore')],
    });
    expect(here.dependencies()).toEqual([fullExplore]);
  });
  it('judges the Topic data sets from what is rendered: a push into the public list changes neither the output nor the in-app-arn pass', () => {
    const meta: Omit<DatasetMetadata, 'datasetArn'> = {
      datasetName: 'Orders',
      columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
    };
    const app = new QuickSightApp({
      outdir: join(dir, 'topic-public'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const orders = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    const ask = new Topic(app, 'Ask', {
      resourceId: 'Ask',
      name: 'Ask',
      dataSets: [
        {
          dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x',
          metadata: meta as DatasetMetadata,
        },
      ],
    });
    // The public list is a copy on every read: an entry pushed into it, one that names an in-app data set by arn included, is
    // gone at the next read and never reaches the render or the pass.
    ask.dataSets.push({ dataSetArn: orders.arn, metadata: meta as DatasetMetadata });
    expect(ask.dataSets).toHaveLength(1);
    expect(ask.dataSets).not.toBe(ask.dataSets);
    const assembly = app.synth();
    const entry = assembly.manifest.resources.find((r) => r.resourceId === 'Ask');
    const cli = JSON.parse(
      readFileSync(
        join(assembly.directory, (entry as { files: { cliInput: string } }).files.cliInput),
        'utf8',
      ),
    );
    expect(cli.Topic.DataSets).toHaveLength(1);
    expect(cli.Topic.DataSets[0].DatasetArn).toBe(
      'arn:aws:quicksight:us-east-1:other-acct:dataset/x',
    );
  });
  it('refuses on an error finding and writes nothing; warnings are returned and recorded per entry, not thrown', () => {
    const flag = (severity: RuleSeverity) => ({
      id: 'CFQ-TEST-001',
      severity,
      summary: 's',
      check: () => [{ ruleId: 'CFQ-TEST-001', severity, path: '/', message: 'flagged' }],
    });
    const flagged = twoDatasetDashboard(
      join(dir, 'flagged'),
      new RuleEngine([flag(RuleSeverity.ERROR)]),
    );
    expect(() => flagged.app.synth()).toThrow(ValidationError);
    let caught: unknown;
    try {
      flagged.app.synth();
    } catch (e) {
      caught = e;
    }
    expect(ValidationError.isValidationError(caught)).toBe(true);
    expect((caught as ValidationError).findings).toHaveLength(5);
    // The name is the class name; the message is the detail: `<n> finding(s)`, then one `<ruleId> <severity> <path>: <message>` line per finding.
    expect((caught as Error).name).toBe('ValidationError');
    expect((caught as Error).message.split('\n')).toEqual([
      '5 finding(s)',
      ...Array(5).fill('CFQ-TEST-001 error /: flagged'),
    ]);
    expect(ValidationError.isValidationError(new Error('5 finding(s)'))).toBe(false);
    expect(existsSync(join(dir, 'flagged'))).toBe(false);
    const amber = twoDatasetDashboard(
      join(dir, 'amber'),
      new RuleEngine([flag(RuleSeverity.WARNING)]),
    );
    const assembly = amber.app.synth();
    expect(assembly.warnings).toHaveLength(5);
    expect(assembly.manifest.resources.map((r) => r.findings.length)).toEqual([1, 1, 1, 1, 1]);
    expect(assembly.manifest.resources[0].findings[0]).toEqual({
      ruleId: 'CFQ-TEST-001',
      severity: 'warning',
      path: '/',
      message: 'flagged',
    });
    expect(existsSync(join(dir, 'amber', 'manifest.json'))).toBe(true);
  });
  it('validates every DataSet first and gives a dashboard bound to a refused one CFQ-DATASET-009, never a DataPrepStepError; the rules table lists it by naming this file', () => {
    const app = new QuickSightApp({
      outdir: join(dir, 'refused'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    const chain: IDataPrep = {
      version: DataPrepVersion.V2,
      requiresSpice: false,
      toDataSetProperties: (pt) => ({
        LogicalTableMap: { main: { Alias: 't', Source: { PhysicalTableId: pt } } },
      }),
    };
    const refusedAt = {
      stepIndex: 0,
      stepId: 'filter-0',
      kind: 'filterOperation',
      ruleId: 'CFQ-DATAPREP-001',
      message: "unknown column 'nope'",
    };
    // The DataSet's finding forms its path dataprep/<step id> from refusedAt.stepId; the simulator's own finding carries the same path.
    const refusalFinding = {
      ruleId: 'CFQ-DATAPREP-001',
      severity: RuleSeverity.ERROR,
      path: 'dataprep/filter-0',
      message: "unknown column 'nope'",
    };
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: [], findings: [refusalFinding], refusedAt });
    try {
      // The order that matters is the manifest order, in which a bound DataSet precedes the Dashboard or Analysis that declares
      // it (a dependsOn edge), so the DataSet's finding is collected before the dashboard's context is built whatever the
      // construct order. Even that is a performance choice: the guarded read goes through the memoized getter, which simulates
      // itself if nothing has yet.
      const prepped = new DataSet(app, 'Prepped', {
        resourceId: 'Prepped',
        name: 'Prepped',
        dataSource: source,
        table,
        dataPrep: chain,
      });
      new Dashboard(app, 'Sales', {
        resourceId: 'Sales',
        name: 'Sales',
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        dataSets: [{ identifier: 'Prepped', dataSet: prepped }],
      });
      let caught: unknown;
      try {
        app.synth();
      } catch (e) {
        caught = e;
      }
      expect(ValidationError.isValidationError(caught)).toBe(true);
      expect((caught as ValidationError).findings).toEqual([
        {
          ruleId: 'CFQ-DATAPREP-001',
          severity: RuleSeverity.ERROR,
          path: 'dataprep/filter-0',
          message: "unknown column 'nope'",
        },
        {
          ruleId: 'CFQ-DATASET-009',
          severity: RuleSeverity.ERROR,
          path: '/DataSetIdentifierDeclarations/0',
          message: 'bound DataSet Prepped was refused: CFQ-DATAPREP-001',
        },
      ]);
      expect(existsSync(join(dir, 'refused'))).toBe(false);
      // The guarded read goes through the public getter, which reads the DataSet's one memoized simulation: the refused
      // DataSet's outputColumns() was never called by synth, and the simulator ran once whatever the order.
      expect(prepped.dataPrepRefusal).toEqual(refusedAt);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      run.mockRestore();
    }
    // The entry that lists the finding in docs/rules.md: not an IRule, so it names its test file itself, repository-relative.
    expect(DefinitionResource.BOUND_DATASET_REFUSED_RULE_ID).toBe('CFQ-DATASET-009');
    // The array is frozen; the rows are plain objects, because a struct value that a consumer reads is never frozen (the jsii kernel
    // stamps an object id on each one it returns, and a frozen object cannot take it).
    expect(Object.isFrozen(DefinitionResource.SYNTH_RULE_ROWS)).toBe(true);
    expect(DefinitionResource.SYNTH_RULE_ROWS.some((row) => Object.isFrozen(row))).toBe(false);
    expect(DefinitionResource.SYNTH_RULE_ROWS).toEqual([
      expect.objectContaining({
        id: 'CFQ-DATASET-009',
        severity: RuleSeverity.ERROR,
        testFile: 'packages/core/test/constructs/manifest.test.ts',
      }),
    ]);
    // The data source's rows live on the data source, the class that emits the findings.
    expect(DataSource.SYNTH_RULE_ROWS.map((row) => row.id)).toEqual([
      DataSource.FOLDER_LIMIT_RULE_ID,
      DataSource.TYPE_PROP_RULE_ID,
      DataSource.ALTERNATE_PARAMETERS_RULE_ID,
      DataSource.ALTERNATE_TWICE_RULE_ID,
    ]);
    expect([DataSource.FOLDER_LIMIT_RULE_ID, DataSource.TYPE_PROP_RULE_ID]).toEqual([
      'CFQ-DATASOURCE-001',
      'CFQ-DATASOURCE-002',
    ]);
  });
  it('runs the in-app-arn check again at synth: a DataSet built AFTER the dashboard that names it by arn is InAppDataSetArnError, and nothing is written', () => {
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    const app = new QuickSightApp({
      outdir: join(dir, 'late'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    // Construction compares against the DataSets the tree holds at that moment, and there is none yet, so this is accepted here.
    new Dashboard(app, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      dataSets: [
        {
          identifier: 'ext',
          dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders',
        },
      ],
    });
    // The DataSet whose resourceId the arn names is built after the dashboard.
    new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table,
    });
    let caught: unknown;
    try {
      app.synth();
    } catch (e) {
      caught = e;
    }
    expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
    expect(caught as InAppDataSetArnError).toMatchObject({
      name: 'InAppDataSetArnError',
      message: 'Sales dataSets[ext].dataSetArn: use `dataSet:` for an in-app DataSet',
      identifier: 'ext',
      resourceId: 'Orders',
      constructPath: 'Sales',
    });
    expect(existsSync(join(dir, 'late'))).toBe(false);
    // The match rule: under a complete identity the same id in another account is an external dataset, used as given, so the
    // pass accepts it and the manifest binds it by arn; the same arn under an incomplete identity is refused (the id alone).
    const elsewhere = 'arn:aws:quicksight:us-east-1:other-acct:dataset/Orders';
    const ok = new QuickSightApp({
      outdir: join(dir, 'late-ok'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const okSource = new DataSource(ok, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    new Dashboard(ok, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      dataSets: [{ identifier: 'ext', dataSetArn: elsewhere }],
    });
    new DataSet(ok, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: okSource,
      table,
    });
    expect(ok.synth().manifest.resources.find((r) => r.resourceId === 'Sales')?.datasets).toEqual({
      ext: { dataSetArn: elsewhere },
    });
    const bare = new QuickSightApp({ outdir: join(dir, 'late-bare') });
    const bareSource = new DataSource(bare, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    new Dashboard(bare, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      dataSets: [{ identifier: 'ext', dataSetArn: elsewhere }],
    });
    new DataSet(bare, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: bareSource,
      table,
    });
    expect(() => bare.synth()).toThrow(InAppDataSetArnError);
    // A definition-carried declaration names the definition as its member, at synth as at construction.
    const carried = new QuickSightApp({
      outdir: join(dir, 'late-carried'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const carriedSource = new DataSource(carried, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    new Dashboard(carried, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [
          {
            identifier: 'hand',
            dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders',
          },
        ],
      },
    });
    new DataSet(carried, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: carriedSource,
      table,
    });
    let carriedCaught: unknown;
    try {
      carried.synth();
    } catch (e) {
      carriedCaught = e;
    }
    expect(carriedCaught as InAppDataSetArnError).toMatchObject({
      message:
        'Sales definition.DataSetIdentifierDeclarations[hand].DataSetArn: use `dataSet:` for an in-app DataSet',
      identifier: 'hand',
    });
  });
  it('runs the in-app-arn pass over a Topic too: a TopicDataSet.dataSetArn naming an in-app DataSet is InAppDataSetArnError with the member path as identifier, a dataSet: reference or an external arn is not', () => {
    const meta: Omit<DatasetMetadata, 'datasetArn'> = {
      datasetName: 'Orders',
      columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
    };
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    const app = new QuickSightApp({
      outdir: join(dir, 'topic'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    // A Topic has no construction-time arn check, and the DataSet the arn names is built after it anyway: synth catches it.
    new Topic(app, 'Ask', {
      resourceId: 'Ask',
      name: 'Ask',
      dataSets: [
        {
          dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders',
          metadata: meta as DatasetMetadata,
        },
      ],
    });
    new DataSet(app, 'Orders', { resourceId: 'Orders', name: 'Orders', dataSource: source, table });
    let caught: unknown;
    try {
      app.synth();
    } catch (e) {
      caught = e;
    }
    expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
    expect(caught as InAppDataSetArnError).toMatchObject({
      name: 'InAppDataSetArnError',
      message: 'Ask dataSets[0].dataSetArn: use `dataSet:` for an in-app DataSet',
      identifier: 'dataSets[0].dataSetArn',
      resourceId: 'Orders',
      constructPath: 'Ask',
    });
    expect(existsSync(join(dir, 'topic'))).toBe(false);
    // The remedy is `dataSet:` (a dependsOn edge); an external arn under any metadata is used as given.
    const ok = new QuickSightApp({
      outdir: join(dir, 'topic-ok'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const okSource = new DataSource(ok, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const orders = new DataSet(ok, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: okSource,
      table,
    });
    new Topic(ok, 'Ask', {
      resourceId: 'Ask',
      name: 'Ask',
      dataSets: [
        { dataSet: orders, metadata: meta as DatasetMetadata },
        {
          dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x',
          metadata: meta as DatasetMetadata,
        },
      ],
    });
    expect(ok.synth().manifest.resources.find((r) => r.resourceId === 'Ask')?.dependsOn).toEqual([
      'Orders',
    ]);
  });
  it('runs the in-app-arn pass over a TopicV2 too: a dataSets[].dataSetArn naming an in-app DataSet is InAppDataSetArnError with the member path as identifier; a dataSet: reference, an external arn and a relation endpoint that names an in-app DataSet the topic binds are not', () => {
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    const app = new QuickSightApp({
      outdir: join(dir, 'topic-v2'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    // The TopicV2 is built first, so the DataSet its arn names does not exist yet: the constructor has no such check and synth
    // catches it.
    new TopicV2(app, 'Ask', {
      resourceId: 'Ask',
      name: 'Ask',
      dataSets: [{ dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders' }],
    });
    new DataSet(app, 'Orders', { resourceId: 'Orders', name: 'Orders', dataSource: source, table });
    let caught: unknown;
    try {
      app.synth();
    } catch (e) {
      caught = e;
    }
    expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
    expect(caught as InAppDataSetArnError).toMatchObject({
      name: 'InAppDataSetArnError',
      message: 'Ask dataSets[0].dataSetArn: use `dataSet:` for an in-app DataSet',
      identifier: 'dataSets[0].dataSetArn',
      resourceId: 'Orders',
      constructPath: 'Ask',
    });
    expect(existsSync(join(dir, 'topic-v2'))).toBe(false);
    // The remedy is `dataSet:` (a dependsOn edge); an external arn is used as given. A relation adds no edge of its own, so its
    // side may name an in-app DataSet (`dataSet.arn`) only because the topic binds that DataSet in `dataSets`: the TopicV2
    // constructor refuses an endpoint that no `dataSets` entry lists, and synth has no relation pass of its own.
    const ok = new QuickSightApp({
      outdir: join(dir, 'topic-v2-ok'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const okSource = new DataSource(ok, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const orders = new DataSet(ok, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: okSource,
      table,
    });
    const external = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    new TopicV2(ok, 'Ask', {
      resourceId: 'Ask',
      name: 'Ask',
      dataSets: [{ dataSet: orders }, { dataSetArn: external }],
      dataSetRelations: [
        {
          left: { dataSetArn: orders.arn, columnNames: ['amount'] },
          right: { dataSetArn: external, columnNames: ['amount'] },
        },
      ],
    });
    expect(ok.synth().manifest.resources.find((r) => r.resourceId === 'Ask')?.dependsOn).toEqual([
      'Orders',
    ]);
  });
  it('leaves a TopicV2 relation endpoint to the constructor, which refuses an arn that no dataSets entry lists, so an in-app DataSet in a relation is a dataSet: entry (ordered first) or a hand-written entry that synth refuses as that entry', () => {
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    const build = (name: string) => {
      const app = new QuickSightApp({
        outdir: join(dir, name),
        awsAccountId: '123456789012',
        region: 'us-east-1',
      });
      const source = new DataSource(app, 'Warehouse', {
        resourceId: 'Warehouse',
        name: 'Warehouse',
        typeProp: 'REDSHIFT',
      });
      const orders = new DataSet(app, 'Orders', {
        resourceId: 'Orders',
        name: 'Orders',
        dataSource: source,
        table,
      });
      const returns = new DataSet(app, 'Returns', {
        resourceId: 'Returns',
        name: 'Returns',
        dataSource: source,
        table,
      });
      return { app, orders, returns };
    };
    const pair = (left: string, right: string): DataSetRelation => ({
      left: { dataSetArn: left, columnNames: ['amount'] },
      right: { dataSetArn: right, columnNames: ['amount'] },
    });
    const refusal = (app: QuickSightApp, name: string): InAppDataSetArnError => {
      let caught: unknown;
      try {
        app.synth();
      } catch (e) {
        caught = e;
      }
      expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
      expect(existsSync(join(dir, name))).toBe(false); // refused before a file is written
      return caught as InAppDataSetArnError;
    };
    const external = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    const unlisted = (at: string, arn: string, remedy: string): string =>
      `Ask: ${at}.dataSetArn "${arn}" is not the arn of a data set in dataSets; ${remedy}`;
    const listedRemedy =
      'list that data set in dataSets (dataSet: or dataSetArn:) or remove the relation';
    const noneRemedy =
      'the topic lists no data sets, so add the data set to dataSets or remove the relation';

    // The topic lists Orders and a relation's right side names Returns, which is in the app and which nothing orders first: the
    // constructor refuses it, before synth has anything to judge, and the refused topic leaves no node behind.
    const right = build('topic-v2-rel-right');
    expect(
      () =>
        new TopicV2(right.app, 'Ask', {
          resourceId: 'Ask',
          name: 'Ask',
          dataSets: [{ dataSet: right.orders }],
          dataSetRelations: [pair(right.orders.arn, right.returns.arn)],
        }),
    ).toThrow(unlisted('dataSetRelations[0].right', right.returns.arn, listedRemedy));
    expect(right.app.node.tryFindChild('Ask')).toBeUndefined();
    expect(() => right.app.synth()).not.toThrow();

    // The left side of the second relation: the member path carries the relation's index and the side, and an external arn that
    // the topic does list is not what is refused.
    const left = build('topic-v2-rel-left');
    expect(
      () =>
        new TopicV2(left.app, 'Ask', {
          resourceId: 'Ask',
          name: 'Ask',
          dataSets: [{ dataSet: left.orders }, { dataSetArn: external }],
          dataSetRelations: [
            pair(left.orders.arn, external),
            pair(left.returns.arn, left.orders.arn),
          ],
        }),
    ).toThrow(unlisted('dataSetRelations[1].left', left.returns.arn, listedRemedy));

    // A topic with relations and no dataSets lists nothing, so an in-app endpoint is never ordered.
    const none = build('topic-v2-rel-none');
    expect(
      () =>
        new TopicV2(none.app, 'Ask', {
          resourceId: 'Ask',
          name: 'Ask',
          dataSetRelations: [pair(none.returns.arn, external)],
        }),
    ).toThrow(unlisted('dataSetRelations[0].left', none.returns.arn, noneRemedy));

    // The same arn written by hand in dataSets is listed, so the constructor accepts the relation; the in-app pass then refuses
    // the ENTRY, whose remedy is dataSet:. A relation therefore never reaches the service naming an in-app DataSet that nothing
    // orders first.
    const byHand = build('topic-v2-rel-by-hand');
    new TopicV2(byHand.app, 'Ask', {
      resourceId: 'Ask',
      name: 'Ask',
      dataSets: [{ dataSetArn: byHand.orders.arn }, { dataSetArn: external }],
      dataSetRelations: [pair(byHand.orders.arn, external)],
    });
    expect(refusal(byHand.app, 'topic-v2-rel-by-hand')).toMatchObject({
      name: 'InAppDataSetArnError',
      message: 'Ask dataSets[0].dataSetArn: use `dataSet:` for an in-app DataSet',
      identifier: 'dataSets[0].dataSetArn',
      resourceId: 'Orders',
      constructPath: 'Ask',
    });

    // Both endpoints bound with dataSet: is the remedy, and an endpoint outside the app is written as given once the topic lists it.
    const ok = build('topic-v2-rel-ok');
    new TopicV2(ok.app, 'Ask', {
      resourceId: 'Ask',
      name: 'Ask',
      dataSets: [{ dataSet: ok.orders }, { dataSet: ok.returns }, { dataSetArn: external }],
      dataSetRelations: [pair(ok.orders.arn, ok.returns.arn), pair(ok.returns.arn, external)],
    });
    const asked = ok.app.synth().manifest.resources.find((r) => r.resourceId === 'Ask');
    expect([...(asked?.dependsOn ?? [])].sort()).toEqual(['Orders', 'Returns']);
  });
  it('runs the in-app-arn pass over a RefreshSchedule too: a bare dataSetId equal to an in-app DataSet resourceId is InAppDataSetArnError (identifier dataSetId), dataSet: and an external id are not; the pass reads the public dataSetId member and nothing else', () => {
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    const app = new QuickSightApp({
      outdir: join(dir, 'schedule'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    // The bare id adds no dependsOn edge, so the plan would create the schedule before its dataset and CreateRefreshSchedule would fail outright.
    new RefreshSchedule(app, 'Daily', {
      resourceId: 'Daily',
      dataSetId: 'Orders',
      refreshType: 'FULL_REFRESH',
      interval: 'DAILY',
      timeOfTheDay: '14:00',
    });
    new DataSet(app, 'Orders', { resourceId: 'Orders', name: 'Orders', dataSource: source, table });
    let caught: unknown;
    try {
      app.synth();
    } catch (e) {
      caught = e;
    }
    expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
    expect(caught as InAppDataSetArnError).toMatchObject({
      name: 'InAppDataSetArnError',
      message: 'Daily dataSetId: use `dataSet:` for an in-app DataSet',
      identifier: 'dataSetId',
      resourceId: 'Orders',
      constructPath: 'Daily',
    });
    expect(existsSync(join(dir, 'schedule'))).toBe(false);
    // `dataSet:` leaves the public dataSetId undefined (the request's DataSetId is derived from the binding), so the pass never
    // looks at it; a bare id no DataSet of the app carries is external and used as given.
    const ok = new QuickSightApp({
      outdir: join(dir, 'schedule-ok'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const okSource = new DataSource(ok, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const orders = new DataSet(ok, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: okSource,
      table,
    });
    new RefreshSchedule(ok, 'Daily', {
      resourceId: 'Daily',
      dataSet: orders,
      refreshType: 'FULL_REFRESH',
      interval: 'DAILY',
      timeOfTheDay: '14:00',
    });
    new RefreshSchedule(ok, 'External', {
      resourceId: 'External',
      dataSetId: 'elsewhere',
      refreshType: 'FULL_REFRESH',
      interval: 'DAILY',
      timeOfTheDay: '14:00',
    });
    const manifest = ok.synth().manifest;
    expect(manifest.resources.find((r) => r.resourceId === 'Daily')?.dependsOn).toEqual(['Orders']);
    expect(manifest.resources.find((r) => r.resourceId === 'External')?.dependsOn).toEqual([]);
  });
  it('runs the in-app-arn pass over a DataSet chain too: an UNBOUND v3 parent source or a raw v2 LogicalTableMap Source.DataSetArn naming an in-app DataSet is InAppDataSetArnError with the member path as identifier (SourceTableMap[<id>].DataSet.DataSetArn for v3), the v2 Source with its own remedy; an external parent arn is not', () => {
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    const own = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders';
    const ext = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    // The v3 arm: a physical source `main` and an UNBOUND external parent registered under the source table id `parent` with its
    // input columns given, so the serialized SourceTable carries the arn under the generated member `DataSet` beside
    // `PhysicalTableId`, which is the member the pass reads and names.
    const v3Parent = (arn: string): IDataPrep =>
      v3WithParents({
        parent: {
          dataSetArn: arn,
          inputColumns: [{ id: 'amount', name: 'amount', typeProp: 'DECIMAL' }] as never[],
        },
      });
    // The raw v2 shape: the hazard is a hand-written LogicalTableMap Source, which no builder writes, and the pass reads the
    // serialized definition either way.
    const v2Parent = (arn: string): IDataPrep => ({
      version: DataPrepVersion.V2,
      requiresSpice: false,
      toDataSetProperties: (pt) => ({
        LogicalTableMap: {
          main: { Alias: 't', Source: { PhysicalTableId: pt } },
          p: { Alias: 'parent', Source: { DataSetArn: arn } },
        },
      }),
    });
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: table.columns, findings: [] });
    try {
      // The v2 Source cannot bind, so its remedy is its own; every other site keeps `use \`dataSet:\` ...`.
      for (const [name, chain, member, remedy] of [
        [
          'v3',
          v3Parent(own),
          'SourceTableMap[parent].DataSet.DataSetArn',
          'use `dataSet:` for an in-app DataSet',
        ],
        [
          'v2',
          v2Parent(own),
          'LogicalTableMap[p].Source.DataSetArn',
          'bind the parent through a v3 ParentDataSet with dataSet:',
        ],
      ] as const) {
        const app = new QuickSightApp({
          outdir: join(dir, `parent-${name}`),
          awsAccountId: '123456789012',
          region: 'us-east-1',
        });
        const source = new DataSource(app, 'Warehouse', {
          resourceId: 'Warehouse',
          name: 'Warehouse',
          typeProp: 'REDSHIFT',
        });
        // The child names its parent by hand and is built BEFORE the parent, so only synth can catch it.
        new DataSet(app, 'Child', {
          resourceId: 'Child',
          name: 'Child',
          dataSource: source,
          table,
          dataPrep: chain,
        });
        new DataSet(app, 'Orders', {
          resourceId: 'Orders',
          name: 'Orders',
          dataSource: source,
          table,
        });
        let caught: unknown;
        try {
          app.synth();
        } catch (e) {
          caught = e;
        }
        expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
        expect(caught as InAppDataSetArnError).toMatchObject({
          name: 'InAppDataSetArnError',
          message: `Child ${member}: ${remedy}`,
          identifier: member,
          resourceId: 'Orders',
          constructPath: 'Child',
        });
        expect(existsSync(join(dir, `parent-${name}`))).toBe(false);
      }
      // An external parent under either shape is used as given.
      const ok = new QuickSightApp({
        outdir: join(dir, 'parent-ok'),
        awsAccountId: '123456789012',
        region: 'us-east-1',
      });
      const okSource = new DataSource(ok, 'Warehouse', {
        resourceId: 'Warehouse',
        name: 'Warehouse',
        typeProp: 'REDSHIFT',
      });
      new DataSet(ok, 'ChildV3', {
        resourceId: 'ChildV3',
        name: 'ChildV3',
        dataSource: okSource,
        table,
        dataPrep: v3Parent(ext),
      });
      new DataSet(ok, 'ChildV2', {
        resourceId: 'ChildV2',
        name: 'ChildV2',
        dataSource: okSource,
        table,
        dataPrep: v2Parent(ext),
      });
      expect(
        ok
          .synth()
          .manifest.resources.map((r) => r.resourceId)
          .sort(),
      ).toEqual(['ChildV2', 'ChildV3', 'Warehouse']);
    } finally {
      run.mockRestore();
    }
  });
  it('a DataSet whose v3 chain binds a parent through ParentDataSet.dataSet is a third entry kind with a datasets map keyed by SOURCE TABLE ID, written from its public boundParents(): a dependsOn edge, the placeholder filled with the parent arn under a complete identity and kept for cfq plan under an incomplete one, and never refused by the in-app-arn pass, which skips the bound source table ids', () => {
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    // A bound parent: `parentDataSets` records it, and the serialized SourceTable carries the placeholder
    // `${cfq:dataset:orders-parent}` under the generated member `DataSet`, which the child construct resolves and the pass skips.
    const bound = (parent: DataSet): IDataPrep =>
      v3WithParents({ 'orders-parent': { dataSet: parent } });
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: table.columns, findings: [] });
    try {
      for (const [name, identity] of [
        ['bound', { awsAccountId: '123456789012', region: 'us-east-1' }],
        ['bound-env', {}],
      ] as const) {
        const app = new QuickSightApp({ outdir: join(dir, name), ...identity });
        const source = new DataSource(app, 'Warehouse', {
          resourceId: 'Warehouse',
          name: 'Warehouse',
          typeProp: 'REDSHIFT',
        });
        // The parent is declared first by necessity (the chain needs the parent construct), so construct order cannot be what the
        // manifest order below discriminates: the tie-break is the construct path, and 'Child' sorts before 'Parent', so without
        // the dependsOn edge the manifest would read Warehouse, Child, Parent. The assertion ['Warehouse', 'Parent', 'Child']
        // therefore measures the edge, not the declaration order.
        const parent = new DataSet(app, 'Parent', {
          resourceId: 'parent-prod',
          name: 'Parent',
          dataSource: source,
          table,
        });
        // The stub hands back ONE memoized object from every toDataSetProperties() call, as a real builder may: the construct has
        // to clone before it fills the placeholder, and the stub's own object is read after the synth to prove it did.
        const chain = bound(parent);
        const child = new DataSet(app, 'Child', {
          resourceId: 'Child',
          name: 'Child',
          dataSource: source,
          table,
          dataPrep: chain,
        });
        const assembly = app.synth();
        // Under a complete identity the written files carry the parent's arn, and the stub's object, read after the synth, still
        // holds the placeholder: the construct filled a clone.
        expect(
          chain.toDataSetProperties('main', []).DataPrepConfiguration.SourceTableMap[
            'orders-parent'
          ].DataSet.DataSetArn,
        ).toBe('${cfq:dataset:orders-parent}');
        const entries = assembly.manifest.resources;
        expect(entries.map((r) => r.constructPath)).toEqual(['Warehouse', 'Parent', 'Child']);
        const entry = entries.find((r) => r.resourceId === 'Child') as (typeof entries)[number];
        // The public boundParents() is the one source: the manifest map below is written from it.
        expect(child.boundParents()).toEqual([{ identifier: 'orders-parent', dataSet: parent }]);
        // The identifier is the source table id, never the parent's resourceId, which is one map value (as a dashboard's binding is).
        expect(entry.datasets).toEqual({ 'orders-parent': { resourceId: 'parent-prod' } });
        expect(entry.dependsOn).toEqual(['Parent', 'Warehouse']);
        expect(entry.outputColumns).toEqual(table.columns);
        expect(entries.find((r) => r.resourceId === 'parent-prod')).not.toHaveProperty('datasets');
        const cli = JSON.parse(
          readFileSync(join(assembly.directory, entry.files.cliInput), 'utf8'),
        );
        // Core fills the placeholder under a complete identity (and the pass does not read that arn as a hand-written one); an
        // env-agnostic app leaves it, with the map above for cfq plan or QuickSightStack to resolve it through.
        expect(child.dependencies()).toEqual([source, parent]);
        expect(cli.DataPrepConfiguration.SourceTableMap['orders-parent'].DataSet.DataSetArn).toBe(
          name === 'bound' ? parent.arn : '${cfq:dataset:orders-parent}',
        );
      }
    } finally {
      run.mockRestore();
    }
  });
  it('refuses a repeated final file name before any rule runs, so an error finding beside it does not hide it', () => {
    const identity = { awsAccountId: '123456789012', region: 'us-east-1' };
    const failing = {
      id: 'CFQ-TEST-002',
      severity: RuleSeverity.ERROR,
      summary: 's',
      check: () => [
        { ruleId: 'CFQ-TEST-002', severity: RuleSeverity.ERROR, path: '/', message: 'flagged' },
      ],
    };
    const outdir = join(dir, 'claim-first');
    const app = new QuickSightApp({ outdir, ...identity, rules: new RuleEngine([failing]) });
    const grant = Permissions.namespacePrincipal(
      app.identity,
      'default',
      QuickSightActions.DASHBOARD_READER,
    );
    new DataSource(app, 'Warehouse', {
      resourceId: 'wh',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
      permissions: [grant],
    });
    new DataSource(app, 'Warehouse.permissions', {
      resourceId: 'wh-perms',
      name: 'Warehouse permissions',
      typeProp: 'REDSHIFT',
    });
    expect(() => app.synth()).toThrow(CaseFoldCollisionError);
    // Control: the same rule alone, with no repeated name, is what makes synth throw a ValidationError.
    const alone = new QuickSightApp({
      outdir: join(dir, 'claim-first-control'),
      ...identity,
      rules: new RuleEngine([failing]),
    });
    new Folder(alone, 'One', { resourceId: 'one' });
    expect(() => alone.synth()).toThrow(ValidationError);
  });
  it('refuses an outdir that is the current directory, the root, or a bare drive before it touches anything', () => {
    // The refusal has to come before any file system call that writes or reads the directory: with these calls stubbed to fail,
    // a regression that reached one would throw its own error, and nothing is created outside the test's temporary directory.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs') as typeof import('node:fs');
    // Every function manifest.ts and assembly/index.ts import from node:fs, and rmSync besides, so the guarantee does not rest
    // on which call a regression happens to reach first.
    const touched = [
      'existsSync',
      'lstatSync',
      'statSync',
      'mkdirSync',
      'readdirSync',
      'readFileSync',
      'openSync',
      'writeFileSync',
      'fsyncSync',
      'closeSync',
      'renameSync',
      'unlinkSync',
      'rmSync',
    ] as const;
    const spies = touched.map((name) =>
      jest.spyOn(fs, name).mockImplementation((() => {
        throw new Error(`unexpected ${name} before the outdir refusal`);
      }) as never),
    );
    try {
      for (const outdir of ['.', '/', 'C:', 'C:\\']) {
        const app = new QuickSightApp({ outdir });
        expect(() => app.synth()).toThrow(`refusing to write the assembly into "${outdir}"`);
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
    // A path that merely contains one of them is a directory like any other.
    expect(() => new QuickSightApp({ outdir: join(dir, 'ok-child') }).synth()).not.toThrow();
  });
  it('refuses an outdir that is a regular file with a text of its own, and leaves the file as it was', () => {
    const file = join(dir, 'not-a-directory');
    writeFileSync(file, 'keep me\n');
    const app = new QuickSightApp({ outdir: file });
    new Folder(app, 'One', { resourceId: 'one' });
    expect(() => app.synth()).toThrow(`outdir "${file}" exists and is not a directory`);
    expect(readFileSync(file, 'utf8')).toBe('keep me\n');
  });
  it('refuses two resources of one type with the same resourceId', () => {
    const app = new QuickSightApp({ outdir: join(dir, 'dup') });
    new Folder(app, 'A', { resourceId: 'same' });
    new Folder(app, 'B', { resourceId: 'same' });
    expect(() => app.synth()).toThrow('resourceId "same" is used by two Folder resources: A, B');
  });
  it('refuses a Topic and a TopicV2 with the same resourceId, whichever is built first, and names both types: they write one arn, topic/<id>', () => {
    const meta: Omit<DatasetMetadata, 'datasetArn'> = {
      datasetName: 'Orders',
      columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
    };
    const identity = { awsAccountId: '123456789012', region: 'us-east-1' };
    const external = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    const topic = (app: QuickSightApp, id: string, resourceId: string): Topic =>
      new Topic(app, id, {
        resourceId,
        name: 'Sales',
        dataSets: [{ dataSetArn: external, metadata: meta as DatasetMetadata }],
      });
    const topicV2 = (app: QuickSightApp, id: string, resourceId: string): TopicV2 =>
      new TopicV2(app, id, { resourceId, name: 'Sales', dataSets: [{ dataSetArn: external }] });
    const topicFirst = new QuickSightApp({ outdir: join(dir, 'dup-topic-first'), ...identity });
    topic(topicFirst, 'A', 'Sales');
    topicV2(topicFirst, 'B', 'Sales');
    expect(() => topicFirst.synth()).toThrow(
      'resourceId "Sales" is used by a Topic and a TopicV2, which write one arn: A, B',
    );
    const topicV2First = new QuickSightApp({
      outdir: join(dir, 'dup-topic-v2-first'),
      ...identity,
    });
    topicV2(topicV2First, 'A', 'Sales');
    topic(topicV2First, 'B', 'Sales');
    expect(() => topicV2First.synth()).toThrow(
      'resourceId "Sales" is used by a TopicV2 and a Topic, which write one arn: A, B',
    );
    // Two topics of one type keep the message of every other type, and a Topic and a TopicV2 with two ids are two topics.
    const twice = new QuickSightApp({ outdir: join(dir, 'dup-topic-v2-twice'), ...identity });
    topicV2(twice, 'A', 'Sales');
    topicV2(twice, 'B', 'Sales');
    expect(() => twice.synth()).toThrow(
      'resourceId "Sales" is used by two TopicV2 resources: A, B',
    );
    const apart = new QuickSightApp({ outdir: join(dir, 'dup-topic-v2-apart'), ...identity });
    topic(apart, 'A', 'Sales');
    topicV2(apart, 'B', 'SalesV2');
    expect(() => apart.synth()).not.toThrow();
  });
  it('accepts two refresh schedules with one ScheduleId on two data sets, as AWS does (a schedule is identified by its data set and its ScheduleId), and refuses two on one data set, bound or bare, naming the data set', () => {
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    const identity = { awsAccountId: '123456789012', region: 'us-east-1' };
    const build = (label: string) => {
      const app = new QuickSightApp({ outdir: join(dir, label), ...identity });
      const source = new DataSource(app, 'Warehouse', {
        resourceId: 'Warehouse',
        name: 'Warehouse',
        typeProp: 'REDSHIFT',
      });
      const dataSet = (id: string) =>
        new DataSet(app, id, { resourceId: id, name: id, dataSource: source, table });
      return { app, orders: dataSet('Orders'), returns: dataSet('Returns') };
    };
    const daily = (
      app: QuickSightApp,
      id: string,
      target: { dataSet: DataSet } | { dataSetId: string },
    ): RefreshSchedule =>
      new RefreshSchedule(app, id, {
        resourceId: 'daily',
        ...target,
        refreshType: 'FULL_REFRESH',
        interval: 'DAILY',
        timeOfTheDay: '14:00',
      });
    // The control: one ScheduleId on two data sets is two schedules, and each request names its own data set.
    const apart = build('schedule-apart');
    daily(apart.app, 'OrdersDaily', { dataSet: apart.orders });
    daily(apart.app, 'ReturnsDaily', { dataSet: apart.returns });
    daily(apart.app, 'ElsewhereDaily', { dataSetId: 'elsewhere' });
    const written = apart.app.synth();
    const schedules = written.manifest.resources.filter(
      (r) => r.resourceType === ResourceType.REFRESH_SCHEDULE,
    );
    expect(schedules.map((r) => [r.constructPath, r.resourceId])).toEqual([
      ['ElsewhereDaily', 'daily'],
      ['OrdersDaily', 'daily'],
      ['ReturnsDaily', 'daily'],
    ]);
    expect(
      schedules.map(
        (r) =>
          JSON.parse(readFileSync(join(dir, 'schedule-apart', r.files.cliInput), 'utf8')) as {
            DataSetId: string;
            Schedule: { ScheduleId: string };
          },
      ),
    ).toMatchObject([
      { DataSetId: 'elsewhere', Schedule: { ScheduleId: 'daily' } },
      { DataSetId: 'Orders', Schedule: { ScheduleId: 'daily' } },
      { DataSetId: 'Returns', Schedule: { ScheduleId: 'daily' } },
    ]);
    // Two on one data set are two requests for one schedule: the second create would fail after the first had changed AWS.
    const bound = build('schedule-bound');
    daily(bound.app, 'A', { dataSet: bound.orders });
    daily(bound.app, 'B', { dataSet: bound.orders });
    expect(() => bound.app.synth()).toThrow(
      'resourceId "daily" is used by two RefreshSchedule resources on data set "Orders": A, B',
    );
    const bare = build('schedule-bare');
    daily(bare.app, 'A', { dataSetId: 'elsewhere' });
    daily(bare.app, 'B', { dataSetId: 'elsewhere' });
    expect(() => bare.app.synth()).toThrow(
      'resourceId "daily" is used by two RefreshSchedule resources on data set "elsewhere": A, B',
    );
    // A schedule and a data set with one id are two resources of two types.
    const kinds = build('schedule-kinds');
    new RefreshSchedule(kinds.app, 'Orders2', {
      resourceId: 'Orders',
      dataSet: kinds.orders,
      refreshType: 'FULL_REFRESH',
      interval: 'DAILY',
      timeOfTheDay: '14:00',
    });
    expect(() => kinds.app.synth()).not.toThrow();
  });
  it('on a fresh directory writes a sidecar of the pending names and an empty manifest before the first resource file, so a run that dies on a resource file leaves a readable manifest, the sidecar and no temporary, and the next synth succeeds and removes the sidecar', () => {
    const outdir = join(dir, 'fresh-crash');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs') as typeof import('node:fs');
    const real = fs.renameSync;
    const spy = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('Only.cli-input.json')) {
        throw new Error('simulated death on the first resource file');
      }
      return real(from, to);
    });
    try {
      const first = new QuickSightApp({ outdir });
      new Folder(first, 'Only', { resourceId: 'Only' });
      expect(() => first.synth()).toThrow('simulated death');
    } finally {
      spy.mockRestore();
    }
    const left = JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8'));
    expect(left.version).toBe(1);
    // The manifest on disk is the empty one, so the rule that manifest.json is written last holds: a manifest that names
    // resources is a finished run. The unfinished run is signalled by the sidecar, which lists what the run was about to write.
    expect(left.resources).toEqual([]);
    expect(JSON.parse(readFileSync(join(outdir, '.cfq-pending.json'), 'utf8'))).toEqual({
      version: 1,
      pending: ['Only.cli-input.json', 'Only.template.json'],
    });
    expect(existsSync(join(outdir, 'Only.cli-input.json'))).toBe(false);
    expect(readdirSync(outdir).filter((n) => n.startsWith('.cfq-') && n.endsWith('.tmp'))).toEqual(
      [],
    );
    // The next synth reads the sidecar, skips the names that are absent and succeeds; no sidecar is left.
    const second = new QuickSightApp({ outdir });
    new Folder(second, 'Only', { resourceId: 'Only' });
    expect(() => second.synth()).not.toThrow();
    expect(existsSync(join(outdir, '.cfq-pending.json'))).toBe(false);
    expect(
      JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8')).resources.map(
        (r: { resourceId: string }) => r.resourceId,
      ),
    ).toEqual(['Only']);
  });
  describe('a run that dies after it has renamed some resource files', () => {
    // Folder A's files are renamed into place, then the rename of folder B's request file fails: the simulated death.
    const dieOnB = (outdir: string) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fs = require('node:fs') as typeof import('node:fs');
      const real = fs.renameSync;
      const spy = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (String(to).endsWith('B.cli-input.json')) {
          throw new Error('simulated death on the second resource');
        }
        return real(from, to);
      });
      try {
        const app = new QuickSightApp({ outdir });
        new Folder(app, 'A', { resourceId: 'A' });
        new Folder(app, 'B', { resourceId: 'B' });
        expect(() => app.synth()).toThrow('simulated death');
      } finally {
        spy.mockRestore();
      }
    };
    const named = (outdir: string): string[] =>
      (
        JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8')).resources as Array<{
          files: { [key: string]: string };
        }>
      ).flatMap((r) => Object.values(r.files));
    const pending = (outdir: string): string[] =>
      JSON.parse(readFileSync(join(outdir, '.cfq-pending.json'), 'utf8')).pending;
    it('leaves no file that the sidecar does not list, and a manifest that names nothing', () => {
      const outdir = join(dir, 'partial-named');
      dieOnB(outdir);
      expect(existsSync(join(outdir, 'A.cli-input.json'))).toBe(true);
      expect(existsSync(join(outdir, 'A.template.json'))).toBe(true);
      const present = readdirSync(outdir).filter(
        (n) => n !== 'manifest.json' && n !== '.gitignore' && !n.startsWith('.cfq-'),
      );
      expect(present.length).toBeGreaterThan(0);
      for (const name of present) {
        expect(pending(outdir)).toContain(name);
      }
      expect(named(outdir)).toEqual([]);
      expect(readdirSync(outdir).filter((n) => n.startsWith('.cfq-'))).toEqual([
        '.cfq-pending.json',
      ]);
    });
    it('leaves the sidecar, so a reader sees the assembly as half written, and the next synth removes the orphans the sidecar lists', () => {
      const outdir = join(dir, 'partial-refused');
      dieOnB(outdir);
      const missing = pending(outdir).filter((name) => !existsSync(join(outdir, name)));
      expect(missing.sort()).toEqual(['B.cli-input.json', 'B.template.json']);
      // The reader refuses it: the interim manifest says so itself, and so does the sidecar on its own.
      expect(JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8')).complete).toBe(false);
      const unfinished = `${outdir} holds an unfinished assembly: the previous synth did not finish; run synth again`;
      expect(() => readAssemblyManifest(outdir)).toThrow(unfinished);
      const interim = readFileSync(join(outdir, 'manifest.json'), 'utf8');
      writeFileSync(
        join(outdir, 'manifest.json'),
        JSON.stringify({ ...JSON.parse(interim), complete: true }),
      );
      expect(() => readAssemblyManifest(outdir)).toThrow(unfinished);
      writeFileSync(join(outdir, 'manifest.json'), interim);
      const next = new QuickSightApp({ outdir });
      new Folder(next, 'C', { resourceId: 'C' });
      expect(() => next.synth()).not.toThrow();
      expect(readdirSync(outdir).sort()).toEqual([
        '.gitignore',
        'C.cli-input.json',
        'C.template.json',
        'manifest.json',
        'manifest.run.json',
      ]);
      expect(named(outdir).filter((name) => !existsSync(join(outdir, name)))).toEqual([]);
    });
    it('refuses a sidecar that is not ours, by its own text, and removes nothing', () => {
      const outdir = join(dir, 'partial-bad-sidecar');
      dieOnB(outdir);
      writeFileSync(join(outdir, '.cfq-pending.json'), '{ not json');
      const before = readdirSync(outdir).sort();
      const next = new QuickSightApp({ outdir });
      new Folder(next, 'C', { resourceId: 'C' });
      expect(() => next.synth()).toThrow(`${join(outdir, '.cfq-pending.json')} is not valid JSON`);
      expect(readdirSync(outdir).sort()).toEqual(before);
      writeFileSync(
        join(outdir, '.cfq-pending.json'),
        JSON.stringify({ version: 1, pending: ['../outside.json'] }),
      );
      expect(() => next.synth()).toThrow(
        `${join(outdir, '.cfq-pending.json')} found but not recognized`,
      );
      expect(readdirSync(outdir).sort()).toEqual(before);
    });
  });
  it('creates a missing outdir and admits an existing EMPTY one', () => {
    const empty = join(dir, 'empty');
    mkdirSync(empty);
    const { app } = twoDatasetDashboard(empty);
    expect(() => app.synth()).not.toThrow();
    expect(existsSync(join(empty, 'manifest.json'))).toBe(true);
    const missing = join(dir, 'deep', 'cfq.out');
    expect(existsSync(join(dir, 'deep'))).toBe(false);
    twoDatasetDashboard(missing).app.synth();
    expect(existsSync(join(missing, 'manifest.json'))).toBe(true);
  });
  it('refuses an existing NON-EMPTY outdir with no manifest.json, removing nothing and writing nothing; the remedy names the prop and the variable', () => {
    const owned = join(dir, 'owned');
    mkdirSync(owned);
    writeFileSync(join(owned, 'keep.txt'), 'mine\n');
    const { app } = twoDatasetDashboard(owned);
    // A plain Error (a programming or operator error, not a finding), the one text, the directory as the user named it, the two
    // places outdir is set named as the remedy.
    expect(() => app.synth()).toThrow(
      `${owned} exists and holds no manifest.json; choose another outdir (QuickSightAppProps.outdir or CFQ_OUTDIR) or remove it yourself`,
    );
    expect(readdirSync(owned)).toEqual(['keep.txt']);
    expect(readFileSync(join(owned, 'keep.txt'), 'utf8')).toBe('mine\n');
  });
  it('a re-synth removes only the entries the previous manifest named that are present, plus the .cfq-*.tmp leftovers of dead runs, and never unlinks the old manifest: a planted plan file, apply record and foreign file survive, a planted temporary goes', () => {
    const outdir = join(dir, 'cfq.out');
    const { app } = twoDatasetDashboard(outdir);
    const first = app.synth();
    // What a user or another tool may leave in the assembly: the plan cfq plan wrote, its apply result and a file nobody named in
    // any manifest. None of them is the synthesizer's to remove. A dead run's temporary is cfq's own and IS swept.
    for (const name of ['sales.plan.json', 'sales.apply.json', 'notes.txt']) {
      writeFileSync(join(outdir, name), `${name}\n`);
    }
    writeFileSync(join(outdir, '.cfq-1234.tmp'), 'a dead run\n');
    const second = new QuickSightApp({ outdir });
    new Folder(second, 'Only', { resourceId: 'Only' });
    // Every unlink of the second run is recorded: the OLD manifest is replaced by the rename of the new one, never unlinked.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs') as typeof import('node:fs');
    const realUnlink = fs.unlinkSync;
    const unlinked: string[] = [];
    const spy = jest.spyOn(fs, 'unlinkSync').mockImplementation(((path: string) => {
      unlinked.push(String(path));
      return realUnlink(path);
    }) as never);
    try {
      second.synth();
    } finally {
      spy.mockRestore();
    }
    expect(unlinked.length).toBeGreaterThan(0);
    expect(unlinked.filter((p) => p.endsWith('/manifest.json'))).toEqual([]);
    // Every file the FIRST manifest named is gone (the clearing list is read from manifest.json, never from a glob), the new run is there.
    for (const entry of first.manifest.resources) {
      for (const name of Object.values(entry.files)) {
        expect(existsSync(join(outdir, name))).toBe(false);
      }
    }
    expect(existsSync(join(outdir, 'Reports%2FSales.cli-input.json'))).toBe(false);
    expect(existsSync(join(outdir, 'Only.cli-input.json'))).toBe(true);
    // The three planted entries survive with their bytes; the temporary is gone; manifest.json and .gitignore were rewritten.
    for (const name of ['sales.plan.json', 'sales.apply.json', 'notes.txt']) {
      expect(readFileSync(join(outdir, name), 'utf8')).toBe(`${name}\n`);
    }
    expect(
      JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8')).resources.map(
        (r: { resourceId: string }) => r.resourceId,
      ),
    ).toEqual(['Only']);
    expect(readdirSync(outdir).sort()).toEqual([
      '.gitignore',
      'Only.cli-input.json',
      'Only.template.json',
      'manifest.json',
      'manifest.run.json',
      'notes.txt',
      'sales.apply.json',
      'sales.plan.json',
    ]);
  });
  it('a plan file or an apply record is never removed even when a previous manifest names it; a named temporary goes with the sweep', () => {
    const outdir = join(dir, 'named');
    const { app } = twoDatasetDashboard(outdir);
    app.synth();
    // A manifest edited to name kept entries (a planted control over the clearing list): the two shapes are skipped by name.
    const manifest = JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8'));
    manifest.resources[0].files = {
      cliInput: 'kept.plan.json',
      template: 'kept.apply.json',
      permissionsCliInput: '.cfq-kept.tmp',
      // On a case-insensitive file system these are the plan and the apply record too.
      upperPlan: 'Upper.PLAN.json',
      upperApply: 'Upper.Apply.JSON',
    };
    writeFileSync(join(outdir, 'manifest.json'), JSON.stringify(manifest));
    for (const name of [
      'kept.plan.json',
      'kept.apply.json',
      '.cfq-kept.tmp',
      'Upper.PLAN.json',
      'Upper.Apply.JSON',
    ]) {
      writeFileSync(join(outdir, name), 'kept\n');
    }
    const second = new QuickSightApp({ outdir });
    new Folder(second, 'Only', { resourceId: 'Only' });
    second.synth();
    for (const name of [
      'kept.plan.json',
      'kept.apply.json',
      'Upper.PLAN.json',
      'Upper.Apply.JSON',
    ]) {
      expect(readFileSync(join(outdir, name), 'utf8')).toBe('kept\n');
    }
    expect(existsSync(join(outdir, '.cfq-kept.tmp'))).toBe(false);
  });
  it('a manifest naming a file that is already gone (what a run that died mid-clearing leaves) is read, the absent entry is skipped, and the next synth proceeds', () => {
    const outdir = join(dir, 'died');
    const { app } = twoDatasetDashboard(outdir);
    const first = app.synth();
    // The state a died-mid-clearing run leaves: the old manifest still there, naming files some of which are already unlinked.
    const gone = [
      first.manifest.resources[0].files.cliInput,
      first.manifest.resources[3].files.template,
    ];
    for (const name of gone) {
      unlinkSync(join(outdir, name));
    }
    const second = new QuickSightApp({ outdir });
    new Folder(second, 'Only', { resourceId: 'Only' });
    expect(() => second.synth()).not.toThrow();
    expect(
      JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8')).resources.map(
        (r: { resourceId: string }) => r.resourceId,
      ),
    ).toEqual(['Only']);
    expect(readdirSync(outdir).sort()).toEqual([
      '.gitignore',
      'Only.cli-input.json',
      'Only.template.json',
      'manifest.json',
      'manifest.run.json',
    ]);
  });
  it('a run refused for a directory planted at a name it writes changes nothing: the previous manifest and every file it names are still there, no sidecar is left, and the next synth succeeds once the user removes what they planted', async () => {
    const outdir = join(dir, 'crash');
    const { app } = twoDatasetDashboard(outdir);
    const first = app.synth();
    const manifestBefore = readFileSync(join(outdir, 'manifest.json'), 'utf8');
    const bytesBefore = new Map<string, string>();
    for (const entry of first.manifest.resources) {
      for (const name of Object.values(entry.files)) {
        bytesBefore.set(name, readFileSync(join(outdir, name), 'utf8'));
      }
    }
    // A directory planted at a name the second run will write is refused by name BEFORE the clearing unlinks anything.
    const second = new QuickSightApp({ outdir });
    new Folder(second, 'Only', { resourceId: 'Only' });
    mkdirSync(join(outdir, 'Only.cli-input.json'));
    expect(() => second.synth()).toThrow(
      `${outdir}/Only.cli-input.json exists and is not a regular file; remove it yourself`,
    );
    // The previous assembly is byte for byte as it was: the manifest, every file it names, and no sidecar or temporary.
    expect(readFileSync(join(outdir, 'manifest.json'), 'utf8')).toBe(manifestBefore);
    expect(bytesBefore.size).toBeGreaterThan(0);
    for (const [name, bytes] of bytesBefore) {
      expect(readFileSync(join(outdir, name), 'utf8')).toBe(bytes);
    }
    expect(readdirSync(outdir).filter((n) => n.startsWith('.cfq-'))).toEqual([]);
    // The assembly the refused run left is still a readable, finished one.
    expect(readAssemblyManifest(outdir).resources).toHaveLength(first.manifest.resources.length);
    // The user removes only what they planted.
    await rm(join(outdir, 'Only.cli-input.json'), { recursive: true, force: true });
    const third = new QuickSightApp({ outdir });
    new Folder(third, 'Only', { resourceId: 'Only' });
    expect(() => third.synth()).not.toThrow();
    expect(
      JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8')).resources.map(
        (r: { resourceId: string }) => r.resourceId,
      ),
    ).toEqual(['Only']);
  });
  it('refuses a symlink planted at a name the run is about to write, by name and before any write, and never writes through it', () => {
    const outdir = join(dir, 'planted-resource');
    const { app } = twoDatasetDashboard(outdir);
    app.synth();
    const victim = join(dir, 'victim-resource.txt');
    writeFileSync(victim, 'victim\n');
    symlinkSync(victim, join(outdir, 'Only.cli-input.json'));
    const before = readdirSync(outdir).sort();
    const manifestBefore = readFileSync(join(outdir, 'manifest.json'), 'utf8');
    const second = new QuickSightApp({ outdir });
    new Folder(second, 'Only', { resourceId: 'Only' });
    expect(() => second.synth()).toThrow(
      `${outdir}/Only.cli-input.json exists and is not a regular file; remove it yourself`,
    );
    expect(readFileSync(victim, 'utf8')).toBe('victim\n');
    expect(lstatSync(join(outdir, 'Only.cli-input.json')).isSymbolicLink()).toBe(true);
    // The refusal came before the clearing: every entry of the previous assembly is still there and nothing of the new run was
    // written, so no sidecar.
    expect(readdirSync(outdir).sort()).toEqual(before);
    expect(readFileSync(join(outdir, 'manifest.json'), 'utf8')).toBe(manifestBefore);
  });
  it('refuses a directory planted at a name the run is about to write, by name, before any write, and a run that wrote nothing leaves no sidecar', () => {
    const real = join(dir, 'planted-directory-assembly');
    const { app: first } = twoDatasetDashboard(real);
    first.synth();
    mkdirSync(join(real, 'Only.template.json'));
    const second = new QuickSightApp({ outdir: real });
    new Folder(second, 'Only', { resourceId: 'Only' });
    expect(() => second.synth()).toThrow(
      `${real}/Only.template.json exists and is not a regular file; remove it yourself`,
    );
    expect(lstatSync(join(real, 'Only.template.json')).isDirectory()).toBe(true);
    expect(existsSync(join(real, '.cfq-pending.json'))).toBe(false);
    expect(existsSync(join(real, 'Only.cli-input.json'))).toBe(false);
    // The next synth, once the directory is removed by the user, succeeds.
    rmdirSync(join(real, 'Only.template.json'));
    expect(() => second.synth()).not.toThrow();
  });
  it('admits an existing outdir whose entries are ONLY cfq-owned (a plan written before the first synth) like an empty one, leaving the plan and apply files in place and sweeping the temporary', () => {
    const early = join(dir, 'early');
    mkdirSync(early);
    // What cfq plan, cfq apply and a crashed run leave: each shape is a cfq-owned REGULAR FILE, so the directory is ours even with
    // no manifest. The .gitignore counts only when its content is exactly `*` and one newline, the bytes synth writes.
    for (const name of ['sales.plan.json', 'sales.apply.json', '.cfq-77.tmp']) {
      writeFileSync(join(early, name), `${name}\n`);
    }
    writeFileSync(join(early, '.gitignore'), '*\n');
    const { app } = twoDatasetDashboard(early);
    expect(() => app.synth()).not.toThrow();
    expect(existsSync(join(early, 'manifest.json'))).toBe(true);
    for (const name of ['sales.plan.json', 'sales.apply.json']) {
      expect(readFileSync(join(early, name), 'utf8')).toBe(`${name}\n`);
    }
    // The dead run's temporary is swept; the .gitignore is replaced by the run's own write.
    expect(existsSync(join(early, '.cfq-77.tmp'))).toBe(false);
    expect(readFileSync(join(early, '.gitignore'), 'utf8')).toBe('*\n');
    // A non-cfq entry beside the plan file is still refused.
    const mixed = join(dir, 'mixed');
    mkdirSync(mixed);
    writeFileSync(join(mixed, 'sales.plan.json'), 'plan\n');
    writeFileSync(join(mixed, 'notes.txt'), 'mine\n');
    expect(() => twoDatasetDashboard(mixed).app.synth()).toThrow(
      `${mixed} exists and holds no manifest.json; choose another outdir (QuickSightAppProps.outdir or CFQ_OUTDIR) or remove it yourself`,
    );
    expect(readdirSync(mixed).sort()).toEqual(['notes.txt', 'sales.plan.json']);
  });
  it("does not admit a directory by name alone: a symlink named like a plan file, or a .gitignore holding any content but `*` and a newline, is a user's entry and the directory is refused untouched", () => {
    const refused =
      'exists and holds no manifest.json; choose another outdir (QuickSightAppProps.outdir or CFQ_OUTDIR) or remove it yourself';
    // A symlink under a cfq-owned name: lstat says link, not regular file, so the entry is not cfq's (the link's target is not read
    // or followed). The target sits OUTSIDE the directory, so the link is the directory's only entry and the refusal rests on the
    // link check alone: a `statSync` in its place would follow the link to a regular file and admit the directory.
    const linked = join(dir, 'link-named');
    mkdirSync(linked);
    const outside = join(dir, 'link-named-target.plan.json');
    writeFileSync(outside, 'outside\n');
    symlinkSync(outside, join(linked, 'sales.plan.json'));
    expect(() => twoDatasetDashboard(linked).app.synth()).toThrow(`${linked} ${refused}`);
    expect(readdirSync(linked)).toEqual(['sales.plan.json']);
    expect(lstatSync(join(linked, 'sales.plan.json')).isSymbolicLink()).toBe(true);
    expect(readFileSync(outside, 'utf8')).toBe('outside\n');
    // A user's .gitignore with their own rules: not the bytes synth writes, so not cfq's, and never overwritten.
    const own = join(dir, 'gitignore-own');
    mkdirSync(own);
    writeFileSync(join(own, '.gitignore'), 'node_modules\n*\n');
    expect(() => twoDatasetDashboard(own).app.synth()).toThrow(`${own} ${refused}`);
    expect(readFileSync(join(own, '.gitignore'), 'utf8')).toBe('node_modules\n*\n');
    // `*` without the newline, and `*` with a carriage return, are not the bytes either.
    for (const [name, bytes] of [
      ['no-newline', '*'],
      ['crlf', '*\r\n'],
      ['blank-line', '*\n\n'],
    ] as const) {
      const odd = join(dir, `gitignore-${name}`);
      mkdirSync(odd);
      writeFileSync(join(odd, '.gitignore'), bytes);
      expect(() => twoDatasetDashboard(odd).app.synth()).toThrow(`${odd} ${refused}`);
      expect(readFileSync(join(odd, '.gitignore'), 'utf8')).toBe(bytes);
    }
  });
  it('refuses a manifest.json that does not parse as JSON with its own text, removing nothing and writing nothing', () => {
    const broken = join(dir, 'broken');
    const { app } = twoDatasetDashboard(broken);
    app.synth();
    const before = readdirSync(broken).sort();
    writeFileSync(join(broken, 'manifest.json'), '{ not json');
    const second = new QuickSightApp({ outdir: broken });
    new Folder(second, 'Only', { resourceId: 'Only' });
    // The text names the file and the remedy; the previous run's files, the broken manifest included, are exactly as they were.
    expect(() => second.synth()).toThrow(
      `${join(broken, 'manifest.json')} is not valid JSON; remove the directory's cfq files yourself or choose another outdir`,
    );
    expect(readdirSync(broken).sort()).toEqual(before);
    expect(readFileSync(join(broken, 'manifest.json'), 'utf8')).toBe('{ not json');
    expect(existsSync(join(broken, 'Only.cli-input.json'))).toBe(false);
  });
  // The text of a manifest that parses and is not a manifest of ours: its own, apart from the parse failure and from a directory with no manifest.
  const notRecognized = (directory: string) =>
    `${join(directory, 'manifest.json')} found but not recognized; remove the directory's cfq files yourself or choose another outdir`;
  it('refuses a manifest that parses but fails the reader with its OWN text before the first unlink: a symlink planted on the LAST named entry, a version other than 1, a name with a separator, and a manifest.json that is itself a link or a directory', () => {
    const linked = join(dir, 'linked');
    const { app } = twoDatasetDashboard(linked);
    const first = app.synth();
    // The link goes on the LAST named entry (the last resource's last file), so every earlier named entry is a regular file the
    // clearing would unlink: a reader that validated as it went would have removed them before reaching the link. Every entry is
    // validated BEFORE the first unlink, so nothing is gone, the clearing never unlinks through a link, and the manifest is refused.
    const entries = first.manifest.resources;
    const last = entries[entries.length - 1].files.permissionsCliInput as string;
    writeFileSync(join(linked, 'elsewhere.txt'), 'outside\n');
    unlinkSync(join(linked, last));
    symlinkSync(join(linked, 'elsewhere.txt'), join(linked, last));
    const before = readdirSync(linked).sort();
    const second = new QuickSightApp({ outdir: linked });
    new Folder(second, 'Only', { resourceId: 'Only' });
    expect(() => second.synth()).toThrow(
      `${linked}/${last} exists and is not a regular file; remove it yourself`,
    );
    expect(readdirSync(linked).sort()).toEqual(before);
    expect(readFileSync(join(linked, 'elsewhere.txt'), 'utf8')).toBe('outside\n');
    expect(lstatSync(join(linked, last)).isSymbolicLink()).toBe(true);
    for (const entry of entries.slice(0, -1)) {
      expect(existsSync(join(linked, entry.files.cliInput))).toBe(true);
    }
    // A manifest that is not version 1 (another tool's file by that name, or a hand edit) is not recognized either; a `files`
    // value with a separator fails the alphabet the same way.
    const versioned = join(dir, 'versioned');
    twoDatasetDashboard(versioned).app.synth();
    const manifest = JSON.parse(readFileSync(join(versioned, 'manifest.json'), 'utf8'));
    manifest.version = 2;
    writeFileSync(join(versioned, 'manifest.json'), JSON.stringify(manifest));
    const beforeVersioned = readdirSync(versioned).sort();
    const third = new QuickSightApp({ outdir: versioned });
    new Folder(third, 'Only', { resourceId: 'Only' });
    expect(() => third.synth()).toThrow(notRecognized(versioned));
    expect(readdirSync(versioned).sort()).toEqual(beforeVersioned);
    manifest.version = 1;
    manifest.resources[0].files = { ...manifest.resources[0].files, cliInput: '../outside.json' };
    writeFileSync(join(versioned, 'manifest.json'), JSON.stringify(manifest));
    expect(() => third.synth()).toThrow(notRecognized(versioned));
    expect(readdirSync(versioned).sort()).toEqual(beforeVersioned);
    // The manifest itself is looked at before it is read: a link at `manifest.json` is never followed, even to a valid manifest
    // that names a file in the directory, and nothing that manifest names is removed.
    const linkedManifest = join(dir, 'linked-manifest');
    mkdirSync(linkedManifest);
    writeFileSync(join(linkedManifest, 'victim.cli-input.json'), 'mine\n');
    const elsewhere = join(dir, 'valid-manifest.json');
    writeFileSync(
      elsewhere,
      JSON.stringify({
        version: 1,
        resources: [
          { files: { cliInput: 'victim.cli-input.json', template: 'victim.template.json' } },
        ],
      }),
    );
    symlinkSync(elsewhere, join(linkedManifest, 'manifest.json'));
    const fourth = new QuickSightApp({ outdir: linkedManifest });
    new Folder(fourth, 'Only', { resourceId: 'Only' });
    expect(() => fourth.synth()).toThrow(notRecognized(linkedManifest));
    expect(readFileSync(join(linkedManifest, 'victim.cli-input.json'), 'utf8')).toBe('mine\n');
    expect(lstatSync(join(linkedManifest, 'manifest.json')).isSymbolicLink()).toBe(true);
    // A directory named `manifest.json` is not valid JSON in any sense; it gets the not-recognized text too.
    const dirManifest = join(dir, 'dir-manifest');
    mkdirSync(join(dirManifest, 'manifest.json'), { recursive: true });
    const fifth = new QuickSightApp({ outdir: dirManifest });
    new Folder(fifth, 'Only', { resourceId: 'Only' });
    expect(() => fifth.synth()).toThrow(notRecognized(dirManifest));
    expect(readdirSync(dirManifest)).toEqual(['manifest.json']);
  });
  it('never unlinks a file outside the directory that a hand-edited `files` value names: `../x` is refused before the first unlink and the outside file survives', () => {
    const edited = join(dir, 'edited');
    twoDatasetDashboard(edited).app.synth();
    const outside = join(dir, 'x');
    writeFileSync(outside, 'outside\n');
    const manifest = JSON.parse(readFileSync(join(edited, 'manifest.json'), 'utf8'));
    manifest.resources[0].files = { ...manifest.resources[0].files, template: '../x' };
    writeFileSync(join(edited, 'manifest.json'), JSON.stringify(manifest));
    const before = readdirSync(edited).sort();
    const again = new QuickSightApp({ outdir: edited });
    new Folder(again, 'Only', { resourceId: 'Only' });
    expect(() => again.synth()).toThrow(notRecognized(edited));
    expect(readFileSync(outside, 'utf8')).toBe('outside\n');
    expect(readdirSync(edited).sort()).toEqual(before);
    // The consumer reader refuses the same manifest, so a plan or apply never opens the outside path either.
    expect(() => readAssemblyManifest(edited)).toThrow('found but not recognized');
  });
  // Shape failures of the manifest's `files` and `resources`: each is the same own text, nothing is removed and nothing is written.
  type FilesOf = { files: { [key: string]: string } };
  it.each<[string, (manifest: { resources: unknown }) => void]>([
    [
      'one name under two entries',
      (m) => {
        const r = m.resources as FilesOf[];
        r[1].files.cliInput = r[0].files.cliInput;
      },
    ],
    [
      'one name twice under one entry',
      (m) => {
        const r = m.resources as FilesOf[];
        r[0].files.template = r[0].files.cliInput;
      },
    ],
    [
      'the reserved name manifest.json',
      (m) => {
        const r = m.resources as FilesOf[];
        r[0].files.cliInput = 'manifest.json';
      },
    ],
    [
      'the reserved name .gitignore',
      (m) => {
        const r = m.resources as FilesOf[];
        r[0].files.template = '.gitignore';
      },
    ],
    // On a case-insensitive file system these spell the same files, so they are the same names here too.
    [
      'the reserved name manifest.json in capitals',
      (m) => {
        const r = m.resources as FilesOf[];
        r[0].files.cliInput = 'MANIFEST.JSON';
      },
    ],
    [
      'the reserved name .gitignore in capitals',
      (m) => {
        const r = m.resources as FilesOf[];
        r[0].files.template = '.GitIgnore';
      },
    ],
    [
      'one name under two entries, spelled in two cases',
      (m) => {
        const r = m.resources as FilesOf[];
        r[1].files.cliInput = r[0].files.cliInput.toUpperCase();
      },
    ],
    [
      'a resources member that is not an array',
      (m) => {
        m.resources = { 0: 'not an array' };
      },
    ],
  ])(
    'refuses a manifest with %s with the not-recognized text, removing nothing and writing nothing',
    (_name, corrupt) => {
      const outdir = join(dir, 'corrupt');
      twoDatasetDashboard(outdir).app.synth();
      const manifest = JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8'));
      corrupt(manifest);
      const tampered = JSON.stringify(manifest);
      writeFileSync(join(outdir, 'manifest.json'), tampered);
      const before = readdirSync(outdir).sort();
      const second = new QuickSightApp({ outdir });
      new Folder(second, 'Only', { resourceId: 'Only' });
      expect(() => second.synth()).toThrow(notRecognized(outdir));
      expect(readdirSync(outdir).sort()).toEqual(before);
      expect(readFileSync(join(outdir, 'manifest.json'), 'utf8')).toBe(tampered);
    },
  );
  it('an env-agnostic app writes { partition } alone as identity, leaves bound dataset placeholders in every file and still writes the datasets map cfq plan resolves them through', () => {
    const { app } = twoDatasetDashboard(join(dir, 'env'), undefined, {});
    const assembly = app.synth();
    const manifest = JSON.parse(readFileSync(join(assembly.directory, 'manifest.json'), 'utf8'));
    expect(manifest.identity).toEqual({ partition: 'aws' });
    expect(manifest.resources[4].datasets).toEqual({
      Orders: { resourceId: 'Orders' },
      Returns: { resourceId: 'Returns' },
    });
    expect(manifest.resources[4].dependsOn).toEqual(['Orders', 'Returns']);
    const cli = JSON.parse(
      readFileSync(join(assembly.directory, manifest.resources[4].files.cliInput), 'utf8'),
    );
    expect(cli.Definition.DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'Orders', DataSetArn: '${cfq:dataset:Orders}' },
      { Identifier: 'Returns', DataSetArn: '${cfq:dataset:Returns}' },
    ]);
    expect(cli.AwsAccountId).toBe('{{account}}');
    const template = JSON.parse(
      readFileSync(join(assembly.directory, manifest.resources[4].files.template), 'utf8'),
    );
    expect(
      template.Resources[logicalId('Sales')].Properties.Definition.DataSetIdentifierDeclarations[0]
        .DataSetArn,
    ).toBe('${cfq:dataset:Orders}');
  });
  it('keys the datasets map by the declaration identifier, binds a dataSet by its resourceId and a dataSetArn as given', () => {
    const app = new QuickSightApp({
      outdir: join(dir, 'map'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const orders = new DataSet(app, 'Orders', {
      resourceId: 'orders-prod',
      name: 'Orders',
      dataSource: source,
      table: { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    const ext = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    new Dashboard(app, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      dataSets: [
        { identifier: 'orders_v2', dataSet: orders },
        { identifier: 'ext', dataSetArn: ext },
      ],
    });
    const manifest = app.synth().manifest;
    const sales = manifest.resources.find(
      (r) => r.resourceId === 'Sales',
    ) as (typeof manifest.resources)[number];
    // The identifier is the declaration's: the stage-specific resourceId is one map value, never a definition key.
    expect(sales.datasets).toEqual({
      orders_v2: { resourceId: 'orders-prod' },
      ext: { dataSetArn: ext },
    });
    expect(sales.dependsOn).toEqual(['Orders']);
    const cli = JSON.parse(readFileSync(join(app.outdir, sales.files.cliInput), 'utf8'));
    expect(cli.Definition.DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'orders_v2', DataSetArn: orders.arn },
      { Identifier: 'ext', DataSetArn: ext },
    ]);
    expect(manifest.resources.find((r) => r.resourceId === 'orders-prod')?.outputColumns).toEqual([
      { name: 'amount', qsType: 'DECIMAL' },
    ]);
  });
  it('keeps a declaration identifier of __proto__ as an own key of the datasets map, in memory and in the file', () => {
    const app = new QuickSightApp({
      outdir: join(dir, 'proto'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const orders = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    new Dashboard(app, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      dataSets: [{ identifier: '__proto__', dataSet: orders }],
    });
    const assembly = app.synth();
    const entry = assembly.manifest.resources.find((r) => r.resourceId === 'Sales');
    // A plain object would take `datasets['__proto__'] = ...` as a prototype assignment and lose the binding.
    expect(Object.getOwnPropertyNames(entry?.datasets)).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(entry?.datasets)).toBeNull();
    expect(Object.getOwnPropertyDescriptor(entry?.datasets, '__proto__')?.value).toEqual({
      resourceId: 'Orders',
    });
    const written = JSON.parse(readFileSync(join(assembly.directory, 'manifest.json'), 'utf8'));
    const writtenEntry = written.resources.find(
      (r: { resourceId: string }) => r.resourceId === 'Sales',
    );
    expect(Object.getOwnPropertyNames(writtenEntry.datasets)).toEqual(['__proto__']);
    expect(Object.getOwnPropertyDescriptor(writtenEntry.datasets, '__proto__')?.value).toEqual({
      resourceId: 'Orders',
    });
  });
  it('keeps a bound parent whose SOURCE TABLE ID is __proto__ as an own key of the DataSet entry datasets map, in memory and in the file', () => {
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    // `__proto__` is outside the request schema's source table id pattern, so the standard engine refuses the body at synth (the
    // assertion below pins that); the manifest path under test is independent of the check, so this app runs no rules.
    const app = new QuickSightApp({
      outdir: join(dir, 'proto-parent'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
      rules: new RuleEngine([]),
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const parent = new DataSet(app, 'Parent', {
      resourceId: 'Parent',
      name: 'Parent',
      dataSource: source,
      table,
    });
    // `{ __proto__: ... }` in a literal sets the prototype; parsing the text gives the own key a real chain would carry.
    const parents = JSON.parse('{"__proto__":{}}') as { [sourceTableId: string]: ParentDataSet };
    Object.defineProperty(parents, '__proto__', {
      value: { dataSet: parent },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const run = jest
      .spyOn(DataPrepSimulator.prototype, 'run')
      .mockReturnValue({ schema: table.columns, findings: [] });
    try {
      const child = new DataSet(app, 'Child', {
        resourceId: 'Child',
        name: 'Child',
        dataSource: source,
        table,
        dataPrep: v3WithParents(parents),
      });
      // The standard engine refuses the id: the schema rule reports the map key at its own pointer.
      expect(
        RuleEngine.standard()
          .runDefinition(ResourceType.DATA_SET, 'Child', child.toDefinition())
          .filter((f) => f.path === '/DataPrepConfiguration/SourceTableMap/__proto__')
          .map((f) => f.ruleId),
      ).toContain('CFQ-SCHEMA-001');
      const assembly = app.synth();
      const entry = assembly.manifest.resources.find((r) => r.resourceId === 'Child');
      // A plain object would take `datasets['__proto__'] = ...` as a prototype assignment and lose the binding.
      expect(Object.getOwnPropertyNames(entry?.datasets)).toEqual(['__proto__']);
      expect(Object.getPrototypeOf(entry?.datasets)).toBeNull();
      expect(Object.getOwnPropertyDescriptor(entry?.datasets, '__proto__')?.value).toEqual({
        resourceId: 'Parent',
      });
      const written = JSON.parse(readFileSync(join(assembly.directory, 'manifest.json'), 'utf8'));
      const writtenEntry = written.resources.find(
        (r: { resourceId: string }) => r.resourceId === 'Child',
      );
      expect(Object.getOwnPropertyNames(writtenEntry.datasets)).toEqual(['__proto__']);
    } finally {
      run.mockRestore();
    }
  });
  it('writes outputColumns on a DataSet entry only when schemaForRules() is defined: a DataSet whose columns are UNKNOWN gets no member, ABSENT, never []', () => {
    // The standard engine runs here. A DataSet whose schemaForRules() is undefined is one whose raw physical table this
    // package does not read (a saaSTable); the dataset rules refuse such a body at synth for their own reasons, and a custom
    // SQL table without columns is refused at construction, so the unknown case is given to the manifest through the one
    // read it makes, schemaForRules() on the construct, on an otherwise ordinary dataset. The column rules read the same
    // undefined as "unknown" and emit nothing for it.
    const app = new QuickSightApp({
      outdir: join(dir, 'unknown'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const raw = new DataSet(app, 'Raw', {
      resourceId: 'Raw',
      name: 'Raw',
      dataSource: source,
      table: { name: 'q', columns: [{ name: 'n', qsType: QsType.INTEGER }] },
    });
    new DataSet(app, 'Known', {
      resourceId: 'Known',
      name: 'Known',
      dataSource: source,
      table: { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    const unknown = jest.spyOn(raw, 'schemaForRules').mockReturnValue(undefined);
    try {
      const assembly = app.synth();
      expect(unknown).toHaveBeenCalled();
      // Absent in the returned manifest and in the file a reader opens: the manifest tells unknown from no columns as synth does.
      const written = JSON.parse(
        readFileSync(join(assembly.directory, 'manifest.json'), 'utf8'),
      ) as {
        resources: Array<{ resourceId: string; outputColumns?: unknown }>;
      };
      for (const entries of [assembly.manifest.resources, written.resources]) {
        expect(entries.find((r) => r.resourceId === 'Raw')).not.toHaveProperty('outputColumns');
        expect(entries.find((r) => r.resourceId === 'Known')?.outputColumns).toEqual([
          { name: 'amount', qsType: 'DECIMAL' },
        ]);
      }
    } finally {
      unknown.mockRestore();
    }
  });
  // The targets live in a second app; every construct below is built in the first and names one of them. One table entry per
  // concrete class that has an edge; DataSource and Theme have no edge and are covered by the every-class walk below.
  const foreignTable = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
  const foreignMeta: Omit<DatasetMetadata, 'datasetArn'> = {
    datasetName: 'Orders',
    columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
  };
  const other = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
  const otherSource = new DataSource(other, 'Warehouse', {
    resourceId: 'Warehouse',
    name: 'Warehouse',
    typeProp: 'REDSHIFT',
  });
  const otherOrders = new DataSet(other, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: otherSource,
    table: foreignTable,
  });
  const otherFolder = new Folder(other, 'Parent', { resourceId: 'Parent' });
  it.each<[string, (app: QuickSightApp, source: DataSource) => unknown, string]>([
    [
      'DataSet (a bound v3 parent)',
      (app, source) =>
        new DataSet(app, 'Child', {
          resourceId: 'Child',
          name: 'Child',
          dataSource: source,
          table: foreignTable,
          dataPrep: v3WithParents({ 'orders-parent': { dataSet: otherOrders } }),
        }),
      'Child: depends on Orders, which belongs to a different QuickSightApp',
    ],
    [
      'Dashboard (a dataSet: declaration)',
      (app) =>
        new Dashboard(app, 'Sales', {
          resourceId: 'Sales',
          name: 'Sales',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          dataSets: [{ identifier: 'Orders', dataSet: otherOrders }],
        }),
      'Sales: depends on Orders, which belongs to a different QuickSightApp',
    ],
    [
      'Analysis (a dataSet: declaration)',
      (app) =>
        new Analysis(app, 'Explore', {
          resourceId: 'Explore',
          name: 'Explore',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          dataSets: [{ identifier: 'Orders', dataSet: otherOrders }],
        }),
      'Explore: depends on Orders, which belongs to a different QuickSightApp',
    ],
    [
      'Topic (a TopicDataSet.dataSet)',
      (app) =>
        new Topic(app, 'Ask', {
          resourceId: 'Ask',
          name: 'Ask',
          dataSets: [{ dataSet: otherOrders, metadata: foreignMeta as DatasetMetadata }],
        }),
      'Ask: depends on Orders, which belongs to a different QuickSightApp',
    ],
    [
      'TopicV2 (a TopicV2DataSet.dataSet)',
      (app) =>
        new TopicV2(app, 'AskV2', {
          resourceId: 'AskV2',
          name: 'AskV2',
          dataSets: [{ dataSet: otherOrders }],
        }),
      'AskV2: depends on Orders, which belongs to a different QuickSightApp',
    ],
    [
      'Folder (a parentFolder)',
      (app) => new Folder(app, 'Q1', { resourceId: 'Q1', name: 'Q1', parentFolder: otherFolder }),
      'Q1: depends on Parent, which belongs to a different QuickSightApp',
    ],
    [
      'RefreshSchedule (a dataSet)',
      (app) =>
        new RefreshSchedule(app, 'Daily', {
          resourceId: 'Daily',
          dataSet: otherOrders,
          refreshType: 'FULL_REFRESH',
          interval: 'DAILY',
          timeOfTheDay: '14:00',
        }),
      'Daily: depends on Orders, which belongs to a different QuickSightApp',
    ],
  ])(
    '%s: a reference into a second QuickSightApp is refused at construction with the one full text, the constructor ending with the same-app check',
    (_name, build, text) => {
      const app = new QuickSightApp({
        outdir: join(dir, 'foreign'),
        awsAccountId: '123456789012',
        region: 'us-east-1',
      });
      const source = new DataSource(app, 'Warehouse', {
        resourceId: 'Warehouse',
        name: 'Warehouse',
        typeProp: 'REDSHIFT',
      });
      // The text names this resource's construct path and the foreign one's; a plain Error, thrown by the constructor's last statement.
      expect(() => build(app, source)).toThrow(text);
    },
  );
  it("every concrete class of the package ends its constructor with _assertSameAppOrRefuse(), DataSource and Theme included, and dependencies() is each class's referencedResources() override and nothing else", () => {
    const table = { name: 't', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
    const meta: Omit<DatasetMetadata, 'datasetArn'> = {
      datasetName: 'Orders',
      columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
    };
    // The protected member is reached through the prototype; the spy counts one call per construction and lets the real check run.
    const spy = jest.spyOn(
      QuickSightResource.prototype as unknown as { _assertSameAppOrRefuse(): void },
      '_assertSameAppOrRefuse',
    );
    try {
      const app = new QuickSightApp({
        outdir: join(dir, 'every'),
        awsAccountId: '123456789012',
        region: 'us-east-1',
      });
      type Concrete = abstract new (...args: never[]) => QuickSightResource;
      const builds: Array<[Concrete, () => QuickSightResource]> = [
        [
          DataSource,
          () =>
            new DataSource(app, 'Warehouse', {
              resourceId: 'Warehouse',
              name: 'Warehouse',
              typeProp: 'REDSHIFT',
            }),
        ],
        [
          DataSet,
          () =>
            new DataSet(app, 'Orders', {
              resourceId: 'Orders',
              name: 'Orders',
              dataSource: app.node.findChild('Warehouse') as DataSource,
              table,
            }),
        ],
        [
          Analysis,
          () =>
            new Analysis(app, 'Explore', {
              resourceId: 'Explore',
              name: 'Explore',
              definition: { sheets: [], dataSetIdentifierDeclarations: [] },
              dataSets: [
                { identifier: 'Orders', dataSet: app.node.findChild('Orders') as DataSet },
              ],
            }),
        ],
        [
          Dashboard,
          () =>
            new Dashboard(app, 'Sales', {
              resourceId: 'Sales',
              name: 'Sales',
              definition: { sheets: [], dataSetIdentifierDeclarations: [] },
              dataSets: [
                { identifier: 'Orders', dataSet: app.node.findChild('Orders') as DataSet },
              ],
            }),
        ],
        [Theme, () => new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' })],
        [
          Topic,
          () =>
            new Topic(app, 'Ask', {
              resourceId: 'Ask',
              name: 'Ask',
              dataSets: [
                {
                  dataSet: app.node.findChild('Orders') as DataSet,
                  metadata: meta as DatasetMetadata,
                },
              ],
            }),
        ],
        [Folder, () => new Folder(app, 'Reports', { resourceId: 'Reports' })],
        [
          RefreshSchedule,
          () =>
            new RefreshSchedule(app, 'Daily', {
              resourceId: 'Daily',
              dataSet: app.node.findChild('Orders') as DataSet,
              refreshType: 'FULL_REFRESH',
              interval: 'DAILY',
              timeOfTheDay: '14:00',
            }),
        ],
        [
          TopicV2,
          () =>
            new TopicV2(app, 'AskV2', {
              resourceId: 'AskV2',
              name: 'AskV2',
              dataSets: [{ dataSet: app.node.findChild('Orders') as DataSet }],
            }),
        ],
        [
          Space,
          () =>
            new Space(app, 'Hub', {
              resourceId: 'Hub',
              name: 'Hub',
              resources: [
                { resourceType: 'DATA_SET', resource: app.node.findChild('Orders') as DataSet },
              ],
            }),
        ],
        [
          Flow,
          () =>
            new Flow(app, 'Onboarding', {
              resourceId: 'onboarding',
              name: 'Onboarding',
              flowDefinition: {},
            }),
        ],
      ];
      const builtTypes: string[] = [];
      for (const [cls, build] of builds) {
        const before = spy.mock.calls.length;
        const built = build();
        builtTypes.push(built.resourceType);
        // Exactly one call from the constructor, on this instance (a second would mean a base and a subclass both calling it).
        expect(spy.mock.calls.length - before).toBe(1);
        expect(spy.mock.instances[before]).toBe(built);
        expect(built).toBeInstanceOf(cls);
        // dependencies() is referencedResources(), read here through the protected member, and nothing else; DataSource and
        // Theme override nothing, so the base's [] is read for them.
        const edges = (
          built as unknown as { referencedResources(): QuickSightResource[] }
        ).referencedResources();
        expect(built.dependencies()).toEqual([...new Set(edges)]);
      }
      // One build per resource type, told by the enum itself: a twelfth type fails here until a build for it is added, where a
      // length alone would pass with two builds of one type and no build of another.
      expect(new Set(builtTypes)).toEqual(new Set(Object.values(ResourceType)));
      expect(builtTypes).toHaveLength(Object.values(ResourceType).length);
    } finally {
      spy.mockRestore();
    }
  });
  it('a user subclass whose constructor skips the same-app check is accepted at construction and refused at synth with the same text, before anything is written', () => {
    // A direct subclass of the base never makes the check in its constructor; dependencies(), which synth reads for every
    // resource, runs it on every read and judges referencedResources(), so the foreign edge is caught there.
    class Skips extends QuickSightResource {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly target: QuickSightResource,
      ) {
        super(scope, id, ResourceType.THEME, props);
      }
      public toDefinition(): { [key: string]: unknown } {
        return { Name: 'skips' };
      }
      protected arnKind(): string {
        return 'theme';
      }
      protected idFieldName(): string {
        return 'ThemeId';
      }
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'skips' };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return { Name: 'skips' };
      }
      protected referencedResources(): QuickSightResource[] {
        return [this.target];
      }
    }
    const other = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
    const otherFolder = new Folder(other, 'Parent', { resourceId: 'Parent' });
    const app = new QuickSightApp({
      outdir: join(dir, 'skips'),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    expect(() => new Skips(app, 'Skips', { resourceId: 'Skips' }, otherFolder)).not.toThrow();
    expect(() => app.synth()).toThrow(
      'Skips: depends on Parent, which belongs to a different QuickSightApp',
    );
    expect(existsSync(join(dir, 'skips'))).toBe(false);
  });
  describe('a DATA_SOURCE resource that is not this package DataSource (a second loaded copy, or a subclass of the base)', () => {
    // The base constructor is protected, so a subclass can claim the type; it has no `_synthFindings`, so none of the synth-only
    // CFQ-DATASOURCE checks could run on it. Synth refuses it by name instead of writing an unchecked create request.
    class ForeignDataSource extends QuickSightResource {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly severity: RuleSeverity,
      ) {
        super(scope, id, ResourceType.DATA_SOURCE, props);
      }
      public validate(): RuleFinding[] {
        return [
          {
            ruleId: 'FOREIGN-001',
            severity: this.severity,
            path: this.node.path,
            message: 'the foreign data source says so',
          },
        ];
      }
      public toDefinition(): { [key: string]: unknown } {
        return { Name: 'foreign' };
      }
      protected arnKind(): string {
        return 'datasource';
      }
      protected idFieldName(): string {
        return 'DataSourceId';
      }
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'foreign' };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return { Name: 'foreign' };
      }
      protected referencedResources(): QuickSightResource[] {
        return [];
      }
    }
    it('is refused by name at synth, whatever its own validate() says, and nothing is written', () => {
      const outdir = join(dir, 'foreign-warning');
      const app = new QuickSightApp({ outdir, awsAccountId: '123456789012', region: 'us-east-1' });
      const foreign = new ForeignDataSource(
        app,
        'Foreign',
        { resourceId: 'Foreign' },
        RuleSeverity.WARNING,
      );
      expect((foreign as unknown as { _synthFindings?: unknown })._synthFindings).toBeUndefined();
      expect(() => app.synth()).toThrow(
        "Foreign: claims DataSource but is not this package's DataSource",
      );
      expect(existsSync(outdir)).toBe(false);
    });
    it('is refused by name even when its own validate() reports an error, not by a ValidationError or a TypeError', () => {
      const outdir = join(dir, 'foreign-error');
      const app = new QuickSightApp({ outdir, awsAccountId: '123456789012', region: 'us-east-1' });
      new ForeignDataSource(app, 'Foreign', { resourceId: 'Foreign' }, RuleSeverity.ERROR);
      let caught: unknown;
      try {
        app.synth();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(ValidationError);
      expect((caught as Error).message).toBe(
        "Foreign: claims DataSource but is not this package's DataSource",
      );
      expect(existsSync(outdir)).toBe(false);
    });
    it('control: this package DataSource still takes its synth-only checks (two folder arns are CFQ-DATASOURCE-001)', () => {
      const outdir = join(dir, 'foreign-control');
      const app = new QuickSightApp({ outdir, awsAccountId: '123456789012', region: 'us-east-1' });
      new DataSource(app, 'Real', {
        resourceId: 'Real',
        name: 'Real',
        typeProp: 'REDSHIFT',
        folderArns: [
          'arn:aws:quicksight:us-east-1:123456789012:folder/one',
          'arn:aws:quicksight:us-east-1:123456789012:folder/two',
        ],
      });
      let caught: unknown;
      try {
        app.synth();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ValidationError);
      expect((caught as ValidationError).findings.map((f) => f.ruleId)).toEqual([
        DataSource.FOLDER_LIMIT_RULE_ID,
      ]);
      expect(existsSync(outdir)).toBe(false);
    });
  });
  describe('a SPACE resource that is not this package Space (a second loaded copy, or a subclass of the base)', () => {
    // The base constructor is protected, so a subclass can claim the type; it has no `_inAppArnRefusal`, which synth() asks of
    // every SPACE for the in-app arn pass. Synth refuses it by name, as it refuses a foreign DataSource, and does not fail on the
    // call with a bare TypeError.
    class ForeignSpace extends QuickSightResource {
      constructor(
        scope: Construct,
        id: string,
        props: QuickSightResourceProps,
        private readonly severity: RuleSeverity,
      ) {
        super(scope, id, ResourceType.SPACE, props);
      }
      public validate(): RuleFinding[] {
        return [
          {
            ruleId: 'FOREIGN-002',
            severity: this.severity,
            path: this.node.path,
            message: 'the foreign space says so',
          },
        ];
      }
      public toDefinition(): { [key: string]: unknown } {
        return { Name: 'foreign' };
      }
      protected arnKind(): string {
        return 'space';
      }
      protected idFieldName(): string {
        return 'SpaceId';
      }
      protected requestBody(): { [key: string]: unknown } {
        return { Name: 'foreign' };
      }
      protected cfnProperties(): { [key: string]: unknown } {
        return { Name: 'foreign' };
      }
      protected referencedResources(): QuickSightResource[] {
        return [];
      }
    }
    it('is refused by name at synth, whatever its own validate() says, and nothing is written', () => {
      const outdir = join(dir, 'foreign-space-warning');
      const app = new QuickSightApp({ outdir, awsAccountId: '123456789012', region: 'us-east-1' });
      const foreign = new ForeignSpace(
        app,
        'Foreign',
        { resourceId: 'Foreign' },
        RuleSeverity.WARNING,
      );
      expect(
        (foreign as unknown as { _inAppArnRefusal?: unknown })._inAppArnRefusal,
      ).toBeUndefined();
      expect(() => app.synth()).toThrow("Foreign: claims Space but is not this package's Space");
      expect(existsSync(outdir)).toBe(false);
    });
    it('is refused by name even when its own validate() reports an error, not by a ValidationError or a TypeError', () => {
      const outdir = join(dir, 'foreign-space-error');
      const app = new QuickSightApp({ outdir, awsAccountId: '123456789012', region: 'us-east-1' });
      new ForeignSpace(app, 'Foreign', { resourceId: 'Foreign' }, RuleSeverity.ERROR);
      let caught: unknown;
      try {
        app.synth();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(ValidationError);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toBe(
        "Foreign: claims Space but is not this package's Space",
      );
      expect(existsSync(outdir)).toBe(false);
    });
    it('control: this package Space still takes its in-app arn check at synth (a hand-written topic arn of a topic built after it is InAppDataSetArnError)', () => {
      const outdir = join(dir, 'foreign-space-control');
      const app = new QuickSightApp({ outdir, awsAccountId: '123456789012', region: 'us-east-1' });
      new Space(app, 'Real', {
        resourceId: 'Real',
        name: 'Real',
        resources: [
          {
            resourceType: 'TOPIC',
            resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:topic/late',
          },
        ],
      });
      new TopicV2(app, 'Late', { resourceId: 'late', name: 'Late' });
      let caught: unknown;
      try {
        app.synth();
      } catch (error) {
        caught = error;
      }
      expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
      expect((caught as Error).message).toBe(
        'Real resources[0].resourceArn: use `resource:` for an in-app Topic',
      );
      expect(existsSync(outdir)).toBe(false);
    });
  });
  describe('the reader of a finished assembly', () => {
    it('reads a finished synth, which carries complete: true, and a finished synth of an app with no resources too', () => {
      const outdir = join(dir, 'reader-finished');
      const { app } = twoDatasetDashboard(outdir);
      const written = app.synth();
      expect(JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8')).complete).toBe(true);
      expect(readAssemblyManifest(outdir).resources).toHaveLength(
        written.manifest.resources.length,
      );
      const emptyDir = join(dir, 'reader-empty-app');
      new QuickSightApp({ outdir: emptyDir }).synth();
      expect(JSON.parse(readFileSync(join(emptyDir, 'manifest.json'), 'utf8')).complete).toBe(true);
      expect(readAssemblyManifest(emptyDir).resources).toEqual([]);
    });
    it('refuses the interim manifest a crashed run leaves, which differs from a finished empty synth only by complete: false', () => {
      const outdir = join(dir, 'reader-crashed');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fs = require('node:fs') as typeof import('node:fs');
      const real = fs.renameSync;
      const spy = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (String(to).endsWith('Only.cli-input.json')) {
          throw new Error('simulated death on the first resource file');
        }
        return real(from, to);
      });
      try {
        const crashed = new QuickSightApp({ outdir });
        new Folder(crashed, 'Only', { resourceId: 'Only' });
        expect(() => crashed.synth()).toThrow('simulated death');
      } finally {
        spy.mockRestore();
      }
      const interim = JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf8'));
      expect(interim.resources).toEqual([]);
      expect(interim.complete).toBe(false);
      expect(() => readAssemblyManifest(outdir)).toThrow(
        `${outdir} holds an unfinished assembly: the previous synth did not finish; run synth again`,
      );
    });
    it('refuses the directory of a re-synth that dies after it has removed the first file of the previous run, and the next synth finishes it', () => {
      const outdir = join(dir, 'reader-died-clearing');
      const { app } = twoDatasetDashboard(outdir);
      const first = app.synth();
      const named = first.manifest.resources.flatMap((r) => Object.values(r.files));
      expect(named.length).toBeGreaterThan(2);
      const previousManifest = readFileSync(join(outdir, 'manifest.json'), 'utf8');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fs = require('node:fs') as typeof import('node:fs');
      const real = fs.unlinkSync;
      let calls = 0;
      const spy = jest.spyOn(fs, 'unlinkSync').mockImplementation(((path: string) => {
        calls += 1;
        if (calls === 2) {
          throw new Error('simulated death on the second file');
        }
        return real(path);
      }) as never);
      try {
        const second = new QuickSightApp({ outdir });
        new Folder(second, 'Only', { resourceId: 'Only' });
        expect(() => second.synth()).toThrow('simulated death');
      } finally {
        spy.mockRestore();
      }
      // One file of the previous run is gone and the previous manifest still says complete: it must not read as a finished run.
      expect(named.filter((name) => !existsSync(join(outdir, name)))).toHaveLength(1);
      expect(readFileSync(join(outdir, 'manifest.json'), 'utf8')).toBe(previousManifest);
      expect(existsSync(join(outdir, '.cfq-pending.json'))).toBe(true);
      expect(() => readAssemblyManifest(outdir)).toThrow(
        `${outdir} holds an unfinished assembly: the previous synth did not finish; run synth again`,
      );
      // The sidecar names the previous run's files as well as the new run's, so the next synth removes every orphan.
      const pending: string[] = JSON.parse(
        readFileSync(join(outdir, '.cfq-pending.json'), 'utf8'),
      ).pending;
      expect(pending).toEqual(expect.arrayContaining([...named, 'Only.cli-input.json']));
      const next = new QuickSightApp({ outdir });
      new Folder(next, 'Only', { resourceId: 'Only' });
      next.synth();
      expect(readAssemblyManifest(outdir).resources.map((r) => r.resourceId)).toEqual(['Only']);
      expect(readdirSync(outdir).sort()).toEqual([
        '.gitignore',
        'Only.cli-input.json',
        'Only.template.json',
        'manifest.json',
        'manifest.run.json',
      ]);
    });
    it('reads a manifest written before the member existed, and refuses one whose complete is not a boolean, one that is a link and a missing one', () => {
      const outdir = join(dir, 'reader-shapes');
      mkdirSync(outdir);
      const manifestPath = join(outdir, 'manifest.json');
      writeFileSync(manifestPath, JSON.stringify({ version: 1, resources: [] }));
      expect(readAssemblyManifest(outdir).resources).toEqual([]);
      writeFileSync(manifestPath, JSON.stringify({ version: 1, resources: [], complete: 'yes' }));
      expect(() => readAssemblyManifest(outdir)).toThrow('found but not recognized');
      unlinkSync(manifestPath);
      expect(() => readAssemblyManifest(outdir)).toThrow('found but not recognized');
      const target = join(dir, 'reader-link-target.json');
      writeFileSync(target, JSON.stringify({ version: 1, resources: [], complete: true }));
      symlinkSync(target, manifestPath);
      expect(() => readAssemblyManifest(outdir)).toThrow('found but not recognized');
    });
    it('is a function on the assembly subpath, the same one, and is not on the package root', () => {
      expect(typeof readAssemblyManifest).toBe('function');
      expect(readAssemblyManifest).toBe(readAssemblyManifestFromLeaf);
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const subpath = require('../../src/assembly') as { [key: string]: unknown };
      expect(typeof subpath.readAssemblyManifest).toBe('function');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const root = require('../../src') as { [key: string]: unknown };
      expect(root.readAssemblyManifest).toBeUndefined();
    });
    it('refuses the interim manifest of a run that left no sidecar, and reads a finished one with plain file names', () => {
      const outdir = join(dir, 'reader-interim-no-sidecar');
      mkdirSync(outdir);
      const manifestPath = join(outdir, 'manifest.json');
      writeFileSync(manifestPath, JSON.stringify({ version: 1, resources: [], complete: false }));
      expect(() => readAssemblyManifest(outdir)).toThrow(
        `${outdir} holds an unfinished assembly: the previous synth did not finish; run synth again`,
      );
      const finished = {
        version: 1,
        complete: true,
        resources: [
          {
            resourceId: 'A',
            files: { cliInput: 'A.cli-input.json', template: 'A.template.json' },
          },
        ],
      };
      writeFileSync(manifestPath, JSON.stringify(finished));
      expect(readAssemblyManifest(outdir).resources.map((r) => r.resourceId)).toEqual(['A']);
    });
    it.each([
      ['a reserved file', { cliInput: 'manifest.json' }],
      ['the reserved file in another case', { cliInput: 'Manifest.JSON' }],
      ['the sidecar', { cliInput: '.cfq-pending.json' }],
      ['the gitignore', { cliInput: '.gitignore' }],
      ['a path with a separator', { cliInput: 'sub/A.cli-input.json' }],
      ['a parent path', { cliInput: '../A.cli-input.json' }],
      ['a dot name', { cliInput: '..' }],
      ['a name outside the alphabet', { cliInput: 'A cli input.json' }],
      ['a name that is not a string', { cliInput: 7 }],
      ['one name twice under one entry', { cliInput: 'A.json', template: 'A.json' }],
      ['one name in two cases', { cliInput: 'A.json', template: 'a.JSON' }],
    ])('refuses a hand-edited manifest that names %s, by the manifest path', (_what, files) => {
      const outdir = join(dir, 'reader-hand-edited');
      mkdirSync(outdir);
      const manifestPath = join(outdir, 'manifest.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({ version: 1, complete: true, resources: [{ resourceId: 'A', files }] }),
      );
      expect(() => readAssemblyManifest(outdir)).toThrow(
        `${manifestPath} found but not recognized`,
      );
    });
    it('refuses one name under two entries and an entry with no files object', () => {
      const outdir = join(dir, 'reader-two-entries');
      mkdirSync(outdir);
      const manifestPath = join(outdir, 'manifest.json');
      const write = (resources: unknown[]): void =>
        writeFileSync(manifestPath, JSON.stringify({ version: 1, complete: true, resources }));
      write([
        { resourceId: 'A', files: { cliInput: 'Shared.json' } },
        { resourceId: 'B', files: { cliInput: 'Shared.json' } },
      ]);
      expect(() => readAssemblyManifest(outdir)).toThrow('found but not recognized');
      write([{ resourceId: 'A' }]);
      expect(() => readAssemblyManifest(outdir)).toThrow('found but not recognized');
      write([{ resourceId: 'A', files: ['A.json'] }]);
      expect(() => readAssemblyManifest(outdir)).toThrow('found but not recognized');
    });
  });
});
