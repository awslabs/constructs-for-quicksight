// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { EMPTY_API_NAMES } from '../src/api-names';
import { buildModel } from '../src/generate-model';
import { emitAll, HEADER, tsType } from '../src/emit';
import { RegistrySchema, SchemaNode } from '../src/types';
import { FIXTURE_API_NAMES, loadFixture } from './fixtures/load-fixture';
import { typecheck } from './helpers/typecheck';

const files = () => emitAll(buildModel(loadFixture()), FIXTURE_API_NAMES);

describe('tsType', () => {
  it('maps every TypeRef kind', () => {
    expect(tsType({ kind: 'string' })).toBe('string');
    expect(tsType({ kind: 'number', integer: true })).toBe('number');
    expect(tsType({ kind: 'boolean' })).toBe('boolean');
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

  it('emits no any', () => {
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
    const planted = {
      ...m,
      structs: m.structs.map((s) =>
        s.name === 'Label'
          ? { ...s, constraintVariants: { Text: { Widget: { pattern: "^it's$", maxLength: 4 } } } }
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
