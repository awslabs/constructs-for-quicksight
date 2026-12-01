// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { EMPTY_API_NAMES } from '../src/api-names';
import { emitAll } from '../src/emit';
import { buildModel, Model } from '../src/generate-model';
import { loadDocuments, LoadResult } from '../src/load';
import { memberName } from '../src/naming';
import { RegistrySchema, SchemaNode } from '../src/types';
import { emitValidators } from '../src/validate';
import { interfaceMembers } from './helpers/generated-source';
import { NO_OVERRIDES, reasonOf } from './helpers/oneof-refusal';
import { refusalOf } from './helpers/refusal';
import { loadGenerated } from './helpers/run-generated';

// The two oneOf shapes of a schema definition the generator maps, with no configuration, to the variant concept it already has; the
// committed pins stay as the registry writes them. Shape A, AWS::QuickSight::Agent's CustomPromptInput: an object with properties and
// a oneOf whose branches are each `{ required: [<member>] }` and together name every member. It is generated as that object without
// the oneOf, a variant. Shape B, AWS::QuickSight::ActionConnector's AuthenticationMetadata, AuthorizationCodeGrantCredentialsDetails
// and ClientCredentialsDetails: a definition that is only a oneOf (a description may sit beside it) of closed objects with one
// required member each. It is generated as one object that holds the branches' members: with one branch that member is required,
// with two or more the object is a variant. A definition oneOf of any other shape is refused, and the refusal names the two shapes;
// a oneOf anywhere but on a definition is still refused as an unsupported keyword.
// Each mapped definition is compared with a twin, the same members and descriptions written without a oneOf and without titles: a
// variant twin is listed the way variants.json lists the committed sixteen. A branch's title never reaches a member name or a doc,
// whether it differs from its member or the branch has none. A mapped variant is held to the variant rules a listed one is. A row
// marked (control) holds with or without the rule.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');
const GENERATED = path.resolve(PKG, '..', 'core', 'src', 'generated');

const ref = (name: string, description?: string): SchemaNode => ({
  $ref: `#/definitions/${name}`,
  ...(description === undefined ? {} : { description }),
});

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

/**
 * What a mapped definition carries and the rule keeps or drops: a description on a definition and on each member is kept (the member's
 * own node is kept as written), the title of a branch is dropped. The twins below say the same without a oneOf, so a loader that
 * lost a description, put a title into a doc or named a member from a title is a difference between a definition and its twin.
 */
const NOTE = {
  definition: 'Authentication metadata. Specify one method.',
  existing: 'A prompt that exists.',
  created: 'A prompt to create.',
  basic: 'Settings for basic authentication.',
  token: 'Settings for a token.',
  grant: 'Settings for the grant.',
};

/** The title of a branch that is no name of its member: it must reach no member name and no doc. */
const BASIC_TITLE = 'Sign in with a password';

/** Shape A, as Agent's CustomPromptInput is written; each member carries a description of its own. */
const PROMPT_INPUT: SchemaNode = {
  type: 'object',
  description: 'Custom prompt configuration. Specify either ExistingPrompt or NewPrompt.',
  additionalProperties: false,
  properties: {
    ExistingPrompt: ref('PromptProfile', NOTE.existing),
    NewPrompt: ref('PromptParameters', NOTE.created),
  },
  oneOf: [{ required: ['ExistingPrompt'] }, { required: ['NewPrompt'] }],
};

/**
 * A shape B branch, as ActionConnector writes each branch of AuthenticationMetadata: closed, one required member, titled as its member
 * unless `title` says otherwise; `null` writes no title, which the rule accepts as it accepts any title.
 */
const branch = (
  member: string,
  target: string,
  title: string | null = member,
  description?: string,
): SchemaNode => ({
  type: 'object',
  ...(title === null ? {} : { title }),
  properties: { [member]: ref(target, description) },
  required: [member],
  additionalProperties: false,
});

/**
 * Shape B with two branches, as AuthenticationMetadata is written (it has six): a description beside the oneOf, one branch whose title
 * is not its member and one with no title.
 */
const AUTH_METADATA: SchemaNode = {
  description: NOTE.definition,
  oneOf: [
    branch('BasicMetadata', 'BasicMetadata', BASIC_TITLE, NOTE.basic),
    branch('TokenMetadata', 'TokenMetadata', null, NOTE.token),
  ],
};

/** Shape B with one branch, as ClientCredentialsDetails is written. */
const GRANT: SchemaNode = {
  oneOf: [branch('GrantDetails', 'GrantDetails', 'GrantDetails', NOTE.grant)],
};

