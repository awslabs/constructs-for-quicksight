// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { EMPTY_API_NAMES } from '../src/api-names';
import { emitAll } from '../src/emit';
import { buildModel, Model } from '../src/generate-model';
import { loadDocuments, LoadResult, Overrides } from '../src/load';
import { RegistrySchema, SchemaNode } from '../src/types';
import { emitValidators } from '../src/validate';
import { loadGenerated } from './helpers/run-generated';

// The two oneOf shapes of a schema definition the generator maps, with no configuration, to the variant concept it already has; the
// committed pins stay as the registry writes them. Shape A, AWS::QuickSight::Agent's CustomPromptInput: an object with properties and
// a oneOf whose branches are each `{ required: [<member>] }` and together name every member. It is generated as that object without
// the oneOf, a variant. Shape B, AWS::QuickSight::ActionConnector's AuthenticationMetadata, AuthorizationCodeGrantCredentialsDetails
// and ClientCredentialsDetails: a definition that is only a oneOf (a description may sit beside it) of closed objects with one
// required member each. It is generated as one object that holds the branches' members: with one branch that member is required,
// with two or more the object is a variant. A definition oneOf of any other shape is refused, and the refusal names the two shapes;
// a oneOf anywhere but on a definition is still refused as an unsupported keyword.
// Each mapped definition is compared with a twin, the same members written without a oneOf: a variant twin is listed the way
// variants.json lists the committed sixteen. A row marked (control) holds with or without the rule.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');
const GENERATED = path.resolve(PKG, '..', 'core', 'src', 'generated');

const NO_OVERRIDES: Overrides = { add: {}, patch: {} };

const ref = (name: string): SchemaNode => ({ $ref: `#/definitions/${name}` });

/** A closed object with one optional string member: what each branch of the fixtures refers to. */
const leaf = (member: string): SchemaNode => ({
  type: 'object',
  additionalProperties: false,
  properties: { [member]: { type: 'string' } },
});

const LEAVES: Record<string, SchemaNode> = {
  PromptProfile: leaf('ProfileId'),
  PromptParameters: leaf('Tone'),
  BasicMetadata: leaf('BaseUrl'),
  TokenMetadata: leaf('TokenUrl'),
  GrantDetails: leaf('RedirectUrl'),
};

/** Shape A, as Agent's CustomPromptInput is written. */
const PROMPT_INPUT: SchemaNode = {
  type: 'object',
  description: 'Custom prompt configuration. Specify either ExistingPrompt or NewPrompt.',
  additionalProperties: false,
  properties: { ExistingPrompt: ref('PromptProfile'), NewPrompt: ref('PromptParameters') },
  oneOf: [{ required: ['ExistingPrompt'] }, { required: ['NewPrompt'] }],
};

/** A shape B branch, as ActionConnector writes each branch of AuthenticationMetadata: closed, titled, one required member. */
const branch = (member: string, target: string): SchemaNode => ({
  type: 'object',
  title: member,
  properties: { [member]: ref(target) },
  required: [member],
  additionalProperties: false,
});

/** Shape B with two branches, as AuthenticationMetadata is written (it has six). */
const AUTH_METADATA: SchemaNode = {
  oneOf: [branch('BasicMetadata', 'BasicMetadata'), branch('TokenMetadata', 'TokenMetadata')],
};

/** Shape B with one branch, as ClientCredentialsDetails is written. */
const GRANT: SchemaNode = { oneOf: [branch('GrantDetails', 'GrantDetails')] };

/** The twins: the members each mapped definition holds, written without a oneOf. */
const TWINS: Record<string, SchemaNode> = {
  PromptInputTwin: {
    type: 'object',
    description: PROMPT_INPUT.description,
    additionalProperties: false,
    properties: PROMPT_INPUT.properties,
  },
  AuthMetadataTwin: {
    type: 'object',
    additionalProperties: false,
    properties: { BasicMetadata: ref('BasicMetadata'), TokenMetadata: ref('TokenMetadata') },
  },
  GrantTwin: {
    type: 'object',
    additionalProperties: false,
    properties: { GrantDetails: ref('GrantDetails') },
    required: ['GrantDetails'],
  },
};

/** The twins that are variants: listed, as variants.json lists the committed sixteen. */
const VARIANT_TWINS = ['AuthMetadataTwin', 'PromptInputTwin'];

/**
 * A one-resource document, AWS::QuickSight::Gadget, holding `definitions`. AuthConfig refers to AuthMetadata the way ActionConnector's
 * AuthConfig refers to AuthenticationMetadata, and sorts before it, so a run that cannot map the oneOf refuses at that reference.
 */
