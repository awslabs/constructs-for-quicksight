// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { emitAll } from '../src/emit';
import { buildModel, Model } from '../src/generate-model';
import { LoadResult, loadSchemas } from '../src/load';
import { memberName } from '../src/naming';
import { SchemaNode } from '../src/types';
import { FIXTURE_API_NAMES, loadFixture } from './fixtures/load-fixture';
import { rootExports } from './helpers/root-exports';

// Rows for the names the generator gives types, read against what @cfq/core ships: the committed schemas, the committed generated
// files and the committed API.md. jsii puts the root namespace of @cfq/core and its generated submodule in one assembly, and C#,
// Java and Python code that imports both namespaces sees two types of one name when a generated type takes a root export's name.
// The generator invents some names: a type hoisted from an inline member (the member's name, or the name rename.hoisted gives it),
// the root struct of a resource, a definition named like a root struct (generated as <Short>ResourceItem) and a definition that
// rename.definitions names apart. None of those takes a root export's name. The other generated types keep the names the schemas
// give them, which the generator does not choose: six of them already share a name with a root export, and a list pins them, so a
// seventh is a reviewed edit of the list. A row marked (control) checks a premise the other rows rest on.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');
const CORE = path.resolve(PKG, '..', 'core');
const GENERATED = path.join(CORE, 'src', 'generated');

const generatedFile = (name: string): string => fs.readFileSync(path.join(GENERATED, name), 'utf8');

/**
 * The schema definitions the committed model generates under a name a root export of @cfq/core also holds. The schemas give the
 * generator those names, and no overrides.json table renames a definition for this reason, so the six stay; code that imports both
 * namespaces qualifies them (`generated.ColumnSchema`). A refresh that brings in another is a failed row, and the person who
 * reads it decides: change the generator to name it apart, or add the name here. Adding it accepts the clash and leaves the
 * generated type public under the schema's name in every jsii language, so a type that has another public name today changes it.
 */
const SHARED_WITH_ROOT_EXPORT = [
  'ColumnSchema',
  'JoinType',
  'ParameterControl',
  'ParentDataSet',
  'SheetControlLayout',
  'SortDirection',
];

/** interface name -> camelCase member -> the member's type, as a generated model.ts writes them. */
function interfaceMembers(text: string): Map<string, Map<string, string>> {
  const file = ts.createSourceFile('model.ts', text, ts.ScriptTarget.ES2022, true);
  const out = new Map<string, Map<string, string>>();
  for (const node of file.statements) {
    if (!ts.isInterfaceDeclaration(node)) continue;
    const members = new Map<string, string>();
    for (const m of node.members) {
      if (ts.isPropertySignature(m) && m.type !== undefined) {
        members.set(m.name.getText(file), m.type.getText(file));
      }
    }
    out.set(node.name.text, members);
  }
  return out;
}

/** enum name -> its [member, value] pairs, as a generated enums.ts writes them. */
function enumMembers(text: string): Map<string, [string, string][]> {
  const file = ts.createSourceFile('enums.ts', text, ts.ScriptTarget.ES2022, true);
  const out = new Map<string, [string, string][]>();
  for (const node of file.statements) {
    if (!ts.isEnumDeclaration(node)) continue;
    out.set(
      node.name.text,
      node.members.map((m): [string, string] => [
        m.name.getText(file),
        m.initializer !== undefined && ts.isStringLiteral(m.initializer) ? m.initializer.text : '',
      ]),
    );
  }
  return out;
}

/** The names a generated model.ts imports. */
function importedNames(text: string): string[] {
  const file = ts.createSourceFile('model.ts', text, ts.ScriptTarget.ES2022, true);
  const names: string[] = [];
  for (const node of file.statements) {
    const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
    if (bindings !== undefined && ts.isNamedImports(bindings)) {
      names.push(...bindings.elements.map((e) => e.name.text));
    }
  }
  return names;
}

interface Hoist {
  /** The generated struct the inline member belongs to. */
  readonly owner: string;
  /** The member's CloudFormation name: the name the hoist rule gives the type when no entry and no root export holds it. */
  readonly cfn: string;
  /**
   * The key overrides.json `rename.hoisted` names the type by: the builder's path to the member, which starts at the definition or
   * the root struct and continues through the inline objects (`RefreshScheduleMap.ScheduleFrequency.Interval`), so it is longer
   * than `owner.cfn` for a type nested in an inline object.
   */
  readonly path: string;
  /** The type model.ts gives the member: the generated name of the hoisted type. */
  readonly type: string;
}

