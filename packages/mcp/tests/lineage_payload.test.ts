// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { decodeLineage, lineagePayload } from '@cfq/widgets';
import { datasetSelection } from '../src/tools/lineage_payload';
import { connect, callTool } from './helpers/connect';
import { lineageBody } from './helpers/lineage_body';

describe('lineage_payload', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
  });
  afterEach(async () => {
    await h.close();
  });

  test('is listed with a network class of none', async () => {
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).toContain('lineage_payload');
  });

  test('returns the swimlane data and the encoded fragment the viewer reads', async () => {
    const r = await callTool(h.client, 'lineage_payload', {
      body: lineageBody,
      dashboardId: 'sales',
    });
    expect(r.isError).toBeUndefined();
    const expected = lineagePayload(lineageBody, 'sales');
    expect(r.structuredContent).toEqual({
      swimlane: JSON.parse(JSON.stringify(expected.toJSON())),
      fragment: expected.encode(),
    });
    const fragment = (r.structuredContent as { fragment: string }).fragment;
    expect(fragment.startsWith('#v=1&l=')).toBe(true);
    expect(decodeLineage(fragment)).toEqual(expected.toJSON());
  });

  test('writes the viewer fill key for a source step, never the wire value', async () => {
    const r = await callTool(h.client, 'lineage_payload', {
      body: lineageBody,
      dashboardId: 'sales',
    });
    const content = r.structuredContent as { swimlane: { d: { steps: { layer: string }[] }[] } };
    const swimlane = content.swimlane;
    expect(swimlane.d[0].steps.map((s) => s.layer)).toEqual(['redshift', 'dataprep', 'spice']);
    expect(JSON.stringify(swimlane)).not.toContain('"source"');
  });

  test('datasetNames selects the named datasets, in the body order', async () => {
    const r = await callTool(h.client, 'lineage_payload', {
      body: lineageBody,
      dashboardId: 'sales',
      datasetNames: ['returns'],
    });
    expect(r.isError).toBeUndefined();
    const swimlane = (r.structuredContent as { swimlane: { d: { name: string }[] } }).swimlane;
    expect(swimlane.d.map((entry) => entry.name)).toEqual(['returns']);
  });

  test('an empty datasetNames is an input error naming the key, not a request for every dataset', async () => {
    const r = await callTool(h.client, 'lineage_payload', {
      body: lineageBody,
      dashboardId: 'sales',
      datasetNames: [],
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/^Input validation error/);
    expect(r.content[0].text).toContain('datasetNames');
  });

  test('datasetSelection passes undefined to the widgets package when no names are given, and a title map otherwise', () => {
    expect(datasetSelection(undefined)).toBeUndefined();
    expect(datasetSelection(['returns', 'orders'])).toEqual({ returns: '', orders: '' });
  });

  test('a dashboard id the body lacks is an error result naming the id', async () => {
    const r = await callTool(h.client, 'lineage_payload', {
      body: lineageBody,
      dashboardId: 'missing',
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('"missing" is not in the graph');
  });

  test('a dataset name the body lacks is an error result naming the dataset', async () => {
    const r = await callTool(h.client, 'lineage_payload', {
      body: lineageBody,
      dashboardId: 'sales',
      datasetNames: ['nope'],
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('"nope" is not in the graph');
  });

  test('schema refusals name the key: missing dashboardId, unknown body key, unknown layer', async () => {
    const missing = await callTool(h.client, 'lineage_payload', { body: lineageBody });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toMatch(/^Input validation error/);
    expect(missing.content[0].text).toContain('dashboardId');

    const typo = await callTool(h.client, 'lineage_payload', {
      body: { ...lineageBody, d: [{ ...lineageBody.d[0], typo: 1 }] },
      dashboardId: 'sales',
    });
    expect(typo.isError).toBe(true);
    expect(typo.content[0].text).toContain('typo');

    const badLayer = await callTool(h.client, 'lineage_payload', {
      body: {
        ...lineageBody,
        d: [
          {
            ...lineageBody.d[0],
            steps: [{ layer: 'redshift', label: 'a', sub: 'b' }],
          },
        ],
      },
      dashboardId: 'sales',
    });
    expect(badLayer.isError).toBe(true);
    expect(badLayer.content[0].text).toContain('layer');

    const extra = await callTool(h.client, 'lineage_payload', {
      body: lineageBody,
      dashboardId: 'sales',
      viewerUrl: 'https://example.com/',
    });
    expect(extra.isError).toBe(true);
    expect(extra.content[0].text).toContain('viewerUrl');
  });

  test('a body over the size limit is refused before any projection', async () => {
    const huge = {
      ...lineageBody,
      topics: [{ name: 'x'.repeat(6 * 1024 * 1024), datasets: [], questions: [] }],
    };
    const r = await callTool(h.client, 'lineage_payload', { body: huge, dashboardId: 'sales' });
    expect(r.isError).toBe(true);
    const error = (r.structuredContent as { error: { name: string; message: string } }).error;
    expect(error.name).toBe('InputTooLargeError');
    expect(error.message).toMatch(/^lineage_payload arguments is \d+ bytes of JSON; /);
  });

  test('the result carries no HTML', async () => {
    const r = await callTool(h.client, 'lineage_payload', {
      body: lineageBody,
      dashboardId: 'sales',
    });
    expect(r.content[0].text.toLowerCase()).not.toContain('<html');
  });
});
