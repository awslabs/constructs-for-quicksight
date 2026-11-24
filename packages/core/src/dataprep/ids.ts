// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import { StepRefusal } from './refusal';

/** Ids and map keys: 1-64 characters of [0-9a-zA-Z-] (API_LogicalTableSource.html, API_DataPrepConfiguration.html). */
export const ID_PATTERN = /^[0-9a-zA-Z-]+$/;
export const ID_MAX = 64;
/** Aliases: 1-64 characters, any content (API_LogicalTable.html, API_DestinationTable.html). */
export const ALIAS_MAX = 64;

/** A deterministic id for a column or table name: non-id characters become dashes; past 64 chars, 55 chars plus a dash and 8 hex of sha256. */
export function sanitizeId(raw: string): string {
  const dashed = raw.replace(/[^0-9a-zA-Z-]/g, '-');
  if (dashed.length <= ID_MAX) {
    return dashed;
  }
  const tail = createHash('sha256').update(dashed).digest('hex').slice(0, 8);
  return `${dashed.slice(0, 55)}-${tail}`;
}

/** Hex characters of sha256(original name) a derived ColumnId carries when sanitizing changed the name. */
const DERIVED_HASH_LENGTH = 8;

/**
 * The ColumnId a calculated column gets when none is given. A name that already has the id shape is its own id (through
 * `sanitizeId`, which only shortens it past 64 characters). A name that sanitizing would change gets the sanitized stem plus
 * `-<8 hex of sha256 over the ORIGINAL name>`, because `sanitizeId` alone is lossy: `Gross €` and `Gross $` both dash to
 * `Gross--`, and two CJK names of one length both dash to `--`, so two distinct columns would share one id by default. The
 * stem is cut so the whole id stays within 64 characters and drops its trailing dashes; a stem that is nothing but dashes
 * leaves the hash alone as the id.
 */
export function derivedColumnId(name: string): string {
  const dashed = name.replace(/[^0-9a-zA-Z-]/g, '-');
  if (dashed === name) {
    return sanitizeId(name);
  }
  const tail = createHash('sha256').update(name).digest('hex').slice(0, DERIVED_HASH_LENGTH);
  const stem = dashed.slice(0, ID_MAX - DERIVED_HASH_LENGTH - 1).replace(/-+$/, '');
  return stem.length > 0 ? `${stem}-${tail}` : tail;
}

/** A plain data record: an object whose prototype is Object.prototype or none. A class instance (an expression node, say) is not one. */
function isPlainRecord(value: unknown): value is { [key: string]: unknown } {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * A copy of `value` with every plain record and list copied down to its leaves and every member that holds undefined left
 * out, so the copy shares nothing with the caller's input and carries no key `JSON.stringify` would drop in one path and a
 * replay would keep in another. A member is read from its own keys only (`Object.entries`) and written as an own data
 * property, so a key such as `__proto__` stays a key. With `strict`, a member that holds null is left out like one that holds
 * undefined (the API reads a member as absent, never null), and a list entry that holds null or undefined is refused naming its
 * index, because a list has no absent entry to read it as.
 */
function copyMembers(value: unknown, where: string, step: string, strict: boolean): unknown {
  if (value === null) {
    if (strict) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        step,
        where === ''
          ? "'(value)' is null; pass a value"
          : `'${where}' is null; a list entry holds a value, so leave it out`,
      );
    }
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((v, i) => {
      if (strict && v === undefined) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          step,
          `'${where}[${i}]' is undefined; a list entry holds a value, so leave it out`,
        );
      }
      return copyMembers(v, `${where}[${i}]`, step, strict);
    });
  }
  if (isPlainRecord(value)) {
    const out: { [key: string]: unknown } = {};
    for (const [key, member] of Object.entries(value)) {
      if (member === undefined || (strict && member === null)) {
        continue;
      }
      Object.defineProperty(out, key, {
        value: copyMembers(member, where === '' ? key : `${where}.${key}`, step, strict),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

/**
 * The one writer of a step's wire members: a copy of the caller's struct (or list of structs) without a member that holds
 * undefined or null, and a refusal of a list entry that holds undefined or null (CFQ-DATAPREP-005 at `step`). Every step file passes the structs it keeps in its
 * `spec` through it, so the shape a step synthesizes is the shape a replay reads back.
 */
export function shape<T>(members: T, step = 'step'): T {
  return copyMembers(members, '', step, true) as T;
}

/**
 * `shape` without the strict reads: a deep copy of plain records and lists, undefined members left out, nulls and undefined
 * list entries kept as given. It is not a `JSON.stringify` round trip: an undefined list entry stays undefined (JSON writes
 * null), and a value that is no plain record or list (a Date, an expression node) is shared with the input, not serialized.
 */
export function copyOf<T>(value: T): T {
  return copyMembers(value, '', 'step', false) as T;
}

export function assertIdShape(value: string, what: string, step: string): void {
  // A JSON recipe can leave a required member out or hold null there; the absence is a shape refusal, never a TypeError.
  if (typeof value !== 'string') {
    throw new StepRefusal('CFQ-DATAPREP-005', step, `${what} is required and holds no value`);
  }
  if (value.length < 1 || value.length > ID_MAX || !ID_PATTERN.test(value)) {
    throw new StepRefusal(
      'CFQ-DATAPREP-004',
      step,
      `${what} '${value}' must be 1-${ID_MAX} characters of [0-9a-zA-Z-]`,
    );
  }
}

export function assertAlias(value: string, what: string, step: string): void {
  if (typeof value !== 'string') {
    throw new StepRefusal('CFQ-DATAPREP-005', step, `${what} is required and holds no value`);
  }
  if (value.length < 1 || value.length > ALIAS_MAX) {
    throw new StepRefusal(
      'CFQ-DATAPREP-004',
      step,
      `${what} '${value}' must be 1-${ALIAS_MAX} characters`,
    );
  }
}
