// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * JSON spelled the way Python's json.dumps(separators=(",", ":"), ensure_ascii=True) spells it:
 * compact, every character outside printable ASCII as a lowercase four-digit \u escape (an astral
 * character as its surrogate pair), and, where asked, keys sorted at every level. The swimlane
 * encoder uses the sorted form so equal payloads encode identically.
 */

/** Escape every character outside 0x20..0x7e of an already-serialized JSON text. */
export function asciiEscape(json: string): string {
  // JSON.stringify has already escaped every control character below 0x20 as ASCII text, so
  // everything left outside 0x20..0x7e is a character Python's ensure_ascii would escape.
  return json.replace(
    /[^\x20-\x7e]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/**
 * JSON.stringify with object keys sorted at every level. It follows JSON.stringify otherwise: a
 * value's toJSON() is called with its key and its result is what gets written; undefined,
 * function and symbol members are dropped from objects and written as null inside arrays. A
 * top-level value with no JSON form (undefined, a function, a symbol, a toJSON() returning one)
 * is refused rather than returned as the undefined JSON.stringify returns.
 */
export function stableStringify(value: unknown): string {
  const text = stringify(value, '');
  if (text === undefined) {
    throw new Error(
      'stableStringify: the value has no JSON form (undefined, a function or a symbol)',
    );
  }
  return text;
}

function stringify(input: unknown, key: string): string | undefined {
  let value = input;
  if (value !== null && typeof value === 'object') {
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') value = toJSON.call(value, key) as unknown;
  }
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return (
      '[' + value.map((item, index) => stringify(item, String(index)) ?? 'null').join(',') + ']'
    );
  }
  const record = value as { [key: string]: unknown };
  const members: string[] = [];
  for (const name of Object.keys(record).sort()) {
    const text = stringify(record[name], name);
    if (text !== undefined) members.push(JSON.stringify(name) + ':' + text);
  }
  return '{' + members.join(',') + '}';
}

/** Compact ASCII-only JSON; with sortKeys, also key-sorted. */
export function asciiJson(value: unknown, sortKeys = false): string {
  return asciiEscape(sortKeys ? stableStringify(value) : JSON.stringify(value));
}