/**
 * Every inline enum and inline object a struct member holds, which is what the builder hoists (an inline type under array items or
 * a map value has no name to hoist under, and the builder refuses it), with the type model.ts gives the member. The definitions are
 * the loader's, so one the loader generated under another name (SpaceResource as SpaceResourceItem) is read under that name, and the
 * members of a hoisted object are read in the struct model.ts gave the hoist.
 */
function hoistsOf(
  loaded: LoadResult,
  model: ReadonlyMap<string, ReadonlyMap<string, string>>,
): Hoist[] {
  const out: Hoist[] = [];
  /** `owner` is the generated struct the members are read in, `at` the builder path of that struct. */
  const visit = (owner: string, at: string, node: SchemaNode): void => {
    for (const cfn of Object.keys(node.properties ?? {}).sort()) {
      const child = node.properties![cfn]!;
      const inlineObject = child.type === 'object' && child.properties !== undefined;
      const inlineEnum = child.type === 'string' && child.enum !== undefined;
      if (!inlineObject && !inlineEnum) continue;
      const type = model.get(owner)?.get(memberName(cfn));
      if (type === undefined) throw new Error(`model.ts has no member ${owner}.${memberName(cfn)}`);
      out.push({ owner, cfn, path: `${at}.${cfn}`, type });
      if (inlineObject) visit(type, `${at}.${cfn}`, child);
    }
  };
  for (const [name, def] of loaded.definitions) {
    if (def.type === 'object' && def.properties !== undefined) visit(name, name, def);
  }
  for (const r of loaded.resources) {
    const root = `${r.short}Resource`;
    visit(root, root, { type: 'object', properties: r.schema.properties });
  }
  return out;
}

/** The path of each hoist whose type takes a name in `roots`. */
function rootExportClashes(hoists: readonly Hoist[], roots: ReadonlySet<string>): string[] {
  return hoists.filter((h) => roots.has(h.type)).map((h) => h.path);
}

/**
 * The names the generator invents for a type that is no hoist: the root struct of each resource, each definition the loader
 * generates as `<Short>ResourceItem`, and each definition `rename.definitions` names apart.
 */
function inventedNames(loaded: LoadResult): string[] {
  return [
    ...loaded.resources.map((r) => `${r.short}Resource`),
    ...loaded.renamed.values(),
    ...loaded.definitionRenames.map((r) => r.generated),
  ];
}

/**
 * The definitions the builder generates as a type: a string with an enum, and an object with members. A map definition is inlined
 * where it is referenced and has no name of its own.
 */
function generatedDefinitions(loaded: LoadResult): string[] {
  return [...loaded.definitions]
    .filter(
      ([, def]) =>
        (def.type === 'string' && def.enum !== undefined) ||
        (def.type === 'object' && def.properties !== undefined),
    )
    .map(([name]) => name);
}

/** The names in `names` that `roots` holds, sorted and each once. */
const heldBy = (names: Iterable<string>, roots: ReadonlySet<string>): string[] =>
  [...new Set(names)].filter((n) => roots.has(n)).sort();

/**
 * The types of `built` that the root-export rows above never read: a struct that is no hoist of `hoists`, no definition
 * `generatedDefinitions` lists and no root struct of `loaded`, by the origin the builder recorded for it, and an enum that is no hoist
 * and no listed definition. `hoistsOf` and `generatedDefinitions` re-read the schemas for what the builder hoists and generates, so a
 * shape they miss is cleared of no clash: it is never checked, and nothing fails. This is what fails.
 */
function unreadTypes(built: Model, hoists: readonly Hoist[], loaded: LoadResult): string[] {
  const hoisted = new Set(hoists.map((h) => h.type));
  const definitions = new Set(generatedDefinitions(loaded));
  const roots = new Set(loaded.resources.map((r) => `${r.short}Resource`));
  const read = { hoisted, definition: definitions, resource: roots };
  return [
    ...built.structs
      .filter((s) => !read[s.origin].has(s.name))
      .map((s) => `${s.origin} struct ${s.name}`),
    ...built.enums
      .filter((e) => !hoisted.has(e.name) && !definitions.has(e.name))
      .map((e) => `enum ${e.name}`),
  ];
}

