// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { QuickSightApp, DataSource, ResourceType } from '@cfq/core';
import { StubResource } from './helpers/stub-resource';
import { QuickSightDataSource } from '../src/data-source';

const core = () =>
  new QuickSightApp({
    awsAccountId: '123456789012',
    region: 'us-east-1',
    outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
  });
const cdk = () =>
  new Stack(new App(), 'TestStack', { env: { account: '123456789012', region: 'us-east-1' } });

const props = {
  AwsAccountId: '123456789012',
  DataSourceId: 'rs',
  Name: 'Redshift',
  Type: 'REDSHIFT',
  DataSourceParameters: {
    RedshiftParameters: { Host: 'example.internal', Port: 5439, Database: 'dev' },
  },
  VpcConnectionProperties: {
    VpcConnectionArn: 'arn:aws:quicksight:us-east-1:123456789012:vpcConnection/vpc1',
  },
  Permissions: [
    {
      Principal: 'arn:aws:quicksight:us-east-1:123456789012:group/default/admins',
      Actions: ['quicksight:DescribeDataSource', 'quicksight:UpdateDataSource'],
    },
  ],
};

test('emits AWS::QuickSight::DataSource with every core property', () => {
  const stack = cdk();
  const src = new StubResource(core(), 'Rs', {
    resourceType: ResourceType.DATA_SOURCE,
    resourceId: 'rs',
    cfnType: 'AWS::QuickSight::DataSource',
    properties: props,
  });
  const adapter = new QuickSightDataSource(stack, 'Rs', { source: src as unknown as DataSource });
  expect(adapter.cfn.cfnResourceType).toBe('AWS::QuickSight::DataSource');
  Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::DataSource', { ...props });
});

test('refuses a source without a property AWS::QuickSight::DataSource requires, naming the core path and the member', () => {
  const stack = cdk();
  const withoutName: { [key: string]: unknown } = { ...props };
  delete withoutName.Name;
  const src = new StubResource(core(), 'Rs', {
    resourceType: ResourceType.DATA_SOURCE,
    resourceId: 'rs',
    cfnType: 'AWS::QuickSight::DataSource',
    properties: withoutName,
  });
  expect(
    () => new QuickSightDataSource(stack, 'Rs', { source: src as unknown as DataSource }),
  ).toThrow(
    /^TestStack\/Rs: core DataSource Rs has no Name, which AWS::QuickSight::DataSource requires; set it on the core resource$/,
  );
  expect(
    Object.keys(Template.fromStack(stack).findResources('AWS::QuickSight::DataSource')),
  ).toEqual([]);
});

test('refuses a source of another type', () => {
  const stack = cdk();
  const ds = new StubResource(core(), 'Sales', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    properties: { AwsAccountId: '123456789012', DataSetId: 'sales' },
  });
  expect(
    () => new QuickSightDataSource(stack, 'Bad', { source: ds as unknown as DataSource }),
  ).toThrow(/TestStack\/Bad: QuickSightDataSource adapts a DataSource, got DataSet \(Sales\)/);
});
