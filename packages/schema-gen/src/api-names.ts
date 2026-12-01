// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { Model, Struct, TypeRef } from './generate-model';

/** The API-side differences the registry schema cannot express. Keys are CloudFormation names. */
export interface ApiNames {
  /** struct name -> CloudFormation member name -> the API's spelling of that member. */
  readonly memberOverrides: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** resource short name -> the members of its <Short>Resource struct that the API request nests under one member. */
  readonly reshapes: Readonly<Record<string, ApiReshapeInput>>;
  /**
   * The memberOverrides keys that are deliberately for a resource's root struct. A key is ambiguous while a schema definition of
   * that name is generated as a struct under another name: it could be meant for the root struct or for that struct, so
   * checkApiNames refuses it unless it is listed here. A definition generated as an enum or a map makes no key ambiguous. Read by
   * the generator only; nothing is emitted from it.
   */
  readonly rootStructKeys?: readonly string[];
}
export interface ApiReshapeInput {
  readonly nestUnder: string;
  readonly members: readonly string[];
}

export const EMPTY_API_NAMES: ApiNames = { memberOverrides: {}, reshapes: {} };

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;

/** An object made by an object literal, `JSON.parse` or `Object.create(null)`, from any realm; not an array, a Date, a Map, a Set or a class instance. */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** `path` extended by a key: `.Key` for an identifier-shaped key, `["any key"]` otherwise. */
const childPath = (path: string, key: string): string =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;

/**
 * What a value that is no plain object is, for a refusal: `an instance of Date` for a class that names itself, `an instance of an
 * anonymous class` when its class has no name, and `an object with a non-plain prototype` when the constructor the object reports
 * is not the one its prototype belongs to (members inherited from a prototype object, whose `constructor` is the inherited
 * `Object`; an own data key named `constructor`): the name of a class the object is not an instance of would mislead.
 */
function describeInstance(value: object): string {
  const ctor: unknown = (value as { constructor?: unknown }).constructor;
  if (typeof ctor !== 'function' || ctor.prototype !== Object.getPrototypeOf(value)) {
    return 'an object with a non-plain prototype';
  }
  return ctor.name !== '' ? `an instance of ${ctor.name}` : 'an instance of an anonymous class';
}

/**
 * The one input rule of every transform, run once on the whole input before any shaping starts: the input is a plain object, and
 * so is every object below it, however deep, at a struct the walk reaches or at one it never reaches. Arrays and scalars pass.
 * A Date, a Map, a Set, a class instance or an object whose members are getters on its prototype is refused with its path: the
 * walk would return it unshaped, as `{}` or as its own fields under a rename, with no error, and which transform noticed would
 * depend on which tables it walks. So are a function, a symbol and a bigint (a request serialized later would drop the first two
 * without a word and throw on the third without a path), a non-finite number and an undefined array entry or hole (both
 * written as `null`) and a cycle, which names the path it closes at and the path it refers back
 * to. A wrongly kinded plain object or scalar at an array or map edge is not refused here; it passes through unshaped, as
 * designed. `@cfq/core` holds its own copy of this rule, and the parity fixture holds the two equal.
 */
function requirePlainInput(fn: string, what: string, props: unknown): void {
  if (!isPlainObject(props)) {
    throw new Error(`${fn}: the properties of "${what}" must be a plain object`);
  }
  requirePlainBelow(fn, '$', props, new Map());
}

const PLAIN_TAIL = 'only plain objects, arrays and scalars are shaped';

