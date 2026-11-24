// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import { BinaryOp, BinaryOperator, Field, Fn, Lit, TypeInference } from '../../src/expr';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { JoinType } from '../../src/dataprep/v2/join';
import { SchemaState } from '../../src/dataprep/schema-state';
import { CAST_NOT_MEASURED_V2, castTargets } from '../../src/dataprep/v2/rules/cast';
import { applyCreateColumns } from '../../src/dataprep/v2/rules/create-columns';
import { ColumnDataSubType, ColumnDataType } from '../../src/generated';

// The rules of the legacy LogicalTableMap form as the service answered them on 2026-11-03.
// Each title starts with the record (docs/measurements/MEAS-<n>.md) that backs it.

const input = {
  name: 't',
  columns: [
    { name: 's', qsType: QsType.STRING },
    { name: 'i', qsType: QsType.INTEGER },
    { name: 'd', qsType: QsType.DECIMAL },
    { name: 't', qsType: QsType.DATETIME },
  ],
};
const sim = new DataPrepSimulator();
const times = (name: string, by: number) => ({
  name,
  expr: new BinaryOp(
    BinaryOperator.MUL,
    new Field(name === 'quad_i' ? 'double_i' : 'i'),
    Lit.numValue(by),
  ),
});

describe('MEAS-1: a projection does not fix the order of the renames of one transform list', () => {
  it('a rename followed by a projection that names the new name is accepted', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().rename('i', 'Units').project(['s', 'Units']).toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema).toEqual([
      { name: 's', qsType: QsType.STRING },
      { name: 'Units', qsType: QsType.INTEGER },
    ]);
  });

  it('a projection that names a new name, followed by the rename that introduces it, is accepted with the same schema', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().project(['s', 'Units']).rename('i', 'Units').toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema).toEqual([
      { name: 's', qsType: QsType.STRING },
      { name: 'Units', qsType: QsType.INTEGER },
    ]);
  });

  it('a projected name that no rename of the list introduces is still refused', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().project(['s', 'Units']).rename('i', 'Quantity').toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
    expect(r.findings[0].message).toContain("'Units'");
  });

  it("a projection that keeps a column and names the new name of that same column's later rename is accepted", () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().project(['s', 'Units']).rename('s', 'Units').toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema).toEqual([{ name: 'Units', qsType: QsType.STRING }]);
  });

  it('a join side whose own list keeps a column and names the new name of its later rename is accepted', () => {
    const lookup = {
      name: 'lookup',
      columns: [
        { name: 'kn', qsType: QsType.INTEGER },
        { name: 'v', qsType: QsType.INTEGER },
      ],
    };
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .join(
          {
            physicalTableId: 'lookup',
            table: lookup,
            prep: DataPrepV2.builder().project(['kn', 'Key']).rename('kn', 'Key').toDataPrep(),
          },
          JoinType.LEFT,
          [{ left: 'i', right: 'Key' }],
        )
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.slice(4)).toEqual([{ name: 'Key', qsType: QsType.INTEGER }]);
  });

  it('a join side whose own list projects a name its later rename introduces is accepted', () => {
    const lookup = {
      name: 'lookup',
      columns: [
        { name: 'kn', qsType: QsType.INTEGER },
        { name: 'v', qsType: QsType.INTEGER },
      ],
    };
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .join(
          {
            physicalTableId: 'lookup',
            table: lookup,
            prep: DataPrepV2.builder().project(['kn', 'Val']).rename('v', 'Val').toDataPrep(),
          },
          JoinType.LEFT,
          [{ left: 'i', right: 'kn' }],
        )
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.slice(4)).toEqual([
      { name: 'kn', qsType: QsType.INTEGER },
      { name: 'Val', qsType: QsType.INTEGER },
    ]);
  });

  it("NOT MEASURED, accepted: a projection that keeps a column and names the new name of that column's later rename (the service was asked only about a dropped source)", () => {
    // Pinned as the rule's current reading, not as a measurement; MEAS-1 says the case is NOT MEASURED.
    const r = sim.run(
      input,
      DataPrepV2.builder().project(['s', 'Units']).rename('s', 'Units').toDataPrep(),
    );
    expect(r.findings).toEqual([]);
  });

  it('a rename of a projected name onto a column a created column already holds is refused with 003 and the created column stays', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .project(['s', 'Units'])
        .createColumns([{ name: 'Units', expr: Lit.numValue(1) }])
        .rename('i', 'Units')
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-003' });
    expect(r.schema).toEqual([]);
  });

  it('a second projection that leaves a projected name out drops it: the later rename does not bring it back', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().project(['s', 'Units']).project(['s']).rename('i', 'Units').toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
    expect(r.schema).toEqual([]);
  });

  it('a chain of renames after a projection is refused and the message says one direct rename is modeled', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().project(['s', 'B']).rename('i', 'A').rename('A', 'B').toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
    expect(r.findings[0].message).toContain('one direct rename');
  });

  it('an operation on the dropped source between the projection and its rename is refused with a message that names the model', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .project(['s', 'Units'])
        .cast('i', QsType.DECIMAL)
        .rename('i', 'Units')
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });

  it('a column the projection dropped is not readable by a later cast', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder().project(['s']).cast('i', QsType.DECIMAL).toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });
});

