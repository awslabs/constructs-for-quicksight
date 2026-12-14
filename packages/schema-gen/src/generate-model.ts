// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { deepMerge, DEFS, LoadedResource, LoadResult, stable } from './load';
import { enumMemberName, MemberNameTable, TypeNameTable } from './naming';
import { SchemaNode } from './types';

export type TypeRef =
  | {
      readonly kind: 'string';
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly pattern?: string;
      readonly format?: string;
    }
  | {
      readonly kind: 'number';
      readonly integer: boolean;
      readonly minimum?: number;
      readonly maximum?: number;
    }
  | { readonly kind: 'boolean' }
  /** A JSON document: a member with no type in its schema that overrides.json `json` lists (see `document`). It is `any`, and the validators read inside it for null only. */
  | { readonly kind: 'json' }
  | { readonly kind: 'struct'; readonly name: string }
  | { readonly kind: 'enum'; readonly name: string }
  | {
      readonly kind: 'array';
      readonly items: TypeRef;
      readonly minItems?: number;
      readonly maxItems?: number;
    }
  | {
      readonly kind: 'map';
      readonly values: TypeRef;
      readonly keyPattern: string;
      readonly minProperties?: number;
      readonly maxProperties?: number;
    };

export interface Member {
  readonly cfnName: string;
  readonly name: string;
  readonly type: TypeRef;
  readonly required: boolean;
  readonly doc?: string;
  readonly defaultValue?: unknown;
}
export interface Struct {
  readonly name: string;
  readonly origin: 'definition' | 'hoisted' | 'resource';
  readonly members: readonly Member[];
  readonly doc?: string;
  /** The name the schema gives the definition, only when the loader generated it under another name (LoadResult.renamed, definitionRenames). */
  readonly schemaName?: string;
  readonly variant: boolean;
  readonly constraintVariants: Record<string, Record<string, Partial<SchemaNode>>>;
}
export interface EnumType {
  readonly name: string;
  readonly members: readonly { readonly name: string; readonly value: string }[];
  readonly doc?: string;
  /** The name the schema gives the definition, only when the loader generated it under another name (LoadResult.renamed, definitionRenames). */
  readonly schemaName?: string;
}
export interface ResourceIR {
  readonly short: string;
  readonly typeName: string;
  readonly structName: string;
  readonly primaryIdentifier: string[];
  readonly readOnlyProperties: string[];
  readonly createOnlyProperties: string[];
  readonly writeOnlyProperties: string[];
  readonly required: string[];
  readonly definitionType?: string;
}
export interface Model {
  readonly structs: readonly Struct[];
  readonly enums: readonly EnumType[];
  readonly memberNames: readonly [string, string][];
  readonly variants: readonly string[];
  readonly resources: readonly ResourceIR[];
}

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;

/** A hoisted type that took a name: the path of the member it hangs from, and whether an entry of `rename.hoisted` gave it the name. */
interface HoistClaim {
  readonly key: string;
  readonly entry: boolean;
}

/**
 * An untyped node has no `$ref` and no `type`, and none of `allOf`, `anyOf` and `oneOf`, which `resolve` refuses by name. The
 * registry writes "any JSON value" so, as `{}`, but the node alone does not make a member a JSON document: `document` makes it one
 * only when overrides.json `json` lists the member's path. A member that arrives untyped in a refresh therefore stops the run
 * instead of becoming a public `any`, and a listed member that later gains a type stops it too, since a member generated as `any`
 * that gains a type breaks the callers that pass another kind of value, where widening a typed member to `any` breaks none.
 * Only a member can be one (`member` decides, so array items, a map value and a whole definition never reach `document`).
 */
function isUntyped(node: SchemaNode): boolean {
  return !node.$ref && node.type === undefined && !node.allOf && !node.anyOf && !node.oneOf;
}

/**
 * The first keyword other than a description that an untyped member carries: one the schema writes on the node, or one a resource
 * states that the merge took off it (`perResource`, the member's entry in the struct's constraintVariants), with the resource's
 * short name. A JSON document carries none, because no validator can check a bound on a document.
 */
function carriedKeyword(
  node: SchemaNode,
  perResource: Record<string, Partial<SchemaNode>>,
): { keyword: string; short?: string } | undefined {
  const stated = (n: object): string | undefined =>
    Object.keys(n).find(
      (k) => k !== 'description' && (n as Record<string, unknown>)[k] !== undefined,
    );
  const own = stated(node);
  if (own !== undefined) return { keyword: own };
  for (const [short, set] of Object.entries(perResource)) {
    const keyword = stated(set);
    if (keyword !== undefined) return { keyword, short };
  }
  return undefined;
}

/** Registry descriptions are HTML. Keep the words, drop the markup, keep JSDoc safe. */
export function docText(html: string | undefined): string | undefined {
  if (html === undefined) return undefined;
  // Tags are removed until none is left, and every `<` left over (an unclosed tag, or one written
  // as &lt;) is written as &lt;, so no tag reaches the generated JSDoc.
  let stripped = html;
  for (let previous = ''; previous !== stripped;) {
    previous = stripped;
    stripped = stripped.replace(/<[^>]+>/g, '');
  }
  const text = stripped
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/</g, '&lt;')
    .replace(/\*\//g, '*\\/');
  return text.length > 0 ? text : undefined;
}

function strip<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/**
 * The keywords each kind of schema node may carry, one list per kind. A keyword outside its list
 * refuses (`oneOf`, `const`, `not`, `uniqueItems`, `multipleOf`, ...): the Builder reads a fixed set
 * and would otherwise drop the rest silently, so a refreshed schema that starts to use one fails the
 * generator instead of changing what the generated validators accept. Measured over the ten
 * committed schemas (every keyword per node kind, 2026-10-23): none is used outside these lists.
 */
const OBJECT_KEYWORDS: readonly string[] = [
  'type',
  'description',
  'properties',
  'required',
  'additionalProperties',
  'patternProperties',
];
/**
 * A map is an object with patternProperties and no properties. It states its entry-count bounds,
 * which the model keeps, and has no `properties` or `required` to drop.
 */
const MAP_KEYWORDS: readonly string[] = [
  'type',
  'description',
  'additionalProperties',
  'patternProperties',
  'minProperties',
  'maxProperties',
];
/**
 * One list per scalar type, each exactly the keywords `resolve()` reads for it (plus `description`):
 * a keyword another type reads would otherwise vanish silently. `default` is read only by
 * `Member.defaultValue`; on an array `items` node (8 in the committed schemas, all 0) it is a known
 * no-op.
 */
