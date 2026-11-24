// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaJson } from '../src';
import { SENTINEL, graph } from './fixtures/graph';

describe('FormulaJson.bareCron', () => {
  test.each([
    ['cron(0 6 * * ? *)', '0 6 * * ? *'],
    ['0 6 * * ? *', '0 6 * * ? *'],
    ['  cron( 30 23 * * ? * ) ', '30 23 * * ? *'],
    ['rate(1 day)', undefined],
    ['cron(0/15 6 * * ? *)', undefined],
    ['', undefined],
    ['cron(a b * * ? *)', undefined],
  ])('%j -> %j', (expression, expected) => {
    expect(FormulaJson.bareCron(expression)).toBe(expected);
  });
});

describe('FormulaJson.fromSheet (tree mode)', () => {
  const tree = FormulaJson.fromSheet(graph, 'sales', 'Sales data dictionary');

  test("has the title and one group per dataset of the dashboard, sorted by name, then the dashboard's own group", () => {
    expect(tree.t).toBe('Sales data dictionary');
    expect(tree.groups.map((group) => group.title)).toEqual([
      'Orders',
      'Returns',
      'Dashboard: Sales',
    ]);
    expect(FormulaJson.fromSheet(graph, 'sales').t).toBeUndefined();
  });

  test("a dataset group splits its columns by kind with the page's short keys and Dim/Meas roles", () => {
    const orders = tree.groups[0];
    expect(Object.keys(orders.kinds)).toEqual(['base', 'joined', 'calc']);
    expect(orders.kinds.base).toEqual([
      { n: 'Order Id', t: 'STRING', r: 'Dim', d: `${SENTINEL} order id` },
      { n: 'Order Date', t: 'DATETIME', r: 'Dim', d: '' },
      { n: 'Units', t: 'INTEGER', r: 'Meas', d: '' },
    ]);
    expect(orders.kinds.joined).toEqual([
      { n: 'Product Name', t: 'STRING', r: 'Dim', d: 'from products' },
    ]);
    expect(orders.kinds.calc).toEqual([
      { n: 'Net Units', t: 'Calc', r: 'Meas', l: `\\text{${SENTINEL}} - 1` },
    ]);
  });

  test("a calculated column shows latex when the body has it, else the body's d (core merged description or expression into it)", () => {
    const only = (column: { d: string; l?: string }) =>
      FormulaJson.fromSheet(
        {
          ...graph,
          d: [{ ...graph.d[2], cols: [{ n: 'c', t: 'Calc', r: 'MEASURE', ...column }] }],
        },
        'ops',
      ).groups[0].kinds.calc![0];
    expect(only({ d: 'd', l: 'l' })).toEqual({ n: 'c', t: 'Calc', r: 'Meas', l: 'l' });
    expect(only({ d: 'e' })).toEqual({ n: 'c', t: 'Calc', r: 'Meas', d: 'e' });
    expect(only({ d: '' })).toEqual({ n: 'c', t: 'Calc', r: 'Meas', d: '' });
  });

  test('a joined column is told by its (joined) prefix, which the tree drops because it has a joined group', () => {
    const joined = FormulaJson.fromSheet(
      {
        ...graph,
        d: [
          {
            ...graph.d[2],
            cols: [{ n: 'j', t: 'STRING', r: 'DIMENSION', d: '(joined) from x' }],
          },
        ],
      },
      'ops',
    ).groups[0];
    expect(joined.kinds).toEqual({ joined: [{ n: 'j', t: 'STRING', r: 'Dim', d: 'from x' }] });
    expect(joined.meta).toBe('0 base, 1 joined');
  });

  test('meta counts base, joined, calc and filters, omitting zero counts except base', () => {
    expect(tree.groups[0].meta).toBe('3 base, 1 joined, 1 calc, 1 filters');
    expect(tree.groups[1].meta).toBe('2 base');
  });

  test('a cadence gives the label and, only when the page can parse its cron, the bare fields', () => {
    expect(tree.groups[0]).toMatchObject({ schedule: 'Daily at 06:00 UTC', cron: '0 6 * * ? *' });
    expect(tree.groups[1].schedule).toBe('Every 1 day');
    expect(tree.groups[1]).not.toHaveProperty('cron');
    expect(FormulaJson.fromSheet(graph, 'ops').groups[0]).not.toHaveProperty('schedule');
  });

  test("the dashboard group carries its formulas as dcalc, always Meas, typed Calc when the body's t is empty, with latex where given", () => {
    expect(tree.groups[2]).toEqual({
      title: 'Dashboard: Sales',
      meta: '2 calc fields',
      kinds: {
        dcalc: [
          { n: 'Return Rate', t: 'Calc', r: 'Meas', l: `\\frac{${SENTINEL}}{x}` },
          { n: 'Net Revenue', t: 'Calc', r: 'Meas', l: 'a - b' },
        ],
      },
    });
  });

  test('a dashboard without formulas gets no dashboard group', () => {
    expect(FormulaJson.fromSheet(graph, 'ops').groups.map((group) => group.title)).toEqual([
      'inventory',
    ]);
  });

  test('an unknown dashboard is refused', () => {
    expect(() => FormulaJson.fromSheet(graph, 'nope')).toThrow(
      /dashboard "nope" is not in the graph/,
    );
  });
});

