// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { typeNameProblems } from './naming';
import { QUICKSIGHT_TYPES, RegistrySchema, SchemaNode } from './types';

export const CONSTRAINT_KEYWORDS = [
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'minItems',
  'maxItems',
  'insertionOrder',
] as const;
type ConstraintKeyword = (typeof CONSTRAINT_KEYWORDS)[number];

const VARIANT_SENTENCE = 'only one of the attributes can be non-null';

/** Whether a definition says in its own description that it is a variant. */
const describesVariant = (node: SchemaNode): boolean =>
  (node.description ?? '').includes(VARIANT_SENTENCE);

/**
 * Appended to the name of a schema definition that is named like a resource's root struct (`<Short>Resource`, the struct built from
 * the resource's own properties). A patch filed under that name is a patch to the resource's properties, so the loader generates such
 * a definition as `<Short>ResourceItem`. The rule is the loader's alone: `rename.definitions` refuses an entry for a definition of that
 * name, so no overrides.json section names it another way. The generated name is a function of the schema's name alone, so a schema
 * refresh never renames another type. That stability holds across refreshes of the schemas and
 * not across type additions: which definitions are renamed depends on the resources in the set, so a refresh that adds a resource
 * whose root struct has the name of a definition the committed model already exports renames that exported type, which is a breaking
 * API change (the README of this package, Naming rules, says what a refresh does about it). A rename onto a name that a schema
 * definition or an overrides.json add already holds is refused, not resolved by renaming again.
 */
export const ROOT_CLASH_SUFFIX = 'Item';

export interface LoadedResource {
  readonly short: string;
  readonly typeName: string;
  readonly schema: RegistrySchema;
}
/** A schema definition that overrides.json `rename.definitions` generates under another name for one resource. */
export interface DefinitionRename {
  readonly short: string;
  readonly schemaName: string;
  readonly generated: string;
}
export interface LoadResult {
  readonly definitions: ReadonlyMap<string, SchemaNode>;
  /**
   * The short names of the resources whose schema holds each definition, after the patch. `loadDocuments` stores an empty list for
   * a definition overrides.json added; that is a side effect of there being no schema, not a flag. A caller that builds this
   * field by hand must not rely on it: `added` says which definitions were added.
   */
  readonly sources: ReadonlyMap<string, string[]>;
  /** The definitions overrides.json `add`ed: no schema holds them, so the loader refuses a `patch` on any of them. */
  readonly added: ReadonlySet<string>;
  /**
   * The schema definitions the loader generated under another name, schema name -> generated name, in schema-name order: a
   * definition named like a resource's root struct (`<Short>Resource`) is generated as `<Short>ResourceItem`. Every other field
   * of this result and every `$ref` in the returned documents holds the generated name, and so does the name a `patch` or
   * variants.json files the definition under. Empty when no definition is named like a root struct; tests/generate.test.ts pins
   * the renames the committed schemas make.
   */
  readonly renamed: ReadonlyMap<string, string>;
  /**
   * overrides.json `rename.definitions`: the definitions generated under another name for one resource, each with the resource's
   * short name, the schema's name and the generated name, in short-name then schema-name order. `renamed` is the loader's own
   * rule for every resource; an entry here applies to the document of the resource it names, and the same-named definitions of
   * the other resources keep their name and still merge. Every other field of this result and every `$ref` in that resource's
   * returned document holds the generated name. Empty when overrides.json has no such table.
   */
  readonly definitionRenames: readonly DefinitionRename[];
  /**
   * overrides.json `rename.hoisted`: the generated name of a type hoisted from an inline enum or object member, keyed by the path the
   * model builder prints for the member, `<Owner>.<Member>` (the owner is a generated definition name or `<Short>Resource`, and a
   * member of an inline object continues the path). The loader checks the table's shape; the builder applies it and refuses an
   * entry that no hoisted type took. Empty when overrides.json has no such table.
   */
  readonly hoistedNames: ReadonlyMap<string, string>;
  /**
   * overrides.json `json`: the paths of the members that are JSON documents, keyed the way `hoistedNames` is (`<Owner>.<Member>`, the
   * member's path as the model builder prints it). The loader checks the list's shape; the builder reads an untyped member as the
   * JSON-document kind only when its path is here, and refuses an entry that no untyped member took. Empty when overrides.json has
   * no such list.
   */
  readonly jsonMembers: ReadonlySet<string>;
  readonly constraintVariants: ReadonlyMap<
    string,
    Record<string, Record<string, Partial<SchemaNode>>>
  >;
  readonly variants: readonly string[];
  readonly resources: readonly LoadedResource[];
}

/** Key-order-independent JSON text of `v`; exported for generate-model.ts, whose key-pattern remedy compares a corrected map copy with it. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

function without(node: SchemaNode, keys: readonly string[]): SchemaNode {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) if (!keys.includes(k)) out[k] = v;
  return out as SchemaNode;
}

function pick(node: SchemaNode, keys: readonly ConstraintKeyword[]): Partial<SchemaNode> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (k in node) out[k] = (node as Record<string, unknown>)[k];
  return out as Partial<SchemaNode>;
}

/**
 * An object definition with neither `properties` nor `patternProperties` is a struct with no
 * members. Both the one-body and the several-body path give it the empty table, so the answer does
 * not depend on how many schemas carry the definition.
 */
function withEmptyTable(node: SchemaNode): SchemaNode {
  const empty = node.type === 'object' && !node.properties && !node.patternProperties;
  return empty ? { ...node, properties: {} } : node;
}

