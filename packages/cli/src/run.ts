// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as readline from 'node:readline/promises';
import { Command, CommanderError } from 'commander';
import { buildProgram } from './cli';
import {
  ApplyResultWriteError,
  AssemblyReadError,
  CliExitError,
  ExitCode,
  PlanDigestMismatchError,
  PlanIdentityError,
} from './errors';

export interface Io {
  stdout(s: string): void;
  stderr(s: string): void;
  readonly stdinIsTTY: boolean;
  prompt(question: string): Promise<string>;
}

export function nodeIo(): Io {
  return {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    stdinIsTTY: Boolean(process.stdin.isTTY),
    prompt: async (question) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
  };
}

/** The silent logger the library exports default to: no output, no terminal, so an unconfirmed apply refuses. */
export function silentIo(): Io {
  return { stdout: () => {}, stderr: () => {}, stdinIsTTY: false, prompt: async () => '' };
}

/**
 * Parses argv and maps every outcome to an exit code. `configure` lets tests
 * attach commands and commander's exitOverride before parsing.
 */
export async function runCli(
  argv: string[],
  io: Io,
  configure?: (program: Command) => void,
): Promise<ExitCode> {
  const program = buildProgram();
  (program as Command & { cfqIo?: Io }).cfqIo = io;
  configure?.(program);
  try {
    await program.parseAsync(['node', 'cfq', ...argv]);
    return ExitCode.SUCCESS;
  } catch (err) {
    if (err instanceof CommanderError) {
      // commander already printed help or the usage error; --version and --help exit 0.
      return err.exitCode === 0 ? ExitCode.SUCCESS : ExitCode.FAILURE;
    }
    if (err instanceof CliExitError) {
      io.stderr(`cfq: ${err.message}\n`);
      return err.exitCode;
    }
    if (err instanceof AssemblyReadError) {
      io.stderr(`cfq: ${err.message}\n`);
      return ExitCode.FAILURE;
    }
    if (
      err instanceof PlanIdentityError ||
      err instanceof PlanDigestMismatchError ||
      err instanceof ApplyResultWriteError
    ) {
      // These texts are fixed (the apply-result write failure included); they print as they are, one line, no `cfq: ` prefix.
      io.stderr(`${err.message}\n`);
      return ExitCode.FAILURE;
    }
    const e = err as Error;
    io.stderr(`cfq: ${e?.name ?? 'Error'}: ${e?.message ?? String(err)}\n`);
    return ExitCode.FAILURE;
  }
}

/** Subcommand actions read their io through the program so tests can capture output. */
export function ioOf(command: Command): Io {
  let root: Command = command;
  while (root.parent) root = root.parent;
  return (root as Command & { cfqIo?: Io }).cfqIo ?? nodeIo();
}
