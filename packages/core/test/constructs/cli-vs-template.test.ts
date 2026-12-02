// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Analysis } from '../../src/constructs/analysis';
import { QuickSightApp } from '../../src/constructs/app';
import { Dashboard } from '../../src/constructs/dashboard';
import { DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { Flow } from '../../src/constructs/flow';
import { Folder } from '../../src/constructs/folder';
import type { ManifestEntry } from '../../src/constructs/manifest';
import { Permissions, QuickSightActions } from '../../src/constructs/permissions';
import { RefreshSchedule } from '../../src/constructs/refresh-schedule';
import { ResourceType } from '../../src/constructs/resource';
import { applyApiShape } from '../../src/constructs/serialize';
import { Space } from '../../src/constructs/space';
import { Theme } from '../../src/constructs/theme';
import { Topic } from '../../src/constructs/topic';
import { TopicV2 } from '../../src/constructs/topic-v2';
import type { DatasetMetadata } from '../../src/generated';
import { API_MEMBER_OVERRIDES_CFN, API_RESHAPES, MEMBER_NAMES } from '../../src/generated/names';
import { QsType } from '../../src/types';

/** Members one target alone accepts. Acceptance facts, not spellings, so the tables do not record them. */
const CFN_ONLY_MEMBERS = ['IngestionWaitPolicy', 'AlternateDataSourceParameters'];

/**
 * What a Space's template holds and its create request does not. CreateSpace takes the id, a name and a description; the
 * resources and the grants are the requests UpdateSpaceResources and UpdateSpacePermissions, the tags are no request's (CreateSpace
 * and UpdateSpace take none and TagResource lists no space, so the template is their one writer), and the CloudFormation
 * resource has all three as properties. Another acceptance fact, recorded for the one type that has it.
 */
const SPACE_TEMPLATE_ONLY_MEMBERS = ['Resources', 'Permissions', 'Tags'];

// The generated struct requires `datasetArn`, which the construct fills from the reference, so each use casts.
const topicMetadata: Omit<DatasetMetadata, 'datasetArn'> = {
  datasetName: 'Orders',
  columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
};

/**
 * A flow's document. Its keys are its own: `my-key` is no member name, `kpiVisual` is one the API tables would respell, `Name` is
 * the name of a member of the flow beside it and the empty key is a key. It holds no null, which CloudFormation refuses anywhere in
 * a template and the synth refuses with it.
 */
const FLOW_DOCUMENT = {
  nodes: [{ id: 'n1', kpiVisual: { 'my-key': [1, 2.5, 'three', true] }, next: 'n2' }, { id: 'n2' }],
  Name: 'a key named like a member',
  '': 'an empty key',
};

function everyType(outdir: string): QuickSightApp {
  const app = new QuickSightApp({ outdir, awsAccountId: '123456789012', region: 'us-east-1' });
  const source = new DataSource(app, 'Warehouse', {
    resourceId: 'Warehouse',
    name: 'Warehouse',
    typeProp: 'REDSHIFT',
    parameters: { redshiftParameters: { host: 'h.example.internal', port: 5439, database: 'db' } },
  });
  const table = { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
  const orders = new DataSet(app, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: source,
    table,
  });
  const theme = new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
  const reader = Permissions.namespacePrincipal(
    app.identity,
    'default',
    QuickSightActions.DASHBOARD_READER,
  );
  new Dashboard(app, 'Sales', {
    resourceId: 'Sales',
    name: 'Sales',
    theme,
    dataSets: [{ identifier: 'Orders', dataSet: orders }],
    definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    permissions: [reader],
    linkSharingPermissions: [reader],
    tags: { team: 'bi' },
  });
  new Analysis(app, 'Explore', {
    resourceId: 'Explore',
    name: 'Explore',
    dataSets: [{ identifier: 'Orders', dataSet: orders }],
    definition: { sheets: [], dataSetIdentifierDeclarations: [] },
  });
  new Topic(app, 'Ask', {
    resourceId: 'Ask',
    name: 'Ask',
    description: 'Ask about sales',
    dataSets: [{ dataSet: orders, metadata: topicMetadata as DatasetMetadata }],
    customInstructions: 'Answer in USD.',
  });
  // An empty prompt is the one value the two targets treat apart: the template keeps it (a stack update can clear a deployed
  // prompt with it) and the create request leaves it out.
  new Topic(app, 'AskEmpty', {
    resourceId: 'AskEmpty',
    name: 'AskEmpty',
    dataSets: [{ dataSet: orders, metadata: topicMetadata as DatasetMetadata }],
    customInstructions: '',
  });
  new Folder(app, 'Reports', { resourceId: 'Reports', name: 'Reports', folderType: 'SHARED' });
  // A TopicV2 nests four members under Topic in the create request and keeps them flat in the template. Its grant is the
  // second recorded exception below: CreateTopicV2 accepts no Permissions, so the template and the UpdateTopicPermissionsV2
  // request carry the grant and the create request does not. The other resource whose template holds members its request
  // lacks is the Space below (SPACE_TEMPLATE_ONLY_MEMBERS), the third exception.
  const topicReader = Permissions.namespacePrincipal(
    app.identity,
    'default',
    QuickSightActions.TOPIC_READER,
  );
  const customers = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Customers';
  new TopicV2(app, 'AskV2', {
    resourceId: 'AskV2',
    name: 'AskV2',
    description: 'Ask about sales',
    dataSets: [{ dataSet: orders, dataSetName: 'Orders' }, { dataSetArn: customers }],
    dataSetRelations: [
      {
        left: { dataSetArn: orders.arn, columnNames: ['amount'] },
        right: { dataSetArn: customers, columnNames: ['amount'] },
      },
    ],
    customInstructions: 'Answer in USD.',
    folderArns: ['arn:aws:quicksight:us-east-1:123456789012:folder/Reports'],
    permissions: [topicReader],
    tags: { team: 'bi' },
  });
  // The empty prompt of a TopicV2, as a Topic's AskEmpty above: the template keeps it, the create request leaves it out.
  new TopicV2(app, 'AskV2Empty', {
    resourceId: 'AskV2Empty',
    name: 'AskV2Empty',
    customInstructions: '',
  });
  new Space(app, 'Hub', {
    resourceId: 'Hub',
    name: 'Hub',
    description: 'Ask about sales',
    resources: [
      { resourceType: 'DATA_SET', resource: orders },
      {
        resourceType: 'KNOWLEDGE_BASE',
        resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/docs',
      },
    ],
    permissions: [Permissions.group(app.identity, 'default', 'bi', ['quicksight:DescribeSpace'])],
    tags: { team: 'bi' },
  });
  new RefreshSchedule(app, 'Daily', {
    resourceId: 'Daily',
    dataSet: orders,
    refreshType: 'FULL_REFRESH',
    interval: 'DAILY',
    timeOfTheDay: '14:00',
  });
  // A Flow takes its grants inline on both targets, holds a document that neither target may respell, and carries no id: the
  // service assigns the FlowId, so neither file holds one.
  new Flow(app, 'Onboarding', {
    resourceId: 'Onboarding',
    name: 'Onboarding',
    description: 'Walks a new user through setup',
    flowDefinition: FLOW_DOCUMENT,
    permissions: [
      Permissions.group(app.identity, 'default', 'analysts', [
        'quicksight:DescribeFlow',
        'quicksight:UpdateFlow',
      ]),
    ],
  });
  return app;
}

/*
 * No undo helper: the template's properties are CloudFormation-keyed, so the expected CLI body is those properties
 * through `applyApiShape(properties, resourceType)` (the resource short name is the `ResourceType` value), the same
 * tables-only function the writer uses.
 */

describe('cli-input.json and template.json differ only where the API-side tables say', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfq-targets-'));
  const assembly = everyType(join(dir, 'cfq.out')).synth();
  const read = (name: string) => JSON.parse(readFileSync(join(assembly.directory, name), 'utf8'));
  // A template holds the one resource under an alphanumeric logical id derived from the resource id, so the id is not
  // looked up by name: the template must hold exactly one resource and its properties are that resource's.
  const propertiesOf = (entry: ManifestEntry) => {
    const resources = Object.values(read(entry.files.template).Resources) as Array<{
      Properties: ReturnType<typeof JSON.parse>;
    }>;
    expect(resources).toHaveLength(1);
    return resources[0].Properties;
  };
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('synthesizes every resource type', () => {
    expect(new Set(assembly.manifest.resources.map((r) => r.resourceType))).toEqual(
      new Set(Object.values(ResourceType)),
    );
  });
  it.each(assembly.manifest.resources.map((r) => [r.constructPath, r] as const))(
    '%s: the CLI body equals the template properties shaped by the API-side tables',
    (_path, entry) => {
      const template = propertiesOf(entry);
      for (const m of CFN_ONLY_MEMBERS) {
        delete template[m];
      }
      // The first of three recorded exceptions to "differ only where the tables say": the template keeps an empty custom prompt,
      // the create request omits it. It holds for the two topic types and for no other: a Topic and a TopicV2 leave an empty
      // prompt out of a create request because a create has nothing to clear, and no other type has a prompt at all.
      if (
        (entry.resourceType === ResourceType.TOPIC ||
          entry.resourceType === ResourceType.TOPIC_V2) &&
        template.CustomInstructions?.CustomInstructionsString === ''
      ) {
        expect(read(entry.files.cliInput)).not.toHaveProperty('CustomInstructions');
        delete template.CustomInstructions;
      }
      // The second, for a TopicV2 with grants: CreateTopicV2 takes no Permissions, so the template carries the grants that the
      // UpdateTopicPermissionsV2 request sends, and the create request has none. It is keyed on the permissions request and not
      // on the template's member, so a template that lost the grants fails here instead of comparing equal.
      if (
        entry.resourceType === ResourceType.TOPIC_V2 &&
        entry.files.permissionsCliInput !== undefined
      ) {
        expect(read(entry.files.cliInput)).not.toHaveProperty('Permissions');
        expect(template.Permissions).toEqual(
          read(entry.files.permissionsCliInput).GrantPermissions,
        );
        delete template.Permissions;
      }
      // The third: a Space's template holds the three members its create request lacks, each present in this fixture.
      if (entry.resourceType === ResourceType.SPACE) {
        for (const member of SPACE_TEMPLATE_ONLY_MEMBERS) {
          expect(read(entry.files.cliInput)).not.toHaveProperty(member);
          expect(template).toHaveProperty(member);
          delete template[member];
        }
      }
      expect(read(entry.files.cliInput)).toEqual(applyApiShape(template, entry.resourceType));
    },
  );
  it('the recorded spots are real differences in the written files', () => {
    const schedule = assembly.manifest.resources.find(
      (r) => r.resourceType === ResourceType.REFRESH_SCHEDULE,
    )!;
    expect(read(schedule.files.cliInput).Schedule.ScheduleFrequency).toEqual(
      expect.objectContaining({ Timezone: 'UTC' }),
    );
    expect(propertiesOf(schedule).Schedule.ScheduleFrequency).toEqual(
      expect.objectContaining({ TimeZone: 'UTC' }),
    );
    expect(API_MEMBER_OVERRIDES_CFN.ScheduleFrequency.TimeZone).toBe('Timezone');
    expect(MEMBER_NAMES.timeZone).toBe('TimeZone');
    const topic = assembly.manifest.resources.find((r) => r.constructPath === 'Ask')!;
    const empty = assembly.manifest.resources.find((r) => r.constructPath === 'AskEmpty')!;
    expect(propertiesOf(empty).CustomInstructions).toEqual({ CustomInstructionsString: '' });
    expect(read(empty.files.cliInput)).not.toHaveProperty('CustomInstructions');
    const emptyV2 = assembly.manifest.resources.find((r) => r.constructPath === 'AskV2Empty')!;
    expect(emptyV2.resourceType).toBe(ResourceType.TOPIC_V2);
    expect(propertiesOf(emptyV2).CustomInstructions).toEqual({ CustomInstructionsString: '' });
    expect(read(emptyV2.files.cliInput)).not.toHaveProperty('CustomInstructions');
    expect(API_RESHAPES.Topic).toEqual({
      nestUnder: 'Topic',
      members: ['ConfigOptions', 'DataSets', 'Description', 'Name', 'UserExperienceVersion'],
    });
    expect(Object.keys(read(topic.files.cliInput).Topic).sort()).toEqual(
      API_RESHAPES.Topic.members,
    );
    expect(read(topic.files.cliInput)).toHaveProperty('CustomInstructions');
    expect(propertiesOf(topic)).toEqual(
      expect.objectContaining({
        Name: 'Ask',
        CustomInstructions: { CustomInstructionsString: 'Answer in USD.' },
      }),
    );
    expect(propertiesOf(topic)).not.toHaveProperty('Topic');
    // The same nest for a TopicV2, with its own four members; FolderArns and CustomInstructions stay beside Topic.
    const topicV2 = assembly.manifest.resources.find((r) => r.constructPath === 'AskV2')!;
    expect(API_RESHAPES.TopicV2).toEqual({
      nestUnder: 'Topic',
      members: ['DataSetRelations', 'DataSets', 'Description', 'Name'],
    });
    expect(Object.keys(read(topicV2.files.cliInput).Topic).sort()).toEqual(
      API_RESHAPES.TopicV2.members,
    );
    expect(read(topicV2.files.cliInput).Topic).not.toHaveProperty('FolderArns');
    expect(read(topicV2.files.cliInput)).toEqual(
      expect.objectContaining({
        CustomInstructions: { CustomInstructionsString: 'Answer in USD.' },
        FolderArns: ['arn:aws:quicksight:us-east-1:123456789012:folder/Reports'],
      }),
    );
    expect(propertiesOf(topicV2)).toEqual(
      expect.objectContaining({
        Name: 'AskV2',
        CustomInstructions: { CustomInstructionsString: 'Answer in USD.' },
      }),
    );
    expect(propertiesOf(topicV2)).not.toHaveProperty('Topic');
    // The second recorded spot: the grant of AskV2 is in the template and in the UpdateTopicPermissionsV2 request, and the
    // create request has no Permissions.
    const grants = [
      {
        Principal: 'arn:aws:quicksight:us-east-1:123456789012:namespace/default',
        Actions: QuickSightActions.TOPIC_READER,
      },
    ];
    expect(read(topicV2.files.cliInput)).not.toHaveProperty('Permissions');
    expect(propertiesOf(topicV2).Permissions).toEqual(grants);
    expect(read(topicV2.files.permissionsCliInput!)).toEqual({
      AwsAccountId: '123456789012',
      TopicId: 'AskV2',
      GrantPermissions: grants,
    });
    // A Space has no nest: its create request is the id, the name and the description, and its template adds the resources, the
    // grants and the tags; the grants are the separate permissions file.
    const space = assembly.manifest.resources.find((r) => r.constructPath === 'Hub')!;
    expect(Object.keys(read(space.files.cliInput)).sort()).toEqual([
      'AwsAccountId',
      'Description',
      'Name',
      'SpaceId',
    ]);
    expect(Object.keys(propertiesOf(space)).sort()).toEqual([
      'AwsAccountId',
      'Description',
      'Name',
      'Permissions',
      'Resources',
      'SpaceId',
      'Tags',
    ]);
    expect(read(space.files.permissionsCliInput!)).toHaveProperty('GrantPermissions');
  });
  it('a flow keeps its document as it was given in the create request and in the template', () => {
    const flow = assembly.manifest.resources.find((r) => r.resourceType === ResourceType.FLOW)!;
    const request = read(flow.files.cliInput);
    const template = propertiesOf(flow);
    // The two files are the same bytes at the document, and those are the bytes of the props: no key respelled, refused or dropped.
    for (const written of [request.FlowDefinition, template.FlowDefinition]) {
      expect(written).toEqual(FLOW_DOCUMENT);
      expect(JSON.stringify(written)).toBe(JSON.stringify(FLOW_DOCUMENT));
    }
    // The service assigns the FlowId and the arn, so no file holds one, and the resourceId is never a property of a request.
    expect(request).not.toHaveProperty('FlowId');
    expect(template).not.toHaveProperty('FlowId');
    // CreateFlow takes its grants inline, as the template does: the same list, and no separate permissions request.
    expect(request.Permissions).toHaveLength(1);
    expect(request.Permissions).toEqual(template.Permissions);
    expect(flow.files).not.toHaveProperty('permissionsCliInput');
  });
  it('an unrecorded difference is caught (planted control)', () => {
    const dashboard = assembly.manifest.resources.find(
      (r) => r.resourceType === ResourceType.DASHBOARD,
    )!;
    const mutated = { ...read(dashboard.files.cliInput), Nme: 'Sales' };
    delete mutated.Name;
    expect(mutated).not.toEqual(applyApiShape(propertiesOf(dashboard), ResourceType.DASHBOARD));
  });
});
