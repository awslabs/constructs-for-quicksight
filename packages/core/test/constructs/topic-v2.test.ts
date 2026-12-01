// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QuickSightApp } from '../../src/constructs/app';
import { DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { Permissions, QuickSightActions } from '../../src/constructs/permissions';
import { CliOperation } from '../../src/constructs/resource';
import { Theme } from '../../src/constructs/theme';
import { TopicV2 } from '../../src/constructs/topic-v2';
import type { DataSetRelation } from '../../src/generated';
import { API_RESHAPES } from '../../src/generated/names';
import { validateResourceProperties } from '../../src/generated/validators';
import { QsType } from '../../src/types';

function fixture() {
  const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
  const source = new DataSource(app, 'W', { resourceId: 'W', name: 'W', typeProp: 'ATHENA' });
  const table = { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
  const orders = new DataSet(app, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: source,
    table,
  });
  const items = new DataSet(app, 'Items', {
    resourceId: 'Items',
    name: 'Items',
    dataSource: source,
    table: { name: 'items', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
  });
  return { app, orders, items };
}

const folder = 'arn:aws:quicksight:us-east-1:123456789012:folder/F';
const external = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';

describe('TopicV2', () => {
  it('nests TopicV2Details under Topic with CustomInstructions and FolderArns beside it in the create request, and writes neither FolderArns nor Tags on the update', () => {
    const { app, orders, items } = fixture();
    const owner = Permissions.group(
      app.identity,
      'default',
      'analysts',
      QuickSightActions.TOPIC_OWNER,
    );
    const relation: DataSetRelation = {
      left: { dataSetArn: orders.arn, columnNames: ['order_id'] },
      right: { dataSetArn: items.arn, columnNames: ['order_id'] },
    };
    const t = new TopicV2(app, 'SalesQ', {
      resourceId: 'SalesQ',
      name: 'Sales Q',
      description: 'Ask about sales',
      dataSets: [{ dataSet: orders, dataSetName: 'Orders' }, { dataSet: items }],
      dataSetRelations: [relation],
      customInstructions: 'Answer in USD.',
      folderArns: [folder],
      permissions: [owner],
      tags: { team: 'bi' },
    });
    const before = app.resources();
    const nested = {
      Name: 'Sales Q',
      Description: 'Ask about sales',
      DataSets: [{ DataSetArn: orders.arn, DataSetName: 'Orders' }, { DataSetArn: items.arn }],
      DataSetRelations: [
        {
          Left: { ColumnNames: ['order_id'], DataSetArn: orders.arn },
          Right: { ColumnNames: ['order_id'], DataSetArn: items.arn },
        },
      ],
    };
    const create = t.toCliInput(CliOperation.CREATE);
    expect(create).toEqual({
      AwsAccountId: '123456789012',
      TopicId: 'SalesQ',
      CustomInstructions: { CustomInstructionsString: 'Answer in USD.' },
      FolderArns: [folder],
      Tags: [{ Key: 'team', Value: 'bi' }],
      Topic: nested,
    });
    // The nesting is the one API_RESHAPES records: the members under `Topic` are exactly the table's, and nothing else moved.
    expect(API_RESHAPES.TopicV2.nestUnder).toBe('Topic');
    expect(Object.keys(create.Topic as { [key: string]: unknown }).sort()).toEqual(
      [...API_RESHAPES.TopicV2.members].sort(),
    );
    // CreateTopicV2 takes no Permissions: the grants are the separate request below.
    expect(create).not.toHaveProperty('Permissions');
    const update = t.toCliInput(CliOperation.UPDATE);
    expect(update).toEqual({
      AwsAccountId: '123456789012',
      TopicId: 'SalesQ',
      CustomInstructions: { CustomInstructionsString: 'Answer in USD.' },
      Topic: nested,
    });
    expect(update).not.toHaveProperty('FolderArns');
    expect(update).not.toHaveProperty('Tags');
    // The definition is the nested body, flat in the API spelling.
    expect(t.toDefinition()).toEqual(nested);
    expect(t.toPermissionsCliInput()).toEqual({
      AwsAccountId: '123456789012',
      TopicId: 'SalesQ',
      GrantPermissions: [{ Principal: owner.principal, Actions: owner.actions }],
    });
    expect(t.dependencies()).toEqual([orders, items]);
    // The list as given, which the synth-time in-app-arn pass reads.
    expect(t.dataSets).toEqual([{ dataSet: orders, dataSetName: 'Orders' }, { dataSet: items }]);
    expect(t.arn).toBe('arn:aws:quicksight:us-east-1:123456789012:topic/SalesQ');
    // Rendering changes nothing in the tree.
    expect(app.resources()).toEqual(before);
  });

  it('flattens TopicV2Details for CloudFormation and carries the grants there, which the create request cannot', () => {
    const { app, orders, items } = fixture();
    const owner = Permissions.group(
      app.identity,
      'default',
      'analysts',
      QuickSightActions.TOPIC_OWNER,
    );
    const t = new TopicV2(app, 'SalesQ', {
      resourceId: 'SalesQ',
      name: 'Sales Q',
      description: 'Ask about sales',
      dataSets: [{ dataSet: orders, dataSetName: 'Orders' }, { dataSet: items }],
      dataSetRelations: [
        {
          left: { dataSetArn: orders.arn, columnNames: ['order_id'] },
          right: { dataSetArn: items.arn, columnNames: ['order_id'] },
        },
      ],
      customInstructions: 'Answer in USD.',
      folderArns: [folder],
      permissions: [owner],
      tags: { team: 'bi' },
    });
    const cfn = t.toCloudFormation();
    expect(cfn.cfnType).toBe('AWS::QuickSight::TopicV2');
    expect(cfn.properties).toEqual({
      AwsAccountId: '123456789012',
      TopicId: 'SalesQ',
      Name: 'Sales Q',
      Description: 'Ask about sales',
      DataSets: [{ DataSetArn: orders.arn, DataSetName: 'Orders' }, { DataSetArn: items.arn }],
      DataSetRelations: [
        {
          Left: { ColumnNames: ['order_id'], DataSetArn: orders.arn },
          Right: { ColumnNames: ['order_id'], DataSetArn: items.arn },
        },
      ],
      CustomInstructions: { CustomInstructionsString: 'Answer in USD.' },
      FolderArns: [folder],
      Permissions: [{ Principal: owner.principal, Actions: owner.actions }],
      Tags: [{ Key: 'team', Value: 'bi' }],
    });
    expect(cfn.properties).not.toHaveProperty('Topic');
    // The generated registry validator is the second line: the whole template satisfies it, and an empty DataSets (the schema's
    // minimum is 1) is flagged by name, so a pass above is not a validator that reads nothing.
    expect(validateResourceProperties('TopicV2', cfn.properties)).toEqual([]);
    const planted = validateResourceProperties('TopicV2', { ...cfn.properties, DataSets: [] });
    expect(JSON.stringify(planted)).toContain('DataSets');
  });

  it('writes the name alone for a topic with nothing else, on every rendering', () => {
    const { app } = fixture();
    const t = new TopicV2(app, 'Min', { resourceId: 'Min', name: 'Min' });
    const body = { AwsAccountId: '123456789012', TopicId: 'Min', Topic: { Name: 'Min' } };
    expect(t.toCliInput(CliOperation.CREATE)).toEqual(body);
    expect(t.toCliInput(CliOperation.UPDATE)).toEqual(body);
    expect(t.toCloudFormation()).toEqual({
      cfnType: 'AWS::QuickSight::TopicV2',
      properties: { AwsAccountId: '123456789012', TopicId: 'Min', Name: 'Min' },
    });
    expect(t.toDefinition()).toEqual({ Name: 'Min' });
    expect(t.toPermissionsCliInput()).toBeUndefined();
    expect(t.dependencies()).toEqual([]);
    expect(t.dataSets).toEqual([]);
  });

  it('writes customInstructions as given on the update request and the template, and on the create request too unless it is the empty string, which a create leaves out as a Topic does; nothing is written when it is absent', () => {
    const { app } = fixture();
    const without = new TopicV2(app, 'Without', { resourceId: 'Without', name: 'Without' });
    // The UpdateTopicV2 page states no meaning for an absent member, so an absent prop writes nothing anywhere.
    expect(without.toCliInput(CliOperation.CREATE)).not.toHaveProperty('CustomInstructions');
    expect(without.toCliInput(CliOperation.UPDATE)).not.toHaveProperty('CustomInstructions');
    expect(without.toCloudFormation().properties).not.toHaveProperty('CustomInstructions');
    for (const value of ['', 'Answer in USD.', 'c'.repeat(5000)]) {
      const given = new TopicV2(app, `Given${value.length}`, {
        resourceId: `Given${value.length}`,
        name: 'Given',
        customInstructions: value,
      });
      const written = { CustomInstructionsString: value };
      // No page cited says CreateTopicV2 accepts an empty prompt (the CustomInstructions page states a maximum of 50000 and no
      // minimum) and a create has nothing deployed to clear, so the create request carries a prompt only when it has text. The
      // update request and the template keep the empty string: the registry schema sets no minimum.
      if (value === '') {
        expect(given.toCliInput(CliOperation.CREATE)).not.toHaveProperty('CustomInstructions');
      } else {
        expect(given.toCliInput(CliOperation.CREATE).CustomInstructions).toEqual(written);
      }
      expect(given.toCliInput(CliOperation.UPDATE).CustomInstructions).toEqual(written);
      expect(given.toCloudFormation().properties.CustomInstructions).toEqual(written);
      expect(given.toCliInput(CliOperation.CREATE).Topic).not.toHaveProperty('CustomInstructions');
    }
  });

  it('accepts a dataSetArn string and the stated bounds, counts characters and not UTF-16 units, and leaves an absent dataSetName out', () => {
    const { app } = fixture();
    const wide = String.fromCodePoint(0x1f600);
    const t = new TopicV2(app, 'Bounds', {
      resourceId: 'Bounds',
      // 128 characters that are 256 UTF-16 units: the service bounds characters.
      name: wide.repeat(128),
      description: 'd'.repeat(256),
      dataSets: [{ dataSetArn: external }, { dataSetArn: external, dataSetName: 'n'.repeat(256) }],
      folderArns: [folder],
    });
    expect(t.toDefinition()).toEqual({
      Name: wide.repeat(128),
      Description: 'd'.repeat(256),
      DataSets: [{ DataSetArn: external }, { DataSetArn: external, DataSetName: 'n'.repeat(256) }],
    });
    // An arn by hand adds no edge; the synth-time pass is what refuses an in-app arn.
    expect(t.dependencies()).toEqual([]);
    const empty = new TopicV2(app, 'EmptyDescription', {
      resourceId: 'EmptyDescription',
      name: 'n',
      description: '',
    });
    expect(empty.toDefinition()).toEqual({ Name: 'n', Description: '' });
    const ids = new TopicV2(app, 'Ids', { resourceId: 'a-B_9.+z'.repeat(32), name: 'n' });
    expect(ids.resourceId).toHaveLength(256);
    // The list maxima are inclusive: 32 data sets and 32 relations are built.
    const full = new TopicV2(app, 'Full', {
      resourceId: 'Full',
      name: 'n',
      dataSets: Array.from({ length: 32 }, () => ({ dataSetArn: external })),
      dataSetRelations: Array.from({ length: 32 }, () => ({
        left: { dataSetArn: external, columnNames: ['k'] },
        right: { dataSetArn: external, columnNames: ['k'] },
      })),
    });
    expect(full.toDefinition().DataSets).toHaveLength(32);
    expect(full.toDefinition().DataSetRelations).toHaveLength(32);
  });

  it('refuses a bad id, a bad shape or bound of name, description, customInstructions, folderArns, dataSets and dataSetRelations, a data set with neither or both references, a placeholder arn, a relation that is not a pair of endpoints, a relation endpoint that no dataSets entry lists and a data set of another app, and leaves no node', () => {
    const { app, orders, items } = fixture();
    const other = fixture();
    const theme = new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    const before = app.resources();
    const ref = { dataSet: orders };
    const endpoint = { dataSetArn: orders.arn, columnNames: ['order_id'] };
    const pair = { left: endpoint, right: endpoint };
    // An endpoint the topic does not list: the arn of a data set outside the app, and the listed arn in another case.
    const outside = { ...endpoint, dataSetArn: external };
    const lowered = orders.arn.toLowerCase();
    const listedRemedy =
      'list that data set in dataSets (dataSet: or dataSetArn:) or remove the relation';
    const noneRemedy =
      'the topic lists no data sets, so add the data set to dataSets or remove the relation';
    const unlisted = (at: string, arn: string, remedy = listedRemedy): string =>
      `${at}.dataSetArn "${arn}" is not the arn of a data set in dataSets; ${remedy}`;
    class Held {
      public readonly left = endpoint;
      public readonly right = endpoint;
    }
    // Each row is the props overrides over a valid base and the text that follows the construct path.
    const rows: Array<[{ [key: string]: unknown }, string]> = [
      [
        { resourceId: 'bad/id' },
        'resourceId "bad/id" must match ^[A-Za-z0-9-_.\\+]*$ and be at most 256 characters',
      ],
      [
        { resourceId: 'i'.repeat(257) },
        `resourceId "${'i'.repeat(257)}" must match ^[A-Za-z0-9-_.\\+]*$ and be at most 256 characters`,
      ],
      [{ name: undefined }, 'name must be 1 to 128 characters'],
      [{ name: null }, 'name must be 1 to 128 characters'],
      [{ name: '' }, 'name must be 1 to 128 characters'],
      [{ name: 'n'.repeat(129) }, 'name must be 1 to 128 characters'],
      [{ name: String.fromCodePoint(0x1f600).repeat(129) }, 'name must be 1 to 128 characters'],
      [{ description: 'd'.repeat(257) }, 'description must be a string of at most 256 characters'],
      [{ description: null }, 'description must be a string of at most 256 characters'],
      [{ description: 5 }, 'description must be a string of at most 256 characters'],
      [
        { customInstructions: 'c'.repeat(5001) },
        'customInstructions must be a string of at most 5000 characters',
      ],
      [
        { customInstructions: null },
        'customInstructions must be a string of at most 5000 characters',
      ],
      [{ folderArns: 'arn' }, 'folderArns must be an array of strings'],
      [{ folderArns: [folder, 7] }, 'folderArns must be an array of strings'],
      [{ folderArns: [null] }, 'folderArns must be an array of strings'],
      [{ folderArns: [''] }, 'folderArns[0] must not be empty; remove the entry'],
      [{ folderArns: [] }, 'folderArns must not be empty; give at least one folder arn or omit it'],
      // The CreateTopicV2 page lists FolderArns as 1 item at most.
      [{ folderArns: [folder, folder] }, 'folderArns must hold at most 1 folder arn, got 2'],
      [{ dataSets: null }, 'dataSets must be an array of TopicV2DataSet entries'],
      [{ dataSets: 'Orders' }, 'dataSets must be an array of TopicV2DataSet entries'],
      // The schema's minimum is 1, so an empty list is refused where it would be written as an empty member.
      [{ dataSets: [] }, 'dataSets must not be empty; give at least one data set or omit it'],
      // The registry schema's maximum is 32, and a stack never calls synth(), so a 33rd entry is refused here.
      [
        { dataSets: Array.from({ length: 33 }, () => ref) },
        'dataSets must hold at most 32 data sets, got 33',
      ],
      [
        { dataSets: [null] },
        'dataSets[0]: an entry must be an object with exactly one of dataSet or dataSetArn',
      ],
      // An empty slot of a sparse list is an entry that was never given, and is refused as one is.
      [
        { dataSets: new Array(1) },
        'dataSets[0]: an entry must be an object with exactly one of dataSet or dataSetArn',
      ],
      [{ dataSets: [{}] }, 'dataSets[0]: exactly one of dataSet or dataSetArn is required'],
      [
        { dataSets: [{ dataSet: orders, dataSetArn: orders.arn }] },
        'dataSets[0]: exactly one of dataSet or dataSetArn is required',
      ],
      [
        { dataSets: [{ dataSetArn: '' }] },
        'dataSets[0]: dataSetArn must not be empty; give an arn or use dataSet:',
      ],
      [{ dataSets: [{ dataSetArn: 7 }] }, 'dataSets[0]: dataSetArn must be a string'],
      [{ dataSets: [{ dataSetArn: null }] }, 'dataSets[0]: dataSetArn must be a string'],
      // A reference that is given but is no DataSet is refused by name: null is not absent, and a Theme of this very app is a
      // resource but not a data set, whose arn would otherwise be written as a DataSetArn.
      [{ dataSets: [{ dataSet: null }] }, 'dataSets[0]: dataSet must be a DataSet construct'],
      [{ dataSets: [{ dataSet: theme }] }, 'dataSets[0]: dataSet must be a DataSet construct'],
      [{ dataSets: [{ dataSet: {} }] }, 'dataSets[0]: dataSet must be a DataSet construct'],
      // The dataset placeholder is a definition resource's; nothing resolves it for a TopicV2.
      [
        { dataSets: [{ dataSetArn: '${cfq:dataset:Orders}' }] },
        'dataSets[0]: dataSetArn must be a real arn, not the dataset placeholder ${cfq:dataset:Orders}; bind a DataSet with dataSet:',
      ],
      [
        { dataSets: [ref, { dataSetArn: external, dataSetName: 'n'.repeat(257) }] },
        'dataSets[1]: dataSetName must be a string of at most 256 characters',
      ],
      [
        { dataSets: [{ dataSetArn: external, dataSetName: null }] },
        'dataSets[0]: dataSetName must be a string of at most 256 characters',
      ],
      [
        { dataSets: [{ dataSet: other.orders }] },
        'depends on Orders, which belongs to a different QuickSightApp',
      ],
      [{ dataSetRelations: 'r' }, 'dataSetRelations must be an array of DataSetRelation entries'],
      [{ dataSetRelations: null }, 'dataSetRelations must be an array of DataSetRelation entries'],
      // At most 32 relations, the registry schema's maximum, refused here for the same reason.
      [
        { dataSetRelations: Array.from({ length: 33 }, () => pair) },
        'dataSetRelations must hold at most 32 relations, got 33',
      ],
      [{ dataSetRelations: [null] }, 'dataSetRelations[0] must be an object with left and right'],
      [
        { dataSetRelations: [{ left: endpoint }] },
        'dataSetRelations[0].right must be an object with columnNames and dataSetArn',
      ],
      [
        { dataSetRelations: [pair, { ...pair, left: 'orders' }] },
        'dataSetRelations[1].left must be an object with columnNames and dataSetArn',
      ],
      [
        { dataSetRelations: [{ left: { ...endpoint, columnNames: [] }, right: endpoint }] },
        'dataSetRelations[0].left.columnNames must be an array of 1 to 5 strings',
      ],
      [
        {
          dataSetRelations: [
            { left: endpoint, right: { ...endpoint, columnNames: ['a', 'b', 'c', 'd', 'e', 'f'] } },
          ],
        },
        'dataSetRelations[0].right.columnNames must be an array of 1 to 5 strings',
      ],
      [
        { dataSetRelations: [{ left: { ...endpoint, columnNames: ['a', 1] }, right: endpoint }] },
        'dataSetRelations[0].left.columnNames must be an array of 1 to 5 strings',
      ],
      [
        { dataSetRelations: [{ left: { columnNames: ['a'] }, right: endpoint }] },
        'dataSetRelations[0].left.dataSetArn must be a non-empty string',
      ],
      [
        { dataSetRelations: [{ left: endpoint, right: { ...endpoint, dataSetArn: '' } }] },
        'dataSetRelations[0].right.dataSetArn must be a non-empty string',
      ],
      [
        {
          dataSetRelations: [
            { left: { ...endpoint, dataSetArn: '${cfq:dataset:Orders}' }, right: endpoint },
          ],
        },
        'dataSetRelations[0].left.dataSetArn must be a real arn, not the dataset placeholder ${cfq:dataset:Orders}; use the arn of the DataSet (dataSet.arn)',
      ],
      // A relation joins the topic's own data sets (the TopicV2Details page: "The relations between the data sets that the topic is
      // associated with."), so each endpoint must equal an arn that a dataSets entry renders, on either side of any relation. The
      // match is on the whole string: the listed arn in another case is another arn.
      [
        { dataSetRelations: [{ left: endpoint, right: outside }] },
        unlisted('dataSetRelations[0].right', external),
      ],
      [
        { dataSetRelations: [pair, { left: outside, right: endpoint }] },
        unlisted('dataSetRelations[1].left', external),
      ],
      [
        { dataSetRelations: [{ left: endpoint, right: { ...endpoint, dataSetArn: lowered } }] },
        unlisted('dataSetRelations[0].right', lowered),
      ],
      // A data set of this app that no entry lists is refused like any other arn: the app's own data sets are not exempt.
      [
        { dataSetRelations: [{ left: endpoint, right: { ...endpoint, dataSetArn: items.arn } }] },
        unlisted('dataSetRelations[0].right', items.arn),
      ],
      // A topic with relations and no dataSets lists nothing, so no endpoint can name a data set of it.
      [
        { dataSets: undefined, dataSetRelations: [pair] },
        unlisted('dataSetRelations[0].left', orders.arn, noneRemedy),
      ],
      // A data set of another app is the same-app check's to refuse, and its text wins where a relation also names an arn that no
      // entry lists: no arn of a foreign data set is read here.
      [
        {
          dataSets: [{ dataSet: other.orders }],
          dataSetRelations: [{ left: endpoint, right: outside }],
        },
        'depends on Orders, which belongs to a different QuickSightApp',
      ],
      // Plain data only: a function, a class instance and a Date are refused by name before any member is read.
      [
        { dataSetRelations: [{ left: endpoint, right: { ...endpoint, fn: () => 1 } }] },
        'dataSetRelations must be plain data (objects, arrays and scalars)',
      ],
      [
        { dataSetRelations: [new Held()] },
        'dataSetRelations must be plain data (objects, arrays and scalars)',
      ],
      [
        { dataSetRelations: [{ left: endpoint, right: { ...endpoint, when: new Date(0) } }] },
        'dataSetRelations must be plain data (objects, arrays and scalars)',
      ],
    ];
    rows.forEach(([override, tail], i) => {
      const id = `R${i}`;
      expect(
        () =>
          new TopicV2(app, id, {
            resourceId: id,
            name: 'x',
            dataSets: [ref],
            ...override,
          } as never),
      ).toThrow(`${id}: ${tail}`);
      // The refusal took its node out of the tree.
      expect(app.node.tryFindChild(id)).toBeUndefined();
    });
    expect(app.resources()).toEqual(before);
    // The ids are free again, and a valid TopicV2 under one of them is built, relations included.
    const ok = new TopicV2(app, 'R0', {
      resourceId: 'R0',
      name: 'x',
      dataSets: [ref],
      dataSetRelations: [pair],
    });
    expect(ok.name).toBe('x');
    expect(ok.toDefinition().DataSetRelations).toHaveLength(1);
  });

  it('accepts a relation whose endpoints are arns that the dataSets entries render, listed by dataSet or by dataSetArn, on either side and in any order', () => {
    const { app, orders, items } = fixture();
    const side = (dataSetArn: string, columnName: string) => ({
      dataSetArn,
      columnNames: [columnName],
    });
    const t = new TopicV2(app, 'Listed', {
      resourceId: 'Listed',
      name: 'Listed',
      dataSets: [{ dataSet: orders }, { dataSetArn: external }, { dataSet: items }],
      dataSetRelations: [
        { left: side(external, 'k'), right: side(orders.arn, 'k') },
        { left: side(items.arn, 'k'), right: side(items.arn, 'j') },
        { left: side(orders.arn, 'k'), right: side(items.arn, 'k') },
      ],
    });
    expect(t.toDefinition().DataSetRelations).toHaveLength(3);
    // Only the entries given with dataSet order the plan; an arn written by hand adds no edge, listed or not.
    expect(t.dependencies()).toEqual([orders, items]);
  });

  it('judges the arn an entry renders, placeholders included: an app with no identity renders {{region}} and {{account}}, and the same arn with real values is another string', () => {
    const app = new QuickSightApp();
    const source = new DataSource(app, 'W', { resourceId: 'W', name: 'W', typeProp: 'ATHENA' });
    const orders = new DataSet(app, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    const relationTo = (right: string): DataSetRelation[] => [
      {
        left: { dataSetArn: orders.arn, columnNames: ['k'] },
        right: { dataSetArn: right, columnNames: ['k'] },
      },
    ];
    expect(orders.arn).toBe('arn:aws:quicksight:{{region}}:{{account}}:dataset/Orders');
    const same = new TopicV2(app, 'Same', {
      resourceId: 'Same',
      name: 'Same',
      dataSets: [{ dataSet: orders }],
      dataSetRelations: relationTo(orders.arn),
    });
    expect(same.toDefinition().DataSetRelations).toHaveLength(1);
    // The CDK adapter rewrites an arn to its Fn::GetAtt by the same exact match, so a real arn of this data set would stay a literal
    // and name nothing the stack orders: the constructor asks for dataSet.arn.
    const real = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders';
    expect(
      () =>
        new TopicV2(app, 'Real', {
          resourceId: 'Real',
          name: 'Real',
          dataSets: [{ dataSet: orders }],
          dataSetRelations: relationTo(real),
        }),
    ).toThrow(`Real: dataSetRelations[0].right.dataSetArn "${real}" is not the arn of a data set`);
    expect(app.node.tryFindChild('Real')).toBeUndefined();
  });

  it('reads name, description, customInstructions, folderArns and dataSets, and each entry member, once and renders what that read returned: an entry whose members are prototype getters keeps its data set, its name and its edge, and a getter that answers differently the second time, or throws, changes nothing and leaves no node', () => {
    const { app, orders } = fixture();
    // A spread of this entry would copy `held` alone, so the data set, its arn, its name and its edge would all be lost.
    class Entry {
      constructor(private readonly held: DataSet) {}
      public get dataSet(): DataSet {
        return this.held;
      }
      public get dataSetName(): string {
        return 'Orders';
      }
    }
    const held = new TopicV2(app, 'Held', {
      resourceId: 'Held',
      name: 'Held',
      dataSets: [new Entry(orders)],
    });
    expect(held.toDefinition().DataSets).toEqual([
      { DataSetArn: orders.arn, DataSetName: 'Orders' },
    ]);
    expect(held.dependencies()).toEqual([orders]);
    expect(held.dataSets).toEqual([{ dataSet: orders, dataSetName: 'Orders' }]);

    // An entry member that answers a valid arn first and a placeholder after: the first answer is the one checked, and the only one
    // read, so the placeholder the second read would have stored never reaches the request.
    let arnReads = 0;
    const flipping = {
      get dataSetArn(): string {
        arnReads += 1;
        return arnReads === 1 ? external : '${cfq:dataset:Orders}';
      },
    };
    const flipped = new TopicV2(app, 'Flipped', {
      resourceId: 'Flipped',
      name: 'Flipped',
      dataSets: [flipping],
    });
    expect(arnReads).toBe(1);
    expect(flipped.toDefinition().DataSets).toEqual([{ DataSetArn: external }]);

    // A prop that answers a valid value first and an invalid one after, read once each.
    const once = (first: unknown, later: unknown) => {
      let reads = 0;
      return {
        reads: () => reads,
        read: () => {
          reads += 1;
          return reads === 1 ? first : later;
        },
      };
    };
    const cases: Array<[string, unknown, unknown, (topic: TopicV2) => unknown, unknown]> = [
      ['name', 'Once', 'n'.repeat(200), (t) => t.name, 'Once'],
      ['description', 'checked', 'd'.repeat(500), (t) => t.toDefinition().Description, 'checked'],
      [
        'customInstructions',
        'checked',
        'c'.repeat(9000),
        (t) => t.toCliInput(CliOperation.UPDATE).CustomInstructions,
        { CustomInstructionsString: 'checked' },
      ],
      [
        'folderArns',
        [folder],
        ['not an arn', 'x'],
        (t) => t.toCliInput(CliOperation.CREATE).FolderArns,
        [folder],
      ],
      [
        'dataSets',
        [{ dataSetArn: external }],
        [{ dataSetArn: 'later' }],
        (t) => t.toDefinition().DataSets,
        [{ DataSetArn: external }],
      ],
    ];
    cases.forEach(([member, first, later, render, expected], i) => {
      const id = `Once${i}`;
      const probe = once(first, later);
      const props: { [key: string]: unknown } = { resourceId: id, name: 'Once' };
      Object.defineProperty(props, member, { get: probe.read, enumerable: true });
      const topic = new TopicV2(app, id, props as never);
      expect(probe.reads()).toBe(1);
      expect(render(topic)).toEqual(expected);
    });

    // A getter that throws is refused with its own error, and the refused topic leaves no node.
    const boom = new Error('boom');
    const thrower = { resourceId: 'Throws', name: 'Throws' };
    Object.defineProperty(thrower, 'description', {
      get: () => {
        throw boom;
      },
      enumerable: true,
    });
    expect(() => new TopicV2(app, 'Throws', thrower as never)).toThrow(boom);
    expect(app.node.tryFindChild('Throws')).toBeUndefined();
    const member = {
      get dataSetArn(): string {
        throw boom;
      },
    };
    expect(
      () =>
        new TopicV2(app, 'ThrowsMember', {
          resourceId: 'ThrowsMember',
          name: 'ThrowsMember',
          dataSets: [member],
        }),
    ).toThrow(boom);
    expect(app.node.tryFindChild('ThrowsMember')).toBeUndefined();
  });

  it('renders what it checked: a props object, a folderArns array, an entry or a relation changed after construction changes nothing', () => {
    const { app, orders, items } = fixture();
    const folders = [folder];
    const relations = [
      {
        left: { dataSetArn: orders.arn, columnNames: ['order_id'] },
        right: { dataSetArn: items.arn, columnNames: ['order_id'] },
      },
    ];
    // Both endpoints are listed, as the constructor requires.
    const entries = [
      { dataSet: orders, dataSetName: 'Orders' },
      { dataSet: items, dataSetName: 'Items' },
    ];
    const props = {
      resourceId: 'Frozen',
      name: 'Frozen',
      description: 'checked',
      customInstructions: 'checked',
      folderArns: folders,
      dataSets: entries,
      dataSetRelations: relations,
    };
    const t = new TopicV2(app, 'Frozen', props);
    const create = JSON.stringify(t.toCliInput(CliOperation.CREATE));
    const update = JSON.stringify(t.toCliInput(CliOperation.UPDATE));
    const cfn = JSON.stringify(t.toCloudFormation());
    // A TypeScript caller can write through a readonly prop; the checks already ran, so none of this may reach the output.
    folders.push('arn:aws:quicksight:us-east-1:123456789012:folder/G', 'not an arn');
    entries.push({ dataSet: orders, dataSetName: 'Second' });
    entries[0].dataSetName = 'Changed';
    relations[0].left.columnNames.push('extra');
    relations[0].right.dataSetArn = 'changed';
    relations.push(relations[0]);
    const loose = props as { [key: string]: unknown };
    loose.description = 'd'.repeat(500);
    loose.customInstructions = 'c'.repeat(9000);
    expect(JSON.stringify(t.toCliInput(CliOperation.CREATE))).toBe(create);
    expect(JSON.stringify(t.toCliInput(CliOperation.UPDATE))).toBe(update);
    expect(JSON.stringify(t.toCloudFormation())).toBe(cfn);
    // The public list is a fresh copy on every read: what was pushed into one read is gone from the next, and the entries are not
    // shared between two reads either.
    t.dataSets.push({ dataSetArn: external });
    t.dataSets[0] = { dataSetArn: external };
    expect(t.dataSets).toEqual([
      { dataSet: orders, dataSetName: 'Orders' },
      { dataSet: items, dataSetName: 'Items' },
    ]);
    expect(t.dataSets).not.toBe(t.dataSets);
    expect(t.dataSets[0]).not.toBe(t.dataSets[0]);
    expect(t.node.root).toBe(app);
  });

  it('copies the relations of every topic: one relation object shared by two topics, changed between them, leaves the first as it was', () => {
    const { app, orders } = fixture();
    const shared = {
      left: { dataSetArn: orders.arn, columnNames: ['order_id'] },
      right: { dataSetArn: external, columnNames: ['order_id'] },
    };
    // Each topic lists the arns its relation names as the relation stands when the topic is built: the constructor refuses an
    // endpoint that no entry lists.
    const first = new TopicV2(app, 'First', {
      resourceId: 'First',
      name: 'First',
      dataSets: [{ dataSet: orders }, { dataSetArn: external }],
      dataSetRelations: [shared],
    });
    const before = JSON.stringify(first.toCliInput(CliOperation.CREATE));
    shared.left.columnNames.push('extra');
    shared.right.dataSetArn = 'changed';
    const second = new TopicV2(app, 'Second', {
      resourceId: 'Second',
      name: 'Second',
      dataSets: [{ dataSet: orders }, { dataSetArn: 'changed' }],
      dataSetRelations: [shared],
    });
    expect(JSON.stringify(first.toCliInput(CliOperation.CREATE))).toBe(before);
    expect(second.toDefinition().DataSetRelations).toEqual([
      {
        Left: { ColumnNames: ['order_id', 'extra'], DataSetArn: orders.arn },
        Right: { ColumnNames: ['order_id'], DataSetArn: 'changed' },
      },
    ]);
  });

  it('writes an empty relation list as given, because the schema allows none and the page sets no minimum', () => {
    const { app } = fixture();
    const t = new TopicV2(app, 'NoRelations', {
      resourceId: 'NoRelations',
      name: 'n',
      dataSetRelations: [],
    });
    expect(t.toDefinition()).toEqual({ Name: 'n', DataSetRelations: [] });
    expect(validateResourceProperties('TopicV2', t.toCloudFormation().properties)).toEqual([]);
  });
});
