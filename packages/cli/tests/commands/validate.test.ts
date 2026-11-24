// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { QuickSightClient } from '@aws-sdk/client-quicksight';
import { STSClient } from '@aws-sdk/client-sts';
import { ResourceType, RuleEngine, RuleSeverity } from '@cfq/core';
import { mockClient } from 'aws-sdk-client-mock';
import { runCli } from '../../src/run';
import type { Io } from '../../src/run';
import { formatFinding, runValidate } from '../../src/commands/validate';

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'assembly');
const qs = mockClient(QuickSightClient);
const sts = mockClient(STSClient);

/** Scratch copies of the fixture, removed after each row. */
const scratch: string[] = [];
function copyOfFixture(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratch.push(dir);
  for (const f of fs.readdirSync(FIXTURE))
    fs.copyFileSync(path.join(FIXTURE, f), path.join(dir, f));
  return dir;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- free-form fixture JSON edited in place
type Json = Record<string, any>;
function readJson(dir: string, name: string): Json {
  return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Json;
}
function writeJson(dir: string, name: string, value: unknown): void {
  fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
}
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

describe('cfq validate', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('formats a finding as id, severity, construct, path, message', () => {
    expect(
      formatFinding(
        {
          ruleId: 'CFQ-LAYOUT-001',
          severity: RuleSeverity.ERROR,
          path: 'Sheets[0]',
          message: 'overlap',
        },
        'app/Sales',
      ),
    ).toBe('CFQ-LAYOUT-001 error app/Sales Sheets[0]: overlap');
  });

  it('exits 1 and prints every finding when the engine reports an error', async () => {
    jest.spyOn(RuleEngine.prototype, 'runDefinition').mockImplementation((resourceType) =>
      resourceType === ResourceType.DASHBOARD
        ? [
            {
              ruleId: 'CFQ-LAYOUT-001',
              severity: RuleSeverity.ERROR,
              path: 'Sheets[0]',
              message: 'overlap',
            },
            {
              ruleId: 'CFQ-TEXT-002',
              severity: RuleSeverity.WARNING,
              path: 'Sheets[0].Name',
              message: 'long',
            },
          ]
        : [],
    );
    const o = io();
    expect(await runCli(['validate', '--assembly', FIXTURE], o)).toBe(1);
    expect(o.out.join('')).toContain('CFQ-LAYOUT-001 error app/Sales Sheets[0]: overlap');
    expect(o.out.join('')).toContain('CFQ-TEXT-002 warning app/Sales Sheets[0].Name: long');
    expect(o.out.join('')).toMatch(/2 finding\(s\), 1 error\(s\)/);
  });

  it('exits 0 with warnings only', async () => {
    jest
      .spyOn(RuleEngine.prototype, 'runDefinition')
      .mockReturnValue([
        { ruleId: 'CFQ-TEXT-002', severity: RuleSeverity.WARNING, path: 'x', message: 'long' },
      ]);
    const o = io();
    expect(await runCli(['validate', '--assembly', FIXTURE], o)).toBe(0);
    expect(o.out.join('')).toMatch(/2 finding\(s\), 0 error\(s\)/);
  });

  it('runs each resource through runDefinition with its type, id, API-shaped definition and its own datasets-map schemas from the manifest outputColumns', async () => {
    const seen: Array<{
      resourceType: ResourceType;
      id: string;
      keys: string[];
      options: unknown;
    }> = [];
    jest
      .spyOn(RuleEngine.prototype, 'runDefinition')
      .mockImplementation((resourceType, resourceId, definition, options) => {
        seen.push({ resourceType, id: resourceId, keys: Object.keys(definition), options });
        return [];
      });
    await runCli(['validate', '--assembly', FIXTURE], io());
    // the dashboard's keys are its datasets map identifiers, the values the bound DataSet entry's outputColumns
    // (the manifest's, never cli-input.json InputColumns); a DataSet entry declares nothing and gets an empty map
    expect(seen).toEqual([
      {
        resourceType: ResourceType.DATA_SET,
        id: 'orders-ds',
        keys: ['Name', 'ImportMode', 'PhysicalTableMap'],
        options: { datasetSchemas: {}, knownDatasetIdentifiers: [] },
      },
      {
        resourceType: ResourceType.DASHBOARD,
        id: 'sales-dash',
        keys: ['DataSetIdentifierDeclarations', 'Sheets'],
        options: {
          datasetSchemas: {
            Orders: [
              { name: 'order_id', qsType: 'STRING' },
              { name: 'amount', qsType: 'DECIMAL' },
            ],
          },
          knownDatasetIdentifiers: ['Orders'],
        },
      },
    ]);
  });

  it("passes an entry's own datasets keys as knownDatasetIdentifiers and leaves out of datasetSchemas an identifier whose bound DataSet entry carries no outputColumns, so the column rules read it as unknown and the identifier rule still knows it", async () => {
    const dir = copyOfFixture('cfq-nocols-');
    const manifest = readJson(dir, 'manifest.json');
    // a raw physical table whose columns synth could not read
    delete manifest.resources.find((r: { resourceId: string }) => r.resourceId === 'orders-ds')
      .outputColumns;
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
    const seen: Array<{ id: string; options: unknown }> = [];
    jest
      .spyOn(RuleEngine.prototype, 'runDefinition')
      .mockImplementation((_type, resourceId, _definition, options) => {
        seen.push({ id: resourceId, options });
        return [];
      });
    expect(await runCli(['validate', '--assembly', dir], io())).toBe(0);
    expect(seen.find((s) => s.id === 'sales-dash')).toEqual({
      id: 'sales-dash',
      options: { datasetSchemas: {}, knownDatasetIdentifiers: ['Orders'] },
    });
  });

  it('selects no DataSet entry by its datasets map: an entry whose body carries a ${cfq:dataset:...} placeholder and whose entry has no map still reaches runDefinition, with the empty known set, so the rule flags the placeholder rather than the command skipping the entry', async () => {
    const dir = copyOfFixture('cfq-gate-');
    // a DataSet body with a bound-parent placeholder in its SourceTableMap and no datasets map on its entry: a hand-edited assembly, or a manifest an older synth wrote
    const orders = JSON.parse(
      fs.readFileSync(path.join(dir, 'app%2FOrders.cli-input.json'), 'utf8'),
    );
    orders.DataPrepConfiguration = {
      SourceTableMap: {
        parent: { DataSet: { DataSetArn: '${cfq:dataset:parent}', InputColumns: [] } },
      },
    };
    fs.writeFileSync(path.join(dir, 'app%2FOrders.cli-input.json'), JSON.stringify(orders));
    const seen: Array<{ id: string; keys: string[]; options: unknown }> = [];
    jest
      .spyOn(RuleEngine.prototype, 'runDefinition')
      .mockImplementation((_type, resourceId, definition, options) => {
        seen.push({ id: resourceId, keys: Object.keys(definition), options });
        return [];
      });
    await runCli(['validate', '--assembly', dir], io());
    // the DataSet entry was not skipped for lacking a map: it reached the engine, body and placeholder included, with the empty set; the gate is the rule's and this command filters nothing
    expect(seen.find((s) => s.id === 'orders-ds')).toEqual({
      id: 'orders-ds',
      keys: ['Name', 'ImportMode', 'PhysicalTableMap', 'DataPrepConfiguration'],
      options: { datasetSchemas: {}, knownDatasetIdentifiers: [] },
    });
  });

  it('makes no network call and needs no region: no QuickSight or STS request is sent and fetch is never called', async () => {
    qs.reset();
    sts.reset();
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    jest.spyOn(RuleEngine.prototype, 'runDefinition').mockReturnValue([]);
    const savedRegion = process.env.AWS_REGION;
    const savedDefault = process.env.AWS_DEFAULT_REGION;
    delete process.env.AWS_REGION;
    delete process.env.AWS_DEFAULT_REGION;
    try {
      expect(await runCli(['validate', '--assembly', FIXTURE], io())).toBe(0);
    } finally {
      if (savedRegion !== undefined) process.env.AWS_REGION = savedRegion;
      if (savedDefault !== undefined) process.env.AWS_DEFAULT_REGION = savedDefault;
    }
    expect(qs.calls()).toHaveLength(0);
    expect(sts.calls()).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  describe('the library call returns the findings', () => {
    const error = {
      ruleId: 'CFQ-LAYOUT-001',
      severity: RuleSeverity.ERROR,
      path: 'Sheets[0]',
      message: 'overlap',
    };
    const warning = {
      ruleId: 'CFQ-TEXT-002',
      severity: RuleSeverity.WARNING,
      path: 'Sheets[0].Name',
      message: 'long',
    };

    it('resolves to the whole findings array when one finding is an error, prints every finding and the summary, and does not throw', async () => {
      jest
        .spyOn(RuleEngine.prototype, 'runDefinition')
        .mockImplementation((resourceType) =>
          resourceType === ResourceType.DASHBOARD ? [error, warning] : [],
        );
      const o = io();
      await expect(runValidate({ assembly: FIXTURE }, o)).resolves.toEqual([error, warning]);
      expect(o.out.join('')).toContain('CFQ-LAYOUT-001 error app/Sales Sheets[0]: overlap');
      expect(o.out.join('')).toMatch(/2 finding\(s\), 1 error\(s\) across 2 resource\(s\)/);
    });

    it('resolves to the array under the default io too, the call a library or tool makes', async () => {
      jest.spyOn(RuleEngine.prototype, 'runDefinition').mockReturnValue([error]);
      await expect(runValidate({ assembly: FIXTURE })).resolves.toEqual([error, error]);
    });

    it('still ends the command with exit 1 and the error count on stderr', async () => {
      jest
        .spyOn(RuleEngine.prototype, 'runDefinition')
        .mockImplementation((resourceType) =>
          resourceType === ResourceType.DASHBOARD ? [error, warning] : [],
        );
      const o = io();
      expect(await runCli(['validate', '--assembly', FIXTURE], o)).toBe(1);
      expect(o.err.join('')).toContain('1 error-severity finding(s)');
    });
  });

  describe('a malformed entry is a finding for that entry', () => {
    /** The fixture with a RefreshSchedule entry between the DataSet and the Dashboard whose input has no Schedule. */
    function assemblyWithBareRefreshSchedule(): string {
      const dir = copyOfFixture('cfq-refresh-');
      const manifest = readJson(dir, 'manifest.json');
      manifest.resources.splice(1, 0, {
        constructPath: 'app/Refresh',
        resourceType: 'RefreshSchedule',
        resourceId: 'rs-1',
        files: {
          cliInput: 'app%2FRefresh.cli-input.json',
          template: 'app%2FRefresh.template.json',
        },
        dependsOn: [],
        findings: [],
      });
      writeJson(dir, 'manifest.json', manifest);
      writeJson(dir, 'app%2FRefresh.cli-input.json', {
        AwsAccountId: '{{account}}',
        DataSetId: 'orders-ds',
      });
      writeJson(dir, 'app%2FRefresh.template.json', {});
      return dir;
    }

    it('reports a RefreshSchedule without Schedule as an error finding that names its resource id, prints the summary and keeps validating the entries after it', async () => {
      const dir = assemblyWithBareRefreshSchedule();
      const seen: string[] = [];
      jest.spyOn(RuleEngine.prototype, 'runDefinition').mockImplementation((_type, resourceId) => {
        seen.push(resourceId);
        return [];
      });
      const o = io();
      const findings = await runValidate({ assembly: dir }, o);
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        ruleId: RuleEngine.ENGINE_RULE_ID,
        severity: RuleSeverity.ERROR,
        path: '/',
      });
      expect(findings[0].message).toContain('RefreshSchedule rs-1: input has no Schedule');
      expect(findings[0].message).toContain('app/Refresh');
      expect(findings[0].message).not.toContain('undefined');
      // the entry after the malformed one reached the engine
      expect(seen).toEqual(['orders-ds', 'sales-dash']);
      expect(o.out.join('')).toMatch(/1 finding\(s\), 1 error\(s\) across 3 resource\(s\)/);
    });

    it('ends the command with exit 1 at the end, not exit 2 partway', async () => {
      const dir = assemblyWithBareRefreshSchedule();
      jest.spyOn(RuleEngine.prototype, 'runDefinition').mockReturnValue([]);
      const o = io();
      expect(await runCli(['validate', '--assembly', dir], o)).toBe(1);
      expect(o.out.join('')).toContain('CFQ-ENGINE-000 error app/Refresh /: RefreshSchedule rs-1');
      expect(o.out.join('')).toMatch(/across 3 resource\(s\)/);
      expect(o.err.join('')).toContain('1 error-severity finding(s)');
    });
  });

  describe('an entry with no datasets map', () => {
    const WARNING_TEXT =
      'manifest predates dataset bindings; the dataset-binding check is weakened for this entry';

    function olderManifest(): string {
      const dir = copyOfFixture('cfq-older-');
      const manifest = readJson(dir, 'manifest.json');
      delete manifest.resources.find((r: { resourceId: string }) => r.resourceId === 'sales-dash')
        .datasets;
      writeJson(dir, 'manifest.json', manifest);
      return dir;
    }

    it('draws one warning finding on the Dashboard entry, which does not change the exit code', async () => {
      const dir = olderManifest();
      jest.spyOn(RuleEngine.prototype, 'runDefinition').mockReturnValue([]);
      const o = io();
      const findings = await runValidate({ assembly: dir }, o);
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({ severity: RuleSeverity.WARNING, path: '/' });
      expect(findings[0].message).toBe(WARNING_TEXT);
      expect(o.out.join('')).toContain(`app/Sales /: ${WARNING_TEXT}`);
      expect(await runCli(['validate', '--assembly', dir], io())).toBe(0);
    });

    it('draws no such warning on the entries of the unchanged fixture', async () => {
      jest.spyOn(RuleEngine.prototype, 'runDefinition').mockReturnValue([]);
      expect(await runValidate({ assembly: FIXTURE }, io())).toEqual([]);
    });

    it('records the limit: with the real engine a declared identifier that nothing binds passes, because the fallback takes the known set from the declarations themselves', async () => {
      const dir = olderManifest();
      const o = io();
      const findings = await runValidate({ assembly: dir }, o);
      expect(findings.map((f) => f.ruleId)).not.toContain('CFQ-DATASET-004');
      expect(findings.filter((f) => f.severity === RuleSeverity.ERROR)).toEqual([]);
      expect(findings.map((f) => f.message)).toContain(WARNING_TEXT);
    });
  });

  describe('with the real rule engine', () => {
    it('gives the fixture no error finding and exit 0', async () => {
      const o = io();
      expect(await runCli(['validate', '--assembly', FIXTURE], o)).toBe(0);
      expect(o.out.join('')).toMatch(/, 0 error\(s\) across 2 resource\(s\)/);
      expect(o.err.join('')).toBe('');
    });

    it('flags a ${cfq:dataset:...} placeholder in a DataSet body whose entry binds nothing as CFQ-DATASET-004 and exits 1', async () => {
      const dir = copyOfFixture('cfq-gate-real-');
      const orders = readJson(dir, 'app%2FOrders.cli-input.json');
      orders.DataPrepConfiguration = {
        SourceTableMap: {
          parent: { DataSet: { DataSetArn: '${cfq:dataset:parent}', InputColumns: [] } },
        },
      };
      writeJson(dir, 'app%2FOrders.cli-input.json', orders);
      const o = io();
      expect(await runCli(['validate', '--assembly', dir], o)).toBe(1);
      expect(o.out.join('')).toMatch(/CFQ-DATASET-004 error app\/Orders /);
      expect(o.err.join('')).toContain('error-severity finding(s)');
    });

    it('does not flag a dashboard identifier bound by a dataSetArn, whose columns are unknown', async () => {
      const dir = copyOfFixture('cfq-arn-real-');
      const manifest = readJson(dir, 'manifest.json');
      const sales = manifest.resources.find(
        (r: { resourceId: string }) => r.resourceId === 'sales-dash',
      );
      sales.datasets = {
        Orders: { dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/external' },
      };
      writeJson(dir, 'manifest.json', manifest);
      const o = io();
      expect(await runCli(['validate', '--assembly', dir], o)).toBe(0);
      expect(o.out.join('')).not.toContain('CFQ-DATASET-004');
    });

    it('does not flag a dashboard identifier bound to a DataSet entry that carries no outputColumns', async () => {
      const dir = copyOfFixture('cfq-nocols-real-');
      const manifest = readJson(dir, 'manifest.json');
      delete manifest.resources.find((r: { resourceId: string }) => r.resourceId === 'orders-ds')
        .outputColumns;
      writeJson(dir, 'manifest.json', manifest);
      const o = io();
      expect(await runCli(['validate', '--assembly', dir], o)).toBe(0);
      expect(o.out.join('')).not.toContain('CFQ-DATASET-004');
    });
  });

  it('refuses an unreadable assembly with exit 2', async () => {
    const o = io();
    expect(
      await runCli(
        ['validate', '--assembly', fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-empty-'))],
        o,
      ),
    ).toBe(2);
    expect(o.err.join('')).toMatch(/manifest\.json: not found/);
  });
});
