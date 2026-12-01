// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  driftMessage,
  driftOf,
  generate,
  GenerateOptions,
  main,
  measuredLine,
  parseArgs,
  renamedLines,
  shellQuote,
  verifyVersions,
  writeGenerated,
} from '../src/generate';
import * as modelModule from '../src/generate-model';
import { buildModel } from '../src/generate-model';
import * as loadModule from '../src/load';
import { DefinitionRename, LoadedResource, loadSchemas } from '../src/load';
import { QUICKSIGHT_TYPES, SchemaNode } from '../src/types';

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');
const OVERRIDES = path.join(PKG, 'overrides.json');
const VARIANTS = path.join(PKG, 'variants.json');
const API_NAMES = path.join(PKG, 'api-names.json');
const COMMITTED = path.resolve(PKG, '..', 'core', 'src', 'generated');
const VERSIONS = path.join(COMMITTED, 'SCHEMA_VERSIONS.json');
const opts: GenerateOptions = {
  schemasDir: SCHEMAS,
  overridesPath: OVERRIDES,
  variantsPath: VARIANTS,
  apiNamesPath: API_NAMES,
  versionsPath: VERSIONS,
};

const USAGE = 'usage: generate [--check] [--out <dir>]';

/** What the committed schemas measure: one line a reviewer compares by eye and a schema refresh changes on purpose. */
const MEASURED =
  'measured: structs 861 definition 842 hoisted 2 resource 17 enums 211 members 1400 variants 18';

/**
 * The lines the committed schemas print after the measured line: the schema definition named like a root struct, then the two
 * definitions overrides.json names apart for one resource, in the order the loader lists them.
 */
const COMMITTED_RENAMES = [
  'renamed: definition SpaceResource is generated as SpaceResourceItem',
  'renamed: definition IAMConnectionMetadata of ActionConnector is generated as IamConnectionMetadata',
  'renamed: definition DataSetReference of TopicV2 is generated as TopicV2DataSetReference',
];

/** Definition renames that no committed schema makes, as the loader reports them, for the rows that mock the loader. */
const ZETA_PART: DefinitionRename = { short: 'Zeta', schemaName: 'Part', generated: 'ZetaPart' };
const WIDGET_PART: DefinitionRename = {
  short: 'Widget',
  schemaName: 'Part',
  generated: 'WidgetPart',
};