export function mergeDefinition(
  name: string,
  bodies: { short: string; schema: SchemaNode }[],
): { merged: SchemaNode; constraintVariants: Record<string, Record<string, Partial<SchemaNode>>> } {
  const first = bodies[0]!;
  if (bodies.length === 1) return { merged: withEmptyTable(first.schema), constraintVariants: {} };

  const reqOf = (s: SchemaNode) => [...(s.required ?? [])].sort();
  for (const b of bodies.slice(1)) {
    if (stable(reqOf(first.schema)) !== stable(reqOf(b.schema))) {
      throw new Error(
        `definition "${name}": required differs between ${first.short} ${JSON.stringify(reqOf(first.schema))} and ${b.short} ${JSON.stringify(reqOf(b.schema))}`,
      );
    }
    for (const k of new Set([...Object.keys(first.schema), ...Object.keys(b.schema)])) {
      if (k === 'properties' || k === 'required' || k === 'description') continue;
      if (
        stable((first.schema as Record<string, unknown>)[k]) !==
        stable((b.schema as Record<string, unknown>)[k])
      ) {
        throw new Error(
          `definition "${name}": keyword "${k}" differs between ${first.short} and ${b.short}`,
        );
      }
    }
  }

  const memberNames = [...new Set(bodies.flatMap((b) => Object.keys(b.schema.properties ?? {})))];
  const properties: Record<string, SchemaNode> = {};
  const constraintVariants: Record<string, Record<string, Partial<SchemaNode>>> = {};
  for (const m of memberNames) {
    const holders = bodies.filter((b) => b.schema.properties && m in b.schema.properties);
    const nodes = holders.map((b) => ({ short: b.short, node: b.schema.properties![m]! }));
    const base = nodes[0]!;
    const coreOf = (n: SchemaNode) => stable(without(n, ['description', ...CONSTRAINT_KEYWORDS]));
    for (const n of nodes.slice(1)) {
      if (coreOf(n.node) !== coreOf(base.node)) {
        throw new Error(
          `definition "${name}" member "${m}": differs between ${base.short} and ${n.short} beyond constraint keywords`,
        );
      }
    }
    const agreed: Record<string, unknown> = {};
    const disagreed: ConstraintKeyword[] = [];
    for (const k of CONSTRAINT_KEYWORDS) {
      const values = new Set(nodes.map((n) => stable((n.node as Record<string, unknown>)[k])));
      if (values.size === 1) {
        if (k in base.node) agreed[k] = (base.node as Record<string, unknown>)[k];
      } else disagreed.push(k);
    }
    const described = nodes.find((n) => n.node.description);
    properties[m] = {
      ...without(base.node, ['description', ...CONSTRAINT_KEYWORDS]),
      ...agreed,
      ...(described ? { description: described.node.description } : {}),
    } as SchemaNode;
    if (disagreed.length > 0) {
      constraintVariants[m] = Object.fromEntries(
        nodes.map((n) => [n.short, pick(n.node, disagreed)]),
      );
    }
  }

  const described = bodies.find((b) => b.schema.description);
  const hasProperties =
    bodies.some((b) => b.schema.properties) ||
    (first.schema.type === 'object' && !first.schema.patternProperties);
  const merged: SchemaNode = {
    ...without(first.schema, ['properties', 'description']),
    ...(described ? { description: described.schema.description } : {}),
    // An object keeps a properties table, empty when no body lists a member (an object with no
    // members is a struct with none); a string or a map definition has none to invent.
    ...(hasProperties ? { properties } : {}),
  };
  // Keyed by member name in sorted order, so the record serializes the same whatever order the
  // schema wrote its members in (the emitters walk it in key order).
  const sortedVariants = Object.fromEntries(
    Object.entries(constraintVariants).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return { merged, constraintVariants: sortedVariants };
}

/** The merge `loadDocuments` applies a patch with; exported for generate-model.ts, whose key-pattern remedy combines referrer patches with it. */
export function deepMerge(target: unknown, patch: unknown): unknown {
  if (
    patch &&
    typeof patch === 'object' &&
    !Array.isArray(patch) &&
    target &&
    typeof target === 'object' &&
    !Array.isArray(target)
  ) {
    const out: Record<string, unknown> = { ...(target as Record<string, unknown>) };
    for (const [k, v] of Object.entries(patch as Record<string, unknown>))
      out[k] = deepMerge(out[k], v);
    return out;
  }
  return patch;
}

function checkRefs(
  short: string,
  node: unknown,
  pointer: string,
  definitions: ReadonlyMap<string, SchemaNode>,
): void {
  if (Array.isArray(node)) {
    node.forEach((n, i) => checkRefs(short, n, `${pointer}/${i}`, definitions));
    return;
  }
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;
  if (typeof rec.$ref === 'string') {
    const m = /^#\/definitions\/([A-Za-z0-9]+)$/.exec(rec.$ref);
    if (!m) throw new Error(`${short} ${pointer}: unsupported $ref "${rec.$ref}"`);
    if (!definitions.has(m[1]!))
      throw new Error(`${short} ${pointer}: $ref to unknown definition "${m[1]}"`);
  }
  for (const [k, v] of Object.entries(rec))
    if (k !== '$ref') checkRefs(short, v, `${pointer}/${k}`, definitions);
}

const SCALAR_TYPES: readonly (string | undefined)[] = [
  'string',
  'number',
  'integer',
  'boolean',
  'array',
];
const SCALAR_KEYWORDS: readonly string[] = [
  'type',
  'description',
  'enum',
  'items',
  'format',
  ...CONSTRAINT_KEYWORDS,
];

/**
 * A variant arm is a bare `$ref` (plus a description) or a typed scalar node whose `items`, if any,
 * are themselves such an arm; an inline object is neither. An arm admits `format` but not `default`:
 * a default on one arm of an exactly-one-of struct fights the rule, and the Builder would record it
 * as `Member.defaultValue`. Returns the first offending keyword
 * (`items.type` for an inline object under `items`), or undefined when `m` is an arm.
 */
function armProblem(m: SchemaNode, at = ''): string | undefined {
  if (m.$ref !== undefined) {
    const extra = Object.keys(m).find((k) => k !== '$ref' && k !== 'description');
    return extra === undefined ? undefined : at + extra;
  }
  if (!SCALAR_TYPES.includes(m.type)) return `${at}type`;
  const extra = Object.keys(m).find((k) => !SCALAR_KEYWORDS.includes(k));
  if (extra !== undefined) return at + extra;
  return m.items ? armProblem(m.items, `${at}items.`) : undefined;
}

function isVariantShape(node: SchemaNode): string | undefined {
  if (node.type !== 'object') return 'is not an object';
  if (node.required && node.required.length > 0)
    return 'has required members, so it is not a variant';
  const members = Object.entries(node.properties ?? {});
  if (members.length < 2) return 'has fewer than two members';
  for (const [name, m] of members) {
    const bad = armProblem(m);
    if (bad !== undefined)
      return `has a member that is neither a $ref nor a scalar: "${name}" (keyword "${bad}")`;
  }
  return undefined;
}

/**
 * overrides.json. `add` defines a definition no schema has (a closed object); `patch` deep-merges
 * into a definition a schema has, or, under the name `<Short>Resource`, into the properties of that
 * one resource (`{ "<Short>Resource": { "<Member>": { ... } } }`, each member patch deep-merged into
 * the resource schema's property of that name). The two sections are separate so a refresh that
 * brings an added definition into a schema is an error, not a silent deep merge of the add body
 * into it. A schema definition named `<Short>Resource` is generated as `<Short>ResourceItem`
 * (ROOT_CLASH_SUFFIX): a `patch` names it by the generated name, an `add` of that name is refused, and a
 * `$ref` in either section reads the same with either spelling. `rename` holds names the schemas do not give: `rename.hoisted`
 * maps the path of an inline enum or object member (`<Owner>.<Member>`) to the name its hoisted type takes in place of the
 * member's own, and `rename.definitions` maps a resource's short name and the name of one definition of its schema to the name
 * that definition is generated under for that resource alone (checkRenameSection, checkDefinitionRenames). A patch is filed under the
 * generated name; the `$ref`s in it read the same with the schema's name or the generated one for the resource it is applied to,
 * and a patch under the schema's name of an entry reaches only the resources that keep that name. `json` lists the members
 * that are JSON documents, each by the path `rename.hoisted` uses (`<Owner>.<Member>`): a member whose schema node has no type is
 * the one member the generator will not read a type from, so a person says which of them is a document (checkJsonTable reads the
 * list; the model builder refuses an untyped member that is not listed, and a listed path that names no untyped member).
 */
export interface Overrides {
  readonly add?: Record<string, unknown>;
  readonly patch?: Record<string, unknown>;
  readonly rename?: Record<string, unknown>;
  readonly json?: readonly unknown[];
}

const TYPE_NAME = /^[A-Z][A-Za-z0-9]*$/;

/** What overrides.json `rename` holds, once its shape is read. */
interface RenameTables {
  /** `rename.hoisted`: the path of a hoisted type -> the name it takes. */
  readonly hoisted: ReadonlyMap<string, string>;
  /** `rename.definitions`: a resource's short name -> the name of a definition of its schema -> the name it is generated under. */
  readonly definitions: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

const byKey = ([a]: [string, unknown], [b]: [string, unknown]): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Why jsii refuses the PascalCase `name` for a type, as words for an entry to say, or undefined when jsii takes it. A name an
 * entry gives a type must pass the rules the compliance check holds every generated type to, so a bad one is refused at the entry
 * and not after the model is built.
 */
function jsiiRefusal(name: string): string | undefined {
  const problems = typeNameProblems(name);
  return problems.length === 0
    ? undefined
    : `${JSON.stringify(name)} ${problems.join(' and ')}, which jsii refuses in a type name; choose another name`;
}

/**
 * The shape of `rename`: an object whose tables are `hoisted` and `definitions`, each read by its own function. This reads the
 * file and nothing else: whether a path names a hoisted type is the model builder's to say, whether a hoisted name is needed is a
 * test's, and whether a definition entry names a resource and a definition, and is needed, is `checkDefinitionRenames`'s.
 */
function checkRenameSection(rename: unknown): RenameTables {
  if (rename === undefined) return { hoisted: new Map(), definitions: new Map() };
  if (!isPlain(rename)) throw new Error('overrides.json: "rename" must be an object');
  const unknown = Object.keys(rename).find((k) => k !== 'hoisted' && k !== 'definitions');
  if (unknown !== undefined) {
    throw new Error(
      `overrides.json: rename: unknown table "${unknown}"; expected hoisted or definitions`,
    );
  }
  return {
    hoisted: checkHoistedTable(rename.hoisted),
    definitions: checkDefinitionTable(rename.definitions),
  };
}

/**
 * `rename.definitions`: an object of resource short names to objects of schema definition names to PascalCase names, each different
 * from the definition's own. Both levels are read in sorted order, so the first refusal does not depend on the order the file
 * writes its entries in.
 */
function checkDefinitionTable(table: unknown): ReadonlyMap<string, ReadonlyMap<string, string>> {
  if (table === undefined) return new Map();
  if (!isPlain(table)) throw new Error('overrides.json: rename.definitions must be an object');
  const out = new Map<string, ReadonlyMap<string, string>>();
  for (const [short, entries] of Object.entries(table).sort(byKey)) {
    if (!isPlain(entries)) {
      throw new Error(
        `overrides.json: rename.definitions ${JSON.stringify(short)} must be an object of schema definition names to generated names`,
      );
    }
    const inner = new Map<string, string>();
    for (const [schemaName, generated] of Object.entries(entries).sort(byKey)) {
      const entry = JSON.stringify(`${short}.${schemaName}`);
      if (typeof generated !== 'string' || !TYPE_NAME.test(generated)) {
        throw new Error(
          `overrides.json: rename.definitions ${entry}: ${JSON.stringify(generated)} is not a PascalCase type name`,
        );
      }
      if (generated === schemaName) {
        throw new Error(
          `overrides.json: rename.definitions ${entry} renames the definition to its own name; remove the entry`,
        );
      }
      const refused = jsiiRefusal(generated);
      if (refused !== undefined) {
        throw new Error(`overrides.json: rename.definitions ${entry}: ${refused}`);
      }
      inner.set(schemaName, generated);
    }
    out.set(short, inner);
  }
  return out;
}

/**
 * `rename.hoisted`: an object of `"<Owner>.<Member>"` paths to PascalCase names, each different from the path's last segment (the
 * name the type has without the entry). Every segment after the owner is the member a hoisted type hangs from, and the last one is
 * the name the type has without the entry, so each is PascalCase: the builder refuses to name a type from any other member, array
 * items ("items") and a map value ("values") included, and it refuses before it reads the table. An entry for a path that ends in
 * such a segment would be accepted and never read, and no type is hoisted below one, so a path through one never exists either.
 */
function checkHoistedTable(table: unknown): ReadonlyMap<string, string> {
  if (table === undefined) return new Map();
  if (!isPlain(table)) throw new Error('overrides.json: rename.hoisted must be an object');
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(table)) {
    const segments = key.split('.');
    if (segments.length < 2 || segments.some((s) => s === '')) {
      throw new Error(
        `overrides.json: rename.hoisted key ${JSON.stringify(key)} is not a path: name the owner and the member, joined by a dot`,
      );
    }
    const unnamed = segments.findIndex((s, i) => i > 0 && !TYPE_NAME.test(s));
    if (unnamed > 0) {
      throw new Error(
        unnamed === segments.length - 1
          ? `overrides.json: rename.hoisted key ${JSON.stringify(key)} does not end in a PascalCase member name, so no hoisted type can take it (the type under array items, "items", or a map value, "values", has no member to be named from and cannot be named); remove the entry`
          : `overrides.json: rename.hoisted key ${JSON.stringify(key)} runs through ${JSON.stringify(segments[unnamed])}, which is no PascalCase member name, so no hoisted type has this path (nothing is hoisted below the type under array items, "items", or a map value, "values", which cannot be named); remove the entry`,
      );
    }
    if (typeof value !== 'string' || !TYPE_NAME.test(value)) {
      throw new Error(
        `overrides.json: rename.hoisted ${JSON.stringify(key)}: ${JSON.stringify(value)} is not a PascalCase type name`,
      );
    }
    if (value === segments[segments.length - 1]) {
      throw new Error(
        `overrides.json: rename.hoisted ${JSON.stringify(key)} renames the type to its own name; remove the entry`,
      );
    }
    const refused = jsiiRefusal(value);
    if (refused !== undefined) {
      throw new Error(`overrides.json: rename.hoisted ${JSON.stringify(key)}: ${refused}`);
    }
    out.set(key, value);
  }
  return out;
}

/**
 * `json`: an array of `"<Owner>.<Member>"` paths (an inline object between them adds a segment, as in `rename.hoisted`), none listed
 * twice. This reads the file and nothing else: whether a path names a member whose node has no type is the model builder's to say.
 */
function checkJsonTable(table: unknown): ReadonlySet<string> {
  if (table === undefined) return new Set();
  if (!Array.isArray(table)) {
    throw new Error('overrides.json: json must be an array of member paths');
  }
  const out = new Set<string>();
  for (const entry of table as unknown[]) {
    const segments = typeof entry === 'string' ? entry.split('.') : [];
    if (typeof entry !== 'string' || segments.length < 2 || segments.includes('')) {
      throw new Error(
        `overrides.json: json entry ${JSON.stringify(entry)} is not a path: name the owner and the member, joined by a dot`,
      );
    }
    if (out.has(entry)) {
      throw new Error(
        `overrides.json: json lists ${JSON.stringify(entry)} twice; remove one entry`,
      );
    }
    out.add(entry);
  }
  return out;
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Keys the schema types as arrays: a scalar patch value would replace the array (and spread into characters). */
const ARRAY_KEYS = ['required', 'enum'] as const;

function checkArrayKeys(patch: Record<string, unknown>, owner: string): void {
  for (const key of ARRAY_KEYS) {
    if (patch[key] !== undefined && !Array.isArray(patch[key])) {
      throw new Error(`overrides.json: ${owner} patch key "${key}" must be an array`);
    }
  }
}

/**
 * A patch named for `<Short>Resource`: an object of member name -> member patch, each member one the resource has. When a schema
 * definition of that name is generated as `generated`, a refusal for a member the resource does not have says, as a condition,
 * where a patch meant for that definition is filed: the member may as well be a misspelled property of the resource.
 */
function checkResourcePatch(
  name: string,
  body: unknown,
  properties: Record<string, unknown>,
  generated: string | undefined,
): void {
  if (!isPlain(body)) {
    throw new Error(`overrides.json: resource "${name}" patch must be an object`);
  }
  for (const [member, value] of Object.entries(body)) {
    if (!Object.prototype.hasOwnProperty.call(properties, member)) {
      const where =
        generated === undefined
          ? ''
          : `; if the patch is meant for the schema definition "${name}", which is generated as "${generated}", file it under "${generated}"`;
      throw new Error(`overrides.json: patch "${name}" names no property "${member}"${where}`);
    }
    if (!isPlain(value)) {
      throw new Error(
        `overrides.json: resource "${name}" member "${member}" patch must be an object`,
      );
    }
    checkArrayKeys(value, `resource "${name}" member "${member}"`);
    walkPatch(`${name}.${member}`, value, properties[member] as SchemaNode);
  }
}

/** What a node is when it is not a plain object (an enum, an array, a reference, another type), for a refusal; undefined for an object. */
function describeNonObject(node: SchemaNode): string | undefined {
  if (node.enum !== undefined) return 'an enum';
  if (node.items !== undefined || node.type === 'array') return 'an array';
  if (node.$ref !== undefined) return `a reference to ${JSON.stringify(node.$ref)}`;
  if (node.type === undefined) return 'untyped';
  return node.type === 'object' ? undefined : `of type ${JSON.stringify(node.type)}`;
}

/**
 * A definition patch keyed through `patternProperties` merges into the key it names, and that key is the upstream's. A key the
 * schema no longer holds (a refresh corrected it) would be added beside the new one and leave the map with two key patterns,
 * which nothing reports until a later build, so it is refused here, naming the stale patch. The patch is walked alongside the
 * schema node (`properties`, `patternProperties`, `items`), so a stale key is refused at every level, with its path in the
 * message. An object with no members and no key pattern admits the patch: patching `patternProperties` in is the only way to
 * turn such an object into a map in place. A node with members refuses it first, whatever its `type` says or omits, since a key
 * pattern there is not a stale key. Anything else that is not an object (an enum, an array, a `$ref`, another type, a node with
 * no `type` at all) refuses it, saying what the node is: an untyped node with no members is not a map target. A patch that
 * names no keys is refused on every node. Keys print JSON-quoted, so a key holding a comma or a semicolon stays one item of the
 * list.
 */
function walkPatch(path: string, patch: Record<string, unknown>, node: SchemaNode): void {
  if (patch.patternProperties !== undefined) {
    const patched = patch.patternProperties;
    if (!isPlain(patched)) {
      throw new Error(
        path.includes('.')
          ? `overrides.json: patch on ${path} patternProperties must be an object`
          : `overrides.json: definition "${path}" patch patternProperties must be an object`,
      );
    }
    if (Object.keys(patched).length === 0) {
      throw new Error(
        `overrides.json: patch on ${path}.patternProperties names no keys: remove the patch`,
      );
    }
    const have = Object.keys(node.patternProperties ?? {});
    const quote = (keys: readonly string[]) => keys.map((k) => JSON.stringify(k)).join(', ');
    if (have.length === 0) {
      const keysNamed = `${Object.keys(patched).length === 1 ? 'key' : 'keys'} ${quote(Object.keys(patched))}`;
      // Members first: a node with `properties` is an object whatever its `type` says (or omits), so it reads "has members" and
      // never "untyped" or "of type ...".
      if (Object.keys(node.properties ?? {}).length > 0) {
        throw new Error(
          `overrides.json: patch on ${path}.patternProperties names ${keysNamed}; ${path} has members, not a key pattern: remove the patch`,
        );
      }
      const notAnObject = describeNonObject(node);
      if (notAnObject !== undefined) {
        throw new Error(
          `overrides.json: patch on ${path}.patternProperties names ${keysNamed}; ${path} is ${notAnObject}, not an object: remove the patch`,
        );
      }
    } else {
      for (const key of Object.keys(patched)) {
        if (!have.includes(key)) {
          const schemaHas =
            have.length === 1
              ? `the schema's key is ${quote(have)}`
              : `the schema's keys are ${quote(have)}`;
          throw new Error(
            `overrides.json: patch on ${path}.patternProperties names key ${JSON.stringify(key)}; ${schemaHas}: remove the stale patch`,
          );
        }
        const below = patched[key];
        if (isPlain(below)) {
          walkPatch(
            `${path}.patternProperties[${JSON.stringify(key)}]`,
            below,
            node.patternProperties![key]!,
          );
        }
      }
    }
  }
  if (isPlain(patch.properties) && node.properties !== undefined) {
    for (const [member, memberPatch] of Object.entries(patch.properties)) {
      if (isPlain(memberPatch) && Object.prototype.hasOwnProperty.call(node.properties, member)) {
        walkPatch(`${path}.properties.${member}`, memberPatch, node.properties[member]!);
      }
    }
  }
  if (isPlain(patch.items) && node.items !== undefined) {
    walkPatch(`${path}.items`, patch.items, node.items);
  }
}

function checkOverrides(
  overrides: Overrides,
  byName: ReadonlyMap<string, { short: string; schema: SchemaNode }[]>,
  resourceProperties: ReadonlyMap<string, Record<string, unknown>>,
  renamed: ReadonlyMap<string, string>,
): {
  add: Record<string, unknown>;
  patches: Record<string, unknown>;
} {
  // The file is parsed JSON typed as Overrides; `null` and `[]` parse too.
  if (!isPlain(overrides as unknown)) {
    throw new Error(
      'overrides.json: must be an object; its sections are add, patch, rename and json',
    );
  }
  const unknown = Object.keys(overrides).find(
    (k) => k !== 'add' && k !== 'patch' && k !== 'rename' && k !== 'json',
  );
  if (unknown !== undefined) {
    throw new Error(
      `overrides.json: unknown section "${unknown}"; expected add, patch, rename or json`,
    );
  }
  for (const section of ['add', 'patch'] as const) {
    if (overrides[section] !== undefined && !isPlain(overrides[section])) {
      throw new Error(`overrides.json: "${section}" must be an object`);
    }
  }
  const add = overrides.add ?? {};
  const patches = overrides.patch ?? {};

  for (const [name, body] of Object.entries(add)) {
    if (resourceProperties.has(name)) {
      throw new Error(
        `overrides.json: add "${name}" shares its name with resource ${name.slice(0, -'Resource'.length)}'s root struct; rename its overrides.json add`,
      );
    }
    const holders = byName.get(name);
    if (holders) {
      throw new Error(`overrides.json: "${name}" is now in ${holders[0]!.short}; remove the add`);
    }
    if (!isPlain(body) || body.type !== 'object' || body.additionalProperties !== false) {
      throw new Error(
        `overrides.json: add "${name}" must be a closed object (type "object", additionalProperties false)`,
      );
    }
  }
  for (const [name, body] of Object.entries(patches)) {
    const properties = resourceProperties.get(name);
    if (properties !== undefined) {
      checkResourcePatch(name, body, properties, renamed.get(name));
      continue;
    }
    if (!byName.has(name)) {
      throw new Error(
        `overrides.json: patch "${name}" names no schema definition; remove it or move it to add`,
      );
    }
    if (!isPlain(body)) {
      throw new Error(`overrides.json: definition "${name}" patch must be an object`);
    }
    checkArrayKeys(body, `definition "${name}"`);
    if (body.properties !== undefined) {
      if (!isPlain(body.properties)) {
        throw new Error(`overrides.json: definition "${name}" patch properties must be an object`);
      }
      for (const [member, value] of Object.entries(body.properties)) {
        if (!isPlain(value)) {
          throw new Error(
            `overrides.json: definition "${name}" member "${member}" patch must be an object`,
          );
        }
        checkArrayKeys(value, `definition "${name}" member "${member}"`);
      }
    }
    for (const holder of byName.get(name)!) walkPatch(name, body, holder.schema);
  }
  return { add, patches };
}

export function loadSchemas(
  schemasDir: string,
  overridesPath: string,
  variantsPath: string,
): LoadResult {
  const resources: LoadedResource[] = [];
  for (const t of QUICKSIGHT_TYPES) {
    const file = path.join(schemasDir, t.file);
    if (!fs.existsSync(file)) throw new Error(`${t.file}: missing; run yarn fetch`);
    const schema = JSON.parse(fs.readFileSync(file, 'utf8')) as RegistrySchema;
    if (schema.typeName !== t.typeName)
      throw new Error(`${t.file}: typeName ${schema.typeName}, expected ${t.typeName}`);
    resources.push({ short: t.short, typeName: t.typeName, schema });
  }
  const overrides = JSON.parse(fs.readFileSync(overridesPath, 'utf8')) as Overrides;
  const listed = (JSON.parse(fs.readFileSync(variantsPath, 'utf8')) as { variants: string[] })
    .variants;
  return loadDocuments(resources, overrides, listed);
}

/**
 * The schema definitions that are generated under another name: one named like a resource's root struct (`<Short>Resource`)
 * is generated as `<Short>ResourceItem`, because a patch filed under the root struct's name is a patch to the resource's own
 * properties and would be ambiguous. Schema name -> generated name, in schema-name order; empty when no definition is named
 * like a root struct (tests/generate.test.ts pins the renames the committed schemas make). It refuses a rename onto a name a
 * schema definition already holds, then one onto a name overrides.json adds, before any other part of the overrides is read; each
 * refusal names the resources whose schemas hold the definitions. An overrides document with no `add` table cannot add that
 * name, and its own shape refusal is left to checkOverrides.
 */
function rootClashRenames(
  resources: readonly LoadedResource[],
  overrides: Overrides,
): ReadonlyMap<string, string> {
  // Definition name -> the short names of the resources whose schema holds it, in short-name order.
  const holders = new Map<string, string[]>();
  for (const r of [...resources].sort((a, b) => (a.short < b.short ? -1 : 1))) {
    for (const name of Object.keys(r.schema.definitions)) {
      holders.set(name, [...(holders.get(name) ?? []), r.short]);
    }
  }
  const clashes = resources
    .map((r) => ({
      short: r.short,
      name: `${r.short}Resource`,
      generated: `${r.short}Resource${ROOT_CLASH_SUFFIX}`,
    }))
    .filter((c) => holders.has(c.name))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const clash = (c: (typeof clashes)[number]): string =>
    `definition "${c.name}" in ${holders.get(c.name)!.join(', ')} shares its name with resource ${c.short}'s root struct and is generated as "${c.generated}", but`;
  for (const c of clashes) {
    const taken = holders.get(c.generated);
    if (taken !== undefined) {
      throw new Error(
        `${clash(c)} a schema definition already holds that name in ${taken.join(', ')}; name it apart in the generator: a change with a red test first`,
      );
    }
  }
  const added = isPlain(overrides as unknown) && isPlain(overrides.add) ? overrides.add : {};
  for (const c of clashes) {
    if (Object.prototype.hasOwnProperty.call(added, c.generated)) {
      throw new Error(
        `${clash(c)} overrides.json adds a definition of that name; rename its overrides.json add`,
      );
    }
  }
  return new Map<string, string>(clashes.map((c) => [c.name, c.generated]));
}

/** The start of a `$ref` that names a schema definition; the loader and the model builder both read references through it. */
export const DEFS = '#/definitions/';

/**
 * `value` with every `$ref` that points at a renamed definition pointed at its generated name; nothing else is touched (a
 * description that quotes a reference stays as written), and `value` itself is never changed. With no rename it is `value`.
 */
function repointRefs<T>(value: T, renamed: ReadonlyMap<string, string>): T {
  return renamed.size === 0 ? value : (repoint(value, renamed) as T);
}

function repoint(value: unknown, renamed: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => repoint(item, renamed));
  if (value === null || typeof value !== 'object') return value;
  // fromEntries defines each key as an own property, as JSON.parse did: a member named `__proto__` stays a member.
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === '$ref' && typeof item === 'string'
        ? repointRef(item, renamed)
        : repoint(item, renamed),
    ]),
  );
}

