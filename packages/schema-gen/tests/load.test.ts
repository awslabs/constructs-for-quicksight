// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadSchemas, mergeDefinition } from '../src/load';
import { QUICKSIGHT_TYPES, RegistrySchema, SchemaNode } from '../src/types';

const str = (extra: Partial<SchemaNode> = {}): SchemaNode => ({
  type: 'string',
  minLength: 1,
  maxLength: 256,
  ...extra,
});

describe('mergeDefinition', () => {
  it('returns a single body unchanged', () => {
    const body: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: { A: str() },
      required: ['A'],
    };
    expect(mergeDefinition('X', [{ short: 'Dashboard', schema: body }]).merged).toEqual(body);
  });

  it('does not give a merged string definition an empty properties table', () => {
    const e: SchemaNode = { type: 'string', enum: ['A'] };
    const { merged } = mergeDefinition('E', [
      { short: 'Analysis', schema: e },
      { short: 'Dashboard', schema: e },
    ]);
    expect(merged).toEqual(e);
    expect('properties' in merged).toBe(false);
  });

  it('unions optional members and keeps the first description', () => {
    const a: SchemaNode = { type: 'object', additionalProperties: false, properties: { A: str() } };
    const b: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      description: '<p>from b</p>',
      properties: { A: str(), B: str() },
    };
    const { merged, constraintVariants } = mergeDefinition('AssetOptions', [
      { short: 'Analysis', schema: a },
      { short: 'Dashboard', schema: b },
    ]);
    expect(Object.keys(merged.properties!)).toEqual(['A', 'B']);
    expect(merged.description).toBe('<p>from b</p>');
    expect(constraintVariants).toEqual({});
  });

  it('records disagreeing constraint keywords per resource and drops them from the merged member', () => {
    const six: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      required: ['Actions', 'Principal'],
      properties: {
        Actions: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'string' } },
        Principal: str(),
      },
    };
    const folder: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      required: ['Actions', 'Principal'],
      properties: {
        Actions: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          insertionOrder: false,
          items: { type: 'string' },
        },
        Principal: str({ pattern: '^arn:.*' }),
      },
    };
    const { merged, constraintVariants } = mergeDefinition('ResourcePermission', [
      { short: 'Dashboard', schema: six },
      { short: 'Folder', schema: folder },
    ]);
    expect(merged.properties!.Actions).toEqual({
      type: 'array',
      minItems: 1,
      items: { type: 'string' },
    });
    expect(merged.properties!.Principal).toEqual({ type: 'string', minLength: 1, maxLength: 256 });
    expect(constraintVariants).toEqual({
      Actions: { Dashboard: { maxItems: 30 }, Folder: { maxItems: 20, insertionOrder: false } },
      Principal: { Dashboard: {}, Folder: { pattern: '^arn:.*' } },
    });
  });

  it('refuses when required sets differ', () => {
    const a: SchemaNode = { type: 'object', properties: { A: str() }, required: ['A'] };
    const b: SchemaNode = { type: 'object', properties: { A: str() } };
    expect(() =>
      mergeDefinition('X', [
        { short: 'Analysis', schema: a },
        { short: 'Theme', schema: b },
      ]),
    ).toThrow('definition "X": required differs between Analysis ["A"] and Theme []');
  });

  it('refuses when a shared member differs beyond constraint keywords', () => {
    const a: SchemaNode = { type: 'object', properties: { A: { $ref: '#/definitions/P' } } };
    const b: SchemaNode = { type: 'object', properties: { A: { $ref: '#/definitions/Q' } } };
    expect(() =>
      mergeDefinition('X', [
        { short: 'Analysis', schema: a },
        { short: 'Theme', schema: b },
      ]),
    ).toThrow(
      'definition "X" member "A": differs between Analysis and Theme beyond constraint keywords',
    );
  });

  it('refuses when a non-property keyword differs', () => {
    const a: SchemaNode = { type: 'string', enum: ['A', 'B'] };
    const b: SchemaNode = { type: 'string', enum: ['A', 'C'] };
    expect(() =>
      mergeDefinition('E', [
        { short: 'Analysis', schema: a },
        { short: 'Theme', schema: b },
      ]),
    ).toThrow('definition "E": keyword "enum" differs between Analysis and Theme');
  });
});

