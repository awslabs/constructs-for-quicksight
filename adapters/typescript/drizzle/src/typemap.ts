// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { UnmappedColumnTypeError } from '@cfq/adapter-common';
import { QsType } from '@cfq/core';
import type { Column } from 'drizzle-orm';

export const TIME_REASON =
  'QuickSight InputColumn has no time-of-day type, and no measurement record says how a time-only column ' +
  'declared DATETIME ingests, so a time column is refused until one exists; choose its type with overrides';

/** Time-of-day storage types, refused until a measurement record exists. */
const TIME_OF_DAY = new Set(['PgTime', 'MySqlTime']);
/** The 64-bit mysql integer builders, whose unsigned flag makes them BIGINT UNSIGNED. */
const MYSQL_64_BIT = new Set(['MySqlBigInt53', 'MySqlBigInt64']);

const I = QsType.INTEGER;
const D = QsType.DECIMAL;
const S = QsType.STRING;
const B = QsType.BOOLEAN;
const T = QsType.DATETIME;
const J = QsType.JSON;

/** drizzle-orm 0.45 columnType literals with an InputColumn counterpart. Anything else is refused. */
const BY_COLUMN_TYPE: Record<string, QsType> = {
  // PostgreSQL (drizzle-orm/pg-core)
  PgInteger: I,
  PgSmallInt: I,
  PgBigInt53: I,
  PgBigInt64: I,
  PgSerial: I,
  PgSmallSerial: I,
  PgBigSerial53: I,
  PgBigSerial64: I,
  PgNumeric: D,
  PgNumericNumber: D,
  PgNumericBigInt: D,
  PgReal: D,
  PgDoublePrecision: D,
  PgText: S,
  PgVarchar: S,
  PgChar: S,
  PgEnumColumn: S, // enums are string-stored
  PgEnumObjectColumn: S,
  PgUUID: S, // the documented exception: a UUID's canonical text form is unambiguous
  PgBoolean: B,
  PgTimestamp: T,
  PgTimestampString: T,
  PgDate: T,
  PgDateString: T,
  // PgTime has no entry: a time-of-day storage type is refused (TIME_OF_DAY)
  PgJson: J,
  PgJsonb: J,
  // MySQL (drizzle-orm/mysql-core)
  MySqlTinyInt: I,
  MySqlSmallInt: I,
  MySqlMediumInt: I,
  MySqlInt: I,
  MySqlBigInt53: I, // the two bigints map only with the unsigned flag read as false
  MySqlBigInt64: I, // MySqlSerial is refused
  MySqlYear: I,
  MySqlDecimal: D,
  MySqlDecimalNumber: D,
  MySqlDecimalBigInt: D,
  MySqlFloat: D,
  MySqlDouble: D,
  MySqlReal: D,
  MySqlText: S,
  MySqlVarChar: S,
  MySqlChar: S,
  MySqlEnumColumn: S,
  MySqlEnumObjectColumn: S,
  MySqlBoolean: B,
  MySqlDate: T,
  MySqlDateString: T,
  MySqlDateTime: T,
  MySqlDateTimeString: T,
  MySqlTimestamp: T,
  MySqlTimestampString: T,
  // MySqlTime has no entry: refused (TIME_OF_DAY)
  MySqlJson: J,
  // SQLite (drizzle-orm/sqlite-core)
  SQLiteInteger: I,
  SQLiteReal: D,
  SQLiteNumeric: D,
  SQLiteNumericNumber: D,
  SQLiteNumericBigInt: D,
  SQLiteText: S,
  // The two integer-backed classes are the README's stated exception: the stored INTEGER (0/1; epoch
  // seconds or milliseconds) is declared BOOLEAN / DATETIME for QuickSight, and SQLiteTimestamp covers
  // both the timestamp and the timestamp_ms mode with one declaration.
  SQLiteBoolean: B,
  SQLiteTimestamp: T,
};

