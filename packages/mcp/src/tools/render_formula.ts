// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import * as z from 'zod/v4';
import { ASSETS_DIR, VENDOR_DIR, WIDGET_PAGE } from '@cfq/widgets';
import { defineTool } from './types';
import {
  OutDirError,
  OutDirRequiredError,
  outRootMissing,
  sha256Of,
  writeConfined,
} from './out_file';
import {
  RENDER_WORKER_RESOURCE_LIMITS,
  type RenderResourceLimits,
  MAX_RENDERED_HTML_BYTES,
  RENDER_TIMEOUT_MS,
  RenderBusyError,
  createRenderGate,
  assertTexWithinLimit,
  renderMemoryFinding,
  renderTimeoutFinding,
  renderedHtmlFinding,
} from '../limits';
import { ok } from '../result';

// The out-file errors live in out_file.ts, shared with import_dashboard; the names stay importable from here.
export { OutDirError, OutDirRequiredError, RenderBusyError };

/** Output at or under this many bytes comes back inline; anything larger goes to a file unless the caller asks for it inline. */
export const INLINE_LIMIT_BYTES = 4096;

/** The page's default background, so a chip reference gets the light palette. */
const BACKGROUND = '#FFFFFF';

/** The KaTeX script's key in the vendor manifest's `files` table. */
const KATEX_ENTRY = 'katex/katex.min.js';

export class KatexVersionError extends Error {
  constructor(found: string, pinned: string) {
    super(
      `the vendored KaTeX is version ${found}; the widget package pins ${pinned}. Run yarn workspace @cfq/widgets vendor.`,
    );
    this.name = 'KatexVersionError';
  }
}

export class KatexMissingError extends Error {
  constructor(file: string) {
    super(`the vendored KaTeX is missing at ${file}. Run yarn workspace @cfq/widgets vendor.`);
    this.name = 'KatexMissingError';
  }
}

export class KatexDigestError extends Error {
  constructor(file: string, expected: string, actual: string) {
    super(
      `${file} has sha256 ${actual}; the vendor manifest records ${expected} for ${KATEX_ENTRY}. Run yarn workspace @cfq/widgets vendor.`,
    );
    this.name = 'KatexDigestError';
  }
}

export class KatexManifestError extends Error {
  constructor(manifestPath: string, key: string) {
    super(
      `the vendor manifest ${manifestPath} has no ${key}. Run yarn workspace @cfq/widgets vendor.`,
    );
    this.name = 'KatexManifestError';
  }
}

interface Katex {
  readonly version: string;
  renderToString(tex: string, options: { [key: string]: unknown }): string;
}

/** Where the vendored KaTeX and the manifest that pins it live. */
export interface KatexLocation {
  readonly vendorDir: string;
  readonly manifestPath: string;
}

interface VendorManifest {
  versions?: { [name: string]: unknown };
  files?: { [name: string]: unknown };
}

const WIDGET_LOCATION: KatexLocation = {
  vendorDir: VENDOR_DIR,
  manifestPath: path.join(ASSETS_DIR, 'vendor-manifest.json'),
};

/** The loaded script reports the version the vendor manifest records for KaTeX. */
export function checkKatexPin(katex: { readonly version: string }, pinned: string): void {
  if (katex.version !== pinned) throw new KatexVersionError(katex.version, pinned);
}

/** The pinned script's location, expected digest and version: what the render worker re-checks before it runs the script. */
export interface KatexPin {
  readonly file: string;
  readonly expectedSha256: string;
  readonly version: string;
}

function loadPinned(location: KatexLocation): { katex: Katex; pin: KatexPin } {
  const file = path.join(location.vendorDir, 'katex', 'katex.min.js');
  if (!fs.existsSync(file)) throw new KatexMissingError(file);
  const manifest = JSON.parse(fs.readFileSync(location.manifestPath, 'utf8')) as VendorManifest;
  const version = manifest.versions?.katex;
  if (typeof version !== 'string')
    throw new KatexManifestError(location.manifestPath, 'versions.katex');
  const expected = manifest.files?.[KATEX_ENTRY];
  if (typeof expected !== 'string') {
    throw new KatexManifestError(location.manifestPath, `files["${KATEX_ENTRY}"]`);
  }
  // The manifest's per-file digest is the pin: the script is hashed before it is run, so bytes that differ never execute.
  const actual = sha256Of(fs.readFileSync(file));
  if (actual !== expected) throw new KatexDigestError(file, expected, actual);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const katex = require(file) as Katex;
  checkKatexPin(katex, version);
  return { katex, pin: { file, expectedSha256: expected, version } };
}

let loaded: { katex: Katex; pin: KatexPin } | undefined;

