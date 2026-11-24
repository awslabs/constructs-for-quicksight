// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

jest.mock('@cfq/cli', () => ({
  runPlan: jest.fn(),
  runApply: jest.fn(),
  runImport: jest.fn(),
}));

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as cli from '@cfq/cli';
import { connect, callTool } from './helpers/connect';
import { MAX_INLINE_SOURCE_BYTES, MAX_INLINE_SOURCE_HARD_BYTES } from '../src/limits';

const runImport = cli.runImport as jest.MockedFunction<typeof cli.runImport>;

describe('import_dashboard', () => {
  let h: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    h = await connect();
    runImport.mockReset();
  });
  afterEach(async () => {
    await h.close();
  });

  test('returns the TypeScript source runImport produced, for each kind', async () => {
    for (const kind of ['dashboard', 'analysis', 'data-set'] as const) {
      runImport.mockResolvedValueOnce(`// ${kind}\nexport const x = 1;\n`);
      const r = await callTool(h.client, 'import_dashboard', {
        id: 'sales-2026',
        region: 'us-east-1',
        kind,
      });
      expect(r.isError).toBeUndefined();
      expect(r.structuredContent).toEqual({ source: `// ${kind}\nexport const x = 1;\n` });
      expect(runImport).toHaveBeenLastCalledWith(kind, {
        id: 'sales-2026',
        region: 'us-east-1',
        profile: undefined,
      });
    }
  });

  test('region and profile are optional', async () => {
    runImport.mockResolvedValueOnce('// dashboard\n');
    const r = await callTool(h.client, 'import_dashboard', { id: 'sales-2026', kind: 'dashboard' });
    expect(r.isError).toBeUndefined();
    expect(runImport).toHaveBeenLastCalledWith('dashboard', {
      id: 'sales-2026',
      region: undefined,
      profile: undefined,
    });
  });

  test('malformed input: an unknown kind is refused', async () => {
    const r = await callTool(h.client, 'import_dashboard', {
      id: 'x',
      region: 'us-east-1',
      kind: 'theme',
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Input validation error/);
    expect(runImport).not.toHaveBeenCalled();
  });

  describe('a source over the inline limit goes to a file under the out root', () => {
    const big = `// big\n${'export const x = 1;\n'.repeat(5000)}`;
    const args = { id: 'sales-2026', region: 'us-east-1', kind: 'dashboard' };
    let root: string;
    let outside: string;
    let rooted: Awaited<ReturnType<typeof connect>>;
    beforeEach(async () => {
      root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-import-')));
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-import-outside-'));
      rooted = await connect({ outRoot: root });
    });
    afterEach(async () => {
      await rooted.close();
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    });

    function errorOf(r: { structuredContent?: unknown }): { name: string; message: string } {
      return (r.structuredContent as { error: { name: string; message: string } }).error;
    }

    test('the big fixture really is over the limit, and a small one still returns inline', async () => {
      expect(Buffer.byteLength(big)).toBeGreaterThan(MAX_INLINE_SOURCE_BYTES);
      const small = '// small\nexport const x = 1;\n';
      expect(Buffer.byteLength(small)).toBeLessThanOrEqual(MAX_INLINE_SOURCE_BYTES);
      runImport.mockResolvedValueOnce(small);
      const r = await callTool(rooted.client, 'import_dashboard', args);
      expect(r.isError).toBeUndefined();
      expect(r.structuredContent).toEqual({ source: small });
    });

    test('with no outDir it is refused by name, with the byte count and the limit', async () => {
      runImport.mockResolvedValueOnce(big);
      const r = await callTool(rooted.client, 'import_dashboard', args);
      expect(r.isError).toBe(true);
      const err = errorOf(r);
      expect(err.name).toBe('OutDirRequiredError');
      expect(err.message).toContain(String(Buffer.byteLength(big)));
      expect(err.message).toContain(String(MAX_INLINE_SOURCE_BYTES));
      expect(err.message).toContain('outDir');
    });

    test('with an outDir under the root it is written there and the result names the file and its hash', async () => {
      runImport.mockResolvedValueOnce(big);
      const r = await callTool(rooted.client, 'import_dashboard', {
        ...args,
        outDir: path.join(root, 'imports'),
      });
      expect(r.isError).toBeUndefined();
      const out = r.structuredContent as {
        source?: string;
        file: { name: string; sha256: string; bytes: number };
      };
      expect(out.source).toBeUndefined();
      expect(out.file.bytes).toBe(Buffer.byteLength(big));
      const written = fs.readFileSync(path.join(root, 'imports', out.file.name));
      expect(written.toString('utf8')).toBe(big);
      expect(createHash('sha256').update(written).digest('hex')).toBe(out.file.sha256);
    });

    test('an outDir outside the root is refused and nothing is written', async () => {
      runImport.mockResolvedValueOnce(big);
      const r = await callTool(rooted.client, 'import_dashboard', { ...args, outDir: outside });
      expect(r.isError).toBe(true);
      expect(errorOf(r).name).toBe('OutDirError');
      expect(fs.readdirSync(outside)).toEqual([]);
    });

    test('a server without the root refuses an outDir before it calls AWS', async () => {
      const bare = await connect();
      try {
        const r = await callTool(bare.client, 'import_dashboard', { ...args, outDir: root });
        expect(r.isError).toBe(true);
        expect(errorOf(r).name).toBe('OutDirError');
        expect(errorOf(r).message).toMatch(/--out-root/);
        expect(runImport).not.toHaveBeenCalled();
      } finally {
        await bare.close();
      }
    });
  });

  describe('inline: true has a hard ceiling', () => {
    const args = { id: 'sales-2026', region: 'us-east-1', kind: 'dashboard' };
    const sourceOfBytes = (bytes: number): string => 'a'.repeat(bytes);

    function errorOf(r: { structuredContent?: unknown }): { name: string; message: string } {
      return (r.structuredContent as { error: { name: string; message: string } }).error;
    }

    test('the ceiling is above the default inline limit', () => {
      expect(MAX_INLINE_SOURCE_HARD_BYTES).toBeGreaterThan(MAX_INLINE_SOURCE_BYTES);
    });

    test('a source exactly at the ceiling is still returned inline', async () => {
      const at = sourceOfBytes(MAX_INLINE_SOURCE_HARD_BYTES);
      runImport.mockResolvedValueOnce(at);
      const r = await callTool(h.client, 'import_dashboard', { ...args, inline: true });
      expect(r.isError).toBeUndefined();
      expect((r.structuredContent as { source: string }).source.length).toBe(at.length);
    });

    test('a source over the ceiling with inline: true is OutDirRequiredError naming outDir only', async () => {
      runImport.mockResolvedValueOnce(sourceOfBytes(MAX_INLINE_SOURCE_HARD_BYTES + 1));
      const r = await callTool(h.client, 'import_dashboard', { ...args, inline: true });
      expect(r.isError).toBe(true);
      const err = errorOf(r);
      expect(err.name).toBe('OutDirRequiredError');
      expect(err.message).toContain('outDir');
      expect(err.message).toContain(String(MAX_INLINE_SOURCE_HARD_BYTES + 1));
      expect(err.message).not.toContain('inline: true');
    });

    test('over the ceiling without inline: true does not offer inline either', async () => {
      runImport.mockResolvedValueOnce(sourceOfBytes(MAX_INLINE_SOURCE_HARD_BYTES + 1));
      const r = await callTool(h.client, 'import_dashboard', args);
      expect(r.isError).toBe(true);
      expect(errorOf(r).name).toBe('OutDirRequiredError');
      expect(errorOf(r).message).not.toContain('inline: true');
    });

    test('the tool description names the ceiling', async () => {
      const listed = await h.client.listTools();
      const tool = listed.tools.find((t) => t.name === 'import_dashboard');
      expect(tool?.description).toContain(`hard ceiling of ${MAX_INLINE_SOURCE_HARD_BYTES} bytes`);
    });
  });

  test('ResourceNotFoundException is returned by name', async () => {
    const e = new Error('Dashboard sales-2026 not found');
    e.name = 'ResourceNotFoundException';
    runImport.mockRejectedValue(e);
    const r = await callTool(h.client, 'import_dashboard', {
      id: 'sales-2026',
      region: 'us-east-1',
      kind: 'dashboard',
    });
    expect(r.structuredContent).toEqual({
      error: { name: 'ResourceNotFoundException', message: 'Dashboard sales-2026 not found' },
    });
  });
});
