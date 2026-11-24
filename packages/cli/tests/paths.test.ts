// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileStem, shortenFileName } from '@cfq/core/assembly';
import pkg from '../package.json';
import { confinePath, PlanPathError } from '../src/paths';

// Every directory and link a row makes under the system temp directory is registered here and removed once, after the file's rows.
const made: string[] = [];
function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
afterAll(() => {
  for (const entry of made) fs.rmSync(entry, { recursive: true, force: true });
});

describe("the file-name encoder (core's, consumed here)", () => {
  // The four paths the synthesizer test pins to the same bytes.
  it.each([
    ['App/Sales-Dash', 'App%2FSales-Dash'],
    ['App-Sales/Dash', 'App-Sales%2FDash'],
    ['App/My Dash', 'App%2FMy%20Dash'],
    ['App/Café', 'App%2FCaf%C3%A9'],
  ])('%s -> %s (injective, uppercase hex, UTF-8 bytes)', (input, expected) => {
    expect(fileStem(input)).toBe(expected);
  });

  it('shortens an encoded path over 200 bytes to its first 150 bytes, a hyphen and 12 hex of the sha256 of the full encoded path, and is stable; fileStem alone only encodes', () => {
    const long = `App/${'é'.repeat(80)}`; // each é is two UTF-8 bytes, six characters encoded: 6 + 480 = 486 encoded bytes
    const full = `App%2F${'%C3%A9'.repeat(80)}`;
    expect(fileStem(long)).toBe(full);
    const out = shortenFileName(fileStem(long));
    expect(out).toBe(
      `${full.slice(0, 150)}-${crypto.createHash('sha256').update(full, 'utf8').digest('hex').slice(0, 12)}`,
    );
    expect(Buffer.byteLength(out, 'utf8')).toBe(163); // 150 + 1 + 12: room for the <nn>- prefix and the longest operation suffix under 255
    expect(shortenFileName(fileStem(long))).toBe(out);
  });

  it('leaves an encoded path of exactly 200 bytes as it is (the threshold is "longer than")', () => {
    const exact = 'a'.repeat(200);
    expect(shortenFileName(fileStem(exact))).toBe(exact);
  });
});

