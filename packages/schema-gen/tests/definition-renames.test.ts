// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkCompliance } from '../src/compliance';
import { emitModel } from '../src/emit';
import { generate, GenerateOptions, renamedLines } from '../src/generate';
import { buildModel, Model, TypeRef } from '../src/generate-model';
import {
  loadDocuments,
  LoadedResource,
  LoadResult,
  loadSchemas,
  Overrides,
  ROOT_CLASH_SUFFIX,
} from '../src/load';
import { QUICKSIGHT_TYPES, RegistrySchema, SchemaNode } from '../src/types';
import {
  ACTION_CONNECTOR_RENAME,
  COMMITTED_RENAMES,
  SPACE_RENAME,
  TOPIC_V2_RENAME,
} from './helpers/committed-renames';
import { declarationDoc, interfaceMembers } from './helpers/generated-source';
import {
  collisionRefusal,
  EITHER_DEFINITION,
  entryNamed,
  expectNames,
  refusalOf,
} from './helpers/refusal';

// A schema definition renamed for one resource: `rename.definitions` in overrides.json, resource short name -> definition name ->
// generated name. The rename applies to that resource's document alone, before definitions merge: the definition's key and every
// $ref to it in that document. The same-named definitions of the other resources are left as they are and still merge. Two
// committed cases need one: TopicV2's DataSetReference, whose required list differs from the one Analysis, Dashboard and Template
// share, and ActionConnector's IAMConnectionMetadata, which jsii reads as a behavioral interface (an I followed by a capital). The
// renamed type's doc names the schema's name with @cloudformation, and generate prints a renamed: line for it. An entry is refused,
// naming it and the remedy where there is one, when it names an unknown resource or definition, is not an object of names, renames
// to a name a type already holds, to its own name or to a name that is not PascalCase, renames a definition the root-struct rule
// already renames, or renames a definition that needs no rename. The committed rows read the files generate writes over the committed
// package, in memory, and the loader's record of its renames: the two renames above, the root-struct rename of Space's SpaceResource,
// and that a hoisted type the rename.hoisted table names, SpaceResourceType, prints no renamed: line. The stdout of a run of main is
// pinned in generate.test.ts, which shares the lines these rows compare with. A row marked (control) shows why a rename is needed.

const PKG = path.resolve(__dirname, '..');
const SCHEMAS = path.join(PKG, 'schemas');
const OVERRIDES = path.join(PKG, 'overrides.json');
const VARIANTS = path.join(PKG, 'variants.json');
const GENERATED = path.resolve(PKG, '..', 'core', 'src', 'generated');
/** What generate reads over the committed package. */
const COMMITTED_OPTIONS: GenerateOptions = {
  schemasDir: SCHEMAS,
  overridesPath: OVERRIDES,
  variantsPath: VARIANTS,
  apiNamesPath: path.join(PKG, 'api-names.json'),
  versionsPath: path.join(GENERATED, 'SCHEMA_VERSIONS.json'),
};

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
  (JSON.parse(read(VARIANTS)) as { variants: string[] }).variants;

/**
 * The names a set of documents holds as the owners of overrides.json entries: each resource's root struct and each definition, under
 * the name the loader generates for it (a definition named like a root struct takes the suffix, and `table`, resource -> schema
 * name -> generated name, gives the others).
 */
function ownersOf(
  documents: readonly LoadedResource[],
  table: Record<string, Record<string, string>>,
): Set<string> {
  const roots = new Set(documents.map((r) => `${r.short}Resource`));
  return new Set([
    ...documents.flatMap((r) => [
      `${r.short}Resource`,
      ...Object.keys(r.schema.definitions).map((name) =>
        roots.has(name) ? `${name}${ROOT_CLASH_SUFFIX}` : name,
      ),
    ]),
    ...Object.values(table).flatMap((entries) => Object.values(entries)),
  ]);
}