describe('the names the generator gives types, and the root exports of @cfq/core', () => {
  let api: string;
  let rootTypes: Set<string>;
  let loaded: LoadResult;
  let built: Model;
  let model: Map<string, Map<string, string>>;
  let enums: Map<string, [string, string][]>;
  let hoists: Hoist[];
  let table: ReadonlyMap<string, string>;
  beforeAll(() => {
    api = fs.readFileSync(path.join(CORE, 'API.md'), 'utf8');
    // The root namespace's jsii types as API.md lists them, `@cfq/core.<Name>`: one segment, so the generated submodule is left out.
    rootTypes = rootExports(api);
    model = interfaceMembers(generatedFile('model.ts'));
    enums = enumMembers(generatedFile('enums.ts'));
    loaded = loadSchemas(
      SCHEMAS,
      path.join(PKG, 'overrides.json'),
      path.join(PKG, 'variants.json'),
    );
    built = buildModel(loaded);
    hoists = hoistsOf(loaded, model);
    table = loaded.hoistedNames;
  });

  describe('a hoisted type', () => {
    it('reads every type the builder generates: each is a hoist, a generated definition or a root struct (control)', () => {
      // The rows below read the schemas for what the builder makes of them, which re-implements its rules. The origin it recorded for
      // each struct is the check on that: a shape the readers miss, a definition that is only a oneOf say, would be in no list.
      expect(unreadTypes(built, hoists, loaded)).toEqual([]);
      expect(built.structs.length).toBeGreaterThan(800);
      expect(built.enums.length).toBeGreaterThan(200);
      expect(new Set(built.structs.map((s) => s.origin))).toEqual(
        new Set(['definition', 'hoisted', 'resource']),
      );
    });

    it('reads the root exports and every committed hoist it checks: the root ResourceType is listed (control)', () => {
      expect(rootTypes.has('ResourceType')).toBe(true);
      expect(rootTypes.has('Dashboard')).toBe(true);
      expect(rootTypes.size).toBeGreaterThan(100);
      // The paths are the builder's, so a type nested in an inline object is keyed through it, as rename.hoisted keys it.
      expect(hoists.map((h) => h.path)).toEqual(
        expect.arrayContaining([
          'BrandResource.BrandStatus',
          'BrandResource.VersionStatus',
          'RefreshScheduleMap.RefreshType',
          'RefreshScheduleMap.ScheduleFrequency',
          'RefreshScheduleMap.ScheduleFrequency.Interval',
          'RefreshScheduleMap.ScheduleFrequency.RefreshOnDay',
          'RefreshScheduleMap.ScheduleFrequency.RefreshOnDay.DayOfWeek',
          'SpaceResourceItem.ResourceType',
        ]),
      );
    });

    it('hoists SpaceResourceItem.ResourceType as SpaceResourceType, and the generated module carries no second ResourceType', () => {
      expect(model.get('SpaceResourceItem')?.get('resourceType')).toBe('SpaceResourceType');
      // The values are the schema's own, read from the loader, so a refresh that adds one changes no expectation in this row.
      const stated = loaded.definitions.get('SpaceResourceItem')?.properties?.ResourceType?.enum;
      expect(stated?.length).toBeGreaterThan(0);
      expect(enums.get('SpaceResourceType')?.map(([, value]) => value)).toEqual(stated);
      expect(enums.has('ResourceType')).toBe(false);
      expect(model.has('ResourceType')).toBe(false);
      const typedResourceType = [...model].flatMap(([name, members]) =>
        [...members]
          .filter(([, type]) => /\bResourceType\b/.test(type))
          .map(([member]) => `${name}.${member}`),
      );
      expect(typedResourceType).toEqual([]);
      expect(importedNames(generatedFile('model.ts'))).not.toContain('ResourceType');
      // API.md, which jsii-docgen writes from the compiled model, follows the rename.
      expect(api).toContain('id="@cfq/core.generated.SpaceResourceType"');
      expect(api).not.toContain('id="@cfq/core.generated.ResourceType"');
    });

    it('never takes the name of a root export, so the clash check covers the root export list', () => {
      expect(rootExportClashes(hoists, rootTypes)).toEqual([]);
    });

    it('keeps the plain member name when no entry names the type and no root export holds the name (control)', () => {
      // A hoist an entry names is checked below: following the collision remedy gives its type another name on purpose.
      const plain = hoists.filter((h) => !rootTypes.has(h.cfn) && !table.has(h.path));
      expect(plain.length).toBeGreaterThanOrEqual(7);
      for (const h of plain) {
        expect([h.path, h.type]).toEqual([h.path, h.cfn]);
        expect([h.type, enums.has(h.type) || model.has(h.type)]).toEqual([h.type, true]);
      }
    });

    it('takes the name its entry gives it, and every entry names one hoist', () => {
      const named = hoists.filter((h) => table.has(h.path));
      expect(named.map((h) => h.path).sort()).toEqual([...table.keys()].sort());
      for (const h of named) expect([h.path, h.type]).toEqual([h.path, table.get(h.path)]);
    });
  });

  describe('the other names the generator invents', () => {
    // The fix for a failed row depends on the kind of name. A root struct is always `<Short>Resource` and a `<Short>ResourceItem`
    // name is the loader's ROOT_CLASH_SUFFIX, so no table in overrides.json changes either: the generator does. A name that
    // rename.definitions gave is changed in its entry.
    it('takes no root export name for a root struct, a definition generated as <Short>ResourceItem or a definition named apart', () => {
      expect(heldBy(inventedNames(loaded), rootTypes)).toEqual([]);
    });

    it('reads them: each resource has a root struct, and SpaceResource is generated as SpaceResourceItem (control)', () => {
      const invented = inventedNames(loaded);
      expect(invented).toEqual(expect.arrayContaining(['FlowResource', 'SpaceResourceItem']));
      expect(invented).toContain('IamConnectionMetadata');
      expect(loaded.resources.length).toBeGreaterThanOrEqual(17);
      for (const name of invented) {
        expect([name, model.has(name) || enums.has(name)]).toEqual([name, true]);
      }
    });
  });

  describe('a definition keeps the name the schema gives it', () => {
    it('shares a name with a root export only where this list says so', () => {
      expect(heldBy(generatedDefinitions(loaded), rootTypes)).toEqual(SHARED_WITH_ROOT_EXPORT);
    });

    it('lists generated types, each one in model.ts or enums.ts (control)', () => {
      for (const name of SHARED_WITH_ROOT_EXPORT) {
        expect([name, model.has(name) || enums.has(name)]).toEqual([name, true]);
      }
    });
  });
});

