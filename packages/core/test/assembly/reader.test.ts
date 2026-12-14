// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize, parse } from 'node:path';
import {
  RUN_SIDECAR,
  isRefusedOutdir,
  readAssemblyManifest,
  readRunSidecar,
} from '../../src/assembly';
import { DependencyCycleError } from '../../src/errors';
import { orderResources } from '../../src/constructs/manifest';
import type { QuickSightResource } from '../../src/constructs/resource';

function fake(
  path: string,
  deps: string[],
  all: Map<string, QuickSightResource>,
): QuickSightResource {
  const r = {
    node: { path },
    dependencies: () => deps.map((d) => all.get(d) as QuickSightResource),
  } as unknown as QuickSightResource;
  all.set(path, r);
  return r;
}

describe('orderResources at scale', () => {
  it('orders 10,000 entries that all depend on one root without quadratic cost, in sorted path order', () => {
    const all = new Map<string, QuickSightResource>();
    const root = fake('root', [], all);
    const rest: QuickSightResource[] = [];
    for (let i = 0; i < 10000; i++) {
      rest.push(fake(`n/${String((i * 7919) % 10000).padStart(5, '0')}`, ['root'], all));
    }
    const input = [...rest, root];
    // Take the fastest of several runs against a generous bound so one
    // scheduling hiccup on a busy runner cannot fail the test, while a
    // quadratic ordering at this size still would.
    let fastest = Infinity;
    let ordered: string[] = [];
    for (let run = 0; run < 5; run++) {
      const started = Date.now();
      ordered = orderResources(input).map((r) => r.node.path);
      fastest = Math.min(fastest, Date.now() - started);
    }
    expect(fastest).toBeLessThan(3000);
    expect(ordered).toEqual(['root', ...rest.map((r) => r.node.path).sort()]);
  });

  it('names a cycle of three the same way', () => {
    const all = new Map<string, QuickSightResource>();
    const a = fake('A', [], all);
    const b = fake('B', [], all);
    const c = fake('C', [], all);
    (a as unknown as { dependencies(): unknown[] }).dependencies = () => [b];
    (b as unknown as { dependencies(): unknown[] }).dependencies = () => [c];
    (c as unknown as { dependencies(): unknown[] }).dependencies = () => [a];
    let caught: unknown;
    try {
      orderResources([c, b, a]);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(DependencyCycleError);
    expect((caught as DependencyCycleError).cycle).toEqual(['A', 'B', 'C', 'A']);
  });
});

describe('readRunSidecar', () => {
  const HASH = 'a'.repeat(64);
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cfq-sidecar-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeSidecar(body: unknown): string {
    const path = join(dir, RUN_SIDECAR);
    writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
    return path;
  }

  it('readRunSidecar returns the run nonce and the file hashes', () => {
    expect(readRunSidecar(dir)).toBeUndefined();
    writeSidecar({
      version: 1,
      run: '0123456789abcdef',
      files: { 'manifest.json': HASH, 'sales.dashboard.json': 'b'.repeat(64) },
    });
    expect(readRunSidecar(dir)).toEqual({
      run: '0123456789abcdef',
      files: { 'manifest.json': HASH, 'sales.dashboard.json': 'b'.repeat(64) },
    });
  });

  it('a malformed sidecar is not recognized through the export too', () => {
    const path = join(dir, RUN_SIDECAR);
    const refusal = `${path} found but not recognized; remove the directory's cfq files yourself or choose another outdir`;
    const malformed: unknown[] = [
      'not json',
      'null',
      { version: 2, run: 'r', files: {} },
      { version: 1, run: 7, files: {} },
      { version: 1, run: 'r', files: [] },
      { version: 1, run: 'r', files: null },
      { version: 1, run: 'r', files: { 'manifest.json': 5 } },
      { version: 1, run: 'r', files: { '../escape.json': HASH } },
    ];
    for (const body of malformed) {
      writeSidecar(body);
      expect(() => readRunSidecar(dir)).toThrow(refusal);
    }
    rmSync(path);
    mkdirSync(path);
    expect(() => readRunSidecar(dir)).toThrow(refusal);
  });

  it('readAssemblyManifest still refuses a sidecar listing a file whose bytes differ', () => {
    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify({ version: 1, resources: [], complete: true }),
    );
    writeSidecar({ version: 1, run: 'r', files: { 'manifest.json': HASH } });
    expect(() => readAssemblyManifest(dir)).toThrow(/two synth runs wrote/);
  });
});

