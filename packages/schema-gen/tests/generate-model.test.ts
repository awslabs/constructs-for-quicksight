// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { complianceViolations } from '../src/compliance';
import { buildModel, docText, Model, PATTERN_FLAGS } from '../src/generate-model';
import * as loadModule from '../src/load';
import { deepMerge, loadDocuments, LoadResult, loadSchemas, Overrides } from '../src/load';
import { QUICKSIGHT_TYPES, RegistrySchema, SchemaNode } from '../src/types';
import { fixtureSchema, loadFixture } from './fixtures/load-fixture';
import { bounded as boundedRefusal } from './helpers/json-document-messages';
import {
  collisionRefusal,
  EITHER_HOISTED,
  entryNamed,
  entryToAdd,
  heldNameRemedy,
  refusalOf,
} from './helpers/refusal';

const model = () => buildModel(loadFixture());
const struct = (name: string) => model().structs.find((s) => s.name === name)!;
const member = (s: string, cfn: string) => struct(s).members.find((m) => m.cfnName === cfn)!;

/** 'identical' when the two models serialize to the same bytes, else the first differing window. */
function firstDifference(a: Model, b: Model): string {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  if (x === y) return 'identical';
  let i = 0;
  while (x[i] === y[i]) i++;
  return `at ${i}: ${x.slice(Math.max(0, i - 40), i + 80)} <> ${y.slice(Math.max(0, i - 40), i + 80)}`;
}

const VARIANT_SENTENCE =
  '<p>This is a variant type structure. For this structure to be valid, only one of the attributes can be non-null.</p>';

describe('buildModel on the fixture', () => {
  it('emits every object definition, hoisted type and the resource struct, sorted, and no struct for a map definition', () => {
    expect(model().structs.map((s) => s.name)).toEqual([
      'CircleShape',
      'GradientFill',
      'Item',
      'Label',
      'Options',
      'Shape',
      'SolidFill',
      'SquareShape',
      'WidgetDefinition',
      'WidgetResource',
    ]);
    expect(struct('Options').origin).toBe('hoisted');
    expect(struct('WidgetResource').origin).toBe('resource');
    expect(struct('Item').origin).toBe('definition');
  });

  it('emits enums for definitions and inline enums, with UPPER_SNAKE members and schema values', () => {
    const enums = model().enums;
    expect(enums.map((e) => e.name)).toEqual([
      'Alignment',
      'Density',
      'LabelSize',
      'ModeA',
      'ModeB',
    ]);
    expect(enums.find((e) => e.name === 'Alignment')!.members).toEqual([
      { name: 'AUTO', value: 'Auto' },
      { name: 'LEFT', value: 'LEFT' },
      { name: 'RIGHT', value: 'RIGHT' },
    ]);
    expect(enums.find((e) => e.name === 'ModeB')!.members.map((m) => m.value)).toEqual([
      'SLOW',
      'ADAPTIVE',
    ]);
  });

  it('resolves member types and constraints', () => {
    expect(member('WidgetDefinition', 'Name')).toEqual({
      cfnName: 'Name',
      name: 'name',
      required: true,
      doc: 'Display name.',
      type: { kind: 'string', minLength: 1, maxLength: 64, pattern: '^[\\w\\-]+$' },
    });
    expect(member('WidgetDefinition', 'Items').type).toEqual({
      kind: 'array',
      items: { kind: 'struct', name: 'Item' },
      minItems: 1,
      maxItems: 5,
    });
    expect(member('WidgetDefinition', 'Weight')).toMatchObject({
      required: false,
      defaultValue: 50,
      type: { kind: 'number', integer: true, minimum: 0, maximum: 100 },
    });
    expect(member('WidgetDefinition', 'Ratio').type).toEqual({
      kind: 'number',
      integer: false,
      minimum: 0.5,
    });
    expect(member('WidgetDefinition', 'Visible').type).toEqual({ kind: 'boolean' });
    expect(member('WidgetDefinition', 'Alignment').type).toEqual({
      kind: 'enum',
      name: 'Alignment',
    });
    expect(member('WidgetDefinition', 'Label').type).toEqual({ kind: 'struct', name: 'Label' });
    expect(member('WidgetDefinition', 'Tags').type).toEqual({
      kind: 'map',
      values: { kind: 'struct', name: 'Label' },
      keyPattern: '^[a-z]+$',
    });
    expect(member('WidgetResource', 'Labels').type).toEqual({
      kind: 'map',
      values: { kind: 'struct', name: 'Label' },
      keyPattern: '^[0-9a-zA-Z-]*$',
    });
    expect(member('WidgetResource', 'CreatedTime').type).toEqual({
      kind: 'string',
      format: 'date-time',
    });
  });

  it('renames reserved members and records the flat name table', () => {
    expect(member('WidgetDefinition', 'From').name).toBe('fromProp');
    expect(model().memberNames).toContainEqual(['fromProp', 'From']);
    expect(model().memberNames).toContainEqual(['widgetId', 'WidgetId']);
    const camels = model().memberNames.map(([c]) => c);
    expect(camels).toEqual([...camels].sort());
  });

  it('marks described variants and listed variants, and nothing else', () => {
    expect(struct('Shape').variant).toBe(true);
    expect(struct('Label').variant).toBe(false);
    expect(model().variants).toEqual(['Shape']);
    const listed = buildModel(loadFixture((s) => s, ['Shape']));
    expect(listed.variants).toEqual(['Shape']);
    expect(() => loadFixture((s) => s, ['Fill'])).toThrow(
      'variants.json: "Fill" is not a definition',
    );
  });

  it('builds the resource struct and its metadata from the top-level properties', () => {
    const res = struct('WidgetResource');
    expect(res.members.map((m) => m.cfnName)).toEqual([
      'Arn',
      'AwsAccountId',
      'CreatedTime',
      'Definition',
      'Labels',
      'Shape',
      'WidgetId',
    ]);
    expect(member('WidgetResource', 'AwsAccountId').required).toBe(true);
    expect(member('WidgetResource', 'Arn').required).toBe(false);
    expect(model().resources).toEqual([
      {
        short: 'Widget',
        typeName: 'AWS::Fixture::Widget',
        structName: 'WidgetResource',
        primaryIdentifier: ['AwsAccountId', 'WidgetId'],
        readOnlyProperties: ['Arn', 'CreatedTime'],
        createOnlyProperties: ['AwsAccountId', 'WidgetId'],
        writeOnlyProperties: ['Definition'],
        required: ['AwsAccountId', 'WidgetId'],
        definitionType: 'WidgetDefinition',
      },
    ]);
  });

  it('strips HTML from descriptions and escapes a comment terminator', () => {
    expect(struct('WidgetDefinition').doc).toBe('The definition of a widget. See the docs.');
    expect(docText('<p>a &lt;b&gt; &amp; c */ d</p>')).toBe('a &lt;b> & c *\\/ d');
    expect(docText(undefined)).toBeUndefined();
  });
});

describe('docText', () => {
  it('writes the < of a decoded &lt; as &lt; again, so an escaped tag stays text', () => {
    expect(docText('a &lt;script&gt;x&lt;/script&gt; b')).toBe('a &lt;script>x&lt;/script> b');
  });

  it('removes a tag written inside another tag, and writes an unclosed < as &lt;', () => {
    expect(docText('<scr<b>ipt>x')).toBe('ipt>x');
    expect(docText('x <y')).toBe('x &lt;y');
  });

  it('keeps the words, decodes other entities, and gives undefined when no text is left', () => {
    expect(docText('<p>Bold <b>text</b> &amp; more</p>')).toBe('Bold text & more');
    expect(docText('<p></p>')).toBeUndefined();
  });

  it('escapes a comment terminator', () => {
    expect(docText('a */ b')).toBe('a *\\/ b');
  });
});

describe('buildModel refusals', () => {
  const withDef =
    (name: string, def: SchemaNode) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: { ...s.definitions, [name]: def },
    });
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

  // A oneOf is JSON Schema's "exactly this branch, unwrapped"; a hoisted wrapper struct would write
  // `Fill: { SolidFill: {...} }` instead of `Fill: {...}`. No committed schema carries one, so each
  // shape is refused: the generator has no unwrapped-union output today.
  it.each([
    ['object refs', [{ $ref: '#/definitions/SolidFill' }, { $ref: '#/definitions/GradientFill' }]],
    ['enum refs', [{ $ref: '#/definitions/ModeA' }, { $ref: '#/definitions/ModeB' }]],
    [
      'mixed object and enum refs',
      [{ $ref: '#/definitions/SolidFill' }, { $ref: '#/definitions/ModeA' }],
    ],
    ['an inline branch', [{ type: 'string' as const }, { $ref: '#/definitions/ModeA' }]],
  ])('refuses a oneOf of %s', (_label, oneOf) => {
    expect(() => buildModel(loadFixture(withMember('Choice', { oneOf })))).toThrow(
      'WidgetDefinition.Choice: unsupported keyword oneOf',
    );
  });

  it('refuses a oneOf on a definition member reached through an array of items', () => {
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Many', {
            type: 'array',
            items: { oneOf: [{ $ref: '#/definitions/SolidFill' }] },
          }),
        ),
      ),
    ).toThrow('WidgetDefinition.Many.items: unsupported keyword oneOf');
  });

  it('refuses a $ref node that carries a keyword other than $ref and description', () => {
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Pinned', { $ref: '#/definitions/Label', maxLength: 4 } as SchemaNode),
        ),
      ),
    ).toThrow('WidgetDefinition.Pinned: $ref node carries sibling keyword maxLength');
    // description is the one sibling a $ref may carry.
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Described', { $ref: '#/definitions/Label', description: '<p>x</p>' }),
        ),
      ),
    ).not.toThrow();
  });

  it('refuses enum on a scalar that is not a string', () => {
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Level', { type: 'integer', enum: [1, 2] } as unknown as SchemaNode),
        ),
      ),
    ).toThrow('WidgetDefinition.Level: unsupported keyword enum');
    expect(() =>
      buildModel(
        loadFixture(withMember('Flag', { type: 'boolean', enum: [true] } as unknown as SchemaNode)),
      ),
    ).toThrow('WidgetDefinition.Flag: unsupported keyword enum');
  });

  it('refuses an object that carries both properties and patternProperties', () => {
    const both: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: { X: { type: 'string' } },
      patternProperties: { '^a$': { type: 'string' } },
    };
    expect(() => buildModel(loadFixture(withMember('Both', both)))).toThrow(
      'WidgetDefinition.Both: object with both properties and patternProperties',
    );
    expect(() => buildModel(loadFixture(withDef('BothDef', both)))).toThrow(
      'definition "BothDef": object with both properties and patternProperties',
    );
  });

  it('refuses allOf and anyOf', () => {
    expect(() =>
      buildModel(loadFixture(withMember('All', { allOf: [{ $ref: '#/definitions/Label' }] }))),
    ).toThrow('WidgetDefinition.All: unsupported keyword allOf');
    expect(() =>
      buildModel(loadFixture(withMember('Any', { anyOf: [{ $ref: '#/definitions/Label' }] }))),
    ).toThrow('WidgetDefinition.Any: unsupported keyword anyOf');
  });

  it('builds an object definition with no members as a struct with none, whatever the body count', () => {
    // One rule on both loader paths: "an object with no members is a struct with none". The two live
    // definitions (AxisDisplayDataDrivenRange, AllSheetsFilterScopeConfiguration) are in three schemas
    // each, so the multi-body path was the only one that built them; the single-body path refused.
    const empty = buildModel(
      loadFixture(withDef('Empty', { type: 'object', additionalProperties: false })),
    ).structs.find((s) => s.name === 'Empty')!;
    expect(empty).toMatchObject({ name: 'Empty', origin: 'definition', members: [] });
    const added = buildModel(
      loadDocuments(
        [{ short: 'Widget', typeName: 'AWS::Fixture::Widget', schema: fixtureSchema() }],
        { add: { Added: { type: 'object', additionalProperties: false } }, patch: {} },
        [],
      ),
    ).structs.find((s) => s.name === 'Added')!;
    expect(added).toMatchObject({ name: 'Added', origin: 'definition', members: [] });
  });

  it('still refuses a member-level inline object with neither properties nor patternProperties', () => {
    expect(() =>
      buildModel(
        loadFixture(withMember('NoMembers', { type: 'object', additionalProperties: false })),
      ),
    ).toThrow('WidgetDefinition.NoMembers: object with neither properties nor patternProperties');
  });

  it('refuses an open object (additionalProperties not false)', () => {
    expect(() =>
      buildModel(
        loadFixture(
          withDef('Open', {
            type: 'object',
            properties: { X: { type: 'string' } },
            additionalProperties: true,
          }),
        ),
      ),
    ).toThrow(
      'definition "Open": additionalProperties must be false for an object with properties',
    );
    expect(() =>
      buildModel(
        loadFixture(withMember('Loose', { type: 'object', properties: { X: { type: 'string' } } })),
      ),
    ).toThrow(
      'WidgetDefinition.Loose: additionalProperties must be false for an object with properties',
    );
  });

  it('refuses a resource root that is not closed', () => {
    expect(() => buildModel(loadFixture((s) => ({ ...s, additionalProperties: true })))).toThrow(
      'WidgetResource: additionalProperties must be false for an object with properties',
    );
  });

  it('refuses a map with two key patterns', () => {
    expect(() =>
      buildModel(
        loadFixture(
          withMember('TwoKeys', {
            type: 'object',
            patternProperties: { '^a$': { type: 'string' }, '^b$': { type: 'string' } },
          }),
        ),
      ),
    ).toThrow('WidgetDefinition.TwoKeys: map with 2 key patterns, expected 1');
  });

  it('refuses a hoisted name that collides with a definition', () => {
    // Both inline objects are closed (`additionalProperties: false`): an open object is a refusal
    // of its own, and these two cases are about the NAME, so they must not trip that rule first.
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Label2', {
            type: 'object',
            additionalProperties: false,
            properties: { X: { type: 'string' } },
          }),
        ),
      ),
    ).not.toThrow();
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Item', {
            type: 'object',
            additionalProperties: false,
            properties: { X: { type: 'string' } },
          }),
        ),
      ),
    ).toThrow('type name collision: "Item" is both definition and hoisted WidgetDefinition/Item');
  });

  it('says what resolves a hoisted-name collision: an entry under rename.hoisted in overrides.json, keyed by the member', () => {
    // Read from generate-model.ts: hoistName adds the remedy to the collision, an entry keyed by the path of the member the type
    // hangs from.
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Item', {
            type: 'object',
            additionalProperties: false,
            properties: { X: { type: 'string' } },
          }),
        ),
      ),
    ).toThrow(
      /hoisted WidgetDefinition\/Item; .*"WidgetDefinition\.Item".* rename\.hoisted in overrides\.json/,
    );
  });

  it('refuses a member without a type that carries a keyword beside a description, listed or not', () => {
    // A member with no type is a JSON document only when overrides.json lists its path, and then only with a description beside
    // it (tests/json-document.test.ts); a keyword beside the description stops it either way. Unlisted, the refusal is the plain
    // one with no entry to add, since no entry would let the member through (the one for a description alone adds it); listed, it
    // names the keyword.
    const mutate = withMember('Untyped', { description: '<p>nothing</p>', minLength: 1 });
    expect(refusalOf(() => buildModel(loadFixture(mutate)))).toBe(
      'WidgetDefinition.Untyped: no type or $ref',
    );
    const listed: Overrides = { add: {}, patch: {}, json: ['WidgetDefinition.Untyped'] };
    expect(refusalOf(() => buildModel(loadFixture(mutate, [], listed)))).toBe(
      boundedRefusal('WidgetDefinition.Untyped', 'minLength'),
    );
  });

  it('refuses two enum values that become one member, naming both values and the enum', () => {
    const planted = { type: 'string' as const, enum: ['en-US', 'en_US'] };
    expect(() => buildModel(loadFixture(withDef('Locale', planted)))).toThrow(
      'enum "Locale": values "en-US" and "en_US" both become member EN_US',
    );
    expect(() => buildModel(loadFixture(withMember('Region', planted)))).toThrow(
      'enum "Region": values "en-US" and "en_US" both become member EN_US',
    );
  });

  it('refuses an enum value with no letter or digit', () => {
    expect(() =>
      buildModel(loadFixture(withDef('Odd', { type: 'string', enum: ['A', '--'] }))),
    ).toThrow('enum value "--" has no letter or digit');
  });

  it('refuses two members that camelCase to one name, naming both CloudFormation names', () => {
    expect(() => buildModel(loadFixture(withMember('FromProp', { type: 'string' })))).toThrow(
      'camelCase collision: "FromProp" and "From" both become "fromProp"',
    );
  });
});