describe('MEAS-3: the columns of one CreateColumnsOperation form a lexical closure', () => {
  it('a column that reads one created later in the same operation is accepted, in the declared order', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([times('quad_i', 2), times('double_i', 2)])
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.slice(4)).toEqual([
      { name: 'quad_i', qsType: QsType.INTEGER },
      { name: 'double_i', qsType: QsType.INTEGER },
    ]);
  });

  it('control: a column that reads one created earlier in the same operation is accepted', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([times('double_i', 2), times('quad_i', 2)])
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
  });

  it('two columns that read each other are refused', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([
          { name: 'a', expr: new BinaryOp(BinaryOperator.ADD, new Field('b'), Lit.numValue(1)) },
          { name: 'b', expr: new BinaryOp(BinaryOperator.ADD, new Field('a'), Lit.numValue(1)) },
        ])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });

  describe('a column name repeated in one operation (a raw operation or a read-back carries it past the builder)', () => {
    const column = (columnName: string, columnId: string, expression: string) => ({
      columnName,
      columnId,
      expression,
    });
    const repeated = [column('a', 'a1', '1'), column('b', 'b1', '{a} + 1'), column('a', 'a2', '2')];

    it('is refused with 003 before any read is resolved, in the v2 chain', () => {
      const r = sim.run(
        input,
        DataPrepV2.builder()
          .rawOperation({ createColumnsOperation: { columns: repeated } })
          .toDataPrep(),
      );
      expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-003' });
      expect(r.findings[0].message).toContain("'a'");
    });

    it.each<'v2' | 'v3'>(['v2', 'v3'])('is refused with 003 by the %s rule', (form) => {
      const state = SchemaState.fromColumns(input.columns, 'import');
      const ctx = { step: 'create-columns-0', parameters: [], inference: new TypeInference() };
      expect(() => applyCreateColumns({ columns: repeated }, state, ctx, form)).toThrow(
        /CFQ-DATAPREP-003.*'a'/,
      );
      expect(state.names()).toEqual(['s', 'i', 'd', 't']);
    });
  });

  it('a column that reads a name no column of the operation introduces is still refused', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([
          { name: 'a', expr: new BinaryOp(BinaryOperator.ADD, new Field('nope'), Lit.numValue(1)) },
        ])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
    expect(r.findings[0].message).toContain("'nope'");
  });

  it('an expression resolves the name before a later rename (c1 accepted), not the name the rename introduces (c2 refused)', () => {
    const before = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([times('double_i', 2)])
        .rename('i', 'Units')
        .toDataPrep(),
    );
    expect(before.findings).toEqual([]);
    expect(before.schema.map((c) => c.name)).toEqual(['s', 'Units', 'd', 't', 'double_i']);
    const after = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([
          {
            name: 'double_units',
            expr: new BinaryOp(BinaryOperator.MUL, new Field('Units'), Lit.numValue(2)),
          },
        ])
        .rename('i', 'Units')
        .toDataPrep(),
    );
    expect(after.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });
});

