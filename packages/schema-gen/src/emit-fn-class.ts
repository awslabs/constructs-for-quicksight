// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ArgEntry, CatalogError, FunctionEntry } from './catalog-schema';
import { CSHARP_RESERVED, GO_RESERVED, JAVA_RESERVED, PYTHON_RESERVED } from './reserved-words';

/**
 * Catalog names that cannot be a jsii method name: a word one of jsii's four target lists reserves
 * (src/reserved-words.ts), a name that collides with a member every C# object has (`toString`), or a snake_case
 * name. A Map, so a catalog name such as toString never reads an Object.prototype member.
 */
export const METHOD_RENAMES: ReadonlyMap<string, string> = new Map([
  ['switch', 'switchCase'], // reserved in C#, Java and Go
  ['in', 'inList'], // reserved in C# and Python
  ['var', 'variance'], // reserved in Go
  ['distinct_count', 'distinctCount'], // jsii method names are camelCase
  ['distinct_countIf', 'distinctCountIf'],
  ['toString', 'toStr'], // a static `toString` collides with System.Object.ToString in the C# target
]);

export function methodName(
  entry: FunctionEntry,
  renames: ReadonlyMap<string, string> = METHOD_RENAMES,
): string {
  return renames.get(entry.name) ?? entry.name;
}

/**
 * '<function>.<argument>' -> the parameter's TypeScript type where the kind's default admits more
 * than the function does.
 */
export const ARG_TYPE_OVERRIDES: ReadonlyMap<string, string> = new Map([
  ['in.list', 'Expr'], // the service also admits a field or a call; ARG_NODE_GUARDS refuses the node kinds it does not
  ['notIn.list', 'Expr'],
]);

/**
 * '<function>.<argument>' -> the node classes the argument may be, checked with `instanceof` when the builder runs. The
 * parameter is typed Expr (ARG_TYPE_OVERRIDES), so the guard is what keeps a literal or a keyword out of a list slot.
 */
export const ARG_NODE_GUARDS: ReadonlyMap<string, readonly string[]> = new Map([
  ['in.list', ['LitList', 'Param', 'Field', 'Call']],
  ['notIn.list', ['LitList', 'Param', 'Field', 'Call']],
]);

const GUARD_MESSAGE_KINDS = 'a list literal, a parameter, a field or a call';

const JSII_RESERVED: readonly ReadonlySet<string>[] = [
  CSHARP_RESERVED,
  JAVA_RESERVED,
  PYTHON_RESERVED,
  GO_RESERVED,
];

/**
 * Parameter names a strict-mode class method cannot take (ECMAScript reserved words, arguments,
 * eval), and args, the emitted method's own local.
 */
const PARAMETER_RESERVED: ReadonlySet<string> = new Set([
  'args',
  'arguments',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'eval',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

/**
 * Names a static builder must not take: every member Object.prototype has, plus the members the Java and .NET object
 * types add (a static method of that name hides or collides with the inherited one in a target, or replaces it on the
 * class in TypeScript, as `Fn.toString` would).
 */
const OBJECT_MEMBERS: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  'constructor',
  'equals',
  'hashCode',
  'getType',
  'getClass',
  'finalize',
  'clone',
  'notify',
  'wait',
  'GetHashCode',
  'Equals',
  'GetType',
  'MemberwiseClone',
  'ReferenceEquals',
]);

/** Refuses a builder or argument name a target cannot carry: the catalog is renamed here, never in the output. */
function checkNames(entry: FunctionEntry, method: string): void {
  if (OBJECT_MEMBERS.has(method)) {
    throw new CatalogError(
      `functions-source.yaml: entry '${entry.name}', field 'name': the builder name '${method}' is a member every object has; add it to METHOD_RENAMES`,
    );
  }
  if (JSII_RESERVED.some((words) => words.has(method))) {
    throw new CatalogError(
      `functions-source.yaml: entry '${entry.name}', field 'name': the builder name '${method}' is reserved in a jsii target language; add it to METHOD_RENAMES`,
    );
  }
  for (const a of entry.args) {
    if (JSII_RESERVED.some((words) => words.has(a.name)) || PARAMETER_RESERVED.has(a.name)) {
      throw new CatalogError(
        `functions-source.yaml: entry '${entry.name}', field 'args': the argument name '${a.name}' is reserved in TypeScript or a jsii target language`,
      );
    }
  }
}

