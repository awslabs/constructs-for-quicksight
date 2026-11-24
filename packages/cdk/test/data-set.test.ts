// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { QuickSightApp, DataSet, DataSource, ResourceType } from '@cfq/core';
import { StubResource } from './helpers/stub-resource';
import { QuickSightDataSet } from '../src/data-set';
import { QuickSightDataSource } from '../src/data-source';

const core = () =>
  new QuickSightApp({
    awsAccountId: '123456789012',
    region: 'us-east-1',
    outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
  });
const cdk = () =>
  new Stack(new App(), 'TestStack', { env: { account: '123456789012', region: 'us-east-1' } });

test('emits the data set with DependsOn and Fn::GetAtt on its data source', () => {
  const stack = cdk();
  const app = core();
  const rs = new StubResource(app, 'Rs', {
    resourceType: ResourceType.DATA_SOURCE,
    resourceId: 'rs',
    cfnType: 'AWS::QuickSight::DataSource',
    properties: {
      AwsAccountId: '123456789012',
      DataSourceId: 'rs',
      Name: 'Redshift',
      Type: 'REDSHIFT',
    },
  });
  const sales = new StubResource(app, 'Sales', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    dependencies: [rs],
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'sales',
      Name: 'Sales',
      ImportMode: 'SPICE',
      PhysicalTableMap: {
        main: {
          CustomSql: {
            DataSourceArn: rs.arn,
            Name: 'main',
            SqlQuery: 'select 1 as n',
            Columns: [{ Name: 'n', Type: 'INTEGER' }],
          },
        },
      },
      LogicalTableMap: { main: { Alias: 'main', Source: { PhysicalTableId: 'main' } } },
      IngestionWaitPolicy: { WaitForSpiceIngestion: false },
      DataSetUsageConfiguration: {
        DisableUseAsDirectQuerySource: true,
        DisableUseAsImportedSource: false,
      },
      Tags: [{ Key: 'table_name', Value: 'dev.public.sales' }],
    },
  });
  new QuickSightDataSource(stack, 'Rs', { source: rs as unknown as DataSource });
  const adapter = new QuickSightDataSet(stack, 'Sales', { source: sales as unknown as DataSet });
  expect(adapter.cfn.cfnResourceType).toBe('AWS::QuickSight::DataSet');
  const template = Template.fromStack(stack);
  const rsId = Object.keys(template.findResources('AWS::QuickSight::DataSource'))[0];
  template.hasResource('AWS::QuickSight::DataSet', { DependsOn: [rsId] });
  template.hasResourceProperties('AWS::QuickSight::DataSet', {
    ImportMode: 'SPICE',
    PhysicalTableMap: {
      main: {
        CustomSql: {
          DataSourceArn: { 'Fn::GetAtt': [rsId, 'Arn'] },
          Name: 'main',
          SqlQuery: 'select 1 as n',
          Columns: [{ Name: 'n', Type: 'INTEGER' }],
        },
      },
    },
    LogicalTableMap: { main: { Alias: 'main', Source: { PhysicalTableId: 'main' } } },
    IngestionWaitPolicy: { WaitForSpiceIngestion: false },
    DataSetUsageConfiguration: {
      DisableUseAsDirectQuerySource: true,
      DisableUseAsImportedSource: false,
    },
    Tags: [{ Key: 'table_name', Value: 'dev.public.sales' }],
  });
});

test('passes a DataPrepConfiguration data set through without LogicalTableMap', () => {
  const stack = cdk();
  const app = core();
  const v3 = new StubResource(app, 'V3', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'v3',
    cfnType: 'AWS::QuickSight::DataSet',
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'v3',
      Name: 'V3',
      ImportMode: 'SPICE',
      PhysicalTableMap: {
        main: {
          CustomSql: {
            DataSourceArn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/rs',
            Name: 'main',
            SqlQuery: 'select 1 as n',
            Columns: [{ Name: 'n', Type: 'INTEGER', Id: 'n' }],
          },
        },
      },
      DataPrepConfiguration: {
        SourceTableMap: {},
        TransformStepMap: {},
        DestinationTableMap: { output: { Alias: 'V3' } },
      },
      SemanticModelConfiguration: {
        TableMap: { output: { Alias: 'V3', DestinationTableId: 'output' } },
      },
    },
  });
  new QuickSightDataSet(stack, 'V3', { source: v3 as unknown as DataSet });
  const [resource] = Object.values(
    Template.fromStack(stack).findResources('AWS::QuickSight::DataSet'),
  );
  expect(resource.Properties.LogicalTableMap).toBeUndefined();
  expect(resource.Properties.DataPrepConfiguration).toEqual({
    SourceTableMap: {},
    TransformStepMap: {},
    DestinationTableMap: { output: { Alias: 'V3' } },
  });
  expect(resource.Properties.SemanticModelConfiguration).toEqual({
    TableMap: { output: { Alias: 'V3', DestinationTableId: 'output' } },
  });
});

test('keeps an empty map two object levels down, where an override merge would prune it', () => {
  const stack = cdk();
  const nested = new StubResource(core(), 'Nested', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'nested',
    cfnType: 'AWS::QuickSight::DataSet',
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'nested',
      Name: 'Nested',
      ImportMode: 'SPICE',
      DataPrepConfiguration: {
        SourceTableMap: {},
        TransformStepMap: { step1: { Parameters: {} } },
        DestinationTableMap: { output: { Alias: 'Nested' } },
      },
    },
  });
  new QuickSightDataSet(stack, 'Nested', { source: nested as unknown as DataSet });
  const [resource] = Object.values(
    Template.fromStack(stack).findResources('AWS::QuickSight::DataSet'),
  );
  expect(resource.Properties.DataPrepConfiguration).toEqual({
    SourceTableMap: {},
    TransformStepMap: { step1: { Parameters: {} } },
    DestinationTableMap: { output: { Alias: 'Nested' } },
  });
});
