// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { UnknownFunctionError } from '../errors';
import type { ArgKind, DatePart, Level } from './enums';
import catalogJson from './functions.json';

/**
 * The catalog's aggregation class of a function, the type of the optional FunctionSpec.aggregationClass member. Declared
 * here, beside FunctionSpec, and public, because a jsii struct member cannot be typed by an unexported enum. The values are
 * the catalog's own spellings, in the catalog's order.
 */
export enum AggregationClass {
  SCALAR = 'scalar',
  AGGREGATE = 'aggregate',
  CONDITIONAL_AGGREGATE = 'conditional_aggregate',
  LAC_A = 'lac_a',
  LAC_W = 'lac_w',
  TABLE_CALCULATION = 'table_calculation',
}

/** One argument of a documented function. The JSON key `type` is the member `argType`: `type` is a Go reserved word (JSII5018). */
export interface FunctionArgSpec {
  readonly name: string;
  readonly kind: ArgKind;
  readonly argType: string;
  readonly variadic?: boolean;
  readonly optional?: boolean;
}

/**
 * One documented function: seven required members and three optional ones, each ABSENT for a function that has none, never
 * null. aggregationClass tells sumOver from runningSum, sum and sumIf; levels and levelDefault are the Level values an lac_w
 * function accepts and the one it defaults to (distinctCountOver has levels and no default). The catalog's shape and aliasOf
 * are not members; shape is read into the module-internal PAIRS below.
 */
export interface FunctionSpec {
  readonly name: string;
  readonly category: string;
  readonly args: FunctionArgSpec[];
  readonly returns: string;
  readonly dialects: string[];
  readonly doc: string;
  readonly verified: boolean;
  readonly aggregationClass?: AggregationClass;
  readonly levels?: Level[];
  readonly levelDefault?: Level;
}

/** The shape of one functions.json record: the members above, with the argument key `type`, and the catalog-only fields. */
interface CatalogRecord {
  readonly name: string;
  readonly category: string;
  readonly returns: string;
  readonly dialects: string[];
  readonly doc: string;
  readonly verified: boolean;
  readonly args: {
    readonly name: string;
    readonly kind: ArgKind;
    readonly type: string;
    readonly variadic?: boolean;
    readonly optional?: boolean;
    readonly allowed?: DatePart[];
  }[];
  readonly aggregationClass: AggregationClass;
  readonly shape?: 'pairs';
  readonly levels?: Level[];
  readonly levelDefault?: Level;
  readonly aliasOf?: string;
  readonly note?: string;
}
const RECORDS = catalogJson as unknown as CatalogRecord[];

/** One record projected onto FunctionSpec and frozen, its arrays and argument objects included, so no reader edits the catalog. */
function project(r: CatalogRecord): FunctionSpec {
  const spec: FunctionSpec = {
    name: r.name,
    category: r.category,
    returns: r.returns,
    dialects: [...r.dialects],
    doc: r.doc,
    verified: r.verified,
    // `allowed` is read through allowedOf below, not carried on the struct: FunctionArgSpec has no such member.
    args: r.args.map((a) => ({
      name: a.name,
      kind: a.kind,
      ...(a.optional !== undefined ? { optional: a.optional } : {}),
      ...(a.variadic !== undefined ? { variadic: a.variadic } : {}),
      argType: a.type,
    })),
    aggregationClass: r.aggregationClass,
    ...(r.levels !== undefined ? { levels: [...r.levels] } : {}),
    ...(r.levelDefault !== undefined ? { levelDefault: r.levelDefault } : {}),
  };
  for (const a of spec.args) Object.freeze(a);
  Object.freeze(spec.args);
  Object.freeze(spec.dialects);
  if (spec.levels !== undefined) Object.freeze(spec.levels);
  return Object.freeze(spec);
}

/**
 * Every function by catalog name, case preserved, in a Map, so a lookup by text never reaches an Object.prototype member. The
 * entries are frozen; the Maps (this one and BY_LOWER) are ordinary and protected only by being private to this module. No
 * value a jsii consumer can read is one of these entries.
 */
const ENTRIES = new Map<string, FunctionSpec>(RECORDS.map((r) => [r.name, project(r)]));

/**
 * A function name folded to lower case by ASCII letters only. String.prototype.toLowerCase also folds the Kelvin sign to k, so a
 * look-alike name would otherwise resolve to a catalog function.
 */
const asciiLower = (name: string): string => name.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The case-insensitive index spec() reads. A Map, so no key is inherited. */
const BY_LOWER = new Map<string, FunctionSpec>(
  [...ENTRIES].map(([name, entry]) => [asciiLower(name), entry]),
);

