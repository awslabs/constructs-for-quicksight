// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  AccessDeniedException,
  DescribeAnalysisCommand,
  DescribeDashboardCommand,
  DescribeDataSetCommand,
  DescribeDataSourceCommand,
  DescribeFolderCommand,
  DescribeRefreshScheduleCommand,
  DescribeThemeCommand,
  DescribeTopicCommand,
  QuickSightClient,
  ResourceNotFoundException,
} from '@aws-sdk/client-quicksight';
import type { ExceptionResourceType } from '@aws-sdk/client-quicksight';
import { mockClient } from 'aws-sdk-client-mock';
import { ResourceType } from '@cfq/core';
import { describeResource, RESOURCE_OPS } from '../../src/aws/describe';
import { CliExitError } from '../../src/errors';
import dashboard200 from '../fixtures/responses/describe-dashboard-200.json';
import notFound from '../fixtures/responses/resource-not-found.json';

const qs = mockClient(QuickSightClient);
const client = new QuickSightClient({ region: 'us-east-1' });
const ids = { accountId: '123456789012', resourceId: 'sales-dash' };

function notFoundError(): ResourceNotFoundException {
  return new ResourceNotFoundException({
    $metadata: notFound.$metadata,
    message: notFound.Message,
    ResourceType: notFound.ResourceType as ExceptionResourceType,
  });
}