/** The widget package's vendored KaTeX, checked against its manifest once per process; a `location` loads and checks that one without caching. */
export function loadKatex(location?: KatexLocation): Katex {
  if (location !== undefined) return loadPinned(location).katex;
  loaded ??= loadPinned(WIDGET_LOCATION);
  return loaded.katex;
}

/** The pin of the widget package's KaTeX, checked on this thread first (a missing or mismatched vendor is refused before any worker starts). */
export function katexPin(): KatexPin {
  loadKatex();
  return (loaded as { pin: KatexPin }).pin;
}

/** Expansion limit passed to KaTeX: its own default, written out so the bound does not depend on the vendored version's default. */
const MAX_EXPAND = 1000;

/** How long a render worker may take to finish its setup before it is stopped; setup does not depend on the TeX, so this is not the render bound. */
const RENDER_WORKER_START_LIMIT_MS = 30_000;

/** The slots used when a tool context carries none (a handler called outside buildServer). */
const defaultRenderGate = createRenderGate();

export interface RenderInput {
  readonly tex: string;
  readonly displayMode: boolean;
  readonly budgetMs: number;
  readonly maxHtmlBytes: number;
  readonly maxExpand: number;
  /** Overrides RENDER_WORKER_RESOURCE_LIMITS; a test seam. */
  readonly resourceLimits?: RenderResourceLimits;
  /** Overrides the worker script; a test seam, so a test can make the worker misbehave on purpose. */
  readonly workerFile?: string;
}

/** What one render came to: the page, a page too large to hand back, KaTeX's own refusal, a worker fault, or the wall-clock bound. */
export type RenderOutcome =
  | { kind: 'html'; html: string; prepared: string; bytes: number }
  | { kind: 'tooLarge'; bytes: number }
  | { kind: 'parseError'; prepared: string; message: string }
  | { kind: 'error'; name: string; message: string }
  | { kind: 'timeout'; ms: number }
  | { kind: 'outOfMemory'; limitMb: number };

/**
 * Prepares and renders `input.tex` in a worker thread and settles on the first of: the worker's answer, the wall-clock
 * bound on the TeX-dependent work (counted from the worker's "ready" message, not from its creation; the worker is
 * terminated and the outcome is a timeout), a worker error, or the worker exiting without an
 * answer. One worker per call, so no state (KaTeX macros included) carries from one render to the next. The timer is
 * cleared and the worker terminated on every branch, so nothing is left running.
 */
export function renderWithBudget(input: RenderInput, pin: KatexPin): Promise<RenderOutcome> {
  const limits = input.resourceLimits ?? RENDER_WORKER_RESOURCE_LIMITS;
  return new Promise<RenderOutcome>((resolve) => {
    let settled = false;
    const worker = new Worker(input.workerFile ?? path.join(__dirname, 'render_worker.js'), {
      resourceLimits: { ...limits },
      workerData: {
        tex: input.tex,
        background: BACKGROUND,
        displayMode: input.displayMode,
        katexFile: pin.file,
        expectedSha256: pin.expectedSha256,
        pinnedVersion: pin.version,
        widgetPage: WIDGET_PAGE,
        maxExpand: input.maxExpand,
        maxHtmlBytes: input.maxHtmlBytes,
      },
    });
    const settle = (outcome: RenderOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // The promise settles only once the worker is gone, so the caller's slot is held while the thread is live.
      const done = (): void => resolve(outcome);
      worker.terminate().then(done, done);
    };
    // The wall-clock bound covers the TeX-dependent work only. It starts when the worker reports that its setup (loading
    // and checking the pinned script, compiling the widget page's code) is done, so a slow start on a loaded machine
    // never turns a render that fits the bound into a timeout. A worker that never gets that far is stopped by the
    // separate start limit and reported as a fault, not as a slow formula.
    let timer: NodeJS.Timeout = setTimeout(
      () =>
        settle({
          kind: 'error',
          name: 'RenderWorkerStartTimeout',
          message: `the render worker did not start within ${RENDER_WORKER_START_LIMIT_MS} ms`,
        }),
      RENDER_WORKER_START_LIMIT_MS,
    );
    worker.on('message', (message: RenderOutcome | { kind: 'ready' }) => {
      if (message.kind === 'ready') {
        if (settled) return;
        clearTimeout(timer);
        timer = setTimeout(() => settle({ kind: 'timeout', ms: input.budgetMs }), input.budgetMs);
        return;
      }
      settle(message);
    });
    worker.once('error', (err: Error & { code?: string }) =>
      settle(
        err.code === 'ERR_WORKER_OUT_OF_MEMORY'
          ? { kind: 'outOfMemory', limitMb: limits.maxOldGenerationSizeMb }
          : { kind: 'error', name: err.name || 'Error', message: err.message },
      ),
    );
    worker.once('exit', (code) =>
      settle({
        kind: 'error',
        name: 'RenderWorkerExit',
        message: `the render worker exited with code ${code} before answering`,
      }),
    );
  });
}

