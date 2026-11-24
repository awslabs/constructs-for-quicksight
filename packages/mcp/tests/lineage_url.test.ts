// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  CONTENT_URL_MAX,
  MARGIN_WARNING_THRESHOLD,
  SwimlanePayload,
  lineagePayload,
} from '@cfq/widgets';
import { connect, callTool } from './helpers/connect';
import { lineageBody, oversizedBody } from './helpers/lineage_body';

const VIEWER = 'https://assets.example.com/static/lineage-viewer.html';

describe('lineage_url', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
  });
  afterEach(async () => {
    await h.close();
  });

  test('is listed', async () => {
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).toContain('lineage_url');
  });

  test('a literal viewer URL gets the fragment appended and its length measured', async () => {
    const r = await callTool(h.client, 'lineage_url', {
      body: lineageBody,
      dashboardId: 'sales',
      viewerUrl: VIEWER,
    });
    expect(r.isError).toBeUndefined();
    const expected = VIEWER + lineagePayload(lineageBody, 'sales').encode();
    expect(r.structuredContent).toEqual({
      url: expected,
      budget: {
        used: expected.length,
        remaining: CONTENT_URL_MAX - expected.length,
        tight: false,
        limit: CONTENT_URL_MAX,
      },
    });
    expect(expected.length).toBeLessThanOrEqual(CONTENT_URL_MAX);
  });

  test('a bare placeholder is measured at assumedViewerUrlLength and returned as written', async () => {
    const fragment = lineagePayload(lineageBody, 'sales').encode();
    const r = await callTool(h.client, 'lineage_url', {
      body: lineageBody,
      dashboardId: 'sales',
      viewerUrl: '${lineage_viewer_url}',
      assumedViewerUrlLength: 70,
    });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({
      url: '${lineage_viewer_url}' + fragment,
      budget: {
        used: 70 + fragment.length,
        remaining: CONTENT_URL_MAX - 70 - fragment.length,
        tight: false,
        limit: CONTENT_URL_MAX,
      },
    });
  });

  describe('the budget', () => {
    const PLACEHOLDER = '${lineage_viewer_url}';
    const fragmentLength = lineagePayload(lineageBody, 'sales').encode().length;

    async function atRemaining(remaining: number) {
      return callTool(h.client, 'lineage_url', {
        body: lineageBody,
        dashboardId: 'sales',
        viewerUrl: PLACEHOLDER,
        assumedViewerUrlLength: CONTENT_URL_MAX - fragmentLength - remaining,
      });
    }

    test('remaining and tight come back: a URL that fits with room below the threshold is tight', async () => {
      const r = await atRemaining(MARGIN_WARNING_THRESHOLD - 1);
      expect(r.isError).toBeUndefined();
      expect((r.structuredContent as { budget: unknown }).budget).toEqual({
        used: CONTENT_URL_MAX - (MARGIN_WARNING_THRESHOLD - 1),
        remaining: MARGIN_WARNING_THRESHOLD - 1,
        tight: true,
        limit: CONTENT_URL_MAX,
      });
    });

    test('exactly the threshold is not tight, and exactly zero remaining is tight and still a URL', async () => {
      const roomy = await atRemaining(MARGIN_WARNING_THRESHOLD);
      expect((roomy.structuredContent as { budget: { tight: boolean } }).budget.tight).toBe(false);
      const zero = await atRemaining(0);
      expect(zero.isError).toBeUndefined();
      const budget = (zero.structuredContent as { budget: { remaining: number; tight: boolean } })
        .budget;
      expect(budget.remaining).toBe(0);
      expect(budget.tight).toBe(true);
    });

    test('one character over the limit is an error result that still carries the numbers', async () => {
      const r = await atRemaining(-1);
      expect(r.isError).toBe(true);
      const out = r.structuredContent as {
        error: { name: string; message: string };
        budget: { used: number; remaining: number; tight: boolean; limit: number };
        url?: string;
      };
      expect(out.error.name).toBe('ContentUrlTooLongError');
      expect(out.error.message).toContain(`limit ${CONTENT_URL_MAX}`);
      expect(out.budget).toEqual({
        used: CONTENT_URL_MAX + 1,
        remaining: -1,
        tight: false,
        limit: CONTENT_URL_MAX,
      });
      expect(out.url).toBeUndefined();
      expect(r.content[0].text).toBe(out.error.message);
    });

    test('the fragment is encoded once per call, on the success path and on the over-limit path', async () => {
      const spy = jest.spyOn(SwimlanePayload.prototype, 'encode');
      try {
        // Control: the widgets package's own url() encodes more than once, so the counter can see a repeat.
        lineagePayload(lineageBody, 'sales').url(VIEWER);
        expect(spy.mock.calls.length).toBeGreaterThan(1);

        spy.mockClear();
        const fits = await atRemaining(MARGIN_WARNING_THRESHOLD);
        expect(fits.isError).toBeUndefined();
        expect(spy).toHaveBeenCalledTimes(1);

        spy.mockClear();
        const over = await atRemaining(-1);
        expect(over.isError).toBe(true);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('datasetNames', () => {
    test('a narrowed URL is the viewer URL plus the narrowed fragment, and is shorter than the full one', async () => {
      const full = await callTool(h.client, 'lineage_url', {
        body: lineageBody,
        dashboardId: 'sales',
        viewerUrl: VIEWER,
      });
      const narrowed = await callTool(h.client, 'lineage_url', {
        body: lineageBody,
        dashboardId: 'sales',
        viewerUrl: VIEWER,
        datasetNames: ['returns'],
      });
      expect(narrowed.isError).toBeUndefined();
      const a = full.structuredContent as { url: string; budget: { used: number } };
      const b = narrowed.structuredContent as { url: string; budget: { used: number } };
      expect(b.url).toBe(VIEWER + lineagePayload(lineageBody, 'sales', { returns: '' }).encode());
      expect(b.url.length).toBeLessThan(a.url.length);
      expect(b.budget.used).toBe(b.url.length);
    });

    test('an empty datasetNames is an input error naming the key', async () => {
      const r = await callTool(h.client, 'lineage_url', {
        body: lineageBody,
        dashboardId: 'sales',
        viewerUrl: VIEWER,
        datasetNames: [],
      });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/^Input validation error/);
      expect(r.content[0].text).toContain('datasetNames');
    });

    test('a dataset name the body lacks is an error result naming it', async () => {
      const r = await callTool(h.client, 'lineage_url', {
        body: lineageBody,
        dashboardId: 'sales',
        viewerUrl: VIEWER,
        datasetNames: ['nope'],
      });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toContain('"nope" is not in the graph');
    });
  });

  test('a placeholder with no assumedViewerUrlLength is an error result that says what to pass', async () => {
    const r = await callTool(h.client, 'lineage_url', {
      body: lineageBody,
      dashboardId: 'sales',
      viewerUrl: '${lineage_viewer_url}',
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('assumedViewerUrlLength');
  });

  test('a URL over the limit is an isError result carrying ContentUrlTooLongError, never a thrown exception', async () => {
    const body = oversizedBody();
    // The control: the same fixture really is over the limit when measured directly.
    expect(lineagePayload(body, 'sales').budget(VIEWER).remaining).toBeLessThan(0);
    const r = await callTool(h.client, 'lineage_url', {
      body,
      dashboardId: 'sales',
      viewerUrl: VIEWER,
    });
    expect(r.isError).toBe(true);
    const error = (r.structuredContent as { error: { name: string; message: string } }).error;
    expect(error.name).toBe('ContentUrlTooLongError');
    expect(error.message).toContain(`limit ${CONTENT_URL_MAX}`);
    expect(r.content[0].text).toBe(error.message);
  });

  test('a viewer URL that already carries a fragment is an error result', async () => {
    const r = await callTool(h.client, 'lineage_url', {
      body: lineageBody,
      dashboardId: 'sales',
      viewerUrl: `${VIEWER}#x`,
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('already carries a fragment');
  });

  test('a non-https viewer URL is an error result even when it carries a CDK token', async () => {
    for (const viewerUrl of [
      'javascript:void(0)//lensA/${Token[TOKEN.1]}',
      'http://plain-http.example.invalid/${Token[TOKEN.1]}',
    ]) {
      const r = await callTool(h.client, 'lineage_url', {
        body: lineageBody,
        dashboardId: 'sales',
        viewerUrl,
        assumedViewerUrlLength: 40,
      });
      expect(r.isError).toBe(true);
      expect((r.structuredContent as { url?: string }).url).toBeUndefined();
      expect(r.content[0].text).toContain('is not an https URL');
      expect(r.content[0].text).toContain(viewerUrl);
    }
    const tokenUrl = 'https://${Token[TOKEN.1]}/static/lineage-viewer.html';
    const control = await callTool(h.client, 'lineage_url', {
      body: lineageBody,
      dashboardId: 'sales',
      viewerUrl: tokenUrl,
      assumedViewerUrlLength: 40,
    });
    expect(control.isError).toBeUndefined();
    const fragment = lineagePayload(lineageBody, 'sales').encode();
    const sc = control.structuredContent as { url: string; budget: { used: number } };
    expect(sc.url).toBe(tokenUrl + fragment);
    expect(sc.budget.used).toBe(
      'https://'.length + '/static/lineage-viewer.html'.length + 40 + fragment.length,
    );
  });

  test('a dashboard id the body lacks is an error result', async () => {
    const r = await callTool(h.client, 'lineage_url', {
      body: lineageBody,
      dashboardId: 'missing',
      viewerUrl: VIEWER,
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('"missing" is not in the graph');
  });

  test('schema refusals name the key: missing viewerUrl, assumedViewerUrlLength of 0, unknown key', async () => {
    const noUrl = await callTool(h.client, 'lineage_url', {
      body: lineageBody,
      dashboardId: 'sales',
    });
    expect(noUrl.isError).toBe(true);
    expect(noUrl.content[0].text).toMatch(/^Input validation error/);
    expect(noUrl.content[0].text).toContain('viewerUrl');

    const zero = await callTool(h.client, 'lineage_url', {
      body: lineageBody,
      dashboardId: 'sales',
      viewerUrl: '${lineage_viewer_url}',
      assumedViewerUrlLength: 0,
    });
    expect(zero.isError).toBe(true);
    expect(zero.content[0].text).toContain('assumedViewerUrlLength');

    const extra = await callTool(h.client, 'lineage_url', {
      body: lineageBody,
      dashboardId: 'sales',
      viewerUrl: VIEWER,
      outDir: '/tmp',
    });
    expect(extra.isError).toBe(true);
    expect(extra.content[0].text).toContain('outDir');
  });
});
