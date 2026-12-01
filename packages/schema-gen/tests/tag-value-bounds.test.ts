// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildModel, Model, TypeRef } from '../src/generate-model';
import { LoadResult } from '../src/load';
import { QUICKSIGHT_TYPES, RegistrySchema, SchemaNode } from '../src/types';
import { loadGenerated } from './helpers/run-generated';
import { loadCommitted, SCHEMAS, tagValuesRead } from './helpers/tag-values';

// Rows for Tag.Value, read against what @cfq/core ships: the committed schemas and the committed generated validators and names.
// A validator given a resource type applies the bound that resource's own schema states, as the generator read it: the expected
// bounds and holders come from the loaded schemas (the documents after the overrides, and the per-resource bounds the merge keeps),
// since a rename or a patch on Tag changes what the validators say and not what the schema file does. One row, marked (control),
// holds the premise that for the committed schemas the two agree. The first group of rows reads the committed validators; the
// second reads the built model, which decides which resources a bound reaches. A row marked (control) checks a premise the other
// rows rest on.

const PKG = path.resolve(__dirname, '..');
const CORE = path.resolve(PKG, '..', 'core');
const GENERATED = path.join(CORE, 'src', 'generated');

const generatedFile = (name: string): string => fs.readFileSync(path.join(GENERATED, name), 'utf8');
const schemaOf = (file: string): RegistrySchema =>
  JSON.parse(fs.readFileSync(path.join(SCHEMAS, file), 'utf8')) as RegistrySchema;

/** The committed schemas as the generator loads them, once for the file. */
let loaded: LoadResult;
beforeAll(() => {
  loaded = loadCommitted();
});

type Violation = { path: string; message: string };
type Validators = Record<string, (...a: unknown[]) => Violation[]>;
type Variants = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, unknown>>>>>
>;