/** `held` maps each object on the CURRENT path to its path, so a cycle names both ends and an object referenced from two places (a shared value, no cycle) is admitted. */
function requirePlainBelow(
  fn: string,
  path: string,
  value: unknown,
  held: Map<object, string>,
): void {
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    throw new Error(`${fn}: ${path} is a ${typeof value}; ${PLAIN_TAIL}`);
  }
  // NaN and the infinities: a request serialized later would write them as `null`. The plain-object tail would read as allowing a
  // number, so this refusal says what to do instead.
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(
      `${fn}: ${path} is a non-finite number; it would be written as null; give a finite number`,
    );
  }
  if (typeof value !== 'object' || value === null) return;
  const outer = held.get(value);
  if (outer !== undefined) {
    throw new Error(`${fn}: ${path} refers back to ${outer}; ${PLAIN_TAIL}`);
  }
  if (!Array.isArray(value) && !isPlainObject(value)) {
    throw new Error(`${fn}: ${path} is ${describeInstance(value)}; ${PLAIN_TAIL}`);
  }
  held.set(value, path);
  if (Array.isArray(value)) {
    // An index loop, not forEach: forEach skips a hole of a sparse array, which a request serialized later would write as `null`
    // like an undefined entry. A hole reads as `undefined` here and is refused with its index.
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      if (item === undefined) {
        throw new Error(
          `${fn}: ${path}[${index}] is an undefined array entry; it would be written as null; remove the entry`,
        );
      }
      requirePlainBelow(fn, `${path}[${index}]`, item, held);
    }
  } else {
    for (const [key, item] of Object.entries(value)) {
      requirePlainBelow(fn, childPath(path, key), item, held);
    }
  }
  held.delete(value);
}

/** The object at a walked struct edge or map layer: the object to shape, or undefined for an array, null or a scalar (they pass through unshaped). `requirePlainInput` has already refused every non-plain object. */
function structAt(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function loadApiNames(file: string): ApiNames {
  const doc: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isPlainObject(doc)) {
    throw new Error('api-names.json: must be an object with memberOverrides and reshapes tables');
  }
  const unknownTable = Object.keys(doc).find(
    (k) => k !== 'memberOverrides' && k !== 'reshapes' && k !== 'rootStructKeys',
  );
  if (unknownTable !== undefined) {
    throw new Error(
      `api-names.json: unknown key "${unknownTable}"; expected memberOverrides, reshapes and rootStructKeys`,
    );
  }
  for (const table of ['memberOverrides', 'reshapes'] as const) {
    if (doc[table] === undefined) throw new Error(`api-names.json: missing table "${table}"`);
    if (!isPlainObject(doc[table]))
      throw new Error(`api-names.json: table "${table}" must be an object`);
  }
  // The shape checks below keep checkApiNames from crashing on a hand-edited file.
  for (const [struct, table] of Object.entries(doc.memberOverrides as Record<string, unknown>)) {
    if (!isPlainObject(table) || !Object.values(table).every((v) => typeof v === 'string')) {
      throw new Error(`api-names.json: memberOverrides "${struct}" must be an object of strings`);
    }
  }
  for (const [short, r] of Object.entries(doc.reshapes as Record<string, unknown>)) {
    if (!isPlainObject(r) || typeof r.nestUnder !== 'string') {
      throw new Error(
        `api-names.json: reshape "${short}" must be an object with nestUnder and members`,
      );
    }
    if (!Array.isArray(r.members) || !r.members.every((m) => typeof m === 'string')) {
      throw new Error(`api-names.json: reshape "${short}": members must be an array of strings`);
    }
    const unknownKey = Object.keys(r).find((k) => k !== 'nestUnder' && k !== 'members');
    if (unknownKey !== undefined) {
      throw new Error(
        `api-names.json: reshape "${short}": unknown key "${unknownKey}"; expected nestUnder and members`,
      );
    }
  }
  const rootStructKeys = doc.rootStructKeys;
  if (
    rootStructKeys !== undefined &&
    (!Array.isArray(rootStructKeys) || !rootStructKeys.every((k) => typeof k === 'string'))
  ) {
    throw new Error('api-names.json: "rootStructKeys" must be an array of strings');
  }
  return {
    memberOverrides: doc.memberOverrides as ApiNames['memberOverrides'],
    reshapes: doc.reshapes as ApiNames['reshapes'],
    ...(rootStructKeys === undefined ? {} : { rootStructKeys: rootStructKeys as string[] }),
  };
}

/**
 * The refusal of an entry whose key names a resource's root struct and is also the schema name of a definition that is generated
 * as a struct under another name. The entry may be for either struct and the file alone does not say which, so checkApiNames
 * refuses it unless the key is listed in rootStructKeys. When the definition's struct has every member of the entry, the entry can
 * be rekeyed to it. When it lacks one, a rekey would be refused as an unknown member, which is how a stale entry shows, so the
 * refusal says that and does not claim the definition has the member.
 */
