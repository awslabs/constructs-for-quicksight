// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ARG_KINDS,
  CATALOG_CATEGORIES,
  CATALOG_TYPES,
  CatalogError,
  loadCatalog,
  RETURN_TYPES,
} from '../src/catalog-schema';

const SOURCE = path.join(__dirname, '..', 'functions-source.yaml');
const DOC = 'https://docs.aws.amazon.com/quicksight/latest/user';

describe('functions-source.yaml', () => {
  const entries = loadCatalog(SOURCE);

  it('holds the 128 functions of the public category index', () => {
    expect(entries).toHaveLength(128);
  });

  it.each([
    ['aggregate', 37],
    ['conditional', 8],
    ['date', 10],
    ['numeric', 5],
    ['mathematical', 6],
    ['string', 21],
    ['table calculations', 41],
  ])('category %s has %i entries', (category, count) => {
    expect(entries.filter((e) => e.category === category)).toHaveLength(count);
  });

  it('has a public doc url per entry, named after the function', () => {
    for (const e of entries) {
      expect(e.doc).toBe(`${DOC}/${e.name}-function.html`);
    }
  });

  it('names are unique and sorted', () => {
    const names = entries.map((e) => e.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([...names].sort());
  });

  it('types the first argument of firstValue and lastValue measure_or_dimension, a kind the loader admits', () => {
    expect(ARG_KINDS).toContain('measure_or_dimension');
    for (const name of ['firstValue', 'lastValue']) {
      const entry = entries.find((e) => e.name === name);
      expect(entry?.args[0]).toMatchObject({ name: 'field', kind: 'measure_or_dimension' });
    }
  });

  it('every alias the YAML declares names an existing entry with the same arguments', () => {
    // The two aliases are listed here and compared with the loaded entries, so a loader that drops aliasOf is seen.
    const aliases = entries.filter((x) => x.aliasOf);
    expect(aliases.map((e) => e.name)).toEqual(['percentile', 'percentileOver']);
    expect(aliases.map((e) => e.aliasOf)).toEqual(['percentileDisc', 'percentileDiscOver']);
    for (const e of aliases) {
      const target = entries.find((x) => x.name === e.aliasOf);
      expect(target).toBeDefined();
      expect(e.args).toEqual(target?.args);
      expect(e.returns).toBe(target?.returns);
    }
  });

  it('keeps every alias identical to its target in every field except name, aliasOf, doc, verified and note', () => {
    const OWN = ['name', 'aliasOf', 'doc', 'verified', 'note'];
    const shared = (e: object): Record<string, unknown> =>
      Object.fromEntries(
        Object.entries(e).filter(([key, v]) => !OWN.includes(key) && v !== undefined),
      );
    const aliases = entries.filter((x) => x.aliasOf);
    expect(aliases.map((e) => e.name)).toEqual(['percentile', 'percentileOver']);
    for (const e of aliases) {
      const target = entries.find((x) => x.name === e.aliasOf);
      expect(target).toBeDefined();
      expect(Object.keys(shared(e)).sort()).toEqual(Object.keys(shared(target as object)).sort());
      expect(shared(e)).toEqual(shared(target as object));
    }
  });

  it('marks the page that supplied a shared shape as read, and its alias stub as not', () => {
    const verified = (name: string) => entries.find((e) => e.name === name)?.verified;
    expect(verified('percentileDisc')).toBe(true);
    expect(verified('percentile')).toBe(false);
    expect(verified('percentileDiscOver')).toBe(true);
    expect(verified('percentileOver')).toBe(false);
  });

  it('requires the level of distinctCountOver, which has no default level', () => {
    const e = entries.find((x) => x.name === 'distinctCountOver');
    expect(e?.levels).toEqual(['PRE_FILTER', 'PRE_AGG']);
    expect(e?.levelDefault).toBeUndefined();
    const level = e?.args.find((a) => a.type === 'LEVEL');
    expect(level?.optional).toBeUndefined();
    expect(e?.args.every((a) => a.optional !== true)).toBe(true);
  });

  it('gives concat and coalesce two required arguments and an optional variadic tail', () => {
    for (const name of ['concat', 'coalesce']) {
      const args = entries.find((e) => e.name === name)?.args ?? [];
      expect(args.map((a) => [a.optional ?? false, a.variadic ?? false])).toEqual([
        [false, false],
        [false, false],
        [true, true],
      ]);
    }
  });

  it('records which pages were read: 26 verified, addWorkDays unverified', () => {
    expect(entries.filter((e) => e.verified)).toHaveLength(26);
    expect(entries.find((e) => e.name === 'addWorkDays')?.verified).toBe(false);
  });

  it('round returns DECIMAL', () => {
    expect(entries.find((e) => e.name === 'round')?.returns).toBe('DECIMAL');
  });
});

const ENTRY = {
  name: 'f',
  category: 'string',
  aggregationClass: 'scalar',
  args: [{ name: 'x', kind: 'expression', type: 'STRING' }],
  returns: 'STRING',
  dialects: ['direct', 'spice'],
  doc: `${DOC}/f-function.html`,
  verified: false,
};
const ARG_X = { name: 'x', kind: 'expression', type: 'STRING' };
// A level argument is required unless the function has a default level, which makes it optional.
const ARG_LEVEL = { name: 'level', kind: 'literal', type: 'LEVEL' };
const ARG_LEVEL_OPTIONAL = { ...ARG_LEVEL, optional: true };
const ALL_LEVELS = ['PRE_FILTER', 'PRE_AGG', 'POST_AGG_FILTER'];
const ARG_PERIOD = { name: 'period', kind: 'literal', type: 'DATEPART' };

const catalogOf = (...functions: unknown[]): unknown => ({ functions });
const withEntry = (patch: Record<string, unknown>): unknown => catalogOf({ ...ENTRY, ...patch });
const withArgs = (...args: unknown[]): unknown => withEntry({ args });
const withLevels = (patch: Record<string, unknown>): unknown =>
  withEntry({ aggregationClass: 'lac_w', args: [ARG_X, ARG_LEVEL], levels: ALL_LEVELS, ...patch });
// A function with a default level, whose level argument is optional.
const withDefaultLevel = (patch: Record<string, unknown> = {}): unknown =>
  withLevels({ args: [ARG_X, ARG_LEVEL_OPTIONAL], levelDefault: 'POST_AGG_FILTER', ...patch });

// Each row is a catalog document the loader must refuse, and the part of the message that names
// the entry and the field.
const REFUSALS: [string, unknown, string][] = [
  ['a top level that is not { functions: [...] }', [ENTRY], 'top level must be { functions'],
  [
    'an entry that is null',
    catalogOf(null),
    "entry '<unnamed>', field 'name': an entry must be a mapping",
  ],
  ['a name that is not a string', withEntry({ name: 5 }), "entry '<unnamed>', field 'name'"],
  [
    'a name that is not an identifier',
    withEntry({ name: '1f' }),
    "entry '1f', field 'name': must be an identifier",
  ],
  [
    'an unknown category',
    withEntry({ category: 'table_calculation' }),
    "entry 'f', field 'category'",
  ],
  [
    'an unknown aggregation class',
    withEntry({ aggregationClass: 'level_aware' }),
    "entry 'f', field 'aggregationClass'",
  ],
  ['args that are not a list', withEntry({ args: 'x' }), "entry 'f', field 'args'"],
  ['an argument that is a number', withArgs(5), "entry 'f', field 'args[0]': must be a mapping"],
  [
    'an argument name that is not a string',
    withArgs({ ...ARG_X, name: 1 }),
    "entry 'f', field 'args[0].name'",
  ],
  [
    'a duplicate argument name',
    withArgs(ARG_X, ARG_X),
    "entry 'f', field 'args[1].name': duplicate argument 'x'",
  ],
  [
    'an unknown argument kind',
    withArgs({ ...ARG_X, kind: 'column' }),
    "entry 'f', field 'args[0].kind'",
  ],
  [
    'an unknown argument type',
    withArgs({ ...ARG_X, type: 'TEXT' }),
    "entry 'f', field 'args[0].type'",
  ],
  [
    'an optional flag that is not a boolean',
    withArgs({ ...ARG_X, optional: 'yes' }),
    "entry 'f', field 'args[0].optional'",
  ],
  [
    'a variadic flag that is not a boolean',
    withArgs({ ...ARG_X, variadic: 1 }),
    "entry 'f', field 'args[0].variadic'",
  ],
  [
    'an unknown argument key',
    withArgs({ ...ARG_X, default: 1 }),
    "entry 'f', field 'args[0].default': unknown field",
  ],
  [
    'a required argument after an optional one',
    withArgs({ ...ARG_X, optional: true }, { ...ARG_X, name: 'y' }),
    "entry 'f', field 'args[1].optional'",
  ],
  [
    'a variadic argument followed by a required one',
    withArgs({ ...ARG_X, variadic: true }, { ...ARG_X, name: 'y' }),
    "entry 'f', field 'args[0].variadic': a variadic argument must be the last argument",
  ],
  [
    'a variadic argument followed by an optional one',
    withArgs({ ...ARG_X, variadic: true }, { ...ARG_X, name: 'y', optional: true }),
    "entry 'f', field 'args[0].variadic': a variadic argument must be the last argument",
  ],
  ['a return type that only parameters take', withEntry({ returns: 'LEVEL' }), "field 'returns'"],
  ['a PERIOD return type', withEntry({ returns: 'PERIOD' }), "entry 'f', field 'returns'"],
  ['a DATEPART return type', withEntry({ returns: 'DATEPART' }), "entry 'f', field 'returns'"],
  [
    'a COMPARISON_MODE return type',
    withEntry({ returns: 'COMPARISON_MODE' }),
    "entry 'f', field 'returns'",
  ],
  ['no dialects', withEntry({ dialects: [] }), "entry 'f', field 'dialects'"],
  [
    'dialects that are not a list',
    withEntry({ dialects: 'direct' }),
    "entry 'f', field 'dialects'",
  ],
  [
    'a dialect that does not exist',
    withEntry({ dialects: ['direct', 'athena'] }),
    "entry 'f', field 'dialects'",
  ],
  [
    'levels on a scalar function',
    withEntry({ levels: ALL_LEVELS }),
    "entry 'f', field 'levels': only an lac_w function takes a level",
  ],
  [
    'an lac_w function without levels',
    withEntry({ aggregationClass: 'lac_w' }),
    "entry 'f', field 'levels': an lac_w function must list its levels",
  ],
  [
    'a level that does not exist',
    withLevels({ levels: ['PRE_FILTER', 'POST_FILTER'] }),
    "entry 'f', field 'levels': must be a list of",
  ],
  [
    'levels that are not a list',
    withLevels({ levels: 'PRE_AGG' }),
    "entry 'f', field 'levels': must be a list of",
  ],
  [
    'an empty list of levels',
    withLevels({ levels: [] }),
    "entry 'f', field 'levels': must name at least one level",
  ],
  [
    'a LEVEL argument without levels',
    withEntry({ args: [ARG_X, ARG_LEVEL] }),
    "entry 'f', field 'levels': an entry with an argument of type LEVEL must list its levels",
  ],
  [
    'levels without a LEVEL argument',
    withEntry({ aggregationClass: 'lac_w', levels: ALL_LEVELS }),
    "entry 'f', field 'args': an entry that lists levels must have an argument of type LEVEL",
  ],
  [
    'a default level outside the levels',
    withDefaultLevel({ levels: ['PRE_FILTER', 'PRE_AGG'] }),
    "entry 'f', field 'levelDefault'",
  ],
  [
    'a null default level: the field is left out instead',
    withLevels({ levelDefault: null }),
    "entry 'f', field 'levelDefault': null is not a level: leave levelDefault out",
  ],
  [
    'an optional level argument on a function with no default level',
    withLevels({ args: [ARG_X, ARG_LEVEL_OPTIONAL] }),
    "entry 'f', field 'args[1].optional': the level argument must be required when the function has no levelDefault",
  ],
  [
    'a required level argument on a function with a default level',
    withLevels({ levelDefault: 'POST_AGG_FILTER' }),
    "entry 'f', field 'args[1].optional': the level argument must be optional when levelDefault names a default level",
  ],
  [
    'an allowed list on an argument that is not a date part',
    withArgs({ ...ARG_X, allowed: ['YYYY'] }),
    "entry 'f', field 'args[0].allowed': only an argument of type DATEPART takes an allowed list",
  ],
  [
    'an allowed list with a value outside the date parts',
    withArgs({ ...ARG_PERIOD, allowed: ['YYYY', 'WEEK'] }),
    "entry 'f', field 'args[0].allowed': must be a non-empty list of YYYY, Q, MM, DD, WD, WK, HH, MI, SS, MS",
  ],
  [
    'an empty allowed list',
    withArgs({ ...ARG_PERIOD, allowed: [] }),
    "entry 'f', field 'args[0].allowed'",
  ],
  [
    'an allowed list that is not a list',
    withArgs({ ...ARG_PERIOD, allowed: 'YYYY' }),
    "entry 'f', field 'args[0].allowed'",
  ],
  [
    'a default level on a function with no levels',
    withEntry({ levelDefault: null }),
    "entry 'f', field 'levelDefault'",
  ],
  ['a shape other than pairs', withEntry({ shape: 'triples' }), "entry 'f', field 'shape'"],
  [
    'a doc that is not a public user-guide url',
    withEntry({ doc: 'https://example.com/f' }),
    "entry 'f', field 'doc'",
  ],
  [
    'a verified flag that is not a boolean',
    withEntry({ verified: 'yes' }),
    "entry 'f', field 'verified'",
  ],
  [
    'a doc that is not a string',
    withEntry({ doc: 7 }),
    "entry 'f', field 'doc': must be a public QuickSight user-guide url",
  ],
  ['an aliasOf that is not a string', withEntry({ aliasOf: 3 }), "entry 'f', field 'aliasOf'"],
  [
    'an empty aliasOf',
    withEntry({ aliasOf: '' }),
    "entry 'f', field 'aliasOf': must be a function name",
  ],
  [
    'an alias of itself',
    withEntry({ aliasOf: 'f' }),
    "entry 'f', field 'aliasOf': a function is not an alias of itself",
  ],
  [
    'a name that ends in a character an identifier cannot hold',
    withEntry({ name: 'f-x' }),
    "entry 'f-x', field 'name': must be an identifier",
  ],
  ['a note that is not a string', withEntry({ note: 3 }), "entry 'f', field 'note'"],
  [
    'an unknown entry key',
    withEntry({ shapes: 'pairs' }),
    "entry 'f', field 'shapes': unknown field",
  ],
  ['a duplicate function name', catalogOf(ENTRY, ENTRY), "duplicate function 'f'"],
  [
    'an alias of an unknown function',
    withEntry({ aliasOf: 'g' }),
    "'f' is an alias of unknown 'g'",
  ],
];

describe('loadCatalog refusals', () => {
  let dir: string;
  let seq = 0;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-catalog-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // JSON is a YAML document, and JSON.stringify drops the keys a row leaves undefined.
  const write = (doc: unknown): string => {
    const file = path.join(dir, `catalog-${seq++}.yaml`);
    fs.writeFileSync(file, JSON.stringify(doc));
    return file;
  };

  it('accepts the documents the table below is built from', () => {
    const variadicTail = { ...ARG_X, name: 'rest', variadic: true, optional: true };
    for (const doc of [
      withEntry({}),
      withDefaultLevel(),
      withLevels({}),
      withArgs({ ...ARG_PERIOD, allowed: ['YYYY', 'WD'] }),
      withArgs(ARG_X, { ...ARG_X, name: 'y' }, variadicTail),
      withArgs({ ...ARG_X, variadic: true }),
    ]) {
      expect(loadCatalog(write(doc))).toHaveLength(1);
    }
  });

  it('accepts every declared category, kind, type and return type, and refuses a value outside each set', () => {
    const accepted = (doc: unknown): number => loadCatalog(write(doc)).length;
    for (const category of CATALOG_CATEGORIES) expect(accepted(withEntry({ category }))).toBe(1);
    for (const kind of ARG_KINDS) expect(accepted(withArgs({ ...ARG_X, kind }))).toBe(1);
    for (const type of CATALOG_TYPES.filter((t) => t !== 'LEVEL')) {
      expect(accepted(withArgs({ ...ARG_X, type }))).toBe(1);
    }
    for (const returns of RETURN_TYPES) expect(accepted(withEntry({ returns }))).toBe(1);
    expect(RETURN_TYPES).not.toContain('LEVEL');
    expect(() => loadCatalog(write(withEntry({ category: 'planted' })))).toThrow(CatalogError);
    expect(() => loadCatalog(write(withArgs({ ...ARG_X, kind: 'planted' })))).toThrow(CatalogError);
    expect(() => loadCatalog(write(withArgs({ ...ARG_X, type: 'planted' })))).toThrow(CatalogError);
    expect(() => loadCatalog(write(withEntry({ returns: 'planted' })))).toThrow(CatalogError);
  });

  it.each(REFUSALS)('refuses %s', (_label, doc, message) => {
    const file = write(doc);
    expect(() => loadCatalog(file)).toThrow(CatalogError);
    expect(() => loadCatalog(file)).toThrow(message);
  });
});
