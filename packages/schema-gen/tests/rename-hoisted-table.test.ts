// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { complianceViolations } from '../src/compliance';
import { buildModel } from '../src/generate-model';
import { loadDocuments, LoadResult, Overrides } from '../src/load';
import { QUICKSIGHT_TYPES, RegistrySchema } from '../src/types';
import { loadFixture } from './fixtures/load-fixture';
import { committedRootExports } from './helpers/root-exports';

// The `rename.hoisted` table of overrides.json names types hoisted from inline members. The generator refuses an entry that no
// hoisted type takes, and a name another generated type holds, but it never reads the API reference of @cfq/core: it cannot know
// that a plain name is a root export, or that an entry has stopped being needed. These rows do, from the committed API.md, so each
// rename in the table is a reviewed edit and none outlives its reason. An entry has three reasons: a generated type holds the
// type's plain name, a root export does, or jsii refuses the plain name (an I followed by a capital). The build checks the first, the
// committed API.md gives the second, and the third is read from the compliance check, which the build does not run.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');

type Table = Record<string, string>;

const withTable = (hoisted: Table): Overrides => ({ add: {}, patch: {}, rename: { hoisted } });

/** overrides.json as the repository holds it. */
function committedOverrides(): Overrides {
  return JSON.parse(fs.readFileSync(path.join(PKG, 'overrides.json'), 'utf8')) as Overrides;
}

/**
 * The committed overrides with `hoisted` as the hoisted table. Everything else the file holds stays, the definition renames
 * included: the committed schemas load only with them.
 */
const withCommittedTable = (hoisted: Table): Overrides => {
  const committed = committedOverrides();
  return { ...committed, rename: { ...committed.rename, hoisted } };
};

/** The table as overrides.json holds it. */
function committedTable(): Table {
  return (committedOverrides().rename as { hoisted?: Table } | undefined)?.hoisted ?? {};
}

/** The committed schemas and variants, loaded with the given overrides in place of overrides.json. */
function loadCommitted(overrides: Overrides): LoadResult {
  const resources = QUICKSIGHT_TYPES.map((t) => ({
    short: t.short,
    typeName: t.typeName,
    schema: JSON.parse(fs.readFileSync(path.join(SCHEMAS, t.file), 'utf8')) as RegistrySchema,
  }));
  const listed = (
    JSON.parse(fs.readFileSync(path.join(PKG, 'variants.json'), 'utf8')) as { variants: string[] }
  ).variants;
  return loadDocuments(resources, overrides, listed);
}

type Need = 'collision' | 'root export' | 'jsii name' | 'not needed';

/**
 * Why the entry `key` of `table` is needed. `load` loads the schemas with a table: without the entry, the build is either refused
 * (a generated type holds the type's plain name) or the type is named like a root export, or the type's plain name is one jsii
 * refuses (an I followed by a capital reads as a behavioral interface). The build runs no compliance check, so that last reason is
 * read from the model the build without the entry made. An entry for which none holds names a type that needed no help, and is stale.
 */
function needFor(
  load: (table: Table) => LoadResult,
  table: Table,
  key: string,
  roots: ReadonlySet<string>,
): Need {
  const rest = Object.fromEntries(Object.entries(table).filter(([k]) => k !== key));
  let violations: string[];
  try {
    violations = complianceViolations(buildModel(load(rest)));
  } catch (err) {
    // Only a collision is a reason: any other refusal is a defect of the table or the build, and says so.
    if (err instanceof Error && err.message.startsWith('type name collision')) return 'collision';
    throw err;
  }
  const plain = key.split('.').pop()!;
  if (roots.has(plain)) return 'root export';
  return violations.some((v) => v.startsWith(`jsii: ${plain}: type name `))
    ? 'jsii name'
    : 'not needed';
}

/** The keys of the entries of `table` whose name is a root export. */
function rootExportEntries(table: Table, roots: ReadonlySet<string>): string[] {
  return Object.entries(table)
    .filter(([, name]) => roots.has(name))
    .map(([key]) => key);
}

describe('the rename.hoisted table of overrides.json agrees with the root exports of @cfq/core', () => {
  let roots: Set<string>;
  let table: Table;
  const load = (t: Table): LoadResult => loadCommitted(withCommittedTable(t));
  beforeAll(() => {
    roots = committedRootExports();
    table = committedTable();
  });

  it('is read from overrides.json: it holds the entry for the resource type of a Space (control)', () => {
    // Every rename is a reviewed edit: a change to the table changes this row.
    expect(table).toEqual({ 'SpaceResourceItem.ResourceType': 'SpaceResourceType' });
  });

  it('builds the committed schemas with the whole table, so a refusal without one entry is that entry (control)', () => {
    // needFor takes any name collision as the reason an entry is needed. A table that collides on its own, say because one entry
    // names a type another holds, would make every entry read as needed, so the whole table is built first.
    expect(() => buildModel(load(table))).not.toThrow();
  });

  it('names no hoisted type after a root export', () => {
    expect(rootExportEntries(table, roots)).toEqual([]);
  });

  it('holds only entries that are needed: without one, the build is refused or its type takes a name a root export or jsii refuses', () => {
    const unneeded = Object.keys(table).filter(
      (key) => needFor(load, table, key, roots) === 'not needed',
    );
    expect(unneeded).toEqual([]);
  });
});

