// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildModel, Model, TypeRef } from '../src/generate-model';
import { emitAll, lit } from '../src/emit';
import { emitValidators } from '../src/validate';
import { loadDocuments, loadSchemas } from '../src/load';
import { RegistrySchema, SchemaNode } from '../src/types';
import { ApiNames, EMPTY_API_NAMES } from '../src/api-names';
import { FIXTURE_API_NAMES, loadFixture } from './fixtures/load-fixture';
import { loadGenerated } from './helpers/run-generated';
import { typecheck } from './helpers/typecheck';

type Violation = { path: string; message: string };
type Validators = Record<string, (...a: unknown[]) => Violation[]>;

function generated(
  model = buildModel(loadFixture()),
  api: ApiNames = FIXTURE_API_NAMES,
): Record<string, string> {
  return { ...emitAll(model, api), 'validators.ts': emitValidators(model) };
}

// The fixture has no Fill or Mode (the oneOf refusal removed them); Shape is its one variant, and
// ModeA and ModeB are enums that no struct references.
const goodDefinition = () => ({
  Name: 'widget-1',
  Items: [{ Id: 'a' }],
  Label: { Text: 'hi', Size: 'SMALL' },
  Alignment: 'Auto',
  Weight: 50,
  Ratio: 1.5,
  Visible: true,
  From: 'x',
  Options: { Compact: true, Density: 'LOW' },
  Tags: { a: { Text: 't' } },
});
const goodResource = () => ({
  AwsAccountId: '123456789012',
  WidgetId: 'w1',
  Definition: goodDefinition(),
  Shape: { CircleShape: { Radius: 2 } },
  Labels: { 'k-1': { Text: 'l' } },
});