function tsType(
  entry: FunctionEntry,
  arg: ArgEntry,
  overrides: ReadonlyMap<string, string>,
): string {
  const override = overrides.get(`${entry.name}.${arg.name}`);
  if (override) return override;
  if (arg.variadic) return 'Expr[]';
  switch (arg.kind) {
    case 'field_list':
      return 'Expr[]';
    case 'sort_list':
      return 'SortKey[]';
    case 'parameter':
      return 'Param';
    case 'literal':
      switch (arg.type) {
        case 'LEVEL':
          return 'Level';
        case 'PERIOD':
          return 'Period';
        case 'DATEPART':
          return 'DatePart';
        case 'COMPARISON_MODE':
          return 'ComparisonMode';
        default:
          return 'Expr';
      }
    default:
      return 'Expr';
  }
}

/** How each parameter becomes an Expr node in the Call's argument list. */
function wrap(arg: ArgEntry): string {
  if (arg.variadic) return `...${arg.name}`;
  switch (arg.kind) {
    case 'field_list':
      return `new FieldList(${arg.name})`;
    case 'sort_list':
      return `new FieldList(${arg.name})`;
    case 'literal':
      if (['LEVEL', 'PERIOD', 'COMPARISON_MODE'].includes(arg.type)) {
        return `new Keyword(${arg.name})`;
      }
      if (arg.type === 'DATEPART') return `Lit.strValue(${arg.name})`;
      return arg.name;
    default:
      return arg.name;
  }
}

function emitMethod(
  entry: FunctionEntry,
  renames: ReadonlyMap<string, string>,
  overrides: ReadonlyMap<string, string>,
  guards: ReadonlyMap<string, readonly string[]>,
): string {
  const name = methodName(entry, renames);
  checkNames(entry, name);
  const doc = `  /** ${entry.name}: ${entry.category}, returns ${entry.returns}. ${entry.doc} */`;
  if (entry.shape === 'pairs' && entry.name === 'ifelse') {
    return [
      doc,
      '  public static ifelse(branches: IfBranch[], otherwise: Expr): Call {',
      "    return new Call(FunctionCatalog._entry('ifelse'), [...branches.flatMap((b) => [b.condition, b.value]), otherwise]);",
      '  }',
    ].join('\n');
  }
  if (entry.shape === 'pairs' && entry.name === 'switch') {
    return [
      doc,
      '  public static switchCase(condition: Expr, cases: SwitchCase[], otherwise: Expr): Call {',
      "    return new Call(FunctionCatalog._entry('switch'), [condition, ...cases.flatMap((c) => [c.match, c.value]), otherwise]);",
      '  }',
    ].join('\n');
  }
  if (entry.shape !== undefined) {
    throw new CatalogError(
      `functions-source.yaml: entry '${entry.name}', field 'shape': a pairs entry needs a hand-shaped builder`,
    );
  }
  const params = entry.args
    .map((a) => `${a.name}${a.optional ? '?' : ''}: ${tsType(entry, a, overrides)}`)
    .join(', ');
  const required = entry.args.filter((a) => !a.optional).map(wrap);
  const optional = entry.args.filter((a) => a.optional);
  const lines = [doc, `  public static ${name}(${params}): Call {`];
  for (const a of entry.args) {
    const classes = guards.get(`${entry.name}.${a.name}`);
    if (classes === undefined) continue;
    const test = classes.map((c) => `${a.name} instanceof ${c}`).join(' || ');
    lines.push(
      `    if (!(${test})) { throw new ExpressionError("Function '${entry.name}' takes ${a.name} as ${GUARD_MESSAGE_KINDS}"); }`,
    );
  }
  lines.push(`    const args: Expr[] = [${required.join(', ')}];`);
  optional.forEach((a, i) => {
    // The arguments are positional: a later optional argument never moves into an earlier one's slot.
    const later = optional.slice(i + 1).map((b) => `${b.name} !== undefined`);
    if (later.length > 0 && a.kind === 'field_list') {
      const given = [`${a.name} !== undefined`, ...later].join(' || ');
      lines.push(`    if (${given}) { args.push(new FieldList(${a.name} ?? [])); }`);
      return;
    }
    if (later.length > 0) {
      const names = optional
        .slice(i + 1)
        .map((b) => b.name)
        .join(', ');
      lines.push(
        `    if (${a.name} === undefined && (${later.join(' || ')})) { throw new ExpressionError("Function '${entry.name}' takes ${names} only after ${a.name}: its arguments are positional"); }`,
      );
    }
    lines.push(`    if (${a.name} !== undefined) { args.push(${wrap(a)}); }`);
  });
  lines.push(`    return new Call(FunctionCatalog._entry('${entry.name}'), args);`, '  }');
  return lines.join('\n');
}

