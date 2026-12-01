// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType } from '../../src';
import { BinaryOp, BinaryOperator, Expr, Field, Fn, Lit, Param, Raw } from '../../src/expr';
import { DataPrepSimulator } from '../../src/dataprep/simulator';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';

const input = {
  name: 't',
  columns: [
    { name: 'Brand', qsType: QsType.STRING },
    { name: 'Units', qsType: QsType.INTEGER },
  ],
};
const sim = new DataPrepSimulator();
const create = (
  cols: { name: string; expr: Expr }[],
  parameters = [] as { name: string; qsType: QsType }[],
) => sim.run(input, DataPrepV2.builder().createColumns(cols).toDataPrep(), { parameters });

describe('createColumns', () => {
  it('adds typed columns in order, typed by TypeInference', () => {
    const r = create([
      {
        name: 'Double',
        expr: new BinaryOp(BinaryOperator.MUL, new Field('Units'), Lit.numValue(2)),
      },
      { name: 'Label', expr: Fn.toStr(new Field('Units')) },
    ]);
    expect(r.findings).toEqual([]);
    expect(r.schema.slice(2)).toEqual([
      { name: 'Double', qsType: QsType.INTEGER },
      { name: 'Label', qsType: QsType.STRING },
    ]);
  });
  it('types a mod() column and a % column alike: the remainder of an INTEGER by a decimal is DECIMAL', () => {
    const units = new Field('Units');
    const r = create([
      { name: 'ModCall', expr: Fn.mod(units, Lit.numValue(1.5)) },
      { name: 'ModOperator', expr: new BinaryOp(BinaryOperator.MOD, units, Lit.numValue(1.5)) },
    ]);
    expect(r.findings).toEqual([]);
    expect(r.schema.slice(2)).toEqual([
      { name: 'ModCall', qsType: QsType.DECIMAL },
      { name: 'ModOperator', qsType: QsType.DECIMAL },
    ]);
  });
  it('a column may read one created earlier in the same operation', () => {
    const r = create([
      {
        name: 'Double',
        expr: new BinaryOp(BinaryOperator.MUL, new Field('Units'), Lit.numValue(2)),
      },
      {
        name: 'Quad',
        expr: new BinaryOp(BinaryOperator.MUL, new Field('Double'), Lit.numValue(2)),
      },
    ]);
    expect(r.findings).toEqual([]);
  });
  it('a column that reads one created later in the same operation is accepted (MEAS-3b), and the order stays as declared', () => {
    const r = create([
      {
        name: 'Quad',
        expr: new BinaryOp(BinaryOperator.MUL, new Field('Double'), Lit.numValue(2)),
      },
      {
        name: 'Double',
        expr: new BinaryOp(BinaryOperator.MUL, new Field('Units'), Lit.numValue(2)),
      },
    ]);
    expect(r.findings).toEqual([]);
    expect(r.schema.slice(2).map((c) => c.name)).toEqual(['Quad', 'Double']);
  });
  it('a column that reads a name no column of the operation creates is refused at the operation', () => {
    const r = create([
      {
        name: 'Quad',
        expr: new BinaryOp(BinaryOperator.MUL, new Field('Triple'), Lit.numValue(2)),
      },
    ]);
    expect(r.findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-001',
      path: 'dataprep/create-columns-0',
    });
  });
  it('an unknown column reference is refused and named as written', () => {
    const r = create([{ name: 'x', expr: new Raw("concat('{', {Lost}, '}')") }]);
    expect(r.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-001' });
    expect(r.findings[0].message).toContain("'Lost'");
  });
  it('reads no reference inside a literal', () => {
    expect(
      create([{ name: 'x', expr: new Raw("concat({Brand}, '{not a column}')") }]).findings,
    ).toEqual([]);
  });
  it('a name that already exists is refused', () => {
    expect(create([{ name: 'Brand', expr: Lit.strValue('x') }]).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-003',
    });
  });
  it('a ColumnId already used by an earlier calculated column is refused across operations', () => {
    const renamedAway = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([{ name: 'Margin', expr: Lit.numValue(1) }])
        .rename('Margin', 'Old')
        .createColumns([{ name: 'Margin', expr: Lit.numValue(2) }])
        .toDataPrep(),
    );
    expect(renamedAway.findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-015',
      path: 'dataprep/create-columns-2',
    });
    expect(renamedAway.findings[0].message).toContain("'Margin'");
    // Two names that sanitize alike derive distinct ids ('Unit Count' carries a hash of its name), so no collision by default.
    const sanitizedAlike = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([{ name: 'Unit Count', expr: Lit.numValue(1) }])
        .createColumns([{ name: 'Unit-Count', expr: Lit.numValue(2) }])
        .toDataPrep(),
    );
    expect(sanitizedAlike.findings).toEqual([]);
    const explicitAlike = sim.run(
      input,
      DataPrepV2.builder()
        .createColumns([{ name: 'Unit Count', id: 'Unit-Count', expr: Lit.numValue(1) }])
        .createColumns([{ name: 'Unit-Count', expr: Lit.numValue(2) }])
        .toDataPrep(),
    );
    expect(explicitAlike.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-015' });
    expect(
      sim.run(
        input,
        DataPrepV2.builder()
          .createColumns([{ name: 'Unit Count', expr: Lit.numValue(1) }])
          .createColumns([{ name: 'Unit-Count', id: 'unit-count-2', expr: Lit.numValue(2) }])
          .toDataPrep(),
      ).findings,
    ).toEqual([]);
  });
  it('an aggregate function is refused as not row-level, including through Raw text (MEAS-7 measured sum only)', () => {
    expect(create([{ name: 'Total', expr: Fn.sum(new Field('Units')) }]).findings[0]).toMatchObject(
      {
        ruleId: 'CFQ-DATAPREP-009',
      },
    );
    const raw = create([
      { name: 'Total', expr: new Raw("concat('{', toString(sum({Units})), '}')") },
    ]);
    expect(raw.findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-009' });
    expect(raw.findings[0].message).toContain("'sum'");
  });
  it('a call with a space the tokenizer does not read before its paren is the parse finding, not an aggregate', () => {
    const raw = create([
      { name: 'Total', expr: new Raw(`sum${String.fromCodePoint(0xa0)}({Units})`) },
    ]);
    expect(raw.findings[0]).toMatchObject({ ruleId: 'CFQ-EXPR-000' });
    expect(raw.findings[0].message).toContain('Unexpected character U+00A0 at position 3');
  });
  it('a function name inside a literal is not an aggregate', () => {
    expect(
      create([{ name: 'L', expr: new Raw("ifelse(isNull({Brand}), 'sum (net)', {Brand})") }])
        .findings,
    ).toEqual([]);
  });
  it('malformed Raw text is refused: unbalanced braces, empty reference, blank', () => {
    expect(create([{ name: 'a', expr: new Raw('{Brand} + {Units') }]).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-010',
    });
    expect(create([{ name: 'a', expr: new Raw('{} + 1') }]).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-010',
    });
    expect(create([{ name: 'a', expr: new Raw('   ') }]).findings[0]).toMatchObject({
      ruleId: 'CFQ-DATAPREP-010',
    });
  });
  it('a parameter must be declared on the dataset', () => {
    const readsParameter = {
      name: 'a',
      expr: new BinaryOp(BinaryOperator.EQ, new Field('Brand'), new Param('Chosen')),
    };
    expect(create([readsParameter]).findings[0]).toMatchObject({ ruleId: 'CFQ-DATAPREP-006' });
    expect(create([readsParameter], [{ name: 'Chosen', qsType: QsType.STRING }]).findings).toEqual(
      [],
    );
  });
});
