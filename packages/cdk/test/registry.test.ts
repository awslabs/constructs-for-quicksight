// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { QuickSightApp, ResourceType } from '@cfq/core';
import { AdapterRegistry } from '../src/registry';
import { StubResource } from './helpers/stub-resource';
import { TestAdapter } from './helpers/test-adapter';

function coreApp(): QuickSightApp {
  return new QuickSightApp({
    awsAccountId: '123456789012',
    region: 'us-east-1',
    outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
  });
}

function dataSet(core: QuickSightApp, id: string, resourceId: string) {
  return new StubResource(core, id, {
    resourceType: ResourceType.DATA_SET,
    resourceId,
    cfnType: 'AWS::QuickSight::DataSet',
    properties: { AwsAccountId: '123456789012', DataSetId: resourceId },
  });
}

describe('AdapterRegistry', () => {
  const env = { account: '111122223333', region: 'us-west-2' };

  test('finds an adapter by its core resource object, not by its construct path', () => {
    const stack = new Stack(new App(), 'S', { env });
    const a = dataSet(coreApp(), 'Sales', 'sales');
    const b = dataSet(coreApp(), 'Sales', 'sales');
    expect(a.node.path).toBe(b.node.path);
    const adapterA = new TestAdapter(stack, 'A', a, 'DataSetId');
    const adapterB = new TestAdapter(stack, 'B', b, 'DataSetId');
    const registry = AdapterRegistry.of(stack);
    expect(registry.find(a)).toBe(adapterA);
    expect(registry.find(b)).toBe(adapterB);
  });

  test('has no resourceId lookup: lookups are by the core resource object', () => {
    const stack = new Stack(new App(), 'S', { env });
    expect((AdapterRegistry.of(stack) as unknown as Record<string, unknown>).findDataSet).toBe(
      undefined,
    );
  });
});
