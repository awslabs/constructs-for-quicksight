// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { UnmappedColumnTypeError } from '@cfq/adapter-common';
import { QsType } from '@cfq/core';
import type { ColumnType, EntityMetadata } from 'typeorm';
import type { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';

export const TIME_REASON =
  'QuickSight InputColumn has no time-of-day type, and no measurement record says how a time-only ' +
  'column declared DATETIME ingests, so a time column is refused until one exists; choose its ' +
  'type with overrides';

/** Time-of-day storage types; refused because QuickSight has no input type for them. */
const TIME_OF_DAY = new Set(['time', 'timetz', 'time with time zone', 'time without time zone']);

/**
 * Storage types whose name itself declares an unsigned value. SQLite's 'unsigned big int' is an
 * unsigned 64-bit integer, which overflows the signed 64-bit INTEGER, so it is refused whether or
 * not ColumnMetadata.unsigned is set.
 */
const UNSIGNED_BY_NAME = new Set(['unsigned big int']);

/** The 64-bit integer spellings; with ColumnMetadata.unsigned they overflow a signed 64-bit INTEGER. */
const SIXTY_FOUR_BIT = new Set(['bigint', 'int8', 'int64', 'unsigned big int']);

const entries = (names: string[], qs: QsType): Array<[string, QsType]> => names.map((n) => [n, qs]);

/** TypeORM ColumnType strings with an InputColumn counterpart. Anything else is refused. */
const BY_TYPE_STRING = new Map<string, QsType>([
  ...entries(['int', 'int2', 'int4', 'int8', 'int64', 'integer', 'tinyint'], QsType.INTEGER),
  ...entries(['smallint', 'mediumint', 'bigint', 'year'], QsType.INTEGER),
  ...entries(
    ['float', 'float4', 'float8', 'float64', 'double', 'double precision'],
    QsType.DECIMAL,
  ),
  ...entries(
    ['real', 'dec', 'decimal', 'smalldecimal', 'fixed', 'numeric', 'number'],
    QsType.DECIMAL,
  ),
  ...entries(['money', 'smallmoney'], QsType.DECIMAL),
  ...entries(['character varying', 'varying character', 'char varying', 'nvarchar'], QsType.STRING),
  ...entries(
    ['national varchar', 'character', 'native character', 'varchar', 'char'],
    QsType.STRING,
  ),
  ...entries(
    ['nchar', 'national char', 'varchar2', 'nvarchar2', 'alphanum', 'shorttext'],
    QsType.STRING,
  ),
  ...entries(
    ['string', 'text', 'ntext', 'citext', 'tinytext', 'mediumtext', 'longtext'],
    QsType.STRING,
  ),
  ...entries(['clob', 'nclob', 'set'], QsType.STRING),
  // Enums are stored as the enum value's text, a numeric TypeScript enum included.
  ...entries(['enum', 'simple-enum'], QsType.STRING),
  // A UUID's canonical text form is unambiguous, so uuid maps although it is not a text type.
  ...entries(['uuid', 'uniqueidentifier'], QsType.STRING),
  ...entries(['boolean', 'bool'], QsType.BOOLEAN),
  ...entries(['date', 'datetime', 'datetime2', 'datetimeoffset', 'smalldatetime'], QsType.DATETIME),
  ...entries(
    ['seconddate', 'timestamp', 'timestamptz', 'timestamp without time zone'],
    QsType.DATETIME,
  ),
  ...entries(['timestamp with time zone', 'timestamp with local time zone'], QsType.DATETIME),
  // The four time spellings have no entry: they are refused (TIME_OF_DAY).
  ...entries(['json', 'jsonb'], QsType.JSON),
]);

/** The fallback for a metadata built with no connection, where the decorator's constructor is all there is. */
const BY_CONSTRUCTOR = new Map<unknown, QsType>([
  [Boolean, QsType.BOOLEAN],
  [Date, QsType.DATETIME],
  [String, QsType.STRING],
]);

/** The decorator values that declare a boolean column. */
const BOOLEAN_DECLARATIONS = new Set<unknown>([Boolean, 'boolean', 'bool']);

/**
 * Whether the column is declared boolean: ColumnMetadata.type, the decorator's value, is the
 * Boolean constructor (what an untyped `@Column()` on a boolean property carries), 'boolean' or
 * 'bool'. It is decided before storageTypeOf runs, because the drivers do not agree on what a
 * boolean is stored as and the normalized string loses the declaration: postgres gives 'boolean',
 * but mysql normalizes all three to 'tinyint' (MySQL's BOOLEAN is TINYINT(1)) and mssql to 'bit',
 * which BY_TYPE_STRING would read as INTEGER and as a refusal. A 'tinyint' or 'bit' the user
 * wrote is not a declared boolean and does not match here.
 */
export function isBooleanColumn(column: ColumnMetadata): boolean {
  return BOOLEAN_DECLARATIONS.has(column.type);
}

/**
 * The storage type of a column. ColumnMetadata.type is the decorator's value (the reflected
 * constructor for an untyped `@Column()`); the table is built from the driver's normalization of
 * it, and every EntityMetadata carries the DataSource that owns the driver as `connection`. A
 * metadata with no connection (a hand-made object; `connection` is typed as always present, so the
 * optional chain guards that case) falls back to the decorator's value. normalizeType returns ''
 * for a type it has no word for; the decorator's value is kept then too, so a refusal names what
 * the user wrote.
 */
export function storageTypeOf(metadata: EntityMetadata, column: ColumnMetadata): ColumnType {
  const driver = metadata.connection?.driver;
  if (driver === undefined) return column.type;
  const normalized = driver.normalizeType(column);
  return normalized === '' ? column.type : (normalized as ColumnType);
}

/** The ORM type as a string for messages: 'integer', 'integer[]', 'Number', 'bigint (unsigned)'. */
export function describe(column: ColumnMetadata, storage: ColumnType): string {
  const base = typeof storage === 'function' ? storage.name : String(storage);
  return `${base}${column.isArray ? '[]' : ''}${column.unsigned ? ' (unsigned)' : ''}`;
}

export function qsTypeForColumn(
  table: string,
  column: ColumnMetadata,
  storage: ColumnType,
): QsType {
  const ormType = describe(column, storage);
  // QuickSight has no array input type.
  if (column.isArray) throw new UnmappedColumnTypeError(table, column.databaseName, ormType);
  // A declared boolean is decided before the driver's tinyint or bit.
  if (isBooleanColumn(column)) return QsType.BOOLEAN;
  if (typeof storage === 'function') {
    const mapped = BY_CONSTRUCTOR.get(storage);
    if (mapped !== undefined) return mapped;
    // Number: an integer or a decimal, which this adapter does not decide. Reached only when there
    // is no driver to ask; the postgres driver normalizes Number to integer.
    throw new UnmappedColumnTypeError(table, column.databaseName, ormType);
  }
  // TIME_REASON says why.
  if (TIME_OF_DAY.has(storage))
    throw new UnmappedColumnTypeError(table, column.databaseName, ormType);
  if (UNSIGNED_BY_NAME.has(storage))
    throw new UnmappedColumnTypeError(table, column.databaseName, ormType);
  if (column.unsigned && SIXTY_FOUR_BIT.has(storage)) {
    // An unsigned 64-bit value overflows the signed 64-bit INTEGER.
    throw new UnmappedColumnTypeError(table, column.databaseName, ormType);
  }
  const mapped = BY_TYPE_STRING.get(storage);
  if (mapped !== undefined) return mapped;
  throw new UnmappedColumnTypeError(table, column.databaseName, ormType);
}
