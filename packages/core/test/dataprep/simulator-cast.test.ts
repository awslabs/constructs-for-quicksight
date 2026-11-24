// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { CAST_BACKING, CastLegality, castTargets } from '../../src/dataprep/v2/rules/cast';
import { ColumnDataSubType, ColumnDataType } from '../../src/generated';

const input = {
  name: 't',
  columns: [
    { name: 's', qsType: QsType.STRING },
    { name: 'i', qsType: QsType.INTEGER },
    { name: 'd', qsType: QsType.DECIMAL },
    { name: 't', qsType: QsType.DATETIME },
    { name: 'j', qsType: QsType.JSON },
  ],
};
const sim = new DataPrepSimulator();
const cast = (col: string, to: QsType, format?: string) =>
  sim.run(input, DataPrepV2.builder().cast(col, to, format).toDataPrep());
const TYPES = [QsType.STRING, QsType.INTEGER, QsType.DECIMAL, QsType.DATETIME];
const COL: { [from: string]: string } = { STRING: 's', INTEGER: 'i', DECIMAL: 'd', DATETIME: 't' };

describe('cast legality table', () => {
  it('has an entry for each of the four castable source types, lists castable targets only, and names its backing', () => {
    expect(Object.keys(CastLegality.matrix()).sort()).toEqual([...TYPES].sort());
    for (const from of TYPES) {
      for (const to of CastLegality.matrix()[from]) {
        expect(TYPES).toContain(to);
        expect(CastLegality.allows(from, to)).toBe(true);
      }
    }
    expect(CAST_BACKING).toMatch(/^MEAS-\d+$/);
  });
  it('matrix() is a copy: changing it does not change what allows() answers', () => {
    CastLegality.matrix()[QsType.STRING].push(QsType.STRING);
    expect(CastLegality.allows(QsType.STRING, QsType.STRING)).toBe(false);
  });
  it('STRING to DATETIME is allowed with and without a format (the format is optional in the public text)', () => {
    expect(cast('s', QsType.DATETIME).findings).toEqual([]);
    expect(cast('s', QsType.DATETIME, 'yyyy-MM-dd').findings).toEqual([]);
    expect(cast('s', QsType.DATETIME).schema[0]).toEqual({ name: 's', qsType: QsType.DATETIME });
  });
  it('a format on any pair other than STRING to DATETIME is refused', () => {
    expect(cast('i', QsType.DECIMAL, 'yyyy').findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-012',
    });
    expect(cast('s', QsType.INTEGER, 'yyyy').findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-012',
    });
    expect(cast('i', QsType.DATETIME, 'yyyy').findings[0].ruleId).toMatch(/CFQ-DATAPREP-01[12]/);
  });
  it('a format with characters outside a date pattern is refused', () => {
    expect(cast('s', QsType.DATETIME, 'yyyy;DROP').findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-012',
    });
  });
  it('a STRING or DATETIME same-type cast is accepted in the LogicalTableMap form (MEAS-9) and absent from the DataPrepConfiguration table', () => {
    expect(cast('s', QsType.STRING).findings).toEqual([]);
    expect(cast('t', QsType.DATETIME).findings).toEqual([]);
    expect(CastLegality.allows(QsType.STRING, QsType.STRING)).toBe(false);
    expect(CastLegality.allows(QsType.DATETIME, QsType.DATETIME)).toBe(false);
  });
  it('an INTEGER or DECIMAL same-type cast is NOT MEASURED in the LogicalTableMap form and stays refused, saying so', () => {
    for (const [column, type] of [
      ['i', QsType.INTEGER],
      ['d', QsType.DECIMAL],
    ] as const) {
      const r = cast(column, type);
      expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-011' });
      expect(r.findings[0].message).toContain('NOT MEASURED');
      expect(CastLegality.allows(type, type)).toBe(false);
    }
  });
  it('pairs the LogicalTableMap table omits are refused and the message names the record', () => {
    for (const from of TYPES) {
      for (const to of TYPES) {
        if (castTargets('v2', from).includes(to)) {
          continue;
        }
        const r = cast(COL[from], to);
        expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-011' });
        expect(r.findings[0].message).toContain(CAST_BACKING);
      }
    }
  });
  it('pairs the LogicalTableMap table lists change the type', () => {
    for (const from of TYPES) {
      for (const to of castTargets('v2', from)) {
        const r = cast(COL[from], to);
        expect(r.findings).toEqual([]);
        expect(r.schema.find((c) => c.name === COL[from])!.qsType).toBe(to);
      }
    }
  });
  it('a source type outside the table (JSON) is refused', () => {
    expect(cast('j', QsType.STRING).findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-011' });
  });
  it('an unknown column is refused with CFQ-DATAPREP-001', () => {
    expect(cast('nope', QsType.STRING).findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });
  it('a SubType on a non-DECIMAL target is refused', () => {
    const prep = DataPrepV2.builder()
      .rawOperation({
        castColumnTypeOperation: {
          columnName: 's',
          newColumnType: ColumnDataType.INTEGER,
          subType: ColumnDataSubType.FIXED,
        },
      })
      .toDataPrep();
    expect(sim.run(input, prep).findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-012' });
  });

  it('a cast the API has no target for (BIT, BOOLEAN, JSON) is refused whatever the source column is', () => {
    for (const target of ['BIT', 'BOOLEAN', 'JSON'] as const) {
      for (const column of ['s', 'i', 'd', 't']) {
        const prep = DataPrepV2.builder()
          .rawOperation({
            castColumnTypeOperation: {
              columnName: column,
              newColumnType: target as unknown as ColumnDataType,
            },
          })
          .toDataPrep();
        const r = sim.run(input, prep);
        expect(r.findings).toHaveLength(1);
        expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-011' });
        expect(r.schema).toEqual([]);
      }
    }
  });
});
