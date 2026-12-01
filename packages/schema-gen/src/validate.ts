// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { HEADER, lit } from './emit';
import { EnumType, Member, Model, PATTERN_FLAGS, Struct, TypeRef } from './generate-model';

/**
 * The two entry points the generated module exports. A definition named after one would make the
 * emitter write two `export function`s of one name, so it refuses instead.
 */
const ENTRY_POINTS = ['ResourceProperties', 'DefinitionBody'];

/**
 * The refusal for a required member that is absent. `requireMembers` (in the prelude below) writes it for a member left out, and for
 * nothing else: a JSON document that is null is present, and is refused as a null (below).
 */
const MISSING_MEMBER = 'missing required member';

/**
 * The refusal for a null in a JSON document, which `checkJsonDocument` (in the prelude below) writes at the path of the null. A null
 * at the member itself is one of them: `memberCheck` hands the member to `checkJsonDocument` whether it is required or optional, so
 * the member and everything below it read alike.
 */
const NULL_IN_DOCUMENT = 'null is not allowed in a JSON document';

/**
 * The runtime helpers are emitted into validators.ts itself (a prelude), so nothing hand-written
 * lives under `src/generated/`. They are `export`ed because core's tsconfig sets `noUnusedLocals`
 * and a helper that no struct happens to need must not fail that build; the module is internal, so
 * the extra exports reach no public API.
 */
