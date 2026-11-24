// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// docs/quickstart.md shows one TypeScript program. smoke/typescript/quickstart.ts is that program, compiled by
// this workspace's tsc run and executed here, so the page cannot drift from the library without a red test.
const REPO = resolve(__dirname, '..', '..');
const PAGE = join(REPO, 'docs', 'quickstart.md');
const PROGRAM = join(__dirname, '..', 'typescript', 'quickstart.ts');

function programsInPage(): string[] {
  const page = readFileSync(PAGE, 'utf8');
  const blocks = [...page.matchAll(/```typescript\n([\s\S]*?)\n```/g)].map((m) => m[1]);
  return blocks.filter((b) => b.includes('new QuickSightApp('));
}

describe('docs/quickstart.md program', () => {
  it('is the page block that builds the app, byte for byte', () => {
    const blocks = programsInPage();
    expect(blocks).toHaveLength(1);
    expect(blocks[0] + '\n').toBe(readFileSync(PROGRAM, 'utf8'));
  });

  describe('when run', () => {
    let outdir = '';
    let logged: jest.SpyInstance;
    const previous = process.env.CFQ_OUTDIR;
    beforeAll(() => {
      outdir = mkdtempSync(join(tmpdir(), 'cfq-quickstart-'));
      process.env.CFQ_OUTDIR = join(outdir, 'cfq.out');
      logged = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('../typescript/quickstart');
      });
    });
    afterAll(() => {
      jest.restoreAllMocks();
      if (previous === undefined) {
        delete process.env.CFQ_OUTDIR;
      } else {
        process.env.CFQ_OUTDIR = previous;
      }
      rmSync(outdir, { recursive: true, force: true });
    });

    it('writes a finished manifest with the three resources in dependency order', () => {
      const dir = join(outdir, 'cfq.out');
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      expect(manifest.complete).toBe(true);
      expect(manifest.resources.map((r: { constructPath: string }) => r.constructPath)).toEqual([
        'Warehouse',
        'Sales',
        'SalesOverview',
      ]);
      expect(manifest.resources.map((r: { resourceType: string }) => r.resourceType)).toEqual([
        'DataSource',
        'DataSet',
        'Dashboard',
      ]);
      expect(existsSync(join(dir, '.cfq-pending.json'))).toBe(false);
    });

    it('prints the count line and no warning, as the page says', () => {
      const lines = logged.mock.calls.map((call) => String(call[0]));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^3 resources in /);
    });

    it('writes exactly the files the page lists, each readable by its owner only', () => {
      const dir = join(outdir, 'cfq.out');
      const names = [
        'manifest.json',
        'manifest.run.json',
        '.gitignore',
        'Warehouse.cli-input.json',
        'Warehouse.template.json',
        'Sales.cli-input.json',
        'Sales.template.json',
        'SalesOverview.cli-input.json',
        'SalesOverview.template.json',
        'SalesOverview.permissions.cli-input.json',
      ];
      expect(readdirSync(dir).sort()).toEqual([...names].sort());
      for (const name of names) {
        expect(existsSync(join(dir, name))).toBe(true);
        if (process.platform !== 'win32') {
          expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
        }
      }
      expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('*\n');
    });
  });
});
