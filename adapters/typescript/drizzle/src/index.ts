// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { canonicalOrder } from '@cfq/adapter-common';
import { type ColumnSchema, type QsType, type TableSchema } from '@cfq/core';
import { is, type Table } from 'drizzle-orm';
import { MySqlTable, getTableConfig as mysqlTableConfig } from 'drizzle-orm/mysql-core';
import { PgTable, getTableConfig as pgTableConfig } from 'drizzle-orm/pg-core';
import { SQLiteTable, getTableConfig as sqliteTableConfig } from 'drizzle-orm/sqlite-core';
import { qsTypeForColumn, type ColumnFacts } from './typemap';

export {
  canonicalOrder,
  toJSON,
  UnmappedColumnTypeError,
  type TableSchemaJson,
} from '@cfq/adapter-common';
export { TIME_REASON } from './typemap';

export const PACKAGE_NAME = '@cfq/adapter-drizzle';

export interface DrizzleAdapterOptions {
  /** Column (database) name to the QsType to use for it; wins over the type map. */
  readonly overrides?: Record<string, QsType>;
}

type Dialect = 'pg' | 'mysql' | 'sqlite';

interface TableFacts {
  readonly dialect: Dialect;
  readonly name: string;
  readonly schema?: string;
  readonly columns: readonly ColumnFacts[];
  /** Column names of every primaryKey(...) declared in the table's extra config. */
  readonly compositeKeys: readonly string[][];
}

function inspect(table: Table): TableFacts {
  if (is(table, PgTable)) {
    const c = pgTableConfig(table);
    return {
      dialect: 'pg',
      name: c.name,
      schema: c.schema,
      columns: c.columns,
      compositeKeys: c.primaryKeys.map((k) => k.columns.map((col) => col.name)),
    };
  }
  if (is(table, MySqlTable)) {
    const c = mysqlTableConfig(table);
    return {
      dialect: 'mysql',
      name: c.name,
      schema: c.schema,
      columns: c.columns,
      compositeKeys: c.primaryKeys.map((k) => k.columns.map((col) => col.name)),
    };
  }
  if (is(table, SQLiteTable)) {
    const c = sqliteTableConfig(table);
    return {
      dialect: 'sqlite',
      name: c.name,
      columns: c.columns,
      compositeKeys: c.primaryKeys.map((k) => k.columns.map((col) => col.name)),
    };
  }
  throw new TypeError(
    'tableSchemaFromDrizzle expects a table made by pgTable, mysqlTable or sqliteTable',
  );
}

/**
 * True when the column took its name from the table object's key (a builder called with no name
 * argument). drizzle's `casing` option renames such a column when it builds queries and migrations,
 * and the table object carries only the key, so the adapter cannot know the storage name; the column
 * is refused with the fix named. A drizzle release that does not expose `keyAsName` exposes nothing
 * to read, and the column passes.
 */
function namedByKey(column: ColumnFacts): boolean {
  return (column as unknown as { keyAsName?: unknown }).keyAsName === true;
}

export function tableSchemaFromDrizzle(
  table: Table,
  options: DrizzleAdapterOptions = {},
): TableSchema {
  const facts = inspect(table);
  // Own entries only: a column named `constructor`, `__proto__` or `toString` must not read a member
  // of Object.prototype as its override, and must reach the type map (its refusals included).
  const overrides = new Map<string, QsType>(Object.entries(options.overrides ?? {}));

  const byName = new Map(facts.columns.map((c) => [c.name, c]));
  // Every unknown key in UTF-16 code-unit order whatever order the caller gave, before any column is mapped.
  const unknown = canonicalOrder(
    [...overrides.keys()].filter((n) => !byName.has(n)),
    [],
  );
  if (unknown.length > 0) {
    throw new Error(
      `overrides name columns that are not in table "${facts.name}": ${unknown.join(', ')}`,
    );
  }

  // Key order: columns marked .primaryKey() in column order, then every primaryKey(...) of the
  // table config in the order it lists its columns, duplicates dropped.
  const primaryKey = [
    ...new Set<string>([
      ...facts.columns.filter((c) => c.primary).map((c) => c.name),
      ...facts.compositeKeys.flat(),
    ]),
  ];
  const keySet = new Set(primaryKey);

  // Canonical order: primary key first, in key order, then the rest sorted by name. Columns are
  // visited in that order, so the first refusal is deterministic.
  const ordered = canonicalOrder([...byName.keys()], primaryKey);

  // A column with no name argument is refused before any column is mapped, so the refusal does not
  // depend on the type map.
  const keyNamed = ordered.find((name) => namedByKey(byName.get(name)!));
  if (keyNamed !== undefined) {
    throw new Error(
      `column "${keyNamed}" of table "${facts.name}" takes its name from the object key (a builder with ` +
        `no name argument); name it explicitly, for example text('${keyNamed}'), because drizzle's casing ` +
        'option renames such a column when it builds queries and the table object carries only the key, ' +
        'so the storage name cannot be read from it',
    );
  }

  const columns: ColumnSchema[] = ordered.map((name) => {
    const c = byName.get(name)!;
    const override = overrides.get(name);
    return {
      name,
      qsType: override !== undefined ? override : qsTypeForColumn(facts.name, c),
      // PostgreSQL and MySQL make every primary-key column NOT NULL, single or composite, whether or
      // not the builder said .notNull(). SQLite keeps the builder's value: its legacy rule lets a
      // non-INTEGER primary key hold NULL, so only the declaration can say.
      nullable: facts.dialect === 'sqlite' ? !c.notNull : !c.notNull && !keySet.has(name),
    };
  });

  return {
    name: facts.name,
    columns,
    ...(primaryKey.length > 0 ? { primaryKey } : {}),
    provenance: {
      adapter: PACKAGE_NAME,
      source: facts.schema ? `${facts.schema}.${facts.name}` : facts.name,
    },
  };
}
