// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpressionError } from '../../src/errors';
import {
  ArgKind,
  Call,
  ComparisonMode,
  DatePart,
  Field,
  Fn,
  FunctionCatalog,
  Level,
  Lit,
  LitList,
  Param,
  Period,
  SortDirection,
  SortKey,
} from '../../src/expr';
import type { FunctionSpec } from '../../src/expr';

/**
 * The number of functions the public category index lists, its two alias spellings included. A
 * catalog that gains or loses a function fails here until this number is changed on purpose.
 */
const DOCUMENTED_COUNT = 128;

/** The index's seven category names; it spells the table-calculation category with a space. */
const CATEGORIES = [
  'aggregate',
  'conditional',
  'date',
  'numeric',
  'mathematical',
  'string',
  'table calculations',
];

/**
 * The catalog names whose builder has another name: a copy of METHOD_RENAMES in
 * packages/schema-gen/src/emit-fn-class.ts. A Map, so a catalog name such as toString reads no
 * Object.prototype member. A rename added or dropped there and not here fails the own-builder rows.
 */
const METHOD_RENAMES: ReadonlyMap<string, string> = new Map([
  ['switch', 'switchCase'],
  ['in', 'inList'],
  ['var', 'variance'],
  ['distinct_count', 'distinctCount'],
  ['distinct_countIf', 'distinctCountIf'],
  ['toString', 'toStr'],
]);

function builderName(spec: FunctionSpec): string {
  return METHOD_RENAMES.get(spec.name) ?? spec.name;
}

/** Fn's own static names, the class's own length, name and prototype aside. */
const OWN_STATICS = Object.getOwnPropertyNames(Fn).filter(
  (n) => !['length', 'name', 'prototype'].includes(n),
);
const statics = Fn as unknown as Record<string, unknown>;

/**
 * The builder of a catalog entry, read as an OWN static: every class inherits
 * Function.prototype.toString, so a plain property read finds a function for a name Fn has no
 * builder for.
 */
function builderOf(spec: FunctionSpec): (...args: unknown[]) => Call {
  const name = builderName(spec);
  const builder = OWN_STATICS.includes(name) ? statics[name] : undefined;
  if (typeof builder !== 'function') {
    throw new Error(`Fn has no own static builder '${name}' for '${spec.name}'`);
  }
  return builder as (...args: unknown[]) => Call;
}

/** One sample argument: the value passed, the text it renders to, the Call arguments it becomes. */
interface Sample {
  readonly value: unknown;
  readonly text: string;
  readonly count: number;
}

function literal(spec: FunctionSpec, argType: string): Sample {
  if (argType === 'LEVEL') return { value: Level.PRE_AGG, text: 'PRE_AGG', count: 1 };
  if (argType === 'PERIOD') return { value: Period.MONTH, text: 'MONTH', count: 1 };
  if (argType === 'DATEPART') return { value: DatePart.MM, text: "'MM'", count: 1 };
  if (argType === 'COMPARISON_MODE') {
    return { value: ComparisonMode.CASE_INSENSITIVE, text: 'CASE_INSENSITIVE', count: 1 };
  }
  if (argType === 'INTEGER' || argType === 'NUMERIC') {
    return { value: Lit.numValue(1), text: '1', count: 1 };
  }
  if (spec.name === 'in' || spec.name === 'notIn') {
    return { value: new LitList([Lit.strValue('x')]), text: "['x']", count: 1 };
  }
  return { value: Lit.strValue('x'), text: "'x'", count: 1 };
}

/** One well-typed argument per catalog argument. */
function sample(spec: FunctionSpec, index: number): Sample {
  const a = spec.args[index];
  if (a.variadic) return { value: [new Field('a'), new Field('b')], text: '{a}, {b}', count: 2 };
  switch (a.kind) {
    case ArgKind.FIELD_LIST:
      return { value: [new Field('Region')], text: '[{Region}]', count: 1 };
    case ArgKind.SORT_LIST:
      return {
        value: [new SortKey(new Field('Order Date'), SortDirection.ASC)],
        text: '[{Order Date} ASC]',
        count: 1,
      };
    case ArgKind.PARAMETER:
      return { value: new Param('Year'), text: '${Year}', count: 1 };
    case ArgKind.LITERAL:
      return literal(spec, a.argType);
    case ArgKind.MEASURE:
    case ArgKind.DIMENSION:
    case ArgKind.MEASURE_OR_DIMENSION:
    case ArgKind.EXPRESSION:
    case ArgKind.CONDITION:
    case ArgKind.DATETIME:
      return { value: new Field('Units'), text: '{Units}', count: 1 };
    default:
      throw new Error(`no sample for argument kind '${String(a.kind)}' of '${spec.name}'`);
  }
}