/** Refuses a table key that names no entry or argument of the catalog. A property of the shipped tables and the shipped YAML, so renderFunctions calls it. */
export function checkTables(
  entries: readonly FunctionEntry[],
  renames: ReadonlyMap<string, string>,
  overrides: ReadonlyMap<string, string>,
  guards: ReadonlyMap<string, readonly string[]> = ARG_NODE_GUARDS,
): void {
  for (const key of renames.keys()) {
    if (!entries.some((e) => e.name === key)) {
      throw new CatalogError(
        `emit-fn-class: METHOD_RENAMES key '${key}' matches no catalog entry; remove or correct it`,
      );
    }
  }
  for (const key of overrides.keys()) {
    if (!entries.some((e) => e.args.some((a) => `${e.name}.${a.name}` === key))) {
      throw new CatalogError(
        `emit-fn-class: ARG_TYPE_OVERRIDES key '${key}' matches no '<entry>.<argument>' of the catalog; remove or correct it`,
      );
    }
  }
  for (const key of guards.keys()) {
    if (!entries.some((e) => e.args.some((a) => `${e.name}.${a.name}` === key))) {
      throw new CatalogError(
        `emit-fn-class: ARG_NODE_GUARDS key '${key}' matches no '<entry>.<argument>' of the catalog; remove or correct it`,
      );
    }
  }
}

/** Refuses two entries that share a builder name. */
function checkBuilderNames(
  entries: readonly FunctionEntry[],
  renames: ReadonlyMap<string, string>,
): void {
  const owner = new Map<string, string>();
  for (const e of entries) {
    const method = methodName(e, renames);
    const prior = owner.get(method);
    if (prior !== undefined) {
      throw new CatalogError(
        `functions-source.yaml: entry '${e.name}', field 'name': the builder name '${method}' is already the builder of '${prior}'`,
      );
    }
    owner.set(method, e.name);
  }
}

/** The names a generated file imports, by module; an import is written only when a body or a signature uses the name. */
const NODE_VALUES = ['Call', 'Field', 'FieldList', 'Keyword', 'Lit', 'LitList', 'Param'];
const NODE_TYPES = ['Expr', 'SortKey'];
const STRUCT_TYPES = ['IfBranch', 'SwitchCase'];
const ENUM_TYPES = ['ComparisonMode', 'DatePart', 'Level', 'Period'];

function importLine(
  names: string[],
  used: (name: string) => boolean,
  from: string,
  type: boolean,
): string[] {
  const kept = names.filter(used);
  const keyword = type ? 'import type' : 'import';
  return kept.length === 0 ? [] : [`${keyword} { ${kept.join(', ')} } from '${from}';`];
}

export function emitFnClass(
  entries: FunctionEntry[],
  renames: ReadonlyMap<string, string> = METHOD_RENAMES,
  overrides: ReadonlyMap<string, string> = ARG_TYPE_OVERRIDES,
  guards: ReadonlyMap<string, readonly string[]> = ARG_NODE_GUARDS,
): string {
  checkBuilderNames(entries, renames);
  const body = entries.map((e) => emitMethod(e, renames, overrides, guards));
  // The doc comment of a method quotes the catalog (a category, a url), never code, so only the other lines are read.
  const code = body
    .join('\n')
    .split('\n')
    .filter((line) => !line.startsWith('  /**'))
    .join('\n');
  const used = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(code);
  const header = [
    '// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.',
    '// SPDX-License-Identifier: Apache-2.0',
    '',
    '// Generated by packages/schema-gen/src/generate-functions.ts from functions-source.yaml. Do not edit.',
    '/* eslint-disable */',
    ...importLine(NODE_VALUES, used, './nodes', false),
    ...importLine(NODE_TYPES, used, './nodes', true),
    ...importLine(STRUCT_TYPES, used, './structs', true),
    ...importLine(ENUM_TYPES, used, './enums', true),
    ...importLine(['FunctionCatalog'], used, './catalog', false),
    ...importLine(['ExpressionError'], used, '../errors', false),
    // The hand-written structs, re-exported so a builder and the struct it takes share one import path.
    "export type { FunctionArgSpec, FunctionSpec } from './catalog';",
    '',
    '/** One static builder per documented calculated-field function. A function not in the catalog has no builder. */',
    'export class Fn {',
  ];
  const footer = ['  private constructor() {}', '}', ''];
  return [...header, ...body, ...footer].join('\n');
}
