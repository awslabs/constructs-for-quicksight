// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { IGNORED_MARKER } from './canonical';

export interface Difference {
  readonly pointer: string;
  readonly oracle: unknown;
  readonly port: unknown;
}

/** Reported for a side that has no value at the pointer, so it is not confused with an explicit null. */
export const MISSING_MARKER = '<missing>';

const esc = (k: string): string => k.replace(/~/g, '~0').replace(/\//g, '~1');

export function allDifferences(
  oracle: unknown,
  port: unknown,
  pointer = '',
  out: Difference[] = [],
): Difference[] {
  if (Array.isArray(oracle) && Array.isArray(port)) {
    const n = Math.max(oracle.length, port.length);
    for (let i = 0; i < n; i++) {
      if (i >= oracle.length || i >= port.length) {
        // An element removed by --ignore on the side that has it is dropped silently, as an ignored member is.
        if ((i < oracle.length ? oracle[i] : port[i]) === IGNORED_MARKER) continue;
        out.push({
          pointer: `${pointer}/${i}`,
          oracle: i < oracle.length ? oracle[i] : MISSING_MARKER,
          port: i < port.length ? port[i] : MISSING_MARKER,
        });
      } else allDifferences(oracle[i], port[i], `${pointer}/${i}`, out);
    }
    return out;
  }
  const oObj = oracle !== null && typeof oracle === 'object' && !Array.isArray(oracle);
  const pObj = port !== null && typeof port === 'object' && !Array.isArray(port);
  if (oObj && pObj) {
    const o = oracle as { [key: string]: unknown };
    const p = port as { [key: string]: unknown };
    for (const k of [...new Set([...Object.keys(o), ...Object.keys(p)])].sort()) {
      if (!(k in o) || !(k in p))
        out.push({
          pointer: `${pointer}/${esc(k)}`,
          oracle: k in o ? o[k] : MISSING_MARKER,
          port: k in p ? p[k] : MISSING_MARKER,
        });
      else allDifferences(o[k], p[k], `${pointer}/${esc(k)}`, out);
    }
    return out;
  }
  if (oracle !== port) out.push({ pointer: pointer || '/', oracle, port });
  return out;
}
