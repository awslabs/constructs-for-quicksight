// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { StepSummary } from './apply/execute';

export enum ExitCode {
  SUCCESS = 0,
  /** Validation findings of severity `RuleSeverity.ERROR` (exit code 1). */
  FINDINGS = 1,
  /** Apply failure, and every refusal that leaves nothing applied (exit code 2). */
  FAILURE = 2,
}

/**
 * The binary's exit-code base. It is extended by the refusals the binary raises itself and by no
 * library class, and it is named apart from core's `CfqError` so one process never loads two
 * classes of that name.
 */
export class CliExitError extends Error {
  constructor(
    message: string,
    public readonly exitCode: ExitCode = ExitCode.FAILURE,
  ) {
    super(message);
    this.name = 'CliExitError';
  }
}

/** Fail-closed helper: every "cannot continue" path in the CLI goes through here. */
export function refuse(message: string): never {
  throw new CliExitError(message, ExitCode.FAILURE);
}

/**
 * The library error classes (`PlanDigestMismatchError`, `PlanIdentityError`, `AssemblyReadError`)
 * extend `Error` directly and each sets its own `name` and nothing else, as core's classes do.
 * `runCli` maps all of them to exit 2; the MCP tools report the same text as an error result.
 */
export class PlanDigestMismatchError extends Error {
  /**
   * `planFile` is the path of the plan file whose digest was checked, `expected` the digest the
   * plan carries, `actual` the digest recomputed over the parsed content. An empty `actual` means
   * the content did not parse to a JSON object (damaged, truncated or not a plan at all), whoever
   * made the call (the plan reader passes both digests empty, the MCP read-back passes the digest
   * the plan was built with), and the message says so in its own sentence, `<planFile> is not a
   * plan file (not JSON / not an object)`, naming the expected digest when there is one, so it
   * never points the reader at a digest there was no chance to read. Otherwise an empty
   * `expected` means the file carries no digest, and the message reads
   * `<planFile> carries no digest; actual <actual>`.
   */
  constructor(
    planFile: string,
    public readonly expected: string,
    public readonly actual: string,
  ) {
    super(
      actual === ''
        ? `${planFile} is not a plan file (not JSON / not an object)${expected === '' ? '' : `; it was expected to carry digest ${expected}`}`
        : expected === ''
          ? `${planFile} carries no digest; actual ${actual}`
          : `${planFile}: digest does not match the plan content (edited after cfq plan wrote it): the plan carries ${expected}, the content hashes to ${actual}; run cfq plan again`,
    );
    this.name = 'PlanDigestMismatchError';
  }
}

/**
 * Thrown by the assembly reader when the manifest names a file that is missing. That state is a
 * half-written assembly (the old manifest over files an interrupted run cleared), so every reader
 * refuses it instead of skipping the entry. `file` is the missing name as the manifest wrote it.
 */
export class AssemblyReadError extends Error {
  constructor(public readonly file: string) {
    super(`manifest names ${file} but the file is missing; re-run synth`);
    this.name = 'AssemblyReadError';
  }
}

/**
 * The fixed refusal text for a plan applied under other credentials. `account` is the STS Account
 * and `region` the region the run would use (the explicit `--region`, else the plan's region), so
 * the line never prints `undefined`.
 */
export class PlanIdentityError extends Error {
  constructor(
    public readonly account: string,
    public readonly region: string,
    public readonly planAccount: string,
    public readonly planRegion: string,
  ) {
    super(
      `cfq apply: the resolved credentials are account ${account} in ${region}; the plan was made for ${planAccount} in ${planRegion}`,
    );
    this.name = 'PlanIdentityError';
  }
}

export { PlanPathError } from './paths';

/**
 * The library error class for a failed result write (beside `PlanDigestMismatchError`,
 * `PlanIdentityError`, `AssemblyReadError` and the re-exported `PlanPathError`), and the one throw
 * `runApply` makes once the pre-step refusals are past: whenever `writeApplyResult` itself fails (ENOSPC, EACCES on the plan's directory, the
 * directory removed during a long apply), a zero-step plan included. It carries the body-free
 * `StepSummary` of every step as it stood in memory (an empty list for a zero-step plan), so the
 * record of what changed in AWS is never lost to a result whose path would name a file that is
 * not there. Its message is one line with the summaries' digest included (`steps: none` for a
 * zero-step plan), so the binary's stderr and the MCP `apply` error text both carry what ran.
 *
 * `reason` is the underlying error's message, a string, named `reason` and not `cause` because
 * ES2022's `Error.cause?: unknown` is already a member of `Error` and a `cause: string` would
 * override it. `code` is the underlying error's errno code string (`ENOSPC`, `EACCES`, `ENOENT`,
 * `EISDIR`), absent when the error carries none, so a caller branches on a code and not on a
 * message. The class is constructed as `super(msg, { cause: e })`, so the original error rides in
 * the standard `Error.cause` for a debugger. The `{ cause }` option type-checks under the
 * `lib: ["es2022"]` pin of `tsconfig.base.json`; a TS2554 on the `super` call means the base lost
 * that pin.
 */
export class ApplyResultWriteError extends Error {
  public readonly reason: string;
  public readonly code?: string;
  constructor(
    public readonly path: string,
    e: unknown,
    public readonly summaries: StepSummary[],
  ) {
    // Duck-typed: an error from another realm (a test sandbox) fails `instanceof Error`.
    const message = (e as { message?: unknown } | null)?.message;
    const reason = typeof message === 'string' ? message : String(e);
    const steps =
      summaries.length === 0
        ? 'none'
        : summaries.map((s) => `${s.constructPath} ${s.operation} ${s.status}`).join(', ');
    super(`apply result could not be written to ${path}: ${reason}; steps: ${steps}`, {
      cause: e,
    });
    this.name = 'ApplyResultWriteError';
    this.reason = reason;
    const code = (e as { code?: unknown } | null)?.code;
    if (typeof code === 'string') this.code = code;
  }
}