const STRING_KEYWORDS: readonly string[] = [
  'type',
  'description',
  'format',
  'default',
  'minLength',
  'maxLength',
  'pattern',
];
/**
 * A string with an `enum` becomes an enum type, and `resolve()` reads nothing else from it: a
 * length, a pattern or a format on it would be dropped without a word. Measured over the ten
 * committed schemas (2026-10-24): no enum string carries one.
 */
const ENUM_STRING_KEYWORDS: readonly string[] = ['type', 'description', 'enum', 'default'];
/**
 * `format` is a named no-op here with a closed value set (NUMBER_FORMATS): the two live sites are
 * the `items` of IntegerDatasetParameterDefaultValues.StaticValues and of
 * NewDefaultValues.IntegerStaticValues, both integers with format int64. It changes no validator.
 */
const NUMBER_KEYWORDS: readonly string[] = [
  'type',
  'description',
  'default',
  'minimum',
  'maximum',
  'format',
];
const NUMBER_FORMATS: readonly string[] = ['int64'];
const BOOLEAN_KEYWORDS: readonly string[] = ['type', 'description', 'default'];
/** `insertionOrder` is constraint data already (CONSTRAINT_KEYWORDS); the Builder does not emit it. */
const ARRAY_KEYWORDS: readonly string[] = [
  'type',
  'items',
  'minItems',
  'maxItems',
  'description',
  'insertionOrder',
];
/** The resource root is the registry's metadata document, not a schema node: its own keyword list. */
const RESOURCE_ROOT_KEYWORDS: readonly string[] = [
  '$comment',
  '$schema',
  'additionalIdentifiers',
  'additionalProperties',
  'conditionalCreateOnlyProperties',
  'createOnlyProperties',
  'definitions',
  'deprecatedProperties',
  'description',
  'handlers',
  'primaryIdentifier',
  'properties',
  'propertyTransform',
  'readOnlyProperties',
  'replacementStrategy',
  'required',
  'sourceUrl',
  'tagging',
  'typeName',
  'writeOnlyProperties',
];

/** The first keyword on `node` that its kind does not admit, or undefined. A `$ref` node is checked elsewhere. */
function unsupportedKeyword(node: SchemaNode, allowed?: readonly string[]): string | undefined {
  let list = allowed;
  if (list === undefined) {
    switch (node.type) {
      case 'object':
        list = node.patternProperties && !node.properties ? MAP_KEYWORDS : OBJECT_KEYWORDS;
        break;
      case 'string':
        list = node.enum ? ENUM_STRING_KEYWORDS : STRING_KEYWORDS;
        break;
      case 'number':
      case 'integer':
        list = NUMBER_KEYWORDS;
        break;
      case 'boolean':
        list = BOOLEAN_KEYWORDS;
        break;
      case 'array':
        list = ARRAY_KEYWORDS;
        break;
      default:
        return undefined; // no type: `resolve` refuses it, and `struct` refuses a keyword a resource states on one
    }
  }
  const bad = Object.keys(node).find((k) => !list!.includes(k));
  if (bad !== undefined) return bad;
  const numeric = node.type === 'number' || node.type === 'integer';
  if (numeric && node.format !== undefined && !NUMBER_FORMATS.includes(node.format))
    return 'format';
  return undefined;
}

function checkKeywords(node: SchemaNode, label: string, allowed?: readonly string[]): void {
  const bad = unsupportedKeyword(node, allowed);
  if (bad !== undefined) throw new Error(`${label}: unsupported keyword ${bad}`);
}

const MEMBER_PATTERN_REMEDY = 'replace the upstream pattern through overrides.json';
/** The remedy for the key pattern of an INLINE map; a map that is its own definition gets keyPatternRemedy. */
const KEY_PATTERN_REMEDY =
  "no overrides.json section replaces an inline map's key pattern (a patch merges and never removes the upstream key), so the remedy is a generator change with a red test first";

function isValidPattern(pattern: string): boolean {
  try {
    new RegExp(pattern, PATTERN_FLAGS);
    return true;
  } catch {
    return false;
  }
}

/**
 * A pattern is compiled once at generation, so one JavaScript cannot compile fails here and not at
 * validation time. It compiles with the `u` flag, the flag validators.ts compiles it with: JSON
 * Schema patterns match code points, and without `u` a negated class from NUL to U+00FF matches
 * one UTF-16 code unit, so a four-byte character fails a pattern its length check counts as one. A
 * pattern that is valid without the flag and not with it (a lone `\p`, an unescaped `{`, an
 * identity escape such as `\_`) refuses. The pattern is never rewritten: dropping a backslash can
 * create syntax the schema author did not write (`a{2\,3}` is literal text without `u` and a
 * quantifier once the backslash goes), so the remedy for a member pattern is a replacement
 * through overrides.json. The key pattern of an inline map has no such remedy: a patch
 * deep-merges and never removes the upstream key, so the key stays beside the new one. A map that
 * is its own definition is replaced whole instead (keyPatternRemedy). `remedy` is a function when
 * building it walks the model, so it is built only for a pattern that failed.
 */
function checkPattern(
  pattern: string,
  label: string,
  remedy: string | ((refusal: string) => string) = MEMBER_PATTERN_REMEDY,
): void {
  try {
    new RegExp(pattern, PATTERN_FLAGS);
  } catch (err) {
    // A remedy that walks the model is built only for a pattern that failed. It receives the refusal text, so a failure inside
    // it can carry the original error instead of replacing it.
    const refusal = `invalid pattern on ${label} (compiled with the ${PATTERN_FLAGS} flag): ${err instanceof Error ? err.message : err}`;
    throw new Error(`${refusal}; ${typeof remedy === 'function' ? remedy(refusal) : remedy}`);
  }
}

/** The one flag set a pattern is compiled with, at generation and in validators.ts. */
export const PATTERN_FLAGS = 'u';

/** UPPER_SNAKE members of one enum; two values that become one member refuse, naming both. */
function enumMembers(values: readonly string[], owner: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  const seen = new Map<string, string>();
  for (const value of values) {
    const name = enumMemberName(value);
    const clash = seen.get(name);
    if (clash !== undefined) {
      throw new Error(
        `enum "${owner}": values "${clash}" and "${value}" both become member ${name}`,
      );
    }
    seen.set(name, value);
    out.push({ name, value });
  }
  return out;
}

/** The own entry `key` of `table`: a member named `constructor` is not the Object.prototype method. */
function own<T>(table: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return table !== undefined && Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : undefined;
}