function ambiguousEntry(
  model: Model,
  root: Struct,
  definition: Struct,
  table: Readonly<Record<string, string>>,
): string {
  const short = model.resources.find((r) => r.structName === root.name)?.short ?? root.name;
  const members = Object.keys(table).sort();
  const missing = members.filter((cfn) => !definition.members.some((m) => m.cfnName === cfn));
  const head = `api-names.json: memberOverrides "${root.name}" is ambiguous: it names the root struct of resource ${short}, and the schema definition "${root.name}" is generated as "${definition.name}", `;
  const optIn = `list "${root.name}" in rootStructKeys if it is for the root struct`;
  return missing.length === 0
    ? `${head}which also has ${members.join(', ')}; rekey the entry to "${definition.name}" if it is for the definition, or ${optIn}`
    : `${head}which does not have ${missing.join(', ')}; rekeying the entry to "${definition.name}" would be refused as an unknown member, which shows the entry is stale for the definition; ${optIn}`;
}

/** Refuses an entry the model cannot honor, so a stale table never reaches names.ts. */
export function checkApiNames(model: Model, api: ApiNames): void {
  for (const structName of Object.keys(api.memberOverrides).sort()) {
    const s = model.structs.find((x) => x.name === structName);
    if (!s) throw new Error(`api-names.json: memberOverrides names unknown struct "${structName}"`);
    const table = api.memberOverrides[structName]!;
    if (Object.keys(table).length === 0) {
      throw new Error(`api-names.json: memberOverrides "${structName}" is empty; remove it`);
    }
    for (const cfn of Object.keys(table).sort()) {
      const apiName = table[cfn]!;
      if (!s.members.some((m) => m.cfnName === cfn)) {
        // A definition named like a resource's root struct is a struct or an enum under its generated name, and its schema name is the
        // root struct's key. The refusal names the generated name; it says to file the entry there only when that struct has the
        // member, because a renamed enum has no members and a name the struct lacks is refused there too. A renamed map definition
        // has no type, so nothing here finds it and its refusal stays plain.
        const renamedStruct = model.structs.find((x) => x.schemaName === structName);
        const renamedType = renamedStruct ?? model.enums.find((x) => x.schemaName === structName);
        const tail = renamedStruct?.members.some((m) => m.cfnName === cfn)
          ? ': file it under that name'
          : '';
        const where =
          renamedType === undefined
            ? ''
            : `; the schema definition "${structName}" is generated as "${renamedType.name}"${tail}`;
        throw new Error(
          `api-names.json: "${structName}.${cfn}" is not a member of ${structName}${where}`,
        );
      }
      if (apiName === cfn) {
        throw new Error(
          `api-names.json: "${structName}.${cfn}" override equals the CloudFormation name; remove it`,
        );
      }
      if (!PASCAL.test(apiName)) {
        throw new Error(
          `api-names.json: "${structName}.${cfn}" API spelling "${apiName}" is not PascalCase`,
        );
      }
    }
  }
  for (const short of Object.keys(api.reshapes).sort()) {
    const r = model.resources.find((x) => x.short === short);
    if (!r) {
      throw new Error(
        `api-names.json: reshapes names unknown resource "${short}"; expected one of ${model.resources.map((x) => x.short).join(', ')}`,
      );
    }
    const s = model.structs.find((x) => x.name === r.structName)!;
    const { nestUnder, members } = api.reshapes[short]!;
    if (!PASCAL.test(nestUnder)) {
      throw new Error(
        `api-names.json: reshape "${short}": nestUnder "${nestUnder}" is not PascalCase`,
      );
    }
    // Whether nestUnder clashes with a top-level key is checkEffectiveKeys's one test, made against
    // the keys the API sees (an override renames a member, a reshape moves one down a level), not
    // against the CloudFormation names.
    if (members.length === 0) {
      throw new Error(`api-names.json: reshape "${short}": members is empty`);
    }
    const canonical = [...new Set(members)].sort();
    if (canonical.length !== members.length || canonical.some((m, i) => m !== members[i])) {
      throw new Error(`api-names.json: reshape "${short}": members must be sorted and unique`);
    }
    for (const m of members) {
      if (!s.members.some((x) => x.cfnName === m)) {
        throw new Error(
          `api-names.json: reshape "${short}": "${m}" is not a member of ${r.structName}`,
        );
      }
    }
  }
  checkEffectiveKeys(model, api);
  checkAmbiguousKeys(model, api);
}

