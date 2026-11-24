// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { UnmappedColumnTypeError } from '@cfq/adapter-common';
import { QsType } from '@cfq/core';
import type * as DMMF from '@prisma/dmmf';
import { ddlFamily, nativeTypeWords, type DdlFamily } from './ddl';

// The scalar type is the storage type that is mapped; Field.nativeType (@db.*) is DDL text: every
// name is read through the closed table and the algorithm, and the adapter acts on the two
// families a DDL text is read for, each a refusal and never a mapping: @db.Time and @db.Timetz mark
// a time-of-day storage type, @db.UnsignedBigInt an unsigned 64-bit one, each read through its
// name normalized into DDL words by the closed table. @db.Uuid, the third family the algorithm
// classifies, sits on a String scalar and changes nothing, so the adapter takes no action on it.
// The dialect hint is the CALLER's `options.dialect`, threaded through here into the matcher,
// which normalizes it to a closed allowlist; with none, or a value outside the allowlist, a
// `serial` word is refused, the fail-closed side.
const SCALARS: Record<string, QsType> = {
  Int: QsType.INTEGER,
  BigInt: QsType.INTEGER,
  Float: QsType.DECIMAL,
  Decimal: QsType.DECIMAL,
  String: QsType.STRING,
  Boolean: QsType.BOOLEAN,
  DateTime: QsType.DATETIME,
  Json: QsType.JSON,
};

/**
 * The native type's name and the family the algorithm assigns it, when it is one the adapter acts
 * on. The DMMF carries the name (nativeType[0]) apart from its arguments (nativeType[1]); the name
 * goes through the closed table and straight into the algorithm, `ddlFamily(nativeTypeWords(name))`:
 * no DDL text is rebuilt with the arguments only to have the algorithm strip them again, so
 * `@db.Time(6)` is judged on the word `time` and the arguments never reach the matcher. `dialect`
 * is the caller's hint, which judges a first word `serial`: a native type the hint reads as no
 * family (a planted `Serial` under `postgresql`) is returned as undefined here, so the scalar table
 * decides below.
 */
function readNativeType(
  field: DMMF.Field,
  dialect: string | undefined,
): { readonly name: string; readonly family: DdlFamily } | undefined {
  const native = field.nativeType;
  if (!native) return undefined;
  const [name] = native;
  const family = ddlFamily(nativeTypeWords(name), dialect);
  return family === 'time-of-day' || family === 'unsigned-64' ? { name, family } : undefined;
}

/** The ORM type as a reader of the Prisma schema would write it; a native type the adapter acted on is spelled after it. */
export function describe(field: DMMF.Field, dialect: string | undefined): string {
  if (field.kind === 'unsupported') return field.type;
  const native = readNativeType(field, dialect);
  return `${field.type}${field.isList ? '[]' : ''}${native !== undefined ? ` @db.${native.name}` : ''}`;
}

/**
 * `table` is the STORAGE table name (`@@map` when the model has one), the name the refusal spells:
 * the message names what the database calls the table, as the per-column name does, never the
 * model name.
 */
export function qsTypeForField(
  table: string,
  column: string,
  field: DMMF.Field,
  dialect?: string,
): QsType {
  const ormType = describe(field, dialect);
  if (field.isList) throw new UnmappedColumnTypeError(table, column, ormType); // no array input type
  if (field.kind === 'enum') return QsType.STRING; // string-stored enum
  if (field.kind === 'unsupported') throw new UnmappedColumnTypeError(table, column, ormType); // opaque to Prisma too
  const native = readNativeType(field, dialect);
  if (native?.family === 'time-of-day') throw new UnmappedColumnTypeError(table, column, ormType); // no record says how a time-only column ingests
  if (native?.family === 'unsigned-64') throw new UnmappedColumnTypeError(table, column, ormType); // BIGINT UNSIGNED overflows INTEGER
  const mapped = SCALARS[field.type]; // a `serial` word under a non-MySQL hint lands here: the scalar decides
  if (mapped === undefined) throw new UnmappedColumnTypeError(table, column, ormType); // Bytes, or a scalar this adapter has not seen
  return mapped;
}
