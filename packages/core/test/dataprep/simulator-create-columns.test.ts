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
  it('a byte order mark before the expression is the parse finding at position 0, not white space', () => {
    const raw = create([
      { name: 'Label', expr: new Raw(`${String.fromCodePoint(0xfeff)}{Units} + 1`) },
    ]);
    expect(raw.findings).toEqual([
      expect.objectContaining({
        ruleId: 'CFQ-EXPR-000',
        path: 'dataprep/create-columns-0',
        message: 'Unexpected character U+FEFF at position 0 (at position 0 of the expression text)',
      }),
    ]);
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
  it('a parameter read as $aws:name is checked like any other parameter, and $name the same way', () => {
    // The same rule as for every other undeclared parameter: no aws: name is exempt.
    const refusal = (parameter: string) => ({
      ruleId: 'CFQ-DATAPREP-006',
      path: 'dataprep/create-columns-0',
      message: `column 'a' reads parameter '${parameter}', which the dataset does not declare`,
    });
    expect(create([{ name: 'a', expr: new Raw("$aws:user = 'x'") }]).findings).toEqual([
      expect.objectContaining(refusal('aws:user')),
    ]);
    expect(create([{ name: 'a', expr: new Raw("$user = 'x'") }]).findings).toEqual([
      expect.objectContaining(refusal('user')),
    ]);
    const declared = [{ name: 'user', qsType: QsType.STRING }];
    expect(create([{ name: 'a', expr: new Raw("$user = 'x'") }], declared).findings).toEqual([]);
  });
});

describe('a comment in a calculated column or a filter is not code', () => {
  // QuickSight's expression grammar reads /* ... */, and // up to the end of its line, as a comment.
  it('a brace inside a comment is no malformed reference', () => {
    expect(create([{ name: 'x', expr: new Raw('{Units} + 1 // see {notes') }]).findings).toEqual(
      [],
    );
  });
  it('a call inside a comment is no aggregate, and a comment before the parenthesis does not hide one', () => {
    expect(
      create([{ name: 'x', expr: new Raw('{Units} /* was sum({Units}) */') }]).findings,
    ).toEqual([]);
    expect(create([{ name: 'x', expr: new Raw('{Units} // was sum({Units})') }]).findings).toEqual(
      [],
    );
    const hidden = create([{ name: 'Total', expr: new Raw('sum/**/({Units})') }]);
    expect(hidden.findings).toEqual([expect.objectContaining({ ruleId: 'CFQ-DATAPREP-009' })]);
    expect(hidden.findings[0].message).toContain("'sum'");
  });
  it('a filter reads no column inside a comment', () => {
    const filtered = DataPrepV2.builder()
      .filter(new Raw('{Units} > 0 // was {Old Units}'))
      .toDataPrep();
    expect(sim.run(input, filtered).findings).toEqual([]);
  });
});

describe('nothing after a /* that never closes is code, so the text is refused as an unterminated comment', () => {
  // This library ends a block comment only at */, so the text after a /* that never closes is part of the
  // comment: the expression does not parse, and no check reads what follows the /* as code.
  const unterminated = (step: string, position: number) =>
    expect.objectContaining({
      ruleId: 'CFQ-EXPR-000',
      path: `dataprep/${step}`,
      message: `Unterminated comment: a /* has no closing */; close the comment, or remove the /* (at position ${position} of the expression text)`,
    });
  const filtered = (condition: string) =>
    sim.run(input, DataPrepV2.builder().filter(new Raw(condition)).toDataPrep()).findings;
  it('an aggregate call after the /* is no aggregate', () => {
    expect(
      create([{ name: 'x', expr: new Raw('{Units} + 1 /* was sum({old})') }]).findings,
    ).toEqual([unterminated('create-columns-0', 12)]);
    expect(
      create([{ name: 'x', expr: new Raw('{Units} + 1 /* was sum({old}) */') }]).findings,
    ).toEqual([]);
  });
  it('a brace after the /* is no malformed reference', () => {
    expect(create([{ name: 'x', expr: new Raw('{Units} /* { x') }]).findings).toEqual([
      unterminated('create-columns-0', 8),
    ]);
    expect(create([{ name: 'x', expr: new Raw('{Units} /* { x */') }]).findings).toEqual([]);
  });
  it('a filter reads no column after the /*', () => {
    expect(filtered('{Units} > 0 /* was {Old Units}')).toEqual([unterminated('filter-0', 12)]);
    expect(filtered('{Units} > 0 /* was {Old Units} */')).toEqual([]);
  });
});

