// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { ApiReshape, ApiShapeEdge } from '../generated/names';
import {
  API_MEMBER_OVERRIDES_CFN,
  API_RESHAPES,
  API_RESOURCE_ROOTS,
  API_SHAPE_WALK,
  JSON_DOCUMENT_MEMBERS,
  JSON_DOCUMENT_WALK,
  MEMBER_NAMES,
} from '../generated/names';

/**
 * The four generated tables `applyApiShape` reads, as `names.ts` exports them. The edge and reshape types are the
 * generated ones, so a change to either in the generator is a compile error here and never a silent branch.
 */
export interface ApiShapeTables {
  /** Resource short name -> the name of its root struct. */
  readonly roots: Readonly<Record<string, string>>;
  /** Struct -> CloudFormation member name -> the API's spelling. */
  readonly overridesCfn: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Resource short name -> the nest the API request holds some members in. */
  readonly reshapes: Readonly<Record<string, ApiReshape>>;
  /** Struct -> CloudFormation member name -> the struct-typed value it holds. */
  readonly walk: Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>>;
}

/** The four tables of `applyApiShape` and the two that `toApiBody` and `toCfnJson` read beside them to find the JSON documents. */
export interface ApiBodyTables extends ApiShapeTables {
  /** Struct -> the CloudFormation names of its members that are JSON documents. */
  readonly documents: Readonly<Record<string, readonly string[]>>;
  /** Struct -> CloudFormation member name -> the struct-typed value that leads on to a JSON document. */
  readonly documentWalk: Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>>;
}

const GENERATED_TABLES: ApiShapeTables = {
  roots: API_RESOURCE_ROOTS,
  overridesCfn: API_MEMBER_OVERRIDES_CFN,
  reshapes: API_RESHAPES,
  walk: API_SHAPE_WALK,
};

const GENERATED_BODY_TABLES: ApiBodyTables = {
  ...GENERATED_TABLES,
  documents: JSON_DOCUMENT_MEMBERS,
  documentWalk: JSON_DOCUMENT_WALK,
};

/** A value held under the table's own key; a name such as `constructor` is no key of a plain table. */
const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

/** An own data property, so a key such as `__proto__` is a key and not the prototype. */
function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** `define`, refusing a key already written: which of two members won would depend on key order. */
function put(target: Record<string, unknown>, key: string, value: unknown, writer: string): void {
  if (Object.prototype.hasOwnProperty.call(target, key)) {
    throw new Error(`${writer} "${key}" twice`);
  }
  define(target, key, value);
}

/**
 * An object made by an object literal, `JSON.parse` or `Object.create(null)`, from any realm; not an array, a Date, a Map or a class
 * instance. Internal: this file is not re-exported from the package.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** `path` extended by a key: `.key` for an identifier-shaped key, `["any key"]` otherwise. */
const childPath = (path: string, key: string): string =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;

/**
 * What a value that is no plain object is, for a refusal: `an instance of Date` for a class that names itself, `an instance of an
 * anonymous class` when its class has no name, and `an object with a non-plain prototype` when the constructor the object
 * reports is not the one its prototype belongs to (members inherited from a prototype object, whose `constructor` is the
 * inherited `Object`; an own data key named `constructor`): the name of a class the object is not an instance of would mislead.
 * Internal: this file is not re-exported from the package.
 */
export function describeInstance(value: object): string {
  const ctor: unknown = (value as { constructor?: unknown }).constructor;
  if (typeof ctor !== 'function' || ctor.prototype !== Object.getPrototypeOf(value)) {
    return 'an object with a non-plain prototype';
  }
  return ctor.name !== '' ? `an instance of ${ctor.name}` : 'an instance of an anonymous class';
}

const NON_FINITE = 'a non-finite number';

/**
 * `a function`, `a symbol` or `a bigint` for a value JSON cannot carry (stringify drops the first two and throws without a path
 * on the third), `a non-finite number` for NaN and the infinities (stringify writes them as `null`); undefined for any other
 * value.
 */
function describeUncarriable(value: unknown): string | undefined {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return NON_FINITE;
  }
  return typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint'
    ? `a ${typeof value}`
    : undefined;
}

/**
 * The refusal for a value JSON cannot carry. A non-finite number has its own tail, because the plain-object tail of the other
 * kinds ("only plain objects, arrays and scalars ...") would read as allowing a number, and it says what to do instead.
 */
