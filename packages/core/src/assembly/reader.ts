// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The manifest-reading half of the `@cfq/core/assembly` entry point. This module imports only `node:fs` and `node:path` (and a
 * type, which is erased), so a process that loads `@cfq/core/assembly` first and alone never runs the construct graph.
 *
 * The path-safety rules live here as module-private values (a frozen Set would still accept `delete`): the reserved names and the encoder's alphabet are reached through
 * the predicates `isReservedName` and `isPlainManifestName` and never as raw objects, so no importer can edit the rules that
 * decide which file names the clearing step may unlink. `src/index.ts` never exports this file, so nothing here is in the
 * `.jsii` assembly.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, normalize, parse } from 'node:path';
import type { Manifest } from '../constructs/manifest';

/**
 * The sidecar of a run in progress: cfq-owned, written before the first resource file and removed after the final manifest. While
 * it exists the assembly is half written; it lists the names the run is about to write, so the next synth clears a dead run's
 * orphans, and a reader that finds it refuses the assembly. Reached by consumers through `@cfq/core/assembly` only.
 */
export const PENDING_SIDECAR = '.cfq-pending.json';

/**
 * The sidecar of a finished run: `{ version: 1, run: <16 hex of a per-run nonce>, files: { <name>: <sha256 of the bytes the run
 * wrote> } }` for `manifest.json` and every resource file, written after the final manifest. A reader that finds it re-hashes
 * the files, so a directory that two runs wrote into at once (the files of one run beside the files or the manifest of the other)
 * is refused. An assembly without it (written before it existed, or built by hand) is read as before.
 */
export const RUN_SIDECAR = 'manifest.run.json';

/** The names a manifest's `files` may never carry: the synthesizer's own files. Module-private; read through `isReservedName`. */
const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'manifest.json',
  '.gitignore',
  PENDING_SIDECAR,
  RUN_SIDECAR,
]);

/**
 * The encoder's alphabet for a file name the manifest may carry: exactly the characters `shortenFileName(fileStem(...))` plus a
 * `.` and a suffix can produce, so a separator never passes. Private; read through `isPlainManifestName`.
 */
const MANIFEST_FILE_NAME: RegExp = /^[A-Za-z0-9._%-]+$/;

/**
 * ASCII lowercasing (`A` to `Z` only), what a case-insensitive file system compares: the kept, reserved and duplicate checks of
 * a manifest's file names read names through it, so `x.PLAN.json` is the plan file `x.plan.json` and `Manifest.JSON` is the
 * manifest, whichever file system the directory is on.
 */
export function asciiLower(name: string): string {
  return name.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * Whether `name` is one of the synthesizer's own files (`manifest.json`, `.gitignore`, the pending and run sidecars), compared through
 * `asciiLower` as a case-insensitive file system would. A manifest's `files` may never carry such a name.
 */
export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(asciiLower(name));
}

/**
 * Whether `name` is a plain basename in the encoder's alphabet: a string of `[A-Za-z0-9._%-]`, never `.` or `..`. A basename
 * that holds `..` between other characters, `a..b.cli-input.json`, is a legitimate stem and passes; a separator never does.
 * Whether the name is also reserved is `isReservedName`'s question.
 */
export function isPlainManifestName(name: string): boolean {
  return name !== '.' && name !== '..' && MANIFEST_FILE_NAME.test(name);
}

/**
 * The one text for an assembly that is not finished, whichever sign says so (the sidecar, or the interim manifest's
 * `complete: false`); `directory` is the assembly directory as the reader was given it.
 */
export function unfinishedAssemblyText(directory: string): string {
  return `${directory} holds an unfinished assembly: the previous synth did not finish; run synth again`;
}

/** The one text for a directory that two synth runs wrote into at the same time. */
export function concurrentSynthText(directory: string): string {
  return `two synth runs wrote ${directory} concurrently; re-run synth into an empty directory`;
}