/**
 * The last pass of checkApiNames, so every other refusal keeps its text and its place. Every entry has been accepted by its root
 * struct by now. When a definition of the entry's key was renamed and is generated as a struct, the entry may have been written
 * for that definition before the rename, and the same lines would now rename the root struct's members instead: the emitted
 * tables are byte-identical, so no diff shows the change. Such an entry is refused unless its key is listed in rootStructKeys,
 * and a listed key that no entry of a renamed struct's schema name uses is refused as stale, so the opt-in never outlives the
 * ambiguity. A definition generated as an enum or a map has no members to file an entry under, so it makes no key ambiguous.
 */
function checkAmbiguousKeys(model: Model, api: ApiNames): void {
  const optedIn = new Set(api.rootStructKeys ?? []);
  const ambiguous = new Set<string>();
  for (const structName of Object.keys(api.memberOverrides).sort()) {
    const definition = model.structs.find((x) => x.schemaName === structName);
    if (definition === undefined) continue;
    ambiguous.add(structName);
    if (!optedIn.has(structName)) {
      const root = model.structs.find((x) => x.name === structName)!;
      throw new Error(ambiguousEntry(model, root, definition, api.memberOverrides[structName]!));
    }
  }
  for (const key of [...optedIn].sort()) {
    if (ambiguous.has(key)) continue;
    throw new Error(
      Object.prototype.hasOwnProperty.call(api.memberOverrides, key)
        ? `api-names.json: rootStructKeys lists "${key}", which no renamed definition makes ambiguous; remove it`
        : `api-names.json: rootStructKeys lists "${key}", but memberOverrides has no entry of that name; remove it`,
    );
  }
}

/**
 * The reference transform from CloudFormation properties to the API request body, the one
 * `checkApiNames` assumes. `props` is the CloudFormation-keyed value of the struct named `struct`,
 * and the call walks it through the model's struct-typed members (an array's items, a map's values
 * included), so one call at the root shapes every nested struct. In each struct it is one pass over
 * that struct's properties into a fresh object: each member is written under its API spelling (the
 * override, else its CloudFormation name), at the top level or, when the reshape moves it, into the
 * nested object; the nested object is attached under `nestUnder` last. The override table is the
 * struct's own entry, resolved from the struct name, so no struct takes another's. The reshape is the
 * entry of the resource whose `<Short>Resource` struct the call starts at and applies there only: a
 * `<Short>Resource` struct that appears below another member is renamed by its own overrides and is
 * never reshaped. A key the struct does not
 * declare, and a value whose kind is not the member's (a string where a struct belongs), pass through; but
 * an output key written twice (an undeclared key equal to a renamed member's API spelling, or to nestUnder)
 * is refused, naming the struct and the key, because the survivor would depend on key order.
 * Renaming in place and then nesting, or nesting and then renaming, or creating `top[nestUnder]`
 * first, each get a swap, an override that equals a top-level key, or a `nestUnder` that is a
 * member's CloudFormation name wrong. `props` is not changed.
 */
export function applyApiShape(
  props: Readonly<Record<string, unknown>>,
  struct: string,
  api: ApiNames,
  model: Model,
): Record<string, unknown> {
  requirePlainInput('applyApiShape', struct, props);
  return shapeStructOf(props, struct, api, model, true, '$');
}

function shapeStructOf(
  props: Readonly<Record<string, unknown>>,
  struct: string,
  api: ApiNames,
  model: Model,
  atRoot: boolean,
  path: string,
): Record<string, unknown> {
  const s = model.structs.find((x) => x.name === struct);
  if (s === undefined) throw new Error(`applyApiShape: unknown struct "${struct}"`);
  const overrides = ownValue(api.memberOverrides, struct) ?? {};
  const resource = atRoot ? model.resources.find((r) => r.structName === struct) : undefined;
  const reshape = resource === undefined ? undefined : ownValue(api.reshapes, resource.short);
  const moved = new Set(reshape?.members ?? []);
  const top: Record<string, unknown> = {};
  const nested: Record<string, unknown> = {};
  for (const [cfn, value] of Object.entries(props)) {
    const member = s.members.find((m) => m.cfnName === cfn);
    const shaped =
      member === undefined
        ? value
        : shapeValue(value, member.type, api, model, childPath(path, cfn));
    put(moved.has(cfn) ? nested : top, ownValue(overrides, cfn) ?? cfn, shaped, struct);
  }
  if (reshape !== undefined && Object.keys(nested).length > 0) {
    put(top, reshape.nestUnder, nested, struct);
  }
  return top;
}

