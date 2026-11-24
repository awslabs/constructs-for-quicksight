// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpressionValidator, Expressions } from '../../src/expr';
import { QsType } from '../../src/types';
import {
  aggregateCalls,
  aggregatingCallSpans,
  columnReferences,
  dynamicTextParameterReferences,
  expressionAggregates,
  fieldAggregates,
  firstNestedAggregate,
  maskReferencesAndLiterals,
  parameterReferences,
  referencesOutsideAggregates,
} from '../../src/rules/expr-text';

describe('tokenizer', () => {
  test('masks references and literals to one placeholder each', () => {
    expect(maskReferencesAndLiterals("ifelse(isNull({Brand}), 'sum (net)', ${P})")).toBe(
      'ifelse(isNull(#), @, #)',
    );
  });
  test('a brace inside a literal opens no reference', () => {
    expect(columnReferences("replace({Brand}, '{', '')")).toEqual(['Brand']);
  });
  test('a {column} inside a literal names no column', () => {
    expect(columnReferences("concat('{Brand}', {Region})")).toEqual(['Region']);
  });
  test('a quote inside a reference opens no literal', () => {
    expect(columnReferences("concat({Brand's Line}, 'x')")).toEqual(["Brand's Line"]);
  });
  test('a stray { before a reference is not part of its name', () => {
    expect(columnReferences('{a + {Brand}')).toEqual(['Brand']);
  });
  test('parameters are not columns and columns are not parameters', () => {
    expect(columnReferences('${Factor} * {units}')).toEqual(['units']);
    expect(parameterReferences('${Factor} * {units}')).toEqual(['Factor']);
  });
  test('a parameter-shaped text inside a literal names no parameter', () => {
    expect(parameterReferences("concat({Brand}, '${not a param}')")).toEqual([]);
  });
  test('dynamic text reads a parameter as <<$name>> and a built-in variable or a column as nothing', () => {
    expect(dynamicTextParameterReferences('Sales for <<$Region>> and <<$Year>>')).toEqual([
      'Region',
      'Year',
    ]);
    expect(dynamicTextParameterReferences('<<$aws:subtotalDimension>> <<Region>> $Region')).toEqual(
      [],
    );
    expect(dynamicTextParameterReferences('<<$Bad Name>> <<$>>')).toEqual([]);
  });
  test('double-quoted literals and backslash escapes are one token', () => {
    expect(maskReferencesAndLiterals('formatDate({d}, "yyyy-MM-dd\\"x")')).toBe('formatDate(#, @)');
  });
});

describe('aggregatingCallSpans', () => {
  const m = maskReferencesAndLiterals;
  test('a plain aggregate counts', () =>
    expect(aggregatingCallSpans(m('sum({x}) > 0'))).toEqual([[0, 6]]));
  test('a level-aware aggregate does not count', () =>
    expect(aggregatingCallSpans(m('sum({x}, [{y}])'))).toEqual([]));
  test('an aggregate of a level-aware aggregate counts (the outer one)', () =>
    expect(aggregatingCallSpans(m('max(sum({x}, [{y}])))'))).toHaveLength(1));
  test('an unclosed call covers nothing', () =>
    expect(aggregatingCallSpans(m('sum({x} > 0'))).toEqual([]));
  test('a window at PRE_AGG does not count', () =>
    expect(aggregatingCallSpans(m('maxOver({x}, [{y}], PRE_AGG)'))).toEqual([]));
  test('the *If family and periodToDate count', () => {
    expect(aggregatingCallSpans(m('sumIf({x}, {f} = 1)'))).toHaveLength(1);
    expect(aggregatingCallSpans(m('periodToDateSum({x}, {d}, WEEK)'))).toHaveLength(1);
    expect(aggregatingCallSpans(m('distinct_count({x})'))).toHaveLength(1);
  });
  test('aggregate text inside a reference is masked away', () =>
    expect(aggregatingCallSpans(m('{Unit Count (Status)} * 1'))).toEqual([]));
});

