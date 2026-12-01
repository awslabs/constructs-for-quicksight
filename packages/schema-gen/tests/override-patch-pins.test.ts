// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { PATTERN_FLAGS } from '../src/generate-model';
import { loadDocuments, LoadResult, loadSchemas, Overrides } from '../src/load';
import { QUICKSIGHT_TYPES, RegistrySchema, SchemaNode } from '../src/types';

// A `patch` of overrides.json replaces a value that a registry schema states. The loader refuses a patch that names nothing (a stale
// key pattern, a member the resource lacks), but it never reads the value the patch replaces, so a refresh that changes that value
// is hidden by the patch: the generated output stays the same, `generate --check` passes and the measured line does not move. Each
// leaf of the committed patch therefore has a pin here: the value the schema states, and a test of why the patch is still needed.
// A refresh that changes the value fails its pin until the patch is reviewed, a leaf with no pin fails the coverage row, and a pin
// whose leaf is gone fails it too. Where a pin reads its value is not written beside the pin: it is derived from the leaf the way the
// loader reads the patch (`locationsOf`), so a pin copied with only its leaf changed reads the schemas of the new leaf and fails
// against the value it kept. A patch names a definition by the name the loader generates for it, which is not the schema's name for
// a definition the loader renamed (`SpaceResourceItem` for the schema's `SpaceResource`, `TopicV2DataSetReference` for the
// `DataSetReference` of TopicV2 alone), so the place of such a pin is read through the loader's own record of the rename. A row
// marked (control) checks a premise the other rows rest on.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');

/** The path of a value in a patch or in a schema, one key to an item. */
type Leaf = readonly string[];

interface Pin {
  /** The leaf of the committed patch the pin is for. */
  readonly leaf: Leaf;
  /** The value every schema that states what the leaf replaces states there, wherever `locationsOf` finds it. */
  readonly upstream: unknown;
  /** What `needed` tests, in words: why the patch is there. */
  readonly why: string;
  /** Whether the patch is still needed, given the value the schema states and the value the patch states. */
  readonly needed: (upstream: unknown, patched: unknown) => boolean;
}

/** Whether `pattern` is a pattern the validators can use: they compile every pattern with the flags the generator names. */
const compiles = (pattern: unknown): boolean => {
  if (typeof pattern !== 'string') return false;
  try {
    return new RegExp(pattern, PATTERN_FLAGS) instanceof RegExp;
  } catch {
    return false;
  }
};

/** One pin for each leaf of the committed patch. */
const PINS: readonly Pin[] = [
  {
    leaf: ['ActionConnectorResource', 'Name', 'pattern'],
    upstream: '^[A-Za-z0-9](?:[\\w- ]*[A-Za-z0-9])?$',
    why: 'the pattern of the schema is refused by the flag the validators compile with, and the patched one is not',
    needed: (upstream, patched) => !compiles(upstream) && compiles(patched),
  },
];

const label = (leaf: Leaf): string => leaf.join('.');

/** The leaves of `value`: the path to every value that is not a plain object, an array and a scalar included. */
function leavesOf(value: unknown, prefix: Leaf = []): Leaf[] {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([key, below]) => leavesOf(below, [...prefix, key]));
  }
  return prefix.length === 0 ? [] : [prefix];
}

