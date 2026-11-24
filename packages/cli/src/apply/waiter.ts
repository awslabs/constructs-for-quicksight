// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ThrottlingException } from '@aws-sdk/client-quicksight';
import type { Observed, ResourceError, ResourceStatus } from '../aws/describe';
import { CliExitError, ExitCode, refuse } from '../errors';

export interface WaitOptions {
  readonly initialDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly factor?: number;
  readonly jitterMs?: number;
  readonly timeoutMs?: number;
  readonly throttleAttempts?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly now?: () => number;
}

/**
 * The first poll runs at once; the next comes 2 s later, each later one twice as late up to 10 s,
 * plus up to 1 s of jitter; the whole wait is bounded at 15 minutes, the last sleep cut to the time
 * left so one poll runs at the deadline; a throttled poll is retried on the same schedule, eight
 * attempts in a row (seven retries) before the throttle surfaces.
 */
export const WAITER_DEFAULTS = {
  initialDelayMs: 2_000,
  maxDelayMs: 10_000,
  factor: 2,
  jitterMs: 1_000,
  timeoutMs: 15 * 60 * 1_000,
  throttleAttempts: 8,
} as const;

export function classifyStatus(status: ResourceStatus): 'success' | 'failure' | 'pending' {
  switch (status) {
    case 'CREATION_SUCCESSFUL':
    case 'UPDATE_SUCCESSFUL':
      return 'success';
    case 'CREATION_FAILED':
    case 'UPDATE_FAILED':
    case 'DELETED':
      return 'failure';
    case 'CREATION_IN_PROGRESS':
    case 'UPDATE_IN_PROGRESS':
      return 'pending';
  }
}

export class WaitFailedError extends CliExitError {
  constructor(
    public readonly status: ResourceStatus | null,
    public readonly errors: ResourceError[],
  ) {
    const detail = errors.length
      ? errors.map((e) => `${e.type ?? 'Unknown'}: ${e.message ?? 'No message'}`).join('\n  ')
      : 'No detailed error information';
    super(`resource reached ${status}\n  ${detail}`, ExitCode.FAILURE);
    this.name = 'WaitFailedError';
  }
}

export class WaitTimeoutError extends CliExitError {
  /** `elapsedMs` is the time measured from the call to the last poll, not the configured bound. */
  constructor(status: ResourceStatus | null, elapsedMs: number) {
    super(`resource is still ${status} after ${Math.round(elapsedMs / 1000)} s`, ExitCode.FAILURE);
    this.name = 'WaitTimeoutError';
  }
}

/**
 * An option given as `undefined` takes its default (a spread would let `undefined` replace it, and a
 * missing bound then waits or polls forever); a value that is not a finite number of at least 0 is
 * refused before the first poll.
 */
function resolveOption(name: string, value: number | undefined, fallback: number): number {
  const resolved = value ?? fallback;
  if (!Number.isFinite(resolved) || resolved < 0) {
    refuse(`${name} must be a finite number >= 0, got ${String(value)}`);
  }
  return resolved;
}

/** The numeric options with every default applied and every bound checked; the callbacks pass through. */
export type ResolvedWaitOptions = WaitOptions &
  Required<Omit<WaitOptions, 'sleep' | 'random' | 'now'>>;

/**
 * Resolves and bounds the waiter's options ONCE, so a caller that runs many waits (`runApply`) can
 * refuse a bad option before its first request, not after the first resource has been created.
 * Beyond "a finite number >= 0" (`resolveOption`): `initialDelayMs` is above 0 (a 0 with no jitter
 * is a tight polling loop, and `0 * factor ** attempt` reaches `0 * Infinity = NaN` at attempt 1024,
 * which `setTimeout` reads as about 1 ms); `maxDelayMs` is at least `initialDelayMs` (the cap is
 * never below the first delay); `factor` is at least 1 (a backoff never shrinks); and
 * `throttleAttempts` is a positive integer (0 would surface the first throttle like 1 does, and a
 * fraction compares against an integer count). The result is itself a valid `WaitOptions`, so it is
 * passed down and resolved again without change.
 */
