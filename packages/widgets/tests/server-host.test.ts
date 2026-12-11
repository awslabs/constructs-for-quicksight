// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { serverHost, withServer } from './browser';
import type { BrowserTarget } from './browser';

/** The variable that names the address the arm's server binds for a remote browser outside this host's loopback. */
const SETTING = 'CFQ_BROWSER_SERVER_HOST';
const LOOPBACK = { listen: '127.0.0.1', reach: '127.0.0.1' };
/** This host's IPv4 addresses on interfaces that are not loopback, as these tests give them to serverHost. */
const HOST = ['172.18.0.3', '10.0.0.5'];
const launched: BrowserTarget = { kind: 'local', executable: '/x' };
const remote = (url: string): BrowserTarget => ({ kind: 'remote', url });

/**
 * The spellings of 0.0.0.0 other than the literal. A server's listen() hands a host that is not an IP address to getaddrinfo,
 * which reads each of these as 0.0.0.0, so a check looser than net.isIPv4 would let one through to every interface.
 */
const ZERO_SPELLINGS = ['0', '0x0', '00.0.0.0', '0.0.0.00', '000.000.000.000'];

/** True for a listen address that makes a server accept connections on every interface of its host. */
const everyInterface = (address: string): boolean =>
  ['', '0.0.0.0', '::', '[::]', ...ZERO_SPELLINGS].includes(address);

let saved: string | undefined;

beforeEach(() => {
  saved = process.env[SETTING];
  delete process.env[SETTING];
});

afterEach(() => {
  if (saved === undefined) delete process.env[SETTING];
  else process.env[SETTING] = saved;
});

/** serverHost for `target` with the variable set to `value` (unset for undefined) and HOST as this host's addresses, or the error it threw. */
function decide(
  target: BrowserTarget,
  value: string | undefined,
): { listen: string; reach: string } | Error {
  if (value === undefined) delete process.env[SETTING];
  else process.env[SETTING] = value;
  try {
    return serverHost(target, HOST);
  } catch (error) {
    return error as Error;
  }
}

