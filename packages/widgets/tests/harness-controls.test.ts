// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { EXTERNAL_WINDOW_INPUTS, runPage, runScript } from './harness';

/** A script that runs its body once the page fires DOMContentLoaded, as the page's own script does. */
const onLoad = (body: string) =>
  `document.addEventListener("DOMContentLoaded", function () { ${body} });`;

/** Each read in its own try, so a throw from one does not hide the next. */
const tryEach = (reads: string[]) =>
  onLoad(reads.map((read) => `try { ${read}; } catch (e) {}`).join(' '));

describe('every key the page asks the query for is recorded', () => {
  const SEARCH = '?a=1&b=2&a=3';
  const wholeQueryReads: Record<string, string> = {
    forEach: 'p.forEach(function () {})',
    entries: 'Array.from(p.entries())',
    keys: 'Array.from(p.keys())',
    values: 'Array.from(p.values())',
    toString: 'p.toString()',
    'for-of iteration': 'for (var pair of p) {}',
    'spread into an array': 'Array.from(p)',
  };

  for (const [name, read] of Object.entries(wholeQueryReads)) {
    test(`a read of the whole query by ${name} records every key the URL carries`, async () => {
      const script = onLoad(`var p = new URLSearchParams(location.search); ${read};`);
      const result = await runScript({ script, search: SEARCH });
      expect(result.uncaught).toBeNull();
      expect(result.params_read).toEqual(['a', 'b']);
    });
  }

  test('get, getAll and has record the key they were asked for, present or not', async () => {
    const script = onLoad(
      'var p = new URLSearchParams(location.search); p.get("x"); p.getAll("y"); p.has("z");',
    );
    const result = await runScript({ script, search: SEARCH });
    expect(result.params_read).toEqual(['x', 'y', 'z']);
  });

  test('a query nobody read records nothing', async () => {
    const result = await runScript({
      script: onLoad('var p = new URLSearchParams(location.search);'),
      search: SEARCH,
    });
    expect(result.params_read).toEqual([]);
  });
});

describe('a document property the render paths do not use is recorded when read', () => {
  test('referrer, cookie, URL and location of the document', async () => {
    const result = await runScript({
      script: tryEach([
        'document.referrer',
        'document.cookie',
        'document.URL',
        'document.location',
      ]),
      search: '',
    });
    expect(result.undeclared_reads).toEqual([
      'document.referrer',
      'document.cookie',
      'document.URL',
      'document.location',
    ]);
  });

  test('a document property the page uses is not recorded', async () => {
    const result = await runScript({
      script: tryEach([
        'document.body',
        'document.documentElement',
        'document.getElementById("table-root")',
      ]),
      search: '',
    });
    expect(result.undeclared_reads).toEqual([]);
  });
});

describe('a node property the harness does not define is recorded when read', () => {
  test('an element and a text node', async () => {
    const result = await runScript({
      script: tryEach([
        'document.body.baseURI',
        'document.body.ownerDocument',
        'document.body.setAttribute',
        'document.createTextNode("x").nodeName',
      ]),
      search: '',
    });
    expect(result.undeclared_reads).toEqual([
      'body.baseURI',
      'body.ownerDocument',
      'body.setAttribute',
      '#text.nodeName',
    ]);
  });

  test('assigning a property is not a read, and reading it back afterwards is modeled', async () => {
    const result = await runScript({
      script: tryEach(['var el = document.createElement("div"); el.title = "t"; el.title']),
      search: '',
    });
    expect(result.undeclared_reads).toEqual([]);
  });
});

describe('window and its aliases are one object', () => {
  test('a name the sandbox does not hold is recorded the same way through window, self, top, parent and frames', async () => {
    const result = await runScript({
      script: tryEach(
        ['window', 'self', 'top', 'parent', 'frames'].map((alias) => `${alias}.zzUnmodeled`),
      ),
      search: '',
    });
    expect(result.undeclared_reads).toEqual(Array(5).fill('window.zzUnmodeled'));
  });

  test('a name the sandbox holds is not recorded', async () => {
    const result = await runScript({
      script: tryEach(['window.fetch', 'window.document', 'window.console']),
      search: '',
    });
    expect(result.undeclared_reads).toEqual([]);
  });
});

describe('the window properties another site or tab can set', () => {
  test('are the thirty-five the page must never touch', () => {
    expect([...EXTERNAL_WINDOW_INPUTS].sort()).toEqual(
      [
        'name',
        'opener',
        'origin',
        'frameElement',
        'history',
        'navigator',
        'clientInformation',
        'localStorage',
        'sessionStorage',
        'indexedDB',
        'caches',
        'cookieStore',
        'addEventListener',
        'removeEventListener',
        'postMessage',
        'onmessage',
        'onmessageerror',
        'onhashchange',
        'onpopstate',
        'onstorage',
        'performance',
        'PerformanceObserver',
        'PerformanceNavigationTiming',
        'ReportingObserver',
        'navigation',
        'XMLHttpRequest',
        'WebSocket',
        'WebSocketStream',
        'WebTransport',
        'RTCPeerConnection',
        'EventSource',
        'BroadcastChannel',
        'Worker',
        'SharedWorker',
        'importScripts',
      ].sort(),
    );
  });

  for (const key of EXTERNAL_WINDOW_INPUTS) {
    test(`${key} is recorded when read in any spelling and when assigned`, async () => {
      const reads = await runScript({
        script: tryEach([`${key}`, `typeof ${key}`, `globalThis.${key}`, `window.${key}`]),
        search: '',
      });
      expect(reads.undeclared_reads).toContain(`window.${key}`);
      const assigned = await runScript({
        script: tryEach([`${key} = 1`]),
        search: '',
      });
      expect(assigned.undeclared_reads).toContain(`window.${key} (assigned)`);
    });
  }
});

describe('runPage fails on a recorded read even when the page caught the throw', () => {
  test('a read inside try/catch is still an error for runPage', async () => {
    await expect(runPage({ script: tryEach(['document.referrer']), search: '' })).rejects.toThrow(
      /document\.referrer/,
    );
  });
});
