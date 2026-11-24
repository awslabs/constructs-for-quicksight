// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * How a finding quotes a definition value: at most 200 characters, ending in an ellipsis when cut, and never a value under a
 * `Credentials` key or below one, which is replaced by `<redacted>`. The redaction holds whether the path or the value
 * reaches the credentials: a path through a `Credentials` segment redacts the whole value, and a value that is an object
 * (or an array) holding a `Credentials` member at any depth prints `<redacted>` in that member's place.
 */
export const QUOTE_LIMIT = 200;

export function underCredentials(path: string): boolean {
  return path.split('/').includes('Credentials');
}

/** The replacer that keeps a `Credentials` member (the API's spelling) out of the quoted JSON of a parent object. */
function redactCredentials(key: string, member: unknown): unknown {
  return key === 'Credentials' ? '<redacted>' : member;
}

/** A `"Credentials": <string or object up to three levels deep>` member written out inside free text. */
const EMBEDDED_CREDENTIALS =
  /"Credentials"\s*:\s*(?:"(?:[^"\\]|\\.)*"|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})/g;

export function quoted(value: unknown, path: string): string {
  if (underCredentials(path)) return '<redacted>';
  const text =
    typeof value === 'string'
      ? value.replace(EMBEDDED_CREDENTIALS, '"Credentials":"<redacted>"')
      : (JSON.stringify(value, redactCredentials) ?? String(value));
  if (text.length <= QUOTE_LIMIT) return text;
  // The cut leaves room for the ellipsis and never falls between the halves of a surrogate pair, so the quote stays
  // well-formed UTF-16 (a lone surrogate is escaped by JSON.stringify and refused by some consumers).
  let end = QUOTE_LIMIT - 3;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end) + '...';
}
