// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_DATASET_003 } from '../../src/rules/dataset/CFQ-DATASET-003';
import { ColumnSchema, QsType } from '../../src/types';
import { ORDERS, SHIPMENTS, ctx, dashboard } from './fixtures';

const run = (fields: Array<{ name: string; dataset: string; expression: string }>) =>
  CFQ_DATASET_003.check(
    ctx(dashboard({ datasets: ['Orders', 'Shipments'], calculatedFields: fields }), {
      datasetSchemas: { Orders: ORDERS, Shipments: SHIPMENTS },
    }),
  );

describe('CFQ-DATASET-003 calculated field references resolve against their own dataset', () => {
  test('must-flag: a field on Orders reading {Start Date}', () => {
    const f = run([
      { name: 'Days', dataset: 'Orders', expression: 'dateDiff({Order Date}, {Start Date})' },
    ]);
    expect(f).toEqual([
      expect.objectContaining({
        path: '/CalculatedFields/0/Expression',
        message:
          "calculated field 'Days' of dataset 'Orders' reads {Start Date}, which is not a column or calculated field of that dataset",
      }),
    ]);
  });

  test('must-flag: a field reading another field by a name that is not its Name', () => {
    const f = run([
      { name: 'Total', dataset: 'Orders', expression: 'sum({Amount})' },
      { name: 'Doubled', dataset: 'Orders', expression: '{total} * 2' },
    ]);
    expect(f[0].message).toContain('{total}');
  });

  test('must-flag: a field on Orders reading a field bound to Shipments', () => {
    expect(
      run([
        { name: 'Shipped', dataset: 'Shipments', expression: 'sum({Units})' },
        { name: 'Ratio', dataset: 'Orders', expression: '{Shipped} / sum({Amount})' },
      ]),
    ).toHaveLength(1);
  });

  test('two reads of one missing name are one finding', () => {
    expect(
      run([{ name: 'Days', dataset: 'Orders', expression: '{Start Date} + {Start Date}' }]),
    ).toHaveLength(1);
  });

  test("must-not-flag: a field reading its dataset's columns and a sibling field by Name", () => {
    expect(
      run([
        { name: 'Total', dataset: 'Orders', expression: 'sum({Amount})' },
        { name: 'Doubled', dataset: 'Orders', expression: '{Total} * 2' },
      ]),
    ).toEqual([]);
  });

  test('must-not-flag: references inside literals and ${parameters} are not columns', () => {
    expect(
      run([
        {
          name: 'Label',
          dataset: 'Orders',
          expression: "concat({Region}, ' {not a column} ', ${Suffix})",
        },
      ]),
    ).toEqual([]);
  });

  test('must-not-flag: unknown schema is not reported here', () => {
    expect(
      CFQ_DATASET_003.check(
        ctx(
          dashboard({
            calculatedFields: [{ name: 'X', dataset: 'Orders', expression: '{Whatever}' }],
          }),
        ),
      ),
    ).toEqual([]);
  });

  test('a name and a reference over 200 characters are cut (a calculated field cannot sit under Credentials)', () => {
    const longName = 'x'.repeat(300);
    const longRef = 'y'.repeat(300);
    const f = run([{ name: longName, dataset: 'Orders', expression: `{${longRef}}` }]);
    expect(f).toHaveLength(1);
    expect(f[0].message).not.toContain('x'.repeat(201));
    expect(f[0].message).not.toContain('y'.repeat(201));
    expect(f[0].message).toMatch(
      /^calculated field 'x+\.\.\.' of dataset 'Orders' reads \{y+\.\.\.\}/,
    );
  });
});

describe('CFQ-DATASET-003 writes an unknown name the way the expression grammar does', () => {
  // This library writes the field a}b as {a\}b} and the field Dept\ as {Dept\\}; a backslash before any
  // other character is written as it is.
  const missing = (expression: string, schema: ColumnSchema[] = ORDERS) =>
    CFQ_DATASET_003.check(
      ctx(dashboard({ calculatedFields: [{ name: 'F', dataset: 'Orders', expression }] }), {
        datasetSchemas: { Orders: schema },
      }),
    ).map((x) => x.message);
  const reads = (written: string) =>
    `calculated field 'F' of dataset 'Orders' reads ${written}, which is not a column or calculated field of that dataset`;
  const decoded: ColumnSchema[] = [
    ...ORDERS,
    { name: 'a}b', qsType: QsType.STRING },
    { name: 'Dept\\', qsType: QsType.STRING },
  ];
  test('must-flag: a name holding a closing brace, and a name ending in a backslash, are written with their escapes', () => {
    expect(missing('{a\\}b} + 1')).toEqual([reads('{a\\}b}')]);
    expect(missing('{Dept\\\\} + 1')).toEqual([reads('{Dept\\\\}')]);
  });
  test('must-flag: a backslash before any other character is written as it is', () => {
    expect(missing('{a\\b} + 1')).toEqual([reads('{a\\b}')]);
  });
  test('must-not-flag: the columns a}b and Dept\\ are found by the decoded names of {a\\}b} and {Dept\\\\}', () => {
    // A reader that kept the text between the braces as written would look for a\}b and Dept\\, which the dataset does not hold.
    expect(missing('concat({a\\}b}, {Dept\\\\})', decoded)).toEqual([]);
  });
  test('must-flag: beside a name the dataset holds, a decoded name it lacks is the one finding, written escaped', () => {
    expect(missing('concat({a\\}b}, {a\\}c})', decoded)).toEqual([reads('{a\\}c}')]);
  });
});