describe('Tag.Value is bounded by the schema of the resource a validator is given', () => {
  // The committed validators, which read CONSTRAINT_VARIANTS from the committed names.ts.
  let dir: string;
  let v: Validators;
  let variants: Variants;
  beforeAll(() => {
    const g = loadGenerated(
      { 'validators.ts': generatedFile('validators.ts'), 'names.ts': generatedFile('names.ts') },
      'validators.ts',
    );
    dir = g.dir;
    v = g.mod as Validators;
    const names = loadGenerated({ 'names.ts': generatedFile('names.ts') }, 'names.ts');
    fs.rmSync(names.dir, { recursive: true, force: true });
    variants = (names.mod as unknown as { CONSTRAINT_VARIANTS: Variants }).CONSTRAINT_VARIANTS;
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const emptyValue = (resourceType: string): Violation[] =>
    v.validateTag!({ Key: 'env', Value: '' }, '', resourceType);

  it('refuses an empty tag value for Dashboard, whose schema states minLength 1 (control)', () => {
    expect(emptyValue('Dashboard')).toEqual([
      { path: '/Value', message: 'string length 0 outside [1, 256]' },
    ]);
  });

  it('accepts an empty tag value for Brand and Space, whose schemas state minLength 0 (control)', () => {
    expect(emptyValue('Brand')).toEqual([]);
    expect(emptyValue('Space')).toEqual([]);
  });

  it('accepts an empty tag value when no resource type is given: only the bound every Tag holder agrees on applies (control)', () => {
    // The loosest default is the design: a keyword the schemas dispute applies only for the resource type a validator is given.
    expect(v.validateTag!({ Key: 'env', Value: '' })).toEqual([]);
    expect(v.validateTag!({ Key: 'env', Value: '' }, '', undefined)).toEqual([]);
    // The agreed bound still holds without a resource type: every holder states maxLength 256.
    expect(v.validateTag!({ Key: 'env', Value: 'x'.repeat(257) })).toEqual([
      { path: '/Value', message: 'string length 257 outside [0, 256]' },
    ]);
  });

  it('applies to every resource that holds Tag the bound the generator read for it, and RefreshSchedule, whose document holds no Tag, has no entry', () => {
    const read = tagValuesRead(loaded);
    for (const [short, value] of read) {
      const min = value.minLength ?? 0;
      const expected =
        min >= 1
          ? [
              {
                path: '/Value',
                message: `string length 0 outside [${min}, ${value.maxLength ?? 'unbounded'}]`,
              },
            ]
          : [];
      // The resource name rides along, so a failure names the resource.
      expect([short, emptyValue(short)]).toEqual([short, expected]);
    }
    // The bounds are read from the loaded schemas, so the loop must have read some: at least these hold Tag. The second group of
    // rows pins the whole list.
    expect([...read.keys()]).toEqual(
      expect.arrayContaining([
        'Analysis',
        'Brand',
        'Dashboard',
        'DataSet',
        'DataSource',
        'Folder',
        'Space',
        'Template',
        'Theme',
        'Topic',
        'VpcConnection',
      ]),
    );
    // RefreshSchedule's document, as the loader hands it over, has no Tag definition, no reference to one and no Tags member, so no
    // RefreshSchedule property reaches a Tag, and the variant table rightly has no RefreshSchedule entry.
    const refresh = loaded.resources.find((r) => r.short === 'RefreshSchedule')!.schema;
    expect(refresh.definitions['Tag']).toBeUndefined();
    expect(JSON.stringify(refresh)).not.toContain('#/definitions/Tag');
    expect(Object.keys(refresh.properties)).not.toContain('Tags');
    expect(read.has('RefreshSchedule')).toBe(false);
    expect(Object.keys(variants['Tag']!['Value']!)).not.toContain('RefreshSchedule');
  });

  it('agrees with the schema files on the holders of Tag and the bounds each states, for the committed schemas (control)', () => {
    // Every other row reads what the generator read. This is the one row that reads the files: for the schemas committed here the
    // two are the same, and a patch or a rename that makes them differ changes this row and none of the others.
    const files = new Map<string, SchemaNode>();
    for (const t of QUICKSIGHT_TYPES) {
      const value = schemaOf(t.file).definitions['Tag']?.properties?.['Value'];
      if (value !== undefined) files.set(t.short, value);
    }
    const read = tagValuesRead(loaded);
    expect([...read.keys()].sort()).toEqual([...files.keys()].sort());
    expect(files.size).toBeGreaterThan(0);
    for (const [short, value] of files) {
      const got = read.get(short)!;
      expect([short, got.minLength ?? 0, got.maxLength]).toEqual([
        short,
        value.minLength ?? 0,
        value.maxLength,
      ]);
    }
  });
});

/**
 * The names of the structs `root` reaches through its members, through array items and map values, `root` included. The struct
 * validators follow these edges, so a resource gets the Tag.Value bound of its own schema only when this walk leads from its root
 * struct to Tag.
 */
function reachableStructs(model: Pick<Model, 'structs'>, root: string): Set<string> {
  const byName = new Map(model.structs.map((s) => [s.name, s]));
  const named = (t: TypeRef): string[] =>
    t.kind === 'struct'
      ? [t.name]
      : t.kind === 'array'
        ? named(t.items)
        : t.kind === 'map'
          ? named(t.values)
          : [];
  const seen = new Set<string>();
  const visit = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const m of byName.get(name)?.members ?? []) named(m.type).forEach(visit);
  };
  visit(root);
  return seen;
}

/** The resources whose schemas hold a Tag definition with a Value member, which is every resource with a Tag.Value bound of its own. */
const TAG_HOLDERS = [
  'ActionConnector',
  'Analysis',
  'Brand',
  'Dashboard',
  'DataSet',
  'DataSource',
  'Folder',
  'KnowledgeBase',
  'Space',
  'Template',
  'Theme',
  'Topic',
  'TopicV2',
  'VpcConnection',
];