export function resolveWaitOptions(options: WaitOptions = {}): ResolvedWaitOptions {
  const initialDelayMs = resolveOption(
    'initialDelayMs',
    options.initialDelayMs,
    WAITER_DEFAULTS.initialDelayMs,
  );
  const maxDelayMs = resolveOption('maxDelayMs', options.maxDelayMs, WAITER_DEFAULTS.maxDelayMs);
  const factor = resolveOption('factor', options.factor, WAITER_DEFAULTS.factor);
  const jitterMs = resolveOption('jitterMs', options.jitterMs, WAITER_DEFAULTS.jitterMs);
  const timeoutMs = resolveOption('timeoutMs', options.timeoutMs, WAITER_DEFAULTS.timeoutMs);
  const throttleAttempts = resolveOption(
    'throttleAttempts',
    options.throttleAttempts,
    WAITER_DEFAULTS.throttleAttempts,
  );
  if (initialDelayMs <= 0) refuse(`initialDelayMs must be > 0, got ${initialDelayMs}`);
  if (maxDelayMs < initialDelayMs) {
    refuse(`maxDelayMs must be >= initialDelayMs (${initialDelayMs}), got ${maxDelayMs}`);
  }
  if (factor < 1) refuse(`factor must be >= 1, got ${factor}`);
  if (!Number.isInteger(throttleAttempts) || throttleAttempts < 1) {
    refuse(`throttleAttempts must be a positive integer, got ${throttleAttempts}`);
  }
  return {
    ...options,
    initialDelayMs,
    maxDelayMs,
    factor,
    jitterMs,
    timeoutMs,
    throttleAttempts,
  };
}

export function isThrottling(err: unknown): boolean {
  return (
    err instanceof ThrottlingException || (err as { name?: string })?.name === 'ThrottlingException'
  );
}

export function nextDelay(
  attempt: number,
  opts: Required<Pick<WaitOptions, 'initialDelayMs' | 'maxDelayMs' | 'factor' | 'jitterMs'>>,
  random: () => number,
): number {
  const base = Math.min(opts.initialDelayMs * opts.factor ** attempt, opts.maxDelayMs);
  return Math.floor(base + random() * opts.jitterMs);
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Polls until the observed status is a success (resolve) or a failure (WaitFailedError
 * carrying the service's Errors), bounded by timeoutMs (WaitTimeoutError). Throttling
 * on a poll is retried on the same backoff up to throttleAttempts in a row.
 */
export async function waitForStatus(
  poll: () => Promise<Observed>,
  options: WaitOptions = {},
): Promise<Observed> {
  // Resolved again here so a direct caller is refused before its first poll too; runApply resolves
  // once before its first request and passes the result down.
  const opts = resolveWaitOptions(options);
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const start = now();
  let attempt = 0;
  let throttled = 0;
  let last: ResourceStatus | null = null;

  for (;;) {
    let observed: Observed | undefined;
    try {
      observed = await poll();
      throttled = 0;
    } catch (err) {
      if (!isThrottling(err)) throw err;
      throttled += 1;
      if (throttled >= opts.throttleAttempts) throw err;
    }
    if (observed) {
      if (observed.status === null) {
        throw new CliExitError('resource reports no status to wait on', ExitCode.FAILURE);
      }
      last = observed.status;
      const cls = classifyStatus(observed.status);
      if (cls === 'success') return observed;
      if (cls === 'failure') throw new WaitFailedError(observed.status, observed.errors);
    }
    // The bound is judged on measured time: a sleep never crosses the deadline (it is cut to the
    // time left) and the poll at the deadline is the last one.
    const elapsed = now() - start;
    const remaining = opts.timeoutMs - elapsed;
    if (remaining <= 0) throw new WaitTimeoutError(last, elapsed);
    await sleep(Math.min(nextDelay(attempt, opts, random), remaining));
    attempt += 1;
  }
}
