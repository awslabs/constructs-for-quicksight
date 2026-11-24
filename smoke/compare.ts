// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

// Usage: yarn workspace @cfq/smoke run compare -- [--expect-five] out/<lang>/definition.json ...
// Each output is compared with expected/definition.json; --expect-five also demands exactly five outputs.
// Relative paths are resolved against this directory (smoke/), so the command reads the same files whatever
// the working directory of the caller is.

type JsonObject = { [key: string]: unknown };

/** The smoke directory: the one place expected/ and out/ are read from. */
export const SMOKE_DIR = __dirname;

/** The committed golden every output is compared with. */
export const EXPECTED_PATH = join(SMOKE_DIR, 'expected', 'definition.json');

/** A path as given, or a relative path placed under the smoke directory. */
export function resolveSmokePath(p: string): string {
  return isAbsolute(p) ? p : resolve(SMOKE_DIR, p);
}

/**
 * Deep-sorts object keys by UTF-16 code unit (JavaScript's default sort, the canonical order;
 * no locale); arrays keep their order. JSON numbers are already normalized by JSON.parse.
 */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: JsonObject = {};
    for (const k of Object.keys(value as JsonObject).sort()) {
      define(out, k, sortKeys((value as JsonObject)[k]));
    }
    return out;
  }
  return value;
}

/** Sets an own data property, so a key such as `__proto__` is a key and not the prototype. */
function define(target: JsonObject, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function canonicalize(value: unknown): string {
  return JSON.stringify(sortKeys(value), null, 2);
}

/**
 * JSON pointer (RFC 6901) of the first difference, or undefined when equal.
 * null and absent differ; 1 and "1" differ.
 */
export function firstDifference(a: unknown, b: unknown, pointer = ''): string | undefined {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return pointer || '/';
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (i >= a.length || i >= b.length) return `${pointer}/${i}`;
      const d = firstDifference(a[i], b[i], `${pointer}/${i}`);
      if (d !== undefined) return d;
    }
    return undefined;
  }
  const aObj = a !== null && typeof a === 'object';
  const bObj = b !== null && typeof b === 'object';
  if (aObj || bObj) {
    if (!aObj || !bObj) return pointer || '/';
    const ao = a as JsonObject;
    const bo = b as JsonObject;
    const keys = [...new Set([...Object.keys(ao), ...Object.keys(bo)])].sort();
    for (const k of keys) {
      const escaped = k.replace(/~/g, '~0').replace(/\//g, '~1');
      if (!Object.hasOwn(ao, k) || !Object.hasOwn(bo, k)) return `${pointer}/${escaped}`;
      const d = firstDifference(ao[k], bo[k], `${pointer}/${escaped}`);
      if (d !== undefined) return d;
    }
    return undefined;
  }
  return a === b ? undefined : pointer || '/';
}

/**
 * Every `\uXXXX` escape in a JSON text whose code unit is above U+007F, in text order. An escape is one that the
 * JSON grammar reads as an escape: its backslash is preceded by an even number of backslashes (zero included); a
 * backslash that is itself escaped (`\\u00e9` is the text backslash, u, 0, 0, e, 9) does not count. ASCII escapes
 * (`A`) are legal spellings of plain characters and are not reported. This is the wire-form rule over the
 * bytes: a parsed compare reads an escape and the raw character as one value, so only the text can tell an
 * escaping writer from one that emits raw UTF-8. Keys and values alike, since the scan is over the whole text.
 */
export function escapedNonAscii(text: string): string[] {
  const out: string[] = [];
  const re = /(\\+)u([0-9a-fA-F]{4})/g;
  for (const m of text.matchAll(re)) {
    const backslashes = m[1].length;
    if (backslashes % 2 === 0) continue; // an even run: the last backslash is escaped, `u` is plain text
    if (parseInt(m[2], 16) > 0x7f) out.push(`\\u${m[2]}`);
  }
  return out;
}

export interface CompareOptions {
  /** When set, the number of input files must equal this. The CI run passes 5. */
  readonly expectCount?: number;
}

export function compareFiles(
  paths: string[],
  expectedPath: string,
  options: CompareOptions = {},
): void {
  if (paths.length === 0) {
    throw new Error('no output files given; name at least one out/<lang>/definition.json');
  }
  if (options.expectCount !== undefined && paths.length !== options.expectCount) {
    throw new Error(
      `expected ${options.expectCount} outputs, got ${paths.length}: ${paths.join(', ')}`,
    );
  }
  if (!existsSync(expectedPath)) {
    throw new Error(`${expectedPath}: missing (the golden is written by the seed-golden script)`);
  }
  const expected = JSON.parse(readFileSync(expectedPath, 'utf8'));
  for (const p of paths) {
    if (!existsSync(p)) throw new Error(`${p}: missing`);
    const text = readFileSync(p, 'utf8');
    const actual = JSON.parse(text);
    const d = firstDifference(sortKeys(actual), sortKeys(expected));
    if (d !== undefined) throw new Error(`${p} differs from expected at ${d}`);
    const escapes = escapedNonAscii(text);
    if (escapes.length > 0) {
      throw new Error(
        `${p} writes a non-ASCII character as the escape ${escapes[0]} (${escapes.length} in the file); every writer emits raw UTF-8`,
      );
    }
  }
}

export interface CliArgs {
  readonly files: string[];
  readonly expectCount?: number;
}

/**
 * The CLI's arguments: `--expect-five` is the one flag; any other `--` word is refused by name, and an empty file
 * list is refused, so a mistyped flag (`--expect=5`) or a forgotten argument never reads as a passing compare.
 * A bare `--` ends the options, as in the usage line above: yarn classic strips it before the script sees it, a
 * caller that runs tsx directly passes it through, and both read the same files. Every word after it is a file.
 * Relative paths are resolved against the smoke directory.
 */
export function parseArgs(args: string[]): CliArgs {
  let expectCount: number | undefined;
  let optionsEnded = false;
  const files: string[] = [];
  for (const a of args) {
    if (!optionsEnded && a === '--') {
      optionsEnded = true;
    } else if (!optionsEnded && a === '--expect-five') {
      expectCount = 5;
    } else if (!optionsEnded && a.startsWith('--')) {
      throw new Error(`unknown flag ${a}; the one flag is --expect-five`);
    } else {
      files.push(resolveSmokePath(a));
    }
  }
  if (files.length === 0) {
    throw new Error('no output files given; name at least one out/<lang>/definition.json');
  }
  return { files, expectCount };
}

if (require.main === module) {
  try {
    const { files, expectCount } = parseArgs(process.argv.slice(2));
    compareFiles(files, EXPECTED_PATH, { expectCount });
    console.log(`smoke compare: ${files.length} outputs match ${EXPECTED_PATH}`);
  } catch (e) {
    console.error(`smoke compare: ${(e as Error).message}`);
    process.exit(1);
  }
}
