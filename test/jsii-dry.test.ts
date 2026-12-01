// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as ts from 'typescript'; // a root devDependency; its readConfigFile admits projen's leading `//` comment line in tsconfig files

interface Options {
  readonly target?: string;
  readonly lib?: string[];
}

/** True when two compiler-option objects both declare `target` and `lib` and agree on them. */
const sameTargetAndLib = (a: Options, b: Options): boolean =>
  a.target !== undefined &&
  a.lib !== undefined &&
  a.target === b.target &&
  JSON.stringify(a.lib) === JSON.stringify(b.lib);

const dry = join(__dirname, '..', 'tools', 'jsii-dry');
const read = (name: string): string => readFileSync(join(dry, name), 'utf8');

interface PackageJson {
  readonly name: string;
  readonly private?: boolean;
  readonly scripts: Record<string, string>;
  readonly peerDependencies: Record<string, string>;
  readonly devDependencies: Record<string, string>;
  readonly jsii: { readonly targets: Record<string, unknown> };
}

const committedFiles = [
  'package.json',
  'tsconfig.jsii.json',
  'yarn.lock',
  'README.md',
  'src/index.ts',
  'src/errors.ts',
  'jsii-run1.log',
  'jsii-run2.log',
  'jsii-run3.log',
];

describe('tools/jsii-dry', () => {
  test.each(committedFiles)('%s is committed', (name) => {
    expect(existsSync(join(dry, name))).toBe(true);
  });

  test('the committed-files list names the tsconfig that package.json points jsii at', () => {
    const pkg = JSON.parse(read('package.json')) as { jsii: { tsconfig: string } };
    expect(committedFiles).toContain(pkg.jsii.tsconfig);
  });

  test('is the @cfq/dry stub with the python target, the constructs peer and the pinned devDependency', () => {
    const pkg = JSON.parse(read('package.json')) as PackageJson;
    expect(pkg.name).toBe('@cfq/dry');
    expect(Object.keys(pkg.jsii.targets)).toEqual(['python']);
    expect(pkg.peerDependencies.constructs).toBe('^10.5.0');
    expect(pkg.devDependencies.constructs).toBe('10.5.0');
    expect(pkg.devDependencies.jsii).toBe('~5.9.0');
  });

  test('the stub is private and its build is warning-strict, as CI and the README run it', () => {
    const pkg = JSON.parse(read('package.json')) as PackageJson;
    expect(pkg.private).toBe(true);
    expect(pkg.scripts.build).toBe('jsii --fail-on-warnings');
  });

  test('LabelInjector spells its first parameter columnNames, as @cfq/core does', () => {
    const index = read('src/index.ts');
    const constructorLine = index
      .split('\n')
      .find((line) => line.includes('{ void columnNames; void outputColumns; }'));
    expect(constructorLine).toBeDefined();
    expect(constructorLine).toContain('columnNames:');
    expect(constructorLine).not.toContain('(map:');
    expect(index).not.toContain('labelMap');
    const core = readFileSync(
      join(__dirname, '..', 'packages', 'core', 'src', 'builders', 'label-injector.ts'),
      'utf8',
    );
    expect(core).toContain('readonly columnNames: Record<string, Record<string, string>>');
  });

  test('run 3 prints the target and lib the compile used', () => {
    expect(read('jsii-run3.log')).toContain('ES2022 ["es2022"]');
  });

  test('the stub compiles with the target and lib packages/core uses', () => {
    const options = (file: string): Options => {
      const parsed = ts.readConfigFile(file, ts.sys.readFile);
      expect(parsed.error).toBeUndefined();
      const config = parsed.config as { compilerOptions: Options };
      return config.compilerOptions;
    };
    const stub = options(join(dry, 'tsconfig.jsii.json'));
    const core = options(join(__dirname, '..', 'packages', 'core', 'tsconfig.json'));
    expect(stub.target).toBeDefined();
    expect(stub.lib).toBeDefined();
    expect(core.target).toBeDefined();
    expect(core.lib).toBeDefined();
    expect(sameTargetAndLib(stub, core)).toBe(true);
    // The comparison is not vacuous: a diverging pair is told apart, and two objects that both lack
    // `target` and `lib` are not "the same".
    expect(sameTargetAndLib({}, {})).toBe(false);
    const base = { target: 'ES2022', lib: ['es2022'] };
    expect(sameTargetAndLib(base, { target: 'ES2022', lib: ['es2022', 'dom'] })).toBe(false);
    expect(sameTargetAndLib(base, { target: 'ES2021', lib: ['es2022'] })).toBe(false);
  });

  test('runs 2 and 3 recorded zero errors and zero warnings; run 1 recorded the error classes and build members', () => {
    expect(read('jsii-run2.log')).toContain('Errors: 0 | Warnings: 0');
    // Run 3 is the compile of the committed stub.
    expect(read('jsii-run3.log')).toContain('Errors: 0 | Warnings: 0');
    const run1 = read('jsii-run1.log');
    expect(run1).toContain('JSII3001');
    expect(run1).toContain('JSII5016');
  });

  test('the stub never exports its error classes from the index', () => {
    expect(read('src/index.ts')).not.toMatch(/export \* from '\.\/errors'/);
    expect(read('src/errors.ts')).toContain('extends Error');
  });

  test('README names the re-run command that runs from the repository root', () => {
    // The command runs from the repository root (`yarn --cwd tools/jsii-dry`, because the stub is
    // not a workspace), and the stub's README spells it that way.
    const command =
      'yarn --cwd tools/jsii-dry install --frozen-lockfile && yarn --cwd tools/jsii-dry jsii --fail-on-warnings';
    expect(read('README.md')).toContain(`\`${command}\``);
  });

  test('the stub carries the declarations that keep it in step with core', () => {
    // A stub left behind compiles green and proves nothing. The members checked below pin that it
    // declares what core declares.
    const index = read('src/index.ts');
    expect(index).toContain('ManifestDataSetBinding');
    expect(index).not.toContain('datasetIds');
    // `stepId` was removed from ImportStepInput alone; `destination(stepId)` keeps its parameter
    // name, so the assertion is scoped to that one declaration.
    expect(index).not.toMatch(/interface ImportStepInput[^}]*stepId/s);
    expect(index).toContain('aggregationClass');
    expect(index).toContain('namespaceName');
    expect(index).toContain('toDashboards');
    expect(index).toContain('compactJson');
    expect(index).toContain('deriveIdForKey');
    expect(index).toContain('enum AggregationClass');
    expect(index).toContain('boundDatasetIdentifiers');
    expect(index).toContain('ResolvedDataSetDeclaration');
    expect(index).toContain('mainColumns');
    expect(index).toContain('colorDataValues');
    expect(index).toContain('interface RuleDocRow');
    expect(index).toContain('DATAPREP_RULE_ROWS');
    // The two remaining enum members are spelled out, and the jsii-visible members that other
    // packages had carried as their own are declared here.
    expect(index).toContain("SCALAR = 'scalar'");
    expect(index).toContain('formulaName: string');
    expect(index).toContain('interface VisualPlacement');
    expect(index).toContain('placement?: VisualPlacement');
    expect(index).toContain('clone(): DatasetDefinition');
    expect(index).toContain('SHEET_ID');
    // LabelInjector's second parameter is required (an earlier revision had it optional).
    expect(index).toContain('outputColumns: { [datasetId: string]: string[] }');
    expect(index).not.toContain('outputColumns?: { [datasetId: string]: string[] }');
    // requireWellColumn takes two optional trailing parameters after its first two.
    expect(index).toContain(
      'requireWellColumn(role: string, name: string, title?: string, hint?: string)',
    );
    expect(index).not.toContain('requireWellColumn(role: string, name: string)');
    // The struct member keeps its optional spelling, `readonly kind?: string`; the
    // `string | undefined` type is the constructor parameter's alone.
    expect(index).toMatch(/interface DataPrepRefusal \{[^}]*readonly kind\?: string/s);
    expect(index).not.toMatch(/interface DataPrepRefusal \{[^}]*kind: string \|/s);
    // The foreign-app check is a protected member every concrete constructor calls last. It judges
    // referencedResources(), a protected jsii-visible member beside it and a NORMAL override (the
    // base returns [] and a subclass spreads super's list; no private per-class edge list exists
    // anywhere, so none is in the stub). The base constructor never calls assertSameApp(), and
    // DataSet gains the public schemaForRules().
    expect(index).toContain('protected assertSameApp(): void');
    expect(index).toContain('protected referencedResources(): QuickSightResource[]');
    expect(index).toContain('schemaForRules(): ColumnSchema[] | undefined');
    // The brand static every foreign-copy-safe check reads instead of instanceof; the six protected
    // members the public API declares, the base's RuleContext hook among them under its renamed
    // spelling ruleSchema(), so no protected schemaForRules() remains beside the public DataSet
    // one; the optional arityError member of UnknownCall and its constructor's optional third
    // parameter; and the known-identifier list of RunDefinitionOptions, which RuleContext repeats
    // as a member, so the spelling appears twice in the stub and a stub that declares it on one
    // struct alone reads 1 and fails.
    expect(index).toContain('static isQuickSightResource(x: any): boolean');
    for (const member of [
      'protected arnKind(): string',
      'protected idFieldName(): string',
      'protected requestBody(op: CliOperation): { [key: string]: any }',
      'protected cfnProperties(): { [key: string]: any }',
      'protected ruleSchema(): ColumnSchema[] | undefined',
      'protected datasetSchemasForRules(): { [identifier: string]: ColumnSchema[] }',
    ]) {
      expect(index).toContain(member);
    }
    expect(index).not.toContain('protected schemaForRules(');
    expect(index).toContain('readonly arityError?: string');
    expect(index).toContain('constructor(name: string, args: Expr[], arityError?: string)');
    expect(index.match(/readonly knownDatasetIdentifiers\?: string\[\]/g)).toHaveLength(2);
    // DEFAULT_PUBLISH_OPTIONS is Dashboard's ONLY static; the analysis-default consts are
    // module-level in dashboard.ts and never public statics, so the stub carries neither name; and
    // DataSet.physicalTableId is annotated as core spells it.
    expect(index).toContain('static readonly DEFAULT_PUBLISH_OPTIONS: DashboardPublishOptions');
    expect(index).not.toContain('DEFAULT_ANALYSIS_DEFAULTS');
    expect(index).not.toMatch(/static readonly DEFAULT_OPTIONS\b/);
    expect(index).toContain('readonly physicalTableId: string');
    expect(index).toContain('abstract class DefinitionResource extends QuickSightResource');
    expect(index).toContain('SYNTH_RULE_ROWS');
    expect(index).toContain('dataPrepRefusal?: DataPrepRefusal');
    // DataPrepRefusal carries the refused step's id beside its index.
    expect(index).toMatch(/interface DataPrepRefusal \{[^}]*readonly stepId: string/s);
    // The protected constructor takes the public struct array (no ReadonlyArray in any exported
    // signature), RuleDocRow is declared beside RuleSeverity, Topic exposes dataSets, the root
    // ParentDataSet carries its binding member, and InAppDataSetArnError carries constructPath
    // (in errors.ts).
    expect(index).toContain('declarations: DataSetDeclaration[]');
    expect(index).not.toContain('ReadonlyArray<');
    expect(index).toMatch(/interface RuleDocRow \{[^}]*readonly severity: RuleSeverity/s);
    expect(index).toContain('readonly dataSets: TopicDataSet[]');
    expect(index).toMatch(/interface ParentDataSet \{[^}]*readonly dataSet\?: DataSet/s);
    expect(read('src/errors.ts')).toContain('constructPath');
    // The root ParentDataSet carries the parent's input columns, DataPrepV3 exposes its bound
    // parents keyed by source table id, RefreshSchedule exposes the bare id it was built with (the
    // member appears twice, on RefreshScheduleProps and on the class, so a stub that declares it
    // on the props struct alone reads 1 and fails), and DataSetPropsError is the
    // construction-time refusal class (in errors.ts).
    expect(index).toMatch(
      /interface ParentDataSet \{[^}]*readonly inputColumns\?: InputColumn\[\]/s,
    );
    expect(index).toContain('readonly parentDataSets: { [sourceTableId: string]: ParentDataSet }');
    // The public boundParents() sits on DataSet (mirroring declarations()) and on nothing else;
    // IDataPrep gains none.
    expect(index).toContain('boundParents(): ResolvedDataSetDeclaration[]');
    expect(index).not.toMatch(/interface IDataPrep \{[^}]*boundParents/s);
    expect(index.match(/readonly dataSetId\?: string/g)).toHaveLength(2);
    expect(read('src/errors.ts')).toContain('class DataSetPropsError');
  });
});

describe('tools/jsii-dry provenance', () => {
  test('the README says the stub is a hand-kept shim and the logs are summaries of the last dry run', () => {
    const readme = read('README.md');
    expect(readme).toContain('hand-kept compile shim, not generated output');
    expect(readme).toContain('summaries of the last dry run');
  });

  test('the first comment block of src/index.ts names the stub a hand-kept shim', () => {
    const head = read('src/index.ts').split('\n').slice(0, 8).join('\n');
    expect(head).toContain('hand-kept shim');
  });
});
