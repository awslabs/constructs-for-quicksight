// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Command } from 'commander';
import {
  AssemblyReadError,
  CliExitError,
  ExitCode,
  PlanDigestMismatchError,
  PlanIdentityError,
} from '../src/errors';
import { runCli, Io } from '../src/run';

function fakeIo(): Io & { out: string[]; err: string[] } {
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

describe('runCli', () => {
  it('returns 0 when the command succeeds', async () => {
    const io = fakeIo();
    const code = await runCli(['--version'], io, (p: Command) =>
      p.exitOverride().configureOutput({ writeOut: io.stdout, writeErr: io.stderr }),
    );
    expect(code).toBe(ExitCode.SUCCESS);
  });

  it('maps a CliExitError to its exit code and prints the message to stderr', async () => {
    const io = fakeIo();
    const code = await runCli(['boom'], io, (p: Command) => {
      p.exitOverride();
      p.command('boom').action(() => {
        throw new CliExitError('manifest.json: not found', ExitCode.FAILURE);
      });
    });
    expect(code).toBe(ExitCode.FAILURE);
    expect(io.err.join('')).toContain('manifest.json: not found');
  });

  it('maps an unexpected error to exit 2 with its name', async () => {
    const io = fakeIo();
    const code = await runCli(['boom'], io, (p: Command) => {
      p.exitOverride();
      p.command('boom').action(() => {
        throw new TypeError('x is undefined');
      });
    });
    expect(code).toBe(2);
    expect(io.err.join('')).toContain('TypeError: x is undefined');
  });

  it('prints a PlanIdentityError as its one fixed line, no prefix, and exits 2', async () => {
    const io = fakeIo();
    const code = await runCli(['boom'], io, (p: Command) => {
      p.exitOverride();
      p.command('boom').action(() => {
        throw new PlanIdentityError('other-account', 'us-east-1', '123456789012', 'us-east-1');
      });
    });
    expect(code).toBe(2);
    expect(io.err).toEqual([
      'cfq apply: the resolved credentials are account other-account in us-east-1; ' +
        'the plan was made for 123456789012 in us-east-1\n',
    ]);
    const e = new PlanDigestMismatchError('cfq.plan.json', 'a'.repeat(64), 'b'.repeat(64));
    expect(e.name).toBe('PlanDigestMismatchError');
    expect(e).toMatchObject({ expected: 'a'.repeat(64), actual: 'b'.repeat(64) });
    expect(e.message).toBe(
      'cfq.plan.json: digest does not match the plan content (edited after cfq plan wrote it): ' +
        `the plan carries ${'a'.repeat(64)}, the content hashes to ${'b'.repeat(64)}; ` +
        'run cfq plan again',
    );
  });

  it('words a PlanDigestMismatchError with an empty expected digest as "carries no digest"', () => {
    expect(new PlanDigestMismatchError('x.plan.json', '', 'c'.repeat(64)).message).toBe(
      `x.plan.json carries no digest; actual ${'c'.repeat(64)}`,
    );
  });

  it('words a PlanDigestMismatchError with an empty expected and actual digest as "is not a plan file", never with a dangling "actual"', () => {
    const e = new PlanDigestMismatchError('x.plan.json', '', '');
    expect(e.message).toBe('x.plan.json is not a plan file (not JSON / not an object)');
    expect(e.name).toBe('PlanDigestMismatchError');
    expect(e).toMatchObject({ expected: '', actual: '' });
  });

  it('words a PlanDigestMismatchError with an empty recomputed digest as "is not a plan file" and names the expected digest, never printing an empty one', () => {
    const expected = 'a'.repeat(64);
    const e = new PlanDigestMismatchError('x.plan.json', expected, '');
    expect(e.message).toBe(
      `x.plan.json is not a plan file (not JSON / not an object); it was expected to carry digest ${expected}`,
    );
    expect(e.message).not.toContain('hashes to');
    expect(e.message).not.toMatch(/ ;/);
    expect(e).toMatchObject({ expected, actual: '' });
  });

  it('prints an AssemblyReadError as cfq: <message> and exits 2', async () => {
    const io = fakeIo();
    const code = await runCli(['boom'], io, (p: Command) => {
      p.exitOverride();
      p.command('boom').action(() => {
        throw new AssemblyReadError('app%2FSales.cli-input.json');
      });
    });
    expect(code).toBe(2);
    expect(io.err).toEqual([
      'cfq: manifest names app%2FSales.cli-input.json but the file is missing; re-run synth\n',
    ]);
    const e = new AssemblyReadError('a.json');
    expect(e.name).toBe('AssemblyReadError');
    expect(e.file).toBe('a.json');
    expect(e).toBeInstanceOf(Error);
  });
});