function uncarriableError(label: string, path: string, kind: string, tail: string): Error {
  const advice = kind === NON_FINITE ? 'it would be written as null; give a finite number' : tail;
  return new Error(`${label}: ${path} is ${kind}; ${advice}`);
}

/** The refusal for an `undefined` array entry, which `JSON.stringify` writes as `null`; `path` is the entry's own path. */
function undefinedEntryError(label: string, path: string): Error {
  return new Error(
    `${label}: ${path} is an undefined array entry; it would be written as null; remove the entry`,
  );
}

/** The refusal for an object met again below itself: where it closes and where it was first met. */
function cycleError(label: string, path: string, outer: string, tail: string): Error {
  return new Error(`${label}: ${path} refers back to ${outer}; ${tail}`);
}

/**
 * The deep rule, run once on a whole value before anything reads it: every object in it, however deep, is a plain object or an
 * array; scalars pass; a function, a symbol, a bigint and an object that holds itself (directly or below) are refused with their
 * path. `held` maps each object on the CURRENT path to its path, so a cycle names both ends and an object referenced from two
 * places (a shared value, no cycle) is admitted.
 */
function requirePlainDeep(
  label: string,
  tail: string,
  path: string,
  value: unknown,
  held: Map<object, string>,
): void {
  const uncarriable = describeUncarriable(value);
  if (uncarriable !== undefined) {
    throw uncarriableError(label, path, uncarriable, tail);
  }
  if (typeof value !== 'object' || value === null) {
    return;
  }
  const outer = held.get(value);
  if (outer !== undefined) {
    throw cycleError(label, path, outer, tail);
  }
  if (!Array.isArray(value) && !isPlainObject(value)) {
    throw new Error(`${label}: ${path} is ${describeInstance(value)}; ${tail}`);
  }
  held.set(value, path);
  if (Array.isArray(value)) {
    // An index loop, not forEach: forEach skips a hole of a sparse array, which JSON.stringify writes as `null` like an
    // undefined entry; here a hole reads as `undefined` and is refused with its index.
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      if (item === undefined) {
        throw undefinedEntryError(label, `${path}[${index}]`);
      }
      requirePlainDeep(label, tail, `${path}[${index}]`, item, held);
    }
  } else {
    for (const [key, item] of Object.entries(value)) {
      requirePlainDeep(label, tail, childPath(path, key), item, held);
    }
  }
  held.delete(value);
}

/**
 * The one input rule of `applyApiShape`, run once on the whole input before any shaping starts: every object in it, however
 * deep, at a struct the walk reaches or at one it never reaches, is a plain object; arrays and scalars pass. A Date, a Map, a
 * Set, a class instance or an object whose members are getters on its prototype is refused with its path: the walk would return
 * it unshaped, as `{}` or as its own fields under a rename, with no error. So are a function, a symbol and a bigint (a request
 * serialized later would drop the first two without a word and throw on the third without a path), a non-finite number and an
 * undefined array entry (both written as `null`) and a cycle, which names the
 * path it closes at and the path it refers back to. A wrongly kinded plain object or scalar at an array or map edge is not
 * refused here; it passes through unshaped, as designed. The schema generator's two transforms hold their own copy of this
 * rule, and the parity fixture holds the three equal.
 */
function requirePlainBelow(path: string, value: unknown): void {
  requirePlainDeep(
    'applyApiShape',
    'only plain objects, arrays and scalars are shaped',
    path,
    value,
    new Map(),
  );
}

/**
 * The deep rule on a request body or template a resource is about to render: `label` leads the refusal (`<path>: the create
 * request`), the path inside the value follows. The whole rule, the one `applyApiShape` runs: every object is a plain object or
 * an array, so a Date or any other class instance (which `JSON.stringify` would write as text) is refused; a function, a
 * symbol, a bigint, a non-finite number (written as `null`), an undefined array entry (written as `null`) and a cyclic body
 * are refused with the path of the member instead of the `TypeError` `JSON.stringify` throws or the member it silently drops
 * or turns into `null`.
 */
export function requirePlainJson(label: string, value: unknown): void {
  requirePlainDeep(label, 'only plain objects, arrays and scalars render', '$', value, new Map());
}

