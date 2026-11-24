// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FormulaJson, encodeLineage, lineagePayload, stage } from '../src';
import type { SwimlaneData } from '../src';
import { findBrowser, serverHost, visit, withServer } from './browser';
import { graph } from './fixtures/graph';
import { recordArm } from './katex-gate';

const found = findBrowser();
if (!found.target && process.env.CFQ_REQUIRE_BROWSER === '1') {
  throw new Error(
    `CFQ_REQUIRE_BROWSER=1 but no browser was found:\n  ${found.reasons.join('\n  ')}`,
  );
}
const arm = found.target ? describe : describe.skip;
if (!found.target) {
  console.warn(`browser arm skipped: no browser found\n  ${found.reasons.join('\n  ')}`);
}

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-widgets-browser-'));
const staged = stage(outDir);
const payload = lineagePayload(graph, 'sales');
const table = FormulaJson.table({
  columns: ['Name', 'Formula'],
  katexColumns: [1],
  rows: [
    ['Net', '\\frac{a}{b}'],
    ['Rate', '\\chipref{Units_Sold}'],
  ],
});
const tableFile = FormulaJson.fileName('Sales Metrics', table);
fs.writeFileSync(path.join(outDir, 'formulas', tableFile), FormulaJson.serialize(table));

const state = (v: Awaited<ReturnType<typeof visit>>) =>
  v.evaluate(() => (document.getElementById('status') as HTMLElement).getAttribute('data-state'));

describe('the server address', () => {
  test('a launched browser is served on loopback only; a remote one on an address of this host or not at all', () => {
    expect(serverHost({ kind: 'local', executable: '/x' })).toEqual({
      listen: '127.0.0.1',
      reach: '127.0.0.1',
    });
    const remote = { kind: 'remote', url: 'http://chrome:9222' } as const;
    let outcome: { listen: string; reach: string } | Error;
    try {
      outcome = serverHost(remote);
    } catch (error) {
      outcome = error as Error;
    }
    if (outcome instanceof Error) {
      expect(outcome.message).toContain('no non-internal IPv4 address');
    } else {
      expect(outcome.listen).toBe('0.0.0.0');
      expect(outcome.reach).toMatch(/^\d{1,3}(\.\d{1,3}){3}$/);
      expect(outcome.reach).not.toBe('127.0.0.1');
    }
  });
});

