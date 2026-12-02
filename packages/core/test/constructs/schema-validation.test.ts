// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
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
import { Permissions, QuickSightActions } from '../../src/constructs/permissions';
import { RefreshSchedule } from '../../src/constructs/refresh-schedule';
import { ResourceType } from '../../src/constructs/resource';
import { Space } from '../../src/constructs/space';
import { Theme } from '../../src/constructs/theme';
import { Topic } from '../../src/constructs/topic';
import { TopicV2 } from '../../src/constructs/topic-v2';
import type { DatasetMetadata } from '../../src/generated';
import { MEMBER_NAMES } from '../../src/generated/names';
import {
  validateAnalysisDefinition,
  validateDashboardVersionDefinition,
  validateDatasetMetadata,
  validateLogicalTable,
  validatePermission,
  validatePhysicalTable,
  validateRefreshScheduleMap,
  validateResourcePermission,
  validateResourceProperties,
  validateThemeConfiguration,
} from '../../src/generated/validators';
import { QsType } from '../../src/types';

/**
 * The members that hold a JSON document, whose keys are the document's own and so are no member names. The sweep over the written
 * files does not read below them; the tables of JSON_DOCUMENT_MEMBERS name them, and a construct that adds one adds it here.
 */
const DOCUMENT_MEMBERS = new Set(['FlowDefinition']);

/** Request-level keys the constructs write that are not members of any generated struct. */
const REQUEST_KEYS = new Set([
  'AwsAccountId',
  'DashboardId',
  'AnalysisId',
  'DataSetId',
  'DataSourceId',
  'ThemeId',
  'TopicId',
  'FolderId',
  'SpaceId',
  'Resources',
  'Type',
  'Properties',
  'Permissions',
  'Tags',
  'Key',
  'Value',
  'GrantPermissions',
  'GrantLinkPermissions',
  'Topic',
  'CustomInstructions',
  'CustomInstructionsString',
  'Schedule',
  'Timezone',
  'TimeZone',
  'FolderArns',
  'LinkEntities',
  'LinkSharingConfiguration',
  'ValidationStrategy',
  'Mode',
  'VersionDescription',
  'DashboardPublishOptions',
  'ParentFolderArn',
  'FolderType',
  'SharingModel',
  'IngestionWaitPolicy',
  'AlternateDataSourceParameters',
]);

// The generated struct requires `datasetArn`, which the construct fills from the reference, so each use casts.
const topicMetadata: Omit<DatasetMetadata, 'datasetArn'> = {
  datasetName: 'Orders',
  columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
};

