// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Aws, CfnParameter, Stack } from 'aws-cdk-lib';
import { Dashboard, QuickSightApp, ResourceType } from '@cfq/core';
import { StubResource } from './helpers/stub-resource';
import { QuickSightDashboard } from '../src/dashboard';

// A console URL is filled in one pass over the pattern, as core's dashboardUrl does: a substituted value is never scanned
// again, so a stack value that spells another placeholder stays literal.
describe('QuickSightDashboard console URL', () => {
  it('fills the pattern in one pass', () => {
    const app = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-')),
      consoleUrlPattern: 'https://example.com/${region}/${id}',
    });
    const dash = new StubResource(app, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Name: 'Dash',
        Definition: { Sheets: [] },
      },
    });
    const stack = new Stack(new App(), 'TestStack', {
      env: { account: '123456789012', region: '${id}-region' },
    });
    const adapter = new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
    });
    expect(adapter.consoleUrl).toBe('https://example.com/${id}-region/dash');
  });
});

// The app takes the CDK's own tokens as its region and partition: they resolve at deploy.
describe('QuickSightApp with CDK tokens', () => {
  it('accepts stack.region, Aws.PARTITION and a CfnParameter value', () => {
    const stack = new Stack(new App(), 'TokenStack');
    const param = new CfnParameter(stack, 'Region', { type: 'String' });
    expect(new QuickSightApp({ region: stack.region }).identity.region).toBe(stack.region);
    expect(new QuickSightApp({ partition: Aws.PARTITION }).identity.partition).toBe(Aws.PARTITION);
    expect(new QuickSightApp({ region: param.valueAsString }).identity.region).toBe(
      param.valueAsString,
    );
  });
  it('refuses a token mixed with literal text', () => {
    const stack = new Stack(new App(), 'MixedStack');
    expect(() => new QuickSightApp({ region: `x-${stack.region}` })).toThrow(
      /QuickSightApp: region .* must match /,
    );
  });
});
