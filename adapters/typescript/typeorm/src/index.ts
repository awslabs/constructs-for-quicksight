// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { canonicalOrder } from '@cfq/adapter-common';
import { type ColumnSchema, type QsType, type TableSchema } from '@cfq/core';
import type { EntityMetadata } from 'typeorm';
import { qsTypeForColumn, storageTypeOf } from './typemap';

export {
  canonicalOrder,
  toJSON,
  UnmappedColumnTypeError,
  type TableSchemaJson,
} from '@cfq/adapter-common';
export { TIME_REASON } from './typemap';

export const PACKAGE_NAME = '@cfq/adapter-typeorm';

export interface TypeOrmAdapterOptions {
  /** Column (database) name to the QsType to use for it; wins over the type map. */
  readonly overrides?: Record<string, QsType>;
}

export function tableSchemaFromTypeOrm(
  metadata: EntityMetadata,
  options: TypeOrmAdapterOptions = {},
): TableSchema {
  // Own properties only: a column named constructor or __proto__ must not read Object.prototype.
  const overrides = new Map(Object.entries(options.overrides ?? {}));
  // A @VirtualColumn (isVirtualProperty) is a property with no column in the table and is dropped.
  // isVirtual is the reverse, a column with no entity property: the foreign-key column
  // TypeORM synthesizes for a @ManyToOne or owning @OneToOne written without a @JoinColumn, every
  // column of a @ManyToMany junction entity and the single-table-inheritance discriminator. Those
  // are columns of the table and stay, as in TypeORM's own table builder, which filters
  // isVirtualProperty alone (typeorm 1.1.2, schema-builder/table/Table.js, Table.create).
  const byName = new Map(
    metadata.columns.filter((c) => !c.isVirtualProperty).map((c) => [c.databaseName, c]),
  );

  // Every unknown key, in UTF-16 code-unit order whatever order the caller gave, before any column is mapped.
  const unknown = canonicalOrder(
    [...overrides.keys()].filter((n) => !byName.has(n)),
    [],
  );
  if (unknown.length > 0) {
    throw new Error(
      `overrides name columns that are not in table "${metadata.tableName}": ${unknown.join(', ')}`,
    );
  }

  // The key is built from the kept columns, so it never names a column the schema does not hold.
  const primaryKey = metadata.primaryColumns
    .map((c) => c.databaseName)
    .filter((name) => byName.has(name));

  // Canonical order: primary key first, in key order, then the rest sorted by name. Columns are
  // visited in that order, so the first refusal is deterministic.
  const ordered = canonicalOrder([...byName.keys()], primaryKey);
  const columns: ColumnSchema[] = ordered.map((name) => {
    const c = byName.get(name)!;
    return {
      name,
      // The storage type is the driver's normalization of the decorator's value.
      qsType: overrides.has(name)
        ? overrides.get(name)!
        : qsTypeForColumn(metadata.tableName, c, storageTypeOf(metadata, c)),
      nullable: c.isNullable,
      // An absent or empty comment is no description.
      ...(c.comment ? { description: c.comment } : {}),
    };
  });

  return {
    name: metadata.tableName,
    columns,
    ...(primaryKey.length > 0 ? { primaryKey } : {}),
    provenance: { adapter: PACKAGE_NAME, source: metadata.tablePath },
  };
}