/** The object at a walked struct edge or map layer: the object to shape, or undefined for an array, null or a scalar (they pass through unshaped). `requirePlainBelow` has already refused every non-plain object. */
function structAt(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function shapeStruct(
  props: Readonly<Record<string, unknown>>,
  struct: string,
  reshape: ApiReshape | undefined,
  tables: ApiShapeTables,
  path: string,
): Record<string, unknown> {
  const overrides = own(tables.overridesCfn, struct) ?? {};
  const edges = own(tables.walk, struct) ?? {};
  const moved = new Set(reshape?.members ?? []);
  const top: Record<string, unknown> = {};
  const nested: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(props)) {
    const edge = own(edges, name);
    const shaped =
      edge === undefined
        ? value
        : shapeEdge(value, edge.struct, edge.wrap ?? [], tables, childPath(path, name));
    const writer = `struct "${struct}" writes the API key`;
    put(moved.has(name) ? nested : top, own(overrides, name) ?? name, shaped, writer);
  }
  if (reshape !== undefined && Object.keys(nested).length > 0) {
    put(top, reshape.nestUnder, nested, `struct "${struct}" writes the API key`);
  }
  return top;
}

function shapeEdge(
  value: unknown,
  struct: string,
  wrap: readonly ('array' | 'map')[],
  tables: ApiShapeTables,
  path: string,
): unknown {
  const [layer, ...rest] = wrap;
  if (layer === undefined) {
    const shaped = structAt(value);
    return shaped === undefined ? value : shapeStruct(shaped, struct, undefined, tables, path);
  }
  if (layer === 'array') {
    return Array.isArray(value)
      ? value.map((item: unknown, index) =>
          shapeEdge(item, struct, rest, tables, `${path}[${index}]`),
        )
      : value;
  }
  const map = structAt(value);
  if (map === undefined) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(map)) {
    define(out, key, shapeEdge(item, struct, rest, tables, childPath(path, key)));
  }
  return out;
}

/**
 * The root struct of the resource named by its SHORT NAME, or the refusal that `applyApiShape`, `toApiBody` and `toCfnJson` give for a
 * name that is no resource: the known names are listed, so `TopicResource` where `Topic` is meant is seen at once.
 */
function rootOf(tables: ApiShapeTables, resource: string): string {
  const root = own(tables.roots, resource);
  if (root === undefined) {
    throw new Error(
      `applyApiShape: unknown resource "${resource}"; expected one of ${Object.keys(tables.roots).sort().join(', ')}`,
    );
  }
  return root;
}

/**
 * The CloudFormation-keyed properties of the resource named by its SHORT NAME (`Topic`, not `TopicResource`) as the
 * API's request body: the schema generator's own transform, re-implemented here because core cannot import the
 * generator. The root struct comes from `roots`; an unknown name is refused with the known names. The reshape applies at
 * that root only. `packages/schema-gen/tests/fixtures/api-shape-parity.json` holds the outputs this must reproduce.
 */
export function applyApiShape(
  props: Readonly<Record<string, unknown>>,
  resource: string,
  tables: ApiShapeTables = GENERATED_TABLES,
): Record<string, unknown> {
  const root = rootOf(tables, resource);
  if (!isPlainObject(props)) {
    throw new Error(`applyApiShape: the properties of "${resource}" must be a plain object`);
  }
  requirePlainBelow('$', props);
  return shapeStruct(props, root, own(tables.reshapes, resource), tables, '$');
}

/**
 * The brand every `MapKeys` carries as an own property. It is `Symbol.for`, so a second loaded copy of this package
 * stamps and reads the same symbol, and the serializer tests the brand and never `instanceof` (the same reasoning as the
 * brand of a construct: a class check fails across two copies). A core implementation detail, not a public name.
 */
const MAP_KEYS_BRAND = Symbol.for('@cfq/core.MapKeys');

/** Marks a record whose keys are user data (table ids, folder names) and must not be renamed. */
export class MapKeys<T> {
  /** True for a `MapKeys` of this copy of the package or of another: the brand, an own property, and a record. */
  public static isMapKeys(value: unknown): value is MapKeys<unknown> {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const record: unknown = (value as { record?: unknown }).record;
    return (
      Object.prototype.hasOwnProperty.call(value, MAP_KEYS_BRAND) &&
      (value as Record<symbol, unknown>)[MAP_KEYS_BRAND] === true &&
      typeof record === 'object' &&
      record !== null &&
      !Array.isArray(record)
    );
  }

  constructor(public readonly record: Record<string, T>) {
    Object.defineProperty(this, MAP_KEYS_BRAND, { value: true });
  }
}

