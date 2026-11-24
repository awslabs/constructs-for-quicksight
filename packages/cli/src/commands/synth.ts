// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readRunSidecar } from '@cfq/core/assembly';
import { InvalidArgumentError } from 'commander';
import type { Command } from 'commander';
import { LoadedAssembly, readAssembly } from '../assembly/readAssembly';
import { refuse } from '../errors';
import { Io, ioOf } from '../run';

export const OUTDIR_ENV = 'CFQ_OUTDIR';

/** The entry-file extensions `runnerFor` accepts, in the order the refusal and the README name them. */
export const ENTRY_EXTENSIONS = ['.ts', '.js', '.cjs', '.mjs', '.py'] as const;

/** The longest `--timeout`, in seconds: the largest delay a Node timer takes (2^31 - 1 ms), rounded down. */
export const MAX_TIMEOUT_SECONDS = 2_147_483;

/** The refusal text's list: `.ts, .js, .cjs, .mjs or .py`. */
function extensionList(): string {
  return `${ENTRY_EXTENSIONS.slice(0, -1).join(', ')} or ${ENTRY_EXTENSIONS[ENTRY_EXTENSIONS.length - 1]}`;
}

/** The `--timeout` value parser: a positive whole number of seconds, at most `MAX_TIMEOUT_SECONDS`. */
export function parseTimeoutSeconds(value: string): number {
  if (!/^[1-9][0-9]*$/.test(value) || Number(value) > MAX_TIMEOUT_SECONDS) {
    throw new InvalidArgumentError(
      `--timeout takes a positive whole number of seconds (at most ${MAX_TIMEOUT_SECONDS}), got "${value}"`,
    );
  }
  return Number(value);
}

/** What the filesystem says a directory is: the device and inode, and whether the path is a symlink. */
export interface DirIdentity {
  dev: number;
  ino: number;
  link: boolean;
}

/** The identity of the directory at `p` (a symlink is followed for dev and ino), or undefined when `p` is not a directory. */
export function identityOf(p: string): DirIdentity | undefined {
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return undefined;
    return { dev: st.dev, ino: st.ino, link: fs.lstatSync(p).isSymbolicLink() };
  } catch {
    return undefined;
  }
}

export function sameIdentity(a: DirIdentity | undefined, b: DirIdentity | undefined): boolean {
  return (
    a !== undefined && b !== undefined && a.dev === b.dev && a.ino === b.ino && a.link === b.link
  );
}

export function runnerFor(entry: string): { command: string; args: string[] } {
  const abs = path.resolve(entry);
  switch (path.extname(entry)) {
    case '.ts':
      return { command: process.execPath, args: ['-r', 'ts-node/register', abs] };
    case '.js':
    case '.cjs':
    case '.mjs':
      return { command: process.execPath, args: [abs] };
    case '.py':
      return { command: 'python3', args: [abs] };
    default:
      return refuse(`${entry}: unsupported entry; use ${extensionList()}`);
  }
}

export interface SynthOptions {
  entry: string;
  outdir: string;
  /** Kill the app's process group after this many seconds; no bound when absent. */
  timeoutSeconds?: number;
}

interface ChildResult {
  stdout: string;
  stderr: string;
  status: number | null;
  startError?: Error;
  timedOut: boolean;
}

/**
 * Runs the child to its end. With a bound the child leads its own process group, so the kill at the
 * bound reaches whatever the app started too.
 */