const PRELUDE = `${HEADER}
/* eslint-disable */
import { CONSTRAINT_VARIANTS, ConstraintSet } from './names';

export interface SchemaViolation { readonly path: string; readonly message: string }
export interface MapBounds { readonly minProperties?: number; readonly maxProperties?: number; readonly keyPattern?: string }
type Out = SchemaViolation[];

export function esc(seg: string): string { return seg.replace(/~/g, '~0').replace(/\\//g, '~1'); }
export function at(path: string, seg: string | number): string { return typeof seg === 'number' ? \`\${path}/\${seg}\` : \`\${path}/\${esc(seg)}\`; }
export function kindOf(v: unknown): string { return v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v; }
export function bound(v: number | undefined, fallback: string): string { return v === undefined ? fallback : String(v); }

/** An own-property lookup: an object literal also answers 'constructor' and 'toString' through its prototype chain. */
export function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}
function unknownResource(resourceType: unknown): Error {
  return new Error(\`unknown resource type "\${String(resourceType)}"; expected one of \${Object.keys(RESOURCE_VALIDATORS).join(', ')}\`);
}
/** The struct validators' resource-type check: every one opens with it. Absent is allowed (the agreed constraints only). */
export function knownResource(resourceType: string | undefined): void {
  if (resourceType !== undefined && own(RESOURCE_VALIDATORS, resourceType) === undefined) {
    throw unknownResource(resourceType);
  }
}

/**
 * Constraints for a member: the agreed set plus the named resource's disputed keywords, when any.
 * Every struct validator has already refused a resource type that is not one of the resources (its
 * first line), so a name that reaches here is known. Only a disputed member is looked up here, so a
 * names.ts without that (struct, member) pair is a names.ts from another run: it throws, where
 * returning the agreed set would silently loosen the resource's own bound.
 */
export function cs(struct: string, member: string, resourceType: string | undefined, base: ConstraintSet): ConstraintSet {
  if (resourceType === undefined) return base;
  const perMember = own(CONSTRAINT_VARIANTS, struct);
  const perResource = perMember ? own(perMember, member) : undefined;
  if (!perResource) throw new Error(\`constraint variants missing for \${struct}.\${member}: names.ts and validators.ts come from different generator runs\`);
  return { ...base, ...(own(perResource, resourceType) ?? {}) };
}

export function asObject(v: unknown, path: string, out: Out): Record<string, unknown> | undefined {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) { out.push({ path, message: \`expected object, got \${kindOf(v)}\` }); return undefined; }
  return v as Record<string, unknown>;
}
export function requireMembers(obj: Record<string, unknown>, path: string, required: readonly string[], out: Out): void {
  for (const r of required) if (obj[r] === undefined) out.push({ path, message: \`${MISSING_MEMBER} "\${r}"\` });
}
export function unknownMembers(obj: Record<string, unknown>, path: string, struct: string, known: readonly string[], out: Out): void {
  for (const k of Object.keys(obj).sort()) if (!known.includes(k)) out.push({ path: at(path, k), message: \`unknown member "\${k}" on \${struct}\` });
}
export function variantMembers(obj: Record<string, unknown>, path: string, struct: string, known: readonly string[], out: Out): void {
  const set = known.filter((k) => obj[k] !== undefined);
  if (set.length !== 1) out.push({ path, message: \`variant \${struct} must have exactly one member set, found \${set.length}\${set.length ? ': ' + set.join(', ') : ''}\` });
}
export function checkString(v: unknown, path: string, c: ConstraintSet, out: Out): void {
  if (typeof v !== 'string') { out.push({ path, message: \`expected string, got \${kindOf(v)}\` }); return; }
  // JSON Schema counts code points; v.length counts UTF-16 code units.
  const len = Array.from(v).length;
  if ((c.minLength !== undefined && len < c.minLength) || (c.maxLength !== undefined && len > c.maxLength)) {
    out.push({ path, message: \`string length \${len} outside [\${bound(c.minLength, '0')}, \${bound(c.maxLength, 'unbounded')}]\` });
  }
  if (c.pattern !== undefined) {
    const re = PATTERNS.get(c.pattern);
    if (re === undefined) throw new Error(\`pattern not registered: \${c.pattern}\`);
    if (!re.test(v)) out.push({ path, message: \`string does not match pattern \${c.pattern}\` });
  }
}
export function checkNumber(v: unknown, path: string, integer: boolean, c: ConstraintSet, out: Out): void {
  if (typeof v !== 'number' || Number.isNaN(v)) { out.push({ path, message: \`expected number, got \${kindOf(v)}\` }); return; }
  if (integer && !Number.isInteger(v)) { out.push({ path, message: \`expected an integer, got \${v}\` }); return; }
  if ((c.minimum !== undefined && v < c.minimum) || (c.maximum !== undefined && v > c.maximum)) {
    out.push({ path, message: \`number \${v} outside [\${bound(c.minimum, 'unbounded')}, \${bound(c.maximum, 'unbounded')}]\` });
  }
}
export function checkBoolean(v: unknown, path: string, out: Out): void {
  if (typeof v !== 'boolean') out.push({ path, message: \`expected boolean, got \${kindOf(v)}\` });
}
export function checkArray(v: unknown, path: string, c: ConstraintSet, out: Out, each: (item: unknown, p: string) => void): void {
  if (!Array.isArray(v)) { out.push({ path, message: \`expected array, got \${kindOf(v)}\` }); return; }
  if ((c.minItems !== undefined && v.length < c.minItems) || (c.maxItems !== undefined && v.length > c.maxItems)) {
    out.push({ path, message: \`array length \${v.length} outside [\${bound(c.minItems, '0')}, \${bound(c.maxItems, 'unbounded')}]\` });
  }
  v.forEach((item, i) => each(item, at(path, i)));
}
export function checkMap(v: unknown, path: string, b: MapBounds, out: Out, each: (value: unknown, p: string) => void): void {
  const obj = asObject(v, path, out);
  if (!obj) return;
  const n = Object.keys(obj).length;
  if ((b.minProperties !== undefined && n < b.minProperties) || (b.maxProperties !== undefined && n > b.maxProperties)) {
    out.push({ path, message: \`map entry count \${n} outside [\${bound(b.minProperties, '0')}, \${bound(b.maxProperties, 'unbounded')}]\` });
  }
  const keyRe = b.keyPattern === undefined ? undefined : PATTERNS.get(b.keyPattern);
  if (b.keyPattern !== undefined && keyRe === undefined) throw new Error(\`pattern not registered: \${b.keyPattern}\`);
  for (const k of Object.keys(obj).sort()) {
    if (keyRe !== undefined && !keyRe.test(k)) out.push({ path: at(path, k), message: \`map key "\${k}" does not match pattern \${b.keyPattern}\` });
    each(obj[k], at(path, k));
  }
}
/**
 * Refuses a null at any depth of a JSON document, the document itself included, at the path of the null. It reads no schema and
 * nothing else in the document. An object is entered once, by the first path in key order that reaches it: a subtree that two places
 * share is read once and its nulls are refused at that first path, so the walk costs one visit per object, and a document that holds
 * itself ends the walk. A member that is absent is no document, and is read for nothing.
 */
export function checkJsonDocument(v: unknown, path: string, out: Out): void {
  const seen = new Set<object>();
  const walk = (value: unknown, p: string): void => {
    if (value === null) { out.push({ path: p, message: ${lit(NULL_IN_DOCUMENT)} }); return; }
    if (typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) value.forEach((item, i) => walk(item, at(p, i)));
    else for (const k of Object.keys(value).sort()) walk((value as Record<string, unknown>)[k], at(p, k));
  };
  walk(v, path);
}
`;