/** overrides.json as the committed file writes it, by section. */
interface CommittedOverrides {
  readonly add?: Record<string, unknown>;
  readonly patch?: Record<string, unknown>;
  readonly rename?: Record<string, unknown>;
  readonly json?: string[];
}

/**
 * The committed overrides.json as a row loads it. `resources` are the documents of the row, `shorts` the resources among them that a
 * trimmed document replaces, `definitions` the definition renames of those resources and `add` what the row adds. The committed
 * entries of the other resources load as committed. An entry of `patch`, `rename.hoisted` or `json` stays only when a document of
 * the row holds its owner, a definition under the name the loader generates for it or a resource's root struct, and an entry for the
 * root struct of a replaced resource goes whatever the trimmed document holds, since it names members that document lacks. So an
 * entry the committed file gains for a definition of a replaced resource does not reach a row that loads the trimmed document, and
 * the rows keep failing for what they test. `committed` is the file's content, which a row of the helper itself replaces.
 */
function overridesFor(
  resources: readonly LoadedResource[],
  shorts: readonly string[],
  definitions: Record<string, Record<string, string>>,
  add: Record<string, unknown> = {},
  committed: CommittedOverrides = JSON.parse(read(OVERRIDES)) as CommittedOverrides,
): Overrides {
  const committedTable = (committed.rename?.['definitions'] ?? {}) as Record<
    string,
    Record<string, string>
  >;
  const table = {
    ...Object.fromEntries(Object.entries(committedTable).filter(([s]) => !shorts.includes(s))),
    ...definitions,
  };
  const owners = ownersOf(resources, table);
  const replaced = shorts.map((short) => `${short}Resource`);
  const stays = (owner: string): boolean => owners.has(owner) && !replaced.includes(owner);
  /** The owner of an entry of `rename.hoisted` or `json`: the first name of its path. */
  const ownerOf = (entry: string): string => entry.split('.')[0]!;
  const patch = Object.fromEntries(
    Object.entries(committed.patch ?? {}).filter(([owner]) => stays(owner)),
  );
  const hoisted = Object.fromEntries(
    Object.entries((committed.rename?.['hoisted'] ?? {}) as Record<string, string>).filter(
      ([entry]) => stays(ownerOf(entry)),
    ),
  );
  const others = Object.entries(committed.rename ?? {}).filter(
    ([name]) => name !== 'definitions' && name !== 'hoisted',
  );
  const rename = Object.fromEntries([
    ...others,
    ...(Object.keys(hoisted).length > 0 ? [['hoisted', hoisted]] : []),
    ...(Object.keys(table).length > 0 ? [['definitions', table]] : []),
  ]);
  return {
    add: { ...committed.add, ...add },
    patch,
    ...(Object.keys(rename).length > 0 ? { rename } : {}),
    json: (committed.json ?? []).filter((entry) => stays(ownerOf(entry))),
  } as Overrides;
}

/**
 * The committed resources, with `extra` in place of the committed resources of the same short names, loaded with the committed
 * overrides (see `overridesFor`), `definitions` as the definition renames of `extra` and `add` as what the row adds.
 */
