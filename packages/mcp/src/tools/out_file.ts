// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
// The cli's SDK-free subpath, the one @cfq/cli specifier the no-network test allows.
import { PlanPathError, confinePath } from '@cfq/cli/paths';
import { writePrivate } from '@cfq/core/assembly';

/** A directory the caller named is outside the out root, or no out root is configured. */
export class OutDirError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutDirError';
  }
}

/** The output is over the inline limit and the call named no directory to write it to. */
export class OutDirRequiredError extends Error {
  /**
   * `label` names what was too large ("the rendered output"). `inlineAllowed` says whether the tool also takes
   * `inline: true`, and `rootConfigured` whether the server has an out root, so the message names only the ways out
   * the call has: without a root, outDir is not one of them.
   */
  constructor(
    label: string,
    bytes: number,
    limit: number,
    opts: { inlineAllowed?: boolean; rootConfigured?: boolean } = {},
  ) {
    const { inlineAllowed = false, rootConfigured = true } = opts;
    const toFile = rootConfigured
      ? 'pass outDir (an absolute directory) to write it to a file'
      : 'start the server with --out-root <absolute directory>, then give outDir to write it to a file';
    super(
      `${label} is ${bytes} bytes, over the ${limit}-byte inline limit; ${toFile}` +
        (inlineAllowed ? ', or inline: true to return it in the result' : ''),
    );
    this.name = 'OutDirRequiredError';
  }
}

/** The refusal for an outDir on a server started without --out-root. */
export function outRootMissing(): OutDirError {
  return new OutDirError(
    'outDir needs the server started with --out-root <absolute directory>; no file is written without it',
  );
}

export function sha256Of(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The confinement helper's refusal, under the name a client branches on for outDir problems. */
export function confined(root: string, candidate: string, suffix?: string): string {
  try {
    return confinePath(root, candidate, suffix);
  } catch (err) {
    if (err instanceof PlanPathError) throw new OutDirError(err.message);
    throw err;
  }
}

/**
 * The directory to write into. The root itself is allowed; any other directory must resolve to a strict descendant of
 * the root through the confinement helper, which walks the real file system and refuses every link below the root and
 * every `..` in a missing tail. A missing directory is made only after the helper returned, so a refused outDir
 * creates nothing.
 */
function resolveDir(root: string, outDir: string): string {
  // lstat's throwIfNoEntry suppresses ENOENT only; a path through a regular file (ENOTDIR) or an unreadable parent
  // (EACCES) is the caller's outDir problem and gets the same name as every other one.
  let present: boolean;
  try {
    present = fs.lstatSync(outDir, { throwIfNoEntry: false }) !== undefined;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR' || code === 'EACCES') {
      throw new OutDirError(`outDir ${outDir} cannot be used: ${code}`);
    }
    throw err;
  }
  if (present) {
    let real: string | undefined;
    try {
      real = fs.realpathSync.native(outDir);
    } catch {
      real = undefined;
    }
    if (real === root) return root;
  }
  const resolved = confined(root, outDir);
  // mkdir fails on its own for an outDir that is an existing regular file (EEXIST), a regular file in the missing tail
  // (ENOTDIR) or an unwritable parent (EACCES); those are outDir problems too.
  try {
    fs.mkdirSync(resolved, { recursive: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR' || code === 'EACCES' || code === 'EEXIST') {
      throw new OutDirError(`outDir ${outDir} cannot be created: ${code}`);
    }
    throw err;
  }
  return resolved;
}

export interface WrittenFile {
  name: string;
  sha256: string;
  bytes: number;
  replaced?: true;
}

/**
 * Writes `content` under `outDir` as <sha256>.<extension>, with `outDir` confined to `root` (a real path, resolved once
 * at server start). The name is the content hash, so the same output is the same file: an existing file with the same
 * bytes is reused, and one with other bytes is a broken earlier write and is replaced. The write is core's private
 * writer: a temporary in the directory opened exclusively and without following links, fsync'd, then renamed onto the
 * name, so a failure leaves no half-written file behind.
 *
 * The confined directory is held by handle for the write. After the confinement walk it is opened without following a
 * link and its device and inode must equal what lstat reports for the path. On Linux the existing-file read and the
 * write then name /proc/self/fd/<fd>/<name>, so the kernel resolves the name against the directory this process holds
 * and a path component swapped for a symlink afterwards cannot re-route the temporary or the rename. Where there is no
 * such path, the write goes by path and the directory's identity is checked again afterwards; a mismatch is refused
 * naming the file that may have landed elsewhere. The handle is closed on every exit.
 */
export function writeConfined(
  root: string,
  outDir: string,
  content: string,
  extension: string,
): WrittenFile {
  const dir = resolveDir(root, outDir);
  const bytes = Buffer.from(content, 'utf8');
  const sha256 = sha256Of(bytes);
  const name = `${sha256}.${extension}`;
  const checked = confined(dir, `${dir}${path.sep}${name}`, `.${extension}`);
  const dirFd = openPinned(dir, outDir);
  try {
    // On Linux every later step names the open directory, not its path: the kernel resolves /proc/self/fd/<fd>/<name>
    // against the directory this process holds, so a path component swapped afterwards cannot re-route it.
    const target =
      process.platform === 'linux' ? path.join(`/proc/self/fd/${dirFd}`, name) : checked;
    let replaced = false;
    if (fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined) {
      if (sha256Of(fs.readFileSync(target)) === sha256) {
        return { name, sha256, bytes: bytes.length };
      }
      replaced = true;
    }
    const pinned = fs.fstatSync(dirFd);
    writePrivate(target, bytes);
    if (process.platform !== 'linux') {
      // No directory handle path here, so the write went by path. Detect a swap after the fact: the directory the path
      // names now must still be the one held open.
      let still = false;
      try {
        const now = fs.lstatSync(dir);
        still = now.dev === pinned.dev && now.ino === pinned.ino;
      } catch {
        still = false;
      }
      if (!still) {
        throw new OutDirError(
          `outDir ${outDir} changed during the write; ${name} may have been written outside it, check ${checked}`,
        );
      }
    }
    return replaced
      ? { name, sha256, bytes: bytes.length, replaced: true }
      : { name, sha256, bytes: bytes.length };
  } finally {
    fs.closeSync(dirFd);
  }
}

/**
 * Opens `dir` as a directory without following a link and checks that the handle is the directory the path names
 * right now (same device and inode as lstat). A directory swapped for a link, or replaced, between the confinement walk
 * and this open is refused here.
 */
function openPinned(dir: string, outDir: string): number {
  let fd: number;
  try {
    fd = fs.openSync(
      dir,
      fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | (fs.constants.O_NOFOLLOW ?? 0),
    );
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new OutDirError(`outDir ${outDir} cannot be opened: ${code ?? 'unknown error'}`);
  }
  try {
    const held = fs.fstatSync(fd);
    const named = fs.lstatSync(dir);
    if (held.dev !== named.dev || held.ino !== named.ino) {
      throw new OutDirError(
        `outDir ${outDir} changed while it was being opened; nothing was written`,
      );
    }
  } catch (err) {
    fs.closeSync(fd);
    if (err instanceof OutDirError) throw err;
    const code = (err as NodeJS.ErrnoException).code ?? 'unknown error';
    throw new OutDirError(`outDir ${outDir} cannot be used: ${code}`);
  }
  return fd;
}
