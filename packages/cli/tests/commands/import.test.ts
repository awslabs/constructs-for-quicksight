// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DescribeAnalysisDefinitionCommand,
  DescribeDashboardDefinitionCommand,
  DescribeDataSetCommand,
  QuickSightClient,
  ResourceNotFoundException,
} from '@aws-sdk/client-quicksight';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { mockClient } from 'aws-sdk-client-mock';
import { runCli, Io } from '../../src/run';
import fixture from '../fixtures/responses/describe-dashboard-definition-200.json';

const qs = mockClient(QuickSightClient);
const sts = mockClient(STSClient);
function io(): Io & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    stdinIsTTY: false,
    prompt: async () => '',
  };
}

describe('cfq import', () => {
  let outFile: string;
  beforeEach(() => {
    qs.reset();
    sts.reset();
    sts.on(GetCallerIdentityCommand).resolves({ Account: '123456789012' });
    outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-import-')), 'sales.ts');
  });

  it('describes the dashboard definition and writes the source', async () => {
    qs.on(DescribeDashboardDefinitionCommand).resolves(fixture as never);
    expect(
      await runCli(
        ['import', 'dashboard', '--id', 'sales-dash', '--out', outFile, '--region', 'us-east-1'],
        io(),
      ),
    ).toBe(0);
    expect(qs.commandCalls(DescribeDashboardDefinitionCommand)[0].args[0].input).toEqual({
      AwsAccountId: '123456789012',
      DashboardId: 'sales-dash',
    });
    const src = fs.readFileSync(outFile, 'utf8');
    expect(src).toContain("new Dashboard(app, 'sales-dash'");
  });

  it('uses DescribeAnalysisDefinition for analyses and DescribeDataSet for data sets', async () => {
    qs.on(DescribeAnalysisDefinitionCommand).resolves({
      Name: 'A',
      Definition: { DataSetIdentifierDeclarations: [], Sheets: [] },
    });
    expect(
      await runCli(
        ['import', 'analysis', '--id', 'a1', '--out', outFile, '--region', 'us-east-1'],
        io(),
      ),
    ).toBe(0);
    expect(fs.readFileSync(outFile, 'utf8')).toContain("new Analysis(app, 'a1'");
    qs.on(DescribeDataSetCommand).resolves({
      DataSet: {
        DataSetId: 'orders-ds',
        Name: 'Orders',
        ImportMode: 'SPICE',
        PhysicalTableMap: {},
      },
    });
    expect(
      await runCli(
        ['import', 'data-set', '--id', 'orders-ds', '--out', outFile, '--region', 'us-east-1'],
        io(),
      ),
    ).toBe(0);
    expect(fs.readFileSync(outFile, 'utf8')).toContain("new DataSet(app, 'orders-ds'");
  });

  it('refuses an unknown kind and a missing resource with exit 2', async () => {
    const o = io();
    expect(
      await runCli(['import', 'theme', '--id', 't', '--out', outFile, '--region', 'us-east-1'], o),
    ).toBe(2);
    expect(o.err.join('')).toMatch(/kind must be one of dashboard, analysis, data-set/);
    qs.on(DescribeDashboardDefinitionCommand).rejects(
      new ResourceNotFoundException({ $metadata: { httpStatusCode: 404 }, message: 'nf' }),
    );
    const o2 = io();
    expect(
      await runCli(
        ['import', 'dashboard', '--id', 'nope', '--out', outFile, '--region', 'us-east-1'],
        o2,
      ),
    ).toBe(2);
    expect(o2.err.join('')).toMatch(/dashboard nope: ResourceNotFoundException/);
    expect(fs.existsSync(outFile)).toBe(false);
  });

  it('refuses a describe that returns no Definition', async () => {
    qs.on(DescribeDashboardDefinitionCommand).resolves({ Name: 'x' });
    const o = io();
    expect(
      await runCli(
        ['import', 'dashboard', '--id', 'sales-dash', '--out', outFile, '--region', 'us-east-1'],
        o,
      ),
    ).toBe(2);
    expect(o.err.join('')).toMatch(/dashboard sales-dash: response has no Definition/);
  });

  it('prints the source to stdout and writes nothing when --out is absent (ImportOptions.out is optional)', async () => {
    qs.on(DescribeDashboardDefinitionCommand).resolves(fixture as never);
    const o = io();
    expect(
      await runCli(['import', 'dashboard', '--id', 'sales-dash', '--region', 'us-east-1'], o),
    ).toBe(0);
    expect(o.out.join('')).toContain("new Dashboard(app, 'sales-dash'");
    expect(fs.existsSync(outFile)).toBe(false);
  });
});
