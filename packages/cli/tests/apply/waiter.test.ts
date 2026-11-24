// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ThrottlingException } from '@aws-sdk/client-quicksight';
import {
  classifyStatus,
  nextDelay,
  resolveWaitOptions,
  waitForStatus,
  WAITER_DEFAULTS,
  WaitFailedError,
  WaitTimeoutError,
} from '../../src/apply/waiter';
import type { Observed } from '../../src/aws/describe';

const obs = (status: Observed['status'], errors: Observed['errors'] = []): Observed => ({
  status,
  errors,
  versionNumber: 1,
});

describe('classifyStatus', () => {
  it.each([
    ['CREATION_SUCCESSFUL', 'success'],
    ['UPDATE_SUCCESSFUL', 'success'],
    ['CREATION_FAILED', 'failure'],
    ['UPDATE_FAILED', 'failure'],
    ['DELETED', 'failure'],
    ['CREATION_IN_PROGRESS', 'pending'],
    ['UPDATE_IN_PROGRESS', 'pending'],
  ] as const)('%s -> %s', (s, c) => expect(classifyStatus(s)).toBe(c));
});

describe('nextDelay', () => {
  const opts = { initialDelayMs: 2000, maxDelayMs: 10000, factor: 2, jitterMs: 1000 };
  it('doubles from 2 s and caps at 10 s, plus jitter in [0, 1000)', () => {
    const zero = () => 0;
    const almostOne = () => 0.999;
    expect(nextDelay(0, opts, zero)).toBe(2000);
    expect(nextDelay(1, opts, zero)).toBe(4000);
    expect(nextDelay(2, opts, zero)).toBe(8000);
    expect(nextDelay(3, opts, zero)).toBe(10000);
    expect(nextDelay(9, opts, zero)).toBe(10000);
    expect(nextDelay(0, opts, almostOne)).toBe(2999);
  });
});

