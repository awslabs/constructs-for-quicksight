// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

export interface CanonicalOptions {
  /** JSON pointer globs to drop before comparing; `*` matches exactly one segment. */
  readonly ignore?: string[];
}

type JsonObject = { [key: string]: unknown };

// Any partition: the port renders arn:<partition>:quicksight:... with the app's partition (default aws).
const QS_ARN = /arn:[a-z-]+:quicksight:[a-z0-9-]+:[0-9]{12}:/g;

/** Stands in for an array element removed by an ignore glob, so positions are kept and an ignored element is not an empty array. */
export const IGNORED_MARKER = '<ignored>';

function ignored(pointer: string, globs: string[]): boolean {
  const segs = pointer.split('/').slice(1);
  return globs.some((g) => {
    const gs = g.split('/').slice(1);
    return gs.length === segs.length && gs.every((s, i) => s === '*' || s === segs[i]);
  });
}

function walk(value: unknown, pointer: string, globs: string[]): unknown {
  if (Array.isArray(value)) {
    return value.map((v, i) =>
      ignored(`${pointer}/${i}`, globs) ? IGNORED_MARKER : walk(v, `${pointer}/${i}`, globs),
    );
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as JsonObject;
    const out: JsonObject = {};
    for (const k of Object.keys(obj).sort()) {
      const p = `${pointer}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`;
      if (ignored(p, globs)) continue;
      out[k] = walk(obj[k], p, globs);
    }
    return out;
  }
  if (typeof value === 'string') return value.replace(QS_ARN, 'arn:*:quicksight:*:*:');
  return value;
}

/** Sorted keys (UTF-16 code-unit order, JavaScript's default sort, the canonical order); CloudFormation intrinsics kept as structure (never normalized); QuickSight ARN partition, region and account masked; ignored object members removed and ignored array elements replaced by a marker. Nulls and numbers untouched. */
export function canonicalizeDefinition(value: unknown, options: CanonicalOptions = {}): unknown {
  return walk(value, '', options.ignore ?? []);
}
