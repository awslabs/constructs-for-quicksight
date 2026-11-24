// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { TableSchema } from '@cfq/core';

/** The wire form of a TableSchema. Optional keys are omitted, never null; nullable is always written. */
export interface TableSchemaJson {
  name: string;
  /** `qsType` is the jsii member's name and the wire key, never `type`. */
  columns: Array<{ name: string; qsType: string; nullable: boolean; description?: string }>;
  primaryKey?: string[];
  provenance?: { adapter: string; source: string };
}

/**
 * Key order is fixed: name, columns (name, qsType, nullable, description), primaryKey, provenance
 * (adapter, source). nullable is always written, and an unset nullable is written as true (unset
 * means nullable). description is omitted when absent or empty, so a comment an ORM reports as ''
 * and no comment give one byte sequence. primaryKey is omitted when empty.
 */
export function toJSON(schema: TableSchema): TableSchemaJson {
  const out: TableSchemaJson = {
    name: schema.name,
    columns: schema.columns.map((c) => ({
      name: c.name,
      qsType: c.qsType,
      nullable: c.nullable ?? true,
      ...(c.description ? { description: c.description } : {}),
    })),
  };
  if (schema.primaryKey && schema.primaryKey.length > 0) out.primaryKey = [...schema.primaryKey];
  if (schema.provenance) {
    out.provenance = { adapter: schema.provenance.adapter, source: schema.provenance.source };
  }
  return out;
}