describe('MEAS-5: a v2 join accepts keys of two types', () => {
  const lookup = {
    name: 'lookup',
    columns: [
      { name: 'kn', qsType: QsType.INTEGER },
      { name: 'v', qsType: QsType.INTEGER },
    ],
  };
  it('a STRING key against an INTEGER key is accepted and the output keeps both types', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
          { left: 's', right: 'kn' },
        ])
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => [c.name, c.qsType])).toEqual([
      ['s', QsType.STRING],
      ['i', QsType.INTEGER],
      ['d', QsType.DECIMAL],
      ['t', QsType.DATETIME],
      ['kn', QsType.INTEGER],
      ['v', QsType.INTEGER],
    ]);
  });
  it('NOT MEASURED, refused: an INTEGER left key against a STRING right key (only STRING = INTEGER was sent)', () => {
    const strings = { name: 'lookup', columns: [{ name: 'ks', qsType: QsType.STRING }] };
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .join({ physicalTableId: 'lookup', table: strings }, JoinType.LEFT, [
          { left: 'i', right: 'ks' },
        ])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-013' });
    expect(r.findings[0].message).toContain('MEAS-5');
  });
  it('NOT MEASURED, refused: any other mismatched pair, DECIMAL against INTEGER among them', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
          { left: 'd', right: 'kn' },
        ])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-013' });
  });
  it('a key that is not on its side is still refused', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .join({ physicalTableId: 'lookup', table: lookup }, JoinType.LEFT, [
          { left: 's', right: 'nope' },
        ])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
  });
});

describe('MEAS-7: the v2 form accepted sum({i}); the rule keeps refusing the whole category and says so', () => {
  it('sum({i}) is refused with CFQ-DATAPREP-009 and the message names the over-approximation', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([{ name: 'total_units', expr: Fn.sum(new Field('i')) }])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-009' });
    expect(r.findings[0].message).toContain('MEAS-7');
    expect(r.findings[0].message).toContain('one function was measured');
  });
  it('control: the plain expression {i} * 2 is accepted', () => {
    expect(
      sim.run(
        input,
        DataPrepV2.builder()
          .createColumns([times('double_i', 2)])
          .toDataPrep(),
      ).findings,
    ).toEqual([]);
  });
});

