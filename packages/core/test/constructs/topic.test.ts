// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QuickSightApp } from '../../src/constructs/app';
import { DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { Permissions, QuickSightActions } from '../../src/constructs/permissions';
import { CliOperation } from '../../src/constructs/resource';
import { Theme } from '../../src/constructs/theme';
import { Topic } from '../../src/constructs/topic';
import type { DatasetMetadata } from '../../src/generated';
import { API_RESHAPES } from '../../src/generated/names';
import { QsType } from '../../src/types';

function fixture() {
  const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
  const source = new DataSource(app, 'W', { resourceId: 'W', name: 'W', typeProp: 'ATHENA' });
  const orders = new DataSet(app, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: source,
    table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
  });
  return { app, orders };
}
// The generated struct requires `datasetArn`, which the construct fills from the reference, so each use casts.
const meta: Omit<DatasetMetadata, 'datasetArn'> = {
  datasetName: 'Orders',
  columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
};
const folder = 'arn:aws:quicksight:us-east-1:123456789012:folder/F';

describe('Topic', () => {
  it('nests TopicDetails under Topic with CustomInstructions as a sibling in the CLI request', () => {
    const { app, orders } = fixture();
    const owner = Permissions.group(
      app.identity,
      'default',
      'analysts',
      QuickSightActions.TOPIC_OWNER,
    );
    const t = new Topic(app, 'SalesQ', {
      resourceId: 'SalesQ',
      name: 'Sales Q',
      description: 'Ask about sales',
      dataSets: [{ dataSet: orders, metadata: meta as DatasetMetadata }],
      customInstructions: 'Answer in USD.',
      folderArns: [folder],
      permissions: [owner],
      tags: { team: 'bi' },
    });
    const before = app.resources();
    const create = t.toCliInput(CliOperation.CREATE);
    expect(create).toMatchSnapshot();
    expect(create.Topic).toEqual({
      Name: 'Sales Q',
      Description: 'Ask about sales',
      UserExperienceVersion: 'NEW_READER_EXPERIENCE',
      ConfigOptions: { QBusinessInsightsEnabled: true },
      DataSets: [
        {
          DatasetArn: orders.arn,
          DatasetName: 'Orders',
          Columns: [{ ColumnName: 'amount', ColumnFriendlyName: 'Amount' }],
        },
      ],
    });
    expect(create.CustomInstructions).toEqual({ CustomInstructionsString: 'Answer in USD.' });
    expect(create.Topic as { [key: string]: unknown }).not.toHaveProperty('CustomInstructions');
    // The nesting is the one API_RESHAPES records: the members under `Topic` are exactly the table's, and nothing else moved.
    expect(API_RESHAPES.Topic.nestUnder).toBe('Topic');
    expect(Object.keys(create.Topic as { [key: string]: unknown }).sort()).toEqual(
      [...API_RESHAPES.Topic.members].sort(),
    );
    expect(create).not.toHaveProperty('Permissions');
    expect(create.Tags).toEqual([{ Key: 'team', Value: 'bi' }]);
    // FolderArns is a create-only member beside Topic, never under it.
    expect(create.FolderArns).toEqual([folder]);
    expect(create.Topic as { [key: string]: unknown }).not.toHaveProperty('FolderArns');
    const update = t.toCliInput(CliOperation.UPDATE);
    expect(Object.keys(update).sort()).toEqual([
      'AwsAccountId',
      'CustomInstructions',
      'Topic',
      'TopicId',
    ]);
    expect(t.toPermissionsCliInput()).toEqual({
      AwsAccountId: '123456789012',
      TopicId: 'SalesQ',
      GrantPermissions: [{ Principal: owner.principal, Actions: owner.actions }],
    });
    expect(t.dependencies()).toEqual([orders]);
    // The list as given, which the synth-time in-app-arn pass reads.
    expect(t.dataSets).toEqual([{ dataSet: orders, metadata: meta }]);
    // Rendering changes nothing in the tree.
    expect(app.resources()).toEqual(before);
  });
  it('flattens TopicDetails for CloudFormation and never writes Permissions there', () => {
    const { app, orders } = fixture();
    const t = new Topic(app, 'SalesQ', {
      resourceId: 'SalesQ',
      name: 'Sales Q',
      dataSets: [{ dataSet: orders, metadata: meta as DatasetMetadata }],
      userExperienceVersion: 'LEGACY',
      customInstructions: 'x',
      folderArns: [folder],
      permissions: [
        Permissions.namespacePrincipal(app.identity, 'default', QuickSightActions.TOPIC_READER),
      ],
    });
    const cfn = t.toCloudFormation();
    expect(cfn.cfnType).toBe('AWS::QuickSight::Topic');
    expect(Object.keys(cfn.properties).sort()).toEqual([
      'AwsAccountId',
      'ConfigOptions',
      'CustomInstructions',
      'DataSets',
      'FolderArns',
      'Name',
      'TopicId',
      'UserExperienceVersion',
    ]);
    expect(cfn.properties.UserExperienceVersion).toBe('LEGACY');
    expect(cfn.properties.FolderArns).toEqual([folder]);
    expect(cfn.properties).not.toHaveProperty('Topic');
  });
  it('writes an explicit ConfigOptions false when insights are disabled, writes an empty customInstructions as given, and accepts a dataSetArn string and the stated bounds', () => {
    const { app } = fixture();
    const t = new Topic(app, 'T', {
      resourceId: 'T',
      name: 'n'.repeat(128),
      description: 'd'.repeat(256),
      dataSets: [
        {
          dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x',
          metadata: meta as DatasetMetadata,
        },
      ],
      qBusinessInsightsEnabled: false,
      customInstructions: '',
    });
    // The page states no default for ConfigOptions, so an explicit false is the one request that disables insights under any
    // reading of an absent member.
    expect(t.toDefinition().ConfigOptions).toEqual({ QBusinessInsightsEnabled: false });
    expect(t.toCliInput(CliOperation.UPDATE).CustomInstructions).toEqual({
      CustomInstructionsString: '',
    });
    expect(t.dependencies()).toEqual([]);
    const long = new Topic(app, 'Long', {
      resourceId: 'Long',
      name: 'Long',
      dataSets: [],
      customInstructions: 'c'.repeat(5000),
    });
    expect(long.toDefinition().DataSets).toEqual([]);
  });
  it('refuses a bad id, a bad experience version, a bad shape or bound of any prop, a dataset with neither or both references, a conflicting metadata ARN and a dataset of another app, and leaves no node', () => {
    const { app, orders } = fixture();
    const other = fixture();
    const theme = new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    const before = app.resources();
    const ref = { dataSet: orders, metadata: meta as DatasetMetadata };
    const arnRef = {
      dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x',
      metadata: meta as DatasetMetadata,
    };
    const conflict = 'arn:aws:quicksight:us-east-1:other-acct:dataset/other';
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
      [{ name: '' }, 'name must be 1 to 128 characters'],
      [{ name: 'n'.repeat(129) }, 'name must be 1 to 128 characters'],
      [{ description: 'd'.repeat(257) }, 'description must be a string of at most 256 characters'],
      [{ description: null }, 'description must be a string of at most 256 characters'],
      [
        { customInstructions: 'c'.repeat(5001) },
        'customInstructions must be a string of at most 5000 characters',
      ],
      [
        { userExperienceVersion: 'NEW' },
        'userExperienceVersion must be LEGACY or NEW_READER_EXPERIENCE, got "NEW"',
      ],
      [
        { userExperienceVersion: null },
        'userExperienceVersion must be LEGACY or NEW_READER_EXPERIENCE, got "null"',
      ],
      [{ qBusinessInsightsEnabled: 'yes' }, 'qBusinessInsightsEnabled must be true or false'],
      [{ folderArns: 'arn' }, 'folderArns must be an array of strings'],
      [{ folderArns: [folder, 7] }, 'folderArns must be an array of strings'],
      // Every entry is a non-empty string, the list is not empty, and the CreateTopic page lists FolderArns as 1 item at most.
      [{ folderArns: [null] }, 'folderArns must be an array of strings'],
      [{ folderArns: [''] }, 'folderArns[0] must not be empty; remove the entry'],
      [{ folderArns: [] }, 'folderArns must not be empty; give at least one folder arn or omit it'],
      [{ folderArns: [folder, folder] }, 'folderArns must hold at most 1 folder arn, got 2'],
      [{ dataSets: null }, 'dataSets must be an array of TopicDataSet entries'],
      [
        { dataSets: [null] },
        'dataSets[0]: an entry must be an object with exactly one of dataSet or dataSetArn and a metadata struct',
      ],
      [
        { dataSets: [{ metadata: meta }] },
        'dataSets[0]: exactly one of dataSet or dataSetArn is required',
      ],
      [
        { dataSets: [{ ...ref, dataSetArn: orders.arn }] },
        'dataSets[0]: exactly one of dataSet or dataSetArn is required',
      ],
      [{ dataSets: [{ dataSet: orders }] }, 'dataSets[0]: metadata is required'],
      [
        { dataSets: [{ dataSetArn: '', metadata: meta }] },
        'dataSets[0]: dataSetArn must not be empty; give an arn or use dataSet:',
      ],
      [
        { dataSets: [{ dataSet: orders, metadata: { ...meta, datasetArn: conflict } }] },
        `dataSets[0]: metadata.datasetArn "${conflict}" conflicts with the referenced dataset; omit it or set it to the data set's arn`,
      ],
      // A reference that is given but is no DataSet is refused by name: null is not absent, and a Theme of this very app is a
      // resource but not a data set, whose arn would otherwise be written as a DatasetArn.
      [
        { dataSets: [{ dataSet: null, metadata: meta }] },
        'dataSets[0]: dataSet must be a DataSet construct',
      ],
      [
        { dataSets: [{ dataSet: theme, metadata: meta }] },
        'dataSets[0]: dataSet must be a DataSet construct',
      ],
      [
        { dataSets: [{ dataSet: {}, metadata: meta }] },
        'dataSets[0]: dataSet must be a DataSet construct',
      ],
      // The dataset placeholder is a definition resource's; nothing resolves it for a Topic.
      [
        { dataSets: [{ dataSetArn: '${cfq:dataset:Orders}', metadata: meta }] },
        'dataSets[0]: dataSetArn must be a real arn, not the dataset placeholder ${cfq:dataset:Orders}; bind a DataSet with dataSet:',
      ],
      [
        { dataSets: [ref, { ...arnRef, metadata: { ...meta, datasetArn: conflict } }] },
        `dataSets[1]: metadata.datasetArn "${conflict}" conflicts with the referenced dataset`,
      ],
      [
        { dataSets: [{ dataSet: other.orders, metadata: meta }] },
        'depends on Orders, which belongs to a different QuickSightApp',
      ],
    ];
    rows.forEach(([override, tail], i) => {
      const id = `R${i}`;
      expect(
        () =>
          new Topic(app, id, {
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
    // The ids are free again, and a valid Topic under one of them is built.
    expect(new Topic(app, 'R0', { resourceId: 'R0', name: 'x', dataSets: [ref] }).name).toBe('x');
  });
  it("judges a metadata arn against the reference by the dataset id when the app has no identity, strictly otherwise, and writes the reference's arn, never the one it was given", () => {
    // An app with no identity writes {{account}} and {{region}} into the construct's arn, so the real arn a user writes differs
    // from it as a string while naming the same data set.
    const bare = new QuickSightApp({});
    const source = new DataSource(bare, 'W', { resourceId: 'W', name: 'W', typeProp: 'ATHENA' });
    const orders = new DataSet(bare, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    expect(orders.arn).toBe('arn:aws:quicksight:{{region}}:{{account}}:dataset/Orders');
    const real = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders';
    const t = new Topic(bare, 'Equal', {
      resourceId: 'Equal',
      name: 'Equal',
      dataSets: [{ dataSet: orders, metadata: { ...meta, datasetArn: real } }],
    });
    // The arn in the metadata was only checked: the one written is the reference's own, placeholders included.
    expect(t.toDefinition().DataSets[0].DatasetArn).toBe(orders.arn);
    // Another dataset's id is still a conflict, and so is the same id under another type segment.
    const elsewhere = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Elsewhere';
    const sourceKind = 'arn:aws:quicksight:us-east-1:123456789012:datasource/Orders';
    for (const [id, arn] of [
      ['Other', elsewhere],
      ['Kind', sourceKind],
    ]) {
      expect(
        () =>
          new Topic(bare, id, {
            resourceId: id,
            name: id,
            dataSets: [{ dataSet: orders, metadata: { ...meta, datasetArn: arn } }],
          }),
      ).toThrow(`${id}: dataSets[0]: metadata.datasetArn "${arn}" conflicts with the referenced`);
      expect(bare.node.tryFindChild(id)).toBeUndefined();
    }
    // With a complete identity the same two ids in two accounts are two data sets: the comparison is whole.
    const { app, orders: own } = fixture();
    const otherAccount = 'arn:aws:quicksight:us-east-1:other-acct:dataset/Orders';
    expect(
      () =>
        new Topic(app, 'Strict', {
          resourceId: 'Strict',
          name: 'Strict',
          dataSets: [{ dataSet: own, metadata: { ...meta, datasetArn: otherAccount } }],
        }),
    ).toThrow('Strict: dataSets[0]: metadata.datasetArn');
    // Equal arns are admitted, and the written arn is the reference's.
    const same = new Topic(app, 'Same', {
      resourceId: 'Same',
      name: 'Same',
      dataSets: [{ dataSet: own, metadata: { ...meta, datasetArn: own.arn } }],
    });
    expect(same.toDefinition().DataSets[0].DatasetArn).toBe(own.arn);
    // A placeholder in the metadata of an app with a complete identity is filled from it: beside an external arn of another
    // account it is a different data set and is refused, where an id-only comparison would let it through with no edge.
    const external = 'arn:aws:quicksight:us-east-1:other-acct:dataset/Orders';
    const placeholder = 'arn:aws:quicksight:{{region}}:{{account}}:dataset/Orders';
    expect(
      () =>
        new Topic(app, 'Ext', {
          resourceId: 'Ext',
          name: 'Ext',
          dataSets: [{ dataSetArn: external, metadata: { ...meta, datasetArn: placeholder } }],
        }),
    ).toThrow('Ext: dataSets[0]: metadata.datasetArn');
    expect(app.node.tryFindChild('Ext')).toBeUndefined();
    // A partial identity leaves the missing member's placeholder in the construct's arn, so the trailing id decides, and a real
    // arn is accepted under an account-only app and under a region-only app. The arn must be a QuickSight arn of the data set:
    // another service's arn ending in the same segment, and a folder named dataset, are not.
    const target = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders';
    for (const [id, identity, differs, free] of [
      [
        'Account',
        { awsAccountId: '123456789012' },
        'arn:aws:quicksight:us-east-1:other-acct:dataset/Orders',
        'arn:aws:quicksight:eu-west-1:123456789012:dataset/Orders',
      ],
      [
        'Region',
        { region: 'us-east-1' },
        'arn:aws:quicksight:eu-west-1:123456789012:dataset/Orders',
        'arn:aws:quicksight:us-east-1:other-acct:dataset/Orders',
      ],
    ] as const) {
      const partial = new QuickSightApp(identity);
      const partialSource = new DataSource(partial, 'W', {
        resourceId: 'W',
        name: 'W',
        typeProp: 'ATHENA',
      });
      const partialOrders = new DataSet(partial, 'Orders', {
        resourceId: 'Orders',
        name: 'Orders',
        dataSource: partialSource,
        table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
      });
      expect(
        () =>
          new Topic(partial, id, {
            resourceId: id,
            name: id,
            dataSets: [{ dataSet: partialOrders, metadata: { ...meta, datasetArn: target } }],
          }),
      ).not.toThrow();
      // Every field the identity knows is compared: a known account or region that differs names another data set, where the
      // trailing id alone would have let it through. A field the identity does not know is left to the data set id.
      expect(
        () =>
          new Topic(partial, `${id}Differs`, {
            resourceId: `${id}Differs`,
            name: `${id}Differs`,
            dataSets: [{ dataSet: partialOrders, metadata: { ...meta, datasetArn: differs } }],
          }),
      ).toThrow(`${id}Differs: dataSets[0]: metadata.datasetArn "${differs}" conflicts`);
      expect(partial.node.tryFindChild(`${id}Differs`)).toBeUndefined();
      expect(
        () =>
          new Topic(partial, `${id}Free`, {
            resourceId: `${id}Free`,
            name: `${id}Free`,
            dataSets: [{ dataSet: partialOrders, metadata: { ...meta, datasetArn: free } }],
          }),
      ).not.toThrow();
      for (const [kind, bad] of [
        ['S3', 'arn:aws:s3:::dataset/Orders'],
        ['Folder', 'arn:aws:quicksight:us-east-1:123456789012:folder/dataset/Orders'],
      ]) {
        expect(
          () =>
            new Topic(partial, `${id}${kind}`, {
              resourceId: `${id}${kind}`,
              name: `${id}${kind}`,
              dataSets: [{ dataSet: partialOrders, metadata: { ...meta, datasetArn: bad } }],
            }),
        ).toThrow('metadata.datasetArn');
      }
    }
  });
  it('writes no custom instructions on either operation when the prop is absent, and an empty string as the explicit clear', () => {
    const { app, orders } = fixture();
    const without = new Topic(app, 'Without', {
      resourceId: 'Without',
      name: 'Without',
      dataSets: [{ dataSet: orders, metadata: meta as DatasetMetadata }],
    });
    // The UpdateTopic page states no meaning for an absent member, and an update that wrote one would be rejected by a CLI whose
    // model predates it, so an absent prop writes nothing on the create, the update and the template alike.
    expect(without.toCliInput(CliOperation.CREATE)).not.toHaveProperty('CustomInstructions');
    expect(without.toCliInput(CliOperation.UPDATE)).not.toHaveProperty('CustomInstructions');
    expect(without.toCloudFormation().properties).not.toHaveProperty('CustomInstructions');
    const cleared = new Topic(app, 'Cleared', {
      resourceId: 'Cleared',
      name: 'Cleared',
      dataSets: [{ dataSet: orders, metadata: meta as DatasetMetadata }],
      customInstructions: '',
    });
    expect(cleared.toCliInput(CliOperation.UPDATE).CustomInstructions).toEqual({
      CustomInstructionsString: '',
    });
    // A create request has nothing deployed to clear, so it writes nothing; the template serves stack updates too, so it keeps
    // the empty string (the registry schema allows it) as the only way a stack can clear a deployed prompt.
    expect(cleared.toCliInput(CliOperation.CREATE)).not.toHaveProperty('CustomInstructions');
    expect(cleared.toCloudFormation().properties.CustomInstructions).toEqual({
      CustomInstructionsString: '',
    });
    expect(cleared.toCloudFormation().properties).not.toHaveProperty('Topic');
    const given = new Topic(app, 'Given', {
      resourceId: 'Given',
      name: 'Given',
      dataSets: [{ dataSet: orders, metadata: meta as DatasetMetadata }],
      customInstructions: 'Answer in USD.',
    });
    for (const operation of [CliOperation.CREATE, CliOperation.UPDATE]) {
      expect(given.toCliInput(operation).CustomInstructions).toEqual({
        CustomInstructionsString: 'Answer in USD.',
      });
    }
  });
  it('renders what it checked: a props object or a folderArns array changed after construction changes nothing', () => {
    const { app, orders } = fixture();
    const folders = [folder];
    const props = {
      resourceId: 'Frozen',
      name: 'Frozen',
      description: 'checked',
      customInstructions: 'checked',
      userExperienceVersion: 'LEGACY',
      qBusinessInsightsEnabled: true,
      folderArns: folders,
      dataSets: [
        {
          dataSet: orders,
          metadata: { ...meta, columns: [...(meta.columns ?? [])] } as DatasetMetadata,
        },
      ],
    };
    const t = new Topic(app, 'Frozen', props);
    const create = JSON.stringify(t.toCliInput(CliOperation.CREATE));
    const update = JSON.stringify(t.toCliInput(CliOperation.UPDATE));
    const cfn = JSON.stringify(t.toCloudFormation());
    // A TypeScript caller can write through a readonly prop; the checks already ran, so none of this may reach the output.
    folders.push('arn:aws:quicksight:us-east-1:123456789012:folder/G', 'not an arn');
    // Nor may a change to the data set entries or their metadata, whether through the props or through the public array.
    props.dataSets.push({ dataSet: orders, metadata: meta as DatasetMetadata });
    (props.dataSets[0].metadata.columns as unknown[]).push({ columnName: 'extra' });
    t.dataSets.push({ dataSet: orders, metadata: meta as DatasetMetadata });
    (t.dataSets[0].metadata.columns as unknown[]).push({ columnName: 'extra' });
    const loose = props as { [key: string]: unknown };
    loose.description = 'd'.repeat(500);
    loose.customInstructions = 'c'.repeat(9000);
    loose.userExperienceVersion = 'NOT_A_VERSION';
    loose.qBusinessInsightsEnabled = 'yes';
    expect(JSON.stringify(t.toCliInput(CliOperation.CREATE))).toBe(create);
    expect(JSON.stringify(t.toCliInput(CliOperation.UPDATE))).toBe(update);
    expect(JSON.stringify(t.toCloudFormation())).toBe(cfn);
    // The public list is a fresh copy on every read: what was pushed into one read is gone from the next, and the entries and
    // their metadata are not shared between two reads either.
    expect(t.dataSets).toHaveLength(1);
    expect(t.dataSets[0].metadata.columns).toHaveLength(meta.columns?.length ?? 0);
    expect(t.dataSets).not.toBe(t.dataSets);
    expect(t.dataSets[0]).not.toBe(t.dataSets[0]);
    expect(t.dataSets[0].metadata).not.toBe(t.dataSets[0].metadata);
    expect(t.node.root).toBe(app);
  });
  it('copies the metadata of every entry: one metadata object shared by two topics, changed between them, leaves the first topic as it was', () => {
    const { app, orders } = fixture();
    const shared = { ...meta, columns: [...(meta.columns ?? [])] } as DatasetMetadata;
    const first = new Topic(app, 'First', {
      resourceId: 'First',
      name: 'First',
      dataSets: [{ dataSet: orders, metadata: shared }],
    });
    const before = JSON.stringify(first.toCliInput(CliOperation.CREATE));
    (shared as { datasetName: string }).datasetName = 'Changed';
    (shared.columns as unknown[]).push({ columnName: 'extra' });
    const second = new Topic(app, 'Second', {
      resourceId: 'Second',
      name: 'Second',
      dataSets: [{ dataSet: orders, metadata: shared }],
    });
    expect(JSON.stringify(first.toCliInput(CliOperation.CREATE))).toBe(before);
    expect(second.toDefinition().DataSets[0].DatasetName).toBe('Changed');
    expect(first.dataSets[0].metadata).toEqual({ ...meta });
  });
  it('refuses metadata that is not plain JSON by name inside the refusal path, leaves no node, and never flattens a class instance', () => {
    const { app, orders } = fixture();
    class Holder {
      public readonly datasetName = 'Orders';
      public get columns() {
        return [{ columnName: 'amount' }];
      }
    }
    const rows: Array<[string, unknown]> = [
      ['a function inside columns', { ...meta, columns: [{ columnName: 'amount', fn: () => 1 }] }],
      ['a symbol member', { ...meta, columns: [{ columnName: 'amount', tag: Symbol('x') }] }],
      ['a class instance with a prototype getter', new Holder()],
      ['a Date', { ...meta, columns: [{ columnName: 'amount', when: new Date(0) }] }],
    ];
    for (const [label, bad] of rows) {
      const id = `Meta${label.replace(/\W/g, '')}`;
      expect(
        () =>
          new Topic(app, id, {
            resourceId: id,
            name: id,
            dataSets: [{ dataSet: orders, metadata: bad as DatasetMetadata }],
          }),
      ).toThrow(`${id}: dataSets[0].metadata`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    // The ids are free again, and plain metadata still builds.
    const ok = new Topic(app, 'MetaOk', {
      resourceId: 'MetaOk',
      name: 'MetaOk',
      dataSets: [{ dataSet: orders, metadata: meta as DatasetMetadata }],
    });
    expect(ok.dataSets[0].metadata).toEqual({ ...meta });
  });
});
