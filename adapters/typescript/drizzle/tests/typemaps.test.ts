// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '@cfq/core';
import { bigint, bigserial, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { tableSchemaFromDrizzle } from '../src';

const items = pgTable('items', {
  id: integer('id').primaryKey(),
  big: bigint('big', { mode: 'number' }),
  bigNum: bigint('big_num', { mode: 'bigint' }),
  seq: bigserial('seq', { mode: 'number' }),
  label: text('label'),
});

describe('drizzle override and 64-bit type map', () => {
  it('refuses an override for a column the table does not hold', () => {
    expect(() => tableSchemaFromDrizzle(items, { overrides: { absent: QsType.STRING } })).toThrow(
      'overrides name columns that are not in table "items": absent',
    );
  });

  it('keeps one entry for "id" and refuses "Id", which differs only in case', () => {
    expect(() =>
      tableSchemaFromDrizzle(items, { overrides: { id: QsType.STRING, Id: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "items": Id');
    const schema = tableSchemaFromDrizzle(items, { overrides: { id: QsType.STRING } });
    expect(schema.columns.filter((c) => c.name.toLowerCase() === 'id')).toHaveLength(1);
    expect(schema.columns.find((c) => c.name === 'id')!.qsType).toBe(QsType.STRING);
  });

  it('lists the unknown override keys in UTF-16 code-unit order whatever the order given', () => {
    // 'Zeta' sorts before 'aa' by code unit; the keys are given in the reverse order.
    expect(() =>
      tableSchemaFromDrizzle(items, {
        overrides: { zz: QsType.STRING, aa: QsType.STRING, Zeta: QsType.STRING },
      }),
    ).toThrow('overrides name columns that are not in table "items": Zeta, aa, zz');
  });

  it('maps the 64-bit pg builders to INTEGER', () => {
    const schema = tableSchemaFromDrizzle(items);
    for (const name of ['big', 'big_num', 'seq']) {
      expect(schema.columns.find((c) => c.name === name)!.qsType).toBe(QsType.INTEGER);
    }
  });
});
