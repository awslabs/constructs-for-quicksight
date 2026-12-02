// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ApiNames,
  ApiShapeTables,
  applyApiShape,
  applyApiShapeFromTables,
  buildApiResourceRoots,
  buildApiShapeWalk,
  buildJsonDocumentTables,
  EMPTY_API_NAMES,
} from '../src/api-names';
import { checkCompliance, complianceViolations } from '../src/compliance';
import { emitAll, emitNames } from '../src/emit';
import { measuredLine } from '../src/generate';
import { buildModel, Model } from '../src/generate-model';
import { loadDocuments, LoadResult, mergeDefinition } from '../src/load';
import { RegistrySchema, SchemaNode } from '../src/types';
import { emitValidators } from '../src/validate';
import { documentTablesOfEmitted, tablesOfEmitted } from './helpers/emitted-tables';
import { flowSchema } from './helpers/flow-schema';
import { bounded, listedBelowMember, unlisted } from './helpers/json-document-messages';
import { listFreeForm } from './helpers/json-members';
import { refusalOf } from './helpers/refusal';
import { loadGenerated } from './helpers/run-generated';
import { loadCommitted } from './helpers/tag-values';
import { typecheck } from './helpers/typecheck';

// The JSON-document kind. A member with no type in its schema is a JSON document when overrides.json `json` lists its path
// (AWS::QuickSight::Flow writes FlowDefinition as `{}`): it is generated as `any`, passed through the request transforms verbatim
// and read for null at any depth and for nothing else (the null rows below; a document a definition requires, the bounds two
// schemas dispute and the model shapes that are refused are the rows of json-document-refusals.test.ts). An untyped member that
// no entry lists refuses with `<path>: no type or $ref` and the entry to add; a listed member refuses when its node carries a
// keyword other than a description, and a listed path that names no untyped member refuses after the build. `{}` that is not a
// member (array items, a map value, a whole definition) refuses whether or not a path is listed, and a listed path says that no
// entry can make it a document. The rows marked (control) check a premise the other rows rest on. Where a row does not say
// otherwise, the list is every member written `{}` (listFreeForm).

/**
 * The sentence the doc block of a JSON-document member carries in model.ts. It states the member's own contract and names no writer
 * and no function (a free function is no part of the jsii type system, so the other languages have no such name), because the
 * writers differ and one doc serves every document. It is one sentence, so that jsii reads it whole as the summary a property table
 * shows.
 */
const DOC_SENTENCE =
  'A JSON document: a null anywhere in it is refused, and nothing else in it is validated.';

/**
 * jsii's own split of a doc comment into the summary and the remarks. `lib/docs` is not in the `exports` of jsii's package.json, so
 * the file is read by absolute path, as reserved-words.test.ts reads the reserved words.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { splitSummary } = require(
  path.join(path.dirname(require.resolve('jsii/package.json')), 'lib', 'docs.js'),
) as { splitSummary: (docBlock: string | undefined) => [string | undefined, string | undefined] };

/** The one README sentence that names the kind. */
const README_SENTENCE =
  'A member that `overrides.json` lists under `json`, and whose schema node has no type, is the JSON-document kind: `any` in `model.ts`, passed through verbatim to `cli-input.json`, and checked for null at any depth.';

/** The README sentences that say where the documents are and what reads that, the line breaks folded. */
const TABLES_SENTENCE =
  '`names.ts` says where the documents are, because the types that say so are erased at runtime: `JSON_DOCUMENT_MEMBERS` lists, per struct, the CloudFormation names of its JSON-document members, and `JSON_DOCUMENT_WALK` has the shape of `API_SHAPE_WALK` for the structs that hold one or reach one through struct, array and map members.';
const WRITER_SENTENCE =
  "The writers that respell the keys of a request body (`toApiBody` in `@cfq/core`) and of a template (`toCfnJson`) walk from the resource's root struct along those edges and write each document as it was given: the keys of a document are its own and no member's name, so none is respelled, a `null` in it is kept for the validators to refuse, and a value that is not plain JSON (a function, a symbol, a bigint, a number that is not finite, an undefined array entry, a `Date`, a `Map`, a class instance or a cycle) is refused with its path.";

/** The README sentence that says what the writers that do not walk to the documents do, and what a construct has to prove. */
const UNWALKED_WRITERS_SENTENCE =
  'A conversion that starts from no resource (`toApiJson` alone) knows no struct and respells a document like any other value, and so does a template or a request body that a construct builds with `toApiJson` and `applyApiShape`, which do not walk to the documents: a test in `@cfq/core` fails when the tables lead from the root of a resource that has a construct and the construct is not proven, and a construct for a resource that holds a document has to prove that both its template and its request body keep the document as it was given.';

const VARIANT_SENTENCE =
  '<p>This is a variant type structure. For this structure to be valid, only one of the attributes can be non-null.</p>';

type Violation = { path: string; message: string };
type Validators = Record<string, (...a: unknown[]) => Violation[]>;

/**
 * The four members `positions` writes `free`: the path overrides.json `json` names each by, the struct that holds it in the model
 * and its CloudFormation name.
 */
const POSITIONS: [string, string, string][] = [
  ['FlowResource.FlowDefinition', 'FlowResource', 'FlowDefinition'],
  ['FlowResource.Notes', 'FlowResource', 'Notes'],
  ['FlowResource.Settings.Extra', 'Settings', 'Extra'],
  ['FlowStep.Payload', 'FlowStep', 'Payload'],
];
const POSITION_KEYS = POSITIONS.map(([key]) => key);

/**
 * The Flow root with `free` at every member position: FlowDefinition (required), Notes (optional), a member of the FlowStep
 * definition the Steps array references, and a member of the inline Settings object. With a string for `free`, the same model has
 * no JSON-document member.
 */
function positions(free: SchemaNode = {}): RegistrySchema {
  return flowSchema(
    {
      FlowDefinition: free,
      Notes: free,
      Steps: { type: 'array', items: { $ref: '#/definitions/FlowStep' } },
      Settings: { type: 'object', additionalProperties: false, properties: { Extra: free } },
    },
    {
      FlowStep: {
        type: 'object',
        additionalProperties: false,
        required: ['Name'],
        properties: { Name: { type: 'string' }, Payload: free },
      },
    },
  );
}

/** The `positions` document with a string at every position: the model has the same members, none a JSON document. */
const TYPED: SchemaNode = { type: 'string' };

/** Loads one Flow-shaped document as the single resource of a generation run, with `json` as the list (by default every `{}` member). */
function load(
  schema: RegistrySchema = flowSchema(),
  variants: string[] = [],
  json?: string[],
): LoadResult {
  const resources = [{ short: 'Flow', typeName: 'AWS::QuickSight::Flow', schema }];
  return loadDocuments(
    resources,
    { add: {}, patch: {}, json: json ?? listFreeForm(resources, variants) },
    variants,
  );
}

const memberOf = (model: Model, struct: string, cfn: string) =>
  model.structs.find((s) => s.name === struct)!.members.find((m) => m.cfnName === cfn)!;