// The validators walk the definitions the loader merges, not the schema files: a definition several schemas share holds the union of
// their members, so a refresh that gives one of them a Tags member would let a resource reach Tag through it with no Tag definition of
// its own. The rows above read the bounds each resource states and cannot show that. These read the built model.
describe('the structs a resource reaches in the built model decide which Tag.Value bound applies', () => {
  let model: Model;
  let variants: Variants;
  beforeAll(() => {
    model = buildModel(loaded);
    const names = loadGenerated({ 'names.ts': generatedFile('names.ts') }, 'names.ts');
    fs.rmSync(names.dir, { recursive: true, force: true });
    variants = (names.mod as unknown as { CONSTRAINT_VARIANTS: Variants }).CONSTRAINT_VARIANTS;
  });

  it('reaches Tag from a resource exactly when the generated names key that resource under Tag.Value', () => {
    const keyed = Object.keys(variants['Tag']!['Value']!);
    for (const r of model.resources) {
      // The resource name rides along, so a failure names the resource.
      expect([r.short, reachableStructs(model, r.structName).has('Tag')]).toEqual([
        r.short,
        keyed.includes(r.short),
      ]);
    }
  });

  it('keys exactly the resources that hold Tag as the generator read them, and pins the list so a change to it is a reviewed edit', () => {
    const read = [...tagValuesRead(loaded).keys()].sort();
    expect(read).toEqual(TAG_HOLDERS);
    expect(Object.keys(variants['Tag']!['Value']!).sort()).toEqual(TAG_HOLDERS);
  });

  it('reads every resource the model builds, and some reach Tag and some do not (control)', () => {
    expect(model.resources.map((r) => r.short).sort()).toEqual(
      QUICKSIGHT_TYPES.map((t) => t.short).sort(),
    );
    const reaching = model.resources.filter((r) =>
      reachableStructs(model, r.structName).has('Tag'),
    );
    expect(reaching.length).toBeGreaterThan(0);
    expect(reaching.length).toBeLessThan(model.resources.length);
    // KnowledgeBase holds Tag, and Flow and RefreshSchedule do not: the walk tells them apart.
    expect(reachableStructs(model, 'KnowledgeBaseResource').has('Tag')).toBe(true);
    expect(reachableStructs(model, 'FlowResource').has('Tag')).toBe(false);
    expect(reachableStructs(model, 'RefreshScheduleResource').has('Tag')).toBe(false);
  });

  it('follows a struct through array items, map values and nested structs, and finds nothing where no edge leads (control)', () => {
    const member = (type: TypeRef) => ({ cfnName: 'M', name: 'm', type, required: false });
    const struct = (name: string, ...members: TypeRef[]) => ({
      name,
      origin: 'definition' as const,
      members: members.map(member),
      variant: false,
      constraintVariants: {},
    });
    const planted: Pick<Model, 'structs'> = {
      structs: [
        struct('Root', { kind: 'array', items: { kind: 'struct', name: 'Mid' } }),
        struct('Mid', {
          kind: 'map',
          keyPattern: '^a$',
          values: { kind: 'struct', name: 'Inner' },
        }),
        struct('Inner', { kind: 'struct', name: 'Tag' }, { kind: 'string' }),
        struct('Tag'),
        struct('Alone', { kind: 'struct', name: 'Tag' }),
      ],
    };
    expect([...reachableStructs(planted, 'Root')].sort()).toEqual(['Inner', 'Mid', 'Root', 'Tag']);
    expect([...reachableStructs(planted, 'Mid')].sort()).toEqual(['Inner', 'Mid', 'Tag']);
    // Edges run one way: Alone leads to Tag, and Tag leads nowhere.
    expect([...reachableStructs(planted, 'Alone')].sort()).toEqual(['Alone', 'Tag']);
    expect([...reachableStructs(planted, 'Tag')]).toEqual(['Tag']);
  });
});
