// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { smallDashboardDefinition } from './helpers/fixtures';
import { lineageBody } from './helpers/lineage_body';

const bin = path.resolve(__dirname, '..', 'dist', 'bin.js');

async function over(args: string[]) {
  const client = new Client({ name: 'cfq-mcp-stdio-test', version: '0.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, ...args],
    stderr: 'pipe',
  });
  await client.connect(transport);
  return { client, transport, close: () => client.close() };
}

describe('cfq-mcp over stdio', () => {
  test('dist/bin.js exists (the test script builds before jest)', () => {
    expect(fs.existsSync(bin)).toBe(true);
    const first = fs.readFileSync(bin, 'utf8').split('\n')[0];
    expect(first).toBe('#!/usr/bin/env node');
  });

  test('without --allow-apply: ten tools, no apply; validate_definition answers', async () => {
    const h = await over([]);
    try {
      const names = (await h.client.listTools()).tools.map((t) => t.name).sort();
      expect(names).toEqual([
        'check_expression',
        'import_dashboard',
        'infer_types',
        'lineage_markdown',
        'lineage_payload',
        'lineage_url',
        'render_formula',
        'simulate_dataprep',
        'synth_cli_plan',
        'validate_definition',
      ]);
      const r = (await h.client.callTool({
        name: 'validate_definition',
        arguments: {
          resourceType: 'Dashboard',
          resourceId: 'sales-dashboard',
          definition: smallDashboardDefinition,
        },
      })) as { structuredContent?: { findings: unknown[] } };
      expect(Array.isArray(r.structuredContent?.findings)).toBe(true);
    } finally {
      await h.close();
    }
  });

  test('lineage_payload and lineage_url answer over stdio, and the URL is the viewer URL plus the payload fragment', async () => {
    const h = await over([]);
    try {
      const payload = (await h.client.callTool({
        name: 'lineage_payload',
        arguments: { body: lineageBody, dashboardId: 'sales' },
      })) as { isError?: boolean; structuredContent?: { fragment: string } };
      expect(payload.isError).toBeUndefined();
      const fragment = payload.structuredContent?.fragment ?? '';
      expect(fragment.startsWith('#v=1&l=')).toBe(true);

      const viewerUrl = 'https://assets.example.com/static/lineage-viewer.html';
      const url = (await h.client.callTool({
        name: 'lineage_url',
        arguments: { body: lineageBody, dashboardId: 'sales', viewerUrl },
      })) as { isError?: boolean; structuredContent?: { url: string } };
      expect(url.isError).toBeUndefined();
      expect(url.structuredContent?.url).toBe(viewerUrl + fragment);
    } finally {
      await h.close();
    }
  });

  test('render_formula and lineage_markdown answer over stdio', async () => {
    const h = await over([]);
    try {
      const formula = (await h.client.callTool({
        name: 'render_formula',
        arguments: { tex: '\\frac{a}{b}' },
      })) as { isError?: boolean; structuredContent?: { html: string; prepared: string } };
      expect(formula.isError).toBeUndefined();
      expect(formula.structuredContent?.html).toContain('class="katex"');
      expect(formula.structuredContent?.prepared).toBe('\\frac{a}{b}');

      const markdown = (await h.client.callTool({
        name: 'lineage_markdown',
        arguments: { body: lineageBody },
      })) as { isError?: boolean; structuredContent?: { markdown: string } };
      expect(markdown.isError).toBeUndefined();
      expect(markdown.structuredContent?.markdown).toContain('orders');
    } finally {
      await h.close();
    }
  });

  test('with --out-root: render_formula writes under the root and refuses a directory outside it', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-stdio-root-')));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-stdio-outside-'));
    const h = await over(['--out-root', root]);
    try {
      const tex = 'x+'.repeat(2000) + 'x';
      const inside = (await h.client.callTool({
        name: 'render_formula',
        arguments: { tex, outDir: path.join(root, 'out') },
      })) as { isError?: boolean; structuredContent?: { file: { name: string } } };
      expect(inside.isError).toBeUndefined();
      const name = inside.structuredContent?.file.name ?? '';
      expect(fs.existsSync(path.join(root, 'out', name))).toBe(true);

      const refused = (await h.client.callTool({
        name: 'render_formula',
        arguments: { tex, outDir: outside },
      })) as { isError?: boolean; structuredContent?: { error: { name: string } } };
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent?.error.name).toBe('OutDirError');
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      await h.close();
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('a relative or missing --out-root exits 64 naming the flag, with nothing on stdout', () => {
    for (const argv of [['--out-root', 'relative'], ['--out-root']]) {
      const p = spawnSync(process.execPath, [bin, ...argv], { encoding: 'utf8' });
      expect(p.status).toBe(64);
      expect(p.stdout).toBe('');
      expect(p.stderr).toContain('--out-root');
    }
  });

  test('with --allow-apply: apply is listed', async () => {
    const h = await over(['--allow-apply']);
    try {
      expect((await h.client.listTools()).tools.map((t) => t.name)).toContain('apply');
    } finally {
      await h.close();
    }
  });

  test('an unknown argument exits 64 with usage on stderr and nothing on stdout', () => {
    const p = spawnSync(process.execPath, [bin, '--allow-aply'], { encoding: 'utf8' });
    expect(p.status).toBe(64);
    expect(p.stdout).toBe('');
    expect(p.stderr).toContain('unknown argument: --allow-aply');
    expect(p.stderr).toContain('usage: cfq-mcp [--allow-apply]');
  });

  test('--help exits 0 with usage on stderr and nothing on stdout', () => {
    const p = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
    expect(p.status).toBe(0);
    expect(p.stdout).toBe('');
    expect(p.stderr).toContain('usage: cfq-mcp');
  });
});
