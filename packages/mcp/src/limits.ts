// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** Largest accepted UTF-8 size of a document-shaped input (definition, chain) once JSON-serialized. */
export const MAX_DEFINITION_BYTES = 5 * 1024 * 1024;

/**
 * Largest accepted UTF-8 size of one expression text (the expression under check, an entry of `expressions`,
 * or a sibling calculated field). The same number as the core parser's own length cap, held here as a byte
 * count so an oversize text is refused by name before the parser runs on it, once per sibling.
 */
export const MAX_EXPRESSION_BYTES = 250000;

export class ExpressionTooLargeError extends Error {
  readonly label: string;
  readonly bytes: number;
  readonly limit: number;
  constructor(label: string, bytes: number, limit: number) {
    super(`${label} is ${bytes} bytes; the limit is ${limit} bytes`);
    this.name = 'ExpressionTooLargeError';
    this.label = label;
    this.bytes = bytes;
    this.limit = limit;
  }
}

/** Refuses an expression text over MAX_EXPRESSION_BYTES of UTF-8, before it is parsed. */
export function assertExpressionWithinLimit(text: string, label: string): void {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_EXPRESSION_BYTES) {
    throw new ExpressionTooLargeError(label, bytes, MAX_EXPRESSION_BYTES);
  }
}

/**
 * Wall-clock bound on one infer_types call, in milliseconds. The per-expression depth caps bound each walk; this bounds the
 * total work a call accumulates across up to 1,000 expressions. It is checked between expressions, not inside a walk.
 */
export const MAX_INFER_WALL_MS = 10000;

/**
 * A tool call stopped because it passed its wall-clock bound. It fails the call as a whole (isError, name
 * ToolBudgetExceededError); the same input split across smaller calls succeeds.
 */
export class ToolBudgetExceededError extends Error {
  readonly done: number;
  readonly total: number;
  readonly elapsedMs: number;
  readonly limitMs: number;
  constructor(done: number, total: number, elapsedMs: number, limitMs: number) {
    super(
      `stopped after ${done} of ${total} expressions: the call passed ${limitMs} ms of wall time; split the input across calls`,
    );
    this.name = 'ToolBudgetExceededError';
    this.done = done;
    this.total = total;
    this.elapsedMs = elapsedMs;
    this.limitMs = limitMs;
  }
}

/** Largest accepted UTF-8 size of the TeX handed to render_formula. A synchronous stdio server renders on the one thread that also answers the host. */
export const MAX_TEX_BYTES = 64 * 1024;

/** Largest rendered page render_formula will hand back, inline or as a file. Applied before the choice between the two. */
export const MAX_RENDERED_HTML_BYTES = 1024 * 1024;

export class TexTooLargeError extends Error {
  readonly bytes: number;
  readonly limit: number;
  constructor(bytes: number, limit: number) {
    super(`tex is ${bytes} bytes; the limit is ${limit} bytes`);
    this.name = 'TexTooLargeError';
    this.bytes = bytes;
    this.limit = limit;
  }
}

/** Refuses TeX over MAX_TEX_BYTES of UTF-8, before it is prepared or rendered. */
export function assertTexWithinLimit(tex: string): void {
  const bytes = Buffer.byteLength(tex, 'utf8');
  if (bytes > MAX_TEX_BYTES) throw new TexTooLargeError(bytes, MAX_TEX_BYTES);
}

/** The finding text for a rendered page over MAX_RENDERED_HTML_BYTES, naming both sizes; undefined when the page fits. */
export function renderedHtmlFinding(bytes: number): string | undefined {
  if (bytes <= MAX_RENDERED_HTML_BYTES) return undefined;
  return `the rendered output is ${bytes} bytes, over the ${MAX_RENDERED_HTML_BYTES}-byte limit; shorten the formula`;
}

/**
 * Wall-clock bound on one render_formula render. The render runs in a worker thread that is terminated at this bound, so
 * the thread that answers the host over stdio keeps answering however much work a small input expands into.
 */
export const RENDER_TIMEOUT_MS = 2000;

/** How many render workers one server runs at once by default; ServerOptions.maxConcurrentRenders sets it per server. */
export const MAX_CONCURRENT_RENDERS = 2;

/** How many calls may wait for a render slot, per server. A call past the running limit and this queue is refused with a RenderBusyError. */
export const MAX_QUEUED_RENDERS = 4;

