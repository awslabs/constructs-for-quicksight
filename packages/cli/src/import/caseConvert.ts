// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Members whose JSON keys are user-chosen ids, not property names (API reference:
 * DescribeDataSet / UpdateDataSet response and request syntax, UpdateTopic). Their
 * keys stay verbatim; their values are converted.
 */
export const MAP_MEMBERS: ReadonlySet<string> = new Set([
  'PhysicalTableMap',
  'LogicalTableMap',
  'FieldFolders',
  'SourceTableMap',
  'DestinationTableMap',
  'TransformStepMap',
  'TableMap',
  'TypeParameters',
  'AggregationFunctionParameters',
]);

/** PascalCase API member -> camelCase struct member; a leading acronym is lowered as a block. */
export function camelCase(name: string): string {
  if (name.length === 0) return name;
  const m = /^([A-Z]+)(?=[A-Z][a-z0-9]|$|[0-9])/.exec(name);
  if (m && m[1].length > 1) {
    return name.slice(0, m[1].length).toLowerCase() + name.slice(m[1].length);
  }
  return name.charAt(0).toLowerCase() + name.slice(1);
}

export function apiToStruct(value: unknown): unknown {
  return convert(value, false);
}

function convert(value: unknown, keysAreIds: boolean): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => convert(v, false));
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const key = keysAreIds ? k : camelCase(k);
      // own data property, so a key such as `__proto__` is a key and not the prototype
      Object.defineProperty(out, key, {
        value: convert(v, !keysAreIds && MAP_MEMBERS.has(k)),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}
