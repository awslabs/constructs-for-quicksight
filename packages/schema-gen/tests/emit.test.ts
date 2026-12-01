// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { ApiNames, EMPTY_API_NAMES } from '../src/api-names';
import { checkCompliance } from '../src/compliance';
import { buildModel } from '../src/generate-model';
import { emitAll, HEADER, tsType } from '../src/emit';
import { loadDocuments } from '../src/load';
import { RegistrySchema, SchemaNode } from '../src/types';
import { emitValidators } from '../src/validate';
import { FIXTURE_API_NAMES, loadFixture } from './fixtures/load-fixture';
import { loadGenerated } from './helpers/run-generated';
import { typecheck } from './helpers/typecheck';

const files = () => emitAll(buildModel(loadFixture()), FIXTURE_API_NAMES);

describe('tsType', () => {
  it('maps every TypeRef kind', () => {
    expect(tsType({ kind: 'string' })).toBe('string');
    expect(tsType({ kind: 'number', integer: true })).toBe('number');
    expect(tsType({ kind: 'boolean' })).toBe('boolean');
    expect(tsType({ kind: 'json' })).toBe('any');
    expect(tsType({ kind: 'struct', name: 'Label' })).toBe('Label');
    expect(tsType({ kind: 'enum', name: 'LabelSize' })).toBe('LabelSize');
    expect(tsType({ kind: 'array', items: { kind: 'struct', name: 'Item' } })).toBe('Item[]');
    expect(
      tsType({
        kind: 'array',
        items: { kind: 'array', items: { kind: 'number', integer: false } },
      }),
    ).toBe('number[][]');
    expect(
      tsType({ kind: 'map', values: { kind: 'struct', name: 'Label' }, keyPattern: '.*' }),
    ).toBe('{ [key: string]: Label }');
  });
});