/** What a member name looks like: nothing in the generated model has a space, a hyphen, an underscore or a leading digit. */
const MEMBER_NAME = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * camelCase struct member -> the PascalCase name of the CloudFormation schema: the generated table, which knows every
 * generated member (`kpiVisual` -> `KPIVisual`, `fromProp` -> `From`); the fallback covers the request-level keys the
 * constructs add, which are written in PascalCase already or are plain words the table lacks. The fallback refuses a key that can
 * be no member name (a stray space, a hyphen, an empty string) instead of guessing a spelling for it. The API's respellings
 * are `applyApiShape`'s, not this function's.
 */
export function toPascalKey(camel: string): string {
  const spelled = spellMember(camel);
  if (spelled === undefined) {
    throw new Error(`toPascalKey: "${camel}" is not a member name ${MEMBER_NAME_RULE}`);
  }
  return spelled;
}

const MEMBER_NAME_RULE = '(letters and digits, starting with a letter)';

/** The one copy of the rule: the member's PascalCase name, or undefined for a key that can be no member name. */
function spellMember(camel: string): string | undefined {
  const generated = own(MEMBER_NAMES, camel);
  if (generated !== undefined) {
    return generated;
  }
  return MEMBER_NAME.test(camel) ? camel.charAt(0).toUpperCase() + camel.slice(1) : undefined;
}

/** `spellMember`, with a refusal that names where the key sits (bracketed and quoted when it is no identifier) and what to do when the keys are user data. */
function memberKey(key: string, path: string): string {
  const spelled = spellMember(key);
  if (spelled === undefined) {
    throw new Error(
      `toApiJson: ${childPath(path, key)} is not a member name ${MEMBER_NAME_RULE}; if this is a user-keyed map, wrap it in MapKeys`,
    );
  }
  return spelled;
}

const TO_API_JSON_TAIL = 'only plain objects, arrays, MapKeys and scalars serialize';

/** What a JSON document may hold. It is written as it was given, so a `MapKeys` has no keys to protect in it and is refused like any other class instance. */
const DOCUMENT_TAIL = 'a JSON document holds only plain objects, arrays and scalars';

/**
 * Where `toApiBody` or `toCfnJson` is in the model: the struct the value being read is, once `wrap` layers of arrays and maps around it are
 * removed, and the tables that say which members of a struct are, or lead on to, a JSON document. A value that no table leads to
 * has no walk, and `convert` reads it the way `toApiJson` reads any value.
 */
interface Walk {
  readonly tables: ApiBodyTables;
  readonly struct: string;
  readonly wrap: readonly ('array' | 'map')[];
}

/** The walk below one array or map layer, or undefined when the value is not at that layer: a value of another kind is not walked. */
function intoLayer(walk: Walk | undefined, layer: 'array' | 'map'): Walk | undefined {
  const [first, ...rest] = walk?.wrap ?? [];
  return walk !== undefined && first === layer ? { ...walk, wrap: rest } : undefined;
}

/** Whether `member`, a CloudFormation member name, is a JSON document of the struct the walk is at. */
function isDocumentMember(walk: Walk | undefined, member: string): boolean {
  return (
    walk !== undefined &&
    walk.wrap.length === 0 &&
    (own(walk.tables.documents, walk.struct) ?? []).includes(member)
  );
}

/**
 * The walk for the value of the key `member` of a plain object: below a map layer the layer's own, at a struct the edge that leads
 * on to a JSON document, and none for any other member.
 */
function memberWalk(walk: Walk | undefined, member: string): Walk | undefined {
  if (walk === undefined) {
    return undefined;
  }
  if (walk.wrap.length > 0) {
    return intoLayer(walk, 'map');
  }
  const edges = own(walk.tables.documentWalk, walk.struct) ?? {};
  const edge = own(edges, member);
  return edge === undefined
    ? undefined
    : { tables: walk.tables, struct: edge.struct, wrap: edge.wrap ?? [] };
}

/**
 * A JSON document as it was given, copied: its keys untouched, its nulls kept, a member set to `undefined` left out (as
 * `JSON.stringify` leaves it out). What JSON cannot carry is refused with its path, as it is outside a document: a function, a
 * symbol, a bigint, a non-finite number and an undefined array entry (the last two would be written as `null`), an object that is
 * no plain object, and a cycle. `held` is the one of the request, so a cycle names both ends and a shared value is admitted.
 */