/** One struct-typed member in names.ts's API_SHAPE_WALK: the struct its value is, and how many array or map layers wrap it (outermost first). */
export interface ApiShapeEdge {
  readonly struct: string;
  readonly wrap?: readonly ('array' | 'map')[];
}
/** struct name -> CloudFormation member name -> the edge to the struct-typed value, for the structs that reach an override or a reshape. */
export type ApiShapeWalk = Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>>;

/** The struct a member's type bottoms out in, with the array and map layers around it, or undefined for a scalar or enum. */
function structEdge(type: TypeRef): ApiShapeEdge | undefined {
  const wrap: ('array' | 'map')[] = [];
  let t: TypeRef = type;
  for (;;) {
    if (t.kind === 'array') {
      wrap.push('array');
      t = t.items;
    } else if (t.kind === 'map') {
      wrap.push('map');
      t = t.values;
    } else {
      break;
    }
  }
  if (t.kind !== 'struct') return undefined;
  return wrap.length === 0 ? { struct: t.name } : { struct: t.name, wrap };
}

/**
 * The structs of `model` that are `seeds` or reach one (transitively, through struct, array and map members), each with its
 * struct-typed members that lead on to one: the closure both walk tables are built by. Minimal (a struct with no such member,
 * and a member into a struct off every path, are left out) and sorted, so the emitted table is deterministic. A cycle in the
 * model ends where the closure stops growing.
 */
function walkTo(model: Model, seeds: ReadonlySet<string>): ApiShapeWalk {
  const reach = new Set<string>(seeds);
  const edgesOf = (s: Model['structs'][number]): [string, ApiShapeEdge][] =>
    s.members.flatMap((m): [string, ApiShapeEdge][] => {
      const edge = structEdge(m.type);
      return edge === undefined ? [] : [[m.cfnName, edge]];
    });
  for (let grew = true; grew;) {
    grew = false;
    for (const s of model.structs) {
      if (!reach.has(s.name) && edgesOf(s).some(([, e]) => reach.has(e.struct))) {
        reach.add(s.name);
        grew = true;
      }
    }
  }
  const walk: Record<string, Record<string, ApiShapeEdge>> = {};
  for (const s of [...model.structs].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!reach.has(s.name)) continue;
    const edges = edgesOf(s)
      .filter(([, e]) => reach.has(e.struct))
      .sort(([a], [b]) => (a < b ? -1 : 1));
    if (edges.length > 0) walk[s.name] = Object.fromEntries(edges);
  }
  return walk;
}

/**
 * The member-type graph a request writer needs and cannot read from the types, which are erased at runtime: for every struct
 * that reaches an override or a reshape (transitively, through struct, array and map members), its struct-typed members that lead
 * on to one.
 */
export function buildApiShapeWalk(model: Model, api: ApiNames): ApiShapeWalk {
  const seeds = new Set<string>(Object.keys(api.memberOverrides));
  for (const short of Object.keys(api.reshapes)) {
    const r = model.resources.find((x) => x.short === short);
    if (r !== undefined) seeds.add(r.structName);
  }
  return walkTo(model, seeds);
}

/** The two tables names.ts exports for a request writer that has to leave a JSON document as it was given. */
export interface JsonDocumentTables {
  /** struct name -> the CloudFormation names of its members that are JSON documents, sorted. */
  readonly members: Readonly<Record<string, readonly string[]>>;
  /**
   * struct name -> CloudFormation member name -> the edge to the struct-typed value, for every struct that holds a JSON document or
   * reaches one, and only for the members that lead on to one: the shape and the rule of API_SHAPE_WALK.
   */
  readonly walk: ApiShapeWalk;
}

/** The type a member holds once the array and map layers around it are removed. */
function bottomOf(type: TypeRef): TypeRef {
  let t = type;
  while (t.kind === 'array' || t.kind === 'map') t = t.kind === 'array' ? t.items : t.values;
  return t;
}