describe('the JSON-document kind in the loader (controls: the loader never refused {})', () => {
  it('keeps a free-form node as the schema writes it, one body or two, and invents no type or properties table for it (control)', () => {
    const loaded = load(positions());
    const root = loaded.resources[0]!.schema.properties;
    expect(root['FlowDefinition']).toEqual({});
    expect(root['Notes']).toEqual({});
    expect(loaded.definitions.get('FlowStep')!.properties!['Payload']).toEqual({});
    // Two bodies agree on a free-form member whatever its description, and the merge keeps it untyped.
    const { merged, constraintVariants } = mergeDefinition('FlowStep', [
      {
        short: 'Flow',
        schema: { type: 'object', additionalProperties: false, properties: { Payload: {} } },
      },
      {
        short: 'Other',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { Payload: { description: '<p>The payload.</p>' } },
        },
      },
    ]);
    expect(merged.properties!['Payload']).toEqual({ description: '<p>The payload.</p>' });
    expect(constraintVariants).toEqual({});
    // A whole definition that is {} keeps its body as well: the empty properties table is for an object definition.
    expect(load(flowSchema({}, { Doc: {} })).definitions.get('Doc')).toEqual({});
  });

  it('still refuses a $ref that points nowhere or is not #/definitions/<Name>, beside a free-form member (control)', () => {
    expect(() => load(flowSchema({ Bad: { $ref: '#/definitions/Nowhere' } }))).toThrow(
      'Flow /properties/Bad: $ref to unknown definition "Nowhere"',
    );
    expect(() => load(flowSchema({ Bad: { $ref: '#/properties/Arn' } }))).toThrow(
      'Flow /properties/Bad: unsupported $ref "#/properties/Arn"',
    );
    const step: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: { Payload: {}, Next: { $ref: '#/definitions/Ghost' } },
    };
    expect(() => load(flowSchema({}, { FlowStep: step }))).toThrow(
      'Flow /definitions/FlowStep/properties/Next: $ref to unknown definition "Ghost"',
    );
  });

  it('still refuses a free-form member as a variant arm, listed in variants.json or described as a variant (control)', () => {
    const choice: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: { Named: { type: 'string' }, Free: {} },
    };
    expect(() => load(flowSchema({}, { Choice: choice }), ['Choice'])).toThrow(
      'variants.json: "Choice" has a member that is neither a $ref nor a scalar: "Free" (keyword "type")',
    );
    expect(() =>
      load(flowSchema({}, { Choice: { ...choice, description: VARIANT_SENTENCE } })),
    ).toThrow(
      'definition "Choice" describes itself as a variant but has a member that is neither a $ref nor a scalar: "Free" (keyword "type")',
    );
  });
});

describe('listFreeForm: the list that the rows of three files rest on (control)', () => {
  // A definition named like the root struct is generated under another name, and the builder prints the path of its members with
  // the generated one. The schema's name would list a path that names no member, and the member would be refused as unlisted.
  const clash = flowSchema(
    { Owner: { $ref: '#/definitions/FlowResource' } },
    {
      FlowResource: {
        type: 'object',
        additionalProperties: false,
        properties: { Title: { type: 'string' }, Extra: {} },
      },
    },
  );
  const resources = [{ short: 'Flow', typeName: 'AWS::QuickSight::Flow', schema: clash }];

  it('lists the members of a definition the loader renames under the generated name, the path the builder prints', () => {
    expect(listFreeForm(resources)).toEqual([
      'FlowResource.FlowDefinition',
      'FlowResourceItem.Extra',
    ]);
    expect(memberOf(buildModel(load(clash)), 'FlowResourceItem', 'Extra').type).toEqual({
      kind: 'json',
    });
  });

  it('lists a definition the loader leaves alone under the schema name, and an inline object under its member', () => {
    const plain = [{ short: 'Flow', typeName: 'AWS::QuickSight::Flow', schema: positions() }];
    expect(listFreeForm(plain)).toEqual(POSITION_KEYS.slice().sort());
  });

  it('is what the builder reads: the schema name in its place leaves the member unlisted and refused', () => {
    expect(
      refusalOf(() =>
        buildModel(load(clash, [], ['FlowResource.FlowDefinition', 'FlowResource.Extra'])),
      ),
    ).toBe(unlisted('FlowResourceItem.Extra'));
  });
});