/** The value at `at` below `root`, or undefined when a key on the way is missing. */
function valueAt(root: unknown, at: Leaf): unknown {
  let node = root;
  for (const key of at) {
    if (
      node === null ||
      typeof node !== 'object' ||
      !Object.prototype.hasOwnProperty.call(node, key)
    ) {
      return undefined;
    }
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** The leaves of `patch` that no pin names, and the pins whose leaf `patch` no longer has, each by its label. */
function uncovered(
  patch: unknown,
  pins: readonly { readonly leaf: Leaf }[],
): { unpinned: string[]; stale: string[] } {
  const key = (leaf: Leaf): string => JSON.stringify(leaf);
  const leaves = leavesOf(patch);
  const pinned = new Set(pins.map((p) => key(p.leaf)));
  const present = new Set(leaves.map(key));
  return {
    unpinned: leaves.filter((l) => !pinned.has(key(l))).map(label),
    stale: pins.filter((p) => !present.has(key(p.leaf))).map((p) => label(p.leaf)),
  };
}

/** A registry schema the generator loads: its file, the resource it belongs to, and its document. */
interface SchemaFile {
  readonly file: string;
  readonly short: string;
  readonly document: unknown;
}

/** A place in a schema where the value a patch replaces is stated. */
interface Place {
  readonly schema: SchemaFile;
  readonly at: Leaf;
}

/**
 * What the loader says of the definitions it generates under another name: the short names of the resources that hold each
 * definition, by the generated name (`sources`), and the two kinds of rename, the root-struct rule's (`renamed`, schema name ->
 * generated name, for every resource) and overrides.json `rename.definitions` (`definitionRenames`, for one resource).
 */
type Renames = Pick<LoadResult, 'sources' | 'renamed' | 'definitionRenames'>;

/**
 * The name the schema of the resource `short` gives the definition that the loader generates as `generated`: the name an entry of
 * `rename.definitions` for that resource replaces, else the name the root-struct rule replaces, else `generated` itself. The entries
 * come first, as they do where the loader maps the name of a variant back from its generated name.
 */
function schemaNameOf(generated: string, short: string, loaded: Renames): string {
  const entry = loaded.definitionRenames.find(
    (r) => r.short === short && r.generated === generated,
  );
  if (entry !== undefined) return entry.schemaName;
  for (const [schemaName, name] of loaded.renamed) {
    if (name === generated) return schemaName;
  }
  return generated;
}

/**
 * Where the schemas state the value the patch at `leaf` replaces, read the way the loader reads the patch: a first key
 * `<Short>Resource` is a patch to the properties of that one resource, so the place is that resource's schema at `properties/<rest>`,
 * even when some schema holds a definition of that name; any other first key names a definition by the name the loader generates
 * for it, so the places are the schemas of the resources that hold that definition (`loaded.sources`), each at
 * `definitions/<the name that schema gives it>/<rest>`. That name is the generated name unless the loader renamed the definition.
 * A resource that overrides.json names a definition apart for (the `DataSetReference` of TopicV2, beside the one of Analysis,
 * Dashboard and Template) holds the generated name alone, so a pin on the plain name does not read its raw definition. A leaf whose
 * first key is neither has no place.
 */
function locationsOf(leaf: Leaf, files: readonly SchemaFile[], loaded: Renames): Place[] {
  const [owner, ...rest] = leaf;
  if (owner === undefined) return [];
  const resource = files.find((f) => `${f.short}Resource` === owner);
  if (resource !== undefined) return [{ schema: resource, at: ['properties', ...rest] }];
  return (loaded.sources.get(owner) ?? []).map((short) => {
    const schema = files.find((f) => f.short === short);
    if (schema === undefined)
      throw new Error(`the loader holds ${owner} for ${short}, which has no schema file`);
    return { schema, at: ['definitions', schemaNameOf(owner, short, loaded), ...rest] };
  });
}

/** The places of a pin where the schema does not state the pin's value, each by file, path and what the schema states there. */
function misplaced(
  pin: { readonly leaf: Leaf; readonly upstream: unknown },
  files: readonly SchemaFile[],
  loaded: Renames,
): string[] {
  return locationsOf(pin.leaf, files, loaded).flatMap(({ schema, at }) => {
    const stated = valueAt(schema.document, at);
    return isDeepStrictEqual(stated, pin.upstream)
      ? []
      : [`${schema.file} ${at.join('/')}: states ${JSON.stringify(stated)}`];
  });
}

const read = (...parts: string[]): unknown =>
  JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));

/** The schemas the generator loads, read when a row first needs them. */
let schemas: SchemaFile[] | undefined;
const schemaFiles = (): SchemaFile[] =>
  (schemas ??= QUICKSIGHT_TYPES.map((t) => ({
    file: t.file,
    short: t.short,
    document: read(SCHEMAS, t.file),
  })));