describe('generate over the committed registry schemas', () => {
  // beforeAll, not the describe body: a refused refresh then fails these tests, not the whole file
  // at collection (the verifyVersions and parseArgs suites below still run).
  let files: Record<string, string>;
  beforeAll(() => {
    files = generate(opts);
  });

  it('produces the six files and nothing else', () => {
    expect(Object.keys(files).sort()).toEqual([
      'enums.ts',
      'index.ts',
      'metadata.ts',
      'model.ts',
      'names.ts',
      'validators.ts',
    ]);
  });

  it('emits every merged definition as an interface, an enum, or an inlined map', () => {
    const loaded = loadSchemas(SCHEMAS, OVERRIDES, VARIANTS);
    const interfaces = new Set(
      [...files['model.ts']!.matchAll(/^export interface (\w+) /gm)].map((m) => m[1]),
    );
    const enums = new Set(
      [...files['enums.ts']!.matchAll(/^export enum (\w+) /gm)].map((m) => m[1]),
    );
    const missing: string[] = [];
    for (const [name, def] of loaded.definitions) {
      const isMap = def.type === 'object' && !def.properties && !!def.patternProperties;
      if (!isMap && !interfaces.has(name) && !enums.has(name)) missing.push(name);
    }
    expect(missing).toEqual([]);
    for (const t of QUICKSIGHT_TYPES) expect(interfaces.has(`${t.short}Resource`)).toBe(true);
    expect(interfaces.size).toBeGreaterThanOrEqual(861);
    expect(enums.size).toBeGreaterThanOrEqual(211);
  });

  it('contains the generated type names the model is expected to export', () => {
    for (const name of [
      'DashboardVersionDefinition',
      'SheetDefinition',
      'KPIVisual',
      'LogicalTable',
      'TransformOperation',
      'DataSetUsageConfiguration',
      'AnalysisDefinition',
      'TemplateVersionDefinition',
      'ResourcePermission',
      'RefreshOnDay',
      'ScheduleFrequency',
      'Visual',
      'InputColumn',
    ]) {
      expect(files['model.ts']).toContain(`export interface ${name} {`);
    }
    for (const name of [
      'InputColumnDataType',
      'SheetContentType',
      'DataSourceType',
      'Interval',
      'DayOfWeek',
      'RefreshType',
    ]) {
      expect(files['enums.ts']).toContain(`export enum ${name} {`);
    }
    expect(files['names.ts']).toContain("  kpiVisual: 'KPIVisual',");
    expect(files['names.ts']).toContain("  fromProp: 'From',");
    expect(files['names.ts']).toContain("  baseProp: 'Base',");
    expect(files['names.ts']).toContain("  namespaceProp: 'Namespace',");
    expect(files['names.ts']).toContain("  operatorProp: 'Operator',");
    expect(files['names.ts']).toContain("  typeProp: 'Type',");
    expect(files['names.ts']).toContain("  rangeProp: 'Range',");
    expect(files['names.ts']).not.toMatch(/^  (type|range): '/m);
    expect(files['model.ts']).toMatch(
      /export interface DataSourceResource \{[\s\S]*?readonly typeProp\??: DataSourceType;/,
    );
    expect(files['names.ts']).toMatch(
      /ResourcePermission: \{\n {4}Actions: \{\n( {6}\w+: \{ maxItems: \d+ \},\n)+ {4}\},\n {4}Principal: \{/,
    );
    expect(files['metadata.ts']).toContain("    typeName: 'AWS::QuickSight::Dashboard',");
    expect(files['metadata.ts']).toContain("    definitionType: 'DashboardVersionDefinition',");
    expect(files['validators.ts']).toContain('export function validateDashboardVersionDefinition(');
    expect(files['validators.ts']).toContain('export function validateResourceProperties(');
    expect(files['validators.ts']).toContain('export function validateDefinitionBody(');
  });

  it('contains the DataPrep v3 structs the dataprep builders build on, from the snapshot or from overrides.json', () => {
    const dataPrepV3 = [
      'DataPrepConfiguration',
      'TransformStep',
      'SourceTable',
      'ParentDataSet',
      'DestinationTable',
      'TransformOperationSource',
      'ImportTableOperation',
      'JoinOperation',
      'AppendOperation',
      'CastColumnTypesOperation',
      'RenameColumnsOperation',
      'CreateColumnsOperation',
      'FiltersOperation',
      'AggregateOperation',
      'ProjectOperation',
      'PivotOperation',
      'UnpivotOperation',
      'SemanticModelConfiguration',
      'SemanticTable',
    ];
    const missing = dataPrepV3.filter(
      (name) => !files['model.ts']!.includes(`export interface ${name} {`),
    );
    expect(missing).toEqual([]);
    expect(files['names.ts']).toMatch(
      /export const VARIANT_TYPES: readonly string\[\] = \[[^\n]*'TransformStep'[^\n]*\];/,
    );
    expect(files['model.ts']).toMatch(
      /export interface DataSetResource \{[\s\S]*?readonly dataPrepConfiguration\?: DataPrepConfiguration;[\s\S]*?readonly semanticModelConfiguration\?: SemanticModelConfiguration;/,
    );
  });

  it('contains the API-side tables from api-names.json, checked against the model', () => {
    expect(files['names.ts']).toContain(
      "export const API_MEMBER_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n  ScheduleFrequency: { timeZone: 'Timezone' },\n};",
    );
    expect(files['names.ts']).toContain(
      "export const API_MEMBER_OVERRIDES_CFN: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n  ScheduleFrequency: { TimeZone: 'Timezone' },\n};",
    );
    expect(files['names.ts']).toContain(
      "export const API_SHAPE_WALK: Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>> = {\n  RefreshScheduleMap: {\n    ScheduleFrequency: { struct: 'ScheduleFrequency' },\n  },\n  RefreshScheduleResource: {\n    Schedule: { struct: 'RefreshScheduleMap' },\n  },\n};",
    );
    expect(files['names.ts']).toContain("  RefreshSchedule: 'RefreshScheduleResource',\n");
    expect(files['names.ts']).toContain("  Topic: 'TopicResource',\n");
    expect(files['names.ts']).toContain(
      "export const API_RESHAPES: Readonly<Record<string, ApiReshape>> = {\n  Topic: { nestUnder: 'Topic', members: ['ConfigOptions', 'DataSets', 'Description', 'Name', 'UserExperienceVersion'] },\n};",
    );
    expect(files['model.ts']).toMatch(
      /export interface ScheduleFrequency \{[\s\S]*?readonly timeZone\?: string;/,
    );
    expect(files['model.ts']).toMatch(
      /export interface TopicResource \{[\s\S]*?readonly customInstructions\?: [\s\S]*?readonly userExperienceVersion\?: /,
    );
    expect(files['names.ts']).toContain("  timeZone: 'TimeZone',");
  });

  it('is deterministic across two runs', () => {
    expect(generate(opts)).toEqual(files);
  });

  it('writes, then reports no drift, then reports exactly the changed and missing files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-out-'));
    try {
      writeGenerated(files, dir);
      expect(driftOf(files, dir)).toEqual([]);
      fs.appendFileSync(path.join(dir, 'enums.ts'), '// edited by hand\n');
      fs.rmSync(path.join(dir, 'names.ts'));
      expect(driftOf(files, dir)).toEqual(['enums.ts', 'names.ts']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports every file in the generated directory that is not one of the six as drift, whatever its extension, and ignores SCHEMA_VERSIONS.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-out-'));
    try {
      writeGenerated(files, dir);
      fs.writeFileSync(path.join(dir, 'stale.ts'), '// the previous name of a renamed output\n');
      // SCHEMA_VERSIONS.json is the recorded input that `fetch` writes beside the output, not a stray.
      fs.writeFileSync(path.join(dir, 'SCHEMA_VERSIONS.json'), '{}');
      expect(driftOf(files, dir)).toEqual(['stale.ts']);
      fs.writeFileSync(path.join(dir, 'aaa.ts'), '// another one\n');
      fs.rmSync(path.join(dir, 'index.ts'));
      expect(driftOf(files, dir)).toEqual(['aaa.ts', 'index.ts', 'stale.ts']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports a stray .json, a stray .js and a file below a subdirectory, and tells the reader to delete them', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-out-'));
    try {
      writeGenerated(files, dir);
      fs.writeFileSync(path.join(dir, 'SCHEMA_VERSIONS.json'), '{}');
      expect(driftOf(files, dir)).toEqual([]);
      fs.writeFileSync(path.join(dir, 'notes.json'), '{}');
      expect(driftOf(files, dir)).toEqual(['notes.json']);
      fs.writeFileSync(path.join(dir, 'model.js'), '// compiled by hand\n');
      fs.mkdirSync(path.join(dir, 'old'));
      fs.writeFileSync(path.join(dir, 'old', 'names.ts'), '// an old copy\n');
      expect(driftOf(files, dir)).toEqual(['model.js', 'notes.json', 'old/names.ts']);
      expect(driftMessage(files, dir)).toBe(
        'not generated: model.js, notes.json, old/names.ts; delete them',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tells a stray file to be deleted and an out-of-date file to be regenerated, never the wrong fix', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-out-'));
    try {
      writeGenerated(files, dir);
      expect(driftMessage(files, dir)).toBeUndefined();
      // The generator never deletes a file it did not write, so `generate` cannot cure a stray one.
      fs.writeFileSync(path.join(dir, 'stale.ts'), '// the previous name of a renamed output\n');
      expect(driftMessage(files, dir)).toBe('not generated: stale.ts; delete them');
      fs.appendFileSync(path.join(dir, 'enums.ts'), '// edited by hand\n');
      expect(driftMessage(files, dir)).toBe(
        'out of date: enums.ts; run: yarn workspace @cfq/schema-gen generate\nnot generated: stale.ts; delete them',
      );
      fs.rmSync(path.join(dir, 'stale.ts'));
      expect(driftMessage(files, dir)).toBe(
        'out of date: enums.ts; run: yarn workspace @cfq/schema-gen generate',
      );
      expect(driftMessage(files, dir, 'yarn workspace @cfq/schema-gen generate --out /x')).toBe(
        'out of date: enums.ts; run: yarn workspace @cfq/schema-gen generate --out /x',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports no drift against the committed packages/core/src/generated', () => {
    expect(driftOf(files, COMMITTED)).toEqual([]);
  });
});

describe('verifyVersions', () => {
  it('accepts the committed schemas against SCHEMA_VERSIONS.json', () => {
    expect(() => verifyVersions(SCHEMAS, VERSIONS)).not.toThrow();
  });

  it('refuses a schema whose bytes do not match the recorded sha256, naming the file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-ver-'));
    try {
      for (const t of QUICKSIGHT_TYPES)
        fs.copyFileSync(path.join(SCHEMAS, t.file), path.join(dir, t.file));
      fs.appendFileSync(path.join(dir, 'aws-quicksight-theme.json'), '\n');
      expect(() => verifyVersions(dir, VERSIONS)).toThrow(
        `aws-quicksight-theme.json: sha256 does not match ${VERSIONS}; run yarn fetch or restore the file`,
      );
      const versions = JSON.parse(fs.readFileSync(VERSIONS, 'utf8')) as Record<
        string,
        { sha256: string }
      >;
      const actual = createHash('sha256')
        .update(fs.readFileSync(path.join(SCHEMAS, 'aws-quicksight-theme.json')))
        .digest('hex');
      expect(versions['AWS::QuickSight::Theme']!.sha256).toBe(actual);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a SCHEMA_VERSIONS.json that lacks a type', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-ver-'));
    try {
      const partial = JSON.parse(fs.readFileSync(VERSIONS, 'utf8')) as Record<string, unknown>;
      delete partial['AWS::QuickSight::Folder'];
      const p = path.join(dir, 'SCHEMA_VERSIONS.json');
      fs.writeFileSync(p, JSON.stringify(partial));
      expect(() => verifyVersions(SCHEMAS, p)).toThrow(
        `${p}: no entry for AWS::QuickSight::Folder`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names a missing SCHEMA_VERSIONS.json instead of throwing a raw ENOENT', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-ver-'));
    try {
      const p = path.join(dir, 'SCHEMA_VERSIONS.json');
      expect(() => verifyVersions(SCHEMAS, p)).toThrow(
        `${p}: missing; SCHEMA_VERSIONS.json lives beside the generated code (yarn fetch writes it)`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('parseArgs', () => {
  it('reads no arguments, --check, --out <dir> and both in either order', () => {
    expect(parseArgs([])).toEqual({ check: false });
    expect(parseArgs(['--check'])).toEqual({ check: true });
    expect(parseArgs(['--out', 'x'])).toEqual({ check: false, outDir: 'x' });
    expect(parseArgs(['--check', '--out', 'x'])).toEqual({ check: true, outDir: 'x' });
    expect(parseArgs(['--out', 'x', '--check'])).toEqual({ check: true, outDir: 'x' });
  });

  it.each([
    ['an unknown flag', ['--force']],
    ['a stray positional', ['x']],
    ['a repeated --check', ['--check', '--check']],
    ['a repeated --out', ['--out', 'a', '--out', 'b']],
    ['--out with no value', ['--out']],
    ['--out followed by a flag', ['--out', '--check']],
    ['a positional after --check', ['--check', 'x']],
    // An unset shell variable (--out "$SCRATCH") must not fall back to the committed directory.
    ['--out with an empty value', ['--out', '']],
    ['--check --out with an empty value', ['--check', '--out', '']],
  ])('refuses %s with the usage line', (_label, argv) => {
    expect(() => parseArgs(argv)).toThrow(USAGE);
  });
});

describe('renamedLines', () => {
  it('prints one line per renamed definition, in the order of the map, and none for an empty map', () => {
    expect(
      renamedLines(
        new Map([
          ['SpaceResource', 'SpaceResourceItem'],
          ['ThemeResource', 'ThemeResourceItem'],
        ]),
      ),
    ).toEqual([
      'renamed: definition SpaceResource is generated as SpaceResourceItem',
      'renamed: definition ThemeResource is generated as ThemeResourceItem',
    ]);
    // The loader orders the map by schema name; the lines keep whatever order the map has.
    expect(
      renamedLines(
        new Map([
          ['BResource', 'BResourceItem'],
          ['AResource', 'AResourceItem'],
        ]),
      ),
    ).toEqual([
      'renamed: definition BResource is generated as BResourceItem',
      'renamed: definition AResource is generated as AResourceItem',
    ]);
    expect(renamedLines(new Map())).toEqual([]);
  });

  it('prints the lines of rename.definitions after those of the map, each naming its resource, in the order of the list', () => {
    const entries: DefinitionRename[] = [
      { short: 'TopicV2', schemaName: 'DataSetReference', generated: 'TopicV2DataSetReference' },
      {
        short: 'ActionConnector',
        schemaName: 'IAMConnectionMetadata',
        generated: 'IamConnectionMetadata',
      },
    ];
    const lines = [COMMITTED_RENAMES[2]!, COMMITTED_RENAMES[1]!];
    expect(renamedLines(new Map([['SpaceResource', 'SpaceResourceItem']]), entries)).toEqual([
      COMMITTED_RENAMES[0],
      ...lines,
    ]);
    // With no root-struct rename the definition lines stand alone, and with neither there is no line.
    expect(renamedLines(new Map(), entries)).toEqual(lines);
    expect(renamedLines(new Map(), [])).toEqual([]);
  });
});

describe('main', () => {
  const scratch = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-main-'));
  // main reads SCHEMA_VERSIONS.json from the committed directory, so a scratch directory needs none: a run that succeeds
  // without one, and writes none, read the committed copy.
  const expectNoVersionsFile = (dir: string): void => {
    expect(fs.existsSync(path.join(dir, 'SCHEMA_VERSIONS.json'))).toBe(false);
  };

  it('refuses an empty --out, with and without --check, before touching any directory', () => {
    expect(() => main(['--out', ''])).toThrow(USAGE);
    expect(() => main(['--check', '--out', ''])).toThrow(USAGE);
  });

  it('reads SCHEMA_VERSIONS.json from the committed directory, not from the --out directory', () => {
    // fetch writes core's copy; a scratch --out holds none (or an unrelated one) and must still generate and check.
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-main-'));
    const odd = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-main-'));
    fs.writeFileSync(path.join(odd, 'SCHEMA_VERSIONS.json'), '{}');
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(main(['--out', bare])).toBe(0);
      expect(main(['--check', '--out', bare])).toBe(0);
      expect(main(['--out', odd])).toBe(0);
      expect(main(['--check', '--out', odd])).toBe(0);
      expect(fs.readFileSync(path.join(odd, 'SCHEMA_VERSIONS.json'), 'utf8')).toBe('{}');
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      fs.rmSync(bare, { recursive: true, force: true });
      fs.rmSync(odd, { recursive: true, force: true });
    }
  });

  it('measures the model, not the emitted text, and the committed schemas read the recorded figures', () => {
    const model = buildModel(loadSchemas(SCHEMAS, OVERRIDES, VARIANTS));
    expect(measuredLine(model)).toBe(MEASURED);
    // Every figure is read from the model: a hoisted struct added, an enum REMOVED, a member name dropped and a variant added
    // move theirs together; a definition struct and a resource struct each get a case of their own.
    const moved = measuredLine({
      ...model,
      structs: [...model.structs, { ...model.structs[0]!, name: 'ExtraStruct', origin: 'hoisted' }],
      enums: model.enums.slice(1),
      memberNames: model.memberNames.slice(1),
      variants: [...model.variants, 'ExtraVariant'],
    });
    expect(moved).toBe(
      'measured: structs 862 definition 842 hoisted 3 resource 17 enums 210 members 1399 variants 19',
    );
    const withStruct = (origin: 'definition' | 'resource'): string =>
      measuredLine({
        ...model,
        structs: [...model.structs, { ...model.structs[0]!, name: 'ExtraStruct', origin }],
      });
    expect(withStruct('definition')).toBe(
      'measured: structs 862 definition 843 hoisted 2 resource 17 enums 211 members 1400 variants 18',
    );
    expect(withStruct('resource')).toBe(
      'measured: structs 862 definition 842 hoisted 2 resource 18 enums 211 members 1400 variants 18',
    );
  });

  it('prints the measured line from generate and from generate --check, whether or not the output is current', () => {
    const dir = scratch();
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const printed = (): string => stdout.mock.calls.map((c) => String(c[0])).join('');
    const lines = (text: string): string[] =>
      text.split('\n').filter((l) => l.startsWith('measured: '));
    try {
      expect(main(['--check'])).toBe(0);
      expect(printed()).toContain('generated output is current (6 files)\n');
      expect(lines(printed())).toEqual([MEASURED]);
      stdout.mockClear();
      expect(main(['--out', dir])).toBe(0);
      expect(lines(printed())).toEqual([MEASURED]);
      stdout.mockClear();
      expect(main(['--check', '--out', dir])).toBe(0);
      expect(lines(printed())).toEqual([MEASURED]);
      stdout.mockClear();
      fs.appendFileSync(path.join(dir, 'enums.ts'), '// edited by hand\n');
      expect(main(['--check', '--out', dir])).toBe(1);
      expect(lines(printed())).toEqual([MEASURED]);
      expectNoVersionsFile(dir);
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prints a renamed line for each rename the committed schemas make: the SpaceResource definition, then the two overrides.json names apart', () => {
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(main(['--check'])).toBe(0);
      const printed = stdout.mock.calls.map((c) => String(c[0])).join('');
      expect(printed).toBe(
        `${[MEASURED, ...COMMITTED_RENAMES, 'generated output is current (6 files)'].join('\n')}\n`,
      );
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  // The loader's result is given a root-struct rename and a definition rename of its own here, beside the committed ones, to show where
  // main prints each kind of line. The committed renames stay in the result: the generated model documents each renamed definition
  // with its schema name, so a result without them would not match the committed output and --check would report drift.
  it('prints a renamed line for each rename the loader reports, right after the measured line, from generate and generate --check', () => {
    const dir = scratch();
    const realLoad = loadModule.loadSchemas;
    const load = jest
      .spyOn(loadModule, 'loadSchemas')
      .mockImplementation((...args: Parameters<typeof loadModule.loadSchemas>) => {
        const real = realLoad(...args);
        return {
          ...real,
          renamed: new Map<string, string>([...real.renamed, ['ZetaResource', 'ZetaResourceItem']]),
          definitionRenames: [...real.definitionRenames, ZETA_PART],
        };
      });
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const printed = (): string[] =>
      stdout.mock.calls
        .map((c) => String(c[0]))
        .join('')
        .split('\n');
    const lines = [
      COMMITTED_RENAMES[0]!,
      'renamed: definition ZetaResource is generated as ZetaResourceItem',
      COMMITTED_RENAMES[1]!,
      COMMITTED_RENAMES[2]!,
      'renamed: definition Part of Zeta is generated as ZetaPart',
    ];
    try {
      expect(main(['--check'])).toBe(0);
      expect(load).toHaveBeenCalled();
      expect(printed()).toEqual([MEASURED, ...lines, 'generated output is current (6 files)', '']);
      stdout.mockClear();
      expect(main(['--out', dir])).toBe(0);
      expect(printed().slice(0, 1 + lines.length)).toEqual([MEASURED, ...lines]);
    } finally {
      load.mockRestore();
      stdout.mockRestore();
      stderr.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // A run that fails after the loader returned prints nothing, so its error message carries the renamed lines instead. The
  // loader's result is given renames of its own here, in place of the committed ones (these runs fail, or report drift, before
  // anything is compared with the committed output), and a definition of a type the builder has no shape for makes the run fail
  // after the load.
  const UNSUPPORTED = 'definition "Unsupported": unsupported shape (type boolean)';
  const RENAMED_WIDGET = 'renamed: definition WidgetResource is generated as WidgetResourceItem';
  const RENAMED_PART = 'renamed: definition Part of Widget is generated as WidgetPart';
  /**
   * Spies loadSchemas: the real result, with `renamed` and `definitionRenames` as its renames and its definitions changed by `edit`.
   * The caller restores it.
   */
  const spyLoad = (
    renamed: ReadonlyMap<string, string>,
    edit: (definitions: Map<string, SchemaNode>) => void = () => undefined,
    definitionRenames: readonly DefinitionRename[] = [],
  ) => {
    const realLoad = loadModule.loadSchemas;
    return jest
      .spyOn(loadModule, 'loadSchemas')
      .mockImplementation((...args: Parameters<typeof loadModule.loadSchemas>) => {
        const real = realLoad(...args);
        const definitions = new Map(real.definitions);
        edit(definitions);
        return { ...real, definitions, renamed, definitionRenames };
      });
  };
  const withUnsupported = (definitions: Map<string, SchemaNode>): void => {
    definitions.set('Unsupported', { type: 'boolean' });
  };
  /** What `run` throws, or undefined when it returns. */
  const failureOf = (run: () => unknown): unknown => {
    try {
      run();
    } catch (err) {
      return err;
    }
    return undefined;
  };

  it('ends the message of a failure after a rename with the renamed line, and prints nothing', () => {
    const load = spyLoad(new Map([['WidgetResource', 'WidgetResourceItem']]), withUnsupported);
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const err = failureOf(() => main(['--check']));
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(`${UNSUPPORTED}\n${RENAMED_WIDGET}`);
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
      stdout.mockRestore();
    }
  });

  it('leaves the message of the same failure as it is when the loader renamed nothing', () => {
    const load = spyLoad(new Map(), withUnsupported);
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const err = failureOf(() => main(['--check']));
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(UNSUPPORTED);
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
      stdout.mockRestore();
    }
  });

  // The loader orders the map by schema name; the lines keep whatever order the map has.
  it('ends the message with one renamed line per rename, in the order of the map', () => {
    const load = spyLoad(
      new Map([
        ['WidgetResource', 'WidgetResourceItem'],
        ['AnalysisResource', 'AnalysisResourceItem'],
      ]),
      withUnsupported,
    );
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const err = failureOf(() => main(['--check']));
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(
        `${UNSUPPORTED}\n${RENAMED_WIDGET}\nrenamed: definition AnalysisResource is generated as AnalysisResourceItem`,
      );
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
      stdout.mockRestore();
    }
  });

  it.each<[string, ReadonlyMap<string, string>, string]>([
    [
      'after the line of the map',
      new Map([['WidgetResource', 'WidgetResourceItem']]),
      `${UNSUPPORTED}\n${RENAMED_WIDGET}\n${RENAMED_PART}`,
    ],
    ['alone when the map is empty', new Map(), `${UNSUPPORTED}\n${RENAMED_PART}`],
  ])(
    'ends the message with the line of a rename.definitions entry, %s',
    (_where, renamed, expected) => {
      const load = spyLoad(renamed, withUnsupported, [WIDGET_PART]);
      const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
      try {
        const err = failureOf(() => main(['--check']));
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toBe(expected);
        expect(stdout).not.toHaveBeenCalled();
      } finally {
        load.mockRestore();
        stdout.mockRestore();
      }
    },
  );

  // api-names.json renames a member of ScheduleFrequency, the struct hoisted from the member RefreshScheduleMap.ScheduleFrequency.
  // Without that member the model has no such struct, the build and the jsii naming check pass, and checkApiNames refuses.
  it('ends the message of a failure in the api-names check after a rename with the renamed line', () => {
    const load = spyLoad(new Map([['WidgetResource', 'WidgetResourceItem']]), (definitions) => {
      const map = definitions.get('RefreshScheduleMap')!;
      const properties = Object.fromEntries(
        Object.entries(map.properties!).filter(([name]) => name !== 'ScheduleFrequency'),
      );
      definitions.set('RefreshScheduleMap', { ...map, properties });
    });
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const err = failureOf(() => main(['--check']));
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(
        `api-names.json: memberOverrides names unknown struct "ScheduleFrequency"\n${RENAMED_WIDGET}`,
      );
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
      stdout.mockRestore();
    }
  });

  it('rethrows the Error a later step raised, the same object, with only its message extended', () => {
    const load = spyLoad(new Map([['WidgetResource', 'WidgetResourceItem']]));
    const raised = new Error('built wrong');
    const build = jest.spyOn(modelModule, 'buildModel').mockImplementation(() => {
      throw raised;
    });
    try {
      expect(failureOf(() => main(['--check']))).toBe(raised);
      expect(raised.message).toBe(`built wrong\n${RENAMED_WIDGET}`);
    } finally {
      build.mockRestore();
      load.mockRestore();
    }
  });

  it('rethrows a thrown value that is not an Error as it was', () => {
    const load = spyLoad(new Map([['WidgetResource', 'WidgetResourceItem']]));
    const raised = { reason: 'not an Error' };
    const build = jest.spyOn(modelModule, 'buildModel').mockImplementation(() => {
      throw raised;
    });
    try {
      expect(failureOf(() => main(['--check']))).toBe(raised);
      expect(raised).toEqual({ reason: 'not an Error' });
    } finally {
      build.mockRestore();
      load.mockRestore();
    }
  });

  // The message of a frozen Error, or of one whose message is a getter with no setter, cannot be assigned: in strict mode the
  // assignment throws a TypeError, which would replace the failure. Such an Error is rethrown as it was, without the renamed lines.
  it('rethrows a frozen Error a later step raised as it was, the same object with its message unchanged', () => {
    const raised = Object.freeze(new Error('boom'));
    const load = spyLoad(new Map([['WidgetResource', 'WidgetResourceItem']]));
    const build = jest.spyOn(modelModule, 'buildModel').mockImplementation(() => {
      throw raised;
    });
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(failureOf(() => main(['--check']))).toBe(raised);
      expect(raised.message).toBe('boom');
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      stdout.mockRestore();
      build.mockRestore();
      load.mockRestore();
    }
  });

  it('rethrows an Error whose message is a getter with no setter as it was, the same object with its message unchanged', () => {
    class GetterOnly extends Error {
      override get message(): string {
        return 'getter';
      }
    }
    // Constructed with no message, so the Error holds no own message property and every read of it reaches the getter.
    const raised = new GetterOnly();
    expect(Object.prototype.hasOwnProperty.call(raised, 'message')).toBe(false);
    const load = spyLoad(new Map([['WidgetResource', 'WidgetResourceItem']]));
    const build = jest.spyOn(modelModule, 'buildModel').mockImplementation(() => {
      throw raised;
    });
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(failureOf(() => main(['--check']))).toBe(raised);
      expect(raised.message).toBe('getter');
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      stdout.mockRestore();
      build.mockRestore();
      load.mockRestore();
    }
  });

  // A refusal the loader raises after a rename already ends with the renamed lines, and the run adds none of its own, so the
  // message reaches main's caller with each line once. The committed schemas rename nothing, so the loader reads two resources
  // in memory: Dashboard holds a definition named like Theme's root struct, with a $ref to no definition inside it.
  it('ends the message of a loader refusal after a rename with the renamed line exactly once, and prints nothing', () => {
    const doc = (short: string, definitions: Record<string, SchemaNode>): LoadedResource => ({
      short,
      typeName: `AWS::Fixture::${short}`,
      schema: {
        typeName: `AWS::Fixture::${short}`,
        primaryIdentifier: ['/properties/Id'],
        definitions,
        properties: { Id: { type: 'string' } },
      },
    });
    const resources = [
      doc('Theme', {}),
      doc('Dashboard', {
        ThemeResource: {
          type: 'object',
          additionalProperties: false,
          properties: { Name: { type: 'string' }, Bad: { $ref: '#/definitions/Missing' } },
        },
      }),
    ];
    const load = jest
      .spyOn(loadModule, 'loadSchemas')
      .mockImplementation(() => loadModule.loadDocuments(resources, { add: {}, patch: {} }, []));
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const err = failureOf(() => main(['--check']));
      expect(load).toHaveBeenCalled();
      expect(err).toBeInstanceOf(Error);
      const message = (err as Error).message;
      expect(message).toBe(
        'Dashboard /definitions/ThemeResourceItem/properties/Bad: $ref to unknown definition "Missing"\nrenamed: definition ThemeResource is generated as ThemeResourceItem',
      );
      expect(message.split('\n').filter((line) => line.startsWith('renamed: '))).toHaveLength(1);
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
      stdout.mockRestore();
    }
  });

  // Drift is a result, not a failure: --check prints the measured line and the renamed lines before it checks, then returns 1.
  it('prints the measured line and then the renamed line from generate --check when the directory drifts', () => {
    const dir = scratch();
    const load = spyLoad(new Map([['WidgetResource', 'WidgetResourceItem']]));
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(main(['--check', '--out', dir])).toBe(1);
      const out = stdout.mock.calls.map((c) => String(c[0])).join('');
      expect(out.split('\n')).toEqual([MEASURED, RENAMED_WIDGET, '']);
      expect(stderr.mock.calls.map((c) => String(c[0])).join('')).toBe(
        `out of date: enums.ts, index.ts, metadata.ts, model.ts, names.ts, validators.ts; run: yarn workspace @cfq/schema-gen generate --out ${shellQuote(dir)}\n`,
      );
      expectNoVersionsFile(dir);
    } finally {
      load.mockRestore();
      stdout.mockRestore();
      stderr.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prints each file with the line count wc -l reports, not one more', () => {
    const dir = scratch();
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(main(['--out', dir])).toBe(0);
      const printed = stdout.mock.calls.map((c) => String(c[0])).join('');
      const wcl = fs.readFileSync(path.join(dir, 'enums.ts'), 'utf8').split('\n').length - 1;
      expect(printed).toContain(`enums.ts ${wcl} lines\n`);
      expect(printed).not.toContain(`enums.ts ${wcl + 1} lines\n`);
      expectNoVersionsFile(dir);
    } finally {
      stdout.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('quotes an --out path in the fix-it command when a shell would split or expand it', () => {
    const base = scratch();
    const spaced = path.join(base, "it's a dir");
    fs.mkdirSync(spaced);
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(main(['--check', '--out', spaced])).toBe(1);
      const printed = stderr.mock.calls.map((c) => String(c[0])).join('');
      const quoted = `'${spaced.replace(/'/g, `'\\''`)}'`;
      expect(printed).toContain(`generate --out ${quoted}`);
      expect(printed).not.toContain(`generate --out ${spaced}`);
      expectNoVersionsFile(base);
      expectNoVersionsFile(spaced);
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('names no --out in the fix-it command when the default directory is checked (through main)', () => {
    const dir = scratch();
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(main(['--check'], dir)).toBe(1);
      const printed = stderr.mock.calls.map((c) => String(c[0])).join('');
      expect(printed).toContain('; run: yarn workspace @cfq/schema-gen generate\n');
      expect(printed).not.toContain('--out');
      expectNoVersionsFile(dir);
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('checks the scratch directory it was given, and says what to run or delete', () => {
    // A name with a space, so the expected command is the quoted form whatever the temp root is.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq scratch '));
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      fs.writeFileSync(path.join(dir, 'stale.ts'), '// stray\n');
      // The scratch directory holds no SCHEMA_VERSIONS.json: the committed copy is the one read, and the check neither needs one here nor writes one.
      expect(fs.existsSync(path.join(dir, 'SCHEMA_VERSIONS.json'))).toBe(false);
      expect(main(['--check', '--out', dir])).toBe(1);
      expect(fs.existsSync(path.join(dir, 'SCHEMA_VERSIONS.json'))).toBe(false);
      const printed = stderr.mock.calls.map((c) => String(c[0])).join('');
      expect(printed).not.toContain('SCHEMA_VERSIONS');
      // The fix regenerates the directory that was checked, not the committed one.
      expect(printed).toContain(
        `out of date: enums.ts, index.ts, metadata.ts, model.ts, names.ts, validators.ts; run: yarn workspace @cfq/schema-gen generate --out ${shellQuote(dir)}`,
      );
      expect(printed).toContain('not generated: stale.ts; delete them');
    } finally {
      stderr.mockRestore();
      stdout.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