describe('buildModel keyword allowlist', () => {
  const withDef =
    (name: string, def: SchemaNode) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: { ...s.definitions, [name]: def },
    });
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
  const node = (n: object) => n as SchemaNode;

  it('refuses a oneOf on an object definition of neither mapped shape, and on the resource root', () => {
    // A branch that requires both members is no shape the loader reads; a oneOf whose branches each require one member is read as a variant.
    const two = node({
      type: 'object',
      additionalProperties: false,
      properties: { A: { type: 'string' }, B: { type: 'string' } },
      oneOf: [{ required: ['A', 'B'] }, { required: ['B'] }],
    });
    expect(() => buildModel(loadFixture(withDef('Two', two)))).toThrow(
      'definition "Two" in Widget: oneOf is supported in two shapes only',
    );
    expect(() =>
      buildModel(loadFixture((s) => ({ ...s, ...node({ oneOf: [{ required: ['Arn'] }] }) }))),
    ).toThrow('resource Widget: unsupported keyword oneOf');
  });

  it.each([
    ['a const on a string member', 'Pinned', { type: 'string', const: 'x' }, 'const'],
    [
      'uniqueItems on an array member',
      'Many',
      { type: 'array', items: { type: 'string' }, uniqueItems: true },
      'uniqueItems',
    ],
    ['multipleOf on a number member', 'Step', { type: 'number', multipleOf: 2 }, 'multipleOf'],
    ['a not on a boolean member', 'Neg', { type: 'boolean', not: { type: 'string' } }, 'not'],
    ['minItems-style bounds on a string', 'Bad', { type: 'string', minItems: 1 }, 'minItems'],
    ['properties on a scalar', 'Bad2', { type: 'string', properties: {} }, 'properties'],
    // One keyword list per type: a keyword another type reads would otherwise vanish silently.
    ['maxLength on an integer', 'IntLen', { type: 'integer', maxLength: 5 }, 'maxLength'],
    ['format double on a number', 'Dbl', { type: 'number', format: 'double' }, 'format'],
    ['format int32 on an integer', 'I32', { type: 'integer', format: 'int32' }, 'format'],
    ['format float on an integer', 'Flt', { type: 'integer', format: 'float' }, 'format'],
    ['minimum on a string', 'StrMin', { type: 'string', minimum: 1 }, 'minimum'],
    ['pattern on a boolean', 'BoolPat', { type: 'boolean', pattern: 'x' }, 'pattern'],
    ['minimum on a boolean', 'BoolMin', { type: 'boolean', minimum: 0 }, 'minimum'],
    [
      'title on an object',
      'Titled',
      {
        type: 'object',
        additionalProperties: false,
        properties: { X: { type: 'string' } },
        title: 't',
      },
      'title',
    ],
    [
      'required on a map',
      'MapReq',
      {
        type: 'object',
        additionalProperties: false,
        patternProperties: { '^a$': { type: 'string' } },
        required: ['a'],
      },
      'required',
    ],
    [
      'title on a map',
      'MapTitle',
      {
        type: 'object',
        additionalProperties: false,
        patternProperties: { '^a$': { type: 'string' } },
        title: 't',
      },
      'title',
    ],
  ])('refuses %s, naming the member and the keyword', (_label, member, body, keyword) => {
    expect(() => buildModel(loadFixture(withMember(member, node(body))))).toThrow(
      `WidgetDefinition.${member}: unsupported keyword ${keyword}`,
    );
  });

  it('admits format int64 on an integer or number as a named no-op, and models nothing for it', () => {
    // The two live sites: IntegerDatasetParameterDefaultValues.StaticValues.items and
    // NewDefaultValues.IntegerStaticValues.items (both integer). The validators check no format.
    for (const type of ['integer', 'number'] as const) {
      const m = buildModel(
        loadFixture(withMember('Wide', node({ type: 'array', items: { type, format: 'int64' } }))),
      );
      const wide = m.structs
        .find((x) => x.name === 'WidgetDefinition')!
        .members.find((x) => x.cfnName === 'Wide')!;
      expect(wide.type).toEqual({
        kind: 'array',
        items: { kind: 'number', integer: type === 'integer' },
      });
    }
  });

  it('refuses a keyword on an items node and on a map value, naming the path', () => {
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Many', node({ type: 'array', items: { type: 'number', multipleOf: 2 } })),
        ),
      ),
    ).toThrow('WidgetDefinition.Many.items: unsupported keyword multipleOf');
    expect(() =>
      buildModel(
        loadFixture(
          withMember(
            'Bag',
            node({ type: 'object', patternProperties: { '^a$': { type: 'string', const: 'x' } } }),
          ),
        ),
      ),
    ).toThrow('WidgetDefinition.Bag.values: unsupported keyword const');
  });

  it('refuses a keyword on a scalar or object definition', () => {
    expect(() =>
      buildModel(loadFixture(withDef('Pin', node({ type: 'string', enum: ['A'], const: 'A' })))),
    ).toThrow('definition "Pin": unsupported keyword const');
    expect(() =>
      buildModel(
        loadFixture(
          withDef(
            'Obj',
            node({
              type: 'object',
              additionalProperties: false,
              properties: { A: { type: 'string' } },
              not: {},
            }),
          ),
        ),
      ),
    ).toThrow('definition "Obj": unsupported keyword not');
  });

  it('refuses a map-size bound on an object that has properties', () => {
    expect(() =>
      buildModel(
        loadFixture(
          withMember(
            'Sized',
            node({
              type: 'object',
              additionalProperties: false,
              properties: { X: { type: 'string' } },
              minProperties: 1,
            }),
          ),
        ),
      ),
    ).toThrow('WidgetDefinition.Sized: unsupported keyword minProperties');
  });

  it('admits the known no-ops and constraint data the committed schemas carry', () => {
    const m = buildModel(
      loadFixture((s) =>
        withMember(
          'Ordered',
          node({ type: 'array', insertionOrder: false, items: { type: 'number', default: 0 } }),
        )({
          ...s,
          ...node({
            $comment: 'x',
            deprecatedProperties: [],
            tagging: {},
            handlers: {},
            sourceUrl: 'u',
          }),
        }),
      ),
    );
    expect(
      m.structs.find((x) => x.name === 'WidgetDefinition')!.members.map((x) => x.cfnName),
    ).toContain('Ordered');
  });

  it('models the entry-count bounds of a map, inline and through a $ref', () => {
    const bounded = node({
      type: 'object',
      additionalProperties: false,
      patternProperties: { '^a$': { type: 'string' } },
      minProperties: 1,
      maxProperties: 3,
    });
    const m = buildModel(
      loadFixture((s) =>
        withMember('Bag', node({ $ref: '#/definitions/Bounded' }))(withDef('Bounded', bounded)(s)),
      ),
    );
    const bag = m.structs
      .find((x) => x.name === 'WidgetDefinition')!
      .members.find((x) => x.cfnName === 'Bag')!;
    expect(bag.type).toEqual({
      kind: 'map',
      keyPattern: '^a$',
      values: { kind: 'string' },
      minProperties: 1,
      maxProperties: 3,
    });
    const inline = buildModel(loadFixture(withMember('Inline', bounded)))
      .structs.find((x) => x.name === 'WidgetDefinition')!
      .members.find((x) => x.cfnName === 'Inline')!;
    expect(inline.type).toMatchObject({ kind: 'map', minProperties: 1, maxProperties: 3 });
    // Unbounded maps carry no bound fields.
    expect(
      Object.keys(
        model()
          .structs.find((x) => x.name === 'WidgetDefinition')!
          .members.find((x) => x.cfnName === 'Tags')!.type,
      ),
    ).toEqual(['kind', 'keyPattern', 'values']);
  });
});

describe('buildModel keywords on a string with an enum', () => {
  const node = (n: object) => n as SchemaNode;
  const withMember =
    (member: string, body: SchemaNode) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: {
        ...s.definitions,
        WidgetDefinition: {
          ...s.definitions.WidgetDefinition!,
          properties: { ...s.definitions.WidgetDefinition!.properties, [member]: body },
        },
      },
    });
  const withDef =
    (name: string, def: SchemaNode) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: { ...s.definitions, [name]: def },
    });

  it.each([
    ['minLength', { minLength: 1 }],
    ['maxLength', { maxLength: 4 }],
    ['pattern', { pattern: '^A' }],
    ['format', { format: 'date-time' }],
  ])('refuses %s on an inline enum string, which would otherwise be lost', (kw, extra) => {
    expect(() =>
      buildModel(
        loadFixture(withMember('Pinned', node({ type: 'string', enum: ['A', 'B'], ...extra }))),
      ),
    ).toThrow(`WidgetDefinition.Pinned: unsupported keyword ${kw}`);
    expect(() =>
      buildModel(loadFixture(withDef('Pin', node({ type: 'string', enum: ['A'], ...extra })))),
    ).toThrow(`definition "Pin": unsupported keyword ${kw}`);
  });

  it('still admits a description and a default on an enum string, and the keywords on a plain string', () => {
    const m = buildModel(
      loadFixture((s) =>
        withMember(
          'Plain',
          node({ type: 'string', minLength: 1, pattern: '^a', format: 'x' }),
        )(
          withMember(
            'Pinned',
            node({ type: 'string', enum: ['A'], description: 'd', default: 'A' }),
          )(s),
        ),
      ),
    );
    expect(m.enums.map((e) => e.name)).toContain('Pinned');
  });
});