describe('a closing brace that a backslash escapes is refused with the spelling of a name that ends in a backslash', () => {
  // This library reads a backslash before a closing brace as that brace, so the reference in {a\} never
  // closes; a name that ends in a backslash is written {a\\}.
  const refusal = (step: string, ruleId: string, message: string) =>
    expect.objectContaining({ ruleId, path: `dataprep/${step}`, message });
  it('a calculated column names the escape where it names unbalanced or misplaced braces', () => {
    expect(create([{ name: 'x', expr: new Raw('{a\\}') }]).findings).toEqual([
      refusal(
        'create-columns-0',
        'CFQ-DATAPREP-010',
        "column 'x': a closing brace that a backslash escapes (a backslash before } escapes it; write {a\\\\} for a name ending in a backslash) in {a\\}",
      ),
    ]);
  });
  it('a calculated column whose leftover brace no backslash escapes keeps the unbalanced or misplaced wording', () => {
    expect(create([{ name: 'x', expr: new Raw('{Units} + {a') }]).findings).toEqual([
      refusal(
        'create-columns-0',
        'CFQ-DATAPREP-010',
        "column 'x': unbalanced braces in {Units} + {a",
      ),
    ]);
    expect(create([{ name: 'x', expr: new Raw('{Units} }{') }]).findings).toEqual([
      refusal('create-columns-0', 'CFQ-DATAPREP-010', "column 'x': misplaced braces in {Units} }{"),
    ]);
  });
  it('a calculated column that holds an empty reference and a leftover brace that a backslash escapes names the empty reference first', () => {
    // an empty reference is named first, as it is beside any other leftover brace, the escaped one included
    expect(create([{ name: 'x', expr: new Raw('{} + {a\\}') }]).findings).toEqual([
      refusal(
        'create-columns-0',
        'CFQ-DATAPREP-010',
        "column 'x': empty reference {} in {} + {a\\}",
      ),
    ]);
  });
  it("a filter reports the parser's message for it, at the position of the brace in the text", () => {
    const findings = sim.run(
      input,
      DataPrepV2.builder().filter(new Raw('{Units} > 0 AND {a\\}')).toDataPrep(),
    ).findings;
    expect(findings).toEqual([
      refusal(
        'filter-0',
        'CFQ-EXPR-000',
        'Brace outside any reference or literal: a backslash before } escapes it; write {a\\\\} for a name ending in a backslash (at position 16 of the expression text)',
      ),
    ]);
  });
});