describe('expressionAggregates and referencesOutsideAggregates', () => {
  test('follows references one hop', () => {
    expect(expressionAggregates('{Total} * 2', { Total: 'sum({sales})' })).toBe(true);
    expect(expressionAggregates('{Plain} * 2', { Plain: '{sales} * 2' })).toBe(false);
  });
  test('a reference cycle neither hangs nor aggregates', () => {
    expect(expressionAggregates('{A}', { A: '{B} + 1', B: '{A} + 1' })).toBe(false);
  });
  test('references after a closed aggregate are outside; an unclosed call covers nothing', () => {
    expect(referencesOutsideAggregates('sum({Amount}) > 0 and {Region Color} = "x"')).toEqual([
      'Region Color',
    ]);
    expect(referencesOutsideAggregates('sum({Amount} > 0 and {Region Color} = "x"')).toEqual([
      'Amount',
      'Region Color',
    ]);
    expect(referencesOutsideAggregates('sum({Amount}, [{Region}]) > 0')).toEqual([
      'Amount',
      'Region',
    ]);
    expect(referencesOutsideAggregates('max(sum({Amount}, [{Region}])) > 0')).toEqual([]);
  });
});

describe('firstNestedAggregate and fieldAggregates', () => {
  const m = maskReferencesAndLiterals;
  test('level-aware is not a nesting violation; a bracket in a nested call is', () => {
    expect(firstNestedAggregate(m('sum({sales}, [{country}])'))).toBeUndefined();
    expect(firstNestedAggregate(m('max(sumOver({a}, [{d}], PRE_AGG))'))).toBe('max');
  });
  test('an unbalanced call counts as a violation', () =>
    expect(firstNestedAggregate(m('sum({x}'))).toBe('sum'));
  test('fieldAggregates walks references and names the owning field', () => {
    const fields = {
      YoY: '{Price} / {Prior} - 1',
      Price: 'sumIf({Revenue}, {Year}) / nullIf(sumIf({units}, {Year}), 0)',
      Prior: '{x}',
    };
    expect(fieldAggregates('YoY', fields)).toEqual({ owner: 'Price', call: 'sumIf' });
    expect(fieldAggregates('Prior', fields)).toBeUndefined();
    expect(fieldAggregates('Window', { Window: 'maxOver({t}, [{c}], PRE_AGG)' })).toBeUndefined();
    expect(
      fieldAggregates('Scaled', { Scaled: '${Factor} * {units}', Factor: 'sum({x})' }),
    ).toBeUndefined();
  });
});

describe('aggregateCalls', () => {
  test('an argument that is more than one bare reference still belongs to the call', () => {
    expect(aggregateCalls('sum({Total} * 2) > 100')).toEqual([
      { func: 'sum', references: ['Total'] },
    ]);
    expect(aggregateCalls('avg(ifelse({f} = 1, {ASP}, 0)) > 0')).toEqual([
      { func: 'avg', references: ['f', 'ASP'] },
    ]);
    expect(aggregateCalls('sumIf({x}, {Total} > 0)')).toEqual([
      { func: 'sumIf', references: ['x', 'Total'] },
    ]);
  });
  test('the function is named as written, with or without a space before the parenthesis', () => {
    expect(aggregateCalls('AVG({F}) = 0')).toEqual([{ func: 'AVG', references: ['F'] }]);
    expect(aggregateCalls('sum ({F}) = 0')).toEqual([{ func: 'sum', references: ['F'] }]);
  });
  test('level-aware calls are included, and only the outermost call of a nest is reported', () => {
    expect(aggregateCalls('sum({x}, [{y}]) > 0')).toEqual([
      { func: 'sum', references: ['x', 'y'] },
    ]);
    expect(aggregateCalls('max(sum({a}, [{b}])) > 0')).toEqual([
      { func: 'max', references: ['a', 'b'] },
    ]);
  });
  test('sibling calls are each reported, and a repeated reference is listed once per call', () => {
    expect(aggregateCalls('sum({a} + {a}) + count({b}) > 0')).toEqual([
      { func: 'sum', references: ['a'] },
      { func: 'count', references: ['b'] },
    ]);
  });
  test('aggregate text inside a string literal or a reference is no call', () => {
    expect(aggregateCalls("{Status} = 'sum({Total})'")).toEqual([]);
    expect(aggregateCalls('{Unit Count (Status)} * 1')).toEqual([]);
    expect(aggregateCalls('sum(${Factor})')).toEqual([{ func: 'sum', references: [] }]);
  });
  test('an unclosed call is no call, and a closed call after it is still read', () => {
    expect(aggregateCalls('sum({x} > 0')).toEqual([]);
    expect(aggregateCalls('sum({x} > 0 and max({y})')).toEqual([
      { func: 'max', references: ['y'] },
    ]);
  });
  test('a reference named like an inherited property is an ordinary name', () => {
    expect(aggregateCalls('sum({constructor})')).toEqual([
      { func: 'sum', references: ['constructor'] },
    ]);
  });
});