describe('confinePath', () => {
  const root = tmp('cfq-root-');

  it('returns a strict descendant resolved, whether it exists (a directory) or not yet (a plan file about to be written)', () => {
    fs.mkdirSync(path.join(root, 'inputs'));
    expect(confinePath(root, path.join(root, 'inputs'))).toBe(
      path.join(fs.realpathSync.native(root), 'inputs'),
    );
    // The missing tail is rejoined as ancestor + separator + tail, which for plain names is what path.join gives; the form is pinned because path.join collapses `..`.
    expect(confinePath(root, path.join(root, 'a', 'b', 'c.plan.json'), '.plan.json')).toBe(
      `${fs.realpathSync.native(root)}${path.sep}${['a', 'b', 'c.plan.json'].join(path.sep)}`,
    );
  });

  it('refuses the root itself: a strict descendant is required', () => {
    expect(() => confinePath(root, root)).toThrow(
      /is the root directory .* itself, not a strict descendant of it/,
    );
    expect(() => confinePath(root, path.join(root, 'inputs', '..'))).toThrow(
      /not a strict descendant/,
    );
  });

  it("refuses a path outside the root, a .. escape and a symlink that points outside, each with the cli's own PlanPathError naming the condition", () => {
    const outside = tmp('cfq-outside-');
    expect(() => confinePath(root, outside)).toThrow(/does not resolve to a strict descendant of/);
    expect(() => confinePath(root, path.join(root, '..', path.basename(outside)))).toThrow(
      /does not resolve to a strict descendant of/,
    );
    fs.symlinkSync(outside, path.join(root, 'link'), 'dir');
    expect(() => confinePath(root, path.join(root, 'link', 'inputs'))).toThrow(
      /does not resolve to a strict descendant of/,
    );
    let caught: unknown;
    try {
      confinePath(root, outside);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(PlanPathError);
    expect((caught as Error).name).toBe('PlanPathError');
    // `name` is an own property the constructor sets, as in every cli error class; `message` is Error's own and not enumerable. No other field exists.
    expect(Object.keys(caught as object)).toEqual(['name']);
    expect(fs.existsSync(path.join(root, 'link', 'inputs'))).toBe(false); // nothing is created, a refused candidate included
  });

  it('walks the existing part with lstat: a symlink component directly under the root (its parent prefix equals the real root) is refused, dangling or live, wherever it points, and so is every link below it', () => {
    // dangling: existsSync follows the link and reads false, which would take it for a missing component; lstat sees the link itself
    fs.symlinkSync(path.join(root, 'nowhere'), path.join(root, 'dangling'));
    expect(() => confinePath(root, path.join(root, 'dangling'))).toThrow(
      /is a symlink below .* does not resolve to a strict descendant of/,
    );
    expect(() =>
      confinePath(root, path.join(root, 'dangling', 'x.plan.json'), '.plan.json'),
    ).toThrow(/is a symlink below .* does not resolve to a strict descendant of/);
    expect(fs.existsSync(path.join(root, 'nowhere'))).toBe(false); // nothing written through the link
    // live and pointing inside the root: refused all the same, because its parent prefix equals the real root and such a link is never followed
    fs.mkdirSync(path.join(root, 'real'));
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'live'), 'dir');
    expect(() => confinePath(root, path.join(root, 'live', 'inputs'))).toThrow(
      /is a symlink below .* does not resolve to a strict descendant of/,
    );
    expect(fs.existsSync(path.join(root, 'real', 'inputs'))).toBe(false);
    // a link one level further down is refused the same way: its parent prefix lies under the real root
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'real', 'deeper'), 'dir');
    expect(() => confinePath(root, path.join(root, 'real', 'deeper', 'inputs'))).toThrow(
      /is a symlink below .* does not resolve to a strict descendant of/,
    );
  });

  it("admits a symlink that is the root's own last component: the final strict-descendant test judges where it leads, the real path of the root", () => {
    // the alias sits beside the real root, in its parent directory: a prefix that is neither the root nor under it
    const rootReal = fs.realpathSync.native(root);
    const aliasRoot = path.join(
      path.dirname(rootReal),
      `cfq-alias-${crypto.randomBytes(4).toString('hex')}`,
    );
    fs.symlinkSync(rootReal, aliasRoot, 'dir');
    made.push(aliasRoot); // removing the link never follows it
    expect(confinePath(aliasRoot, path.join(aliasRoot, 'real'))).toBe(path.join(rootReal, 'real'));
    expect(confinePath(aliasRoot, path.join(aliasRoot, 'fresh', 'x.plan.json'), '.plan.json')).toBe(
      path.join(rootReal, 'fresh', 'x.plan.json'),
    );
    expect(fs.existsSync(path.join(rootReal, 'fresh'))).toBe(false); // judged, nothing created
    // the same target linked from below the root (root/own/<link to root>) is refused: its parent prefix lies under the real root
    fs.mkdirSync(path.join(rootReal, 'own'));
    fs.symlinkSync(rootReal, path.join(rootReal, 'own', 'back'), 'dir');
    expect(() => confinePath(root, path.join(root, 'own', 'back', 'x'))).toThrow(
      /is a symlink below .* does not resolve to a strict descendant of/,
    );
  });

  it('takes every real path with fs.realpathSync.native: a `..` after a symlink in the existing part is resolved by the kernel through the link, where the JavaScript realpathSync collapses it in the string first and reads a path that does not exist', () => {
    // alias (in the real root's grandparent, a prefix that neither equals nor lies under the real root, so the link that
    // is the root's own last component is admitted) -> root2; the candidate climbs out of the alias with `..` and comes back
    // down by the root's real name. The kernel reads <grandparent>/alias/.. as the real root's parent, so the path exists and
    // resolves under the root; a string-level collapse reads <grandparent>/<root name>, which does not exist.
    const hex = crypto.randomBytes(4).toString('hex');
    const deep = tmp('cfq-deep-');
    const root2 = path.join(deep, `root-${hex}`);
    fs.mkdirSync(root2);
    const rootReal = fs.realpathSync.native(root2);
    const aliasRoot = path.join(path.dirname(path.dirname(rootReal)), `cfq-alias2-${hex}`);
    fs.symlinkSync(rootReal, aliasRoot, 'dir');
    made.push(aliasRoot);
    const climbBack = [aliasRoot, '..', path.basename(rootReal), 'fresh2', 'y.plan.json'].join(
      path.sep,
    );
    expect(confinePath(aliasRoot, climbBack, '.plan.json')).toBe(
      path.join(rootReal, 'fresh2', 'y.plan.json'),
    );
    expect(fs.existsSync(path.join(path.dirname(aliasRoot), path.basename(rootReal)))).toBe(false);
    expect(fs.existsSync(path.join(rootReal, 'fresh2'))).toBe(false);
  });

  it('with a suffix, runs the suffix test first and refuses a bare suffix with no stem too, with the suffix text whatever else is wrong with the path', () => {
    expect(() => confinePath(root, path.join(root, 'plan.json'), '.plan.json')).toThrow(
      /does not end in \.plan\.json/,
    );
    expect(() => confinePath(root, path.join(root, '.plan.json'), '.plan.json')).toThrow(
      /does not end in \.plan\.json with a stem before it/,
    );
    // the suffix test comes before the relative test and before the walk: a relative, outside or symlinked candidate with a bad name draws the suffix text
    const outside = tmp('cfq-outside3-');
    expect(() => confinePath(root, 'relative.json', '.plan.json')).toThrow(
      /does not end in \.plan\.json/,
    );
    expect(() => confinePath(root, path.join(outside, 'x.json'), '.plan.json')).toThrow(
      /does not end in \.plan\.json/,
    );
    expect(() => confinePath(root, path.join(root, 'link', 'x.json'), '.plan.json')).toThrow(
      /does not end in \.plan\.json/,
    );
  });

  it('refuses a relative candidate with the confinement text and never guesses a base', () => {
    expect(() => confinePath(root, 'inputs')).toThrow(
      /is a relative path and does not resolve to a strict descendant of/,
    );
    expect(() => confinePath(root, ['inputs', 'x.plan.json'].join(path.sep), '.plan.json')).toThrow(
      /is a relative path and does not resolve to a strict descendant of/,
    ); // the suffix is satisfied; the relative test is next
    expect(fs.existsSync(path.join(process.cwd(), 'inputs'))).toBe(false); // nothing resolved against the current directory, nothing created
  });

  it('refuses a missing tail that holds a .. or . component instead of rejoining it', () => {
    // built by join on the separator, never path.join, which would collapse the `..` before confinePath saw it
    const climbing = [root, 'missing', '..', '..', 'outside'].join(path.sep);
    expect(() => confinePath(root, climbing)).toThrow(
      /missing tail .* holds a \.\. or \. component/,
    );
    expect(() => confinePath(root, [root, 'missing', '.', 'inputs'].join(path.sep))).toThrow(
      /missing tail .* holds a \.\. or \. component/,
    );
    expect(fs.existsSync(path.join(root, 'missing'))).toBe(false); // nothing created, nothing climbed
    // a `..` or `.` inside the existing part is the kernel's to resolve, and is: <root>/inputs/. resolves to <root>/inputs
    expect(confinePath(root, [root, 'inputs', '.'].join(path.sep))).toBe(
      path.join(fs.realpathSync.native(root), 'inputs'),
    );
  });

  it('does no normalization of the string before the walk: <root>/link/../x is judged through the link, not read as <root>/x', () => {
    const outside = tmp('cfq-outside2-');
    fs.symlinkSync(outside, path.join(root, 'link2'), 'dir');
    const throughLink = [root, 'link2', '..', 'x'].join(path.sep); // path.resolve() or path.normalize() would read this as <root>/x, a descendant
    expect(() => confinePath(root, throughLink)).toThrow(
      /does not resolve to a strict descendant of/,
    );
    expect(fs.existsSync(path.join(path.dirname(outside), 'x'))).toBe(false);
  });
});

describe('@cfq/cli/paths', () => {
  it('is a package.json exports entry that loads confinePath and PlanPathError alone, with no AWS SDK module in require.cache', () => {
    expect(pkg.exports['./paths']).toBe('./lib/paths.js');
    const lib = path.join(__dirname, '..', 'lib', 'paths.js');
    expect(fs.existsSync(lib)).toBe(true); // built by `yarn workspace @cfq/cli build` before this run
    // A fresh process, so jest's module registry plays no part: Node resolves a package's own name from inside it through the exports map (self-reference), the same resolution a sibling package uses.
    const script =
      "const m = require('@cfq/cli/paths'); const sdk = Object.keys(require.cache).filter((k) => k.includes('@aws-sdk')); process.stdout.write(JSON.stringify({ names: Object.keys(m).sort(), sdk, isClass: typeof m.PlanPathError === 'function' && new m.PlanPathError('x').name === 'PlanPathError' }));";
    const r = spawnSync(process.execPath, ['-e', script], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
    });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      names: ['PlanPathError', 'confinePath'],
      sdk: [],
      isClass: true,
    });
  });
});
