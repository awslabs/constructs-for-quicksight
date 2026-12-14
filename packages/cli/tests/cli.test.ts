// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { Command, CommanderError } from 'commander';
import { buildProgram } from '../src/cli';
import { runCli } from '../src/run';

const PACKAGE_JSON = createRequire(__filename)('../package.json') as { version: string };

/** `text` as a regular expression that matches it literally: every metacharacter, the backslash included, is escaped. */
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The fenced code block of a README that holds the line `cfq.out/`: the gitignore guidance block. */
function gitignoreBlock(readme: string): string {
  const blocks = readme.match(/```[^\n]*\n[\s\S]*?```/g) ?? [];
  const found = blocks.filter((b) => b.split('\n').includes('cfq.out/'));
  if (found.length !== 1) {
    throw new Error(`expected one fenced block holding cfq.out/, found ${found.length}`);
  }
  return found[0];
}

describe('cfq program', () => {
  it('is named cfq and reports the package version', () => {
    const program = buildProgram();
    expect(program.name()).toBe('cfq');
    expect(program.version()).toBe(PACKAGE_JSON.version);
  });

  /**
   * Overrides the exit and captures the output of the program AND of every registered subcommand:
   * `cfq help plan` ends in the plan command's own exit, and a subcommand created before the root's
   * exitOverride does not inherit it, so without this the test process itself would exit.
   */
  function captureAll(program: Command, out: string[], err: string[]): void {
    for (const c of [program, ...program.commands]) {
      c.exitOverride();
      c.configureOutput({ writeOut: (s) => out.push(s), writeErr: (s) => err.push(s) });
    }
  }

  /** A program whose commander output is captured instead of written to the process streams. */
  function captured(): { program: Command; out: string[]; err: string[] } {
    const out: string[] = [];
    const err: string[] = [];
    const program = buildProgram();
    captureAll(program, out, err);
    return { program, out, err };
  }

  it("refuses an unknown command with exit code 2 and the text unknown command '<name>'", () => {
    const { program, err } = captured();
    let thrown: unknown;
    try {
      program.parse(['node', 'cfq', 'frobnicate']);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CommanderError);
    expect((thrown as CommanderError).exitCode).toBe(2);
    expect((thrown as CommanderError).message).toMatch(/unknown command 'frobnicate'/);
    expect(err.join('')).toMatch(/unknown command 'frobnicate'/);
  });

  it('prints the help and ends with a non-zero code when no command is given (commander exit 1, which runCli maps to 2)', async () => {
    const { program, err } = captured();
    let thrown: unknown;
    try {
      program.parse(['node', 'cfq']);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CommanderError);
    expect((thrown as CommanderError).exitCode).toBe(1);
    expect(err.join('')).toMatch(/^Usage: cfq \[options\] \[command\]/);
    const stderr: string[] = [];
    const io = {
      stdout: () => {},
      stderr: (s: string) => stderr.push(s),
      stdinIsTTY: false,
      prompt: async () => '',
    };
    await expect(runCli([], io, (p) => captureAll(p, [], stderr))).resolves.toBe(2);
    expect(stderr.join('')).toMatch(/Usage: cfq \[options\] \[command\]/);
  });

  it('answers cfq help plan with the plan command help and exit 0', async () => {
    const out: string[] = [];
    const io = { stdout: () => {}, stderr: () => {}, stdinIsTTY: false, prompt: async () => '' };
    await expect(runCli(['help', 'plan'], io, (p) => captureAll(p, out, []))).resolves.toBe(0);
    expect(out.join('')).toMatch(/^Usage: cfq plan \[options\]/);
  });

  it('exits 0 for --help, apply --help and --version through runCli as built (no test override), with the text on stdout; a bare cfq exits 2 with the help on stderr', async () => {
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit called');
    }) as never);
    try {
      const cases: Array<[string[], RegExp]> = [
        [['--help'], /^Usage: cfq \[options\] \[command\]/],
        [['apply', '--help'], /^Usage: cfq apply \[options\]/],
        [['--version'], new RegExp(`^${literal(PACKAGE_JSON.version)}\\n$`)],
      ];
      for (const [argv, text] of cases) {
        const out: string[] = [];
        const err: string[] = [];
        const io = {
          stdout: (s: string) => out.push(s),
          stderr: (s: string) => err.push(s),
          stdinIsTTY: false,
          prompt: async () => '',
        };
        await expect(runCli(argv, io)).resolves.toBe(0);
        expect(out.join('')).toMatch(text);
        expect(err).toEqual([]);
      }
      const out: string[] = [];
      const err: string[] = [];
      const io = {
        stdout: (s: string) => out.push(s),
        stderr: (s: string) => err.push(s),
        stdinIsTTY: false,
        prompt: async () => '',
      };
      await expect(runCli([], io)).resolves.toBe(2);
      expect(err.join('')).toMatch(/^Usage: cfq \[options\] \[command\]/);
      expect(out).toEqual([]);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
    }
  });

  it('prints exactly one [command] in its usage line and lists every registered command', () => {
    const help = buildProgram().helpInformation();
    const usage = help.split('\n')[0];
    expect(usage).toBe('Usage: cfq [options] [command]');
    expect(usage.match(/\[command\]/g)).toHaveLength(1);
    for (const name of ['plan', 'apply', 'synth', 'import', 'validate', 'help']) {
      expect(help).toMatch(new RegExp(`^  ${name}\\b`, 'm'));
    }
  });

  it('carries the gitignore guidance block as one fenced block of exactly four lines, byte-identical to the root README quickstart', () => {
    const cli = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
    const root = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'README.md'), 'utf8');
    const block = gitignoreBlock(cli);
    expect(block.split('\n').slice(1, -1)).toEqual([
      'cfq.out/',
      '*.plan.json',
      '*.apply.json',
      '.cfq-*.tmp',
    ]);
    expect(block).toBe(gitignoreBlock(root));
    const quickstart = fs.readFileSync(
      path.join(__dirname, '..', '..', '..', 'docs', 'quickstart.md'),
      'utf8',
    );
    expect(block).toBe(gitignoreBlock(quickstart));
  });
});
