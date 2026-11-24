// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { parse } from 'yaml';

// The seven category names of the public index, spelled as the index spells them: the
// table-calculation category is `table calculations`, with a space. `table_calculation` with an
// underscore is an aggregationClass value below and never a category.
export const CATALOG_CATEGORIES = [
  'aggregate',
  'conditional',
  'date',
  'numeric',
  'mathematical',
  'string',
  'table calculations',
] as const;
export type Category = (typeof CATALOG_CATEGORIES)[number];

export const ARG_KINDS = [
  'measure',
  'dimension',
  'measure_or_dimension',
  'expression',
  'condition',
  'literal',
  'parameter',
  'field_list',
  'sort_list',
  'datetime',
] as const;
export type ArgKind = (typeof ARG_KINDS)[number];

export const CATALOG_TYPES = [
  'STRING',
  'INTEGER',
  'DECIMAL',
  'DATETIME',
  'BOOLEAN',
  'NUMERIC',
  'ANY',
  'LEVEL',
  'PERIOD',
  'DATEPART',
  'COMPARISON_MODE',
] as const;
export type CatalogType = (typeof CATALOG_TYPES)[number];

// LEVEL, PERIOD, DATEPART and COMPARISON_MODE describe literal arguments; no function returns one.
const PARAMETER_ONLY_TYPES: readonly string[] = ['LEVEL', 'PERIOD', 'DATEPART', 'COMPARISON_MODE'];
export type ReturnsType =
  Exclude<CatalogType, 'LEVEL' | 'PERIOD' | 'DATEPART' | 'COMPARISON_MODE'> | 'INHERIT';
export const RETURN_TYPES: readonly string[] = [
  ...CATALOG_TYPES.filter((t) => !PARAMETER_ONLY_TYPES.includes(t)),
  'INHERIT',
];

export const AGGREGATION_CLASSES = [
  'scalar',
  'aggregate',
  'conditional_aggregate',
  'lac_a',
  'lac_w',
  'table_calculation',
] as const;
export type AggregationClass = (typeof AGGREGATION_CLASSES)[number];

export const CATALOG_LEVELS = ['PRE_FILTER', 'PRE_AGG', 'POST_AGG_FILTER'] as const;
export type Level = (typeof CATALOG_LEVELS)[number];

/** The date-part tokens a DATEPART argument takes, in the order of the DatePart enum. */
export const CATALOG_DATE_PARTS = [
  'YYYY',
  'Q',
  'MM',
  'DD',
  'WD',
  'WK',
  'HH',
  'MI',
  'SS',
  'MS',
] as const;
export type DatePartValue = (typeof CATALOG_DATE_PARTS)[number];

export interface ArgEntry {
  readonly name: string;
  readonly kind: ArgKind;
  readonly type: CatalogType;
  readonly optional?: boolean;
  readonly variadic?: boolean;
  /** Only on a DATEPART argument: the date parts that function's page lists, a subset of the DatePart values. */
  readonly allowed?: DatePartValue[];
}

export interface FunctionEntry {
  readonly name: string;
  readonly category: Category;
  readonly aggregationClass: AggregationClass;
  readonly args: ArgEntry[];
  /** 'pairs' marks ifelse and switch: repeated (a, b) pairs then one trailing argument. */
  readonly shape?: 'pairs';
  readonly returns: ReturnsType;
  readonly dialects: ('direct' | 'spice')[];
  readonly levels?: Level[];
  /** One of the entry's own levels; left out for a function with no default level. */
  readonly levelDefault?: Level;
  readonly aliasOf?: string;
  readonly doc: string;
  readonly verified: boolean;
  readonly note?: string;
}

export class CatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogError';
  }
}

const ENTRY_KEYS: readonly string[] = [
  'name',
  'category',
  'aggregationClass',
  'args',
  'shape',
  'returns',
  'dialects',
  'levels',
  'levelDefault',
  'aliasOf',
  'doc',
  'verified',
  'note',
];
const ARG_KEYS: readonly string[] = ['name', 'kind', 'type', 'optional', 'variadic', 'allowed'];

