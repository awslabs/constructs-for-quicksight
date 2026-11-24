// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { connect, callTool } from './helpers/connect';
import { lineageBody } from './helpers/lineage_body';
import { ordersTable } from './helpers/fixtures';
import { MAX_DEFINITION_BYTES } from '../src/limits';
import { createServer, parseArgs, readyLine, toolsFor, TOOLS, UsageError } from '../src/server';

describe('server', () => {
  test('tools/list contains validate_definition with its input shape', async () => {
    const h = await connect();
    try {
      const { tools } = await h.client.listTools();
      const t = tools.find((x) => x.name === 'validate_definition');
      expect(t).toBeDefined();
      const props = (
        t!.inputSchema as { properties: { [key: string]: unknown }; required?: string[] }
      ).properties;
      expect(Object.keys(props).sort()).toEqual([
        'datasetSchemas',
        'definition',
        'resourceId',
        'resourceType',
        'schema',
      ]);
      expect((t!.inputSchema as { required?: string[] }).required?.sort()).toEqual([
        'definition',
        'resourceId',
        'resourceType',
      ]);
    } finally {
      await h.close();
    }
  });

  test('tools/list names the busy case of render_formula as a RenderBusyError', async () => {
    const h = await connect();
    try {
      const { tools } = await h.client.listTools();
      const t = tools.find((x) => x.name === 'render_formula');
      expect(t).toBeDefined();
      const description = t!.description ?? '';
      expect(description).toContain(
        'a call past the render concurrency bound is an error named RenderBusyError, to be retried, not a finding',
      );
      expect(description).not.toContain('finds the server already running its limit of renders');
    } finally {
      await h.close();
    }
  });

  test('every tool in the table has a unique snake_case name and a network class', () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of TOOLS) {
      expect(t.name).toMatch(/^[a-z]+(_[a-z]+)*$/);
      expect(['none', 'read', 'write']).toContain(t.network);
    }
  });

  test('toolsFor hides tools that require --allow-apply unless the flag is set', () => {
    expect(toolsFor({ allowApply: false }).every((t) => !t.requiresAllowApply)).toBe(true);
    expect(toolsFor({ allowApply: true }).length).toBe(TOOLS.length);
  });

  describe("every tool's arguments are bounded", () => {
    // The smallest schema-valid argument object per tool, with one string field set to `pad`. A tool without an
    // entry fails the coverage test below, so a new tool must add its fixture here.
    const FIXTURES: { [tool: string]: (pad: string) => { [key: string]: unknown } } = {
      validate_definition: (pad) => ({
        resourceType: 'Dashboard',
        resourceId: pad,
        definition: { Sheets: [] },
      }),
      check_expression: (pad) => ({ expression: pad, schema: [] }),
      infer_types: (pad) => ({ expressions: [pad], schema: [] }),
      simulate_dataprep: (pad) => ({
        input: ordersTable,
        chain: { version: 'v2', json: { orders: { Alias: pad } } },
      }),
      synth_cli_plan: (pad) => ({ assemblyDir: pad }),
      import_dashboard: (pad) => ({ id: pad, kind: 'dashboard' }),
      lineage_payload: (pad) => ({ body: lineageBody, dashboardId: pad }),
      lineage_url: (pad) => ({ body: lineageBody, dashboardId: pad, viewerUrl: 'https://x' }),
      lineage_markdown: (pad) => ({
        body: { ...lineageBody, topics: [{ name: pad, datasets: [], questions: [] }] },
      }),
      render_formula: (pad) => ({ tex: pad }),
      apply: (pad) => ({ planPath: pad, planSha256: 'a'.repeat(64) }),
    };

    test('the fixture table covers every tool in TOOLS and nothing else', () => {
      expect(Object.keys(FIXTURES).sort()).toEqual(TOOLS.map((t) => t.name).sort());
    });

    test.each(TOOLS.map((t) => t.name))(
      '%s refuses an argument object over 5 MiB before its handler runs',
      async (tool) => {
        const h = await connect({ allowApply: true });
        try {
          const pad = 'x'.repeat(MAX_DEFINITION_BYTES);
          const r = await callTool(h.client, tool, FIXTURES[tool](pad));
          expect(r.isError).toBe(true);
          const error = (r.structuredContent as { error: { name: string; message: string } }).error;
          expect(error.name).toBe('InputTooLargeError');
          expect(error.message).toMatch(
            new RegExp(`^${tool} arguments is \\d+ bytes of JSON; the limit is 5242880 bytes$`),
          );
          expect(r.content).toHaveLength(1);
          expect(r.content[0].text).toBe(error.message);
        } finally {
          await h.close();
        }
      },
    );

    test.each(TOOLS.filter((t) => t.network === 'none').map((t) => t.name))(
      'control: %s with an unpadded fixture is not refused as too large',
      async (tool) => {
        const h = await connect();
        try {
          const r = await callTool(h.client, tool, FIXTURES[tool]('1'));
          const error = (r.structuredContent as { error?: { name: string } } | undefined)?.error;
          expect(error?.name).not.toBe('InputTooLargeError');
        } finally {
          await h.close();
        }
      },
    );
  });

  test('parseArgs accepts only --allow-apply and --help', () => {
    expect(parseArgs([])).toEqual({ allowApply: false, help: false });
    expect(parseArgs(['--allow-apply'])).toEqual({ allowApply: true, help: false });
    expect(parseArgs(['-h'])).toEqual({ allowApply: false, help: true });
    expect(() => parseArgs(['--allow-aply'])).toThrow(UsageError);
    expect(() => parseArgs(['--allow-aply'])).toThrow(/unknown argument: --allow-aply/);
  });

  // The --out-root flag, its ready line and the old spelling's refusal are pinned in out_root.test.ts.
  test('the ready line names the out root only when one is set', () => {
    expect(readyLine(false)).not.toContain('out-root');
  });

  test('createServer refuses an out root that does not exist', () => {
    expect(() => createServer({ allowApply: false, outRoot: '/no/such/dir/anywhere' })).toThrow(
      UsageError,
    );
  });
});