function repointRef(ref: string, renamed: ReadonlyMap<string, string>): string {
  if (!ref.startsWith(DEFS)) return ref;
  const generated = renamed.get(ref.slice(DEFS.length));
  return generated === undefined ? ref : `${DEFS}${generated}`;
}

/**
 * The resource's document with every reference repointed and the keys of its `definitions` renamed. Every document is rewritten when
 * any definition is renamed, because a `$ref` can point at a definition that another schema holds.
 */
function repointResource(r: LoadedResource, renamed: ReadonlyMap<string, string>): LoadedResource {
  const schema = repointRefs(r.schema, renamed);
  const definitions = Object.fromEntries(
    Object.entries(schema.definitions).map(([name, def]) => [renamed.get(name) ?? name, def]),
  );
  return { ...r, schema: { ...schema, definitions } };
}

/** `names` as `A`, `A and B` or `A, B and C`. */
function andList(names: readonly string[]): string {
  return names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** A definition's body as one resource's schema states it. */
interface Body {
  readonly short: string;
  readonly schema: SchemaNode;
}

/**
 * Whether `mergeDefinition` refuses the same-named definition bodies `bodies`. A refusal of any other kind is not this function's to
 * answer and is thrown on.
 */
function mergeRefuses(name: string, bodies: readonly Body[]): boolean {
  try {
    mergeDefinition(name, [...bodies]);
    return false;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith(`definition "${name}"`)) return true;
    throw err;
  }
}

