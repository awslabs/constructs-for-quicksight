// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { checkCompliance } from '../src/compliance';
import { emitModel } from '../src/emit';
import { main } from '../src/generate';
import { buildModel, Model, TypeRef } from '../src/generate-model';
import { loadDocuments, LoadedResource, LoadResult, Overrides } from '../src/load';
import { QUICKSIGHT_TYPES, RegistrySchema, SchemaNode } from '../src/types';
import { expectNames, refusalOf } from './helpers/refusal';

// A schema definition renamed for one resource: `rename.definitions` in overrides.json, resource short name -> definition name ->
// generated name. The rename applies to that resource's document alone, before definitions merge: the definition's key and every
// $ref to it in that document. The same-named definitions of the other resources are left as they are and still merge. Two
// committed cases need one: TopicV2's DataSetReference, whose required list differs from the one Analysis, Dashboard and Template
// share, and ActionConnector's IAMConnectionMetadata, which jsii reads as a behavioral interface (an I followed by a capital). The
// renamed type's doc names the schema's name with @cloudformation, and generate prints a renamed: line for it. An entry is refused,
// naming it and the remedy where there is one, when it names an unknown resource or definition, is not an object of names, renames
// to a name a type already holds, to its own name or to a name that is not PascalCase, renames a definition the root-struct rule
// already renames, or renames a definition that needs no rename. The committed rows read one run of generate over the committed
// package: the two renames above, the root-struct rename of Space's SpaceResource, and that a hoisted type the rename.hoisted table
// names, SpaceResourceType, prints no renamed: line. A row marked (control) shows why a rename is needed.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');
const OVERRIDES = path.join(PKG, 'overrides.json');
const GENERATED = path.resolve(PKG, '..', 'core', 'src', 'generated');

/** Loading a run over the committed schemas and building its model takes more than the default five seconds. */
const TIMEOUT = 60_000;

const read = (file: string): string => fs.readFileSync(file, 'utf8');

/** The committed resource documents as loadSchemas reads them, without the resources a row loads in their place. */
function committedResources(except: readonly string[]): LoadedResource[] {
  return QUICKSIGHT_TYPES.filter((t) => !except.includes(t.short)).map((t) => ({
    short: t.short,
    typeName: t.typeName,
    schema: JSON.parse(read(path.join(SCHEMAS, t.file))) as RegistrySchema,
  }));
}

const listedVariants = (): string[] =>
  (JSON.parse(read(path.join(PKG, 'variants.json'))) as { variants: string[] }).variants;

/**
 * The committed overrides.json without what it says of the resources in `shorts` (their definition renames and their root struct
 * patches), and with `definitions` as the definition renames of those resources. The committed resources load as committed, and a
 * trimmed document in place of a committed one gets only the entries a row names. The `json` list is the committed one whole: two
 * committed documents write a member as `{}`, the builder refuses an untyped member no entry lists, and the trimmed documents here
 * write none.
 */
function overridesFor(
  shorts: readonly string[],
  definitions: Record<string, Record<string, string>>,
): Overrides {
  const committed = JSON.parse(read(OVERRIDES)) as {
    add?: Record<string, unknown>;
    patch?: Record<string, unknown>;
    rename?: Record<string, unknown>;
    json?: string[];
  };
  const patch = Object.fromEntries(
    Object.entries(committed.patch ?? {}).filter(
      ([name]) => !shorts.some((short) => name === `${short}Resource`),
    ),
  );
  const committedTable = (committed.rename?.['definitions'] ?? {}) as Record<string, unknown>;
  const table = {
    ...Object.fromEntries(Object.entries(committedTable).filter(([s]) => !shorts.includes(s))),
    ...definitions,
  };
  const others = Object.entries(committed.rename ?? {}).filter(([name]) => name !== 'definitions');
  const rename = Object.fromEntries(
    Object.keys(table).length > 0 ? [...others, ['definitions', table]] : others,
  );
  return {
    add: committed.add ?? {},
    patch,
    ...(Object.keys(rename).length > 0 ? { rename } : {}),
    json: committed.json ?? [],
  } as Overrides;
}

