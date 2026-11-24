// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  Dashboard,
  Expressions,
  Field,
  Fn,
  FormulaFile,
  FunctionCatalog,
  QuickSightApp,
  QuickSightResource,
  generated,
} from '@cfq/core';

// The one dashboard every language smoke builds: two sheets, a KPI, a table, a parameter and a
// calculated field. Change it here first, then in the other four programs, then regenerate
// expected/definition.json with the seed-golden script. The generated structs and enums live under
// the jsii submodule `generated`; the hand-written classes (Dashboard, Fn, Field, Expressions,
// QuickSightApp, FormulaFile, FunctionCatalog) are at the root.
const DATASET = 'sales';
// The one formula file name every smoke matches against FormulaFile.PATTERN.
const FORMULA_FILE_NAME = 'sales-0123456789ab.json';
// The one error every smoke provokes; its message is the detail alone.
const MISSING_FUNCTION = 'nosuchfunction';
const EXPECTED_DETAIL = `Function '${MISSING_FUNCTION}' is not supported`;
const DATASET_ARN = 'arn:aws:quicksight:us-east-1:123456789012:dataset/sales';
const sum = { simpleNumericalAggregation: generated.SimpleNumericalAggregationFunction.SUM };

// Built with the catalog builder, rendered, parsed back through the static parser and rendered again:
// the parse reaches Expressions.parse in every target and must give back the same text.
export const BUILT_TOTAL_AMOUNT = Fn.sum(new Field('amount')).render();
export const TOTAL_AMOUNT = Expressions.parse(BUILT_TOTAL_AMOUNT).render();

/** The round trip is asserted, not described: a parser that re-renders differently fails the smoke by name. */
function checkRoundTrip(): void {
  if (TOTAL_AMOUNT !== BUILT_TOTAL_AMOUNT) {
    throw new Error(
      `Expressions.parse round trip changed the text: built ${JSON.stringify(BUILT_TOTAL_AMOUNT)}, parsed and rendered ${JSON.stringify(TOTAL_AMOUNT)}`,
    );
  }
}