describe('lookups by a name taken from the definition', () => {
  const NAMES = ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty'];
  test.each(NAMES)('%s is no calculated field of an empty table', (name) => {
    expect(expressionAggregates(`{${name}} * 2`, {})).toBe(false);
    expect(fieldAggregates(name, {})).toBeUndefined();
    expect(fieldAggregates('A', { A: `{${name}} + 1` })).toBeUndefined();
  });
  test.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty'])(
    '%s as a calculated field is read like any other',
    (name) => {
      const fields = { [name]: 'sum({x})' };
      expect(expressionAggregates(`{${name}} * 2`, fields)).toBe(true);
      expect(fieldAggregates(name, fields)).toEqual({ owner: name, call: 'sum' });
    },
  );
  test('a field whose value is not a string is not read', () => {
    const fields = { A: 5 as unknown as string, B: { x: 1 } as unknown as string };
    expect(expressionAggregates('{A} + {B}', fields)).toBe(false);
    expect(fieldAggregates('A', fields)).toBeUndefined();
    expect(fieldAggregates('B', fields)).toBeUndefined();
  });
});

describe('expressionAggregates cost', () => {
  /** `size` fields, each reading the next one twice; every read of a field's text is counted and capped. */
  const chain = (size: number) => {
    const reads = { count: 0 };
    const fields: Record<string, string> = {};
    for (let i = 0; i < size; i++) {
      const next = `f${i + 1}`;
      const text = i === size - 1 ? '{x} + 1' : `ifelse(isNull({${next}}), 0, {${next}})`;
      Object.defineProperty(fields, `f${i}`, {
        enumerable: true,
        configurable: true,
        get: () => {
          reads.count += 1;
          if (reads.count > 4 * size) throw new Error('read budget exceeded');
          return text;
        },
      });
    }
    return { fields, reads };
  };
  test('a chain of 25 fields that read the next field twice is read once per field', () => {
    const { fields, reads } = chain(25);
    expect(expressionAggregates('{f0}', fields)).toBe(false);
    expect(reads.count).toBeLessThanOrEqual(2 * 25);
  });
  test('a chain whose last field aggregates is found through the same single pass', () => {
    const { fields, reads } = chain(25);
    Object.defineProperty(fields, 'f24', { enumerable: true, value: 'sum({x})' });
    expect(expressionAggregates('{f0}', fields)).toBe(true);
    expect(reads.count).toBeLessThanOrEqual(2 * 25);
  });
  test('a field that two fields read is read once', () => {
    const { fields, reads } = chain(3);
    Object.defineProperty(fields, 'f2', { enumerable: true, value: 'max({x})' });
    expect(expressionAggregates('{f0} + {f0}', fields)).toBe(true);
    expect(reads.count).toBeLessThanOrEqual(2 * 3);
  });
});

describe('finding path grammar', () => {
  const grammar = /^\$(\.[A-Za-z_]+|\[\d+\])*$/;

  test('every ExpressionValidator finding path is a dotted path', () => {
    const validator = new ExpressionValidator();
    const paths = [
      'in({Brand}, {Region})',
      'sum(sum({Amount}))',
      'ifelse(1, 2, 3)',
      'dateDiff({Amount}, {Order Date})',
    ].flatMap((text) =>
      validator
        .validate(Expressions.parse(text), {
          schema: [
            { name: 'Brand', qsType: QsType.STRING },
            { name: 'Region', qsType: QsType.STRING },
            { name: 'Amount', qsType: QsType.DECIMAL },
            { name: 'Order Date', qsType: QsType.DATETIME },
          ],
          parameters: [],
          aggregationAllowed: true,
        })
        .map((f) => f.path),
    );
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) expect(p).toMatch(grammar);
  });

  test('the ExpressionError doc names the dotted grammar, not a JSON pointer', () => {
    const source = readFileSync(join(__dirname, '..', '..', 'src', 'errors.ts'), 'utf8');
    const start = source.indexOf('export class ExpressionError');
    const doc = source.slice(source.lastIndexOf('/**', start), start);
    expect(doc).toContain('dotted');
    expect(doc).not.toContain('JSON pointer');
    expect(doc).not.toContain('JSONPath');
  });
});
