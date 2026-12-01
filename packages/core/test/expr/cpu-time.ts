// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What one synchronous call returned and the CPU time it took, in seconds: the user and system time of this process while it
 * ran (process.cpuUsage). The call is synchronous, so no other JavaScript runs meanwhile, but the figure counts every thread of
 * the process, V8's own background threads for garbage collection and compilation among them: it is mostly the call's own
 * work, plus whatever those threads did while it ran. Wall time strays much further: CI runs the tests in four jest workers
 * that share the runner's CPUs, so a short call can finish inside one scheduler slice while a long one waits between slices,
 * and the wall ratio of the same linear work, about 4 at a 4x size span when the runner is quiet, can read far above that
 * when it is busy.
 */
export function cpuTimed<T>(run: () => T): { readonly result: T; readonly seconds: number } {
  const started = process.cpuUsage();
  const result = run();
  const used = process.cpuUsage(started);
  return { result, seconds: (used.user + used.system) / 1e6 };
}

/** The CPU time one call took, in seconds; see cpuTimed. */
export const cpuSeconds = (run: () => unknown): number => cpuTimed(run).seconds;

/**
 * The least CPU time each of the calls took over five rounds. The calls run in turn within a round, so a slow phase of the
 * process (a garbage collection, a cache left cold by a descheduling) touches each of them alike, and the least round of a
 * call is the one that disturbed it least.
 */
export const leastCpuSeconds = (runs: readonly (() => unknown)[]): number[] => {
  const best = runs.map(() => Infinity);
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < runs.length; i++) best[i] = Math.min(best[i], cpuSeconds(runs[i]));
  }
  return best;
};

/**
 * The most a 4x larger input may cost, relative to the smaller one, and still count as linear. In CPU time, linear work
 * costs about 4 times as much and quadratic work about 16; the margin above 4 covers the cache misses a descheduled run
 * pays, which cost the longer run more, and stays a factor of two under the quadratic reading.
 */
export const LINEAR_RATIO_LIMIT = 8;

/**
 * The most CPU seconds a single call on a large input may cost. It is checked after the call returns, and Jest cannot
 * interrupt synchronous code, so it cannot stop a hang: it reports a call that finished too slowly, such as a blow-up on an
 * input too costly to repeat at several sizes. The ratio against a quarter of the input, within LINEAR_RATIO_LIMIT, is what
 * shows the work is linear.
 */
export const CPU_CEILING_SECONDS = 2;