describe('buildModel patterns are compiled at generation time', () => {
  const node = (n: object) => n as SchemaNode;
  const withMember =
    (member: string, body: SchemaNode) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: {
        ...s.definitions,
        WidgetDefinition: {
          ...s.definitions.WidgetDefinition!,
          properties: { ...s.definitions.WidgetDefinition!.properties, [member]: body },
        },
      },
    });

  it('refuses a pattern that JavaScript cannot compile, naming the member and the engine message', () => {
    expect(() =>
      buildModel(loadFixture(withMember('Bad', node({ type: 'string', pattern: '^(a' })))),
    ).toThrow(
      /^invalid pattern on WidgetDefinition\.Bad \(compiled with the u flag\): .*Unterminated group/,
    );
  });

  it('refuses a pattern that is valid without the u flag and not with it, naming the member, the flag and the remedy', () => {
    // An identity escape of punctuation (`\_`) is literal text without u and a SyntaxError with it. The generator does not
    // rewrite the pattern: a dropped backslash could create syntax the schema author never wrote (`a{2\,3}` is literal text
    // without u and a quantifier once the backslash goes), so the pattern is replaced through overrides.json.
    expect(PATTERN_FLAGS).toBe('u');
    expect(() => new RegExp('^a\\_b$')).not.toThrow();
    expect(() => new RegExp('^a\\_b$', PATTERN_FLAGS)).toThrow();
    expect(() =>
      buildModel(
        loadFixture(withMember('Esc', node({ type: 'string', pattern: '^[a-z]\\_\\d\\:$' }))),
      ),
    ).toThrow(
      /^invalid pattern on WidgetDefinition\.Esc \(compiled with the u flag\): .*; replace the upstream pattern through overrides\.json \(patch: \{"WidgetDefinition":\{"properties":\{"Esc":\{"pattern":"\.\.\."\}\}\}\}\)$/,
    );
  });

  // overrides.json `patch` reaches a definition by its name and the properties of a resource by its <Short>Resource name, so the
  // refusal names the arm that can reach the member the pattern sits on.
  const badResourceMember = (s: RegistrySchema): RegistrySchema => ({
    ...s,
    properties: { ...s.properties, WidgetId: { type: 'string', pattern: '^a\\_b$' } },
  });

  it('names the resource arm of overrides.json when the pattern sits on a resource-level property', () => {
    expect(() => buildModel(loadFixture(badResourceMember))).toThrow(
      /^invalid pattern on WidgetResource\.WidgetId \(compiled with the u flag\): .*; replace the upstream pattern through overrides\.json \(patch: \{"WidgetResource":\{"WidgetId":\{"pattern":"\.\.\."\}\}\}\)$/,
    );
  });

  it('names the items level when the pattern sits on the items of a definition member', () => {
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Many', node({ type: 'array', items: { type: 'string', pattern: '[' } })),
        ),
      ),
    ).toThrow(
      /\(patch: \{"WidgetDefinition":\{"properties":\{"Many":\{"items":\{"pattern":"\.\.\."\}\}\}\}\}\)$/,
    );
  });

  it('builds once the remedy the message names is applied, for a resource property and for a definition member', () => {
    const patched = buildModel(
      loadFixture(badResourceMember, [], {
        add: {},
        patch: { WidgetResource: { WidgetId: { pattern: '^[a-z]+$' } } },
      }),
    );
    const widgetId = patched.structs
      .find((s) => s.name === 'WidgetResource')!
      .members.find((m) => m.cfnName === 'WidgetId')!;
    expect(widgetId.type).toMatchObject({ kind: 'string', pattern: '^[a-z]+$' });
    const esc = withMember('Esc', node({ type: 'string', pattern: '^[a-z]\\_$' }));
    expect(() => buildModel(loadFixture(esc))).toThrow('invalid pattern on WidgetDefinition.Esc');
    const fixed = buildModel(
      loadFixture(esc, [], {
        add: {},
        patch: { WidgetDefinition: { properties: { Esc: { pattern: '^[a-z]+$' } } } },
      }),
    );
    const escMember = fixed.structs
      .find((s) => s.name === 'WidgetDefinition')!
      .members.find((m) => m.cfnName === 'Esc')!;
    expect(escMember.type).toMatchObject({ kind: 'string', pattern: '^[a-z]+$' });
  });

  const messageOf = (build: () => unknown): string => {
    try {
      build();
    } catch (err) {
      return (err as Error).message;
    }
    return '';
  };
  const badKeys = node({
    type: 'object',
    additionalProperties: false,
    patternProperties: { '^a{': { type: 'string' } },
  });

  it('refuses a map key pattern that cannot compile with the u flag, naming the member and saying it is the key pattern', () => {
    expect(() => buildModel(loadFixture(withMember('BadKeys', badKeys)))).toThrow(
      /^invalid pattern on WidgetDefinition\.BadKeys \(key pattern\) \(compiled with the u flag\): /,
    );
  });

  // No overrides.json form edits a map key pattern in place: a patch deep-merges and never removes a key, so a patched
  // patternProperties keeps the upstream key beside the new one. An inline map has no definition to replace, so its refusal names
  // a generator change; a $ref'd map definition is replaced whole by an add and a repointing patch, which the refusal prints.
  it('gives a key-pattern refusal a remedy that exists, and leaves the member-pattern remedy naming overrides.json', () => {
    const key = messageOf(() => buildModel(loadFixture(withMember('BadKeys', badKeys))));
    expect(key).toMatch(
      /; no overrides\.json section replaces an inline map's key pattern \(a patch merges and never removes the upstream key\), so the remedy is a generator change with a red test first$/,
    );
    expect(key).not.toContain('replace the upstream pattern through overrides.json');
    expect(key).not.toContain('(patch:');
    // The same refusal reached through a $ref'd map definition.
    const viaRef = messageOf(() =>
      buildModel(
        loadFixture((s) => ({
          ...withMember('Keyed', node({ $ref: '#/definitions/KeyedMap' }))(s),
          definitions: {
            ...withMember('Keyed', node({ $ref: '#/definitions/KeyedMap' }))(s).definitions,
            KeyedMap: badKeys,
          },
        })),
      ),
    );
    expect(viaRef).toMatch(/^invalid pattern on .*\(key pattern\) \(compiled with the u flag\): /);
    // A map that is its own definition is replaced whole: add a corrected copy, repoint the referring member.
    expect(viaRef).not.toContain('generator change');
    expect(viaRef).toContain('add a corrected copy');
    // Must-not-flag: a member pattern still names the overrides.json remedy, which works.
    const member = messageOf(() =>
      buildModel(loadFixture(withMember('Esc', node({ type: 'string', pattern: '^a\\_b$' })))),
    );
    expect(member).toContain('; replace the upstream pattern through overrides.json (patch: ');
    expect(member).not.toContain('no overrides.json section replaces');
  });

  // The key-pattern override is proven the way the value-pattern patch is: the printed `add` and `patch`, with "..." replaced by
  // a valid key pattern, go through the loader and the builder, and the member builds as a map with the corrected key.
  it('builds once the printed add-and-repoint override replaces the key pattern of a $ref map definition', () => {
    const keyed = (s: RegistrySchema): RegistrySchema => {
      const base = withMember('Keyed', node({ $ref: '#/definitions/KeyedMap' }))(s);
      return {
        ...base,
        definitions: {
          ...base.definitions,
          KeyedMap: node({
            type: 'object',
            additionalProperties: false,
            patternProperties: { '^a{': { type: 'string', maxLength: 5 } },
          }),
        },
      };
    };
    const message = messageOf(() => buildModel(loadFixture(keyed)));
    const found = /\(add: (.*?), patch: (.*)\)$/.exec(message);
    if (found === null) throw new Error(`no add and patch in: ${message}`);
    const fill = (text: string): Record<string, unknown> =>
      JSON.parse(text.replace('"..."', () => JSON.stringify('^[a-z]+$'))) as Record<
        string,
        unknown
      >;
    expect(JSON.parse(found[2]!)).toEqual({
      WidgetDefinition: { properties: { Keyed: { $ref: '#/definitions/KeyedMapFixed' } } },
    });
    const built = buildModel(
      loadFixture(keyed, [], { add: fill(found[1]!), patch: fill(found[2]!) }),
    );
    const keyedMember = built.structs
      .find((s) => s.name === 'WidgetDefinition')!
      .members.find((x) => x.cfnName === 'Keyed')!;
    expect(keyedMember.type).toMatchObject({
      kind: 'map',
      keyPattern: '^[a-z]+$',
      values: { kind: 'string', maxLength: 5 },
    });
  });

  // A map definition several members refer to is replaced once, and every referrer is repointed in the same override: a remedy that
  // repoints one member leaves the next referrer refusing again. The corrected copy takes a name no definition holds.
  describe('the key-pattern remedy for a map definition that several members reference', () => {
    const badMap = () =>
      node({
        type: 'object',
        additionalProperties: false,
        patternProperties: { '^a{': { type: 'string', maxLength: 5 } },
      });
    const ref = node({ $ref: '#/definitions/KeyedMap' });
    const referrers =
      (extra: Record<string, SchemaNode> = {}) =>
      (s: RegistrySchema): RegistrySchema => {
        const base = withMember('Other', ref)(withMember('Keyed', ref)(s));
        return {
          ...base,
          definitions: {
            ...withMember('List', node({ type: 'array', items: ref }))(base).definitions,
            KeyedMap: badMap(),
            ...extra,
          },
          properties: { ...base.properties, Bag: ref },
        };
      };
    const fill = (text: string): Record<string, unknown> =>
      JSON.parse(text.replace('"..."', () => JSON.stringify('^[a-z]+$'))) as Record<
        string,
        unknown
      >;
    const printed = (mutate: (s: RegistrySchema) => RegistrySchema) => {
      const message = messageOf(() => buildModel(loadFixture(mutate)));
      const found = /\(add: (.*?), patch: (.*)\)$/.exec(message);
      if (found === null) throw new Error(`no add and patch in: ${message}`);
      return { add: fill(found[1]!), patch: fill(found[2]!) };
    };
    const typeOf = (m: Model, owner: string, cfn: string) =>
      m.structs.find((s) => s.name === owner)!.members.find((x) => x.cfnName === cfn)!.type;

    it('repoints every referrer: two definition members, array items, and a resource property', () => {
      const { add, patch } = printed(referrers());
      expect(patch).toEqual({
        WidgetDefinition: {
          properties: {
            Keyed: { $ref: '#/definitions/KeyedMapFixed' },
            List: { items: { $ref: '#/definitions/KeyedMapFixed' } },
            Other: { $ref: '#/definitions/KeyedMapFixed' },
          },
        },
        WidgetResource: { Bag: { $ref: '#/definitions/KeyedMapFixed' } },
      });
      const built = buildModel(loadFixture(referrers(), [], { add, patch }));
      const fixedMap = { kind: 'map', keyPattern: '^[a-z]+$', values: { kind: 'string' } };
      expect(typeOf(built, 'WidgetDefinition', 'Keyed')).toMatchObject(fixedMap);
      expect(typeOf(built, 'WidgetDefinition', 'Other')).toMatchObject(fixedMap);
      expect(typeOf(built, 'WidgetDefinition', 'List')).toMatchObject({
        kind: 'array',
        items: fixedMap,
      });
      expect(typeOf(built, 'WidgetResource', 'Bag')).toMatchObject(fixedMap);
    });

    it('names the copy with a suffix no definition holds', () => {
      const taken = {
        KeyedMapFixed: node({
          type: 'object',
          additionalProperties: false,
          patternProperties: { '^a$': { type: 'string' } },
        }),
        KeyedMapFixed2: node({
          type: 'object',
          additionalProperties: false,
          patternProperties: { '^b$': { type: 'string' } },
        }),
      };
      const { add, patch } = printed(referrers(taken));
      expect(Object.keys(add)).toEqual(['KeyedMapFixed3']);
      const built = buildModel(loadFixture(referrers(taken), [], { add, patch }));
      expect(typeOf(built, 'WidgetDefinition', 'Other')).toMatchObject({
        kind: 'map',
        keyPattern: '^[a-z]+$',
      });
    });

    it('prints a closed copy even when the map states no additionalProperties', () => {
      const open = {
        KeyedMap: node({ type: 'object', patternProperties: { '^a{': { type: 'string' } } }),
      };
      const { add, patch } = printed(referrers(open));
      expect(add['KeyedMapFixed']).toMatchObject({ type: 'object', additionalProperties: false });
      const built = buildModel(loadFixture(referrers(open), [], { add, patch }));
      expect(typeOf(built, 'WidgetDefinition', 'Keyed')).toMatchObject({
        kind: 'map',
        keyPattern: '^[a-z]+$',
      });
    });

    it('repoints a referrer that is another map definition value', () => {
      const outer = (s: RegistrySchema): RegistrySchema => {
        const base = withMember('Outer', node({ $ref: '#/definitions/OuterMap' }))(s);
        return {
          ...base,
          definitions: {
            ...base.definitions,
            KeyedMap: badMap(),
            OuterMap: node({
              type: 'object',
              additionalProperties: false,
              patternProperties: { '^o$': ref },
            }),
          },
        };
      };
      const { add, patch } = printed(outer);
      expect(patch).toEqual({
        OuterMap: { patternProperties: { '^o$': { $ref: '#/definitions/KeyedMapFixed' } } },
      });
      const built = buildModel(loadFixture(outer, [], { add, patch }));
      expect(typeOf(built, 'WidgetDefinition', 'Outer')).toMatchObject({
        kind: 'map',
        values: { kind: 'map', keyPattern: '^[a-z]+$' },
      });
    });

    it('says the copy is already added, and prints no second add, when a definition holds the corrected map', () => {
      const corrected = {
        KeyedMapFixed: node({
          type: 'object',
          additionalProperties: false,
          patternProperties: { '^a$': { type: 'string', maxLength: 5 } },
        }),
      };
      const message = messageOf(() => buildModel(loadFixture(referrers(corrected))));
      expect(message).toContain('"KeyedMapFixed" is already added; repoint every member');
      expect(message).not.toContain('(add:');
      const found = /\(patch: (.*)\)$/.exec(message);
      if (found === null) throw new Error(`no patch in: ${message}`);
      const built = buildModel(
        loadFixture(referrers(corrected), [], { add: {}, patch: JSON.parse(found[1]!) }),
      );
      expect(typeOf(built, 'WidgetDefinition', 'Other')).toMatchObject({
        kind: 'map',
        keyPattern: '^a$',
      });
    });

    // A definition that holds the same key and value but not the same bounds is a different map: reusing it would drop the bound
    // from the validators with no message.
    it('prints its own copy when a definition holds the corrected key and value but not the map bounds', () => {
      const bounded = {
        KeyedMap: node({
          type: 'object',
          additionalProperties: false,
          maxProperties: 3,
          patternProperties: { '^a{': { type: 'string', maxLength: 5 } },
        }),
        KeyedMapFixed: node({
          type: 'object',
          additionalProperties: false,
          patternProperties: { '^a$': { type: 'string', maxLength: 5 } },
        }),
      };
      const { add, patch } = printed(referrers(bounded));
      expect(Object.keys(add)).toEqual(['KeyedMapFixed2']);
      expect(add['KeyedMapFixed2']).toMatchObject({ maxProperties: 3 });
      const built = buildModel(loadFixture(referrers(bounded), [], { add, patch }));
      expect(typeOf(built, 'WidgetDefinition', 'Other')).toMatchObject({
        kind: 'map',
        keyPattern: '^[a-z]+$',
        maxProperties: 3,
      });
    });

    it('recognizes the corrected copy whatever order its value states its keywords in', () => {
      const reordered = {
        KeyedMapFixed: node({
          type: 'object',
          additionalProperties: false,
          patternProperties: { '^a$': { maxLength: 5, type: 'string' } },
        }),
      };
      const message = messageOf(() => buildModel(loadFixture(referrers(reordered))));
      expect(message).toContain('"KeyedMapFixed" is already added; repoint every member');
      expect(message).not.toContain('KeyedMapFixed2');
    });
  });

  // The printed patch has to be one the loader and the builder accept. A pattern on the value of a $ref'd map definition has the
  // path [MapDef, 'values'], which looks like a definition member named "values"; a patch keyed under `properties` is accepted by
  // checkOverrides and then refused by Builder.definition ("object with both properties and patternProperties"), naming nothing
  // about the pattern. The patch that builds is keyed through the definition's own patternProperties by the upstream key.
  const patchOf = (message: string): string => {
    const found = /\(patch: (.*)\)$/.exec(message);
    if (found === null) throw new Error(`no patch in: ${message}`);
    return found[1]!;
  };
  it('prints the patch keyed through the map definition patternProperties for a pattern on its value, and the one keyed through the member patternProperties for an inline map', () => {
    const mapDef = node({
      type: 'object',
      additionalProperties: false,
      patternProperties: { '^a$': { type: 'string', pattern: '*x' } },
    });
    const viaRef = messageOf(() =>
      buildModel(
        loadFixture((s) => ({
          ...withMember('Bag', node({ $ref: '#/definitions/BagMap' }))(s),
          definitions: {
            ...withMember('Bag', node({ $ref: '#/definitions/BagMap' }))(s).definitions,
            BagMap: mapDef,
          },
        })),
      ),
    );
    expect(viaRef).toMatch(/^invalid pattern on BagMap\.values \(compiled with the u flag\): /);
    expect(JSON.parse(patchOf(viaRef))).toEqual({
      BagMap: { patternProperties: { '^a$': { pattern: '...' } } },
    });
    expect(viaRef).not.toContain('"properties"');
    // Array items under a map definition's value are patched at `items`, one level below the upstream key.
    const itemsDef = node({
      type: 'object',
      additionalProperties: false,
      patternProperties: { '^a$': { type: 'array', items: { type: 'string', pattern: '*x' } } },
    });
    const viaItems = messageOf(() =>
      buildModel(
        loadFixture((s) => ({
          ...withMember('Bag', node({ $ref: '#/definitions/BagMap' }))(s),
          definitions: {
            ...withMember('Bag', node({ $ref: '#/definitions/BagMap' }))(s).definitions,
            BagMap: itemsDef,
          },
        })),
      ),
    );
    expect(viaItems).toMatch(/^invalid pattern on BagMap\.values\.items /);
    expect(JSON.parse(patchOf(viaItems))).toEqual({
      BagMap: { patternProperties: { '^a$': { items: { pattern: '...' } } } },
    });
    // An inline map's value is patched through the member's own patternProperties, by the upstream key; array items of a
    // definition member are patched at `items`.
    const inline = messageOf(() =>
      buildModel(
        loadFixture(
          withMember(
            'Bag',
            node({
              type: 'object',
              additionalProperties: false,
              patternProperties: { '^a$': { type: 'string', pattern: '*x' } },
            }),
          ),
        ),
      ),
    );
    expect(inline).toMatch(/^invalid pattern on WidgetDefinition\.Bag\.values /);
    expect(JSON.parse(patchOf(inline))).toEqual({
      WidgetDefinition: {
        properties: { Bag: { patternProperties: { '^a$': { pattern: '...' } } } },
      },
    });
    const items = messageOf(() =>
      buildModel(
        loadFixture(
          withMember('Many', node({ type: 'array', items: { type: 'string', pattern: '[' } })),
        ),
      ),
    );
    expect(items).toContain('(patch: {"WidgetDefinition":{"properties":{"Many":{"items"');
  });

  // The hint is proven, not described: the printed patch, with its "..." replaced by a valid pattern, goes through checkOverrides
  // and deepMerge (loadDocuments) and the Builder, and the definition builds with the new pattern. The key has a backslash, so
  // the printed form has to be valid JSON for it.
  const withMapDef =
    (key: string, value: object) =>
    (s: RegistrySchema): RegistrySchema => {
      const bag = withMember('Bag', node({ $ref: '#/definitions/BagMap' }))(s);
      return {
        ...bag,
        definitions: {
          ...bag.definitions,
          BagMap: node({
            type: 'object',
            additionalProperties: false,
            patternProperties: { [key]: value },
          }),
        },
      };
    };
  const appliedPatch = (message: string): Record<string, unknown> =>
    JSON.parse(patchOf(message).replace('"..."', () => JSON.stringify('^[a-z]+$'))) as Record<
      string,
      unknown
    >;
  const bagType = (m: Model) =>
    m.structs.find((s) => s.name === 'WidgetDefinition')!.members.find((x) => x.cfnName === 'Bag')!
      .type;

  it('builds once the printed patch replaces the pattern on a map definition value and on its array items', () => {
    const key = '^\\w+$';
    const onValue = withMapDef(key, { type: 'string', pattern: '*x' });
    const valueMessage = messageOf(() => buildModel(loadFixture(onValue)));
    expect(valueMessage).toMatch(/^invalid pattern on BagMap\.values /);
    const built = buildModel(
      loadFixture(onValue, [], { add: {}, patch: appliedPatch(valueMessage) }),
    );
    expect(bagType(built)).toMatchObject({
      kind: 'map',
      keyPattern: key,
      values: { kind: 'string', pattern: '^[a-z]+$' },
    });
    const onItems = withMapDef(key, { type: 'array', items: { type: 'string', pattern: '*x' } });
    const itemsMessage = messageOf(() => buildModel(loadFixture(onItems)));
    expect(itemsMessage).toMatch(/^invalid pattern on BagMap\.values\.items /);
    const builtItems = buildModel(
      loadFixture(onItems, [], { add: {}, patch: appliedPatch(itemsMessage) }),
    );
    expect(bagType(builtItems)).toMatchObject({
      kind: 'map',
      keyPattern: key,
      values: { kind: 'array', items: { kind: 'string', pattern: '^[a-z]+$' } },
    });
  });

  // Every owner the patch can reach: a pattern on a map value under a definition member, under a resource-level property, under
  // an array's items, and under a map that is itself a map definition's value. Each printed patch is applied and the model builds.
  describe('the printed patch for a pattern under an inline map or an inline object builds', () => {
    const inlineMap = (value: object, key = '^a$') =>
      node({ type: 'object', additionalProperties: false, patternProperties: { [key]: value } });
    const bad = { type: 'string', pattern: '*x' };
    const shownAndBuilt = (mutate: (s: RegistrySchema) => RegistrySchema) => {
      const message = messageOf(() => buildModel(loadFixture(mutate)));
      return {
        message,
        shown: () => JSON.parse(patchOf(message)) as unknown,
        built: () => buildModel(loadFixture(mutate, [], { add: {}, patch: appliedPatch(message) })),
      };
    };
    const memberOf = (m: Model, struct: string, cfn: string) =>
      m.structs.find((s) => s.name === struct)!.members.find((x) => x.cfnName === cfn)!;

    it('under a definition member', () => {
      const r = shownAndBuilt(withMember('Bag', inlineMap(bad)));
      expect(r.message).toMatch(/^invalid pattern on WidgetDefinition\.Bag\.values /);
      expect(r.shown()).toEqual({
        WidgetDefinition: {
          properties: { Bag: { patternProperties: { '^a$': { pattern: '...' } } } },
        },
      });
      expect(memberOf(r.built(), 'WidgetDefinition', 'Bag').type).toMatchObject({
        kind: 'map',
        values: { kind: 'string', pattern: '^[a-z]+$' },
      });
    });

    it('under a resource-level property', () => {
      const r = shownAndBuilt((s) => ({
        ...s,
        properties: { ...s.properties, Bag: inlineMap(bad) },
      }));
      expect(r.message).toMatch(/^invalid pattern on WidgetResource\.Bag\.values /);
      expect(r.shown()).toEqual({
        WidgetResource: { Bag: { patternProperties: { '^a$': { pattern: '...' } } } },
      });
      expect(memberOf(r.built(), 'WidgetResource', 'Bag').type).toMatchObject({
        kind: 'map',
        values: { kind: 'string', pattern: '^[a-z]+$' },
      });
    });

    it('under the items of an array member, and under an array a map holds', () => {
      const inItems = shownAndBuilt(
        withMember('Many', node({ type: 'array', items: inlineMap(bad) })),
      );
      expect(inItems.shown()).toEqual({
        WidgetDefinition: {
          properties: {
            Many: { items: { patternProperties: { '^a$': { pattern: '...' } } } },
          },
        },
      });
      expect(memberOf(inItems.built(), 'WidgetDefinition', 'Many').type).toMatchObject({
        kind: 'array',
        items: { kind: 'map', values: { kind: 'string', pattern: '^[a-z]+$' } },
      });
      const arrayValue = shownAndBuilt(
        withMember('Bag', inlineMap({ type: 'array', items: { type: 'string', pattern: '*x' } })),
      );
      expect(arrayValue.shown()).toEqual({
        WidgetDefinition: {
          properties: {
            Bag: { patternProperties: { '^a$': { items: { pattern: '...' } } } },
          },
        },
      });
      expect(memberOf(arrayValue.built(), 'WidgetDefinition', 'Bag').type).toMatchObject({
        kind: 'map',
        values: { kind: 'array', items: { kind: 'string', pattern: '^[a-z]+$' } },
      });
    });

    // A pattern on a member of an inline object (a hoisted type) is patched through the object member's own `properties`; each
    // printed patch is applied and the hoisted type builds with the new pattern.
    const inlineObject = (members: Record<string, object>) =>
      node({ type: 'object', additionalProperties: false, properties: members });

    it('under an inline object that hangs from a definition member', () => {
      const r = shownAndBuilt(withMember('Obj', inlineObject({ Name: bad })));
      expect(r.message).toMatch(/^invalid pattern on WidgetDefinition\.Obj\.Name /);
      expect(r.shown()).toEqual({
        WidgetDefinition: { properties: { Obj: { properties: { Name: { pattern: '...' } } } } },
      });
      expect(memberOf(r.built(), 'Obj', 'Name').type).toMatchObject({
        kind: 'string',
        pattern: '^[a-z]+$',
      });
    });

    it('under an inline object that hangs from a resource-level property', () => {
      const r = shownAndBuilt((s) => ({
        ...s,
        properties: { ...s.properties, Obj: inlineObject({ Name: bad }) },
      }));
      expect(r.message).toMatch(/^invalid pattern on WidgetResource\.Obj\.Name /);
      expect(r.shown()).toEqual({
        WidgetResource: { Obj: { properties: { Name: { pattern: '...' } } } },
      });
      expect(memberOf(r.built(), 'Obj', 'Name').type).toMatchObject({
        kind: 'string',
        pattern: '^[a-z]+$',
      });
    });

    it('under an inline object inside an inline object, and under the items or map value of one of its members', () => {
      const inInner = shownAndBuilt(
        withMember('Obj', inlineObject({ Inner: inlineObject({ Name: bad }) })),
      );
      expect(inInner.shown()).toEqual({
        WidgetDefinition: {
          properties: {
            Obj: { properties: { Inner: { properties: { Name: { pattern: '...' } } } } },
          },
        },
      });
      expect(memberOf(inInner.built(), 'Inner', 'Name').type).toMatchObject({
        kind: 'string',
        pattern: '^[a-z]+$',
      });
      const inTags = shownAndBuilt(
        withMember(
          'Obj',
          inlineObject({ Tags: { type: 'array', items: { type: 'string', pattern: '*x' } } }),
        ),
      );
      expect(inTags.shown()).toEqual({
        WidgetDefinition: {
          properties: { Obj: { properties: { Tags: { items: { pattern: '...' } } } } },
        },
      });
      expect(memberOf(inTags.built(), 'Obj', 'Tags').type).toMatchObject({
        kind: 'array',
        items: { kind: 'string', pattern: '^[a-z]+$' },
      });
      const inBag = shownAndBuilt(withMember('Obj', inlineObject({ Bag: inlineMap(bad) })));
      expect(inBag.shown()).toEqual({
        WidgetDefinition: {
          properties: {
            Obj: {
              properties: { Bag: { patternProperties: { '^a$': { pattern: '...' } } } },
            },
          },
        },
      });
      expect(memberOf(inBag.built(), 'Obj', 'Bag').type).toMatchObject({
        kind: 'map',
        values: { kind: 'string', pattern: '^[a-z]+$' },
      });
    });

    it('is spelled in the README as one entry per form, with the inline-object shape', () => {
      const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
      expect(readme).toContain('"properties": { "<Name>": { "pattern": "..." } }');
      expect(readme).not.toContain('prints no patch');
    });

    it('names the two add-body forms the remedies print, and the rule for the upstream patch', () => {
      const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
      expect(readme).toContain('edit the add body of "<Name>" to: { ... })');
      expect(readme).toContain('edit the add body of "<Owner>" to repoint its $ref: { ... }');
      expect(readme).toContain(
        'remove that patch when a refresh changes the key of "<Map>", or of a map nested in it',
      );
      expect(readme).toContain(
        "a later refresh reuses the copy while the map's shape is unchanged",
      );
    });

    it('names the generated spelling of a definition named like a root struct, and the line the generator prints for it', () => {
      const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
      expect(readme).toContain('<Short>ResourceItem');
      expect(readme).toContain('renamed: definition');
    });

    it('says what a failed run prints for a rename and how a location in a renamed definition reads, and no longer that an entry under the schema name applies to the root struct', () => {
      const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
      expect(readme).toContain('ends its error message with the same `renamed:` lines');
      expect(readme).toContain('/definitions/<Short>ResourceItem/...');
      // An entry the root struct accepts under the schema name is refused as ambiguous unless its key is listed, so the claim
      // that it applies there is gone. Line breaks are folded first, so a wrapped copy of the sentence is caught as well.
      expect(readme.replace(/\s+/g, ' ')).not.toContain(
        'names the root struct, so it applies there',
      );
    });

    it('says a renamed: line for an exported definition is a breaking change that later runs keep printing, what the refusals of a schema name add and for which definitions, when an entry under it is refused as ambiguous or a listed key as stale, and which loader refusals end with the renamed lines', () => {
      const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
      expect(readme).toContain(
        '`renamed:` line for a definition the committed model already exports is a breaking API change',
      );
      expect(readme).toContain('its CHANGELOG entry lands before the refresh commit does');
      expect(readme).toContain(
        'holds across refreshes of the schemas and not across type additions',
      );
      expect(readme).toContain('every later run prints the same line');
      expect(readme).toContain('refused as not a definition');
      expect(readme).toContain('that refusal adds that the schema definition is generated as');
      expect(readme).toContain('a renamed map definition has no type');
      // An entry the root struct accepts under the schema name is refused as ambiguous unless rootStructKeys lists its key, and a
      // listed key that no renamed definition makes ambiguous is refused as stale.
      expect(readme).toContain('is refused as ambiguous');
      expect(readme).toContain('list the key in `rootStructKeys` for the root struct');
      expect(readme).toContain('is refused as stale');
      expect(readme).toContain('the optional `rootStructKeys` array');
      // The claim that the entry applies to the root struct alone is gone. Line breaks are folded first, so a wrapped copy of the
      // sentence is caught as well.
      expect(readme.replace(/\s+/g, ' ')).not.toContain(
        'the entry applies to the root struct alone',
      );
      // A loader refusal raised once the renames are known ends with the renamed lines; a refusal of the rename itself has none.
      expect(readme).toContain('once the loader knows the renames');
      expect(readme).toContain('is raised before any rename exists and carries no such line');
      // Each refusal of a schema name says to file the entry under the generated name only where that entry passes.
      expect(readme).toContain(
        'adds where a patch meant for a renamed definition of that name is filed',
      );
      expect(readme).toContain('only when that definition has a variant shape');
      expect(readme).toContain('when a renamed struct or enum carries the schema name');
      expect(readme).toContain('only when that struct has the member');
      // The caveat that a loader refusal carries no renamed line is gone. Line breaks are folded first, so a wrapped copy of the
      // sentence is caught as well.
      expect(readme.replace(/\s+/g, ' ')).not.toContain(
        'names the generated type and carries no such line',
      );
    });

    it('under a map nested in a map definition, with a key that needs JSON quoting', () => {
      const r = shownAndBuilt(withMapDef('^\\w+$', inlineMap(bad, '^b"$')));
      expect(r.message).toMatch(/^invalid pattern on BagMap\.values\.values /);
      expect(r.shown()).toEqual({
        BagMap: {
          patternProperties: {
            '^\\w+$': { patternProperties: { '^b"$': { pattern: '...' } } },
          },
        },
      });
      expect(memberOf(r.built(), 'WidgetDefinition', 'Bag').type).toMatchObject({
        kind: 'map',
        keyPattern: '^\\w+$',
        values: {
          kind: 'map',
          keyPattern: '^b"$',
          values: { kind: 'string', pattern: '^[a-z]+$' },
        },
      });
    });
  });

  // A definition that overrides.json added has no schema to patch: the loader refuses a `patch` on
  // a name no schema holds. A remedy that reaches one prints the body to edit in its `add`
  // instead, and every printed remedy is applied and built.
  describe('a remedy that reaches an added definition, or a shape no patch can spell', () => {
    const ZMAP = '#/definitions/ZMap';
    const closedMap = (key: string, value: object) =>
      node({ type: 'object', additionalProperties: false, patternProperties: { [key]: value } });
    const inlineObject = (members: Record<string, object>) =>
      node({ type: 'object', additionalProperties: false, properties: members });
    const bad = { type: 'string', pattern: '*x' };
    const withDefs =
      (defs: Record<string, SchemaNode>) =>
      (s: RegistrySchema): RegistrySchema => ({
        ...s,
        definitions: { ...s.definitions, ...defs },
      });
    const compose =
      (...steps: ((s: RegistrySchema) => RegistrySchema)[]) =>
      (s: RegistrySchema): RegistrySchema =>
        steps.reduce((current, step) => step(current), s);
    const fill = (text: string, replacement: string): Record<string, unknown> =>
      JSON.parse(text.replace('"..."', () => JSON.stringify(replacement))) as Record<
        string,
        unknown
      >;
    const typeIn = (m: Model, owner: string, cfn: string) =>
      m.structs.find((s) => s.name === owner)!.members.find((x) => x.cfnName === cfn)!.type;
    const addAndPatch = (message: string, key: string) => {
      const found = /\(add: (.*?), patch: (.*)\)$/.exec(message);
      if (found === null) throw new Error(`no add and patch in: ${message}`);
      return { add: fill(found[1]!, key), patch: fill(found[2]!, key) };
    };

    it('edits the add body of a corrected copy that a later key refusal reaches: one map refers to the other', () => {
      const chain = compose(
        withMember('Outer', node({ $ref: '#/definitions/OuterMap' })),
        withDefs({
          KeyedMap: closedMap('^a{', { type: 'string', maxLength: 5 }),
          OuterMap: closedMap('^o{', { $ref: '#/definitions/KeyedMap' }),
        }),
      );
      const first = addAndPatch(
        messageOf(() => buildModel(loadFixture(chain))),
        '^o$',
      );
      expect(Object.keys(first.add)).toEqual(['OuterMapFixed']);
      const second = messageOf(() => buildModel(loadFixture(chain, [], first)));
      expect(second).toContain('edit the add body of "OuterMapFixed" to repoint its $ref: ');
      const found =
        /\(add: (.*?), patch: (.*?), edit the add body of "OuterMapFixed" to repoint its \$ref: (.*)\)$/.exec(
          second,
        );
      if (found === null) throw new Error(`no add, patch and edit in: ${second}`);
      const next = addAndPatch(`(add: ${found[1]!}, patch: ${found[2]!})`, '^[a-z]+$');
      expect(next.patch).toEqual({
        OuterMap: { patternProperties: { '^o{': { $ref: '#/definitions/KeyedMapFixed' } } },
      });
      const edited = JSON.parse(found[3]!) as unknown;
      expect(edited).toEqual({
        type: 'object',
        additionalProperties: false,
        patternProperties: { '^o$': { $ref: '#/definitions/KeyedMapFixed' } },
      });
      const built = buildModel(
        loadFixture(chain, [], {
          add: { ...first.add, OuterMapFixed: edited, ...next.add },
          patch: deepMerge(first.patch, next.patch) as Record<string, unknown>,
        }),
      );
      expect(typeIn(built, 'WidgetDefinition', 'Outer')).toMatchObject({
        kind: 'map',
        keyPattern: '^o$',
        values: { kind: 'map', keyPattern: '^[a-z]+$', values: { kind: 'string', maxLength: 5 } },
      });
    });

    // The copy's value pattern is edited in its add body, and the same pattern goes into the upstream map by a patch: a later
    // refresh that gives ZMap another referrer must find the copy equal to ZMap and reuse it, not print a second copy.
    it('edits the add body of the copy when the map has a bad key and a bad value pattern, and patches the upstream map the same way', () => {
      const both = compose(
        withMember('Keyed', node({ $ref: ZMAP })),
        withDefs({ ZMap: closedMap('^a{', { type: 'string', pattern: '*x', maxLength: 5 }) }),
      );
      const first = addAndPatch(
        messageOf(() => buildModel(loadFixture(both))),
        '^[a-z]+$',
      );
      const second = messageOf(() => buildModel(loadFixture(both, [], first)));
      expect(second).toMatch(
        /^invalid pattern on ZMapFixed\.values \(compiled with the u flag\): .*; edit the pattern in its overrides\.json add \(edit the add body of "ZMapFixed" to: /,
      );
      expect(second).not.toContain('replace the upstream pattern');
      expect(second).toContain('; remove that patch when a refresh changes the key of "ZMap"');
      const found =
        /\(edit the add body of "ZMapFixed" to: (.*?), patch: (.*)\); remove that patch when a refresh changes the key of "ZMap", or of a map nested in it$/.exec(
          second,
        );
      if (found === null) throw new Error(`no edit and patch in: ${second}`);
      expect(JSON.parse(found[1]!)).toEqual({
        type: 'object',
        additionalProperties: false,
        patternProperties: { '^[a-z]+$': { type: 'string', pattern: '...', maxLength: 5 } },
      });
      expect(JSON.parse(found[2]!)).toEqual({
        ZMap: { patternProperties: { '^a{': { pattern: '...' } } },
      });
      const valid = '^[a-z]+$';
      const applied = {
        add: { ZMapFixed: fill(found[1]!, valid) },
        patch: deepMerge(first.patch, fill(found[2]!, valid)) as Record<string, unknown>,
      };
      const built = buildModel(loadFixture(both, [], applied));
      expect(typeIn(built, 'WidgetDefinition', 'Keyed')).toMatchObject({
        kind: 'map',
        keyPattern: '^[a-z]+$',
        values: { kind: 'string', pattern: '^[a-z]+$', maxLength: 5 },
      });

      // A refresh adds a referrer of ZMap: the edited copy still equals ZMap, so it is reused.
      const refreshed = compose(both, withMember('Other', node({ $ref: ZMAP })));
      const third = messageOf(() => buildModel(loadFixture(refreshed, [], applied)));
      expect(third).toMatch(/^invalid pattern on WidgetDefinition\.Other \(ZMap\) \(key pattern\)/);
      expect(third).toContain('"ZMapFixed" is already added');
      expect(third).not.toContain('Fixed2');
      const repoint = /\(patch: (.*)\)$/.exec(third);
      if (repoint === null) throw new Error(`no patch in: ${third}`);
      const rebuilt = buildModel(
        loadFixture(refreshed, [], {
          add: applied.add,
          patch: deepMerge(applied.patch, fill(repoint[1]!, valid)) as Record<string, unknown>,
        }),
      );
      expect(typeIn(rebuilt, 'WidgetDefinition', 'Other')).toMatchObject({
        kind: 'map',
        keyPattern: '^[a-z]+$',
        values: { kind: 'string', pattern: '^[a-z]+$', maxLength: 5 },
      });
    });

    // The printed upstream patch is keyed by the broken key. A refresh that fixes the key leaves the patch behind; the loader
    // refuses it there, naming the stale patch, instead of letting the map carry two key patterns.
    it('refuses the printed upstream patch once a refresh changes the map key, naming the stale patch', () => {
      const valid = '^[a-z]+$';
      const both = compose(
        withMember('Keyed', node({ $ref: ZMAP })),
        withDefs({ ZMap: closedMap('^a{', { type: 'string', pattern: '*x', maxLength: 5 }) }),
      );
      const first = addAndPatch(
        messageOf(() => buildModel(loadFixture(both))),
        valid,
      );
      const second = messageOf(() => buildModel(loadFixture(both, [], first)));
      const found =
        /\(edit the add body of "ZMapFixed" to: (.*?), patch: (.*)\); remove that patch/.exec(
          second,
        );
      if (found === null) throw new Error(`no edit and patch in: ${second}`);
      const applied = {
        add: { ZMapFixed: fill(found[1]!, valid) },
        patch: deepMerge(first.patch, fill(found[2]!, valid)) as Record<string, unknown>,
      };
      // The key the schema holds is the key the patch names: the printed remedy loads and builds.
      expect(() => buildModel(loadFixture(both, [], applied))).not.toThrow();
      // The schema now spells the key correctly.
      const refreshed = compose(
        withMember('Keyed', node({ $ref: ZMAP })),
        withDefs({ ZMap: closedMap('^a$', { type: 'string', pattern: '*x', maxLength: 5 }) }),
      );
      expect(() => loadFixture(refreshed, [], applied)).toThrow(
        'overrides.json: patch on ZMap.patternProperties names key "^a{"; the schema\'s key is "^a$": remove the stale patch',
      );
      // With the stale patch removed, the refreshed schema loads and the repointed member builds.
      const rebuilt = buildModel(
        loadFixture(refreshed, [], { add: applied.add, patch: first.patch }),
      );
      expect(typeIn(rebuilt, 'WidgetDefinition', 'Keyed')).toMatchObject({
        kind: 'map',
        keyPattern: valid,
        values: { kind: 'string', pattern: valid, maxLength: 5 },
      });
    });

    // referrersOf lists a node's children through the one function descend reads, so a definition the builder refuses as a shape
    // (an array that also lists `properties`) yields no referrer; nothing reaches the assertion that a referrer can be spelled.
    it('yields no referrer for a member of an array-typed definition, and does not trip the spelling assertion', () => {
      const arrayDef = withDefs({
        AUser: node({
          type: 'object',
          additionalProperties: false,
          properties: { A: node({ $ref: ZMAP }) },
        }),
        Listed: node({
          type: 'array',
          items: { type: 'string' },
          properties: { M: { $ref: ZMAP } },
        }),
        ZMap: closedMap('^a{', { type: 'string' }),
      });
      const message = messageOf(() => buildModel(loadFixture(arrayDef)));
      expect(message).toMatch(/^invalid pattern on AUser\.A \(ZMap\) \(key pattern\)/);
      expect(message).not.toContain('could not be spelled');
      expect(message).not.toContain('Listed');
      const applied = addAndPatch(message, '^[a-z]+$');
      expect(() => buildModel(loadFixture(arrayDef, [], applied))).toThrow('Listed');
    });

    // A patch under a schema definition's name goes to the definition and one under `<Short>Resource` to the resource, so a schema
    // definition named like a resource's root struct is generated as `<Short>ResourceItem`. The key-pattern remedy spells each
    // referrer under the name its patch is filed by: a resource member under the root struct name, a member of the renamed
    // definition under the generated name. Each printed remedy is applied and built.
    const ROOT_KEYED = { WidgetResource: { Z: { $ref: '#/definitions/ZMapFixed' } } };
    const fixedMap = { kind: 'map', keyPattern: '^[a-z]+$' };

    it('builds with a map definition named like a resource root struct once the printed repoint of the root member is applied', () => {
      const clash = compose(
        (s) => ({ ...s, properties: { ...s.properties, Z: node({ $ref: ZMAP }) } }),
        withDefs({
          WidgetResource: closedMap('^w$', { type: 'string' }),
          ZMap: closedMap('^a{', { type: 'string' }),
        }),
      );
      const add = { ZMapFixed: closedMap('^[a-z]+$', { type: 'string' }) };
      const message = messageOf(() => buildModel(loadFixture(clash, [], { add, patch: {} })));
      expect(message).toMatch(/^invalid pattern on WidgetResource\.Z \(ZMap\) \(key pattern\) /);
      expect(message).toContain('"ZMapFixed" is already added; repoint every member');
      expect(JSON.parse(patchOf(message))).toEqual(ROOT_KEYED);
      const built = buildModel(loadFixture(clash, [], { add, patch: ROOT_KEYED }));
      expect(typeIn(built, 'WidgetResource', 'Z')).toMatchObject(fixedMap);
      // The renamed map is inlined where it is referenced, as any map definition is: no type of its own.
      expect(built.structs.some((s) => s.name === 'WidgetResourceItem')).toBe(false);
    });

    // A definition that sorts before the root struct reaches the bad-key map first; the remedy still spells the resource member.
    it('prints a repoint that builds when an earlier definition and a resource member reference a bad-key map', () => {
      const clash = compose(
        (s) => ({
          ...s,
          properties: { ...s.properties, Z: node({ $ref: ZMAP }) },
          definitions: {
            ...s.definitions,
            WidgetDefinition: {
              ...s.definitions.WidgetDefinition!,
              properties: {
                ...s.definitions.WidgetDefinition!.properties,
                Keyed: node({ $ref: ZMAP }),
              },
            },
          },
        }),
        withDefs({
          WidgetResource: closedMap('^w$', { type: 'string' }),
          ZMap: closedMap('^a{', { type: 'string' }),
        }),
      );
      const message = messageOf(() => buildModel(loadFixture(clash)));
      expect(message).toMatch(
        /^invalid pattern on WidgetDefinition\.Keyed \(ZMap\) \(key pattern\) \(compiled with the u flag\): /,
      );
      expect(message).not.toContain('could not be spelled');
      const applied = addAndPatch(message, '^[a-z]+$');
      expect(applied.patch).toEqual({
        WidgetDefinition: { properties: { Keyed: { $ref: '#/definitions/ZMapFixed' } } },
        ...ROOT_KEYED,
      });
      const built = buildModel(loadFixture(clash, [], applied));
      expect(typeIn(built, 'WidgetDefinition', 'Keyed')).toMatchObject(fixedMap);
      expect(typeIn(built, 'WidgetResource', 'Z')).toMatchObject(fixedMap);
    });

    // The renamed struct and the root struct both have a member Z: each is repointed under the name its patch is filed by.
    it('repoints a member of the renamed struct definition under the generated name, and the same-named resource member under the root name', () => {
      const clash = compose(
        (s) => ({ ...s, properties: { ...s.properties, Z: node({ $ref: ZMAP }) } }),
        withDefs({
          WidgetResource: inlineObject({ Z: node({ $ref: ZMAP }) }),
          ZMap: closedMap('^a{', { type: 'string' }),
        }),
      );
      const message = messageOf(() => buildModel(loadFixture(clash)));
      expect(message).toMatch(
        /^invalid pattern on WidgetResourceItem\.Z \(ZMap\) \(key pattern\) /,
      );
      const applied = addAndPatch(message, '^[a-z]+$');
      expect(applied.patch).toEqual({
        WidgetResourceItem: { properties: { Z: { $ref: '#/definitions/ZMapFixed' } } },
        ...ROOT_KEYED,
      });
      const built = buildModel(loadFixture(clash, [], applied));
      expect(typeIn(built, 'WidgetResourceItem', 'Z')).toMatchObject(fixedMap);
      expect(typeIn(built, 'WidgetResource', 'Z')).toMatchObject(fixedMap);
    });

    // The bad key sits on the renamed map itself: the copy is named after the generated name (WidgetResourceItemFixed), and the
    // resource member that references the map is repointed by a resource patch, filed under the root struct name.
    it('builds once the printed remedy for a bad key on the renamed map itself is applied, the root member inlining the copy', () => {
      const clash = compose(
        (s) => ({
          ...s,
          properties: { ...s.properties, Z: node({ $ref: '#/definitions/WidgetResource' }) },
        }),
        withDefs({ WidgetResource: closedMap('^a{', { type: 'string' }) }),
      );
      const message = messageOf(() => buildModel(loadFixture(clash)));
      expect(message).toMatch(
        /^invalid pattern on WidgetResource\.Z \(WidgetResourceItem\) \(key pattern\) \(compiled with the u flag\): /,
      );
      const applied = addAndPatch(message, '^[a-z]+$');
      expect(applied.add).toEqual({
        WidgetResourceItemFixed: closedMap('^[a-z]+$', { type: 'string' }),
      });
      expect(applied.patch).toEqual({
        WidgetResource: { Z: { $ref: '#/definitions/WidgetResourceItemFixed' } },
      });
      const built = buildModel(loadFixture(clash, [], applied));
      expect(typeIn(built, 'WidgetResource', 'Z')).toEqual({
        kind: 'map',
        keyPattern: '^[a-z]+$',
        values: { kind: 'string' },
      });
      expect(built.structs.some((s) => s.name === 'WidgetResourceItem')).toBe(false);
    });

    it('refuses an overrides.json add named like a resource root struct, and says to rename the add', () => {
      const add = { WidgetResource: closedMap('^w$', { type: 'string' }) };
      expect(() => buildModel(loadFixture(undefined, [], { add, patch: {} }))).toThrow(
        'overrides.json: add "WidgetResource" shares its name with resource Widget\'s root struct; rename its overrides.json add',
      );
    });

    // The builder keeps one assertion for a path nothing can spell. A hand-built LoadResult reaches it; it names the map and
    // carries the original key-pattern error instead of replacing it.
    it('keeps the unspellable-path assertion with the map name and the original error', () => {
      const loaded = loadFixture(
        compose(
          (s) => ({ ...s, properties: { ...s.properties, Z: node({ $ref: ZMAP }) } }),
          withDefs({ ZMap: closedMap('^a{', { type: 'string' }) }),
        ),
      );
      const definitions = new Map(loaded.definitions);
      definitions.set('WidgetResource', closedMap('^w$', { type: 'string' }));
      const message = messageOf(() => buildModel({ ...loaded, definitions }));
      expect(message).toMatch(
        /^while building the key-pattern remedy for ZMap \(invalid pattern on .*ZMap.*key pattern.*\): referrer WidgetResource\.Z could not be spelled$/,
      );
    });

    it.each([
      [
        'an object definition',
        node({
          type: 'object',
          additionalProperties: false,
          properties: { A: node({ type: 'string' }) },
        }),
      ],
      ['an enum definition', node({ type: 'string', enum: ['A', 'B'] })],
    ])(
      'builds %s named like a resource root struct under the generated name, keeping the schema name',
      (_label, definition) => {
        const built = buildModel(loadFixture(withDefs({ WidgetResource: definition })));
        const types: readonly { name: string; schemaName?: string }[] =
          definition.type === 'string' ? built.enums : built.structs;
        expect(types.find((t) => t.name === 'WidgetResourceItem')).toMatchObject({
          schemaName: 'WidgetResource',
        });
        expect(built.structs.find((s) => s.name === 'WidgetResource')).toMatchObject({
          origin: 'resource',
        });
      },
    );

    it('does not refuse a definition whose name only resembles a root struct', () => {
      const near = withDefs({ WidgetResources: closedMap('^w$', { type: 'string' }) });
      expect(() => buildModel(loadFixture(near))).not.toThrow();
    });

    // upstreamOf finds `<Map>Fixed[<n>]` by a string check on the name, not a pattern built from it: a schema map whose name
    // holds a regular-expression metacharacter is not the upstream of a copy that matches it only as a pattern.
    it.each([
      ['Z.Map', 'ZxMapFixed', false],
      ['ZMap', 'ZMapFixedX', false],
      ['ZMap', 'ZMapFixed2', true],
    ])('takes %s as the upstream of the copy %s: %s', (upstream, copy, expected) => {
      const value = { type: 'string', pattern: '*x' };
      const mutate = compose(
        withMember('Copy', node({ $ref: `#/definitions/${copy}` })),
        withDefs({ [upstream]: closedMap('^a{', value) }),
      );
      const overrides = { add: { [copy]: closedMap('^[a-z]+$', value) }, patch: {} };
      const message = messageOf(() => buildModel(loadFixture(mutate, [], overrides)));
      expect(message).toContain(`edit the add body of "${copy}" to: `);
      expect(message.includes(`patch: {${JSON.stringify(upstream)}:`)).toBe(expected);
    });

    // A definition with both `properties` and `patternProperties` is refused by the builder on its own turn, so it is not a
    // referrer to repoint; reaching it must not replace the key refusal with a parse error.
    it('prints the key refusal, with no line for a referrer that also has patternProperties', () => {
      const mixed = withDefs({
        AUser: node({
          type: 'object',
          additionalProperties: false,
          properties: { Z: node({ $ref: ZMAP }) },
        }),
        BBoth: node({
          type: 'object',
          additionalProperties: false,
          properties: { M: node({ $ref: ZMAP }) },
          patternProperties: { '^b$': { type: 'string' } },
        }),
        ZMap: closedMap('^a{', { type: 'string' }),
      });
      const message = messageOf(() => buildModel(loadFixture(mixed)));
      expect(message).toMatch(
        /^invalid pattern on AUser\.Z \(ZMap\) \(key pattern\) \(compiled with the u flag\): /,
      );
      expect(message).not.toContain('BBoth');
      expect(message).not.toContain('no patch shape');
      const applied = addAndPatch(message, '^[a-z]+$');
      expect(applied.patch).toEqual({
        AUser: { properties: { Z: { $ref: '#/definitions/ZMapFixed' } } },
      });
      expect(() => buildModel(loadFixture(mixed, [], applied))).toThrow(
        'definition "BBoth": object with both properties and patternProperties',
      );
    });

    // An inline object with both `properties` and `patternProperties` is refused by the builder on its own turn, as a top-level
    // definition is: it is skipped as a referrer, so the key refusal prints no line for it.
    it('skips an inline node that has both properties and patternProperties, as it skips a top-level one', () => {
      const inlineBoth = withDefs({
        AUser: node({
          type: 'object',
          additionalProperties: false,
          properties: {
            A: node({ $ref: ZMAP }),
            Obj: node({
              type: 'object',
              additionalProperties: false,
              properties: { M: node({ $ref: ZMAP }) },
              patternProperties: { '^b$': { type: 'string' } },
            }),
          },
        }),
        ZMap: closedMap('^a{', { type: 'string' }),
      });
      const message = messageOf(() => buildModel(loadFixture(inlineBoth)));
      expect(message).toMatch(/^invalid pattern on AUser\.A \(ZMap\) \(key pattern\)/);
      expect(message).not.toContain('no patch shape');
      expect(message).not.toContain('AUser.Obj');
      expect(message).toContain('"AUser":{"properties":{"A":{"$ref":"#/definitions/ZMapFixed"}}}');
      const applied = addAndPatch(message, '^[a-z]+$');
      expect(() => buildModel(loadFixture(inlineBoth, [], applied))).toThrow(
        'AUser.Obj: object with both properties and patternProperties',
      );
    });

    // An array-typed node that also lists `properties` is refused by the builder on its own turn (an array admits `items`
    // and no `properties`), so a line for a member inside it could never carry a remedy that builds: it is skipped.
    it('prints no referrer line for a member inside an array node that also lists properties; the next build refuses the keyword', () => {
      const oddArray = withDefs({
        AUser: node({
          type: 'object',
          additionalProperties: false,
          properties: {
            A: node({ $ref: ZMAP }),
            Arr: node({
              type: 'array',
              items: { type: 'string' },
              properties: { M: { $ref: ZMAP } },
            }),
          },
        }),
        ZMap: closedMap('^a{', { type: 'string' }),
      });
      const message = messageOf(() => buildModel(loadFixture(oddArray)));
      expect(message).toMatch(/^invalid pattern on AUser\.A \(ZMap\) \(key pattern\)/);
      expect(message).not.toContain('no patch shape');
      expect(message).not.toContain('AUser.Arr');
      expect(message).toContain('"AUser":{"properties":{"A":{"$ref":"#/definitions/ZMapFixed"}}}');
      const applied = addAndPatch(message, '^[a-z]+$');
      expect(() => buildModel(loadFixture(oddArray, [], applied))).toThrow(
        'AUser.Arr: unsupported keyword properties',
      );
    });

    // The remedy walks the model, and for an added definition merges and serializes its whole add body: it is built only for a
    // pattern that failed. Every member pattern below compiles, so the merge the remedy would use must never run.
    it('builds the pattern remedy only for a pattern that failed', () => {
      const valid = compose(
        withMember('Plain', node({ type: 'string', pattern: '^[a-z]+$' })),
        withMember('Copy', node({ $ref: '#/definitions/AddedMap' })),
      );
      const overrides = {
        add: { AddedMap: closedMap('^[a-z]+$', { type: 'string', pattern: '^[0-9]+$' }) },
        patch: {},
      };
      const loaded = loadFixture(valid, [], overrides);
      const merge = jest.spyOn(loadModule, 'deepMerge');
      try {
        expect(() => buildModel(loaded)).not.toThrow();
        expect(merge).not.toHaveBeenCalled();
      } finally {
        merge.mockRestore();
      }
    });

    // The loader, not an empty `sources` entry, says which definitions were added: a hand-built LoadResult whose sources are
    // empty for a schema definition is still told to patch it.
    it('reads which definitions overrides.json added from the loader result, not from empty sources', () => {
      const withBad = withMember('Bad', node({ type: 'string', pattern: '*x' }));
      const loaded = loadFixture(withBad);
      const emptied: LoadResult = {
        ...loaded,
        sources: new Map([...loaded.sources.keys()].map((name) => [name, []])),
      };
      const message = messageOf(() => buildModel(emptied));
      expect(message).toContain('replace the upstream pattern through overrides.json (patch: ');
      expect(message).not.toContain('edit the add body');
      expect(loaded).toMatchObject({ added: new Set() });
      const addedBody = closedMap('^[a-z]+$', { type: 'string', pattern: '*x' });
      const withAdd = loadFixture(
        withMember('Hand', node({ $ref: '#/definitions/AddedMap' })),
        [],
        {
          add: { AddedMap: addedBody },
          patch: {},
        },
      );
      expect(withAdd).toMatchObject({ added: new Set(['AddedMap']) });
    });

    // A map overrides.json added is edited in its add body: copying it under a new name would leave the dead add behind.
    it('edits the add body of a map the user added when its own key refuses', () => {
      const overrides = {
        add: { HandMap: closedMap('^a{', { type: 'string', maxLength: 5 }) },
        patch: {
          WidgetDefinition: { properties: { Hand: { $ref: '#/definitions/HandMap' } } },
        },
      };
      const message = messageOf(() => buildModel(loadFixture((s) => s, [], overrides)));
      expect(message).toMatch(
        /^invalid pattern on WidgetDefinition\.Hand \(HandMap\) \(key pattern\) \(compiled with the u flag\): /,
      );
      expect(message).toContain('edit the add body of "HandMap" to: ');
      expect(message).not.toContain('HandMapFixed');
      expect(message).not.toContain('add a corrected copy');
      const found = /\(edit the add body of "HandMap" to: (.*)\)$/.exec(message);
      if (found === null) throw new Error(`no edit in: ${message}`);
      expect(JSON.parse(found[1]!)).toEqual({
        type: 'object',
        additionalProperties: false,
        patternProperties: { '...': { type: 'string', maxLength: 5 } },
      });
      const built = buildModel(
        loadFixture((s) => s, [], {
          add: { HandMap: fill(found[1]!, '^[a-z]+$') },
          patch: overrides.patch,
        }),
      );
      expect(typeIn(built, 'WidgetDefinition', 'Hand')).toMatchObject({
        kind: 'map',
        keyPattern: '^[a-z]+$',
        values: { kind: 'string', maxLength: 5 },
      });
    });

    // referrersOf walks an inline map's value and an inline object's member; each printed patch builds.
    it('repoints a referrer that is the value of an inline map', () => {
      const viaBag = compose(
        withMember('Bag', closedMap('^a$', { $ref: ZMAP })),
        withDefs({ ZMap: closedMap('^z{', { type: 'string' }) }),
      );
      const applied = addAndPatch(
        messageOf(() => buildModel(loadFixture(viaBag))),
        '^[a-z]+$',
      );
      expect(applied.patch).toEqual({
        WidgetDefinition: {
          properties: {
            Bag: { patternProperties: { '^a$': { $ref: '#/definitions/ZMapFixed' } } },
          },
        },
      });
      const built = buildModel(loadFixture(viaBag, [], applied));
      expect(typeIn(built, 'WidgetDefinition', 'Bag')).toMatchObject({
        kind: 'map',
        values: { kind: 'map', keyPattern: '^[a-z]+$' },
      });
    });

    it('repoints a referrer that is a member of an inline object', () => {
      const viaObj = compose(
        withMember('Obj', inlineObject({ Keyed: node({ $ref: ZMAP }) })),
        withDefs({ ZMap: closedMap('^z{', { type: 'string' }) }),
      );
      const applied = addAndPatch(
        messageOf(() => buildModel(loadFixture(viaObj))),
        '^[a-z]+$',
      );
      expect(applied.patch).toEqual({
        WidgetDefinition: {
          properties: {
            Obj: { properties: { Keyed: { $ref: '#/definitions/ZMapFixed' } } },
          },
        },
      });
      const built = buildModel(loadFixture(viaObj, [], applied));
      expect(typeIn(built, 'Obj', 'Keyed')).toMatchObject({
        kind: 'map',
        keyPattern: '^[a-z]+$',
      });
    });

    // The shape of the parent decides whether a segment is an array's items or an object's member: a member literally named
    // `items` is patched under `properties`.
    it('patches an inline object member named items under properties, and one named values too', () => {
      const named = (name: string) =>
        messageOf(() =>
          buildModel(loadFixture(withMember('Obj', inlineObject({ [name]: node(bad) })))),
        );
      for (const name of ['items', 'values']) {
        expect(JSON.parse(patchOf(named(name)))).toEqual({
          WidgetDefinition: {
            properties: { Obj: { properties: { [name]: { pattern: '...' } } } },
          },
        });
      }
    });

    it('refuses a printed copy that drops additionalProperties false, which is why the copy is always closed', () => {
      const open = compose(
        withMember('Keyed', node({ $ref: ZMAP })),
        withDefs({
          ZMap: node({ type: 'object', patternProperties: { '^a{': { type: 'string' } } }),
        }),
      );
      const applied = addAndPatch(
        messageOf(() => buildModel(loadFixture(open))),
        '^[a-z]+$',
      );
      const closed = applied.add['ZMapFixed'] as Record<string, unknown>;
      expect(closed['additionalProperties']).toBe(false);
      const opened = Object.fromEntries(
        Object.entries(closed).filter(([k]) => k !== 'additionalProperties'),
      );
      expect(() =>
        buildModel(loadFixture(open, [], { add: { ZMapFixed: opened }, patch: applied.patch })),
      ).toThrow('add "ZMapFixed" must be a closed object');
    });
  });

  // Must-not-flag: a definition member literally named `values` is a member, not a map value, so its hint is the
  // properties-keyed patch. (The name is not PascalCase, so the member could not build once the pattern is fixed; the
  // test reads the hint the pattern refusal prints, which comes first.)
  it('keeps the properties-keyed hint for a definition member that is named values', () => {
    const named = withMember('values', node({ type: 'string', pattern: '*x' }));
    const message = messageOf(() => buildModel(loadFixture(named)));
    expect(message).toMatch(/^invalid pattern on WidgetDefinition\.values /);
    expect(JSON.parse(patchOf(message))).toEqual({
      WidgetDefinition: { properties: { values: { pattern: '...' } } },
    });
  });

  it('refuses a pattern on an array item and on a map value the same way', () => {
    expect(() =>
      buildModel(
        loadFixture(
          withMember('Many', node({ type: 'array', items: { type: 'string', pattern: '[' } })),
        ),
      ),
    ).toThrow(/^invalid pattern on WidgetDefinition\.Many\.items \(compiled with the u flag\): /);
    expect(() =>
      buildModel(
        loadFixture(
          withMember(
            'Bag',
            node({
              type: 'object',
              additionalProperties: false,
              patternProperties: { '^a$': { type: 'string', pattern: '*x' } },
            }),
          ),
        ),
      ),
    ).toThrow(/^invalid pattern on WidgetDefinition\.Bag\.values \(compiled with the u flag\): /);
  });

  it.each([
    ['a Unicode property escape', '^\\p{L}+$'],
    ['a negated property escape', '^\\P{L}+$'],
    ['a braced code point escape', '^\\u{1F600}$'],
    ['a character outside the basic plane', '^\u{1F600}+$'],
  ])('accepts %s, which compiles with the u flag', (_label, pattern) => {
    const m = buildModel(loadFixture(withMember('Uni', node({ type: 'string', pattern }))));
    expect(m.structs.find((s) => s.name === 'WidgetDefinition')).toBeDefined();
  });

  it.each([
    ['a lone property escape', '^\\p+$'],
    ['an unescaped brace', '^a{'],
    ['an identity escape of a letter', '^\\q$'],
  ])('refuses %s, which compiles without the u flag and not with it', (_label, pattern) => {
    // Control: the engine in its non-u mode takes the pattern, so only the u flag refuses it.
    expect(() => new RegExp(pattern)).not.toThrow();
    expect(() =>
      buildModel(loadFixture(withMember('Uni', node({ type: 'string', pattern })))),
    ).toThrow(/^invalid pattern on WidgetDefinition\.Uni \(compiled with the u flag\): /);
  });

  it('accepts the ASCII character classes and anchors the committed schemas use', () => {
    const m = buildModel(
      loadFixture(withMember('Ok', node({ type: 'string', pattern: '^[\\w\\-]+$|^arn:.*$' }))),
    );
    expect(m.structs.find((s) => s.name === 'WidgetDefinition')).toBeDefined();
  });

  it('compiles every pattern of the committed schemas, member and constraint variant alike, with the u flag', () => {
    const real = loadSchemas(
      path.join(__dirname, '..', 'schemas'),
      path.join(__dirname, '..', 'overrides.json'),
      path.join(__dirname, '..', 'variants.json'),
    );
    expect(() => buildModel(real)).not.toThrow();
    const patterns = new Set<string>();
    const visit = (n: SchemaNode | undefined): void => {
      if (!n) return;
      if (n.pattern !== undefined) patterns.add(n.pattern);
      Object.values(n.properties ?? {}).forEach(visit);
      visit(n.items);
      Object.values(n.patternProperties ?? {}).forEach(visit);
    };
    for (const d of real.definitions.values()) visit(d);
    for (const r of real.resources) Object.values(r.schema.properties).forEach(visit);
    for (const perMember of real.constraintVariants.values())
      for (const perResource of Object.values(perMember))
        for (const set of Object.values(perResource)) if (set.pattern) patterns.add(set.pattern);
    expect(patterns.size).toBeGreaterThan(10);
    for (const p of patterns) {
      expect(() => new RegExp(p, PATTERN_FLAGS)).not.toThrow();
    }
  });
});