function gadget(
  definitions: Record<string, SchemaNode>,
  properties: Record<string, SchemaNode> = {},
): RegistrySchema {
  return {
    typeName: 'AWS::QuickSight::Gadget',
    description: 'A resource for the oneOf rows.',
    additionalProperties: false,
    primaryIdentifier: ['/properties/GadgetId'],
    properties: { GadgetId: { type: 'string' }, ...properties },
    definitions,
  };
}

function load(
  definitions: Record<string, SchemaNode>,
  properties: Record<string, SchemaNode> = {},
  variants: string[] = [],
): LoadResult {
  const schema = gadget(definitions, properties);
  return loadDocuments(
    [{ short: 'Gadget', typeName: schema.typeName, schema }],
    NO_OVERRIDES,
    variants,
  );
}

/** The run every mapping row builds: the three mapped definitions, their twins, the leaves, and AuthConfig. */
function mapped(): Model {
  const authConfig: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    properties: { AuthenticationMetadata: ref('AuthMetadata') },
    required: ['AuthenticationMetadata'],
  };
  return buildModel(
    load(
      {
        ...LEAVES,
        ...TWINS,
        AuthConfig: authConfig,
        AuthMetadata: AUTH_METADATA,
        Grant: GRANT,
        PromptInput: PROMPT_INPUT,
      },
      { Prompt: ref('PromptInput') },
      VARIANT_TWINS,
    ),
  );
}

/** What the model says of a struct: whether it is a variant and its members, or undefined when there is no such struct. */
function shape(model: Model, name: string) {
  const s = model.structs.find((x) => x.name === name);
  if (s === undefined) return undefined;
  return {
    variant: s.variant,
    listed: model.variants.includes(name),
    members: s.members.map((m) => [m.name, m.required, m.type]),
  };
}

type Violation = { path: string; message: string };
type Validators = Record<string, (...a: unknown[]) => Violation[]>;

/** The generated validators of `model`, loaded; the caller removes `dir`. */
function validatorsOf(model: Model): { dir: string; v: Validators } {
  const files = {
    'names.ts': emitAll(model, EMPTY_API_NAMES)['names.ts'],
    'validators.ts': emitValidators(model),
  };
  const g = loadGenerated(files, 'validators.ts');
  return { dir: g.dir, v: g.mod as Validators };
}

/** The message of what `run` throws, or an empty string when it returns. */
function refusalOf(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return '';
}