function app() {
  const a = new QuickSightApp({
    awsAccountId: '123456789012',
    region: 'us-east-1',
    outdir: mkdtempSync(join(tmpdir(), 'cfq-schema-')),
  });
  const source = new DataSource(a, 'Warehouse', {
    resourceId: 'Warehouse',
    name: 'Warehouse',
    typeProp: 'REDSHIFT',
    parameters: { redshiftParameters: { host: 'h.example.internal', port: 5439, database: 'db' } },
  });
  const table = {
    name: 'orders',
    columns: [
      { name: 'amount', qsType: QsType.DECIMAL },
      { name: 'order date', qsType: QsType.DATETIME },
    ],
  };
  const orders = new DataSet(a, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: source,
    table,
    schemaName: 'public',
  });
  const sql = new DataSet(a, 'Sql', {
    resourceId: 'Sql',
    name: 'Sql',
    dataSource: source,
    table,
    sqlQuery: 'select amount, "order date" from public.orders',
  });
  const theme = new Theme(a, 'Brand', {
    resourceId: 'Brand',
    name: 'Brand',
    configuration: { uiColorPalette: { primaryBackground: '#000000' } },
  });
  const reader = Permissions.namespacePrincipal(
    a.identity,
    'default',
    QuickSightActions.DASHBOARD_READER,
  );
  // The Dashboard substitutes the self-URL token. An Analysis refuses it at construction (no public page gives an
  // analysis console URL), so the Analysis gets a sheet without it.
  const dashboardSheet = {
    sheetId: 's1',
    name: 'Overview',
    textBoxes: [{ sheetTextBoxId: 't1', content: '<a href="${dashboard_self_url}">home</a>' }],
  };
  const analysisSheet = {
    sheetId: 's1',
    name: 'Overview',
    // Text box content is rich text, so it is well-formed XML (CFQ-FORMAT-001 refuses bare text).
    textBoxes: [{ sheetTextBoxId: 't1', content: '<p>Overview</p>' }],
  };
  const dashboard = new Dashboard(a, 'Sales', {
    resourceId: 'Sales',
    name: 'Sales',
    theme,
    dataSets: [
      { identifier: 'Orders', dataSet: orders },
      { identifier: 'Sql', dataSet: sql },
    ],
    definition: { sheets: [dashboardSheet], dataSetIdentifierDeclarations: [] },
    permissions: [reader],
    linkSharingPermissions: [reader],
  });
  const analysis = new Analysis(a, 'Explore', {
    resourceId: 'Explore',
    name: 'Explore',
    dataSets: [{ identifier: 'Orders', dataSet: orders }],
    definition: { sheets: [analysisSheet], dataSetIdentifierDeclarations: [] },
  });
  const topic = new Topic(a, 'Ask', {
    resourceId: 'Ask',
    name: 'Ask',
    description: 'Ask about sales',
    dataSets: [{ dataSet: orders, metadata: topicMetadata as DatasetMetadata }],
    customInstructions: 'Answer in USD.',
  });
  const folder = new Folder(a, 'Reports', {
    resourceId: 'Reports',
    name: 'Reports',
    permissions: [Permissions.group(a.identity, 'default', 'bi', QuickSightActions.FOLDER_OWNER)],
  });
  const schedule = new RefreshSchedule(a, 'Daily', {
    resourceId: 'Daily',
    dataSet: orders,
    refreshType: 'FULL_REFRESH',
    interval: 'DAILY',
    timeOfTheDay: '14:00',
  });
  const topicV2 = new TopicV2(a, 'AskV2', {
    resourceId: 'AskV2',
    name: 'Ask V2',
    description: 'Ask about sales',
    dataSets: [
      { dataSet: orders, dataSetName: 'Orders' },
      { dataSet: sql, dataSetName: 'Sql' },
    ],
    dataSetRelations: [
      {
        left: { dataSetArn: orders.arn, columnNames: ['amount'] },
        right: { dataSetArn: sql.arn, columnNames: ['amount'] },
      },
    ],
    customInstructions: 'Answer in USD.',
    permissions: [Permissions.group(a.identity, 'default', 'bi', QuickSightActions.TOPIC_OWNER)],
    tags: { team: 'bi' },
  });
  const space = new Space(a, 'Hub', {
    resourceId: 'Hub',
    name: 'Hub',
    description: 'Ask about sales',
    resources: [
      { resourceType: 'DATA_SET', resource: orders },
      { resourceType: 'TOPIC', resource: topicV2 },
      {
        resourceType: 'KNOWLEDGE_BASE',
        resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/docs',
      },
    ],
    permissions: [Permissions.group(a.identity, 'default', 'bi', ['quicksight:DescribeSpace'])],
    tags: { team: 'bi' },
  });
  // The document's keys are its own: `my-key` is no member name, and the sweep over the written files must not read below it.
  const flow = new Flow(a, 'Onboarding', {
    resourceId: 'onboarding',
    name: 'Onboarding',
    description: 'Walks a new user through setup',
    flowDefinition: { nodes: [{ id: 'n1', 'my-key': [1, 'two'] }], version: 2 },
    permissions: [Permissions.group(a.identity, 'default', 'bi', ['quicksight:DescribeFlow'])],
  });
  return {
    a,
    source,
    orders,
    sql,
    theme,
    dashboard,
    analysis,
    topic,
    folder,
    schedule,
    topicV2,
    space,
    flow,
  };
}