/**
 * Where the JSON documents of `model` sit. A request writer that respells the keys of a request body cannot tell a document from a
 * struct without these: the document's keys are its own, and the types that say so are erased at runtime. A JSON document is a
 * member kind only, so the members table is every struct's `json` members, and the walk is the closure of the structs that hold
 * one. A model that holds one below an array or map layer is refused, as emitValidators refuses it: neither table can name such a
 * document, and a writer that trusted them would respell its keys with no error.
 */
export function buildJsonDocumentTables(model: Model): JsonDocumentTables {
  const members: Record<string, string[]> = {};
  for (const s of [...model.structs].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    for (const m of s.members) {
      if (m.type.kind !== 'json' && bottomOf(m.type).kind === 'json') {
        throw new Error(`${s.name}.${m.cfnName}: a JSON document is a member type only`);
      }
    }
    const names = s.members
      .filter((m) => m.type.kind === 'json')
      .map((m) => m.cfnName)
      .sort();
    if (names.length > 0) members[s.name] = names;
  }
  return { members, walk: walkTo(model, new Set(Object.keys(members))) };
}

/** resource short name -> the name of its root struct, `<Short>Resource`: the one place a request writer learns which struct a resource's properties are. */
export function buildApiResourceRoots(model: Model): Record<string, string> {
  return Object.fromEntries(
    [...model.resources]
      .sort((a, b) => (a.short < b.short ? -1 : 1))
      .map((r) => [r.short, r.structName] as const),
  );
}

/** The tables names.ts exports, as a request writer reads them. */
export interface ApiShapeTables {
  readonly overridesCfn: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly reshapes: Readonly<Record<string, ApiReshapeInput>>;
  readonly walk: ApiShapeWalk;
  /** API_RESOURCE_ROOTS: resource short name -> root struct name. */
  readonly roots: Readonly<Record<string, string>>;
}

/**
 * The same transform as applyApiShape, from the four exported tables alone and no model: what the core writer does.
 * `resource` is the resource's SHORT NAME (a key of API_RESOURCE_ROOTS, `Topic` and not `TopicResource`): the root struct comes
 * from the roots table and the reshape entry is the one under the same short name, applied at that root only. A name that is not
 * a key of the roots table is refused with the list of known names. The parity tests hold this equal to applyApiShape.
 */
export function applyApiShapeFromTables(
  props: Readonly<Record<string, unknown>>,
  resource: string,
  t: ApiShapeTables,
): Record<string, unknown> {
  const root = ownValue(t.roots, resource);
  if (root === undefined) {
    throw new Error(
      `applyApiShapeFromTables: unknown resource "${resource}"; expected one of ${Object.keys(t.roots).sort().join(', ')}`,
    );
  }
  requirePlainInput('applyApiShapeFromTables', resource, props);
  return shapeStruct(props, root, ownValue(t.reshapes, resource), t, '$');
}

function shapeStruct(
  props: Readonly<Record<string, unknown>>,
  struct: string,
  reshape: ApiReshapeInput | undefined,
  t: ApiShapeTables,
  path: string,
): Record<string, unknown> {
  const overrides = ownValue(t.overridesCfn, struct) ?? {};
  const edges = ownValue(t.walk, struct) ?? {};
  const moved = new Set(reshape?.members ?? []);
  const top: Record<string, unknown> = {};
  const nested: Record<string, unknown> = {};
  for (const [cfn, value] of Object.entries(props)) {
    const edge = ownValue(edges, cfn);
    const shaped =
      edge === undefined ? value : walkValue(value, edge, edge.wrap ?? [], t, childPath(path, cfn));
    put(moved.has(cfn) ? nested : top, ownValue(overrides, cfn) ?? cfn, shaped, struct);
  }
  if (reshape !== undefined && Object.keys(nested).length > 0) {
    put(top, reshape.nestUnder, nested, struct);
  }
  return top;
}