describe('buildModel: a listed free-form member is the JSON-document kind', () => {
  it('builds the required {} FlowDefinition of a Flow-shaped root as a JSON-document member, with no doc and no type of its own', () => {
    const model = buildModel(load());
    expect(memberOf(model, 'FlowResource', 'FlowDefinition')).toEqual({
      cfnName: 'FlowDefinition',
      name: 'flowDefinition',
      type: { kind: 'json' },
      required: true,
    });
    expect(model.structs.map((s) => s.name)).toEqual(['FlowResource']);
    expect(model.enums).toEqual([]);
    expect(model.memberNames).toContainEqual(['flowDefinition', 'FlowDefinition']);
    expect(model.resources).toEqual([
      {
        short: 'Flow',
        typeName: 'AWS::QuickSight::Flow',
        structName: 'FlowResource',
        primaryIdentifier: ['Arn'],
        readOnlyProperties: ['Arn', 'FlowId'],
        createOnlyProperties: ['AwsAccountId'],
        writeOnlyProperties: [],
        required: ['AwsAccountId', 'FlowDefinition', 'Name'],
      },
    ]);
  });

  it('builds an optional member, a definition member and a member of an inline object the same way', () => {
    const model = buildModel(load(positions()));
    expect(memberOf(model, 'FlowResource', 'Notes')).toEqual({
      cfnName: 'Notes',
      name: 'notes',
      type: { kind: 'json' },
      required: false,
    });
    expect(memberOf(model, 'FlowStep', 'Payload')).toEqual({
      cfnName: 'Payload',
      name: 'payload',
      type: { kind: 'json' },
      required: false,
    });
    expect(memberOf(model, 'Settings', 'Extra')).toEqual({
      cfnName: 'Extra',
      name: 'extra',
      type: { kind: 'json' },
      required: false,
    });
    expect(model.structs.map((s) => [s.name, s.origin])).toEqual([
      ['FlowResource', 'resource'],
      ['FlowStep', 'definition'],
      ['Settings', 'hoisted'],
    ]);
  });

  it('changes no other member, struct or enum: the model equals the one whose free-form nodes are strings, but for those members', () => {
    const json = buildModel(load(positions()));
    const typed = buildModel(load(positions(TYPED)));
    const free = [
      'FlowResource.FlowDefinition',
      'FlowResource.Notes',
      'FlowStep.Payload',
      'Settings.Extra',
    ];
    const others = (m: Model) =>
      m.structs.map((s) => ({
        ...s,
        members: s.members.filter((x) => !free.includes(`${s.name}.${x.cfnName}`)),
      }));
    expect(others(json)).toEqual(others(typed));
    expect(json.enums).toEqual(typed.enums);
    expect(json.memberNames).toEqual(typed.memberNames);
    expect(json.variants).toEqual(typed.variants);
    expect(json.resources).toEqual(typed.resources);
    for (const at of free) {
      const [struct, cfn] = at.split('.') as [string, string];
      expect(memberOf(json, struct, cfn).type).toEqual({ kind: 'json' });
      expect(memberOf(typed, struct, cfn).type).toEqual({ kind: 'string' });
    }
  });

  it('counts a JSON-document member as one member name and no struct or enum, in the measured line', () => {
    expect(measuredLine(buildModel(load()))).toBe(
      'measured: structs 1 definition 0 hoisted 0 resource 1 enums 0 members 5 variants 0',
    );
    const json = measuredLine(buildModel(load(positions())));
    expect(json).toBe(
      'measured: structs 3 definition 1 hoisted 1 resource 1 enums 0 members 10 variants 0',
    );
    expect(json).toBe(measuredLine(buildModel(load(positions(TYPED)))));
  });

  const untyped: [string, SchemaNode][] = [
    ['properties', { properties: { X: { type: 'string' } } }],
    ['patternProperties', { patternProperties: { '^a$': { type: 'string' } } }],
    ['additionalProperties', { additionalProperties: false }],
    ['items', { items: { type: 'string' } }],
    ['enum', { enum: ['A'] }],
    ['minLength', { minLength: 1 }],
    ['format', { format: 'date-time' }],
    ['default', { default: {} }],
    ['title', { title: 'A title' }],
  ];
  // Draft sorts before FlowDefinition, so its refusal is the first one the builder meets.
  it.each(untyped)(
    'refuses an untyped node that carries %s when the list leaves it out, and prints no entry to add (control)',
    (_keyword, node) => {
      expect(refusalOf(() => buildModel(load(flowSchema({ Draft: node }))))).toBe(
        'FlowResource.Draft: no type or $ref',
      );
    },
  );

  it.each(untyped)(
    'refuses an untyped node that carries %s when the list names it, saying a JSON document carries no keyword (control)',
    (keyword, node) => {
      const json = ['FlowResource.Draft', 'FlowResource.FlowDefinition'];
      expect(refusalOf(() => buildModel(load(flowSchema({ Draft: node }), [], json)))).toBe(
        bounded('FlowResource.Draft', keyword),
      );
    },
  );

  const batch = flowSchema({ Batch: { type: 'array', items: {} } });
  const context: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    patternProperties: { '^[a-z]+$': {} },
  };
  const bag = flowSchema(
    { Bag: { $ref: '#/definitions/Bag' } },
    { Bag: { type: 'object', additionalProperties: false, patternProperties: { '^a$': {} } } },
  );

  it('keeps the kind for members: {} as array items, as a map value or as a whole definition still refuses, and prints no entry (control)', () => {
    expect(refusalOf(() => buildModel(load(batch)))).toBe(
      'FlowResource.Batch.items: no type or $ref',
    );
    expect(refusalOf(() => buildModel(load(flowSchema({ Context: context }))))).toBe(
      'FlowResource.Context.values: no type or $ref',
    );
    expect(refusalOf(() => buildModel(load(bag)))).toBe('Bag.values: no type or $ref');
    expect(() =>
      buildModel(load(flowSchema({ Doc: { $ref: '#/definitions/Doc' } }, { Doc: {} }))),
    ).toThrow('definition "Doc": unsupported shape (type none)');
  });

  // An entry for the path of array items or a map value is accepted by the loader, which does not know what a path names, and no
  // entry can make a node there a document, because only a member goes to `document`. The refusal says the entry was read and why
  // it does nothing; without the sentence the same refusal as the unlisted node reads as if the entry had been ignored.
  const below: [string, RegistrySchema, string][] = [
    ['array items', batch, 'FlowResource.Batch.items'],
    ['a map value', flowSchema({ Context: context }), 'FlowResource.Context.values'],
    ['the value of a map definition', bag, 'Bag.values'],
  ];
  it.each(below)(
    'refuses %s that the list names, and says the entry cannot make it a document',
    (_label, schema, key) => {
      const json = ['FlowResource.FlowDefinition', key];
      expect(refusalOf(() => buildModel(load(schema, [], json)))).toBe(listedBelowMember(key));
    },
  );

  it('prints the sentence only for an untyped node: a listed member of an unknown type gets the plain refusal (control)', () => {
    const odd = flowSchema({ Odd: { type: 'null' } as unknown as SchemaNode });
    expect(
      refusalOf(() =>
        buildModel(load(odd, [], ['FlowResource.FlowDefinition', 'FlowResource.Odd'])),
      ),
    ).toBe('FlowResource.Odd: no type or $ref');
  });

  it('refuses a listed array item path that has a type now as an entry no untyped member took, after the build (control)', () => {
    const typed = flowSchema({ Batch: { type: 'array', items: { type: 'string' } } });
    expect(
      refusalOf(() =>
        buildModel(load(typed, [], ['FlowResource.FlowDefinition', 'FlowResource.Batch.items'])),
      ),
    ).toBe(
      'overrides.json: json names no untyped member at "FlowResource.Batch.items"; remove the entry',
    );
  });

  it('still refuses a typed object with no members, which is not free-form (control)', () => {
    expect(() =>
      buildModel(load(flowSchema({ Draft: { type: 'object', additionalProperties: false } }))),
    ).toThrow('FlowResource.Draft: object with neither properties nor patternProperties');
  });

  it('builds the typed members of the Flow-shaped root as before when FlowDefinition is typed (control)', () => {
    const model = buildModel(load(flowSchema({ FlowDefinition: { type: 'string' } })));
    expect(memberOf(model, 'FlowResource', 'AwsAccountId')).toEqual({
      cfnName: 'AwsAccountId',
      name: 'awsAccountId',
      type: { kind: 'string', minLength: 12, maxLength: 12, pattern: '^[0-9]{12}$' },
      required: true,
    });
    expect(memberOf(model, 'FlowResource', 'Name')).toEqual({
      cfnName: 'Name',
      name: 'name',
      type: { kind: 'string', minLength: 1, maxLength: 128 },
      required: true,
    });
    expect(memberOf(model, 'FlowResource', 'FlowDefinition').type).toEqual({ kind: 'string' });
  });
});

describe('buildModel: only a listed member is a JSON document', () => {
  const nodes: [string, SchemaNode][] = [
    ['{}', {}],
    ['a description and nothing else', { description: '<p>Free notes.</p>' }],
  ];

  describe.each(nodes)('a member written as %s', (_label, node) => {
    it.each(POSITION_KEYS)(
      'is refused at %s when the list leaves it out, and the refusal names the entry to add',
      (key) => {
        const json = POSITION_KEYS.filter((k) => k !== key);
        expect(refusalOf(() => buildModel(load(positions(node), [], json)))).toBe(unlisted(key));
      },
    );

    it('is a JSON document at every position when the list names them', () => {
      const model = buildModel(load(positions(node), [], POSITION_KEYS));
      for (const [, struct, cfn] of POSITIONS) {
        expect(memberOf(model, struct, cfn).type).toEqual({ kind: 'json' });
      }
    });
  });

  it('keeps the description of a listed member as its doc, and gives a member written {} none', () => {
    const described = buildModel(
      load(positions({ description: '<p>Free notes.</p>' }), [], POSITION_KEYS),
    );
    for (const [, struct, cfn] of POSITIONS) {
      expect(memberOf(described, struct, cfn).doc).toBe('Free notes.');
    }
    const bare = buildModel(load(positions(), [], POSITION_KEYS));
    for (const [, struct, cfn] of POSITIONS) {
      expect(memberOf(bare, struct, cfn)).not.toHaveProperty('doc');
    }
  });
});

describe('buildModel: a json entry that no untyped member takes', () => {
  const refusal = (...keys: string[]): string =>
    `overrides.json: json names no untyped member at ${keys.map((k) => JSON.stringify(k)).join(', ')}; remove the ${keys.length === 1 ? 'entry' : 'entries'}`;
  const ROOT = 'FlowResource.FlowDefinition';

  it.each([
    ['a path that names no member of a resource', 'FlowResource.Nope'],
    ['a path whose owner names no struct', 'Ghost.Member'],
    ['a member that has a type', 'FlowResource.Name'],
    ['a member of a definition the schemas do not hold', 'FlowStep.Payload'],
  ])('refuses %s', (_label, key) => {
    expect(refusalOf(() => buildModel(load(flowSchema(), [], [ROOT, key])))).toBe(refusal(key));
  });

  it('refuses the entry of a member that has a type now, as a refresh that types it would, and builds without the entry', () => {
    const typed = flowSchema({ FlowDefinition: { type: 'string' } });
    expect(refusalOf(() => buildModel(load(typed, [], [ROOT])))).toBe(refusal(ROOT));
    expect(
      memberOf(buildModel(load(typed, [], [])), 'FlowResource', 'FlowDefinition').type,
    ).toEqual({ kind: 'string' });
  });

  it('names every unused entry in one refusal, in the order the list has them, and not the used one', () => {
    const json = ['FlowResource.Nope', ROOT, 'Ghost.Member'];
    expect(refusalOf(() => buildModel(load(flowSchema(), [], json)))).toBe(
      refusal('FlowResource.Nope', 'Ghost.Member'),
    );
  });
});