describe('emitValidators on the fixture', () => {
  let dir: string;
  let v: Validators;
  beforeAll(() => {
    const g = loadGenerated(generated(), 'validators.ts');
    dir = g.dir;
    v = g.mod as Validators;
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('type-checks with the other generated files and matches the snapshot', () => {
    expect(typecheck(generated())).toEqual([]);
    expect(generated()['validators.ts']).toMatchSnapshot();
  });

  it('accepts a valid resource and a valid definition body', () => {
    expect(v.validateResourceProperties!('Widget', goodResource())).toEqual([]);
    expect(v.validateDefinitionBody!('Widget', goodDefinition())).toEqual([]);
    expect(v.validateWidgetDefinition!(goodDefinition())).toEqual([]);
  });

  it('reports a missing required member at the parent path, in CloudFormation-name order', () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the root lint has no varsIgnorePattern
    const { Name: _n, ...noName } = goodDefinition();
    expect(
      v.validateResourceProperties!('Widget', { ...goodResource(), Definition: noName }),
    ).toEqual([{ path: '/Definition', message: 'missing required member "Name"' }]);
    expect(v.validateGradientFill!({})).toEqual([
      { path: '', message: 'missing required member "EndColor"' },
      { path: '', message: 'missing required member "StartColor"' },
    ]);
  });

  it('reports string length and pattern', () => {
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Name: '' })).toEqual([
      { path: '/Name', message: 'string length 0 outside [1, 64]' },
      { path: '/Name', message: 'string does not match pattern ^[\\w\\-]+$' },
    ]);
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Name: 'has space' })).toEqual([
      { path: '/Name', message: 'string does not match pattern ^[\\w\\-]+$' },
    ]);
  });

  it('reports numbers: bounds and integrality', () => {
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Weight: 101 })).toEqual([
      { path: '/Weight', message: 'number 101 outside [0, 100]' },
    ]);
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Weight: 1.5 })).toEqual([
      { path: '/Weight', message: 'expected an integer, got 1.5' },
    ]);
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Ratio: 0.1 })).toEqual([
      { path: '/Ratio', message: 'number 0.1 outside [0.5, unbounded]' },
    ]);
  });

  it('reports array length and recurses into items with indexed paths', () => {
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Items: [] })).toEqual([
      { path: '/Items', message: 'array length 0 outside [1, 5]' },
    ]);
    expect(
      v.validateWidgetDefinition!({ ...goodDefinition(), Items: [{ Id: 'a' }, { Id: 'b c' }] }),
    ).toEqual([{ path: '/Items/1/Id', message: 'string does not match pattern ^[\\w\\-]+$' }]);
  });

  it('reports enum values with the enum name and the accepted values', () => {
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Alignment: 'CENTER' })).toEqual([
      { path: '/Alignment', message: '"CENTER" is not one of Alignment (Auto, LEFT, RIGHT)' },
    ]);
    expect(v.validateAlignment!('LEFT')).toEqual([]);
    expect(
      v.validateWidgetDefinition!({ ...goodDefinition(), Options: { Density: 'MEDIUM' } }),
    ).toEqual([
      { path: '/Options/Density', message: '"MEDIUM" is not one of Density (LOW, HIGH)' },
    ]);
    // ModeA and ModeB are referenced by no struct and still get validators: one per enum.
    expect(v.validateModeA!('SLOW')).toEqual([]);
    expect(v.validateModeB!('FAST')).toEqual([
      { path: '', message: '"FAST" is not one of ModeB (SLOW, ADAPTIVE)' },
    ]);
  });

  it('reports variants with zero or two members set', () => {
    expect(v.validateResourceProperties!('Widget', { ...goodResource(), Shape: {} })).toEqual([
      { path: '/Shape', message: 'variant Shape must have exactly one member set, found 0' },
    ]);
    expect(
      v.validateResourceProperties!('Widget', {
        ...goodResource(),
        Shape: { CircleShape: { Radius: 1 }, SquareShape: { Side: 1 } },
      }),
    ).toEqual([
      {
        path: '/Shape',
        message:
          'variant Shape must have exactly one member set, found 2: CircleShape, SquareShape',
      },
    ]);
  });

  it('reports unknown members and wrong JSON types', () => {
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Bogus: 1 })).toEqual([
      { path: '/Bogus', message: 'unknown member "Bogus" on WidgetDefinition' },
    ]);
    expect(v.validateWidgetDefinition!('nope')).toEqual([
      { path: '', message: 'expected object, got string' },
    ]);
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Visible: 'yes' })).toEqual([
      { path: '/Visible', message: 'expected boolean, got string' },
    ]);
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Items: { Id: 'a' } })).toEqual([
      { path: '/Items', message: 'expected array, got object' },
    ]);
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Tags: [] })).toEqual([
      { path: '/Tags', message: 'expected object, got array' },
    ]);
    expect(v.validateWidgetDefinition!({ ...goodDefinition(), Weight: null })).toEqual([
      { path: '/Weight', message: 'expected number, got null' },
    ]);
  });

  it('recurses into map values and escapes pointer characters in keys', () => {
    // The key breaks the Tags key pattern too, so the key violation precedes the value's; both paths carry the escapes.
    expect(
      v.validateWidgetDefinition!({ ...goodDefinition(), Tags: { 'a/b~c': { Text: '' } } }),
    ).toEqual([
      { path: '/Tags/a~1b~0c', message: 'map key "a/b~c" does not match pattern ^[a-z]+$' },
      { path: '/Tags/a~1b~0c/Text', message: 'string length 0 outside [1, 256]' },
    ]);
  });

  it('checks the keys of a map against the key pattern the schema states, and accepts a key that matches', () => {
    // WidgetResource.Labels keys: ^[0-9a-zA-Z-]*$ ; WidgetDefinition.Tags keys: ^[a-z]+$.
    expect(
      v.validateResourceProperties!('Widget', {
        ...goodResource(),
        Labels: { 'my table': { Text: 'l' } },
      }),
    ).toEqual([
      {
        path: '/Labels/my table',
        message: 'map key "my table" does not match pattern ^[0-9a-zA-Z-]*$',
      },
    ]);
    expect(
      v.validateResourceProperties!('Widget', {
        ...goodResource(),
        Labels: { 'my-table': { Text: 'l' } },
      }),
    ).toEqual([]);
    expect(
      v.validateWidgetDefinition!({
        ...goodDefinition(),
        Tags: { A1: { Text: 't' }, ok: { Text: 't' } },
      }),
    ).toEqual([{ path: '/Tags/A1', message: 'map key "A1" does not match pattern ^[a-z]+$' }]);
    // The empty key is a key: ^[0-9a-zA-Z-]*$ admits it, ^[a-z]+$ does not.
    expect(
      v.validateResourceProperties!('Widget', { ...goodResource(), Labels: { '': { Text: 'l' } } }),
    ).toEqual([]);
    expect(
      v.validateWidgetDefinition!({ ...goodDefinition(), Tags: { '': { Text: 't' } } }),
    ).toEqual([{ path: '/Tags/', message: 'map key "" does not match pattern ^[a-z]+$' }]);
  });

  it('refuses an unknown resource type and a type without a Definition member', () => {
    expect(() => v.validateResourceProperties!('Gadget', {})).toThrow(
      'unknown resource type "Gadget"; expected one of Widget',
    );
    // Like the other entry point, an unknown type names the resource types; only a KNOWN type without a Definition member
    // gets the "has no Definition member" message (the Wide and Narrow fixture below).
    expect(() => v.validateDefinitionBody!('Gadget', {})).toThrow(
      'unknown resource type "Gadget"; expected one of Widget',
    );
  });

  it('refuses an absent resource type at both entry points with the named message, not a TypeError', () => {
    // Absent means "no agreed set" at a struct validator, but an entry point has nothing to validate without a type.
    const absent = undefined as unknown as string;
    expect(() => v.validateResourceProperties!(absent, {})).toThrow(
      'unknown resource type "undefined"; expected one of Widget',
    );
    expect(() => v.validateDefinitionBody!(absent, {})).toThrow(
      'unknown resource type "undefined"; expected one of Widget',
    );
    // A struct validator still takes an absent type as the agreed set only.
    expect(() => v.validateLabel!({ Text: 'hi', Size: 'SMALL' })).not.toThrow();
  });

  it('refuses an unknown resource type at a struct with no disputed member, even on a valid value', () => {
    // Label has no per-resource constraint, so nothing below it ever consulted the resource type.
    expect(() => v.validateLabel!({ Text: 'hi', Size: 'SMALL' }, '', 'Gadget')).toThrow(
      'unknown resource type "Gadget"; expected one of Widget',
    );
    expect(v.validateLabel!({ Text: 'hi', Size: 'SMALL' }, '', 'Widget')).toEqual([]);
    expect(v.validateLabel!({ Text: 'hi', Size: 'SMALL' })).toEqual([]);
  });
});

