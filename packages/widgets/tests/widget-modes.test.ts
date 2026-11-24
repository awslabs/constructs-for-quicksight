// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaJson } from '../src';
import { graph } from './fixtures/graph';
import { runPage, runScript, tableSearch } from './harness';

const PATH = '../formulas/metrics-0123456789ab.json';

describe('table mode', () => {
  const table = FormulaJson.table({
    title: 'Metrics',
    columns: ['Name', 'Formula'],
    katexColumns: [1],
    rows: [
      ['Net', '\\chipref{Units_Sold} - \\text{Returns & Tax}'],
      ['Rate', '\\frac{a}{b}'],
    ],
  });

  test('renders one table with a body row per data row and a KaTeX call per katex cell', async () => {
    const result = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: table } });
    expect(result.renderer_calls).toEqual(['buildTable']);
    expect(result.body_class).toBe('mode-table');
    expect(result.fetch_calls).toEqual([PATH]);
    expect(result.tables).toBe(1);
    expect(result.body_rows).toBe(2);
    expect(result.katex_calls).toHaveLength(2);
    expect(result.error_boxes).toEqual([]);
    expect(result.document_text).toContain('Metrics');
    expect(result.params_read).toEqual(expect.arrayContaining(['table', 'bg', 'fg']));
  });

  test('a chip reference becomes a colorbox and text-mode specials are escaped once', async () => {
    const result = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: table } });
    expect(result.katex_calls[0]).toMatch(
      /^\\colorbox\{#[0-9A-F]{6}\}\{\\;\\textsf\{Units\\_Sold\}\\;\} - \\text\{Returns \\& Tax\}$/,
    );
  });

  test("a missing file shows the page's own error box and nothing else", async () => {
    const result = await runPage({ search: tableSearch(PATH), fetch: {} });
    expect(result.fetch_calls).toEqual([PATH]);
    expect(result.error_boxes).toEqual([
      ['Failed to load formula table', `HTTP 404 loading ${PATH}`],
    ]);
    expect(result.tables).toBe(0);
  });

  test('with no table parameter the page renders nothing and fetches nothing', async () => {
    const result = await runPage({ search: '' });
    expect(result.fetch_calls).toEqual([]);
    expect(result.body_class).toBe('');
    expect(result.renderer_calls).toEqual([]);
  });
});

describe('tree mode', () => {
  const tree = FormulaJson.fromSheet(graph, 'sales', 'Sales dictionary');

  test('renders a dataset node per group with its field rows, and the dashboard group last', async () => {
    const result = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: tree } });
    expect(result.renderer_calls).toEqual(['renderTree']);
    expect(result.body_class).toBe('mode-tree');
    expect(result.dataset_nodes).toEqual(['Orders', 'Returns', 'Dashboard: Sales']);
    expect(result.field_rows).toEqual([
      'Order Id',
      'Order Date',
      'Units',
      'Product Name',
      'Net Units',
      'Return Id',
      'Amount',
      'Return Rate',
      'Net Revenue',
    ]);
    expect(result.katex_calls).toHaveLength(3);
    expect(result.document_text).toContain('Sales dictionary');
    expect(result.document_text).toContain('Daily at 06:00 UTC');
  });

  test('a bare cron yields a freshness badge; the EventBridge wrapper form yields none', async () => {
    const bare = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: tree } });
    expect(bare.freshness_badges).toHaveLength(1);
    expect(bare.freshness_badges[0]).toMatch(/ago$/);
    const wrapped = {
      ...tree,
      groups: tree.groups.map((group) =>
        group.cron ? { ...group, cron: `cron(${group.cron})` } : group,
      ),
    };
    const none = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: wrapped } });
    expect(none.freshness_badges).toEqual([]);
  });
});