describe('waitForStatus', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('returns the first success observation', async () => {
    const polls = [
      obs('CREATION_IN_PROGRESS'),
      obs('CREATION_IN_PROGRESS'),
      obs('CREATION_SUCCESSFUL'),
    ];
    const poll = jest.fn(async () => polls.shift()!);
    const p = waitForStatus(poll, { random: () => 0 });
    await jest.advanceTimersByTimeAsync(2000 + 4000);
    await expect(p).resolves.toEqual(obs('CREATION_SUCCESSFUL'));
    expect(poll).toHaveBeenCalledTimes(3);
  });

  it('accepts UPDATE_SUCCESSFUL as success too', async () => {
    const p = waitForStatus(async () => obs('UPDATE_SUCCESSFUL'));
    await expect(p).resolves.toEqual(obs('UPDATE_SUCCESSFUL'));
  });

  it('throws WaitFailedError with the service errors on a failure status', async () => {
    const errors = [{ type: 'DATA_SET_NOT_FOUND', message: 'orders-ds missing' }];
    const p = waitForStatus(async () => obs('CREATION_FAILED', errors), { random: () => 0 });
    await expect(p).rejects.toBeInstanceOf(WaitFailedError);
    await expect(p).rejects.toMatchObject({ status: 'CREATION_FAILED', errors, exitCode: 2 });
    await expect(p).rejects.toThrow(/CREATION_FAILED.*DATA_SET_NOT_FOUND: orders-ds missing/s);
  });

  it('refuses a null status when a wait was requested', async () => {
    await expect(waitForStatus(async () => obs(null))).rejects.toThrow(/no status to wait on/);
  });

  it('gives up with WaitTimeoutError after timeoutMs', async () => {
    let t = 0;
    const p = waitForStatus(async () => obs('CREATION_IN_PROGRESS'), {
      random: () => 0,
      timeoutMs: 30000,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    });
    await expect(p).rejects.toBeInstanceOf(WaitTimeoutError);
    await expect(p).rejects.toThrow(/still CREATION_IN_PROGRESS after 30 s/);
  });

  it('never sleeps past the deadline: the last sleep is cut to the time left, one poll runs at the deadline, and the message reports the measured elapsed time', async () => {
    let t = 0;
    const sleeps: number[] = [];
    const poll = jest.fn(async () => obs('CREATION_IN_PROGRESS'));
    const p = waitForStatus(poll, {
      random: () => 0,
      timeoutMs: 30000,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    });
    await expect(p).rejects.toBeInstanceOf(WaitTimeoutError);
    await expect(p).rejects.toThrow(/still CREATION_IN_PROGRESS after 30 s/);
    // Polls at 0, 2, 6, 14 and 24 s; the schedule's next 10 s is cut to the 6 s left, the poll at 30 s is the last.
    expect(sleeps).toEqual([2000, 4000, 8000, 10000, 6000]);
    expect(poll).toHaveBeenCalledTimes(6);
  });

  it('reports the elapsed time, not the bound, when the deadline is crossed by a slow poll', async () => {
    let t = 0;
    const p = waitForStatus(
      async () => {
        t += 45000; // the poll itself took 45 s
        return obs('UPDATE_IN_PROGRESS');
      },
      { random: () => 0, timeoutMs: 30000, now: () => t, sleep: async () => {} },
    );
    await expect(p).rejects.toThrow(/still UPDATE_IN_PROGRESS after 45 s/);
  });

  // The three rows below run under real timers with a sleep that gives the event loop a turn: a waiter that
  // never gives up then still lets jest's own test timeout end the row instead of starving it.
  const yielding =
    (onSleep: (ms: number) => void = () => {}) =>
    async (ms: number) => {
      onSleep(ms);
      await new Promise<void>((resolve) => setImmediate(resolve));
    };

  it('takes the default for an option passed as undefined: the bound stays 15 minutes', async () => {
    jest.useRealTimers();
    let t = 0;
    const p = waitForStatus(async () => obs('CREATION_IN_PROGRESS'), {
      random: () => 0,
      timeoutMs: undefined,
      now: () => t,
      sleep: yielding((ms) => {
        t += ms;
      }),
    });
    await expect(p).rejects.toBeInstanceOf(WaitTimeoutError);
    await expect(p).rejects.toThrow(/after 900 s/);
  });

  it('takes the default for an option passed as undefined: the delay still caps at 10 s', async () => {
    jest.useRealTimers();
    const polls = [
      obs('CREATION_IN_PROGRESS'),
      obs('CREATION_IN_PROGRESS'),
      obs('CREATION_IN_PROGRESS'),
      obs('CREATION_IN_PROGRESS'),
      obs('CREATION_IN_PROGRESS'),
      obs('CREATION_SUCCESSFUL'),
    ];
    const sleeps: number[] = [];
    await expect(
      waitForStatus(async () => polls.shift()!, {
        random: () => 0,
        maxDelayMs: undefined,
        sleep: yielding((ms) => {
          sleeps.push(ms);
        }),
      }),
    ).resolves.toEqual(obs('CREATION_SUCCESSFUL'));
    expect(sleeps).toEqual([2000, 4000, 8000, 10000, 10000]);
  });

  it('takes the default for an option passed as undefined: throttling is still given up after 8 attempts', async () => {
    jest.useRealTimers();
    let calls = 0;
    const p = waitForStatus(
      async () => {
        calls += 1;
        throw new ThrottlingException({ $metadata: {}, message: 'x' });
      },
      { random: () => 0, sleep: yielding(), throttleAttempts: undefined },
    );
    await expect(p).rejects.toBeInstanceOf(ThrottlingException);
    expect(calls).toBe(8);
  });

  it.each([
    ['timeoutMs', { timeoutMs: NaN }],
    ['maxDelayMs', { maxDelayMs: -1 }],
    ['throttleAttempts', { throttleAttempts: Infinity }],
  ])(
    'refuses %s that is not a finite number >= 0, before the first poll',
    async (name, options) => {
      const poll = jest.fn(async () => obs('CREATION_SUCCESSFUL'));
      await expect(waitForStatus(poll, { sleep: async () => {}, ...options })).rejects.toThrow(
        new RegExp(`${name} must be a finite number >= 0`),
      );
      expect(poll).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'a zero initial delay with no jitter (a tight polling loop)',
      { jitterMs: 0, initialDelayMs: 0 },
      /initialDelayMs must be > 0, got 0/,
    ],
    ['a factor below 1 (a backoff that shrinks)', { factor: 0.5 }, /factor must be >= 1, got 0\.5/],
    [
      'a fractional throttleAttempts',
      { throttleAttempts: 2.5 },
      /throttleAttempts must be a positive integer, got 2\.5/,
    ],
    [
      'a throttleAttempts of 0',
      { throttleAttempts: 0 },
      /throttleAttempts must be a positive integer, got 0/,
    ],
    [
      'a maxDelayMs below initialDelayMs',
      { maxDelayMs: 1000 },
      /maxDelayMs must be >= initialDelayMs \(2000\), got 1000/,
    ],
  ])('refuses %s before the first poll', async (_label, options, text) => {
    const poll = jest.fn(async () => obs('CREATION_SUCCESSFUL'));
    await expect(waitForStatus(poll, { sleep: async () => {}, ...options })).rejects.toThrow(text);
    expect(poll).not.toHaveBeenCalled();
    expect(() => resolveWaitOptions(options)).toThrow(text);
  });

  it('resolves the defaults once and returns an object waitForStatus accepts unchanged', () => {
    const resolved = resolveWaitOptions({ timeoutMs: 5000 });
    expect(resolved).toEqual({ ...WAITER_DEFAULTS, timeoutMs: 5000 });
    expect(resolveWaitOptions(resolved)).toEqual(resolved);
  });

  it('treats an error merely named ThrottlingException as throttling, not only an SDK instance', async () => {
    let calls = 0;
    const p = waitForStatus(
      async () => {
        calls += 1;
        throw Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' });
      },
      { random: () => 0, sleep: async () => {} },
    );
    await expect(p).rejects.toMatchObject({ name: 'ThrottlingException' });
    expect(calls).toBe(8);
  });

  it('advances the backoff on throttled polls as on pending ones, with the jitter inside its bound', async () => {
    const seq: Array<'t' | Observed> = [
      't',
      't',
      obs('CREATION_IN_PROGRESS'),
      obs('CREATION_SUCCESSFUL'),
    ];
    const sleeps: number[] = [];
    const poll = async () => {
      const n = seq.shift()!;
      if (n === 't') throw new ThrottlingException({ $metadata: {}, message: 'x' });
      return n;
    };
    await expect(
      waitForStatus(poll, {
        random: () => 0.999,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }),
    ).resolves.toEqual(obs('CREATION_SUCCESSFUL'));
    // 2, 4 and 8 s plus 999 ms of jitter each: the two throttled polls took the first two slots of the schedule.
    expect(sleeps).toEqual([2999, 4999, 8999]);
  });

  it('retries ThrottlingException up to 8 times then surfaces it', async () => {
    let calls = 0;
    const throttle = () =>
      new ThrottlingException({ $metadata: { httpStatusCode: 429 }, message: 'Rate exceeded' });
    const p = waitForStatus(
      async () => {
        calls += 1;
        throw throttle();
      },
      { random: () => 0, sleep: async () => {} },
    );
    await expect(p).rejects.toBeInstanceOf(ThrottlingException);
    expect(calls).toBe(8);
  });

  it('resets the throttle count after a successful poll', async () => {
    const seq: Array<'t' | Observed> = [
      't',
      't',
      obs('CREATION_IN_PROGRESS'),
      't',
      't',
      obs('CREATION_SUCCESSFUL'),
    ];
    const poll = async () => {
      const n = seq.shift()!;
      if (n === 't') throw new ThrottlingException({ $metadata: {}, message: 'x' });
      return n;
    };
    await expect(
      waitForStatus(poll, { random: () => 0, sleep: async () => {}, throttleAttempts: 3 }),
    ).resolves.toEqual(obs('CREATION_SUCCESSFUL'));
  });

  it('surfaces any other error at once', async () => {
    await expect(
      waitForStatus(
        async () => {
          throw new Error('boom');
        },
        { sleep: async () => {} },
      ),
    ).rejects.toThrow('boom');
  });
});