export function definition(): generated.DashboardVersionDefinition {
  return {
    dataSetIdentifierDeclarations: [{ identifier: DATASET, dataSetArn: DATASET_ARN }],
    parameterDeclarations: [
      {
        stringParameterDeclaration: {
          name: 'Region',
          parameterValueType: generated.ParameterValueType.SINGLE_VALUED,
          defaultValues: { staticValues: ['ALL'] },
        },
      },
    ],
    calculatedFields: [
      { dataSetIdentifier: DATASET, name: 'TotalAmount', expression: TOTAL_AMOUNT },
    ],
    sheets: [
      {
        sheetId: 'overview',
        name: 'Overview',
        visuals: [
          {
            kpiVisual: {
              visualId: 'kpi-total',
              chartConfiguration: {
                fieldWells: {
                  values: [
                    {
                      numericalMeasureField: {
                        fieldId: 'kpi-total-amount',
                        column: { dataSetIdentifier: DATASET, columnName: 'amount' },
                        aggregationFunction: sum,
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
      {
        sheetId: 'detail',
        // A ligature and an emoji in the NAME (the column names stay ASCII): the comparator asserts every language writes
        // them raw, the wire-form rule applied to the smoke outputs.
        name: 'Detail ﬁll 📦',
        visuals: [
          {
            tableVisual: {
              visualId: 'table-by-region',
              chartConfiguration: {
                fieldWells: {
                  tableAggregatedFieldWells: {
                    groupBy: [
                      {
                        categoricalDimensionField: {
                          fieldId: 'table-region',
                          column: { dataSetIdentifier: DATASET, columnName: 'region' },
                        },
                      },
                    ],
                    values: [
                      {
                        numericalMeasureField: {
                          fieldId: 'table-amount',
                          column: { dataSetIdentifier: DATASET, columnName: 'amount' },
                          aggregationFunction: sum,
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
      },
    ],
  };
}

/** FormulaFile.PATTERN is a regex source string; this engine (and the four others) must accept it and match the one name. */
function checkFormulaPattern(): void {
  if (!new RegExp(FormulaFile.PATTERN).test(FORMULA_FILE_NAME)) {
    throw new Error(
      `FormulaFile.PATTERN ${FormulaFile.PATTERN} did not match ${FORMULA_FILE_NAME}`,
    );
  }
}

/** The brand test: true for a constructed resource, false for a plain object; the other four programs ask the same two questions. */
function checkBrand(resource: unknown): void {
  if (QuickSightResource.isQuickSightResource(resource) !== true) {
    throw new Error('QuickSightResource.isQuickSightResource(dashboard) was not true');
  }
  if (QuickSightResource.isQuickSightResource({}) !== false) {
    throw new Error('QuickSightResource.isQuickSightResource({}) was not false');
  }
}

/** Provokes UnknownFunctionError, asserts the detail text, records what this runtime exposed of the class name. */
function readErrorName(): { [key: string]: unknown } {
  try {
    FunctionCatalog.spec(MISSING_FUNCTION);
  } catch (e) {
    const err = e as Error;
    if (!err.message.includes(EXPECTED_DETAIL)) {
      throw new Error(
        `expected the detail ${JSON.stringify(EXPECTED_DETAIL)} in ${JSON.stringify(err.message)}`,
      );
    }
    // TypeScript is the one language where `name` is read directly; the other four record what their jsii runtime shows.
    return {
      language: 'typescript',
      exceptionType: err.name,
      message: err.message,
      detailMatched: true,
      nameSurfaced: `${err.name} ${err.message}`.includes('UnknownFunctionError'),
    };
  }
  throw new Error(`FunctionCatalog.spec(${JSON.stringify(MISSING_FUNCTION)}) did not throw`);
}

export interface SmokeResult {
  /** The serialized definition `Dashboard.toDefinition()` returns (the API spelling, written as definition.json). */
  readonly definition: { [key: string]: unknown };
  readonly errorName: { [key: string]: unknown };
}

/**
 * Every check, then the two outputs, with nothing written: a failed check leaves no definition.json behind, so
 * seed-golden can never seed from a run that did not pass.
 */
export function produce(): SmokeResult {
  checkRoundTrip();
  checkFormulaPattern();
  const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
  const dashboard = new Dashboard(app, 'Smoke', {
    resourceId: 'cfq-smoke',
    name: 'cfq smoke',
    definition: definition(),
  });
  checkBrand(dashboard);
  const errorName = readErrorName();
  return { definition: dashboard.toDefinition(), errorName };
}

/** The second output beside a definition.json. */
export function errorNamePath(outPath: string): string {
  return join(dirname(outPath), 'error-name.json');
}

/**
 * Removes what an earlier run left at the two output paths, then produces and writes. A run that fails leaves no
 * output at all, not even a previous run's: the files on disk after main() are this run's or none.
 */
export function main(outPath: string): void {
  // nosemgrep: fs-remove-or-write-non-literal-path -- the smoke program's own output path, given on its command line
  rmSync(outPath, { force: true });
  // nosemgrep: fs-remove-or-write-non-literal-path -- the smoke program's own output path, given on its command line
  rmSync(errorNamePath(outPath), { force: true });
  const result = produce();
  mkdirSync(dirname(outPath), { recursive: true });
  // nosemgrep: fs-remove-or-write-non-literal-path -- the smoke program's own output path, given on its command line
  writeFileSync(outPath, JSON.stringify(result.definition, null, 2) + '\n');
  // nosemgrep: fs-remove-or-write-non-literal-path -- the smoke program's own output path, given on its command line
  writeFileSync(errorNamePath(outPath), JSON.stringify(result.errorName, null, 2) + '\n');
}

if (require.main === module) {
  // A relative path is placed under the smoke directory (this file's parent), whatever the caller's working directory.
  const given = process.argv[2] ?? join('out', 'typescript', 'definition.json');
  main(isAbsolute(given) ? given : resolve(__dirname, '..', given));
}