describe('the root export checks, on the fixture', () => {
  // The fixture with a root property Status: an inline enum the builder hoists under that name.
  let loaded: LoadResult;
  let built: Model;
  let hoists: Hoist[];
  beforeAll(() => {
    loaded = loadFixture((s) => ({
      ...s,
      properties: { ...s.properties, Status: { type: 'string', enum: ['ON', 'OFF'] } },
    }));
    built = buildModel(loaded);
    const model = emitAll(built, FIXTURE_API_NAMES)['model.ts'];
    hoists = hoistsOf(loaded, interfaceMembers(model));
  });

  it('flags the hoist whose type takes a planted root export name, by the path an entry would key it', () => {
    expect(rootExportClashes(hoists, new Set(['Status']))).toEqual(['WidgetResource.Status']);
  });

  it('flags nothing when no hoisted type takes a root export name (control)', () => {
    expect(rootExportClashes(hoists, new Set(['Unrelated']))).toEqual([]);
    // The fixture hoists other types too, so the check read more than the planted one.
    expect(hoists.length).toBeGreaterThan(1);
  });

  it('keys a hoist nested in an inline object through it', () => {
    expect(hoists.map((h) => h.path)).toContain('WidgetDefinition.Options.Density');
  });

  it('flags a planted root struct name, and a definition that shares a name with a root export', () => {
    expect(heldBy(inventedNames(loaded), new Set(['WidgetResource', 'Unrelated']))).toEqual([
      'WidgetResource',
    ]);
    // Label is a generated object, and LabelMap is a map the builder inlines, so it holds no name.
    expect(heldBy(generatedDefinitions(loaded), new Set(['Label', 'LabelMap']))).toEqual(['Label']);
  });

  it('flags nothing when no root export holds a name the generator gives (control)', () => {
    expect(heldBy(inventedNames(loaded), new Set(['Unrelated']))).toEqual([]);
    expect(heldBy(generatedDefinitions(loaded), new Set(['Unrelated']))).toEqual([]);
    expect(generatedDefinitions(loaded).length).toBeGreaterThan(5);
  });

  it('reads every type the builder generates when the lists are whole (control)', () => {
    expect(unreadTypes(built, hoists, loaded)).toEqual([]);
    // The check read something: the fixture has hoists, definitions and a root struct.
    expect(new Set(built.structs.map((s) => s.origin))).toEqual(
      new Set(['definition', 'hoisted', 'resource']),
    );
  });

  it('finds a hoist the reader left out, by the origin the builder recorded (must-flag)', () => {
    expect(unreadTypes(built, [], loaded)).toEqual(
      expect.arrayContaining(['enum Status', 'hoisted struct Options']),
    );
    const withoutStatus = hoists.filter((h) => h.path !== 'WidgetResource.Status');
    expect(unreadTypes(built, withoutStatus, loaded)).toEqual(['enum Status']);
  });

  it('finds a definition the reader skips and a root struct it lacks (must-flag)', () => {
    const skipped = { ...loaded, definitions: new Map(loaded.definitions) };
    skipped.definitions.delete('Label');
    expect(unreadTypes(built, hoists, skipped)).toEqual(['definition struct Label']);
    expect(unreadTypes(built, hoists, { ...loaded, resources: [] })).toEqual([
      'resource struct WidgetResource',
    ]);
  });
});