/** `{ k: v, ... }` of the defined entries, `{}` when none; a string value goes through the one quoting helper. */
function literal(parts: [string, number | string | undefined][]): string {
  const set = parts.filter((p): p is [string, number | string] => p[1] !== undefined);
  if (set.length === 0) return '{}';
  return `{ ${set.map(([k, v]) => `${k}: ${typeof v === 'string' ? lit(v) : v}`).join(', ')} }`;
}

function constraintLiteral(t: TypeRef): string {
  if (t.kind === 'string') {
    return literal([
      ['minLength', t.minLength],
      ['maxLength', t.maxLength],
      ['pattern', t.pattern],
    ]);
  }
  if (t.kind === 'number') {
    return literal([
      ['minimum', t.minimum],
      ['maximum', t.maximum],
    ]);
  }
  if (t.kind === 'array') {
    return literal([
      ['minItems', t.minItems],
      ['maxItems', t.maxItems],
    ]);
  }
  return '{}';
}

/**
 * The entry-count bounds and the key pattern of a map. They never vary per resource (mergeDefinition
 * refuses two bodies that differ on them), so they never enter CONSTRAINT_VARIANTS and need no `cs()`.
 */
function mapBounds(t: TypeRef): string {
  if (t.kind !== 'map') return '{}';
  return literal([
    ['minProperties', t.minProperties],
    ['maxProperties', t.maxProperties],
    ['keyPattern', t.keyPattern],
  ]);
}

/** The statement that checks one value `v` at pointer `p` against TypeRef `t`, appending to `out`. */
function checkExpr(t: TypeRef, v: string, p: string, c: string, depth: number): string {
  switch (t.kind) {
    case 'string':
      return `checkString(${v}, ${p}, ${c}, out);`;
    case 'number':
      return `checkNumber(${v}, ${p}, ${t.integer}, ${c}, out);`;
    case 'boolean':
      return `checkBoolean(${v}, ${p}, out);`;
    case 'json':
      // A JSON document is checked where its member is, which `memberCheck` writes. It is a member kind only: the loader accepts an
      // entry of overrides.json `json` for the path of array items or a map value, and the builder refuses that node and says that
      // no entry can make it a document, so no document sits below a member. A model that holds one is refused here, as the jsii
      // checks and the document tables of names.ts refuse it.
      throw new Error('a JSON document is a member type only');
    case 'enum':
      return `out.push(...validate${t.name}(${v}, ${p}));`;
    case 'struct':
      return `out.push(...validate${t.name}(${v}, ${p}, resourceType));`;
    case 'array': {
      const item = `i${depth}`;
      const ip = `p${depth}`;
      const inner = checkExpr(t.items, item, ip, constraintLiteral(t.items), depth + 1);
      return `checkArray(${v}, ${p}, ${c}, out, (${item}, ${ip}) => { ${inner} });`;
    }
    case 'map': {
      const val = `m${depth}`;
      const mp = `q${depth}`;
      const inner = checkExpr(t.values, val, mp, constraintLiteral(t.values), depth + 1);
      return `checkMap(${v}, ${p}, ${mapBounds(t)}, out, (${val}, ${mp}) => { ${inner} });`;
    }
  }
}