/** The names of the definitions `value` refers to, by `$ref`. */
function refsIn(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) refsIn(item, out);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === '$ref' && typeof item === 'string' && item.startsWith(DEFS)) {
        out.add(item.slice(DEFS.length));
      } else {
        refsIn(item, out);
      }
    }
  }
  return out;
}

/**
 * overrides.json `rename.definitions` read against the documents, as they are once the root-struct renames are made, and returned as
 * a list in table order. An entry that names a resource the run does not load, a definition its schema does not hold, a definition
 * the root-struct rule already renames, or a name another type holds (a definition of any resource, the root struct of a resource,
 * an overrides.json add, another entry) is refused, and so is an entry for a definition that needs no rename. A rename exists for
 * two failures: a definition that merges with the same-named definitions of other resources only by a refusal (its `required`
 * differs from theirs), and a definition whose name jsii refuses. Any other entry would split a shared type or rename one for
 * nothing, and a schema refresh that later brings either failure about must not be hidden by it.
 *
 * Whether a shared definition needs its entry is judged on the schemas as the whole table leaves them, not on one entry or on the
 * schemas as written. The resources with an entry for the definition no longer hold it under that name, so the ones that keep it
 * must merge with each other, and each entry must be one that breaks the merge when its resource is put back among them. Each body
 * is read with the references to the definitions renamed for its own resource pointed at their generated names, which is how the
 * merge will see it: a definition that refers to a renamed one differs from the same definition of the other resources, and its
 * own entry is then needed.
 *
 * An entry that is needed because of other entries has to lean on ones that are needed themselves. The entries are accepted in
 * rounds, each round reading a body with the references renamed by the entries accepted so far and by no others, and an entry that
 * no round accepts is refused. A definition that refers to a renamed one is accepted once the entry it follows is, and two
 * definitions that refer to each other cannot keep each other's entries alive: each rename makes the other definition differ, so
 * each entry would be needed once the other one was applied, and neither is needed on its own.
 *
 * No resource can keep a name that jsii refuses, so none is left to merge with the others: a definition with such a name is judged
 * against every resource that holds it. Its entries are needed when the definitions they hold differ, and every resource may have
 * one. They are refused when the definitions agree, because naming one shared type apart in each resource would split it, and
 * only a change in the generator can name it once.
 *
 * Two more things follow an entry. A reference in a patch body is read like the schemas' own: the patch for a definition is applied
 * to each resource's copy with that resource's entries, and a body is judged here the same way. A patch filed under the schema's name
 * reaches the resources that keep it and not the copy an entry generates under another name, so an entry whose schema name has a
 * patch and whose generated name has none is refused, and the copy does not go without the patch unnoticed. variants.json lists a
 * definition by one name in the same way, so an entry whose schema name it lists and whose generated name it does not is refused
 * when the copy is no variant on its own and could be one, since it would be generated as a plain struct (a copy that cannot be a
 * variant loses nothing, and listing its new name would be refused). When no resource keeps the name, the refusal of a patch or of a
 * listing names the generated name of every holder that needs it, since moving either to one name leaves the copies of the others
 * without it. And some holders may be variants while
 * others are not: a definition is a variant when variants.json lists its name, when its own description says so, or when its `oneOf`
 * is read as one (`variantReads`, the `<Short>.<Name>` of each definition read as a variant). A variant is a property of the
 * generated type, so holders that differ in this cannot share a name, and an entry that parts them is as needed as one for
 * definitions that do not merge.
 */