describe('isRefusedOutdir at scale', () => {
  it('is false for a name with 100,000 backslashes inside it, in under 2000 ms', () => {
    const name = 'a' + '\\'.repeat(100_000) + 'b';
    // The fastest of five runs, as the ordering test above takes, so one slow moment on a busy
    // runner cannot fail the test while a quadratic scan still would.
    let fastest = Infinity;
    let refused = true;
    for (let run = 0; run < 5; run++) {
      const started = Date.now();
      refused = isRefusedOutdir(name);
      fastest = Math.min(fastest, Date.now() - started);
    }
    expect(refused).toBe(false);
    expect(fastest).toBeLessThan(2000);
  });

  it('is false for a name with 50,000 alternating separators inside it, in under 2000 ms', () => {
    const name = 'a' + '/\\'.repeat(50_000) + 'b';
    let fastest = Infinity;
    let refused = true;
    for (let run = 0; run < 5; run++) {
      const started = Date.now();
      refused = isRefusedOutdir(name);
      fastest = Math.min(fastest, Date.now() - started);
    }
    expect(refused).toBe(false);
    expect(fastest).toBeLessThan(2000);
  });
});

/** A small seeded generator, so every run draws the same strings. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The check as it was when it cut trailing separators with a regular expression, kept as the
 * reference that `isRefusedOutdir` is compared with.
 */
function originalIsRefusedOutdir(p: string): boolean {
  if (p === '') {
    return true;
  }
  if (/^[A-Za-z]:[\\/]*$/.test(p) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]*$/.test(p)) {
    return true;
  }
  const n = normalize(p).replace(/[\\/]+$/, '');
  return n === '.' || n === '' || parse(normalize(p)).root === normalize(p);
}

describe('isRefusedOutdir against the regular expression it replaced', () => {
  const fixed = [
    '',
    '.',
    './',
    '/',
    '//',
    '///',
    '\\',
    'C:',
    'C:\\',
    'C:/',
    '//server/share',
    '\\\\server\\share\\',
    'out',
    'out/',
    'out\\\\',
    'a/b/',
    'a\\b\\',
    '/tmp/out//',
  ];

  it('agrees on the fixed cases', () => {
    for (const p of fixed) {
      expect([p, isRefusedOutdir(p)]).toEqual([p, originalIsRefusedOutdir(p)]);
    }
  });

  it('agrees on 20000 short strings of separators, dots, colons and letters', () => {
    const count = 20000;
    const next = mulberry32(1);
    const alphabet = ['/', '\\', 'a', '.', ':', 'C', ' '];
    const mismatches: string[] = [];
    let refused = 0;
    for (let n = 0; n < count; n += 1) {
      let p = '';
      const length = Math.floor(next() * 13);
      for (let k = 0; k < length; k += 1) {
        p += alphabet[Math.floor(next() * alphabet.length)];
      }
      const expected = originalIsRefusedOutdir(p);
      if (isRefusedOutdir(p) !== expected) {
        mismatches.push(p);
      }
      if (expected) {
        refused += 1;
      }
    }
    expect(mismatches).toEqual([]);
    // Both answers occur, so the comparison is not one answer repeated.
    expect(refused).toBeGreaterThan(0);
    expect(refused).toBeLessThan(count);
  });
});