function load(
  extra: readonly LoadedResource[],
  definitions: Record<string, Record<string, string>> = {},
  add: Record<string, unknown> = {},
): LoadResult {
  const shorts = extra.map((r) => r.short);
  const resources = [...committedResources(shorts), ...extra];
  return loadDocuments(
    resources,
    overridesFor(resources, shorts, definitions, add),
    listedVariants(),
  );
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
      expect(declarationDoc(text, 'TopicV2DataSetReference')).toContain(
        '@cloudformation DataSetReference',
      );
      expect(declarationDoc(text, 'DataSetReference')).not.toContain('@cloudformation');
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
      expect(declarationDoc(emitModel(model), 'IamConnectionMetadata')).toContain(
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

  // The four things a generated name can already belong to: a definition of some resource, an overrides.json add, a resource's root
  // struct and another entry. The table is read in the order of its names, so ActionConnector's committed entry takes
  // IamConnectionMetadata before TopicV2's entry is read.
  it.each<[string, string, string, Record<string, unknown>]>([
    ['a definition the committed schemas hold', 'ResourcePermission', 'a definition of', {}],
    ['another definition of the same schema', 'TopicV2Details', 'a definition of TopicV2', {}],
    [
      'an overrides.json add',
      'PlantedAdd',
      'an overrides.json add',
      { PlantedAdd: { type: 'object', additionalProperties: false, properties: {} } },
    ],
    ['a resource root struct', 'AnalysisResource', 'the root struct of resource Analysis', {}],
    [
      'another entry of the table',
      'IamConnectionMetadata',
      'another rename ("ActionConnector.IAMConnectionMetadata")',
      {},
    ],
  ])(
    'refuses a rename to a name %s already holds, naming the entry, the name and what holds it, and asking for another',
    (_holder, name, holder, add) => {
      const message = refusalOf(() =>
        buildModel(load([topicV2()], { TopicV2: { DataSetReference: name } }, add)),
      );
      expectNames(message, 'rename.definitions', 'DataSetReference');
      expect(message).toContain(`"${name}" is already generated by ${holder}`);
      expect(message).toContain('choose another name');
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

  // The committed table gives the hoisted type of Space's ResourceType the name SpaceResourceType. A row that gives it the name an
  // entry gave TopicV2's DataSetReference instead meets a definition that an entry named, so either type can take another name and
  // the refusal names both entries: the one of rename.definitions first, since the definition is claimed before any struct is built.
  const spaceHoisted = (
    name: string,
    definitions: Record<string, string> = TOPIC_V2_ENTRY,
  ): Overrides => {
    const committed = JSON.parse(read(OVERRIDES)) as CommittedOverrides;
    const rename = committed.rename as {
      hoisted: Record<string, string>;
      definitions: Record<string, Record<string, string>>;
    };
    return {
      ...committed,
      rename: {
        ...rename,
        hoisted: { ...rename.hoisted, 'SpaceResourceItem.ResourceType': name },
        definitions: { ...rename.definitions, TopicV2: definitions },
      },
    } as Overrides;
  };

  it(
    'refuses a hoisted type that takes the name an entry gave a definition, naming the entry of each type',
    () => {
      const overrides = spaceHoisted('TopicV2DataSetReference');
      expect(
        refusalOf(() =>
          buildModel(loadDocuments(committedResources([]), overrides, listedVariants())),
        ),
      ).toBe(
        collisionRefusal(
          'TopicV2DataSetReference',
          'definition',
          'hoisted SpaceResourceItem/ResourceType',
          `${EITHER_DEFINITION}: change ${entryNamed('TopicV2.DataSetReference', 'TopicV2DataSetReference')} in rename.definitions or ${entryNamed('SpaceResourceItem.ResourceType', 'TopicV2DataSetReference')} in rename.hoisted`,
        ),
      );
    },
    TIMEOUT,
  );

  it(
    'builds when the entry of the definition takes another name, and the hoisted type keeps the name it was given (control)',
    () => {
      const overrides = spaceHoisted('TopicV2DataSetReference', {
        DataSetReference: 'TopicV2DataSetRef',
      });
      const built = buildModel(loadDocuments(committedResources([]), overrides, listedVariants()));
      expect(built.enums.map((e) => e.name)).toContain('TopicV2DataSetReference');
      expect(built.structs.map((s) => s.name)).toContain('TopicV2DataSetRef');
      expect(built.structs.map((s) => s.name)).not.toContain('TopicV2DataSetReference');
    },
    TIMEOUT,
  );
});

describe('the overrides.json a row loads beside a trimmed document', () => {
  // A row replaces a committed resource with a trimmed document that holds only what the row needs. An entry the committed file
  // holds for something only the committed document has (a definition of ActionConnector but IAMConnectionMetadata, a member of its
  // root struct) must not reach the row: loadDocuments would refuse it for naming what the document lacks, in every row of the file,
  // the controls included, and the failure would read as a fault of the rename. The file's content is stood in for, so these rows
  // need no committed entry of that kind.
  const stood: CommittedOverrides = {
    add: { Planted: { type: 'object', additionalProperties: false } },
    patch: {
      ActionConnectorResource: { Name: { pattern: '^x$' } },
      AuthConfig: { required: ['AuthenticationMetadata'] },
      Tag: { description: 'A tag.' },
      IamConnectionMetadata: { description: 'The role.' },
      TopicV2DataSetReference: { description: 'A dataset.' },
    },
    rename: {
      hoisted: {
        'ActionConnectorResource.Kind': 'ConnectorKind',
        'AuthConfig.Mode': 'AuthMode',
        'SpaceResourceItem.ResourceType': 'SpaceResourceType',
      },
      definitions: {
        ActionConnector: { AuthConfig: 'ConnectorAuthConfig' },
        TopicV2: { DataSetReference: 'TopicV2DataSetReference' },
      },
    },
    json: ['AuthConfig.Document', 'FlowResource.FlowDefinition'],
  };
  const resources = [...committedResources(['ActionConnector']), actionConnector()];
  const entries = { ActionConnector: { IAMConnectionMetadata: 'IamConnectionMetadata' } };
  const forRow = (): Overrides =>
    overridesFor(resources, ['ActionConnector'], entries, { Extra: {} }, stood);
  const sectionOf = (section: 'patch' | 'add' | 'json'): unknown => forRow()[section];

  it('drops the entries of the replaced resource that its trimmed document cannot own, and keeps the others', () => {
    // A name a rename gives is an owner too: the row's own entry gives IamConnectionMetadata, the committed table gives
    // TopicV2DataSetReference.
    expect(Object.keys(sectionOf('patch') as object).sort()).toEqual([
      'IamConnectionMetadata',
      'Tag',
      'TopicV2DataSetReference',
    ]);
    expect(sectionOf('json')).toEqual(['FlowResource.FlowDefinition']);
    const rename = forRow().rename as { hoisted?: object; definitions?: object };
    expect(rename.hoisted).toEqual({ 'SpaceResourceItem.ResourceType': 'SpaceResourceType' });
  });

  it('replaces the definition renames of the replaced resource with those of the row, and keeps those of the other resources', () => {
    const rename = forRow().rename as { definitions?: object };
    expect(rename.definitions).toEqual({
      ActionConnector: { IAMConnectionMetadata: 'IamConnectionMetadata' },
      TopicV2: { DataSetReference: 'TopicV2DataSetReference' },
    });
    // A replaced resource the row gives no entry keeps none of the committed ones, whose definitions its trimmed document lacks.
    const none = overridesFor(resources, ['ActionConnector'], {}, {}, stood).rename as {
      definitions?: object;
    };
    expect(none.definitions).toEqual({ TopicV2: { DataSetReference: 'TopicV2DataSetReference' } });
  });

  it('adds what the row adds beside the committed adds', () => {
    expect(Object.keys(sectionOf('add') as object).sort()).toEqual(['Extra', 'Planted']);
  });

  it('keeps the entries of a committed resource that is not replaced, and still drops one whose owner no document or rename gives (control)', () => {
    const all = committedResources([]);
    const o = overridesFor(all, [], {}, {}, stood);
    // No committed table gives IamConnectionMetadata (the rows above gave it with an entry of their own), so its patch has no owner.
    expect(Object.keys(o.patch as object).sort()).toEqual([
      'ActionConnectorResource',
      'AuthConfig',
      'Tag',
      'TopicV2DataSetReference',
    ]);
    expect(o.json).toEqual(['AuthConfig.Document', 'FlowResource.FlowDefinition']);
  });
});

describe('the committed renames of TopicV2, ActionConnector and Space', () => {
  // generate over the committed package, in memory, and the loader's record of the renames it makes. The lines main prints are
  // those of `renamedLines(renamed, definitionRenames)`, which generate.test.ts compares with the stdout of one run, so the rows
  // below read the lines from that record and need no second run of main, no spy on stdout and no capture of a thrown error: a
  // run that throws fails the beforeAll, and every row with it.
  let files: Record<string, string>;
  let loaded: LoadResult;
  let model: Map<string, [string, string, boolean][]>;
  let table: Record<string, Record<string, string>> | undefined;
  beforeAll(() => {
    files = generate(COMMITTED_OPTIONS);
    loaded = loadSchemas(SCHEMAS, OVERRIDES, VARIANTS);
    model = interfaceMembers(files['model.ts']!);
    const overrides = JSON.parse(read(OVERRIDES)) as {
      rename?: { definitions?: Record<string, Record<string, string>> };
    };
    table = overrides.rename?.definitions;
  }, TIMEOUT);

  /** The lines generate prints for the renames the loader reports, which are the lines of an exact comparison. */
  const printed = (): string[] => renamedLines(loaded.renamed, loaded.definitionRenames);

  it('prints the three renames the committed schemas make, in the order the loader lists them, and no other', () => {
    expect(printed()).toEqual(COMMITTED_RENAMES);
  });

  it('overrides.json renames the DataSetReference of TopicV2 to TopicV2DataSetReference', () => {
    expect(table?.['TopicV2']?.['DataSetReference']).toBe('TopicV2DataSetReference');
  });

  it('model.ts holds TopicV2DataSetReference, documented with its schema name, and TopicV2 refers to it', () => {
    const text = files['model.ts']!;
    expect(declarationDoc(text, 'TopicV2DataSetReference')).toContain(
      '@cloudformation DataSetReference',
    );
    expect(model.get('TopicV2Resource')?.find(([name]) => name === 'dataSets')?.[1]).toBe(
      'TopicV2DataSetReference[]',
    );
    expect(declarationDoc(text, 'DataSetReference')).not.toContain('@cloudformation');
  });

  it('prints the line that names TopicV2 as the resource whose DataSetReference is generated as TopicV2DataSetReference', () => {
    expect(printed()).toContain(TOPIC_V2_RENAME);
  });

  it('overrides.json renames the IAMConnectionMetadata of ActionConnector to IamConnectionMetadata', () => {
    expect(table?.['ActionConnector']?.['IAMConnectionMetadata']).toBe('IamConnectionMetadata');
  });

  it('model.ts holds IamConnectionMetadata, documented with its schema name, and no IAMConnectionMetadata', () => {
    expect(declarationDoc(files['model.ts']!, 'IamConnectionMetadata')).toContain(
      '@cloudformation IAMConnectionMetadata',
    );
    expect(model.has('IAMConnectionMetadata')).toBe(false);
    expect(
      model.get('AuthenticationMetadata')?.find(([name]) => name === 'iamConnectionMetadata')?.[1],
    ).toBe('IamConnectionMetadata');
  });

  it('prints the line that names ActionConnector as the resource whose IAMConnectionMetadata is generated as IamConnectionMetadata', () => {
    expect(printed()).toContain(ACTION_CONNECTOR_RENAME);
  });

  it('prints one line for the SpaceResource definition, generated as SpaceResourceItem, with no resource named', () => {
    expect(printed().filter((line) => line.includes('SpaceResource'))).toEqual([SPACE_RENAME]);
  });

  it('prints no renamed: line for SpaceResourceType, the name the table gives a hoisted type, which the run did generate', () => {
    // The enum is in the output the run generated, so the absence below is not that of a type nobody generated.
    expect(files['enums.ts']).toContain('export enum SpaceResourceType {');
    expect(printed().filter((line) => line.includes('SpaceResourceType'))).toEqual([]);
  });
});