function checkDefinitionRenames(
  documents: readonly LoadedResource[],
  table: ReadonlyMap<string, ReadonlyMap<string, string>>,
  rootRenamed: ReadonlyMap<string, string>,
  overrides: Overrides,
  variantReads: ReadonlySet<string>,
  variantsListed: readonly string[],
): DefinitionRename[] {
  const out: DefinitionRename[] = [];
  if (table.size === 0) return out;
  const known = documents.map((r) => r.short).sort();
  const added = isPlain(overrides as unknown) && isPlain(overrides.add) ? overrides.add : {};
  const patches = isPlain(overrides as unknown) && isPlain(overrides.patch) ? overrides.patch : {};
  // Definition name -> the short names of the resources whose document holds it, in short-name order.
  const holders = new Map<string, string[]>();
  for (const r of [...documents].sort((a, b) => (a.short < b.short ? -1 : 1))) {
    for (const name of Object.keys(r.schema.definitions)) {
      holders.set(name, [...(holders.get(name) ?? []), r.short]);
    }
  }
  const has = (target: object, key: string): boolean =>
    Object.prototype.hasOwnProperty.call(target, key);
  // Generated name -> the entry that took it, so a second entry for one name is refused.
  const taken = new Map<string, string>();
  const heldBy = (name: string): string | undefined => {
    const defined = holders.get(name);
    if (defined !== undefined) return `a definition of ${defined.join(', ')}`;
    if (has(added, name)) return 'an overrides.json add';
    const root = documents.find((r) => `${r.short}Resource` === name);
    if (root !== undefined) return `the root struct of resource ${root.short}`;
    const claimed = taken.get(name);
    return claimed === undefined ? undefined : `another rename (${claimed})`;
  };
  // The definition `name` of `short` as the entries `entries` leave it, for the merge that decides whether an entry is needed: the
  // references to the definitions those entries rename for the resource, `name` itself apart, point at their generated names, the
  // patch for `name` is applied as the merge applies it (its references followed the same way), and `name` is still its own name,
  // which the entry for it would change.
  const bodyOf = (
    short: string,
    name: string,
    entries: ReadonlyMap<string, ReadonlyMap<string, string>>,
  ): Body => {
    const others = new Map([...(entries.get(short) ?? [])].filter(([n]) => n !== name));
    const stated = documents.find((r) => r.short === short)!.schema.definitions[name]!;
    const body = repointRefs(stated, others);
    const patch = repointRefs(patches[name], others);
    return { short, schema: isPlain(patch) ? (deepMerge(body, patch) as SchemaNode) : body };
  };
  // The definition `schemaName` of `short` as the copy an entry generates under `generated`: the body the schema states, with the
  // patch filed under `generated`, which is the only patch that reaches that copy.
  const copyOf = (short: string, schemaName: string, generated: string): SchemaNode => {
    const stated = documents.find((r) => r.short === short)!.schema.definitions[schemaName]!;
    const patch = patches[generated];
    return isPlain(patch) ? (deepMerge(stated, patch) as SchemaNode) : stated;
  };
  const listed = new Set(variantsListed);
  // Whether the copy `body` of the definition `name` is a variant: variants.json lists the name, which holds every holder of it to the
  // rule, or the copy's own description says it is one, or its oneOf is read as one.
  const variantOf = (name: string, body: Body): boolean =>
    listed.has(name) || describesVariant(body.schema) || variantReads.has(`${body.short}.${name}`);
  // Whether `bodies` cannot be one type of this name: `mergeDefinition` refuses them, or some are variants and others are not. A
  // variant is a property of the generated type, so one holder's reading would hold the others to it.
  const unlike = (name: string, bodies: readonly Body[]): boolean =>
    mergeRefuses(name, bodies) || new Set(bodies.map((b) => variantOf(name, b))).size > 1;
  // Whether the entry of `short` for `schemaName`, which generates the copy under `generated`, leaves the copy without the rule that
  // variants.json gives: the listing reaches the resources that keep the schema's name and not a copy generated under another, which
  // would then be a plain struct. A copy that is a variant on its own (its description, with the patch filed under its new name, says
  // so, or its oneOf is read as one) keeps the rule. A copy that cannot be a variant never had it to lose, and listing its new name
  // would be refused, so the entry that its other differences need is not refused for the listing.
  const losesListing = (short: string, schemaName: string, generated: string): boolean => {
    if (!listed.has(schemaName) || listed.has(generated)) return false;
    const copy = copyOf(short, schemaName, generated);
    return (
      !describesVariant(copy) &&
      !variantReads.has(`${short}.${schemaName}`) &&
      isVariantShape(copy) === undefined
    );
  };
  // Whether the entry of `short` for `name` is needed when `accepted` are the entries applied. A definition whose name jsii refuses is
  // kept by no resource, so it is judged against every holder, and a sole holder's entry is the one remedy there is. Any other
  // definition is judged against the resources that keep the name: the entry is needed when they do not merge with its resource.
  const needed = (
    short: string,
    name: string,
    accepted: ReadonlyMap<string, ReadonlyMap<string, string>>,
  ): boolean => {
    const all = holders.get(name) ?? [];
    if (typeNameProblems(name).length > 0) {
      return (
        all.length < 2 ||
        unlike(
          name,
          all.map((s) => bodyOf(s, name, accepted)),
        )
      );
    }
    const kept = all.filter((s) => table.get(s)?.has(name) !== true);
    return (
      all.length > 1 &&
      kept.length > 0 &&
      unlike(
        name,
        [short, ...kept].map((s) => bodyOf(s, name, accepted)),
      )
    );
  };
  // The entries that are needed, found in rounds: an entry joins `accepted` when it is needed with the entries already there applied,
  // and nothing else. Applying more entries only adds differences between the bodies, so the order within a round does not matter.
  const accepted = new Map<string, Map<string, string>>();
  const justified = new Set<string>();
  const candidates = [...table].flatMap(([short, entries]) => {
    const defined = documents.find((r) => r.short === short)?.schema.definitions;
    return [...entries]
      .filter(([name]) => defined !== undefined && has(defined, name))
      .map(([name, generated]) => ({ short, name, generated }));
  });
  let progress: boolean;
  do {
    progress = false;
    for (const { short, name, generated } of candidates) {
      if (justified.has(`${short}.${name}`) || !needed(short, name, accepted)) continue;
      justified.add(`${short}.${name}`);
      accepted.set(short, (accepted.get(short) ?? new Map<string, string>()).set(name, generated));
      progress = true;
    }
  } while (progress);
  for (const [short, entries] of table) {
    const document = documents.find((r) => r.short === short);
    if (document === undefined) {
      throw new Error(
        `overrides.json: rename.definitions names unknown resource ${JSON.stringify(short)}; expected one of ${known.join(', ')}`,
      );
    }
    for (const [schemaName, generated] of entries) {
      const entry = JSON.stringify(`${short}.${schemaName}`);
      const refuse = (why: string): never => {
        throw new Error(`overrides.json: rename.definitions ${entry}${why}`);
      };
      const byRootRule = rootRenamed.get(schemaName);
      if (byRootRule !== undefined && has(document.schema.definitions, byRootRule)) {
        refuse(` is already generated as ${byRootRule}; remove the entry`);
      }
      if (!has(document.schema.definitions, schemaName)) {
        throw new Error(
          `overrides.json: rename.definitions ${JSON.stringify(short)} has no definition ${JSON.stringify(schemaName)} in its schema`,
        );
      }
      const holder = heldBy(generated);
      if (holder !== undefined) {
        refuse(
          ` -> ${JSON.stringify(generated)}: ${JSON.stringify(generated)} is already generated by ${holder}; choose another name`,
        );
      }
      const all = holders.get(schemaName) ?? [];
      const nameRefused = typeNameProblems(schemaName).length > 0;
      if (all.length > 1) {
        const kept = all.filter((s) => table.get(s)?.has(schemaName) !== true);
        // A name jsii refuses is kept by no resource, so there are no resources left to keep it and to merge with each other.
        if (!nameRefused) {
          if (kept.length === 0) {
            refuse(
              ` names the definition apart for every resource that holds it (${andList(all)}), so none keeps the name; remove one of the entries`,
            );
          }
          // Read with the entries the rounds accepted, not the whole table: an entry no round justified is refused when its own turn
          // comes, and applying it here would refuse the entry before it for a difference the unneeded one makes.
          const keptBodies = kept.map((s) => bodyOf(s, schemaName, accepted));
          if (unlike(schemaName, keptBodies)) {
            // The resources whose definition, left out, lets the others be one type: the one that differs, when there is one.
            const odd = kept.filter(
              (k) =>
                !unlike(
                  schemaName,
                  keptBodies.filter((b) => b.short !== k),
                ),
            );
            const differs =
              odd.length === 1 ? ` (${odd[0]}'s is the one that differs from the rest)` : '';
            // They may merge and still disagree on being a variant, which the same entry would not settle either.
            const how = mergeRefuses(schemaName, keptBodies)
              ? 'do not merge with each other'
              : 'disagree on whether it is a variant';
            refuse(
              ` leaves the same definition of ${andList(kept)}, which still ${how}, so it settles nothing${differs}; name the one that differs apart, or remove the entry`,
            );
          }
        }
        if (!justified.has(`${short}.${schemaName}`)) {
          // What the definition still merges with: the resources that keep the name, or every other holder when none can.
          const peers = nameRefused ? all.filter((s) => s !== short) : kept;
          const generator = nameRefused
            ? `. jsii refuses the name ${JSON.stringify(schemaName)}, which no entry can change while the definitions agree: name it apart in the generator, a change with a red test first`
            : '';
          refuse(
            ` merges with the same definition of ${andList(peers)}, so renaming it would split a shared type; remove the entry${generator}`,
          );
        }
      } else if (!nameRefused) {
        refuse(
          ' is defined by no other resource and its name passes the naming rules; remove the entry',
        );
      }
      // The patch for the schema's name reaches the resources that keep it, and none of it reaches this copy under its new name. A name
      // jsii refuses is kept by no resource in the end, but the entries of some holders do not make that so: a holder with none still
      // keeps it, and the patch still reaches it, so whether any holder keeps the name is read from the table alone.
      if (has(patches, schemaName) && !has(patches, generated)) {
        const kept = all.some((s) => table.get(s)?.has(schemaName) !== true);
        const was = JSON.stringify(schemaName);
        const now = JSON.stringify(generated);
        if (kept) {
          refuse(
            ` -> ${now}: the patch for ${was} reaches only the resources that keep that name, so ${now} would go without it; add a patch for ${now} (an empty one when the copy needs none)`,
          );
        }
        // No holder keeps the name, so every holder has an entry. Filing the patch under one generated name takes it from the schema's
        // name, and the copies of the other holders would go without it unnoticed, so the refusal names every copy that has none.
        const bare = all
          .map((s) => table.get(s)!.get(schemaName)!)
          .filter((g) => !has(patches, g))
          .map((g) => JSON.stringify(g));
        refuse(
          ` -> ${now}: no resource keeps the name ${was} once the entries are made, so its patch reaches none; file the patch under ${bare.length > 1 ? `each of ${andList(bare)} (an empty one for a copy that needs none)` : now}`,
        );
      }
      // variants.json lists a definition by one name, as a patch is filed under one, and the exactly-one rule reaches the resources
      // that keep the name and not the copy an entry generates under another. A copy that is a variant on its own keeps the rule, and
      // so does one that cannot be a variant (`losesListing`); any other would be generated as a plain struct, with no word of it.
      if (losesListing(short, schemaName, generated)) {
        const kept = all.some((s) => table.get(s)?.has(schemaName) !== true);
        const was = JSON.stringify(schemaName);
        const now = JSON.stringify(generated);
        if (kept) {
          refuse(
            ` -> ${now}: variants.json lists ${was}, which reaches only the resources that keep that name, so ${now} would be generated without the exactly-one rule; list ${now} in variants.json too`,
          );
        }
        // No holder keeps the name, so every holder has an entry and the listing of the schema's name reaches none. Listing one
        // generated name in its place would leave the copies of the other holders without the rule unnoticed, so the refusal names
        // every copy that needs the listing.
        const bare = all
          .filter((s) => losesListing(s, schemaName, table.get(s)!.get(schemaName)!))
          .map((s) => JSON.stringify(table.get(s)!.get(schemaName)!));
        refuse(
          ` -> ${now}: no resource keeps the name ${was} once the entries are made, so its listing in variants.json reaches none; list ${andList(bare)} there instead`,
        );
      }
      taken.set(generated, entry);
      out.push({ short, schemaName, generated });
    }
  }
  return out;
}