describe('pipeline mode', () => {
  const pipeline = FormulaJson.pipeline(graph, 'sales');

  test("without D3 it stops at the page's own error box, having chosen the pipeline renderer", async () => {
    const result = await runPage({ search: tableSearch(PATH), fetch: { [PATH]: pipeline } });
    expect(result.renderer_calls).toEqual(['renderPipeline']);
    expect(result.body_class).toBe('mode-pipeline');
    expect(result.error_boxes).toEqual([['Failed to load formula table', 'D3 library not loaded']]);
    expect(result.svg).toBeNull();
  });

  test('with a recording D3 it draws the lanes, the nodes, the dashboard box and the dictionary below', async () => {
    const result = await runPage({
      search: tableSearch(PATH),
      fetch: { [PATH]: pipeline },
      d3: 'recording',
    });
    expect(result.error_boxes).toEqual([]);
    expect(result.svg).not.toBeNull();
    const texts = result.svg!.texts;
    expect(texts).toEqual(
      expect.arrayContaining([
        'Redshift',
        'DataPrep V3',
        'SPICE',
        'Dashboards & AI Topics',
        'Dashboard: Sales',
        '2 calc fields, 2 sheets',
        'Overview',
        'Detail',
        'Topic: Sales Q&A',
      ]),
    );
    expect(result.svg!.elements).toEqual(
      expect.arrayContaining([
        'svg',
        'defs',
        'marker',
        'path',
        'rect',
        'text',
        'tspan',
        'g',
        'line',
      ]),
    );
    expect(result.dataset_nodes).toEqual(['Orders', 'Returns', 'Dashboard: Sales']);
    expect(result.field_rows).toContain('Product Name');
    expect(result.document_text).toContain('Data Dictionary & Calculated Fields');
    expect(result.document_text).toContain('1 joined');
  });

  test('a step label is wrapped into tspans rather than written with markup', async () => {
    const result = await runPage({
      search: tableSearch(PATH),
      fetch: { [PATH]: pipeline },
      d3: 'recording',
    });
    expect(result.svg!.texts).toContain('Create Columns');
    expect(result.svg!.texts.some((text) => text.includes('<'))).toBe(false);
  });

  test("the source layer name draws exactly what the page's own redshift key draws, and an unknown layer drops its node silently", async () => {
    // The fixture's source steps are labeled like their SPICE steps; relabel them so the assertions
    // below can see the source nodes on their own.
    const relabel = (layer: string) => ({
      ...pipeline,
      d: pipeline.d.map((dataset) => ({
        ...dataset,
        steps: dataset.steps.map((step) =>
          step.layer === 'source' ? { ...step, layer, label: `zqsrc_${step.label}` } : step,
        ),
      })),
    });
    const withSource = await runPage({
      search: tableSearch(PATH),
      fetch: { [PATH]: relabel('source') },
      d3: 'recording',
    });
    const withRedshift = await runPage({
      search: tableSearch(PATH),
      fetch: { [PATH]: relabel('redshift') },
      d3: 'recording',
    });
    expect(withSource.error_boxes).toEqual([]);
    expect(withSource.svg).toEqual(withRedshift.svg);
    expect(withSource.svg!.texts).toEqual(
      expect.arrayContaining(['zqsrc_orders', 'zqsrc_returns']),
    );
    expect(withSource.svg!.attrs.some(([, , value]) => value.includes('undefined'))).toBe(false);
    // Control: the page places a step only when lanePos[s.layer] exists, so an unmapped layer
    // vanishes from the drawing with no error box. This is the failure the one added line prevents.
    const unknown = await runPage({
      search: tableSearch(PATH),
      fetch: { [PATH]: relabel('bogus') },
      d3: 'recording',
    });
    expect(unknown.error_boxes).toEqual([]);
    expect(unknown.svg!.texts.some((text) => text.startsWith('zqsrc_'))).toBe(false);
  });
});

describe('the harness sees what runPage relies on', () => {
  test('a read of location.hash is recorded and runPage fails on it', async () => {
    const script =
      'document.addEventListener("DOMContentLoaded", function () { try { location.hash; } catch (e) {} });';
    const result = await runScript({ script, search: '' });
    expect(result.undeclared_reads).toEqual(['location.hash']);
    await expect(runPage({ script, search: '' })).rejects.toThrow(/location\.hash/);
  });

  test('a window input another site can set is recorded whether read or assigned', async () => {
    const script =
      'document.addEventListener("DOMContentLoaded", function () { try { window.name; } catch (e) {} try { onmessage = 1; } catch (e) {} });';
    const result = await runScript({ script, search: '' });
    expect(result.undeclared_reads).toEqual(['window.name', 'window.onmessage (assigned)']);
  });

  test('every fetch argument is recorded, served or not', async () => {
    const script =
      'document.addEventListener("DOMContentLoaded", function () { fetch("x"); fetch("y"); });';
    const result = await runScript({ script, search: '' });
    expect(result.fetch_calls).toEqual(['x', 'y']);
  });

  test('an uncaught throw is reported, not swallowed', async () => {
    const result = await runScript({
      script:
        'document.addEventListener("DOMContentLoaded", function () { throw new RangeError("boom"); });',
      search: '',
    });
    expect(result.uncaught).toEqual({ name: 'RangeError', message: 'boom' });
  });

  test('tableSearch encodes each value once and the page reads it decoded once', async () => {
    expect(tableSearch('../formulas/a-0123456789ab.json', 'x y')).toBe(
      '?table=..%2Fformulas%2Fa-0123456789ab.json&table=x%20y',
    );
  });
});