describe('loadSchemas', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-load-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function writeAll(mutate: (short: string, s: RegistrySchema) => RegistrySchema = (_s, s) => s): {
    overrides: string;
    variants: string;
  } {
    for (const t of QUICKSIGHT_TYPES) {
      const base: RegistrySchema = {
        typeName: t.typeName,
        primaryIdentifier: ['/properties/AwsAccountId', `/properties/${t.short}Id`],
        readOnlyProperties: ['/properties/Arn'],
        createOnlyProperties: ['/properties/AwsAccountId'],
        definitions: {
          Tag: {
            type: 'object',
            properties: { Key: str(), Value: str() },
            required: ['Key', 'Value'],
            additionalProperties: false,
          },
        },
        properties: {
          Arn: str(),
          AwsAccountId: str({ pattern: '^[0-9]{12}$' }),
          [`${t.short}Id`]: str(),
          Tags: { type: 'array', items: { $ref: '#/definitions/Tag' } },
        },
      };
      fs.writeFileSync(path.join(dir, t.file), JSON.stringify(mutate(t.short, base)));
    }
    const overrides = path.join(dir, 'overrides.json');
    const variants = path.join(dir, 'variants.json');
    fs.writeFileSync(overrides, JSON.stringify({ add: {}, patch: {} }));
    fs.writeFileSync(variants, JSON.stringify({ variants: [] }));
    return { overrides, variants };
  }

  it('merges the ten files, records sources and resource schemas', () => {
    const p = writeAll();
    const r = loadSchemas(dir, p.overrides, p.variants);
    expect([...r.definitions.keys()]).toEqual(['Tag']);
    expect(r.sources.get('Tag')).toEqual(QUICKSIGHT_TYPES.map((t) => t.short));
    expect(r.resources.map((x) => x.short)).toEqual(QUICKSIGHT_TYPES.map((t) => t.short));
    expect(r.variants).toEqual([]);
  });

  it('detects variants from the description sentence and merges them with variants.json, sorted', () => {
    const p = writeAll((short, s) =>
      short !== 'DataSet'
        ? s
        : {
            ...s,
            definitions: {
              ...s.definitions,
              Op: {
                type: 'object',
                additionalProperties: false,
                description:
                  '<p>This is a variant type structure. For this structure to be valid, only one of the attributes can be non-null.</p>',
                properties: { A: { $ref: '#/definitions/Tag' }, B: { $ref: '#/definitions/Tag' } },
              },
              Zed: {
                type: 'object',
                additionalProperties: false,
                properties: { A: { $ref: '#/definitions/Tag' }, B: { $ref: '#/definitions/Tag' } },
              },
            },
          },
    );
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Zed'] }));
    expect(loadSchemas(dir, p.overrides, p.variants).variants).toEqual(['Op', 'Zed']);
  });

  it('refuses a variants.json entry that is not a variant shape', () => {
    const p = writeAll();
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Tag'] }));
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'variants.json: "Tag" has required members, so it is not a variant',
    );
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Nope'] }));
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'variants.json: "Nope" is not a definition',
    );
  });

  it('accepts a variant with a scalar arm beside a $ref arm (detected and listed)', () => {
    const variant = (description?: string) => ({
      type: 'object' as const,
      additionalProperties: false,
      ...(description ? { description } : {}),
      properties: {
        Pair: { $ref: '#/definitions/Tag' },
        SecretArn: str({ pattern: '^arn:' }),
        Count: { type: 'integer' as const, minimum: 1 },
      },
    });
    const sentence = 'only one of the attributes can be non-null';
    const p = writeAll((short, s) =>
      short !== 'DataSet'
        ? s
        : {
            ...s,
            definitions: { ...s.definitions, Creds: variant(sentence), Listed: variant() },
          },
    );
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Listed'] }));
    expect(loadSchemas(dir, p.overrides, p.variants).variants).toEqual(['Creds', 'Listed']);
  });

  it('refuses a variant with an inline object member', () => {
    const inline = {
      type: 'object' as const,
      properties: {
        A: { $ref: '#/definitions/Tag' },
        B: { type: 'object' as const, properties: { X: str() } },
      },
    };
    const p = writeAll((short, s) =>
      short !== 'DataSet' ? s : { ...s, definitions: { ...s.definitions, Inl: inline } },
    );
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Inl'] }));
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'variants.json: "Inl" has a member that is neither a $ref nor a scalar: "B" (keyword "type")',
    );
  });

  it('admits array arms whose items are a $ref or a scalar, and format on a scalar arm', () => {
    const arms = {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        Pair: { $ref: '#/definitions/Tag' },
        Pairs: { type: 'array' as const, items: { $ref: '#/definitions/Tag' } },
        Names: { type: 'array' as const, items: str() },
        When: str({ format: 'date-time' }),
      },
    };
    const p = writeAll((short, s) =>
      short !== 'DataSet' ? s : { ...s, definitions: { ...s.definitions, Arms: arms } },
    );
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Arms'] }));
    expect(loadSchemas(dir, p.overrides, p.variants).variants).toEqual(['Arms']);
  });

  // `default` on one arm of an exactly-one-of struct fights the rule (the other arms have none), and
  // the Builder would record it as Member.defaultValue.
  it.each<[string, string, Record<string, SchemaNode>, string]>([
    ['a scalar arm', 'B', { B: str({ default: 'x' }) }, 'default'],
    [
      'the items of an array arm',
      'B',
      { B: { type: 'array', items: str({ default: 'x' }) } },
      'items.default',
    ],
  ])(
    'refuses default on %s, naming the member and the keyword',
    (_label, member, extra, keyword) => {
      const dflt = {
        type: 'object' as const,
        additionalProperties: false,
        properties: { A: { $ref: '#/definitions/Tag' }, ...extra },
      };
      const p = writeAll((short, s) =>
        short !== 'DataSet' ? s : { ...s, definitions: { ...s.definitions, Dflt: dflt } },
      );
      fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Dflt'] }));
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        `variants.json: "Dflt" has a member that is neither a $ref nor a scalar: "${member}" (keyword "${keyword}")`,
      );
    },
  );

  it('refuses an array arm whose items are an inline object, naming the member and the keyword', () => {
    const rows = {
      type: 'object' as const,
      properties: {
        A: { $ref: '#/definitions/Tag' },
        Rows: {
          type: 'array' as const,
          items: { type: 'object' as const, properties: { X: str() } },
        },
      },
    };
    const p = writeAll((short, s) =>
      short !== 'DataSet' ? s : { ...s, definitions: { ...s.definitions, Rows: rows } },
    );
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Rows'] }));
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'variants.json: "Rows" has a member that is neither a $ref nor a scalar: "Rows" (keyword "items.type")',
    );
  });

  it('refuses a scalar arm that carries a keyword outside the scalar set, naming it', () => {
    const odd = {
      type: 'object' as const,
      properties: {
        A: { $ref: '#/definitions/Tag' },
        B: { type: 'string' as const, additionalProperties: false },
      },
    };
    const p = writeAll((short, s) =>
      short !== 'DataSet' ? s : { ...s, definitions: { ...s.definitions, Odd: odd } },
    );
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Odd'] }));
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'variants.json: "Odd" has a member that is neither a $ref nor a scalar: "B" (keyword "additionalProperties")',
    );
  });

  it('refuses a variants.json entry that is not an object', () => {
    const p = writeAll((short, s) =>
      short !== 'DataSet'
        ? s
        : {
            ...s,
            definitions: { ...s.definitions, Mode: { type: 'string', enum: ['FAST', 'SLOW'] } },
          },
    );
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Mode'] }));
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'variants.json: "Mode" is not an object',
    );
  });

  it('refuses a variants.json entry with fewer than two members', () => {
    const solo = {
      type: 'object' as const,
      additionalProperties: false,
      properties: { Only: { $ref: '#/definitions/Tag' } },
    };
    const p = writeAll((short, s) =>
      short !== 'DataSet' ? s : { ...s, definitions: { ...s.definitions, Solo: solo } },
    );
    fs.writeFileSync(p.variants, JSON.stringify({ variants: ['Solo'] }));
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'variants.json: "Solo" has fewer than two members',
    );
  });

  it('refuses a definition that describes itself as a variant but is not one', () => {
    const solo = {
      type: 'object' as const,
      additionalProperties: false,
      description:
        '<p>This is a variant type structure. For this structure to be valid, only one of the attributes can be non-null.</p>',
      properties: { Only: { $ref: '#/definitions/Tag' } },
    };
    const p = writeAll((short, s) =>
      short !== 'DataSet' ? s : { ...s, definitions: { ...s.definitions, Lone: solo } },
    );
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'definition "Lone" describes itself as a variant but has fewer than two members',
    );
  });

  it('applies an overrides.json patch by deep merge', () => {
    const p = writeAll();
    fs.writeFileSync(
      p.overrides,
      JSON.stringify({ patch: { Tag: { properties: { Extra: { type: 'boolean' } } } } }),
    );
    const r = loadSchemas(dir, p.overrides, p.variants);
    expect(Object.keys(r.definitions.get('Tag')!.properties!)).toEqual(['Key', 'Value', 'Extra']);
    expect(r.definitions.get('Tag')!.required).toEqual(['Key', 'Value']);
  });

  it('applies an override to each resource body before the merge, so it can settle a keyword conflict', () => {
    const p = writeAll((short, s) =>
      short !== 'Theme'
        ? s
        : { ...s, definitions: { Tag: { ...s.definitions.Tag!, additionalProperties: true } } },
    );
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'definition "Tag": keyword "additionalProperties" differs between DataSource and Theme',
    );
    fs.writeFileSync(
      p.overrides,
      JSON.stringify({ patch: { Tag: { additionalProperties: false } } }),
    );
    const r = loadSchemas(dir, p.overrides, p.variants);
    expect(r.definitions.get('Tag')!.additionalProperties).toBe(false);
  });

  describe('a patch named for a resource struct (<Short>Resource) reaches the properties of that resource', () => {
    const write = (p: { overrides: string }, body: unknown) =>
      fs.writeFileSync(p.overrides, JSON.stringify(body));

    it('deep-merges a member patch into the properties of that one resource, and nothing else', () => {
      const p = writeAll();
      write(p, {
        patch: {
          AnalysisResource: {
            AwsAccountId: { pattern: '^[0-9]{12}$|^x$', description: 'patched' },
          },
        },
      });
      const r = loadSchemas(dir, p.overrides, p.variants);
      const props = (short: string) =>
        r.resources.find((x) => x.short === short)!.schema.properties;
      expect(props('Analysis')['AwsAccountId']).toMatchObject({
        type: 'string',
        pattern: '^[0-9]{12}$|^x$',
        description: 'patched',
      });
      // The other nine resources keep the schema's own pattern, and the definitions are untouched.
      expect(props('Theme')['AwsAccountId']!.pattern).toBe('^[0-9]{12}$');
      expect(Object.keys(props('Analysis'))).toEqual(['Arn', 'AwsAccountId', 'AnalysisId', 'Tags']);
      expect([...r.definitions.keys()]).toEqual(['Tag']);
    });

    it('refuses a member the resource does not have, naming the struct and the member', () => {
      const p = writeAll();
      write(p, { patch: { AnalysisResource: { Nope: { pattern: 'x' } } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: patch "AnalysisResource" names no property "Nope"',
      );
    });

    it.each([
      ['an array', []],
      ['a string', 'x'],
      ['null', null],
    ])('refuses a resource patch body that is %s', (_label, body) => {
      const p = writeAll();
      write(p, { patch: { AnalysisResource: body } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: resource "AnalysisResource" patch must be an object',
      );
    });

    it('refuses a member patch that is not an object, and a scalar for a key the schema types as an array', () => {
      const p = writeAll();
      write(p, { patch: { AnalysisResource: { Arn: 'x' } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: resource "AnalysisResource" member "Arn" patch must be an object',
      );
      write(p, { patch: { AnalysisResource: { Tags: { required: 'Key' } } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: resource "AnalysisResource" member "Tags" patch key "required" must be an array',
      );
    });

    it('still refuses a name that is neither a definition nor a resource struct', () => {
      const p = writeAll();
      write(p, { patch: { Analysis: { Arn: { pattern: 'x' } } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: patch "Analysis" names no schema definition; remove it or move it to add',
      );
    });
  });

  describe('the shape of overrides.json', () => {
    const write = (p: { overrides: string }, body: unknown) =>
      fs.writeFileSync(p.overrides, JSON.stringify(body));

    it('refuses an add whose name a schema now has, naming the schema', () => {
      const p = writeAll();
      write(p, {
        add: { Tag: { type: 'object', additionalProperties: false, properties: { A: str() } } },
      });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: "Tag" is now in DataSource; remove the add',
      );
    });

    it('refuses a patch whose name no schema has', () => {
      const p = writeAll();
      write(p, { patch: { Ghost: { description: 'x' } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: patch "Ghost" names no schema definition; remove it or move it to add',
      );
    });

    it.each([
      ['null', null],
      ['an array', []],
      ['a string', 'x'],
    ])('refuses an overrides file that is %s', (_label, body) => {
      const p = writeAll();
      write(p, body);
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: must be an object with add and patch sections',
      );
    });

    it.each([
      ['add', []],
      ['add', null],
      ['patch', []],
      ['patch', null],
      ['patch', 'x'],
    ])('refuses a %s section that is %j', (section, value) => {
      const p = writeAll();
      write(p, { [section]: value });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        `overrides.json: "${section}" must be an object`,
      );
    });

    it('refuses a scalar patch value for a key the schema types as an array', () => {
      const p = writeAll();
      write(p, { patch: { Tag: { required: 'Key' } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: definition "Tag" patch key "required" must be an array',
      );
      write(p, { patch: { Tag: { properties: { Key: { enum: 'A' } } } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: definition "Tag" member "Key" patch key "enum" must be an array',
      );
      // An array is admitted.
      write(p, { patch: { Tag: { required: ['Key'] } } });
      expect(loadSchemas(dir, p.overrides, p.variants).definitions.get('Tag')!.required).toEqual([
        'Key',
      ]);
    });

    it('refuses the retired single definitions section and any other unknown section', () => {
      const p = writeAll();
      write(p, { definitions: { Tag: {} } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: unknown section "definitions"; expected add and patch',
      );
    });

    it.each([
      ['null', null],
      ['an array', []],
      ['a string', 'x'],
      ['a number', 7],
    ])('refuses a patch body that is %s', (_label, body) => {
      const p = writeAll();
      write(p, { patch: { Tag: body } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: definition "Tag" patch must be an object',
      );
    });

    it.each([
      ['null', null],
      ['an array', []],
      ['a scalar', 3],
    ])('refuses a patch member that is %s, naming the member', (_label, member) => {
      const p = writeAll();
      write(p, { patch: { Tag: { properties: { Key: member } } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: definition "Tag" member "Key" patch must be an object',
      );
    });

    it.each([
      ['null', null],
      ['an array', []],
    ])('refuses a patch whose properties are %s', (_label, props) => {
      const p = writeAll();
      write(p, { patch: { Tag: { properties: props } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: definition "Tag" patch properties must be an object',
      );
    });

    // A patch keyed through a map's patternProperties deep-merges into the key it names. The key is the upstream's, so a key
    // the schema no longer holds would be added beside the new one and leave the map with two key patterns.
    describe('a patch on the patternProperties of a definition', () => {
      const map = (key: string, value: SchemaNode): SchemaNode => ({
        type: 'object' as const,
        additionalProperties: false,
        patternProperties: { [key]: value },
      });
      const withMaps = (_short: string, s: RegistrySchema): RegistrySchema => ({
        ...s,
        properties: {
          ...s.properties,
          Inline: map('^a$', str()),
          Linked: { $ref: '#/definitions/Bag' },
        },
        definitions: {
          ...s.definitions,
          Bag: map('^a$', str()),
          Colors: { type: 'string' as const, enum: ['RED', 'BLUE'] },
          Pair: {
            type: 'object' as const,
            additionalProperties: false,
            patternProperties: { '^a$': str(), '^b, c$': str() },
          },
          Outer: map('^o$', map('^i$', str())),
          Open: { type: 'object' as const },
          Untyped: {},
          UntypedWithMembers: { properties: { A: str() } },
          Text: { type: 'string' as const },
          Holder: {
            type: 'object' as const,
            additionalProperties: false,
            properties: {
              Keyed: map('^a$', str()),
              Listed: { type: 'array' as const, items: map('^a$', str()) },
            },
          },
        },
      });
      const patchOn = (definition: string, patternProperties: unknown) => {
        const p = writeAll(withMaps);
        write(p, { patch: { [definition]: { patternProperties } } });
        return () => loadSchemas(dir, p.overrides, p.variants);
      };

      it('merges a patch whose key is the key the schema holds', () => {
        const r = patchOn('Bag', { '^a$': { pattern: '^x$' } })();
        expect(r.definitions.get('Bag')!.patternProperties).toEqual({
          '^a$': { ...str(), pattern: '^x$' },
        });
      });

      it('refuses a key the schema does not hold, naming the stale patch and the key the schema has', () => {
        expect(patchOn('Bag', { '^z$': { pattern: '^x$' } })).toThrow(
          'overrides.json: patch on Bag.patternProperties names key "^z$"; the schema\'s key is "^a$": remove the stale patch',
        );
        // A key the schema holds beside one it does not is refused all the same.
        expect(patchOn('Bag', { '^a$': { pattern: '^x$' }, '^z$': { pattern: '^x$' } })).toThrow(
          'patch on Bag.patternProperties names key "^z$"',
        );
      });

      it('lists every key a map with several holds, JSON-quoted so a key holding a comma stays unambiguous', () => {
        expect(patchOn('Pair', { '^c$': { pattern: '^x$' } })).toThrow(
          'patch on Pair.patternProperties names key "^c$"; the schema\'s keys are "^a$", "^b, c$": remove the stale patch',
        );
      });

      it('refuses a key pattern on a definition that has members, saying so and not calling it stale', () => {
        expect(patchOn('Tag', { '^c$': { pattern: '^x$' } })).toThrow(
          'patch on Tag.patternProperties names key "^c$"; Tag has members, not a key pattern: remove the patch',
        );
      });

      it('admits a patch that turns a definition with no members and no key pattern into a map', () => {
        const r = patchOn('Open', { '^k$': { type: 'string' } })();
        const open = r.definitions.get('Open')!;
        expect(open.patternProperties).toEqual({ '^k$': { type: 'string' } });
        expect('properties' in open).toBe(false);
      });

      // A key pattern turns an object with no members into a map; it means nothing on an enum, an array or a reference, and the
      // loader says so with the path instead of leaving the builder to fail later without it.
      it('refuses a key pattern on an enum definition, saying what the node is', () => {
        expect(patchOn('Colors', { '^k$': { type: 'string' } })).toThrow(
          'overrides.json: patch on Colors.patternProperties names key "^k$"; Colors is an enum, not an object: remove the patch',
        );
      });

      it('refuses a key pattern on a node of another type, saying which type', () => {
        expect(patchOn('Text', { '^k$': { type: 'string' } })).toThrow(
          'overrides.json: patch on Text.patternProperties names key "^k$"; Text is of type "string", not an object: remove the patch',
        );
      });

      // An untyped node with no members is not a map target: nothing says it is an object, so it is refused like any node that is
      // not one (the README says so).
      it('refuses a key pattern on an untyped node with no members, saying it is untyped', () => {
        expect(patchOn('Untyped', { '^k$': { type: 'string' } })).toThrow(
          'overrides.json: patch on Untyped.patternProperties names key "^k$"; Untyped is untyped, not an object: remove the patch',
        );
      });

      // Members decide first: a node with `properties` is an object whatever its `type` says (or omits).
      it('reads an untyped node WITH members as an object with members, not as untyped', () => {
        expect(patchOn('UntypedWithMembers', { '^k$': { type: 'string' } })).toThrow(
          'patch on UntypedWithMembers.patternProperties names key "^k$"; UntypedWithMembers has members, not a key pattern: remove the patch',
        );
      });

      it('refuses a key pattern on an array member, naming the path', () => {
        const p = writeAll(withMaps);
        write(p, {
          patch: {
            Holder: {
              properties: { Listed: { patternProperties: { '^k$': { type: 'string' } } } },
            },
          },
        });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'patch on Holder.properties.Listed.patternProperties names key "^k$"; Holder.properties.Listed is an array, not an object: remove the patch',
        );
      });

      it('refuses a key pattern on a $ref resource member, naming the path and the reference', () => {
        const p = writeAll(withMaps);
        write(p, {
          patch: {
            AnalysisResource: { Linked: { patternProperties: { '^k$': { type: 'string' } } } },
          },
        });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'patch on AnalysisResource.Linked.patternProperties names key "^k$"; AnalysisResource.Linked is a reference to "#/definitions/Bag", not an object: remove the patch',
        );
      });

      it.each([
        ['a definition with members', 'Tag'],
        ['a definition with a key pattern', 'Bag'],
        ['a definition with neither', 'Open'],
      ])('refuses an empty key set on %s: the patch names no keys', (_label, definition) => {
        expect(patchOn(definition, {})).toThrow(
          `overrides.json: patch on ${definition}.patternProperties names no keys: remove the patch`,
        );
      });

      // The check walks the patch alongside the schema node, so a stale key below the top level is refused too.
      it('refuses a stale key in a map nested in a map definition, naming the path', () => {
        expect(
          patchOn('Outer', { '^o$': { patternProperties: { '^z$': { pattern: '^x$' } } } }),
        ).toThrow(
          'patch on Outer.patternProperties["^o$"].patternProperties names key "^z$"; the schema\'s key is "^i$": remove the stale patch',
        );
      });

      it('merges a nested key the schema holds', () => {
        const r = patchOn('Outer', {
          '^o$': { patternProperties: { '^i$': { pattern: '^x$' } } },
        })();
        expect(r.definitions.get('Outer')!.patternProperties!['^o$']!.patternProperties).toEqual({
          '^i$': { ...str(), pattern: '^x$' },
        });
      });

      it('refuses a stale key in an inline map under a definition member', () => {
        const p = writeAll(withMaps);
        write(p, {
          patch: {
            Holder: { properties: { Keyed: { patternProperties: { '^z$': { pattern: 'x' } } } } },
          },
        });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'patch on Holder.properties.Keyed.patternProperties names key "^z$"; the schema\'s key is "^a$": remove the stale patch',
        );
      });

      it('refuses a stale key in an inline map under a resource member', () => {
        const p = writeAll(withMaps);
        write(p, {
          patch: {
            AnalysisResource: { Inline: { patternProperties: { '^z$': { pattern: 'x' } } } },
          },
        });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'patch on AnalysisResource.Inline.patternProperties names key "^z$"; the schema\'s key is "^a$": remove the stale patch',
        );
      });

      it('refuses a stale key below an array member of a definition', () => {
        const p = writeAll(withMaps);
        write(p, {
          patch: {
            Holder: {
              properties: { Listed: { items: { patternProperties: { '^z$': { pattern: 'x' } } } } },
            },
          },
        });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'patch on Holder.properties.Listed.items.patternProperties names key "^z$"',
        );
      });

      it.each([
        ['null', null],
        ['an array', []],
        ['a string', 'x'],
      ])('refuses patternProperties that are %s', (_label, value) => {
        expect(patchOn('Bag', value)).toThrow(
          'overrides.json: definition "Bag" patch patternProperties must be an object',
        );
      });
    });
  });

  // The invariant "no definition is named <Short>Resource" holds for every LoadResult: a patch filed under that name is a resource
  // patch, so a definition of the same name would leave the resource's members unpatchable.
  describe('a definition named like a resource root struct (<Short>Resource)', () => {
    const write = (p: { overrides: string }, body: unknown) =>
      fs.writeFileSync(p.overrides, JSON.stringify(body));
    const clashing = (short: string, s: RegistrySchema): RegistrySchema =>
      short !== 'Dashboard'
        ? s
        : {
            ...s,
            definitions: {
              ...s.definitions,
              ThemeResource: {
                type: 'object' as const,
                additionalProperties: false,
                patternProperties: { '^w$': str() },
              },
            },
          };

    it('is refused by the loader when a schema holds it, naming the definition and the resource', () => {
      const p = writeAll(clashing);
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'definition "ThemeResource" shares its name with resource Theme\'s root struct; no overrides.json section renames a schema definition; name it apart in the generator: a change with a red test first',
      );
    });

    it('is refused before any patch is checked', () => {
      const p = writeAll(clashing);
      write(p, { patch: { Nope: { type: 'string' } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'definition "ThemeResource" shares its name with resource Theme\'s root struct',
      );
    });

    it('is refused for an overrides.json add, which says to rename the add', () => {
      const p = writeAll();
      write(p, {
        add: { ThemeResource: { type: 'object', additionalProperties: false, properties: {} } },
      });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: add "ThemeResource" shares its name with resource Theme\'s root struct; rename its overrides.json add',
      );
    });

    it('still routes a patch under the root name to the resource', () => {
      const p = writeAll();
      write(p, { patch: { ThemeResource: { Arn: { description: 'patched' } } } });
      const r = loadSchemas(dir, p.overrides, p.variants);
      expect(r.resources.find((x) => x.short === 'Theme')!.schema.properties.Arn!.description).toBe(
        'patched',
      );
    });
  });

  describe('an add (an override that names no schema definition)', () => {
    const added = {
      type: 'object' as const,
      additionalProperties: false,
      properties: { Inner: { $ref: '#/definitions/Tag' } },
    };
    const useAdded = (short: string, s: RegistrySchema): RegistrySchema =>
      short !== 'Theme'
        ? s
        : { ...s, properties: { ...s.properties, Extra: { $ref: '#/definitions/Added' } } };

    it('adds it as a definition that a schema member can $ref', () => {
      const p = writeAll(useAdded);
      fs.writeFileSync(p.overrides, JSON.stringify({ add: { Added: added } }));
      const r = loadSchemas(dir, p.overrides, p.variants);
      expect([...r.definitions.keys()]).toEqual(['Added', 'Tag']);
      expect(r.definitions.get('Added')).toEqual(added);
      expect(r.sources.get('Added')).toEqual([]);
    });

    it('refuses a $ref inside it that points at no definition', () => {
      const p = writeAll();
      const dangling = { ...added, properties: { Inner: { $ref: '#/definitions/Ghost' } } };
      fs.writeFileSync(p.overrides, JSON.stringify({ add: { Added: dangling } }));
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'merged /definitions/Added/properties/Inner: $ref to unknown definition "Ghost"',
      );
    });

    it.each([
      ['a string', { type: 'string', enum: ['A'] }],
      ['an open object', { type: 'object', properties: { A: { type: 'string' } } }],
      ['null', null],
    ])('refuses %s: it must be a closed object', (_label, def) => {
      const p = writeAll();
      fs.writeFileSync(p.overrides, JSON.stringify({ add: { Added: def } }));
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: add "Added" must be a closed object (type "object", additionalProperties false)',
      );
    });
  });

  it('refuses a schema file whose typeName is not the type it is filed under', () => {
    const p = writeAll((short, s) =>
      short !== 'Topic' ? s : { ...s, typeName: 'AWS::QuickSight::Dashboard' },
    );
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'aws-quicksight-topic.json: typeName AWS::QuickSight::Dashboard, expected AWS::QuickSight::Topic',
    );
  });

  it('refuses a $ref that is not #/definitions/<Name> or that points nowhere', () => {
    const p = writeAll((short, s) =>
      short !== 'Theme'
        ? s
        : { ...s, properties: { ...s.properties, Bad: { $ref: '#/properties/Arn' } } },
    );
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'Theme /properties/Bad: unsupported $ref "#/properties/Arn"',
    );
    const q = writeAll((short, s) =>
      short !== 'Theme'
        ? s
        : { ...s, properties: { ...s.properties, Bad: { $ref: '#/definitions/Ghost' } } },
    );
    expect(() => loadSchemas(dir, q.overrides, q.variants)).toThrow(
      'Theme /properties/Bad: $ref to unknown definition "Ghost"',
    );
  });

  it('refuses a missing schema file', () => {
    const p = writeAll();
    fs.rmSync(path.join(dir, 'aws-quicksight-topic.json'));
    expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
      'aws-quicksight-topic.json: missing; run yarn fetch',
    );
  });
});