export const renderFormulaTool = defineTool({
  name: 'render_formula',
  title: 'Render a formula with the KaTeX the formula widget loads',
  description:
    'Prepares the TeX the way the formula widget page does (chip references become colored boxes, text-mode names are escaped, OR conditions in cases are split) and renders it with the vendored KaTeX, ' +
    'with trust off, strict mode on error, and no macros carried between calls. Returns { prepared, html } when the output is at most ' +
    `${INLINE_LIMIT_BYTES} bytes or inline is true; larger output is written to <sha256>.html under outDir (an absolute directory inside the server's --out-root; without that flag outDir is refused) and { file: { name, sha256, bytes } } comes back instead ` +
    '(file.replaced is true when a file of that name with other content was replaced). inline: true cannot be combined with outDir. ' +
    'TeX over 64 KiB is refused, a rendered page over 1 MiB is returned as { finding: { message } }, and rendering that does not finish within 2 s or runs out of worker memory is returned as { finding: { message } }. ' +
    'At most a fixed number of renders run at once per server and later calls wait inside the time budget of the call; a call past the render concurrency bound is an error named RenderBusyError, to be retried, not a finding. ' +
    'TeX that KaTeX refuses, strict-mode violations included, is returned as { finding: { message }, prepared }, not as an error. A KaTeX that differs from the vendor manifest in version or in sha256 is refused. Offline.',
  inputSchema: z
    .strictObject({
      tex: z.string().min(1),
      displayMode: z.boolean().optional(),
      inline: z.boolean().optional(),
      outDir: z
        .string()
        .min(1)
        .refine((value) => path.isAbsolute(value), { message: 'outDir must be an absolute path' })
        .optional(),
    })
    .refine((input) => !(input.inline === true && input.outDir !== undefined), {
      message: 'inline: true cannot be combined with outDir; pass one of them',
      path: ['outDir'],
    }),
  network: 'none',
  requiresAllowApply: false,
  async handler({ tex, displayMode, inline, outDir }, ctx) {
    assertTexWithinLimit(tex);
    if (outDir !== undefined && ctx.outRoot === undefined) throw outRootMissing();
    // Refused here, on this thread, before any worker starts: a missing or mismatched vendored KaTeX.
    const pin = katexPin();
    const budgetMs = ctx.renderTimeoutMs ?? RENDER_TIMEOUT_MS;
    const gate = ctx.renderGate ?? defaultRenderGate;
    // A call past this server's running limit waits its turn, at most for the time budget and behind a bounded queue.
    const release = await gate.acquire(budgetMs);
    if (release === undefined) throw new RenderBusyError(gate.limit, gate.queueLimit);
    let outcome: RenderOutcome;
    try {
      outcome = await renderWithBudget(
        {
          tex,
          displayMode: displayMode === true,
          budgetMs,
          maxHtmlBytes: MAX_RENDERED_HTML_BYTES,
          maxExpand: MAX_EXPAND,
          resourceLimits: ctx.renderResourceLimits,
        },
        pin,
      );
    } finally {
      release();
    }
    if (outcome.kind === 'timeout') {
      return ok({ finding: { message: renderTimeoutFinding(outcome.ms) } });
    }
    if (outcome.kind === 'outOfMemory') {
      return ok({ finding: { message: renderMemoryFinding(outcome.limitMb) } });
    }
    if (outcome.kind === 'tooLarge') {
      // The worker applies MAX_RENDERED_HTML_BYTES, so the finding text always exists here.
      const message =
        renderedHtmlFinding(outcome.bytes) ?? `the rendered output is ${outcome.bytes} bytes`;
      return ok({ finding: { message } });
    }
    if (outcome.kind === 'parseError') {
      return ok({ finding: { message: outcome.message }, prepared: outcome.prepared });
    }
    if (outcome.kind === 'error') {
      const err = new Error(outcome.message);
      err.name = outcome.name;
      throw err;
    }
    const { html, prepared, bytes: size } = outcome;
    if (inline === true || size <= INLINE_LIMIT_BYTES) return ok({ html, prepared });
    if (outDir === undefined || ctx.outRoot === undefined) {
      throw new OutDirRequiredError('the rendered output', size, INLINE_LIMIT_BYTES, {
        inlineAllowed: true,
        rootConfigured: ctx.outRoot !== undefined,
      });
    }
    return ok({ file: writeConfined(ctx.outRoot, outDir, html, 'html') });
  },
});
