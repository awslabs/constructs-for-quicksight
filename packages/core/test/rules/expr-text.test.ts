// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpressionValidator, Expressions } from '../../src/expr';
import { textParameterNames } from '../../src/expr/tokens';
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
  textParameterReferences,
} from '../../src/rules/expr-text';
import {
  CPU_CEILING_SECONDS,
  LINEAR_RATIO_LIMIT,
  cpuSeconds,
  cpuTimed,
  leastCpuSeconds,
} from '../expr/cpu-time';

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
  // This library ends a braced name at the first closing brace that no backslash escapes, so an opening
  // brace before that closing brace is part of the name.
  test('an opening brace before the closing brace is part of the name', () => {
    expect(columnReferences('{a + {Brand}')).toEqual(['a + {Brand']);
  });
  test('an opening brace may stand anywhere in a name, and an opening brace that is never closed reads nothing', () => {
    expect(columnReferences('{a{b} + {c}')).toEqual(['a{b', 'c']);
    expect(parameterReferences('${a{b} * 2')).toEqual(['a{b']);
    expect(columnReferences('{a{ + {b')).toEqual([]);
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
  // This library writes a closing brace inside a name as \} and a backslash before a backslash, a
  // closing brace or the end of the name as \\.
  test('an escaped name is one reference and is read decoded', () => {
    expect(maskReferencesAndLiterals('{a\\}b} + {c\\\\}')).toBe('# + #');
    expect(columnReferences('{a\\}b} + {c\\\\}')).toEqual(['a}b', 'c\\']);
    expect(parameterReferences('${p} * {a\\}b}')).toEqual(['p']);
  });
  test('$name and $aws:name are parameter references, and a dollar sign with no name is none', () => {
    expect(maskReferencesAndLiterals('$Region + $aws:user + $ + $1')).toBe('# + # + $ + $1');
    expect(parameterReferences('$Region + $aws:user + {units}')).toEqual(['Region', 'aws:user']);
    expect(columnReferences('$Region + $aws:user + {units}')).toEqual(['units']);
    expect(parameterReferences("concat({Brand}, '$not')")).toEqual([]);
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

describe('aggregateCalls and referencesOutsideAggregates read each name decoded', () => {
  // This library writes the column a}b as {a\}b} and the column Dept\ as {Dept\\}.
  test('a name written with an escape is the name it spells', () => {
    expect(aggregateCalls('AVG({a\\}b}) = 0')).toEqual([{ func: 'AVG', references: ['a}b'] }]);
    expect(aggregateCalls('sum({Dept\\\\}) > 0')).toEqual([
      { func: 'sum', references: ['Dept\\'] },
    ]);
    expect(aggregateCalls('sum({a{b}) > 0')).toEqual([{ func: 'sum', references: ['a{b'] }]);
    expect(referencesOutsideAggregates('{Dept\\\\} = "x" and sum({a\\}b}) > 0')).toEqual([
      'Dept\\',
    ]);
    expect(referencesOutsideAggregates('{a\\}b} > 0')).toEqual(['a}b']);
  });
});

describe('a character of the expression that equals a placeholder takes no reference place', () => {
  // The readers mark each reference and literal with a placeholder character of their own and find a reference by where its
  // mark stands, so the same character written in the expression itself is an ordinary character.
  const C1 = String.fromCharCode(1);
  const C2 = String.fromCharCode(2);
  test('aggregateCalls lists the references inside each call and no other', () => {
    expect(aggregateCalls('sum(' + C1 + ') + {a}')).toEqual([{ func: 'sum', references: [] }]);
    expect(aggregateCalls('sum(' + C2 + ') + {a}')).toEqual([{ func: 'sum', references: [] }]);
    expect(aggregateCalls('sum({a} ' + C1 + ') + {b}')).toEqual([
      { func: 'sum', references: ['a'] },
    ]);
  });
  test('referencesOutsideAggregates names each reference outside every call by its own name', () => {
    expect(referencesOutsideAggregates('sum(' + C1 + ') + {a}')).toEqual(['a']);
    expect(referencesOutsideAggregates('sum(' + C2 + ') + {a}')).toEqual(['a']);
    expect(referencesOutsideAggregates('sum({a} ' + C1 + ') + {b}')).toEqual(['b']);
  });
});

describe('a comment is not code to the rule-side readers', () => {
  // QuickSight's expression grammar reads /* ... */, and // up to the end of its line, as a comment.
  test('a reference inside a comment is not read', () => {
    expect(columnReferences('{a} // {b}')).toEqual(['a']);
    expect(columnReferences('{a} /* {b} */ + {c}')).toEqual(['a', 'c']);
    expect(parameterReferences('${p} /* ${q} */ + $r // $s')).toEqual(['p', 'r']);
  });
  test('a call inside a comment is no aggregate call, and a comment before a parenthesis is white space', () => {
    expect(aggregateCalls('{a} // was sum({a})')).toEqual([]);
    expect(aggregateCalls('{a} /* sum({b}) */ + max({c})')).toEqual([
      { func: 'max', references: ['c'] },
    ]);
    expect(aggregateCalls('sum/**/({Units}) > 0')).toEqual([
      { func: 'sum', references: ['Units'] },
    ]);
  });
  test('a reference or a parenthesis inside a comment moves no reference outside an aggregate', () => {
    expect(referencesOutsideAggregates('sum({a}) > 0 // {b}')).toEqual([]);
    expect(referencesOutsideAggregates('sum({a} /* ) */ + {b}) > 0')).toEqual([]);
  });
  test('nothing after a /* that never closes is read, and everything before it is', () => {
    // This library ends a block comment only at */, so the text after a /* that never closes is part of it.
    expect(columnReferences('{a} /* {b}')).toEqual(['a']);
    expect(parameterReferences('${p} /* ${q} $r')).toEqual(['p']);
    expect(aggregateCalls('{a} /* was sum({a})')).toEqual([]);
    expect(referencesOutsideAggregates('{a} > 0 /* {b}')).toEqual(['a']);
    expect(aggregateCalls('sum({a}) > 0 /* {b}')).toEqual([{ func: 'sum', references: ['a'] }]);
  });
});

describe('to the rule-side readers a // inside a literal or a name is text, and a quote inside a comment opens no literal', () => {
  // QuickSight's expression grammar takes whichever starts first, a literal, a braced name or a comment, and reads it whole, so
  // a // inside a literal or a name opens no comment, and a quote inside a comment opens no literal that could take a later
  // reference into it.
  test('columnReferences', () => {
    expect(columnReferences("concat('https://x/', {id})")).toEqual(['id']);
    expect(columnReferences('{a // b} + {c}')).toEqual(['a // b', 'c']);
    expect(columnReferences("{a} /* it's */ + {b} /* that's all */")).toEqual(['a', 'b']);
    expect(columnReferences("{a} // it's\n+ {b} + 'x'")).toEqual(['a', 'b']);
  });
  test('parameterReferences', () => {
    expect(parameterReferences("concat('https://x/', ${id})")).toEqual(['id']);
    expect(parameterReferences('${a // b} + ${c}')).toEqual(['a // b', 'c']);
    expect(parameterReferences("${a} /* it's */ + ${b} /* that's all */")).toEqual(['a', 'b']);
    expect(parameterReferences("$a // it's\n+ $b + 'x'")).toEqual(['a', 'b']);
  });
  test('aggregateCalls', () => {
    const both = [
      { func: 'sum', references: ['a'] },
      { func: 'max', references: ['b'] },
    ];
    expect(aggregateCalls("concat('https://x/', sum({id}))")).toEqual([
      { func: 'sum', references: ['id'] },
    ]);
    expect(aggregateCalls('sum({a // b}) + max({c})')).toEqual([
      { func: 'sum', references: ['a // b'] },
      { func: 'max', references: ['c'] },
    ]);
    expect(aggregateCalls("sum({a}) /* it's */ + max({b}) /* that's all */")).toEqual(both);
    expect(aggregateCalls("sum({a}) // it's\n+ max({b}) + 'x'")).toEqual(both);
  });
});

describe('the rule-side readers take no account of how a keyword word is spelled', () => {
  // The parser reads AND, OR, NOT, TRUE, FALSE and NULL all in upper case or all in lower case, and a level, a period or a comparison
  // mode in upper or lower case. These readers never parse: they read the {name} references and the names of the aggregating calls,
  // so two texts that differ only in the spelling of such a word read alike. CFQ-FORMAT-002, CFQ-FORMAT-003, CFQ-MEASURE-001,
  // CFQ-DATASET-003 and the builders that read a calculated field's references stand on these readers.
  test.each(['AND', 'and', 'And', 'aNd'])('an %s between two comparisons', (word) => {
    const text = `sum({a}) > 0 ${word} {b} = 1`;
    expect(columnReferences(text)).toEqual(['a', 'b']);
    expect(aggregateCalls(text)).toEqual([{ func: 'sum', references: ['a'] }]);
    expect(referencesOutsideAggregates(text)).toEqual(['b']);
    expect(expressionAggregates(text, {})).toBe(true);
  });
  test.each(['NULL', 'null', 'Null'])('a %s beside a reference', (word) => {
    expect(columnReferences(`ifelse({a} = ${word}, {b}, {c})`)).toEqual(['a', 'b', 'c']);
  });
  test.each(['MONTH', 'month', 'Month'])('a %s in the period slot of a call', (word) => {
    expect(columnReferences(`periodToDateSum({a}, {d}, ${word})`)).toEqual(['a', 'd']);
  });
});

describe('textParameterReferences', () => {
  test('a text that is not an expression reads a parameter only as ${name}, and a // in it is text', () => {
    expect(textParameterReferences('Sales ($K) for ${Region}')).toEqual(['Region']);
    expect(textParameterReferences('Signed in as $aws:user')).toEqual([]);
    expect(textParameterReferences('https://example.com/report?region=${Region}')).toEqual([
      'Region',
    ]);
    expect(textParameterReferences('${a{b} and ${c}')).toEqual(['a{b', 'c']);
  });
  test('a ${name} that follows an opening brace is read, and braces with no ${ in them read nothing', () => {
    // A text reads a parameter only as ${name}, wherever that stands: a brace before it is text.
    expect(textParameterReferences('https://example.com/q?f={${p}}')).toEqual(['p']);
    expect(textParameterReferences('{"region": ${p}}')).toEqual(['p']);
    expect(textParameterReferences('div { width: ${w}px }')).toEqual(['w']);
    expect(textParameterReferences('https://example.com/q?f={p}')).toEqual([]);
    expect(textParameterReferences('{"region": p}')).toEqual([]);
    expect(textParameterReferences('div { width: 10px }')).toEqual([]);
  });
  test('a quote in a text opens no literal, so a ${name} between two quotes is read', () => {
    expect(textParameterReferences("Brand's ${p} and Company's")).toEqual(['p']);
  });
  test('an unclosed ${ runs to the next closing brace that no backslash escapes, the deliberate mirror of the expression grammar', () => {
    // So "Price ${ and ${p}" reads the one parameter " and ${p", as an expression reads `${ and ${p}`, and CFQ-PARAMS-004 then
    // warns that p is unused although the text names it.
    expect(textParameterReferences('Price ${ and ${p}')).toEqual([' and ${p']);
    expect(textParameterNames('Price ${ and ${p}')).toEqual([' and ${p']);
    expect(parameterReferences('${ and ${p}')).toEqual([' and ${p']);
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

describe('the rule-side readers read a text in linear time', () => {
  // A row whose text a plain reader would read in quadratic time also reads a quarter of that text: the whole may cost at most
  // LINEAR_RATIO_LIMIT times as much CPU time as the quarter, which is what shows the work is linear. Every read is held to
  // CPU_CEILING_SECONDS, which is checked once the read returns, so it reports a slow finish and cannot interrupt a call that
  // does not finish. CPU time, not wall time, which moves far less on a loaded runner; the margin that LINEAR_RATIO_LIMIT (8)
  // leaves above 4 covers what still moves it, such as cache misses.
  /**
   * What `run` gives for `text`, after checking that `run` over `text` costs at most LINEAR_RATIO_LIMIT times what it costs over
   * `quarter` (a quarter of the text, of the same shape) in the least CPU time of five rounds. The quarter and then the text are
   * each read once first and held to the ceiling, so a reader that costs the square of the length fails on one read.
   */
  const linearRead = <T>(run: (text: string) => T, quarter: string, text: string): T => {
    expect(cpuSeconds(() => run(quarter))).toBeLessThan(CPU_CEILING_SECONDS);
    const { result, seconds } = cpuTimed(() => run(text));
    expect(seconds).toBeLessThan(CPU_CEILING_SECONDS);
    const [small, large] = leastCpuSeconds([() => run(quarter), () => run(text)]);
    expect(large / Math.max(small, 0.001)).toBeLessThanOrEqual(LINEAR_RATIO_LIMIT);
    return result;
  };

  // An opening brace may stand inside a name, so a plain read of the reference pattern is quadratic on the first four texts:
  // every opening brace with no closing brace after it scans to the end of the text. The readers take each text in one pass.
  const read = (text: string) => ({
    columns: columnReferences(text),
    parameters: parameterReferences(text),
    textParameters: textParameterReferences(text),
    aggregates: aggregateCalls(text),
    outside: referencesOutsideAggregates(text),
  });
  const none: ReturnType<typeof read> = {
    columns: [],
    parameters: [],
    textParameters: [],
    aggregates: [],
    outside: [],
  };
  test.each([
    ['an opening brace 250,000 times', '{', 250_000],
    ['an opening brace, a letter and a backslash 83,333 times', '{a\\', 83_333],
    ['a dollar sign and an opening brace 125,000 times', '${', 125_000],
    ['an opening brace and an escaped closing brace 83,333 times', '{\\}', 83_333],
  ])('%s, in linear time', (_title, unit, count) => {
    expect(linearRead(read, unit.repeat(Math.floor(count / 4)), unit.repeat(count))).toEqual(none);
  });
  const braces = '{'.repeat(249_998);
  const names = Array.from({ length: 41_666 }, () => 'a');
  test.each([
    [
      'an opening brace 249,999 times and then one closing brace',
      '{'.repeat(249_999) + '}',
      { ...none, columns: [braces], outside: [braces] },
    ],
    [
      'the reference {a} and a plus sign 41,666 times',
      '{a} + '.repeat(41_666),
      { ...none, columns: names, outside: names },
    ],
  ])('%s, within the CPU ceiling', (_title, text, expected) => {
    const { result, seconds } = cpuTimed(() => read(text));
    expect(seconds).toBeLessThan(CPU_CEILING_SECONDS);
    expect(result).toEqual(expected);
  });

  // An aggregate call read by scanning on from its own parenthesis to the one that closes it costs the text's length each, so a
  // text of unclosed or nested calls is read in quadratic time that way. The aggregate readers take every call from one pass over
  // the parentheses, and every reference finds its place among the calls in one more pass.
  const calls = (text: string) => ({
    spans: aggregatingCallSpans(text),
    aggregates: aggregateCalls(text),
    nested: firstNestedAggregate(text),
    outside: referencesOutsideAggregates(text),
  });
  test.each([
    [
      'sum( 62,500 times, so no call closes',
      (count: number) => 'sum('.repeat(count),
      62_500,
      { spans: [], aggregates: [], nested: 'sum', outside: [] },
    ],
    [
      'sum( 27,000 times, then x and ,[a]) 27,000 times, so every call is level-aware',
      (count: number) => 'sum('.repeat(count) + 'x' + ',[a])'.repeat(count),
      27_000,
      { spans: [], aggregates: [{ func: 'sum', references: [] }], nested: undefined, outside: [] },
    ],
  ])('%s, in linear time', (_title, make, count, expected) => {
    expect(linearRead(calls, make(Math.floor(count / 4)), make(count))).toEqual(expected);
  });
  // Every reference finds its place among the spans in one pass, so the whole text costs about four times its quarter; a reader
  // that tests each reference against the spans before it costs about sixteen times as much, which the ratio refuses.
  test('sum({a}) and a plus sign 40,000 times, then {b}: one span per call, b alone outside them, in linear time', () => {
    const sweep = (count: number) => 'sum({a}) + '.repeat(count) + '{b}';
    const readSweep = (text: string) => ({
      outside: referencesOutsideAggregates(text),
      spans: aggregatingCallSpans(maskReferencesAndLiterals(text)),
    });
    const text = sweep(40_000);
    const { outside, spans } = linearRead(readSweep, sweep(10_000), text);
    expect(text).toHaveLength(440_003);
    expect(outside).toEqual(['b']);
    expect(spans).toHaveLength(40_000);
    expect(spans[0]).toEqual([0, 6]);
    expect(spans[39_999]).toEqual([359_991, 359_997]);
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
