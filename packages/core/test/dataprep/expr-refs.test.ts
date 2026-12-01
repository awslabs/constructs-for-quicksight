// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  BinaryOp,
  BinaryOperator,
  Expressions,
  Field,
  FieldList,
  Fn,
  Lit,
  Param,
  Raw,
  SortDirection,
  SortKey,
  UnaryOp,
  UnaryOperator,
  UnknownCall,
} from '../../src/expr';
import {
  DATAPREP_AGGREGATE_CALL,
  fieldReferences,
  parameterRefs,
  usesAggregation,
} from '../../src/dataprep/expr-refs';

describe('fieldReferences', () => {
  it('walks a typed tree in left-to-right order without duplicates', () => {
    const e = new BinaryOp(
      BinaryOperator.MUL,
      new Field('Units'),
      new BinaryOp(BinaryOperator.ADD, new Field('Price'), new Field('Units')),
    );
    expect(fieldReferences(e)).toEqual(['Units', 'Price']);
  });
  it('reads a Raw expression through the tokenizer', () => {
    expect(fieldReferences(new Raw("concat('{', {Lost}, '}')"))).toEqual(['Lost']);
  });
  it('separates parameters from columns', () => {
    const e = new BinaryOp(BinaryOperator.EQ, new Field('Region'), new Param('RegionParam'));
    expect(fieldReferences(e)).toEqual(['Region']);
    expect(parameterRefs(e)).toEqual(['RegionParam']);
    expect(parameterRefs(new Raw('{a} = ${P}'))).toEqual(['P']);
  });
  it('ignores literals', () => {
    expect(fieldReferences(Lit.strValue('{not a column}'))).toEqual([]);
  });
  it('walks unary operators, unknown calls, field lists and sort keys', () => {
    expect(fieldReferences(new UnaryOp(UnaryOperator.NEG, new Field('Units')))).toEqual(['Units']);
    expect(fieldReferences(new UnknownCall('mystery', [new Field('Brand')]))).toEqual(['Brand']);
    expect(
      fieldReferences(new SortKey(new FieldList([new Field('Region')]), SortDirection.ASC)),
    ).toEqual(['Region']);
  });
  // This library writes a closing brace inside a name as \} and a backslash at the end of a name as \\, and
  // ends a braced name at the first closing brace that no backslash escapes.
  it('reads the names of Raw text decoded, an opening brace inside a name included', () => {
    expect(fieldReferences(new Raw('{a\\}b} + {Dept\\\\}'))).toEqual(['a}b', 'Dept\\']);
    expect(fieldReferences(new Raw('{a{b} + {c}'))).toEqual(['a{b', 'c']);
  });
  it('reads $name and $aws:name in Raw text as parameters', () => {
    expect(parameterRefs(new Raw("$Region = 'x' AND $aws:user = 'y'"))).toEqual([
      'Region',
      'aws:user',
    ]);
    expect(fieldReferences(new Raw("$Region = 'x'"))).toEqual([]);
  });
  it('holds no field for a Null in a mixed spelling, which no tree is built from, and reads the Raw text of any spelling as its braced references alone', () => {
    // null and NULL are the literal and read no field. A bare Null is refused where it stands, so no parsed tree holds a field
    // that the bare word named; the braced {Null} is the field. The Raw text of the same words reads braced references only, in
    // every spelling. What the service makes of such a word is not confirmed.
    expect(fieldReferences(Expressions.parse('coalesce({Units}, null)'))).toEqual(['Units']);
    expect(fieldReferences(Expressions.parse('coalesce({Units}, NULL)'))).toEqual(['Units']);
    expect(fieldReferences(Expressions.parse('coalesce({Units}, {Null})'))).toEqual([
      'Units',
      'Null',
    ]);
    const refused = Expressions.parseWithDiagnostics('coalesce({Units}, Null)');
    expect(refused.expr).toBeUndefined();
    expect(refused.errors).toHaveLength(1);
    for (const word of ['null', 'NULL', 'Null']) {
      expect(fieldReferences(new Raw(`coalesce({Units}, ${word})`))).toEqual(['Units']);
    }
  });
});