/**
 * The twins: the members each mapped definition holds, written without a oneOf. Nothing in a twin is shared with the definition it is
 * compared with, so a loader that rewrites a node in place changes the one and not the other.
 */
const TWINS: Record<string, SchemaNode> = {
  PromptInputTwin: {
    type: 'object',
    description: PROMPT_INPUT.description,
    additionalProperties: false,
    properties: structuredClone(PROMPT_INPUT.properties),
  },
  AuthMetadataTwin: {
    type: 'object',
    description: NOTE.definition,
    additionalProperties: false,
    properties: {
      BasicMetadata: ref('BasicMetadata', NOTE.basic),
      TokenMetadata: ref('TokenMetadata', NOTE.token),
    },
  },
  GrantTwin: {
    type: 'object',
    additionalProperties: false,
    properties: { GrantDetails: ref('GrantDetails', NOTE.grant) },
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

/** The definitions every mapping row loads: the three mapped ones, their twins, the leaves, and AuthConfig. */
function mappedDefinitions(): Record<string, SchemaNode> {
  const authConfig: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    properties: { AuthenticationMetadata: ref('AuthMetadata') },
    required: ['AuthenticationMetadata'],
  };
  return {
    ...LEAVES,
    ...TWINS,
    AuthConfig: authConfig,
    AuthMetadata: AUTH_METADATA,
    Grant: GRANT,
    PromptInput: PROMPT_INPUT,
  };
}

/** The definitions as the fixtures write them, cloned when this file loads: before any run has read them. */
const PRISTINE = structuredClone(mappedDefinitions());

/** The run every mapping row builds. */
function mapped(): Model {
  return buildModel(load(mappedDefinitions(), { Prompt: ref('PromptInput') }, VARIANT_TWINS));
}

/**
 * What the model says of a struct: whether it is a variant, its doc and its members with each member's doc, or undefined when there is
 * no such struct. The docs are part of it because a description is what the rule keeps and a title is what it drops.
 */
function shape(model: Model, name: string) {
  const s = model.structs.find((x) => x.name === name);
  if (s === undefined) return undefined;
  return {
    variant: s.variant,
    listed: model.variants.includes(name),
    doc: s.doc,
    members: s.members.map((m) => [m.name, m.required, m.type, m.doc]),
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
      doc: undefined,
      members: [['grantDetails', true, { kind: 'struct', name: 'GrantDetails' }, NOTE.grant]],
    });
  });

  it('names a member by the member and keeps its description, whatever title its branch has or lacks', () => {
    // BasicMetadata's branch is titled otherwise and TokenMetadata's has no title: a title reaches no member name and no doc.
    const auth = shape(model, 'AuthMetadata');
    expect(auth?.doc).toBe(NOTE.definition);
    expect(auth?.members.map(([name, , , doc]) => [name, doc])).toEqual([
      ['basicMetadata', NOTE.basic],
      ['tokenMetadata', NOTE.token],
    ]);
    expect(JSON.stringify(auth)).not.toContain(BASIC_TITLE);
    // Shape A keeps the description of each member beside the definition's own.
    expect(shape(model, 'PromptInput')?.members.map(([name, , , doc]) => [name, doc])).toEqual([
      ['existingPrompt', NOTE.existing],
      ['newPrompt', NOTE.created],
    ]);
  });

  it('leaves the definitions it is given as they were', () => {
    // PRISTINE was cloned when the file loaded, before any run read the fixtures, so a node rewritten in place by an earlier run is a difference.
    const definitions = mappedDefinitions();
    load(definitions, { Prompt: ref('PromptInput') }, VARIANT_TWINS);
    expect(definitions).toEqual(PRISTINE);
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
  });

  it('refuses no member set and two members set, and admits one: exactly one, which is what a oneOf is and an anyOf is not', () => {
    // The twin is emitted by the same emitter, so a variant check that only asked for at least one would give the twin the same
    // verdicts: the verdict on two members is asserted on its own.
    const one = { ExistingPrompt: { ProfileId: 'p' } };
    const both = { ExistingPrompt: { ProfileId: 'p' }, NewPrompt: { Tone: 't' } };
    expect(verdicts('PromptInput', [{}])[0]).toHaveLength(1);
    expect(verdicts('PromptInput', [both])[0]).toHaveLength(1);
    expect(verdicts('PromptInput', [one])[0]).toEqual([]);
    expect(verdicts('AuthMetadata', [{}])[0]).toHaveLength(1);
    expect(verdicts('AuthMetadata', [{ BasicMetadata: {}, TokenMetadata: {} }])[0]).toHaveLength(1);
    expect(verdicts('AuthMetadata', [{ BasicMetadata: {} }])[0]).toEqual([]);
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
  // The reason each is refused for is the one oneof-reason-order.test.ts pins for that difference: a refusal that names the definition and
  // the two shapes but gives another reason, or none, is not the refusal the row is named for. The definitions a row refers to are
  // loaded beside it (LEAVES), so it is refused for its oneOf whatever order the loader makes its refusals in.
  it.each<[string, SchemaNode, string]>([
    [
      'shape A with a required list of its own',
      { ...PROMPT_INPUT, required: ['ExistingPrompt'] },
      'has a top-level required',
    ],
    ['shape A whose branches leave a member out', withNotes, 'names "Notes" in no branch'],
    [
      'shape A with a branch that requires two members',
      {
        ...withNotes,
        oneOf: [{ required: ['ExistingPrompt', 'Notes'] }, { required: ['NewPrompt'] }],
      },
      'has a branch with 2 members',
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
      'has a branch with keyword "description"',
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
      'has a branch with 2 members',
    ],
    [
      'shape B with a branch whose member is not required',
      {
        oneOf: [
          { ...branch('BasicMetadata', 'BasicMetadata'), required: [] },
          branch('TokenMetadata', 'TokenMetadata'),
        ],
      },
      'has a branch whose member is not required',
    ],
    [
      'shape B with a branch that is not closed',
      { oneOf: [open, branch('TokenMetadata', 'TokenMetadata')] },
      'has a branch that is not closed (additionalProperties is not false)',
    ],
    [
      'shape B with a branch that is not an object',
      { oneOf: [{ type: 'string' }, branch('TokenMetadata', 'TokenMetadata')] },
      'has a branch that is not an object',
    ],
    [
      'shape B with a keyword other than a description beside the oneOf',
      {
        type: 'object',
        oneOf: [branch('BasicMetadata', 'BasicMetadata'), branch('TokenMetadata', 'TokenMetadata')],
      },
      'has keyword "type" beside the oneOf',
    ],
    // A member that two branches name matches both of them when it is set, so the oneOf rejects every input that sets it, and the
    // variant a mapped definition becomes would admit that input: the shapes are refused, so no variant admits more than its schema.
    [
      'shape A with a member that two of three branches name',
      {
        ...PROMPT_INPUT,
        oneOf: [
          { required: ['ExistingPrompt'] },
          { required: ['ExistingPrompt'] },
          { required: ['NewPrompt'] },
        ],
      },
      'names "ExistingPrompt" in two branches',
    ],
    [
      'shape B with a member that two branches name, a different $ref under each',
      {
        oneOf: [branch('BasicMetadata', 'BasicMetadata'), branch('BasicMetadata', 'TokenMetadata')],
      },
      'names "BasicMetadata" in two branches',
    ],
    [
      'shape A with one member and one branch, which is a struct with a required member and not a variant',
      {
        type: 'object',
        additionalProperties: false,
        properties: { ExistingPrompt: ref('PromptProfile', NOTE.existing) },
        oneOf: [{ required: ['ExistingPrompt'] }],
      },
      'has fewer than two members',
    ],
    // The description of a member stays on the member's node, where shape B keeps it; a branch carries none of its own.
    [
      'shape B with a branch that holds a description of its own',
      {
        oneOf: [
          { ...branch('BasicMetadata', 'BasicMetadata'), description: NOTE.basic },
          branch('TokenMetadata', 'TokenMetadata'),
        ],
      },
      'has a branch with keyword "description"',
    ],
    [
      'a oneOf of scalar branches',
      { oneOf: [{ type: 'string' }, { type: 'number' }] },
      'has a branch that is not an object',
    ],
  ])(
    'refuses a definition oneOf in %s, naming the definition, the two shapes a oneOf may take and the reason',
    (_shape, odd, reason) => {
      expect(reasonOf(odd, LEAVES)).toBe(reason);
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

  it('names the resource whose schema holds the definition when several schemas share its name', () => {
    // Odd is a plain object in Gadget and a oneOf of neither shape in Gizmo: the reader must be told which document to fix.
    const plain = { type: 'object', additionalProperties: false, properties: { A: leaf('A') } };
    const odd: SchemaNode = { ...PROMPT_INPUT, required: ['ExistingPrompt'] };
    const resource = (short: string, definition: SchemaNode) => {
      const schema = gadget({ ...LEAVES, Odd: definition });
      const typeName = `AWS::QuickSight::${short}`;
      return { short, typeName, schema: { ...schema, typeName } };
    };
    const message = refusalOf(() =>
      loadDocuments(
        [resource('Gadget', plain as SchemaNode), resource('Gizmo', odd)],
        NO_OVERRIDES,
        [],
      ),
    );
    expect(message).toContain('definition "Odd" in Gizmo: oneOf is supported in two shapes only');
    expect(message).not.toContain('in Gadget');
  });
});

describe('a mapped definition that is generated as a variant is held to the variant rules', () => {
  // A variant holds members that are each a bare $ref or a typed scalar, none with a default. The loader judges every variant that way:
  // one variants.json lists, one that describes itself as a variant, and one a oneOf is mapped to, which it judges after the mapping
  // (load.ts, "its oneOf is read as a variant"). So a member the rule refuses is refused in a mapped definition as in a listed one.
  // Shape B with one branch is a struct, not a variant, and holds any member.
  const shapeA = (members: Record<string, SchemaNode>): SchemaNode => ({
    type: 'object',
    additionalProperties: false,
    properties: members,
    oneOf: Object.keys(members).map((member) => ({ required: [member] })),
  });
  const url: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    properties: { Url: { type: 'string' } },
  };
  /** A shape B branch whose one member is `node`, titled as the member. */
  const holding = (member: string, node: SchemaNode): SchemaNode => ({
    type: 'object',
    title: member,
    properties: { [member]: node },
    required: [member],
    additionalProperties: false,
  });
  const refusal = (member: string, keyword: string): string =>
    `definition "Odd": its oneOf is read as a variant, but it has a member that is neither a $ref nor a scalar: "${member}" (keyword "${keyword}")`;

  it.each<[string, SchemaNode, string]>([
    [
      'shape A with a default on a typed member',
      shapeA({ One: { type: 'string', default: 'x' }, Two: { type: 'string' } }),
      refusal('One', 'default'),
    ],
    [
      'shape A with a default on a $ref member',
      shapeA({ One: { ...ref('PromptProfile'), default: {} }, Two: ref('PromptParameters') }),
      refusal('One', 'default'),
    ],
    [
      'shape B with two branches, one holding an inline object',
      { oneOf: [holding('One', url), branch('Two', 'PromptParameters')] },
      refusal('One', 'type'),
    ],
    [
      'shape B with two branches, one holding an array of inline objects',
      { oneOf: [holding('One', { type: 'array', items: url }), branch('Two', 'PromptParameters')] },
      refusal('One', 'items.type'),
    ],
  ])('refuses %s, naming the member and the keyword', (_shape, odd, message) => {
    expect(refusalOf(() => load({ ...LEAVES, Odd: odd }))).toBe(message);
  });

  it.each<[string, SchemaNode]>([
    [
      'shape A with a typed scalar and a $ref',
      shapeA({ One: { type: 'string' }, Two: ref('PromptParameters') }),
    ],
    [
      'shape B with two branches, a $ref and a number',
      { oneOf: [branch('One', 'PromptProfile'), holding('Two', { type: 'number' })] },
    ],
    [
      'shape B with one branch holding an inline object, a struct and not a variant',
      { oneOf: [holding('One', url)] },
    ],
  ])('loads %s (control)', (_shape, odd) => {
    expect(refusalOf(() => load({ ...LEAVES, Odd: odd }))).toBe('');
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

/** The members a definition's oneOf names, by the registry's spelling: shape A's own properties, or the one member of each branch of shape B. */
function membersNamedBy(node: SchemaNode): string[] {
  if (node.properties !== undefined) return Object.keys(node.properties);
  return (node.oneOf ?? []).flatMap((one) => Object.keys(one.properties ?? {}));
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

  it('generates each mapped definition as the rule says: the members the registry names, as a variant or as a struct whose one member is required', () => {
    const schema = JSON.parse(fs.readFileSync(path.join(SCHEMAS, file), 'utf8')) as RegistrySchema;
    const variants = variantTypes(fs.readFileSync(path.join(GENERATED, 'names.ts'), 'utf8'));
    const model = interfaceMembers(fs.readFileSync(path.join(GENERATED, 'model.ts'), 'utf8'));
    for (const [name, variant] of definitions) {
      const members = model.get(name);
      expect([name, members !== undefined, variants.includes(name)]).toEqual([name, true, variant]);
      // The members are the ones the registry's oneOf names, as the model spells them, not a count of them: a count would pass a
      // definition that lost four of its six branches. A variant holds none of them required, the one-branch struct holds its one.
      const named = membersNamedBy(schema.definitions[name]!).map(memberName);
      expect([name, named.length >= (variant ? 2 : 1)]).toEqual([name, true]);
      expect([name, (members ?? []).map(([member]) => member).sort()]).toEqual([
        name,
        [...named].sort(),
      ]);
      expect([name, (members ?? []).every(([, , required]) => required === !variant)]).toEqual([
        name,
        true,
      ]);
    }
  });
});
