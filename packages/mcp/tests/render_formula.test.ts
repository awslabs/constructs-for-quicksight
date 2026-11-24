// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { connect, callTool } from './helpers/connect';
import {
  INLINE_LIMIT_BYTES,
  KatexDigestError,
  KatexManifestError,
  KatexMissingError,
  KatexVersionError,
  checkKatexPin,
  katexPin,
  loadKatex,
  renderWithBudget,
} from '../src/tools/render_formula';
import {
  MAX_RENDERED_HTML_BYTES,
  MAX_TEX_BYTES,
  RENDER_TIMEOUT_MS,
  createRenderGate,
} from '../src/limits';

const SHA_NAME = /^[0-9a-f]{64}\.html$/;

describe('render_formula', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  let outDir: string;
  beforeEach(async () => {
    outDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-formula-')));
    // Renders of large pages are slow on a loaded machine; the tests that pin the 2 s bound itself build their own server.
    h = await connect({ outRoot: outDir, renderTimeoutMs: 60_000 });
  });
  afterEach(async () => {
    await h.close();
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  test('is listed', async () => {
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).toContain('render_formula');
  });

  test('a plain formula renders inline and returns the prepared TeX', async () => {
    const r = await callTool(h.client, 'render_formula', { tex: '\\frac{a}{b}' });
    expect(r.isError).toBeUndefined();
    const out = r.structuredContent as { html: string; prepared: string; file?: unknown };
    expect(out.html).toContain('class="katex"');
    expect(out.prepared).toBe('\\frac{a}{b}');
    expect(out.file).toBeUndefined();
  });

  test('a chip reference is prepared into a colorbox before KaTeX sees it', async () => {
    const r = await callTool(h.client, 'render_formula', {
      tex: '\\chipref{Units_Sold} \\times 2',
    });
    const out = r.structuredContent as { html: string; prepared: string };
    expect(out.prepared).toMatch(/^\\colorbox\{#[0-9A-F]{6}\}/);
    expect(out.prepared).toContain('Units\\_Sold');
    expect(out.html).toContain('Units_Sold');
  });

  test('display mode changes the output', async () => {
    const inline = await callTool(h.client, 'render_formula', { tex: 'x^2' });
    const display = await callTool(h.client, 'render_formula', { tex: 'x^2', displayMode: true });
    expect((inline.structuredContent as { html: string }).html).not.toContain('katex-display');
    expect((display.structuredContent as { html: string }).html).toContain('katex-display');
  });

  test('\\href renders as the error span, never as a link (trust is off)', async () => {
    const r = await callTool(h.client, 'render_formula', {
      tex: '\\href{https://example.com}{click}',
    });
    expect(r.isError).toBeUndefined();
    const html = (r.structuredContent as { html: string }).html;
    expect(html).not.toMatch(/<a[\s>]/);
    expect(html).not.toContain('href=');
    expect(html).toContain('#cc0000');
  });

  test('a strict-mode violation is a finding, and the same TeX renders when the rule does not apply', async () => {
    const accented = String.fromCharCode(233);
    const tex = `${accented} + 1`;
    const refused = await callTool(h.client, 'render_formula', { tex });
    expect(refused.isError).toBeUndefined();
    const out = refused.structuredContent as {
      finding?: { message: string };
      html?: string;
      prepared: string;
    };
    expect(out.finding?.message).toContain('unicodeTextInMathMode');
    expect(out.html).toBeUndefined();
    expect(out.prepared).toBe(tex);

    const control = await callTool(h.client, 'render_formula', {
      tex: `\\text{${accented}} + 1`,
    });
    const ok = control.structuredContent as { html?: string; finding?: unknown };
    expect(ok.html).toContain('class="katex"');
    expect(ok.finding).toBeUndefined();
  });

  test('TeX that KaTeX refuses is a finding with its message, not a crash', async () => {
    const r = await callTool(h.client, 'render_formula', { tex: '\\undefinedcommand' });
    expect(r.isError).toBeUndefined();
    const out = r.structuredContent as { finding: { message: string }; html?: string };
    expect(out.finding.message).toMatch(/^KaTeX parse error/);
    expect(out.html).toBeUndefined();
  });

  test('output over the inline limit is written to <sha256>.html under outDir; only the name, hash and size come back', async () => {
    const tex = 'x+'.repeat(1000) + 'x';
    const r = await callTool(h.client, 'render_formula', { tex, outDir });
    expect(r.isError).toBeUndefined();
    const out = r.structuredContent as {
      html?: string;
      file: { name: string; sha256: string; bytes: number };
    };
    expect(out.html).toBeUndefined();
    expect(out.file.bytes).toBeGreaterThan(INLINE_LIMIT_BYTES);
    expect(out.file.name).toMatch(SHA_NAME);
    expect(out.file.name).toBe(`${out.file.sha256}.html`);
    const written = fs.readFileSync(path.join(outDir, out.file.name));
    expect(written.length).toBe(out.file.bytes);
    expect(createHash('sha256').update(written).digest('hex')).toBe(out.file.sha256);
    expect(JSON.stringify(r)).not.toContain('class="katex"');
    expect(fs.readdirSync(outDir)).toEqual([out.file.name]);
  });

  test('the same TeX written twice names the same file', async () => {
    const tex = 'y+'.repeat(1000) + 'y';
    const a = await callTool(h.client, 'render_formula', { tex, outDir });
    const b = await callTool(h.client, 'render_formula', { tex, outDir });
    expect(a.structuredContent).toEqual(b.structuredContent);
    expect(fs.readdirSync(outDir)).toHaveLength(1);
  });

  test('inline: true returns large output inline and writes nothing', async () => {
    const tex = 'x+'.repeat(1000) + 'x';
    const r = await callTool(h.client, 'render_formula', { tex, inline: true });
    const out = r.structuredContent as { html: string; file?: unknown };
    expect(Buffer.byteLength(out.html)).toBeGreaterThan(INLINE_LIMIT_BYTES);
    expect(out.file).toBeUndefined();
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  test('large output with neither inline nor outDir is refused, naming both ways out', async () => {
    const r = await callTool(h.client, 'render_formula', { tex: 'x+'.repeat(1000) + 'x' });
    expect(r.isError).toBe(true);
    const err = (r.structuredContent as { error: { name: string; message: string } }).error;
    expect(err.name).toBe('OutDirRequiredError');
    expect(err.message).toContain('outDir');
    expect(err.message).toContain('inline');
  });

  test('a relative outDir is an input error naming the key, whatever the output size', async () => {
    for (const tex of ['x', 'x+'.repeat(1000) + 'x']) {
      const r = await callTool(h.client, 'render_formula', { tex, outDir: 'relative/dir' });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/^Input validation error/);
      expect(r.content[0].text).toContain('outDir');
    }
    expect(fs.existsSync(path.join(process.cwd(), 'relative'))).toBe(false);
  });

  test('inline: true together with outDir is an input error, and nothing is written', async () => {
    const r = await callTool(h.client, 'render_formula', {
      tex: 'x+'.repeat(1000) + 'x',
      inline: true,
      outDir,
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/^Input validation error/);
    expect(r.content[0].text).toContain('inline');
    expect(r.content[0].text).toContain('outDir');
    expect(fs.readdirSync(outDir)).toEqual([]);
    // inline: false with outDir is not the refused pair.
    const fine = await callTool(h.client, 'render_formula', {
      tex: 'x+'.repeat(1000) + 'x',
      inline: false,
      outDir,
    });
    expect(fine.isError).toBeUndefined();
  });

  describe('the written file', () => {
    const tex = 'z+'.repeat(1500) + 'z';

    async function htmlOf(): Promise<{ html: string; sha256: string }> {
      const r = await callTool(h.client, 'render_formula', { tex, inline: true });
      const html = (r.structuredContent as { html: string }).html;
      return { html, sha256: createHash('sha256').update(html, 'utf8').digest('hex') };
    }

    test('a truncated file under the hash name is replaced, the result says so, and the next call succeeds', async () => {
      const { html, sha256 } = await htmlOf();
      fs.writeFileSync(path.join(outDir, `${sha256}.html`), html.slice(0, 100));
      const first = await callTool(h.client, 'render_formula', { tex, outDir });
      expect(first.isError).toBeUndefined();
      const file = (
        first.structuredContent as {
          file: { name: string; sha256: string; bytes: number; replaced?: boolean };
        }
      ).file;
      expect(file).toEqual({
        name: `${sha256}.html`,
        sha256,
        bytes: Buffer.byteLength(html, 'utf8'),
        replaced: true,
      });
      expect(fs.readFileSync(path.join(outDir, file.name), 'utf8')).toBe(html);
      expect(fs.readdirSync(outDir)).toEqual([file.name]);
      const second = await callTool(h.client, 'render_formula', { tex, outDir });
      expect(second.isError).toBeUndefined();
      expect((second.structuredContent as { file: { replaced?: boolean } }).file.replaced).toBe(
        undefined,
      );
    });

    test('a file with the same bytes is reused, not rewritten', async () => {
      const { html, sha256 } = await htmlOf();
      const target = path.join(outDir, `${sha256}.html`);
      fs.writeFileSync(target, html);
      const before = fs.statSync(target);
      const r = await callTool(h.client, 'render_formula', { tex, outDir });
      expect(r.isError).toBeUndefined();
      const file = (r.structuredContent as { file: { replaced?: boolean; sha256: string } }).file;
      expect(file.sha256).toBe(sha256);
      expect(file.replaced).toBeUndefined();
      expect(fs.statSync(target).ino).toBe(before.ino);
      expect(fs.readdirSync(outDir)).toEqual([`${sha256}.html`]);
    });

    test('a write that fails partway leaves no <sha256>.html and no temporary behind, and the next call succeeds', async () => {
      const { sha256 } = await htmlOf();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const nodeFs = require('node:fs') as typeof import('node:fs');
      const real = nodeFs.writeFileSync;
      const spy = jest
        .spyOn(nodeFs, 'writeFileSync')
        .mockImplementation((file, data, ...rest: unknown[]) => {
          // A short write, then the failure a full disk or a killed process would cause.
          (real as (...a: unknown[]) => void)(file, String(data).slice(0, 10), ...rest);
          throw new Error('ENOSPC: no space left on device, write');
        });
      let r;
      let writes = 0;
      try {
        r = await callTool(h.client, 'render_formula', { tex, outDir });
        writes = spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
      expect(writes).toBe(1);
      expect(r.isError).toBe(true);
      expect(fs.existsSync(path.join(outDir, `${sha256}.html`))).toBe(false);
      expect(fs.readdirSync(outDir)).toEqual([]);
      const again = await callTool(h.client, 'render_formula', { tex, outDir });
      expect(again.isError).toBeUndefined();
      expect(fs.readdirSync(outDir)).toEqual([`${sha256}.html`]);
    });

    test('a link at the hash name is refused by the confinement helper and nothing is written through it', async () => {
      const { sha256 } = await htmlOf();
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-outside-'));
      try {
        const victim = path.join(outside, 'victim.txt');
        fs.writeFileSync(victim, 'untouched');
        fs.symlinkSync(victim, path.join(outDir, `${sha256}.html`));
        const r = await callTool(h.client, 'render_formula', { tex, outDir });
        expect(r.isError).toBe(true);
        const err = (r.structuredContent as { error: { name: string; message: string } }).error;
        expect(err.name).toBe('OutDirError');
        expect(err.message).toContain('symlink');
        expect(fs.readFileSync(victim, 'utf8')).toBe('untouched');
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    test('the file result carries no prepared TeX; the inline result does', async () => {
      const file = await callTool(h.client, 'render_formula', { tex, outDir });
      expect((file.structuredContent as { prepared?: string }).prepared).toBeUndefined();
      const inline = await callTool(h.client, 'render_formula', { tex, inline: true });
      expect((inline.structuredContent as { prepared?: string }).prepared).toBe(tex);
    });

    test('a missing outDir is made, nested, after the confinement check', async () => {
      const nested = path.join(outDir, 'made', 'deep');
      const r = await callTool(h.client, 'render_formula', { tex, outDir: nested });
      expect(r.isError).toBeUndefined();
      expect(fs.readdirSync(nested)).toHaveLength(1);
    });

    test('a refused outDir creates nothing: the confinement check runs before any mkdir', async () => {
      const climbing = `${outDir}${path.sep}a${path.sep}..${path.sep}b`;
      const r = await callTool(h.client, 'render_formula', { tex, outDir: climbing });
      expect(r.isError).toBe(true);
      const err = (r.structuredContent as { error: { name: string; message: string } }).error;
      expect(err.name).toBe('OutDirError');
      expect(err.message).toContain('..');
      expect(fs.readdirSync(outDir)).toEqual([]);
    });
  });

  describe('size limits', () => {
    test('TeX of exactly 64 KiB renders; one byte more is refused with TexTooLargeError', async () => {
      const atLimit = 'x' + ' '.repeat(MAX_TEX_BYTES - 1);
      expect(Buffer.byteLength(atLimit)).toBe(MAX_TEX_BYTES);
      const ok = await callTool(h.client, 'render_formula', { tex: atLimit, inline: true });
      expect(ok.isError).toBeUndefined();
      expect((ok.structuredContent as { html: string }).html).toContain('class="katex"');

      const over = await callTool(h.client, 'render_formula', { tex: atLimit + ' ' });
      expect(over.isError).toBe(true);
      const err = (over.structuredContent as { error: { name: string; message: string } }).error;
      expect(err.name).toBe('TexTooLargeError');
      expect(err.message).toContain(String(MAX_TEX_BYTES + 1));
      expect(err.message).toContain(String(MAX_TEX_BYTES));
    });

    test('a page over 1 MiB is a finding naming both sizes, before the inline or file choice', async () => {
      const tex = '\\frac{\\frac{a}{b}}{c}+'.repeat(2800) + 'x';
      expect(Buffer.byteLength(tex)).toBeLessThanOrEqual(MAX_TEX_BYTES);
      for (const extra of [{ inline: true }, { outDir }, {}]) {
        const r = await callTool(h.client, 'render_formula', { tex, ...extra });
        expect(r.isError).toBeUndefined();
        const out = r.structuredContent as {
          finding?: { message: string };
          html?: string;
          file?: unknown;
          prepared?: string;
        };
        expect(out.finding?.message).toMatch(
          new RegExp(
            `^the rendered output is \\d+ bytes, over the ${MAX_RENDERED_HTML_BYTES}-byte limit`,
          ),
        );
        const size = Number(/is (\d+) bytes/.exec(out.finding?.message ?? '')?.[1]);
        expect(size).toBeGreaterThan(MAX_RENDERED_HTML_BYTES);
        expect(out.html).toBeUndefined();
        expect(out.file).toBeUndefined();
        expect(out.prepared).toBeUndefined();
      }
      expect(fs.readdirSync(outDir)).toEqual([]);
    });
  });

  test('schema refusals name the key: empty tex, unknown key, wrong type', async () => {
    const empty = await callTool(h.client, 'render_formula', { tex: '' });
    expect(empty.isError).toBe(true);
    expect(empty.content[0].text).toMatch(/^Input validation error/);
    expect(empty.content[0].text).toContain('tex');

    const typo = await callTool(h.client, 'render_formula', { tex: 'x', outdir: outDir });
    expect(typo.isError).toBe(true);
    expect(typo.content[0].text).toContain('outdir');

    const wrong = await callTool(h.client, 'render_formula', { tex: 'x', displayMode: 'yes' });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0].text).toContain('displayMode');
  });

  test('macros do not leak between calls', async () => {
    const def = await callTool(h.client, 'render_formula', { tex: '\\gdef\\leak{Q}\\leak' });
    expect(def.isError).toBeUndefined();
    const after = await callTool(h.client, 'render_formula', { tex: '\\leak' });
    const out = after.structuredContent as { finding?: { message: string } };
    expect(out.finding?.message).toContain('\\leak');
  });

  describe('render time bound', () => {
    const MAX_EXPAND = 1000;

    test('a macro-amplified render is terminated at RENDER_TIMEOUT_MS and returned as a finding, and the server still answers', async () => {
      // 999 expansions of a 1000-atom macro: inside KaTeX's own expansion count, far past what the page-size cap bounds.
      const tex = '\\def\\a{' + 'x'.repeat(1000) + '}' + '\\a'.repeat(999);
      expect(Buffer.byteLength(tex)).toBeLessThanOrEqual(MAX_TEX_BYTES);
      // The worker gets a heap far above the default 256 MiB cap, so the 2 s wall-clock bound is the limit that trips.
      // Under the default cap the same input can run out of memory first on a machine where the heap fills in under 2 s,
      // which is a different finding.
      const bounded = await connect({
        outRoot: outDir,
        renderResourceLimits: { maxOldGenerationSizeMb: 2048, maxYoungGenerationSizeMb: 64 },
      });
      const started = Date.now();
      const r = await callTool(bounded.client, 'render_formula', { tex, inline: true });
      const elapsed = Date.now() - started;
      await bounded.close();
      expect(r.isError).toBeUndefined();
      const out = r.structuredContent as {
        finding?: { message: string };
        html?: string;
        prepared?: string;
      };
      expect(out.finding?.message).toMatch(/^rendering did not finish within 2000 ms/);
      expect(out.html).toBeUndefined();
      expect(out.prepared).toBeUndefined();
      expect(elapsed).toBeLessThan(RENDER_TIMEOUT_MS + 2000);

      const after = await callTool(h.client, 'render_formula', { tex: 'x^2' });
      expect((after.structuredContent as { html: string }).html).toContain('class="katex"');
    }, 30000);

    test('a render past the wall-clock budget is a finding naming the budget; the same input inside the budget renders', async () => {
      loadKatex();
      const tex = 'x+'.repeat(3000) + 'x';
      const limits = {
        displayMode: false,
        maxHtmlBytes: MAX_RENDERED_HTML_BYTES,
        maxExpand: MAX_EXPAND,
      };
      const started = Date.now();
      const tight = await renderWithBudget({ tex, budgetMs: 1, ...limits }, katexPin());
      expect(tight).toEqual({ kind: 'timeout', ms: 1 });
      expect(Date.now() - started).toBeLessThan(1000);

      const roomy = await renderWithBudget(
        { tex, budgetMs: RENDER_TIMEOUT_MS, ...limits },
        katexPin(),
      );
      expect(roomy.kind).toBe('html');
    });

    test('the budget counts the render, not the worker start: a small formula renders inside a budget shorter than a cold start', async () => {
      loadKatex();
      const outcome = await renderWithBudget(
        {
          tex: 'x',
          displayMode: false,
          budgetMs: 100,
          maxHtmlBytes: MAX_RENDERED_HTML_BYTES,
          maxExpand: MAX_EXPAND,
        },
        katexPin(),
      );
      expect(outcome.kind).toBe('html');
    });

    test('an oversize page is refused inside the worker and never crosses the boundary', async () => {
      loadKatex();
      const tex = '\\frac{a}{b}+'.repeat(40) + 'x';
      const base = { tex, displayMode: false, budgetMs: RENDER_TIMEOUT_MS, maxExpand: MAX_EXPAND };
      const small = await renderWithBudget({ ...base, maxHtmlBytes: 1024 }, katexPin());
      expect(small.kind).toBe('tooLarge');
      expect((small as { bytes: number }).bytes).toBeGreaterThan(1024);
      expect('html' in small).toBe(false);

      const control = await renderWithBudget(
        { ...base, maxHtmlBytes: MAX_RENDERED_HTML_BYTES },
        katexPin(),
      );
      expect(control.kind).toBe('html');
    });

    test('a legitimate macro still renders inside the bound', async () => {
      const r = await callTool(h.client, 'render_formula', { tex: '\\gdef\\leak{Q}\\leak' });
      expect(r.isError).toBeUndefined();
      const out = r.structuredContent as { html?: string; finding?: unknown };
      expect(out.finding).toBeUndefined();
      expect(out.html).toContain('Q');
    });
  });

  describe('render concurrency is bounded per server', () => {
    type Out = { html?: string; finding?: unknown; error?: { name: string } };
    const render = (client: Awaited<ReturnType<typeof connect>>['client']) =>
      callTool(client, 'render_formula', { tex: 'x^2', inline: true });

    test('three parallel renders on one server all complete: the third waits for a slot', async () => {
      const server = await connect({ renderTimeoutMs: 60_000 });
      try {
        const results = await Promise.all([
          render(server.client),
          render(server.client),
          render(server.client),
        ]);
        for (const r of results) {
          expect(r.isError).toBeUndefined();
          expect((r.structuredContent as Out).html).toContain('class="katex"');
        }
      } finally {
        await server.close();
      }
    }, 60000);

    test('two servers in one process do not share a counter', async () => {
      const a = await connect({ renderTimeoutMs: 60_000, maxConcurrentRenders: 1 });
      const b = await connect({ renderTimeoutMs: 60_000, maxConcurrentRenders: 1 });
      try {
        const results = await Promise.all([
          render(a.client),
          render(a.client),
          render(b.client),
          render(b.client),
        ]);
        for (const r of results) {
          expect(r.isError).toBeUndefined();
          expect((r.structuredContent as Out).html).toContain('class="katex"');
        }
      } finally {
        await a.close();
        await b.close();
      }
    }, 60000);

    test('a call past the queue bound is an isError RenderBusyError with no finding, and another server is unaffected', async () => {
      const crowded = await connect({ renderTimeoutMs: 60_000, maxConcurrentRenders: 1 });
      const other = await connect({ renderTimeoutMs: 60_000, maxConcurrentRenders: 1 });
      try {
        const calls = Array.from({ length: 7 }, () => render(crowded.client));
        const bystander = render(other.client);
        const results = await Promise.all(calls);
        const refused = results.filter((r) => r.isError === true);
        expect(refused.length).toBeGreaterThanOrEqual(1);
        for (const r of refused) {
          const out = r.structuredContent as Out;
          expect(out.finding).toBeUndefined();
          expect(out.error?.name).toBe('RenderBusyError');
        }
        expect(results.filter((r) => r.isError !== true).length).toBeGreaterThanOrEqual(5);
        const unaffected = await bystander;
        expect(unaffected.isError).toBeUndefined();
        expect((unaffected.structuredContent as Out).html).toContain('class="katex"');
      } finally {
        await crowded.close();
        await other.close();
      }
    }, 60000);

    test('the gate hands slots to waiters in order and refuses a wait that outlasts its budget', async () => {
      const gate = createRenderGate(1, 2);
      const first = await gate.acquire(1000);
      expect(first).toBeDefined();
      const order: string[] = [];
      const second = gate.acquire(1000).then((release) => {
        order.push('second');
        return release;
      });
      const third = gate.acquire(1000).then((release) => {
        order.push('third');
        return release;
      });
      // The queue holds two; a fourth caller is refused at once.
      expect(await gate.acquire(1000)).toBeUndefined();
      first?.();
      const secondRelease = await second;
      expect(order).toEqual(['second']);
      secondRelease?.();
      const thirdRelease = await third;
      expect(order).toEqual(['second', 'third']);
      // With the slot held and room in the queue, a short wait ends as a refusal after about its budget.
      const started = Date.now();
      expect(await gate.acquire(50)).toBeUndefined();
      expect(Date.now() - started).toBeGreaterThanOrEqual(40);
      thirdRelease?.();
      const reuse = await gate.acquire(1000);
      expect(reuse).toBeDefined();
      reuse?.();
    });
  });

  describe('file output is confined under --out-root', () => {
    const large = 'x+'.repeat(1000) + 'x';
    let outside: string;
    beforeEach(() => {
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-outside-'));
    });
    afterEach(() => {
      fs.rmSync(outside, { recursive: true, force: true });
    });

    function errorOf(r: { structuredContent?: unknown }): { name: string; message: string } {
      return (r.structuredContent as { error: { name: string; message: string } }).error;
    }

    test('an outDir under the root is written, nested, and the file hashes to its name', async () => {
      const target = path.join(outDir, 'a', 'b');
      const r = await callTool(h.client, 'render_formula', { tex: large, outDir: target });
      expect(r.isError).toBeUndefined();
      const file = (r.structuredContent as { file: { name: string; sha256: string } }).file;
      const written = fs.readFileSync(path.join(fs.realpathSync(outDir), 'a', 'b', file.name));
      expect(createHash('sha256').update(written).digest('hex')).toBe(file.sha256);
    });

    test('an outDir that climbs out of the root is refused naming both paths, and nothing is written outside', async () => {
      const parent = path.dirname(outDir);
      const escape = `${outDir}${path.sep}..${path.sep}escape`;
      const r = await callTool(h.client, 'render_formula', { tex: large, outDir: escape });
      expect(r.isError).toBe(true);
      const err = errorOf(r);
      expect(err.name).toBe('OutDirError');
      expect(err.message).toContain(path.join(parent, 'escape'));
      expect(err.message).toContain(outDir);
      expect(fs.existsSync(path.join(parent, 'escape'))).toBe(false);
    });

    test('an absolute directory elsewhere is refused', async () => {
      const r = await callTool(h.client, 'render_formula', { tex: large, outDir: outside });
      expect(r.isError).toBe(true);
      expect(errorOf(r).name).toBe('OutDirError');
      expect(fs.readdirSync(outside)).toEqual([]);
    });

    test('a symlink inside the root that points outside is refused, and nothing is written through it', async () => {
      fs.symlinkSync(outside, path.join(outDir, 'link'));
      const r = await callTool(h.client, 'render_formula', {
        tex: large,
        outDir: path.join(outDir, 'link', 'sub'),
      });
      expect(r.isError).toBe(true);
      expect(errorOf(r).name).toBe('OutDirError');
      expect(fs.readdirSync(outside)).toEqual([]);
    });

    test('a server started without the root refuses any outDir, whatever the output size, and writes nothing', async () => {
      const bare = await connect();
      try {
        for (const tex of ['x^2', large]) {
          const r = await callTool(bare.client, 'render_formula', { tex, outDir });
          expect(r.isError).toBe(true);
          const err = errorOf(r);
          expect(err.name).toBe('OutDirError');
          expect(err.message).toMatch(/needs the server started with --out-root/);
        }
        expect(fs.readdirSync(outDir)).toEqual([]);
        const inline = await callTool(bare.client, 'render_formula', { tex: 'x^2', inline: true });
        expect((inline.structuredContent as { html: string }).html).toContain('class="katex"');
      } finally {
        await bare.close();
      }
    });
  });

  describe('the KaTeX pin', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { VENDOR_DIR, ASSETS_DIR } = require('@cfq/widgets') as {
      VENDOR_DIR: string;
      ASSETS_DIR: string;
    };
    const realManifestPath = path.join(ASSETS_DIR, 'vendor-manifest.json');
    const realFile = path.join(VENDOR_DIR, 'katex', 'katex.min.js');
    const ENTRY = 'katex/katex.min.js';
    type Manifest = { versions: { [k: string]: string }; files: { [k: string]: string } };
    const readManifest = (): Manifest =>
      JSON.parse(fs.readFileSync(realManifestPath, 'utf8')) as Manifest;

    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-pin-'));
      fs.mkdirSync(path.join(dir, 'vendor', 'katex'), { recursive: true });
      fs.copyFileSync(realFile, path.join(dir, 'vendor', 'katex', 'katex.min.js'));
    });
    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    function location(manifest: unknown) {
      const manifestPath = path.join(dir, 'vendor-manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      return { vendorDir: path.join(dir, 'vendor'), manifestPath };
    }

    test('the installed file matches the manifest entry and version, read from the manifest', () => {
      const manifest = readManifest();
      expect(createHash('sha256').update(fs.readFileSync(realFile)).digest('hex')).toBe(
        manifest.files[ENTRY],
      );
      expect(loadKatex().version).toBe(manifest.versions.katex);
    });

    test('an unchanged copy with the real manifest loads', () => {
      expect(loadKatex(location(readManifest())).version).toBe(readManifest().versions.katex);
    });

    test('a planted sha mismatch is refused with KatexDigestError naming the file and both digests', () => {
      const manifest = readManifest();
      const planted = '0'.repeat(64);
      manifest.files[ENTRY] = planted;
      let caught: unknown;
      try {
        loadKatex(location(manifest));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(KatexDigestError);
      const message = (caught as Error).message;
      expect((caught as Error).name).toBe('KatexDigestError');
      expect(message).toContain(ENTRY);
      expect(message).toContain(planted);
      expect(message).toContain(readManifest().files[ENTRY]);
    });

    test('edited bytes are refused before they run', () => {
      const copy = path.join(dir, 'vendor', 'katex', 'katex.min.js');
      fs.appendFileSync(copy, '\nthrow new Error("the edited file ran");\n');
      expect(() => loadKatex(location(readManifest()))).toThrow(KatexDigestError);
    });

    test('a planted version mismatch is refused with KatexVersionError naming both versions', () => {
      const manifest = readManifest();
      manifest.versions.katex = '0.0.1';
      let caught: unknown;
      try {
        loadKatex(location(manifest));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(KatexVersionError);
      expect((caught as Error).message).toContain('0.0.1');
      expect((caught as Error).message).toContain(readManifest().versions.katex);
    });

    test('a manifest with no versions.katex is refused with a message naming the key', () => {
      const manifest = readManifest();
      delete manifest.versions.katex;
      let caught: unknown;
      try {
        loadKatex(location(manifest));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(KatexManifestError);
      expect((caught as Error).message).toContain('versions.katex');
    });

    test('a manifest with no files entry for the KaTeX script is refused with a message naming the entry', () => {
      const manifest = readManifest();
      delete manifest.files[ENTRY];
      let caught: unknown;
      try {
        loadKatex(location(manifest));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(KatexManifestError);
      expect((caught as Error).message).toContain(ENTRY);
    });

    test('a vendor directory with no KaTeX script is KatexMissingError, through loadKatex', () => {
      const empty = path.join(dir, 'empty');
      fs.mkdirSync(empty);
      let caught: unknown;
      try {
        loadKatex({ vendorDir: empty, manifestPath: realManifestPath });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(KatexMissingError);
      expect((caught as Error).message).toContain(path.join(empty, 'katex', 'katex.min.js'));
    });
  });

  test('a KaTeX version other than the manifest pin is refused, naming both', () => {
    let caught: unknown;
    try {
      checkKatexPin({ version: '0.1.0' }, '0.16.33');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(KatexVersionError);
    const message = (caught as Error).message;
    expect(message).toContain('0.1.0');
    expect(message).toContain('0.16.33');
  });
});