describe('emitAll on the fixture', () => {
  it('matches the reviewed snapshot for every file', () => {
    for (const [name, text] of Object.entries(files())) expect(text).toMatchSnapshot(name);
  });

  it('starts every file with the header and disables lint', () => {
    for (const text of Object.values(files())) {
      expect(text.startsWith(`${HEADER}\n/* eslint-disable */\n`)).toBe(true);
      expect(text.endsWith('\n')).toBe(true);
    }
  });

  it('starts every file, validators.ts included, with the two license header lines', () => {
    const license =
      '// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.\n// SPDX-License-Identifier: Apache-2.0\n\n';
    for (const text of Object.values(files())) expect(text.startsWith(license)).toBe(true);
  });

  it('emits readonly camelCase members, optional unless required, with constraint tags and the rename tag', () => {
    const model = files()['model.ts'];
    expect(model).toContain('  readonly name: string;');
    expect(model).toContain('  readonly items: Item[];');
    expect(model).toContain('  readonly weight?: number;');
    expect(model).toContain('  readonly tags?: { [key: string]: Label };');
    expect(model).toContain(
      '   * @cloudformation From\n   * @maxLength 32\n   */\n  readonly fromProp?: string;',
    );
    expect(model).toContain(
      '   * @integer\n   * @minimum 0\n   * @maximum 100\n   * @default 50\n   */\n  readonly weight?: number;',
    );
    expect(model).toContain('   * @pattern ^[\\w\\-]+$\n   */\n  readonly name: string;');
    expect(model).toContain('   * @format date-time\n   */\n  readonly createdTime?: string;');
    expect(model).not.toContain('@cloudformation Name');
  });

  it('marks variants and imports only the enums it uses', () => {
    const model = files()['model.ts'];
    // The oneOf refusal removed Fill and Mode from the fixture; Shape is the one variant, ModeA
    // and ModeB are unreferenced definition enums (present in enums.ts, never imported).
    expect(model).toContain(
      ' * Variant type: exactly one member must be set.\n */\nexport interface Shape {',
    );
    expect(model).toContain("import { Alignment, Density, LabelSize } from './enums';");
    expect(model).not.toContain('ModeA');
  });

  it('emits enums with UPPER_SNAKE members and schema values', () => {
    const enums = files()['enums.ts'];
    expect(enums).toContain(
      "export enum Alignment {\n  AUTO = 'Auto',\n  LEFT = 'LEFT',\n  RIGHT = 'RIGHT',\n}",
    );
    expect(enums).toContain("export enum ModeA {\n  FAST = 'FAST',\n  SLOW = 'SLOW',\n}");
    expect(enums).not.toContain('export {};');
  });

  it('writes enums.ts as a module when the model has no enum, so index.ts can re-export it', () => {
    const written = emitAll({ ...buildModel(loadFixture()), enums: [] }, EMPTY_API_NAMES);
    expect(written['enums.ts']).toBe(`${HEADER}\n/* eslint-disable */\n\nexport {};\n`);
  });

  it('emits the flat name table, variants and constraint variants in names.ts', () => {
    const names = files()['names.ts'];
    expect(names).toContain("  fromProp: 'From',");
    expect(names).toContain("  widgetId: 'WidgetId',");
    expect(names).toContain("export const VARIANT_TYPES: readonly string[] = ['Shape'];");
    expect(names).toContain('export const CONSTRAINT_VARIANTS');
  });

  it('emits the API-side tables keyed per struct and per resource, member keys camelCased through the model', () => {
    const names = files()['names.ts'];
    expect(names).toContain(
      "export const API_MEMBER_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n  Label: { text: 'Txt' },\n};",
    );
    // The same overrides keyed by the CloudFormation spelling, the form a request writer that walks CloudFormation-keyed
    // properties needs (the camelCase table above serves code that holds camelCase member names).
    expect(names).toContain(
      "export const API_MEMBER_OVERRIDES_CFN: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n  Label: { Text: 'Txt' },\n};",
    );
    // The member-type graph a request writer walks from a resource root to every renamed or nested member.
    expect(names).toContain('export interface ApiShapeEdge {');
    expect(names).toContain(
      "export const API_SHAPE_WALK: Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>> = {\n  WidgetDefinition: {\n    Label: { struct: 'Label' },\n    Tags: { struct: 'Label', wrap: ['map'] },\n  },\n  WidgetResource: {\n    Definition: { struct: 'WidgetDefinition' },\n    Labels: { struct: 'Label', wrap: ['map'] },\n  },\n};",
    );
    expect(names).toContain(
      "export const API_RESOURCE_ROOTS: Readonly<Record<string, string>> = {\n  Widget: 'WidgetResource',\n};",
    );
    expect(names).toContain('export interface ApiReshape {');
    expect(names).toContain(
      "export const API_RESHAPES: Readonly<Record<string, ApiReshape>> = {\n  Widget: { nestUnder: 'Widget', members: ['Definition', 'Shape'] },\n};",
    );
    const empty = emitAll(buildModel(loadFixture()), EMPTY_API_NAMES)['names.ts'];
    expect(empty).toContain(
      'export const API_MEMBER_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n};',
    );
    expect(empty).toContain(
      'export const API_MEMBER_OVERRIDES_CFN: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n};',
    );
    expect(empty).toContain(
      'export const API_SHAPE_WALK: Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>> = {\n};',
    );
    expect(empty).toContain(
      'export const API_RESHAPES: Readonly<Record<string, ApiReshape>> = {\n};',
    );
  });

  it('documents the API reshape transform in terms of what names.ts exports, so a writer that cannot import the generator is complete', () => {
    const names = files()['names.ts'];
    const at = names.indexOf('export const API_RESHAPES');
    const doc = names.slice(names.lastIndexOf('/**', at), at);
    // The API spelling comes from the CloudFormation-keyed table, the move from this table, and the walk reaches nested structs.
    expect(doc).toContain('API_MEMBER_OVERRIDES_CFN');
    expect(doc).toContain('API_SHAPE_WALK');
    expect(doc).toContain('nested struct');
    expect(doc).toContain('Resource');
    // The camelCase-keyed table is named as the form for code that holds camelCase member names.
    expect(doc).toContain('API_MEMBER_OVERRIDES');
  });

  it('emits the two JSON-document tables after API_SHAPE_WALK, both empty for a model with no document, each documented for a writer that cannot import the generator', () => {
    const members =
      'export const JSON_DOCUMENT_MEMBERS: Readonly<Record<string, readonly string[]>> = {\n};';
    const walk =
      'export const JSON_DOCUMENT_WALK: Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>> = {\n};';
    const names = files()['names.ts'];
    // The fixture lists nothing under json: both tables are there, and empty, whatever the API tables hold.
    expect(names).toContain(members);
    expect(names).toContain(walk);
    const empty = emitAll(buildModel(loadFixture()), EMPTY_API_NAMES)['names.ts'];
    expect(empty).toContain(members);
    expect(empty).toContain(walk);
    const at = (needle: string): number => names.indexOf(needle);
    expect(at('export const API_SHAPE_WALK')).toBeLessThan(
      at('export const JSON_DOCUMENT_MEMBERS'),
    );
    expect(at('export const JSON_DOCUMENT_MEMBERS')).toBeLessThan(
      at('export const JSON_DOCUMENT_WALK'),
    );
    expect(at('export const JSON_DOCUMENT_WALK')).toBeLessThan(at('export interface ApiReshape'));
    // The doc block of each says what a writer does with it.
    const docOf = (name: string): string => {
      const i = names.indexOf(`export const ${name}`);
      return names.slice(names.lastIndexOf('/**', i), i);
    };
    expect(docOf('JSON_DOCUMENT_MEMBERS')).toContain('as it was given');
    expect(docOf('JSON_DOCUMENT_MEMBERS')).toContain('overrides.json lists under json');
    expect(docOf('JSON_DOCUMENT_WALK')).toContain('API_SHAPE_WALK');
    expect(docOf('JSON_DOCUMENT_WALK')).toContain('as they were given');
  });

  it('emits resource metadata with CloudFormation names', () => {
    const meta = files()['metadata.ts'];
    expect(meta).toContain(
      "  Widget: {\n    typeName: 'AWS::Fixture::Widget',\n    structName: 'WidgetResource',\n    primaryIdentifier: ['AwsAccountId', 'WidgetId'],\n    readOnlyProperties: ['Arn', 'CreatedTime'],\n    createOnlyProperties: ['AwsAccountId', 'WidgetId'],\n    writeOnlyProperties: ['Definition'],\n    required: ['AwsAccountId', 'WidgetId'],\n    definitionType: 'WidgetDefinition',\n  },",
    );
  });

  it('re-exports only model and enums from index.ts', () => {
    expect(files()['index.ts']).toBe(
      `${HEADER}\n/* eslint-disable */\nexport * from './model';\nexport * from './enums';\n`,
    );
  });

  it('type-checks under strict TypeScript', () => {
    expect(typecheck(files())).toEqual([]);
  });

  it('is deterministic', () => {
    expect(files()).toEqual(files());
  });

  it('keeps export const and export function out of the jsii-visible files', () => {
    for (const name of ['model.ts', 'enums.ts', 'index.ts'] as const) {
      expect(files()[name]).not.toMatch(/export (const|function|type) /);
    }
  });

  it('emits no any for typed members', () => {
    expect(files()['model.ts']).not.toMatch(/\bany\b/);
  });
});

