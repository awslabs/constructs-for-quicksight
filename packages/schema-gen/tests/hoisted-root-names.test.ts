// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { LoadResult, loadSchemas } from '../src/load';
import { memberName } from '../src/naming';
import { SchemaNode } from '../src/types';
import { rootExports } from './helpers/root-exports';

// Rows for hoisted names, read against what @cfq/core ships: the committed schemas, the committed generated files and the committed
// API.md. A type hoisted from an inline member never takes the name of a root export of @cfq/core, because jsii puts both in one
// assembly, and C#, Java and Python code that imports both namespaces then sees two types of one name. A row marked (control)
// checks a premise the other rows rest on.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');
const CORE = path.resolve(PKG, '..', 'core');
const GENERATED = path.join(CORE, 'src', 'generated');

const generatedFile = (name: string): string => fs.readFileSync(path.join(GENERATED, name), 'utf8');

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
  /** The member's CloudFormation name: the name the hoist rule gives the type when no root export holds it. */
  readonly cfn: string;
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
  const visit = (owner: string, node: SchemaNode): void => {
    for (const cfn of Object.keys(node.properties ?? {}).sort()) {
      const child = node.properties![cfn]!;
      const inlineObject = child.type === 'object' && child.properties !== undefined;
      const inlineEnum = child.type === 'string' && child.enum !== undefined;
      if (!inlineObject && !inlineEnum) continue;
      const type = model.get(owner)?.get(memberName(cfn));
      if (type === undefined) throw new Error(`model.ts has no member ${owner}.${memberName(cfn)}`);
      out.push({ owner, cfn, type });
      if (inlineObject) visit(type, child);
    }
  };
  for (const [name, def] of loaded.definitions) {
    if (def.type === 'object' && def.properties !== undefined) visit(name, def);
  }
  for (const r of loaded.resources) {
    visit(`${r.short}Resource`, { type: 'object', properties: r.schema.properties });
  }
  return out;
}

describe('a hoisted type never takes the name of a root export of @cfq/core', () => {
  let api: string;
  let rootTypes: Set<string>;
  let model: Map<string, Map<string, string>>;
  let enums: Map<string, [string, string][]>;
  let hoists: Hoist[];
  beforeAll(() => {
    api = fs.readFileSync(path.join(CORE, 'API.md'), 'utf8');
    // The root namespace's jsii types as API.md lists them, `@cfq/core.<Name>`: one segment, so the generated submodule is left out.
    rootTypes = rootExports(api);
    model = interfaceMembers(generatedFile('model.ts'));
    enums = enumMembers(generatedFile('enums.ts'));
    hoists = hoistsOf(
      loadSchemas(SCHEMAS, path.join(PKG, 'overrides.json'), path.join(PKG, 'variants.json')),
      model,
    );
  });

  it('reads the root exports and every committed hoist it checks: the root ResourceType is listed (control)', () => {
    expect(rootTypes.has('ResourceType')).toBe(true);
    expect(rootTypes.has('Dashboard')).toBe(true);
    expect(rootTypes.size).toBeGreaterThan(100);
    expect(hoists.map((h) => `${h.owner}.${h.cfn}`)).toEqual(
      expect.arrayContaining([
        'BrandResource.BrandStatus',
        'BrandResource.VersionStatus',
        'RefreshOnDay.DayOfWeek',
        'RefreshScheduleMap.RefreshType',
        'RefreshScheduleMap.ScheduleFrequency',
        'ScheduleFrequency.Interval',
        'ScheduleFrequency.RefreshOnDay',
        'SpaceResourceItem.ResourceType',
      ]),
    );
  });

  it('hoists SpaceResource.ResourceType as SpaceResourceType, and the generated module carries no second ResourceType', () => {
    expect(model.get('SpaceResourceItem')?.get('resourceType')).toBe('SpaceResourceType');
    expect(enums.get('SpaceResourceType')).toEqual([
      ['TOPIC', 'TOPIC'],
      ['DASHBOARD', 'DASHBOARD'],
      ['KNOWLEDGE_BASE', 'KNOWLEDGE_BASE'],
      ['ACTION_CONNECTOR', 'ACTION_CONNECTOR'],
      ['DATA_SET', 'DATA_SET'],
    ]);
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

  it('gives no hoisted type the name of a root export, so the clash check covers the root export list', () => {
    expect(hoists.filter((h) => rootTypes.has(h.type))).toEqual([]);
  });

  it('keeps the plain member name for a hoisted type whose name is no root export (control)', () => {
    const plain = hoists.filter((h) => !rootTypes.has(h.cfn));
    expect(plain.length).toBeGreaterThanOrEqual(7);
    for (const h of plain) {
      expect([`${h.owner}.${h.cfn}`, h.type]).toEqual([`${h.owner}.${h.cfn}`, h.cfn]);
      expect([h.type, enums.has(h.type) || model.has(h.type)]).toEqual([h.type, true]);
    }
  });
});