describe('a keyword word in a mixed spelling is refused before the simulator reads a column', () => {
  // AND, OR, NOT, TRUE, FALSE and NULL are read all in upper case or all in lower case, and a level, a period or a comparison mode
  // in upper or lower case. A bare word that spells one of them in another letter case is refused where it stands, whether or
  // not a column of that name exists: what the service makes of such a word is not confirmed, a refusal that names the braced
  // form is a fix the writer can make, and reading the word as the column would silently change what the text means.
  const refusal = (step: string, ruleId: string, message: unknown) =>
    expect.objectContaining({ ruleId, path: `dataprep/${step}`, message });
  const created = (columns: { name: string; qsType: QsType }[], text: string) =>
    sim.run(
      { name: 't', columns },
      DataPrepV2.builder()
        .createColumns([{ name: 'x', expr: new Raw(text) }])
        .toDataPrep(),
    );
  const filtered = (text: string) =>
    sim.run(input, DataPrepV2.builder().filter(new Raw(text)).toDataPrep()).findings;
  // The one finding a refused text draws: the parser's message, then where in the text it stands.
  const refusedWord = (spelling: string, text: string, kind = 'word') => {
    const at = text.indexOf(spelling);
    const named = kind === 'function' ? `function ${spelling}` : `'${spelling}'`;
    return `Unexpected ${named} at position ${at}: '${spelling}' is a keyword only as '${spelling.toUpperCase()}' or '${spelling.toLowerCase()}'; a column named ${spelling} is written {${spelling}} (at position ${at} of the expression text)`;
  };

  it('refuses an And between two comparisons in a filter at the word and names the case, where and and AND are the operator', () => {
    const condition = '{Units} > 0 And {Units} < 9';
    expect(filtered(condition)).toEqual([
      refusal('filter-0', 'CFQ-EXPR-000', refusedWord('And', condition)),
    ]);
    expect(filtered('{Units} > 0 and {Units} < 9')).toEqual([]);
    expect(filtered('{Units} > 0 AND {Units} < 9')).toEqual([]);
  });
  it('refuses a Not before a parenthesis at the word, where not and NOT are the operator', () => {
    const columns = [{ name: 'Units', qsType: QsType.INTEGER }];
    const text = 'ifelse(Not({Units} > 0), 1, 0)';
    expect(created(columns, text).findings).toEqual([
      refusal(
        'create-columns-0',
        'CFQ-EXPR-000',
        expect.stringContaining(refusedWord('Not', text, 'function')),
      ),
    ]);
    expect(created(columns, 'ifelse(not({Units} > 0), 1, 0)').findings).toEqual([]);
    expect(created(columns, 'ifelse(NOT({Units} > 0), 1, 0)').findings).toEqual([]);
  });
  it('refuses a Null as the second argument of coalesce, whether or not a column named Null exists, and reads {Null} as the column', () => {
    const text = 'coalesce({price}, Null)';
    const price = { name: 'price', qsType: QsType.DECIMAL };
    for (const columns of [[price], [price, { name: 'Null', qsType: QsType.DECIMAL }]]) {
      expect(created(columns, text).findings).toEqual([
        refusal(
          'create-columns-0',
          'CFQ-EXPR-000',
          expect.stringContaining(refusedWord('Null', text)),
        ),
      ]);
    }
    const withNull = [price, { name: 'Null', qsType: QsType.DECIMAL }];
    const braced = created(withNull, 'coalesce({price}, {Null})');
    expect(braced.findings).toEqual([]);
    expect(braced.schema.slice(2)).toEqual([{ name: 'x', qsType: QsType.DECIMAL }]);
    expect(created([price], 'coalesce({price}, null)').findings).toEqual([]);
    expect(created([price], 'coalesce({price}, NULL)').findings).toEqual([]);
  });
  it('refuses a True as the whole created column and as an operand, where a column of that name exists, and reads {True} as the column', () => {
    // A dataset stores a BOOLEAN column as INTEGER, so these are the columns as the simulator reads them.
    const columns = [
      { name: 'Flag', qsType: QsType.INTEGER },
      { name: 'True', qsType: QsType.INTEGER },
    ];
    for (const text of ['True', '{Flag} = True']) {
      expect(created(columns, text).findings).toEqual([
        refusal(
          'create-columns-0',
          'CFQ-EXPR-000',
          expect.stringContaining(refusedWord('True', text)),
        ),
      ]);
    }
    const braced = created(columns, '{True}');
    expect(braced.findings).toEqual([]);
    expect(braced.schema.slice(2)).toEqual([{ name: 'x', qsType: QsType.INTEGER }]);
    expect(created(columns, '{Flag} = {True}').findings).toEqual([]);
  });
  it('reads true and TRUE as the boolean literal, never as the column named True', () => {
    // The two accepted spellings are the literal whether or not a column of that name exists: the created column is a BOOLEAN,
    // not the STRING column True, and the text draws no finding.
    const columns = [{ name: 'True', qsType: QsType.STRING }];
    for (const literal of ['true', 'TRUE']) {
      const read = created(columns, literal);
      expect(read.findings).toEqual([]);
      expect(read.schema.slice(1)).toEqual([{ name: 'x', qsType: QsType.BOOLEAN }]);
    }
  });
  it('reads month as the keyword MONTH, so a column of that name is read as {month}', () => {
    const columns = [{ name: 'month', qsType: QsType.STRING }];
    expect(created(columns, '{month}').schema).toEqual([
      { name: 'month', qsType: QsType.STRING },
      { name: 'x', qsType: QsType.STRING },
    ]);
    expect(created(columns, 'month').findings).toEqual([
      refusal(
        'create-columns-0',
        'CFQ-DATAPREP-006',
        expect.stringContaining('A keyword is not a value expression'),
      ),
    ]);
  });
});