/**
 * The committed resources, with `extra` in place of the committed resources of the same short names, loaded with the committed
 * overrides and `definitions` as the definition renames of `extra`.
 */
function load(
  extra: readonly LoadedResource[],
  definitions: Record<string, Record<string, string>> = {},
): LoadResult {
  const shorts = extra.map((r) => r.short);
  const resources = [...committedResources(shorts), ...extra];
  return loadDocuments(resources, overridesFor(shorts, definitions), listedVariants());
}

/** The entry TopicV2 needs, in every row that plants another beside it, so the planted entry is the one fault. */
const TOPIC_V2_ENTRY = { DataSetReference: 'TopicV2DataSetReference' };

/**
 * AWS::QuickSight::TopicV2 as the registry writes it, trimmed to what a rename of DataSetReference touches: the two members that
 * reach it (the root's DataSets and TopicV2Details's), the Tag definition it shares with the committed schemas, and DataSetRelation,
 * which no committed schema holds.
 */
function topicV2(): LoadedResource {
  const dataSets: SchemaNode = {
    type: 'array',
    items: { $ref: '#/definitions/DataSetReference' },
    maxItems: 32,
    minItems: 1,
  };
  const relations: SchemaNode = {
    type: 'array',
    items: { $ref: '#/definitions/DataSetRelation' },
    maxItems: 32,
    minItems: 0,
  };
  return {
    short: 'TopicV2',
    typeName: 'AWS::QuickSight::TopicV2',
    schema: {
      typeName: 'AWS::QuickSight::TopicV2',
      description: 'Definition of the AWS::QuickSight::TopicV2 Resource Type.',
      additionalProperties: false,
      primaryIdentifier: ['/properties/AwsAccountId', '/properties/TopicId'],
      readOnlyProperties: ['/properties/Arn'],
      createOnlyProperties: ['/properties/AwsAccountId', '/properties/TopicId', '/properties/Tags'],
      properties: {
        Arn: { type: 'string' },
        AwsAccountId: { type: 'string', maxLength: 12, minLength: 12, pattern: '^[0-9]{12}$' },
        TopicId: { type: 'string', maxLength: 256, minLength: 0, pattern: '^[A-Za-z0-9-_.\\+]*$' },
        Name: { type: 'string', maxLength: 128, minLength: 1 },
        DataSets: dataSets,
        DataSetRelations: relations,
        Tags: { type: 'array', items: { $ref: '#/definitions/Tag' }, maxItems: 200, minItems: 1 },
      },
      definitions: {
        DataSetReference: {
          type: 'object',
          description: 'A dataset reference used by a V2 (SEMANTIC_VIEW) topic.',
          properties: {
            DataSetArn: { type: 'string' },
            DataSetName: { type: 'string', maxLength: 256, minLength: 0 },
          },
          required: ['DataSetArn'],
          additionalProperties: false,
        },
        DataSetRelation: {
          type: 'object',
          description: 'A relation between two datasets referenced by a V2 (SEMANTIC_VIEW) topic.',
          properties: {
            Left: { $ref: '#/definitions/DataSetRelationEndpoint' },
            Right: { $ref: '#/definitions/DataSetRelationEndpoint' },
          },
          required: ['Left', 'Right'],
          additionalProperties: false,
        },
        DataSetRelationEndpoint: {
          type: 'object',
          properties: {
            DataSetArn: { type: 'string' },
            ColumnNames: { type: 'array', items: { type: 'string' }, maxItems: 5, minItems: 1 },
          },
          required: ['DataSetArn', 'ColumnNames'],
          additionalProperties: false,
        },
        Tag: {
          type: 'object',
          description:
            '<p>The key or keys of the key-value pairs for the resource tag or tags assigned to the\n            resource.</p>',
          properties: {
            Key: { type: 'string', maxLength: 128, minLength: 1, description: '<p>Tag key.</p>' },
            Value: {
              type: 'string',
              maxLength: 256,
              minLength: 1,
              description: '<p>Tag value.</p>',
            },
          },
          required: ['Key', 'Value'],
          additionalProperties: false,
        },
        TopicV2Details: {
          type: 'object',
          properties: {
            Name: { type: 'string', maxLength: 128, minLength: 1 },
            Description: { type: 'string', maxLength: 256, minLength: 0 },
            DataSets: dataSets,
            DataSetRelations: relations,
          },
          required: ['Name'],
          additionalProperties: false,
        },
      },
    },
  };
}

