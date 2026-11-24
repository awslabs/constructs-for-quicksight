// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaLayer } from '@cfq/core';
import {
  FormulaJson,
  SwimlanePayload,
  VIEWER_LAYER,
  cadenceOf,
  dashboardOf,
  findDashboard,
  laneTitle,
  lineagePayload,
} from '../src';
import type { FormulaPipelinePayload, LineageGraph, PipelineDataset } from '../src';
import { SENTINEL, graph } from './fixtures/graph';

/** The fixture with its first dataset renamed, every other member as it is. */
function renamed(name: string): LineageGraph {
  return { ...graph, d: [{ ...graph.d[0], name }, ...graph.d.slice(1)] };
}

describe('the body core builds is the shape the page reads', () => {
  test('a FormulaPayloadBody is assignable to FormulaPipelinePayload (a compile-time check; the assertion is on the wire values)', () => {
    const view: FormulaPipelinePayload = graph;
    expect(view.d.map((entry) => entry.steps[0].layer)).toEqual(['source', 'source', 'source']);
    expect(view.cadences[0].cron).toBe('cron(0 6 * * ? *)');
  });
});

describe('lineagePayload', () => {
  const payload = lineagePayload(graph, 'sales', { orders: 'Orders', returns: 'Returns' }).toJSON();

  test('returns a SwimlanePayload whose JSON has exactly the three keys the viewer reads', () => {
    expect(lineagePayload(graph, 'sales')).toBeInstanceOf(SwimlanePayload);
    expect(Object.keys(payload).sort()).toEqual(['d', 'dashboards', 'topics']);
  });

  test("a source step is written with the viewer's redshift fill key; dataprep and spice pass through", () => {
    expect(VIEWER_LAYER).toEqual({ source: 'redshift', dataprep: 'dataprep', spice: 'spice' });
    expect(payload.d[0].steps.map((step) => step.layer)).toEqual([
      'redshift',
      'dataprep',
      'dataprep',
      'dataprep',
      'spice',
    ]);
    expect(JSON.stringify(payload)).not.toContain('"source"');
  });

  test('each lane carries only name, title, steps, dashboard and a filter count where there are filters', () => {
    expect(payload.d.map((lane) => Object.keys(lane).sort())).toEqual([
      ['dashboard', 'flt', 'name', 'steps', 'title'],
      ['dashboard', 'name', 'steps', 'title'],
    ]);
    expect(payload.d[0]).toMatchObject({
      name: 'orders',
      title: 'Orders',
      dashboard: 'sales',
      flt: 1,
    });
    expect(payload.d[1]).toMatchObject({ name: 'returns', title: 'Returns', dashboard: 'sales' });
  });

  test("an empty datasetNames value leaves the entry's own title, and a non-empty one retitles the lane", () => {
    expect(lineagePayload(graph, 'ops', { inventory: '' }).toJSON().d[0].title).toBe('inventory');
    expect(lineagePayload(graph, 'ops').toJSON().d[0].title).toBe('inventory');
    expect(lineagePayload(graph, 'sales', { orders: 'All orders' }).toJSON().d[0].title).toBe(
      'All orders',
    );
  });

  test('each step carries only layer, label and sub, in the dataset order', () => {
    expect(payload.d[0].steps.map((step) => Object.keys(step).sort())).toEqual(
      Array(5).fill(['label', 'layer', 'sub']),
    );
    expect(payload.d[0].steps.map((step) => step.label)).toEqual([
      'orders',
      'Rename',
      'LEFT JOIN',
      'CreateColumns',
      'orders',
    ]);
  });

  test('the dashboard box carries name, id, sheets and the formula count as a number, never the formulas', () => {
    expect(payload.dashboards).toEqual([
      { name: 'Sales', id: 'sales', sheets: ['Overview', 'Detail'], nf: 2 },
    ]);
    expect(lineagePayload(graph, 'ops').toJSON().dashboards[0].nf).toBe(0);
  });

  test('the topic boxes carry only name and datasets, and are not filtered by dashboard', () => {
    expect(payload.topics).toEqual([{ name: 'Sales Q&A', datasets: ['orders'] }]);
    expect(lineagePayload(graph, 'ops').toJSON().topics).toEqual(payload.topics);
  });

  test('no column, description, latex, expression or cadence survives', () => {
    expect(JSON.stringify(graph)).toContain(SENTINEL);
    expect(JSON.stringify(payload)).not.toContain(SENTINEL);
    expect(JSON.stringify(payload)).not.toContain('Order Id');
    expect(JSON.stringify(payload)).not.toMatch(/"cols"|"cadences"|"cron"/);
  });

  test("the lanes are exactly the datasets the map's keys name, in the body's order", () => {
    expect(
      lineagePayload(graph, 'sales', { returns: 'Returns' }).lanes.map((lane) => lane.name),
    ).toEqual(['returns']);
    expect(
      lineagePayload(graph, 'sales', { inventory: 'Inventory', orders: 'Orders' }).lanes.map(
        (lane) => lane.name,
      ),
    ).toEqual(['orders', 'inventory']);
  });

  test('with no map, or an empty one, the lanes fall back to the entries whose dashboard is the requested one', () => {
    expect(lineagePayload(graph, 'sales').lanes.map((lane) => lane.name)).toEqual([
      'orders',
      'returns',
    ]);
    expect(lineagePayload(graph, 'sales', {}).lanes.map((lane) => lane.name)).toEqual([
      'orders',
      'returns',
    ]);
  });

  test('a requested dataset the body does not have is refused, naming it', () => {
    expect(() => lineagePayload(graph, 'sales', { orders: 'Orders', ghost: 'Ghost' })).toThrow(
      /dataset "ghost" is not in the graph/,
    );
  });

  test("a lane added from another dashboard keeps that dashboard's id, so the viewer draws no connector for it", () => {
    expect(
      lineagePayload(graph, 'sales', { orders: 'Orders', inventory: 'Inventory' }).lanes[1]
        .dashboard,
    ).toBe('ops');
  });

  test('an unknown dashboard is refused, naming it, rather than returning a lineage with no dashboard', () => {
    expect(() => lineagePayload(graph, 'nope')).toThrow(
      /dashboard "nope" is not in the graph; it has: ops, sales/,
    );
  });

  test('a body with no dashboards is refused saying it has none, never with a blank list', () => {
    const empty: LineageGraph = { d: [], dashboards: [], topics: [], cadences: [] };
    expect(() => lineagePayload(empty, 'sales')).toThrow(
      /^dashboard "sales" is not in the graph; it has none$/,
    );
    expect(() => findDashboard(empty, 'sales')).toThrow(/it has none$/);
  });

  test("a dataset named like an Object.prototype member gets its own title, never the prototype's member", () => {
    for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      const dataset: PipelineDataset = { ...graph.d[0], name, title: 'Own title' };
      expect(laneTitle(dataset)).toBe('Own title');
      expect(laneTitle(dataset, { orders: 'Orders' })).toBe('Own title');
      expect(laneTitle({ ...dataset, title: '' })).toBe(name);
    }
    const ctor = lineagePayload(renamed('constructor'), 'sales').toJSON();
    expect(ctor.d[0]).toMatchObject({ name: 'constructor', title: 'Orders' });
    expect(typeof ctor.d[0].title).toBe('string');
    expect(JSON.stringify(ctor)).toContain('"title":"Orders"');
    expect(
      lineagePayload(renamed('constructor'), 'sales', { constructor: 'Ctor' }).toJSON().d[0].title,
    ).toBe('Ctor');
  });

  test("a step whose layer is outside the enum is refused naming the layer: the viewer's own redshift spelling and an Object.prototype member alike", () => {
    for (const layer of ['redshift', 'constructor']) {
      const stray: LineageGraph = {
        ...graph,
        d: [
          {
            ...graph.d[0],
            steps: [{ layer: layer as FormulaLayer, label: 'orders', sub: 'sales' }],
          },
          ...graph.d.slice(1),
        ],
      };
      expect(() => lineagePayload(stray, 'sales')).toThrow(
        new RegExp(`^step layer "${layer}" is not a known layer$`),
      );
    }
  });

  test('a column with no d is carried without one by the pipeline projection and read as an empty description by the tree projection', () => {
    expect(graph.d[2].cols[0]).not.toHaveProperty('d');
    expect(FormulaJson.pipeline(graph, 'ops').d[0].cols[0]).toEqual({
      n: 'On Hand',
      t: 'INTEGER',
      r: 'MEASURE',
    });
    expect(FormulaJson.fromSheet(graph, 'ops').groups[0].kinds.base).toEqual([
      { n: 'On Hand', t: 'INTEGER', r: 'Meas', d: '' },
    ]);
    expect(JSON.stringify(lineagePayload(graph, 'ops'))).not.toContain('On Hand');
  });
});

describe('dashboardOf, cadenceOf and findDashboard', () => {
  test("dashboardOf reads the entry's own dashboard id (core resolved it; a dataset listed by two dashboards carries the last in family order)", () => {
    expect(dashboardOf(graph, 'orders')).toBe('sales');
    expect(dashboardOf(graph, 'inventory')).toBe('ops');
    expect(dashboardOf(graph, 'unlisted')).toBe('');
  });

  test("cadenceOf matches a cadence to a dataset by the dataset's title, as the body spells it", () => {
    expect(cadenceOf(graph, graph.d[0])).toEqual({
      n: 'Orders',
      s: 'Daily at 06:00 UTC',
      cron: 'cron(0 6 * * ? *)',
    });
    expect(cadenceOf(graph, graph.d[1])).toEqual({ n: 'Returns', s: 'Every 1 day' });
    expect(cadenceOf(graph, graph.d[2])).toBeUndefined();
  });

  test('findDashboard returns the dashboard or throws', () => {
    expect(findDashboard(graph, 'ops').name).toBe('Operations');
    expect(() => findDashboard(graph, 'x')).toThrow(/dashboard "x"/);
  });
});
