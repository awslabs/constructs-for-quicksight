// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAssemblyManifest } from '../../src/assembly';
import { QuickSightApp } from '../../src/constructs/app';
import { DataSource } from '../../src/constructs/data-source';

// Runs after every private write, so a test can start a second synth in the middle of the first one.
let mockAfterWrite: ((target: string) => void) | undefined;
jest.mock('../../src/assembly', () => {
  const actual = jest.requireActual('../../src/assembly');
  return {
    ...actual,
    writePrivate: (target: string, bytes: Buffer | string) => {
      actual.writePrivate(target, bytes);
      mockAfterWrite?.(target);
    },
  };
});

const sha256 = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

function build(outdir: string, label: string): QuickSightApp {
  const app = new QuickSightApp({ outdir, awsAccountId: '123456789012', region: 'us-east-1' });
  for (const id of ['One', 'Two']) {
    new DataSource(app, id, { resourceId: id, name: `${id} ${label}`, typeProp: 'REDSHIFT' });
  }
  return app;
}

describe('concurrent synths into one outdir', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cfq-run-'));
  });
  afterEach(() => {
    mockAfterWrite = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  it('a reader refuses an assembly that two interleaved runs wrote', () => {
    let fired = false;
    mockAfterWrite = (target) => {
      if (fired || !/\.(cli-input|template)\.json$/.test(target)) return;
      fired = true;
      mockAfterWrite = undefined;
      build(dir, 'second').synth();
    };
    build(dir, 'first').synth();
    mockAfterWrite = undefined;
    expect(fired).toBe(true);
    expect(() => readAssemblyManifest(dir)).toThrow(/two synth runs wrote/);
  });

  it('a single run reads clean and its sidecar names the run and the sha256 of every file', () => {
    build(dir, 'only').synth();
    expect(readAssemblyManifest(dir).resources).toHaveLength(2);
    const sidecar = JSON.parse(readFileSync(join(dir, 'manifest.run.json'), 'utf8'));
    expect(sidecar.version).toBe(1);
    expect(sidecar.run).toMatch(/^[0-9a-f]{16}$/);
    expect(Object.keys(sidecar.files).sort()).toEqual([
      'One.cli-input.json',
      'One.template.json',
      'Two.cli-input.json',
      'Two.template.json',
      'manifest.json',
    ]);
    for (const [name, hash] of Object.entries(sidecar.files)) {
      expect(hash).toBe(sha256(join(dir, name)));
    }
  });

  it('two sequential runs each read clean', () => {
    build(dir, 'a').synth();
    build(dir, 'b').synth();
    expect(readAssemblyManifest(dir).resources).toHaveLength(2);
  });

  it('a file changed after the run is refused, and an assembly with no run sidecar is still read', () => {
    build(dir, 'only').synth();
    writeFileSync(join(dir, 'One.template.json'), '{}\n');
    expect(() => readAssemblyManifest(dir)).toThrow(/two synth runs wrote/);
    rmSync(join(dir, 'manifest.run.json'));
    expect(readAssemblyManifest(dir).resources).toHaveLength(2);
  });
});
