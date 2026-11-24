// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '@cfq/core';
import type { ColumnSchema, TableSchema } from '@cfq/core';

/**
 * A one-sheet dashboard definition in the API's JSON form. Small on purpose: the tests pin the
 * wrapper, not the rules.
 * The DataSetArn is a real (documentation-account) ARN, not the `${cfq:dataset:<identifier>}`
 * placeholder a synthesized definition carries before resolution: a detached definition handed to
 * validate_definition is what a user would deploy. A placeholder here would be a CFQ-DATASET-004
 * finding only if its identifier (the DataSetDeclaration.identifier, bound through the entry's
 * datasets map) were not a key of the datasetSchemas the call supplies; a resolvable placeholder
 * is not a finding. The Identifier below is the console's own, which an imported dashboard keeps.
 */
export const smallDashboardDefinition: { [key: string]: unknown } = {
  DataSetIdentifierDeclarations: [
    { Identifier: 'sales', DataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/sales' },
  ],
  Sheets: [{ SheetId: 'sheet-1', Name: 'Overview', Visuals: [] }],
};

export const salesSchema: ColumnSchema[] = [
  { name: 'sales', qsType: QsType.DECIMAL },
  { name: 'region', qsType: QsType.STRING },
  { name: 'order_date', qsType: QsType.DATETIME },
];

export const ordersTable: TableSchema = {
  name: 'orders',
  columns: salesSchema,
  primaryKey: ['order_date', 'region'],
  provenance: { adapter: 'test', source: 'fixtures.ts' },
};

/**
 * DataPrep v2 as the public API spells it: a LogicalTableMap value (PascalCase, keyed by logical
 * table id) whose one table keeps two columns and renames one. This is what DataPrepV2.fromJson
 * takes.
 */
export const v2LogicalTableMap: { [key: string]: unknown } = {
  orders: {
    Alias: 'orders',
    Source: { PhysicalTableId: 'orders' },
    DataTransforms: [
      { ProjectOperation: { ProjectedColumns: ['sales', 'region'] } },
      { RenameColumnOperation: { ColumnName: 'region', NewColumnName: 'market' } },
    ],
  },
};

/**
 * The simulate_dataprep `chain`: `version`, the string value of DataPrepVersion.V2, and the public
 * API JSON under `json`.
 */
export const v2Chain = { version: 'v2' as const, json: v2LogicalTableMap };
