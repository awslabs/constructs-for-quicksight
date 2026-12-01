// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { Analysis } from '../../src/constructs/analysis';
import { QuickSightApp } from '../../src/constructs/app';
import { Dashboard } from '../../src/constructs/dashboard';
import { DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { Permissions } from '../../src/constructs/permissions';
import { CliOperation, ResourceType } from '../../src/constructs/resource';
import { Space, type SpaceResourceBinding } from '../../src/constructs/space';
import { Theme } from '../../src/constructs/theme';
import { Topic } from '../../src/constructs/topic';
import { TopicV2 } from '../../src/constructs/topic-v2';
import { InAppDataSetArnError } from '../../src/errors';
import type { DatasetMetadata } from '../../src/generated';
import { API_RESHAPES, API_RESOURCE_ROOTS } from '../../src/generated/names';
import { validateResourceProperties } from '../../src/generated/validators';
import * as generatedValidators from '../../src/generated/validators';
import { QsType } from '../../src/types';

const account = '123456789012';
const knowledgeBase = 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/docs';
const connector = 'arn:aws:quicksight:us-east-1:123456789012:actionconnector/crm';
const meta: Omit<DatasetMetadata, 'datasetArn'> = {
  datasetName: 'Orders',
  columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
};

/** One resource of each type a Space can bind by construct, built into `app`. */
function resourcesOf(app: QuickSightApp) {
  const source = new DataSource(app, 'W', { resourceId: 'W', name: 'W', typeProp: 'REDSHIFT' });
  const orders = new DataSet(app, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: source,
    table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
  });
  const sales = new Dashboard(app, 'Sales', {
    resourceId: 'Sales',
    name: 'Sales',
    definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    dataSets: [{ identifier: 'Orders', dataSet: orders }],
  });
  const ask = new TopicV2(app, 'Ask', {
    resourceId: 'Ask',
    name: 'Ask',
    dataSets: [{ dataSet: orders }],
  });
  const askV1 = new Topic(app, 'AskV1', {
    resourceId: 'AskV1',
    name: 'AskV1',
    dataSets: [{ dataSet: orders, metadata: meta as DatasetMetadata }],
  });
  return { orders, sales, ask, askV1 };
}

/** An app holding one resource of each type a Space can bind by construct. */
function fixture(outdir?: string) {
  const app = new QuickSightApp({ awsAccountId: account, region: 'us-east-1', outdir });
  return { app, ...resourcesOf(app) };
}

/**
 * The message of the error `build` throws, so a refusal is compared whole. `toThrow(text)` accepts any message that contains the
 * text, and so lets a row pass on another row's message when its own text is the start of that one's.
 */
