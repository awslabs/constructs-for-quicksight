// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { pointer } from './pointer';

/** Depth-first walk of a definition tree, visiting every value with its pointer. */
export function walk(
  node: unknown,
  visit: (value: unknown, path: string, key: string | number | undefined) => void,
  path = '',
  key?: string | number,
): void {
  visit(node, path, key);
  if (Array.isArray(node)) {
    node.forEach((v, i) => walk(v, visit, path + pointer(i), i));
  } else if (node !== null && typeof node === 'object') {
    for (const [k, v] of Object.entries(node as { [key: string]: unknown })) {
      walk(v, visit, path + pointer(k), k);
    }
  }
}

/** Every value stored under `key` anywhere in the tree, with its pointer. */
export function findKey(node: unknown, key: string): Array<{ value: unknown; path: string }> {
  const out: Array<{ value: unknown; path: string }> = [];
  walk(node, (value, path, k) => {
    if (k === key) out.push({ value, path });
  });
  return out;
}

/** Count of a key anywhere in the tree, letter case ignored. The census an examined-count check compares against. */
export function keyCount(node: unknown, key: string): number {
  let n = 0;
  const wanted = key.toLowerCase();
  walk(node, (_v, _p, k) => {
    if (typeof k === 'string' && k.toLowerCase() === wanted) n += 1;
  });
  return n;
}