// Planted cases for the tag rules and the quoting and the map bounds, red first.
describe('emitAll tag rules and quoting on planted schemas', () => {
  const withMembers =
    (members: Record<string, SchemaNode>, required: string[] = []) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: {
        ...s.definitions,
        WidgetDefinition: {
          ...s.definitions.WidgetDefinition!,
          properties: { ...s.definitions.WidgetDefinition!.properties, ...members },
          required: [...s.definitions.WidgetDefinition!.required!, ...required],
        },
      },
    });
  const emit = (mutate: (s: RegistrySchema) => RegistrySchema) =>
    emitAll(buildModel(loadFixture(mutate)), FIXTURE_API_NAMES);

  it('writes no @default on a required member that carries a default', () => {
    const f = emit(
      withMembers(
        { Pinned: { type: 'integer', default: 3 }, Level: { type: 'integer', default: 7 } },
        ['Pinned'],
      ),
    );
    expect(f['model.ts']).not.toContain('@default 3');
    expect(f['model.ts']).toContain(
      '   * @integer\n   * @default 7\n   */\n  readonly level?: number;',
    );
  });

  it('writes no @default for a null default', () => {
    const f = emit(withMembers({ Nothing: { type: 'string', default: null } }));
    expect(f['model.ts']).not.toContain('@default null');
    expect(f['model.ts']).toContain('  readonly nothing?: string;');
  });

  it('escapes a comment terminator inside a pattern, and the output still type-checks', () => {
    const f = emit(withMembers({ Glob: { type: 'string', pattern: 'a*/b' } }));
    expect(f['model.ts']).toContain('@pattern a*\\/b');
    expect(typecheck(f)).toEqual([]);
  });

  it('escapes a quote inside an enum value, and the output still type-checks', () => {
    const f = emit(withMembers({ Quote: { type: 'string', enum: ["it's", 'ok'] } }));
    expect(f['enums.ts']).toContain("export enum Quote {\n  IT_S = 'it\\'s',\n  OK = 'ok',\n}");
    expect(typecheck(f)).toEqual([]);
  });

  it('writes the entry-count bounds of a map as tags', () => {
    const sized: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      patternProperties: { '^a$': { type: 'string' } },
      minProperties: 1,
      maxProperties: 3,
    };
    const f = emit(withMembers({ Sized: sized }));
    expect(f['model.ts']).toContain(
      '   * @minProperties 1\n   * @maxProperties 3\n   */\n  readonly sized?: { [key: string]: string };',
    );
  });

  it('writes the key pattern of a map as a tag before the entry-count bounds, a comment terminator in it escaped', () => {
    const keyed: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      patternProperties: { '^[0-9a-zA-Z-]*$': { type: 'string' } },
      minProperties: 1,
      maxProperties: 3,
    };
    const starSlash: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      patternProperties: { '^a*/b$': { type: 'string' } },
    };
    const f = emit(withMembers({ Keyed: keyed, StarSlash: starSlash }));
    expect(f['model.ts']).toContain(
      '   * @keyPattern ^[0-9a-zA-Z-]*$\n   * @minProperties 1\n   * @maxProperties 3\n   */\n  readonly keyed?: { [key: string]: string };',
    );
    expect(f['model.ts']).toContain('   * @keyPattern ^a*\\/b$\n   */\n  readonly starSlash?:');
    expect(typecheck(f)).toEqual([]);
  });

  it('writes an empty constraint set as {} (insertionOrder is not a validation constraint)', () => {
    const m = buildModel(loadFixture());
    const planted = {
      ...m,
      structs: m.structs.map((s) =>
        s.name === 'Label'
          ? { ...s, constraintVariants: { Text: { Widget: { insertionOrder: false } } } }
          : s,
      ),
    };
    const names = emitAll(planted, FIXTURE_API_NAMES)['names.ts'];
    expect(names).toContain('      Widget: {},\n');
    // The doc comment above CONSTRAINT_VARIANTS carries the word, so the intent is "never written as a key".
    expect(names).not.toMatch(/insertionOrder:/);
  });

  it('quotes a string constraint with the one literal helper, a quote inside it escaped', () => {
    const m = buildModel(loadFixture());
    // The loader moves a keyword the resources dispute out of the member's own bounds, so Label.Text keeps its minLength alone here.
    const planted = {
      ...m,
      structs: m.structs.map((s) =>
        s.name === 'Label'
          ? {
              ...s,
              members: s.members.map((x) =>
                x.cfnName === 'Text'
                  ? { ...x, type: { kind: 'string' as const, minLength: 1 } }
                  : x,
              ),
              constraintVariants: { Text: { Widget: { pattern: "^it's$", maxLength: 4 } } },
            }
          : s,
      ),
    };
    const files = emitAll(planted, FIXTURE_API_NAMES);
    expect(files['names.ts']).toContain("      Widget: { maxLength: 4, pattern: '^it\\'s$' },\n");
    expect(typecheck(files)).toEqual([]);
  });

  it('the type-check helper reports an unused import (core compiles with noUnusedLocals)', () => {
    const out = typecheck({
      'a.ts': "import { X } from './b';\nexport const y = 1;\n",
      'b.ts': "export enum X { A = 'A' }\n",
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/never read/);
  });

  // The generated validators are the first generated file with functions and parameters, so the
  // helper carries core's three function-level options as well.
  it('the type-check helper reports an unused parameter (core compiles with noUnusedParameters)', () => {
    const out = typecheck({ 'a.ts': 'export function f(x: number) {\n  return 1;\n}\n' });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/'x' is declared but its value is never read/);
  });

  it('the type-check helper reports a path that returns nothing (core compiles with noImplicitReturns)', () => {
    const out = typecheck({
      'a.ts': 'export function g(a: boolean) {\n  if (a) {\n    return 1;\n  }\n}\n',
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/Not all code paths return a value/);
  });

  it('the type-check helper reports a fallthrough case (core compiles with noFallthroughCasesInSwitch)', () => {
    const out = typecheck({
      'a.ts':
        "export function h(n: number) {\n  let s = '';\n  switch (n) {\n    case 1:\n      s += 'a';\n    case 2:\n      s += 'b';\n      break;\n  }\n  return s;\n}\n",
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/Fallthrough case in switch/);
  });

  it('the type-check helper still reports a module that does not exist', () => {
    // The directoryExists override must not make every relative import resolve.
    const out = typecheck({ 'a.ts': "import { X } from './nowhere';\nexport const y: X = 1;\n" });
    expect(out.some((d) => /Cannot find module '\.\/nowhere'/.test(d))).toBe(true);
  });
});