function runChild(
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; cwd: string; timeoutSeconds?: number },
): Promise<ChildResult> {
  return new Promise((resolve) => {
    const bounded = options.timeoutSeconds !== undefined;
    // nosemgrep: child-process-non-literal-command-or-shell -- the user's own app command, run without a shell
    const child = spawn(command, args, {
      env: options.env,
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: bounded,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let done = false;
    child.stdout.setEncoding('utf8').on('data', (s: string) => (stdout += s));
    child.stderr.setEncoding('utf8').on('data', (s: string) => (stderr += s));
    const killGroup = (): void => {
      try {
        process.kill(-(child.pid as number), 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = bounded
      ? setTimeout(
          () => {
            timedOut = true;
            killGroup();
          },
          (options.timeoutSeconds as number) * 1000,
        )
      : undefined;
    // The detached group no longer shares the terminal's signals, so an interrupt that ends this
    // process must take the group with it; then the signal is re-raised so the exit status is the usual one.
    const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    const onSignal = (signal: NodeJS.Signals): void => {
      killGroup();
      for (const s of SIGNALS) process.removeListener(s, onSignal);
      process.kill(process.pid, signal);
    };
    const onExit = (): void => {
      if (!done) killGroup();
    };
    if (bounded) {
      for (const s of SIGNALS) process.on(s, onSignal);
      process.on('exit', onExit);
    }
    const finish = (result: Omit<ChildResult, 'stdout' | 'stderr' | 'timedOut'>): void => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (bounded) {
        for (const s of SIGNALS) process.removeListener(s, onSignal);
        process.removeListener('exit', onExit);
      }
      resolve({ stdout, stderr, timedOut, ...result });
    };
    child.on('error', (e) => finish({ status: null, startError: e }));
    child.on('close', (code) => finish({ status: code }));
  });
}

/** The run nonce in the directory's run sidecar, or undefined when there is no readable sidecar. */
function runIdOf(dir: string): string | undefined {
  try {
    return readRunSidecar(dir)?.run;
  } catch {
    return undefined;
  }
}

/**
 * Runs the app entry in a child process with CFQ_OUTDIR set, then reads the assembly
 * back. The child's stdout and stderr are forwarded so the app's own validation
 * findings reach the user; a stale assembly is refused.
 *
 * Freshness is decided by one of three arms, in this order:
 * 1. The run sidecar exists after the child and carries the same run id as before: the child
 *    did not write a new assembly, so it is refused whatever the manifest's time says.
 * 2. The run sidecar exists after the child and its run id changed (or there was none before):
 *    the child wrote this assembly, so it is fresh and the clock is not consulted.
 * 3. No run sidecar exists after the child (an app on a core that predates the sidecar): the
 *    manifest's modification time must not be older than the start of the run. The one second
 *    of slack stays on this arm, where the clock is the only evidence there is.
 */
export async function runSynth(opts: SynthOptions, io: Io): Promise<LoadedAssembly> {
  if (!fs.existsSync(opts.entry)) refuse(`${opts.entry}: not found`);
  const outdir = path.resolve(opts.outdir);
  const runner = runnerFor(opts.entry);
  // The command creates the directory (an empty one is admitted by the app's synth), so the app has
  // one directory to write into and the identity read before the run is the one to find after it.
  if (!fs.existsSync(outdir)) fs.mkdirSync(outdir, { recursive: true });
  const before = identityOf(outdir);
  if (before === undefined) {
    refuse(`${outdir}: exists and is not a directory; give a directory path`);
  }
  const runBefore = runIdOf(outdir);
  const started = Date.now();
  const child = await runChild(runner.command, runner.args, {
    env: { ...process.env, [OUTDIR_ENV]: outdir },
    cwd: path.dirname(path.resolve(opts.entry)),
    timeoutSeconds: opts.timeoutSeconds,
  });
  if (child.stdout) io.stdout(child.stdout);
  if (child.stderr) io.stderr(child.stderr);
  if (child.timedOut) {
    refuse(`${opts.entry}: the app did not finish within ${opts.timeoutSeconds} s`);
  }
  if (child.startError) {
    refuse(`${opts.entry}: could not start ${runner.command}: ${child.startError.message}`);
  }
  if (child.status !== 0) refuse(`${opts.entry}: entry exited with code ${child.status}`);
  if (!sameIdentity(before, identityOf(outdir))) {
    refuse(
      `${outdir}: the app replaced ${path.basename(outdir)} instead of writing into it; the directory is not the one this command created`,
    );
  }

  const manifest = path.join(outdir, 'manifest.json');
  if (!fs.existsSync(manifest)) {
    refuse(`${manifest}: not found after running ${opts.entry}; does the app call synth()?`);
  }
  const runAfter = runIdOf(outdir);
  if (runAfter !== undefined && runAfter === runBefore) {
    refuse(
      `${manifest} was not written by this run (stale assembly): the assembly's run id did not change; does the app read ${OUTDIR_ENV}?`,
    );
  }
  // A run id that changed is proof this run wrote the assembly, so the clock is not consulted.
  const runChanged = runAfter !== undefined;
  if (!runChanged && fs.statSync(manifest).mtimeMs < started - 1000) {
    refuse(
      `${manifest} was not written by this run (stale assembly); does the app read ${OUTDIR_ENV}?`,
    );
  }
  const asm = readAssembly(outdir);
  io.stdout(`${asm.resources.length} resource(s) in ${outdir}\n`);
  return asm;
}

export function registerSynthCommand(program: Command): void {
  program
    .command('synth')
    .description(
      `Run an app entry (${ENTRY_EXTENSIONS.join(', ')}) that constructs a QuickSightApp and calls synth()`,
    )
    .argument('<entry>', 'app entry file')
    .option('--outdir <dir>', 'assembly directory', 'cfq.out')
    .option(
      '--timeout <seconds>',
      'kill the app and fail when it has not finished after this many seconds (default: no bound)',
      parseTimeoutSeconds,
    )
    .action(async (entry: string, opts: { outdir: string; timeout?: number }, cmd: Command) => {
      await runSynth({ entry, outdir: opts.outdir, timeoutSeconds: opts.timeout }, ioOf(cmd));
    });
}