describe('FormulaJson.pipeline (pipeline mode)', () => {
  const pipeline = FormulaJson.pipeline(graph, 'sales');

  test('has the four keys the page reads and dispatches on dashboards', () => {
    expect(Object.keys(pipeline).sort()).toEqual(['cadences', 'd', 'dashboards', 'topics']);
  });

  test('each dataset entry carries its name, title and steps plus its cols, with the step layers as the body spells them', () => {
    expect(pipeline.d.map((dataset) => Object.keys(dataset).sort())).toEqual([
      ['cols', 'dashboard', 'flt', 'name', 'steps', 'title'],
      ['cols', 'dashboard', 'name', 'steps', 'title'],
    ]);
    expect(pipeline.d[0].steps).toEqual(graph.d[0].steps);
    expect(pipeline.d[0].steps[0].layer).toBe('source');
    expect(pipeline.d[0]).toMatchObject({
      name: 'orders',
      title: 'Orders',
      dashboard: 'sales',
      flt: 1,
    });
  });

  test("cols pass through in the page's dictionary encoding: raw roles, a joined column's (joined) prefix, calculated columns typed Calc", () => {
    expect(pipeline.d[0].cols).toEqual([
      { n: 'Order Id', t: 'STRING', r: 'DIMENSION', d: `${SENTINEL} order id` },
      { n: 'Order Date', t: 'DATETIME', r: 'DIMENSION', d: '' },
      { n: 'Units', t: 'INTEGER', r: 'MEASURE', d: '' },
      { n: 'Product Name', t: 'STRING', r: 'DIMENSION', d: '(joined) from products' },
      {
        n: 'Net Units',
        t: 'Calc',
        r: 'MEASURE',
        d: '{Units} - 1',
        l: `\\text{${SENTINEL}} - 1`,
      },
    ]);
    expect(pipeline.d[0].cols).not.toBe(graph.d[0].cols);
  });

  test('only the requested dashboard is carried, with its sheets and formulas as the body spells them', () => {
    expect(pipeline.dashboards).toEqual([
      {
        name: 'Sales',
        id: 'sales',
        sheets: ['Overview', 'Detail'],
        formulas: [
          { n: 'Return Rate', t: 'Calc', l: `\\frac{${SENTINEL}}{x}` },
          { n: 'Net Revenue', t: '', l: 'a - b' },
        ],
      },
    ]);
    expect(FormulaJson.pipeline(graph, 'ops').dashboards.map((dashboard) => dashboard.id)).toEqual([
      'ops',
    ]);
  });

  test('topics carry name and datasets only; cadences carry the dataset title and schedule label only, never the cron the body may hold', () => {
    expect(pipeline.topics).toEqual([{ name: 'Sales Q&A', datasets: ['orders'] }]);
    expect(graph.cadences[0]).toHaveProperty('cron');
    expect(pipeline.cadences).toEqual([
      { n: 'Orders', s: 'Daily at 06:00 UTC' },
      { n: 'Returns', s: 'Every 1 day' },
    ]);
    expect(JSON.stringify(pipeline)).not.toMatch(/"questions"|"source":|"dateCol"|"cron"/);
  });

  test('datasetNames selects and retitles the datasets as lineagePayload does, and the cadence row follows the title', () => {
    const only = FormulaJson.pipeline(graph, 'sales', { returns: 'All returns' });
    expect(only.d.map((dataset) => [dataset.name, dataset.title])).toEqual([
      ['returns', 'All returns'],
    ]);
    expect(only.cadences).toEqual([{ n: 'All returns', s: 'Every 1 day' }]);
  });
});
