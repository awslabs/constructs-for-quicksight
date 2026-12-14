// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  AccessDeniedException,
  DescribeDashboardCommand,
  DescribeDataSetCommand,
  DescribeRefreshScheduleCommand,
  DescribeSpaceCommand,
  DescribeThemeCommand,
  DescribeTopicCommand,
  DescribeTopicV2Command,
  ListDashboardVersionsCommand,
  ListSpaceResourcesCommand,
  ListThemeVersionsCommand,
  QuickSightClient,
  ResourceNotFoundException,
} from '@aws-sdk/client-quicksight';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fileStem, shortenFileName } from '@cfq/core/assembly';
import { mockClient } from 'aws-sdk-client-mock';
import { Command } from 'commander';
import { refuseSameDirectory, registerPlanCommand, runPlan } from '../../src/commands/plan';
import { runCli, Io } from '../../src/run';
import type { Plan, PlanStep } from '../../src/plan/types';
import { emitInputs, planDigest, staleInputs, writePlan } from '../../src/plan/writePlan';
import dashboard200 from '../fixtures/responses/describe-dashboard-200.json';

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'assembly');
const qs = mockClient(QuickSightClient);
const sts = mockClient(STSClient);

/**
 * A second DataSet entry whose v3 chain binds the fixture's Orders dataset as a parent through `dataSet:`. Core leaves
 * `${cfq:dataset:<sourceTableId>}` in the serialized SourceTableMap, keyed by the SOURCE TABLE ID the parent is
 * registered under (`parent` here, never the parent's resourceId), and the entry's `datasets` map binds that id to the
 * parent entry's `{ resourceId }`. Written into a fixture copy by the test, because the committed fixture stays the
 * two-entry one. The body spells the wire shapes of the generated model: the parent sits under
 * `SourceTableMap[<id>].DataSet`, an `ImportTableStep` names the source table (`Source.SourceTableId`), a `ProjectStep`
 * chains to it through `Source.TransformOperationId`, and the one `DestinationTableMap` entry is
 * `{ Alias, Source: { TransformOperationId } }` with the matching `SemanticModelConfiguration.TableMap` entry. The chain
 * is parent-only (one DataSet source, no PhysicalTableId source), so the body carries `PhysicalTableMap: {}`, an empty
 * map and never an absent member (CreateDataSet lists the member as required); `cfq plan` carries the body as synth
 * wrote it, the empty map included, into the create step, the update step (the UpdateDataSet allowlist keeps
 * `PhysicalTableMap`) and the `--emit-inputs` file, and never adds, drops or fills it.
 */