// The validators take the serialized PascalCase JSON: every input below is a construct's toDefinition() output or a member of
// its toCloudFormation().properties, never a camelCase struct, which a validator reads as a body with no recognized member and
// would pass or fail for the wrong reason. The registry schema the validators are generated from is CloudFormation's, so where
// the two targets spell a member differently (the refresh schedule's TimeZone) the template's properties are what is validated.
describe('every construct satisfies the generated registry validators', () => {
  const f = app();
  afterAll(() => rm(f.a.outdir, { recursive: true, force: true }));

  it('dashboard and analysis definitions (serialized, as toDefinition() renders them)', () => {
    const dash = f.dashboard.toDefinition();
    expect(dash.DataSetIdentifierDeclarations).toHaveLength(2);
    expect(validateDashboardVersionDefinition(dash as never, '', 'Dashboard')).toEqual([]);
    expect(validateAnalysisDefinition(f.analysis.toDefinition() as never, '', 'Analysis')).toEqual(
      [],
    );
    // A planted control: the camelCase struct the construct holds is NOT a valid input, so a test that handed it over would
    // measure nothing.
    const camel = (
      f.analysis as unknown as { _rawDefinition(): { [key: string]: unknown } }
    )._rawDefinition();
    expect(validateAnalysisDefinition(camel as never, '', 'Analysis').length).toBeGreaterThan(0);
  });
  it('physical and logical tables, theme configuration, topic dataset metadata, refresh schedule map (serialized members of the rendered bodies)', () => {
    for (const ds of [f.orders, f.sql]) {
      const def = ds.toDefinition();
      expect(
        validatePhysicalTable(def.PhysicalTableMap[ds.physicalTableId] as never, '', 'DataSet'),
      ).toEqual([]);
      // The chainless DataSet maps its one physical table through a single logical table.
      expect(
        validateLogicalTable(def.LogicalTableMap[ds.physicalTableId] as never, '', 'DataSet'),
      ).toEqual([]);
    }
    expect(
      validateThemeConfiguration(f.theme.toDefinition().Configuration as never, '', 'Theme'),
    ).toEqual([]);
    expect(
      validateDatasetMetadata(f.topic.toDefinition().DataSets[0] as never, '', 'Topic'),
    ).toEqual([]);
    // The template's Schedule carries the CloudFormation spelling (TimeZone), which the registry schema knows; the API body's
    // Timezone is not a member of it.
    expect(
      validateRefreshScheduleMap(
        f.schedule.toCloudFormation().properties.Schedule as never,
        '',
        'RefreshSchedule',
      ),
    ).toEqual([]);
  });
  it('permissions, including the folder constraint on action count', () => {
    for (const r of [f.dashboard, f.folder, f.topicV2, f.space]) {
      for (const p of r.toCloudFormation().properties.Permissions as unknown[]) {
        expect(validateResourcePermission(p as never, '', r.resourceType)).toEqual([]);
      }
    }
    // A Flow's grants are the generated Permission, which has the same two members as a ResourcePermission and its own bounds.
    const flowGrants = f.flow.toCloudFormation().properties.Permissions as unknown[];
    expect(flowGrants).toHaveLength(1);
    for (const p of flowGrants) {
      expect(validatePermission(p as never, '', 'Flow')).toEqual([]);
    }
    const tooMany = Permissions.principal(
      'arn:aws:quicksight:us-east-1:123456789012:group/default/g',
      Array.from({ length: 21 }, (_, i) => `quicksight:Action${i}`),
    );
    expect(
      validateResourcePermission(
        { Principal: tooMany.principal, Actions: tooMany.actions } as never,
        '',
        'Folder',
      ).length,
    ).toBeGreaterThan(0);
  });
  it('every PascalCase key written into cfq.out is a generated member name or a request-level key', () => {
    const assembly = f.a.synth();
    const unrecognized = new Set<string>();
    const memberNames = new Set<string>(Object.values(MEMBER_NAMES));
    const walk = (v: unknown, underUserMap: boolean) => {
      if (Array.isArray(v)) {
        v.forEach((x) => walk(x, false));
        return;
      }
      if (v && typeof v === 'object') {
        for (const [k, val] of Object.entries(v as { [key: string]: unknown })) {
          const userMap = [
            'PhysicalTableMap',
            'LogicalTableMap',
            'FieldFolders',
            'TableMap',
            'SourceTableMap',
            'TransformStepMap',
            'DestinationTableMap',
            'Resources',
          ].includes(k);
          if (!underUserMap && !REQUEST_KEYS.has(k) && !memberNames.has(k)) {
            unrecognized.add(k);
          }
          // A JSON document is not read: its keys are its own, at every depth, and none of them is a member name.
          if (!DOCUMENT_MEMBERS.has(k)) {
            walk(val, userMap);
          }
        }
      }
    };
    // Must-flag control: a key that is neither a member name nor a request key is reported, and a user map's own keys are not; the
    // keys of a JSON document are not either, at any depth, while the member beside the document is still read.
    walk(
      {
        NotAMember: { AlsoNot: 1 },
        PhysicalTableMap: { anyUserKey: {} },
        FlowDefinition: { 'my-key': [{ deeper: { 'still-not': 1 } }] },
      },
      false,
    );
    expect([...unrecognized].sort()).toEqual(['AlsoNot', 'NotAMember']);
    unrecognized.clear();
    // Every reader skips the assembly's .gitignore by name; it is the one non-JSON file synth writes. The run sidecar
    // lists hashes, not resource requests, so it is skipped with the manifest.
    const files = readdirSync(assembly.directory).filter(
      (n) => n !== 'manifest.json' && n !== 'manifest.run.json' && n !== '.gitignore',
    );
    // The denominator: exactly the files the manifest lists (each resource's request, template and, when it has grants, its
    // permissions file); a walk over fewer files than that would read [] for what it never opened, and a stray extra file
    // would be walked unannounced.
    const listed = assembly.manifest.resources.flatMap((r) => Object.values(r.files));
    expect(listed.length).toBeGreaterThan(0);
    expect([...files].sort()).toEqual([...listed].sort());
    for (const file of files) {
      walk(JSON.parse(readFileSync(join(assembly.directory, file), 'utf8')), false);
    }
    expect([...unrecognized].sort()).toEqual([]);
  });
  it('the whole CloudFormation Properties of all eleven resource types satisfy the registry schema', () => {
    const onePerType = new Map<string, { properties: unknown }>();
    for (const r of [
      f.source,
      f.orders,
      f.theme,
      f.dashboard,
      f.analysis,
      f.topic,
      f.folder,
      f.schedule,
      f.topicV2,
      f.space,
      f.flow,
    ]) {
      onePerType.set(r.resourceType, r.toCloudFormation());
    }
    // Every type the package knows has a row: compared as sets, so a type added to the enum without a row fails here, with no
    // count to keep in step.
    expect(new Set(onePerType.keys())).toEqual(new Set(Object.values(ResourceType)));
    const violations: { [resourceType: string]: unknown } = {};
    for (const [resourceType, template] of onePerType) {
      const found = validateResourceProperties(resourceType, template.properties);
      if (found.length > 0) {
        violations[resourceType] = found;
      }
    }
    expect(violations).toEqual({});
    // Must-flag control for EVERY type: the same call, with that type's own template given a malformed account id (every
    // schema bounds AwsAccountId to twelve digits), reports a violation that names it, so a type the validator holds no schema
    // for cannot pass for a clean template.
    for (const [resourceType, template] of onePerType) {
      const properties = {
        ...(template.properties as { [key: string]: unknown }),
        AwsAccountId: 'not-an-account',
      };
      const found = validateResourceProperties(resourceType, properties);
      expect({
        resourceType,
        flagsAccount: JSON.stringify(found).includes('AwsAccountId'),
      }).toEqual({ resourceType, flagsAccount: true });
    }
    // A type name the validator does not know is a throw, never an empty (clean) answer.
    expect(() => validateResourceProperties('NotAType', {})).toThrow();
    // A second control: a Folder whose one grant carries 21 actions is refused.
    const folder = f.folder.toCloudFormation().properties as { [key: string]: unknown };
    const planted = {
      ...folder,
      Permissions: [
        {
          Principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/g',
          Actions: Array.from({ length: 21 }, (_, i) => `quicksight:Action${i}`),
        },
      ],
    };
    expect(validateResourceProperties('Folder', planted).length).toBeGreaterThan(0);
  });
});