describe('describeResource', () => {
  beforeEach(() => qs.reset());

  it('reads a dashboard version status and number from the recorded 200', async () => {
    qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
    const r = await describeResource(client, ResourceType.DASHBOARD, ids);
    expect(r).toEqual({
      exists: true,
      observed: { status: 'CREATION_SUCCESSFUL', versionNumber: 3, errors: [] },
    });
    expect(qs.commandCalls(DescribeDashboardCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DashboardId: 'sales-dash',
    });
  });

  it('passes VersionNumber through when given', async () => {
    qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
    await describeResource(client, ResourceType.DASHBOARD, ids, 3);
    expect(qs.commandCalls(DescribeDashboardCommand)[0].args[0].input.VersionNumber).toBe(3);
  });

  it('maps the recorded ResourceNotFoundException to exists: false', async () => {
    qs.on(DescribeDashboardCommand).rejects(notFoundError());
    expect(await describeResource(client, ResourceType.DASHBOARD, ids)).toEqual({ exists: false });
  });

  it('rejects with AccessDeniedException instead of reading it as absent', async () => {
    qs.on(DescribeDashboardCommand).rejects(
      new AccessDeniedException({ $metadata: { httpStatusCode: 401 }, message: 'no' }),
    );
    await expect(describeResource(client, ResourceType.DASHBOARD, ids)).rejects.toBeInstanceOf(
      AccessDeniedException,
    );
  });

  it('collects version errors when the status is a failure', async () => {
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: {
        Version: {
          Status: 'CREATION_FAILED',
          VersionNumber: 4,
          Errors: [{ Type: 'DATA_SET_NOT_FOUND', Message: 'orders-ds missing' }],
        },
      },
    });
    const r = await describeResource(client, ResourceType.DASHBOARD, ids);
    expect(r).toEqual({
      exists: true,
      observed: {
        status: 'CREATION_FAILED',
        versionNumber: 4,
        errors: [{ type: 'DATA_SET_NOT_FOUND', message: 'orders-ds missing' }],
      },
    });
  });

  it('reads Analysis.Status for analyses', async () => {
    qs.on(DescribeAnalysisCommand).resolves({ Analysis: { Status: 'UPDATE_IN_PROGRESS' } });
    const r = await describeResource(client, ResourceType.ANALYSIS, {
      accountId: '123456789012',
      resourceId: 'a1',
    });
    expect(r).toEqual({
      exists: true,
      observed: { status: 'UPDATE_IN_PROGRESS', versionNumber: undefined, errors: [] },
    });
  });

  it('returns a null status for a dataset, which has none', async () => {
    qs.on(DescribeDataSetCommand).resolves({ DataSet: { DataSetId: 'orders-ds' } });
    const r = await describeResource(client, ResourceType.DATA_SET, {
      accountId: '123456789012',
      resourceId: 'orders-ds',
    });
    expect(r).toEqual({
      exists: true,
      observed: { status: null, versionNumber: undefined, errors: [] },
    });
  });

  it('reads Theme.Version.Status and passes VersionNumber through: the applier waits on the exact new theme version', async () => {
    qs.on(DescribeThemeCommand).resolves({
      Theme: { Version: { Status: 'UPDATE_SUCCESSFUL', VersionNumber: 7, Errors: [] } },
    });
    const themeIds = { accountId: '123456789012', resourceId: 'brand' };
    const r = await describeResource(client, ResourceType.THEME, themeIds, 7);
    expect(r).toEqual({
      exists: true,
      observed: { status: 'UPDATE_SUCCESSFUL', versionNumber: 7, errors: [] },
    });
    expect(qs.commandCalls(DescribeThemeCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      ThemeId: 'brand',
      VersionNumber: 7,
    });
    // Without a version the request carries none, and the described version is whatever the API returned.
    qs.reset();
    qs.on(DescribeThemeCommand).resolves({
      Theme: { Version: { Status: 'CREATION_SUCCESSFUL', VersionNumber: 1 } },
    });
    const latest = await describeResource(client, ResourceType.THEME, themeIds);
    expect(latest).toEqual({
      exists: true,
      observed: { status: 'CREATION_SUCCESSFUL', versionNumber: 1, errors: [] },
    });
    expect(qs.commandCalls(DescribeThemeCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      ThemeId: 'brand',
    });
  });

  it('maps a data source ErrorInfo to one error on CREATION_FAILED, and to none when absent', async () => {
    qs.on(DescribeDataSourceCommand).resolves({
      DataSource: {
        Status: 'CREATION_FAILED',
        ErrorInfo: { Type: 'ENGINE_VERSION_NOT_SUPPORTED', Message: 'engine too old' },
      },
    });
    const dsIds = { accountId: '123456789012', resourceId: 'warehouse' };
    expect(await describeResource(client, ResourceType.DATA_SOURCE, dsIds)).toEqual({
      exists: true,
      observed: {
        status: 'CREATION_FAILED',
        versionNumber: undefined,
        errors: [{ type: 'ENGINE_VERSION_NOT_SUPPORTED', message: 'engine too old' }],
      },
    });
    expect(qs.commandCalls(DescribeDataSourceCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DataSourceId: 'warehouse',
    });
    qs.reset();
    qs.on(DescribeDataSourceCommand).resolves({ DataSource: { Status: 'CREATION_SUCCESSFUL' } });
    expect(await describeResource(client, ResourceType.DATA_SOURCE, dsIds)).toEqual({
      exists: true,
      observed: { status: 'CREATION_SUCCESSFUL', versionNumber: undefined, errors: [] },
    });
  });

  it('describes a topic and a folder by id with a null status, which neither reports', async () => {
    qs.on(DescribeTopicCommand).resolves({ TopicId: 'sales-topic' });
    qs.on(DescribeFolderCommand).resolves({ Folder: { FolderId: 'shared' } });
    const topic = await describeResource(client, ResourceType.TOPIC, {
      accountId: '123456789012',
      resourceId: 'sales-topic',
    });
    const folder = await describeResource(client, ResourceType.FOLDER, {
      accountId: '123456789012',
      resourceId: 'shared',
    });
    const none = { exists: true, observed: { status: null, versionNumber: undefined, errors: [] } };
    expect(topic).toEqual(none);
    expect(folder).toEqual(none);
    expect(qs.commandCalls(DescribeTopicCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      TopicId: 'sales-topic',
    });
    expect(qs.commandCalls(DescribeFolderCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      FolderId: 'shared',
    });
  });

  it('maps ResourceNotFoundException to exists: false for a type other than Dashboard', async () => {
    qs.on(DescribeDataSourceCommand).rejects(notFoundError());
    qs.on(DescribeTopicCommand).rejects(notFoundError());
    expect(
      await describeResource(client, ResourceType.DATA_SOURCE, {
        accountId: '123456789012',
        resourceId: 'warehouse',
      }),
    ).toEqual({ exists: false });
    expect(
      await describeResource(client, ResourceType.TOPIC, {
        accountId: '123456789012',
        resourceId: 'sales-topic',
      }),
    ).toEqual({ exists: false });
  });

  it('refuses a resource type outside the enum by name, before any call, instead of reporting it as present', async () => {
    const p = describeResource(client, 'Widget' as unknown as ResourceType, ids);
    await expect(p).rejects.toBeInstanceOf(CliExitError);
    await expect(p).rejects.toThrow("Widget sales-dash: unsupported resource type 'Widget'");
    expect(qs.calls()).toHaveLength(0);
  });

  it('refuses a status string outside the documented set', async () => {
    qs.on(DescribeDashboardCommand).resolves({
      Dashboard: { Version: { Status: 'SOMETHING_NEW' as never } },
    });
    await expect(describeResource(client, ResourceType.DASHBOARD, ids)).rejects.toThrow(
      /unknown resource status "SOMETHING_NEW"/,
    );
  });

  it('needs a dataSetId for a refresh schedule and sends both ids', async () => {
    qs.on(DescribeRefreshScheduleCommand).resolves({
      RefreshSchedule: { ScheduleId: 'nightly' } as never,
    });
    await expect(
      describeResource(client, ResourceType.REFRESH_SCHEDULE, {
        accountId: '123456789012',
        resourceId: 'nightly',
      }),
    ).rejects.toThrow(/RefreshSchedule nightly: dataSetId is required/);
    await describeResource(client, ResourceType.REFRESH_SCHEDULE, {
      accountId: '123456789012',
      resourceId: 'nightly',
      dataSetId: 'orders-ds',
    });
    expect(qs.commandCalls(DescribeRefreshScheduleCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DataSetId: 'orders-ds',
      ScheduleId: 'nightly',
    });
  });

  it('has one ops row per ResourceType with the plan.json operation names', () => {
    expect(Object.keys(RESOURCE_OPS).sort()).toEqual([
      'Analysis',
      'Dashboard',
      'DataSet',
      'DataSource',
      'Folder',
      'RefreshSchedule',
      'Theme',
      'Topic',
    ]);
    expect(RESOURCE_OPS[ResourceType.DATA_SET]).toMatchObject({
      opSuffix: 'data-set',
      create: 'create-data-set',
      update: 'update-data-set',
      permissions: 'update-data-set-permissions',
    });
    expect(RESOURCE_OPS[ResourceType.REFRESH_SCHEDULE].permissions).toBeUndefined();
    expect(RESOURCE_OPS[ResourceType.TOPIC]).toMatchObject({
      permissions: 'update-topic-permissions',
      createAcceptsPermissions: false,
    });
    expect(RESOURCE_OPS[ResourceType.DASHBOARD].createAcceptsPermissions).toBe(true);
  });
});
