// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Supply chain: the adapter's test dependency must
// not pull `@prisma/engines`, whose postinstall downloads an engine binary that no lockfile
// integrity hash covers. The tests parse a schema string with `getDMMF`, which `@prisma/get-dmmf`
// provides WASM-backed with a closure that holds no engine package and no install-time script. The
// root yarn.lock is the resolved tree of record for every workspace; the resolution rows read the
// installed tree the test ran under, so a hoisted or nested copy is caught alike.
const ROOT = join(__dirname, '..', '..', '..', '..');
const ADAPTER = join(__dirname, '..');

/** The package names of every entry in a yarn v1 lockfile, read from the entry key lines. */
function lockEntryNames(lock: string): Set<string> {
  const names = new Set<string>();
  for (const line of lock.split('\n')) {
    // An entry key starts at column 0 and ends with ':'; comments and fields do not.
    if (!/^[^\s#].*:$/.test(line)) continue;
    for (const spec of line.slice(0, -1).split(', ')) {
      const bare = spec.replace(/^"|"$/g, '');
      names.add(bare.slice(0, bare.lastIndexOf('@')));
    }
  }
  return names;
}

const ENGINE_PACKAGES = ['@prisma/engines', '@prisma/fetch-engine', '@prisma/internals'];

/**
 * Where yarn v1 places a package this workspace resolves: hoisted to the root node_modules, or nested
 * under the adapter's own when a version conflict keeps it there. Read by path, not require.resolve:
 * a package whose `exports` map omits `./package.json` (@prisma/debug does) refuses that resolution.
 */
function installedManifests(name: string): string[] {
  return [
    join(ADAPTER, 'node_modules', name, 'package.json'),
    join(ROOT, 'node_modules', name, 'package.json'),
  ].filter((p) => existsSync(p));
}

describe('supply chain: no Prisma engine download', () => {
  const names = lockEntryNames(readFileSync(join(ROOT, 'yarn.lock'), 'utf8'));

  it('the resolved tree holds no @prisma/engines, fetch-engine or internals', () => {
    // Positive control: the parser reads the Prisma entries the tests do need.
    expect(names.has('@prisma/get-dmmf')).toBe(true);
    expect(names.has('@prisma/dmmf')).toBe(true);
    expect(installedManifests('@prisma/get-dmmf')).toHaveLength(1);
    for (const name of ENGINE_PACKAGES) {
      expect(names.has(name)).toBe(false);
      expect(installedManifests(name)).toEqual([]);
    }
    const manifest = JSON.parse(readFileSync(join(ADAPTER, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    expect(manifest.devDependencies['@prisma/internals']).toBeUndefined();
    expect(manifest.devDependencies['@prisma/get-dmmf']).toBe('7.10.1');
  });

  it('no installed @prisma/* package carries an install-time script', () => {
    const prisma = [...names].filter((n) => n.startsWith('@prisma/')).sort();
    expect(prisma.length).toBeGreaterThan(0);
    for (const name of prisma) {
      const files = installedManifests(name);
      expect(`${name}: ${files.length} installed`).toBe(`${name}: 1 installed`);
      const pkg = JSON.parse(readFileSync(files[0], 'utf8')) as {
        scripts?: Record<string, string>;
      };
      const scripts = pkg.scripts ?? {};
      for (const hook of ['preinstall', 'install', 'postinstall']) {
        expect(`${name}:${hook}:${scripts[hook] ?? ''}`).toBe(`${name}:${hook}:`);
      }
    }
  });
});
