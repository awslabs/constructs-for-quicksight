// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** RFC 6901 JSON pointer helpers. A finding's `path` is one of these into the resource's definition body. */
export function pointer(...segments: Array<string | number>): string {
  return segments.map((s) => '/' + String(s).replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}

const ARRAY_INDEX = /^(0|[1-9]\d*)$/;

/**
 * The value a pointer names, or undefined when it names nothing: a pointer other than `''` must start with `/`, an array
 * index is canonical decimal digits, and an object is read at its own members only.
 */
export function resolvePointer(root: unknown, ptr: string): unknown {
  if (ptr === '') return root;
  if (!ptr.startsWith('/')) return undefined;
  let node: unknown = root;
  for (const raw of ptr.split('/').slice(1)) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (node === null || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) {
      if (!ARRAY_INDEX.test(key)) return undefined;
      node = node[Number(key)];
    } else {
      if (!Object.prototype.hasOwnProperty.call(node, key)) return undefined;
      node = (node as { [key: string]: unknown })[key];
    }
  }
  return node;
}
