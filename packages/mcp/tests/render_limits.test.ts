// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { connect, callTool } from './helpers/connect';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RenderResourceLimits, ServerOptions } from '../src/index';
import { katexPin, renderWithBudget } from '../src/tools/render_formula';
import {
  MAX_CONCURRENT_RENDERS,
  MAX_QUEUED_RENDERS,
  MAX_RENDERED_HTML_BYTES,
  RENDER_TIMEOUT_MS,
  RENDER_WORKER_RESOURCE_LIMITS,
} from '../src/limits';

const base = {
  tex: '\\frac{a}{b}',
  displayMode: false,
  budgetMs: RENDER_TIMEOUT_MS * 15,
  maxHtmlBytes: MAX_RENDERED_HTML_BYTES,
  maxExpand: 1000,
};

// A heap too small for a deep, wide formula but large enough for the worker to start: the worker runs out of memory
// while rendering, which is the path Node reports as ERR_WORKER_OUT_OF_MEMORY.
const TIGHT = { maxOldGenerationSizeMb: 24, maxYoungGenerationSizeMb: 4 };
const HEAVY_TEX = '\\frac{\\frac{a}{b}}{c}+'.repeat(2800) + 'x';

describe('render_formula worker limits', () => {
  test('the worker heap is capped at 256 MiB old / 32 MiB young', () => {
    expect(RENDER_WORKER_RESOURCE_LIMITS).toEqual({
      maxOldGenerationSizeMb: 256,
      maxYoungGenerationSizeMb: 32,
    });
  });

  test('the concurrency bound is small', () => {
    expect(MAX_CONCURRENT_RENDERS).toBeGreaterThanOrEqual(1);
    expect(MAX_CONCURRENT_RENDERS).toBeLessThanOrEqual(4);
  });

  test('renderWithBudget itself holds no count: the slots belong to the server', async () => {
    const pin = katexPin();
    const outcomes = await Promise.all(
      Array.from({ length: MAX_CONCURRENT_RENDERS + 1 }, () => renderWithBudget(base, pin)),
    );
    expect(outcomes.every((o) => o.kind === 'html')).toBe(true);
  });

  test('a finished render frees its slot', async () => {
    const pin = katexPin();
    for (let i = 0; i < MAX_CONCURRENT_RENDERS + 2; i++) {
      expect((await renderWithBudget(base, pin)).kind).toBe('html');
    }
  });

  test('a trivial TeX renders to html under the TIGHT limits, so the worker can start there', async () => {
    const outcome = await renderWithBudget({ ...base, resourceLimits: TIGHT }, katexPin());
    expect(outcome.kind).toBe('html');
  });

  test('a worker that allocates until it is out of memory is an outOfMemory outcome and frees its slot', async () => {
    // Deterministic: the worker script is replaced by one that never stops allocating, so the result does not
    // depend on how much heap KaTeX needs for a formula.
    const dir = mkdtempSync(join(tmpdir(), 'cfq-oom-'));
    const workerFile = join(dir, 'allocate.js');
    writeFileSync(
      workerFile,
      'const keep = [];\nfor (;;) keep.push(new Array(100000).fill(Math.random()));\n',
    );
    try {
      const pin = katexPin();
      const outcome = await renderWithBudget({ ...base, resourceLimits: TIGHT, workerFile }, pin);
      expect(outcome).toEqual({ kind: 'outOfMemory', limitMb: TIGHT.maxOldGenerationSizeMb });
      expect((await renderWithBudget(base, pin)).kind).toBe('html');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Heap-dependent: whether HEAVY_TEX exhausts a 24 MiB heap depends on the V8 version, so this case checks the
  // path through the tool and the other one above carries the deterministic proof.
  test('through the tool (heap-dependent): the memory limit is a finding, not a thrown error', async () => {
    const h = await connect({
      renderResourceLimits: TIGHT,
      renderTimeoutMs: 60_000,
    });
    try {
      const r = await callTool(h.client, 'render_formula', { tex: HEAVY_TEX });
      expect(r.isError).toBeUndefined();
      const out = r.structuredContent as { finding?: { message: string } };
      expect(out.finding?.message).toMatch(/memory/);
    } finally {
      await h.close();
    }
  });

  test('through the tool: overflow calls come back as a RenderBusyError, not a finding', async () => {
    const h = await connect({ renderTimeoutMs: 60_000, maxConcurrentRenders: 1 });
    try {
      const results = await Promise.all(
        Array.from({ length: MAX_QUEUED_RENDERS + 3 }, () =>
          callTool(h.client, 'render_formula', { tex: 'x^2' }),
        ),
      );
      const refused = results.filter((r) => r.isError === true);
      expect(refused.length).toBeGreaterThanOrEqual(1);
      for (const r of refused) {
        const sc = r.structuredContent as {
          error?: { name: string; message: string };
          finding?: unknown;
        };
        expect(sc.finding).toBeUndefined();
        expect(sc.error?.name).toBe('RenderBusyError');
        expect(sc.error?.message).toMatch(/already running/);
      }
      for (const r of results.filter((x) => x.isError !== true)) {
        expect((r.structuredContent as { finding?: unknown }).finding).toBeUndefined();
      }
      expect(
        results.some((r) => (r.structuredContent as { html?: string }).html !== undefined),
      ).toBe(true);
    } finally {
      await h.close();
    }
  });
});

describe('public option types', () => {
  test('ServerOptions.renderResourceLimits names a type the package index exports', () => {
    const limits: RenderResourceLimits = RENDER_WORKER_RESOURCE_LIMITS;
    const options: Pick<ServerOptions, 'renderResourceLimits'> = { renderResourceLimits: limits };
    const named: RenderResourceLimits | undefined = options.renderResourceLimits;
    expect(named).toEqual({ maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 });
  });

  test('the package index re-exports the type (read as text; jest does not type-check)', () => {
    const index = readFileSync(join(__dirname, '..', 'src', 'index.ts'), 'utf8');
    const reexport = /export\s+type\s*\{[^}]*\bRenderResourceLimits\b[^}]*\}\s*from\s*'\.\/limits'/;
    expect(index).toMatch(reexport);
  });
});