function verbatim(value: unknown, path: string, held: Map<object, string>): unknown {
  if (value === null) {
    return null;
  }
  const uncarriable = describeUncarriable(value);
  if (uncarriable !== undefined) {
    throw uncarriableError('toApiJson', path, uncarriable, DOCUMENT_TAIL);
  }
  if (typeof value !== 'object') {
    return value;
  }
  const outer = held.get(value);
  if (outer !== undefined) {
    throw cycleError('toApiJson', path, outer, DOCUMENT_TAIL);
  }
  if (Array.isArray(value)) {
    held.set(value, path);
    // An index loop, not map: map skips a hole of a sparse array (see requirePlainDeep).
    const items: unknown[] = [];
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      if (item === undefined) {
        throw undefinedEntryError('toApiJson', `${path}[${index}]`);
      }
      items.push(verbatim(item, `${path}[${index}]`, held));
    }
    held.delete(value);
    return items;
  }
  if (!isPlainObject(value)) {
    throw new Error(`toApiJson: ${path} is ${describeInstance(value)}; ${DOCUMENT_TAIL}`);
  }
  held.set(value, path);
  const record: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) {
      define(record, key, verbatim(item, childPath(path, key), held));
    }
  }
  held.delete(value);
  return record;
}

/**
 * `held` maps each object on the current path to its path, so a cycle is refused with both ends named and a shared value is admitted.
 * `walk` is set only below the root of a `toApiBody` or `toCfnJson` call, and only along the edges that lead on to a JSON document.
 */
function convert(value: unknown, path: string, held: Map<object, string>, walk?: Walk): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  const uncarriable = describeUncarriable(value);
  if (uncarriable !== undefined) {
    throw uncarriableError('toApiJson', path, uncarriable, TO_API_JSON_TAIL);
  }
  if (typeof value !== 'object') {
    return value;
  }
  const outer = held.get(value);
  if (outer !== undefined) {
    throw cycleError('toApiJson', path, outer, TO_API_JSON_TAIL);
  }
  held.set(value, path);
  const converted = convertObject(value, path, held, walk);
  held.delete(value);
  return converted;
}

function convertObject(
  value: object,
  path: string,
  held: Map<object, string>,
  walk?: Walk,
): unknown {
  if (MapKeys.isMapKeys(value)) {
    const out: Record<string, unknown> = {};
    // The wrapper is held by `convert`; its record is held here, so a cycle through the record is reported at the edge that
    // closes it (`r.self = r`: `$.tables.self refers back to $.tables`) and never one level late.
    // The record may already be an ancestor (`r.m = new MapKeys(r)`): setting it again would overwrite the path it was first
    // met at, and the cycle would be reported one level late (`$.m.m refers back to $.m` for `$.m refers back to $`).
    const outer = held.get(value.record);
    if (outer !== undefined) {
      throw cycleError('toApiJson', path, outer, TO_API_JSON_TAIL);
    }
    held.set(value.record, path);
    const values = intoLayer(walk, 'map');
    for (const [key, item] of Object.entries(value.record)) {
      if (item !== undefined) {
        put(
          out,
          key,
          convert(item, childPath(path, key), held, values),
          `toApiJson: ${path} writes the key`,
        );
      }
    }
    held.delete(value.record);
    return out;
  }
  if (Array.isArray(value)) {
    // An index loop, not map: map skips a hole of a sparse array (see requirePlainDeep).
    const items = intoLayer(walk, 'array');
    const out: unknown[] = [];
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      if (item === undefined) {
        throw undefinedEntryError('toApiJson', `${path}[${index}]`);
      }
      out.push(convert(item, `${path}[${index}]`, held, items));
    }
    return out;
  }
  if (!isPlainObject(value)) {
    throw new Error(`toApiJson: ${path} is ${describeInstance(value)}; ${TO_API_JSON_TAIL}`);
  }
  return convertRecord(value, path, held, walk);
}

function convertRecord(
  value: Readonly<Record<string, unknown>>,
  path: string,
  held: Map<object, string>,
  walk?: Walk,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) {
      const member = memberKey(key, path);
      const at = childPath(path, key);
      put(
        out,
        member,
        isDocumentMember(walk, member)
          ? verbatim(item, at, held)
          : convert(item, at, held, memberWalk(walk, member)),
        `toApiJson: ${path} writes the key`,
      );
    }
  }
  return out;
}