/**
 * AWS::QuickSight::ActionConnector, trimmed to IAMConnectionMetadata as the registry writes it. The registry reaches it from a branch
 * of AuthenticationMetadata, a oneOf the oneOf rows cover; here a root member reaches it, so the rename is the one rule in play.
 */
function actionConnector(): LoadedResource {
  return {
    short: 'ActionConnector',
    typeName: 'AWS::QuickSight::ActionConnector',
    schema: {
      typeName: 'AWS::QuickSight::ActionConnector',
      description: 'Definition of the AWS::QuickSight::ActionConnector Resource Type.',
      additionalProperties: false,
      primaryIdentifier: ['/properties/ActionConnectorId', '/properties/AwsAccountId'],
      readOnlyProperties: ['/properties/Arn'],
      createOnlyProperties: ['/properties/ActionConnectorId', '/properties/AwsAccountId'],
      required: ['ActionConnectorId', 'AwsAccountId'],
      properties: {
        ActionConnectorId: { type: 'string', maxLength: 512, minLength: 1 },
        Arn: { type: 'string' },
        AwsAccountId: { type: 'string', maxLength: 12, minLength: 12, pattern: '^[0-9]{12}$' },
        IamConnectionMetadata: { $ref: '#/definitions/IAMConnectionMetadata' },
      },
      definitions: {
        IAMConnectionMetadata: {
          type: 'object',
          properties: { RoleArn: { type: 'string', maxLength: 2048, minLength: 20 } },
          required: ['RoleArn'],
          additionalProperties: false,
        },
      },
    },
  };
}

const structOf = (model: Model, name: string) => model.structs.find((s) => s.name === name);

/** A struct's members as [camelCase name, required] pairs, or undefined when the model has no such struct. */
function membersOf(model: Model, name: string): [string, boolean][] | undefined {
  return structOf(model, name)?.members.map((m): [string, boolean] => [m.name, m.required]);
}

const memberOf = (model: Model, struct: string, member: string) =>
  structOf(model, struct)?.members.find((m) => m.name === member);

/** Whether `type` names the struct `name`, directly or through array items or map values. */
function refersTo(type: TypeRef, name: string): boolean {
  if (type.kind === 'struct') return type.name === name;
  if (type.kind === 'array') return refersTo(type.items, name);
  if (type.kind === 'map') return refersTo(type.values, name);
  return false;
}

/** Every `<struct>.<member>` whose type names the struct `name`, sorted. */
function referrers(model: Model, name: string): string[] {
  return model.structs
    .flatMap((s) =>
      s.members.filter((m) => refersTo(m.type, name)).map((m) => `${s.name}.${m.name}`),
    )
    .sort();
}

/** The doc comment a model.ts writes above `export interface <name>`, or undefined when there is no such interface. */
function interfaceDoc(text: string, name: string): string | undefined {
  const file = ts.createSourceFile('model.ts', text, ts.ScriptTarget.ES2022, true);
  for (const node of file.statements) {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
      return ranges.map((r) => text.slice(r.pos, r.end)).join('\n');
    }
  }
  return undefined;
}

/** interface name -> [camelCase member, its type, required] in the order a model.ts writes them. */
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

