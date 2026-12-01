// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { QUICKSIGHT_TYPES, RegistrySchema, SchemaNode } from '../src/types';
import { loadGenerated } from './helpers/run-generated';

// A validator given a resource type still enforces that type's own Tag.Value minimum, read against what @cfq/core ships: the
// committed schemas and the committed validators, called through validateResourceProperties as a construct calls them. The schemas
// disagree on the minimum (Dashboard states 1, Space 0), so one call each way pins both directions on a real schema. The call that
// names no resource type, which applies only the bound every Tag holder agrees on, is pinned in tag-value-bounds.test.ts. A row
// marked (control) checks a premise the other rows rest on.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');
const GENERATED = path.resolve(PKG, '..', 'core', 'src', 'generated');

type Violation = { path: string; message: string };
type Validators = Record<string, (...a: unknown[]) => Violation[]>;

const generatedFile = (name: string): string => fs.readFileSync(path.join(GENERATED, name), 'utf8');

/** The Tag.Value node the committed schema of the resource `short` states. */
function tagValueOf(short: string): SchemaNode | undefined {
  const file = QUICKSIGHT_TYPES.find((t) => t.short === short)!.file;
  const schema = JSON.parse(fs.readFileSync(path.join(SCHEMAS, file), 'utf8')) as RegistrySchema;
  return schema.definitions['Tag']?.properties?.['Value'];
}

describe('validateResourceProperties enforces the Tag.Value minimum of the resource type it is given', () => {
  let dir: string;
  let v: Validators;
  beforeAll(() => {
    const g = loadGenerated(
      { 'validators.ts': generatedFile('validators.ts'), 'names.ts': generatedFile('names.ts') },
      'validators.ts',
    );
    dir = g.dir;
    v = g.mod as Validators;
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const tags = (value: string) => [{ Key: 'k', Value: value }];
  /** A Dashboard and a Space that their schemas accept, but for the tags. */
  const dashboard = (value: string) => ({
    AwsAccountId: '123456789012',
    DashboardId: 'dash-1',
    Name: 'Sales',
    Tags: tags(value),
  });
  const space = (value: string) => ({
    AwsAccountId: '123456789012',
    SpaceId: 'space-1',
    Name: 'Team',
    Tags: tags(value),
  });
  const validate = (resourceType: string, props: unknown): Violation[] =>
    v.validateResourceProperties!(resourceType, props);

  it('reads the two minimums from the schemas: Dashboard states 1 and Space 0 (control)', () => {
    expect(tagValueOf('Dashboard')?.minLength).toBe(1);
    expect(tagValueOf('Space')?.minLength ?? 0).toBe(0);
  });

  it('accepts both shapes with a tag value every schema allows (control)', () => {
    expect(validate('Dashboard', dashboard('v'))).toEqual([]);
    expect(validate('Space', space('v'))).toEqual([]);
  });

  it('refuses an empty tag value for Dashboard, on the minimum its schema states', () => {
    const value = tagValueOf('Dashboard')!;
    expect(validate('Dashboard', dashboard(''))).toEqual([
      {
        path: '/Tags/0/Value',
        message: `string length 0 outside [${value.minLength}, ${value.maxLength}]`,
      },
    ]);
  });

  it('accepts the same tags for Space, whose schema states minLength 0', () => {
    expect(validate('Space', space(''))).toEqual([]);
  });

  it('still checks the tags of a Space against the bounds its schema states: a value past maxLength is refused (control)', () => {
    const value = tagValueOf('Space')!;
    const long = 'x'.repeat(value.maxLength! + 1);
    expect(validate('Space', space(long))).toEqual([
      {
        path: '/Tags/0/Value',
        message: `string length ${long.length} outside [${value.minLength ?? 0}, ${value.maxLength}]`,
      },
    ]);
  });
});