function addBoundParentDataSet(
  dir: string,
  sourceTableId = 'parent',
  binding: Record<string, unknown> = { resourceId: 'orders-ds' },
): void {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  m.resources.splice(1, 0, {
    constructPath: 'app/Returns',
    resourceType: 'DataSet',
    resourceId: 'returns-ds',
    files: { cliInput: 'app%2FReturns.cli-input.json', template: 'app%2FReturns.template.json' },
    dependsOn: ['app/Orders'],
    findings: [],
    datasets: { [sourceTableId]: binding },
    outputColumns: [{ name: 'order_id', qsType: 'STRING' }],
  });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  fs.writeFileSync(
    path.join(dir, 'app%2FReturns.cli-input.json'),
    JSON.stringify({
      AwsAccountId: '{{account}}',
      DataSetId: 'returns-ds',
      Name: 'Returns',
      ImportMode: 'DIRECT_QUERY',
      PhysicalTableMap: {},
      DataPrepConfiguration: {
        SourceTableMap: {
          parent: {
            DataSet: {
              DataSetArn: '${cfq:dataset:parent}',
              InputColumns: [{ Id: 'c1', Name: 'order_id', Type: 'STRING' }],
            },
          },
        },
        TransformStepMap: {
          in: { ImportTableStep: { Alias: 'in', Source: { SourceTableId: 'parent' } } },
          keep: {
            ProjectStep: {
              Alias: 'keep',
              Source: { TransformOperationId: 'in' },
              ProjectedColumns: ['order_id'],
            },
          },
        },
        DestinationTableMap: {
          output: { Alias: 'keep', Source: { TransformOperationId: 'keep' } },
        },
      },
      SemanticModelConfiguration: {
        TableMap: { output: { Alias: 'keep', DestinationTableId: 'output' } },
      },
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'app%2FReturns.template.json'),
    JSON.stringify({
      Resources: {
        Returns: {
          Type: 'AWS::QuickSight::DataSet',
          Properties: { AwsAccountId: '{{account}}', DataSetId: 'returns-ds', Name: 'Returns' },
        },
      },
    }),
  );
}

// Every directory a row makes under the system temp directory is registered here and removed once, after the file's rows.
const made: string[] = [];
function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** A second entry of type Theme, written into a fixture copy. */
function addTheme(dir: string): void {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  m.resources.push({
    constructPath: 'app/Look',
    resourceType: 'Theme',
    resourceId: 'look-theme',
    files: { cliInput: 'app%2FLook.cli-input.json', template: 'app%2FLook.template.json' },
    dependsOn: [],
    findings: [],
  });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  fs.writeFileSync(
    path.join(dir, 'app%2FLook.cli-input.json'),
    JSON.stringify({
      AwsAccountId: '{{account}}',
      ThemeId: 'look-theme',
      Name: 'Look',
      BaseThemeId: 'MIDNIGHT',
      Configuration: {},
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'app%2FLook.template.json'),
    JSON.stringify({ Resources: { Look: { Type: 'AWS::QuickSight::Theme', Properties: {} } } }),
  );
}

/**
 * A Space entry written into a fixture copy as the synthesizer writes one: the create request (the id, the name and the
 * description), the grants as the separate request, and a template whose `Properties` are the ones given beside the three
 * members every template carries. `{{account}}` and `{{region}}` stay in the files for the plan to resolve.
 */
function addSpace(dir: string, properties: Record<string, unknown>): void {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  m.resources.push({
    constructPath: 'app/Hub',
    resourceType: 'Space',
    resourceId: 'hub',
    files: {
      cliInput: 'app%2FHub.cli-input.json',
      template: 'app%2FHub.template.json',
      permissionsCliInput: 'app%2FHub.permissions.cli-input.json',
    },
    dependsOn: ['app/Orders'],
    findings: [],
  });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  fs.writeFileSync(
    path.join(dir, 'app%2FHub.cli-input.json'),
    JSON.stringify({
      AwsAccountId: '{{account}}',
      SpaceId: 'hub',
      Name: 'Hub',
      Description: 'Ask about sales',
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'app%2FHub.permissions.cli-input.json'),
    JSON.stringify({
      AwsAccountId: '{{account}}',
      SpaceId: 'hub',
      GrantPermissions: [
        {
          Principal: 'arn:aws:quicksight:{{region}}:{{account}}:group/default/analysts',
          Actions: ['quicksight:DescribeSpace'],
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'app%2FHub.template.json'),
    JSON.stringify({
      Resources: {
        Hub: {
          Type: 'AWS::QuickSight::Space',
          Properties: {
            AwsAccountId: '{{account}}',
            SpaceId: 'hub',
            Name: 'Hub',
            Description: 'Ask about sales',
            ...properties,
          },
        },
      },
    }),
  );
}

/** A refresh schedule entry written into a fixture copy; `dataSetId` is written as given, so a row can plant a non-string. */
function addRefreshSchedule(dir: string, dataSetId: unknown): void {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  m.resources.push({
    constructPath: 'app/Nightly',
    resourceType: 'RefreshSchedule',
    resourceId: 'nightly',
    files: {
      cliInput: 'app%2FNightly.cli-input.json',
      template: 'app%2FNightly.template.json',
    },
    dependsOn: ['app/Orders'],
    findings: [],
  });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  fs.writeFileSync(
    path.join(dir, 'app%2FNightly.cli-input.json'),
    JSON.stringify({
      AwsAccountId: '{{account}}',
      DataSetId: dataSetId,
      Schedule: { ScheduleId: 'nightly', RefreshType: 'FULL_REFRESH' },
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'app%2FNightly.template.json'),
    JSON.stringify({
      Resources: { Nightly: { Type: 'AWS::QuickSight::RefreshSchedule', Properties: {} } },
    }),
  );
}

/** A topic entry of the given type, `Topic` or `TopicV2`, written into a fixture copy with the one member a create request needs. */
function addTopic(dir: string, resourceType: 'Topic' | 'TopicV2'): void {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  m.resources.push({
    constructPath: 'app/Ask',
    resourceType,
    resourceId: 'ask-topic',
    files: { cliInput: 'app%2FAsk.cli-input.json', template: 'app%2FAsk.template.json' },
    dependsOn: [],
    findings: [],
  });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  fs.writeFileSync(
    path.join(dir, 'app%2FAsk.cli-input.json'),
    JSON.stringify({
      AwsAccountId: '{{account}}',
      TopicId: 'ask-topic',
      Topic: { Name: 'Ask' },
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'app%2FAsk.template.json'),
    JSON.stringify({
      Resources: { Ask: { Type: `AWS::QuickSight::${resourceType}`, Properties: {} } },
    }),
  );
}

/** A flow entry written into a fixture copy; `body` is its request file as given, so a row can plant a FlowId in it. */
function addFlow(dir: string, body: Record<string, unknown>): void {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  m.resources.push({
    constructPath: 'app/Onboarding',
    resourceType: 'Flow',
    resourceId: 'onboarding',
    files: {
      cliInput: 'app%2FOnboarding.cli-input.json',
      template: 'app%2FOnboarding.template.json',
    },
    dependsOn: [],
    findings: [],
  });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  fs.writeFileSync(path.join(dir, 'app%2FOnboarding.cli-input.json'), JSON.stringify(body));
  fs.writeFileSync(
    path.join(dir, 'app%2FOnboarding.template.json'),
    JSON.stringify({
      Resources: { Onboarding: { Type: 'AWS::QuickSight::Flow', Properties: {} } },
    }),
  );
}

/**
 * Every entry of a directory with its bytes and its inode number, by name: what "left exactly as it was" compares. The inode
 * shows a rewrite whose bytes are the same: core's `writePrivate` creates its temporary while the target still exists and
 * renames it over the target, so a file it writes always has an inode the replaced file did not have.
 */
function snapshotOf(dir: string): Record<string, { bytes: string; ino: number }> {
  return Object.fromEntries(
    fs
      .readdirSync(dir)
      .sort()
      .map((name) => {
        const file = path.join(dir, name);
        return [name, { bytes: fs.readFileSync(file, 'utf8'), ino: fs.statSync(file).ino }];
      }),
  );
}

/** Rewrites one assembly file as parsed JSON through `edit`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- free-form fixture JSON edited in place
function editJson(file: string, edit: (value: any) => void): void {
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  edit(value);
  fs.writeFileSync(file, JSON.stringify(value));
}

/** The version list the service returns for the dashboard, one `[version number, status]` pair per row, in the order given. */
function listDashboardVersions(...rows: Array<[number, string]>): void {
  qs.on(ListDashboardVersionsCommand).resolves({
    DashboardVersionSummaryList: rows.map(([VersionNumber, Status]) => ({ VersionNumber, Status })),
  } as never);
}

/** The dashboard of the recorded 200: version 3 published and settled, and no newer version. */
function existingDashboard(): void {
  qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
  listDashboardVersions([3, 'CREATION_SUCCESSFUL']);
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

function copyFixture(): string {
  const dir = tmp('cfq-asm-');
  for (const f of fs.readdirSync(FIXTURE))
    fs.copyFileSync(path.join(FIXTURE, f), path.join(dir, f));
  return dir;
}

function notFound(): ResourceNotFoundException {
  return new ResourceNotFoundException({ $metadata: { httpStatusCode: 404 }, message: 'nf' });
}

function bothAbsent(): void {
  qs.on(DescribeDataSetCommand).rejects(notFound());
  qs.on(DescribeDashboardCommand).rejects(notFound());
}

describe('cfq plan', () => {
  let outDir: string;
  beforeEach(() => {
    qs.reset();
    sts.reset();
    sts.on(GetCallerIdentityCommand).resolves({ Account: '123456789012' });
    outDir = tmp('cfq-plan-');
  });

  it('writes one self-contained plan file (mode 0600) with inlined bodies and a digest over the whole plan: create for the missing dataset, update+publish for the dashboard', async () => {
    qs.on(DescribeDataSetCommand).rejects(notFound());
    existingDashboard();
    const planFile = path.join(outDir, 'dev.plan.json');
    const code = await runCli(
      ['plan', '--assembly', FIXTURE, '--out', planFile, '--region', 'us-east-1'],
      io(),
    );
    expect(code).toBe(0);
    // nothing is written beside the plan: no sidecar directory of body files
    expect(fs.readdirSync(outDir)).toEqual(['dev.plan.json']);
    // the plan inlines DataSource Credentials, so it is written for the owner alone
    expect(fs.statSync(planFile).mode & 0o777).toBe(0o600);

    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    expect(plan.version).toBe(1);
    expect(plan.account).toBe('123456789012');
    expect(plan.region).toBe('us-east-1');
    // the digest is the sha256 of the canonical JSON of the whole plan less digest, so account, region, assembly and steps are all covered
    expect(plan.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.digest).toBe(planDigest(plan));
    const { digest, ...rest } = plan;
    expect(planDigest({ ...rest, region: 'eu-west-1' })).not.toBe(digest);
    expect(plan.steps.map((s: { operation: string }) => s.operation)).toEqual([
      'create-data-set',
      'update-dashboard',
      'update-dashboard-published-version',
      'update-dashboard-permissions',
    ]);
    expect(plan.steps[0]).toMatchObject({
      constructPath: 'app/Orders',
      operation: 'create-data-set',
      waitFor: null,
    });
    expect(plan.steps[1].waitFor).toBe('UPDATE_SUCCESSFUL');
    expect(plan.steps[2].input).toBeNull();

    const createBody = plan.steps[0].input;
    expect(createBody.AwsAccountId).toBe('123456789012');
    expect(createBody.PhysicalTableMap['orders-pt'].RelationalTable.DataSourceArn).toBe(
      'arn:aws:quicksight:us-east-1:123456789012:datasource/warehouse',
    );
    expect(createBody.Permissions).toHaveLength(1);

    const updateBody = plan.steps[1].input;
    expect(updateBody).not.toHaveProperty('Permissions');
    // the ${cfq:dataset:Orders} placeholder resolved through the entry's datasets map ({ Orders: { resourceId: 'orders-ds' } }) to the dataset ARN in the plan's partition, region and account
    expect(updateBody.Definition.DataSetIdentifierDeclarations[0].DataSetArn).toBe(
      'arn:aws:quicksight:us-east-1:123456789012:dataset/orders-ds',
    );
    expect(plan.steps[3].input.GrantPermissions[0].Principal).toBe(
      'arn:aws:quicksight:us-east-1:123456789012:user/default/analyst',
    );
  });

  it('plan prints the sha256 of the exact bytes it wrote', async () => {
    bothAbsent();
    const planFile = path.join(outDir, 'dev.plan.json');
    const o = io();
    const code = await runCli(
      ['plan', '--assembly', FIXTURE, '--out', planFile, '--region', 'us-east-1'],
      o,
    );
    expect(code).toBe(0);
    const hex = crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex');
    expect(o.out.join('')).toContain(`plan sha256 ${hex}  (pin apply with --plan-sha256)\n`);
    // writePlan itself returns the same digest of the bytes it wrote
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8')) as Plan;
    const again = path.join(outDir, 'again.plan.json');
    expect(writePlan(plan, again)).toEqual({ sha256: hex });
  });

  it('defaults --out to <assembly>/cfq.plan.json, inside the directory the gitignore line covers', async () => {
    bothAbsent();
    const dir = copyFixture();
    const o = io();
    expect(await runCli(['plan', '--assembly', dir, '--region', 'us-east-1'], o)).toBe(0);
    const planFile = path.join(dir, 'cfq.plan.json');
    expect(fs.existsSync(planFile)).toBe(true);
    expect(fs.statSync(planFile).mode & 0o777).toBe(0o600);
    expect(o.out.join('')).toContain(`wrote ${planFile}`);
    // the assembly itself is never rewritten: cfq plan adds the plan file and nothing else
    expect(fs.readdirSync(dir).filter((f) => !fs.readdirSync(FIXTURE).includes(f))).toEqual([
      'cfq.plan.json',
    ]);
  });

  it('--emit-inputs creates a missing <dir> inside the assembly and writes the steps in plan order as <nn>-<encoded constructPath>.<operation>.json, the publish step as a bare-integer template, a README and a .gitignore of *, all mode 0600', async () => {
    qs.on(DescribeDataSetCommand).rejects(notFound());
    existingDashboard();
    const dir = copyFixture();
    const inputs = path.join(dir, 'inputs'); // does not exist yet: created by the run
    expect(
      await runCli(
        ['plan', '--assembly', dir, '--emit-inputs', inputs, '--region', 'us-east-1'],
        io(),
      ),
    ).toBe(0);
    // numbered in plan order, app/Orders encoded as app%2FOrders (injective); every step has a file
    expect(fs.readdirSync(inputs).sort()).toEqual([
      '.gitignore',
      '01-app%2FOrders.create-data-set.json',
      '02-app%2FSales.update-dashboard.json',
      '03-app%2FSales.update-dashboard-published-version.json',
      '04-app%2FSales.update-dashboard-permissions.json',
      'README.md',
    ]);
    // the directory ignores itself, so the files are ignored whatever the assembly directory is named
    expect(fs.readFileSync(path.join(inputs, '.gitignore'), 'utf8')).toBe('*\n');
    const plan = JSON.parse(fs.readFileSync(path.join(dir, 'cfq.plan.json'), 'utf8'));
    const create = JSON.parse(
      fs.readFileSync(path.join(inputs, '01-app%2FOrders.create-data-set.json'), 'utf8'),
    );
    // the file IS the step's resolved body, Credentials and all: aws quicksight create-data-set --cli-input-json file://... runs the step by hand
    expect(create).toEqual(plan.steps[0].input);
    expect(create.AwsAccountId).toBe('123456789012');
    // the publish step's input is null in the plan; its file is a template built from the preceding update-dashboard
    // step's AwsAccountId and DashboardId with VersionNumber the bare integer 0, never a quoted string (the AWS CLI type-checks the field)
    const publish = JSON.parse(
      fs.readFileSync(
        path.join(inputs, '03-app%2FSales.update-dashboard-published-version.json'),
        'utf8',
      ),
    );
    expect(publish).toEqual({
      AwsAccountId: '123456789012',
      DashboardId: 'sales-dash',
      VersionNumber: 0,
    });
    expect(typeof publish.VersionNumber).toBe('number');
    const readme = fs.readFileSync(path.join(inputs, 'README.md'), 'utf8');
    expect(readme.indexOf('01-app%2FOrders.create-data-set.json')).toBeLessThan(
      readme.indexOf('02-app%2FSales.update-dashboard.json'),
    );
    expect(readme).toContain('UPDATE_SUCCESSFUL');
    // The wait column names the describe call of the step's type; a step that waits for nothing says none. Row 2 is pinned to
    // its file, its operation and its describe call.
    expect(readme).toMatch(
      /^\| 2 \| `02-app%2FSales\.update-dashboard\.json` \| `update-dashboard` \| .* from `describe-dashboard/m,
    );
    expect(readme).toContain(
      '| 3 | `03-app%2FSales.update-dashboard-published-version.json` | `update-dashboard-published-version` | none |',
    );
    expect(readme).toContain(
      '| 4 | `04-app%2FSales.update-dashboard-permissions.json` | `update-dashboard-permissions` | none |',
    );
    expect(readme).toContain(
      'replace its `VersionNumber` value `0` with the integer parsed from the trailing `/version/<n>` of the `VersionArn`',
    );
    expect(readme).toContain('never a quoted string');
    for (const f of fs.readdirSync(inputs)) {
      expect(fs.statSync(path.join(inputs, f)).mode & 0o777).toBe(0o600);
    }
  });

  it('refuses with exit 2 an --emit-inputs directory outside the assembly (after realpath), and writes nothing', async () => {
    bothAbsent();
    const dir = copyFixture();
    const outside = path.join(outDir, 'inputs');
    const o = io();
    expect(
      await runCli(
        ['plan', '--assembly', dir, '--emit-inputs', outside, '--region', 'us-east-1'],
        o,
      ),
    ).toBe(2);
    expect(o.err.join('')).toMatch(
      /--emit-inputs .*: .* does not resolve to a strict descendant of/,
    );
    expect(fs.existsSync(outside)).toBe(false); // refused before it is created
    expect(fs.existsSync(path.join(dir, 'cfq.plan.json'))).toBe(false);
    expect(sts.calls()).toHaveLength(0);
    expect(qs.calls()).toHaveLength(0);
  });

  it('refuses with exit 2 an --emit-inputs equal to the assembly directory itself (a strict subdirectory is required), and writes nothing', async () => {
    bothAbsent();
    const dir = copyFixture();
    const o = io();
    expect(
      await runCli(['plan', '--assembly', dir, '--emit-inputs', dir, '--region', 'us-east-1'], o),
    ).toBe(2);
    expect(o.err.join('')).toMatch(
      /--emit-inputs .*: .* is the root directory .* itself, not a strict descendant of it/,
    );
    expect(fs.existsSync(path.join(dir, 'README.md'))).toBe(false); // the README never lands at the top of the assembly
    expect(fs.existsSync(path.join(dir, 'cfq.plan.json'))).toBe(false);
    expect(sts.calls()).toHaveLength(0);
  });

  it("creates --emit-inputs at the path confinePath returned, never at the string passed; admits a symlink that is the assembly's own last component and refuses one directly under the assembly, dangling or live; refuses a missing tail that climbs", async () => {
    bothAbsent();
    const dir = copyFixture();
    // the assembly reached through a symlink that is its own last component: the link's parent prefix neither equals nor lies under the real assembly, so it is admitted, and the root is realpath'd, so the returned path is the real directory's
    const dirReal = fs.realpathSync.native(dir);
    const aliasDir = path.join(
      path.dirname(dirReal),
      `cfq-alias-${crypto.randomBytes(4).toString('hex')}`,
    );
    fs.symlinkSync(dirReal, aliasDir, 'dir');
    made.push(aliasDir); // removing the link never follows it
    const o = io();
    expect(
      await runCli(
        [
          'plan',
          '--assembly',
          aliasDir,
          '--emit-inputs',
          path.join(aliasDir, 'inputs'),
          '--region',
          'us-east-1',
        ],
        o,
      ),
    ).toBe(0);
    const returned = path.join(dirReal, 'inputs'); // what confinePath returned: the realpath of the root plus the stem, not <aliasDir>/inputs
    expect(o.out.join('')).toContain(`under ${returned} (`);
    expect(fs.readdirSync(returned).sort()).toEqual([
      '.gitignore',
      '01-app%2FOrders.create-data-set.json',
      '02-app%2FSales.create-dashboard.json',
      'README.md',
    ]);
    // a symlink component directly under the assembly (its parent prefix equals the real assembly) is refused and never followed, live (pointing inside the assembly) or dangling
    fs.mkdirSync(path.join(dir, 'real'));
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'live'), 'dir');
    fs.symlinkSync(path.join(dir, 'nowhere'), path.join(dir, 'dangling'), 'dir');
    for (const linked of [path.join(dir, 'live', 'inputs'), path.join(dir, 'dangling')]) {
      const o1 = io();
      expect(
        await runCli(
          ['plan', '--assembly', dir, '--emit-inputs', linked, '--region', 'us-east-1'],
          o1,
        ),
      ).toBe(2);
      expect(o1.err.join('')).toMatch(
        /--emit-inputs .*: .* is a symlink below .* does not resolve to a strict descendant of/,
      );
    }
    expect(fs.existsSync(path.join(dir, 'real', 'inputs'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'nowhere'))).toBe(false);
    // a relative <dir> is the shell's: made absolute by the binary as process.cwd() + path.sep + arg before the helper sees it, so it is judged where the user meant it, outside this assembly here
    const o3 = io();
    expect(
      await runCli(
        ['plan', '--assembly', dir, '--emit-inputs', 'inputs', '--region', 'us-east-1'],
        o3,
      ),
    ).toBe(2);
    expect(o3.err.join('')).toMatch(
      /--emit-inputs \S*inputs: .* does not resolve to a strict descendant of/,
    );
    expect(fs.existsSync(path.join(process.cwd(), 'inputs'))).toBe(false);
    // a missing tail that climbs is refused before anything is created: a string test would accept <assembly>/missing/../../outside and a recursive mkdir would climb out of the assembly
    const climbing = [dir, 'missing', '..', '..', 'outside'].join(path.sep); // join on the separator: path.join would collapse the `..`
    const o2 = io();
    expect(
      await runCli(
        ['plan', '--assembly', dir, '--emit-inputs', climbing, '--region', 'us-east-1'],
        o2,
      ),
    ).toBe(2);
    expect(o2.err.join('')).toMatch(
      /--emit-inputs .*: .* missing tail .* holds a \.\. or \. component/,
    );
    expect(fs.existsSync(path.join(path.dirname(dir), 'outside'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'missing'))).toBe(false);
    expect(sts.calls()).toHaveLength(1); // the first run's one call; the refused runs made none
  });

  it("clears an earlier run's NN-*.json, README.md and .gitignore, and every crashed run's .cfq-*.tmp leftover (two planted), from <dir> before writing, so a plan with fewer steps leaves no stale step file and a leftover temporary is never a refusal", async () => {
    bothAbsent();
    const dir = copyFixture();
    const inputs = path.join(dir, 'inputs');
    fs.mkdirSync(inputs);
    // two `.cfq-*.tmp` names, the shape the writer's temporary takes, left behind when a run died between its open and its rename:
    // clearable leftovers, not a user's files. Two are planted because the clearing step removes every such entry, not the first it meets.
    const leftovers = ['.cfq-first-leftover.tmp', '.cfq-second-leftover.tmp'];
    for (const stale of [
      '05-app%2FOld.update-theme.json',
      '123-app%2FOld.update-theme-permissions.json',
      'README.md',
      '.gitignore',
      ...leftovers,
    ]) {
      fs.writeFileSync(path.join(inputs, stale), '{}');
    }
    expect(
      await runCli(
        ['plan', '--assembly', dir, '--emit-inputs', inputs, '--region', 'us-east-1'],
        io(),
      ),
    ).toBe(0);
    expect(fs.readdirSync(inputs).sort()).toEqual([
      '.gitignore',
      '01-app%2FOrders.create-data-set.json',
      '02-app%2FSales.create-dashboard.json',
      'README.md',
    ]);
    expect(fs.readFileSync(path.join(inputs, '.gitignore'), 'utf8')).toBe('*\n'); // rewritten, not the stale '{}'
    for (const stale of leftovers) expect(fs.existsSync(path.join(inputs, stale))).toBe(false); // both planted leftovers are gone, each by name
    expect(fs.readdirSync(inputs).some((f) => f.startsWith('.cfq-') && f.endsWith('.tmp'))).toBe(
      false,
    ); // and this run's own temporaries were renamed away
  });

  it('refuses with exit 2 a non-empty --emit-inputs holding anything an earlier run did not write (a file, or a subdirectory of any name), with nothing written and nothing removed', async () => {
    bothAbsent();
    const dir = copyFixture();
    const inputs = path.join(dir, 'inputs');
    fs.mkdirSync(inputs);
    fs.writeFileSync(path.join(inputs, '01-app%2FOld.create-theme.json'), '{}');
    fs.writeFileSync(path.join(inputs, 'notes.txt'), 'mine');
    const o = io();
    expect(
      await runCli(
        ['plan', '--assembly', dir, '--emit-inputs', inputs, '--region', 'us-east-1'],
        o,
      ),
    ).toBe(2);
    expect(o.err.join('')).toMatch(
      /--emit-inputs .* holds notes\.txt, which cfq plan did not write/,
    );
    expect(fs.readdirSync(inputs).sort()).toEqual(['01-app%2FOld.create-theme.json', 'notes.txt']); // nothing removed, nothing added
    expect(fs.existsSync(path.join(dir, 'cfq.plan.json'))).toBe(false);
    expect(sts.calls()).toHaveLength(0);
    fs.unlinkSync(path.join(inputs, 'notes.txt'));
    fs.mkdirSync(path.join(inputs, '02-app%2FOld.update-theme.json')); // a directory named like a step file is not a step file
    const o2 = io();
    expect(
      await runCli(
        ['plan', '--assembly', dir, '--emit-inputs', inputs, '--region', 'us-east-1'],
        o2,
      ),
    ).toBe(2);
    expect(o2.err.join('')).toMatch(
      /holds 02-app%2FOld\.update-theme\.json\/, which cfq plan did not write/,
    );
  });

  it('refuses with exit 2 an --out that does not end in .plan.json, or a bare .plan.json with no stem, with the suffix message first, and writes nothing', async () => {
    bothAbsent();
    const planFile = path.join(outDir, 'plan.json'); // outside the *.plan.json gitignore pattern
    const o = io();
    expect(
      await runCli(['plan', '--assembly', FIXTURE, '--out', planFile, '--region', 'us-east-1'], o),
    ).toBe(2);
    expect(o.err.join('')).toContain(
      '--out must end in .plan.json (the gitignore guidance covers *.plan.json)',
    );
    expect(fs.existsSync(planFile)).toBe(false);
    expect(sts.calls()).toHaveLength(0);
    expect(qs.calls()).toHaveLength(0);
    // a bare suffix: the apply-result path would otherwise be the empty stem plus .apply.json; the same text refuses it
    const bare = path.join(outDir, '.plan.json');
    const o2 = io();
    expect(
      await runCli(['plan', '--assembly', FIXTURE, '--out', bare, '--region', 'us-east-1'], o2),
    ).toBe(2);
    expect(o2.err.join('')).toContain(
      '--out must end in .plan.json (the gitignore guidance covers *.plan.json)',
    );
    expect(fs.existsSync(bare)).toBe(false);
    // the suffix check is the first check on the path: an --out with a bad name in a missing assembly draws the suffix text, not the assembly's
    const o3 = io();
    expect(
      await runCli(
        [
          'plan',
          '--assembly',
          path.join(outDir, 'no-such-assembly'),
          '--out',
          planFile,
          '--region',
          'us-east-1',
        ],
        o3,
      ),
    ).toBe(2);
    expect(o3.err.join('')).toContain(
      '--out must end in .plan.json (the gitignore guidance covers *.plan.json)',
    );
    expect(o3.err.join('')).not.toContain('manifest.json');
    expect(sts.calls()).toHaveLength(0);
  });

  it("refuses with exit 2 a dataset placeholder whose identifier is not a key of the entry's datasets map, and writes nothing", async () => {
    const dir = copyFixture();
    const sales = JSON.parse(fs.readFileSync(path.join(dir, 'app%2FSales.cli-input.json'), 'utf8'));
    sales.Definition.DataSetIdentifierDeclarations[0].DataSetArn = '${cfq:dataset:nope}';
    fs.writeFileSync(path.join(dir, 'app%2FSales.cli-input.json'), JSON.stringify(sales));
    const planFile = path.join(outDir, 'dev.plan.json');
    const o = io();
    expect(
      await runCli(['plan', '--assembly', dir, '--out', planFile, '--region', 'us-east-1'], o),
    ).toBe(2);
    expect(fs.existsSync(planFile)).toBe(false);
    expect(o.err.join('')).toMatch(
      /app%2FSales\.cli-input\.json: unresolved dataset placeholder \$\{cfq:dataset:nope\}.*no declaration "nope" in the entry's datasets map/,
    );
    expect(qs.calls()).toHaveLength(0);
  });

  it("resolves a bound v3 parent's ${cfq:dataset:<sourceTableId>} placeholder in a DataSet entry's SourceTableMap through that entry's datasets map, in its create and update bodies, and refuses an unbound source-table placeholder as it refuses a dashboard's", async () => {
    bothAbsent();
    const dir = copyFixture();
    addBoundParentDataSet(dir);
    const planFile = path.join(outDir, 'dev.plan.json');
    const o = io();
    expect(
      await runCli(['plan', '--assembly', dir, '--out', planFile, '--region', 'us-east-1'], o),
    ).toBe(0);
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    expect(
      plan.steps.map(
        (s: { constructPath: string; operation: string }) => `${s.operation} ${s.constructPath}`,
      ),
    ).toEqual([
      'create-data-set app/Orders',
      'create-data-set app/Returns',
      'create-dashboard app/Sales',
    ]);
    // the identifier is the SOURCE TABLE ID (`parent`), bound by the DataSet entry's own map to the parent entry's resourceId (`orders-ds`): two different strings on purpose
    const arn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders-ds';
    expect(plan.steps[1].input.DataPrepConfiguration.SourceTableMap.parent.DataSet.DataSetArn).toBe(
      arn,
    );
    expect(
      plan.steps[1].input.DataPrepConfiguration.SourceTableMap.parent.DataSet.InputColumns,
    ).toEqual([{ Id: 'c1', Name: 'order_id', Type: 'STRING' }]); // the parent's column list travels as written
    expect(plan.steps[1].input.PhysicalTableMap).toEqual({}); // a parent-only DataSet's body carries PhysicalTableMap as an empty map, never absent, and cfq plan carries it as synth wrote it
    // the update body is the create body projected through the UpdateDataSet allowlist, so the resolved arn is in it too
    qs.on(DescribeDataSetCommand).resolves({ DataSet: { DataSetId: 'x' } });
    const dir2 = copyFixture();
    addBoundParentDataSet(dir2);
    const planFile2 = path.join(outDir, 'upd.plan.json');
    expect(
      await runCli(['plan', '--assembly', dir2, '--out', planFile2, '--region', 'us-east-1'], io()),
    ).toBe(0);
    const plan2 = JSON.parse(fs.readFileSync(planFile2, 'utf8'));
    const returnsUpdate = plan2.steps.find(
      (s: { constructPath: string; operation: string }) =>
        s.constructPath === 'app/Returns' && s.operation === 'update-data-set',
    );
    expect(
      plan2.steps.map(
        (s: { constructPath: string; operation: string }) => `${s.operation} ${s.constructPath}`,
      ),
    ).toEqual([
      'update-data-set app/Orders',
      'update-data-set-permissions app/Orders',
      'update-data-set app/Returns',
      'create-dashboard app/Sales',
    ]);
    expect(returnsUpdate.input.DataPrepConfiguration.SourceTableMap.parent.DataSet.DataSetArn).toBe(
      arn,
    );
    expect(returnsUpdate.input.PhysicalTableMap).toEqual({}); // the empty map survives the UpdateDataSet allowlist projection too
    // a source-table placeholder whose id is not a key of the entry's map is refused with the dashboard's text, nothing written: the map is keyed by source table id, so a map keyed by the parent's resourceId does not bind it
    qs.reset();
    bothAbsent();
    const dir3 = copyFixture();
    addBoundParentDataSet(dir3, 'orders-ds');
    const planFile3 = path.join(outDir, 'unbound.plan.json');
    const o3 = io();
    expect(
      await runCli(['plan', '--assembly', dir3, '--out', planFile3, '--region', 'us-east-1'], o3),
    ).toBe(2);
    expect(o3.err.join('')).toMatch(
      /app%2FReturns\.cli-input\.json: unresolved dataset placeholder \$\{cfq:dataset:parent\} at DataPrepConfiguration\.SourceTableMap\.parent\.DataSet\.DataSetArn: no declaration "parent" in the entry's datasets map/,
    );
    expect(fs.existsSync(planFile3)).toBe(false);
    expect(qs.calls()).toHaveLength(0);
  });

  it("writes every step file of a run at one width, max(2, digits(steps.length)), so the names sorted as strings are the plan's steps in order: a 100-step run writes 001- to 100- and never 01- beside 100-, a 9-step run 01- to 09-, a 2-step run 01- and 02-; the clearing pattern reads two or more digits back, so a later run clears every file of an earlier run whatever its width, and 1-x.json is not a step file", () => {
    const assembly = fs.realpathSync.native(tmp('cfq-width-'));
    const stepsFor = (n: number): PlanStep[] =>
      Array.from({ length: n }, (_, i) => ({
        constructPath: `app/Source${i + 1}`,
        operation: 'create-data-source' as const,
        input: { AwsAccountId: '123456789012', DataSourceId: `ds-${i + 1}` },
        waitFor: 'CREATION_SUCCESSFUL' as const,
      }));
    const planOf = (steps: PlanStep[]): Plan => {
      const body = {
        version: 1 as const,
        account: '123456789012',
        region: 'us-east-1',
        assembly,
        steps,
      };
      return { ...body, digest: planDigest(body) };
    };
    // the names a run writes, in plan order, at the run's one width: the directory listing sorted as strings must equal them
    const expectedNames = (steps: PlanStep[]): string[] => {
      const width = Math.max(2, String(steps.length).length);
      return steps.map(
        (s, i) =>
          `${String(i + 1).padStart(width, '0')}-${shortenFileName(fileStem(s.constructPath))}.${s.operation}.json`,
      );
    };
    const inputs = path.join(assembly, 'inputs');
    const hundred = planOf(stepsFor(100));
    expect(emitInputs(hundred, inputs)).toHaveLength(102); // 100 step files, .gitignore and README.md
    const names = fs
      .readdirSync(inputs)
      .filter((n) => n.endsWith('.json'))
      .sort(); // the order a user running "the files in order" by name sees
    expect(names).toEqual(expectedNames(hundred.steps)); // lexical order equals plan order: three digits on every file, 001- first, 100- last
    expect(names[0]).toMatch(/^001-/);
    expect(names[99]).toMatch(/^100-/);
    expect(names.some((n) => /^\d{2}-/.test(n))).toBe(false); // one width per run: no two-digit name beside a three-digit one
    expect(names.every((n) => /^\d{2,}-.*\.json$/.test(n))).toBe(true); // the clearing pattern reads every one back, so a later two-digit run clears a three-digit run's files
    expect(staleInputs(inputs).sort()).toEqual([...names, '.gitignore', 'README.md'].sort());
    const nine = planOf(stepsFor(9));
    emitInputs(nine, inputs); // clears the 100 and writes nine at two digits, the floor
    const nineNames = fs
      .readdirSync(inputs)
      .filter((n) => n.endsWith('.json'))
      .sort();
    expect(nineNames).toEqual(expectedNames(nine.steps));
    expect(nineNames.map((n) => n.slice(0, 3))).toEqual([
      '01-',
      '02-',
      '03-',
      '04-',
      '05-',
      '06-',
      '07-',
      '08-',
      '09-',
    ]);
    const two = planOf(stepsFor(2));
    emitInputs(two, inputs); // clears the nine and writes two
    expect(
      fs
        .readdirSync(inputs)
        .filter((n) => n.endsWith('.json'))
        .sort(),
    ).toEqual(expectedNames(two.steps)); // two digits, zero-padded, for a plan under 100 steps
    fs.writeFileSync(path.join(inputs, '1-x.json'), '{}'); // one digit: not a step file, so the clearing step refuses the directory rather than remove it
    expect(() => staleInputs(inputs)).toThrow(/holds 1-x\.json, which cfq plan did not write/);
  });

  it("names a TopicV2's grant step with the AWS CLI's subcommand, update-topic-permissions-v2, in its file name and its README row: the README tells the user to run each step's operation as `aws quicksight <operation>`, and Topic's update-topic-permissions is a different command", () => {
    const assembly = fs.realpathSync.native(tmp('cfq-topic-v2-'));
    const input = { AwsAccountId: '123456789012', TopicId: 'ask' };
    const steps: PlanStep[] = [
      { constructPath: 'app/Ask', operation: 'create-topic-v2', input, waitFor: null },
      { constructPath: 'app/Ask', operation: 'update-topic-permissions-v2', input, waitFor: null },
    ];
    const body = {
      version: 1 as const,
      account: '123456789012',
      region: 'us-east-1',
      assembly,
      steps,
    };
    const inputs = path.join(assembly, 'inputs');
    emitInputs({ ...body, digest: planDigest(body) }, inputs);
    expect(fs.readdirSync(inputs).sort()).toEqual([
      '.gitignore',
      '01-app%2FAsk.create-topic-v2.json',
      '02-app%2FAsk.update-topic-permissions-v2.json',
      'README.md',
    ]);
    const readme = fs.readFileSync(path.join(inputs, 'README.md'), 'utf8');
    expect(readme).toContain('`aws quicksight <operation> --cli-input-json file://<file>`');
    expect(readme).toContain(
      '| 1 | `01-app%2FAsk.create-topic-v2.json` | `create-topic-v2` | none |',
    );
    expect(readme).toContain(
      '| 2 | `02-app%2FAsk.update-topic-permissions-v2.json` | `update-topic-permissions-v2` | none |',
    );
    // Neither step waits, so the README names no describe call at all, and in particular not one spelled out of the grant's name.
    expect(readme).not.toMatch(/describe-/);
  });

  it("writes under the README table what a step's request does not do, beside that step's file, as cfq apply prints it after the step's ok: a TopicV2 update that sends no PublishOption gets the note, and one whose body carries PublishOption gets none", () => {
    const assembly = fs.realpathSync.native(tmp('cfq-topic-v2-note-'));
    const input = { AwsAccountId: '123456789012', TopicId: 'ask', Topic: { Name: 'Ask' } };
    const steps: PlanStep[] = [
      { constructPath: 'app/Ask', operation: 'update-topic-v2', input, waitFor: null },
      {
        constructPath: 'app/Draft',
        operation: 'update-topic-v2',
        input: { ...input, TopicId: 'draft', PublishOption: 'DRAFT' },
        waitFor: null,
      },
    ];
    const body = {
      version: 1 as const,
      account: '123456789012',
      region: 'us-east-1',
      assembly,
      steps,
    };
    const inputs = path.join(assembly, 'inputs');
    emitInputs({ ...body, digest: planDigest(body) }, inputs);
    const readme = fs.readFileSync(path.join(inputs, 'README.md'), 'utf8');
    const note = 'PublishOption is not sent; whether the update is published is not measured';
    expect(readme).toContain(`Step 1 (\`01-app%2FAsk.update-topic-v2.json\`): ${note}.`);
    // The second file sends PublishOption as written, so no sentence says it is not sent.
    expect(readme.split(note)).toHaveLength(2);
    expect(readme).not.toContain('Step 2 (');
    const draft = path.join(inputs, '02-app%2FDraft.update-topic-v2.json');
    expect(JSON.parse(fs.readFileSync(draft, 'utf8'))).toHaveProperty('PublishOption', 'DRAFT');
  });

  it("names the describe call of a step that waits from the type the operation table gives it, never from its operation name: a dashboard create and a theme update name their own, and a TopicV2 grant given a wait names describe-topic-v2 beside Topic's describe-topic", () => {
    const assembly = fs.realpathSync.native(tmp('cfq-describe-'));
    const input = { AwsAccountId: '123456789012' };
    const planOf = (steps: PlanStep[]): Plan => {
      const body = {
        version: 1 as const,
        account: '123456789012',
        region: 'us-east-1',
        assembly,
        steps,
      };
      return { ...body, digest: planDigest(body) };
    };
    const inputs = path.join(assembly, 'inputs');
    emitInputs(
      planOf([
        {
          constructPath: 'app/D',
          operation: 'create-dashboard',
          input,
          waitFor: 'CREATION_SUCCESSFUL',
        },
        { constructPath: 'app/T', operation: 'update-theme', input, waitFor: 'UPDATE_SUCCESSFUL' },
        // A plan never gives a grant a wait, so these two are hand-made: the table still names the call of the step's own type.
        {
          constructPath: 'app/K',
          operation: 'update-topic-permissions-v2',
          input,
          waitFor: 'UPDATE_SUCCESSFUL',
        },
        {
          constructPath: 'app/K',
          operation: 'update-topic-permissions',
          input,
          waitFor: 'UPDATE_SUCCESSFUL',
        },
      ]),
      inputs,
    );
    const readme = fs.readFileSync(path.join(inputs, 'README.md'), 'utf8');
    expect(readme).toContain(
      '| 1 | `01-app%2FD.create-dashboard.json` | `create-dashboard` | `CREATION_SUCCESSFUL` from `describe-dashboard` |',
    );
    expect(readme).toContain(
      '| 2 | `02-app%2FT.update-theme.json` | `update-theme` | `UPDATE_SUCCESSFUL` from `describe-theme` |',
    );
    expect(readme).toContain(
      '| 3 | `03-app%2FK.update-topic-permissions-v2.json` | `update-topic-permissions-v2` | `UPDATE_SUCCESSFUL` from `describe-topic-v2` |',
    );
    expect(readme).toContain(
      '| 4 | `04-app%2FK.update-topic-permissions.json` | `update-topic-permissions` | `UPDATE_SUCCESSFUL` from `describe-topic` |',
    );
    expect(readme).not.toContain('describe-topic-permissions');
    // An operation no row declares has no type, so a step that waits on it has no describe call to name: refused before anything
    // is cleared or written, so the earlier run's files are all still there, byte for byte.
    const earlier = snapshotOf(inputs);
    const widget = planOf([
      {
        constructPath: 'app/W',
        operation: 'create-widget' as never,
        input,
        waitFor: 'CREATION_SUCCESSFUL',
      },
    ]);
    expect(() => emitInputs(widget, inputs)).toThrow(
      'step 1 create-widget for app/W: unknown operation',
    );
    expect(snapshotOf(inputs)).toEqual(earlier);
  });

  it("checks every step before it touches the directory: an unknown operation on a step that waits or not, a step with no request body and a publish step that follows no update each refuse, and the earlier run's files are all still there byte for byte, none of the new ones written", () => {
    const assembly = fs.realpathSync.native(tmp('cfq-validate-'));
    const input = { AwsAccountId: '123456789012', DashboardId: 'd' };
    const planOf = (steps: PlanStep[]): Plan => {
      const body = {
        version: 1 as const,
        account: '123456789012',
        region: 'us-east-1',
        assembly,
        steps,
      };
      return { ...body, digest: planDigest(body) };
    };
    const inputs = path.join(assembly, 'inputs');
    const sound: PlanStep = {
      constructPath: 'app/D',
      operation: 'create-dashboard',
      input,
      waitFor: 'CREATION_SUCCESSFUL',
    };
    const grant: PlanStep = {
      constructPath: 'app/D',
      operation: 'update-dashboard-permissions',
      input,
      waitFor: null,
    };
    emitInputs(planOf([sound, grant]), inputs);
    const earlier = snapshotOf(inputs);
    expect(Object.keys(earlier)).toEqual([
      '.gitignore',
      '01-app%2FD.create-dashboard.json',
      '02-app%2FD.update-dashboard-permissions.json',
      'README.md',
    ]);
    // The bad step is the second of two: the first, sound step is not written either.
    const refusals: Array<[PlanStep, string]> = [
      [
        { constructPath: 'app/W', operation: 'create-widget' as never, input, waitFor: null },
        'step 2 create-widget for app/W: unknown operation',
      ],
      [
        {
          constructPath: 'app/W',
          operation: 'create-widget' as never,
          input,
          waitFor: 'CREATION_SUCCESSFUL',
        },
        'step 2 create-widget for app/W: unknown operation',
      ],
      [
        { constructPath: 'app/D', operation: 'update-dashboard', input: null, waitFor: null },
        'step 2 update-dashboard for app/D: no request body',
      ],
      [
        {
          constructPath: 'app/D',
          operation: 'update-dashboard-published-version',
          input: null,
          waitFor: null,
        },
        'step 2 update-dashboard-published-version must directly follow update-dashboard for app/D',
      ],
    ];
    for (const [bad, text] of refusals) {
      expect(() => emitInputs(planOf([sound, bad]), inputs)).toThrow(text);
      expect(snapshotOf(inputs)).toEqual(earlier);
    }
    // The control: a plan whose steps are all sound replaces the earlier run's files.
    emitInputs(planOf([{ ...sound, constructPath: 'app/E' }]), inputs);
    expect(fs.readdirSync(inputs).sort()).toEqual([
      '.gitignore',
      '01-app%2FE.create-dashboard.json',
      'README.md',
    ]);
  });

  it("every file the cli writes under an assembly goes through core's writePrivate: a symlink planted at the plan file is replaced by the rename and never followed, an existing plan is replaced whole, the files are mode 0600, a missing parent directory is made by the cli, and a failed rename leaves no .cfq-*.tmp entry", () => {
    const dir = tmp('cfq-wp-');
    const outside = path.join(tmp('cfq-wp-outside-'), 'elsewhere.json');
    const plan = {
      version: 1,
      account: '123456789012',
      region: 'us-east-1',
      assembly: dir,
      steps: [],
      digest: '',
    } as Plan;
    const planned = path.join(dir, 'planted.plan.json');
    fs.symlinkSync(outside, planned);
    writePlan(plan, planned);
    expect(fs.lstatSync(planned).isSymbolicLink()).toBe(false); // the rename replaced the directory entry: a regular file stands where the link stood
    expect(fs.existsSync(outside)).toBe(false); // the link was not followed: nothing landed at its target
    expect(fs.statSync(planned).mode & 0o777).toBe(0o600); // the temporary's creation mode, carried by the rename
    fs.writeFileSync(path.join(dir, 'prior.plan.json'), '{"prior":true}');
    writePlan(plan, path.join(dir, 'prior.plan.json'));
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'prior.plan.json'), 'utf8')).account).toBe(
      '123456789012',
    ); // replaced whole by the rename, not refused
    writePlan(plan, path.join(dir, 'fresh', 'new.plan.json')); // a missing parent is made by writePlan; core's writer makes none
    expect(fs.statSync(path.join(dir, 'fresh', 'new.plan.json')).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir).some((f) => f.startsWith('.cfq-') && f.endsWith('.tmp'))).toBe(
      false,
    ); // every temporary was renamed away
    // a rename that fails for real: a directory at the target makes rename(2) fail with EISDIR after the temporary was written, and core's writer unlinks the temporary
    fs.mkdirSync(path.join(dir, 'blocked.plan.json'));
    expect(() => writePlan(plan, path.join(dir, 'blocked.plan.json'))).toThrow(
      expect.objectContaining({ code: 'EISDIR' }),
    );
    expect(fs.statSync(path.join(dir, 'blocked.plan.json')).isDirectory()).toBe(true); // the target is as it was
    expect(fs.readdirSync(dir).some((f) => f.startsWith('.cfq-') && f.endsWith('.tmp'))).toBe(
      false,
    ); // no stray temporary
  });

  it('the cli declares no writer of its own: no source file under packages/cli/src defines a function named writePrivate or writeAtomic, and the files that write import writePrivate from @cfq/core/assembly', () => {
    const root = path.join(__dirname, '..', '..', 'src');
    const sources: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(d, e.name));
        else if (e.name.endsWith('.ts')) sources.push(path.join(d, e.name));
      }
    };
    walk(root);
    expect(sources.length).toBeGreaterThan(10); // a dead walk would read zero files and succeed
    const declares =
      /\bfunction\s+(writePrivate|writeAtomic)\b|\b(?:const|let)\s+(writePrivate|writeAtomic)\s*=/;
    expect(sources.filter((f) => declares.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
    for (const f of sources.filter((x) => /\bwritePrivate\(/.test(fs.readFileSync(x, 'utf8')))) {
      expect(fs.readFileSync(f, 'utf8')).toMatch(
        /import\s*\{[^}]*\bwritePrivate\b[^}]*\}\s*from\s*'@cfq\/core\/assembly'/,
      );
    }
    // the control: the scan does flag a planted declaration
    expect(
      declares.test('export function writePrivate(target: string, content: string): void {}'),
    ).toBe(true);
  });

  it('a second cfq plan on the same assembly succeeds and replaces the earlier plan', async () => {
    bothAbsent();
    const dir = copyFixture();
    const planFile = path.join(dir, 'cfq.plan.json');
    expect(await runCli(['plan', '--assembly', dir, '--region', 'us-east-1'], io())).toBe(0);
    const first = fs.readFileSync(planFile, 'utf8');
    // the dashboard now exists, so the second plan differs from the first and the replacement is observable
    existingDashboard();
    const o = io();
    expect(await runCli(['plan', '--assembly', dir, '--region', 'us-east-1'], o)).toBe(0);
    expect(o.out.join('')).toContain(`wrote ${planFile}`);
    const second = fs.readFileSync(planFile, 'utf8');
    expect(second).not.toBe(first);
    expect(JSON.parse(second).steps.map((s: { operation: string }) => s.operation)).toEqual([
      'create-data-set',
      'update-dashboard',
      'update-dashboard-published-version',
      'update-dashboard-permissions',
    ]);
    expect(fs.statSync(planFile).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir).some((f) => f.startsWith('.cfq-') && f.endsWith('.tmp'))).toBe(
      false,
    ); // the temporary was renamed away both times
  });

  it('the binary makes a relative --out and a relative --emit-inputs absolute as process.cwd() + path.sep + arg, never path.resolve, before any check', async () => {
    bothAbsent();
    const dir = copyFixture();
    // relative strings that climb out of the current directory with `..` and come back down: path.resolve would collapse the `..`, the
    // concatenation keeps them, and the kernel resolves them in the existing part of confinePath's walk (and in the writer's open and rename)
    const relOut = path.relative(process.cwd(), path.join(outDir, 'rel.plan.json'));
    const relInputs = path.relative(process.cwd(), path.join(dir, 'inputs'));
    expect(path.isAbsolute(relOut)).toBe(false);
    expect(path.isAbsolute(relInputs)).toBe(false);
    const o = io();
    expect(
      await runCli(
        [
          'plan',
          '--assembly',
          dir,
          '--out',
          relOut,
          '--emit-inputs',
          relInputs,
          '--region',
          'us-east-1',
        ],
        o,
      ),
    ).toBe(0);
    expect(o.out.join('')).toContain(`wrote ${process.cwd()}${path.sep}${relOut} (`); // the concatenated string, unchanged: runPlan writes exactly the out it receives
    expect(fs.existsSync(path.join(outDir, 'rel.plan.json'))).toBe(true);
    expect(fs.statSync(path.join(outDir, 'rel.plan.json')).mode & 0o777).toBe(0o600);
    expect(o.out.join('')).toContain(`under ${path.join(fs.realpathSync.native(dir), 'inputs')} (`); // the `..` reached confinePath and the kernel resolved it; the returned path is the real assembly plus the stem
    expect(fs.existsSync(path.join(dir, 'inputs', 'README.md'))).toBe(true);
    // the suffix check still runs first, on the raw argument: a relative bad name draws the suffix text, nothing written
    const o2 = io();
    expect(
      await runCli(
        [
          'plan',
          '--assembly',
          dir,
          '--out',
          path.relative(process.cwd(), path.join(outDir, 'bad.json')),
          '--region',
          'us-east-1',
        ],
        o2,
      ),
    ).toBe(2);
    expect(o2.err.join('')).toContain(
      '--out must end in .plan.json (the gitignore guidance covers *.plan.json)',
    );
    expect(fs.existsSync(path.join(outDir, 'bad.json'))).toBe(false);
  });

  it('refuses with exit 2 a datasets map whose resourceId binding names no DataSet entry in the manifest', async () => {
    const dir = copyFixture();
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    m.resources[1].datasets.Orders.resourceId = 'nope-ds';
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    const planFile = path.join(outDir, 'dev.plan.json');
    const o = io();
    expect(
      await runCli(['plan', '--assembly', dir, '--out', planFile, '--region', 'us-east-1'], o),
    ).toBe(2);
    expect(fs.existsSync(planFile)).toBe(false);
    expect(o.err.join('')).toMatch(
      /manifest\.json: app\/Sales datasets\["Orders"\]\.resourceId "nope-ds" names no DataSet entry in the manifest/,
    );
    expect(qs.calls()).toHaveLength(0);
  });

  it('takes the region from the manifest identity when --region and the environment give none', async () => {
    const dir = copyFixture();
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    m.identity = { region: 'eu-west-1', partition: 'aws' };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    qs.on(DescribeDataSetCommand).rejects(notFound());
    qs.on(DescribeDashboardCommand).rejects(notFound());
    // The two keys are restored one by one: assigning a copy to process.env would swap the live environment object for a plain one.
    const envObject = process.env;
    const savedRegion = process.env.AWS_REGION;
    const savedDefault = process.env.AWS_DEFAULT_REGION;
    delete process.env.AWS_REGION;
    delete process.env.AWS_DEFAULT_REGION;
    try {
      const planFile = path.join(outDir, 'dev.plan.json');
      expect(await runCli(['plan', '--assembly', dir, '--out', planFile], io())).toBe(0);
      expect(JSON.parse(fs.readFileSync(planFile, 'utf8')).region).toBe('eu-west-1');
    } finally {
      if (savedRegion === undefined) delete process.env.AWS_REGION;
      else process.env.AWS_REGION = savedRegion;
      if (savedDefault === undefined) delete process.env.AWS_DEFAULT_REGION;
      else process.env.AWS_DEFAULT_REGION = savedDefault;
    }
    expect(process.env).toBe(envObject); // the same object as before: it still reaches child processes
  });

  it('refuses with exit 2 when the manifest identity names another account than the credentials', async () => {
    const dir = copyFixture();
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    m.identity = { awsAccountId: '111122223333', partition: 'aws' };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    const o = io();
    expect(
      await runCli(
        [
          'plan',
          '--assembly',
          dir,
          '--out',
          path.join(outDir, 'dev.plan.json'),
          '--region',
          'us-east-1',
        ],
        o,
      ),
    ).toBe(2);
    expect(o.err.join('')).toMatch(
      /manifest\.json: identity\.awsAccountId is 111122223333 but the credentials are for 123456789012/,
    );
    expect(qs.calls()).toHaveLength(0);
  });

  it('refuses with exit 2 when --region differs from the manifest identity region', async () => {
    const dir = copyFixture();
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    m.identity = { region: 'eu-west-1', partition: 'aws' };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    const o = io();
    expect(
      await runCli(
        [
          'plan',
          '--assembly',
          dir,
          '--out',
          path.join(outDir, 'dev.plan.json'),
          '--region',
          'us-east-1',
        ],
        o,
      ),
    ).toBe(2);
    expect(o.err.join('')).toMatch(
      /manifest\.json: identity\.region is eu-west-1 but the plan region is us-east-1/,
    );
    expect(qs.calls()).toHaveLength(0);
    expect(fs.existsSync(path.join(outDir, 'dev.plan.json'))).toBe(false);
  });

  it('is deterministic: two runs over the same inputs write byte-identical files', async () => {
    qs.on(DescribeDataSetCommand).rejects(notFound());
    existingDashboard();
    const a = path.join(outDir, 'a', 'dev.plan.json');
    const b = path.join(outDir, 'b', 'dev.plan.json');
    await runCli(['plan', '--assembly', FIXTURE, '--out', a, '--region', 'us-east-1'], io());
    await runCli(['plan', '--assembly', FIXTURE, '--out', b, '--region', 'us-east-1'], io());
    expect(fs.readFileSync(a, 'utf8')).toBe(fs.readFileSync(b, 'utf8'));
  });

  it('refuses with exit 2 when a describe fails for another reason, and writes nothing', async () => {
    qs.on(DescribeDataSetCommand).rejects(new Error('ThrottlingException: Rate exceeded'));
    const planFile = path.join(outDir, 'dev.plan.json');
    const o = io();
    const code = await runCli(
      ['plan', '--assembly', FIXTURE, '--out', planFile, '--region', 'us-east-1'],
      o,
    );
    expect(code).toBe(2);
    expect(fs.existsSync(planFile)).toBe(false);
    expect(o.err.join('')).toMatch(/app\/Orders: describe-data-set failed: .*Rate exceeded/);
  });

  it('prints one line per step to stdout', async () => {
    bothAbsent();
    const o = io();
    await runCli(
      [
        'plan',
        '--assembly',
        FIXTURE,
        '--out',
        path.join(outDir, 'dev.plan.json'),
        '--region',
        'us-east-1',
      ],
      o,
    );
    expect(o.out.join('')).toContain('create-data-set  app/Orders');
    expect(o.out.join('')).toContain('create-dashboard  app/Sales  (wait for CREATION_SUCCESSFUL)');
  });

  describe('the newest version, not the published one, says whether an update is in flight', () => {
    const planArgs = (dir: string, planFile: string): string[] => [
      'plan',
      '--assembly',
      dir,
      '--out',
      planFile,
      '--region',
      'us-east-1',
    ];

    it('refuses with exit 2 a dashboard whose version 4 is updating while version 3 is published and settled, naming the resource, the version and the status, and writes nothing', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).resolves(dashboard200 as never); // the published version: 3, settled
      listDashboardVersions([3, 'CREATION_SUCCESSFUL'], [4, 'UPDATE_IN_PROGRESS']);
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(FIXTURE, planFile), o)).toBe(2);
      expect(o.err.join('')).toMatch(
        /app\/Sales: dashboard version 4 is UPDATE_IN_PROGRESS; plan again when it settles/,
      );
      expect(fs.existsSync(planFile)).toBe(false);
      expect(qs.commandCalls(ListDashboardVersionsCommand)[0].args[0].input).toMatchObject({
        AwsAccountId: '123456789012',
        DashboardId: 'sales-dash',
      });
    });

    it('reads every page of the version list and takes the highest version number whatever the order', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
      qs.on(ListDashboardVersionsCommand)
        .resolvesOnce({
          DashboardVersionSummaryList: [{ VersionNumber: 5, Status: 'CREATION_IN_PROGRESS' }],
          NextToken: 'page-2',
        } as never)
        .resolvesOnce({
          DashboardVersionSummaryList: [
            { VersionNumber: 3, Status: 'CREATION_SUCCESSFUL' },
            { VersionNumber: 4, Status: 'UPDATE_SUCCESSFUL' },
          ],
        } as never);
      const o = io();
      expect(await runCli(planArgs(FIXTURE, path.join(outDir, 'dev.plan.json')), o)).toBe(2);
      expect(o.err.join('')).toMatch(/dashboard version 5 is CREATION_IN_PROGRESS/);
      const calls = qs.commandCalls(ListDashboardVersionsCommand);
      expect(calls).toHaveLength(2);
      expect(calls[1].args[0].input.NextToken).toBe('page-2');
    });

    it('plans the update when version 4 has settled: the in-flight test reads the newest version, the publish step the published one', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
      listDashboardVersions([4, 'UPDATE_SUCCESSFUL'], [3, 'CREATION_SUCCESSFUL']);
      const planFile = path.join(outDir, 'dev.plan.json');
      expect(await runCli(planArgs(FIXTURE, planFile), io())).toBe(0);
      const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
      expect(plan.steps.map((s: { operation: string }) => s.operation)).toEqual([
        'create-data-set',
        'update-dashboard',
        'update-dashboard-published-version',
        'update-dashboard-permissions',
      ]);
    });

    it('reads a theme from its describe call alone, which returns the latest version: an update in flight refuses, a settled one plans, and no version list is read', async () => {
      const dir = copyFixture();
      addTheme(dir);
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).rejects(notFound());
      qs.on(DescribeThemeCommand).resolves({
        Theme: { Version: { VersionNumber: 2, Status: 'UPDATE_IN_PROGRESS' } },
      } as never);
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(dir, planFile), o)).toBe(2);
      expect(o.err.join('')).toMatch(
        /app\/Look: resource is UPDATE_IN_PROGRESS; plan again when it settles/,
      );
      expect(fs.existsSync(planFile)).toBe(false);
      qs.on(DescribeThemeCommand).resolves({
        Theme: { Version: { VersionNumber: 2, Status: 'UPDATE_SUCCESSFUL' } },
      } as never);
      expect(await runCli(planArgs(dir, planFile), io())).toBe(0);
      const ops = JSON.parse(fs.readFileSync(planFile, 'utf8')).steps.map(
        (s: { operation: string }) => s.operation,
      );
      expect(ops).toContain('update-theme');
      expect(qs.commandCalls(ListThemeVersionsCommand)).toHaveLength(0);
    });

    it('asks for at most 100 versions per page', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      existingDashboard();
      expect(await runCli(planArgs(FIXTURE, path.join(outDir, 'dev.plan.json')), io())).toBe(0);
      expect(qs.commandCalls(ListDashboardVersionsCommand)[0].args[0].input.MaxResults).toBe(100);
    });

    it('refuses a version list that repeats its page token, in the listing refusal with no class name in front of it', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
      qs.on(ListDashboardVersionsCommand).resolves({
        DashboardVersionSummaryList: [{ VersionNumber: 3, Status: 'CREATION_SUCCESSFUL' }],
        NextToken: 'again',
      } as never);
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(FIXTURE, planFile), o)).toBe(2);
      const text = o.err.join('');
      expect(text).toContain('app/Sales: the version list repeats its page token');
      expect(text).not.toContain('CliExitError');
      expect(text).not.toContain('list-dashboard-versions failed');
      expect(qs.commandCalls(ListDashboardVersionsCommand)).toHaveLength(2);
      expect(fs.existsSync(planFile)).toBe(false);
    });

    it('refuses a version with a status outside the documented set with its own text, not wrapped as a failed listing', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
      listDashboardVersions([4, 'SOMETHING_NEW']);
      const o = io();
      expect(await runCli(planArgs(FIXTURE, path.join(outDir, 'dev.plan.json')), o)).toBe(2);
      expect(o.err.join('')).not.toContain('CliExitError');
      expect(o.err.join('')).not.toContain('list-dashboard-versions failed');
      expect(o.err.join('')).toContain('SOMETHING_NEW');
    });

    it('says DELETED for a deleted dashboard before it reads any version list, even when the list would answer not found', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).resolves({
        ...dashboard200,
        Dashboard: {
          ...dashboard200.Dashboard,
          Version: { ...dashboard200.Dashboard.Version, Status: 'DELETED' },
        },
      } as never);
      qs.on(ListDashboardVersionsCommand).rejects(notFound());
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(FIXTURE, planFile), o)).toBe(2);
      expect(o.err.join('')).toContain(
        'app/Sales: resource is DELETED; choose a new id or wait for the deletion to finish',
      );
      expect(qs.commandCalls(ListDashboardVersionsCommand)).toHaveLength(0);
      expect(fs.existsSync(planFile)).toBe(false);
    });

    it('does not list versions for a resource that does not exist or has none', async () => {
      bothAbsent();
      expect(await runCli(planArgs(FIXTURE, path.join(outDir, 'dev.plan.json')), io())).toBe(0);
      expect(qs.commandCalls(ListDashboardVersionsCommand)).toHaveLength(0);
      expect(qs.commandCalls(ListThemeVersionsCommand)).toHaveLength(0);
    });

    it('refuses with exit 2, naming the listing, a version list the credentials may not read', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
      qs.on(ListDashboardVersionsCommand).rejects(
        new AccessDeniedException({ $metadata: { httpStatusCode: 403 }, message: 'not allowed' }),
      );
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(FIXTURE, planFile), o)).toBe(2);
      expect(o.err.join('')).toMatch(
        /app\/Sales: list-dashboard-versions failed: AccessDeniedException: not allowed/,
      );
      expect(fs.existsSync(planFile)).toBe(false);
    });

    it('plans an update over a newest version that failed and says so on the step line, leaving the plan file as for any update', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
      listDashboardVersions([4, 'UPDATE_FAILED'], [3, 'CREATION_SUCCESSFUL']);
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(FIXTURE, planFile), o)).toBe(0);
      const line =
        o.out
          .join('')
          .split('\n')
          .find((l) => l.startsWith('update-dashboard  ')) ?? '';
      expect(line).toContain('app/Sales');
      expect(line).toContain('dashboard version 4 is UPDATE_FAILED');
      const text = fs.readFileSync(planFile, 'utf8');
      expect(text).not.toContain('UPDATE_FAILED'); // the note is for the reader of the run; the plan file is unchanged
      expect(JSON.parse(text).steps.map((s: { operation: string }) => s.operation)).toEqual([
        'create-data-set',
        'update-dashboard',
        'update-dashboard-published-version',
        'update-dashboard-permissions',
      ]);
    });
  });

  describe('what a library caller of runPlan receives', () => {
    it('gets the failed-version note by construct path beside the plan, with the plan file and its digest unchanged', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeDashboardCommand).resolves(dashboard200 as never);
      listDashboardVersions([4, 'UPDATE_FAILED'], [3, 'CREATION_SUCCESSFUL']);
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      const result = await runPlan({ assembly: FIXTURE, out: planFile, region: 'us-east-1' }, o);
      expect(result.notes).toEqual({
        'app/Sales': 'dashboard version 4 is UPDATE_FAILED; the update is planned over it',
      });
      const line =
        o.out
          .join('')
          .split('\n')
          .find((l) => l.startsWith('update-dashboard  ')) ?? '';
      expect(line).toContain(`[${result.notes?.['app/Sales']}]`);
      const onDisk = JSON.parse(fs.readFileSync(planFile, 'utf8'));
      expect(onDisk).not.toHaveProperty('notes');
      expect(onDisk.digest).toBe(result.digest);
      const { version, account, region, assembly, steps } = result;
      expect(planDigest({ version, account, region, assembly, steps })).toBe(result.digest);
    });

    it('gets no notes member when nothing is worth a note', async () => {
      qs.on(DescribeDataSetCommand).rejects(notFound());
      existingDashboard();
      const result = await runPlan(
        { assembly: FIXTURE, out: path.join(outDir, 'dev.plan.json'), region: 'us-east-1' },
        io(),
      );
      expect(result).not.toHaveProperty('notes');
    });
  });

  describe('a Topic and a TopicV2 share one TopicId, so one kind is never planned over the other', () => {
    const clash = (own: string, other: string): string =>
      `app/Ask: no ${own} with TopicId "ask-topic" exists, but a ${other} with that TopicId does; a Topic and a TopicV2 write one arn, topic/<TopicId>, so choose a new resourceId or keep the construct a ${other}`;
    const note = 'PublishOption is not sent; whether the update is published is not measured';
    const planArgs = (dir: string, planFile: string): string[] => [
      'plan',
      '--assembly',
      dir,
      '--out',
      planFile,
      '--region',
      'us-east-1',
    ];

    it('refuses a TopicV2 whose id names an existing Topic with exit 2, naming the clash, and writes no plan', async () => {
      const dir = copyFixture();
      addTopic(dir, 'TopicV2');
      bothAbsent();
      qs.on(DescribeTopicV2Command).rejects(notFound());
      qs.on(DescribeTopicCommand).resolves({ TopicId: 'ask-topic' });
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(dir, planFile), o)).toBe(2);
      expect(fs.existsSync(planFile)).toBe(false);
      expect(o.err.join('')).toContain(clash('TopicV2', 'Topic'));
      // The other kind is asked for this construct's id in the credentials account; the mock answers any request, so it is read back.
      expect(qs.commandCalls(DescribeTopicCommand)[0].args[0].input).toEqual({
        AwsAccountId: '123456789012',
        TopicId: 'ask-topic',
      });
    });

    it('refuses a Topic whose id names an existing TopicV2 the same way', async () => {
      const dir = copyFixture();
      addTopic(dir, 'Topic');
      bothAbsent();
      qs.on(DescribeTopicCommand).rejects(notFound());
      qs.on(DescribeTopicV2Command).resolves({ TopicId: 'ask-topic' });
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(dir, planFile), o)).toBe(2);
      expect(fs.existsSync(planFile)).toBe(false);
      expect(o.err.join('')).toContain(clash('Topic', 'TopicV2'));
      expect(qs.commandCalls(DescribeTopicV2Command)[0].args[0].input).toEqual({
        AwsAccountId: '123456789012',
        TopicId: 'ask-topic',
      });
    });

    it('refuses with exit 2, naming the check, a Topic whose second describe call is denied, and writes no plan: a failure of that call is never read as no TopicV2', async () => {
      const dir = copyFixture();
      addTopic(dir, 'Topic');
      bothAbsent();
      qs.on(DescribeTopicCommand).rejects(notFound());
      qs.on(DescribeTopicV2Command).rejects(
        new AccessDeniedException({ $metadata: { httpStatusCode: 401 }, message: 'not allowed' }),
      );
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(dir, planFile), o)).toBe(2);
      expect(o.err.join('')).toContain(
        'app/Ask: checking that no TopicV2 holds TopicId "ask-topic" failed at describe-topic-v2: AccessDeniedException: not allowed',
      );
      expect(fs.existsSync(planFile)).toBe(false);
      expect(qs.commandCalls(DescribeTopicV2Command)).toHaveLength(1);
    });

    it('plans the create when neither kind has the id, after one describe call of each kind and with no note', async () => {
      const dir = copyFixture();
      addTopic(dir, 'TopicV2');
      bothAbsent();
      qs.on(DescribeTopicV2Command).rejects(notFound());
      qs.on(DescribeTopicCommand).rejects(notFound());
      const result = await runPlan(
        { assembly: dir, out: path.join(outDir, 'dev.plan.json'), region: 'us-east-1' },
        io(),
      );
      expect(result.steps.map((s) => s.operation)).toContain('create-topic-v2');
      expect(qs.commandCalls(DescribeTopicV2Command)).toHaveLength(1);
      expect(qs.commandCalls(DescribeTopicCommand)).toHaveLength(1);
      expect(result).not.toHaveProperty('notes');
    });

    it("asks for the other kind only when the kind's own describe finds none, and prints the PublishOption note beside the update of an existing TopicV2, in the plan's notes and never in the plan file", async () => {
      const dir = copyFixture();
      addTopic(dir, 'TopicV2');
      bothAbsent();
      qs.on(DescribeTopicV2Command).resolves({ TopicId: 'ask-topic' });
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      const result = await runPlan({ assembly: dir, out: planFile, region: 'us-east-1' }, o);
      expect(qs.commandCalls(DescribeTopicCommand)).toHaveLength(0);
      expect(result.notes).toEqual({ 'app/Ask': note });
      const line =
        o.out
          .join('')
          .split('\n')
          .find((l) => l.startsWith('update-topic-v2  ')) ?? '';
      expect(line).toBe(`update-topic-v2  app/Ask  [${note}]`);
      const text = fs.readFileSync(planFile, 'utf8');
      expect(text).not.toContain('PublishOption'); // the note is for the reader of the run; the plan file is unchanged
      const onDisk = JSON.parse(text);
      expect(onDisk).not.toHaveProperty('notes');
      expect(onDisk.digest).toBe(result.digest);
    });
  });

  describe('the account of every request body', () => {
    it('refuses at plan a body whose literal AwsAccountId is not the credentials account, naming both, with no QuickSight call and no plan', async () => {
      const dir = copyFixture();
      editJson(path.join(dir, 'app%2FSales.cli-input.json'), (b) => {
        b.AwsAccountId = '111122223333';
      });
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(
        await runCli(['plan', '--assembly', dir, '--out', planFile, '--region', 'us-east-1'], o),
      ).toBe(2);
      expect(o.err.join('')).toMatch(
        /app%2FSales\.cli-input\.json: AwsAccountId is "111122223333"; the credentials account is 123456789012/,
      );
      expect(fs.existsSync(planFile)).toBe(false);
      expect(qs.calls()).toHaveLength(0);
    });

    it('refuses at plan a body with no AwsAccountId, naming the account it needs', async () => {
      const dir = copyFixture();
      editJson(path.join(dir, 'app%2FOrders.cli-input.json'), (b) => {
        delete b.AwsAccountId;
      });
      const o = io();
      expect(
        await runCli(
          [
            'plan',
            '--assembly',
            dir,
            '--out',
            path.join(outDir, 'dev.plan.json'),
            '--region',
            'us-east-1',
          ],
          o,
        ),
      ).toBe(2);
      expect(o.err.join('')).toMatch(
        /app%2FOrders\.cli-input\.json: carries no AwsAccountId; the credentials account is 123456789012/,
      );
      expect(qs.calls()).toHaveLength(0);
    });

    it("refuses at plan a permissions body that names another account, by the permissions file's name", async () => {
      const dir = copyFixture();
      editJson(path.join(dir, 'app%2FSales.permissions.cli-input.json'), (b) => {
        b.AwsAccountId = '111122223333';
      });
      const o = io();
      expect(
        await runCli(
          [
            'plan',
            '--assembly',
            dir,
            '--out',
            path.join(outDir, 'dev.plan.json'),
            '--region',
            'us-east-1',
          ],
          o,
        ),
      ).toBe(2);
      expect(o.err.join('')).toMatch(
        /app%2FSales\.permissions\.cli-input\.json: AwsAccountId is "111122223333"; the credentials account is 123456789012/,
      );
      expect(qs.calls()).toHaveLength(0);
    });
  });

  describe('an --out inside the --emit-inputs directory', () => {
    it('refuses it up front with exit 2, before any STS or QuickSight call, and leaves no plan and no directory', async () => {
      bothAbsent();
      const dir = copyFixture();
      const inputs = path.join(dir, 'inputs');
      const planFile = path.join(inputs, 'dev.plan.json');
      const o = io();
      expect(
        await runCli(
          [
            'plan',
            '--assembly',
            dir,
            '--out',
            planFile,
            '--emit-inputs',
            inputs,
            '--region',
            'us-east-1',
          ],
          o,
        ),
      ).toBe(2);
      expect(o.err.join('')).toMatch(
        /--out .*dev\.plan\.json is inside the --emit-inputs directory/,
      );
      expect(o.err.join('')).toContain('nothing written');
      expect(o.out.join('')).not.toContain('wrote ');
      expect(fs.existsSync(inputs)).toBe(false);
      expect(fs.existsSync(planFile)).toBe(false);
      expect(sts.calls()).toHaveLength(0);
      expect(qs.calls()).toHaveLength(0);
    });

    it('refuses it below an existing empty directory and a nested subdirectory of it, but not a sibling whose name starts with the same letters', async () => {
      bothAbsent();
      const dir = copyFixture();
      const inputs = path.join(dir, 'inputs');
      fs.mkdirSync(inputs);
      for (const planFile of [
        path.join(inputs, 'dev.plan.json'),
        path.join(inputs, 'deeper', 'dev.plan.json'),
      ]) {
        const o = io();
        expect(
          await runCli(
            [
              'plan',
              '--assembly',
              dir,
              '--out',
              planFile,
              '--emit-inputs',
              inputs,
              '--region',
              'us-east-1',
            ],
            o,
          ),
        ).toBe(2);
        expect(o.err.join('')).toContain('is inside the --emit-inputs directory');
        expect(fs.readdirSync(inputs)).toEqual([]);
      }
      const sibling = path.join(dir, 'inputs-elsewhere', 'dev.plan.json');
      expect(
        await runCli(
          [
            'plan',
            '--assembly',
            dir,
            '--out',
            sibling,
            '--emit-inputs',
            inputs,
            '--region',
            'us-east-1',
          ],
          io(),
        ),
      ).toBe(0);
      expect(fs.existsSync(sibling)).toBe(true);
    });

    it('refuses a directory spelled in another case on a case-insensitive platform, up front, and still admits it where the file system tells the two apart', async () => {
      bothAbsent();
      const dir = copyFixture();
      const inputs = path.join(dir, 'Inputs');
      const planFile = path.join(dir, 'inputs', 'dev.plan.json');
      const args = [
        'plan',
        '--assembly',
        dir,
        '--out',
        planFile,
        '--emit-inputs',
        inputs,
        '--region',
        'us-east-1',
      ];
      const original = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
      for (const platform of ['darwin', 'win32']) {
        Object.defineProperty(process, 'platform', { ...original, value: platform });
        try {
          const o = io();
          expect(await runCli(args, o)).toBe(2);
          expect(o.err.join('')).toContain('is inside the --emit-inputs directory');
        } finally {
          Object.defineProperty(process, 'platform', original);
        }
        expect(fs.existsSync(planFile)).toBe(false);
        expect(fs.existsSync(path.join(dir, 'inputs'))).toBe(false);
        expect(fs.existsSync(inputs)).toBe(false);
        expect(sts.calls()).toHaveLength(0);
      }
      expect(await runCli(args, io())).toBe(0); // linux: two different directories
    });

    it('refuses by name, before clearing anything, when the plan file directory and the inputs directory are one directory', () => {
      const dir = tmp('cfq-same-');
      const real = path.join(dir, 'real');
      fs.mkdirSync(real);
      fs.writeFileSync(path.join(real, 'notes.txt'), 'mine');
      const link = path.join(dir, 'link');
      fs.symlinkSync(real, link);
      const planFile = path.join(link, 'dev.plan.json');
      expect(() => refuseSameDirectory(planFile, real)).toThrow(
        `--out ${planFile} and the --emit-inputs directory ${real} are one directory; the plan file was written and the directory was not cleared; choose an --out outside it`,
      );
      const other = path.join(dir, 'other');
      fs.mkdirSync(other);
      expect(() => refuseSameDirectory(path.join(other, 'dev.plan.json'), real)).not.toThrow();
      expect(() => refuseSameDirectory(planFile, path.join(dir, 'not-yet-made'))).not.toThrow();
      expect(fs.readdirSync(real)).toEqual(['notes.txt']);
    });

    it('words the emit-inputs refusal of a directory that changed after the plan was written without claiming nothing was written', () => {
      const dir = copyFixture();
      const inputs = path.join(dir, 'inputs');
      fs.mkdirSync(inputs);
      fs.writeFileSync(path.join(inputs, 'notes.txt'), 'mine');
      const body = {
        version: 1 as const,
        account: '123456789012',
        region: 'us-east-1',
        assembly: dir,
        steps: [] as PlanStep[],
      };
      const plan: Plan = { ...body, digest: planDigest(body) };
      let message = '';
      try {
        emitInputs(plan, inputs);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/holds notes\.txt, which cfq plan did not write; move it away/);
      expect(message).not.toContain('nothing written');
      expect(message).toContain('nothing removed');
      expect(() => staleInputs(inputs)).toThrow(/\(nothing written, nothing removed\)/); // the up-front check still says both
    });
  });

  describe('request inputs the plan stage type-checks', () => {
    it('refuses a refresh schedule whose DataSetId is a number before any describe call', async () => {
      const dir = copyFixture();
      addRefreshSchedule(dir, 123);
      qs.on(DescribeDataSetCommand).rejects(notFound());
      qs.on(DescribeRefreshScheduleCommand).rejects(notFound());
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(
        await runCli(['plan', '--assembly', dir, '--out', planFile, '--region', 'us-east-1'], o),
      ).toBe(2);
      expect(o.err.join('')).toMatch(/RefreshSchedule input DataSetId must be a string/);
      expect(qs.commandCalls(DescribeRefreshScheduleCommand)).toHaveLength(0);
      expect(fs.existsSync(planFile)).toBe(false);
    });

    it('describes a refresh schedule whose DataSetId is a string', async () => {
      const dir = copyFixture();
      addRefreshSchedule(dir, 'orders-ds');
      bothAbsent();
      qs.on(DescribeRefreshScheduleCommand).rejects(notFound());
      expect(
        await runCli(
          [
            'plan',
            '--assembly',
            dir,
            '--out',
            path.join(outDir, 'dev.plan.json'),
            '--region',
            'us-east-1',
          ],
          io(),
        ),
      ).toBe(0);
      expect(qs.commandCalls(DescribeRefreshScheduleCommand)[0].args[0].input).toMatchObject({
        DataSetId: 'orders-ds',
        ScheduleId: 'nightly',
      });
    });
  });

  describe('a type that is not plannable', () => {
    // The service assigns a flow its FlowId, so cfq could not tell an existing flow from a new one, and a plan would create another
    // flow on every apply. The entry is refused by its type and by its construct path in the first stage, whatever its request
    // file holds: a hand-edited file that carries a FlowId does not get a flow into the plan.
    it.each([
      [
        'no FlowId',
        { AwsAccountId: '{{account}}', Name: 'Onboarding', FlowDefinition: { nodes: [] } },
      ],
      [
        'a FlowId',
        {
          AwsAccountId: '{{account}}',
          FlowId: 'a-flow-id',
          Name: 'Onboarding',
          FlowDefinition: { nodes: [] },
        },
      ],
    ])(
      'refuses a Flow entry whose request file holds %s, naming its construct path, before any QuickSight call, and writes no plan',
      async (_what, body) => {
        const dir = copyFixture();
        addFlow(dir, body);
        bothAbsent(); // a describe that was reached would answer "not found" and show as a call
        const planFile = path.join(outDir, 'dev.plan.json');
        const o = io();
        expect(
          await runCli(['plan', '--assembly', dir, '--out', planFile, '--region', 'us-east-1'], o),
        ).toBe(2);
        expect(o.err.join('')).toContain(
          'app/Onboarding: Flow is not planned or applied by cfq: the service assigns a flow its FlowId when CreateFlow answers',
        );
        expect(qs.calls()).toHaveLength(0);
        expect(fs.existsSync(planFile)).toBe(false);
      },
    );

    it('plans the entries of the same assembly without the flow, so the refusal is the flow and nothing else', async () => {
      const dir = copyFixture();
      bothAbsent();
      const planFile = path.join(outDir, 'dev.plan.json');
      expect(
        await runCli(['plan', '--assembly', dir, '--out', planFile, '--region', 'us-east-1'], io()),
      ).toBe(0);
      expect(fs.existsSync(planFile)).toBe(true);
    });
  });

  describe('datasets bindings are checked for every entry, referenced or not', () => {
    const withBinding = (dir: string, identifier: string, binding: Record<string, unknown>): void =>
      editJson(path.join(dir, 'manifest.json'), (m) => {
        m.resources[1].datasets[identifier] = binding;
      });
    const run = async (dir: string): Promise<{ code: number; err: string }> => {
      const o = io();
      const code = await runCli(
        [
          'plan',
          '--assembly',
          dir,
          '--out',
          path.join(outDir, 'dev.plan.json'),
          '--region',
          'us-east-1',
        ],
        o,
      );
      return { code, err: o.err.join('') };
    };

    it.each([
      [
        'a region other than the plan region',
        'arn:aws:quicksight:eu-west-1:123456789012:dataset/y',
        /app\/Sales datasets\["Extra"\]\.dataSetArn "arn:aws:quicksight:eu-west-1:123456789012:dataset\/y" names region eu-west-1; the plan region is us-east-1/,
      ],
      [
        'an account other than the credentials account',
        'arn:aws:quicksight:us-east-1:111122223333:dataset/y',
        /datasets\["Extra"\]\.dataSetArn .* names account 111122223333; the credentials account is 123456789012/,
      ],
      [
        'a partition other than the credentials partition',
        'arn:aws-cn:quicksight:us-east-1:123456789012:dataset/y',
        /datasets\["Extra"\]\.dataSetArn .* names partition aws-cn; the credentials partition is aws/,
      ],
      [
        'a string that is not a dataset ARN',
        'dataset/y',
        /datasets\["Extra"\]\.dataSetArn "dataset\/y" is not a QuickSight dataset ARN/,
      ],
    ])(
      'refuses an unreferenced dataSetArn binding naming %s, and writes nothing',
      async (_name, arn, expected) => {
        const dir = copyFixture();
        withBinding(dir, 'Extra', { dataSetArn: arn });
        const { code, err } = await run(dir);
        expect(code).toBe(2);
        expect(err).toMatch(expected);
        expect(qs.calls()).toHaveLength(0);
        expect(fs.existsSync(path.join(outDir, 'dev.plan.json'))).toBe(false);
      },
    );

    it('admits a dataSetArn binding in the plan identity, written with placeholders or without', async () => {
      bothAbsent();
      const dir = copyFixture();
      withBinding(dir, 'Plain', {
        dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/y',
      });
      withBinding(dir, 'Templated', {
        dataSetArn: 'arn:{{partition}}:quicksight:{{region}}:{{account}}:dataset/z',
      });
      expect((await run(dir)).code).toBe(0);
    });

    it('refuses an unreferenced binding that sets both of resourceId and dataSetArn, or neither', async () => {
      const both = copyFixture();
      withBinding(both, 'Both', {
        resourceId: 'orders-ds',
        dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/y',
      });
      const r1 = await run(both);
      expect(r1.code).toBe(2);
      expect(r1.err).toMatch(
        /app\/Sales datasets\["Both"\] must set exactly one of resourceId and dataSetArn/,
      );
      const neither = copyFixture();
      withBinding(neither, 'Neither', {});
      const r2 = await run(neither);
      expect(r2.code).toBe(2);
      expect(r2.err).toMatch(
        /app\/Sales datasets\["Neither"\] must set exactly one of resourceId and dataSetArn/,
      );
      expect(qs.calls()).toHaveLength(0);
    });
  });

  describe('a Space', () => {
    const planArgs = (dir: string, planFile: string): string[] => [
      'plan',
      '--assembly',
      dir,
      '--out',
      planFile,
      '--region',
      'us-east-1',
    ];
    // The arn of the data set as the synthesizer writes it for an app with no identity of its own: the plan fills the region and
    // the account. The knowledge base is written out.
    const placed = 'arn:aws:quicksight:{{region}}:{{account}}:dataset/orders-ds';
    const orders = 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders-ds';
    const docs = 'arn:aws:quicksight:us-east-1:123456789012:knowledgebase/docs';
    const declared = {
      Resources: [
        { ResourceArn: placed, ResourceType: 'DATA_SET' },
        { ResourceArn: docs, ResourceType: 'KNOWLEDGE_BASE' },
      ],
      Tags: [
        { Key: 'team', Value: 'bi' },
        { Key: 'stage', Value: 'prod' },
      ],
    };
    const add = (arn: string, type: string) => ({
      ResourceType: type,
      ResourceDetails: { resourceArn: arn },
    });
    const tagsNote =
      'cfq apply will not send the tags (team, stage): CreateSpace and UpdateSpace take none and TagResource lists no space, so only the template writes them';
    const ids = { AwsAccountId: '123456789012', SpaceId: 'hub' };
    /** The steps of the space in the plan file, in plan order. */
    const hubSteps = (planFile: string): Array<{ operation: string; input: unknown }> =>
      JSON.parse(fs.readFileSync(planFile, 'utf8')).steps.filter(
        (s: { constructPath: string }) => s.constructPath === 'app/Hub',
      );
    const operations = (planFile: string): string[] => hubSteps(planFile).map((s) => s.operation);

    beforeEach(() => {
      // The two resources of the fixture: the data set is new and the dashboard exists.
      qs.on(DescribeDataSetCommand).rejects(notFound());
      existingDashboard();
    });

    it('creates a new space, attaches its resources, then grants it, with the arns resolved and the tags said not to be sent', async () => {
      const dir = copyFixture();
      addSpace(dir, declared);
      qs.on(DescribeSpaceCommand).rejects(notFound());
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      const result = await runPlan({ assembly: dir, out: planFile, region: 'us-east-1' }, o);
      expect(operations(planFile)).toEqual([
        'create-space',
        'update-space-resources',
        'update-space-permissions',
      ]);
      const [create, attach, grant] = hubSteps(planFile);
      expect(create.input).toEqual({
        ...ids,
        Name: 'Hub',
        Description: 'Ask about sales',
      });
      expect(attach.input).toEqual({
        ...ids,
        AddResources: [add(orders, 'DATA_SET'), add(docs, 'KNOWLEDGE_BASE')],
      });
      expect(grant.input).toMatchObject(ids);
      // A space that does not exist is not asked what it holds.
      expect(qs.commandCalls(ListSpaceResourcesCommand)).toHaveLength(0);
      // The sentence is on the line of the space's first step and in the result's notes, and in neither the plan file nor its digest.
      const line =
        o.out
          .join('')
          .split('\n')
          .find((l) => l.startsWith('create-space  ')) ?? '';
      expect(line).toBe(`create-space  app/Hub  [${tagsNote}]`);
      expect(result.notes).toEqual({ 'app/Hub': tagsNote });
      expect(fs.readFileSync(planFile, 'utf8')).not.toContain('will not send');
    });

    it('adds to an existing space only the resources it lacks, reads what it holds once, and still says the tags are not sent', async () => {
      const dir = copyFixture();
      addSpace(dir, declared);
      qs.on(DescribeSpaceCommand).resolves({});
      qs.on(ListSpaceResourcesCommand).resolves({
        spaceId: 'hub',
        SpaceResources: [
          { ResourceType: 'KNOWLEDGE_BASE', ResourceDetails: { resourceArn: docs } },
        ],
      });
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(dir, planFile), o)).toBe(0);
      expect(operations(planFile)).toEqual([
        'update-space',
        'update-space-resources',
        'update-space-permissions',
      ]);
      expect(hubSteps(planFile)[1].input).toEqual({
        ...ids,
        AddResources: [add(orders, 'DATA_SET')],
      });
      expect(qs.commandCalls(ListSpaceResourcesCommand)).toHaveLength(1);
      expect(qs.commandCalls(ListSpaceResourcesCommand)[0].args[0].input).toEqual(ids);
      expect(o.out.join('')).toContain(`update-space  app/Hub  [${tagsNote}]`);
    });

    it('plans no resources step for a space that holds everything the template declares, and leaves alone what it holds beyond that', async () => {
      const dir = copyFixture();
      addSpace(dir, declared);
      qs.on(DescribeSpaceCommand).resolves({});
      qs.on(ListSpaceResourcesCommand).resolves({
        spaceId: 'hub',
        SpaceResources: [
          { ResourceType: 'DATA_SET', ResourceDetails: { resourceArn: orders } },
          { ResourceType: 'KNOWLEDGE_BASE', ResourceDetails: { resourceArn: docs } },
          {
            ResourceType: 'DASHBOARD',
            ResourceDetails: {
              resourceArn: 'arn:aws:quicksight:us-east-1:123456789012:dashboard/old',
            },
          },
        ],
      });
      const planFile = path.join(outDir, 'dev.plan.json');
      expect(await runCli(planArgs(dir, planFile), io())).toBe(0);
      // A resource the construct no longer lists stays: the plan adds and never removes.
      expect(operations(planFile)).toEqual(['update-space', 'update-space-permissions']);
    });

    it('does not read what a space holds when the template declares nothing to add, and says nothing of tags it does not have', async () => {
      const dir = copyFixture();
      addSpace(dir, { Resources: [], Tags: [] });
      qs.on(DescribeSpaceCommand).resolves({});
      const planFile = path.join(outDir, 'dev.plan.json');
      const result = await runPlan({ assembly: dir, out: planFile, region: 'us-east-1' }, io());
      expect(operations(planFile)).toEqual(['update-space', 'update-space-permissions']);
      expect(qs.commandCalls(ListSpaceResourcesCommand)).toHaveLength(0);
      expect(result).not.toHaveProperty('notes');
    });

    it('refuses with exit 2, naming the listing, a space whose resources the credentials may not list, and writes no plan', async () => {
      const dir = copyFixture();
      addSpace(dir, declared);
      qs.on(DescribeSpaceCommand).resolves({});
      qs.on(ListSpaceResourcesCommand).rejects(
        new AccessDeniedException({ $metadata: { httpStatusCode: 403 }, message: 'not allowed' }),
      );
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(dir, planFile), o)).toBe(2);
      expect(o.err.join('')).toMatch(
        /app\/Hub: list-space-resources failed: AccessDeniedException: not allowed/,
      );
      expect(fs.existsSync(planFile)).toBe(false);
    });

    it('refuses with exit 2, before any QuickSight call, a template whose Resources entry has no arn', async () => {
      const dir = copyFixture();
      addSpace(dir, { Resources: [{ ResourceType: 'DATA_SET' }] });
      const planFile = path.join(outDir, 'dev.plan.json');
      const o = io();
      expect(await runCli(planArgs(dir, planFile), o)).toBe(2);
      expect(o.err.join('')).toContain(
        'app%2FHub.template.json: Properties.Resources[0] must carry a string ResourceType and a string ResourceArn',
      );
      expect(fs.existsSync(planFile)).toBe(false);
      expect(qs.calls()).toHaveLength(0);
    });

    // readAssembly opens the template and requires only that it be a JSON object (readAssembly.ts:277-279), so a file that holds
    // no resource, two, or one that is not a space reaches the plan, which would read it as a space with nothing to attach and exit
    // 0 with no resources step.
    const hubTemplate = (resources: unknown) => ({
      Type: 'AWS::QuickSight::Space',
      Properties: { SpaceId: 'hub', Name: 'Hub', Resources: resources },
    });
    it.each([
      ['no resource', {}, 'expected one resource under Resources, found 0'],
      [
        'two resources, both attaching resources',
        {
          Hub: hubTemplate([{ ResourceArn: placed, ResourceType: 'DATA_SET' }]),
          Other: hubTemplate([{ ResourceArn: docs, ResourceType: 'KNOWLEDGE_BASE' }]),
        },
        'expected one resource under Resources, found 2',
      ],
      [
        'one resource of another type',
        { Hub: { Type: 'AWS::QuickSight::Topic', Properties: { SpaceId: 'hub', Name: 'Hub' } } },
        'the resource under Resources is not an AWS::QuickSight::Space: its Type is "AWS::QuickSight::Topic"',
      ],
    ])(
      'refuses with exit 2, before any QuickSight call, a template that holds %s, naming the file and what it holds, and writes no plan',
      async (_label, resources, tail) => {
        const dir = copyFixture();
        addSpace(dir, declared);
        fs.writeFileSync(
          path.join(dir, 'app%2FHub.template.json'),
          JSON.stringify({ Resources: resources }),
        );
        const planFile = path.join(outDir, 'dev.plan.json');
        const o = io();
        expect(await runCli(planArgs(dir, planFile), o)).toBe(2);
        expect(o.err.join('')).toContain(`app%2FHub.template.json: ${tail}`);
        expect(fs.existsSync(planFile)).toBe(false);
        expect(qs.calls()).toHaveLength(0);
      },
    );
  });

  describe('what the command says about its limits', () => {
    const planCommand = (): string => {
      const program = new Command();
      registerPlanCommand(program);
      return program.commands.find((c) => c.name() === 'plan')?.description() ?? '';
    };

    it('states that permissions are only granted and that every existing resource gets an update step, versioned types minting a version', () => {
      const text = planCommand();
      expect(text).toContain('grants permissions only');
      expect(text).toContain('revoke');
      expect(text).toContain('an update step on every plan');
      expect(text).toContain('new version');
    });

    it('states that a space gets its resources added and never removed, and none of its tags', () => {
      const text = planCommand();
      expect(text).toContain('adds the resources of a space only');
      expect(text).toContain('stays attached');
      expect(text).toContain('none of the tags of a space');
    });

    it('lists the command in the help overview with a one-line summary, and keeps the long text in the description', () => {
      const program = new Command();
      registerPlanCommand(program);
      const cmd = program.commands.find((c) => c.name() === 'plan');
      expect(cmd?.summary()).toBe('Describe resources and write an ordered create/update plan');
      expect(cmd?.summary()).not.toContain('\n');
      expect((cmd?.description() ?? '').length).toBeGreaterThan(300);
      expect(program.helpInformation()).toMatch(
        /plan \[options\]\s+Describe resources and write an ordered create\/update plan\n/,
      );
    });

    it('states the same limits in the README', () => {
      const readme = fs.readFileSync(path.join(__dirname, '..', '..', 'README.md'), 'utf8');
      expect(readme).toContain('grants permissions only');
      expect(readme).toContain('an update step on every plan');
      expect(readme).toContain('newest version');
    });
  });
});