/** One step down the model: the path segment, the child it reaches, and how a patch for the child nests in a patch for its parent. */
interface Step {
  readonly segment: string;
  readonly child: SchemaNode;
  readonly wrap: (inner: Record<string, unknown>) => Record<string, unknown>;
}

const byKey = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The child steps of `node`, read from the node's own shape. This is the one list `descend` (which spells a path as a patch) and
 * `referrersOf` (which finds the paths) both read, so a path found is a path that can be spelled: an array's `items`; a map's one
 * value, which the path calls `values`, through the map's patternProperties by its upstream key; any other node's members under
 * `properties`, by name. A node the builder refuses on its own (both `properties` and `patternProperties`, an array without
 * `items`, a map with other than one key pattern) has no steps.
 */
function childSteps(node: SchemaNode): Step[] {
  if (node.properties !== undefined && node.patternProperties !== undefined) return [];
  if (node.type === 'array') {
    return node.items === undefined
      ? []
      : [{ segment: 'items', child: node.items, wrap: (inner) => ({ items: inner }) }];
  }
  if (node.patternProperties !== undefined) {
    const keys = Object.keys(node.patternProperties);
    if (keys.length !== 1) return [];
    const key = keys[0]!;
    return [
      {
        segment: 'values',
        child: node.patternProperties[key]!,
        wrap: (inner) => ({ patternProperties: { [key]: inner } }),
      },
    ];
  }
  return Object.entries(node.properties ?? {})
    .sort(byKey)
    .map(([segment, child]): Step => ({
      segment,
      child,
      wrap: (inner) => ({ properties: { [segment]: inner } }),
    }));
}

/** The step `segment` takes from `node`, or undefined when the node has no such child. */
function descend(node: SchemaNode, segment: string): Step | undefined {
  return childSteps(node).find((step) => step.segment === segment);
}

/** A map definition without its key pattern, whatever order the keywords are written in. */
function exceptKey(def: SchemaNode): Record<string, unknown> {
  return Object.fromEntries(Object.entries(def).filter(([k]) => k !== 'patternProperties'));
}

/** The one value node of a map definition with one key pattern. */
function mapValue(def: SchemaNode): SchemaNode | undefined {
  const keys = Object.keys(def.patternProperties ?? {});
  return keys.length === 1 ? def.patternProperties![keys[0]!] : undefined;
}

/** What a corrected copy of the map `def` holds besides its key: the closed object, bounds and description included, and the value. */
function correctedShape(def: SchemaNode): string {
  return stable([
    { ...exceptKey(def), type: 'object', additionalProperties: false },
    mapValue(def),
  ]);
}

/** The same text for a definition that may be such a copy; equal to correctedShape(upstream) when it is. */
function copyShape(existing: SchemaNode): string {
  return stable([exceptKey(existing), mapValue(existing)]);
}

/** What the refusal of a `rename.hoisted` entry that names no path to re-key says of a name that a root export of `@cfq/core` takes. */
const ROOT_EXPORT_REMEDY =
  'A definition that takes the name of a root export has no overrides.json remedy (rename.definitions needs a merge refusal or a name jsii refuses): name it apart in the generator, a change with a red test first';

/**
 * What the refusal of a hoisted type adds when a definition or a root struct holds its name, which no entry can rename. The entry
 * the refusal names renames the hoisted type, and that type can be the published one (a refresh that adds a definition named like a
 * hoisted type does it), so the refusal says what that costs and what the other way out is. The claim is of a definition a schema
 * names and of a root struct: a definition overrides.json adds is renamed in the `add` section it is written in.
 */
const HELD_NAME_REMEDY =
  'Renaming a hoisted type that is already published changes its name for every user. To keep that name, name the definition or root struct apart in the generator, a change with a red test first: no overrides.json entry renames a definition that a schema names, or a root struct (rename.definitions needs a merge refusal or a name jsii refuses)';

class Builder {
  private readonly structs = new Map<string, Struct>();
  private readonly enums = new Map<string, EnumType>();
  private readonly typeNames = new TypeNameTable();
  private readonly memberNames = new MemberNameTable();
  private readonly variants: Set<string>;
  /** generated name -> the schema's name, for the definitions the loader generated under another name (`renamed` and `definitionRenames`). */
  private readonly schemaNames: ReadonlyMap<string, string>;
  /** generated name -> the `<Short>.<schema name>` of the `rename.definitions` entry that gave a definition that name. */
  private readonly definitionEntries: ReadonlyMap<string, string>;
  /** The paths of the `rename.hoisted` entries a hoisted type has taken, so an entry nothing used is refused. */
  private readonly usedHoistedNames = new Set<string>();
  /** The path of every type hoisted so far, entry or not, so a refusal can name the path an entry should have been keyed by. */
  private readonly hoistPaths = new Set<string>();
  /**
   * The name each hoisted type took -> the path of its member and whether an entry gave it the name, so a hoisted type that meets
   * the name later is refused with the fix for either of the two.
   */
  private readonly hoistClaims = new Map<string, HoistClaim>();
  /** The paths of the `json` entries an untyped member has taken, so an entry nothing used is refused. */
  private readonly usedJsonMembers = new Set<string>();

  constructor(private readonly loaded: LoadResult) {
    this.variants = new Set(loaded.variants);
    this.schemaNames = new Map<string, string>([
      ...[...loaded.renamed].map(([schema, generated]): [string, string] => [generated, schema]),
      ...loaded.definitionRenames.map((r): [string, string] => [r.generated, r.schemaName]),
    ]);
    this.definitionEntries = new Map<string, string>(
      loaded.definitionRenames.map((r): [string, string] => [
        r.generated,
        `${r.short}.${r.schemaName}`,
      ]),
    );
  }

