// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A column whose ORM type has no QuickSight InputColumn counterpart.
 *
 * The message is the same text in every adapter language. `column` is the storage (database
 * column) name, the same key the adapters' `overrides` map takes, never the model's field name;
 * `ormType` is the ORM's own name for the type; the override guidance lives in each adapter's
 * README.
 */
export class UnmappedColumnTypeError extends Error {
  readonly table: string;
  readonly column: string;
  readonly ormType: string;

  constructor(table: string, column: string, ormType: string) {
    super(`unmapped column type: table "${table}", column "${column}", source type "${ormType}"`);
    this.name = 'UnmappedColumnTypeError';
    this.table = table;
    this.column = column;
    this.ormType = ormType;
  }
}
