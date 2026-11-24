// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { getDMMF as getDMMFOrError } from '@prisma/get-dmmf';
import type * as DMMF from '@prisma/dmmf';
import { QsType } from '@cfq/core';
import { tableSchemaFromPrisma } from '../src';

const SCHEMA = `
datasource db {
  provider = "postgresql"
}

model Item {
  id    Int    @id
  big   BigInt
  label String

  @@map("items")
}
`;

function getDMMF(datamodel: string): DMMF.Document {
  const answer = getDMMFOrError({ datamodel });
  if ('datamodel' in answer) return answer;
  throw new Error(`getDMMF failed: ${JSON.stringify(answer)}`);
}

let dmmf: DMMF.Document;
beforeAll(() => {
  dmmf = getDMMF(SCHEMA);
});

describe('prisma override and 64-bit type map', () => {
  it('refuses an override for a column the table does not hold', () => {
    expect(() =>
      tableSchemaFromPrisma(dmmf, 'Item', { overrides: { absent: QsType.STRING } }),
    ).toThrow('overrides name columns that are not in table "items": absent');
  });

  it('keeps one entry for "id" and refuses "Id", which differs only in case', () => {
    expect(() =>
      tableSchemaFromPrisma(dmmf, 'Item', {
        overrides: { id: QsType.STRING, Id: QsType.STRING },
      }),
    ).toThrow('overrides name columns that are not in table "items": Id');
    const schema = tableSchemaFromPrisma(dmmf, 'Item', { overrides: { id: QsType.STRING } });
    expect(schema.columns.filter((c) => c.name.toLowerCase() === 'id')).toHaveLength(1);
    expect(schema.columns.find((c) => c.name === 'id')!.qsType).toBe(QsType.STRING);
  });

  it('lists the unknown override keys in UTF-16 code-unit order whatever the order given', () => {
    // 'Zeta' sorts before 'aa' by code unit; the keys are given in the reverse order.
    expect(() =>
      tableSchemaFromPrisma(dmmf, 'Item', {
        overrides: { zz: QsType.STRING, aa: QsType.STRING, Zeta: QsType.STRING },
      }),
    ).toThrow('overrides name columns that are not in table "items": Zeta, aa, zz');
  });

  it('maps the 64-bit BigInt scalar to INTEGER', () => {
    const schema = tableSchemaFromPrisma(dmmf, 'Item');
    expect(schema.columns.find((c) => c.name === 'big')!.qsType).toBe(QsType.INTEGER);
  });
});
