// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ResourceType } from '@cfq/core';
import type { Manifest, ManifestEntry } from '@cfq/core';
import {
  PENDING_SIDECAR,
  concurrentSynthText,
  isPlainManifestName,
  isReservedName,
  readAssemblyManifest,
  readRunSidecar,
  unfinishedAssemblyText,
} from '@cfq/core/assembly';
import { AssemblyReadError, refuse } from '../errors';

/** The enum's values, which are the strings the manifest carries (`'DataSource'`, `'DataSet'`, ...). */
export const RESOURCE_TYPES: readonly ResourceType[] = Object.values(ResourceType);

export interface LoadedResource {
  readonly entry: ManifestEntry;
  readonly cliInput: Record<string, unknown>;
  readonly template: Record<string, unknown>;
  /** The `update-<type>-permissions` request the synthesizer wrote, when `entry.files.permissionsCliInput` names one. */
  readonly permissionsCliInput?: Record<string, unknown>;
}

export interface LoadedAssembly {
  readonly directory: string;
  readonly manifest: Manifest;
  /** In manifest order, which the synthesizer writes in dependency order. */
  readonly resources: LoadedResource[];
}

/**
 * `O_NOFOLLOW` where the platform has it, 0 where it does not (Windows): there a link under an assembly name is followed, the
 * same documented limit the private writer has.
 */
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** The errno code of a thrown file-system error (`ENOENT`, `EACCES`, `EISDIR`, ...), or a fixed word when it carries none. */
function errnoCode(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'unknown error';
}

/** `JSON.parse` with the one text for the one cause: only a parse failure is "not valid JSON". */
function parseJsonText(text: string, name: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    return refuse(`${name}: not valid JSON (${(e as Error).message})`);
  }
}

/**
 * Reads one JSON file the USER names (a plan file, say). The path is opened as given, so a symlink is followed: the user's
 * `--plan ./prod.plan.json` may be a link, and refusing it would stop `apply` before its own checks. The three causes have three
 * texts: an absent file is `<name>: not found` (naming the entry that referenced it when the caller says so), a file that cannot
 * be read is `<name>: cannot read (<errno>)` with the code (`EACCES`, `EISDIR`, `EIO`), and only a parse failure is
 * `<name>: not valid JSON`. The assembly's own files never come through here: they go through `manifestFile`, which refuses a
 * link.
 */
export function readJsonFile(file: string, referencedBy?: string): unknown {
  const name = path.basename(file);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    const code = errnoCode(e);
    if (code === 'ENOENT') {
      return refuse(`${name}: not found${referencedBy ? ` (referenced by ${referencedBy})` : ''}`);
    }
    return refuse(`${name}: cannot read (${code})`);
  }
  return parseJsonText(text, name);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Core's reader rules for a name under `files`, applied once more at the one place the name becomes a path: a string in the
 * encoder's alphabet and never `.` or `..` (`isPlainManifestName`), never one of the synthesizer's own files
 * (`isReservedName`, compared as a case-insensitive file system would). Core's `readAssemblyManifest` has already refused a
 * manifest that fails them, so this is the guard on the join below, not a second verdict. Both are predicates, not core's raw
 * set and pattern, which core keeps private.
 */
function isPlainName(name: unknown): name is string {
  return typeof name === 'string' && isPlainManifestName(name) && !isReservedName(name);
}

/**
 * The one text for a manifest that parses but fails the shape rules (the same text `synth`'s own reader throws, `<path>` the
 * resolved assembly directory), apart from the not-valid-JSON text.
 */
function manifestNotRecognized(dir: string): never {
  return refuse(
    `${path.resolve(dir)}${path.sep}manifest.json found but not recognized; remove the directory's cfq files yourself or choose another outdir`,
  );
}

/**
 * The entry checks core's reader leaves to a consumer, over EVERY entry before one file is opened, on the parsed manifest alone:
 * `constructPath` is a non-empty string that no other entry carries; `dependsOn`, when present, is an array of strings (a string
 * would be iterated character by character, a number would throw a bare TypeError); `files.cliInput` and `files.template` are
 * present (core checks the shape of every value under `files` but not which keys are there, and `LoadedResource` requires both).
 * A failure is the not-recognized text, as for every other shape rule, so a hand-edited manifest reads the same whichever rule
 * it broke and no entry file is opened for it. Whether a named file exists and is a regular file is `manifestFile`'s, at the
 * open.
 */