/**
 * What the loader makes of the committed schemas and of overrides.json without its `patch`, read when a row first needs it. Who holds
 * each definition and which are generated under another name follow from the schemas, the `rename` table and the root-struct rule.
 * A patch can reach them in general, because the loader applies it to the bodies that decide whether an entry of `rename.definitions`
 * is needed, so one table can be accepted with a patch and refused without it, or the other way round; a row of the describe below
 * holds this load to the full one for the committed files. The patch is what the pins judge: a load that needed it to be valid
 * would refuse every row with the loader's message when one leaf went stale, and the row that names the leaf would never run.
 */
let result: LoadResult | undefined;
const committedLoad = (): LoadResult =>
  (result ??= loadDocuments(
    QUICKSIGHT_TYPES.map((t) => ({
      short: t.short,
      typeName: t.typeName,
      schema: read(SCHEMAS, t.file) as RegistrySchema,
    })),
    { ...(read(PKG, 'overrides.json') as Overrides), patch: {} },
    (read(PKG, 'variants.json') as { variants: string[] }).variants,
  ));

describe('the committed patch of overrides.json', () => {
  const patch = (read(PKG, 'overrides.json') as Overrides).patch ?? {};

  it('has a pin for each of its leaves and a leaf for each pin', () => {
    expect(uncovered(patch, PINS)).toEqual({ unpinned: [], stale: [] });
  });

  // The pins read where each definition is held, and under which name, from a load of the committed files without the patch. A
  // patch is applied to the bodies that decide whether an entry of `rename.definitions` is needed, so for other files it could move
  // those answers; for the committed ones the load with the patch gives the same holders and the same renames, which this row checks.
  it('is read from a load that holds the same definitions apart as the load of the committed files with the patch (control)', () => {
    const full = loadSchemas(
      SCHEMAS,
      path.join(PKG, 'overrides.json'),
      path.join(PKG, 'variants.json'),
    );
    const without = committedLoad();
    expect([...without.sources]).toEqual([...full.sources]);
    expect([...without.renamed]).toEqual([...full.renamed]);
    expect(without.definitionRenames).toEqual(full.definitionRenames);
    // Control of the comparison: the full load has renames to compare. With no patch left the two loads are one and the row still
    // holds, as retiring the last patch needs.
    expect(full.definitionRenames.length).toBeGreaterThan(0);
  });

  // Each pin has the rows below. A patch with no leaf has no pin and so no rows, and the row above is still the guard for the next
  // patch that is added, so retiring the last one needs no change to this file but the removal of its pin.
  for (const pin of PINS) {
    describe(`the pin of ${label(pin.leaf)}`, () => {
      it('is read from at least one schema, at a place its leaf names (control)', () => {
        expect(locationsOf(pin.leaf, schemaFiles(), committedLoad()).length).toBeGreaterThan(0);
      });

      it('is held at the value every schema states there, so a refresh that changes it fails here', () => {
        expect(misplaced(pin, schemaFiles(), committedLoad())).toEqual([]);
      });

      it('states a value of its own, so the patch changes something', () => {
        const patched = valueAt(patch, pin.leaf);
        expect(patched).toBeDefined();
        expect(patched).not.toEqual(pin.upstream);
      });

      it(`is still needed: ${pin.why}`, () => {
        expect(pin.needed(pin.upstream, valueAt(patch, pin.leaf))).toBe(true);
      });

      it('is not needed when the schema and the patch state one value (control)', () => {
        const patched = valueAt(patch, pin.leaf);
        // The schema states the patched value, or the patch states the schema's: either way the patch changes nothing.
        expect(pin.needed(patched, patched)).toBe(false);
        expect(pin.needed(pin.upstream, pin.upstream)).toBe(false);
      });
    });
  }
});