// A bound the resources that hold a struct state differently is not one of the member's own tags: the loader keeps it per resource
// in constraintVariants, and a validator given a resource type enforces that resource's. The doc block lists those bounds, so the
// public type says what the constructs still enforce. The fixture's Label.Text is made unbounded here, so the tags under test are
// the only ones it carries.
describe('emitAll: the bounds a member has for some resources only', () => {
  type Variants = Record<string, Partial<SchemaNode>>;
  const modelWith = (variants: Variants, member: Record<string, unknown> = {}) => {
    const m = buildModel(loadFixture());
    return {
      ...m,
      structs: m.structs.map((s) =>
        s.name === 'Label'
          ? {
              ...s,
              members: s.members.map((x) =>
                x.cfnName === 'Text' ? { ...x, type: { kind: 'string' as const }, ...member } : x,
              ),
              constraintVariants: { Text: variants },
            }
          : s,
      ),
    };
  };
  const labelDoc = (variants: Variants, member?: Record<string, unknown>): string => {
    const model = emitAll(modelWith(variants, member), FIXTURE_API_NAMES)['model.ts'];
    const at = model.indexOf('export interface Label {');
    return model.slice(at, model.indexOf('\n}\n', at));
  };

  it('writes one tag per keyword: the values ascending as numbers, the resources in name order', () => {
    const doc = labelDoc({
      Widget: { minLength: 1, maxLength: 20 },
      Gadget: { minLength: 0 },
      Sprocket: { minLength: 1, maxLength: 5 },
    });
    expect(doc).toContain(
      '   * @minLength 0 for Gadget; 1 for Sprocket, Widget\n   * @maxLength 5 for Sprocket; 20 for Widget\n   */\n  readonly text: string;',
    );
  });

  it('writes a string value as the schema states it, in code-unit order, with a comment closer escaped', () => {
    const doc = labelDoc({ Widget: { pattern: "^it's$" }, Gadget: { pattern: '^a*/b$' } });
    expect(doc).toContain("   * @pattern ^a*\\/b$ for Gadget; ^it's$ for Widget\n   */\n");
  });

  it('lists a resource under a keyword only when its set states one', () => {
    const doc = labelDoc({ Widget: { minLength: 1 }, Gadget: { maxLength: 4 } });
    expect(doc).toContain('   * @minLength 1 for Widget\n   * @maxLength 4 for Gadget\n   */\n');
  });

  it('writes no tag, and no doc block, when no set states a bound (insertionOrder is not one)', () => {
    const doc = labelDoc({ Widget: {}, Gadget: { insertionOrder: false } });
    expect(doc).toContain('  readonly size?: LabelSize;\n  readonly text: string;');
    expect(doc).not.toContain('@');
  });

  it('follows the member own tags and comes before the default', () => {
    const doc = labelDoc(
      { Widget: { minLength: 1 }, Gadget: { minLength: 0 } },
      { type: { kind: 'string', maxLength: 256 }, required: false, defaultValue: 'x' },
    );
    expect(doc).toContain(
      '   * @maxLength 256\n   * @minLength 0 for Gadget; 1 for Widget\n   * @default "x"\n   */\n  readonly text?: string;',
    );
  });

  // The loader moves a keyword the resources disagree on out of the member's own bounds, so a model it builds never holds one in
  // both places; a model built by hand can, and its doc block would carry two tags of one name, of which jsii keeps one.
  it.each<[string, Record<string, unknown>, Variants, string]>([
    [
      'a string bound',
      { kind: 'string', minLength: 2 },
      { Widget: { minLength: 1 }, Gadget: { minLength: 0 } },
      '@minLength is a bound of the member and of Gadget, Widget',
    ],
    [
      'a number bound',
      { kind: 'number', integer: false, maximum: 9 },
      { Widget: { maximum: 5 } },
      '@maximum is a bound of the member and of Widget',
    ],
    [
      'an array bound',
      { kind: 'array', items: { kind: 'string' }, maxItems: 3 },
      { Widget: { maxItems: 2 } },
      '@maxItems is a bound of the member and of Widget',
    ],
  ])(
    'refuses %s that the member states and a resource states too',
    (_what, type, variants, reason) => {
      expect(() => emitAll(modelWith(variants, { type }), FIXTURE_API_NAMES)).toThrow(
        `Label.Text: ${reason}; a doc block with two tags of one name loses one in jsii`,
      );
    },
  );

  it('leaves the generated files type-checking', () => {
    const files = emitAll(
      modelWith({ Widget: { pattern: '^a*/b$', maxLength: 5 }, Gadget: { maxLength: 2 } }),
      FIXTURE_API_NAMES,
    );
    expect(typecheck(files)).toEqual([]);
  });
});

