// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Importing a table: every input column enters the schema with its declared type, except BOOLEAN,
 * which enters as INTEGER: "Quick Sight accepts Boolean values by promoting them to integers"
 * (https://docs.aws.amazon.com/quicksight/latest/user/supported-data-types-and-values.html).
 * BIT, JSON and SEMISTRUCT have no public promotion rule and keep their declared type.
 */
import { ColumnSchema, QsType } from '../../../types';
import { SchemaState } from '../../schema-state';

export function importSchema(columns: ColumnSchema[], step: string): SchemaState {
  const state = new SchemaState();
  for (const c of columns) {
    state.add(
      {
        name: c.name,
        qsType: c.qsType === QsType.BOOLEAN ? QsType.INTEGER : c.qsType,
        origin: 'input',
      },
      step,
    );
  }
  return state;
}
