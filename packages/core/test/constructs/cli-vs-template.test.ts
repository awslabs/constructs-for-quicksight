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
import { Folder } from '../../src/constructs/folder';
import type { ManifestEntry } from '../../src/constructs/manifest';
import { Permissions, QuickSightActions } from '../../src/constructs/permissions';
import { RefreshSchedule } from '../../src/constructs/refresh-schedule';
import { ResourceType } from '../../src/constructs/resource';
import { applyApiShape } from '../../src/constructs/serialize';
import { Theme } from '../../src/constructs/theme';
import { Topic } from '../../src/constructs/topic';
import type { DatasetMetadata } from '../../src/generated';
import { API_MEMBER_OVERRIDES_CFN, API_RESHAPES, MEMBER_NAMES } from '../../src/generated/names';
import { QsType } from '../../src/types';

/** Members one target alone accepts. Acceptance facts, not spellings, so the tables do not record them. */
const CFN_ONLY_MEMBERS = ['IngestionWaitPolicy', 'AlternateDataSourceParameters'];

// The generated struct requires `datasetArn`, which the construct fills from the reference, so each use casts.
const topicMetadata: Omit<DatasetMetadata, 'datasetArn'> = {
  datasetName: 'Orders',
  columns: [{ columnName: 'amount', columnFriendlyName: 'Amount' }],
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
  new RefreshSchedule(app, 'Daily', {
    resourceId: 'Daily',
    dataSet: orders,
    refreshType: 'FULL_REFRESH',
    interval: 'DAILY',
    timeOfTheDay: '14:00',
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
      // The one recorded exception to "differ only where the tables say": the template keeps an empty custom prompt, the
      // create request omits it.
      if (template.CustomInstructions?.CustomInstructionsString === '') {
        expect(read(entry.files.cliInput)).not.toHaveProperty('CustomInstructions');
        delete template.CustomInstructions;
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