function memberCheck(s: Struct, m: Member): string {
  const v = `obj[${lit(m.cfnName)}]`;
  // A JSON document is read for null and for nothing else. CloudFormation refuses a null anywhere in a template, and the template
  // the library writes carries the same body, so a validator that let a null pass would disagree with a deploy. The EventBridge user
  // guide says so under "Using null values in AWS CloudFormation templates", with a null inside an array inside an object as its
  // example. The member is handed to checkJsonDocument whether it is required or optional, and whatever it holds, so a null at the
  // member is refused at the path of the member in the words for a null inside the document, and a null below it at its own path.
  // Presence is requireMembers's: a required member that is left out (or given as undefined) is missing there, and an optional one
  // that is left out is no document, which checkJsonDocument reads for nothing. The member is still one of the struct's known
  // members.
  if (m.type.kind === 'json') {
    return `  checkJsonDocument(${v}, at(path, ${lit(m.cfnName)}), out);\n`;
  }
  const p = `at(path, ${lit(m.cfnName)})`;
  const base = constraintLiteral(m.type);
  const disputed = s.constraintVariants[m.cfnName] !== undefined;
  const c = disputed ? `cs(${lit(s.name)}, ${lit(m.cfnName)}, resourceType, ${base})` : base;
  try {
    return `  if (${v} !== undefined) { ${checkExpr(m.type, v, p, c, 0)} }\n`;
  } catch (err) {
    // checkExpr names no member; the one that holds the document below its own level is named here.
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(`validators.ts: ${s.name}.${m.cfnName}: ${why}`);
  }
}

/**
 * Every distinct pattern the module checks, mapped to the name of the module-level constant that
 * holds its compiled RegExp. The name comes from the first member that carries the pattern (a
 * numeric suffix keeps two patterns of one member apart); the walk order is the model's, so the
 * names are stable.
 */
function collectPatterns(m: Model): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  const add = (pattern: string, struct: string, member: string): void => {
    if (out.has(pattern)) return;
    let name = `PATTERN_${struct}_${member}`;
    for (let i = 2; used.has(name); i++) name = `PATTERN_${struct}_${member}_${i}`;
    used.add(name);
    out.set(pattern, name);
  };
  const walk = (t: TypeRef, struct: string, member: string): void => {
    if (t.kind === 'string' && t.pattern !== undefined) add(t.pattern, struct, member);
    else if (t.kind === 'array') walk(t.items, struct, member);
    else if (t.kind === 'map') {
      add(t.keyPattern, struct, member);
      walk(t.values, struct, member);
    }
  };
  for (const s of m.structs) {
    for (const mem of s.members) {
      walk(mem.type, s.name, mem.cfnName);
      const perResource = s.constraintVariants[mem.cfnName] ?? {};
      for (const short of Object.keys(perResource).sort()) {
        const pattern = perResource[short]!.pattern;
        if (pattern !== undefined) add(pattern, s.name, mem.cfnName);
      }
    }
  }
  return out;
}

/**
 * Each pattern is compiled once, when the module loads, with the `u` flag (JSON Schema patterns match
 * code points, and generate-model's checkPattern compiled it that way); checkString looks it up by
 * its text.
 */
function emitPatterns(m: Model): string {
  const patterns = collectPatterns(m);
  const consts = [...patterns]
    .map(([pattern, name]) => `const ${name} = new RegExp(${lit(pattern)}, '${PATTERN_FLAGS}');\n`)
    .join('');
  const entries = [...patterns]
    .map(([pattern, name]) => `  [${lit(pattern)}, ${name}],\n`)
    .join('');
  const table =
    patterns.size === 0 ? 'new Map<string, RegExp>()' : `new Map<string, RegExp>([\n${entries}])`;
  return `\n${consts}const PATTERNS: ReadonlyMap<string, RegExp> = ${table};\n`;
}

