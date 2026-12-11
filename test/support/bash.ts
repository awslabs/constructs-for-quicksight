// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';

/**
 * The options spawnBash starts every shell with, ahead of the caller's own, so that it reads no startup file. Without
 * them a bash -c that node starts reads ~/.bashrc: node gives the child a socket for its standard input, and bash reads that file
 * for a -c command whose input is a socket when it is the first shell (no SHLVL in the environment, as the tests build it), as it
 * does under rshd or sshd. With HOME unset, ~ is the home directory of the password entry, so the startup files of the machine
 * that runs the tests would change what the shell finds on its PATH and what it runs. The runners the tests stand in for read
 * none: GitHub runs a step with `shell: bash` as `bash --noprofile --norc -eo pipefail {0}`
 * (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idstepsshell), and GitLab Runner
 * pipes the job script to bash and names shell, parallels, virtualbox and ssh as the executors that load a shell profile
 * (https://docs.gitlab.com/runner/shells/, "Shell profile loading"); the jobs of .gitlab-ci.yml run on its Kubernetes executor.
 */
export const NO_STARTUP_FILES = ['--noprofile', '--norc'] as const;

/**
 * Where a test starts bash: the working directory, the whole of the environment, and what the shell reads on its standard input.
 * Nothing of the environment of the test process is added to it, so no HOME or SHLVL of the machine reaches the shell unless the
 * caller passes it, and no BASH_ENV does: spawnBash refuses an environment that holds one.
 */
export interface BashOptions {
  /** The working directory of the shell; when it is left out, the working directory of the test process. */
  readonly cwd?: string;
  /**
   * The environment of the shell. A name whose value is undefined is left out, as spawnSync leaves it out; BASH_ENV is refused
   * whenever the name is there, even with an undefined value.
   */
  readonly env: Readonly<NodeJS.ProcessEnv>;
  /** What the shell reads on its standard input; when it is left out, the shell reads the end of its input there at once. */
  readonly input?: string;
}

/**
 * How long a shell may run, in milliseconds, before spawnSync stops it: the limit the root tests give the other long programs they
 * start. spawnSync blocks the jest worker, so jest's own test timeout cannot stop a shell that hangs. No case waits this long, so
 * no case shows that spawnBash passes this limit on; the case for the limit gives spawnBashWithin a short one.
 */
const SHELL_TIMEOUT_MS = 300_000;

/**
 * spawnBash with a time limit of its own, in milliseconds, for the test of the limit, which needs a shell that outlives a short
 * one. The root tests call spawnBash, so the shells it starts for them run under SHELL_TIMEOUT_MS. When the limit passes,
 * spawnSync stops the shell with SIGKILL: a shell that traps TERM runs the trap only once the foreground command it waits on ends,
 * so SIGTERM, spawnSync's default, would leave a shell whose command hangs running. SIGKILL stops bash alone: a command it was
 * running is left running, and ends only when it would have ended anyway, or when it writes to the pipes spawnSync has closed.
 */
export function spawnBashWithin(
  limitMs: number,
  args: readonly string[],
  options: BashOptions,
): SpawnSyncReturns<string> {
  if ('BASH_ENV' in options.env) {
    throw new Error(
      'spawnBash: the environment holds BASH_ENV, and bash would read the file it names; a test shell reads no startup file',
    );
  }
  const result = spawnSync('bash', [...NO_STARTUP_FILES, ...args], {
    cwd: options.cwd,
    env: { ...options.env },
    encoding: 'utf8',
    input: options.input,
    timeout: limitMs,
    killSignal: 'SIGKILL',
  });
  if (result.error !== undefined) throw result.error;
  return result;
}

/**
 * Starts bash with NO_STARTUP_FILES and then `args` in `options.cwd`, with `options.env` as its whole environment and
 * `options.input` on its standard input, and returns what spawnSync returns, with the output read as UTF-8. When spawnSync reports
 * an error in its result instead (a bash it cannot start, ENOENT; output past its buffer, ENOBUFS; a run past SHELL_TIMEOUT_MS,
 * ETIMEDOUT), spawnBash throws it, so the cause is not lost behind a null status. The two options come first, since bash reads long
 * options only ahead of the short ones. An environment that holds BASH_ENV is refused: a non-interactive bash reads the file that
 * BASH_ENV names unless it runs in posix mode (--posix) or privileged mode (-p), and no root test needs one.
 *
 * The root tests start here every shell that runs a command string or reads its standard input, so how such a shell is started is
 * decided in one place: test/support/bash.test.ts fails on a bash started so anywhere else under test/, or with an argument list
 * it cannot read, in the forms its guard reads. A shell that runs a script file named in its arguments, given none of -i, -l and
 * --login, takes no rshd path, which only -c takes, and so reads no ~/.bashrc; the root tests start most of those with spawnSync,
 * where such a shell still reads a BASH_ENV that its environment holds and runs with no limit; the two that
 * test/scrub-check.test.ts starts through spawnBash run under its limit, and their environment holds no BASH_ENV. Given -i, and
 * neither -l nor --login, such a shell reads ~/.bashrc, and given -l or --login it reads /etc/profile and the first it finds of
 * ~/.bash_profile, ~/.bash_login and ~/.profile, before it runs the script, unless other options or posix mode change which files
 * it reads (bash(1), INVOCATION).
 *
 * This file is a helper, not a test: the root jest config collects only *.test.ts.
 */
export function spawnBash(args: readonly string[], options: BashOptions): SpawnSyncReturns<string> {
  return spawnBashWithin(SHELL_TIMEOUT_MS, args, options);
}