  build(): Model {
    // Every name a definition or a resource's own struct gives a type is claimed before any struct is built, so a hoisted type is
    // always the second claimant of a name it shares, and its collision message, which carries the remedy, is the one raised
    // whichever struct is built first.
    const definitionNames = [...this.loaded.definitions.keys()].sort();
    for (const name of definitionNames) this.claimDefinition(name);
    for (const r of this.loaded.resources) {
      this.typeNames.claim(`${r.short}Resource`, `resource ${r.short}`);
    }
    for (const name of definitionNames) this.definition(name);
    const resources = this.loaded.resources.map((r) => this.resource(r));
    this.checkHoistedNamesUsed();
    this.checkJsonMembersUsed();
    const byName = <T extends { name: string }>(m: Map<string, T>) =>
      [...m.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
    return {
      structs: byName(this.structs),
      enums: byName(this.enums),
      memberNames: this.memberNames.entries(),
      variants: [...this.variants].sort(),
      resources,
    };
  }

  /**
   * Claims the name of a definition that is generated as a type: a string definition with an enum, or an object with members. A
   * map definition is inlined where it is referenced, and any other shape is refused by `definition`, so neither claims a name.
   */
  private claimDefinition(name: string): void {
    const def = this.loaded.definitions.get(name)!;
    const generated =
      (def.type === 'string' && def.enum !== undefined) ||
      (def.type === 'object' && def.properties !== undefined);
    if (generated) this.typeNames.claim(name, 'definition');
  }

  /**
   * Refuses a `rename.hoisted` entry that no hoisted type took: its member is no longer hoisted, so the entry names nothing. The
   * refusal does not say to remove the entry outright. The entry may be the only thing that keeps the name of a type `@cfq/core`
   * exports from its root namespace away from a generated type, and a refresh that moves the inline type into the definitions
   * (where it keeps the schema's name) leaves that name taken again once the entry is gone. The builder does not read the root
   * exports, so the refusal sends the reader to them, and says what the reader can do if the name is taken: nothing in overrides.json
   * names a definition apart for that reason (`rename.definitions` needs a merge refusal or a name jsii refuses), so the generator
   * must.
   *
   * An entry keyed by a path that hangs from the same member name as a hoisted type no entry keys is most likely a mis-keyed one
   * (the schema's name for the owner in place of the generated name, or an owner that was renamed). Two types hoisted from members of
   * one name collide unless an entry renames one, so at most one such type has no entry, and every unused entry that ends in that
   * member name is a candidate for its path. The table does not say which candidate was meant: a stale entry, whose owner is gone,
   * can come before the mis-keyed one, and any rule that picks one (the first in the table, the nearest owner) would give the hint to
   * the wrong entry some of the time. So a lone candidate gets the path beside its name and the advice to re-key it, and several get
   * one sentence that names the path once and lists every one of them: one was probably meant to key it, so re-key one (two entries
   * re-keyed to one path would be one key written twice, and the later one would win when the file is read) and treat the others as
   * entries with no such path. Those get the advice above, so a refusal that names several kinds of entry gives each kind its own
   * sentence.
   */
  private checkHoistedNamesUsed(): void {
    const unused = [...this.loaded.hoistedNames.keys()].filter(
      (k) => !this.usedHoistedNames.has(k),
    );
    if (unused.length === 0) return;
    // The unused entries that end in one member name, in the table's order, and the path of the type hoisted from that member name.
    const groups = new Map<string, { entries: string[]; path: string | undefined }>();
    for (const key of unused) {
      const member = key.slice(key.lastIndexOf('.') + 1);
      const group = groups.get(member) ?? { entries: [], path: this.unkeyedPath(member) };
      group.entries.push(key);
      groups.set(member, group);
    }
    // The entries that are alone on a member name with a path to key, each with that path, and the groups of two or more.
    const alone = new Map<string, string>();
    const shared: { entries: string[]; path: string }[] = [];
    for (const { entries: keys, path } of groups.values()) {
      if (path === undefined) continue;
      if (keys.length > 1) shared.push({ entries: keys, path });
      else for (const key of keys) alone.set(key, path);
    }
    const named = unused
      .map((k) => {
        const path = alone.get(k);
        return `${JSON.stringify(k)}${path === undefined ? '' : ` (did you mean ${JSON.stringify(path)}?)`}`;
      })
      .join(', ');
    const rekeyed = alone.size;
    // The entries that are sent to the root exports: those with no path to key, and all but one of each group that shares a path.
    const rest = unused.length - rekeyed - shared.length;
    const entries = (n: number): string => (n === 1 ? 'entry' : 'entries');
    const sentences: string[] = [];
    if (rekeyed > 0) {
      sentences.push(
        rest === 0 && shared.length === 0
          ? `re-key the ${entries(rekeyed)} as suggested`
          : `re-key the ${entries(rekeyed)} that ${rekeyed === 1 ? 'has' : 'have'} a suggestion`,
      );
    }
    for (const g of shared) {
      const listed = g.entries.map((k) => JSON.stringify(k)).join(', ');
      sentences.push(
        `one of ${listed} was probably meant to key ${JSON.stringify(g.path)}: re-key one`,
      );
    }
    if (rest > 0) {
      sentences.push(
        sentences.length === 0
          ? `check the root exports of @cfq/core before removing the ${entries(rest)}. ${ROOT_EXPORT_REMEDY}`
          : `for the ${rest === 1 ? 'other' : 'others'}, check the root exports of @cfq/core before removing ${rest === 1 ? 'it' : 'them'}. ${ROOT_EXPORT_REMEDY}`,
      );
    }
    const advice = sentences
      .map((s, i) => (i === 0 ? s : `${s.charAt(0).toUpperCase()}${s.slice(1)}`))
      .join('. ');
    throw new Error(`overrides.json: rename.hoisted names no hoisted type at ${named}; ${advice}`);
  }

  /**
   * The path of the type hoisted from a member named `member` that no entry keys, or undefined. Two such types would have the same
   * name and collide in the build, so there is at most one.
   */
  private unkeyedPath(member: string): string | undefined {
    return [...this.hoistPaths].find(
      (p) => p.endsWith(`.${member}`) && !this.loaded.hoistedNames.has(p),
    );
  }

  /** Refuses a `json` entry that no untyped member took: its member has a type now, or the path names no member. */
  private checkJsonMembersUsed(): void {
    const unused = [...this.loaded.jsonMembers].filter((k) => !this.usedJsonMembers.has(k));
    if (unused.length === 0) return;
    throw new Error(
      `overrides.json: json names no untyped member at ${unused.map((k) => JSON.stringify(k)).join(', ')}; remove the ${unused.length === 1 ? 'entry' : 'entries'}`,
    );
  }

  private definition(name: string): void {
    const def = this.loaded.definitions.get(name)!;
    checkKeywords(def, `definition "${name}"`);
    if (def.type === 'string') {
      if (!def.enum) throw new Error(`definition "${name}": string definition without enum`);
      this.enums.set(
        name,
        strip({
          name,
          members: enumMembers(def.enum, name),
          doc: docText(def.description),
          schemaName: this.schemaNames.get(name),
        }),
      );
      return;
    }
    if (def.type === 'object') {
      if (def.properties && def.patternProperties) {
        throw new Error(`definition "${name}": object with both properties and patternProperties`);
      }
      if (def.properties) {
        const built = this.struct(
          name,
          'definition',
          def,
          [name],
          this.variants.has(name),
          this.loaded.constraintVariants.get(name) ?? {},
        );
        const schemaName = this.schemaNames.get(name);
        this.structs.set(name, schemaName === undefined ? built : { ...built, schemaName });
        return;
      }
      if (def.patternProperties) return; // a map definition is inlined where it is referenced
      // The loader gives an object definition with no members an empty table on both paths, so this
      // is reachable only from a hand-built LoadResult; a member-level inline object still refuses
      // in resolve().
      throw new Error(`definition "${name}": object with neither properties nor patternProperties`);
    }
    throw new Error(`definition "${name}": unsupported shape (type ${def.type ?? 'none'})`);
  }

  private struct(
    name: string,
    origin: Struct['origin'],
    node: SchemaNode,
    path: string[],
    variant: boolean,
    constraintVariants: Struct['constraintVariants'],
  ): Struct {
    // Every committed object states `additionalProperties: false`; an open one would make the
    // generated validators reject members the service accepts, or the reverse.
    if (node.additionalProperties !== false) {
      throw new Error(
        `${origin === 'definition' ? `definition "${name}"` : path.join('.')}: additionalProperties must be false for an object with properties`,
      );
    }
    const required = new Set(node.required ?? []);
    const members = Object.keys(node.properties!)
      .sort()
      .map((cfn) =>
        this.member(cfn, node.properties![cfn]!, required.has(cfn), path, constraintVariants[cfn]),
      );
    // The merged member node has every disputed keyword stripped off (they live in
    // constraintVariants), so the per-type keyword list never saw them: run it on the node each
    // resource's schema states. An untyped node has no list to run: `member` has refused it, or
    // made it a JSON document that no resource bounds (the merge may have left it as `{}` beside
    // a keyword one resource states, which no validator could check on a document).
    for (const [cfn, perResource] of Object.entries(constraintVariants)) {
      const label = `${path.join('.')}.${cfn}`;
      for (const [short, set] of Object.entries(perResource)) {
        const stated = { ...node.properties![cfn]!, ...set } as SchemaNode;
        if (stated.$ref === undefined && stated.type === undefined) continue;
        const extra = stated.$ref
          ? Object.keys(stated).find((k) => k !== '$ref' && k !== 'description')
          : unsupportedKeyword(stated);
        if (extra !== undefined) {
          throw new Error(`${label}: unsupported keyword ${extra} (resource ${short})`);
        }
        if (set.pattern !== undefined) checkPattern(set.pattern, `${label} (resource ${short})`);
      }
    }
    return strip({
      name,
      origin,
      members,
      doc: docText(node.description),
      variant,
      constraintVariants,
    });
  }

  private member(
    cfnName: string,
    node: SchemaNode,
    required: boolean,
    path: string[],
    perResource: Record<string, Partial<SchemaNode>> = {},
  ): Member {
    // Only a member can be a JSON document: array items, a map value and a definition resolve through `resolve` and `definition`.
    const type: TypeRef = isUntyped(node)
      ? this.document([...path, cfnName].join('.'), node, perResource)
      : this.resolve(node, [...path, cfnName]);
    return strip({
      cfnName,
      name: this.memberNames.add(cfnName),
      type,
      required,
      doc: docText(node.description),
      defaultValue: node.default,
    });
  }

  /**
   * The member at `key` (its path as `rename.hoisted` writes one) has an untyped node: it is a JSON document when overrides.json
   * `json` lists the path, and nothing else is. The node may carry a description and no other keyword, written by the schema or
   * stated by one resource (`perResource`), because no validator can check a bound on a document. An unlisted node is refused with
   * the entry to add, unless it carries a keyword: no entry would let that through, so the refusal is the one every untyped node
   * has always had. A listed path that no untyped member reaches is refused after the build (checkJsonMembersUsed).
   */
  private document(
    key: string,
    node: SchemaNode,
    perResource: Record<string, Partial<SchemaNode>>,
  ): TypeRef {
    const carried = carriedKeyword(node, perResource);
    if (!this.loaded.jsonMembers.has(key)) {
      const remedy =
        carried === undefined
          ? `; if the member is a JSON document, add ${JSON.stringify(key)} to json in overrides.json`
          : '';
      throw new Error(`${key}: no type or $ref${remedy}`);
    }
    if (carried !== undefined) {
      const at = carried.short === undefined ? '' : ` (resource ${carried.short})`;
      throw new Error(
        `${key}: untyped node carries ${carried.keyword}${at}; a JSON document carries no keyword but a description`,
      );
    }
    this.usedJsonMembers.add(key);
    return { kind: 'json' };
  }

  private resolve(node: SchemaNode, path: string[]): TypeRef {
    const label = path.join('.');
    // oneOf is refused with the others: in JSON Schema it means the branch object DIRECTLY, and a
    // hoisted wrapper struct would serialize one level too deep. The loader reads the two shapes of a
    // definition oneOf that need no wrapper (mapDefinitionOneOf in load.ts), so a oneOf that reaches
    // this check is on a member, on array items or on a map value.
    for (const kw of ['allOf', 'anyOf', 'oneOf'] as const) {
      if (node[kw]) throw new Error(`${label}: unsupported keyword ${kw}`);
    }
    if (node.$ref) {
      // Anything but a description beside a $ref (a constraint, a default) would be dropped.
      const extra = Object.keys(node).find((k) => k !== '$ref' && k !== 'description');
      if (extra !== undefined) {
        throw new Error(`${label}: $ref node carries sibling keyword ${extra}`);
      }
      return this.ref(node.$ref, label);
    }
    checkKeywords(node, label);
    switch (node.type) {
      case 'string':
        if (node.enum) return this.hoistEnum(path, node.enum);
        if (node.pattern !== undefined) {
          checkPattern(node.pattern, label, () => this.memberPatternRemedy(path));
        }
        return strip({
          kind: 'string',
          minLength: node.minLength,
          maxLength: node.maxLength,
          pattern: node.pattern,
          format: node.format,
        });
      case 'integer':
      case 'number':
      case 'boolean':
        // `enum` on a number or boolean is refused by the per-type keyword lists above.
        if (node.type === 'boolean') return { kind: 'boolean' };
        return strip({
          kind: 'number',
          integer: node.type === 'integer',
          minimum: node.minimum,
          maximum: node.maximum,
        });
      case 'array':
        if (!node.items) throw new Error(`${label}: array without items`);
        return strip({
          kind: 'array',
          items: this.resolve(node.items, [...path, 'items']),
          minItems: node.minItems,
          maxItems: node.maxItems,
        });
      case 'object':
        if (node.properties && node.patternProperties) {
          throw new Error(`${label}: object with both properties and patternProperties`);
        }
        if (node.properties) {
          const name = this.hoistName(path);
          this.structs.set(name, this.struct(name, 'hoisted', node, path, false, {}));
          return { kind: 'struct', name };
        }
        if (node.patternProperties) return this.map(node, label, path);
        throw new Error(`${label}: object with neither properties nor patternProperties`);
      default: {
        // An untyped node reaches this point only as array items or a map value: a member's goes to `document`. Only a member can
        // be a JSON document, so an entry of `json` for this path does nothing, and the refusal says so instead of leaving the
        // reader to wonder why the entry was not read.
        const entry =
          isUntyped(node) && this.loaded.jsonMembers.has(label)
            ? `; json lists ${JSON.stringify(label)}, but only a member can be a JSON document, never array items or a map value; remove the entry`
            : '';
        throw new Error(`${label}: no type or $ref${entry}`);
      }
    }
  }

  /**
   * The remedy a pattern refusal prints for the node at `path`. For a definition a schema holds, or a resource, it is the
   * overrides.json patch that replaces the pattern (ownerPatch spells it). A definition overrides.json added has no schema to
   * patch (the loader refuses a patch on a name no schema holds), so its remedy is the `add` body to edit, printed whole. A map
   * definition is inlined where it is referenced, so the path of a pattern on its value is [MapDef, 'values', ...]: that looks
   * like a definition member named "values", but a patch keyed under `properties` is one checkOverrides accepts and
   * Builder.definition then refuses ("object with both properties and patternProperties"). The patch that builds is keyed through
   * the definition's own patternProperties by its one upstream key (deepMerge merges into the existing key), and it is the one
   * printed. When the added definition is a corrected copy of a schema map (upstreamOf), the same pattern goes into that map by a
   * patch too, so the copy and the map stay equal and a later refresh recognizes the copy. Only a pattern that failed asks for this.
   */
  private memberPatternRemedy(path: string[]): string {
    const content = this.ownerPatch(path, { pattern: '...' });
    if (content === undefined) return MEMBER_PATTERN_REMEDY;
    const owner = path[0]!;
    if (!this.isAdded(owner)) {
      return `${MEMBER_PATTERN_REMEDY} (patch: ${JSON.stringify({ [owner]: content })})`;
    }
    const upstream = this.upstreamOf(owner);
    // That patch is keyed by the upstream map's key; the loader refuses it once a refresh changes the key.
    let alsoPatch = '';
    let staleNote = '';
    if (upstream !== undefined) {
      const upstreamContent = this.ownerPatch([upstream, ...path.slice(1)], { pattern: '...' });
      if (upstreamContent !== undefined) {
        alsoPatch = `, patch: ${JSON.stringify({ [upstream]: upstreamContent })}`;
        staleNote = `; remove that patch when a refresh changes the key of "${upstream}", or of a map nested in it`;
      }
    }
    return `edit the pattern in its overrides.json add (edit the add body of "${owner}" to: ${JSON.stringify(this.editedAdd(owner, content))}${alsoPatch})${staleNote}`;
  }

  /** A definition overrides.json `add`ed has no schema, so the loader refuses a `patch` on it; the loader says which were added. */
  private isAdded(owner: string): boolean {
    return this.loaded.added.has(owner);
  }

  /**
   * The schema map an added definition is a corrected copy of: a map definition a schema holds, named `<Map>Fixed` or
   * `<Map>Fixed<n>` by `copy`, that equals the copy in everything but the key pattern (keyPatternRemedy prints such a copy).
   */
  private upstreamOf(copy: string): string | undefined {
    const existing = this.loaded.definitions.get(copy);
    if (existing === undefined || Object.keys(existing.patternProperties ?? {}).length !== 1) {
      return undefined;
    }
    const shape = copyShape(existing);
    for (const [name, def] of this.loaded.definitions) {
      if (this.loaded.added.has(name) || def.properties !== undefined) continue;
      if (Object.keys(def.patternProperties ?? {}).length !== 1) continue;
      // `<Map>Fixed` or `<Map>Fixed<n>`, by string: a name is never read as a pattern.
      if (!copy.startsWith(`${name}Fixed`) || !/^\d*$/.test(copy.slice(`${name}Fixed`.length))) {
        continue;
      }
      if (correctedShape(def) === shape) return name;
    }
    return undefined;
  }

  /** The `add` body of `owner` (or `edited`, that body with earlier edits) with `content`, what a patch would hold under its name, merged in. */
  private editedAdd(
    owner: string,
    content: Record<string, unknown>,
    edited: unknown = this.loaded.definitions.get(owner),
  ): unknown {
    return deepMerge(edited, content);
  }

  /**
   * What a patch holds under `path[0]`, the owner's name, to set `leaf` at the node `path` names; undefined for a path no patch form
   * spells (an owner nothing holds, a segment the node has no such child for, a node with both `properties` and `patternProperties`,
   * which the builder refuses on its own). The path is walked down the model, so each step is read from the shape of the node it
   * leaves: an array's `items`, a map's one value through its patternProperties by its upstream key, and any other segment a member
   * of an object under `properties`. A resource's members sit directly under its name.
   */
  private ownerPatch(
    path: string[],
    leaf: Record<string, unknown>,
  ): Record<string, unknown> | undefined {
    const [owner, member, ...below] = path;
    if (owner === undefined || member === undefined) return undefined;
    const wraps: Step['wrap'][] = [];
    let node: SchemaNode | undefined;
    const def = this.loaded.definitions.get(owner);
    if (def !== undefined) {
      const first = descend(def, member);
      if (first === undefined) return undefined;
      wraps.push(first.wrap);
      node = first.child;
    } else {
      const resource = this.loaded.resources.find((r) => `${r.short}Resource` === owner);
      node = own(resource?.schema.properties, member);
      if (node === undefined) return undefined;
      wraps.push((inner) => ({ [member]: inner }));
    }
    for (const segment of below) {
      const next = descend(node, segment);
      if (next === undefined) return undefined;
      wraps.push(next.wrap);
      node = next.child;
    }
    return wraps.reduceRight((inner, wrap) => wrap(inner), leaf);
  }

  /**
   * The remedy for a key pattern that does not compile. A patch deep-merges and never removes the upstream key, so no patch edits
   * the key in place. An inline map has no definition of its own to replace, so its remedy is a generator change. A map that is its
   * own definition, reached through `$ref` (every committed map), is replaced whole: `add` accepts a corrected copy under a new
   * name and a `patch` repoints a referring member's `$ref` (deepMerge replaces a scalar). The old definition is never
   * compiled on its own, because Builder.definition returns early for a map definition. Every member that references the map is
   * repointed in the one printed patch (a remedy for the first referrer alone would refuse again at the next), and the copy
   * takes the first of `<Map>Fixed`, `<Map>Fixed2`, ... that is free, because `add` refuses a name a schema or an earlier add
   * holds. A name that already holds this same corrected map (the key compiles, the value is this map's value) is reused and the
   * remedy says it is already added instead of repeating the `add`. The copy always states `type: "object"` and
   * `additionalProperties: false`, which `add` requires of a definition and the map type never reads. A referrer that is itself an
   * added definition (an earlier run's corrected copy) is not patched, because the loader refuses a patch on it: the remedy prints
   * the body to edit in its `add`. A map that
   * overrides.json added is not copied at all: its own add body is the thing to edit.
   */
  private keyPatternRemedy(name: string, def: SchemaNode, key: string, refusal: string): string {
    const value = def.patternProperties![key]!;
    // A map overrides.json added is edited where it is written: a copy under a new name would leave the dead add behind.
    if (this.isAdded(name)) {
      const body = JSON.stringify({ ...def, patternProperties: { '...': value } });
      return `"${name}" is a map definition that overrides.json added, so edit its key pattern in its overrides.json add (edit the add body of "${name}" to: ${body})`;
    }
    // A definition is this corrected copy when everything but the key is the same, bounds and description included, whatever
    // order the keywords are written in; the key must compile.
    const wanted = correctedShape(def);
    const isCorrectedCopy = (existing: SchemaNode): boolean => {
      const keys = Object.keys(existing.patternProperties ?? {});
      return keys.length === 1 && isValidPattern(keys[0]!) && copyShape(existing) === wanted;
    };
    let fixed = `${name}Fixed`;
    for (let n = 2; ; n++) {
      const existing = this.loaded.definitions.get(fixed);
      if (existing === undefined || isCorrectedCopy(existing)) break;
      fixed = `${name}Fixed${n}`;
    }
    const added = this.loaded.definitions.has(fixed);
    const copy = JSON.stringify({
      [fixed]: {
        ...def,
        type: 'object',
        additionalProperties: false,
        patternProperties: { '...': value },
      },
    });
    const repoint = { $ref: `${DEFS}${fixed}` };
    // A referrer a schema holds is repointed by one patch; one overrides.json added has no schema to patch, so its `add` body is
    // edited.
    let patch: unknown;
    const edits = new Map<string, unknown>();
    for (const referrer of this.referrersOf(name)) {
      const owner = referrer[0]!;
      // referrersOf lists paths through the same child steps ownerPatch spells, and the loader generates a definition named like a
      // resource's root struct under another name, so this assertion guards a path no step can spell. It names the map and keeps the
      // original error.
      const content = this.ownerPatch(referrer, repoint);
      if (content === undefined) {
        throw new Error(
          `while building the key-pattern remedy for ${name} (${refusal}): referrer ${referrer.join('.')} could not be spelled`,
        );
      }
      if (this.isAdded(owner)) edits.set(owner, this.editedAdd(owner, content, edits.get(owner)));
      else patch = deepMerge(patch, { [owner]: content });
    }
    const parts = [
      ...(added ? [] : [`add: ${copy}`]),
      ...(patch === undefined ? [] : [`patch: ${JSON.stringify(patch)}`]),
      ...[...edits].map(
        ([owner, body]) =>
          `edit the add body of "${owner}" to repoint its $ref: ${JSON.stringify(body)}`,
      ),
    ];
    return (
      `"${name}" is a map definition and no overrides.json section edits its key pattern in place (a patch merges and never ` +
      `removes the upstream key), so ${added ? `"${fixed}" is already added; repoint` : 'add a corrected copy and repoint'} every member that references it ` +
      `(${parts.join(', ')})`
    );
  }

  /**
   * The path of every member that references the definition `mapName`, in the form resolve() builds: [Owner, Member, ...], where
   * Owner is a definition or `<Short>Resource`, and a segment below the member is `items`, `values` or an inline object's member.
   * It reads the model and changes nothing. Every node, a top-level definition and a resource included, is walked through
   * `childSteps`, the list `descend` reads, so a path found is a path `ownerPatch` can spell. A node the builder refuses on its
   * own turn has no steps, and a top-level definition that is not an object (the builder refuses any other shape) is not walked:
   * no remedy for another map can make it build.
   */
  private referrersOf(mapName: string): string[][] {
    const target = `${DEFS}${mapName}`;
    const found: string[][] = [];
    const walk = (path: string[], node: SchemaNode): void => {
      if (node.$ref !== undefined) {
        if (node.$ref === target) found.push(path);
        return;
      }
      for (const step of childSteps(node)) walk([...path, step.segment], step.child);
    };
    for (const [name, def] of [...this.loaded.definitions].sort(byKey)) {
      if (def.type !== 'object') continue;
      for (const step of childSteps(def)) walk([name, step.segment], step.child);
    }
    for (const r of this.loaded.resources) {
      for (const step of childSteps({ type: 'object', properties: r.schema.properties })) {
        walk([`${r.short}Resource`, step.segment], step.child);
      }
    }
    return found;
  }

  /**
   * A hoisted type is named after the member it hangs from, or by the entry of overrides.json `rename.hoisted` that is keyed by
   * the member's path; the name must be PascalCase and unclaimed. The table is how a type is kept apart from another of its
   * name: a generated one, which this refuses, or a type `@cfq/core` exports from its root namespace, which jsii puts in the
   * same assembly and which this does not know (a test reads the committed API reference and checks the table against it). The
   * refusal of a name another type holds carries a remedy: when the other type is a hoisted type too, or a definition that an entry
   * of rename.definitions named, either can take another name, so it names the fix for each and says to rename the newer one; when
   * the other is a definition the schemas name or a root struct, an entry can rename only the hoisted type: it names that entry,
   * and says what renaming a published type costs and that the other way out is a change in the generator (`collisionRemedy`).
   */
  private hoistName(path: string[]): string {
    const member = path[path.length - 1]!;
    if (!PASCAL.test(member)) {
      throw new Error(`${path.join('.')}: anonymous type under an array or map cannot be named`);
    }
    const key = path.join('.');
    this.hoistPaths.add(key);
    const named = this.loaded.hoistedNames.get(key);
    if (named !== undefined) this.usedHoistedNames.add(key);
    const name = named ?? member;
    try {
      this.typeNames.claim(name, `hoisted ${path.join('/')}`);
      this.hoistClaims.set(name, { key, entry: named !== undefined });
    } catch (err) {
      // A definition and a root struct are claimed before any struct is built, but a hoisted type is claimed when its owner is
      // built, so the first claimant of a name can be a hoisted type, with an entry or without, and the type that meets it later
      // either. The remedy names the first claimant's fix whenever an entry can change it: a hoisted type, or a definition that an
      // entry of rename.definitions named.
      const remedy = this.collisionRemedy(
        name,
        { key, entry: named !== undefined },
        this.hoistClaims.get(name),
        this.definitionEntries.get(name),
      );
      throw new Error(`${err instanceof Error ? err.message : err}; ${remedy}`);
    }
    return name;
  }

  /**
   * What the refusal of the hoisted type `second` says to do about the name it met, `name`. `first` is the hoisted type that took
   * the name before, and `definitionEntry` the `rename.definitions` entry that gave a definition the name. When either is set,
   * either type can take another name and the one to rename is the newer, which the generator cannot tell: it names the fix for
   * each, an entry to change for a type that has one and one to add for a type that has none, a change before an addition and each
   * in the order the types were claimed. A definition comes first, so its entry is the first change. A hoisted type that took the
   * name is read first: a map definition is inlined and claims no name, so an entry for one can give a name that two hoisted types
   * then share, and the type that holds it is the first of them, not the definition. When neither is set, a definition the schemas
   * name or a root struct took the name, which no entry can rename: an entry can change only `second`, so the refusal names it (to
   * change when it has one, to add when it has none) and says what renaming a published type costs and what the other way out is
   * (`HELD_NAME_REMEDY`). Every refusal names an entry the same way: by its key, which is what a reader edits, and the name it
   * gives the type, which is the name that collided.
   */
  private collisionRemedy(
    name: string,
    second: HoistClaim,
    first: HoistClaim | undefined,
    definitionEntry: string | undefined,
  ): string {
    const entry = (key: string): string =>
      `the entry ${JSON.stringify(key)} (it names the type ${JSON.stringify(name)})`;
    const add = (key: string): string => `{${JSON.stringify(key)}: "<NewName>"}`;
    const newer =
      'rename the newer one, since renaming a published type changes its name for every user';
    if (first !== undefined) {
      const [one, other] = [first, second].sort((a, b) => Number(b.entry) - Number(a.entry)) as [
        HoistClaim,
        HoistClaim,
      ];
      const fixes = one.entry
        ? `change ${entry(one.key)} or ${other.entry ? entry(other.key) : `add ${add(other.key)}`}`
        : `add ${add(one.key)} or ${add(other.key)}`;
      return `either type can take another name in rename.hoisted in overrides.json; ${newer}: ${fixes}`;
    }
    if (definitionEntry !== undefined) {
      const mine = second.entry
        ? `${entry(second.key)} in rename.hoisted`
        : `add ${add(second.key)} to rename.hoisted`;
      return `either type can take another name in overrides.json; ${newer}: change ${entry(definitionEntry)} in rename.definitions or ${mine}`;
    }
    return second.entry
      ? `change ${entry(second.key)} in rename.hoisted in overrides.json: choose a name no other type holds. ${HELD_NAME_REMEDY}`
      : `name the hoisted type apart: add ${add(second.key)} to rename.hoisted in overrides.json. ${HELD_NAME_REMEDY}`;
  }

  private hoistEnum(path: string[], values: readonly string[]): TypeRef {
    const name = this.hoistName(path);
    this.enums.set(name, { name, members: enumMembers(values, name) });
    return { kind: 'enum', name };
  }

  /** `viaRef` is true when the map is a definition reached through a `$ref` (its path is [MapDef]); false for an inline map. */
  private map(node: SchemaNode, label: string, path: string[], viaRef = false): TypeRef {
    const patterns = Object.keys(node.patternProperties!);
    if (patterns.length !== 1) {
      throw new Error(`${label}: map with ${patterns.length} key patterns, expected 1`);
    }
    // The key pattern is enforced on every key at validation, so it is compiled here with the flag it is checked with.
    checkPattern(
      patterns[0]!,
      `${label} (key pattern)`,
      viaRef
        ? (refusal) => this.keyPatternRemedy(path[0]!, node, patterns[0]!, refusal)
        : KEY_PATTERN_REMEDY,
    );
    return strip({
      kind: 'map',
      keyPattern: patterns[0]!,
      values: this.resolve(node.patternProperties![patterns[0]!]!, [...path, 'values']),
      minProperties: node.minProperties,
      maxProperties: node.maxProperties,
    });
  }

  private ref(ref: string, label: string): TypeRef {
    const name = ref.slice(DEFS.length);
    const def = this.loaded.definitions.get(name)!;
    if (def.type === 'string' && def.enum) return { kind: 'enum', name };
    if (def.type === 'object' && def.properties) return { kind: 'struct', name };
    if (def.type === 'object' && def.patternProperties)
      return this.map(def, `${label} (${name})`, [name], true);
    throw new Error(`${label}: $ref to "${name}" which is neither struct, enum nor map`);
  }

  private resource(r: LoadedResource): ResourceIR {
    checkKeywords(r.schema, `resource ${r.short}`, RESOURCE_ROOT_KEYWORDS);
    const structName = `${r.short}Resource`;
    const node: SchemaNode = {
      type: 'object',
      additionalProperties: r.schema.additionalProperties,
      properties: r.schema.properties,
      required: r.schema.required ?? [],
      description: r.schema.description,
    };
    this.structs.set(
      structName,
      this.struct(structName, 'resource', node, [structName], false, {}),
    );
    const bare = (p: string) => p.replace(/^\/properties\//, '');
    const defRef = r.schema.properties.Definition?.$ref;
    return strip({
      short: r.short,
      typeName: r.typeName,
      structName,
      primaryIdentifier: r.schema.primaryIdentifier.map(bare),
      readOnlyProperties: (r.schema.readOnlyProperties ?? []).map(bare),
      createOnlyProperties: (r.schema.createOnlyProperties ?? []).map(bare),
      writeOnlyProperties: (r.schema.writeOnlyProperties ?? []).map(bare),
      required: [...(r.schema.required ?? [])].sort(),
      definitionType: defRef ? defRef.slice(DEFS.length) : undefined,
    });
  }
}

export function buildModel(loaded: LoadResult): Model {
  return new Builder(loaded).build();
}