/** `documents` with each rename made in the one document it names: the key of the definition and every `$ref` to it there. */
function renameDefinitions(
  documents: readonly LoadedResource[],
  renames: readonly DefinitionRename[],
): LoadedResource[] {
  return documents.map((r) => {
    const mine = renames.filter((x) => x.short === r.short);
    return mine.length === 0
      ? r
      : repointResource(r, new Map(mine.map((x): [string, string] => [x.schemaName, x.generated])));
  });
}

/**
 * `mergeDefinition`, with one more sentence on its refusal when an entry of `rename.definitions` caused it. An entry points the
 * references to the renamed definition at its generated name in that resource's document alone, so a definition of the resource that
 * refers to it stops matching the same definition of the other resources, and an entry for that definition is the way out. The
 * sentence is added only when the bodies, as the schemas state them (`stated`, before the entries), would have merged.
 */
function mergeWithRenameHint(
  name: string,
  bodies: readonly Body[],
  stated: readonly LoadedResource[],
  renames: readonly DefinitionRename[],
  patch: unknown,
): ReturnType<typeof mergeDefinition> {
  try {
    return mergeDefinition(name, [...bodies]);
  } catch (err) {
    if (!(err instanceof Error) || renames.length === 0) throw err;
    const before = bodies.map((b) => {
      const body = stated.find((r) => r.short === b.short)?.schema.definitions[name];
      const schema =
        body !== undefined && isPlain(patch) ? (deepMerge(body, patch) as SchemaNode) : body;
      // The references of the body with the patch applied: a reference the patch adds to a renamed definition makes the copies differ
      // as one the schema writes does.
      const refs = refsIn(schema);
      const cited = renames
        .filter((x) => x.short === b.short && refs.has(x.schemaName))
        .map((x) => x.schemaName);
      return { short: b.short, schema, cited };
    });
    const causes = before.filter((b) => b.cited.length > 0);
    const asStated = before.flatMap((b) =>
      b.schema === undefined ? [] : [{ short: b.short, schema: b.schema }],
    );
    if (causes.length === 0 || asStated.length < before.length || mergeRefuses(name, asStated)) {
      throw err;
    }
    const said = causes.map(
      (c) =>
        `${c.short} names ${andList(c.cited)} apart and its ${name} refers to ${c.cited.length === 1 ? 'it' : 'them'}`,
    );
    const entries = causes.map((c) => JSON.stringify(`${c.short}.${name}`));
    // When every resource that holds the definition refers to a renamed one, one of them keeps the name: an entry for each is refused.
    const add =
      causes.length === bodies.length ? `all but one of ${andList(entries)}` : andList(entries);
    err.message = `${err.message}; ${said.join('; ')}, so ${name} no longer matches the same definition of the other resources: add ${add} to rename.definitions`;
    throw err;
  }
}

/** What a definition's `oneOf` is read as: the object the definition is generated from, and whether that object is a variant. */
interface MappedOneOf {
  readonly node: SchemaNode;
  readonly variant: boolean;
}

/** The keywords a branch of a choice may carry: the member, that it is required, that nothing else is allowed, and a title. */
const CHOICE_BRANCH_KEYWORDS: readonly string[] = [
  'type',
  'title',
  'properties',
  'required',
  'additionalProperties',
];

/**
 * The refusal of a definition oneOf that is neither shape. `where` names the definition and the resource whose schema holds it
 * (`definition "Name" in Short`), so for a name several schemas share the reader knows which document to fix.
 */
function oneOfRefusal(where: string, why: string): Error {
  return new Error(
    `${where}: oneOf is supported in two shapes only, (A) an object whose branches are each { required: [<member>] } and together name every member, (B) a definition that is only a oneOf of closed single-member objects; this one ${why}`,
  );
}

/**
 * Shape A: an object with two or more members, no `required` of its own, and a `oneOf` whose branches are each `{ required: [<member>] }`,
 * name distinct members and together name every member. The branches say exactly what a variant says (one member set), so the
 * definition is the same object without the `oneOf`, and a variant.
 *
 * A definition that is not that is refused for the first difference in this order: it is not an object, it has a `required` of its
 * own, it has fewer than two members, a branch is not `{ required: [<member>] }` naming a member (the branches are read as written),
 * a member is in no branch, a member is in two branches.
 */
