// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionValidator, Expressions, TypeInference } from '../../src/expr';
import type { ExpressionContext } from '../../src/expr';
import { QsType } from '../../src/types';

// MEAS-13 (docs/measurements/MEAS-13.md): the service refused a window call over an aggregate at
// PRE_AGG and PRE_FILTER, refused a window call over a partitioned aggregate at every level, and
// accepted a window call over a plain aggregate at the default level.

const schema = [
  { name: 'Units', qsType: QsType.DECIMAL },
  { name: 'Region', qsType: QsType.STRING },
  { name: 'Brand', qsType: QsType.STRING },
];
const ti = new TypeInference();
const v = new ExpressionValidator();
const ctx: ExpressionContext = { schema, parameters: [], aggregationAllowed: true };
const ids = (text: string) => v.validate(Expressions.parse(text), ctx).map((f) => f.ruleId);
const infers = (text: string) => ti.infer(Expressions.parse(text), schema, []);

const accepted = ['sumOver(sum({Units}), [{Region}])'];
const refused = [
  'sumOver(sum({Units}), [{Region}], PRE_AGG)',
  'sumOver(sum({Units}), [{Region}], PRE_FILTER)',
  'sumOver(sum({Units}, [{Brand}]), [{Region}], PRE_AGG)',
  'sumOver(sum({Units}, [{Brand}]), [{Region}], PRE_FILTER)',
  'sumOver(sum({Units}, [{Brand}]), [{Region}])',
  // Only sumOver was sent to the service (MEAS-13); the nesting check judges the whole window family alike, so this row pins the
  // rule's reading of another window call, which the record marks NOT MEASURED.
  'avgOver(sum({Units}, [{Brand}]), [{Region}])',
];

describe('MEAS-13: a window call over an aggregate', () => {
  it.each(refused)('refuses %s with CFQ-EXPR-005 alone in the validator', (text) => {
    expect(ids(text)).toEqual(['CFQ-EXPR-005']);
  });

  it.each(refused)('refuses %s in the type check, citing the nested table calculation', (text) => {
    expect(() => infers(text)).toThrow(/Nested table calculation: (?:sum|avg)Over\(sum\(/);
  });

  it.each(accepted)('accepts %s', (text) => {
    expect(ids(text)).toEqual([]);
    expect(infers(text)).toBe(QsType.DECIMAL);
  });

  it('refuses another window call over a partitioned aggregate in the validator, NOT MEASURED for that call', () => {
    expect(ids('avgOver(sum({Units}, [{Brand}]), [{Region}])')).toEqual(['CFQ-EXPR-005']);
    expect(ids('avgOver(sum({Units}), [{Region}], PRE_AGG)')).toEqual(['CFQ-EXPR-005']);
  });

  it('accepts a plain aggregate with a partition list outside a window call', () => {
    expect(ids('sum({Units}, [{Brand}])')).toEqual([]);
    expect(ids('max(sum({Units}, [{Brand}]))')).toEqual([]);
  });

  it('accepts a window call over a field at a pre level', () => {
    expect(ids('sumOver({Units}, [{Region}], PRE_AGG)')).toEqual([]);
  });
});
