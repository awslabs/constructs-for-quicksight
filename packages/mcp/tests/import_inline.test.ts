// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

jest.mock('@cfq/cli', () => ({
  runPlan: jest.fn(),
  runApply: jest.fn(),
  runImport: jest.fn(),
}));

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as cli from '@cfq/cli';
import { connect, callTool } from './helpers/connect';
import { MAX_INLINE_SOURCE_BYTES } from '../src/limits';

const runImport = cli.runImport as jest.MockedFunction<typeof cli.runImport>;

const big = `// big\n${'export const x = 1;\n'.repeat(5000)}`;
const args = { id: 'sales-2026', region: 'us-east-1', kind: 'dashboard' };

function errorOf(r: { structuredContent?: unknown }): { name: string; message: string } {
  return (r.structuredContent as { error: { name: string; message: string } }).error;
}

describe('import_dashboard: a large source has a way out on every server', () => {
  beforeEach(() => {
    runImport.mockReset();
  });

  test('the fixture is over the inline limit', () => {
    expect(Buffer.byteLength(big)).toBeGreaterThan(MAX_INLINE_SOURCE_BYTES);
  });

  test('inline: true returns a large source on a server with no out root', async () => {
    const bare = await connect();
    try {
      runImport.mockResolvedValueOnce(big);
      const r = await callTool(bare.client, 'import_dashboard', { ...args, inline: true });
      expect(r.isError).toBeUndefined();
      expect(r.structuredContent).toEqual({ source: big });
    } finally {
      await bare.close();
    }
  });

  test('inline: true cannot be combined with outDir', async () => {
    const bare = await connect();
    try {
      const r = await callTool(bare.client, 'import_dashboard', {
        ...args,
        inline: true,
        outDir: '/some/dir',
      });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/inline: true cannot be combined with outDir/);
      expect(runImport).not.toHaveBeenCalled();
    } finally {
      await bare.close();
    }
  });

  test('without inline, a server with no out root says the server needs the flag, not "pass outDir"', async () => {
    const bare = await connect();
    try {
      runImport.mockResolvedValueOnce(big);
      const r = await callTool(bare.client, 'import_dashboard', args);
      expect(r.isError).toBe(true);
      const err = errorOf(r);
      expect(err.name).toBe('OutDirRequiredError');
      expect(err.message).toMatch(/start the server with/);
      expect(err.message).toContain('inline: true');
      expect(err.message).not.toMatch(/pass outDir/);
    } finally {
      await bare.close();
    }
  });

  test('without inline, a server with an out root names both ways out', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-inline-')));
    const rooted = await connect({ outRoot: root });
    try {
      runImport.mockResolvedValueOnce(big);
      const r = await callTool(rooted.client, 'import_dashboard', args);
      expect(r.isError).toBe(true);
      const err = errorOf(r);
      expect(err.message).toMatch(/pass outDir/);
      expect(err.message).toContain('inline: true');
    } finally {
      await rooted.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('an outDir below a regular file is an OutDirError, not a plain error', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-notdir-')));
    fs.writeFileSync(path.join(root, 'somefile.txt'), 'x');
    const rooted = await connect({ outRoot: root });
    try {
      runImport.mockResolvedValueOnce(big);
      const r = await callTool(rooted.client, 'import_dashboard', {
        ...args,
        outDir: path.join(root, 'somefile.txt', 'sub'),
      });
      expect(r.isError).toBe(true);
      expect(errorOf(r).name).toBe('OutDirError');
      // The lstat call is the one that threw: its message says "used", the mkdir message says "created".
      expect(errorOf(r).message).toMatch(/cannot be used: ENOTDIR/);
    } finally {
      await rooted.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test(`lstat reports ENOTDIR for a path through a regular file (node ${process.version})`, () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-lstat-')));
    try {
      fs.writeFileSync(path.join(root, 'somefile.txt'), 'x');
      let code: string | undefined;
      try {
        fs.lstatSync(path.join(root, 'somefile.txt', 'sub'), { throwIfNoEntry: false });
      } catch (err) {
        code = (err as NodeJS.ErrnoException).code;
      }
      // Recorded for the venue: with throwIfNoEntry false this node still throws ENOTDIR (it suppresses ENOENT only).
      expect(code).toBe('ENOTDIR');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('an outDir that is an existing regular file under the root fails in mkdir, as an OutDirError naming EEXIST', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-eexist-')));
    fs.writeFileSync(path.join(root, 'afile'), 'x');
    const rooted = await connect({ outRoot: root });
    try {
      runImport.mockResolvedValueOnce(big);
      const r = await callTool(rooted.client, 'import_dashboard', {
        ...args,
        outDir: path.join(root, 'afile'),
      });
      expect(r.isError).toBe(true);
      const err = errorOf(r);
      expect(err.name).toBe('OutDirError');
      // lstat succeeds on the file, so the throwing call is mkdirSync, whose message says "created".
      expect(err.message).toMatch(/cannot be created: EEXIST/);
      expect(err.message).not.toMatch(/cannot be used/);
    } finally {
      await rooted.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