describe('buildModel keywords inside the per-resource constraint variants', () => {
  const node = (n: object) => n as SchemaNode;
  const doc = (short: string, member: SchemaNode): RegistrySchema => ({
    typeName: `AWS::Fixture::${short}`,
    primaryIdentifier: ['/properties/Id'],
    additionalProperties: false,
    definitions: {
      Perm: { type: 'object', additionalProperties: false, properties: { N: member } },
    },
    properties: {
      Id: { type: 'string' },
      Permissions: { type: 'array', items: { $ref: '#/definitions/Perm' } },
    },
  });
  const load = (wide: SchemaNode, narrow: SchemaNode) =>
    loadDocuments(
      [
        { short: 'Wide', typeName: 'AWS::Fixture::Wide', schema: doc('Wide', wide) },
        { short: 'Narrow', typeName: 'AWS::Fixture::Narrow', schema: doc('Narrow', narrow) },
      ],
      { add: {}, patch: {} },
      [],
    );

  it('refuses a disputed keyword its node type does not admit, naming the resource', () => {
    // maxLength on an integer in ONE resource's schema: the merged node has it stripped, so the
    // per-type list never saw it.
    expect(() =>
      buildModel(load(node({ type: 'integer', maxLength: 5 }), node({ type: 'integer' }))),
    ).toThrow('Perm.N: unsupported keyword maxLength (resource Wide)');
    expect(() =>
      buildModel(load(node({ type: 'integer' }), node({ type: 'integer', pattern: '^a' }))),
    ).toThrow('Perm.N: unsupported keyword pattern (resource Narrow)');
    expect(() =>
      buildModel(load(node({ type: 'string', minItems: 1 }), node({ type: 'string' }))),
    ).toThrow('Perm.N: unsupported keyword minItems (resource Wide)');
  });

  it('refuses a disputed pattern that does not compile, naming the resource', () => {
    expect(() =>
      buildModel(
        load(node({ type: 'string', pattern: '^(a' }), node({ type: 'string', pattern: '^a' })),
      ),
    ).toThrow(
      /^invalid pattern on Perm\.N \(resource Wide\) \(compiled with the u flag\): .*Unterminated group/,
    );
  });

  it('still builds a disputed keyword its node type admits (control)', () => {
    const m = buildModel(
      load(node({ type: 'string', maxLength: 5 }), node({ type: 'string', maxLength: 6 })),
    );
    expect(m.structs.find((s) => s.name === 'Perm')!.constraintVariants).toEqual({
      N: { Wide: { maxLength: 5 }, Narrow: { maxLength: 6 } },
    });
  });
});

