// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { QUICKSIGHT_TYPES, RegistrySchema } from '../src/types';
import { loadGenerated } from './helpers/run-generated';

// Rows for Tag.Value, read against what @cfq/core ships: the committed schemas and the committed generated validators and names.
// A validator given a resource type applies the bound that resource's own schema states. A row marked (control) checks a premise
// the other rows rest on.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');
const CORE = path.resolve(PKG, '..', 'core');
const GENERATED = path.join(CORE, 'src', 'generated');

const generatedFile = (name: string): string => fs.readFileSync(path.join(GENERATED, name), 'utf8');
const schemaOf = (file: string): RegistrySchema =>
  JSON.parse(fs.readFileSync(path.join(SCHEMAS, file), 'utf8')) as RegistrySchema;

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

  it('applies to every resource whose schema holds Tag the bound that schema states, and RefreshSchedule, whose schema holds no Tag, has no entry (control)', () => {
    const holders: string[] = [];
    for (const t of QUICKSIGHT_TYPES) {
      const value = schemaOf(t.file).definitions['Tag']?.properties?.['Value'];
      if (value === undefined) continue;
      holders.push(t.short);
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
      expect([t.short, emptyValue(t.short)]).toEqual([t.short, expected]);
    }
    // The bounds are read from the schemas, so the loop must have read some: these eleven hold Tag.
    expect(holders).toEqual(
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
    // RefreshSchedule's schema has no Tag definition, no reference to one and no Tags member, so no RefreshSchedule property
    // reaches a Tag, and the variant table rightly has no RefreshSchedule entry.
    const refresh = schemaOf(QUICKSIGHT_TYPES.find((t) => t.short === 'RefreshSchedule')!.file);
    expect(refresh.definitions['Tag']).toBeUndefined();
    expect(JSON.stringify(refresh)).not.toContain('#/definitions/Tag');
    expect(Object.keys(refresh.properties)).not.toContain('Tags');
    expect(holders).not.toContain('RefreshSchedule');
    expect(Object.keys(variants['Tag']?.['Value'] ?? {})).not.toContain('RefreshSchedule');
  });
});