arm('the lineage viewer in a headless browser', () => {
  test('draws one box per lane, step, dashboard and topic before the load event, with no error and no policy violation', async () => {
    await withServer(outDir, found.target!, async (origin) => {
      const v = await visit(found.target!, `${origin}/static/${staged.lineage}${payload.encode()}`);
      try {
        expect(await state(v)).toBe('drawn');
        const counts = await v.evaluate(() => ({
          svg: document.querySelectorAll('svg').length,
          lanes: document.querySelectorAll('svg .lane').length,
          steps: document.querySelectorAll('svg .step').length,
          dashboards: document.querySelectorAll('svg .dashboard').length,
          topics: document.querySelectorAll('svg .topic').length,
          texts: Array.from(document.querySelectorAll('svg text')).map((t) => t.textContent),
        }));
        expect(counts.svg).toBe(1);
        expect(counts.lanes).toBe(payload.lanes.length);
        expect(counts.steps).toBe(payload.lanes.reduce((n, lane) => n + lane.steps.length, 0));
        expect(counts.dashboards).toBe(1);
        expect(counts.topics).toBe(1);
        expect(counts.texts).toEqual(
          expect.arrayContaining(['Orders', 'Returns', 'Sales', '2 sheets', 'Sales Q&A']),
        );
        expect(v.pageErrors).toEqual([]);
        expect(v.consoleErrors).toEqual([]);
        expect(v.violations).toEqual([]);
      } finally {
        await v.close();
      }
    });
  });

  test('requests only itself and its two libraries, and the fragment never reaches the server', async () => {
    await withServer(outDir, found.target!, async (origin, requests) => {
      const v = await visit(found.target!, `${origin}/static/${staged.lineage}${payload.encode()}`);
      try {
        // A branded Chrome may ask for /favicon.ico on its own (the page declares no icon); that browser-initiated request is not the page's,
        // so it is filtered from the page-side list and from the server's log by exact path, and nothing else is.
        const paths = v.requests
          .map((url) => new URL(url).pathname)
          .filter((p) => p !== '/favicon.ico');
        expect(paths).toEqual([
          `/static/${staged.lineage}`,
          '/static/d3.min.js',
          '/static/katex/pako.min.js',
        ]);
        const served = requests.filter((line) => !line.endsWith(' /favicon.ico'));
        // Arrival order at the server is not issue order, so the two lists are compared as sorted sets.
        expect(served.map((line) => line.split(' ')[1]).sort()).toEqual([...paths].sort());
        for (const line of requests) expect(line).not.toContain('l=');
      } finally {
        await v.close();
      }
    });
  });

  test.each([
    ['#', 'no-fragment', 'no lineage data'],
    ['#v=2&l=abc', 'unsupported-version', 'version'],
    ['#v=1&l=' + 'a'.repeat(2042), 'bad-encoding', 'too long'],
    ['#v=1&l=not*base64', 'bad-encoding', 'base64url'],
    // Valid base64url (bytes 00 00 00) that is not a zlib stream: inflate fails its header check.
    ['#v=1&l=AAAA', 'bad-compression', 'decompress'],
    // One lane of 493,000 empty steps deflates to under the fragment cap; the page must refuse it unrendered.
    [
      '#v=1&l=' +
        encodeLineage({
          d: [{ name: 'a', title: 'a', dashboard: '', steps: Array(493000).fill({}) }],
          dashboards: [],
          topics: [],
        } as unknown as SwimlaneData),
      'bad-payload',
      'too large',
    ],
  ])('a problem fragment %s shows %s', async (fragment, expected, phrase) => {
    await withServer(outDir, found.target!, async (origin) => {
      const v = await visit(found.target!, `${origin}/static/${staged.lineage}${fragment}`);
      try {
        expect(await state(v)).toBe(expected);
        const text = await v.evaluate(
          () => (document.getElementById('status') as HTMLElement).textContent,
        );
        expect(text!.toLowerCase()).toContain(phrase);
        expect(await v.evaluate(() => document.querySelectorAll('svg').length)).toBe(0);
      } finally {
        await v.close();
      }
    });
  });
});

arm('the formula widget in a headless browser', () => {
  test('loads a staged formula file through ../formulas/ and renders it with the real KaTeX', async () => {
    await withServer(outDir, found.target!, async (origin) => {
      const v = await visit(
        found.target!,
        `${origin}/static/${staged.widget}?table=${FormulaJson.tablePath(tableFile)}`,
      );
      try {
        const rendered = await v.evaluate(() => ({
          tables: document.querySelectorAll('table.qs-table').length,
          katex: document.querySelectorAll('td.katex-cell .katex').length,
          errors: document.querySelectorAll('.error-box').length,
          bodyClass: document.body.className,
        }));
        expect(rendered).toEqual({ tables: 1, katex: 2, errors: 0, bodyClass: 'mode-table' });
        expect(v.requests.map((url) => new URL(url).pathname)).toContain(`/formulas/${tableFile}`);
        expect(v.pageErrors).toEqual([]);
        expect(v.consoleErrors).toEqual([]);
      } finally {
        await v.close();
      }
    });
  });

  test('a value outside the allowlist is refused with no fetch of it', async () => {
    await withServer(outDir, found.target!, async (origin, requests) => {
      const v = await visit(
        found.target!,
        `${origin}/static/${staged.widget}?table=${encodeURIComponent('/formulas/' + tableFile)}`,
      );
      try {
        expect(await v.evaluate(() => document.querySelector('.error-box')?.textContent)).toContain(
          'only displays formula files',
        );
        expect(requests.some((line) => line.includes(`/formulas/${tableFile}`))).toBe(false);
      } finally {
        await v.close();
      }
    });
  });

  test('the arm records that it ran, so a required run cannot pass with it skipped', () => {
    recordArm('browser-visit');
  });
});