describe('a definition renamed for one resource (rename.definitions in overrides.json)', () => {
  it(
    'cannot load TopicV2 beside the committed schemas without one: its DataSetReference requires less than the shared one (control)',
    () => {
      expectNames(
        refusalOf(() => load([topicV2()])),
        'DataSetReference',
        'required',
        'Analysis',
        'TopicV2',
      );
    },
    TIMEOUT,
  );

  it(
    'generates the DataSetReference of TopicV2 as TopicV2DataSetReference, points both of its references at it, and leaves the shared one alone',
    () => {
      const model = buildModel(load([topicV2()], { TopicV2: TOPIC_V2_ENTRY }));
      checkCompliance(model);
      // The renamed struct is TopicV2's body; the shared one is the body Analysis, Dashboard and Template merge.
      expect(membersOf(model, 'TopicV2DataSetReference')).toEqual([
        ['dataSetArn', true],
        ['dataSetName', false],
      ]);
      expect(membersOf(model, 'DataSetReference')).toEqual([
        ['dataSetArn', true],
        ['dataSetPlaceholder', true],
      ]);
      // The root member and the member of TopicV2's own TopicV2Details definition are the two $refs, and no other struct refers to it.
      expect(referrers(model, 'TopicV2DataSetReference')).toEqual([
        'TopicV2Details.dataSets',
        'TopicV2Resource.dataSets',
      ]);
      expect(memberOf(model, 'TopicV2Resource', 'dataSets')?.type).toMatchObject({
        kind: 'array',
        items: { kind: 'struct', name: 'TopicV2DataSetReference' },
      });
      // The resources that share DataSetReference still refer to it.
      expect(referrers(model, 'DataSetReference').length).toBeGreaterThan(0);
      expect(referrers(model, 'DataSetReference').filter((r) => r.startsWith('TopicV2'))).toEqual(
        [],
      );
    },
    TIMEOUT,
  );

  it(
    'documents the renamed type with the name its schema gives it, and the shared one with none',
    () => {
      const text = emitModel(buildModel(load([topicV2()], { TopicV2: TOPIC_V2_ENTRY })));
      expect(interfaceDoc(text, 'TopicV2DataSetReference')).toContain(
        '@cloudformation DataSetReference',
      );
      expect(interfaceDoc(text, 'DataSetReference')).not.toContain('@cloudformation');
    },
    TIMEOUT,
  );

  it(
    'cannot build ActionConnector under the name IAMConnectionMetadata: jsii reads an I and a capital as a behavioral interface (control)',
    () => {
      expectNames(
        refusalOf(() => checkCompliance(buildModel(load([actionConnector()])))),
        'IAMConnectionMetadata',
        'behavioral interface',
      );
    },
    TIMEOUT,
  );

  it(
    'generates IAMConnectionMetadata as IamConnectionMetadata, a name jsii reads as a struct, documented with its schema name',
    () => {
      const model = buildModel(
        load([actionConnector()], {
          ActionConnector: { IAMConnectionMetadata: 'IamConnectionMetadata' },
        }),
      );
      expect(refusalOf(() => checkCompliance(model))).toBe('');
      expect(membersOf(model, 'IamConnectionMetadata')).toEqual([['roleArn', true]]);
      expect(structOf(model, 'IAMConnectionMetadata')).toBeUndefined();
      expect(memberOf(model, 'ActionConnectorResource', 'iamConnectionMetadata')?.type).toEqual({
        kind: 'struct',
        name: 'IamConnectionMetadata',
      });
      expect(interfaceDoc(emitModel(model), 'IamConnectionMetadata')).toContain(
        '@cloudformation IAMConnectionMetadata',
      );
    },
    TIMEOUT,
  );

  it(
    'refuses an entry for a resource the run does not load, naming the resource, the table and the resources it loads',
    () => {
      const definitions = {
        TopicV2: TOPIC_V2_ENTRY,
        Topc: { DataSetReference: 'TopcDataSetReference' },
      };
      // The remedy is one of the resources the run loads, so the refusal lists them.
      expectNames(
        refusalOf(() => load([topicV2()], definitions)),
        'rename.definitions',
        'Topc',
        'TopicV2',
        'Analysis',
      );
    },
    TIMEOUT,
  );

  it(
    'refuses an entry for a definition missing from the schema of the resource, naming the definition, the resource and the table',
    () => {
      const definitions = {
        TopicV2: { ...TOPIC_V2_ENTRY, DataSetRefernce: 'TopicV2DataSetRefernce' },
      };
      expectNames(
        refusalOf(() => load([topicV2()], definitions)),
        'rename.definitions',
        'DataSetRefernce',
        'TopicV2',
      );
    },
    TIMEOUT,
  );

  it.each([
    ['a definition the committed schemas hold', 'ResourcePermission'],
    ['a resource root struct', 'AnalysisResource'],
    ['another definition of the same schema', 'TopicV2Details'],
  ])(
    'refuses a rename to a name %s already holds, naming the entry and the name and asking for another',
    (_holder, name) => {
      const message = refusalOf(() =>
        buildModel(load([topicV2()], { TopicV2: { DataSetReference: name } })),
      );
      expectNames(message, 'rename.definitions', 'DataSetReference');
      expect(message).toMatch(new RegExp(`\\b${name}\\b`));
      expect(message).toMatch(/another name|no other type/i);
    },
    TIMEOUT,
  );

  it(
    'refuses an entry for a definition that merges with the same-named definitions of the other resources, saying to remove it',
    () => {
      const definitions = { TopicV2: { ...TOPIC_V2_ENTRY, Tag: 'TopicV2Tag' } };
      const message = refusalOf(() => buildModel(load([topicV2()], definitions)));
      expectNames(message, 'rename.definitions', 'TopicV2');
      expect(message).toMatch(/\bTag\b/);
      expect(message).toMatch(/remove the entry/);
    },
    TIMEOUT,
  );

  it(
    'refuses an entry for a definition no other resource holds whose own name jsii accepts, saying to remove it',
    () => {
      const definitions = {
        TopicV2: { ...TOPIC_V2_ENTRY, DataSetRelation: 'TopicV2DataSetRelation' },
      };
      const message = refusalOf(() => buildModel(load([topicV2()], definitions)));
      expectNames(message, 'rename.definitions');
      expect(message).toMatch(/\bDataSetRelation\b/);
      expect(message).toMatch(/remove the entry/);
    },
    TIMEOUT,
  );

  it(
    'refuses an entry that renames a definition to its own name, saying to remove it',
    () => {
      const definitions = { TopicV2: { ...TOPIC_V2_ENTRY, DataSetRelation: 'DataSetRelation' } };
      const message = refusalOf(() => buildModel(load([topicV2()], definitions)));
      expectNames(message, 'rename.definitions');
      expect(message).toMatch(/\bDataSetRelation\b/);
      expect(message).toMatch(/remove the entry/);
    },
    TIMEOUT,
  );

  it(
    'refuses an entry whose new name is not PascalCase, naming the name',
    () => {
      const definitions = {
        TopicV2: { ...TOPIC_V2_ENTRY, DataSetRelation: 'topicV2DataSetRelation' },
      };
      const message = refusalOf(() => buildModel(load([topicV2()], definitions)));
      expectNames(message, 'rename.definitions', 'topicV2DataSetRelation');
      expect(message).toMatch(/PascalCase/);
    },
    TIMEOUT,
  );

  it(
    'refuses a resource entry that is not an object of names, naming the resource',
    () => {
      const definitions = { TopicV2: 'TopicV2DataSetReference' } as unknown as Record<
        string,
        Record<string, string>
      >;
      const message = refusalOf(() => buildModel(load([topicV2()], definitions)));
      expectNames(message, 'rename.definitions', 'TopicV2');
      expect(message).toMatch(/object/);
    },
    TIMEOUT,
  );

  it(
    'refuses an entry for a definition the root-struct rule already renames, naming the generated name and saying to remove it',
    () => {
      const definitions = { TopicV2: TOPIC_V2_ENTRY, Space: { SpaceResource: 'SpaceRoot' } };
      const message = refusalOf(() => buildModel(load([topicV2()], definitions)));
      expectNames(message, 'rename.definitions', 'SpaceResource', 'SpaceResourceItem');
      expect(message).toMatch(/remove the entry/);
    },
    TIMEOUT,
  );
});