// The committed schemas have both kinds of rename: the root-struct rule's (Space's `SpaceResource` is generated as `SpaceResourceItem`) and
// overrides.json `rename.definitions` (ActionConnector's `IAMConnectionMetadata` and TopicV2's `DataSetReference`). No pin is on a
// renamed definition today, so these rows read each one through the loader's record of the rename, which is what a pin added there
// reads its place through.
describe('the places of the definitions the loader generates under another name, on the committed schemas', () => {
  const places = (leaf: Leaf): string[] =>
    locationsOf(leaf, schemaFiles(), committedLoad()).map(
      (p) => `${p.schema.file} ${p.at.join('/')}`,
    );

  it('has a rename of each kind to read (control)', () => {
    const { renamed, definitionRenames } = committedLoad();
    expect(renamed.size).toBeGreaterThan(0);
    expect(definitionRenames.length).toBeGreaterThan(0);
  });

  it('reads each renamed definition from the schema of its holder, under the name that schema gives it', () => {
    const { renamed, definitionRenames } = committedLoad();
    const generated = [...renamed.values(), ...definitionRenames.map((r) => r.generated)].sort();
    expect(generated.map((name) => `${name}: ${places([name]).join(', ')}`)).toEqual([
      'IamConnectionMetadata: aws-quicksight-actionconnector.json definitions/IAMConnectionMetadata',
      'SpaceResourceItem: aws-quicksight-space.json definitions/SpaceResource',
      'TopicV2DataSetReference: aws-quicksight-topicv2.json definitions/DataSetReference',
    ]);
    // Each place is a definition the schema holds, and no schema holds the generated name, which is the loader's.
    for (const name of generated) {
      for (const { schema, at } of locationsOf([name], schemaFiles(), committedLoad())) {
        expect(valueAt(schema.document, at)).toBeDefined();
        expect(valueAt(schema.document, ['definitions', name])).toBeUndefined();
      }
    }
  });

  it('reads a name that one resource renamed apart from the resources that keep it, and not from the one that renamed it', () => {
    const loaded = committedLoad();
    const apart = loaded.definitionRenames.filter((r) => loaded.sources.has(r.schemaName));
    // Control: TopicV2's DataSetReference is renamed, and other resources keep the plain name.
    expect(apart.map((r) => `${r.short}.${r.schemaName}`)).toEqual(['TopicV2.DataSetReference']);
    for (const r of apart) {
      const renamer = schemaFiles().find((f) => f.short === r.short)!;
      // The renamer's schema does hold a definition of the plain name, which a reading by name would take for a place.
      expect(valueAt(renamer.document, ['definitions', r.schemaName])).toBeDefined();
      const holders = locationsOf([r.schemaName], schemaFiles(), loaded).map((p) => p.schema.short);
      expect(holders).toEqual(loaded.sources.get(r.schemaName));
      expect(holders.length).toBeGreaterThan(0);
      expect(holders).not.toContain(r.short);
    }
  });
});

// The one pin whose value is a pattern that is compiled and run. It is looked up by its label, not by its position, and a retired
// patch leaves nothing to look up, so the block is registered for the pin when there is one.
for (const pin of PINS.filter((p) => label(p.leaf) === 'ActionConnectorResource.Name.pattern')) {
  describe('the Name pattern of ActionConnector', () => {
    const patched = valueAt((read(PKG, 'overrides.json') as Overrides).patch, pin.leaf) as string;
    // Names the schema's pattern accepts and refuses, in a reading that compiles it: without the flag, `[\w- ]` is `\w`, a hyphen and a
    // space. With the u flag that class is a syntax error, which is why the patch escapes the hyphen.
    const names = [
      'a',
      'A1',
      'ab',
      'a b',
      'a-b',
      'a_b',
      'a b c',
      'abc ',
      ' abc',
      '-abc',
      'abc-',
      'a$b',
      'a.b',
      'a\tb',
      '',
    ];

    it('means what the schema pattern means: it accepts and refuses the same names', () => {
      const schema = new RegExp(pin.upstream as string);
      const patch = new RegExp(patched, PATTERN_FLAGS);
      expect(names.map((n) => patch.test(n))).toEqual(names.map((n) => schema.test(n)));
      // Both sides accept some names and refuse others, so the comparison is not of two patterns that say nothing (control).
      expect(names.some((n) => schema.test(n))).toBe(true);
      expect(names.some((n) => !schema.test(n))).toBe(true);
    });
  });
}

