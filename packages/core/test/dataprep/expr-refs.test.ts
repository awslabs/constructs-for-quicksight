// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  BinaryOp,
  BinaryOperator,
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