describe('constraint variants by resource type', () => {
  const perm = (maxItems: number): RegistrySchema['definitions'][string] => ({
    type: 'object',
    additionalProperties: false,
    required: ['Actions'],
    properties: { Actions: { type: 'array', minItems: 1, maxItems, items: { type: 'string' } } },
  });
  const doc = (short: string, maxItems: number): RegistrySchema => ({
    typeName: `AWS::Fixture::${short}`,
    primaryIdentifier: ['/properties/Id'],
    additionalProperties: false,
    definitions: {
      Perm: perm(maxItems),
      Kind: { type: 'string', enum: ['A'] },
      Plain: {
        type: 'object',
        additionalProperties: false,
        properties: { Note: { type: 'string' } },
      },
    },
    properties: {
      Id: { type: 'string' },
      Permissions: { type: 'array', items: { $ref: '#/definitions/Perm' } },
      Extra: { $ref: '#/definitions/Plain' },
    },
  });
  let dir: string;
  let v: Validators;
  let files: Record<string, string>;
  beforeAll(() => {
    const loaded = loadDocuments(
      [
        { short: 'Wide', typeName: 'AWS::Fixture::Wide', schema: doc('Wide', 30) },
        { short: 'Narrow', typeName: 'AWS::Fixture::Narrow', schema: doc('Narrow', 20) },
      ],
      { add: {}, patch: {} },
      [],
    );
    files = generated(buildModel(loaded), EMPTY_API_NAMES);
    const g = loadGenerated(files, 'validators.ts');
    dir = g.dir;
    v = g.mod as Validators;
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('type-checks under the options core compiles with', () => {
    expect(typecheck(files)).toEqual([]);
  });

  it('refuses a direct call with a resource type that is not one of the resources', () => {
    // Core imports validatePerm-style validators directly, so the guard cannot live in the two
    // entry points alone.
    expect(() => v.validatePerm!({ Actions: ['a'] }, '', 'Folder')).toThrow(
      'unknown resource type "Folder"; expected one of Wide, Narrow',
    );
    expect(() => v.validatePerm!({ Actions: ['a'] }, '', '')).toThrow(
      'unknown resource type ""; expected one of Wide, Narrow',
    );
    // Absent is still the agreed set only.
    expect(v.validatePerm!({ Actions: ['a'] })).toEqual([]);
  });

  it('refuses the unknown resource type before it looks at the value, at every struct', () => {
    // A typo used to pass a small payload (no disputed member present) and throw on a full one.
    expect(() => v.validatePerm!({}, '', 'Gadget')).toThrow(
      'unknown resource type "Gadget"; expected one of Wide, Narrow',
    );
    expect(() => v.validatePlain!({ Note: 'n' }, '', 'Gadget')).toThrow(
      'unknown resource type "Gadget"; expected one of Wide, Narrow',
    );
    expect(v.validatePlain!({ Note: 'n' }, '', 'Wide')).toEqual([]);
    expect(() => v.validateResourceProperties!('Gadget', { Id: 'x', Extra: {} })).toThrow(
      'unknown resource type "Gadget"; expected one of Wide, Narrow',
    );
  });

  it('looks resource types up by own property, never through the prototype chain', () => {
    for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(() => v.validatePerm!({ Actions: ['a'] }, '', name)).toThrow(
        `unknown resource type "${name}"; expected one of Wide, Narrow`,
      );
      expect(() => v.validateResourceProperties!(name, {})).toThrow(
        `unknown resource type "${name}"; expected one of Wide, Narrow`,
      );
      expect(() => v.validateDefinitionBody!(name, {})).toThrow(
        `unknown resource type "${name}"; expected one of Wide, Narrow`,
      );
    }
  });

  it('names a known resource type without a Definition member, and an unknown one, from validateDefinitionBody', () => {
    expect(() => v.validateDefinitionBody!('Wide', {})).toThrow(
      'resource type "Wide" has no Definition member; types with one: ',
    );
    expect(() => v.validateDefinitionBody!('Gadget', {})).toThrow(
      'unknown resource type "Gadget"; expected one of Wide, Narrow',
    );
  });

  it('applies the resource-specific maxItems and only the agreed constraints without a resource type', () => {
    const actions = Array.from({ length: 25 }, (_, i) => `a${i}`);
    expect(v.validatePerm!({ Actions: actions }, '', 'Wide')).toEqual([]);
    expect(v.validatePerm!({ Actions: actions }, '', 'Narrow')).toEqual([
      { path: '/Actions', message: 'array length 25 outside [1, 20]' },
    ]);
    expect(v.validatePerm!({ Actions: actions })).toEqual([]);
    expect(v.validatePerm!({ Actions: [] })).toEqual([
      { path: '/Actions', message: 'array length 0 outside [1, unbounded]' },
    ]);
    expect(
      v.validateResourceProperties!('Narrow', { Id: 'x', Permissions: [{ Actions: actions }] }),
    ).toEqual([{ path: '/Permissions/0/Actions', message: 'array length 25 outside [1, 20]' }]);
  });

  it('throws when names.ts lacks the disputed member the validators read, instead of returning the agreed set', () => {
    // A validators.ts from this run next to a names.ts from a run where the two resources agreed (30 and 30): the member is
    // disputed here and absent there. Returning the agreed set would silently drop Narrow's bound of 20.
    const agreed = loadDocuments(
      [
        { short: 'Wide', typeName: 'AWS::Fixture::Wide', schema: doc('Wide', 30) },
        { short: 'Narrow', typeName: 'AWS::Fixture::Narrow', schema: doc('Narrow', 30) },
      ],
      { add: {}, patch: {} },
      [],
    );
    const otherNames = generated(buildModel(agreed), EMPTY_API_NAMES)['names.ts']!;
    expect(otherNames).not.toBe(files['names.ts']);
    const mixed = loadGenerated({ ...files, 'names.ts': otherNames }, 'validators.ts');
    try {
      const mod = mixed.mod as Validators;
      const actions = Array.from({ length: 25 }, (_, i) => `a${i}`);
      expect(() => mod.validatePerm!({ Actions: actions }, '', 'Narrow')).toThrow(
        'constraint variants missing for Perm.Actions: names.ts and validators.ts come from different generator runs',
      );
      // Without a resource type nothing is looked up, as before.
      expect(mod.validatePerm!({ Actions: actions })).toEqual([]);
    } finally {
      fs.rmSync(mixed.dir, { recursive: true, force: true });
    }
  });
});

// The map entry-count bounds the model carries are enforced here, an entry-point name collision
// refuses, and every literal goes through the one quoting helper.
describe('planted shapes', () => {
  const withMember =
    (member: string, node: SchemaNode) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: {
        ...s.definitions,
        WidgetDefinition: {
          ...s.definitions.WidgetDefinition!,
          properties: { ...s.definitions.WidgetDefinition!.properties, [member]: node },
        },
      },
    });
  const withDef =
    (name: string, def: SchemaNode) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: { ...s.definitions, [name]: def },
    });
  const load = (mutate: (s: RegistrySchema) => RegistrySchema) => {
    const files = generated(buildModel(loadFixture(mutate)));
    expect(typecheck(files)).toEqual([]);
    const g = loadGenerated(files, 'validators.ts');
    return { dir: g.dir, v: g.mod as Validators };
  };

  const sized: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    patternProperties: { '^[a-z]+$': { type: 'string' } },
    minProperties: 1,
    maxProperties: 2,
  };

  it('enforces the entry-count bounds of a map, at the map path, before its entries', () => {
    const { dir, v } = load(withMember('Sized', sized));
    try {
      expect(v.validateWidgetDefinition!({ ...goodDefinition(), Sized: {} })).toEqual([
        { path: '/Sized', message: 'map entry count 0 outside [1, 2]' },
      ]);
      expect(
        v.validateWidgetDefinition!({ ...goodDefinition(), Sized: { a: 'x', b: 'y', c: 'z' } }),
      ).toEqual([{ path: '/Sized', message: 'map entry count 3 outside [1, 2]' }]);
      expect(
        v.validateWidgetDefinition!({ ...goodDefinition(), Sized: { a: 'x', b: 'y' } }),
      ).toEqual([]);
      // The fixture's unbounded maps stay unbounded.
      expect(v.validateWidgetDefinition!({ ...goodDefinition(), Tags: {} })).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a definition whose validator would collide with an entry point', () => {
    const closed: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: { X: { type: 'string' } },
    };
    expect(() =>
      emitValidators(buildModel(loadFixture(withDef('ResourceProperties', closed)))),
    ).toThrow(
      'validators.ts: "ResourceProperties" would emit validateResourceProperties, the name of an entry point; rename the definition',
    );
    expect(() =>
      emitValidators(
        buildModel(loadFixture(withDef('DefinitionBody', { type: 'string', enum: ['A'] }))),
      ),
    ).toThrow(
      'validators.ts: "DefinitionBody" would emit validateDefinitionBody, the name of an entry point; rename the definition',
    );
  });

  it('quotes an enum value and a pattern that hold a quote or a backslash', () => {
    const { dir, v } = load((s) =>
      withMember('Pat', { type: 'string', pattern: "^it's\\d$" })(
        withDef('Quote', { type: 'string', enum: ["it's", 'ok'] })(s),
      ),
    );
    try {
      expect(v.validateQuote!('nope')).toEqual([
        { path: '', message: '"nope" is not one of Quote (it\'s, ok)' },
      ]);
      expect(v.validateQuote!("it's")).toEqual([]);
      expect(v.validateWidgetDefinition!({ ...goodDefinition(), Pat: "it's1" })).toEqual([]);
      expect(v.validateWidgetDefinition!({ ...goodDefinition(), Pat: 'x' })).toEqual([
        { path: '/Pat', message: "string does not match pattern ^it's\\d$" },
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('counts string length in code points, as JSON Schema does, not in UTF-16 code units', () => {
    const { dir, v } = load(withMember('Emoji', { type: 'string', maxLength: 64 }));
    try {
      // 40 four-byte characters are 80 UTF-16 code units and 40 code points.
      expect(
        v.validateWidgetDefinition!({ ...goodDefinition(), Emoji: '\u{1F600}'.repeat(40) }),
      ).toEqual([]);
      expect(
        v.validateWidgetDefinition!({ ...goodDefinition(), Emoji: '\u{1F600}'.repeat(64) }),
      ).toEqual([]);
      expect(
        v.validateWidgetDefinition!({ ...goodDefinition(), Emoji: '\u{1F600}'.repeat(65) }),
      ).toEqual([{ path: '/Emoji', message: 'string length 65 outside [0, 64]' }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('emits each pattern once, as a module-level compiled constant that checkString looks up', () => {
    const text = generated()['validators.ts']!;
    // Two member patterns, and the key patterns of the two maps (Tags, Labels), each compiled once.
    expect(text.match(/new RegExp\(/g)).toHaveLength(4);
    expect(text).toContain("const PATTERN_Item_Id = new RegExp('^[\\\\w\\\\-]+$', 'u');");
    expect(text).toContain("const PATTERN_WidgetDefinition_Tags = new RegExp('^[a-z]+$', 'u');");
    expect(text).toContain(
      "const PATTERN_WidgetResource_Labels = new RegExp('^[0-9a-zA-Z-]*$', 'u');",
    );
    expect(text).toContain(
      "const PATTERN_WidgetResource_AwsAccountId = new RegExp('^[0-9]{12}$', 'u');",
    );
    expect(text).not.toContain('new RegExp(c.pattern)');
  });

  it('emits the pattern text as written and matches with it, keyed by that text', () => {
    // An escaped syntax character (`\.`) is valid under the u flag, so the text is compiled as it stands.
    const { dir, v } = load(withMember('Esc', { type: 'string', pattern: '^[a-z]\\.\\d$' }));
    try {
      expect(v.validateWidgetDefinition!({ ...goodDefinition(), Esc: 'a.1' })).toEqual([]);
      expect(v.validateWidgetDefinition!({ ...goodDefinition(), Esc: 'a1' })).toEqual([
        { path: '/Esc', message: 'string does not match pattern ^[a-z]\\.\\d$' },
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('counts a pattern against code points: one emoji matches a one-character class and the length check alike', () => {
    // The schema's UnicodeIcon pattern: an anchored negated class from NUL to U+00FF. Without the
    // u flag it matches one UTF-16 code unit, so a four-byte character (two units) was refused.
    const { dir, v } = load(
      withMember('Icon', { type: 'string', maxLength: 1, pattern: '^[^\\u0000-\\u00FF]$' }),
    );
    try {
      expect(v.validateWidgetDefinition!({ ...goodDefinition(), Icon: '\u{1F600}' })).toEqual([]);
      expect(v.validateWidgetDefinition!({ ...goodDefinition(), Icon: '\u{4E2D}' })).toEqual([]);
      expect(v.validateWidgetDefinition!({ ...goodDefinition(), Icon: 'a' })).toEqual([
        { path: '/Icon', message: 'string does not match pattern ^[^\\u0000-\\u00FF]$' },
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the pattern when the lookup misses, instead of a TypeError on undefined', () => {
    const files = generated();
    const real = files['validators.ts']!;
    expect(real).toContain('pattern not registered: ');
    const head = 'const PATTERNS: ReadonlyMap<string, RegExp> = new Map<string, RegExp>';
    const table = new RegExp(`${head}\\(\\[[\\s\\S]*?\\n\\]\\);`);
    expect(real).toMatch(table);
    const mutant = real.replace(table, `${head}();`);
    const g = loadGenerated({ ...files, 'validators.ts': mutant }, 'validators.ts');
    try {
      expect(() =>
        (g.mod as Validators).validateWidgetDefinition!({ ...goodDefinition(), Name: 'x' }),
      ).toThrow('pattern not registered: ^[\\w\\-]+$');
    } finally {
      fs.rmSync(g.dir, { recursive: true, force: true });
    }
  });

  it('control: a checkMap whose bounds are dropped no longer enforces them', () => {
    const files = generated(buildModel(loadFixture(withMember('Sized', sized))));
    const real = files['validators.ts']!;
    const call =
      "checkMap(obj['Sized'], at(path, 'Sized'), { minProperties: 1, maxProperties: 2, keyPattern: '^[a-z]+$' }, out";
    expect(real).toContain(call);
    const mutant = real.replace(call, "checkMap(obj['Sized'], at(path, 'Sized'), {}, out");
    expect(mutant).not.toBe(real);
    const g = loadGenerated({ ...files, 'validators.ts': mutant }, 'validators.ts');
    try {
      // The bounds test above expects one violation here; the mutant reports none, so that test
      // would fail on it.
      expect(
        (g.mod as Validators).validateWidgetDefinition!({ ...goodDefinition(), Sized: {} }),
      ).toEqual([]);
    } finally {
      fs.rmSync(g.dir, { recursive: true, force: true });
    }
  });

  it('control: a checkMap whose key pattern is dropped no longer refuses a key', () => {
    const files = generated(buildModel(loadFixture(withMember('Sized', sized))));
    const real = files['validators.ts']!;
    const mutant = real.replace(
      "{ minProperties: 1, maxProperties: 2, keyPattern: '^[a-z]+$' }",
      '{ minProperties: 1, maxProperties: 2 }',
    );
    expect(mutant).not.toBe(real);
    const refused = loadGenerated(files, 'validators.ts');
    const dropped = loadGenerated({ ...files, 'validators.ts': mutant }, 'validators.ts');
    try {
      const value = { ...goodDefinition(), Sized: { 'my key': 'x' } };
      expect((refused.mod as Validators).validateWidgetDefinition!(value)).toEqual([
        { path: '/Sized/my key', message: 'map key "my key" does not match pattern ^[a-z]+$' },
      ]);
      expect((dropped.mod as Validators).validateWidgetDefinition!(value)).toEqual([]);
    } finally {
      fs.rmSync(refused.dir, { recursive: true, force: true });
      fs.rmSync(dropped.dir, { recursive: true, force: true });
    }
  });

  it('control: without the entry-point guard the colliding name is a duplicate function', () => {
    const closed: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: { X: { type: 'string' } },
    };
    const files = generated(buildModel(loadFixture(withDef('Colliding', closed))));
    const mutant = files['validators.ts']!.replace(
      'export function validateColliding(',
      'export function validateResourceProperties(',
    );
    expect(mutant).not.toBe(files['validators.ts']);
    expect(typecheck({ ...files, 'validators.ts': mutant }).join('\n')).toContain(
      'Duplicate function implementation',
    );
    expect(typecheck(files)).toEqual([]);
  });
});

// A hand-built model reaches emitValidators without the Builder's checks. Every struct validator
// opens by reading its resource type, so the parameter is read whatever the members are and none is
// underscored; core's noUnusedParameters then cannot fail on a model the Builder never saw.
describe('every struct validator reads its resource type first', () => {
  // The loader moves a keyword the resources dispute out of the member's own bounds, so a member here keeps none that a set states.
  const withVariants = (
    model: Model,
    name: string,
    constraintVariants: Model['structs'][number]['constraintVariants'],
  ): Model => ({
    ...model,
    structs: model.structs.map((s) =>
      s.name === name
        ? {
            ...s,
            members: s.members.map((m) => {
              const stated = new Set(
                Object.values(constraintVariants[m.cfnName] ?? {}).flatMap((set) =>
                  Object.keys(set),
                ),
              );
              const own = Object.entries(m.type).filter(([key]) => !stated.has(key));
              return { ...m, type: Object.fromEntries(own) as TypeRef };
            }),
            constraintVariants,
          }
        : s,
    ),
  });
  const bag: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    properties: {
      Mode: { type: 'string', enum: ['A', 'B'] },
      Bag: {
        type: 'object',
        additionalProperties: false,
        patternProperties: { '^[a-z]+$': { type: 'string' } },
      },
    },
  };
  const base = () =>
    buildModel(loadFixture((s) => ({ ...s, definitions: { ...s.definitions, Bagged: bag } })));

  const guard = '  knownResource(resourceType);\n';

  it('type-checks a struct whose only disputed member is an inline enum, and reads resourceType first', () => {
    const model = withVariants(base(), 'Bagged', { Mode: { Widget: {} } });
    const files = generated(model);
    expect(typecheck(files)).toEqual([]);
    expect(files['validators.ts']).toContain(
      `export function validateBagged(value: unknown, path = '', resourceType?: string): SchemaViolation[] {\n${guard}  const out: Out = [];`,
    );
  });

  it('opens every struct validator with one knownResource call, written once in the prelude', () => {
    const text = generated()['validators.ts']!;
    expect(text.match(/unknown resource type "/g)).toHaveLength(1);
    expect(text).toContain(
      'export function knownResource(resourceType: string | undefined): void {',
    );
    const heads = [
      ...text.matchAll(/^export function validate(\w+)\(value: unknown, path = ''[^\n]*$/gm),
    ];
    const structHeads = heads.filter((m) => m[0].includes('resourceType'));
    expect(structHeads.length).toBeGreaterThan(5);
    expect(text).not.toContain('_resourceType');
    for (const m of structHeads) {
      const after = text.slice(m.index! + m[0].length + 1);
      expect(after.startsWith(guard)).toBe(true);
    }
  });

  it('type-checks a struct whose only disputed member is a map', () => {
    const model = withVariants(base(), 'Bagged', { Bag: { Widget: {} } });
    expect(typecheck(generated(model))).toEqual([]);
  });

  it('still declares and passes resourceType where a disputed scalar reads it', () => {
    const label = withVariants(base(), 'Label', { Text: { Widget: { maxLength: 9 } } });
    const text = generated(label)['validators.ts']!;
    expect(text).toContain(
      "export function validateLabel(value: unknown, path = '', resourceType?: string)",
    );
    expect(typecheck(generated(label))).toEqual([]);
  });
});

describe('emitValidators on the committed schemas', () => {
  const root = path.join(__dirname, '..');
  const real = buildModel(
    loadSchemas(
      path.join(root, 'schemas'),
      path.join(root, 'overrides.json'),
      path.join(root, 'variants.json'),
    ),
  );
  const text = emitValidators(real);

  it('compiles every pattern the real emission carries, each written once', () => {
    const patterns = new Set<string>();
    const walk = (t: TypeRef): void => {
      if (t.kind === 'string' && t.pattern !== undefined) patterns.add(t.pattern);
      else if (t.kind === 'array') walk(t.items);
      else if (t.kind === 'map') {
        // A map's key pattern is checked on every key, so it is compiled like a member pattern.
        patterns.add(t.keyPattern);
        walk(t.values);
      }
    };
    for (const s of real.structs) {
      for (const m of s.members) walk(m.type);
      for (const perMember of Object.values(s.constraintVariants))
        for (const set of Object.values(perMember))
          if (set.pattern !== undefined) patterns.add(set.pattern);
    }
    expect(patterns.size).toBeGreaterThan(10);
    for (const p of patterns) {
      expect(() => new RegExp(p, 'u')).not.toThrow();
      expect(text.split(`new RegExp(${lit(p)}, 'u')`)).toHaveLength(2);
    }
    expect(text.match(/new RegExp\(/g)).toHaveLength(patterns.size);
  });

  it('refuses a SourceTableMap key with a space and accepts one without, as CloudFormation does', () => {
    // Six of the nine maps carry ^[0-9a-zA-Z-]*$ ; DataPrepConfiguration.SourceTableMap is one of them.
    const files = { ...emitAll(real, EMPTY_API_NAMES), 'validators.ts': text };
    const g = loadGenerated(files, 'validators.ts');
    try {
      const violations = (g.mod as Validators).validateDataPrepConfiguration!({
        SourceTableMap: { 'my table': {}, 'my-table': {} },
      });
      const keyViolations = violations.filter((v) => v.message.startsWith('map key '));
      expect(keyViolations).toEqual([
        {
          path: '/SourceTableMap/my table',
          message: 'map key "my table" does not match pattern ^[0-9a-zA-Z-]*$',
        },
      ]);
    } finally {
      fs.rmSync(g.dir, { recursive: true, force: true });
    }
  });
});
