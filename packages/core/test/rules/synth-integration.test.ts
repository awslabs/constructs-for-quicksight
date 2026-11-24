// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Dashboard, DataSet, QuickSightApp, ResourceType } from '../../src/constructs';
import type { DataSetProps, Manifest } from '../../src/constructs';
import {
  DashboardVersionDefinition,
  DataSetImportMode,
  LayoutElementType,
  SimpleNumericalAggregationFunction,
} from '../../src/generated';
import { ValidationError } from '../../src/errors';
import { IRule, RuleEngine, RuleSeverity } from '../../src/rules';
import { CFQ_DATASET_002 } from '../../src/rules/dataset/CFQ-DATASET-002';
import { CFQ_DATASET_004 } from '../../src/rules/dataset/CFQ-DATASET-004';
import { CFQ_DATASET_008 } from '../../src/rules/dataset/CFQ-DATASET-008';
import { QsType } from '../../src/types';

const DATA_SOURCE_ARN = 'arn:aws:quicksight:us-east-1:123456789012:datasource/ds';
const NO_SCHEMA_WARNING =
  "no schema was supplied for dataset 'Orders'; its column references and field types were not checked";

const scratchDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-rules-'));

/** One sheet with one aggregated table on dataset Orders, in the generated struct's camelCase; `toDefinition()` renders the CloudFormation spelling the rules read. */
function salesDefinition(ordersArn: string, groupBy = 'Region'): DashboardVersionDefinition {
  const column = (columnName: string) => ({ dataSetIdentifier: 'Orders', columnName });
  return {
    dataSetIdentifierDeclarations: [{ identifier: 'Orders', dataSetArn: ordersArn }],
    sheets: [
      {
        sheetId: 'sheet-1',
        name: 'Sheet 1',
        visuals: [
          {
            tableVisual: {
              visualId: 'v1',
              chartConfiguration: {
                fieldWells: {
                  tableAggregatedFieldWells: {
                    groupBy: [
                      {
                        categoricalDimensionField: {
                          fieldId: 'Region.gb',
                          column: column(groupBy),
                        },
                      },
                    ],
                    values: [
                      {
                        numericalMeasureField: {
                          fieldId: 'Amount.val',
                          column: column('Amount'),
                          aggregationFunction: {
                            simpleNumericalAggregation: SimpleNumericalAggregationFunction.SUM,
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
        layouts: [
          {
            configuration: {
              gridLayout: {
                elements: [
                  {
                    elementId: 'v1',
                    elementType: LayoutElementType.VISUAL,
                    columnIndex: 0,
                    rowIndex: 0,
                    columnSpan: 36,
                    rowSpan: 6,
                  },
                ],
              },
            },
          },
        ],
      },
    ],
  };
}

// Canonical column order: no primary key, so the columns are sorted by name.
const ORDERS_TABLE = {
  name: 'orders',
  columns: [
    { name: 'Amount', qsType: QsType.DECIMAL },
    { name: 'Region', qsType: QsType.STRING },
  ],
};

function appWith(rules?: RuleEngine, groupBy = 'Region') {
  const app = new QuickSightApp({
    outdir: scratchDir(),
    awsAccountId: '123456789012',
    region: 'us-east-1',
    rules,
  });
  // The dashboard's dataset identifier is the declaration's, here the construct id 'Orders' by default. The stage-prefixed resourceId is deliberately different so the test proves the rules never read it.
  const orders = new DataSet(app, 'Orders', {
    resourceId: 'dev-orders',
    name: 'Orders',
    importMode: DataSetImportMode.SPICE,
    dataSourceArn: DATA_SOURCE_ARN,
    table: ORDERS_TABLE,
  });
  new Dashboard(app, 'Sales', {
    resourceId: 'sales',
    name: 'Sales',
    dataSets: [{ dataSet: orders }],
    definition: salesDefinition(orders.arn, groupBy),
  });
  return app;
}

/** A rule that records `pick(context)` for every Dashboard context and reports nothing. */
function dashboardSpy<T>(id: string, seen: T[], pick: (context: RuleContext) => T[]): IRule {
  return {
    id,
    severity: RuleSeverity.WARNING,
    summary: 't',
    check: (c) => {
      if (c.resourceType === ResourceType.DASHBOARD) seen.push(...pick(c));
      return [];
    },
  };
}

type RuleContext = Parameters<IRule['check']>[0];

describe('synth runs the rule engine', () => {
  test('a clean app synthesizes and its manifest entries carry empty findings', () => {
    const assembly = appWith().synth();
    expect(
      assembly.manifest.resources.every(
        (r) => Array.isArray(r.findings) && r.findings.length === 0,
      ),
    ).toBe(true);
  });

  test('an error finding throws ValidationError carrying the finding, one message line per finding', () => {
    const app = appWith(undefined, 'Nope');
    let err: ValidationError | undefined;
    try {
      app.synth();
    } catch (e) {
      err = e as ValidationError;
    }
    expect(err).toBeInstanceOf(ValidationError);
    expect(
      err!.findings.some((f) => f.ruleId === 'CFQ-DATASET-002' && f.path.includes('/ColumnName')),
    ).toBe(true);
    expect(err!.message.split('\n')[0]).toMatch(/^\d+ finding\(s\)$/);
    expect(err!.message).toContain('CFQ-DATASET-002 error /Sheets/0/');
  });

  test('a warning does not throw and lands in the manifest entry of its resource', () => {
    const warn: IRule = {
      id: 'CFQ-TEST-900',
      severity: RuleSeverity.WARNING,
      summary: 't',
      check: (c) =>
        c.resourceType === ResourceType.DASHBOARD
          ? [
              {
                ruleId: 'CFQ-TEST-900',
                severity: RuleSeverity.WARNING,
                path: '',
                message: 'advisory',
              },
            ]
          : [],
    };
    const assembly = appWith(new RuleEngine([warn])).synth();
    const entry = assembly.manifest.resources.find(
      (r) => r.resourceType === ResourceType.DASHBOARD,
    )!;
    expect(entry.findings).toEqual([
      { ruleId: 'CFQ-TEST-900', severity: RuleSeverity.WARNING, path: '', message: 'advisory' },
    ]);
    const written = JSON.parse(
      fs.readFileSync(path.join(assembly.directory, 'manifest.json'), 'utf8'),
    ) as Manifest;
    expect(
      written.resources.find((r) => r.resourceType === ResourceType.DASHBOARD)!.findings,
    ).toHaveLength(1);
  });

  test('a declaration naming no DataSet keeps its ${cfq:dataset:<identifier>} placeholder and CFQ-DATASET-004 fails the synth', () => {
    const app = new QuickSightApp({
      outdir: scratchDir(),
      awsAccountId: '123456789012',
      region: 'us-east-1',
    });
    // No dataSets entry, so nothing binds the identifier: a DataSet construct named Orders in this app would not bind it either, because no resolver infers a binding from a resourceId or a construct id.
    new Dashboard(app, 'Orphan', {
      resourceId: 'orphan',
      name: 'Orphan',
      definition: salesDefinition('${cfq:dataset:Orders}'),
    });
    let err: ValidationError | undefined;
    try {
      app.synth();
    } catch (e) {
      err = e as ValidationError;
    }
    expect(ValidationError.isValidationError(err)).toBe(true);
    expect(
      err!.findings.some(
        (f) =>
          f.ruleId === 'CFQ-DATASET-004' &&
          f.path.endsWith('/DataSetIdentifierDeclarations/0/DataSetArn'),
      ),
    ).toBe(true);
  });

  test('an env-agnostic app leaves an in-app placeholder for a later resolver, and CFQ-DATASET-004 does not fail the synth', () => {
    // No awsAccountId and no region: core cannot build a real arn and leaves ${cfq:dataset:Orders} in the definition.
    const app = new QuickSightApp({ outdir: scratchDir() });
    const orders = new DataSet(app, 'Orders', {
      resourceId: 'dev-orders',
      name: 'Orders',
      importMode: DataSetImportMode.SPICE,
      dataSourceArn: DATA_SOURCE_ARN,
      table: ORDERS_TABLE,
    });
    // The declaration binds identifier Orders (the construct id) to resourceId dev-orders.
    new Dashboard(app, 'Sales', {
      resourceId: 'sales',
      name: 'Sales',
      dataSets: [{ dataSet: orders }],
      definition: salesDefinition('${cfq:dataset:Orders}'),
    });
    // The standard engine runs; a flagged placeholder would have thrown ValidationError here.
    const assembly = app.synth();
    const entry = assembly.manifest.resources.find(
      (r) => r.resourceType === ResourceType.DASHBOARD,
    )!;
    expect(entry.findings.map((f) => f.ruleId)).not.toContain('CFQ-DATASET-004');
    // The placeholder is left in the written request for a later resolver.
    expect(fs.readFileSync(path.join(assembly.directory, entry.files.cliInput), 'utf8')).toContain(
      '${cfq:dataset:Orders}',
    );
  });

  test('the default engine is RuleEngine.standard()', () => {
    expect(new QuickSightApp().rules.rules.map((r) => r.id)).toEqual(
      RuleEngine.standard().rules.map((r) => r.id),
    );
  });

  test("the Dashboard context carries each declared dataset's columns, keyed by the declaration identifier and never by the DataSet resourceId", () => {
    const seen: string[] = [];
    const spy = dashboardSpy('CFQ-TEST-901', seen, (c) => Object.keys(c.datasetSchemas ?? {}));
    appWith(new RuleEngine([spy])).synth();
    expect(seen).toEqual(['Orders']);
  });

  test('a bound DataSet whose schemaForRules() is undefined is left out of datasetSchemas, and the column rules flag none of its references', () => {
    const seen: string[] = [];
    const spy = dashboardSpy('CFQ-TEST-903', seen, (c) => Object.keys(c.datasetSchemas ?? {}));
    const app = new QuickSightApp({
      outdir: scratchDir(),
      awsAccountId: '123456789012',
      region: 'us-east-1',
      rules: new RuleEngine([CFQ_DATASET_002, CFQ_DATASET_008, spy]),
    });
    // A raw physical table whose columns the construct cannot read (a saaSTable, the member DataSet does not read): the shape
    // whose schemaForRules() is undefined, never []. The dataset-side rules are deliberately not in this engine (they refuse a
    // SaaSTable body at synth for their own reason), so the DataSet itself yields no finding and the dashboard's context is
    // what is measured.
    const physicalTable = {
      saaSTable: {
        dataSourceArn: DATA_SOURCE_ARN,
        tablePath: [{ name: 'orders' }],
        inputColumns: [{ name: 'n', typeProp: 'INTEGER' }],
      },
    } as unknown as DataSetProps['physicalTable'];
    const raw = new DataSet(app, 'Orders', {
      resourceId: 'dev-orders',
      name: 'Orders',
      importMode: DataSetImportMode.SPICE,
      dataSourceArn: DATA_SOURCE_ARN,
      physicalTable,
    });
    // 'Nope' is no column of anything: against [] it would be a CFQ-DATASET-002 error, against an absent entry it is unknown.
    new Dashboard(app, 'Sales', {
      resourceId: 'sales',
      name: 'Sales',
      dataSets: [{ dataSet: raw }],
      definition: salesDefinition(raw.arn, 'Nope'),
    });
    // Must not throw: no column rule emits an ERROR for an identifier whose schema is unknown.
    const assembly = app.synth();
    // The bound identifier Orders is left out, not keyed to [].
    expect(seen).toEqual([]);
    const entry = assembly.manifest.resources.find(
      (r) => r.resourceType === ResourceType.DASHBOARD,
    )!;
    expect(entry.findings.filter((f) => f.ruleId === 'CFQ-DATASET-002')).toEqual([]);
    // No type or reference finding on any column of Orders.
    expect(entry.findings.filter((f) => f.path.endsWith('/ColumnName'))).toEqual([]);
    // The one fail-closed signal is the gap warning of CFQ-DATASET-008.
    expect(entry.findings.map((f) => f.message)).toEqual([NO_SCHEMA_WARNING]);
  });

  test('an external dataSetArn binding is left out of datasetSchemas but is in knownDatasetIdentifiers, so no column reference is an error and CFQ-DATASET-004 stays quiet', () => {
    const seen: Array<[string[], string[] | undefined]> = [];
    const spy = dashboardSpy<[string[], string[] | undefined]>('CFQ-TEST-904', seen, (c) => [
      [Object.keys(c.datasetSchemas ?? {}), c.knownDatasetIdentifiers],
    ]);
    const app = new QuickSightApp({
      outdir: scratchDir(),
      awsAccountId: '123456789012',
      region: 'us-east-1',
      rules: new RuleEngine([CFQ_DATASET_002, CFQ_DATASET_004, CFQ_DATASET_008, spy]),
    });
    // A real arn of a dataset outside this app: its columns are unknown.
    const external = 'arn:aws:quicksight:us-east-1:123456789012:dataset/external-orders';
    new Dashboard(app, 'Sales', {
      resourceId: 'sales',
      name: 'Sales',
      dataSets: [{ identifier: 'Orders', dataSetArn: external }],
      definition: salesDefinition(external, 'Anything'),
    });
    // Must not throw: against [] every column reference would be a CFQ-DATASET-002 error.
    const assembly = app.synth();
    // No key in datasetSchemas, one entry in the known list.
    expect(seen).toEqual([[[], ['Orders']]]);
    const entry = assembly.manifest.resources.find(
      (r) => r.resourceType === ResourceType.DASHBOARD,
    )!;
    // The gap warning of CFQ-DATASET-008 is the one signal; 002 and 004 emit nothing.
    expect(entry.findings.map((f) => f.message)).toEqual([NO_SCHEMA_WARNING]);
  });

  test("the synth context carries the live construct and the app, with resourceId equal to the construct's", () => {
    const seen: boolean[] = [];
    const spy: IRule = {
      id: 'CFQ-TEST-902',
      severity: RuleSeverity.WARNING,
      summary: 't',
      check: (c) => {
        seen.push(
          c.resource !== undefined &&
            c.app !== undefined &&
            c.resource.resourceId === c.resourceId &&
            c.resource.resourceType === c.resourceType,
        );
        return [];
      },
    };
    appWith(new RuleEngine([spy])).synth();
    expect(seen).toEqual([true, true]);
  });
});