function fail(entry: string, field: string, why: string): never {
  throw new CatalogError(`functions-source.yaml: entry '${entry}', field '${field}': ${why}`);
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function isOneOf(list: readonly string[], x: unknown): boolean {
  return typeof x === 'string' && list.includes(x);
}

function rejectUnknownKeys(
  entry: string,
  prefix: string,
  value: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(entry, `${prefix}${key}`, 'unknown field');
  }
}

export function validateEntry(e: unknown): FunctionEntry {
  if (!isRecord(e)) fail('<unnamed>', 'name', 'an entry must be a mapping');
  const name = typeof e.name === 'string' ? e.name : fail('<unnamed>', 'name', 'must be a string');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(name, 'name', 'must be an identifier');
  rejectUnknownKeys(name, '', e, ENTRY_KEYS);
  if (!isOneOf(CATALOG_CATEGORIES, e.category)) {
    fail(name, 'category', `must be one of ${CATALOG_CATEGORIES.join(', ')}`);
  }
  if (!isOneOf(AGGREGATION_CLASSES, e.aggregationClass)) {
    fail(name, 'aggregationClass', `must be one of ${AGGREGATION_CLASSES.join(', ')}`);
  }
  if (!Array.isArray(e.args)) fail(name, 'args', 'must be a list');
  const args: readonly unknown[] = e.args;
  const pairs = e.shape === 'pairs';
  const seen = new Set<string>();
  let sawOptional = false;
  args.forEach((a, i) => {
    const at = `args[${i}]`;
    if (!isRecord(a)) fail(name, at, 'must be a mapping');
    const argName =
      typeof a.name === 'string' ? a.name : fail(name, `${at}.name`, 'must be a string');
    rejectUnknownKeys(name, `${at}.`, a, ARG_KEYS);
    if (seen.has(argName)) fail(name, `${at}.name`, `duplicate argument '${argName}'`);
    seen.add(argName);
    if (!isOneOf(ARG_KINDS, a.kind)) {
      fail(name, `${at}.kind`, `must be one of ${ARG_KINDS.join(', ')}`);
    }
    if (!isOneOf(CATALOG_TYPES, a.type)) {
      fail(name, `${at}.type`, `must be one of ${CATALOG_TYPES.join(', ')}`);
    }
    for (const flag of ['optional', 'variadic'] as const) {
      if (a[flag] !== undefined && typeof a[flag] !== 'boolean') {
        fail(name, `${at}.${flag}`, 'must be true or false');
      }
    }
    if (a.allowed !== undefined) {
      if (a.type !== 'DATEPART') {
        fail(name, `${at}.allowed`, 'only an argument of type DATEPART takes an allowed list');
      }
      if (
        !Array.isArray(a.allowed) ||
        a.allowed.length === 0 ||
        !a.allowed.every((p: unknown) => isOneOf(CATALOG_DATE_PARTS, p))
      ) {
        fail(name, `${at}.allowed`, `must be a non-empty list of ${CATALOG_DATE_PARTS.join(', ')}`);
      }
    }
    // The emitter spreads a variadic argument into the call's argument list, so anything after it could not be told from one
    // more element of it: a variadic argument ends the list.
    if (a.variadic === true && i < args.length - 1) {
      fail(name, `${at}.variadic`, 'a variadic argument must be the last argument');
    }
    if (sawOptional && a.optional !== true && !pairs) {
      fail(name, `${at}.optional`, 'a required argument may not follow an optional one');
    }
    if (a.optional === true) sawOptional = true;
  });
  if (!isOneOf(RETURN_TYPES, e.returns)) fail(name, 'returns', 'must be a value type or INHERIT');
  if (
    !Array.isArray(e.dialects) ||
    e.dialects.length === 0 ||
    !e.dialects.every((d: unknown) => d === 'direct' || d === 'spice')
  ) {
    fail(name, 'dialects', "must be a non-empty list of 'direct' | 'spice'");
  }
  const levels: unknown = e.levels;
  if (levels !== undefined) {
    if (!Array.isArray(levels) || !levels.every((l: unknown) => isOneOf(CATALOG_LEVELS, l))) {
      fail(name, 'levels', `must be a list of ${CATALOG_LEVELS.join(', ')}`);
    }
    if (levels.length === 0) fail(name, 'levels', 'must name at least one level');
    if (e.aggregationClass !== 'lac_w')
      fail(name, 'levels', 'only an lac_w function takes a level');
  }
  if (e.aggregationClass === 'lac_w' && levels === undefined) {
    fail(name, 'levels', 'an lac_w function must list its levels');
  }
  // The levels and the argument that carries one are the same fact written twice: each must have the other.
  const hasLevelArg = args.some((a) => isRecord(a) && a.type === 'LEVEL');
  if (hasLevelArg && levels === undefined) {
    fail(name, 'levels', 'an entry with an argument of type LEVEL must list its levels');
  }
  if (levels !== undefined && !hasLevelArg) {
    fail(name, 'args', 'an entry that lists levels must have an argument of type LEVEL');
  }
  if (e.levelDefault !== undefined) {
    if (!Array.isArray(levels)) {
      fail(name, 'levelDefault', 'only a function that lists levels takes a default level');
    }
    if (e.levelDefault === null) {
      fail(name, 'levelDefault', 'null is not a level: leave levelDefault out');
    }
    if (!levels.includes(e.levelDefault)) {
      fail(name, 'levelDefault', "must be one of the function's levels");
    }
  }
  // A function with a default level may be called without the level, so its level argument is optional; one with no
  // default cannot be, so the level is required (the service refuses a call that leaves it out).
  const levelArg = args.find((a) => isRecord(a) && a.type === 'LEVEL');
  if (isRecord(levelArg)) {
    const index = args.indexOf(levelArg);
    if (e.levelDefault !== undefined && levelArg.optional !== true) {
      fail(
        name,
        `args[${index}].optional`,
        'the level argument must be optional when levelDefault names a default level',
      );
    }
    if (e.levelDefault === undefined && levelArg.optional === true) {
      fail(
        name,
        `args[${index}].optional`,
        'the level argument must be required when the function has no levelDefault',
      );
    }
  }
  if (e.shape !== undefined && e.shape !== 'pairs')
    fail(name, 'shape', "must be absent or 'pairs'");
  if (
    typeof e.doc !== 'string' ||
    !e.doc.startsWith('https://docs.aws.amazon.com/quicksight/latest/user/')
  ) {
    fail(name, 'doc', 'must be a public QuickSight user-guide url');
  }
  if (typeof e.verified !== 'boolean') fail(name, 'verified', 'must be true or false');
  if (e.aliasOf !== undefined) {
    if (typeof e.aliasOf !== 'string' || e.aliasOf === '') {
      fail(name, 'aliasOf', 'must be a function name');
    }
    if (e.aliasOf === name) fail(name, 'aliasOf', 'a function is not an alias of itself');
  }
  if (e.note !== undefined && typeof e.note !== 'string') fail(name, 'note', 'must be a string');
  // Every field has been checked above, so the record has the shape of a FunctionEntry.
  return e as unknown as FunctionEntry;
}

export function loadCatalog(file: string): FunctionEntry[] {
  const raw: unknown = parse(fs.readFileSync(file, 'utf8'));
  if (!isRecord(raw) || !Array.isArray(raw.functions)) {
    throw new CatalogError('functions-source.yaml: top level must be { functions: [...] }');
  }
  const items: readonly unknown[] = raw.functions;
  const entries = items.map((item) => validateEntry(item));
  const names = new Set<string>();
  for (const e of entries) {
    if (names.has(e.name))
      throw new CatalogError(`functions-source.yaml: duplicate function '${e.name}'`);
    names.add(e.name);
  }
  for (const e of entries) {
    if (e.aliasOf && !names.has(e.aliasOf)) {
      throw new CatalogError(
        `functions-source.yaml: '${e.name}' is an alias of unknown '${e.aliasOf}'`,
      );
    }
  }
  return [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