/**
 * The render slots of one server: at most `limit` renders hold a slot, at most `queueLimit` callers wait for one, and a
 * freed slot goes to the longest waiter. A wait ends in a refusal when it outlasts the caller's budget.
 */
export class RenderGate {
  private running = 0;
  private readonly waiters: Array<(release: (() => void) | undefined) => void> = [];

  constructor(
    readonly limit: number,
    readonly queueLimit: number,
  ) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`maxConcurrentRenders must be an integer of at least 1, got ${limit}`);
    }
  }

  /** Resolves with a release function once a slot is held, or undefined when the queue is full or `waitMs` passes first. */
  acquire(waitMs: number): Promise<(() => void) | undefined> {
    if (this.running < this.limit) return Promise.resolve(this.take());
    if (this.waiters.length >= this.queueLimit) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const waiter = (release: (() => void) | undefined): void => {
        clearTimeout(timer);
        resolve(release);
      };
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(waiter);
        if (at >= 0) this.waiters.splice(at, 1);
        resolve(undefined);
      }, waitMs);
      this.waiters.push(waiter);
    });
  }

  private take(): () => void {
    this.running++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.running--;
      const next = this.waiters.shift();
      if (next !== undefined) next(this.take());
    };
  }
}

/** A gate with its own counters; buildServer makes one per server so two servers in one process never share a count. */
export function createRenderGate(
  limit: number = MAX_CONCURRENT_RENDERS,
  queueLimit: number = MAX_QUEUED_RENDERS,
): RenderGate {
  return new RenderGate(limit, queueLimit);
}

/** Heap limits of one render worker, in MiB. */
export interface RenderResourceLimits {
  readonly maxOldGenerationSizeMb: number;
  readonly maxYoungGenerationSizeMb: number;
}

/** The heap limits every render worker runs under unless a test passes its own. */
export const RENDER_WORKER_RESOURCE_LIMITS: RenderResourceLimits = {
  maxOldGenerationSizeMb: 256,
  maxYoungGenerationSizeMb: 32,
};

/**
 * A render refused because the concurrency bound is reached. It is a tool error (isError, name RenderBusyError), not a
 * finding: nothing is wrong with the formula, and the same call succeeds once a running render has finished.
 */
export class RenderBusyError extends Error {
  constructor(limit: number, queueLimit: number) {
    super(
      `${limit} renders are already running and ${queueLimit} more are waiting; try again when one has finished`,
    );
    this.name = 'RenderBusyError';
  }
}

/** The finding text for a render worker that hit its memory limit. */
export function renderMemoryFinding(limitMb: number): string {
  return `rendering ran out of memory (worker limit ${limitMb} MiB); shorten the formula or remove macro definitions`;
}

/** The finding text for a render terminated at its wall-clock bound. */
export function renderTimeoutFinding(ms: number): string {
  return `rendering did not finish within ${ms} ms; shorten the formula or remove macro definitions`;
}

/** Largest UTF-8 size of a source text import_dashboard returns inline; a larger one is written under the out root. */
export const MAX_INLINE_SOURCE_BYTES = 64 * 1024;

/** Hard ceiling on a source import_dashboard returns inline when the call passes inline: true; a larger source is only ever written to a file under the out root. */
export const MAX_INLINE_SOURCE_HARD_BYTES = 4 * 1024 * 1024;

export class InputTooLargeError extends Error {
  readonly label: string;
  readonly bytes: number;
  readonly limit: number;
  constructor(label: string, bytes: number, limit: number) {
    super(`${label} is ${bytes} bytes of JSON; the limit is ${limit} bytes`);
    this.name = 'InputTooLargeError';
    this.label = label;
    this.bytes = bytes;
    this.limit = limit;
  }
}

/** UTF-8 byte count of JSON.stringify(value). Bytes, not characters: titles with non-ASCII text are larger than they look. */
export function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/** Refuses a value whose serialization exceeds MAX_DEFINITION_BYTES. Runs before any core call so a huge input never reaches the rule engine. */
export function assertWithinLimit(value: unknown, label: string): void {
  const bytes = byteLength(value);
  if (bytes > MAX_DEFINITION_BYTES) {
    throw new InputTooLargeError(label, bytes, MAX_DEFINITION_BYTES);
  }
}
