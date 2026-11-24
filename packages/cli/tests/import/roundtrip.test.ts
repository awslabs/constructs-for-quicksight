// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { emitSource } from '../../src/import/emit';
import { runSynth } from '../../src/commands/synth';
import { canonical } from '../helpers/canonical';
import definition from '../fixtures/definitions/dashboard-two-visuals.json';

const quiet = { stdout: () => {}, stderr: () => {}, stdinIsTTY: false, prompt: async () => '' };

// The node_modules directory that holds ts-node, typescript and @cfq/core, wherever yarn hoisted it.
const modulesDir = path.dirname(path.dirname(require.resolve('ts-node/package.json')));

/**
 * A work directory whose bare imports resolve to modulesDir. Where the platform refuses the link,
 * the directory is made beside this test so resolution walks up to the same node_modules.
 */
function makeWorkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-rt-'));
  try {
    fs.symlinkSync(modulesDir, path.join(dir, 'node_modules'), 'dir');
    return dir;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST' && code !== 'EPERM') throw err;
    fs.rmSync(dir, { recursive: true, force: true });
    return fs.mkdtempSync(path.join(__dirname, 'cfq-rt-'));
  }
}

describe('import round trip', () => {
  let dir: string | undefined;

  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('definition -> emitted source -> cfq synth -> identical Definition (the fixture carries the Options block the construct writes by default)', async () => {
    dir = makeWorkDir();
    const entry = path.join(dir, 'imported.ts');
    fs.writeFileSync(
      entry,
      emitSource({ kind: 'dashboard', id: 'sales-dash', name: 'Sales', definition }),
    );

    const asm = await runSynth({ entry, outdir: path.join(dir, 'cfq.out') }, quiet);
    const dash = asm.resources.find((r) => r.entry.resourceType === 'Dashboard');
    expect(dash).toBeDefined();
    expect(dash!.cliInput['DashboardId']).toBe('sales-dash');
    expect(dash!.cliInput['Name']).toBe('Sales');
    expect(canonical(dash!.cliInput['Definition'])).toBe(canonical(definition));
  }, 90_000);

  it('the emitted source is byte-identical across two emissions of the same definition', () => {
    expect(emitSource({ kind: 'dashboard', id: 'x', name: 'X', definition })).toBe(
      emitSource({
        kind: 'dashboard',
        id: 'x',
        name: 'X',
        definition: JSON.parse(JSON.stringify(definition)),
      }),
    );
  });
});