/** @internal A fresh, unfrozen copy of one entry, its arrays and argument objects included: the shape a jsii consumer can read. */
export function copyOf(entry: FunctionSpec): FunctionSpec {
  return {
    name: entry.name,
    category: entry.category,
    returns: entry.returns,
    dialects: [...entry.dialects],
    doc: entry.doc,
    verified: entry.verified,
    args: entry.args.map((a) => ({ ...a })),
    ...(entry.aggregationClass !== undefined ? { aggregationClass: entry.aggregationClass } : {}),
    ...(entry.levels !== undefined ? { levels: [...entry.levels] } : {}),
    ...(entry.levelDefault !== undefined ? { levelDefault: entry.levelDefault } : {}),
  };
}

/** The documented function catalog, as statics: jsii carries no module-level constant or function. */
export class FunctionCatalog {
  /**
   * Every documented function, keyed by its catalog name (case preserved), for enumeration only. A name lookup uses has() or
   * spec(), never an index into this object (an ordinary object answers `valueOf` and `constructor` with inherited members).
   * Each value is its functions.json record projected onto FunctionSpec: the seven members, then the three optional ones only
   * where the record has them. The object is ordinary and unfrozen, built once, from copies: changing it changes nothing the
   * catalog answers, since has(), spec() and Call read the catalog's own entries.
   */
  public static readonly FUNCTIONS: { [name: string]: FunctionSpec } = Object.fromEntries(
    [...ENTRIES].map(([name, entry]) => [name, copyOf(entry)]),
  );

  /**
   * Whether `name` is exactly a catalog function name (case matters, unlike spec()). False for every other text, an
   * Object.prototype member name such as `valueOf` or `constructor` included.
   */
  public static has(name: string): boolean {
    return ENTRIES.has(name);
  }

  /**
   * Case-insensitive lookup, as the service reads function names. Returns a new, unfrozen copy on every call. Refuses an
   * unknown name with the caller's node path.
   */
  public static spec(name: string, path: string = '$'): FunctionSpec {
    const found = BY_LOWER.get(asciiLower(name));
    if (found === undefined)
      throw new UnknownFunctionError(`Function '${name}' is not supported`, path);
    return copyOf(found);
  }

  /**
   * @internal The catalog's own frozen entry for an exact catalog name, for the generated Fn builders: it is not the
   * FUNCTIONS view, so a consumer's edit of that view never reaches what a builder builds. Not part of the jsii surface.
   */
  public static _entry(name: string): FunctionSpec {
    const found = ENTRIES.get(name);
    if (found === undefined) throw new UnknownFunctionError(`Function '${name}' is not supported`);
    return found;
  }

  private constructor() {}
}

// Module-internal helpers, imported by nodes.ts and the type checker and validator modules, never re-exported from the
// package (index.ts lists catalog.ts's exports by name). PAIRS carries the one catalog field FunctionSpec does not (shape);
// aggregationClassOf and levelsOf are thin readers of the struct's optional members, kept so their callers share one call shape.

/** @internal The catalog's own entry for an exact catalog name (frozen, never handed to a caller), or undefined for every other text. */
export function entryOf(name: string): FunctionSpec | undefined {
  return ENTRIES.get(name);
}

/**
 * The catalog's aggregation class of a function: scalar, aggregate, conditional_aggregate, lac_a, lac_w or table_calculation
 * (every catalog entry has one). A reader holding a Call passes `call._entry`, not `call.spec`, which copies on every read.
 */
export function aggregationClassOf(spec: FunctionSpec): AggregationClass {
  return spec.aggregationClass!;
}

/**
 * @internal The date parts one DATEPART argument of a function accepts, when the catalog lists them (undefined when it lists
 * none). Read from the catalog's records, because FunctionArgSpec has no member for it.
 */
export function allowedOf(functionName: string, argName: string): readonly DatePart[] | undefined {
  return RECORDS.find((r) => r.name === functionName)?.args.find((a) => a.name === argName)
    ?.allowed;
}

/** The functions whose arguments are (a, b) pairs plus one trailing argument: ifelse and switch (the catalog's `shape: pairs`, not a struct member). */
export const PAIRS: ReadonlySet<string> = new Set(
  RECORDS.filter((r) => r.shape === 'pairs').map((r) => r.name),
);

/**
 * An lac_w function's accepted levels and its default (undefined when the page gives none, as for distinctCountOver);
 * undefined for every other function. A reader holding a Call passes `call._entry`, not `call.spec`.
 */
export function levelsOf(
  spec: FunctionSpec,
): { readonly levels: string[]; readonly levelDefault?: string } | undefined {
  return spec.levels ? { levels: spec.levels, levelDefault: spec.levelDefault } : undefined;
}

/** (min, max) argument count; max is Infinity for a variadic function. For the PAIRS functions the count rule is in Call. A tuple has no jsii type. */
export function arity(spec: FunctionSpec): [number, number] {
  const min = spec.args.filter((a) => !a.optional).length;
  const max = spec.args.some((a) => a.variadic) ? Infinity : spec.args.length;
  return [min, max];
}