describe('a comment in Raw text is not code', () => {
  // QuickSight's expression grammar reads /* ... */, and // up to the end of its line, as a comment.
  it('reads no reference inside a comment', () => {
    expect(fieldReferences(new Raw('{Units} /* {Old} */ + 1'))).toEqual(['Units']);
    expect(fieldReferences(new Raw('{Units} + 1 // see {notes'))).toEqual(['Units']);
    expect(fieldReferences(new Raw('{Units} + 1 // see {notes}'))).toEqual(['Units']);
    expect(parameterRefs(new Raw('${P} /* ${Q} */ + $R'))).toEqual(['P', 'R']);
  });
  it('reads past a // inside a string literal, which opens no comment', () => {
    // The literal starts first, so the // of the URL is part of it, and the parameter, the columns and the call after it
    // are code.
    const raw = new Raw(
      "concat('https://example.com/?r=', ${Region}, {id}, toString(sum({Units})))",
    );
    expect(fieldReferences(raw)).toEqual(['id', 'Units']);
    expect(parameterRefs(raw)).toEqual(['Region']);
    expect(usesAggregation(raw)).toBe('sum');
    // inside a condition too: the columns before and after the literal are read
    const condition = new Raw("ifelse({u} = 'https://x', {a}, {b})");
    expect(fieldReferences(condition)).toEqual(['u', 'a', 'b']);
  });
  it('reads no call inside a comment, and a comment before the parenthesis is white space', () => {
    expect(usesAggregation(new Raw('sum/**/({Units})'))).toBe('sum');
    expect(usesAggregation(new Raw('{Units} /* was sum({Units}) */'))).toBeUndefined();
    expect(usesAggregation(new Raw('{Units} // was sum({Units})'))).toBeUndefined();
  });
  it('reads nothing after a /* that never closes, and everything before it', () => {
    // This library ends a block comment only at */, so the text after a /* that never closes is part of it.
    expect(fieldReferences(new Raw('{Units} /* {Old}'))).toEqual(['Units']);
    expect(parameterRefs(new Raw('${P} /* ${Q}'))).toEqual(['P']);
    expect(usesAggregation(new Raw('{Units} /* was sum({Units})'))).toBeUndefined();
    expect(fieldReferences(new Raw('{Units} + {Old} /* note'))).toEqual(['Units', 'Old']);
  });
});

describe('usesAggregation', () => {
  it('names an aggregate call in a typed tree', () => {
    expect(usesAggregation(Fn.sum(new Field('Units')))).toBe('sum');
  });
  it('returns undefined for a scalar call', () => {
    expect(usesAggregation(Fn.toStr(new Field('Units')))).toBeUndefined();
  });
  it('reads Raw text with references and literals masked', () => {
    expect(
      usesAggregation(new Raw("ifelse(isNull({Brand}), 'sum (net)', {Brand})")),
    ).toBeUndefined();
    expect(usesAggregation(new Raw("concat('{', toString(sum({Units})), '}')"))).toBe('sum');
    expect(usesAggregation(new Raw('max(ifelse({Units} > 0, {Units}, 0))'))).toBe('max');
    expect(usesAggregation(new Raw('percentileCont({Units}, 50)'))).toBe('percentileCont');
    expect(usesAggregation(new Raw('distinct_count({Brand})'))).toBe('distinct_count');
  });
  it('the Raw pattern is case-insensitive and anchored on the call paren', () => {
    expect(DATAPREP_AGGREGATE_CALL.test('SUM (x)')).toBe(true);
    expect(DATAPREP_AGGREGATE_CALL.test('summary')).toBe(false);
  });
  it('the Raw pattern reads only the separators the tokenizer reads before the call paren', () => {
    for (const between of [' ', '\t', '\r', '\n']) {
      expect(DATAPREP_AGGREGATE_CALL.test(`sum${between}(x)`)).toBe(true);
    }
    expect(DATAPREP_AGGREGATE_CALL.test(`sum${String.fromCodePoint(0xa0)}(x)`)).toBe(false);
  });
});
