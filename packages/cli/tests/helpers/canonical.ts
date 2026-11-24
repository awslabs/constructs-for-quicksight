// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** Sorted-key JSON with undefined members dropped, so two definitions compare by content. */
export function canonical(value: unknown): string {
  return JSON.stringify(
    value,
    (_k, v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const record = v as Record<string, unknown>;
        return Object.fromEntries(
          Object.keys(record)
            .sort()
            .filter((k) => record[k] !== undefined)
            .map((k) => [k, record[k]]),
        );
      }
      return v;
    },
    2,
  );
}