describe('the check that an entry is needed, on the fixture', () => {
  /** The fixture with a root property `Status`, an inline enum hoisted from the resource's own struct. */
  const withStatus = (s: RegistrySchema): RegistrySchema => ({
    ...s,
    properties: { ...s.properties, Status: { type: 'string', enum: ['ON', 'OFF'] } },
  });
  /** `withStatus` and a definition named `Status`, which the hoisted enum then collides with. */
  const withStatusDefinition = (s: RegistrySchema): RegistrySchema => {
    const withEnum = withStatus(s);
    return {
      ...withEnum,
      definitions: { ...withEnum.definitions, Status: { type: 'string', enum: ['A'] } },
    };
  };
  const table = { 'WidgetResource.Status': 'WidgetStatus' };
  const loadWith =
    (mutate: (s: RegistrySchema) => RegistrySchema) =>
    (t: Table): LoadResult =>
      loadFixture(mutate, [], withTable(t));
  const key = 'WidgetResource.Status';

  it('needs an entry whose plain name is a root export, and says so', () => {
    expect(needFor(loadWith(withStatus), table, key, new Set(['Status']))).toBe('root export');
  });

  it('needs an entry whose plain name a generated type holds, and says so', () => {
    expect(needFor(loadWith(withStatusDefinition), table, key, new Set())).toBe('collision');
  });

  describe('with an inline enum whose plain name jsii refuses', () => {
    /** The fixture with a root property `IAMSettings`: an I and a capital, which jsii reads as a behavioral interface. */
    const withIamSettings = (s: RegistrySchema): RegistrySchema => ({
      ...s,
      properties: { ...s.properties, IAMSettings: { type: 'string', enum: ['ON', 'OFF'] } },
    });
    const iamKey = 'WidgetResource.IAMSettings';
    const iamTable = { [iamKey]: 'IamSettings' };

    it('needs the entry, which the build alone does not show: it accepts the plain name and the compliance check refuses it', () => {
      const plain = buildModel(loadWith(withIamSettings)({}));
      expect(
        complianceViolations(plain).some((v) => v.startsWith('jsii: IAMSettings: type name ')),
      ).toBe(true);
      expect(needFor(loadWith(withIamSettings), iamTable, iamKey, new Set())).toBe('jsii name');
    });

    it('reads a root export first when the plain name is one too', () => {
      expect(needFor(loadWith(withIamSettings), iamTable, iamKey, new Set(['IAMSettings']))).toBe(
        'root export',
      );
    });
  });

  it('flags an entry whose plain name is neither a root export nor held by a generated type', () => {
    expect(needFor(loadWith(withStatus), table, key, new Set(['Unrelated']))).toBe('not needed');
  });

  it('judges each entry by itself: the other entries stay in the table it builds without it', () => {
    const two = { ...table, 'WidgetDefinition.Options': 'WidgetDefinitionOptions' };
    expect(needFor(loadWith(withStatus), two, key, new Set(['Status']))).toBe('root export');
    expect(
      needFor(loadWith(withStatus), two, 'WidgetDefinition.Options', new Set(['Status'])),
    ).toBe('not needed');
  });

  describe('with two entries that each have their own reason', () => {
    /** `withStatus` and a definition named `Options`, which the inline object WidgetDefinition.Options is hoisted beside. */
    const withStatusAndOptions = (s: RegistrySchema): RegistrySchema => {
      const withEnum = withStatus(s);
      return {
        ...withEnum,
        definitions: { ...withEnum.definitions, Options: { type: 'string', enum: ['A'] } },
      };
    };
    const both = { ...table, 'WidgetDefinition.Options': 'WidgetDefinitionOptions' };

    it('needs the entry whose plain name a definition holds, and says so', () => {
      expect(
        needFor(loadWith(withStatusAndOptions), both, 'WidgetDefinition.Options', new Set()),
      ).toBe('collision');
    });

    it('does not need the entry that prevents nothing, however many collisions the other entry prevents', () => {
      // Built without Status alone, the table still holds the Options entry and builds. A check that dropped every entry would build
      // with Options unnamed, meet its collision, and read Status as needed too.
      expect(needFor(loadWith(withStatusAndOptions), both, key, new Set())).toBe('not needed');
    });

    it('still reads the entry as a root export when its plain name is one', () => {
      expect(needFor(loadWith(withStatusAndOptions), both, key, new Set(['Status']))).toBe(
        'root export',
      );
    });
  });
});

describe('the check that no entry takes the name of a root export, on planted tables', () => {
  const roots = new Set(['Dashboard', 'ResourceType']);

  it('flags the entry whose name is a root export, and only that one', () => {
    const planted = {
      'WidgetResource.Status': 'Dashboard',
      'WidgetDefinition.Options': 'WidgetDefinitionOptions',
    };
    expect(rootExportEntries(planted, roots)).toEqual(['WidgetResource.Status']);
  });

  it('flags nothing in a table whose names are no root export (control)', () => {
    expect(rootExportEntries({ 'WidgetResource.Status': 'WidgetStatus' }, roots)).toEqual([]);
  });
});