describe('MEAS-9: the v2 cast table', () => {
  const columnOf: { [type: string]: string } = {
    [QsType.STRING]: 's',
    [QsType.INTEGER]: 'i',
    [QsType.DECIMAL]: 'd',
    [QsType.DATETIME]: 't',
  };
  const TYPES = [QsType.STRING, QsType.INTEGER, QsType.DECIMAL, QsType.DATETIME];
  const cast = (from: QsType, to: QsType) =>
    sim.run(input, DataPrepV2.builder().cast(columnOf[from], to).toDataPrep());

  // Measured accepted (every column cast to STRING; every column cast to DATETIME), measured refused (a DATETIME source to INTEGER or
  // DECIMAL), and the six pairs MEAS-9 did not reach on their own, which keep the earlier table.
  const measuredRefused = (from: QsType, to: QsType) =>
    from === QsType.DATETIME && (to === QsType.INTEGER || to === QsType.DECIMAL);
  const notMeasured = (from: QsType, to: QsType) =>
    CAST_NOT_MEASURED_V2.some(([f, t]) => f === from && t === to);

  it('lists exactly the six pairs the record did not reach on their own as NOT MEASURED', () => {
    expect(CAST_NOT_MEASURED_V2.map(([f, t]) => `${f}>${t}`).sort()).toEqual(
      [
        'STRING>INTEGER',
        'STRING>DECIMAL',
        'INTEGER>INTEGER',
        'INTEGER>DECIMAL',
        'DECIMAL>INTEGER',
        'DECIMAL>DECIMAL',
      ].sort(),
    );
  });

  it('accepts the ten pairs the record measured accepted or leaves undisputed, refuses a DATETIME source to INTEGER or DECIMAL citing the record', () => {
    for (const from of TYPES) {
      for (const to of TYPES) {
        if (notMeasured(from, to)) {
          continue;
        }
        const refused = measuredRefused(from, to);
        expect([from, to, castTargets('v2', from).includes(to)]).toEqual([from, to, !refused]);
        const r = cast(from, to);
        if (refused) {
          expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-011' });
          expect(r.findings[0].message).toContain('MEAS-9');
          expect(r.findings[0].message).not.toContain('NOT MEASURED');
        } else {
          expect([from, to, r.findings]).toEqual([from, to, []]);
          expect(r.schema.find((c) => c.name === columnOf[from])!.qsType).toBe(to);
        }
      }
    }
  });

  it('keeps the earlier answer for the six NOT MEASURED pairs: four accepted, INTEGER to INTEGER and DECIMAL to DECIMAL refused with the label', () => {
    const accepted = [
      [QsType.STRING, QsType.INTEGER],
      [QsType.STRING, QsType.DECIMAL],
      [QsType.INTEGER, QsType.DECIMAL],
      [QsType.DECIMAL, QsType.INTEGER],
    ] as const;
    for (const [from, to] of accepted) {
      expect([from, to, cast(from, to).findings]).toEqual([from, to, []]);
    }
    for (const type of [QsType.INTEGER, QsType.DECIMAL]) {
      const r = cast(type, type);
      expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-011' });
      expect(r.findings[0].message).toContain('NOT MEASURED');
    }
  });

  it('castTargets returns a copy: changing it does not change the table', () => {
    castTargets('v2', QsType.DATETIME).push(QsType.INTEGER);
    expect(castTargets('v2', QsType.DATETIME).sort()).toEqual(
      [QsType.DATETIME, QsType.STRING].sort(),
    );
  });

  it('keeps the FLOAT sub type on a DECIMAL target (the service drops it to FIXED in the output; the schema does not track it)', () => {
    const prep = DataPrepV2.builder()
      .rawOperation({
        castColumnTypeOperation: {
          columnName: 'i',
          newColumnType: ColumnDataType.DECIMAL,
          subType: ColumnDataSubType.FLOAT,
        },
      })
      .toDataPrep();
    expect(sim.run(input, prep).findings).toEqual([]);
  });

  it('accepts the FIXED sub type on a DECIMAL target in v2', () => {
    const prep = DataPrepV2.builder()
      .rawOperation({
        castColumnTypeOperation: {
          columnName: 'i',
          newColumnType: ColumnDataType.DECIMAL,
          subType: ColumnDataSubType.FIXED,
        },
      })
      .toDataPrep();
    expect(sim.run(input, prep).findings).toEqual([]);
  });
});

describe('MEAS-10: names that differ only by letter case are two columns', () => {
  it('a rename to a case variant of another column is accepted, both columns stay', () => {
    const r = sim.run(input, DataPrepV2.builder().rename('i', 'S').toDataPrep());
    expect(r.findings).toEqual([]);
    expect(r.schema.map((c) => [c.name, c.qsType])).toEqual([
      ['s', QsType.STRING],
      ['S', QsType.INTEGER],
      ['d', QsType.DECIMAL],
      ['t', QsType.DATETIME],
    ]);
  });
  it('a created column that differs from an existing one only by letter case is accepted', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([{ name: 'S', expr: Lit.numValue(1) }])
        .toDataPrep(),
    );
    expect(r.findings).toEqual([]);
  });
  it('control: the identical name is still refused', () => {
    const r = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([{ name: 's', expr: Lit.numValue(1) }])
        .toDataPrep(),
    );
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-003' });
  });
  it('control: a rename to the identical name of another column is still refused', () => {
    const r = sim.run(input, DataPrepV2.builder().rename('i', 's').toDataPrep());
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-003' });
  });
});