describe('buildModel variants with a scalar arm', () => {
  it('models the scalar arm with its own type and marks the struct a variant', () => {
    const creds: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      description: VARIANT_SENTENCE,
      properties: {
        Pair: { $ref: '#/definitions/SolidFill' },
        SecretArn: { type: 'string', pattern: '^arn:' },
      },
    };
    const m = buildModel(
      loadFixture((s) => ({ ...s, definitions: { ...s.definitions, Creds: creds } })),
    );
    const s = m.structs.find((x) => x.name === 'Creds')!;
    expect(s.variant).toBe(true);
    expect(m.variants).toEqual(['Creds', 'Shape']);
    expect(s.members.map((x) => [x.cfnName, x.name, x.required, x.type])).toEqual([
      ['Pair', 'pair', false, { kind: 'struct', name: 'SolidFill' }],
      ['SecretArn', 'secretArn', false, { kind: 'string', pattern: '^arn:' }],
    ]);
  });
});

// The fixture's resource is Widget, so its root struct is WidgetResource. A schema definition of that name is generated as
// WidgetResourceItem, and the struct or enum built from it keeps the schema name in `schemaName`.
describe('buildModel with a schema definition named like the resource root struct', () => {
  const node = (n: object) => n as SchemaNode;
  const messageOf = (build: () => unknown): string => {
    try {
      build();
    } catch (err) {
      return (err as Error).message;
    }
    return '';
  };
  const itemDefinition = node({
    type: 'object',
    additionalProperties: false,
    description: '<p>A resource attached to the widget.</p>',
    properties: {
      ResourceArn: { type: 'string' },
      ResourceType: { type: 'string', enum: ['TOPIC', 'DASHBOARD'] },
    },
    required: ['ResourceArn'],
  });
  /** The fixture with the definition `WidgetResource` and a root property `Resources`, by default a list of it. */
  const withResourceItem =
    (
      definition: SchemaNode,
      resources: SchemaNode = node({
        type: 'array',
        items: { $ref: '#/definitions/WidgetResource' },
      }),
    ) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: { ...s.definitions, WidgetResource: definition },
      properties: { ...s.properties, Resources: resources },
    });
  const structOf = (m: Model, name: string) => m.structs.find((s) => s.name === name);
  const resourcesType = (m: Model) =>
    structOf(m, 'WidgetResource')!.members.find((x) => x.cfnName === 'Resources')!.type;

  it('generates the definition as WidgetResourceItem, keeps the root struct, and points the members that referenced it at the new name', () => {
    const built = buildModel(loadFixture(withResourceItem(itemDefinition)));
    const root = structOf(built, 'WidgetResource')!;
    expect(root.origin).toBe('resource');
    expect('schemaName' in root).toBe(false);
    expect(root.members.find((x) => x.cfnName === 'Resources')).toMatchObject({
      name: 'resources',
      required: false,
      type: { kind: 'array', items: { kind: 'struct', name: 'WidgetResourceItem' } },
    });
    const item = structOf(built, 'WidgetResourceItem')!;
    expect(item).toMatchObject({
      name: 'WidgetResourceItem',
      origin: 'definition',
      schemaName: 'WidgetResource',
      doc: 'A resource attached to the widget.',
      variant: false,
    });
    expect(item.members.map((x) => [x.cfnName, x.required, x.type])).toEqual([
      ['ResourceArn', true, { kind: 'string' }],
      ['ResourceType', false, { kind: 'enum', name: 'ResourceType' }],
    ]);
    // The inline enum is hoisted under its member name, as any inline enum is.
    expect(built.enums.find((e) => e.name === 'ResourceType')!.members.map((x) => x.value)).toEqual(
      ['TOPIC', 'DASHBOARD'],
    );
    // Only the type built from the renamed definition carries a schema name.
    expect(built.structs.filter((s) => 'schemaName' in s).map((s) => s.name)).toEqual([
      'WidgetResourceItem',
    ]);
    expect(built.enums.filter((e) => 'schemaName' in e).map((e) => e.name)).toEqual([]);
    expect(complianceViolations(built)).toEqual([]);
  });

  it('generates an enum definition as the enum WidgetResourceItem, and a member that referenced it names the new enum', () => {
    const kind = node({
      type: 'string',
      enum: ['TOPIC', 'DASHBOARD'],
      description: '<p>The kind of resource.</p>',
    });
    const built = buildModel(
      loadFixture(withResourceItem(kind, node({ $ref: '#/definitions/WidgetResource' }))),
    );
    expect(built.enums.find((e) => e.name === 'WidgetResourceItem')).toEqual({
      name: 'WidgetResourceItem',
      members: [
        { name: 'TOPIC', value: 'TOPIC' },
        { name: 'DASHBOARD', value: 'DASHBOARD' },
      ],
      doc: 'The kind of resource.',
      schemaName: 'WidgetResource',
    });
    expect(resourcesType(built)).toEqual({ kind: 'enum', name: 'WidgetResourceItem' });
    expect(built.structs.some((s) => s.name === 'WidgetResourceItem')).toBe(false);
  });

  it('inlines a map definition named like the root struct where it is referenced, and the loader still lists the rename', () => {
    const map = node({
      type: 'object',
      additionalProperties: false,
      patternProperties: { '^[a-z]+$': { $ref: '#/definitions/Label' } },
    });
    const loaded = loadFixture(
      withResourceItem(map, node({ $ref: '#/definitions/WidgetResource' })),
    );
    expect(loaded.renamed).toEqual(new Map([['WidgetResource', 'WidgetResourceItem']]));
    const built = buildModel(loaded);
    expect(resourcesType(built)).toEqual({
      kind: 'map',
      keyPattern: '^[a-z]+$',
      values: { kind: 'struct', name: 'Label' },
    });
    expect(built.structs.some((s) => s.name === 'WidgetResourceItem')).toBe(false);
    expect(built.enums.some((e) => e.name === 'WidgetResourceItem')).toBe(false);
  });

  it('marks the renamed definition a variant when variants.json lists its generated name', () => {
    const variant = node({
      type: 'object',
      additionalProperties: false,
      properties: {
        CircleShape: { $ref: '#/definitions/CircleShape' },
        SquareShape: { $ref: '#/definitions/SquareShape' },
      },
    });
    const built = buildModel(loadFixture(withResourceItem(variant), ['WidgetResourceItem']));
    expect(structOf(built, 'WidgetResourceItem')).toMatchObject({
      variant: true,
      schemaName: 'WidgetResource',
    });
    expect(built.variants).toEqual(['Shape', 'WidgetResourceItem']);
  });

  // A patch under the schema name would be a resource patch, so the remedy for a member of the renamed definition is filed under
  // the generated name.
  it('prints the pattern remedy for a member of the renamed definition as a patch under the generated name, and it builds', () => {
    const bad = withResourceItem(
      node({
        type: 'object',
        additionalProperties: false,
        properties: { Code: { type: 'string', pattern: '*x' } },
      }),
    );
    const message = messageOf(() => buildModel(loadFixture(bad)));
    expect(message).toMatch(
      /^invalid pattern on WidgetResourceItem\.Code \(compiled with the u flag\): /,
    );
    const found = /\(patch: (.*)\)$/.exec(message);
    if (found === null) throw new Error(`no patch in: ${message}`);
    expect(JSON.parse(found[1]!)).toEqual({
      WidgetResourceItem: { properties: { Code: { pattern: '...' } } },
    });
    const patch = JSON.parse(
      found[1]!.replace('"..."', () => JSON.stringify('^[a-z]+$')),
    ) as Record<string, unknown>;
    const built = buildModel(loadFixture(bad, [], { add: {}, patch }));
    expect(structOf(built, 'WidgetResourceItem')!.members).toEqual([
      expect.objectContaining({ cfnName: 'Code', type: { kind: 'string', pattern: '^[a-z]+$' } }),
    ]);
  });

  it('names the generated type as the definition type of a resource whose Definition referenced the renamed definition', () => {
    const asDefinition = (s: RegistrySchema): RegistrySchema => {
      const withItem = withResourceItem(itemDefinition)(s);
      return {
        ...withItem,
        properties: {
          ...withItem.properties,
          Definition: node({ $ref: '#/definitions/WidgetResource' }),
        },
      };
    };
    const built = buildModel(loadFixture(asDefinition));
    expect(built.resources.map((r) => [r.structName, r.definitionType])).toEqual([
      ['WidgetResource', 'WidgetResourceItem'],
    ]);
    expect(
      structOf(built, 'WidgetResource')!.members.find((x) => x.cfnName === 'Definition')!.type,
    ).toEqual({ kind: 'struct', name: 'WidgetResourceItem' });
  });

  // The generated name is claimed like any type name, so an inline object hoisted under it is refused, as every hoisted
  // collision is. Every definition name is claimed before any struct is built, so the hoisted type is the second claimant
  // whether the definition that holds the inline object sorts before the renamed one or after it.
  const withHoistUnder =
    (holder: string) =>
    (s: RegistrySchema): RegistrySchema => {
      const withItem = withResourceItem(itemDefinition)(s);
      return {
        ...withItem,
        definitions: {
          ...withItem.definitions,
          [holder]: node({
            type: 'object',
            additionalProperties: false,
            properties: {
              WidgetResourceItem: {
                type: 'object',
                additionalProperties: false,
                properties: { Note: { type: 'string' } },
              },
            },
          }),
        },
      };
    };

  it.each(['Holder', 'Zed'])(
    'refuses an inline object hoisted under the generated name by the definition %s, with the remedy',
    (holder) => {
      expect(messageOf(() => buildModel(loadFixture(withHoistUnder(holder))))).toBe(
        collisionRefusal(
          'WidgetResourceItem',
          'definition',
          `hoisted ${holder}/WidgetResourceItem`,
          heldNameRemedy(`${holder}.WidgetResourceItem`),
        ),
      );
    },
  );
});