function walkValue(
  value: unknown,
  edge: ApiShapeEdge,
  wrap: readonly ('array' | 'map')[],
  t: ApiShapeTables,
  path: string,
): unknown {
  const [layer, ...rest] = wrap;
  if (layer === undefined) {
    const struct = structAt(value);
    return struct === undefined ? value : shapeStruct(struct, edge.struct, undefined, t, path);
  }
  if (layer === 'array') {
    return Array.isArray(value)
      ? value.map((item: unknown, i) => walkValue(item, edge, rest, t, `${path}[${i}]`))
      : value;
  }
  const map = structAt(value);
  if (map === undefined) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(map)) {
    define(out, key, walkValue(item, edge, rest, t, childPath(path, key)));
  }
  return out;
}

/** The value of a member of type `type`, with every struct inside it shaped. */
function shapeValue(
  value: unknown,
  type: TypeRef,
  api: ApiNames,
  model: Model,
  path: string,
): unknown {
  switch (type.kind) {
    case 'struct': {
      const struct = structAt(value);
      return struct === undefined
        ? value
        : shapeStructOf(struct, type.name, api, model, false, path);
    }
    case 'array':
      return Array.isArray(value)
        ? value.map((item: unknown, i) => shapeValue(item, type.items, api, model, `${path}[${i}]`))
        : value;
    case 'map': {
      const map = structAt(value);
      if (map === undefined) return value;
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(map)) {
        define(out, key, shapeValue(item, type.values, api, model, childPath(path, key)));
      }
      return out;
    }
    default:
      return value;
  }
}

/**
 * Writes a struct's output key. A key already written to this object means two members (an undeclared key beside a renamed
 * member, or beside nestUnder) would share one API key; which one won would depend on key order, so it is refused.
 */
function put(target: Record<string, unknown>, key: string, value: unknown, struct: string): void {
  if (Object.prototype.hasOwnProperty.call(target, key)) {
    throw new Error(`struct "${struct}" writes the API key "${key}" twice`);
  }
  define(target, key, value);
}

/** An own data property, so a key such as `__proto__` is a key and not the prototype. */
function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

const ownValue = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

/**
 * cli-input.json carries one key per member, so the keys the API sees must be distinct: an
 * overridden member under its API spelling, every other member under its CloudFormation name, and
 * for a reshaped resource the members moved under `nestUnder` in a level of their own, with
 * `nestUnder` itself a key of the top level. Comparing an override with the CloudFormation names
 * instead would refuse a swap (`{A: 'B', B: 'A'}`) and miss a clash with `nestUnder`.
 */
function checkEffectiveKeys(model: Model, api: ApiNames): void {
  const reshapes = new Map<string, { short: string; reshape: ApiReshapeInput }>();
  for (const short of Object.keys(api.reshapes)) {
    const r = model.resources.find((x) => x.short === short)!;
    reshapes.set(r.structName, { short, reshape: api.reshapes[short]! });
  }
  const structNames = [...new Set([...Object.keys(api.memberOverrides), ...reshapes.keys()])];
  for (const structName of structNames.sort()) {
    const s = model.structs.find((x) => x.name === structName)!;
    const table = Object.prototype.hasOwnProperty.call(api.memberOverrides, structName)
      ? api.memberOverrides[structName]!
      : {};
    const entry = reshapes.get(structName);
    const moved = new Set(entry?.reshape.members ?? []);
    const levels = [new Map<string, string>(), new Map<string, string>()];
    for (const cfn of s.members.map((m) => m.cfnName).sort()) {
      const override = ownValue(table, cfn);
      const key = override ?? cfn;
      const level = levels[moved.has(cfn) ? 1 : 0]!;
      const prev = level.get(key);
      if (prev !== undefined) {
        const prevOverridden = ownValue(table, prev) !== undefined;
        if (override !== undefined && prevOverridden) {
          throw new Error(
            `api-names.json: "${structName}.${cfn}" and "${structName}.${prev}" both map to API name "${key}"`,
          );
        }
        const overridden = override !== undefined ? cfn : prev;
        throw new Error(
          `api-names.json: "${structName}.${overridden}" API spelling "${key}" is also a member of ${structName}`,
        );
      }
      level.set(key, cfn);
    }
    const holder = entry ? levels[0]!.get(entry.reshape.nestUnder) : undefined;
    if (entry && holder !== undefined) {
      throw new Error(
        `api-names.json: reshape "${entry.short}": nestUnder "${entry.reshape.nestUnder}" is also the API spelling of ${structName}.${holder}`,
      );
    }
  }
}
