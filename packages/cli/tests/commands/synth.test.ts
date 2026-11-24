// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ENTRY_EXTENSIONS, identityOf, runnerFor, sameIdentity } from '../../src/commands/synth';
import { runCli, Io } from '../../src/run';

const README = path.join(__dirname, '..', '..', 'README.md');

/** Whether a process with this pid still exists. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const APPS = path.join(__dirname, '..', 'fixtures', 'apps');
function io(): Io & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    stdinIsTTY: false,
    prompt: async () => '',
  };
}

describe('runnerFor', () => {
  it('picks node for .js, node -r ts-node/register for .ts, python3 for .py', () => {
    expect(runnerFor('app.js')).toEqual({
      command: process.execPath,
      args: [path.resolve('app.js')],
    });
    expect(runnerFor('app.ts')).toEqual({
      command: process.execPath,
      args: ['-r', 'ts-node/register', path.resolve('app.ts')],
    });
    expect(runnerFor('app.py')).toEqual({ command: 'python3', args: [path.resolve('app.py')] });
  });
  it('refuses another extension', () => {
    expect(() => runnerFor('app.rb')).toThrow(
      /app\.rb: unsupported entry; use \.ts, \.js, \.cjs, \.mjs or \.py/,
    );
  });
});

describe('identityOf', () => {
  it('is the same for one directory and differs for another or a non-directory', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-ident-'));
    const a = path.join(base, 'a');
    const b = path.join(base, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(base, 'f'), '');
    expect(sameIdentity(identityOf(a), identityOf(a))).toBe(true);
    expect(sameIdentity(identityOf(a), identityOf(b))).toBe(false);
    expect(identityOf(path.join(base, 'f'))).toBeUndefined();
    expect(identityOf(path.join(base, 'missing'))).toBeUndefined();
    expect(sameIdentity(undefined, undefined)).toBe(false);
  });
});

describe('cfq synth', () => {
  let outdir: string;
  beforeEach(() => {
    outdir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-synth-')), 'cfq.out');
  });

  it('runs a JS entry with CFQ_OUTDIR set and reads the assembly back', async () => {
    const o = io();
    expect(
      await runCli(['synth', path.join(APPS, 'writes-manifest.js'), '--outdir', outdir], o),
    ).toBe(0);
    expect(fs.existsSync(path.join(outdir, 'manifest.json'))).toBe(true);
    expect(o.out.join('')).toMatch(/1 resource\(s\) in .*cfq\.out/);
  });

  it('propagates a non-zero entry exit as exit 2 with the entry stderr', async () => {
    const o = io();
    expect(
      await runCli(['synth', path.join(APPS, 'exits-nonzero.js'), '--outdir', outdir], o),
    ).toBe(2);
    expect(o.err.join('')).toMatch(/entry exited with code 1/);
    expect(o.err.join('')).toMatch(/CFQ-LAYOUT-001/);
  });

  it('refuses a stale assembly that the entry did not rewrite', async () => {
    fs.mkdirSync(outdir, { recursive: true });
    fs.writeFileSync(
      path.join(outdir, 'manifest.json'),
      JSON.stringify({ version: 1, resources: [] }),
    );
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(outdir, 'manifest.json'), old, old);
    const o = io();
    // A trivial entry that exits 0 and writes nothing, so only the stale check can refuse.
    const noop = path.join(path.dirname(outdir), 'noop.js');
    fs.writeFileSync(noop, 'process.exit(0)');
    expect(await runCli(['synth', noop, '--outdir', outdir], o)).toBe(2);
    expect(o.err.join('')).toMatch(/manifest\.json was not written by this run/);
  });

  /** Writes a finished assembly with a run sidecar (the run nonce and the hash of each file) into `dir`. */
  function seedAssembly(dir: string, run: string): void {
    fs.mkdirSync(dir, { recursive: true });
    const files: Record<string, string> = {
      'app%2FOnly.cli-input.json': JSON.stringify({
        AwsAccountId: '{{account}}',
        FolderId: 'f1',
        Name: 'Only',
      }),
      'app%2FOnly.template.json': JSON.stringify({
        Resources: { Only: { Type: 'AWS::QuickSight::Folder', Properties: {} } },
      }),
      'manifest.json': JSON.stringify({
        version: 1,
        resources: [
          {
            constructPath: 'app/Only',
            resourceType: 'Folder',
            resourceId: 'f1',
            files: {
              cliInput: 'app%2FOnly.cli-input.json',
              template: 'app%2FOnly.template.json',
            },
            dependsOn: [],
            findings: [],
          },
        ],
      }),
    };
    const hashes: Record<string, string> = {};
    for (const [name, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), text);
      hashes[name] = createHash('sha256').update(text).digest('hex');
    }
    fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
    fs.writeFileSync(
      path.join(dir, 'manifest.run.json'),
      JSON.stringify({ version: 1, run, files: hashes }),
    );
  }

  it('an app that only touches the stale manifest is refused', async () => {
    seedAssembly(outdir, '0123456789abcdef');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(outdir, 'manifest.json'), old, old);
    const o = io();
    const app = path.join(APPS, 'touches-stale-manifest.js');
    expect(await runCli(['synth', app, '--outdir', outdir], o)).toBe(2);
    expect(o.err.join('')).toMatch(/was not written by this run \(stale assembly\)/);
    expect(o.err.join('')).toMatch(/run id did not change/);
  });

  it('an assembly without a sidecar keeps the mtime rule', async () => {
    const noop = path.join(path.dirname(outdir), 'noop.js');
    fs.writeFileSync(noop, 'process.exit(0)');

    // An old manifest that nothing rewrites is refused by the clock, with the original text only.
    seedAssembly(outdir, '0123456789abcdef');
    fs.rmSync(path.join(outdir, 'manifest.run.json'));
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(outdir, 'manifest.json'), old, old);
    const stale = io();
    expect(await runCli(['synth', noop, '--outdir', outdir], stale)).toBe(2);
    expect(stale.err.join('')).toMatch(
      /manifest\.json was not written by this run \(stale assembly\)/,
    );
    expect(stale.err.join('')).not.toMatch(/run id did not change/);

    // A manifest whose time is current passes on the clock alone, as before the sidecar existed.
    const touched = io();
    const app = path.join(APPS, 'touches-stale-manifest.js');
    expect(await runCli(['synth', app, '--outdir', outdir], touched)).toBe(0);
    expect(touched.out.join('')).toMatch(/1 resource\(s\) in .*cfq\.out/);
  });

  it.each([
    ['into an assembly from an earlier run', true],
    ['into an empty directory', false],
  ])('a fresh synth passes without consulting mtime (%s)', async (_label, seeded) => {
    if (seeded) seedAssembly(outdir, '0123456789abcdef');
    const realFs = jest.requireActual<typeof import('node:fs')>('node:fs');
    const spy = jest.spyOn(realFs, 'statSync');
    const o = io();
    try {
      const app = path.join(APPS, 'writes-sidecar-assembly.js');
      expect(await runCli(['synth', app, '--outdir', outdir], o)).toBe(0);
      const manifestReads = spy.mock.calls.filter(
        ([p]) => path.basename(String(p)) === 'manifest.json',
      );
      expect(manifestReads).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
    expect(o.out.join('')).toMatch(/1 resource\(s\) in .*cfq\.out/);
  });

  it('refuses an app that replaces the output directory instead of writing into it', async () => {
    const o = io();
    expect(
      await runCli(['synth', path.join(APPS, 'writes-elsewhere.js'), '--outdir', outdir], o),
    ).toBe(2);
    expect(o.err.join('')).toMatch(/replaced cfq\.out/);
  });

  it('accepts an app that writes into the output directory that already exists', async () => {
    fs.mkdirSync(outdir, { recursive: true });
    const o = io();
    expect(
      await runCli(['synth', path.join(APPS, 'writes-manifest.js'), '--outdir', outdir], o),
    ).toBe(0);
  });

  it('refuses an app that swaps the output directory for a symlink', async () => {
    const dir = path.dirname(outdir);
    const real = path.join(dir, 'real');
    fs.mkdirSync(real);
    const swap = path.join(dir, 'swap.js');
    fs.writeFileSync(
      swap,
      [
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        'const out = process.env.CFQ_OUTDIR;',
        `fs.cpSync(${JSON.stringify(path.join(APPS, '..', 'assembly'))}, ${JSON.stringify(real)}, { recursive: true });`,
        'fs.rmSync(out, { recursive: true, force: true });',
        `fs.symlinkSync(${JSON.stringify(real)}, out);`,
      ].join('\n'),
    );
    const o = io();
    expect(await runCli(['synth', swap, '--outdir', outdir], o)).toBe(2);
    expect(o.err.join('')).toMatch(/replaced cfq\.out/);
  });

  describe('--timeout', () => {
    it('kills a hanging app and reports the timeout', async () => {
      const o = io();
      const code = await runCli(
        ['synth', path.join(APPS, 'hangs.js'), '--outdir', outdir, '--timeout', '1'],
        o,
      );
      expect(code).toBe(2);
      expect(o.err.join('')).toMatch(/did not finish within 1 s/);
      const pid = Number(/pid (\d+)/.exec(o.out.join(''))?.[1]);
      expect(Number.isInteger(pid)).toBe(true);
      const deadline = Date.now() + 2000;
      while (alive(pid) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(alive(pid)).toBe(false);
    }, 20_000);

    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
      'takes the app down when the cfq process gets %s',
      async (signal) => {
        const pkg = path.join(__dirname, '..', '..');
        const pidFile = path.join(path.dirname(outdir), 'app.pid');
        const cfq = spawn(
          process.execPath,
          [
            '-r',
            'ts-node/register/transpile-only',
            path.join(pkg, 'src', 'bin', 'cfq.ts'),
            'synth',
            path.join(APPS, 'hangs.js'),
            '--outdir',
            outdir,
            '--timeout',
            '60',
          ],
          {
            cwd: pkg,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, CFQ_TEST_PID_FILE: pidFile },
          },
        );
        // The app's output is forwarded only at its end, so the app writes its pid to a file instead.
        const exited = new Promise<void>((resolve) => cfq.on('close', () => resolve()));
        let pid = NaN;
        const deadline = Date.now() + 60_000;
        while (Number.isNaN(pid) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 100));
          if (fs.existsSync(pidFile)) pid = Number(fs.readFileSync(pidFile, 'utf8'));
        }
        expect(Number.isInteger(pid)).toBe(true);
        try {
          cfq.kill(signal);
          await exited;
          const gone = Date.now() + 3000;
          while (alive(pid) && Date.now() < gone) {
            await new Promise((r) => setTimeout(r, 50));
          }
          expect(alive(pid)).toBe(false);
        } finally {
          if (alive(pid)) process.kill(pid, 'SIGKILL');
        }
      },
      90_000,
    );

    it.each(['0', 'x', '1.5', '', '99999999999'])(
      'refuses --timeout %j as a usage error',
      async (v) => {
        const o = io();
        expect(
          await runCli(
            ['synth', path.join(APPS, 'writes-manifest.js'), '--outdir', outdir, '--timeout', v],
            o,
          ),
        ).toBe(2);
        expect(o.err.join('')).toMatch(/--timeout.*positive whole number of seconds/);
        expect(fs.existsSync(path.join(outdir, 'manifest.json'))).toBe(false);
      },
    );

    it('applies no bound without the flag and passes with one that is not reached', async () => {
      const o = io();
      expect(
        await runCli(
          ['synth', path.join(APPS, 'writes-manifest.js'), '--outdir', outdir, '--timeout', '60'],
          o,
        ),
      ).toBe(0);
    });
  });

  describe('README', () => {
    it('lists exactly the entry extensions the command accepts', () => {
      const quoted = ENTRY_EXTENSIONS.map((e) => `\`${e}\``);
      const expected = `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`;
      const m = /An entry file has one of the extensions (.+)\.$/m.exec(
        fs.readFileSync(README, 'utf8'),
      );
      expect(m).not.toBeNull();
      expect(m?.[1]).toBe(expected);
    });

    it('documents the --timeout flag', () => {
      expect(fs.readFileSync(README, 'utf8')).toMatch(/--timeout <seconds>/);
    });
  });

  it('synthesizes a real @cfq/core app written in TypeScript', async () => {
    const o = io();
    expect(await runCli(['synth', path.join(APPS, 'core-app.ts'), '--outdir', outdir], o)).toBe(0);
    const manifest = JSON.parse(fs.readFileSync(path.join(outdir, 'manifest.json'), 'utf8'));
    expect(manifest.resources[0]).toMatchObject({
      resourceType: 'Dashboard',
      resourceId: 'sales-dash',
    });
    const input = JSON.parse(
      fs.readFileSync(path.join(outdir, manifest.resources[0].files.cliInput), 'utf8'),
    );
    expect(input.Definition.Sheets[0].SheetId).toBe('sheet-1');
  }, 60_000);
});
