// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { FormulaPayloadBody } from '@cfq/core';
import { LineageMarkdown } from '@cfq/widgets';
import { connect, callTool } from './helpers/connect';
import { lineageBody } from './helpers/lineage_body';

describe('lineage_markdown', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
  });
  afterEach(async () => {
    await h.close();
  });

  test('is listed', async () => {
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).toContain('lineage_markdown');
  });

  test('returns exactly what LineageMarkdown.render produces for the body', async () => {
    const r = await callTool(h.client, 'lineage_markdown', { body: lineageBody });
    expect(r.isError).toBeUndefined();
    const out = r.structuredContent as { markdown: string };
    expect(out.markdown).toBe(LineageMarkdown.render(lineageBody));
    expect(out.markdown).toContain('orders');
    expect(out.markdown).toContain('returns');
    expect(r.content[0].text).toContain('markdown');
  });

  test('an empty body renders the table headers only', async () => {
    const empty = { d: [], dashboards: [], topics: [], cadences: [] };
    const r = await callTool(h.client, 'lineage_markdown', { body: empty });
    expect(r.isError).toBeUndefined();
    expect((r.structuredContent as { markdown: string }).markdown).toBe(
      LineageMarkdown.render(empty),
    );
  });

  describe('bodies', () => {
    // A second dashboard that lists the same dataset, as core produces one body per dashboard.
    const financeBody: FormulaPayloadBody = {
      ...lineageBody,
      d: [{ ...lineageBody.d[0], dashboard: 'finance' }],
      dashboards: [{ name: 'Finance', id: 'finance', sheets: ['Overview'], formulas: [] }],
      topics: [],
    };

    test('several bodies render through renderAll, so a dataset shared by two dashboards shows both', async () => {
      const r = await callTool(h.client, 'lineage_markdown', {
        bodies: [lineageBody, financeBody],
      });
      expect(r.isError).toBeUndefined();
      const markdown = (r.structuredContent as { markdown: string }).markdown;
      expect(markdown).toBe(LineageMarkdown.renderAll([lineageBody, financeBody]));
      expect(markdown).toContain('Sales');
      expect(markdown).toContain('Finance');
      // Control: the one-body tool shows only the dashboards of that body.
      expect(LineageMarkdown.render(lineageBody)).not.toContain('Finance');
    });

    test('one body in bodies is the same output as body', async () => {
      const one = await callTool(h.client, 'lineage_markdown', { bodies: [lineageBody] });
      const single = await callTool(h.client, 'lineage_markdown', { body: lineageBody });
      expect(one.structuredContent).toEqual(single.structuredContent);
    });

    test('giving both body and bodies is an input error naming both keys', async () => {
      const r = await callTool(h.client, 'lineage_markdown', {
        body: lineageBody,
        bodies: [lineageBody],
      });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/^Input validation error/);
      expect(r.content[0].text).toContain('body');
      expect(r.content[0].text).toContain('bodies');
    });

    test('giving neither is an input error naming both keys', async () => {
      const r = await callTool(h.client, 'lineage_markdown', {});
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/^Input validation error/);
      expect(r.content[0].text).toContain('body');
      expect(r.content[0].text).toContain('bodies');
    });

    test('an empty bodies array is an input error naming the key', async () => {
      const r = await callTool(h.client, 'lineage_markdown', { bodies: [] });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/^Input validation error/);
      expect(r.content[0].text).toContain('bodies');
    });

    test('the 5 MiB limit applies to the array as a whole', async () => {
      const half = {
        ...lineageBody,
        topics: [{ name: 'x'.repeat(3 * 1024 * 1024), datasets: [], questions: [] }],
      };
      // Each body alone is under the limit, so only the array can trip it.
      const alone = await callTool(h.client, 'lineage_markdown', { body: half });
      expect(alone.isError).toBeUndefined();
      const together = await callTool(h.client, 'lineage_markdown', { bodies: [half, half] });
      expect(together.isError).toBe(true);
      const error = (together.structuredContent as { error: { name: string; message: string } })
        .error;
      expect(error.name).toBe('InputTooLargeError');
      expect(error.message).toContain('lineage_markdown arguments');
    });
  });

  test('schema refusals name the key: unknown body key, unknown layer', async () => {
    const typo = await callTool(h.client, 'lineage_markdown', {
      body: { ...lineageBody, d: [{ ...lineageBody.d[0], typo: 1 }] },
    });
    expect(typo.isError).toBe(true);
    expect(typo.content[0].text).toContain('typo');

    const badLayer = await callTool(h.client, 'lineage_markdown', {
      body: {
        ...lineageBody,
        d: [{ ...lineageBody.d[0], steps: [{ layer: 'nope', label: 'a', sub: 'b' }] }],
      },
    });
    expect(badLayer.isError).toBe(true);
    expect(badLayer.content[0].text).toContain('layer');
  });

  test('a body over the size limit is refused before rendering', async () => {
    const huge = {
      ...lineageBody,
      topics: [{ name: 'x'.repeat(6 * 1024 * 1024), datasets: [], questions: [] }],
    };
    const r = await callTool(h.client, 'lineage_markdown', { body: huge });
    expect(r.isError).toBe(true);
    expect((r.structuredContent as { error: { name: string } }).error.name).toBe(
      'InputTooLargeError',
    );
  });
});