describe('the server address', () => {
  test('a launched browser is served on loopback, and the variable is not read for it', () => {
    for (const value of [undefined, '172.18.0.3', '0.0.0.0', 'not an address']) {
      expect([value, decide(launched, value)]).toEqual([value, LOOPBACK]);
    }
  });

  test("a remote browser on this host's loopback is served on loopback, with or without the variable", () => {
    // The variable's address is not used for this browser, so a value left in the environment, a loopback one included, never
    // widens this bind.
    for (const url of ['http://127.0.0.1:9222', 'http://localhost:9222', 'http://127.0.0.2:9222']) {
      for (const value of [undefined, '', '172.18.0.3', '127.0.0.5']) {
        expect([url, value, decide(remote(url), value)]).toEqual([url, value, LOOPBACK]);
      }
    }
  });

  test('a remote browser at another address is served on the address the variable names, and on no other', () => {
    expect(decide(remote('http://172.18.0.2:9222'), '172.18.0.3')).toEqual({
      listen: '172.18.0.3',
      reach: '172.18.0.3',
    });
    expect(decide(remote('http://chrome:9222'), '10.0.0.5')).toEqual({
      listen: '10.0.0.5',
      reach: '10.0.0.5',
    });
  });

  test('a remote browser at another address is refused without the variable, and the error names it', () => {
    for (const value of [undefined, '']) {
      const outcome = decide(remote('http://172.18.0.2:9222'), value);
      expect(outcome).toBeInstanceOf(Error);
      expect((outcome as Error).message).toContain(SETTING);
    }
  });

  test("a remote browser at another address is refused when the variable names this host's loopback, and the error names it", () => {
    // That browser cannot reach this host's loopback: the bind would succeed and every page load would fail.
    for (const url of ['http://172.18.0.2:9222', 'http://chrome:9222']) {
      for (const value of ['127.0.0.1', '127.0.1.1', '127.255.255.254']) {
        const outcome = decide(remote(url), value);
        expect([url, value, outcome instanceof Error]).toEqual([url, value, true]);
        expect((outcome as Error).message).toContain(`${SETTING}=${value}`);
      }
    }
  });

  test("a remote browser at another address is refused when the variable names an address that is not this host's", () => {
    // The server cannot bind such an address, and a run that tried would fail without naming the variable.
    for (const url of ['http://172.18.0.2:9222', 'http://chrome:9222']) {
      for (const value of ['172.18.0.99', '192.0.2.1', '203.0.113.7']) {
        const outcome = decide(remote(url), value);
        expect([url, value, outcome instanceof Error]).toEqual([url, value, true]);
        expect((outcome as Error).message).toContain(`${SETTING}=${value}`);
      }
    }
    // Without a list, serverHost reads this host's own interfaces, where no documentation address (RFC 5737) is.
    process.env[SETTING] = '192.0.2.1';
    expect(() => serverHost(remote('http://172.18.0.2:9222'))).toThrow(`${SETTING}=192.0.2.1`);
  });

  test('a value that is not one IPv4 address, or that is 0.0.0.0, is refused for every remote browser', () => {
    for (const value of [
      '0.0.0.0',
      ...ZERO_SPELLINGS,
      '::',
      '[::]',
      '::1',
      'chrome',
      '172.18.0.300',
      ' 172.18.0.3',
      '172.18.0.3,10.0.0.5',
    ]) {
      for (const url of ['http://172.18.0.2:9222', 'http://127.0.0.1:9222']) {
        const outcome = decide(remote(url), value);
        expect([value, url, outcome instanceof Error]).toEqual([value, url, true]);
        expect((outcome as Error).message).toContain(SETTING);
      }
    }
  });

  test('no target and value makes the server listen on every interface', () => {
    const targets = [
      launched,
      remote('http://127.0.0.1:9222'),
      remote('http://localhost:9222'),
      remote('http://172.18.0.2:9222'),
      remote('http://chrome:9222'),
    ];
    const values = [undefined, '', '172.18.0.3', '0.0.0.0', '::', ...ZERO_SPELLINGS];
    let served = 0;
    for (const target of targets) {
      for (const value of values) {
        const outcome = decide(target, value);
        if (outcome instanceof Error) continue;
        served += 1;
        expect([target, value, everyInterface(outcome.listen)]).toEqual([target, value, false]);
      }
    }
    // Served: the launched browser with every value, each loopback URL with the three values that are not refused,
    // and each other URL with the one address. Every other pair is refused.
    expect(served).toBe(18);
    // Planted controls: the check flags each spelling of every interface and passes one address.
    expect(['', '0.0.0.0', '::', '[::]', ...ZERO_SPELLINGS].every(everyInterface)).toBe(true);
    expect(['127.0.0.1', '172.18.0.3'].map(everyInterface)).toEqual([false, false]);
  });
});

describe('the bind', () => {
  test('a bind that fails rejects with its own error, so the run does not wait', async () => {
    // 192.0.2.1 is a documentation address (RFC 5737) on no host's interface, so listen() fails with EADDRNOTAVAIL. It is given
    // as this host's address here: the case of an address that leaves this host between the check and the bind.
    process.env[SETTING] = '192.0.2.1';
    const elsewhere = remote('http://172.18.0.2:9222');
    let failed: NodeJS.ErrnoException | undefined;
    try {
      await withServer(__dirname, elsewhere, async () => 'served', ['192.0.2.1']);
    } catch (error) {
      failed = error as NodeJS.ErrnoException;
    }
    expect(failed?.code).toBe('EADDRNOTAVAIL');
    // Planted control: a loopback browser is served on 127.0.0.1, where the bind works and the visit runs.
    const here = remote('http://127.0.0.1:9222');
    expect(await withServer(__dirname, here, async () => 'served')).toBe('served');
  });
});
