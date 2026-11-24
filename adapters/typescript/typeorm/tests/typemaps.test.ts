// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import 'reflect-metadata';
import { QsType } from '@cfq/core';
import { Column, DataSource, Entity, PrimaryColumn, type EntityMetadata } from 'typeorm';
import { ConnectionMetadataBuilder } from 'typeorm/connection/ConnectionMetadataBuilder';
import { tableSchemaFromTypeOrm, UnmappedColumnTypeError } from '../src';

@Entity({ name: 'items' })
class Item {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  @Column({ type: 'bigint' })
  big!: string;

  @Column({ type: 'int8' })
  eight!: string;

  @Column({ type: 'varchar' })
  label!: string;
}

// The name 'unsigned big int' itself declares an unsigned 64-bit value, so it is refused whether or
// not ColumnMetadata.unsigned is set.
@Entity({ name: 'counters' })
class Counter {
  @PrimaryColumn({ type: 'int' })
  id!: number;

  @Column({ type: 'unsigned big int' })
  total!: string;
}

let item: EntityMetadata;
let counter: EntityMetadata;
beforeAll(async () => {
  const ds = new DataSource({ type: 'postgres', entities: [Item, Counter] });
  [item, counter] = await new ConnectionMetadataBuilder(ds).buildEntityMetadatas([Item, Counter]);
});

describe('typeorm override and 64-bit type map', () => {
  it('refuses an override for a column the table does not hold', () => {
    expect(() => tableSchemaFromTypeOrm(item, { overrides: { absent: QsType.STRING } })).toThrow(
      'overrides name columns that are not in table "items": absent',
    );
  });

  it('keeps one entry for "id" and refuses "Id", which differs only in case', () => {
    expect(() =>
      tableSchemaFromTypeOrm(item, { overrides: { id: QsType.STRING, Id: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "items": Id');
    const schema = tableSchemaFromTypeOrm(item, { overrides: { id: QsType.STRING } });
    expect(schema.columns.filter((c) => c.name.toLowerCase() === 'id')).toHaveLength(1);
    expect(schema.columns.find((c) => c.name === 'id')!.qsType).toBe(QsType.STRING);
  });

  it('lists the unknown override keys in UTF-16 code-unit order whatever the order given', () => {
    // 'Zeta' sorts before 'aa' by code unit; the keys are given in the reverse order.
    expect(() =>
      tableSchemaFromTypeOrm(item, {
        overrides: { zz: QsType.STRING, aa: QsType.STRING, Zeta: QsType.STRING },
      }),
    ).toThrow('overrides name columns that are not in table "items": Zeta, aa, zz');
  });

  it('maps the 64-bit words bigint and int8 to INTEGER', () => {
    const schema = tableSchemaFromTypeOrm(item);
    expect(schema.columns.find((c) => c.name === 'big')!.qsType).toBe(QsType.INTEGER);
    expect(schema.columns.find((c) => c.name === 'eight')!.qsType).toBe(QsType.INTEGER);
  });

  it('a bare unsigned big int column is refused', () => {
    expect(() => tableSchemaFromTypeOrm(counter)).toThrow(UnmappedColumnTypeError);
  });

  it('the bare refusal names the storage type', () => {
    expect(() => tableSchemaFromTypeOrm(counter)).toThrow(
      'unmapped column type: table "counters", column "total", source type "unsigned big int"',
    );
    expect(() => tableSchemaFromTypeOrm(counter)).not.toThrow('(unsigned)');
  });

  it('bigint without the unsigned flag still maps to INTEGER', () => {
    const schema = tableSchemaFromTypeOrm(item);
    expect(schema.columns.find((c) => c.name === 'big')!.qsType).toBe(QsType.INTEGER);
  });
});
