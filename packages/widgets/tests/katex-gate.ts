// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * The KaTeX arms of the widgets suite, and the check that a run which requires them ran them.
 *
 * Three arms exercise the formula page: the page's own script under node:vm with a stand-in KaTeX
 * (vm-render), the page's TeX through the installed KaTeX (real-katex), and the staged pages in a
 * headless browser (browser-visit). Each skips when its prerequisite is missing, and a skipped test
 * reads as a pass. CFQ_REQUIRE_KATEX=1 and CFQ_REQUIRE_BROWSER=1 turn that into a failure at the end
 * of the jest run: every arm calls recordArm once its tests have run, jest's global setup makes a
 * directory for the records under the system temp directory, and its global teardown fails the run
 * when a required arm left none. Selecting a subset of the files, an arm that skipped itself and a
 * dropped describe all end the same way, so the check does not model how the arm went missing.
 */
export const ARMS = ['vm-render', 'real-katex', 'browser-visit'] as const;
export type Arm = (typeof ARMS)[number];

/** The environment variable that carries the record directory from jest's global setup to the test workers. */
export const RECORD_DIR_ENV = 'CFQ_ARM_RECORD_DIR';

/** Each flag, and the arms a run carrying it must have executed. */
export const REQUIRED_BY_FLAG: { readonly [flag: string]: readonly Arm[] } = {
  CFQ_REQUIRE_KATEX: ['vm-render', 'real-katex'],
  CFQ_REQUIRE_BROWSER: ['browser-visit'],
};

type Env = { readonly [key: string]: string | undefined };

/**
 * Called by an arm once its tests have run. Writes nothing when no run is collecting records (a
 * test file run under another runner), and refuses a name that is not an arm so a renamed arm
 * cannot go unrecorded without notice.
 */
export function recordArm(arm: Arm, env: Env = process.env): void {
  if (!(ARMS as readonly string[]).includes(arm)) {
    throw new Error(`${String(arm)} is not a KaTeX arm; the arms are ${ARMS.join(', ')}`);
  }
  const dir = env[RECORD_DIR_ENV];
  if (!dir) return;
  fs.writeFileSync(path.join(dir, arm), `${arm}\n`, 'utf8');
}

/** The arms that recorded themselves in the directory; files that are not arm names are ignored. */
export function readRecord(dir: string): Arm[] {
  if (!fs.existsSync(dir)) return [];
  const present = new Set(fs.readdirSync(dir));
  return ARMS.filter((arm) => present.has(arm));
}

/** Why the run fails the requirement, or null. A flag counts only when it is exactly "1". */
export function gateProblem(env: Env, ran: readonly Arm[]): string | null {
  const lines: string[] = [];
  for (const [flag, arms] of Object.entries(REQUIRED_BY_FLAG)) {
    if (env[flag] !== '1') continue;
    const missing = arms.filter((arm) => !ran.includes(arm));
    if (missing.length) {
      lines.push(`${flag}=1 requires the ${missing.join(', ')} arm(s), which did not run`);
    }
  }
  if (!lines.length) return null;
  return [
    ...lines,
    'A skipped arm, a file selection that leaves it out and a describe that was dropped all read as a pass; the flag exists to refuse that.',
    'Run the whole suite with node_modules installed, or unset the flag for a run that is not the gate.',
  ].join('\n');
}

/** The record as lines to print: each flag's state, then each arm. */
export function recordLines(env: Env, ran: readonly Arm[]): string[] {
  const flags = Object.keys(REQUIRED_BY_FLAG).map(
    (flag) => `${flag}=${env[flag] === undefined ? 'unset' : env[flag]}`,
  );
  return [
    `KaTeX arms (${flags.join(', ')})`,
    ...ARMS.map((arm) => `  ${arm}: ${ran.includes(arm) ? 'ran' : 'did not run'}`),
  ];
}

/** Jest's global setup: make the directory the arms record into, and tell the workers where it is. */
export function createRecordDir(env: { [key: string]: string | undefined }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-katex-arms-'));
  env[RECORD_DIR_ENV] = dir;
  return dir;
}

/**
 * Jest's global teardown: print the record, remove the directory, and return the problem text when a
 * required arm did not run. A run that carries a flag but never made a directory is a problem too.
 */
export function finishGate(
  env: { [key: string]: string | undefined },
  io: { log(line: string): void },
): string | null {
  const dir = env[RECORD_DIR_ENV];
  const ran = dir ? readRecord(dir) : [];
  for (const line of recordLines(env, ran)) io.log(line);
  let problem = gateProblem(env, ran);
  const flagged = Object.keys(REQUIRED_BY_FLAG).filter((flag) => env[flag] === '1');
  if (!dir && flagged.length) {
    problem =
      `${flagged.join(', ')} set, but jest's global setup made no record directory (${RECORD_DIR_ENV} is unset)\n${problem ?? ''}`.trimEnd();
  }
  if (dir) {
    fs.rmSync(dir, { recursive: true, force: true });
    delete env[RECORD_DIR_ENV];
  }
  return problem;
}