/**
 * The required arguments' samples; they come first, since the catalog loader refuses a required
 * argument after an optional one.
 */
function requiredSamples(spec: FunctionSpec): Sample[] {
  return spec.args.flatMap((a, i) => (a.optional ? [] : [sample(spec, i)]));
}

function callText(spec: FunctionSpec, parts: readonly string[]): string {
  return `${spec.name}(${parts.join(', ')})`;
}

/** The entry built with every argument given, with the text and argument count it must have. */
function fullCall(spec: FunctionSpec): { call: Call; text: string; count: number } {
  if (spec.name === 'ifelse') {
    const call = Fn.ifelse([{ condition: new Field('c'), value: new Field('v') }], new Field('o'));
    return { call, text: 'ifelse({c}, {v}, {o})', count: 3 };
  }
  if (spec.name === 'switch') {
    const cases = [{ match: Lit.strValue('l'), value: new Field('r') }];
    const call = Fn.switchCase(new Field('c'), cases, new Field('o'));
    return { call, text: "switch({c}, 'l', {r}, {o})", count: 4 };
  }
  const parts = spec.args.map((_, i) => sample(spec, i));
  return {
    call: builderOf(spec)(...parts.map((p) => p.value)),
    text: callText(
      spec,
      parts.map((p) => p.text),
    ),
    count: parts.reduce((n, p) => n + p.count, 0),
  };
}

const SPECS = Object.values(FunctionCatalog.FUNCTIONS);
const ROWS = SPECS.map((s) => [s.name, s] as [string, FunctionSpec]);
const PAIR_SHAPED = ['ifelse', 'switch'];
const OPTIONAL_ROWS = ROWS.filter(
  ([, s]) => !PAIR_SHAPED.includes(s.name) && s.args.some((a) => a.optional),
);
/**
 * The entries whose last two arguments are optional: a partition list and a level, or a period
 * and an offset.
 */
const TWO_OPTIONAL = ROWS.filter(([, s]) => s.args.filter((a) => a.optional).length === 2);
const LIST_FIRST = TWO_OPTIONAL.filter(
  ([, s]) => s.args[s.args.length - 2].kind === ArgKind.FIELD_LIST,
);
const PERIOD_FIRST = TWO_OPTIONAL.filter(
  ([, s]) => s.args[s.args.length - 2].kind !== ArgKind.FIELD_LIST,
);