/**
 * Whether `p` is an outdir that no synth may write into: empty, the current directory, or a filesystem root in any spelling
 * (`/`, `//`, `C:`, `C:\\`, `C:/`, a UNC share root). The path is normalized first and trailing separators are ignored, on
 * every platform, so the answer does not depend on where the check runs. A link is not looked at: a symlinked build directory
 * is a legitimate outdir.
 */
export function isRefusedOutdir(p: string): boolean {
  if (p === '') {
    return true;
  }
  if (/^[A-Za-z]:[\\/]*$/.test(p) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]*$/.test(p)) {
    return true;
  }
  const n = withoutTrailingSeparators(normalize(p));
  return n === '.' || n === '' || parse(normalize(p)).root === normalize(p);
}

/** `s` without its trailing run of `/` and `\` characters, found by one scan from the end. */
function withoutTrailingSeparators(s: string): string {
  let end = s.length;
  while (end > 0 && (s[end - 1] === '/' || s[end - 1] === '\\')) {
    end -= 1;
  }
  return s.slice(0, end);
}

/**
 * Reads the run sidecar's top-level shape: `undefined` when the directory has none (an older or hand-built assembly); a sidecar
 * that is not a regular file, does not parse, or lacks `version === 1`, a string `run` and an object `files` is not recognized.
 * The entries of `files` are not looked at here.
 */
function parseRunSidecar(
  directory: string,
): { path: string; run: string; files: { [name: string]: unknown } } | undefined {
  const path = join(directory, RUN_SIDECAR);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = stat.isFile() ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
  } catch {
    parsed = undefined;
  }
  const rec = parsed as { version?: unknown; run?: unknown; files?: unknown } | null | undefined;
  if (
    rec === null ||
    typeof rec !== 'object' ||
    rec.version !== 1 ||
    typeof rec.run !== 'string' ||
    rec.files === null ||
    typeof rec.files !== 'object' ||
    Array.isArray(rec.files)
  ) {
    throw manifestNotRecognized(path);
  }
  return { path, run: rec.run, files: rec.files as { [name: string]: unknown } };
}

/**
 * The run sidecar of a finished assembly for a consumer that reads the assembly's files itself: the run nonce and the sha256 the
 * run recorded for `manifest.json` and each resource file, so the consumer can compare the bytes it reads against them. `undefined`
 * when the directory has no sidecar. A sidecar that is not a regular file, does not parse, fails the shape rules or lists a name
 * that is not `manifest.json` or a plain basename, or a hash that is not a string, is not recognized. This function only reads the
 * sidecar; the re-hash of the files and the concurrent-synth refusal stay in `readAssemblyManifest`.
 */
export function readRunSidecar(
  directory: string,
): { run: string; files: { [name: string]: string } } | undefined {
  const sidecar = parseRunSidecar(directory);
  if (sidecar === undefined) {
    return undefined;
  }
  const files: { [name: string]: string } = {};
  for (const [name, hash] of Object.entries(sidecar.files)) {
    if (typeof hash !== 'string' || (name !== 'manifest.json' && !isPlainManifestName(name))) {
      throw manifestNotRecognized(sidecar.path);
    }
    files[name] = hash;
  }
  return { run: sidecar.run, files };
}

/**
 * Re-hashes the files a run sidecar lists. A missing sidecar passes (an older or hand-built assembly); one that is not a regular
 * file or does not parse as the sidecar shape is not recognized; a listed file that is missing, is not a regular file or differs
 * from its recorded sha256 is the concurrent-synth refusal.
 */
function checkRunSidecar(directory: string): void {
  const sidecar = parseRunSidecar(directory);
  if (sidecar === undefined) {
    return;
  }
  const path = sidecar.path;
  for (const [name, hash] of Object.entries(sidecar.files)) {
    if (typeof hash !== 'string' || (name !== 'manifest.json' && !isPlainManifestName(name))) {
      throw manifestNotRecognized(path);
    }
    const file = join(directory, name);
    const present = lstatSync(file, { throwIfNoEntry: false });
    if (
      present === undefined ||
      !present.isFile() ||
      createHash('sha256').update(readFileSync(file)).digest('hex') !== hash
    ) {
      throw new Error(concurrentSynthText(directory));
    }
  }
}

