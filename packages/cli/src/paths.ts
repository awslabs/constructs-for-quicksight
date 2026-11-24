// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The subpath `@cfq/cli/paths` (package.json `exports`): this file exports confinePath and PlanPathError alone and
// imports nothing from `@aws-sdk/*` and nothing that loads an SDK module, so a consumer that must stay free of network
// code (the MCP server) can load the confinement helper without pulling the SDK into its module graph.
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The confinement helper's own error class, declared beside confinePath so the subpath exports the two together and
 * re-exported from errors.ts. `name` is set to the class name and nothing else, as in every cli error class. `cfq plan`
 * maps it to exit 2 under the option name; the MCP server reports the message as the error text and the class name
 * as the error name.
 */
export class PlanPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanPathError';
  }
}

/**
 * Resolves `candidate` against the real file system and returns the resolved path when it is a strict descendant of
 * `root`. It creates nothing and never applies `path.resolve()` or `path.normalize()` to the candidate: collapsing
 * `<root>/link/..` to `<root>` in the string would judge a path the kernel later reads through `link`.
 *
 * The checks run in this order:
 * 1. With a `suffix`, the raw candidate string must end in it and its basename must not be the suffix alone (a bare
 *    `.plan.json` has no stem). This comes first, so a bad name draws the suffix text whatever else is wrong with the path.
 * 2. A relative candidate is refused. Callers make the candidate absolute against the directory they mean; the helper
 *    never guesses a base.
 * 3. The walk. The real path of `root` comes from `fs.realpathSync.native`. Every component of the candidate, from the
 *    file-system root down, is read with `lstatSync(..., { throwIfNoEntry: false })`, never `existsSync`, which follows
 *    links. A symbolic-link component is refused when the real path of its parent prefix equals or lies under the real root,
 *    so a link directly under the root, and every link below it, is refused whether it dangles, points inside or points
 *    outside. A link whose parent prefix is outside the root (the root's own path may run through links) is admitted,
 *    and the final test judges where it leads. A read or realpath failure during the walk is a refusal too.
 * 4. The first missing component ends the existing part. The missing tail is joined onto the real path of the deepest
 *    existing ancestor as `ancestor + path.sep + tail`, never through `path.join` or `path.resolve`, which collapse `..`.
 *    A missing tail holding a `..` or `.` component is refused, so `<root>/missing/../../outside` cannot be rejoined into
 *    a string that a prefix test accepts and a recursive mkdir then follows out of the root.
 * 5. The resolved path is returned only when it is a strict descendant of the real root, never the root itself.
 *
 * Every real path is `fs.realpathSync.native`: the JavaScript `fs.realpathSync` resolves `..` in the string before it
 * reads the file system, which is not what the kernel does when the path goes through a link. Callers create or write the
 * returned path and never the string they passed. The walk judges what exists at check time; the writers
 * (`writePrivate`) replace a link that appears later rather than follow it.
 */
export function confinePath(root: string, candidate: string, suffix?: string): string {
  if (
    suffix !== undefined &&
    (!candidate.endsWith(suffix) || path.basename(candidate) === suffix)
  ) {
    throw new PlanPathError(`${candidate} does not end in ${suffix} with a stem before it`);
  }
  if (!path.isAbsolute(candidate)) {
    throw new PlanPathError(
      `${candidate} is a relative path and does not resolve to a strict descendant of ${root}; resolve it against the assembly directory before the call`,
    );
  }
  const rootReal = fs.realpathSync.native(root);
  const parsed = path.parse(candidate);
  const components = candidate
    .slice(parsed.root.length)
    .split(path.sep)
    .filter((c) => c.length > 0);
  let cur = parsed.root;
  let existing = parsed.root;
  const rest: string[] = [];
  let missing = false;
  for (const comp of components) {
    cur = cur === parsed.root ? `${parsed.root}${comp}` : `${cur}${path.sep}${comp}`;
    if (missing) {
      rest.push(comp);
      continue;
    }
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(cur, { throwIfNoEntry: false });
    } catch (e) {
      // ENOTDIR (a regular file where a directory was named), EACCES and the rest refuse like a failing realpath does.
      throw new PlanPathError(
        `${candidate}: ${cur} could not be read (${(e as Error).message}), so the path does not resolve to a strict descendant of ${rootReal}`,
      );
    }
    if (st === undefined) {
      missing = true;
      rest.push(comp);
      continue;
    }
    if (
      st.isSymbolicLink() &&
      isAtOrUnder(realDuringWalk(path.dirname(cur), candidate, rootReal), rootReal)
    ) {
      throw new PlanPathError(
        `${candidate}: ${cur} is a symlink below ${rootReal} (its parent prefix equals or lies under the real root), which is never followed, so the path does not resolve to a strict descendant of ${rootReal}`,
      );
    }
    existing = cur;
  }
  if (rest.some((c) => c === '..' || c === '.')) {
    throw new PlanPathError(
      `${candidate}: its missing tail (${rest.join(path.sep)}) holds a .. or . component, which is refused rather than rejoined`,
    );
  }
  // `rest` holds plain names only here, so the join adds separators and changes nothing else; a file-system-root ancestor already ends in the separator.
  const ancestor = realDuringWalk(existing, candidate, rootReal);
  const resolved =
    rest.length === 0
      ? ancestor
      : `${ancestor}${ancestor.endsWith(path.sep) ? '' : path.sep}${rest.join(path.sep)}`;
  if (resolved === rootReal) {
    throw new PlanPathError(
      `${resolved} is the root directory ${rootReal} itself, not a strict descendant of it`,
    );
  }
  const rel = path.relative(rootReal, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new PlanPathError(`${resolved} does not resolve to a strict descendant of ${rootReal}`);
  }
  return resolved;
}

/** Whether `dir` (a real path: a link component's parent prefix) equals or lies under `root` (a real path). */
function isAtOrUnder(dir: string, root: string): boolean {
  return dir === root || dir.startsWith(`${root}${path.sep}`);
}

/** `fs.realpathSync.native` over a prefix the walk has read; a failure (EACCES, ELOOP, a component removed meanwhile) refuses with the confinement text and never propagates. */
function realDuringWalk(prefix: string, candidate: string, rootReal: string): string {
  try {
    return fs.realpathSync.native(prefix);
  } catch (e) {
    throw new PlanPathError(
      `${candidate}: the real path of ${prefix} could not be read (${(e as Error).message}), so the path does not resolve to a strict descendant of ${rootReal}`,
    );
  }
}
