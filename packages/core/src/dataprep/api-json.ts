// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { MEMBER_NAMES } from '../generated/names';

/** API (PascalCase) member name -> camelCase struct member, the inverse of the generated MEMBER_NAMES table. */
const CAMEL_OF: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(MEMBER_NAMES).map(([camel, api]) => [api, camel]),
);

/** Members whose value is a user-keyed map: the keys are ids the author chose and stay as written. */
const USER_KEYED_MEMBERS: ReadonlySet<string> = new Set([
  'LogicalTableMap',
  'PhysicalTableMap',
  'SourceTableMap',
  'TransformStepMap',
  'DestinationTableMap',
  'TableMap',
]);

/** The camelCase member for an API name: the table's entry when it has one as an own property, else the name with its first letter lower-cased. */
function camelOf(key: string): string {
  return Object.prototype.hasOwnProperty.call(CAMEL_OF, key)
    ? CAMEL_OF[key]
    : key.charAt(0).toLowerCase() + key.slice(1);
}

/** An own data property, so a key such as `__proto__` is a key and not the prototype. */
function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Public API JSON (PascalCase members, as CreateDataSet and DescribeDataSet spell them) to the
 * camelCase generated structs: the inverse of toApiJson. `keepKeys` treats the object's own keys as
 * user ids (a LogicalTableMap value passed on its own); a member in USER_KEYED_MEMBERS does the same
 * for its value. A member name the table does not know is lower-cased on its first letter. Internal
 * to src/dataprep/.
 */
export function fromApiJson(value: unknown, keepKeys = false): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => fromApiJson(v));
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (keepKeys) {
      define(out, key, fromApiJson(v));
    } else {
      define(out, camelOf(key), fromApiJson(v, USER_KEYED_MEMBERS.has(key)));
    }
  }
  return out;
}