describe('where a pin reads its value, on planted schemas', () => {
  const text: SchemaNode = { type: 'string' };
  /** A planted resource: the schema file the loader reads and a pin reads its value from. */
  const schema = (
    short: string,
    definitions: Record<string, SchemaNode>,
    properties: Record<string, SchemaNode> = {},
  ): SchemaFile => {
    const document: RegistrySchema = {
      typeName: `AWS::QuickSight::${short}`,
      description: `The ${short} resource.`,
      additionalProperties: false,
      primaryIdentifier: ['/properties/Id'],
      properties: { Id: text, ...properties },
      definitions,
    };
    return { file: `${short.toLowerCase()}.json`, short, document };
  };
  /**
   * What the loader makes of the planted schemas: who holds each definition and which are generated under another name. `table` is
   * the `rename.definitions` table of overrides.json, a resource's short name -> the schema's name for a definition -> the name it
   * is generated under.
   */
  const loadedFrom = (
    planted: readonly SchemaFile[],
    table: Record<string, Record<string, string>> = {},
  ): LoadResult =>
    loadDocuments(
      planted.map((f) => ({
        short: f.short,
        typeName: `AWS::QuickSight::${f.short}`,
        schema: f.document as RegistrySchema,
      })),
      { add: {}, patch: {}, rename: { definitions: table } },
      [],
    );
  const tag = (pattern: string): SchemaNode => ({
    type: 'object',
    additionalProperties: false,
    properties: { Value: { type: 'string', pattern } },
  });
  /** A closed object with one member, Kind, that carries `pattern`. */
  const kind = (pattern: string): SchemaNode => ({
    type: 'object',
    additionalProperties: false,
    properties: { Kind: { type: 'string', pattern } },
  });
  const named = (pattern: string): Record<string, SchemaNode> => ({
    Name: { type: 'string', pattern },
  });
  // Gadget holds a definition named like Widget's root struct, which a patch under that name never means: the loader generates it as
  // WidgetResourceItem, and that is the name a patch files it under.
  const files: SchemaFile[] = [
    schema('Widget', { Tag: tag('tag') }, named('widget')),
    schema('Gadget', { Tag: tag('tag'), WidgetResource: kind('item') }, named('gadget')),
    schema('Plain', {}, named('plain')),
  ];
  const loaded = loadedFrom(files);
  const placesIn = (planted: readonly SchemaFile[], renames: Renames, leaf: Leaf): string[] =>
    locationsOf(leaf, planted, renames).map((p) => `${p.schema.file} ${p.at.join('/')}`);
  const places = (leaf: Leaf): string[] => placesIn(files, loaded, leaf);

  it('reads a <Short>Resource key from that resource schema, at its properties, and from no other', () => {
    expect(places(['WidgetResource', 'Name', 'pattern'])).toEqual([
      'widget.json properties/Name/pattern',
    ]);
    expect(places(['PlainResource', 'Name', 'pattern'])).toEqual([
      'plain.json properties/Name/pattern',
    ]);
  });

  it('reads any other key as a definition: from every resource the loader lists as holding it and from none that lacks it', () => {
    expect(places(['Tag', 'properties', 'Value', 'pattern'])).toEqual([
      'widget.json definitions/Tag/properties/Value/pattern',
      'gadget.json definitions/Tag/properties/Value/pattern',
    ]);
  });

  it('reads a key that is no resource and no definition from no schema', () => {
    expect(places(['Nothing', 'pattern'])).toEqual([]);
    expect(places([])).toEqual([]);
  });

  it('reads a definition the loader generates under another name from the schema that holds it, under the schema name', () => {
    // The root-struct rule: Gadget's WidgetResource is generated as WidgetResourceItem, and no schema holds that name.
    expect(loaded.renamed).toEqual(new Map([['WidgetResource', 'WidgetResourceItem']]));
    expect(places(['WidgetResourceItem', 'properties', 'Kind', 'pattern'])).toEqual([
      'gadget.json definitions/WidgetResource/properties/Kind/pattern',
    ]);
  });

  it('flags a pin copied with only its leaf changed, which reads the schema of the new leaf (must-flag)', () => {
    // Gadget's Name pin, moved to Widget's Name: the value it keeps is Gadget's.
    const copied = { leaf: ['WidgetResource', 'Name', 'pattern'], upstream: 'gadget' };
    expect(misplaced(copied, files, loaded)).toEqual([
      'widget.json properties/Name/pattern: states "widget"',
    ]);
  });

  it('flags a definition pin when one of the schemas that holds the definition states another value (must-flag)', () => {
    const other = [files[0]!, schema('Gadget', { Tag: tag('other') }), files[2]!];
    const pin = { leaf: ['Tag', 'properties', 'Value', 'pattern'], upstream: 'tag' };
    expect(misplaced(pin, other, loadedFrom(other))).toEqual([
      'gadget.json definitions/Tag/properties/Value/pattern: states "other"',
    ]);
    // Every holder is read: with the value stated by all of them, nothing is flagged (must-not-flag).
    expect(misplaced(pin, files, loaded)).toEqual([]);
  });

  it('flags a pin on a definition the loader renamed when the schema states another value, and not otherwise', () => {
    const leaf = ['WidgetResourceItem', 'properties', 'Kind', 'pattern'];
    expect(misplaced({ leaf, upstream: 'other' }, files, loaded)).toEqual([
      'gadget.json definitions/WidgetResource/properties/Kind/pattern: states "item"',
    ]);
    expect(misplaced({ leaf, upstream: 'item' }, files, loaded)).toEqual([]);
  });

  it('flags a pin whose place states nothing (must-flag)', () => {
    const missing = { leaf: ['WidgetResource', 'Missing', 'pattern'], upstream: 'widget' };
    expect(misplaced(missing, files, loaded)).toEqual([
      'widget.json properties/Missing/pattern: states undefined',
    ]);
  });

  it('flags nothing for a pin whose places all state its value (must-not-flag)', () => {
    expect(
      misplaced({ leaf: ['WidgetResource', 'Name', 'pattern'], upstream: 'widget' }, files, loaded),
    ).toEqual([]);
  });

  it('flags nothing for a pin whose leaf names no place, which is why a pin is also required to have one (control)', () => {
    const lost = { leaf: ['Nothing', 'pattern'], upstream: 'x' };
    expect(misplaced(lost, files, loaded)).toEqual([]);
    expect(locationsOf(lost.leaf, files, loaded)).toEqual([]);
  });

  describe('when overrides.json names a definition apart for one resource', () => {
    // Delta's Part differs from the Part of the other three in a way the merge refuses (a different required list), so overrides.json
    // generates it for Delta as DeltaPart. The other three agree and keep the name. The patterns differ by resource, which the merge
    // tolerates, so each pin below has a value of its own to read.
    const part = (required: string[], pattern: string): SchemaNode => ({
      type: 'object',
      additionalProperties: false,
      properties: { A: { type: 'string', pattern }, B: text },
      required,
    });
    const parts: SchemaFile[] = [
      schema('Alpha', { Part: part(['A'], 'shared') }),
      schema('Beta', { Part: part(['A'], 'shared') }),
      schema('Gamma', { Part: part(['A'], 'shared') }),
      schema('Delta', { Part: part(['B'], 'delta') }),
    ];
    const apart = loadedFrom(parts, { Delta: { Part: 'DeltaPart' } });
    const placesApart = (leaf: Leaf): string[] => placesIn(parts, apart, leaf);
    const at = ['properties', 'A', 'pattern'];

    it('is a rename the loader makes, which the other rows rest on (control)', () => {
      expect(apart.definitionRenames).toEqual([
        { short: 'Delta', schemaName: 'Part', generated: 'DeltaPart' },
      ]);
      expect(apart.sources.get('Part')).toEqual(['Alpha', 'Beta', 'Gamma']);
      expect(apart.sources.get('DeltaPart')).toEqual(['Delta']);
    });

    it('reads the generated name from the schema of the resource it was named apart for, under the schema name', () => {
      expect(placesApart(['DeltaPart', ...at])).toEqual([
        'delta.json definitions/Part/properties/A/pattern',
      ]);
    });

    it('reads the plain name from the resources that keep it, and not from the one that was named apart', () => {
      expect(placesApart(['Part', ...at])).toEqual([
        'alpha.json definitions/Part/properties/A/pattern',
        'beta.json definitions/Part/properties/A/pattern',
        'gamma.json definitions/Part/properties/A/pattern',
      ]);
    });

    it('flags a pin on the generated name that keeps the value of the plain name (must-flag)', () => {
      expect(misplaced({ leaf: ['DeltaPart', ...at], upstream: 'shared' }, parts, apart)).toEqual([
        'delta.json definitions/Part/properties/A/pattern: states "delta"',
      ]);
    });

    it('flags nothing for a pin that holds the value of the definition it names, whichever name it has (must-not-flag)', () => {
      expect(misplaced({ leaf: ['DeltaPart', ...at], upstream: 'delta' }, parts, apart)).toEqual(
        [],
      );
      // Delta states another value for its own Part, which is no reason to flag the plain name: Delta is not a holder of it.
      expect(misplaced({ leaf: ['Part', ...at], upstream: 'shared' }, parts, apart)).toEqual([]);
    });
  });
});

