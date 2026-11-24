// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { canonicalOrder } from '@cfq/adapter-common';
import { QsType, type ColumnSchema, type TableSchema } from '@cfq/core';
import type * as DMMF from '@prisma/dmmf';
import { qsTypeForField } from './typemap';

export {
  canonicalOrder,
  toJSON,
  UnmappedColumnTypeError,
  type TableSchemaJson,
} from '@cfq/adapter-common';

export const PACKAGE_NAME = '@cfq/adapter-prisma';

/** Prisma's datasource `provider` names, the spelling of the caller-supplied dialect hint. */
export type PrismaDialect =
  'postgresql' | 'mysql' | 'sqlite' | 'sqlserver' | 'cockroachdb' | 'mongodb';

export interface PrismaAdapterOptions {
  /** Column (database) name to the QsType to use for it; wins over the type map. */
  readonly overrides?: Record<string, QsType>;
  /**
   * The datasource's provider, caller-supplied because the DMMF carries no datasource block. It
   * judges a native type whose words the DDL rule reads by dialect, after normalization to a closed
   * allowlist (`serial`: refused under `mysql` and with no hint; the scalar decides under
   * `postgresql`, `sqlite`, `sqlserver` or `cockroachdb`; `mongodb` is outside the allowlist and
   * reads as no hint, harmless because no DDL text reaches it). Omitted, the fail-closed side.
   */
  readonly dialect?: PrismaDialect;
}

export function tableSchemaFromPrisma(
  dmmf: DMMF.Document,
  model: string,
  options: PrismaAdapterOptions = {},
): TableSchema {
  const found = dmmf.datamodel.models.find((m) => m.name === model);
  if (!found) {
    const present = dmmf.datamodel.models.map((m) => m.name).join(', ');
    throw new Error(`model "${model}" is not in the DMMF; models present: ${present}`);
  }
  const tableName = found.dbName ?? found.name;
  // A Map keyed by the exact column name: a plain object read would find Object.prototype members
  // (constructor, toString, __proto__) for a column of that name.
  const overrides = new Map(Object.entries(options.overrides ?? {}));
  const columnName = (f: DMMF.Field): string => f.dbName ?? f.name;
  // Relation fields are not database columns; the foreign-key scalar is its own field.
  const byColumn = new Map(
    found.fields.filter((f) => f.kind !== 'object').map((f) => [columnName(f), f]),
  );

  // The table is spelled by its database name and every unknown key is listed in UTF-16 code-unit
  // order, so the text does not depend on the order the caller gave them, before any column is mapped.
  const unknown = canonicalOrder(
    [...overrides.keys()].filter((n) => !byColumn.has(n)),
    [],
  );
  if (unknown.length > 0) {
    throw new Error(
      `overrides name columns that are not in table "${tableName}": ${unknown.join(', ')}`,
    );
  }

  const dbNameOf = new Map(found.fields.map((f) => [f.name, columnName(f)]));
  const pkFields =
    found.primaryKey?.fields ?? found.fields.filter((f) => f.isId).map((f) => f.name);
  const primaryKey = pkFields.map((n) => dbNameOf.get(n) ?? n);

  // Canonical order: primary key first, in key order, then the rest sorted by name. Columns are
  // visited in that order, so the first refusal is deterministic.
  const ordered = canonicalOrder([...byColumn.keys()], primaryKey);
  const columns: ColumnSchema[] = ordered.map((name) => {
    const f = byColumn.get(name)!;
    return {
      name,
      // The refusal names the STORAGE table (tableName, @@map), as the override text does.
      qsType: overrides.get(name) ?? qsTypeForField(tableName, name, f, options.dialect),
      nullable: !f.isRequired,
      // Absent OR empty is no description; the writer applies the same test.
      ...(f.documentation ? { description: f.documentation } : {}),
    };
  });

  return {
    name: tableName,
    columns,
    ...(primaryKey.length > 0 ? { primaryKey } : {}),
    provenance: {
      adapter: PACKAGE_NAME,
      source: found.schema ? `${found.schema}.${tableName}` : tableName,
    },
  };
}