/** The one text for a manifest that parses but is not a manifest of ours, or is not a regular file: a foreign or hand-edited manifest reads differently from an unparsable one and from a directory with none. */
export function manifestNotRecognized(path: string): Error {
  return new Error(
    `${path} found but not recognized; remove the directory's cfq files yourself or choose another outdir`,
  );
}

/**
 * Reads and shape-checks one `manifest.json` that the caller has already `lstat`ed as a regular file: it must parse, carry
 * `version === 1` and a `resources` ARRAY, and carry `complete` as a boolean when it carries it at all (`false` is the interim
 * manifest of a run in progress, `true` a finished one; a manifest from before the member existed carries neither and is read).
 */
export function parseManifestFile(path: string): { resources: unknown[]; complete?: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(
      `${path} is not valid JSON; remove the directory's cfq files yourself or choose another outdir`,
    );
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    (parsed as { version?: unknown }).version !== 1 ||
    !Array.isArray((parsed as { resources?: unknown }).resources) ||
    !['undefined', 'boolean'].includes(typeof (parsed as { complete?: unknown }).complete)
  ) {
    throw manifestNotRecognized(path);
  }
  return parsed as { resources: unknown[]; complete?: boolean };
}

/**
 * The per-entry checks of a parsed manifest, shared by both readers so neither trusts a hand-edited `files` map: every entry
 * carries a `files` object, and every value under it is a plain basename in the encoder's alphabet that is not `.` or `..`, is
 * not RESERVED and is UNIQUE across the manifest (compared the way a case-insensitive file system compares). Each name that
 * passes is handed to `visit`, in order, before the next entry is read; a failure is the not-recognized text for `path`.
 */
export function checkEntryFileNames(
  path: string,
  resources: readonly unknown[],
  visit: (name: string) => void,
): void {
  const seen = new Set<string>();
  for (const entry of resources) {
    const files =
      entry !== null && typeof entry === 'object'
        ? (entry as { files?: unknown }).files
        : undefined;
    if (files === null || typeof files !== 'object' || Array.isArray(files)) {
      throw manifestNotRecognized(path);
    }
    for (const name of Object.values(files as { [key: string]: unknown })) {
      if (
        typeof name !== 'string' ||
        !isPlainManifestName(name) ||
        isReservedName(name) ||
        seen.has(asciiLower(name))
      ) {
        throw manifestNotRecognized(path);
      }
      seen.add(asciiLower(name));
      visit(name);
    }
  }
}

/**
 * The manifest READER of a consumer: reads the assembly's `manifest.json` and refuses an assembly that is not finished. A run
 * that died between the first and the last write leaves the sidecar and an interim manifest (`complete: false`, no resources),
 * which is byte-different from a finished synth of an app with no resources, so a reader that does not look would plan nothing
 * and report success. Either sign refuses it with the one text, naming the remedy. The manifest is `lstat`ed first and only a
 * regular file is read. The file names under every entry's `files` get the checks the clearing step applies (a plain basename in
 * the encoder's alphabet, not reserved, unique), so a hand-edited manifest never hands a consumer a path outside the directory.
 * Reached by consumers as `readAssemblyManifest` from `@cfq/core/assembly`.
 */
export function readAssemblyManifest(directory: string): Manifest {
  const path = join(directory, 'manifest.json');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile()) {
    throw manifestNotRecognized(path);
  }
  const parsed = parseManifestFile(path);
  if (
    lstatSync(join(directory, PENDING_SIDECAR), { throwIfNoEntry: false }) !== undefined ||
    parsed.complete === false
  ) {
    throw new Error(unfinishedAssemblyText(directory));
  }
  checkEntryFileNames(path, parsed.resources, () => undefined);
  checkRunSidecar(directory);
  return parsed as unknown as Manifest;
}