function checkManifestShape(dir: string, resources: readonly unknown[]): void {
  const seen = new Set<string>();
  for (const raw of resources) {
    // core's reader has refused an entry that is not an object with a `files` object whose values are plain names.
    const entry = raw as Record<string, unknown>;
    const constructPath = entry['constructPath'];
    if (typeof constructPath !== 'string' || constructPath.length === 0) {
      manifestNotRecognized(dir);
    }
    if (seen.has(constructPath)) manifestNotRecognized(dir);
    seen.add(constructPath);
    const dependsOn = entry['dependsOn'];
    if (
      dependsOn !== undefined &&
      (!Array.isArray(dependsOn) || dependsOn.some((d) => typeof d !== 'string'))
    ) {
      manifestNotRecognized(dir);
    }
    const files = entry['files'] as Record<string, unknown>;
    if (typeof files['cliInput'] !== 'string' || typeof files['template'] !== 'string') {
      manifestNotRecognized(dir);
    }
  }
}

/**
 * Opens one assembly file ONCE, by its already-checked plain name, with `O_RDONLY | O_NOFOLLOW`, checks the open descriptor is
 * a regular file and reads the bytes from that descriptor, so there is no window between a check by name and an open by name in
 * which a link could be planted. The open tells the causes apart by errno: `ENOENT` is a MISSING entry, the `AssemblyReadError`
 * (never skipped: the state is a half-written assembly); `ELOOP` is a symlink under the name, live or dangling, the not-recognized
 * text (a link is never followed, so its target is never looked at); any other code (`EACCES`, `EIO`) is `<name>: cannot read
 * (<errno>)`. A descriptor that is not a regular file (a directory opens read-only) is the not-recognized text. On a platform
 * without `O_NOFOLLOW` a link IS followed; the `fstat` then reads the target.
 *
 * The descriptor is read as raw bytes. The sha256 is taken over those bytes and the text is decoded from them afterward, so the
 * hash is the one core computes over the file (a byte that is not valid UTF-8 cannot make the two disagree, as a hash over a
 * decoded and re-encoded string could).
 */
