// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The fake-host harness of test/scrub-check.test.ts and test/release-check.test.ts. Both scripts choose the
 * locale of their project-term greps the same way (C.UTF-8, C.utf8, the ambient UTF-8 charmap, then the entries of `locale -a`
 * that end in .UTF-8 or .utf8; the first that passes a case-folding probe wins), so both test files need the same stand-ins: a
 * `locale` command that lists what a test says, a `grep` that answers the scripts' case-folding probe from a list of names
 * instead of asking the C library (a FAKE HOST, so the candidate order is pinned on any machine whatever locales it has), and a
 * wrapper that logs the LC_ALL a watched tool runs under. This file is a helper, not a test: the root jest config collects only
 * *.test.ts, and nothing here starts a process at import (the host probes below are functions the tests call).
 */

/** A lower-case and an upper-case e-acute, built from their code points (an editor would materialize a literal escape). */
export const eLower = String.fromCharCode(0xe9);
export const eUpper = String.fromCharCode(0xc9);

/** The two spellings of the UTF-8 C locale: the first two candidates of both scripts' locale choice. */
export const cOrder = ['C.UTF-8', 'C.utf8'];

/** The bash spelling of `text`'s UTF-8 bytes, as the scripts write their probe: `$'\xC3\xA9'` for a lower-case e-acute. */
export function bashBytes(text: string): string {
  const escapes: string[] = [];
  for (const byte of Buffer.from(text, 'utf8')) {
    escapes.push('\\x' + byte.toString(16).toUpperCase().padStart(2, '0'));
  }
  return "$'" + escapes.join('') + "'";
}

/**
 * The scripts' case-folding probe, exactly as both spell it: a lower-case e-acute on stdin, an upper-case
 * e-acute as the caseless pattern, under the candidate's LC_ALL. Each test file pins it in its script by a static assertion, and
 * the fake probe below answers this call and no other.
 */
export const foldProbeLine = [
  "printf '%s\\n'",
  bashBytes(eLower),
  '| LC_ALL=$1 grep -q -i -P',
  bashBytes(eUpper),
  '2>/dev/null',
].join(' ');

/** The arguments the probe passes to grep, joined by a space as the wrapper's "$*" sees them. */
const probeArgs = `-q -i -P ${eUpper}`;

/** A tool a test watches: its wrapper logs the LC_ALL it runs under whenever its arguments hold `when`. */
export type ObservedTool = 'grep' | 'git';

export interface Observe {
  tool: ObservedTool;
  when: string;
}

/** The tools this harness models as observed ones; any other name is refused rather than watched under another tool's name. */
function modeledTool(tool: string): ObservedTool {
  if (tool === 'grep' || tool === 'git') {
    return tool;
  }
  throw new Error(`the locale-host harness models an observed grep or git, not ${tool}`);
}

export function commandPath(tool: string): string {
  return spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
}