describe('buildModel: a member two resources share, written {} in one and bounded in the other', () => {
  /** A Flow-shaped root named `typeName` that reaches the definition FlowStep, whose member Payload is `payload`. */
  const holder = (typeName: string, payload: SchemaNode): RegistrySchema => ({
    ...flowSchema(
      { Steps: { type: 'array', items: { $ref: '#/definitions/FlowStep' } } },
      {
        FlowStep: {
          type: 'object',
          additionalProperties: false,
          properties: { Name: { type: 'string' }, Payload: payload },
        },
      },
    ),
    typeName,
  });
  const loadTwo = (flow: SchemaNode, other: SchemaNode, json: string[]): LoadResult =>
    loadDocuments(
      [
        {
          short: 'Flow',
          typeName: 'AWS::QuickSight::Flow',
          schema: holder('AWS::QuickSight::Flow', flow),
        },
        {
          short: 'Other',
          typeName: 'AWS::QuickSight::Other',
          schema: holder('AWS::QuickSight::Other', other),
        },
      ],
      { add: {}, patch: {}, json },
      [],
    );
  const LISTED = [
    'FlowResource.FlowDefinition',
    'FlowStep.Payload',
    'OtherResource.FlowDefinition',
  ];

  it('merges to {} that no resource bounds, and is a JSON document when the list names it (control)', () => {
    const loaded = loadTwo({}, {}, LISTED);
    expect(loaded.constraintVariants.has('FlowStep')).toBe(false);
    expect(memberOf(buildModel(loaded), 'FlowStep', 'Payload').type).toEqual({ kind: 'json' });
  });

  it.each([
    ['the Other schema', {}, { minLength: 1 }, 'Other'],
    ['the Flow schema', { minLength: 1 }, {}, 'Flow'],
  ] as [string, SchemaNode, SchemaNode, string][])(
    'refuses the merged {} when %s states minLength on it, naming the member and the resource',
    (_holder, flow, other, short) => {
      const loaded = loadTwo(flow, other, LISTED);
      // The merge takes the disputed keyword off the node: the merged member is {} and the keyword is the resource's.
      expect(loaded.definitions.get('FlowStep')!.properties!['Payload']).toEqual({});
      expect(loaded.constraintVariants.get('FlowStep')!['Payload']![short]).toEqual({
        minLength: 1,
      });
      expect(refusalOf(() => buildModel(loaded))).toBe(
        bounded('FlowStep.Payload', 'minLength', short),
      );
    },
  );

  it('refuses it with the refusal every untyped node has, and no entry to add, when the list leaves it out', () => {
    const json = LISTED.filter((k) => k !== 'FlowStep.Payload');
    expect(refusalOf(() => buildModel(loadTwo({}, { minLength: 1 }, json)))).toBe(
      'FlowStep.Payload: no type or $ref',
    );
  });
});

describe('emitAll: a JSON-document member is any in model.ts, documented by one sentence', () => {
  it('writes the member as any, its doc block the sentence alone, after a description, and before a tag', () => {
    const model = buildModel(
      load(
        flowSchema({ Notes: { description: '<p>Free notes.</p>' }, VPCDocument: {} }),
        [],
        ['FlowResource.FlowDefinition', 'FlowResource.Notes', 'FlowResource.VPCDocument'],
      ),
    );
    const text = emitAll(model, EMPTY_API_NAMES)['model.ts'];
    expect(text).toContain(`  /**\n   * ${DOC_SENTENCE}\n   */\n  readonly flowDefinition: any;\n`);
    expect(text).toContain(
      `  /**\n   * Free notes.\n   *\n   * ${DOC_SENTENCE}\n   */\n  readonly notes?: any;\n`,
    );
    expect(text).toContain(
      `  /**\n   * ${DOC_SENTENCE}\n   *\n   * @cloudformation VPCDocument\n   */\n  readonly vpcDocument?: any;\n`,
    );
  });

  it('writes the sentence in every JSON-document member, naming no writer and no function', () => {
    const text = emitAll(buildModel(load(positions())), EMPTY_API_NAMES)['model.ts'];
    // The doc block of each member written as any: the lines between the comment's opener and its closer.
    const blocks = [
      ...text.matchAll(
        /\n {2}\/\*\*\n((?: {3}\*[^\n]*\n)*?) {3}\*\/\n {2}readonly \w+\??: any;\n/g,
      ),
    ].map((m) => m[1]!);
    expect(blocks).toHaveLength(4);
    for (const block of blocks) {
      expect(block).toContain(DOC_SENTENCE);
      expect(block).not.toMatch(/\btoApi/);
    }
    // The sentence is the member's own contract: it says nothing of how a request body or a template carries the document, since the
    // writers differ and one doc serves every document. docs/limitations.md says what each writer does.
    expect(DOC_SENTENCE).not.toMatch(/toApi|cli-input|template|respell|verbatim|written|writer/i);
  });

  it('writes a sentence that jsii reads whole as the summary, which is all a property table shows', () => {
    // jsii ends a summary at the first ; . ? or ! that whitespace follows, so a second sentence, or a first that ends there, is cut
    // off in the table. A rule that rules out the semicolon alone does not see that, so the sentence is read with jsii's own function.
    expect(splitSummary(DOC_SENTENCE)).toEqual([DOC_SENTENCE, undefined]);
    // The same function cuts a second sentence off, which is what the reading above rules out (control).
    expect(splitSummary(`A JSON document. ${DOC_SENTENCE}`)).toEqual([
      'A JSON document.',
      DOC_SENTENCE,
    ]);
  });

  it('writes any for the JSON-document members only, names them in MEMBER_NAMES, and the files type-check under the options core compiles with', () => {
    const model = buildModel(load(positions()));
    const files = { ...emitAll(model, EMPTY_API_NAMES), 'validators.ts': emitValidators(model) };
    expect(typecheck(files)).toEqual([]);
    expect(files['model.ts'].match(/: any;$/gm)).toHaveLength(4);
    const names: [string, string][] = [
      ['flowDefinition', 'FlowDefinition'],
      ['notes', 'Notes'],
      ['payload', 'Payload'],
      ['extra', 'Extra'],
    ];
    for (const [camel, cfn] of names) {
      expect(files['names.ts']).toContain(`  ${camel}: '${cfn}',\n`);
    }
  });

  it('accepts any JSON value that holds no null, reads nothing else inside it, and refuses a missing required one at the parent path', () => {
    const model = buildModel(load(positions()));
    const g = loadGenerated(
      { ...emitAll(model, EMPTY_API_NAMES), 'validators.ts': emitValidators(model) },
      'validators.ts',
    );
    try {
      const v = g.mod as Validators;
      const props = (flowDefinition: unknown) => ({
        AwsAccountId: '123456789012',
        Name: 'Flow one',
        FlowDefinition: flowDefinition,
      });
      // Every JSON value that holds no null. A null at the member is refused and so is one inside the document (the rows below).
      const values: unknown[] = [
        { Steps: [{ Id: 's1', Next: 's2' }], Version: 2 },
        {},
        [],
        [1, 'two', { three: 3 }],
        'a string',
        '',
        42,
        0,
        true,
        false,
      ];
      for (const value of values) {
        expect(v.validateResourceProperties!('Flow', props(value))).toEqual([]);
        expect(
          v.validateResourceProperties!('Flow', {
            ...props({}),
            Notes: value,
            Settings: { Extra: value },
            Steps: [{ Name: 's1', Payload: value }],
          }),
        ).toEqual([]);
      }
      // Nothing inside the document is read but null: keys spelled like the root's own members, with values of the wrong kind, pass.
      expect(
        v.validateResourceProperties!(
          'Flow',
          props({ AwsAccountId: 7, Name: [], Settings: 'x', Undeclared: { Arn: 1 } }),
        ),
      ).toEqual([]);
      // Presence is still the required check's: a missing FlowDefinition is refused at the parent path, and so is one given as
      // undefined, which JSON.stringify would drop from cli-input.json.
      expect(
        v.validateResourceProperties!('Flow', { AwsAccountId: '123456789012', Name: 'Flow one' }),
      ).toEqual([{ path: '', message: 'missing required member "FlowDefinition"' }]);
      expect(v.validateResourceProperties!('Flow', props(undefined))).toEqual([
        { path: '', message: 'missing required member "FlowDefinition"' },
      ]);
      // An optional member given as undefined is as absent as one left out, and is not the null that is refused.
      expect(
        v.validateResourceProperties!('Flow', {
          ...props({}),
          Notes: undefined,
          Settings: { Extra: undefined },
        }),
      ).toEqual([]);
      expect(v.validateFlowStep!({ Name: 's1' })).toEqual([]);
      // A member spelled next to it is still unknown to the struct.
      expect(v.validateResourceProperties!('Flow', { ...props({}), FlowDefinitions: {} })).toEqual([
        { path: '/FlowDefinitions', message: 'unknown member "FlowDefinitions" on FlowResource' },
      ]);
    } finally {
      fs.rmSync(g.dir, { recursive: true, force: true });
    }
  });
});