describe('a definition oneOf of one of the two mapped shapes', () => {
  let model: Model;
  let dir: string;
  let v: Validators;
  beforeAll(() => {
    model = mapped();
    ({ dir, v } = validatorsOf(model));
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /**
   * What `name`'s validator says of each input, with the struct's own name written as T, so two validators compare. The name is
   * replaced as a whole word: Grant is also the start of the member GrantDetails, which the twin's message names the same way.
   */
  const verdicts = (name: string, inputs: readonly unknown[]) =>
    inputs.map((input) =>
      v[`validate${name}`]!(input).map((x) => ({
        path: x.path,
        message: x.message.replace(new RegExp(`\\b${name}\\b`, 'g'), 'T'),
      })),
    );

  it.each([
    ['shape A', 'PromptInput', 'PromptInputTwin'],
    ['shape B with two branches', 'AuthMetadata', 'AuthMetadataTwin'],
    ['shape B with one branch', 'Grant', 'GrantTwin'],
  ])('generates %s as its twin', (_shape, name, twin) => {
    expect(shape(model, name)).toEqual(shape(model, twin));
  });

  it('generates shape A and shape B with two or more branches as variants, and shape B with one branch as a struct whose one member is required', () => {
    expect(shape(model, 'PromptInput')).toMatchObject({ variant: true, listed: true });
    expect(shape(model, 'AuthMetadata')).toMatchObject({ variant: true, listed: true });
    expect(shape(model, 'Grant')).toEqual({
      variant: false,
      listed: false,
      members: [['grantDetails', true, { kind: 'struct', name: 'GrantDetails' }]],
    });
  });

  it('validates a mapped definition as it validates its twin', () => {
    const one = { ExistingPrompt: { ProfileId: 'p' } };
    const both = { ExistingPrompt: { ProfileId: 'p' }, NewPrompt: { Tone: 't' } };
    const prompts = [{}, one, both, { NewPrompt: { Tone: 't' } }, { Other: 1 }];
    expect(verdicts('PromptInput', prompts)).toEqual(verdicts('PromptInputTwin', prompts));
    const auths = [{}, { BasicMetadata: {} }, { BasicMetadata: {}, TokenMetadata: {} }];
    expect(verdicts('AuthMetadata', auths)).toEqual(verdicts('AuthMetadataTwin', auths));
    const grants = [{}, { GrantDetails: { RedirectUrl: 'r' } }];
    expect(verdicts('Grant', grants)).toEqual(verdicts('GrantTwin', grants));
    // The variant check is in play: no member set is a violation, as it is for the committed variants.
    expect(verdicts('PromptInput', [{}])[0]).toHaveLength(1);
  });

  it('refers to a mapped definition from a $ref like any struct', () => {
    const member = (struct: string, name: string) =>
      model.structs.find((s) => s.name === struct)?.members.find((m) => m.name === name);
    expect(member('AuthConfig', 'authenticationMetadata')).toMatchObject({
      required: true,
      type: { kind: 'struct', name: 'AuthMetadata' },
    });
    expect(member('GadgetResource', 'prompt')?.type).toEqual({
      kind: 'struct',
      name: 'PromptInput',
    });
  });
});

describe('a oneOf of any other shape is refused', () => {
  const withNotes: SchemaNode = {
    ...PROMPT_INPUT,
    properties: { ...PROMPT_INPUT.properties, Notes: { type: 'string' } },
  };
  const open: SchemaNode = {
    type: 'object',
    title: 'BasicMetadata',
    properties: { BasicMetadata: ref('BasicMetadata') },
    required: ['BasicMetadata'],
  };
  it.each([
    ['shape A with a required list of its own', { ...PROMPT_INPUT, required: ['ExistingPrompt'] }],
    ['shape A whose branches leave a member out', withNotes],
    [
      'shape A with a branch that requires two members',
      {
        ...withNotes,
        oneOf: [{ required: ['ExistingPrompt', 'Notes'] }, { required: ['NewPrompt'] }],
      },
    ],
    [
      'shape A with a branch that holds more than a required list',
      {
        ...PROMPT_INPUT,
        oneOf: [
          { required: ['ExistingPrompt'], description: 'Existing' },
          { required: ['NewPrompt'] },
        ],
      },
    ],
    [
      'shape B with a branch of two members',
      {
        oneOf: [
          {
            ...branch('BasicMetadata', 'BasicMetadata'),
            properties: {
              BasicMetadata: ref('BasicMetadata'),
              TokenMetadata: ref('TokenMetadata'),
            },
          },
          branch('TokenMetadata', 'TokenMetadata'),
        ],
      },
    ],
    [
      'shape B with a branch whose member is not required',
      {
        oneOf: [
          { ...branch('BasicMetadata', 'BasicMetadata'), required: [] },
          branch('TokenMetadata', 'TokenMetadata'),
        ],
      },
    ],
    [
      'shape B with a branch that is not closed',
      { oneOf: [open, branch('TokenMetadata', 'TokenMetadata')] },
    ],
    [
      'shape B with a branch that is not an object',
      { oneOf: [{ type: 'string' }, branch('TokenMetadata', 'TokenMetadata')] },
    ],
    [
      'shape B with a keyword other than a description beside the oneOf',
      {
        type: 'object',
        oneOf: [branch('BasicMetadata', 'BasicMetadata'), branch('TokenMetadata', 'TokenMetadata')],
      },
    ],
    ['a oneOf of scalar branches', { oneOf: [{ type: 'string' }, { type: 'number' }] }],
  ])(
    'refuses a definition oneOf in %s, naming the definition and the two shapes a oneOf may take',
    (_shape, odd) => {
      const message = refusalOf(() => buildModel(load({ ...LEAVES, Odd: odd as SchemaNode })));
      expect(message).toMatch(/\bOdd\b/);
      expect(message).toContain('oneOf');
      expect(message).toMatch(/\bshapes?\b/i);
    },
  );

  it.each([
    [
      'a member',
      { Pick: { oneOf: [ref('PromptProfile'), ref('PromptParameters')] } },
      'GadgetResource.Pick',
    ],
    [
      'array items',
      {
        Picks: { type: 'array', items: { oneOf: [ref('PromptProfile'), ref('PromptParameters')] } },
      },
      'GadgetResource.Picks',
    ],
    [
      'a map value',
      {
        ByName: {
          type: 'object',
          additionalProperties: false,
          patternProperties: {
            '^[a-z]+$': { oneOf: [ref('PromptProfile'), ref('PromptParameters')] },
          },
        },
      },
      'GadgetResource.ByName',
    ],
  ])('refuses a oneOf on %s, naming where it is (control)', (_where, properties, at) => {
    const message = refusalOf(() =>
      buildModel(load(LEAVES, properties as Record<string, SchemaNode>)),
    );
    expect(message).toContain(at);
    expect(message).toContain('oneOf');
  });

  it('refuses a oneOf on the resource root, naming the resource (control)', () => {
    const schema = { ...gadget(LEAVES), oneOf: [{ required: ['GadgetId'] }] } as RegistrySchema;
    const message = refusalOf(() =>
      buildModel(
        loadDocuments([{ short: 'Gadget', typeName: schema.typeName, schema }], NO_OVERRIDES, []),
      ),
    );
    expect(message).toContain('Gadget');
    expect(message).toContain('oneOf');
  });
});

/** The definitions of the committed pins the rule maps, by pin, and whether each is generated as a variant. */
const COMMITTED: readonly (readonly [string, string, readonly (readonly [string, boolean])[]])[] = [
  ['Agent', 'aws-quicksight-agent.json', [['CustomPromptInput', true]]],
  [
    'ActionConnector',
    'aws-quicksight-actionconnector.json',
    [
      ['AuthenticationMetadata', true],
      ['AuthorizationCodeGrantCredentialsDetails', false],
      ['ClientCredentialsDetails', false],
    ],
  ],
];

/** The names a generated names.ts lists in VARIANT_TYPES. */
function variantTypes(text: string): string[] {
  const file = ts.createSourceFile('names.ts', text, ts.ScriptTarget.ES2022, true);
  for (const node of file.statements) {
    if (!ts.isVariableStatement(node)) continue;
    for (const d of node.declarationList.declarations) {
      if (d.name.getText(file) !== 'VARIANT_TYPES' || d.initializer === undefined) continue;
      if (!ts.isArrayLiteralExpression(d.initializer)) continue;
      return d.initializer.elements.filter(ts.isStringLiteral).map((e) => e.text);
    }
  }
  return [];
}

/** interface name -> [camelCase member, its type, required], as a generated model.ts writes them. */
function interfaceMembers(text: string): Map<string, [string, string, boolean][]> {
  const file = ts.createSourceFile('model.ts', text, ts.ScriptTarget.ES2022, true);
  const out = new Map<string, [string, string, boolean][]>();
  for (const node of file.statements) {
    if (!ts.isInterfaceDeclaration(node)) continue;
    out.set(
      node.name.text,
      node.members
        .filter(ts.isPropertySignature)
        .map((m): [string, string, boolean] => [
          m.name.getText(file),
          m.type?.getText(file) ?? '',
          m.questionToken === undefined,
        ]),
    );
  }
  return out;
}

describe.each(COMMITTED)('the committed %s pin and model', (_short, file, definitions) => {
  it('keeps the oneOf the registry writes, and maps it with no overrides.json or variants.json entry', () => {
    const pin = path.join(SCHEMAS, file);
    expect([file, fs.existsSync(pin)]).toEqual([file, true]);
    const schema = JSON.parse(fs.readFileSync(pin, 'utf8')) as RegistrySchema;
    const overrides = JSON.parse(fs.readFileSync(path.join(PKG, 'overrides.json'), 'utf8')) as {
      add?: Record<string, unknown>;
      patch?: Record<string, unknown>;
    };
    const listed = (
      JSON.parse(fs.readFileSync(path.join(PKG, 'variants.json'), 'utf8')) as { variants: string[] }
    ).variants;
    for (const [name] of definitions) {
      // The name rides along, so a failure names the definition.
      expect([name, Array.isArray(schema.definitions[name]?.oneOf)]).toEqual([name, true]);
      expect([name, listed.includes(name)]).toEqual([name, false]);
      expect([name, Object.keys(overrides.add ?? {}).includes(name)]).toEqual([name, false]);
      expect([name, Object.keys(overrides.patch ?? {}).includes(name)]).toEqual([name, false]);
    }
  });

  it('generates each mapped definition as the rule says: a variant, or a struct whose one member is required', () => {
    const variants = variantTypes(fs.readFileSync(path.join(GENERATED, 'names.ts'), 'utf8'));
    const model = interfaceMembers(fs.readFileSync(path.join(GENERATED, 'model.ts'), 'utf8'));
    for (const [name, variant] of definitions) {
      const members = model.get(name);
      expect([name, members !== undefined, variants.includes(name)]).toEqual([name, true, variant]);
      // A variant holds two or more members, none required; the one-branch struct holds one, required.
      const required = (members ?? []).map(([, , r]) => r);
      expect([name, variant ? required.length >= 2 : required.length === 1]).toEqual([name, true]);
      expect([name, required.every((r) => r === !variant)]).toEqual([name, true]);
    }
  });
});