function writeExecutable(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

/**
 * The one `grep` wrapper. It is a builtin-only /bin/sh script, so it runs under the minimal PATH of
 * noLocaleEnv. When STUB_FOLDS is set it answers the scripts' probe and nothing else: the call must carry exactly the probe's
 * arguments, and its stdin must be exactly a lower-case e-acute and a newline. It reads ALL of stdin before it answers, because
 * the script's probe is `printf ... | grep` under `set -o pipefail`, and a grep that exits without reading cuts the writer off with
 * SIGPIPE, which the pipeline reports as a failed candidate. Any other call, a weakened probe included, goes to the real grep
 * (a probe-shaped call with other input is replayed to it). When STUB_WHEN_GREP is set the wrapper also logs the LC_ALL of every
 * call whose arguments hold it, so one file serves a test that observes grep and fakes the probe at once.
 */
const grepWrapper = [
  '#!/bin/sh',
  'if [ -n "${STUB_FOLDS+x}" ] && [ "$*" = "$STUB_PROBE_ARGS" ]; then',
  "  nl='",
  "'",
  '  data=',
  '  while IFS= read -r line || [ -n "$line" ]; do data="$data$line$nl"; done',
  '  if [ "$data" = "$STUB_PROBE_INPUT$nl" ]; then',
  '    printf "%s\\n" "$LC_ALL" >> "$STUB_PROBED"',
  '    case " $STUB_FOLDS " in *" $LC_ALL "*) exit 0 ;; esac',
  '    exit 1',
  '  fi',
  '  printf "%s" "$data" | "$STUB_REAL_GREP" "$@"',
  '  exit $?',
  'fi',
  'if [ -n "${STUB_WHEN_GREP:-}" ]; then',
  '  case "$*" in *"$STUB_WHEN_GREP"*) printf "%s\\n" "$LC_ALL" >> "$STUB_SEEN" ;; esac',
  'fi',
  'exec "$STUB_REAL_GREP" "$@"',
  '',
].join('\n');

/** The observing wrapper for git: it logs the LC_ALL of every call whose arguments hold STUB_WHEN_GIT, then runs the real git. */
const gitWrapper = [
  '#!/bin/sh',
  'case "$*" in *"$STUB_WHEN_GIT"*) printf "%s\\n" "$LC_ALL" >> "$STUB_SEEN" ;; esac',
  'exec "$STUB_REAL_GIT" "$@"',
  '',
].join('\n');

/** The LC_ALL values the case-folding probe ran under, in the order the script tried them. */
export function probedLocales(env: Record<string, string>): string[] {
  return readFileSync(env.STUB_PROBED, 'utf8')
    .split('\n')
    .filter((value) => value !== '');
}

/** The LC_ALL values an observed tool ran under, one per watched call. */
export function seenLocales(env: Record<string, string>): string[] {
  return readFileSync(env.STUB_SEEN, 'utf8')
    .split('\n')
    .filter((value) => value !== '');
}

/** The charmap variables a run sees; empty strings read as unset. */
export const charmaps = (all: string, ctype: string, lang: string): Record<string, string> => ({
  LC_ALL: all,
  LC_CTYPE: ctype,
  LANG: lang,
});

/** The HOST's own answer to the scripts' probe: does grep under LC_ALL=`name` match upper-case e-acute caselessly against lower-case? */
export function foldsOnHost(name: string): boolean {
  const probe = spawnSync(commandPath('grep'), ['-q', '-i', '-P', eUpper], {
    input: `${eLower}\n`,
    env: { PATH: process.env.PATH ?? '', LC_ALL: name },
  });
  return probe.status === 0;
}

/** The HOST's own `locale -a` output, or '' when the command is missing or exits non-zero (the scripts then read no listing). */
export function hostLocaleListing(): string {
  const listed = spawnSync('locale', ['-a'], { encoding: 'utf8' });
  return listed.status === 0 ? listed.stdout : '';
}

/** The entries of the host's listing that end in .UTF-8 or .utf8, in listing order. */
export function hostUtf8Listing(): string[] {
  return hostLocaleListing()
    .split('\n')
    .filter((name) => /\.(UTF-8|utf8)$/.test(name));
}

/** The host's first listed UTF-8 locale that is not a C.* name and passes the probe, or null. */
export function hostNonC(): string | null {
  return hostUtf8Listing().find((name) => !name.startsWith('C.') && foldsOnHost(name)) ?? null;
}

/** The host's first of C.UTF-8 and C.utf8 that passes the probe, or null. */
export function hostC(): string | null {
  return cOrder.find((name) => foldsOnHost(name)) ?? null;
}

/** The locale the scripts pick on this host (the ambient charmap aside): the first of C.UTF-8, C.utf8 and the listed UTF-8 names that folds, or null. */
export function hostChosen(): string | null {
  return [...cOrder, ...hostUtf8Listing()].find((name) => foldsOnHost(name)) ?? null;
}

/**
 * The locale the CI `test` job says the scripts must choose on its image (CFQ_EXPECT_FOLD), or null where it is unset or empty
 * (a developer machine). Set, it turns the real-host cases' refusal arm and any other choice into a failure.
 */
export function expectedFold(env: Record<string, string | undefined> = process.env): string | null {
  const value = env.CFQ_EXPECT_FOLD;
  return value === undefined || value === '' ? null : value;
}

/** null when the host's choice satisfies the expectation (or none is set); otherwise the sentence that says why not. */
export function foldGuardProblem(chosen: string | null, expected: string | null): string | null {
  if (expected === null) return null;
  if (chosen === null) {
    return `CFQ_EXPECT_FOLD=${expected} but no UTF-8 locale on this host folds case (the refusal arm)`;
  }
  return chosen === expected
    ? null
    : `CFQ_EXPECT_FOLD=${expected} but the scripts choose ${chosen}`;
}

/**
 * The stand-ins that need a directory to live in. `track` is told about every directory made, so the test file's afterAll can
 * remove them.
 */
export function createLocaleHost(track: (dir: string) => void) {
  /**
   * Writes into `dir` the wrappers a test asks for and returns the variables they read. An observed tool the harness does not
   * model throws before anything is written. The grep wrapper is written once, whatever combination of observer and fake probe
   * is asked for, so one cannot replace the other.
   */
  function wrappers(dir: string, observe?: Observe, folds?: string[]): Record<string, string> {
    const env: Record<string, string> = {};
    if (observe !== undefined) {
      const tool = modeledTool(observe.tool);
      const seen = join(dir, 'seen.log');
      writeFileSync(seen, '');
      env.STUB_SEEN = seen;
      if (tool === 'git') {
        writeExecutable(join(dir, 'git'), gitWrapper);
        env.STUB_WHEN_GIT = observe.when;
        env.STUB_REAL_GIT = commandPath('git');
      } else {
        env.STUB_WHEN_GREP = observe.when;
      }
    }
    if (observe?.tool === 'grep' || folds !== undefined) {
      writeExecutable(join(dir, 'grep'), grepWrapper);
      env.STUB_REAL_GREP = commandPath('grep');
    }
    if (folds !== undefined) {
      const probed = join(dir, 'probed.log');
      writeFileSync(probed, '');
      env.STUB_FOLDS = folds.join(' ');
      env.STUB_PROBE_ARGS = probeArgs;
      env.STUB_PROBE_INPUT = eLower;
      env.STUB_PROBED = probed;
    }
    return env;
  }

  /**
   * Environment for a `locale` stub first on PATH that lists exactly `listing` as the installed locales, with an observing
   * wrapper for one tool when `observe` is given and a fake host's probe when `folds` is given.
   */
  function stubLocaleEnv(
    listing: string,
    observe?: Observe,
    folds?: string[],
  ): Record<string, string> {
    const stubDir = mkdtempSync(join(tmpdir(), 'cfq-stub-'));
    track(stubDir);
    writeExecutable(join(stubDir, 'locale'), '#!/bin/sh\nprintf "%s" "$STUB_LOCALES"\n');
    return {
      PATH: `${stubDir}:${process.env.PATH ?? ''}`,
      STUB_LOCALES: listing,
      ...wrappers(stubDir, observe, folds),
    };
  }

  /**
   * Environment whose PATH holds ONLY the named tools (as symlinks), so `locale` is genuinely absent, as on a musl or busybox
   * image; the observed tool, if any, is its wrapper instead of a link, and so is grep when a fake host's `folds` is given
   * (never written through a link: the link would lead to the real grep).
   */
  function noLocaleEnv(
    tools: string[],
    observe?: Observe,
    folds?: string[],
  ): Record<string, string> {
    const toolDir = mkdtempSync(join(tmpdir(), 'cfq-tools-'));
    track(toolDir);
    const wrapped = [
      ...(observe === undefined ? [] : [modeledTool(observe.tool)]),
      ...(folds === undefined ? [] : ['grep']),
    ];
    for (const tool of tools) {
      if (!wrapped.includes(tool)) {
        symlinkSync(commandPath(tool), join(toolDir, tool));
      }
    }
    return { PATH: toolDir, ...wrappers(toolDir, observe, folds) };
  }

  /** A fake host that lists `listing` and whose C library folds case only under the names in `folds`; the ambient locale is C. */
  function fakeHost(
    folds: string[],
    listing = 'C\nPOSIX\n',
    observe?: Observe,
  ): Record<string, string> {
    return { ...stubLocaleEnv(listing, observe, folds), LC_ALL: 'C' };
  }

  return { stubLocaleEnv, noLocaleEnv, fakeHost };
}