describe('a null inside a JSON document', () => {
  // The validators read a document for null and for nothing else: CloudFormation refuses a null anywhere in a template, and the
  // library writes the body into one. A null at the member is refused like one inside the document, in the same words at the path of
  // the member, whether the member is required or optional (the last rows). A member that is left out is no document: it is missing
  // where it is required and read for nothing where it is optional. The walk remembers every object it has entered, so a subtree
  // that two places share is read once and its nulls are refused at the first path in key order (the shared rows).
  const NULL_IN_DOCUMENT = 'null is not allowed in a JSON document';
  let dir: string;
  let v: Validators;
  beforeAll(() => {
    const model = buildModel(load(positions()));
    const g = loadGenerated(
      { ...emitAll(model, EMPTY_API_NAMES), 'validators.ts': emitValidators(model) },
      'validators.ts',
    );
    dir = g.dir;
    v = g.mod as Validators;
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const props = (flowDefinition: unknown, rest: Record<string, unknown> = {}) => ({
    AwsAccountId: '123456789012',
    Name: 'Flow one',
    FlowDefinition: flowDefinition,
    ...rest,
  });
  const validate = (value: unknown): Violation[] => v.validateResourceProperties!('Flow', value);
  const nullAt = (where: string): Violation => ({ path: where, message: NULL_IN_DOCUMENT });

  it('refuses a null at any depth, at the path of the null, in key order', () => {
    const document = {
      tags: [[null], [1, null]],
      steps: [{ id: 's1', next: null }],
      ok: 0,
      meta: { a: { b: null } },
    };
    expect(validate(props(document))).toEqual([
      nullAt('/FlowDefinition/meta/a/b'),
      nullAt('/FlowDefinition/steps/0/next'),
      nullAt('/FlowDefinition/tags/0/0'),
      nullAt('/FlowDefinition/tags/1/1'),
    ]);
  });

  it('refuses it at every position a document can have: a member of the root, of a definition and of an inline object', () => {
    const out = validate(
      props(
        {},
        {
          Notes: { a: null },
          Settings: { Extra: [null] },
          Steps: [{ Name: 's1', Payload: { p: { q: null } } }],
        },
      ),
    );
    expect(out.map((o) => o.path).sort()).toEqual([
      '/Notes/a',
      '/Settings/Extra/0',
      '/Steps/0/Payload/p/q',
    ]);
    expect(out.every((o) => o.message === NULL_IN_DOCUMENT)).toBe(true);
  });

  it('writes a key into the path the way the other validators do', () => {
    expect(validate(props({ 'a/b': { '~': null } }))).toEqual([nullAt('/FlowDefinition/a~1b/~0')]);
  });

  it('reads a string as a leaf, so a JSON text that holds null passes (control)', () => {
    expect(validate(props('{"a":null}'))).toEqual([]);
    expect(validate(props({ text: '[null]' }))).toEqual([]);
  });

  it('passes a document that holds no null, however it nests (control)', () => {
    const document = {
      a: [1, 'two', { three: [true, false, 0, ''] }],
      b: {},
      c: [],
      d: { e: { f: 'g' } },
    };
    expect(validate(props(document))).toEqual([]);
  });

  it('refuses a null in a subtree that two places share once, at the first path, and ends on a document that holds itself', () => {
    const shared = { n: null };
    const document: Record<string, unknown> = { a: shared, b: shared };
    document.self = document;
    expect(validate(props(document))).toEqual([nullAt('/FlowDefinition/a/n')]);
  });

  it('takes the first path in key order for a shared subtree, whatever order the keys were written in, in an object and in an array', () => {
    const shared = { n: null };
    expect(validate(props({ b: shared, a: shared }))).toEqual([nullAt('/FlowDefinition/a/n')]);
    expect(validate(props([shared, shared]))).toEqual([nullAt('/FlowDefinition/0/n')]);
    // An array met again is an object met again to the walk.
    const list = [null];
    expect(validate(props({ x: list, y: list }))).toEqual([nullAt('/FlowDefinition/x/0')]);
  });

  it('still refuses a null in each of two objects that are equal but not the same, and every null that is no object (control: the walk remembers objects, not values)', () => {
    expect(validate(props({ a: { n: null }, b: { n: null } }))).toEqual([
      nullAt('/FlowDefinition/a/n'),
      nullAt('/FlowDefinition/b/n'),
    ]);
    expect(validate(props({ a: null, b: null }))).toEqual([
      nullAt('/FlowDefinition/a'),
      nullAt('/FlowDefinition/b'),
    ]);
  });

  it('remembers the objects of one document and no more: the same object under two members is read for each', () => {
    const shared = { n: null };
    const found = validate(props(shared, { Notes: shared, Settings: { Extra: shared } }));
    expect(found.map((o) => o.path).sort()).toEqual([
      '/FlowDefinition/n',
      '/Notes/n',
      '/Settings/Extra/n',
    ]);
  });

  it('reads a subtree two places share once at every depth: 12 levels of {a: d, b: d} give one refusal, where every path would give 4096', () => {
    let document: unknown = { n: null };
    for (let i = 0; i < 12; i++) document = { a: document, b: document };
    expect(validate(props(document))).toEqual([nullAt(`/FlowDefinition${'/a'.repeat(12)}/n`)]);
  });

  it('reads a document that doubles at every level once per object: 40 levels of {a: d, b: d} are 80 reads and one refusal, not 2^40', () => {
    // Each level holds the level below under two keys, so the document has 2^40 paths to the null at the bottom and 41 objects. The
    // keys are accessors that count their reads and stop a walk that reads a shared level again, so such a walk fails here, quickly,
    // where its other end is a process out of memory.
    const LIMIT = 10000;
    let reads = 0;
    const level = (below: unknown): Record<string, unknown> => {
      const object: Record<string, unknown> = {};
      for (const key of ['a', 'b']) {
        Object.defineProperty(object, key, {
          enumerable: true,
          get: () => {
            if (++reads > LIMIT) throw new Error(`${reads} reads of a document of 41 objects`);
            return below;
          },
        });
      }
      return object;
    };
    let document: unknown = { n: null };
    for (let i = 0; i < 40; i++) document = level(document);
    expect(validate(props(document))).toEqual([nullAt(`/FlowDefinition${'/a'.repeat(40)}/n`)]);
    expect(reads).toBe(80);
  });

  it('refuses a null at the required FlowDefinition like one inside it, at the path of the member, and reads a member that is left out as missing', () => {
    const left = validate({ AwsAccountId: '123456789012', Name: 'Flow one' });
    expect(left).toEqual([{ path: '', message: 'missing required member "FlowDefinition"' }]);
    expect(validate(props(null))).toEqual([nullAt('/FlowDefinition')]);
    // The member given as undefined is as absent as one left out, and is not the null that is refused.
    expect(validate(props(undefined))).toEqual(left);
  });

  it.each([
    ['Notes, a member of the root', { Notes: null }, '/Notes'],
    [
      'Payload, a member of a definition',
      { Steps: [{ Name: 's1', Payload: null }] },
      '/Steps/0/Payload',
    ],
    ['Extra, a member of an inline object', { Settings: { Extra: null } }, '/Settings/Extra'],
  ])(
    'refuses null at the optional member %s like one inside a document, at the path of the member',
    (_where, rest, at) => {
      expect(validate(props({}, rest))).toEqual([nullAt(at)]);
    },
  );

  it('refuses a null at a member and one inside another document, each at its own path, and says the same thing of both', () => {
    const out = validate(
      props(null, { Notes: { a: null }, Settings: { Extra: null }, Steps: [{ Name: 's1' }] }),
    );
    expect(out.map((o) => o.path).sort()).toEqual([
      '/FlowDefinition',
      '/Notes/a',
      '/Settings/Extra',
    ]);
    expect(out.every((o) => o.message === NULL_IN_DOCUMENT)).toBe(true);
  });
});

describe('a null at a JSON document of the committed schemas', () => {
  // The rows above run validators emitted from a model shaped like the committed ones. These run the validators the generator emits
  // from the committed registry schemas: FlowDefinition is the required member of the root of a Flow, and Template is the optional
  // member of KbTemplateConfiguration, which a KnowledgeBase reaches through KnowledgeBaseConfiguration and TemplateConfiguration.
  const NULL_IN_DOCUMENT = 'null is not allowed in a JSON document';
  let dir: string;
  let v: Validators;
  beforeAll(() => {
    const model = buildModel(loadCommitted());
    const g = loadGenerated(
      { 'names.ts': emitNames(model, EMPTY_API_NAMES), 'validators.ts': emitValidators(model) },
      'validators.ts',
    );
    dir = g.dir;
    v = g.mod as Validators;
  }, 60000);
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const flow = (flowDefinition: unknown) => ({
    AwsAccountId: '123456789012',
    Name: 'Flow one',
    FlowDefinition: flowDefinition,
  });
  const knowledgeBase = (template: unknown) => ({
    AwsAccountId: '123456789012',
    DataSourceArn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/ds',
    KnowledgeBaseId: 'kb-1',
    Name: 'Knowledge base',
    KnowledgeBaseConfiguration: { TemplateConfiguration: { Template: template } },
  });
  const validate = (type: string, value: unknown): Violation[] =>
    v.validateResourceProperties!(type, value);
  const nullAt = (where: string): Violation => ({ path: where, message: NULL_IN_DOCUMENT });
  const TEMPLATE = '/KnowledgeBaseConfiguration/TemplateConfiguration/Template';

  it('refuses a null at the required FlowDefinition of a Flow at the member, and reads one left out as missing', () => {
    expect(validate('Flow', flow({ steps: [] }))).toEqual([]);
    expect(validate('Flow', flow(null))).toEqual([nullAt('/FlowDefinition')]);
    expect(validate('Flow', { AwsAccountId: '123456789012', Name: 'Flow one' })).toEqual([
      { path: '', message: 'missing required member "FlowDefinition"' },
    ]);
  });

  it('refuses a null inside the FlowDefinition of a Flow at its own path', () => {
    expect(validate('Flow', flow({ nodes: [{ id: 'n1', next: null }] }))).toEqual([
      nullAt('/FlowDefinition/nodes/0/next'),
    ]);
  });

  it('refuses a null at Template, the optional member of KbTemplateConfiguration, which a KnowledgeBase reaches through two structs, at the member', () => {
    expect(validate('KnowledgeBase', knowledgeBase({ layout: 'grid' }))).toEqual([]);
    expect(validate('KnowledgeBase', knowledgeBase(null))).toEqual([nullAt(TEMPLATE)]);
  });

  it('refuses a null inside Template at its own path, and a Template that is left out is no document (control)', () => {
    expect(validate('KnowledgeBase', knowledgeBase({ sections: [null] }))).toEqual([
      nullAt(`${TEMPLATE}/sections/0`),
    ]);
    expect(validate('KnowledgeBase', knowledgeBase(undefined))).toEqual([]);
  });
});

// The API-side tables are for cli-input.json only. These rows run the two transforms of this package, applyApiShape and
// applyApiShapeFromTables, and show that they leave a member they do not name unchanged. They do not run @cfq/core's request
// writer, which converts the camelCase model to PascalCase before it applies the tables and is what respelled a document until
// toApiBody learned to walk to one: the rows of `toApiBody: a JSON document is written as it was given` in
// packages/core/test/constructs/api-shape.test.ts cover that conversion and the walk.
describe('cli-input: the request transforms pass a JSON-document member through verbatim', () => {
  // FlowStep.Name is spelled StepName in the request; the root reaches FlowStep through the Steps array.
  const api: ApiNames = { memberOverrides: { FlowStep: { Name: 'StepName' } }, reshapes: {} };

  it('passes the member through both transforms unchanged, at the root and inside a walked struct, a key in it spelled like a renamed member left alone', () => {
    const model = buildModel(load(positions()));
    const document = {
      Name: 'not a step',
      Steps: [{ Name: 'not renamed' }],
      Payload: { Name: 'nor this' },
      StepName: 1,
    };
    const payload = { Name: 'p', Steps: [{ Name: 'q' }] };
    const input = {
      AwsAccountId: '123456789012',
      Name: 'Flow one',
      FlowDefinition: document,
      Steps: [{ Name: 's1', Payload: payload }],
    };
    const expected = {
      AwsAccountId: '123456789012',
      Name: 'Flow one',
      FlowDefinition: document,
      Steps: [{ StepName: 's1', Payload: payload }],
    };
    const inMemory: ApiShapeTables = {
      overridesCfn: api.memberOverrides,
      reshapes: api.reshapes,
      walk: buildApiShapeWalk(model, api),
      roots: buildApiResourceRoots(model),
    };
    // The walk reaches the renamed struct through Steps and has no edge into a JSON-document member.
    expect(inMemory.walk).toEqual({
      FlowResource: { Steps: { struct: 'FlowStep', wrap: ['array'] } },
    });
    const before = JSON.stringify(input);
    for (const shaped of [
      applyApiShape(input, 'FlowResource', api, model),
      applyApiShapeFromTables(input, 'Flow', inMemory),
      applyApiShapeFromTables(input, 'Flow', tablesOfEmitted(emitNames(model, api))),
    ]) {
      expect(shaped).toEqual(expected);
      // Verbatim, key order included: each document serializes to the text it was given.
      expect(JSON.stringify(shaped['FlowDefinition'])).toBe(JSON.stringify(document));
      const steps = shaped['Steps'] as { Payload: unknown }[];
      expect(JSON.stringify(steps[0]!.Payload)).toBe(JSON.stringify(payload));
    }
    expect(JSON.stringify(input)).toBe(before);
  });
});

// names.ts says where the documents are, so that a request writer that respells the keys of a body can leave a document alone:
// the members that are documents, and the edges that lead to a struct that holds one. The tables come from the model alone.
describe('names.ts: the tables that say where the JSON documents are', () => {
  const modelOf = (free: SchemaNode): Model => buildModel(load(positions(free)));
  /** The tables of `positions`: the four members by the struct that holds each, and the two edges that lead to those structs. */
  const TABLES = {
    members: {
      FlowResource: ['FlowDefinition', 'Notes'],
      FlowStep: ['Payload'],
      Settings: ['Extra'],
    },
    walk: {
      FlowResource: {
        Settings: { struct: 'Settings' },
        Steps: { struct: 'FlowStep', wrap: ['array'] },
      },
    },
  };

  it('lists the documents at the root, in a walked definition and in an inline object, and the edges that lead to them', () => {
    expect(buildJsonDocumentTables(modelOf({}))).toEqual(TABLES);
    // The table holds the members POSITIONS names, grouped by the struct that holds each.
    const grouped: Record<string, string[]> = {};
    for (const [, struct, cfn] of POSITIONS) (grouped[struct] ??= []).push(cfn);
    expect(buildJsonDocumentTables(modelOf({})).members).toEqual(grouped);
  });

  it('is empty when every position has a type (control: the same model, nothing listed)', () => {
    expect(buildJsonDocumentTables(modelOf(TYPED))).toEqual({ members: {}, walk: {} });
  });

  it('holds a member only when it is a document: a typed member beside one is not listed', () => {
    const only = buildModel(load(flowSchema({ Notes: TYPED })));
    expect(buildJsonDocumentTables(only)).toEqual({
      members: { FlowResource: ['FlowDefinition'] },
      walk: {},
    });
  });

  it('is emitted into names.ts as two tables, the walk written like API_SHAPE_WALK, after it and before ApiReshape', () => {
    const names = emitNames(modelOf({}), EMPTY_API_NAMES);
    expect(names).toContain(
      "export const JSON_DOCUMENT_MEMBERS: Readonly<Record<string, readonly string[]>> = {\n  FlowResource: ['FlowDefinition', 'Notes'],\n  FlowStep: ['Payload'],\n  Settings: ['Extra'],\n};\n",
    );
    expect(names).toContain(
      "export const JSON_DOCUMENT_WALK: Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>> = {\n  FlowResource: {\n    Settings: { struct: 'Settings' },\n    Steps: { struct: 'FlowStep', wrap: ['array'] },\n  },\n};\n",
    );
    const at = (needle: string): number => names.indexOf(needle);
    expect(at('export const API_SHAPE_WALK')).toBeGreaterThan(-1);
    expect(at('export const API_SHAPE_WALK')).toBeLessThan(
      at('export const JSON_DOCUMENT_MEMBERS'),
    );
    expect(at('export const JSON_DOCUMENT_MEMBERS')).toBeLessThan(
      at('export const JSON_DOCUMENT_WALK'),
    );
    expect(at('export const JSON_DOCUMENT_WALK')).toBeLessThan(at('export interface ApiReshape'));
  });

  it('is what the emitted module exports, whatever the API tables hold', () => {
    const model = modelOf({});
    const built = buildJsonDocumentTables(model);
    // Overrides on the members the tables name (a document, and the edge that leads to FlowStep) and a reshape of the root: the
    // tables hold CloudFormation names and are built from the model alone, so none of it reaches them.
    const api: ApiNames = {
      memberOverrides: {
        FlowResource: { Steps: 'StepList', Notes: 'Remarks' },
        FlowStep: { Payload: 'Body' },
      },
      reshapes: { Flow: { nestUnder: 'FlowBody', members: ['Notes', 'Settings'] } },
    };
    const names = emitNames(model, api);
    expect(documentTablesOfEmitted(emitNames(model, EMPTY_API_NAMES))).toEqual(built);
    expect(documentTablesOfEmitted(names)).toEqual(built);
    expect(built).toEqual(TABLES);
    // The API tables do hold what the document tables must not: the premise that makes the comparison above a test of them.
    const emitted = tablesOfEmitted(names);
    expect(emitted.overridesCfn).toEqual(api.memberOverrides);
    expect(emitted.reshapes).toEqual(api.reshapes);
    expect(emitted.walk).toEqual({
      FlowResource: { Steps: { struct: 'FlowStep', wrap: ['array'] } },
    });
  });

  it('is empty in the emitted module for a model with no document, still two tables', () => {
    const names = emitNames(modelOf(TYPED), EMPTY_API_NAMES);
    expect(names).toContain(
      'export const JSON_DOCUMENT_MEMBERS: Readonly<Record<string, readonly string[]>> = {\n};\n',
    );
    expect(documentTablesOfEmitted(names)).toEqual({ members: {}, walk: {} });
  });

  describe('for documents more than one hop from the root', () => {
    // The one-hop model above has the root hold a document and reach the others directly, so a walk that stopped after one pass, or
    // dropped a layer, or looped on a cycle would read the same there. Here the root holds no document: it reaches them through
    // Outer alone, and Outer reaches FlowStep as a member, as a map value and as the items of nested arrays, and Node, a definition
    // that refers to itself and holds a document. Ring and Ring2 refer to each other and reach no document, and the root reaches Ring.
    const obj = (properties: Record<string, SchemaNode>): SchemaNode => ({
      type: 'object',
      additionalProperties: false,
      properties,
    });
    const deep = (): Model =>
      buildModel(
        load(
          flowSchema(
            {
              FlowDefinition: TYPED,
              Outer: { $ref: '#/definitions/Outer' },
              Rings: { $ref: '#/definitions/Ring' },
            },
            {
              Outer: obj({
                Label: TYPED,
                Inner: { $ref: '#/definitions/FlowStep' },
                Lookup: {
                  type: 'object',
                  additionalProperties: false,
                  patternProperties: { '^[a-z]+$': { $ref: '#/definitions/FlowStep' } },
                },
                Grid: {
                  type: 'array',
                  items: { type: 'array', items: { $ref: '#/definitions/FlowStep' } },
                },
                Tree: { $ref: '#/definitions/Node' },
              }),
              FlowStep: obj({ Name: TYPED, Payload: {} }),
              Node: obj({ Name: TYPED, Next: { $ref: '#/definitions/Node' }, Body: {} }),
              Ring: obj({ Next: { $ref: '#/definitions/Ring2' } }),
              Ring2: obj({ Back: { $ref: '#/definitions/Ring' } }),
            },
          ),
        ),
      );
    const DEEP = {
      members: { FlowStep: ['Payload'], Node: ['Body'] },
      walk: {
        FlowResource: { Outer: { struct: 'Outer' } },
        Node: { Next: { struct: 'Node' } },
        Outer: {
          Grid: { struct: 'FlowStep', wrap: ['array', 'array'] },
          Inner: { struct: 'FlowStep' },
          Lookup: { struct: 'FlowStep', wrap: ['map'] },
          Tree: { struct: 'Node' },
        },
      },
    };

    it('holds the edge of every hop that leads to a document, the layers around each, and the edge of a definition to itself', () => {
      expect(buildJsonDocumentTables(deep())).toEqual(DEEP);
    });

    it('leaves out the cycle that reaches no document and the member that leads into it (control)', () => {
      const { walk } = buildJsonDocumentTables(deep());
      expect(Object.keys(walk)).toEqual(['FlowResource', 'Node', 'Outer']);
      expect(Object.keys(walk['FlowResource']!)).toEqual(['Outer']);
      // The model does hold the cycle and the member that leads into it: they are in no table because no document is behind them.
      const model = deep();
      expect(model.structs.map((s) => s.name)).toEqual(expect.arrayContaining(['Ring', 'Ring2']));
      expect(memberOf(model, 'FlowResource', 'Rings').type).toEqual({
        kind: 'struct',
        name: 'Ring',
      });
    });

    it('is what the emitted module exports, the structs and their members in name order', () => {
      const names = emitNames(deep(), EMPTY_API_NAMES);
      expect(documentTablesOfEmitted(names)).toEqual(DEEP);
      expect(names).toContain(
        "export const JSON_DOCUMENT_WALK: Readonly<Record<string, Readonly<Record<string, ApiShapeEdge>>>> = {\n  FlowResource: {\n    Outer: { struct: 'Outer' },\n  },\n  Node: {\n    Next: { struct: 'Node' },\n  },\n  Outer: {\n    Grid: { struct: 'FlowStep', wrap: ['array', 'array'] },\n    Inner: { struct: 'FlowStep' },\n    Lookup: { struct: 'FlowStep', wrap: ['map'] },\n    Tree: { struct: 'Node' },\n  },\n};\n",
      );
    });
  });
});

describe('a Flow-shaped resource end to end', () => {
  // AWS::QuickSight::Flow's schema writes FlowDefinition as {} and lists it in required; the rest of its root is typed.
  it('builds, passes the jsii checks, type-checks, and validates any JSON value for the required FlowDefinition, refusing its absence', () => {
    const model = buildModel(load());
    expect(complianceViolations(model)).toEqual([]);
    expect(() => checkCompliance(model)).not.toThrow();
    const files = { ...emitAll(model, EMPTY_API_NAMES), 'validators.ts': emitValidators(model) };
    expect(typecheck(files)).toEqual([]);
    expect(files['model.ts']).toContain('\nexport interface FlowResource {\n');
    expect(files['model.ts']).toContain(
      `  /**\n   * ${DOC_SENTENCE}\n   */\n  readonly flowDefinition: any;\n`,
    );
    // The metadata lists FlowDefinition as required and names no definition type: it is not a Definition member.
    expect(files['metadata.ts']).toContain(
      "    required: ['AwsAccountId', 'FlowDefinition', 'Name'],\n  },\n",
    );
    expect(files['names.ts']).toContain(
      "export const API_RESOURCE_ROOTS: Readonly<Record<string, string>> = {\n  Flow: 'FlowResource',\n};",
    );
    const g = loadGenerated(files, 'validators.ts');
    try {
      const v = g.mod as Validators;
      const props = { AwsAccountId: '123456789012', Name: 'Flow one' };
      expect(
        v.validateResourceProperties!('Flow', {
          ...props,
          FlowDefinition: { States: { Start: { Type: 'Task', Next: 'End' } } },
        }),
      ).toEqual([]);
      expect(
        v.validateResourceProperties!('Flow', { ...props, FlowDefinition: 'a flow as text' }),
      ).toEqual([]);
      expect(v.validateResourceProperties!('Flow', props)).toEqual([
        { path: '', message: 'missing required member "FlowDefinition"' },
      ]);
      expect(() => v.validateDefinitionBody!('Flow', {})).toThrow(
        'resource type "Flow" has no Definition member; types with one: ',
      );
    } finally {
      fs.rmSync(g.dir, { recursive: true, force: true });
    }
  });
});

describe('the README', () => {
  it('names the JSON-document kind in one sentence', () => {
    const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
    // Read with its line breaks folded, so the sentence may wrap where the README wraps its prose.
    expect(readme.replace(/\s+/g, ' ')).toContain(README_SENTENCE);
  });

  it('quotes the sentence a JSON-document member carries in model.ts as the generator writes it', () => {
    const readme = fs
      .readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8')
      .replace(/\s+/g, ' ');
    expect(readme).toContain(`the sentence "${DOC_SENTENCE}"`);
  });

  it('says where the documents are and what reads that, and lists both tables in the names.ts bullet', () => {
    const readme = fs
      .readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8')
      .replace(/\s+/g, ' ');
    expect(readme).toContain(TABLES_SENTENCE);
    expect(readme).toContain(WRITER_SENTENCE);
    expect(readme).toContain(
      '`JSON_DOCUMENT_MEMBERS` (struct -> the CloudFormation names of its JSON-document members), `JSON_DOCUMENT_WALK` (the struct-typed members that lead to a struct that holds one)',
    );
  });

  it('says what the writers that do not walk to the documents do, and what a construct has to prove before it writes one', () => {
    const readme = fs
      .readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8')
      .replace(/\s+/g, ' ');
    expect(readme).toContain(UNWALKED_WRITERS_SENTENCE);
  });
});

describe('docs/limitations.md', () => {
  // The doc of a JSON-document member says nothing of a writer, so this page is where a reader learns what each one does with a
  // document and what a construct has to prove before it writes one.
  it('says what each writer does with a JSON document, and what a construct has to prove before it writes one', () => {
    const page = fs
      .readFileSync(path.join(__dirname, '..', '..', '..', 'docs', 'limitations.md'), 'utf8')
      .replace(/\s+/g, ' ');
    expect(page).toContain(
      'whose doc says that a `null` anywhere in it is refused and that nothing else in it is validated',
    );
    expect(page).toContain(
      'The request body that `toApiBody` writes carries it as it was given: the writer respells the members around the document and none inside it',
    );
    expect(page).toContain(
      'The template conversion (`toApiJson`) starts from no resource and respells a document like any other value, and so does a request body built with `toApiJson` and `applyApiShape`',
    );
    expect(page).toContain(
      'a construct for one of them has to prove that both its template and its request body keep the document as it was given',
    );
  });
});

describe('the committed API reference', () => {
  // The property table of API.md shows the summary of each member alone, as jsii computes it. The two documents of the committed model
  // are the two members whose rows are read here, so the table shows the sentence of each whole, as the rows above read it from jsii.
  it('shows the sentence of each committed JSON-document member whole in its property table row', () => {
    const api = fs.readFileSync(path.join(__dirname, '..', '..', 'core', 'API.md'), 'utf8');
    for (const member of [
      'FlowResource.property.flowDefinition',
      'KbTemplateConfiguration.property.template',
    ]) {
      const row = api
        .split('\n')
        .find((line) => line.startsWith(`| <code><a href="#@cfq/core.generated.${member}">`));
      expect(row).toBeDefined();
      expect(row!.replace(/ \|$/, '').split(' | ').pop()).toBe(DOC_SENTENCE);
    }
  });
});
