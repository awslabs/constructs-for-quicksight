// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DeleteDashboardCommand,
  DeleteDataSetCommand,
  DeleteDataSourceCommand,
  QuickSightClient,
} from '@aws-sdk/client-quicksight';
import { runApply } from '../../src/commands/apply';
import { runPlan } from '../../src/commands/plan';
import { runSynth } from '../../src/commands/synth';
import { silentIo } from '../../src/run';
import type { Io } from '../../src/run';
import { canonical } from '../helpers/canonical';

const ACCOUNT = process.env.CFQ_INTEGRATION_ACCOUNT;
const REGION = process.env.CFQ_INTEGRATION_REGION ?? 'us-east-1';
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
const IDS = { src: `cfq-it-${RUN}-src`, ds: `cfq-it-${RUN}-ds`, dash: `cfq-it-${RUN}-dash` };

const quiet: Io = {
  stdout: (s: string) => process.stdout.write(s),
  stderr: (s: string) => process.stderr.write(s),
  stdinIsTTY: false,
  prompt: async () => 'y',
};

/** The app under test, written as a file so the real `cfq synth` child-process path runs. */
function appSource(title: string): string {
  return `
import { QuickSightApp, DataSource, DataSet, Dashboard, generated } from '@cfq/core';
const app = new QuickSightApp();
const src = new DataSource(app, 'Src', {
  resourceId: '${IDS.src}',
  name: '${IDS.src}',
  typeProp: 'ATHENA',
  parameters: { athenaParameters: { workGroup: 'primary' } },
  tags: { 'cfq-integration': 'true' },
});
const ds = new DataSet(app, 'Ds', {
  resourceId: '${IDS.ds}',
  name: '${IDS.ds}',
  importMode: 'DIRECT_QUERY',
  dataSource: src,
  physicalTable: {
    customSql: {
      dataSourceArn: 'arn:aws:quicksight:{{region}}:{{account}}:datasource/${IDS.src}',
      name: 'one',
      sqlQuery: 'SELECT 1 AS one',
      columns: [{ name: 'one', typeProp: generated.InputColumnDataType.INTEGER }],
    },
  },
  tags: { 'cfq-integration': 'true' },
});
ds.node.addDependency(src);
const dash = new Dashboard(app, 'Dash', {
  resourceId: '${IDS.dash}',
  name: '${IDS.dash}',
  tags: { 'cfq-integration': 'true' },
  dataSets: [{ identifier: 'One', dataSet: ds }],
  definition: {
    sheets: [
      {
        sheetId: 's1',
        name: 'Sheet',
        visuals: [
          {
            kpiVisual: {
              visualId: 'k1',
              title: { visibility: 'VISIBLE', formatText: { plainText: '${title}' } },
              chartConfiguration: {
                fieldWells: {
                  values: [
                    {
                      numericalMeasureField: {
                        fieldId: 'one-sum',
                        column: { dataSetIdentifier: 'One', columnName: 'one' },
                        aggregationFunction: { simpleNumericalAggregation: 'SUM' },
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    ],
  } as unknown as generated.DashboardVersionDefinition,
});
dash.node.addDependency(ds);
app.synth();
`;
}

/**
 * Points the temporary directory's `node_modules` at the one that holds `ts-node`, `typescript` and
 * `@cfq/core`, wherever yarn hoisted them, so the child process the synth starts can load all three.
 */
function linkModules(dir: string): void {
  const modules = path.dirname(path.dirname(require.resolve('ts-node/package.json')));
  fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'dir');
}

const describeIf = ACCOUNT ? describe : describe.skip;

if (!ACCOUNT) {
  it('SKIP: CFQ_INTEGRATION_ACCOUNT is not set; the integration arm needs a sandbox account', () => {
    process.stdout.write(
      'SKIP integration arm: CFQ_INTEGRATION_ACCOUNT is not set (see tests/integration/README.md)\n',
    );
  });
}