function mapMembersOneOf(
  where: string,
  node: SchemaNode,
  branches: readonly unknown[],
): MappedOneOf {
  if (node.type !== 'object') throw oneOfRefusal(where, 'is not an object');
  if (node.required !== undefined && node.required.length > 0) {
    throw oneOfRefusal(where, 'has a top-level required');
  }
  const members = Object.keys(node.properties ?? {});
  if (members.length < 2) throw oneOfRefusal(where, 'has fewer than two members');
  const named: string[] = [];
  for (const branch of branches) {
    if (!isPlain(branch)) throw oneOfRefusal(where, 'has a branch that is not an object');
    const extra = Object.keys(branch).find((k) => k !== 'required');
    if (extra !== undefined) throw oneOfRefusal(where, `has a branch with keyword "${extra}"`);
    const required = branch.required;
    if (!Array.isArray(required) || required.length !== 1) {
      throw oneOfRefusal(
        where,
        `has a branch with ${Array.isArray(required) ? required.length : 0} members`,
      );
    }
    const member = String(required[0]);
    if (!members.includes(member)) {
      throw oneOfRefusal(where, `has a branch that names "${member}", which is no member`);
    }
    named.push(member);
  }
  const left = members.find((m) => !named.includes(m));
  if (left !== undefined) throw oneOfRefusal(where, `names "${left}" in no branch`);
  const twice = named.find((m, i) => named.indexOf(m) !== i);
  if (twice !== undefined) throw oneOfRefusal(where, `names "${twice}" in two branches`);
  return { node: without(node, ['oneOf']), variant: true };
}

/**
 * Shape B: a definition that is only a `oneOf` (a description may sit beside it) of closed objects, each with one member that it
 * requires. The branches are the members of one object: with one branch the member is required, with two or more none is and the
 * object is a variant. A branch's `title` is dropped; the member's own node is kept as written.
 *
 * A definition that is not that is refused for the first difference in this order: a keyword beside the `oneOf`, a branch that is
 * not a closed object with one required member (the branches are read as written; within a branch: not an object, not closed, a
 * keyword other than the member and its title, a member count other than one, the member not required), a member in two branches.
 */
function mapChoiceOneOf(
  where: string,
  node: SchemaNode,
  branches: readonly unknown[],
): MappedOneOf {
  const extra = Object.keys(node).find((k) => k !== 'oneOf' && k !== 'description');
  if (extra !== undefined) throw oneOfRefusal(where, `has keyword "${extra}" beside the oneOf`);
  const properties: Record<string, SchemaNode> = {};
  const named: string[] = [];
  for (const branch of branches) {
    if (!isPlain(branch) || branch.type !== 'object') {
      throw oneOfRefusal(where, 'has a branch that is not an object');
    }
    if (branch.additionalProperties !== false) {
      throw oneOfRefusal(
        where,
        'has a branch that is not closed (additionalProperties is not false)',
      );
    }
    const unexpected = Object.keys(branch).find((k) => !CHOICE_BRANCH_KEYWORDS.includes(k));
    if (unexpected !== undefined) {
      throw oneOfRefusal(where, `has a branch with keyword "${unexpected}"`);
    }
    const own = isPlain(branch.properties) ? branch.properties : {};
    const members = Object.keys(own);
    if (members.length !== 1) {
      throw oneOfRefusal(where, `has a branch with ${members.length} members`);
    }
    const member = members[0]!;
    const required = branch.required;
    if (!Array.isArray(required) || required.length !== 1 || required[0] !== member) {
      throw oneOfRefusal(where, 'has a branch whose member is not required');
    }
    named.push(member);
    properties[member] = own[member] as SchemaNode;
  }
  const twice = named.find((m, i) => named.indexOf(m) !== i);
  if (twice !== undefined) throw oneOfRefusal(where, `names "${twice}" in two branches`);
  const mapped: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    properties,
    ...(node.description === undefined ? {} : { description: node.description }),
    ...(branches.length === 1 ? { required: Object.keys(properties) } : {}),
  };
  return { node: mapped, variant: branches.length > 1 };
}

/**
 * The definition `name` of resource `short` with its `oneOf` read as one of the two shapes the generator maps (mapMembersOneOf,
 * mapChoiceOneOf), or a refusal that names the definition, its resource and the shapes. A definition with `properties` is read as
 * shape A and one without as shape B, so the reason a refusal gives is the one that applies to what the definition is, and within a
 * shape it is the first difference in the order that shape's comment lists.
 */
function mapOneOf(short: string, name: string, node: SchemaNode): MappedOneOf {
  const where = `definition ${JSON.stringify(name)} in ${short}`;
  const branches: unknown = node.oneOf;
  if (!Array.isArray(branches) || branches.length === 0) {
    throw oneOfRefusal(where, 'has a oneOf that is not a list of branches');
  }
  return node.properties === undefined
    ? mapChoiceOneOf(where, node, branches)
    : mapMembersOneOf(where, node, branches);
}

/**
 * The documents with every definition `oneOf` mapped, and the definitions that became variants, by the resource and the schema name.
 * Only a definition is read here: a `oneOf` on a member, on array items, on a map value or on the resource root is not a shape the
 * generator maps, and the model builder refuses it where it stands. Nothing is mapped for a resource that has no such definition,
 * and the inputs are not changed.
 */
function mapDefinitionOneOf(resources: readonly LoadedResource[]): {
  documents: readonly LoadedResource[];
  variants: readonly { readonly short: string; readonly name: string }[];
} {
  const variants: { short: string; name: string }[] = [];
  const documents = resources.map((r) => {
    const mapped = Object.entries(r.schema.definitions).filter(
      ([, def]) => isPlain(def) && def.oneOf !== undefined,
    );
    if (mapped.length === 0) return r;
    const definitions = { ...r.schema.definitions };
    for (const [name, def] of mapped) {
      const result = mapOneOf(r.short, name, def);
      definitions[name] = result.node;
      if (result.variant) variants.push({ short: r.short, name });
    }
    return { ...r, schema: { ...r.schema, definitions } };
  });
  return { documents, variants };
}

/**
 * Everything `loadSchemas` does after the file reads, so a test can load documents that are not on
 * the schema host's file names.
 *
 * A definition `oneOf` of one of two shapes is read as the object it says (mapDefinitionOneOf), a schema definition named like a
 * resource's root struct is generated under another name (rootClashRenames), and overrides.json
 * `rename.definitions` names a definition apart for one resource (checkDefinitionRenames). The result holds the generated name
 * wherever a definition is named: the keys of `definitions`, `sources` and `constraintVariants`, every `$ref` in the returned
 * resource documents and in the bodies of overrides.json, and the names overrides.json and variants.json file the definition
 * under. `renamed` lists the root-struct renames and `definitionRenames` the others. A `$ref` in a patch follows the entries of the
 * resource the patch is applied to: the patch for a definition is applied to each holder's body with that holder's entries, and the
 * patch for `<Short>Resource` to that resource's properties with its own. The resources that hold one name must agree on whether
 * it is a variant (variants.json lists the name, the copy's own description says so, or its oneOf is read as one), since a
 * variant is a property of the generated type. The inputs are not changed.
 *
 * A refusal raised once the renames are known can name a generated type that no schema file holds, so its message ends with the
 * `renamed:` lines (withRenamedLines), whether or not it names one. The refusals of the rename itself are raised before any
 * rename exists and carry none.
 */
export function loadDocuments(
  resources: readonly LoadedResource[],
  overrides: Overrides,
  variantsListed: readonly string[],
): LoadResult {
  const rename = checkRenameSection(isPlain(overrides as unknown) ? overrides.rename : undefined);
  const jsonMembers = checkJsonTable(isPlain(overrides as unknown) ? overrides.json : undefined);
  const oneOf = mapDefinitionOneOf(resources);
  const renamed = rootClashRenames(oneOf.documents, overrides);
  try {
    return loadRenamedDocuments(oneOf, overrides, variantsListed, renamed, rename, jsonMembers);
  } catch (err) {
    throw withRenamedLines(err, renamed);
  }
}

/**
 * One line for each schema definition the loader generated under another name. First the root-struct renames, in the order of the
 * map (schema-name order): the definition is named like a resource's root struct, so it is generated as `<Name>Item`
 * (`renamed: definition <Name> is generated as <Generated>`). Then the entries of `rename.definitions`, in the order of the list
 * (resource, then schema name), each naming its resource, because the same-named definitions of the other resources keep their
 * name (`renamed: definition <Name> of <Resource> is generated as <Generated>`). A map definition has no type of its own, so for it
 * the generated name is only the key overrides.json and the `$ref`s use. Printed after the measured line, for a reviewer and a
 * commit message, and appended to the message of a failure raised once the renames are known.
 */
export function renamedLines(
  renamed: ReadonlyMap<string, string>,
  definitionRenames: readonly DefinitionRename[] = [],
): string[] {
  return [
    ...[...renamed].map(
      ([schemaName, generated]) => `renamed: definition ${schemaName} is generated as ${generated}`,
    ),
    ...definitionRenames.map(
      (r) => `renamed: definition ${r.schemaName} of ${r.short} is generated as ${r.generated}`,
    ),
  ];
}