function emitStruct(s: Struct): string {
  const list = (xs: string[]) => `[${xs.map((x) => lit(x)).join(', ')}]`;
  const known = list(s.members.map((m) => m.cfnName));
  const required = list(s.members.filter((m) => m.required).map((m) => m.cfnName));
  const variant = s.variant
    ? `  variantMembers(obj, path, ${lit(s.name)}, KNOWN_${s.name}, out);\n`
    : '';
  const checks = s.members.map((m) => memberCheck(s, m)).join('');
  // The first line reads resourceType, so a typo is refused whatever the value holds (a small payload
  // with no disputed member used to pass it) and core's noUnusedParameters has nothing to flag on any
  // model, the Builder's or a hand-built one.
  return `
const KNOWN_${s.name}: readonly string[] = ${known};
export function validate${s.name}(value: unknown, path = '', resourceType?: string): SchemaViolation[] {
  knownResource(resourceType);
  const out: Out = [];
  const obj = asObject(value, path, out);
  if (!obj) return out;
  requireMembers(obj, path, ${required}, out);
  unknownMembers(obj, path, ${lit(s.name)}, KNOWN_${s.name}, out);
${variant}${checks}  return out;
}
`;
}

function emitEnum(e: EnumType): string {
  const values = `[${e.members.map((m) => lit(m.value)).join(', ')}]`;
  // The accepted values are joined at run time from the one quoted list, so no enum value sits
  // inside a template literal.
  return `
const VALUES_${e.name}: readonly string[] = ${values};
export function validate${e.name}(value: unknown, path = ''): SchemaViolation[] {
  if (typeof value !== 'string') return [{ path, message: \`expected string, got \${kindOf(value)}\` }];
  return VALUES_${e.name}.includes(value) ? [] : [{ path, message: \`"\${value}" is not one of ${e.name} (\${VALUES_${e.name}.join(', ')})\` }];
}
`;
}

function emitResourceEntry(m: Model): string {
  const props = m.resources
    .map((r) => `  ${r.short}: (v, p, r) => validate${r.structName}(v, p, r),\n`)
    .join('');
  const defs = m.resources
    .filter((r) => r.definitionType)
    .map((r) => `  ${r.short}: (v, p, r) => validate${r.definitionType}(v, p, r),\n`)
    .join('');
  return `
type ResourceValidator = (value: unknown, path: string, resourceType: string) => SchemaViolation[];
const RESOURCE_VALIDATORS: Readonly<Record<string, ResourceValidator>> = {
${props}};
const DEFINITION_VALIDATORS: Readonly<Record<string, ResourceValidator>> = {
${defs}};

/** Validates a resource's whole CloudFormation Properties object (PascalCase JSON) against its registry schema. */
export function validateResourceProperties(resourceType: string, properties: unknown): SchemaViolation[] {
  const fn = own(RESOURCE_VALIDATORS, resourceType);
  if (!fn) throw unknownResource(resourceType);
  return fn(properties, '', resourceType);
}

/** Validates the body the resource's Definition member references (Analysis, Dashboard, Template). */
export function validateDefinitionBody(resourceType: string, body: unknown): SchemaViolation[] {
  if (own(RESOURCE_VALIDATORS, resourceType) === undefined) throw unknownResource(resourceType);
  const fn = own(DEFINITION_VALIDATORS, resourceType);
  if (!fn) throw new Error(\`resource type "\${resourceType}" has no Definition member; types with one: \${Object.keys(DEFINITION_VALIDATORS).join(', ')}\`);
  return fn(body, '', resourceType);
}
`;
}

export function emitValidators(m: Model): string {
  for (const name of [...m.structs.map((s) => s.name), ...m.enums.map((e) => e.name)]) {
    if (ENTRY_POINTS.includes(name)) {
      throw new Error(
        `validators.ts: "${name}" would emit validate${name}, the name of an entry point; rename the definition`,
      );
    }
  }
  return (
    PRELUDE +
    emitPatterns(m) +
    m.enums.map(emitEnum).join('') +
    m.structs.map(emitStruct).join('') +
    emitResourceEntry(m)
  );
}