/**
 * Renders a camelCase model object as the PascalCase JSON of the CloudFormation schema. `undefined` members are
 * dropped, in a `MapKeys` record as in any object, so an optional struct member never becomes `"Foo": null` (the service
 * rejects explicit nulls on most members); an `undefined` array ENTRY has no member to drop and is refused with its index,
 * as is a non-finite number (both would be written as `null`). A value that is no plain object, array, `MapKeys` or scalar
 * (a Date, a construct) is refused with the type and the path it sits at.
 *
 * It knows no struct, so it reads every object as one: the keys of a JSON-document member (an untyped member of the generated
 * model, such as `flowDefinition` of a Flow) are respelled like any other object's, and a key that is no member name is refused.
 * A document is written as it was given only by a writer that walks the model from the root of its resource: `toApiBody` for a
 * request body and `toCfnJson` for a template.
 */
export function toApiJson(value: unknown): unknown {
  return convert(value, '$', new Map());
}

/**
 * The model of the resource named by its SHORT NAME, converted from the root struct of the resource: the part `toApiBody` and
 * `toCfnJson` share. `caller` and `noun` name the writer and what it writes in the one refusal of a model that is no object.
 */
function convertFromRoot(
  caller: string,
  noun: string,
  resource: string,
  struct: Readonly<Record<string, unknown>>,
  tables: ApiBodyTables,
): Record<string, unknown> {
  // The name is refused first: a name that is no resource has no root to walk from, and a model read without one would be refused
  // for its keys (those of a document, say) when the name is what is wrong.
  const walk: Walk = { tables, struct: rootOf(tables, resource), wrap: [] };
  const body = convert(struct, '$', new Map(), walk);
  if (!isPlainObject(body)) {
    throw new Error(`${caller}: the ${noun} of "${resource}" must be a plain object`);
  }
  return body;
}

/**
 * The API request body of the resource named by its SHORT NAME: `toApiJson` over the camelCase model, then
 * `applyApiShape` for the API's respellings and nests. DataSource, RefreshSchedule, Topic, TopicV2, Space and Flow write their
 * request bodies with this call; Analysis, Dashboard, DataSet, Folder and Theme build a body of their own and call `applyApiShape` on it.
 * A name that is no resource is refused before the model is read, with the names `applyApiShape` knows.
 *
 * Unlike `toApiJson` it knows the structs: it starts at the root struct of the resource and follows the generated
 * JSON_DOCUMENT_WALK edges (the array and map layers around a struct included) to the members of JSON_DOCUMENT_MEMBERS, and writes
 * a JSON document as it was given. The keys of a document are its own, so none is respelled or taken for a member name; a `null`
 * in it is kept, for the validators to refuse as CloudFormation does; a member set to `undefined` is left out; and the result is a
 * copy, never the caller's object. What JSON cannot carry is refused with its path, as it is outside a document: a function, a
 * symbol, a bigint, a non-finite number, an `undefined` array entry, an object that is no plain object (a `MapKeys` too) and a
 * cycle.
 */
export function toApiBody(
  resource: string,
  struct: Readonly<Record<string, unknown>>,
  tables: ApiBodyTables = GENERATED_BODY_TABLES,
): Record<string, unknown> {
  return applyApiShape(
    convertFromRoot('toApiBody', 'request body', resource, struct, tables),
    resource,
    tables,
  );
}

/**
 * The CloudFormation properties of the resource named by its SHORT NAME as its template carries them: `toApiBody` without its
 * last step. The model is converted from the root struct of the resource, so a JSON document is written as it was given (its keys
 * untouched, its nulls kept for the validators, a member set to `undefined` left out) and every other struct is respelled by
 * `toApiJson`, but `applyApiShape` is not applied: the template keeps the CloudFormation spelling and the members flat where the
 * API request renames or nests them. A construct whose resource holds a JSON document writes its template with this call, since
 * `toApiJson` alone would respell the keys of the document. What JSON cannot carry is refused with its path, as in `toApiBody`, and
 * a name that is no resource is refused first with the same names.
 */
export function toCfnJson(
  resource: string,
  struct: Readonly<Record<string, unknown>>,
  tables: ApiBodyTables = GENERATED_BODY_TABLES,
): Record<string, unknown> {
  return convertFromRoot('toCfnJson', 'template properties', resource, struct, tables);
}