describe('the committed renames of TopicV2, ActionConnector and Space', () => {
  // generate --check over the committed package, once: what it prints and what it returns.
  let status: number | undefined;
  let printed: string[];
  let model: Map<string, [string, string, boolean][]>;
  let modelText: string;
  let table: Record<string, Record<string, string>> | undefined;
  beforeAll(() => {
    const out: string[] = [];
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      status = main(['--check']);
    } catch (err) {
      out.push(`\nthrew: ${err instanceof Error ? err.message : String(err)}\n`);
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
    printed = out.join('').split('\n');
    modelText = read(path.join(GENERATED, 'model.ts'));
    model = interfaceMembers(modelText);
    const overrides = JSON.parse(read(OVERRIDES)) as {
      rename?: { definitions?: Record<string, Record<string, string>> };
    };
    table = overrides.rename?.definitions;
  }, TIMEOUT);

  /** The renamed: lines generate printed that name all of `words`, each as a whole word. */
  const renamedLines = (...words: string[]): string[] =>
    printed.filter(
      (line) =>
        line.startsWith('renamed:') && words.every((w) => new RegExp(`\\b${w}\\b`).test(line)),
    );
  const renamedLine = (...words: string[]): string | undefined => renamedLines(...words)[0];

  it('reads the committed output as current: the run returns 0 and prints no threw: line (control)', () => {
    // Every row below rests on the run having generated what is committed: a run that threw or found drift prints no renamed: lines
    // to look for, and a row that looks for the absence of one would pass.
    expect(printed.filter((line) => line.startsWith('threw:'))).toEqual([]);
    expect(status).toBe(0);
    expect(
      printed.filter((line) => /^generated output is current \(\d+ files\)$/.test(line)),
    ).toHaveLength(1);
  });

  it('overrides.json renames the DataSetReference of TopicV2 to TopicV2DataSetReference', () => {
    expect(table?.['TopicV2']?.['DataSetReference']).toBe('TopicV2DataSetReference');
  });

  it('model.ts holds TopicV2DataSetReference, documented with its schema name, and TopicV2 refers to it', () => {
    expect(interfaceDoc(modelText, 'TopicV2DataSetReference')).toContain(
      '@cloudformation DataSetReference',
    );
    expect(model.get('TopicV2Resource')?.find(([name]) => name === 'dataSets')?.[1]).toBe(
      'TopicV2DataSetReference[]',
    );
    expect(interfaceDoc(modelText, 'DataSetReference')).not.toContain('@cloudformation');
  });

  it('generate prints a renamed: line for it that names the resource', () => {
    expect(renamedLine('DataSetReference', 'TopicV2', 'TopicV2DataSetReference')).toBeDefined();
  });

  it('overrides.json renames the IAMConnectionMetadata of ActionConnector to IamConnectionMetadata', () => {
    expect(table?.['ActionConnector']?.['IAMConnectionMetadata']).toBe('IamConnectionMetadata');
  });

  it('model.ts holds IamConnectionMetadata, documented with its schema name, and no IAMConnectionMetadata', () => {
    expect(interfaceDoc(modelText, 'IamConnectionMetadata')).toContain(
      '@cloudformation IAMConnectionMetadata',
    );
    expect(model.has('IAMConnectionMetadata')).toBe(false);
    expect(
      model.get('AuthenticationMetadata')?.find(([name]) => name === 'iamConnectionMetadata')?.[1],
    ).toBe('IamConnectionMetadata');
  });

  it('generate prints a renamed: line for it that names the resource', () => {
    expect(
      renamedLine('IAMConnectionMetadata', 'ActionConnector', 'IamConnectionMetadata'),
    ).toBeDefined();
  });

  it('prints one renamed: line for the SpaceResource definition, generated as SpaceResourceItem', () => {
    expect(renamedLines('SpaceResource', 'SpaceResourceItem')).toHaveLength(1);
  });

  it('prints no renamed: line for SpaceResourceType, the name the table gives a hoisted type, which the run did generate', () => {
    // The enum is in the committed output the run found current, so the absence below is not that of a type nobody generated, nor
    // that of a run that threw before it printed anything.
    expect(status).toBe(0);
    expect(read(path.join(GENERATED, 'enums.ts'))).toContain('export enum SpaceResourceType {');
    expect(
      printed.filter((line) => line.startsWith('renamed:') && line.includes('SpaceResourceType')),
    ).toEqual([]);
  });
});