function readAssemblyFile(dir: string, name: string): { text: string; sha256: string } {
  const file = path.join(dir, name);
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | O_NOFOLLOW);
  } catch (e) {
    const code = errnoCode(e);
    if (code === 'ENOENT') throw new AssemblyReadError(name);
    if (code === 'ELOOP') return manifestNotRecognized(dir);
    return refuse(`${name}: cannot read (${code})`);
  }
  let bytes: Buffer | undefined;
  try {
    try {
      if (fs.fstatSync(fd).isFile()) bytes = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    return refuse(`${name}: cannot read (${errnoCode(e)})`);
  }
  if (bytes === undefined) return manifestNotRecognized(dir);
  return {
    text: bytes.toString('utf8'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

/**
 * The one way a manifest-named file is opened: the value must be a PLAIN BASENAME in the encoder's alphabet, never `.` or `..`
 * nor a reserved name, so a value of `../x` or `sub/x` never reaches the join; the file is then opened once with `O_NOFOLLOW`
 * and read from its descriptor (`readAssemblyFile`), so a link planted under a manifest-named name is never followed. A name the
 * shape rules refuse is the not-recognized text; a MISSING entry is an `AssemblyReadError`, never skipped; a file that does not
 * parse is `<name>: not valid JSON`.
 */
export function manifestFile(
  dir: string,
  name: unknown,
  recordedHashes?: { readonly [name: string]: string },
): unknown {
  if (!isPlainName(name)) manifestNotRecognized(dir);
  const { text, sha256 } = readAssemblyFile(dir, name);
  const recorded =
    recordedHashes !== undefined && Object.prototype.hasOwnProperty.call(recordedHashes, name)
      ? recordedHashes[name]
      : undefined;
  // The bytes just read are not the bytes core's check hashed: a second synth rewrote the file in between.
  if (recorded !== undefined && recorded !== sha256) refuse(concurrentSynthText(dir));
  return parseJsonText(text, name);
}

/**
 * Reads the assembly `synth` wrote into `dir`: the manifest, then every file it names, validated as it is read.
 *
 * Three checks on the manifest come before core's reader, in this order. The half-written marker (`PENDING_SIDECAR`) is looked
 * for FIRST, by `lstat`, whatever else the directory holds: a first synth that died between writing the sidecar and the interim
 * manifest leaves the marker and no `manifest.json`, which is an unfinished assembly, not an absent one. Then `manifest.json` is
 * opened once with `O_NOFOLLOW` and closed again, to tell the causes apart by errno before core reads it by name: `ENOENT` is
 * `manifest.json: not found`; `EACCES`, `EIO` and the rest are `manifest.json: cannot read (<errno>)`, never "not valid JSON"
 * and never a remedy that says to remove files; `ELOOP` (a link under the name) and a directory open fine and are left to core,
 * whose `lstat` refuses them as not recognized. The manifest is the one file read twice (this probe and core's read): core's
 * reader takes a directory, not bytes, and it is the one place the manifest's parse and shape rules live.
 *
 * Then core's one reader, `readAssemblyManifest` from `@cfq/core/assembly`: it opens only a regular file, refuses a manifest
 * that does not parse or is not a manifest of ours (`version`, `resources`, a boolean `complete`), refuses an UNFINISHED
 * assembly by either sign (the sidecar, or the interim manifest's `complete: false`) with its one text, and checks every entry's
 * file names (a plain basename in the encoder's alphabet, not reserved, unique) and, when the optional `manifest.run.json`
 * sidecar is present, re-hashes the files it lists (the refusal for two synth runs that wrote one directory). Its errors become refusals here, so every
 * command that reads through this function exits 2 with core's text. `checkManifestShape` then checks what core leaves to a
 * consumer over every entry before one file is opened, and each named file is opened once through `manifestFile`.
 *
 * Core's re-hash and these reads are two passes over the files, so a second synth can rewrite a file between them. The run
 * sidecar is therefore read once more here (`readRunSidecar`, after the manifest check), and `manifestFile` refuses with
 * core's concurrent-synth text when the bytes it read hash differently from the sidecar's record for that name. A name the
 * sidecar does not list, and an assembly with no sidecar, read as before. `manifest.json` needs no third read: past the check
 * this function consumes core's parsed `Manifest` and never the manifest's bytes again, so there is no window on it.
 */
export function readAssembly(dir: string): LoadedAssembly {
  const resolved = path.resolve(dir);
  const marker = fs.lstatSync(path.join(resolved, PENDING_SIDECAR), { throwIfNoEntry: false });
  if (marker !== undefined) refuse(unfinishedAssemblyText(resolved));
  const manifestPath = path.join(resolved, 'manifest.json');
  try {
    fs.closeSync(fs.openSync(manifestPath, fs.constants.O_RDONLY | O_NOFOLLOW));
  } catch (e) {
    const code = errnoCode(e);
    if (code === 'ENOENT') refuse('manifest.json: not found');
    if (code !== 'ELOOP') refuse(`manifest.json: cannot read (${code})`);
  }
  let manifest: Manifest;
  try {
    manifest = readAssemblyManifest(resolved);
  } catch (e) {
    return refuse((e as Error).message);
  }
  checkManifestShape(resolved, manifest.resources);
  // The hashes core's check verified, read once. Every file read below is compared against them, so a file swapped after that
  // check is refused. No sidecar (an older or hand-built assembly) leaves nothing to compare; an unlisted name reads as before.
  const recordedHashes = readRunSidecar(resolved)?.files;
  // Manifest.identity?: AppIdentity is present when the app set one; partition is its only required member.
  const raw = manifest as unknown as Record<string, unknown>;
  if (
    raw['identity'] !== undefined &&
    (!isObject(raw['identity']) || typeof raw['identity']['partition'] !== 'string')
  ) {
    refuse('manifest.json: "identity" must carry a string "partition"');
  }

  const paths = new Set(manifest.resources.map((r) => r.constructPath));
  const resources: LoadedResource[] = manifest.resources.map((entry) => {
    // ManifestEntry.resourceType: the manifest.json key is resourceType.
    if (!RESOURCE_TYPES.includes(entry.resourceType)) {
      refuse(`${entry.constructPath}: unknown resource type "${String(entry.resourceType)}"`);
    }
    if (typeof entry.resourceId !== 'string' || entry.resourceId.length === 0) {
      refuse(`${entry.constructPath}: resourceId is missing`);
    }
    for (const dep of entry.dependsOn ?? []) {
      if (!paths.has(dep))
        refuse(`${entry.constructPath} depends on "${dep}", which is not in the manifest`);
    }
    // Every files value goes through the same rules (a plain basename in the encoder's alphabet, opened once with O_NOFOLLOW), never a bare join.
    const cliInput = manifestFile(resolved, entry.files.cliInput, recordedHashes);
    const template = manifestFile(resolved, entry.files.template, recordedHashes);
    if (!isObject(cliInput)) refuse(`${entry.files.cliInput}: not a JSON object`);
    if (!isObject(template)) refuse(`${entry.files.template}: not a JSON object`);
    if (entry.files.permissionsCliInput === undefined) return { entry, cliInput, template };
    const permissionsCliInput = manifestFile(
      resolved,
      entry.files.permissionsCliInput,
      recordedHashes,
    );
    if (!isObject(permissionsCliInput))
      refuse(`${entry.files.permissionsCliInput}: not a JSON object`);
    return { entry, cliInput, template, permissionsCliInput };
  });

  return { directory: resolved, manifest, resources };
}