/**
 * The public members of a drizzle column that the adapter reads. The pg, mysql and sqlite column
 * classes each declare their own copy of the base class's protected `config`, so a dialect column
 * is assignable to this structural view but not to `Column` itself.
 */
export type ColumnFacts = Pick<Column, 'name' | 'notNull' | 'primary' | 'columnType' | 'dataType'>;

/**
 * The installed drizzle-orm version, for the refusal that names it. drizzle-orm exports no
 * `./package.json` subpath, so the file is read beside the resolved entry point; 'unknown' when that
 * fails (the refusal still stands).
 */
export function installedDrizzleVersion(): string {
  try {
    const localRequire = createRequire(__filename);
    let dir = dirname(localRequire.resolve('drizzle-orm'));
    for (let depth = 0; depth < 4; depth++) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
          name?: unknown;
          version?: unknown;
        };
        if (pkg.name === 'drizzle-orm' && typeof pkg.version === 'string') return pkg.version;
      } catch {
        // no package.json at this level; walk up
      }
      dir = dirname(dir);
    }
  } catch {
    // drizzle-orm not resolvable from here
  }
  return 'unknown';
}

/**
 * The unsigned flag of a 64-bit mysql integer column, read as a real boolean or not at all.
 *
 * drizzle-orm 0.45 keeps the flag in the column's runtime `config` (`this.config.unsigned`, set by
 * the bigint builders) and declares no public `unsigned` member; a release that declares the public
 * field is read there first. A column that carries the flag in neither place is refused by the
 * caller: the flag decides between INTEGER and a refusal, so it is never assumed false.
 */
export function unsignedFlag(column: ColumnFacts): boolean | undefined {
  const pub = (column as unknown as { unsigned?: unknown }).unsigned;
  if (typeof pub === 'boolean') return pub;
  const cfg = (column as unknown as { config?: { unsigned?: unknown } }).config?.unsigned;
  if (typeof cfg === 'boolean') return cfg;
  return undefined;
}

export function qsTypeForColumn(table: string, column: ColumnFacts): QsType {
  // The mysql integer builders record their unsigned option in the column's runtime config; it is
  // part of the storage type, never DDL text. The source type names columnType and dataType, since
  // dataType alone is ambiguous, and the flag when it is set.
  const unsigned = unsignedFlag(column);
  const ormType = `${column.columnType} (dataType ${column.dataType}${unsigned === true ? ', unsigned' : ''})`;
  if (TIME_OF_DAY.has(column.columnType)) {
    throw new UnmappedColumnTypeError(table, column.name, ormType); // TIME_REASON
  }
  if (column.columnType === 'MySqlSerial') {
    // BIGINT UNSIGNED overflows the signed 64-bit INTEGER
    throw new UnmappedColumnTypeError(table, column.name, ormType);
  }
  if (MYSQL_64_BIT.has(column.columnType)) {
    if (unsigned === undefined) {
      // Neither the public field nor the runtime config carries a boolean: the adapter cannot tell
      // BIGINT from BIGINT UNSIGNED, and a silent INTEGER would overflow for the unsigned case.
      throw new UnmappedColumnTypeError(
        table,
        column.name,
        `${ormType}; the installed drizzle-orm ${installedDrizzleVersion()} exposes no boolean unsigned flag ` +
          'on this column (neither a public unsigned member nor config.unsigned), so the adapter cannot ' +
          'tell BIGINT from BIGINT UNSIGNED; choose the type with overrides',
      );
    }
    if (unsigned) {
      // BIGINT UNSIGNED overflows the signed 64-bit INTEGER
      throw new UnmappedColumnTypeError(table, column.name, ormType);
    }
  }
  const mapped = BY_COLUMN_TYPE[column.columnType];
  if (mapped !== undefined) return mapped;
  throw new UnmappedColumnTypeError(table, column.name, ormType);
}