describe('catalog completeness', () => {
  it('holds the documented count, and functions.json and the YAML name the same functions', () => {
    expect(SPECS).toHaveLength(DOCUMENTED_COUNT);
    expect(Object.entries(FunctionCatalog.FUNCTIONS).filter(([key, s]) => key !== s.name)).toEqual(
      [],
    );
    // Read by path, not imported: tsconfig.dev.json's rootDir is this package.
    const yaml = readFileSync(
      join(__dirname, '..', '..', '..', 'schema-gen', 'functions-source.yaml'),
      'utf8',
    );
    const names = [...yaml.matchAll(/^ {2}- name: (\S+)$/gm)].map((m) => m[1]);
    expect(names).toHaveLength(DOCUMENTED_COUNT);
    expect([...names].sort()).toEqual(SPECS.map((s) => s.name).sort());
  });

  it('names a builder after its catalog entry or its rename, toString included', () => {
    const renamed = [...METHOD_RENAMES.keys()].map((n) => builderName(FunctionCatalog.spec(n)));
    expect(renamed).toEqual([
      'switchCase',
      'inList',
      'variance',
      'distinctCount',
      'distinctCountIf',
      'toStr',
    ]);
    expect(builderName(FunctionCatalog.spec('toString'))).toBe('toStr');
    expect(new Set(SPECS.map(builderName)).size).toBe(DOCUMENTED_COUNT);
  });

  it('every catalog entry has an own static builder on Fn', () => {
    const missing = SPECS.filter((s) => !OWN_STATICS.includes(builderName(s))).map((s) => s.name);
    expect(missing).toEqual([]);
  });

  it('every own static on Fn builds a catalog entry: a function not in the catalog cannot be built', () => {
    const names = new Set(SPECS.map(builderName));
    expect(OWN_STATICS.filter((n) => typeof statics[n] !== 'function')).toEqual([]);
    expect(OWN_STATICS.filter((n) => !names.has(n))).toEqual([]);
    expect(OWN_STATICS).toHaveLength(DOCUMENTED_COUNT);
  });

  it.each(ROWS)('%s builds a Call of its own spec, carrying every argument', (name, spec) => {
    const { call, text, count } = fullCall(spec);
    expect(call).toBeInstanceOf(Call);
    expect(call._entry).toEqual(FunctionCatalog.spec(name));
    expect(call.args).toHaveLength(count);
    expect(call.render()).toBe(text);
  });

  it.each(OPTIONAL_ROWS)('%s builds with its optional arguments omitted', (_n, spec) => {
    const required = requiredSamples(spec);
    const call = builderOf(spec)(...required.map((p) => p.value));
    expect(call.args).toHaveLength(required.reduce((n, p) => n + p.count, 0));
    expect(call.render()).toBe(
      callText(
        spec,
        required.map((p) => p.text),
      ),
    );
  });

  it('applies the positional rule to 15 partition-list builders and 3 period builders', () => {
    expect(LIST_FIRST.map(([n]) => n)).toEqual([
      'avgOver',
      'countOver',
      'denseRank',
      'maxOver',
      'minOver',
      'percentileContOver',
      'percentileDiscOver',
      'percentileOver',
      'percentileRank',
      'rank',
      'stdevOver',
      'stdevpOver',
      'sumOver',
      'varOver',
      'varpOver',
    ]);
    expect(PERIOD_FIRST.map(([n]) => n)).toEqual([
      'periodOverPeriodDifference',
      'periodOverPeriodLastValue',
      'periodOverPeriodPercentDifference',
    ]);
  });

  it.each(LIST_FIRST)(
    '%s writes an omitted partition list as [] before a given level',
    (_n, spec) => {
      const required = requiredSamples(spec);
      const level = sample(spec, spec.args.length - 1);
      const call = builderOf(spec)(...required.map((p) => p.value), undefined, level.value);
      expect(call.render()).toBe(
        callText(spec, [...required.map((p) => p.text), '[]', level.text]),
      );
    },
  );

  it.each(PERIOD_FIRST)(
    '%s refuses a later argument given without the earlier one',
    (name, spec) => {
      const [first, later] = spec.args.slice(-2);
      const required = requiredSamples(spec);
      const given = sample(spec, spec.args.length - 1);
      const build = () => builderOf(spec)(...required.map((p) => p.value), undefined, given.value);
      expect(build).toThrow(ExpressionError);
      expect(build).toThrow(
        new Error(
          `Function '${name}' takes ${later.name} only after ${first.name}: its arguments are positional`,
        ),
      );
    },
  );

  it('refuses an ifelse with no branch and a switch with no case, by the one arity rule', () => {
    const ifelse = () => Fn.ifelse([], new Field('o'));
    expect(ifelse).toThrow(ExpressionError);
    expect(ifelse).toThrow(
      new Error("Function 'ifelse' expects an odd number of arguments, at least 3, but got 1"),
    );
    const switchCase = () => Fn.switchCase(new Field('c'), [], new Field('o'));
    expect(switchCase).toThrow(ExpressionError);
    expect(switchCase).toThrow(
      new Error("Function 'switch' expects an even number of arguments, at least 4, but got 2"),
    );
  });

  it('every entry carries its public doc url, a verified flag and one of the index categories', () => {
    for (const s of SPECS) {
      expect(s.doc).toBe(
        `https://docs.aws.amazon.com/quicksight/latest/user/${s.name}-function.html`,
      );
      expect(typeof s.verified).toBe('boolean');
      expect(CATEGORIES).toContain(s.category);
    }
    expect(new Set(SPECS.map((s) => s.category)).size).toBe(CATEGORIES.length);
  });
});
