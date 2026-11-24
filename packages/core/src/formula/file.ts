// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';

/**
 * A URL-safe slug of a display name: lowercase, `&` and the `&amp;` entity spelled `and`, every other run of characters
 * outside [a-z0-9] collapsed to one dash, no leading or trailing dash, at most `maxLength` characters with a dash the cut leaves at
 * the end trimmed; idempotent; 'x' when nothing is left.
 *
 * This is the one slug of the package: formula file names (FormulaFile.slug), sheet ids and scope filter ids all use it. The
 * widgets package's golden files pin the file-name rules, and every derived visual, field and scope id hashes the sheet id, so
 * a change here renames uploaded formula files and re-ids every derived element on a sheet whose name it affects.
 */
export function slug(name: string, maxLength: number = 40): string {
  return (
    name
      .toLowerCase()
      .replace(/&amp;|&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, maxLength)
      .replace(/-+$/, '') || 'x'
  );
}

/** The member path a cycle error names: `body.a[0]["a key"]`. */
function memberPath(at: string, key: string, isIndex: boolean): string {
  if (isIndex) return `${at}[${key}]`;
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${at}.${key}` : `${at}[${JSON.stringify(key)}]`;
}

/**
 * The compact JSON text of `value`, written here and not by JSON.stringify's own object walk, because an
 * engine puts integer-like keys ('10', '9') first in numeric order whatever order they were inserted in,
 * and the text has to follow the documented rule instead: object keys in UTF-16 code-unit order at every
 * depth, array elements in their order. Scalars and everything JSON.stringify does with a value on its own
 * (undefined, a function or a symbol drops a member and reads null in an array, a non-finite number reads
 * null, a boxed primitive unwraps) go through JSON.stringify, and a value with a toJSON is replaced by its
 * result first, as JSON.stringify does, so a Date or a class instance renders the same way. A key named
 * `__proto__` is an ordinary entry. A cycle throws a TypeError naming the member where it closes.
 */
function render(
  value: unknown,
  key: string,
  at: string,
  ancestors: Set<object>,
): string | undefined {
  let v = value;
  if (v !== null && typeof v === 'object') {
    const toJSON = (v as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') {
      v = toJSON.call(v, key);
    }
  }
  if (v === null || typeof v !== 'object') {
    return JSON.stringify(v);
  }
  if (v instanceof Number || v instanceof String || v instanceof Boolean) {
    return JSON.stringify(v);
  }
  if (ancestors.has(v)) {
    throw new TypeError(`FormulaFile.serialize: the body holds a cycle at ${at}`);
  }
  ancestors.add(v);
  try {
    if (Array.isArray(v)) {
      // By index, as JSON.stringify reads an array: Array.prototype.map skips a hole, and join would write it as
      // an empty string, which is not JSON. A hole reads undefined here and so reads null.
      const items: string[] = [];
      for (let i = 0; i < v.length; i++) {
        items.push(render(v[i], String(i), memberPath(at, String(i), true), ancestors) ?? 'null');
      }
      return `[${items.join(',')}]`;
    }
    const members: string[] = [];
    for (const name of Object.keys(v).sort()) {
      const text = render(
        (v as Record<string, unknown>)[name],
        name,
        memberPath(at, name, false),
        ancestors,
      );
      if (text !== undefined) {
        members.push(`${JSON.stringify(name)}:${text}`);
      }
    }
    return `{${members.join(',')}}`;
  } finally {
    ancestors.delete(v);
  }
}

/**
 * The one implementation of the formula file name. `@cfq/widgets` (FormulaJson.slug / serialize /
 * fileName, FORMULA_FILE_RE) and `@cfq/cdk` (StaticAssets.addFormulaJson) import it and keep no copy,
 * so the name the dashboard embeds, the object the asset step uploads and the file the widget
 * fetches cannot diverge.
 */
export class FormulaFile {
  /**
   * `<slug>-<12 hex>.json` as a regular-expression source string: ASCII classes only, anchored
   * (jsii has no RegExp type). Consumers build `new RegExp(FormulaFile.PATTERN)`, and the same
   * source compiles in Python re, Java, .NET and Go regexp.
   */
  public static readonly PATTERN: string = '^[a-z0-9-]+-[0-9a-f]{12}\\.json$';

  /** The longest name part a formula file carries; a longer slug is cut here. */
  public static readonly SLUG_MAX_LENGTH: number = 40;

  /**
   * The name part: lowercase, `&` and `&amp;` spelled `and`, every other run of characters outside [a-z0-9]
   * folded to one dash, no leading or trailing dash, at most SLUG_MAX_LENGTH characters with a dash
   * the cut leaves at the end trimmed; idempotent; 'x' when nothing is left, so fileName() always
   * matches PATTERN. The same rules are pinned by the widgets package's golden files, so a change
   * here is a change there.
   */
  public static slug(name: string): string {
    return slug(name, FormulaFile.SLUG_MAX_LENGTH);
  }

  /**
   * The canonical JSON the hash is taken over: compact, object keys sorted by UTF-16 code unit at
   * every depth (array elements keep their order), every character above U+007F written as a
   * lowercase backslash-u escape of four hex digits (one per UTF-16 code unit), which is the byte
   * form an ASCII-only JSON writer produces, so the hash and the file on disk agree across tools.
   * Every character outside space to tilde is escaped, U+007F included.
   * The text is written by this function and not left to the engine, so integer-like keys ('10',
   * '9') follow the same code-unit order as every other key. For a body whose numbers are integers,
   * or values that parse and print with the same spelling in both runtimes, Python's
   * `json.dumps(body, sort_keys=True, separators=(',', ':'))` writes the same bytes: keep its default
   * `ensure_ascii=True`, because `ensure_ascii=False` writes the characters themselves and hashes
   * other bytes. The bytes differ in these cases, and a Python tool that has to name the same file
   * keeps its bodies out of them: a number whose shortest spelling uses an exponent or a fraction
   * (JS writes 1e-7 and 0.00001, Python 1e-07 and 1e-05); a Python float with an integral value
   * (Python writes 2.0, JS writes 2); NaN and Infinity (JS writes null, Python writes NaN and
   * Infinity unless allow_nan is false); and any Python-native value JSON has no spelling for.
   * Python sorts keys by code point where this sorts by UTF-16 code unit, so the key order differs
   * between a key with a character above U+FFFF and a key with a character from U+E000 to U+FFFF.
   * A hole in an array and an undefined element are written null, a value with a toJSON is
   * written through its result, and an object member whose value is undefined, a function or a
   * symbol is left out, as JSON.stringify does.
   * Sorting makes the name independent of member order: a struct that crosses jsii to another
   * language and comes back is rebuilt in the assembly's member order, and still names the same
   * file. A cycle in the body throws a TypeError naming the member where it closes. (The escape is
   * not spelled here: javac reads it in a comment too.)
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public static serialize(body: { [key: string]: any }): string {
    return (render(body, '', 'body', new Set()) ?? 'null').replace(
      /[^\x00-\x7e]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
  }

  /**
   * `<slug>-<first 12 hex of sha256(serialize(body))>.json`; fileName(x, b) === fileName(slug(x),
   * b). Named fileName, not name: a static `name` is TS2699 under jsii's ES2020 target.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public static fileName(name: string, body: { [key: string]: any }): string {
    const hash = createHash('sha256')
      .update(FormulaFile.serialize(body))
      .digest('hex')
      .slice(0, 12);
    return `${FormulaFile.slug(name)}-${hash}.json`;
  }

  private constructor() {}
}