// The fixture's resource is Widget, so its root struct is WidgetResource. A schema definition of that name is generated as
// WidgetResourceItem, and its doc block names the schema definition it was generated from.
describe('emitAll with a schema definition named like the resource root struct', () => {
  const withResourceItem =
    (definition: SchemaNode) =>
    (s: RegistrySchema): RegistrySchema => ({
      ...s,
      definitions: { ...s.definitions, WidgetResource: definition },
      properties: {
        ...s.properties,
        Resources: { type: 'array', items: { $ref: '#/definitions/WidgetResource' } },
      },
    });
  const item = (extra: Partial<SchemaNode> = {}): SchemaNode => ({
    type: 'object',
    additionalProperties: false,
    properties: {
      ResourceArn: { type: 'string' },
      ResourceType: { $ref: '#/definitions/Alignment' },
    },
    ...extra,
  });
  const emitFor = (definition: SchemaNode, variants: string[] = [], api = FIXTURE_API_NAMES) =>
    emitAll(buildModel(loadFixture(withResourceItem(definition), variants)), api);

  it('ends the doc block of the renamed struct with an @cloudformation tag naming the schema definition', () => {
    const described = emitFor(item({ description: '<p>A resource attached to the widget.</p>' }));
    const model = described['model.ts'];
    expect(model).toContain(
      '/**\n * A resource attached to the widget.\n *\n * @cloudformation WidgetResource\n */\nexport interface WidgetResourceItem {',
    );
    expect(model).toContain('  readonly resources?: WidgetResourceItem[];');
    // The root struct keeps its own doc block, with no tag; the tag is written once.
    expect(model).toContain(
      "/**\n * A fixture resource for the generator's tests.\n */\nexport interface WidgetResource {",
    );
    expect(model.match(/^ \* @cloudformation WidgetResource$/gm)).toHaveLength(1);
    expect(typecheck(described)).toEqual([]);
    // With no description the tag is alone in the block.
    expect(emitFor(item())['model.ts']).toContain(
      '/**\n * @cloudformation WidgetResource\n */\nexport interface WidgetResourceItem {',
    );
    // A variant: the tag follows the variant sentence after a blank line.
    expect(emitFor(item(), ['WidgetResourceItem'])['model.ts']).toContain(
      '/**\n * Variant type: exactly one member must be set.\n *\n * @cloudformation WidgetResource\n */\nexport interface WidgetResourceItem {',
    );
    expect(
      emitFor(item({ description: '<p>One of two.</p>' }), ['WidgetResourceItem'])['model.ts'],
    ).toContain(
      '/**\n * One of two.\n *\n * Variant type: exactly one member must be set.\n *\n * @cloudformation WidgetResource\n */\nexport interface WidgetResourceItem {',
    );
  });

  it('ends the doc block of a renamed enum with the same tag, alone in the block when the schema has no description', () => {
    const described = emitFor({
      type: 'string',
      enum: ['TOPIC', 'DASHBOARD'],
      description: '<p>The kind of resource.</p>',
    });
    expect(described['enums.ts']).toContain(
      "/**\n * The kind of resource.\n *\n * @cloudformation WidgetResource\n */\nexport enum WidgetResourceItem {\n  TOPIC = 'TOPIC',\n  DASHBOARD = 'DASHBOARD',\n}",
    );
    expect(described['model.ts']).toContain(
      "import { Alignment, Density, LabelSize, WidgetResourceItem } from './enums';",
    );
    expect(described['model.ts']).toContain('  readonly resources?: WidgetResourceItem[];');
    expect(emitFor({ type: 'string', enum: ['TOPIC'] })['enums.ts']).toContain(
      "/**\n * @cloudformation WidgetResource\n */\nexport enum WidgetResourceItem {\n  TOPIC = 'TOPIC',\n}",
    );
  });

  // Counted over the whole file, member doc blocks and any indentation included, so a tag that also lands on a member's doc
  // block is caught. Each fixture below renames one definition: one struct (whose tag is in model.ts) or one enum (in enums.ts).
  it('writes the schema-name tag once per renamed type in the whole file, member docs included', () => {
    const tags = (text: string): number =>
      (text.match(/@cloudformation WidgetResource(?=$|\s*\*\/)/gm) ?? []).length;
    for (const f of [
      emitFor(item({ description: '<p>A resource attached to the widget.</p>' })),
      emitFor(item()),
      emitFor(item(), ['WidgetResourceItem']),
    ]) {
      expect(tags(f['model.ts'])).toBe(1);
      expect(tags(f['enums.ts'])).toBe(0);
    }
    const asEnum = emitFor({ type: 'string', enum: ['TOPIC', 'DASHBOARD'] });
    expect(tags(asEnum['enums.ts'])).toBe(1);
    expect(tags(asEnum['model.ts'])).toBe(0);
  });

  it('keeps the root struct in API_RESOURCE_ROOTS and RESOURCE_METADATA, and keys the API tables of the renamed struct by its generated name', () => {
    const api: ApiNames = {
      memberOverrides: { WidgetResourceItem: { ResourceArn: 'Arn2' } },
      reshapes: {},
    };
    const f = emitFor(item(), [], api);
    expect(f['names.ts']).toContain(
      "export const API_RESOURCE_ROOTS: Readonly<Record<string, string>> = {\n  Widget: 'WidgetResource',\n};",
    );
    expect(f['metadata.ts']).toContain("    structName: 'WidgetResource',\n");
    expect(f['names.ts']).toContain(
      "export const API_MEMBER_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n  WidgetResourceItem: { resourceArn: 'Arn2' },\n};",
    );
    expect(f['names.ts']).toContain(
      "export const API_MEMBER_OVERRIDES_CFN: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n  WidgetResourceItem: { ResourceArn: 'Arn2' },\n};",
    );
    expect(f['names.ts']).toContain(
      "export const API_SHAPE_WALK: Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>> = {\n  WidgetResource: {\n    Resources: { struct: 'WidgetResourceItem', wrap: ['array'] },\n  },\n};",
    );
  });

  // The resource's Definition member references the renamed definition, so its body is the generated struct: RESOURCE_METADATA
  // names it, and validateDefinitionBody validates a body with it, not with the root struct of the same schema name.
  it('names the generated type as the definition type in metadata.ts, and validates a Definition body with it', () => {
    const asDefinition = (s: RegistrySchema): RegistrySchema => {
      const withItem = withResourceItem(item())(s);
      return {
        ...withItem,
        properties: {
          ...withItem.properties,
          Definition: { $ref: '#/definitions/WidgetResource' },
        },
      };
    };
    const model = buildModel(loadFixture(asDefinition));
    const files = { ...emitAll(model, FIXTURE_API_NAMES), 'validators.ts': emitValidators(model) };
    expect(files['metadata.ts']).toContain(
      "    structName: 'WidgetResource',\n    primaryIdentifier:",
    );
    expect(files['metadata.ts']).toContain("    definitionType: 'WidgetResourceItem',\n  },");
    expect(files['validators.ts']).toContain(
      'const DEFINITION_VALIDATORS: Readonly<Record<string, ResourceValidator>> = {\n  Widget: (v, p, r) => validateWidgetResourceItem(v, p, r),\n};',
    );
    const g = loadGenerated(files, 'validators.ts');
    try {
      const v = g.mod as Record<string, (...a: unknown[]) => unknown>;
      expect(v.validateDefinitionBody!('Widget', { ResourceArn: 'arn:x' })).toEqual([]);
      expect(v.validateDefinitionBody!('Widget', { ResourceArn: 'arn:x', Extra: 1 })).toEqual([
        { path: '/Extra', message: 'unknown member "Extra" on WidgetResourceItem' },
      ]);
    } finally {
      fs.rmSync(g.dir, { recursive: true, force: true });
    }
  });

  // A resource shaped like AWS::QuickSight::Space, whose schema defines SpaceResource beside the SpaceResource root struct, goes
  // through the whole generator: the files type-check and the validators reach both structs.
  it('generates a resource whose schema holds a definition named like its root struct, end to end', () => {
    const schema: RegistrySchema = {
      typeName: 'AWS::QuickSight::Space',
      additionalProperties: false,
      primaryIdentifier: ['/properties/AwsAccountId', '/properties/SpaceId'],
      readOnlyProperties: ['/properties/Arn'],
      createOnlyProperties: ['/properties/AwsAccountId', '/properties/SpaceId'],
      required: ['AwsAccountId', 'SpaceId', 'Name'],
      definitions: {
        SpaceResource: {
          type: 'object',
          additionalProperties: false,
          description: 'A QuickSight resource attached to the space.',
          properties: {
            ResourceType: {
              type: 'string',
              enum: ['TOPIC', 'DASHBOARD', 'KNOWLEDGE_BASE', 'ACTION_CONNECTOR', 'DATA_SET'],
            },
            ResourceArn: { type: 'string' },
          },
          required: ['ResourceType', 'ResourceArn'],
        },
      },
      properties: {
        Arn: { type: 'string' },
        AwsAccountId: { type: 'string' },
        SpaceId: { type: 'string' },
        Name: { type: 'string', minLength: 1, maxLength: 128 },
        Resources: {
          type: 'array',
          items: { $ref: '#/definitions/SpaceResource' },
          description: 'A list of QuickSight resources attached to the space.',
        },
      },
    };
    const model = buildModel(
      loadDocuments(
        [{ short: 'Space', typeName: 'AWS::QuickSight::Space', schema }],
        { add: {}, patch: {} },
        [],
      ),
    );
    expect(() => checkCompliance(model)).not.toThrow();
    const files = { ...emitAll(model, EMPTY_API_NAMES), 'validators.ts': emitValidators(model) };
    expect(typecheck(files)).toEqual([]);
    expect(files['model.ts']).toContain('\nexport interface SpaceResource {\n');
    expect(files['model.ts']).toContain(
      '/**\n * A QuickSight resource attached to the space.\n *\n * @cloudformation SpaceResource\n */\nexport interface SpaceResourceItem {',
    );
    expect(files['model.ts']).toContain(
      '   * A list of QuickSight resources attached to the space.\n   */\n  readonly resources?: SpaceResourceItem[];',
    );
    expect(files['validators.ts']).toContain('export function validateSpaceResource(value');
    expect(files['validators.ts']).toContain('export function validateSpaceResourceItem(value');
    const g = loadGenerated(files, 'validators.ts');
    try {
      const v = g.mod as Record<string, (...a: unknown[]) => unknown>;
      const properties = (resources: unknown[]) => ({
        AwsAccountId: 'account-1',
        SpaceId: 's1',
        Name: 'Space one',
        Resources: resources,
      });
      expect(
        v.validateResourceProperties!(
          'Space',
          properties([{ ResourceArn: 'arn:x', ResourceType: 'TOPIC' }]),
        ),
      ).toEqual([]);
      expect(
        v.validateResourceProperties!('Space', properties([{ ResourceArn: 'arn:x' }])),
      ).toEqual([{ path: '/Resources/0', message: 'missing required member "ResourceType"' }]);
    } finally {
      fs.rmSync(g.dir, { recursive: true, force: true });
    }
  });
});