/**
 * A failure that is raised once the renames are known can name a generated type that no schema holds, because a definition is
 * generated under another name: one named like a resource's root struct, or one `rename.definitions` names apart for a resource.
 * When there are renames, the message ends with the `renamed:` lines, so the run that fails still says which schema definition
 * each generated name stands for. With none, or with a throwable that is no Error, the failure is as it was. So it is for an
 * Error whose message cannot be assigned (a frozen Error, or a class whose `message` is a getter with no setter): the original
 * failure is rethrown without the lines, and the TypeError the assignment would raise never takes its place.
 */
export function withRenamedLines(
  err: unknown,
  renamed: ReadonlyMap<string, string>,
  definitionRenames: readonly DefinitionRename[] = [],
): unknown {
  if ((renamed.size === 0 && definitionRenames.length === 0) || !(err instanceof Error)) return err;
  try {
    err.message = [err.message, ...renamedLines(renamed, definitionRenames)].join('\n');
  } catch {
    // The failure the run had is the one to report; the lines only help to read it.
  }
  return err;
}

/** Everything `loadDocuments` does once the definition oneOfs are mapped and the root-struct renames are known. */
function loadRenamedDocuments(
  oneOf: {
    documents: readonly LoadedResource[];
    variants: readonly { readonly short: string; readonly name: string }[];
  },
  overrides: Overrides,
  variantsListed: readonly string[],
  renamed: ReadonlyMap<string, string>,
  rename: RenameTables,
  jsonMembers: ReadonlySet<string>,
): LoadResult {
  const rooted =
    renamed.size === 0 ? oneOf.documents : oneOf.documents.map((r) => repointResource(r, renamed));
  const overridesInUse = repointRefs(overrides, renamed);
  // The definitions whose oneOf is read as a variant, as `<Short>.<Name>` with the name the root-struct rule leaves.
  const variantReads = new Set(
    oneOf.variants.map((v) => `${v.short}.${renamed.get(v.name) ?? v.name}`),
  );
  const definitionRenames = checkDefinitionRenames(
    rooted,
    rename.definitions,
    renamed,
    overridesInUse,
    variantReads,
    variantsListed,
  );
  const documents =
    definitionRenames.length === 0 ? rooted : renameDefinitions(rooted, definitionRenames);
  // The entries of each resource, which the references in a patch to that resource's copy of a definition follow.
  const entriesOf = new Map<string, Map<string, string>>();
  for (const x of definitionRenames) {
    entriesOf.set(
      x.short,
      (entriesOf.get(x.short) ?? new Map<string, string>()).set(x.schemaName, x.generated),
    );
  }
  const entriesFor = (short: string): ReadonlyMap<string, string> =>
    entriesOf.get(short) ?? new Map<string, string>();

  const byName = new Map<string, { short: string; schema: SchemaNode }[]>();
  for (const r of documents) {
    for (const [name, def] of Object.entries(r.schema.definitions)) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name)!.push({ short: r.short, schema: def });
    }
  }
  const resourceProperties = new Map<string, Record<string, unknown>>(
    documents.map((r) => [`${r.short}Resource`, r.schema.properties]),
  );
  const { add, patches } = checkOverrides(overridesInUse, byName, resourceProperties, renamed);

  // An override is applied to EACH resource's body before the merge, so it can make two bodies that disagree on a keyword agree; the
  // merge rule itself is never loosened. The references in it follow the entries of the resource whose body it is applied to, as that
  // body's own references do.
  const patchedBodies = new Map<string, { short: string; schema: SchemaNode }[]>(
    [...byName].map(([name, held]) => [
      name,
      held.map((b) =>
        patches[name] === undefined
          ? b
          : {
              short: b.short,
              schema: deepMerge(
                b.schema,
                repointRefs(patches[name], entriesFor(b.short)),
              ) as SchemaNode,
            },
      ),
    ]),
  );

  // A variant is a property of the generated type, so the resources that hold a name must agree on it: a copy that is a variant would
  // hold the others to its exactly-one rule, and the merge, which sees the same members, would not say so. A copy is a variant when
  // variants.json lists its name, when its own description says so, or when its oneOf is read as one. A listed name makes every
  // holder one, so none can disagree.
  const listed = new Set(variantsListed);
  for (const [name, bodies] of patchedBodies) {
    if (listed.has(name)) continue;
    const via = (b: { short: string; schema: SchemaNode }): 'oneOf' | 'description' | undefined => {
      const schemaName =
        definitionRenames.find((x) => x.short === b.short && x.generated === name)?.schemaName ??
        name;
      if (variantReads.has(`${b.short}.${schemaName}`)) return 'oneOf';
      return describesVariant(b.schema) ? 'description' : undefined;
    };
    const readers = bodies.filter((b) => via(b) === 'oneOf').map((b) => b.short);
    const describers = bodies.filter((b) => via(b) === 'description').map((b) => b.short);
    const plain = bodies.filter((b) => via(b) === undefined).map((b) => b.short);
    if (readers.length + describers.length > 0 && plain.length > 0) {
      const side = (shorts: readonly string[], one: string, many: string): string =>
        `${andList(shorts)} ${shorts.length === 1 ? one : many}`;
      const sides = [
        ...(readers.length > 0
          ? [side(readers, 'reads its oneOf as a variant', 'read its oneOf as a variant')]
          : []),
        ...(describers.length > 0
          ? [side(describers, 'describes it as a variant', 'describe it as a variant')]
          : []),
        side(plain, 'holds it without one', 'hold it without one'),
      ];
      throw new Error(
        `definition "${name}": ${andList(sides)}, and a variant is one type for every resource that holds the name, so the exactly-one rule would apply to ${andList(plain)} too; list it in variants.json when every holder is exactly-one, otherwise name one side apart with an entry in rename.definitions`,
      );
    }
  }

  const definitions = new Map<string, SchemaNode>();
  const sources = new Map<string, string[]>();
  const added = new Set<string>();
  const constraintVariants = new Map<string, Record<string, Record<string, Partial<SchemaNode>>>>();
  const names = new Set([...byName.keys(), ...Object.keys(add)]);
  for (const name of [...names].sort()) {
    const patch = patches[name];
    if (!byName.has(name)) {
      definitions.set(name, withEmptyTable(add[name] as SchemaNode));
      sources.set(name, []);
      added.add(name);
      continue;
    }
    const bodies = patchedBodies.get(name)!;
    const { merged, constraintVariants: cv } = mergeWithRenameHint(
      name,
      bodies,
      rooted,
      definitionRenames,
      patch,
    );
    definitions.set(name, merged);
    sources.set(
      name,
      bodies.map((b) => b.short),
    );
    if (Object.keys(cv).length > 0) constraintVariants.set(name, cv);
  }

  // A patch named for `<Short>Resource` is merged into that resource's own properties; the other resources are not copied. The
  // references in it follow the entries of that resource, as the references of its document do.
  const patchedResources = documents.map((r): LoadedResource => {
    const body = patches[`${r.short}Resource`];
    if (!isPlain(body)) return r;
    const properties: Record<string, SchemaNode> = { ...r.schema.properties };
    for (const [member, memberPatch] of Object.entries(body)) {
      properties[member] = deepMerge(
        properties[member],
        repointRefs(memberPatch, entriesFor(r.short)),
      ) as SchemaNode;
    }
    return { ...r, schema: { ...r.schema, properties } };
  });

  for (const r of patchedResources) {
    checkRefs(r.short, r.schema.properties, '/properties', definitions);
    checkRefs(r.short, r.schema.definitions, '/definitions', definitions);
  }
  // The patched table too: a $ref an override adds is not in any resource schema.
  for (const [name, def] of definitions)
    checkRefs('merged', def, `/definitions/${name}`, definitions);

  for (const v of variantsListed) {
    const def = definitions.get(v);
    if (!def) {
      // A definition named like a resource's root struct is held under its generated name, so a listing under the schema name finds
      // none. The refusal names the generated name; it says to list that name only when that definition has a variant shape.
      const generated = renamed.get(v);
      const generatedDef = generated === undefined ? undefined : definitions.get(generated);
      const tail =
        generatedDef !== undefined && !isVariantShape(generatedDef)
          ? ': file it under that name'
          : '';
      const where =
        generated === undefined
          ? ''
          : `; the schema definition "${v}" is generated as "${generated}"${tail}`;
      throw new Error(`variants.json: "${v}" is not a definition${where}`);
    }
    const why = isVariantShape(def);
    if (why) throw new Error(`variants.json: "${v}" ${why}`);
  }
  const described = [...definitions.entries()]
    .filter(([, d]) => describesVariant(d))
    .map(([n]) => n);
  for (const v of described) {
    const why = isVariantShape(definitions.get(v)!);
    if (why) throw new Error(`definition "${v}" describes itself as a variant but ${why}`);
  }
  // A definition that a rename gave another name is a variant under that name.
  const mappedVariants = oneOf.variants.map(
    (v) =>
      definitionRenames.find((r) => r.short === v.short && r.schemaName === v.name)?.generated ??
      renamed.get(v.name) ??
      v.name,
  );
  for (const v of mappedVariants) {
    const why = isVariantShape(definitions.get(v)!);
    if (why) throw new Error(`definition "${v}": its oneOf is read as a variant, but it ${why}`);
  }
  const variants = [...new Set([...variantsListed, ...described, ...mappedVariants])].sort();

  return {
    definitions,
    sources,
    added,
    renamed,
    definitionRenames,
    hoistedNames: rename.hoisted,
    jsonMembers,
    constraintVariants,
    variants,
    resources: patchedResources,
  };
}