describe('buildModel on the committed schemas', () => {
  const root = path.join(__dirname, '..');
  let loaded: LoadResult;
  let real: Model;
  let camelToCfn: Record<string, string>;
  beforeAll(() => {
    loaded = loadSchemas(
      path.join(root, 'schemas'),
      path.join(root, 'overrides.json'),
      path.join(root, 'variants.json'),
    );
    real = buildModel(loaded);
    camelToCfn = Object.fromEntries(real.memberNames);
  });

  it('accounts for every merged definition: a struct, an enum or an inlined map', () => {
    const emitted = new Set([
      ...real.structs.filter((s) => s.origin === 'definition').map((s) => s.name),
      ...real.enums.map((e) => e.name),
    ]);
    const maps = [...loaded.definitions.entries()]
      .filter(([, d]) => d.type === 'object' && !d.properties && d.patternProperties)
      .map(([n]) => n);
    const missing = [...loaded.definitions.keys()].filter(
      (n) => !emitted.has(n) && !maps.includes(n),
    );
    expect(loaded.definitions.size).toBeGreaterThan(900);
    expect(missing).toEqual([]);
  });

  // A characterization: the root-struct rule renames one definition of the committed schemas, Space's SpaceResource (the name of
  // Space's root struct), and `loaded.renamed` holds that kind only. The rename.definitions table of overrides.json generates two
  // more under another name: ActionConnector's IAMConnectionMetadata (jsii refuses an I followed by a capital) and TopicV2's
  // DataSetReference (it differs from the shared one). The struct generated from a definition of either kind carries the schema's
  // name, and no other type does.
  it('renames only the SpaceResource definition by the root-struct rule, and only the structs generated from a renamed definition carry a schemaName key', () => {
    expect([...loaded.renamed]).toEqual([['SpaceResource', 'SpaceResourceItem']]);
    expect(
      real.structs.filter((s) => 'schemaName' in s).map((s) => [s.name, s.schemaName]),
    ).toEqual([
      ['IamConnectionMetadata', 'IAMConnectionMetadata'],
      ['SpaceResourceItem', 'SpaceResource'],
      ['TopicV2DataSetReference', 'DataSetReference'],
    ]);
    expect(real.enums.filter((e) => 'schemaName' in e).map((e) => e.name)).toEqual([]);
  });

  it('builds one <Short>Resource struct per resource type', () => {
    expect(real.structs.filter((s) => s.origin === 'resource').map((s) => s.name)).toEqual(
      QUICKSIGHT_TYPES.map((t) => `${t.short}Resource`).sort(),
    );
    expect(real.resources.map((r) => r.short)).toEqual(QUICKSIGHT_TYPES.map((t) => t.short));
  });

  it('spells the reserved-word renames with the Prop suffix, and never with Value', () => {
    expect(camelToCfn['typeProp']).toBe('Type');
    expect(camelToCfn['fromProp']).toBe('From');
    expect(camelToCfn['typeValue']).toBeUndefined();
    // FromValue is a real member and keeps its own spelling.
    expect(camelToCfn['fromValue']).toBe('FromValue');
  });

  it('models the scalar arm of a variant: DataSourceCredentials.SecretArn is a string', () => {
    const creds = real.structs.find((s) => s.name === 'DataSourceCredentials')!;
    expect(creds.variant).toBe(true);
    expect(creds.members.find((m) => m.cfnName === 'SecretArn')!.type.kind).toBe('string');
    expect(real.variants).toEqual(expect.arrayContaining([...loaded.variants]));
  });

  it('pins the keywords each node kind carries (the per-kind allowlists are exactly these)', () => {
    // Measured 2026-11-30 over the merged definitions and the resources' property tables. `format` appears on
    // integers (int64) and on strings (mostly date-time), and no object or map carries `title`.
    const kindOf = (n: SchemaNode): string =>
      n.$ref
        ? 'ref'
        : n.type === 'object'
          ? n.patternProperties && !n.properties
            ? 'map'
            : 'object'
          : n.type === 'string' && n.enum
            ? 'enumString'
            : (n.type ?? 'none');
    const seen = new Map<string, Set<string>>();
    const visit = (n: SchemaNode | undefined): void => {
      if (!n) return;
      const k = kindOf(n);
      if (!seen.has(k)) seen.set(k, new Set());
      for (const kw of Object.keys(n)) seen.get(k)!.add(kw);
      Object.values(n.properties ?? {}).forEach(visit);
      visit(n.items);
      Object.values(n.patternProperties ?? {}).forEach(visit);
    };
    for (const d of loaded.definitions.values()) visit(d);
    for (const r of loaded.resources) Object.values(r.schema.properties).forEach(visit);
    const summarize = (m: Map<string, Set<string>>) =>
      Object.fromEntries(
        [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, [...v].sort()]),
      );
    expect(summarize(seen)).toEqual({
      array: ['description', 'insertionOrder', 'items', 'maxItems', 'minItems', 'type'],
      boolean: ['default', 'description', 'type'],
      // A string with an enum carries no length, pattern or format keyword (the Builder reads none of them).
      enumString: ['description', 'enum', 'type'],
      integer: ['default', 'description', 'format', 'type'],
      map: ['additionalProperties', 'maxProperties', 'minProperties', 'patternProperties', 'type'],
      // The free-form node of a JSON-document member (`{}`): no type and no keyword at all.
      none: [],
      number: ['default', 'description', 'maximum', 'minimum', 'type'],
      object: ['additionalProperties', 'description', 'properties', 'required', 'type'],
      ref: ['$ref'],
      string: ['default', 'description', 'format', 'maxLength', 'minLength', 'pattern', 'type'],
    });

    // The per-resource constraint sets are walked too, each laid over the merged member node it
    // belongs to: the merged node alone has the disputed keywords stripped off.
    const variantSeen = new Map<string, Set<string>>();
    for (const [struct, perMember] of loaded.constraintVariants) {
      for (const [mem, perResource] of Object.entries(perMember)) {
        const base = loaded.definitions.get(struct)!.properties![mem]!;
        for (const set of Object.values(perResource)) {
          const k = kindOf({ ...base, ...set });
          if (!variantSeen.has(k)) variantSeen.set(k, new Set());
          for (const kw of Object.keys(set)) variantSeen.get(k)!.add(kw);
        }
      }
    }
    expect(summarize(variantSeen)).toEqual({
      array: ['insertionOrder', 'maxItems'],
      // maxLength joined with TopicV2: CustomInstructions.customInstructionsString holds 10000 characters for Topic and 5000 for TopicV2.
      string: ['maxLength', 'minLength', 'pattern'],
    });
  });

  it('builds the two empty object definitions the same from one schema as from all three', () => {
    const analysis = JSON.parse(
      fs.readFileSync(path.join(root, 'schemas', 'aws-quicksight-analysis.json'), 'utf8'),
    ) as RegistrySchema;
    const once = buildModel(
      loadDocuments(
        [{ short: 'Analysis', typeName: analysis.typeName, schema: analysis }],
        { add: {}, patch: {} },
        [],
      ),
    );
    for (const name of ['AxisDisplayDataDrivenRange', 'AllSheetsFilterScopeConfiguration']) {
      const one = once.structs.find((s) => s.name === name);
      expect(one).toBeDefined();
      expect(one!.members).toEqual([]);
      expect(JSON.stringify(one)).toBe(JSON.stringify(real.structs.find((s) => s.name === name)));
    }
  });

  it('builds the same Model twice from one load (no hidden state)', () => {
    expect(JSON.stringify(buildModel(loaded))).toBe(JSON.stringify(real));
  });

  it('builds the same Model from a second load off disk and from a copy with every properties and definitions key reversed', () => {
    const again = loadSchemas(
      path.join(root, 'schemas'),
      path.join(root, 'overrides.json'),
      path.join(root, 'variants.json'),
    );
    expect(firstDifference(buildModel(again), real)).toBe('identical');

    // Enum value order is meaningful and stays as the registry wrote it; only the key order of the
    // `properties` and `definitions` objects is reversed.
    const reverseKeys = (node: unknown, reverse = false): unknown => {
      if (Array.isArray(node)) return node.map((n) => reverseKeys(n));
      if (node === null || typeof node !== 'object') return node;
      const entries = Object.entries(node);
      if (reverse) entries.reverse();
      return Object.fromEntries(
        entries.map(([k, v]) => [k, reverseKeys(v, k === 'properties' || k === 'definitions')]),
      );
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-reversed-'));
    try {
      for (const t of QUICKSIGHT_TYPES) {
        const doc = JSON.parse(fs.readFileSync(path.join(root, 'schemas', t.file), 'utf8'));
        fs.writeFileSync(path.join(dir, t.file), JSON.stringify(reverseKeys(doc, false)));
      }
      const reversed = loadSchemas(
        dir,
        path.join(root, 'overrides.json'),
        path.join(root, 'variants.json'),
      );
      // A dead reversal would pass vacuously: the copy's first definition is the original's last.
      const keysOf = (dirName: string) =>
        Object.keys(
          JSON.parse(fs.readFileSync(path.join(dirName, 'aws-quicksight-dataset.json'), 'utf8'))
            .definitions,
        );
      const original = keysOf(path.join(root, 'schemas'));
      expect(original.length).toBeGreaterThan(100);
      expect(keysOf(dir)).toEqual([...original].reverse());
      // Byte-identical, not toEqual: toEqual ignores object key order, and the emitters write
      // `constraintVariants` in key order.
      expect(firstDifference(buildModel(reversed), real)).toBe('identical');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// overrides.json `rename.hoisted` names a hoisted type by the path of the member it hangs from, `<Owner>.<Member>`. The fixture's
// resource is Widget, so its root struct is WidgetResource and a definition named like it is generated as WidgetResourceItem.
describe('buildModel with a rename.hoisted table', () => {
  const messageOf = (build: () => unknown): string => {
    try {
      build();
    } catch (err) {
      return (err as Error).message;
    }
    return '';
  };
  const same = (s: RegistrySchema): RegistrySchema => s;
  const withTable = (hoisted: Record<string, string>): Overrides => ({
    add: {},
    patch: {},
    rename: { hoisted },
  });
  /** The fixture with a root property `Status`, an inline enum hoisted from the resource's own struct. */
  const withStatus = (s: RegistrySchema): RegistrySchema => ({
    ...s,
    properties: { ...s.properties, Status: { type: 'string', enum: ['ON', 'OFF'] } },
  });
  /** `withStatus` and a definition of the given name, an enum. */
  const withStatusAnd =
    (definition: string) =>
    (s: RegistrySchema): RegistrySchema => {
      const withEnum = withStatus(s);
      return {
        ...withEnum,
        definitions: {
          ...withEnum.definitions,
          [definition]: { type: 'string', enum: ['A', 'B'] },
        },
      };
    };
  /** The fixture with the definition `WidgetResource`, generated as WidgetResourceItem, and its inline enum member `ResourceType`. */
  const withResourceItem = (s: RegistrySchema): RegistrySchema => ({
    ...s,
    definitions: {
      ...s.definitions,
      WidgetResource: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ResourceArn: { type: 'string' },
          ResourceType: { type: 'string', enum: ['TOPIC', 'DASHBOARD'] },
        },
        required: ['ResourceArn'],
      },
    },
    properties: { ...s.properties, Resources: { $ref: '#/definitions/WidgetResource' } },
  });
  const structNames = (m: Model): string[] => m.structs.map((s) => s.name);
  const enumNames = (m: Model): string[] => m.enums.map((e) => e.name);
  const typeOf = (m: Model, struct: string, cfn: string) =>
    m.structs.find((s) => s.name === struct)!.members.find((x) => x.cfnName === cfn)!.type;
  const build = (mutate: (s: RegistrySchema) => RegistrySchema, hoisted: Record<string, string>) =>
    buildModel(loadFixture(mutate, [], withTable(hoisted)));
  /** What an entry that names no path to re-key is told: a definition that takes a root export's name has no overrides.json remedy. */
  const GENERATOR_REMEDY =
    'A definition that takes the name of a root export has no overrides.json remedy (rename.definitions needs a merge refusal or a name jsii refuses): name it apart in the generator, a change with a red test first';
  /**
   * The refusal of entries no hoisted type takes, none of which names a path it was probably meant to key: `named` is the quoted
   * paths. It sends the reader to the root exports, and says that a definition which takes a root export's name has no remedy in
   * overrides.json.
   */
  const unusedEntry = (named: string, entries = false): string =>
    `overrides.json: rename.hoisted names no hoisted type at ${named}; check the root exports of @cfq/core before removing the ${entries ? 'entries' : 'entry'}. ${GENERATOR_REMEDY}`;
  /** The refusal when every entry names the path it was probably meant to key: the advice is to re-key it, and no more. */
  const rekeyEntry = (named: string, entries = false): string =>
    `overrides.json: rename.hoisted names no hoisted type at ${named}; re-key the ${entries ? 'entries' : 'entry'} as suggested`;
  /** The fixture with a root property `Options`, an inline object hoisted under that name beside the one WidgetDefinition has. */
  const withRootOptions = (s: RegistrySchema): RegistrySchema => ({
    ...s,
    properties: {
      ...s.properties,
      Options: {
        type: 'object',
        additionalProperties: false,
        properties: { Note: { type: 'string' } },
      },
    },
  });

  it('builds the same model with an empty table as with no table', () => {
    expect(firstDifference(build(same, {}), buildModel(loadFixture()))).toBe('identical');
  });

  it('names an inline object by its entry, and points its member at the new name', () => {
    const built = build(same, { 'WidgetDefinition.Options': 'WidgetDefinitionOptions' });
    expect(structNames(built)).toContain('WidgetDefinitionOptions');
    expect(structNames(built)).not.toContain('Options');
    expect(built.structs.find((s) => s.name === 'WidgetDefinitionOptions')!.origin).toBe('hoisted');
    expect(typeOf(built, 'WidgetDefinition', 'Options')).toEqual({
      kind: 'struct',
      name: 'WidgetDefinitionOptions',
    });
    expect(complianceViolations(built)).toEqual([]);
  });

  it('keys a type nested in an inline object by the path through the inline object', () => {
    const built = build(same, { 'WidgetDefinition.Options.Density': 'WidgetDefinitionDensity' });
    expect(enumNames(built)).toContain('WidgetDefinitionDensity');
    expect(enumNames(built)).not.toContain('Density');
    // The inline object keeps its own name: only the nested type has an entry.
    expect(typeOf(built, 'Options', 'Density')).toEqual({
      kind: 'enum',
      name: 'WidgetDefinitionDensity',
    });
    expect(complianceViolations(built)).toEqual([]);
  });

  it('keys an enum of the resource own properties by the root struct, WidgetResource', () => {
    const built = build(withStatus, { 'WidgetResource.Status': 'WidgetStatus' });
    expect(enumNames(built)).toContain('WidgetStatus');
    expect(enumNames(built)).not.toContain('Status');
    expect(typeOf(built, 'WidgetResource', 'Status')).toEqual({
      kind: 'enum',
      name: 'WidgetStatus',
    });
    // Without the entry the enum keeps its member's name.
    expect(enumNames(buildModel(loadFixture(withStatus)))).toContain('Status');
  });

  it('keys a member of the renamed definition by its generated name, WidgetResourceItem', () => {
    const built = build(withResourceItem, {
      'WidgetResourceItem.ResourceType': 'WidgetResourceType',
    });
    expect(typeOf(built, 'WidgetResourceItem', 'ResourceType')).toEqual({
      kind: 'enum',
      name: 'WidgetResourceType',
    });
    expect(
      built.enums.find((e) => e.name === 'WidgetResourceType')!.members.map((x) => x.value),
    ).toEqual(['TOPIC', 'DASHBOARD']);
    expect(enumNames(built)).not.toContain('ResourceType');
    // The enum is no renamed definition, so it carries no schema name; the struct built from the definition still does.
    expect(built.enums.filter((e) => 'schemaName' in e).map((e) => e.name)).toEqual([]);
    expect(built.structs.filter((s) => 'schemaName' in s).map((s) => s.name)).toEqual([
      'WidgetResourceItem',
    ]);
    expect(complianceViolations(built)).toEqual([]);
    // The owner is the generated name of the definition: an entry keyed by the schema's name for it names no hoisted type, and the
    // refusal names the path the entry should have been keyed by.
    expect(
      messageOf(() =>
        build(withResourceItem, { 'WidgetResource.ResourceType': 'WidgetResourceType' }),
      ),
    ).toBe(
      rekeyEntry('"WidgetResource.ResourceType" (did you mean "WidgetResourceItem.ResourceType"?)'),
    );
  });

  it('refuses an entry that names no hoisted type, and says which', () => {
    expect(
      messageOf(() => build(same, { 'WidgetDefinition.Option': 'WidgetDefinitionOption' })),
    ).toBe(unusedEntry('"WidgetDefinition.Option"'));
  });

  it('refuses an entry for a member that is a definition, not an inline type', () => {
    // Alignment is a $ref to an enum definition; no type is hoisted from it, so there is nothing to rename.
    expect(messageOf(() => build(same, { 'WidgetDefinition.Alignment': 'WidgetAlignment' }))).toBe(
      unusedEntry('"WidgetDefinition.Alignment"'),
    );
  });

  it('names every unused entry in one refusal, in the table order, and not the used one', () => {
    const entries = {
      'Nope.One': 'NopeOne',
      'WidgetDefinition.Options': 'WidgetDefinitionOptions',
      'Nope.Two': 'NopeTwo',
    };
    expect(messageOf(() => build(same, entries))).toBe(unusedEntry('"Nope.One", "Nope.Two"', true));
  });

  it('names the path an unused entry was probably meant to key, when a type hoisted from a member of that name has no entry', () => {
    // Widget is the resource's short name, not the generated name of its root struct, WidgetResource.
    expect(messageOf(() => build(withStatus, { 'Widget.Status': 'WidgetStatus' }))).toBe(
      rekeyEntry('"Widget.Status" (did you mean "WidgetResource.Status"?)'),
    );
    // An entry that a type took is not named, whatever its neighbors are.
    const entries = { 'WidgetResource.Status': 'WidgetStatus', 'Widget.Options': 'WidgetOptions' };
    expect(messageOf(() => build(withStatus, entries))).toBe(
      rekeyEntry('"Widget.Options" (did you mean "WidgetDefinition.Options"?)'),
    );
  });

  it('says to re-key the entries that name a path and to check the root exports for the others, and only what applies to each', () => {
    // Both entries are keyed by the schema's short name for the owner: each is told to re-key it, and neither is sent to the root exports.
    const both = { 'Widget.Status': 'WidgetStatus', 'Widget.Options': 'WidgetOptions' };
    expect(messageOf(() => build(withStatus, both))).toBe(
      rekeyEntry(
        '"Widget.Status" (did you mean "WidgetResource.Status"?), "Widget.Options" (did you mean "WidgetDefinition.Options"?)',
        true,
      ),
    );
    // One names a path and one does not: the first is told to re-key, the second to check the root exports before it is removed.
    const mixed = { 'Widget.Status': 'WidgetStatus', 'Nope.One': 'NopeOne' };
    expect(messageOf(() => build(withStatus, mixed))).toBe(
      `overrides.json: rename.hoisted names no hoisted type at "Widget.Status" (did you mean "WidgetResource.Status"?), "Nope.One"; re-key the entry that has a suggestion. For the other, check the root exports of @cfq/core before removing it. ${GENERATOR_REMEDY}`,
    );
    const mixedMany = {
      'Widget.Status': 'WidgetStatus',
      'Widget.Options': 'WidgetOptions',
      'Nope.One': 'NopeOne',
      'Nope.Two': 'NopeTwo',
    };
    expect(messageOf(() => build(withStatus, mixedMany))).toBe(
      `overrides.json: rename.hoisted names no hoisted type at "Widget.Status" (did you mean "WidgetResource.Status"?), "Widget.Options" (did you mean "WidgetDefinition.Options"?), "Nope.One", "Nope.Two"; re-key the entries that have a suggestion. For the others, check the root exports of @cfq/core before removing them. ${GENERATOR_REMEDY}`,
    );
  });

  describe('when several unused entries end in the member name of one type that no entry keys', () => {
    // Every entry below ends in Status or Options, and the one type hoisted from a member of that name that has no entry is
    // WidgetResource.Status or WidgetDefinition.Options. The table does not say which entry was meant to key it: a stale entry, whose
    // owner is gone, can come before the mis-keyed one or after it. So no entry is singled out. The path is named once, every
    // candidate is listed, and the advice is to re-key one and to treat the rest as entries that name no path (two entries re-keyed to
    // the path would be one key written twice, and the later one would win when the file is read).
    const advice = (listed: string, path: string, rest: string): string =>
      `overrides.json: rename.hoisted names no hoisted type at ${listed}; one of ${listed} was probably meant to key "${path}": re-key one. ${rest} ${GENERATOR_REMEDY}`;
    const forTheOther = 'For the other, check the root exports of @cfq/core before removing it.';
    const forTheOthers =
      'For the others, check the root exports of @cfq/core before removing them.';
    const staleFirst = { 'Old.Status': 'OldStatus', 'Widget.Status': 'WidgetStatus' };
    const staleLast = { 'Widget.Status': 'WidgetStatus', 'Old.Status': 'OldStatus' };

    it('names the path once and lists both entries, whichever of them comes first in the table', () => {
      expect(messageOf(() => build(withStatus, staleFirst))).toBe(
        advice('"Old.Status", "Widget.Status"', 'WidgetResource.Status', forTheOther),
      );
      expect(messageOf(() => build(withStatus, staleLast))).toBe(
        advice('"Widget.Status", "Old.Status"', 'WidgetResource.Status', forTheOther),
      );
      // The path is named once, in the advice: no entry carries it beside its name.
      for (const entries of [staleFirst, staleLast]) {
        const message = messageOf(() => build(withStatus, entries));
        expect(message.split('"WidgetResource.Status"')).toHaveLength(2);
        expect(message).not.toContain('did you mean');
      }
    });

    it('builds when one entry is re-keyed to the path and the other is removed, whichever one was kept', () => {
      for (const value of Object.values(staleFirst)) {
        const built = build(withStatus, { 'WidgetResource.Status': value });
        expect(typeOf(built, 'WidgetResource', 'Status')).toEqual({ kind: 'enum', name: value });
      }
    });

    it('lists every entry when there are more than two, and sends all but one of them to the root exports', () => {
      const three = { 'A.Status': 'AStatus', 'B.Status': 'BStatus', 'C.Status': 'CStatus' };
      expect(messageOf(() => build(withStatus, three))).toBe(
        advice('"A.Status", "B.Status", "C.Status"', 'WidgetResource.Status', forTheOthers),
      );
    });

    it('gives each member name its own sentence, and sends all but one entry of each to the root exports', () => {
      const pairs = {
        'Widget.Status': 'WidgetStatus',
        'Old.Status': 'OldStatus',
        'Widget.Options': 'WidgetOptions',
        'Old.Options': 'OldOptions',
      };
      expect(messageOf(() => build(withStatus, pairs))).toBe(
        `overrides.json: rename.hoisted names no hoisted type at "Widget.Status", "Old.Status", "Widget.Options", "Old.Options"; one of "Widget.Status", "Old.Status" was probably meant to key "WidgetResource.Status": re-key one. One of "Widget.Options", "Old.Options" was probably meant to key "WidgetDefinition.Options": re-key one. ${forTheOthers} ${GENERATOR_REMEDY}`,
      );
    });

    it('keeps the suggestion beside an entry that is alone on its member name, and tells each kind of entry what applies to it', () => {
      const entries = {
        'Widget.Options': 'WidgetOptions',
        'Widget.Status': 'WidgetStatus',
        'Old.Status': 'OldStatus',
        'Nope.One': 'NopeOne',
      };
      expect(messageOf(() => build(withStatus, entries))).toBe(
        `overrides.json: rename.hoisted names no hoisted type at "Widget.Options" (did you mean "WidgetDefinition.Options"?), "Widget.Status", "Old.Status", "Nope.One"; re-key the entry that has a suggestion. One of "Widget.Status", "Old.Status" was probably meant to key "WidgetResource.Status": re-key one. ${forTheOthers} ${GENERATOR_REMEDY}`,
      );
    });

    it('treats entries that share a member name as entries that name no path when no type hoisted from it lacks an entry (control)', () => {
      // No type is hoisted from a member named One.
      expect(
        messageOf(() => build(withStatus, { 'Nope.One': 'NopeOne', 'Other.One': 'OtherOne' })),
      ).toBe(unusedEntry('"Nope.One", "Other.One"', true));
      // The one type hoisted from Status has its entry, so the two entries that end in Status have nothing to key.
      const keyed = {
        'WidgetResource.Status': 'WidgetStatus',
        'Old.Status': 'OldStatus',
        'Gone.Status': 'GoneStatus',
      };
      expect(messageOf(() => build(withStatus, keyed))).toBe(
        unusedEntry('"Old.Status", "Gone.Status"', true),
      );
    });
  });

  it('names no path for an unused entry when the only type hoisted from that member already has an entry (control)', () => {
    const entries = {
      'WidgetDefinition.Options': 'WidgetDefinitionOptions',
      'Other.Options': 'OtherOptions',
    };
    expect(messageOf(() => build(same, entries))).toBe(unusedEntry('"Other.Options"'));
  });

  // Only the hoisted type has an entry to change, and it can be the published one, so the refusal also says what renaming it costs
  // and that the definition, which has no entry of its own, is named apart in the generator.
  it('refuses a new name that another type holds, and the remedy names the entry to change and the way out in the generator', () => {
    expect(
      messageOf(() =>
        build(withStatusAnd('WidgetStatus'), { 'WidgetResource.Status': 'WidgetStatus' }),
      ),
    ).toBe(
      collisionRefusal(
        'WidgetStatus',
        'definition',
        'hoisted WidgetResource/Status',
        heldNameRemedy('WidgetResource.Status', 'WidgetStatus'),
      ),
    );
  });

  it('refuses a hoisted type that shares its member name with a definition, and the remedy says to add an entry and the way out in the generator', () => {
    expect(messageOf(() => buildModel(loadFixture(withStatusAnd('Status'))))).toBe(
      collisionRefusal(
        'Status',
        'definition',
        'hoisted WidgetResource/Status',
        heldNameRemedy('WidgetResource.Status'),
      ),
    );
  });

  it('resolves that collision with the entry the remedy names', () => {
    const built = build(withStatusAnd('Status'), { 'WidgetResource.Status': 'WidgetStatus' });
    expect(enumNames(built)).toEqual(expect.arrayContaining(['Status', 'WidgetStatus']));
    expect(typeOf(built, 'WidgetResource', 'Status')).toEqual({
      kind: 'enum',
      name: 'WidgetStatus',
    });
  });

  it('refuses the entry when a refresh moves the inline enum into the definitions, sends the reader to the root exports and says what overrides.json cannot do', () => {
    // The member is now a $ref to a definition: no type is hoisted at the path, and the entry names nothing. The definition keeps the
    // schema's name, which is the plain name the entry kept off the hoisted type (in the committed model, a root export of @cfq/core),
    // so removing the entry is not always safe: the refusal says to check the root exports first, and that if the name is one, no
    // overrides.json table names the definition apart (rename.definitions refuses a definition no other resource holds whose name
    // jsii accepts), so the generator has to.
    const moved = (s: RegistrySchema): RegistrySchema => {
      const withItem = withResourceItem(s);
      const item = withItem.definitions.WidgetResource!;
      return {
        ...withItem,
        definitions: {
          ...withItem.definitions,
          ResourceType: { type: 'string', enum: ['TOPIC', 'DASHBOARD'] },
          WidgetResource: {
            ...item,
            properties: {
              ...item.properties,
              ResourceType: { $ref: '#/definitions/ResourceType' },
            },
          },
        },
      };
    };
    expect(
      messageOf(() => build(moved, { 'WidgetResourceItem.ResourceType': 'WidgetResourceType' })),
    ).toBe(unusedEntry('"WidgetResourceItem.ResourceType"'));
    // Without the entry the model builds, and ResourceType is a definition now.
    expect(enumNames(buildModel(loadFixture(moved)))).toContain('ResourceType');
  });

  it('refuses two entries that give two hoisted types one name, naming both entries', () => {
    expect(
      messageOf(() =>
        build(same, {
          'WidgetDefinition.Options': 'Shared',
          'WidgetDefinition.Options.Density': 'Shared',
        }),
      ),
    ).toBe(
      collisionRefusal(
        'Shared',
        'hoisted WidgetDefinition/Options',
        'hoisted WidgetDefinition/Options/Density',
        `${EITHER_HOISTED}: change ${entryNamed('WidgetDefinition.Options', 'Shared')} or ${entryNamed('WidgetDefinition.Options.Density', 'Shared')}`,
      ),
    );
  });

  it('names the fix for both types when the type with the entry is built first and the type that kept its name meets it', () => {
    // The definitions are built before the root struct, so WidgetDefinition's Options takes the name Status before the root's
    // inline enum Status. The entry's type can be the published one, so the refusal does not send the reader to it alone.
    expect(messageOf(() => build(withStatus, { 'WidgetDefinition.Options': 'Status' }))).toBe(
      collisionRefusal(
        'Status',
        'hoisted WidgetDefinition/Options',
        'hoisted WidgetResource/Status',
        `${EITHER_HOISTED}: change ${entryNamed('WidgetDefinition.Options', 'Status')} or add ${entryToAdd('WidgetResource.Status')}`,
      ),
    );
  });

  it('names the fix for both types when the type that kept its name is built first and the type with the entry meets it', () => {
    expect(messageOf(() => build(withStatus, { 'WidgetResource.Status': 'Options' }))).toBe(
      collisionRefusal(
        'Options',
        'hoisted WidgetDefinition/Options',
        'hoisted WidgetResource/Status',
        `${EITHER_HOISTED}: change ${entryNamed('WidgetResource.Status', 'Options')} or add ${entryToAdd('WidgetDefinition.Options')}`,
      ),
    );
  });

  it('names the fix for both types when neither has an entry', () => {
    expect(messageOf(() => build(withRootOptions, {}))).toBe(
      collisionRefusal(
        'Options',
        'hoisted WidgetDefinition/Options',
        'hoisted WidgetResource/Options',
        `${EITHER_HOISTED}: add ${entryToAdd('WidgetDefinition.Options')} or ${entryToAdd('WidgetResource.Options')}`,
      ),
    );
  });

  it('resolves each of those collisions with either fix it names (control)', () => {
    // An entry for the type that kept its name, or a new name in the entry that took it.
    const viaNewEntry = build(withStatus, {
      'WidgetDefinition.Options': 'Status',
      'WidgetResource.Status': 'WidgetStatus',
    });
    expect(typeOf(viaNewEntry, 'WidgetDefinition', 'Options')).toEqual({
      kind: 'struct',
      name: 'Status',
    });
    expect(typeOf(viaNewEntry, 'WidgetResource', 'Status')).toEqual({
      kind: 'enum',
      name: 'WidgetStatus',
    });
    const viaChangedEntry = build(withStatus, { 'WidgetDefinition.Options': 'WidgetOptions' });
    expect(typeOf(viaChangedEntry, 'WidgetDefinition', 'Options')).toEqual({
      kind: 'struct',
      name: 'WidgetOptions',
    });
    expect(typeOf(viaChangedEntry, 'WidgetResource', 'Status')).toEqual({
      kind: 'enum',
      name: 'Status',
    });
    // Two types that kept their name: an entry for either.
    for (const entry of ['WidgetDefinition.Options', 'WidgetResource.Options']) {
      const built = build(withRootOptions, { [entry]: 'Apart' });
      expect(structNames(built)).toEqual(expect.arrayContaining(['Options', 'Apart']));
    }
  });

  it('refuses an entry whose name is a definition', () => {
    expect(messageOf(() => build(same, { 'WidgetDefinition.Options': 'Item' }))).toBe(
      collisionRefusal(
        'Item',
        'definition',
        'hoisted WidgetDefinition/Options',
        heldNameRemedy('WidgetDefinition.Options', 'Item'),
      ),
    );
  });

  it('claims the root struct names first, so a hoisted type named like one is refused with the remedy', () => {
    // An inline object `WidgetResource` under the definition Holder: definitions are built before the resource struct, so before
    // the claims moved first it was the resource struct that found the name taken, and its message had no remedy.
    const holder = (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: {
        ...s.definitions,
        Holder: {
          type: 'object',
          additionalProperties: false,
          properties: {
            WidgetResource: {
              type: 'object',
              additionalProperties: false,
              properties: { Note: { type: 'string' } },
            },
          },
        },
      },
    });
    expect(messageOf(() => buildModel(loadFixture(holder)))).toBe(
      collisionRefusal(
        'WidgetResource',
        'resource Widget',
        'hoisted Holder/WidgetResource',
        heldNameRemedy('Holder.WidgetResource'),
      ),
    );
  });
});
