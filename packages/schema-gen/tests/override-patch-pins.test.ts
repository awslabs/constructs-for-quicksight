// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { PATTERN_FLAGS } from '../src/generate-model';
import { Overrides } from '../src/load';
import { QUICKSIGHT_TYPES } from '../src/types';

// A `patch` of overrides.json replaces a value that a registry schema states. The loader refuses a patch that names nothing (a stale
// key pattern, a member the resource lacks), but it never reads the value the patch replaces, so a refresh that changes that value
// is hidden by the patch: the generated output stays the same, `generate --check` passes and the measured line does not move. Each
// leaf of the committed patch therefore has a pin here: the value the schema states, and a test of why the patch is still needed.
// A refresh that changes the value fails its pin until the patch is reviewed, a leaf with no pin fails the coverage row, and a pin
// whose leaf is gone fails it too. A row marked (control) checks a premise the other rows rest on.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');

/** The path of a value in a patch or in a schema, one key to an item. */
type Leaf = readonly string[];

interface Pin {
  /** The leaf of the committed patch the pin is for. */
  readonly leaf: Leaf;
  /** The registry schema that states the value the leaf replaces, and the path from its root to that value. */
  readonly file: string;
  readonly at: Leaf;
  /** The value the schema states there. */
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
    file: 'aws-quicksight-actionconnector.json',
    at: ['properties', 'Name', 'pattern'],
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

const read = (...parts: string[]): unknown =>
  JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));

describe('the committed patch of overrides.json', () => {
  const patch = (read(PKG, 'overrides.json') as Overrides).patch ?? {};
  const rows = PINS.map((pin): [string, string, Pin] => [label(pin.leaf), pin.why, pin]);

  it('has a pin for each of its leaves and a leaf for each pin', () => {
    expect(uncovered(patch, PINS)).toEqual({ unpinned: [], stale: [] });
  });

  it('holds a leaf, so the rows below read something (control)', () => {
    expect(leavesOf(patch).length).toBeGreaterThan(0);
  });

  it.each(rows)('pins %s in a schema file the generator loads (control)', (_leaf, _why, pin) => {
    expect(QUICKSIGHT_TYPES.some((t) => t.file === pin.file)).toBe(true);
  });

  it.each(rows)(
    'pins %s at the value the schema states, so a refresh that changes it fails here',
    (_leaf, _why, pin) => {
      expect(valueAt(read(SCHEMAS, pin.file), pin.at)).toEqual(pin.upstream);
    },
  );

  it.each(rows)(
    'states a value of its own at %s, so the patch changes something',
    (_leaf, _why, pin) => {
      const patched = valueAt(patch, pin.leaf);
      expect(patched).toBeDefined();
      expect(patched).not.toEqual(pin.upstream);
    },
  );

  it.each(rows)('is still needed at %s: %s', (_leaf, _why, pin) => {
    expect(pin.needed(pin.upstream, valueAt(patch, pin.leaf))).toBe(true);
  });

  it.each(rows)(
    'is not needed at %s when the schema and the patch state one value (control)',
    (_leaf, _why, pin) => {
      const patched = valueAt(patch, pin.leaf);
      // The schema states the patched value, or the patch states the schema's: either way the patch changes nothing.
      expect(pin.needed(patched, patched)).toBe(false);
      expect(pin.needed(pin.upstream, pin.upstream)).toBe(false);
    },
  );
});

describe('the Name pattern of ActionConnector', () => {
  const pin = PINS[0]!;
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
