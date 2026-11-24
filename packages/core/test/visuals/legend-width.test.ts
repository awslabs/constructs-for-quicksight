// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { QsBarChart, QsComboChart, QsLineChart } from '../../src/visuals/charts';

const cost: FieldAgg = {
  column: 'cost',
  agg: 'SUM',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

const line = (legendWidth?: string) =>
  new QsLineChart({
    title: 'L',
    datasetId: 'DS',
    categoryColumn: 'date',
    values: [cost],
    sortBy: 'date',
    legendWidth,
  });
const bar = (legendWidth?: string) =>
  new QsBarChart({
    title: 'B',
    datasetId: 'DS',
    categoryColumn: 'brand',
    values: [cost],
    sortBy: 'cost',
    legendWidth,
  });
const combo = (legendWidth?: string) =>
  new QsComboChart({
    title: 'C',
    datasetId: 'DS',
    categoryColumn: 'date',
    barValues: [cost],
    lineValues: [{ ...cost, column: 'sales' }],
    sortBy: 'date',
    legendWidth,
  });

test.each([
  ['QsLineChart', line],
  ['QsBarChart', bar],
  ['QsComboChart', combo],
])('%s refuses a legendWidth that is not a pixel length and keeps one that is', (name, make) => {
  expect(() => make('120')).toThrow(
    new RegExp(`${name} '.': legendWidth '120' must be a string of pixels`),
  );
  expect(() => make('')).toThrow(/legendWidth '' must be a string of pixels/);
  expect(() => make('12em')).toThrow(/legendWidth '12em' must be a string of pixels/);
  expect(() => make('120px')).not.toThrow();
  expect(() => make(undefined)).not.toThrow();
});
