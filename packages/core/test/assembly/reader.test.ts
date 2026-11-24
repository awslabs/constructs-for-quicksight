// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN_SIDECAR, readAssemblyManifest, readRunSidecar } from '../../src/assembly';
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