it('the app under test synthesizes a data source, a data set and a dashboard bound by resource id', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-it-app-'));
  try {
    linkModules(dir);
    const entry = path.join(dir, 'app.ts');
    fs.writeFileSync(entry, appSource('x'));
    const err: string[] = [];
    const io: Io = { ...silentIo(), stderr: (s) => err.push(s) };
    const asm = await runSynth({ entry, outdir: path.join(dir, 'cfq.out') }, io).catch((e) => {
      throw new Error(`${(e as Error).message}\n${err.join('')}`);
    });
    expect(asm.resources.map((r) => r.entry.resourceType)).toEqual([
      'DataSource',
      'DataSet',
      'Dashboard',
    ]);
    expect(asm.resources[2].entry.datasets).toEqual({ One: { resourceId: IDS.ds } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

describeIf('cfq against a sandbox account', () => {
  jest.setTimeout(20 * 60 * 1000);
  const client = new QuickSightClient({ region: REGION });
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-it-'));
    linkModules(dir);
  });

  afterAll(async () => {
    // The test deletes what it made; cfq itself never does. Each delete is attempted even if an earlier one fails.
    const attempts: Array<() => Promise<unknown>> = [
      () =>
        client.send(new DeleteDashboardCommand({ AwsAccountId: ACCOUNT!, DashboardId: IDS.dash })),
      () => client.send(new DeleteDataSetCommand({ AwsAccountId: ACCOUNT!, DataSetId: IDS.ds })),
      () =>
        client.send(new DeleteDataSourceCommand({ AwsAccountId: ACCOUNT!, DataSourceId: IDS.src })),
    ];
    for (const a of attempts) {
      try {
        await a();
      } catch (e) {
        process.stderr.write(`cleanup: ${(e as Error).name}: ${(e as Error).message}\n`);
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function synthPlanApply(title: string, tag: string) {
    const entry = path.join(dir, `app-${tag}.ts`);
    fs.writeFileSync(entry, appSource(title));
    const outdir = path.join(dir, `cfq.out-${tag}`);
    await runSynth({ entry, outdir }, quiet);
    const planFile = path.join(outdir, 'cfq.plan.json'); // the default out, spelled so the result path is known
    const plan = await runPlan({ assembly: outdir, region: REGION }, quiet);
    const result = await runApply({ plan: planFile, yes: true }, quiet);
    return { plan, result };
  }

  it('creates, then updates and publishes, and records the observed statuses', async () => {
    const first = await synthPlanApply('First title', 'create');
    expect(first.plan.steps.map((s) => s.operation)).toEqual([
      'create-data-source',
      'create-data-set',
      'create-dashboard',
    ]);
    expect(first.result.outcome).toBe('succeeded');
    const created = first.result.steps[2];
    expect(created.finalStatus).toBe('CREATION_SUCCESSFUL');
    expect(created.versionNumber).toBe(1);

    const second = await synthPlanApply('Second title', 'update');
    expect(second.plan.steps.map((s) => s.operation)).toEqual([
      'update-data-source',
      'update-data-set',
      'update-dashboard',
      'update-dashboard-published-version',
    ]);
    expect(second.result.outcome).toBe('succeeded');
    const updated = second.result.steps[2];
    expect(updated.versionNumber).toBe(2);
    expect(['CREATION_SUCCESSFUL', 'UPDATE_SUCCESSFUL']).toContain(updated.finalStatus);
    process.stdout.write(
      `OBSERVED update-dashboard version ${updated.versionNumber} status ${updated.finalStatus} in ${REGION} on ${new Date().toISOString().slice(0, 10)}\n`,
    );

    // the plan's inlined bodies resolved the placeholders to the sandbox account, and the dataset placeholder to the dataset's ARN
    const body = second.plan.steps[2].input as Record<string, unknown>;
    const definition = body.Definition as {
      DataSetIdentifierDeclarations: Array<{ DataSetArn: string }>;
      Sheets: Array<{ Visuals: Array<{ KPIVisual: { Title: { FormatText: unknown } } }> }>;
    };
    expect(body.AwsAccountId).toBe(ACCOUNT);
    expect(definition.DataSetIdentifierDeclarations[0].DataSetArn).toMatch(
      new RegExp(`^arn:[^:]+:quicksight:${REGION}:${ACCOUNT}:dataset/${IDS.ds}$`),
    );
    expect(canonical(definition.Sheets[0].Visuals[0].KPIVisual.Title.FormatText)).toBe(
      canonical({ PlainText: 'Second title' }),
    );
  });

  it('a third plan over unchanged source is update-only and apply is idempotent', async () => {
    const third = await synthPlanApply('Second title', 'again');
    expect(third.plan.steps.every((s) => s.operation.startsWith('update-'))).toBe(true);
    expect(third.result.outcome).toBe('succeeded');
  });
});