describe('the coverage check, on planted patches', () => {
  const planted = {
    WidgetResource: { Name: { pattern: 'x', maxLength: 5 } },
    Part: { properties: { Id: { pattern: 'y' } } },
    Other: { required: ['A', 'B'] },
  };
  const pins = (...leaves: Leaf[]) => leaves.map((leaf) => ({ leaf }));
  const all: Leaf[] = [
    ['WidgetResource', 'Name', 'pattern'],
    ['WidgetResource', 'Name', 'maxLength'],
    ['Part', 'properties', 'Id', 'pattern'],
    ['Other', 'required'],
  ];

  it('lists each leaf in key order, down to a value that is not a plain object, an array included', () => {
    expect(leavesOf(planted).map(label)).toEqual([
      'WidgetResource.Name.pattern',
      'WidgetResource.Name.maxLength',
      'Part.properties.Id.pattern',
      'Other.required',
    ]);
  });

  it('reads an empty patch, and an empty object in one, as no leaf', () => {
    expect(leavesOf({})).toEqual([]);
    expect(leavesOf({ A: {} })).toEqual([]);
  });

  it('reports a leaf that has no pin, and only that leaf (must-flag)', () => {
    expect(uncovered(planted, pins(...all.slice(0, 3)))).toEqual({
      unpinned: ['Other.required'],
      stale: [],
    });
  });

  it('reports a pin whose leaf the patch no longer has, and only that pin (must-flag)', () => {
    expect(uncovered(planted, pins(...all, ['Gone', 'Member', 'pattern']))).toEqual({
      unpinned: [],
      stale: ['Gone.Member.pattern'],
    });
  });

  it('reports nothing when each leaf has a pin and each pin a leaf (must-not-flag)', () => {
    expect(uncovered(planted, pins(...all))).toEqual({ unpinned: [], stale: [] });
  });

  it('reports a retired patch as no leaf and no pin, and a pin left behind as stale (must-flag)', () => {
    expect(uncovered({}, pins())).toEqual({ unpinned: [], stale: [] });
    expect(uncovered({}, pins(['WidgetResource', 'Name', 'pattern']))).toEqual({
      unpinned: [],
      stale: ['WidgetResource.Name.pattern'],
    });
  });

  it('tells a key that holds a dot from two keys', () => {
    expect(uncovered({ A: { 'x.y': 1 } }, pins(['A', 'x', 'y']))).toEqual({
      unpinned: ['A.x.y'],
      stale: ['A.x.y'],
    });
  });

  it('reads the value at a path, and nothing where a key is missing, inherited or below a scalar', () => {
    expect(valueAt(planted, ['Part', 'properties', 'Id', 'pattern'])).toBe('y');
    expect(valueAt(planted, ['Part', 'properties', 'Nope', 'pattern'])).toBeUndefined();
    expect(valueAt(planted, ['WidgetResource', 'toString'])).toBeUndefined();
    expect(valueAt(planted, ['WidgetResource', 'Name', 'pattern', 'length'])).toBeUndefined();
  });
});
