// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The `@cfq/core/assembly` entry point: the two non-jsii helpers that name the files of a cloud assembly, the one private
 * file writer, the reader of a finished assembly's manifest and the one rule that refuses two resources which write one AWS
 * resource.
 *
 * `src/index.ts` never exports this file, so no function here is in the `.jsii` assembly and the jsii root surface is
 * unchanged. The `exports` map in package.json carries `"./assembly": "./lib/assembly/index.js"`, and `@cfq/cli` imports the
 * names from `@cfq/core/assembly`: the two helpers for `cfq plan --emit-inputs`, the writer for the plan file, the emitted inputs
 * and the apply result, and `readAssemblyManifest` (defined in `./reader`) for every command that reads a synthesized assembly (it refuses an
 * unfinished one and a manifest whose file names are not plain basenames). Every call site therefore runs one encoder, one
 * writer and one reader and never a copy. `@cfq/cdk` imports `duplicateResourceIdText` (defined in `./resource-ids`), which
 * `synthesize` calls too, so `QuickSightStack`, which never calls `synth()`, refuses the same pairs with the same text.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The percent-encoding of a construct path, and nothing else: `/` and every byte of the path's UTF-8 form outside
 * `[A-Za-z0-9._-]` become `%XX` with uppercase hex, so two paths never share a file (`App/Sales-Dash` and `App-Sales/Dash`
 * would under a `/`-to-`-` naming). Shortening is `shortenFileName`'s; a reader who finds this function shortening should
 * take the composition as the rule.
 */
export function fileStem(constructPath: string): string {
  let out = '';
  for (const byte of Buffer.from(constructPath, 'utf8')) {
    const ch = String.fromCharCode(byte);
    out += /^[A-Za-z0-9._-]$/.test(ch)
      ? ch
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/**
 * The 200-byte rule over an encoded name, and nothing else: a name longer than 200 bytes becomes its first 150 bytes, `-`, and
 * the first 12 hex of the sha256 of the full name (163 bytes, which leaves room for the longest operation suffix under the
 * 255-byte file-name limit). The hash is over the full encoded name, so the result is stable across runs and the manifest's
 * `constructPath` beside `files` is the mapping. A name of 200 bytes or fewer is returned as is. Both `synth` and
 * `--emit-inputs` name a file by `shortenFileName(fileStem(constructPath))`.
 */
export function shortenFileName(name: string): string {
  if (Buffer.byteLength(name) <= 200) {
    return name;
  }
  // The encoded name is ASCII, so slicing by character and by byte agree.
  return `${name.slice(0, 150)}-${createHash('sha256').update(name).digest('hex').slice(0, 12)}`;
}

/**
 * The one private file writer of the repository: `synth` writes `manifest.json`, the assembly's `.gitignore` and every
 * resource file with it, and `@cfq/cli` imports it for the plan file, the `--emit-inputs` files and the apply result, so no
 * package keeps a second copy of the algorithm.
 *
 * A temporary `.cfq-<random>.tmp` in the TARGET'S directory (`<random>` is 8 random bytes as 16 lowercase hex characters) is
 * opened with `O_CREAT`, `O_EXCL`, `O_NOFOLLOW` (`constants.O_NOFOLLOW ?? 0`, the value 0 on a platform without it) and
 * `O_WRONLY` at mode 0600, so a link or a file planted at that name fails the open and nothing is written through it. The bytes
 * are written, the file is fsync'd and it is RENAMED over the target, so a reader sees the old file or the whole new one. The
 * temporary is unlinked in a `finally` on any failure after the open; a failed open created nothing the writer owns, so it
 * unlinks nothing. A rename over an existing target replaces a link at the target itself and never writes through it.
 *
 * Every file is mode 0600 whatever the umask, because a data source request can carry credentials. A reader running as another
 * user cannot open the assembly; that is a documented limit, not something the writer loosens.
 */
export function writePrivate(target: string, bytes: Buffer | string): void {
  const temporary = join(dirname(target), `.cfq-${randomBytes(8).toString('hex')}.tmp`);
  const fd = openSync(
    temporary,
    constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0) | constants.O_WRONLY,
    0o600,
  );
  let renamed = false;
  try {
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, target);
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        unlinkSync(temporary);
      } catch {
        // already gone: nothing of this writer's is left either way
      }
    }
  }
}

// The duplicate-id rule lives in ./resource-ids, a leaf that imports nothing and reads a resource by shape, for the same reason.
export { duplicateResourceIdText } from './resource-ids';

// The reader and its rules live in ./reader, a leaf that imports only fs and path, so this entry point never loads the construct
// graph. The names beside the reader are what a consumer needs to apply the reader's own rules to the files it then opens (the
// sidecar's name, the two path-safety predicates, the ASCII lowercasing) and its unfinished-assembly text; one definition each.
// The reserved-name set and the encoder's alphabet are not exported as objects: a mutable export would let an importer edit the
// rules the clearing step trusts.
export {
  PENDING_SIDECAR,
  RUN_SIDECAR,
  asciiLower,
  concurrentSynthText,
  isPlainManifestName,
  isRefusedOutdir,
  isReservedName,
  readAssemblyManifest,
  readRunSidecar,
  unfinishedAssemblyText,
} from './reader';