function messageOf(build: () => unknown): string {
  try {
    build();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected the construction to throw, and it did not');
}

describe('Space', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-space-'));
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('writes the name and the description on the create request and on the update request, and the grants as the separate permissions request', () => {
    const { app, orders, sales, ask, askV1 } = fixture();
    const analysts = Permissions.group(app.identity, 'default', 'analysts', [
      'quicksight:DescribeSpace',
      'quicksight:UpdateSpace',
    ]);
    const s = new Space(app, 'Hub', {
      resourceId: 'Hub',
      name: 'Sales hub',
      description: 'Ask about sales',
      resources: [
        { resourceType: 'DATA_SET', resource: orders },
        { resourceType: 'DASHBOARD', resource: sales },
        { resourceType: 'TOPIC', resource: ask },
        { resourceType: 'TOPIC', resource: askV1 },
        { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
        { resourceType: 'ACTION_CONNECTOR', resourceArn: connector },
      ],
      permissions: [analysts],
      tags: { team: 'bi' },
    });
    const before = app.resources();
    const body = {
      AwsAccountId: account,
      SpaceId: 'Hub',
      Name: 'Sales hub',
      Description: 'Ask about sales',
    };
    // The CreateSpace page lists the id, the name and the description; the resources and the grants are separate requests
    // (UpdateSpaceResources and UpdateSpacePermissions) and the tags have none, so the create request holds none of them.
    const create = s.toCliInput(CliOperation.CREATE);
    expect(create).toEqual(body);
    for (const absent of ['Resources', 'Permissions', 'Tags']) {
      expect(create).not.toHaveProperty(absent);
    }
    // UpdateSpace takes the same two members, so the update request is the same body.
    expect(s.toCliInput(CliOperation.UPDATE)).toEqual(body);
    expect(s.toPermissionsCliInput()).toEqual({
      AwsAccountId: account,
      SpaceId: 'Hub',
      GrantPermissions: [{ Principal: analysts.principal, Actions: analysts.actions }],
    });
    // The definition is the template's body without the id, the grants and the tags.
    expect(s.toDefinition()).toEqual({
      Name: 'Sales hub',
      Description: 'Ask about sales',
      Resources: [
        { ResourceArn: orders.arn, ResourceType: 'DATA_SET' },
        { ResourceArn: sales.arn, ResourceType: 'DASHBOARD' },
        { ResourceArn: ask.arn, ResourceType: 'TOPIC' },
        { ResourceArn: askV1.arn, ResourceType: 'TOPIC' },
        { ResourceArn: knowledgeBase, ResourceType: 'KNOWLEDGE_BASE' },
        { ResourceArn: connector, ResourceType: 'ACTION_CONNECTOR' },
      ],
    });
    // Each construct is an edge, so it is created first; an arn given by hand is not.
    expect(s.dependencies()).toEqual([orders, sales, ask, askV1]);
    // The list as given, which the synth-time in-app-arn pass reads.
    expect(s.resources).toEqual([
      { resourceType: 'DATA_SET', resource: orders },
      { resourceType: 'DASHBOARD', resource: sales },
      { resourceType: 'TOPIC', resource: ask },
      { resourceType: 'TOPIC', resource: askV1 },
      { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
      { resourceType: 'ACTION_CONNECTOR', resourceArn: connector },
    ]);
    expect(s.arn).toBe('arn:aws:quicksight:us-east-1:123456789012:space/Hub');
    // The rule that judges the definition reads no missing SpaceId: the request supplies the id outside the definition.
    expect(s.validate()).toEqual([]);
    // Rendering changes nothing in the tree.
    expect(app.resources()).toEqual(before);
  });

  it('writes the resources, the grants and the tags in the template, which the requests cannot carry', () => {
    const { app, orders } = fixture();
    const analysts = Permissions.group(app.identity, 'default', 'analysts', [
      'quicksight:DescribeSpace',
    ]);
    const s = new Space(app, 'Hub', {
      resourceId: 'Hub',
      name: 'Sales hub',
      description: 'Ask about sales',
      resources: [
        { resourceType: 'DATA_SET', resource: orders },
        { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
      ],
      permissions: [analysts],
      tags: { team: 'bi', stage: 'prod' },
    });
    const cfn = s.toCloudFormation();
    expect(cfn.cfnType).toBe('AWS::QuickSight::Space');
    expect(cfn.properties).toEqual({
      AwsAccountId: account,
      SpaceId: 'Hub',
      Name: 'Sales hub',
      Description: 'Ask about sales',
      Resources: [
        { ResourceArn: orders.arn, ResourceType: 'DATA_SET' },
        { ResourceArn: knowledgeBase, ResourceType: 'KNOWLEDGE_BASE' },
      ],
      Permissions: [{ Principal: analysts.principal, Actions: analysts.actions }],
      Tags: [
        { Key: 'team', Value: 'bi' },
        { Key: 'stage', Value: 'prod' },
      ],
    });
    // The generated registry validator is the second line: the whole template satisfies it, and a resource type outside the five
    // is flagged by name, so a pass above is not a validator that reads nothing.
    expect(validateResourceProperties('Space', cfn.properties)).toEqual([]);
    const planted = validateResourceProperties('Space', {
      ...cfn.properties,
      Resources: [{ ResourceArn: knowledgeBase, ResourceType: 'NOT_A_TYPE' }],
    });
    expect(planted).toHaveLength(1);
    expect(planted[0].path).toBe('/Resources/0/ResourceType');
  });

  it('writes the name alone for a space with nothing else, on every rendering', () => {
    const { app } = fixture();
    const s = new Space(app, 'Min', { resourceId: 'Min', name: 'Min' });
    const body = { AwsAccountId: account, SpaceId: 'Min', Name: 'Min' };
    expect(s.toCliInput(CliOperation.CREATE)).toEqual(body);
    expect(s.toCliInput(CliOperation.UPDATE)).toEqual(body);
    expect(s.toCloudFormation()).toEqual({ cfnType: 'AWS::QuickSight::Space', properties: body });
    expect(s.toDefinition()).toEqual({ Name: 'Min' });
    expect(s.toPermissionsCliInput()).toBeUndefined();
    expect(s.dependencies()).toEqual([]);
    expect(s.resources).toEqual([]);
    expect(s.validate()).toEqual([]);
  });

  it('writes an empty resource list as given in the template and nowhere else, because the schema sets no minimum', () => {
    const { app } = fixture();
    const s = new Space(app, 'None', { resourceId: 'None', name: 'None', resources: [] });
    expect(s.toDefinition()).toEqual({ Name: 'None', Resources: [] });
    expect(s.toCloudFormation().properties).toEqual({
      AwsAccountId: account,
      SpaceId: 'None',
      Name: 'None',
      Resources: [],
    });
    expect(s.toCliInput(CliOperation.CREATE)).not.toHaveProperty('Resources');
    expect(validateResourceProperties('Space', s.toCloudFormation().properties)).toEqual([]);
    expect(s.dependencies()).toEqual([]);
  });

  // An empty description is a value the service takes: the Description of both CreateSpace and UpdateSpace says "Length Constraints:
  // Minimum length of 0. Maximum length of 1000." (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateSpace.html and
  // https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateSpace.html, read 2026-12-02), so it is written on both requests.
  it('accepts an empty tag value and an empty description, which the Space schema admits where the other types refuse them', () => {
    const { app } = fixture();
    const s = new Space(app, 'Blank', {
      resourceId: 'Blank',
      name: 'Blank',
      description: '',
      tags: { team: '' },
    });
    const properties = s.toCloudFormation().properties;
    expect(properties.Tags).toEqual([{ Key: 'team', Value: '' }]);
    expect(properties.Description).toBe('');
    expect(s.toCliInput(CliOperation.CREATE).Description).toBe('');
    expect(s.toCliInput(CliOperation.UPDATE).Description).toBe('');
    expect(validateResourceProperties('Space', properties)).toEqual([]);
    // Control: a Folder, whose schema requires a value of 1 or more characters, flags the same tag at its own path.
    const folder = validateResourceProperties('Folder', {
      AwsAccountId: account,
      FolderId: 'f',
      Tags: [{ Key: 'team', Value: '' }],
    });
    expect(folder).toEqual([
      { path: '/Tags/0/Value', message: 'string length 0 outside [1, 256]' },
    ]);
  });

  it('holds the template to the registry bounds that differ for a Space: 200 tags and no minimum, 20 actions per grant', () => {
    const base = { AwsAccountId: account, SpaceId: 'Hub', Name: 'n' };
    const tags = (n: number) => Array.from({ length: n }, (_, i) => ({ Key: `k${i}`, Value: 'v' }));
    const grant = (n: number) => ({
      Principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/g',
      Actions: Array.from({ length: n }, (_, i) => `quicksight:Action${i}`),
    });
    expect(validateResourceProperties('Space', { ...base, Tags: tags(200) })).toEqual([]);
    expect(validateResourceProperties('Space', { ...base, Tags: [] })).toEqual([]);
    expect(validateResourceProperties('Space', { ...base, Tags: tags(201) })).toEqual([
      { path: '/Tags', message: 'array length 201 outside [0, 200]' },
    ]);
    // Control: a Folder's schema sets a minimum of 1, so the same empty list is flagged there and the Space's absence of one is
    // a fact of its schema.
    expect(
      validateResourceProperties('Folder', { AwsAccountId: account, FolderId: 'f', Tags: [] }),
    ).toEqual([{ path: '/Tags', message: 'array length 0 outside [1, 200]' }]);
    expect(validateResourceProperties('Space', { ...base, Permissions: [grant(20)] })).toEqual([]);
    expect(validateResourceProperties('Space', { ...base, Permissions: [grant(21)] })).toEqual([
      { path: '/Permissions/0/Actions', message: 'array length 21 outside [1, 20]' },
    ]);
  });

  it('has no reshape and no rename in the generated tables, which is why the request body is the two members as they are', () => {
    expect(API_RESOURCE_ROOTS.Space).toBe('SpaceResource');
    // Control: the table is keyed by the resource's short name, the key a Space entry would have, so the line below can fail.
    expect(Object.keys(API_RESHAPES)).toContain('TopicV2');
    expect(Object.keys(API_RESHAPES)).not.toContain('Space');
  });

  it('accepts the stated bounds, counts characters and not UTF-16 units, and writes the id as the service spells it', () => {
    const { app } = fixture();
    const wide = String.fromCodePoint(0x1f600);
    const id = 'a-B_9.=+'.repeat(32);
    const s = new Space(app, 'Bounds', {
      resourceId: id,
      // 128 and 512 characters that are 256 and 1,024 UTF-16 units: the service bounds characters.
      name: wide.repeat(128),
      description: wide.repeat(512),
    });
    expect(id).toHaveLength(256);
    // Control: the description is over 512 UTF-16 units, so a check that counted units would have refused it.
    expect(wide.repeat(512)).toHaveLength(1024);
    expect(s.resourceId).toBe(id);
    expect(s.toDefinition()).toEqual({ Name: wide.repeat(128), Description: wide.repeat(512) });
    expect(s.toCliInput(CliOperation.CREATE).SpaceId).toBe(id);
    // The generated validator is the second line and counts characters the same way: the template of 128 emoji, 256 UTF-16 units, has
    // no violation, so a validator that counted units would flag it, and one more character is flagged, so the pass is no dead check.
    const properties = s.toCloudFormation().properties;
    expect(validateResourceProperties('Space', properties)).toEqual([]);
    expect(validateResourceProperties('Space', { ...properties, Name: wide.repeat(129) })).toEqual([
      { path: '/Name', message: 'string length 129 outside [1, 128]' },
    ]);
    expect(
      validateResourceProperties('Space', { ...properties, Description: wide.repeat(513) }),
    ).toEqual([{ path: '/Description', message: 'string length 513 outside [0, 512]' }]);
  });

  it('refuses a bad id, a bad shape or bound of any prop, a resource entry that is not exactly one reference of its type, a placeholder arn and a resource of another app, and leaves no node', () => {
    const { app, orders, sales } = fixture();
    const other = fixture();
    const theme = new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    // An Analysis is built like a Dashboard and its arn kind reads like one, but it is not one: `analysis/<id>` written under
    // DASHBOARD would be the wrong ResourceType for the service.
    const analysis = new Analysis(app, 'Explore', {
      resourceId: 'Explore',
      name: 'Explore',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    const before = app.resources();
    const types = 'TOPIC, DASHBOARD, KNOWLEDGE_BASE, ACTION_CONNECTOR, DATA_SET';
    const ref = { resourceType: 'DATA_SET', resource: orders };
    const arn = { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase };
    const entry =
      'an entry must be an object with a resourceType and exactly one of resource or resourceArn';
    const idText = (id: string) =>
      `resourceId "${id}" must match ^[0-9a-zA-Z_=.+-]+$ and be at most 256 characters`;
    // Each row is the props overrides over a valid base and the text that follows the construct path.
    const rows: Array<[{ [key: string]: unknown }, string]> = [
      [{ resourceId: 'bad/id' }, idText('bad/id')],
      [{ resourceId: 'has space' }, idText('has space')],
      [{ resourceId: 'café' }, idText('café')],
      [{ resourceId: 'a:b' }, idText('a:b')],
      [{ resourceId: 'i'.repeat(257) }, idText('i'.repeat(257))],
      [{ resourceId: '' }, 'resourceId must not be empty'],
      [{ name: undefined }, 'name must be 1 to 128 characters'],
      [{ name: null }, 'name must be 1 to 128 characters'],
      [{ name: 5 }, 'name must be 1 to 128 characters'],
      [{ name: '' }, 'name must be 1 to 128 characters'],
      [{ name: 'n'.repeat(129) }, 'name must be 1 to 128 characters'],
      [{ name: String.fromCodePoint(0x1f600).repeat(129) }, 'name must be 1 to 128 characters'],
      [{ description: 'd'.repeat(513) }, 'description must be a string of at most 512 characters'],
      [
        { description: String.fromCodePoint(0x1f600).repeat(513) },
        'description must be a string of at most 512 characters',
      ],
      [{ description: null }, 'description must be a string of at most 512 characters'],
      [{ description: 5 }, 'description must be a string of at most 512 characters'],
      [{ resources: null }, 'resources must be an array of SpaceResourceBinding entries'],
      [{ resources: 'Orders' }, 'resources must be an array of SpaceResourceBinding entries'],
      [{ resources: {} }, 'resources must be an array of SpaceResourceBinding entries'],
      [{ resources: [null] }, `resources[0]: ${entry}`],
      [{ resources: ['Orders'] }, `resources[0]: ${entry}`],
      [{ resources: [[]] }, `resources[0]: ${entry}`],
      // An entry that is an explicit `undefined` is refused where it stands. It is not a hole: the sparse array with a real hole
      // is its own row, after the table.
      [{ resources: [ref, undefined] }, `resources[1]: ${entry}`],
      // The type is one of the five of the registry schema, spelled as it is there.
      [
        { resources: [{ resourceArn: knowledgeBase }] },
        `resources[0]: resourceType must be one of ${types}, got undefined`,
      ],
      [
        { resources: [{ resourceType: 'dataset', resourceArn: knowledgeBase }] },
        `resources[0]: resourceType must be one of ${types}, got "dataset"`,
      ],
      [
        { resources: [{ resourceType: null, resourceArn: knowledgeBase }] },
        `resources[0]: resourceType must be one of ${types}, got null`,
      ],
      [
        { resources: [{ resourceType: 5, resourceArn: knowledgeBase }] },
        `resources[0]: resourceType must be one of ${types}, got number`,
      ],
      [
        { resources: [arn, { resourceType: 'TOPIC_V2', resourceArn: knowledgeBase }] },
        `resources[1]: resourceType must be one of ${types}, got "TOPIC_V2"`,
      ],
      // Exactly one reference.
      [
        { resources: [{ resourceType: 'DATA_SET' }] },
        'resources[0]: exactly one of resource or resourceArn is required',
      ],
      [
        { resources: [{ ...ref, resourceArn: orders.arn }] },
        'resources[0]: exactly one of resource or resourceArn is required',
      ],
      [
        { resources: [{ resourceType: 'KNOWLEDGE_BASE', resourceArn: 7 }] },
        'resources[0]: resourceArn must be a string',
      ],
      [
        { resources: [{ resourceType: 'KNOWLEDGE_BASE', resourceArn: null }] },
        'resources[0]: resourceArn must be a string',
      ],
      [
        { resources: [{ resourceType: 'KNOWLEDGE_BASE', resourceArn: '' }] },
        'resources[0]: resourceArn must not be empty; give an arn',
      ],
      [
        { resources: [{ resourceType: 'DASHBOARD', resourceArn: '' }] },
        'resources[0]: resourceArn must not be empty; give an arn or use resource:',
      ],
      // The dataset placeholder is a definition resource's; nothing resolves it for a Space.
      [
        { resources: [{ resourceType: 'DATA_SET', resourceArn: '${cfq:dataset:Orders}' }] },
        'resources[0]: resourceArn must be a real arn, not the dataset placeholder ${cfq:dataset:Orders}; bind a DataSet with resource:',
      ],
      // A reference that is given but is no resource of the type is refused by name: null is not absent, and a Theme of this very
      // app is a resource whose arn would otherwise be written as the arn of a data set.
      [
        { resources: [{ resourceType: 'DATA_SET', resource: null }] },
        'resources[0]: resource must be a DataSet construct for resourceType DATA_SET',
      ],
      [
        { resources: [{ resourceType: 'DATA_SET', resource: theme }] },
        'resources[0]: resource must be a DataSet construct for resourceType DATA_SET',
      ],
      [
        { resources: [{ resourceType: 'DATA_SET', resource: {} }] },
        'resources[0]: resource must be a DataSet construct for resourceType DATA_SET',
      ],
      [
        { resources: [{ resourceType: 'DASHBOARD', resource: orders }] },
        'resources[0]: resource must be a Dashboard construct for resourceType DASHBOARD',
      ],
      [
        { resources: [{ resourceType: 'DATA_SET', resource: sales }] },
        'resources[0]: resource must be a DataSet construct for resourceType DATA_SET',
      ],
      [
        { resources: [{ resourceType: 'TOPIC', resource: orders }] },
        'resources[0]: resource must be a Topic or TopicV2 construct for resourceType TOPIC',
      ],
      // The kinds closest to the one declared: an Analysis is no Dashboard, and neither a Dashboard nor a Theme is a Topic or a
      // TopicV2. Each would be written with the arn of a resource of another kind under the declared ResourceType.
      [
        { resources: [{ resourceType: 'DASHBOARD', resource: analysis }] },
        'resources[0]: resource must be a Dashboard construct for resourceType DASHBOARD',
      ],
      [
        { resources: [{ resourceType: 'TOPIC', resource: sales }] },
        'resources[0]: resource must be a Topic or TopicV2 construct for resourceType TOPIC',
      ],
      [
        { resources: [{ resourceType: 'TOPIC', resource: theme }] },
        'resources[0]: resource must be a Topic or TopicV2 construct for resourceType TOPIC',
      ],
      // A knowledge base and an action connector have no construct.
      [
        { resources: [{ resourceType: 'KNOWLEDGE_BASE', resource: orders }] },
        'resources[0]: KNOWLEDGE_BASE has no construct; give resourceArn',
      ],
      [
        { resources: [{ resourceType: 'ACTION_CONNECTOR', resource: null }] },
        'resources[0]: ACTION_CONNECTOR has no construct; give resourceArn',
      ],
      [
        { resources: [{ resourceType: 'DATA_SET', resource: other.orders }] },
        'depends on Orders, which belongs to a different QuickSightApp',
      ],
    ];
    rows.forEach(([override, tail], i) => {
      const id = `R${i}`;
      // The whole message: a row whose text is the start of another row's would pass on that row's message under `toThrow(text)`
      // (the KNOWLEDGE_BASE remedy, "give an arn", is the start of the DASHBOARD one, "give an arn or use resource:").
      expect(
        messageOf(
          () =>
            new Space(app, id, {
              resourceId: id,
              name: 'x',
              resources: [ref],
              ...override,
            } as never),
        ),
      ).toBe(`${id}: ${tail}`);
      // The refusal took its node out of the tree.
      expect(app.node.tryFindChild(id)).toBeUndefined();
    });
    expect(app.resources()).toEqual(before);
    // The ids are free again, and a valid Space under one of them is built.
    const ok = new Space(app, 'R0', { resourceId: 'R0', name: 'x', resources: [ref, arn] });
    expect(ok.name).toBe('x');
    expect(ok.toDefinition().Resources).toHaveLength(2);
    // A sparse array with a real hole is refused as the undefined entry it reads as.
    const sparse: unknown[] = [ref];
    sparse.length = 2;
    expect(
      messageOf(
        () =>
          new Space(app, 'Sparse', { resourceId: 'Sparse', name: 'x', resources: sparse } as never),
      ),
    ).toBe(`Sparse: resources[1]: ${entry}`);
    expect(app.node.tryFindChild('Sparse')).toBeUndefined();
  });

  it('renders what it checked: a props object, a resources array or an entry changed after construction changes nothing', () => {
    const { app, orders } = fixture();
    const entries: Array<{ resourceType: string; resource?: DataSet; resourceArn?: string }> = [
      { resourceType: 'DATA_SET', resource: orders },
      { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
    ];
    const props = {
      resourceId: 'Frozen',
      name: 'Frozen',
      description: 'checked',
      resources: entries,
    };
    const s = new Space(app, 'Frozen', props);
    const create = JSON.stringify(s.toCliInput(CliOperation.CREATE));
    const cfn = JSON.stringify(s.toCloudFormation());
    // A TypeScript caller can write through a readonly prop; the checks already ran, so none of this may reach the output.
    entries.push({ resourceType: 'KNOWLEDGE_BASE', resourceArn: connector });
    entries[1].resourceArn = 'changed';
    entries[0].resourceType = 'DASHBOARD';
    const loose = props as { [key: string]: unknown };
    loose.description = 'd'.repeat(900);
    loose.name = '';
    expect(JSON.stringify(s.toCliInput(CliOperation.CREATE))).toBe(create);
    expect(JSON.stringify(s.toCloudFormation())).toBe(cfn);
    // The public list is a fresh copy on every read: what was pushed into one read is gone from the next, and the entries are not
    // shared between two reads either.
    s.resources.push({ resourceType: 'KNOWLEDGE_BASE', resourceArn: connector });
    s.resources[0] = { resourceType: 'KNOWLEDGE_BASE', resourceArn: connector };
    expect(s.resources).toEqual([
      { resourceType: 'DATA_SET', resource: orders },
      { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
    ]);
    expect(s.resources).not.toBe(s.resources);
    expect(s.resources[0]).not.toBe(s.resources[0]);
    expect(s.node.root).toBe(app);
  });

  it('refuses an entry that is no plain object, because a copy of it holds none of its members: a class whose members are getters is refused by name and leaves no node', () => {
    const { app, orders } = fixture();
    const before = app.resources();
    // The members sit on the prototype as getters. Every check made through the entry's own reads passed, and the copy kept for
    // rendering (`{ ...entry }`) has no own members, so the space was built with an empty entry: no edge, no `ResourceArn`, no
    // `ResourceType`, and nothing for the CDK adapter to carry.
    class Binding implements SpaceResourceBinding {
      public get resourceType(): string {
        return 'DATA_SET';
      }
      public get resource(): DataSet {
        return orders;
      }
    }
    expect(
      () =>
        new Space(app, 'Getters', { resourceId: 'Getters', name: 'x', resources: [new Binding()] }),
    ).toThrow(
      'Getters: resources[0]: an entry must be a plain object, not an instance of Binding; give its resourceType and its resource or resourceArn in an object literal',
    );
    expect(app.node.tryFindChild('Getters')).toBeUndefined();
    expect(app.resources()).toEqual(before);
    // The same entry as an object literal is the way to write it.
    const ok = new Space(app, 'Getters', {
      resourceId: 'Getters',
      name: 'x',
      resources: [{ resourceType: 'DATA_SET', resource: orders }],
    });
    expect(ok.dependencies()).toEqual([orders]);
    expect(ok.toDefinition().Resources).toEqual([
      { ResourceArn: orders.arn, ResourceType: 'DATA_SET' },
    ]);
  });

  it('keeps what it judged: a proxy that hides its members from a copy is refused by name, and one that answers differently the second time is read once', () => {
    const { app, orders } = fixture();
    const before = app.resources();
    // A proxy over an empty object answers every read and lists no member: the checks read through it and passed, and the copy
    // was empty. It is a plain object by its prototype, so it is the copy that shows what it holds.
    const served: { [key: string]: unknown } = { resourceType: 'DATA_SET', resource: orders };
    const hidden = new Proxy({} as SpaceResourceBinding, {
      get: (_target, key) => served[key as string],
    });
    expect(
      () => new Space(app, 'Hidden', { resourceId: 'Hidden', name: 'x', resources: [hidden] }),
    ).toThrow(
      'Hidden: resources[0]: resourceType must be one of TOPIC, DASHBOARD, KNOWLEDGE_BASE, ACTION_CONNECTOR, DATA_SET, got undefined',
    );
    expect(app.node.tryFindChild('Hidden')).toBeUndefined();
    expect(app.resources()).toEqual(before);
    // A proxy that answers differently after the first read: the first answer is what the checks saw, so it is what is kept.
    const later = 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/after-the-check';
    const reads: string[] = [];
    const shifty = new Proxy(
      { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase } as SpaceResourceBinding,
      {
        get(target, key, receiver) {
          if (key === 'resourceArn') {
            reads.push('resourceArn');
            return reads.length === 1 ? target.resourceArn : later;
          }
          return Reflect.get(target, key, receiver);
        },
      },
    );
    const kept = new Space(app, 'Shifty', { resourceId: 'Shifty', name: 'x', resources: [shifty] });
    expect(reads).toHaveLength(1);
    expect(kept.toDefinition().Resources).toEqual([
      { ResourceArn: knowledgeBase, ResourceType: 'KNOWLEDGE_BASE' },
    ]);
    expect(kept.resources).toEqual([
      { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
    ]);
  });

  it('reads name, description and resources once each, so the props object cannot answer differently after the checks: getters on those props are kept as first read', () => {
    const { app } = fixture();
    // The three props the Space reads itself. `resourceId`, `permissions` and `tags` are read by the base class, which reads the id
    // in more than one statement (to judge it and to keep it), so a count of one holds for these three only.
    let nameReads = 0;
    let descriptionReads = 0;
    let resourceReads = 0;
    const props = {
      resourceId: 'Twice',
      get name(): string {
        nameReads += 1;
        return nameReads === 1 ? 'first' : '';
      },
      get description(): string {
        descriptionReads += 1;
        return descriptionReads === 1 ? 'checked' : 'd'.repeat(900);
      },
      get resources(): SpaceResourceBinding[] {
        resourceReads += 1;
        return [
          {
            resourceType: 'KNOWLEDGE_BASE',
            resourceArn: resourceReads === 1 ? knowledgeBase : connector,
          },
        ];
      },
    };
    const s = new Space(app, 'Twice', props);
    expect([nameReads, descriptionReads, resourceReads]).toEqual([1, 1, 1]);
    expect(s.name).toBe('first');
    expect(s.toCloudFormation().properties).toEqual({
      AwsAccountId: account,
      SpaceId: 'Twice',
      Name: 'first',
      Description: 'checked',
      Resources: [{ ResourceArn: knowledgeBase, ResourceType: 'KNOWLEDGE_BASE' }],
    });
  });

  it('copies an entry made without a prototype or with an own getter, and refuses one whose getter throws, by name and without a node', () => {
    const { app } = fixture();
    const before = app.resources();
    const bare = Object.assign(Object.create(null) as object, {
      resourceType: 'KNOWLEDGE_BASE',
      resourceArn: knowledgeBase,
    }) as SpaceResourceBinding;
    const prototypeless = new Space(app, 'Bare', {
      resourceId: 'Bare',
      name: 'x',
      resources: [bare],
    });
    expect(prototypeless.resources).toEqual([
      { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
    ]);
    // An own getter on an object literal is read once, by the copy, whose value is kept.
    let armReads = 0;
    const literal = {
      resourceType: 'KNOWLEDGE_BASE',
      get resourceArn(): string {
        armReads += 1;
        return knowledgeBase;
      },
    };
    const own = new Space(app, 'Own', { resourceId: 'Own', name: 'x', resources: [literal] });
    expect(armReads).toBe(1);
    expect(own.resources).toEqual([{ resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase }]);
    const throwing = {
      resourceType: 'DATA_SET',
      get resource(): DataSet {
        throw new Error('boom');
      },
    };
    expect(
      () => new Space(app, 'Boom', { resourceId: 'Boom', name: 'x', resources: [throwing] }),
    ).toThrow('Boom: resources[0]: an entry could not be read: boom');
    // The refusal took its node out of the tree: the two spaces built above are the only change.
    expect(app.node.tryFindChild('Boom')).toBeUndefined();
    expect(app.resources()).toEqual([...before, prototypeless, own]);
  });

  it('writes the create request, the template and the permissions request into the assembly, and orders the space after the resources it binds', () => {
    const outdir = join(dir, 'assembly');
    const { app, orders, sales, ask, askV1 } = fixture(outdir);
    const analysts = Permissions.group(app.identity, 'default', 'analysts', [
      'quicksight:DescribeSpace',
    ]);
    new Space(app, 'Hub', {
      resourceId: 'Hub',
      name: 'Sales hub',
      description: 'Ask about sales',
      resources: [
        { resourceType: 'DATA_SET', resource: orders },
        { resourceType: 'DASHBOARD', resource: sales },
        { resourceType: 'TOPIC', resource: ask },
        { resourceType: 'TOPIC', resource: askV1 },
        // Another account's data set (a 12-digit account, so it is the account and not the parse that tells it apart), and a version
        // of a dashboard this app does not hold: neither names a resource of this app. (A version of the app's own dashboard,
        // `dashboard/Sales/version/2`, is refused: see the rows below. So is a dataset arn under another resourceType.)
        {
          resourceType: 'DATA_SET',
          resourceArn: 'arn:aws:quicksight:us-east-1:444455556666:dataset/Orders',
        },
        {
          resourceType: 'DASHBOARD',
          resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:dashboard/Other/version/2',
        },
        { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
      ],
      permissions: [analysts],
      tags: { team: 'bi' },
    });
    const assembly = app.synth();
    const read = (name: string) => JSON.parse(readFileSync(join(assembly.directory, name), 'utf8'));
    const entry = assembly.manifest.resources.find((r) => r.resourceId === 'Hub')!;
    expect(entry.resourceType).toBe('Space');
    expect(entry.dependsOn).toEqual(['Ask', 'AskV1', 'Orders', 'Sales']);
    expect(entry.findings).toEqual([]);
    expect(read(entry.files.cliInput)).toEqual({
      AwsAccountId: account,
      SpaceId: 'Hub',
      Name: 'Sales hub',
      Description: 'Ask about sales',
    });
    const resources = Object.values(read(entry.files.template).Resources) as Array<{
      Type: string;
      Properties: { [key: string]: unknown };
    }>;
    expect(resources).toHaveLength(1);
    expect(resources[0].Type).toBe('AWS::QuickSight::Space');
    expect(Object.keys(resources[0].Properties).sort()).toEqual([
      'AwsAccountId',
      'Description',
      'Name',
      'Permissions',
      'Resources',
      'SpaceId',
      'Tags',
    ]);
    expect(validateResourceProperties('Space', resources[0].Properties)).toEqual([]);
    expect(read(entry.files.permissionsCliInput!)).toEqual({
      AwsAccountId: account,
      SpaceId: 'Hub',
      GrantPermissions: [{ Principal: analysts.principal, Actions: analysts.actions }],
    });
    // The Space comes after every resource it binds in the manifest's order. A resource that is not in the order reads -1, which is
    // less than every index, so the Space and each resource are first asserted to be in it.
    const order = assembly.manifest.resources.map((r) => r.resourceId);
    const hubAt = order.indexOf('Hub');
    expect(hubAt).toBeGreaterThanOrEqual(0);
    for (const bound of ['Orders', 'Sales', 'Ask', 'AskV1']) {
      const boundAt = order.indexOf(bound);
      expect(boundAt).toBeGreaterThanOrEqual(0);
      expect(boundAt).toBeLessThan(hubAt);
    }
  });

  // The arns a Space refuses, each with the id it names and how the refusal calls the resource. A path below a resource names the
  // resource: a version of a dashboard and an ingestion of a data set are written by hand like the resource's own arn, and add no edge.
  const IN_APP_ARNS = [
    ['DATA_SET', 'dataset/Orders', 'Orders', 'DataSet'],
    ['DATA_SET', 'dataset/Orders/ingestion/i-1', 'Orders', 'DataSet'],
    ['DASHBOARD', 'dashboard/Sales', 'Sales', 'Dashboard'],
    ['DASHBOARD', 'dashboard/Sales/version/2', 'Sales', 'Dashboard'],
    ['TOPIC', 'topic/Ask', 'Ask', 'Topic'],
    ['TOPIC', 'topic/AskV1', 'AskV1', 'Topic'],
  ] as const;

  it.each(IN_APP_ARNS)(
    'refuses at construction a %s resourceArn that names %s of this app when the resource is already built, with the member path and the remedy, and leaves no node',
    (resourceType, tail, id, noun) => {
      const { app } = fixture();
      const before = app.resources();
      let caught: unknown;
      try {
        new Space(app, 'Hub', {
          resourceId: 'Hub',
          name: 'Hub',
          resources: [
            { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
            { resourceType, resourceArn: `arn:aws:quicksight:us-east-1:123456789012:${tail}` },
          ],
        });
      } catch (e) {
        caught = e;
      }
      expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
      expect(caught as InAppDataSetArnError).toMatchObject({
        name: 'InAppDataSetArnError',
        message: `Hub resources[1].resourceArn: use \`resource:\` for an in-app ${noun}`,
        identifier: 'resources[1].resourceArn',
        resourceId: id,
        constructPath: 'Hub',
      });
      // The refusal took its node out of the tree, so the id is free again and the bound reference is the remedy.
      expect(app.node.tryFindChild('Hub')).toBeUndefined();
      expect(app.resources()).toEqual(before);
    },
  );

  it.each(IN_APP_ARNS)(
    'refuses at synth a %s resourceArn that names %s of this app when the Space is built first, with the member path and the remedy, and writes nothing',
    (resourceType, tail, id, noun) => {
      const outdir = join(dir, `refused-${id}-${tail.replace(/\W/g, '-')}`);
      const app = new QuickSightApp({ awsAccountId: account, region: 'us-east-1', outdir });
      // The Space is built before the resources it names, so its constructor has nothing to refuse and the pass reads the whole app.
      new Space(app, 'Hub', {
        resourceId: 'Hub',
        name: 'Hub',
        resources: [
          { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
          { resourceType, resourceArn: `arn:aws:quicksight:us-east-1:123456789012:${tail}` },
        ],
      });
      resourcesOf(app);
      let caught: unknown;
      try {
        app.synth();
      } catch (e) {
        caught = e;
      }
      expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
      expect(caught as InAppDataSetArnError).toMatchObject({
        name: 'InAppDataSetArnError',
        message: `Hub resources[1].resourceArn: use \`resource:\` for an in-app ${noun}`,
        identifier: 'resources[1].resourceArn',
        resourceId: id,
        constructPath: 'Hub',
      });
      expect(existsSync(outdir)).toBe(false);
    },
  );

  it('judges an arn below a resource as it judges the resource: by the account and region of the app and by the declared type', () => {
    const { app } = fixture();
    const build = (id: string, resourceType: string, resourceArn: string) =>
      new Space(app, id, { resourceId: id, name: id, resources: [{ resourceType, resourceArn }] });
    const at = (region: string, owner: string, tail: string) =>
      `arn:aws:quicksight:${region}:${owner}:${tail}`;
    // Not the app's: another region, another account, a dashboard the app does not hold, an id that only starts like one of
    // the app's, and the kinds that have no construct. None names a resource of this app. (A dashboard arn under TOPIC or
    // KNOWLEDGE_BASE is refused for its type, and an analysis arn under DASHBOARD for its kind, not accepted: see the mismatch
    // rows and the wrong-kind test.)
    const passes: Array<[string, string]> = [
      ['DASHBOARD', at('eu-west-1', account, 'dashboard/Sales/version/2')],
      ['DASHBOARD', at('us-east-1', '444455556666', 'dashboard/Sales/version/2')],
      ['DASHBOARD', at('us-east-1', account, 'dashboard/Other/version/2')],
      ['DASHBOARD', at('us-east-1', account, 'dashboard/Sales2/version/2')],
      ['DASHBOARD', at('us-east-1', account, 'dashboard/Sales2')],
      ['KNOWLEDGE_BASE', at('us-east-1', account, 'knowledgebase/Sales')],
      ['ACTION_CONNECTOR', at('us-east-1', account, 'actionconnector/Sales')],
    ];
    passes.forEach(([resourceType, arn], i) => {
      expect(() => build(`P${i}`, resourceType, arn)).not.toThrow();
      expect(app.node.tryFindChild(`P${i}`)).toBeDefined();
    });
    // Control, same app and same fixture: the app's own dashboard, as a version, is refused.
    expect(() =>
      build('Named', 'DASHBOARD', at('us-east-1', account, 'dashboard/Sales/version/2')),
    ).toThrow('Named resources[0].resourceArn: use `resource:` for an in-app Dashboard');
  });

  it('reads the declared type: an arn of the kind an entry declares that carries the id of a resource of another kind passes (`dashboard/Orders` where Orders is a DataSet, `dataset/Sales` and `topic/Sales` where Sales is a Dashboard), and the arn of a resource of the declared kind is refused', () => {
    const { app } = fixture();
    // The declared type, the arn segment it reads, the core types that stand for it, and how the refusal names it.
    const declared = [
      ['DATA_SET', 'dataset', [ResourceType.DATA_SET], 'DataSet'],
      ['DASHBOARD', 'dashboard', [ResourceType.DASHBOARD], 'Dashboard'],
      ['TOPIC', 'topic', [ResourceType.TOPIC, ResourceType.TOPIC_V2], 'Topic'],
    ] as const;
    // Every resource the app holds: a data source, a data set, a dashboard, a TopicV2 and a Topic, with the ids W, Orders, Sales,
    // Ask and AskV1. Each declared type is tried against the id of every one of them, so a matcher that read the id alone, or read
    // a resource of any kind, refuses a row that must pass.
    const held = app.resources();
    expect(held.map((r) => `${r.resourceType}:${r.resourceId}`).sort()).toEqual([
      'Dashboard:Sales',
      'DataSet:Orders',
      'DataSource:W',
      'Topic:AskV1',
      'TopicV2:Ask',
    ]);
    const refused: string[] = [];
    const passed: string[] = [];
    let n = 0;
    for (const [resourceType, segment, standsFor, noun] of declared) {
      for (const resource of held) {
        const id = `Declared${n++}`;
        const label = `${resourceType} ${segment}/${resource.resourceId}`;
        const build = () =>
          new Space(app, id, {
            resourceId: id,
            name: id,
            resources: [
              {
                resourceType,
                resourceArn: `arn:aws:quicksight:us-east-1:${account}:${segment}/${resource.resourceId}`,
              },
            ],
          });
        if (standsFor.some((type) => type === resource.resourceType)) {
          expect([label, messageOf(build)]).toEqual([
            label,
            `${id} resources[0].resourceArn: use \`resource:\` for an in-app ${noun}`,
          ]);
          expect(app.node.tryFindChild(id)).toBeUndefined();
          refused.push(label);
        } else {
          // Built: nothing is thrown, and the label names the row if something is.
          let thrown: string | undefined;
          try {
            build();
          } catch (error) {
            thrown = error instanceof Error ? error.message : String(error);
          }
          expect([label, thrown]).toEqual([label, undefined]);
          passed.push(label);
        }
      }
    }
    // The denominators: three types over five resources, of which exactly the resources of the declared kind are refused.
    expect(refused.sort()).toEqual([
      'DASHBOARD dashboard/Sales',
      'DATA_SET dataset/Orders',
      'TOPIC topic/Ask',
      'TOPIC topic/AskV1',
    ]);
    expect(passed).toHaveLength(11);
    expect(passed).toEqual(
      expect.arrayContaining([
        'DASHBOARD dashboard/Orders',
        'DATA_SET dataset/Sales',
        'TOPIC topic/Sales',
      ]),
    );
  });

  it('names the resource by the declared type when a DataSet and a Dashboard share one id: a dataset arn is refused as a DataSet and a dashboard arn as a Dashboard, whichever of the two the id also names', () => {
    const { app, orders } = fixture();
    // A Dashboard with the id of the data set: one id, two kinds of resource.
    new Dashboard(app, 'OrdersBoard', {
      resourceId: 'Orders',
      name: 'Orders',
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
    });
    const shared = app.resources().filter((r) => r.resourceId === 'Orders');
    expect(shared.map((r) => r.resourceType).sort()).toEqual(['DataSet', 'Dashboard'].sort());
    for (const [resourceType, segment, noun] of [
      ['DATA_SET', 'dataset', 'DataSet'],
      ['DASHBOARD', 'dashboard', 'Dashboard'],
    ] as const) {
      const id = `Shared${noun}`;
      const arn = `arn:aws:quicksight:us-east-1:${account}:${segment}/Orders`;
      let caught: unknown;
      try {
        new Space(app, id, {
          resourceId: id,
          name: id,
          resources: [{ resourceType, resourceArn: arn }],
        });
      } catch (e) {
        caught = e;
      }
      expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
      expect(caught as InAppDataSetArnError).toMatchObject({
        message: `${id} resources[0].resourceArn: use \`resource:\` for an in-app ${noun}`,
        resourceId: 'Orders',
        identifier: 'resources[0].resourceArn',
        constructPath: id,
      });
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
  });

  it('refuses the in-app arn of a resource that is built after the Space too, because the pass reads the whole app', () => {
    const outdir = join(dir, 'refused-later');
    const app = new QuickSightApp({ awsAccountId: account, region: 'us-east-1', outdir });
    new Space(app, 'Hub', {
      resourceId: 'Hub',
      name: 'Hub',
      resources: [
        {
          resourceType: 'TOPIC',
          resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:topic/Late',
        },
      ],
    });
    new TopicV2(app, 'Late', { resourceId: 'Late', name: 'Late' });
    expect(() => app.synth()).toThrow(
      'Hub resources[0].resourceArn: use `resource:` for an in-app Topic',
    );
    expect(existsSync(outdir)).toBe(false);
  });

  // The arns the shape check refuses: the resource segment of the arn is one of the three the constructs cover, and the entry
  // declares another type. The in-app check reads the segment of the declared type only, so without this the arn names a resource
  // of the app (or of another account) that nothing refuses and no edge orders.
  const MISMATCHES = [
    ['TOPIC', 'dataset/Orders', 'dataset', 'DATA_SET'],
    ['TOPIC', 'dashboard/Sales/version/2', 'dashboard', 'DASHBOARD'],
    ['KNOWLEDGE_BASE', 'dashboard/Sales/version/2', 'dashboard', 'DASHBOARD'],
    ['ACTION_CONNECTOR', 'topic/Ask', 'topic', 'TOPIC'],
    ['DATA_SET', 'dashboard/Sales', 'dashboard', 'DASHBOARD'],
    ['DASHBOARD', 'dataset/Orders/ingestion/i-1', 'dataset', 'DATA_SET'],
    ['DASHBOARD', 'topic/Ask', 'topic', 'TOPIC'],
  ] as const;

  it.each(MISMATCHES)(
    'refuses a %s entry whose arn is %s, naming the entry, the type and the "%s/" segment, and leaves no node',
    (resourceType, tail, segment, expected) => {
      const { app } = fixture();
      const before = app.resources();
      expect(
        () =>
          new Space(app, 'Hub', {
            resourceId: 'Hub',
            name: 'Hub',
            resources: [
              { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
              { resourceType, resourceArn: `arn:aws:quicksight:us-east-1:123456789012:${tail}` },
            ],
          }),
      ).toThrow(
        `Hub: resources[1]: resourceType ${resourceType} does not match resourceArn, whose resource segment is "${segment}/": a "${segment}/" arn is resourceType ${expected}`,
      );
      expect(app.node.tryFindChild('Hub')).toBeUndefined();
      expect(app.resources()).toEqual(before);
    },
  );

  it('refuses a mismatched type for an arn of another account too, and accepts the matching type for the same arn', () => {
    const { app } = fixture();
    const elsewhere = 'arn:aws:quicksight:us-east-1:444455556666:dataset/Orders';
    expect(
      () =>
        new Space(app, 'Wrong', {
          resourceId: 'Wrong',
          name: 'Wrong',
          resources: [{ resourceType: 'TOPIC', resourceArn: elsewhere }],
        }),
    ).toThrow(
      'Wrong: resources[0]: resourceType TOPIC does not match resourceArn, whose resource segment is "dataset/": a "dataset/" arn is resourceType DATA_SET',
    );
    const right = new Space(app, 'Right', {
      resourceId: 'Right',
      name: 'Right',
      resources: [{ resourceType: 'DATA_SET', resourceArn: elsewhere }],
    });
    expect(right.toDefinition().Resources).toEqual([
      { ResourceArn: elsewhere, ResourceType: 'DATA_SET' },
    ]);
  });

  it('refuses a resourceArn of another kind under a type that has a construct, as it refuses a construct of another kind: an analysis arn under DASHBOARD, of this app or of another account, and leaves no node', () => {
    const { app, orders } = fixture();
    // The Analysis the `resource:` row refuses under DASHBOARD, here written by hand.
    const analysis = new Analysis(app, 'Explore', {
      resourceId: 'Explore',
      name: 'Explore',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    expect(analysis.arn).toBe('arn:aws:quicksight:us-east-1:123456789012:analysis/Explore');
    const before = app.resources();
    const build = (id: string, resourceType: string, resourceArn: string) => () =>
      new Space(app, id, { resourceId: id, name: id, resources: [{ resourceType, resourceArn }] });
    const refused: Array<[string, string]> = [
      ['InAppAnalysis', analysis.arn],
      // The id of the app's Dashboard under the `analysis/` segment, the row that used to pass.
      ['SalesAsAnalysis', 'arn:aws:quicksight:us-east-1:123456789012:analysis/Sales'],
      ['ElsewhereAnalysis', 'arn:aws:quicksight:us-east-1:444455556666:analysis/Explore'],
    ];
    for (const [id, resourceArn] of refused) {
      expect([id, messageOf(build(id, 'DASHBOARD', resourceArn))]).toEqual([
        id,
        `${id}: resources[0]: resourceArn must be a dashboard arn for resourceType DASHBOARD`,
      ]);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    expect(app.resources()).toEqual(before);
    // Controls, so what is refused is the kind and not the entry: a version below a dashboard of another account is a dashboard
    // arn and is built, a value that is one whole token is not known yet and is built, and a type with no construct reads no
    // kind, so the same analysis arn under KNOWLEDGE_BASE is built.
    const version = 'arn:aws:quicksight:us-east-1:444455556666:dashboard/Sales/version/2';
    expect(build('Version', 'DASHBOARD', version)).not.toThrow();
    expect(build('Opaque', 'DASHBOARD', '${Token[TOKEN.1]}')).not.toThrow();
    expect(build('AsKnowledgeBase', 'KNOWLEDGE_BASE', analysis.arn)).not.toThrow();
  });

  it('refuses at construction a DATA_SET resourceArn that is the bare id of a data set of this app, which is no dataset arn: the registry schema sets no pattern on ResourceArn, so synth() would write it as given', () => {
    const { app, orders } = fixture();
    expect(orders.resourceId).toBe('Orders');
    const before = app.resources();
    expect(
      messageOf(
        () =>
          new Space(app, 'Bare', {
            resourceId: 'Bare',
            name: 'Bare',
            resources: [{ resourceType: 'DATA_SET', resourceArn: 'Orders' }],
          }),
      ),
    ).toBe('Bare: resources[0]: resourceArn must be a dataset arn for resourceType DATA_SET');
    expect(app.node.tryFindChild('Bare')).toBeUndefined();
    expect(app.resources()).toEqual(before);
    // The registry validator, which CFQ-SCHEMA-001 runs at synth, holds ResourceArn to being a string and nothing more, so the
    // constructor is the one place a bare id is refused: the template body that carries it has no violation.
    expect(
      validateResourceProperties('Space', {
        AwsAccountId: account,
        SpaceId: 'Bare',
        Name: 'Bare',
        Resources: [{ ResourceArn: 'Orders', ResourceType: 'DATA_SET' }],
      }),
    ).toEqual([]);
  });

  it.each([
    ['DATA_SET', 'dataset', 'Orders', 'DataSet'],
    ['DASHBOARD', 'dashboard', 'Sales', 'Dashboard'],
    ['TOPIC', 'topic', 'Ask', 'Topic'],
  ] as const)(
    'in an app with no account and no region, refuses a %s arn of the id of its own resource in another account and in another region: the matcher compares the trailing id only, because under an incomplete identity the fields are not known to differ',
    (resourceType, segment, id, noun) => {
      const app = new QuickSightApp({ outdir: join(dir, `no-identity-${segment}`) });
      resourcesOf(app);
      const arns = {
        OtherAccount: `arn:aws:quicksight:us-east-1:444455556666:${segment}/${id}`,
        OtherRegion: `arn:aws:quicksight:eu-west-1:123456789012:${segment}/${id}`,
      };
      for (const [name, arn] of Object.entries(arns)) {
        expect(
          () =>
            new Space(app, name, {
              resourceId: name,
              name,
              resources: [{ resourceType, resourceArn: arn }],
            }),
        ).toThrow(`${name} resources[0].resourceArn: use \`resource:\` for an in-app ${noun}`);
        expect(app.node.tryFindChild(name)).toBeUndefined();
      }
    },
  );

  // What the matcher does in an app that knows its account or its region but not both. The shared rule (`inAppIdOf` in arn.ts,
  // pinned for the data set by arn.test.ts) compares the arn's account and region only when the app knows both; with either unset
  // the trailing id alone decides. So an arn of another account (in an app that knows its account) or of another region (in an app
  // that knows its region) that carries the id of a resource of the app is REFUSED there, though the arn differs in the field the
  // app knows. A Space follows the rule as every in-app check does; it makes no exception of its own.
  const PARTIAL_KINDS = [
    ['DATA_SET', 'dataset', 'Orders', 'DataSet'],
    ['DASHBOARD', 'dashboard', 'Sales', 'Dashboard'],
    ['TOPIC', 'topic', 'Ask', 'Topic'],
  ] as const;
  const refusesElsewhere = (
    identity: { awsAccountId?: string; region?: string },
    slug: string,
    resourceType: string,
    segment: string,
    id: string,
    noun: string,
  ): void => {
    const app = new QuickSightApp({ ...identity, outdir: join(dir, `${slug}-${segment}`) });
    resourcesOf(app);
    const arns = {
      OtherAccount: `arn:aws:quicksight:us-east-1:444455556666:${segment}/${id}`,
      OtherRegion: `arn:aws:quicksight:eu-west-1:123456789012:${segment}/${id}`,
    };
    for (const [name, arn] of Object.entries(arns)) {
      expect(
        messageOf(
          () =>
            new Space(app, name, {
              resourceId: name,
              name,
              resources: [{ resourceType, resourceArn: arn }],
            }),
        ),
      ).toBe(`${name} resources[0].resourceArn: use \`resource:\` for an in-app ${noun}`);
      expect(app.node.tryFindChild(name)).toBeUndefined();
    }
  };

  it.each(PARTIAL_KINDS)(
    'in an app with an account and no region, refuses a %s arn of the id of its own resource in another account and in another region: the shared rule compares the account and the region only when the app knows both, so the account this app knows is not read and the trailing id alone decides',
    (resourceType, segment, id, noun) => {
      refusesElsewhere({ awsAccountId: account }, 'account-only', resourceType, segment, id, noun);
    },
  );

  it.each(PARTIAL_KINDS)(
    'in an app with a region and no account, refuses a %s arn of the id of its own resource in another account and in another region: the shared rule compares the account and the region only when the app knows both, so the region this app knows is not read and the trailing id alone decides',
    (resourceType, segment, id, noun) => {
      refusesElsewhere({ region: 'us-east-1' }, 'region-only', resourceType, segment, id, noun);
    },
  );

  it.each(IN_APP_ARNS)(
    'returns for %s %s the refusal that synth() throws, so the CDK adapter, which asks for it, throws the same error with the same text',
    (resourceType, tail, id, noun) => {
      const outdir = join(dir, `returned-${id}-${tail.replace(/\W/g, '-')}`);
      const app = new QuickSightApp({ awsAccountId: account, region: 'us-east-1', outdir });
      const hub = new Space(app, 'Hub', {
        resourceId: 'Hub',
        name: 'Hub',
        resources: [
          { resourceType, resourceArn: `arn:aws:quicksight:us-east-1:123456789012:${tail}` },
        ],
      });
      // Nothing the arn names is built yet.
      expect(hub._inAppArnRefusal()).toBeUndefined();
      resourcesOf(app);
      const refusal = hub._inAppArnRefusal();
      expect(InAppDataSetArnError.isInAppDataSetArnError(refusal)).toBe(true);
      expect(refusal).toMatchObject({
        name: 'InAppDataSetArnError',
        message: `Hub resources[0].resourceArn: use \`resource:\` for an in-app ${noun}`,
        identifier: 'resources[0].resourceArn',
        resourceId: id,
        constructPath: 'Hub',
      });
      expect(() => app.synth()).toThrow(refusal!.message);
    },
  );

  it('judges an app with no account and no region by the id alone, in the judgment the adapter asks for and in synth()', () => {
    const outdir = join(dir, 'refused-no-identity');
    const app = new QuickSightApp({ outdir });
    const hub = new Space(app, 'Hub', {
      resourceId: 'Hub',
      name: 'Hub',
      resources: [
        {
          resourceType: 'TOPIC',
          resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:topic/Late',
        },
      ],
    });
    expect(hub._inAppArnRefusal()).toBeUndefined();
    const late = new TopicV2(app, 'Late', { resourceId: 'Late', name: 'Late' });
    // The topic's own arn holds placeholders, so no comparison of arn strings can match the one written.
    expect(late.arn).toBe('arn:aws:quicksight:{{region}}:{{account}}:topic/Late');
    expect(hub._inAppArnRefusal()?.message).toBe(
      'Hub resources[0].resourceArn: use `resource:` for an in-app Topic',
    );
    expect(() => app.synth()).toThrow(
      'Hub resources[0].resourceArn: use `resource:` for an in-app Topic',
    );
    expect(existsSync(outdir)).toBe(false);
  });

  it('refuses by name, and leaves no node, a read of the props, of the list or of an entry that throws', () => {
    const { app, orders } = fixture();
    const before = app.resources();
    const ref = { resourceType: 'DATA_SET', resource: orders };
    // Props whose one member is a getter that throws; a spread would call the getter, so the member is defined on the object.
    const throwing = (member: string) =>
      Object.defineProperty({ resourceId: 'X', name: 'x', resources: [ref] }, member, {
        get(): never {
          throw new Error(`${member} boom`);
        },
        enumerable: true,
      });
    // A list that is an array to `Array.isArray` and throws on one read of it.
    const listThrowing = (key: string) =>
      new Proxy([ref, ref], {
        get(target, prop, receiver) {
          if (prop === key) {
            throw new Error(`${key} trap`);
          }
          return Reflect.get(target, prop, receiver);
        },
      });
    const entryThrowing = (handler: ProxyHandler<object>) =>
      new Proxy({ resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase }, handler);
    const brandThrows = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('brand trap');
        },
      },
    );
    const rows: Array<[string, unknown, string]> = [
      ['name getter', throwing('name'), 'name could not be read: name boom'],
      [
        'description getter',
        throwing('description'),
        'description could not be read: description boom',
      ],
      ['resources getter', throwing('resources'), 'resources could not be read: resources boom'],
      [
        'length trap',
        { resourceId: 'X', name: 'x', resources: listThrowing('length') },
        'resources could not be read: length trap',
      ],
      [
        'index trap',
        { resourceId: 'X', name: 'x', resources: listThrowing('1') },
        'resources[1]: an entry could not be read: 1 trap',
      ],
      [
        'prototype trap on an entry',
        {
          resourceId: 'X',
          name: 'x',
          resources: [
            entryThrowing({
              getPrototypeOf() {
                throw new Error('getPrototypeOf trap');
              },
            }),
          ],
        },
        'resources[0]: an entry could not be read: getPrototypeOf trap',
      ],
      [
        'keys trap on an entry',
        {
          resourceId: 'X',
          name: 'x',
          resources: [
            entryThrowing({
              ownKeys() {
                throw new Error('ownKeys trap');
              },
            }),
          ],
        },
        'resources[0]: an entry could not be read: ownKeys trap',
      ],
      [
        'brand test on a resource',
        {
          resourceId: 'X',
          name: 'x',
          resources: [{ resourceType: 'DATA_SET', resource: brandThrows }],
        },
        'resources[0].resource could not be read: brand trap',
      ],
    ];
    for (const [label, props, tail] of rows) {
      // One id for every row: a refusal that left its node in the tree would fail the next row with "There is already a Construct".
      expect(() => new Space(app, 'X', props as never)).toThrow(`X: ${tail}`);
      // The refusal took its node out of the tree (the label names the row if this fails).
      expect([label, app.node.tryFindChild('X')]).toEqual([label, undefined]);
    }
    expect(app.resources()).toEqual(before);
    // A revoked proxy is not an array to `Array.isArray`, which throws on it.
    const revoked = Proxy.revocable([ref], {});
    revoked.revoke();
    expect(
      () =>
        new Space(app, 'Revoked', { resourceId: 'Revoked', name: 'x', resources: revoked.proxy }),
    ).toThrow(/^Revoked: resources could not be read: /);
    expect(app.node.tryFindChild('Revoked')).toBeUndefined();
    // Control: the same props with nothing that throws are built, so each refusal above is the read and not the props.
    expect(
      new Space(app, 'Fine', { resourceId: 'Fine', name: 'x', resources: [ref] }).resources,
    ).toEqual([ref]);
  });

  it('names the real shape of an entry whose members it cannot copy: an anonymous class, an inherited constructor, and a prototype chain that ends in a prototype with no prototype', () => {
    const { app } = fixture();
    const before = app.resources();
    const tail = (shape: string) =>
      `an entry must be a plain object, not ${shape}; give its resourceType and its resource or resourceArn in an object literal`;
    // (a) A class with no name: the serializer's own wording for it.
    const Anonymous = (() => class {})();
    // (b) An object made over a plain prototype: its `constructor` is the inherited `Object`, which is not its class.
    const inherited = Object.create({ resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase });
    // (c) Members held on a prototype that itself has no prototype: `isPlainObject` admits the chain, a copy drops the members, and
    // the refusal would read "got undefined" for a member the entry answers to.
    const holder = Object.create(null) as object;
    Object.defineProperties(holder, {
      resourceType: { get: () => 'KNOWLEDGE_BASE', enumerable: true },
      resourceArn: { get: () => knowledgeBase, enumerable: true },
    });
    const chained = Object.create(holder);
    const rows: Array<[string, unknown, string]> = [
      ['Anonymous', new Anonymous(), 'an instance of an anonymous class'],
      ['Inherited', inherited, 'an object with a non-plain prototype'],
      ['Chained', chained, 'an object with a non-plain prototype'],
    ];
    for (const [id, entry, shape] of rows) {
      expect(
        () => new Space(app, id, { resourceId: id, name: 'x', resources: [entry] } as never),
      ).toThrow(`${id}: resources[0]: ${tail(shape)}`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    expect(app.resources()).toEqual(before);
  });

  it('refuses an instance of a class even when it holds its members as own properties: what decides is the prototype, so no class instance is a plain object', () => {
    const { app } = fixture();
    const before = app.resources();
    // The members are own data properties here, set by the constructor, so a copy of this entry would lose nothing and a rule that
    // refused only an entry whose members it does not own would build it. The rule is the prototype's (`isPlainObject`): an
    // instance of any class is refused, the one that owns its members and the one that holds them as getters alike.
    class Entry {
      constructor(
        public resourceType: string,
        public resourceArn: string,
      ) {}
    }
    const owned = new Entry('KNOWLEDGE_BASE', knowledgeBase);
    expect(Object.getOwnPropertyNames(owned).sort()).toEqual(['resourceArn', 'resourceType']);
    expect(
      messageOf(
        () => new Space(app, 'Owned', { resourceId: 'Owned', name: 'x', resources: [owned] }),
      ),
    ).toBe(
      'Owned: resources[0]: an entry must be a plain object, not an instance of Entry; give its resourceType and its resource or resourceArn in an object literal',
    );
    expect(app.node.tryFindChild('Owned')).toBeUndefined();
    expect(app.resources()).toEqual(before);
    // Control: the same two members in an object literal are built, so the refusal above is the class and not the members.
    const literal = new Space(app, 'Owned', {
      resourceId: 'Owned',
      name: 'x',
      resources: [{ resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase }],
    });
    expect(literal.resources).toEqual([
      { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
    ]);
  });

  it("copies an object literal made in another realm, whose prototype is that realm's own Object.prototype: it is a plain object whichever realm made it, and it owns its members", () => {
    const { app } = fixture();
    const foreign = runInNewContext(
      `({ resourceType: 'KNOWLEDGE_BASE', resourceArn: '${knowledgeBase}' })`,
    ) as SpaceResourceBinding;
    // Control: it is another realm's literal, not this one's.
    expect(Object.getPrototypeOf(foreign)).not.toBe(Object.prototype);
    const s = new Space(app, 'Foreign', { resourceId: 'Foreign', name: 'x', resources: [foreign] });
    expect(s.resources).toEqual([{ resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase }]);
  });

  it('judges the grants and the tags as the template writes them: a list the template leaves out, because it is empty, is not judged either', () => {
    const { app } = fixture();
    const analysts = Permissions.group(app.identity, 'default', 'analysts', [
      'quicksight:DescribeSpace',
    ]);
    // The spy passes every call through to the validator. Building a Space calls it once, from the registry check of the grants
    // and the tags, so each recorded call holds the object that check judged.
    const judge = jest.spyOn(generatedValidators, 'validateResourceProperties');
    let calls: Array<Parameters<typeof validateResourceProperties>>;
    let spaces: Space[];
    try {
      spaces = [
        new Space(app, 'Plain', { resourceId: 'Plain', name: 'x' }),
        new Space(app, 'TagsOnly', { resourceId: 'TagsOnly', name: 'x', tags: { team: 'bi' } }),
        new Space(app, 'Full', {
          resourceId: 'Full',
          name: 'x',
          permissions: [analysts],
          tags: { team: 'bi' },
        }),
      ];
      calls = [...judge.mock.calls];
    } finally {
      judge.mockRestore();
    }
    // One judgment per Space: a spy that missed the call fails here, and not at the comparisons below.
    expect(calls.map(([resourceType]) => resourceType)).toEqual(['Space', 'Space', 'Space']);
    // The grants and the tags as members of an object: the object judged and the template must hold the same ones.
    const lists = (properties: unknown) =>
      Object.fromEntries(
        Object.entries(properties as { [key: string]: unknown }).filter(
          ([member]) => member === 'Permissions' || member === 'Tags',
        ),
      );
    spaces.forEach((space, i) => {
      expect([space.node.id, lists(calls[i][1])]).toStrictEqual([
        space.node.id,
        lists(space.toCloudFormation().properties),
      ]);
    });
    // Control: the full space's grants and tags are judged, so its comparison is not one of two empty objects.
    expect(Object.keys(lists(calls[2][1]))).toEqual(['Permissions', 'Tags']);
  });

  it('refuses a template the registry would: 201 tags, and a grant of 21 actions, which the rules never read because the definition holds neither (registry bounds: Tags maxItems 200, Actions maxItems 20)', () => {
    const { app } = fixture();
    const tags = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'v']));
    const grant = (n: number) => [
      {
        principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/g',
        actions: Array.from({ length: n }, (_, i) => `quicksight:Action${i}`),
      },
    ];
    expect(
      () => new Space(app, 'Tags201', { resourceId: 'Tags201', name: 'x', tags: tags(201) }),
    ).toThrow(
      "Tags201: the template's /Tags is outside the registry schema's bounds: array length 201 outside [0, 200]",
    );
    expect(
      () => new Space(app, 'Grant21', { resourceId: 'Grant21', name: 'x', permissions: grant(21) }),
    ).toThrow(
      "Grant21: the template's /Permissions/0/Actions is outside the registry schema's bounds: array length 21 outside [1, 20]",
    );
    expect(app.node.tryFindChild('Tags201')).toBeUndefined();
    expect(app.node.tryFindChild('Grant21')).toBeUndefined();
    // The bounds themselves are held: 200 tags and 20 actions are built, and the template they render passes the registry validator
    // (no synth() runs in this test).
    const edge = new Space(app, 'Edge', {
      resourceId: 'Edge',
      name: 'x',
      tags: tags(200),
      permissions: grant(20),
    });
    expect(validateResourceProperties('Space', edge.toCloudFormation().properties)).toEqual([]);
  });

  it('refuses a template under the registry minimums too: a grant with no action, a tag with an empty key and a grant with an empty principal, and leaves no node (registry bounds: Actions minItems 1, Tag Key minLength 1, Principal minLength 1)', () => {
    const { app } = fixture();
    const before = app.resources();
    // The helper of the test above: `grant(0)` is one grant with no action, a plain object that no `Permissions` helper made
    // (`Permissions.principal` refuses an empty action list), so the registry check is where it is judged.
    const grant = (n: number) => [
      {
        principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/g',
        actions: Array.from({ length: n }, (_, i) => `quicksight:Action${i}`),
      },
    ];
    // Each row is the props overrides, the path of the member the template writes outside its bounds, and the validator's message.
    const rows: Array<[string, { [key: string]: unknown }, string, string]> = [
      [
        'Grant0',
        { permissions: grant(0) },
        '/Permissions/0/Actions',
        'array length 0 outside [1, 20]',
      ],
      ['EmptyKey', { tags: { '': 'v' } }, '/Tags/0/Key', 'string length 0 outside [1, 128]'],
      [
        'EmptyPrincipal',
        { permissions: [{ principal: '', actions: ['quicksight:DescribeSpace'] }] },
        '/Permissions/0/Principal',
        'string length 0 outside [1, 256]',
      ],
    ];
    for (const [id, override, path, message] of rows) {
      expect(
        messageOf(() => new Space(app, id, { resourceId: id, name: 'x', ...override } as never)),
      ).toBe(`${id}: the template's ${path} is outside the registry schema's bounds: ${message}`);
      // The refusal took its node out of the tree.
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    expect(app.resources()).toEqual(before);
    // Control: one action, a one-character key and a principal of one character or more are built, so each refusal above is
    // the empty value and not the member.
    const floor = new Space(app, 'Floor', {
      resourceId: 'Floor',
      name: 'x',
      permissions: grant(1),
      tags: { k: 'v' },
    });
    expect(validateResourceProperties('Space', floor.toCloudFormation().properties)).toEqual([]);
  });

  it('writes a resource listed twice once in the template and lists its dependency once: a construct twice, an arn twice, and a construct with an explicit undefined arn', () => {
    const { app, orders } = fixture();
    const twice = new Space(app, 'Twice', {
      resourceId: 'Twice',
      name: 'x',
      resources: [
        { resourceType: 'DATA_SET', resource: orders },
        { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
        { resourceType: 'DATA_SET', resource: orders },
        { resourceType: 'KNOWLEDGE_BASE', resourceArn: knowledgeBase },
        // The same arn under another type is another member.
        { resourceType: 'ACTION_CONNECTOR', resourceArn: knowledgeBase },
      ],
    });
    expect(twice.dependencies()).toEqual([orders]);
    expect(twice.toCloudFormation().properties.Resources).toEqual([
      { ResourceArn: orders.arn, ResourceType: 'DATA_SET' },
      { ResourceArn: knowledgeBase, ResourceType: 'KNOWLEDGE_BASE' },
      { ResourceArn: knowledgeBase, ResourceType: 'ACTION_CONNECTOR' },
    ]);
    // The list as given still holds all five: only the rendering is a set.
    expect(twice.resources).toHaveLength(5);
    const explicit = new Space(app, 'Explicit', {
      resourceId: 'Explicit',
      name: 'x',
      resources: [{ resourceType: 'DATA_SET', resource: orders, resourceArn: undefined }],
    });
    expect(explicit.toDefinition().Resources).toEqual([
      { ResourceArn: orders.arn, ResourceType: 'DATA_SET' },
    ]);
    expect(explicit.dependencies()).toEqual([orders]);
    // The assembly orders the space after the data set once.
    const outdir = join(dir, 'twice');
    const outApp = new QuickSightApp({ awsAccountId: account, region: 'us-east-1', outdir });
    const { orders: built } = resourcesOf(outApp);
    new Space(outApp, 'Twice', {
      resourceId: 'Twice',
      name: 'x',
      resources: [
        { resourceType: 'DATA_SET', resource: built },
        { resourceType: 'DATA_SET', resource: built },
      ],
    });
    const manifest = outApp.synth().manifest;
    expect(manifest.resources.find((r) => r.resourceId === 'Twice')!.dependsOn).toEqual(['Orders']);
  });
});
