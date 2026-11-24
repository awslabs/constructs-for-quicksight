// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildServer,
  createServer,
  parseArgs,
  readyLine,
  resolveOutRoot,
  UsageError,
} from '../src/server';
import { startup } from '../src/startup';
import { sha256Of, writeConfined } from '../src/tools/out_file';

// Passes through to the real writePrivate; the handle tests read the target it was given and can make it fail once.
jest.mock('@cfq/core/assembly', () => {
  const actual = jest.requireActual('@cfq/core/assembly');
  return { ...actual, writePrivate: jest.fn(actual.writePrivate) };
});
// eslint-disable-next-line @typescript-eslint/no-require-imports
const writePrivateMock = require('@cfq/core/assembly').writePrivate as jest.Mock;

const bin = path.resolve(__dirname, '..', 'dist', 'bin.js');

describe('the file-output root is --out-root', () => {
  test('parseArgs reads --out-root and refuses a relative, missing, repeated or dashed value', () => {
    expect(parseArgs(['--out-root', '/abs'])).toEqual({
      allowApply: false,
      help: false,
      outRoot: '/abs',
    });
    for (const argv of [
      ['--out-root', 'relative/dir'],
      ['--out-root'],
      ['--out-root', '/a', '--out-root', '/b'],
      ['--out-root', '--allow-apply'],
    ]) {
      expect(() => parseArgs(argv)).toThrow(UsageError);
      expect(() => parseArgs(argv)).toThrow(/--out-root/);
    }
  });

  test('the old spelling is refused with a usage error that names the new flag', () => {
    expect(() => parseArgs(['--formula-out-root', '/abs'])).toThrow(UsageError);
    expect(() => parseArgs(['--formula-out-root', '/abs'])).toThrow(/renamed to --out-root/);
  });

  test('a library caller passing the old formulaOutRoot key gets a UsageError from buildServer and createServer', () => {
    const stale = { allowApply: false, formulaOutRoot: '/abs' } as unknown as Parameters<
      typeof buildServer
    >[0];
    expect(() => buildServer(stale)).toThrow(UsageError);
    expect(() => buildServer(stale)).toThrow(/formulaOutRoot was renamed to outRoot/);
    expect(() => createServer(stale)).toThrow(UsageError);
    // A spread-built options object carries the key too, whatever its value.
    const spread = { ...{ allowApply: false }, formulaOutRoot: undefined } as unknown as Parameters<
      typeof buildServer
    >[0];
    expect(() => buildServer(spread)).toThrow(UsageError);
    // The new key alone still builds.
    expect(buildServer({ allowApply: false }).outRoot).toBeUndefined();
  });

  test('the ready line names the out root only when one is set', () => {
    expect(readyLine(false)).toBe('cfq-mcp ready; apply disabled\n');
    expect(readyLine(true, '/real/root')).toBe(
      'cfq-mcp ready; apply ENABLED (--allow-apply); out-root=/real/root\n',
    );
  });

  test('createServer refuses an out root that does not exist, naming the flag', () => {
    expect(() => createServer({ allowApply: false, outRoot: '/no/such/dir/anywhere' })).toThrow(
      /--out-root \/no\/such\/dir\/anywhere cannot be used/,
    );
  });

  test('buildServer resolves the root once and returns the real path', () => {
    const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-outroot-')));
    const link = `${real}-link`;
    fs.symlinkSync(real, link);
    try {
      expect(buildServer({ allowApply: false, outRoot: link }).outRoot).toBe(real);
      expect(buildServer({ allowApply: false }).outRoot).toBeUndefined();
    } finally {
      fs.rmSync(link, { force: true });
      fs.rmSync(real, { recursive: true, force: true });
    }
  });

  test('a filesystem root is refused as --out-root at startup', () => {
    expect(() => resolveOutRoot('/')).toThrow(UsageError);
    expect(() => resolveOutRoot('/')).toThrow(
      /--out-root \/ is a filesystem root; give a writable directory below it/,
    );
    expect(() => buildServer({ allowApply: false, outRoot: '/' })).toThrow(UsageError);
    // A directory below the root is still accepted.
    const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-outroot-')));
    try {
      expect(resolveOutRoot(real)).toBe(real);
    } finally {
      fs.rmSync(real, { recursive: true, force: true });
    }
  });

  test('the command line refuses the old flag with exit 64 and names --out-root', () => {
    const p = spawnSync(process.execPath, [bin, '--formula-out-root', '/tmp'], {
      encoding: 'utf8',
    });
    expect(p.status).toBe(64);
    expect(p.stdout).toBe('');
    expect(p.stderr).toContain('--out-root');
  });

  test('a missing out root directory exits 64 with the flag named, from createServer', () => {
    const p = spawnSync(process.execPath, [bin, '--out-root', '/no/such/dir/anywhere'], {
      encoding: 'utf8',
    });
    expect(p.status).toBe(64);
    expect(p.stdout).toBe('');
    expect(p.stderr).toContain('--out-root /no/such/dir/anywhere cannot be used');
  });

  test('startup: a UsageError is a usage outcome; any other error from the builder propagates', () => {
    const boom = () => {
      throw new TypeError('registration exploded');
    };
    expect(() => startup([], process.stderr, boom)).toThrow(TypeError);
    const usage = () => {
      throw new UsageError('--out-root x cannot be used');
    };
    expect(startup(['--out-root', '/abs'], process.stderr, usage)).toEqual({
      kind: 'usage',
      message: '--out-root x cannot be used',
    });
    expect(startup(['--help'], process.stderr, boom)).toEqual({ kind: 'help' });
    expect(startup(['--bogus'], process.stderr, boom).kind).toBe('usage');
  });

  test('--help prints the usage and exits 0', () => {
    const p = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
    expect(p.status).toBe(0);
    expect(p.stdout).toBe('');
    expect(p.stderr).toContain('usage: cfq-mcp');
  });

  const onLinux = process.platform === 'linux' ? test : test.skip;

  function tempRoot(): string {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-handle-')));
  }

  onLinux('the write goes through the pinned directory handle on linux', () => {
    const root = tempRoot();
    try {
      writePrivateMock.mockClear();
      const written = writeConfined(root, root, 'hello', 'txt');
      expect(writePrivateMock).toHaveBeenCalledTimes(1);
      const target = writePrivateMock.mock.calls[0][0] as string;
      expect(target).toMatch(/^\/proc\/self\/fd\/\d+\//);
      expect(path.basename(target)).toBe(written.name);
      expect(fs.readFileSync(path.join(root, written.name), 'utf8')).toBe('hello');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a directory that moved during a non-linux write is reported', () => {
    const root = tempRoot();
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    const moved = `${root}-moved`;
    try {
      const dir = path.join(root, 'out');
      fs.mkdirSync(dir);
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      // The write lands, then the directory is swapped for another one at the same path.
      writePrivateMock.mockImplementationOnce((target: string, data: Buffer) => {
        const actual = jest.requireActual('@cfq/core/assembly');
        actual.writePrivate(target, data);
        fs.renameSync(dir, moved);
        fs.mkdirSync(dir);
      });
      let message = '';
      try {
        writeConfined(root, dir, 'swapped', 'txt');
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(/changed during the write/);
      expect(message).toContain(`${sha256Of('swapped')}.txt`);
      expect(message).toContain(dir);
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
      fs.rmSync(moved, { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a nested outDir write round-trips with the same WrittenFile shape', () => {
    const root = tempRoot();
    try {
      const nested = path.join(root, 'a', 'b');
      const first = writeConfined(root, nested, 'payload', 'json');
      expect(Object.keys(first).sort()).toEqual(['bytes', 'name', 'sha256']);
      expect(first.bytes).toBe(7);
      expect(first.name).toBe(`${first.sha256}.json`);
      expect(fs.readFileSync(path.join(nested, first.name), 'utf8')).toBe('payload');
      // The same content again is reused, with the same shape.
      expect(writeConfined(root, nested, 'payload', 'json')).toEqual(first);
      // Other bytes under the name are a broken earlier write and are replaced.
      fs.writeFileSync(path.join(nested, first.name), 'broken');
      const again = writeConfined(root, nested, 'payload', 'json');
      expect(again).toEqual({ ...first, replaced: true });
      expect(fs.readFileSync(path.join(nested, first.name), 'utf8')).toBe('payload');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  onLinux('the handle is closed on every arm', () => {
    const root = tempRoot();
    const open = () => fs.readdirSync('/proc/self/fd').length;
    try {
      writeConfined(root, root, 'warm', 'txt');
      const before = open();
      // Written, reused, replaced.
      writeConfined(root, path.join(root, 'd'), 'one', 'txt');
      writeConfined(root, path.join(root, 'd'), 'one', 'txt');
      const name = `${writeConfined(root, path.join(root, 'd'), 'one', 'txt').sha256}.txt`;
      fs.writeFileSync(path.join(root, 'd', name), 'broken');
      writeConfined(root, path.join(root, 'd'), 'one', 'txt');
      expect(open()).toBe(before);
      // The write failing.
      writePrivateMock.mockImplementationOnce(() => {
        throw new Error('disk full');
      });
      expect(() => writeConfined(root, path.join(root, 'd'), 'two', 'txt')).toThrow(/disk full/);
      expect(open()).toBe(before);
      // An outDir refused before any handle is taken.
      expect(() => writeConfined(root, path.join(os.tmpdir(), 'elsewhere'), 'x', 'txt')).toThrow();
      expect(open()).toBe(before);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a non-UsageError thrown while building the server exits 1 with its stack, not 64', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-mcp-preload-'));
    const preload = path.join(dir, 'preload.js');
    fs.writeFileSync(
      preload,
      `const s = require(${JSON.stringify(path.resolve(__dirname, '..', 'dist', 'server.js'))});\n` +
        `s.buildServer = () => { throw new TypeError('registration exploded'); };\n`,
    );
    try {
      const p = spawnSync(process.execPath, ['--require', preload, bin], { encoding: 'utf8' });
      expect(p.status).toBe(1);
      expect(p.stdout).toBe('');
      expect(p.stderr).toContain('cfq-mcp failed to start');
      expect(p.stderr).toContain('registration exploded');
      expect(p.stderr).toContain('TypeError');
      expect(p.stderr).not.toContain('usage: cfq-mcp');
    } finally {
      fs.rmSync(preload, { force: true });
      fs.rmdirSync(dir);
    }
  });
});
