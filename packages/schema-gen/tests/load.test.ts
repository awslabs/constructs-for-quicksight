// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  loadDocuments,
  LoadedResource,
  loadSchemas,
  mergeDefinition,
  ROOT_CLASH_SUFFIX,
  withRenamedLines,
} from '../src/load';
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

  it('merges the files of every type, records sources and resource schemas', () => {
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
        'overrides.json: must be an object; its sections are add, patch, rename and json',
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
        'overrides.json: unknown section "definitions"; expected add, patch, rename or json',
      );
    });

    describe('the rename section', () => {
      it('reads rename.hoisted into hoistedNames, and a document with no table has none', () => {
        const p = writeAll();
        write(p, { rename: { hoisted: { 'Tag.Note': 'TagNote', 'Owner.Member': 'OwnerMember' } } });
        expect([...loadSchemas(dir, p.overrides, p.variants).hoistedNames]).toEqual([
          ['Tag.Note', 'TagNote'],
          ['Owner.Member', 'OwnerMember'],
        ]);
        for (const body of [{ add: {}, patch: {} }, { rename: {} }, { rename: { hoisted: {} } }]) {
          write(p, body);
          expect(loadSchemas(dir, p.overrides, p.variants).hoistedNames.size).toBe(0);
        }
      });

      it('accepts a key of three segments or more, the path of a type nested in an inline object, as the builder prints it', () => {
        const p = writeAll();
        write(p, {
          rename: {
            hoisted: {
              'Owner.Inline.Member': 'InlineMember',
              'Owner.Inline.Deeper.Member': 'DeeperMember',
            },
          },
        });
        expect([...loadSchemas(dir, p.overrides, p.variants).hoistedNames]).toEqual([
          ['Owner.Inline.Member', 'InlineMember'],
          ['Owner.Inline.Deeper.Member', 'DeeperMember'],
        ]);
      });

      it.each([
        ['null', null],
        ['an array', []],
        ['a string', 'x'],
      ])('refuses a rename section that is %s', (_label, value) => {
        const p = writeAll();
        write(p, { rename: value });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'overrides.json: "rename" must be an object',
        );
      });

      it('refuses a table under rename that it does not know, and names the ones it does', () => {
        const p = writeAll();
        write(p, { rename: { types: {} } });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          new Error(
            'overrides.json: rename: unknown table "types"; expected hoisted or definitions',
          ),
        );
      });

      it.each([
        ['null', null],
        ['an array', []],
        ['a string', 'x'],
      ])('refuses rename.hoisted that is %s', (_label, value) => {
        const p = writeAll();
        write(p, { rename: { hoisted: value } });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'overrides.json: rename.hoisted must be an object',
        );
      });

      it.each(['', 'Owner', '.Member', 'Owner.', 'A..B'])(
        'refuses the key %j, which is not an owner and a member joined by a dot',
        (key) => {
          const p = writeAll();
          write(p, { rename: { hoisted: { [key]: 'Name' } } });
          expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
            `overrides.json: rename.hoisted key ${JSON.stringify(key)} is not a path: name the owner and the member, joined by a dot`,
          );
        },
      );

      // The builder names a hoisted type from its member and refuses a member that is not PascalCase before it reads the table, and
      // the type under array items or a map value is named by the synthetic segment "items" or "values": an entry keyed by such a
      // path would be accepted and never read, and the refusal the user sees would not mention it.
      it.each([
        ['array items', 'Owner.Rules.items'],
        ['a map value', 'Owner.Context.values'],
        ['a lowercase member', 'Owner.rules'],
        ['a snake_case member name', 'Owner.Rule_Set'],
        ['a member name that starts with a digit', 'Owner.1Rule'],
      ])('refuses a key that ends in %s, which no hoisted type can take', (_label, key) => {
        const p = writeAll();
        write(p, { rename: { hoisted: { 'Owner.Member': 'OwnerMember', [key]: 'Name' } } });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          new Error(
            `overrides.json: rename.hoisted key ${JSON.stringify(key)} does not end in a PascalCase member name, so no hoisted type can take it (the type under array items, "items", or a map value, "values", has no member to be named from and cannot be named); remove the entry`,
          ),
        );
      });

      // No type is hoisted below one of those either, since the builder stops at the type that cannot be named: a path through one
      // names nothing, and the build ends at that type before the check for an entry that no type took could run.
      it.each([
        ['array items', 'Owner.Rules.items.Rule', 'items'],
        ['a map value', 'Owner.Context.values.Rule', 'values'],
        ['a lowercase member', 'Owner.rules.Rule', 'rules'],
      ])(
        'refuses a key that runs through %s, below which nothing is hoisted',
        (_label, key, at) => {
          const p = writeAll();
          write(p, { rename: { hoisted: { [key]: 'Name' } } });
          expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
            new Error(
              `overrides.json: rename.hoisted key ${JSON.stringify(key)} runs through ${JSON.stringify(at)}, which is no PascalCase member name, so no hoisted type has this path (nothing is hoisted below the type under array items, "items", or a map value, "values", which cannot be named); remove the entry`,
            ),
          );
        },
      );

      it('reads a key whose last segment is a PascalCase name with digits, and one whose owner is a nested path (control)', () => {
        const p = writeAll();
        write(p, {
          rename: { hoisted: { 'Owner.Rule2': 'RuleTwo', 'Owner.Inline.Items': 'InlineItems' } },
        });
        expect([...loadSchemas(dir, p.overrides, p.variants).hoistedNames.keys()]).toEqual([
          'Owner.Rule2',
          'Owner.Inline.Items',
        ]);
      });

      it.each([
        ['a lowercase name', 'name'],
        ['a name with a dash', 'A-B'],
        ['an empty string', ''],
        ['a number', 7],
        ['null', null],
      ])('refuses the value that is %s', (_label, value) => {
        const p = writeAll();
        write(p, { rename: { hoisted: { 'Owner.Member': value } } });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          `overrides.json: rename.hoisted "Owner.Member": ${JSON.stringify(value)} is not a PascalCase type name`,
        );
      });

      it('refuses a value equal to the last segment of its key, the name the type has without the entry', () => {
        const p = writeAll();
        write(p, { rename: { hoisted: { 'Owner.Member': 'Member' } } });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'overrides.json: rename.hoisted "Owner.Member" renames the type to its own name; remove the entry',
        );
      });

      // The shape of rename.definitions, read before any schema is: whether a short name names a resource, a definition of its schema
      // and whether the entry is needed are the rows of definition-renames.test.ts and definition-rename-need.test.ts.
      describe('the definitions table', () => {
        const refusal = (message: string) => new Error(`overrides.json: ${message}`);

        it.each([
          ['null', null],
          ['an array', []],
          ['a string', 'x'],
        ])('refuses rename.definitions that is %s', (_label, value) => {
          const p = writeAll();
          write(p, { rename: { definitions: value } });
          expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
            refusal('rename.definitions must be an object'),
          );
        });

        it.each([
          ['null', null],
          ['an array', ['Part']],
          ['a string', 'Part'],
          ['a number', 7],
        ])('refuses a resource whose entries are %s, and names the resource', (_label, value) => {
          const p = writeAll();
          write(p, { rename: { definitions: { Flow: value } } });
          expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
            refusal(
              'rename.definitions "Flow" must be an object of schema definition names to generated names',
            ),
          );
        });

        it.each([
          ['a lowercase name', 'part'],
          ['a name with a dash', 'A-B'],
          ['an empty string', ''],
          ['a number', 7],
          ['null', null],
        ])('refuses a generated name that is %s', (_label, value) => {
          const p = writeAll();
          write(p, { rename: { definitions: { Flow: { Part: value } } } });
          expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
            refusal(
              `rename.definitions "Flow.Part": ${JSON.stringify(value)} is not a PascalCase type name`,
            ),
          );
        });

        it('refuses a generated name equal to the schema name, which renames nothing', () => {
          const p = writeAll();
          write(p, { rename: { definitions: { Flow: { Part: 'Part' } } } });
          expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
            refusal(
              'rename.definitions "Flow.Part" renames the definition to its own name; remove the entry',
            ),
          );
        });

        it('refuses a generated name jsii refuses in a type name, at the entry', () => {
          const p = writeAll();
          write(p, { rename: { definitions: { Flow: { Part: 'IPart' } } } });
          expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
            refusal(
              'rename.definitions "Flow.Part": "IPart" starts with I followed by a capital, read as a behavioral interface, which jsii refuses in a type name; choose another name',
            ),
          );
        });

        it('reads both levels in sorted order, so the first refusal does not depend on the order the file writes its entries in', () => {
          const p = writeAll();
          write(p, {
            rename: {
              definitions: { Zed: { Part: 'bad' }, Alpha: { Zeta: 'bad', Beta: 'bad' } },
            },
          });
          expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
            refusal('rename.definitions "Alpha.Beta": "bad" is not a PascalCase type name'),
          );
        });
      });
    });

    describe('the json section', () => {
      it('reads json into jsonMembers in the order the file lists it, and a document with no list has none', () => {
        const p = writeAll();
        write(p, { json: ['Tag.Note', 'Owner.Inline.Member'] });
        expect([...loadSchemas(dir, p.overrides, p.variants).jsonMembers]).toEqual([
          'Tag.Note',
          'Owner.Inline.Member',
        ]);
        for (const body of [{ add: {}, patch: {} }, { json: [] }]) {
          write(p, body);
          expect(loadSchemas(dir, p.overrides, p.variants).jsonMembers.size).toBe(0);
        }
      });

      it.each([
        ['null', null],
        ['an object', {}],
        ['a string', 'Owner.Member'],
      ])('refuses a json section that is %s', (_label, value) => {
        const p = writeAll();
        write(p, { json: value });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'overrides.json: json must be an array of member paths',
        );
      });

      it.each([
        ['an empty string', ''],
        ['an owner with no member', 'Owner'],
        ['a path with no owner', '.Member'],
        ['a path with no member', 'Owner.'],
        ['a path with an empty segment', 'A..B'],
        ['a number', 7],
        ['null', null],
        ['an object', {}],
        ['an array', ['Owner.Member']],
      ])(
        'refuses the entry that is %s, which is not an owner and a member joined by a dot',
        (_label, entry) => {
          const p = writeAll();
          write(p, { json: ['Owner.Member', entry] });
          expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
            `overrides.json: json entry ${JSON.stringify(entry)} is not a path: name the owner and the member, joined by a dot`,
          );
        },
      );

      it('refuses a path listed twice, and names it', () => {
        const p = writeAll();
        write(p, { json: ['Owner.Member', 'Other.Member', 'Owner.Member'] });
        expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
          'overrides.json: json lists "Owner.Member" twice; remove one entry',
        );
      });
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

  // No LoadResult holds a definition named <Short>Resource: a patch filed under that name is a resource patch, so a schema
  // definition of that name is generated as <Short>ResourceItem, and every reference to it follows the new name.
  describe('a definition named like a resource root struct (<Short>Resource)', () => {
    const write = (p: { overrides: string }, body: unknown) =>
      fs.writeFileSync(p.overrides, JSON.stringify(body));
    const messageOf = (run: () => unknown): string => {
      try {
        run();
      } catch (err) {
        return (err as Error).message;
      }
      return '';
    };
    const refTo = (name: string): SchemaNode => ({ $ref: `#/definitions/${name}` });
    const themeResource: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: { Name: str(), Tag: refTo('Tag') },
    };
    /** Adds the named definitions to the schema of each resource short name listed. */
    const withDefinitions =
      (byShort: Record<string, Record<string, SchemaNode>>) =>
      (short: string, s: RegistrySchema): RegistrySchema => ({
        ...s,
        definitions: { ...s.definitions, ...(byShort[short] ?? {}) },
      });
    const clashing = withDefinitions({ Dashboard: { ThemeResource: themeResource } });
    const emptyAdd = { type: 'object', additionalProperties: false, properties: {} };
    const R1 =
      'definition "ThemeResource" in Dashboard shares its name with resource Theme\'s root struct and is generated as "ThemeResourceItem", but a schema definition already holds that name in Analysis; name it apart in the generator: a change with a red test first';
    const R2 =
      'definition "ThemeResource" in Dashboard shares its name with resource Theme\'s root struct and is generated as "ThemeResourceItem", but overrides.json adds a definition of that name; rename its overrides.json add';
    /** The line a refusal raised after the rename ends with, the line a run prints for the rename. */
    const RENAMED = 'renamed: definition ThemeResource is generated as ThemeResourceItem';

    it('is generated as <Name>Item when a schema holds it, and the loader records the rename', () => {
      expect(ROOT_CLASH_SUFFIX).toBe('Item');
      const p = writeAll(clashing);
      const r = loadSchemas(dir, p.overrides, p.variants);
      expect([...r.definitions.keys()].sort()).toEqual(['Tag', 'ThemeResourceItem']);
      expect(r.definitions.get('ThemeResourceItem')).toEqual(themeResource);
      expect(r.renamed).toEqual(new Map([['ThemeResource', 'ThemeResourceItem']]));
      expect(r.sources.get('ThemeResourceItem')).toEqual(['Dashboard']);
      expect(r.sources.has('ThemeResource')).toBe(false);
      expect(r.added).toEqual(new Set());
      const dashboard = r.resources.find((x) => x.short === 'Dashboard')!.schema;
      expect(Object.keys(dashboard.definitions).sort()).toEqual(['Tag', 'ThemeResourceItem']);
    });

    it('repoints every $ref to the schema name, and leaves other refs and descriptions alone', () => {
      const holder: SchemaNode = {
        type: 'object',
        additionalProperties: false,
        properties: {
          Direct: {
            ...refTo('ThemeResource'),
            description: 'See #/definitions/ThemeResource for the shape.',
          },
          List: { type: 'array', items: refTo('ThemeResource') },
          Bag: {
            type: 'object',
            additionalProperties: false,
            patternProperties: { '^k$': refTo('ThemeResource') },
          },
          Near: refTo('ThemeResources'),
        },
      };
      const p = writeAll((short, s) => {
        const withDefs = withDefinitions({
          Dashboard: {
            ThemeResource: themeResource,
            ThemeResources: themeResource,
            Holder: holder,
          },
        })(short, s);
        return short !== 'Theme'
          ? withDefs
          : { ...withDefs, properties: { ...withDefs.properties, Linked: refTo('ThemeResource') } };
      });
      write(p, {
        add: {
          Added: {
            type: 'object',
            additionalProperties: false,
            properties: { Ref: refTo('ThemeResource') },
          },
        },
        patch: { Holder: { properties: { Patched: refTo('ThemeResource') } } },
      });
      const r = loadSchemas(dir, p.overrides, p.variants);
      const target = '#/definitions/ThemeResourceItem';
      const membersOf = (name: string) => r.definitions.get(name)!.properties!;
      expect(membersOf('Holder').Direct!.$ref).toBe(target);
      expect(membersOf('Holder').List!.items!.$ref).toBe(target);
      expect(membersOf('Holder').Bag!.patternProperties!['^k$']!.$ref).toBe(target);
      // The ref a patch adds and the ref an add body holds follow the rename too.
      expect(membersOf('Holder').Patched!.$ref).toBe(target);
      expect(membersOf('Added').Ref!.$ref).toBe(target);
      // The loaded resource documents: a property of another resource, and a definition of the holder.
      const schemaOf = (short: string) => r.resources.find((x) => x.short === short)!.schema;
      expect(schemaOf('Theme').properties.Linked!.$ref).toBe(target);
      expect(schemaOf('Dashboard').definitions.Holder!.properties!.List!.items!.$ref).toBe(target);
      // Untouched: a ref to another definition, a ref to a name that only starts with the schema name, and the text of a description.
      expect(membersOf('ThemeResourceItem').Tag!.$ref).toBe('#/definitions/Tag');
      expect(schemaOf('Theme').properties.Tags!.items!.$ref).toBe('#/definitions/Tag');
      expect(membersOf('Holder').Near!.$ref).toBe('#/definitions/ThemeResources');
      expect(membersOf('Holder').Direct!.description).toBe(
        'See #/definitions/ThemeResource for the shape.',
      );
      expect(r.renamed).toEqual(new Map([['ThemeResource', 'ThemeResourceItem']]));
    });

    // A patch under the root struct name is a resource patch, and a $ref in its body follows the rename like any other.
    it('repoints a $ref to the schema name inside the body of a resource patch', () => {
      const p = writeAll((short, s) => {
        const withDefs = clashing(short, s);
        return short !== 'Theme'
          ? withDefs
          : { ...withDefs, properties: { ...withDefs.properties, Linked: refTo('Tag') } };
      });
      write(p, { patch: { ThemeResource: { Linked: refTo('ThemeResource') } } });
      const r = loadSchemas(dir, p.overrides, p.variants);
      const theme = r.resources.find((x) => x.short === 'Theme')!.schema;
      expect(theme.properties.Linked!.$ref).toBe('#/definitions/ThemeResourceItem');
    });

    // The location is a pointer into the loaded document, where the definition is held under its generated name, and the
    // refusal ends with the renamed line that traces that name to the schema name.
    it('names the generated name in the location of a dangling $ref inside the renamed definition', () => {
      const dangling: SchemaNode = {
        ...themeResource,
        properties: { ...themeResource.properties, Bad: refTo('Missing') },
      };
      const p = writeAll(withDefinitions({ Dashboard: { ThemeResource: dangling } }));
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(
        `Dashboard /definitions/ThemeResourceItem/properties/Bad: $ref to unknown definition "Missing"\n${RENAMED}`,
      );
    });

    it('files a patch under the root struct name on the resource, and one under the generated name on the definition', () => {
      const p = writeAll(clashing);
      write(p, {
        patch: {
          ThemeResource: { Arn: { description: 'resource patch' } },
          ThemeResourceItem: { description: 'definition patch' },
        },
      });
      const r = loadSchemas(dir, p.overrides, p.variants);
      const schemaOf = (short: string) => r.resources.find((x) => x.short === short)!.schema;
      expect(schemaOf('Theme').properties.Arn!.description).toBe('resource patch');
      expect(schemaOf('Dashboard').properties.Arn!.description).toBeUndefined();
      expect(r.definitions.get('ThemeResourceItem')!.description).toBe('definition patch');
      expect(r.definitions.get('ThemeResourceItem')!.properties).toEqual(themeResource.properties);
    });

    // A definition-shaped patch filed under the schema name is read as a resource patch, so it is refused for a member the
    // resource does not have; the refusal then says where a patch meant for the definition is filed.
    const SUFFIXED = `overrides.json: patch "ThemeResource" names no property "description"; if the patch is meant for the schema definition "ThemeResource", which is generated as "ThemeResourceItem", file it under "ThemeResourceItem"\n${RENAMED}`;

    it('refuses a definition-shaped patch under the schema name, naming the name a patch to the definition is filed under', () => {
      const p = writeAll(clashing);
      write(p, { patch: { ThemeResource: { description: 'x' } } });
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(SUFFIXED);
    });

    it('names only the first member the resource does not have, after a real one, with the same suffix', () => {
      const p = writeAll(clashing);
      write(p, {
        patch: {
          ThemeResource: {
            Arn: { description: 'resource patch' },
            description: 'x',
            type: 'object',
          },
        },
      });
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(SUFFIXED);
    });

    it('accepts the same body as a definition patch under the generated name (control)', () => {
      const p = writeAll(clashing);
      write(p, { patch: { ThemeResourceItem: { description: 'x' } } });
      const r = loadSchemas(dir, p.overrides, p.variants);
      expect(r.definitions.get('ThemeResourceItem')!.description).toBe('x');
      expect(r.definitions.get('ThemeResourceItem')!.properties).toEqual(themeResource.properties);
    });

    // AwsAcountId misspells the resource's AwsAccountId and is no patch meant for the definition. The refusal cannot tell the
    // two apart, so it says where a patch for the definition is filed only as a condition, never that the patch belongs there.
    it('refuses a misspelled resource property under the schema name, and names where a patch for the definition is filed only as a condition', () => {
      const p = writeAll(clashing);
      write(p, { patch: { ThemeResource: { AwsAcountId: { description: 'x' } } } });
      const message = messageOf(() => loadSchemas(dir, p.overrides, p.variants));
      expect(message).toBe(
        `overrides.json: patch "ThemeResource" names no property "AwsAcountId"; if the patch is meant for the schema definition "ThemeResource", which is generated as "ThemeResourceItem", file it under "ThemeResourceItem"\n${RENAMED}`,
      );
      expect(message).not.toContain('is filed under');
    });

    // Must-not-flag: the suffix belongs to a patch key that is the schema name of a rename, and to no other. With a rename in
    // place, the plain refusal still ends with the renamed line.
    it('keeps the plain refusal for a patch key that is not the schema name of a rename', () => {
      const p = writeAll();
      write(p, { patch: { ThemeResource: { description: 'x' } } });
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(
        'overrides.json: patch "ThemeResource" names no property "description"',
      );
      const q = writeAll(clashing);
      write(q, { patch: { AnalysisResource: { description: 'x' } } });
      expect(messageOf(() => loadSchemas(dir, q.overrides, q.variants))).toBe(
        `overrides.json: patch "AnalysisResource" names no property "description"\n${RENAMED}`,
      );
    });

    it('still refuses an add under the root struct name while a schema definition of that name is renamed', () => {
      const p = writeAll(clashing);
      write(p, { add: { ThemeResource: emptyAdd } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: add "ThemeResource" shares its name with resource Theme\'s root struct; rename its overrides.json add',
      );
    });

    // Must-not-flag: with no definition renamed, the generated spelling is an ordinary name no schema holds.
    it('refuses a patch under <Name>Item when no definition was renamed', () => {
      const p = writeAll();
      write(p, { patch: { ThemeResourceItem: { description: 'x' } } });
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'overrides.json: patch "ThemeResourceItem" names no schema definition; remove it or move it to add',
      );
    });

    it('refuses a rename onto a name a schema definition holds, before any patch and before the add check', () => {
      const p = writeAll(
        withDefinitions({
          Dashboard: { ThemeResource: themeResource },
          Analysis: { ThemeResourceItem: themeResource },
        }),
      );
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(R1);
      write(p, { patch: { Nope: { type: 'string' } } });
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(R1);
      // Both refusals hold here; the schema one is named.
      write(p, { add: { ThemeResourceItem: emptyAdd } });
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(R1);
    });

    it('refuses a rename onto a name overrides.json adds, before the add body or any patch is checked', () => {
      const p = writeAll(clashing);
      write(p, { add: { ThemeResourceItem: emptyAdd } });
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(R2);
      write(p, { add: { ThemeResourceItem: 'not an object' }, patch: { Nope: {} } });
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(R2);
    });

    // Each refusal names the schemas that hold each name by short name, sorted: Topic comes before Folder in the resource
    // order, so the second list shows the sort.
    it('lists every schema that holds the schema name and every one that holds the generated name, sorted', () => {
      const p = writeAll(
        withDefinitions({
          Dashboard: { ThemeResource: themeResource },
          Analysis: { ThemeResource: themeResource },
          Topic: { ThemeResourceItem: themeResource },
          Folder: { ThemeResourceItem: themeResource },
        }),
      );
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(
        'definition "ThemeResource" in Analysis, Dashboard shares its name with resource Theme\'s root struct and is generated as "ThemeResourceItem", but a schema definition already holds that name in Folder, Topic; name it apart in the generator: a change with a red test first',
      );
    });

    it('lists every schema that holds the schema name when overrides.json adds the generated name', () => {
      const p = writeAll(
        withDefinitions({
          Dashboard: { ThemeResource: themeResource },
          Analysis: { ThemeResource: themeResource },
        }),
      );
      write(p, { add: { ThemeResourceItem: emptyAdd } });
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(
        'definition "ThemeResource" in Analysis, Dashboard shares its name with resource Theme\'s root struct and is generated as "ThemeResourceItem", but overrides.json adds a definition of that name; rename its overrides.json add',
      );
    });

    // A refusal of the rename itself is raised before any rename exists, so it carries no renamed line.
    it.each<[string, (short: string, s: RegistrySchema) => RegistrySchema, unknown, string]>([
      [
        'a schema definition holds the generated name',
        withDefinitions({
          Dashboard: { ThemeResource: themeResource },
          Analysis: { ThemeResourceItem: themeResource },
        }),
        { add: {}, patch: {} },
        R1,
      ],
      [
        'overrides.json adds the generated name',
        clashing,
        { add: { ThemeResourceItem: emptyAdd } },
        R2,
      ],
      [
        'two schemas hold each name',
        withDefinitions({
          Dashboard: { ThemeResource: themeResource },
          Analysis: { ThemeResource: themeResource },
          Topic: { ThemeResourceItem: themeResource },
          Folder: { ThemeResourceItem: themeResource },
        }),
        { add: {}, patch: {} },
        'definition "ThemeResource" in Analysis, Dashboard shares its name with resource Theme\'s root struct and is generated as "ThemeResourceItem", but a schema definition already holds that name in Folder, Topic; name it apart in the generator: a change with a red test first',
      ],
      [
        'two schemas hold the schema name and overrides.json adds the generated name',
        withDefinitions({
          Dashboard: { ThemeResource: themeResource },
          Analysis: { ThemeResource: themeResource },
        }),
        { add: { ThemeResourceItem: emptyAdd } },
        'definition "ThemeResource" in Analysis, Dashboard shares its name with resource Theme\'s root struct and is generated as "ThemeResourceItem", but overrides.json adds a definition of that name; rename its overrides.json add',
      ],
    ])(
      'carries no renamed line on the refusal of a rename when %s',
      (_label, mutate, overrides, message) => {
        const p = writeAll(mutate);
        write(p, overrides);
        const refused = messageOf(() => loadSchemas(dir, p.overrides, p.variants));
        expect(refused).toBe(message);
        expect(refused).not.toContain('renamed:');
      },
    );

    // An overrides file with no add table cannot add the generated name: its own shape refusal stands, and since the rename is
    // known by then, it ends with the renamed line.
    it.each([
      [
        'null',
        null,
        'overrides.json: must be an object; its sections are add, patch, rename and json',
      ],
      [
        'an array',
        [],
        'overrides.json: must be an object; its sections are add, patch, rename and json',
      ],
      [
        'an add section that is an array',
        { add: ['ThemeResourceItem'] },
        'overrides.json: "add" must be an object',
      ],
      ['an add section that is null', { add: null }, 'overrides.json: "add" must be an object'],
      [
        'a patch section that is null',
        { patch: null },
        'overrides.json: "patch" must be an object',
      ],
    ])('keeps the shape refusal for an overrides file that is %s', (_label, body, message) => {
      const p = writeAll(clashing);
      write(p, body);
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(
        `${message}\n${RENAMED}`,
      );
    });

    it('merges a renamed definition two schemas hold under the generated name, listing both sources and their constraint variants', () => {
      const one: SchemaNode = {
        type: 'object',
        additionalProperties: false,
        properties: { A: str({ maxLength: 5 }) },
      };
      const two: SchemaNode = { ...one, properties: { A: str({ maxLength: 6 }), B: str() } };
      const p = writeAll(
        withDefinitions({ Analysis: { ThemeResource: one }, Dashboard: { ThemeResource: two } }),
      );
      const r = loadSchemas(dir, p.overrides, p.variants);
      expect(r.renamed).toEqual(new Map([['ThemeResource', 'ThemeResourceItem']]));
      expect(r.sources.get('ThemeResourceItem')).toEqual(['Analysis', 'Dashboard']);
      expect(Object.keys(r.definitions.get('ThemeResourceItem')!.properties!)).toEqual(['A', 'B']);
      // The builder reads the per-resource constraints by the definition's key, so they are kept under the generated name.
      expect(r.constraintVariants.get('ThemeResourceItem')).toEqual({
        A: { Analysis: { maxLength: 5 }, Dashboard: { maxLength: 6 } },
      });
      expect(r.constraintVariants.has('ThemeResource')).toBe(false);
      for (const short of ['Analysis', 'Dashboard']) {
        const held = r.resources.find((x) => x.short === short)!.schema.definitions;
        expect(Object.keys(held).sort()).toEqual(['Tag', 'ThemeResourceItem']);
      }
    });

    it('names a renamed variant by its generated name in variants.json, and refuses the schema name', () => {
      const variant: SchemaNode = {
        type: 'object',
        additionalProperties: false,
        properties: { Pair: refTo('Tag'), Note: str() },
      };
      const p = writeAll(withDefinitions({ Dashboard: { ThemeResource: variant } }));
      fs.writeFileSync(p.variants, JSON.stringify({ variants: ['ThemeResourceItem'] }));
      expect(loadSchemas(dir, p.overrides, p.variants).variants).toEqual(['ThemeResourceItem']);
      fs.writeFileSync(p.variants, JSON.stringify({ variants: ['ThemeResource'] }));
      expect(() => loadSchemas(dir, p.overrides, p.variants)).toThrow(
        'variants.json: "ThemeResource" is not a definition',
      );
      // A definition that describes itself as a variant is listed under its generated name.
      const described = {
        ...variant,
        description:
          '<p>For this structure to be valid, only one of the attributes can be non-null.</p>',
      };
      const q = writeAll(withDefinitions({ Dashboard: { ThemeResource: described } }));
      expect(loadSchemas(dir, q.overrides, q.variants).variants).toEqual(['ThemeResourceItem']);
    });

    // variants.json names a definition by the name it is held under, so the schema name of a rename names nothing there: its
    // refusal says the name the definition is generated as, and to file it under that name when that definition is a variant
    // shape. Every other name keeps the plain refusal.
    const renamedVariant = withDefinitions({
      Dashboard: {
        ThemeResource: {
          type: 'object',
          additionalProperties: false,
          properties: { Pair: refTo('Tag'), Note: str() },
        },
      },
    });

    it('refuses the schema name of a renamed definition in variants.json, and says the definition is filed under the generated name', () => {
      const p = writeAll(renamedVariant);
      fs.writeFileSync(p.variants, JSON.stringify({ variants: ['ThemeResource'] }));
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(
        `variants.json: "ThemeResource" is not a definition; the schema definition "ThemeResource" is generated as "ThemeResourceItem": file it under that name\n${RENAMED}`,
      );
    });

    it('takes the generated name of the same definition in variants.json (control)', () => {
      const p = writeAll(renamedVariant);
      fs.writeFileSync(p.variants, JSON.stringify({ variants: ['ThemeResourceItem'] }));
      expect(loadSchemas(dir, p.overrides, p.variants).variants).toEqual(['ThemeResourceItem']);
    });

    // A renamed definition that is not a variant shape is refused under its generated name too, so the refusal of its schema
    // name says how it is generated and does not say to file it there.
    const renamedNonVariant = withDefinitions({
      Dashboard: {
        ThemeResource: {
          type: 'object',
          additionalProperties: false,
          properties: { Pair: refTo('Tag'), Note: str() },
          required: ['Note'],
        },
      },
    });

    it('refuses the schema name of a renamed definition with required members, saying how it is generated and not to file it there', () => {
      const p = writeAll(renamedNonVariant);
      fs.writeFileSync(p.variants, JSON.stringify({ variants: ['ThemeResource'] }));
      const message = messageOf(() => loadSchemas(dir, p.overrides, p.variants));
      expect(message).toBe(
        `variants.json: "ThemeResource" is not a definition; the schema definition "ThemeResource" is generated as "ThemeResourceItem"\n${RENAMED}`,
      );
      expect(message).not.toContain('file it under');
    });

    // The loader holds any definition shape, so the enum is a string definition with an enum list in the Dashboard schema.
    it.each<[string, SchemaNode]>([
      ['an enum', { type: 'string', enum: ['LIGHT', 'DARK'] }],
      [
        'a map',
        { type: 'object', additionalProperties: false, patternProperties: { '^k$': refTo('Tag') } },
      ],
    ])(
      'refuses the schema name of a renamed definition that is %s, saying how it is generated and not to file it there',
      (_label, definition) => {
        const p = writeAll(withDefinitions({ Dashboard: { ThemeResource: definition } }));
        fs.writeFileSync(p.variants, JSON.stringify({ variants: ['ThemeResource'] }));
        const message = messageOf(() => loadSchemas(dir, p.overrides, p.variants));
        expect(message).toBe(
          `variants.json: "ThemeResource" is not a definition; the schema definition "ThemeResource" is generated as "ThemeResourceItem"\n${RENAMED}`,
        );
        expect(message).not.toContain('file it under');
      },
    );

    // The tail is true either way: a listing it says to file under the generated name loads there, and a listing it does not is
    // refused there by the shape check.
    it('says to file a listing under the generated name only when that listing loads, and otherwise the listing is refused by its shape', () => {
      const p = writeAll(renamedVariant);
      fs.writeFileSync(p.variants, JSON.stringify({ variants: ['ThemeResource'] }));
      expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toContain(
        ': file it under that name',
      );
      fs.writeFileSync(p.variants, JSON.stringify({ variants: ['ThemeResourceItem'] }));
      expect(loadSchemas(dir, p.overrides, p.variants).variants).toEqual(['ThemeResourceItem']);

      const q = writeAll(renamedNonVariant);
      fs.writeFileSync(q.variants, JSON.stringify({ variants: ['ThemeResource'] }));
      expect(messageOf(() => loadSchemas(dir, q.overrides, q.variants))).not.toContain(
        'file it under',
      );
      fs.writeFileSync(q.variants, JSON.stringify({ variants: ['ThemeResourceItem'] }));
      expect(messageOf(() => loadSchemas(dir, q.overrides, q.variants))).toBe(
        `variants.json: "ThemeResourceItem" has required members, so it is not a variant\n${RENAMED}`,
      );
    });

    // Must-not-flag: AnalysisResource is spelled like a root struct name, but no definition of that name was renamed. The
    // refusal has no tail and ends with the renamed line of the rename that is in place.
    it('keeps the plain variants.json refusal for a name that is not the schema name of a rename', () => {
      const p = writeAll(renamedVariant);
      expect(loadSchemas(dir, p.overrides, p.variants).renamed).toEqual(
        new Map([['ThemeResource', 'ThemeResourceItem']]),
      );
      for (const name of ['Nope', 'AnalysisResource']) {
        fs.writeFileSync(p.variants, JSON.stringify({ variants: [name] }));
        expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(
          `variants.json: "${name}" is not a definition\n${RENAMED}`,
        );
      }
    });

    // Must-not-flag: with no definition renamed, the root struct's name is an ordinary name that no definition holds.
    it('keeps the plain variants.json refusal, word for word, when no definition was renamed', () => {
      const p = writeAll();
      expect(loadSchemas(dir, p.overrides, p.variants).renamed).toEqual(new Map());
      for (const name of ['Nope', 'ThemeResource']) {
        fs.writeFileSync(p.variants, JSON.stringify({ variants: [name] }));
        expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(
          `variants.json: "${name}" is not a definition`,
        );
      }
    });

    // A refusal raised once the renames are known can name the generated name, which no schema file holds, so it ends with the
    // renamed line a run prints for the rename.
    it.each<
      [string, (short: string, s: RegistrySchema) => RegistrySchema, unknown, string[], string]
    >([
      [
        'two schemas hold the renamed definition with different required lists',
        withDefinitions({
          Analysis: { ThemeResource: { ...themeResource, required: ['Name'] } },
          Dashboard: { ThemeResource: themeResource },
        }),
        { add: {}, patch: {} },
        [],
        'definition "ThemeResourceItem": required differs between Analysis ["Name"] and Dashboard []',
      ],
      [
        'the renamed definition holds a $ref to no definition',
        withDefinitions({
          Dashboard: {
            ThemeResource: {
              ...themeResource,
              properties: { ...themeResource.properties, Bad: refTo('Missing') },
            },
          },
        }),
        { add: {}, patch: {} },
        [],
        'Dashboard /definitions/ThemeResourceItem/properties/Bad: $ref to unknown definition "Missing"',
      ],
      [
        'the renamed definition describes itself as a variant with one member',
        withDefinitions({
          Dashboard: {
            ThemeResource: {
              type: 'object',
              additionalProperties: false,
              description:
                '<p>For this structure to be valid, only one of the attributes can be non-null.</p>',
              properties: { Only: refTo('Tag') },
            },
          },
        }),
        { add: {}, patch: {} },
        [],
        'definition "ThemeResourceItem" describes itself as a variant but has fewer than two members',
      ],
      [
        'variants.json lists the schema name of the renamed definition',
        renamedVariant,
        { add: {}, patch: {} },
        ['ThemeResource'],
        'variants.json: "ThemeResource" is not a definition; the schema definition "ThemeResource" is generated as "ThemeResourceItem": file it under that name',
      ],
      [
        'variants.json lists a name no definition has',
        renamedVariant,
        { add: {}, patch: {} },
        ['Nope'],
        'variants.json: "Nope" is not a definition',
      ],
      [
        'overrides.json patches a name no schema definition has',
        clashing,
        { patch: { Ghost: { description: 'x' } } },
        [],
        'overrides.json: patch "Ghost" names no schema definition; remove it or move it to add',
      ],
    ])(
      'ends the refusal with the renamed line when %s',
      (_label, mutate, overrides, variants, message) => {
        const p = writeAll(mutate);
        write(p, overrides);
        fs.writeFileSync(p.variants, JSON.stringify({ variants }));
        expect(messageOf(() => loadSchemas(dir, p.overrides, p.variants))).toBe(
          `${message}\n${RENAMED}`,
        );
      },
    );

    it.each(['ThemeResources', 'ThemeResourceItem', 'XThemeResource'])(
      'renames nothing for %s, a name that only resembles a root struct',
      (name) => {
        const p = writeAll(withDefinitions({ Dashboard: { [name]: themeResource } }));
        const r = loadSchemas(dir, p.overrides, p.variants);
        expect(r.renamed).toEqual(new Map());
        expect([...r.definitions.keys()].sort()).toEqual(['Tag', name].sort());
      },
    );

    // loadDocuments over documents built in memory: two resources, each holding a definition named like the other's root struct.
    const doc = (
      short: string,
      definitions: Record<string, SchemaNode>,
      properties: Record<string, SchemaNode> = {},
    ): LoadedResource => ({
      short,
      typeName: `AWS::Fixture::${short}`,
      schema: {
        typeName: `AWS::Fixture::${short}`,
        primaryIdentifier: ['/properties/Id'],
        additionalProperties: false,
        definitions,
        properties: { Id: str(), ...properties },
      },
    });
    const closed: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: { V: str() },
    };

    it('changes none of its inputs: the resource documents and the overrides', () => {
      const resources = [
        doc('Alpha', { BetaResource: closed }, { Link: refTo('BetaResource') }),
        doc('Beta', {
          Holder: {
            type: 'object',
            additionalProperties: false,
            properties: { Item: refTo('BetaResource') },
          },
        }),
      ];
      const overrides = {
        add: {
          Added: {
            type: 'object',
            additionalProperties: false,
            properties: { Ref: refTo('BetaResource') },
          },
        },
        patch: {
          Holder: { properties: { Extra: refTo('BetaResource') } },
          BetaResourceItem: { description: 'patched' },
        },
      };
      const before = JSON.stringify({ resources, overrides });
      const r = loadDocuments(resources, overrides, []);
      expect(r.renamed).toEqual(new Map([['BetaResource', 'BetaResourceItem']]));
      expect(r.definitions.get('BetaResourceItem')!.description).toBe('patched');
      expect(JSON.stringify({ resources, overrides })).toBe(before);
    });

    it('gives the same renames, in schema-name order, and the same definitions and sources whatever order the resources come in', () => {
      const alpha = doc('Alpha', { BetaResource: closed });
      const beta = doc('Beta', { AlphaResource: closed });
      for (const order of [
        [alpha, beta],
        [beta, alpha],
      ]) {
        const r = loadDocuments(order, { add: {}, patch: {} }, []);
        expect([...r.renamed]).toEqual([
          ['AlphaResource', 'AlphaResourceItem'],
          ['BetaResource', 'BetaResourceItem'],
        ]);
        expect([...r.definitions.keys()].sort()).toEqual(['AlphaResourceItem', 'BetaResourceItem']);
        expect(r.sources.get('AlphaResourceItem')).toEqual(['Beta']);
        expect(r.sources.get('BetaResourceItem')).toEqual(['Alpha']);
      }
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

describe('withRenamedLines', () => {
  const renamed = new Map([
    ['ThemeResource', 'ThemeResourceItem'],
    ['AnalysisResource', 'AnalysisResourceItem'],
  ]);

  it('ends the message of an Error with one renamed line per rename, in the order of the map, and returns the same object', () => {
    const err = new Error('boom');
    expect(withRenamedLines(err, renamed)).toBe(err);
    expect(err.message).toBe(
      'boom\nrenamed: definition ThemeResource is generated as ThemeResourceItem\nrenamed: definition AnalysisResource is generated as AnalysisResourceItem',
    );
  });

  it('leaves the message of an Error as it is when nothing was renamed', () => {
    const err = new Error('boom');
    expect(withRenamedLines(err, new Map())).toBe(err);
    expect(err.message).toBe('boom');
  });

  it('returns a thrown value that is not an Error as it was', () => {
    const raised = { reason: 'not an Error' };
    expect(withRenamedLines(raised, renamed)).toBe(raised);
    expect(raised).toEqual({ reason: 'not an Error' });
    expect(withRenamedLines('boom', renamed)).toBe('boom');
  });

  // The message of a frozen Error, or of one whose message is a getter with no setter, cannot be assigned: in strict mode the
  // assignment throws a TypeError, which would replace the failure. Such an Error is returned as it was, without the lines.
  it('returns a frozen Error as it was, its message unchanged', () => {
    const raised = Object.freeze(new Error('boom'));
    expect(withRenamedLines(raised, renamed)).toBe(raised);
    expect(raised.message).toBe('boom');
  });

  it('returns an Error whose message is a getter with no setter as it was, its message unchanged', () => {
    class GetterOnly extends Error {
      override get message(): string {
        return 'getter';
      }
    }
    // Constructed with no message, so the Error holds no own message property and every read of it reaches the getter.
    const raised = new GetterOnly();
    expect(Object.prototype.hasOwnProperty.call(raised, 'message')).toBe(false);
    expect(withRenamedLines(raised, renamed)).toBe(raised);
    expect(raised.message).toBe('getter');
  });
});
