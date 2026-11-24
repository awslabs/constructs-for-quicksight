// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import { FormulaFile } from '../../src/formula/file';

test('slug lowercases, spells & as and, folds every other run of other characters to one dash; a name with no ASCII alphanumeric slugs to x', () => {
  expect(FormulaFile.slug('Sales Dash')).toBe('sales-dash');
  expect(FormulaFile.slug('SalesDash')).toBe('salesdash');
  expect(FormulaFile.slug('Sales & Returns (EU)')).toBe('sales-and-returns-eu');
  expect(FormulaFile.slug('Supply & Demand')).toBe('supply-and-demand');
  expect(FormulaFile.slug('vendor_analytics')).toBe('vendor-analytics');
  expect(FormulaFile.slug('  Mixed.Case/Name  ')).toBe('mixed-case-name');
  expect(FormulaFile.slug('café déjà')).toBe('caf-d-j'); // the class is ASCII: the allowlist is
  expect(FormulaFile.slug('***')).toBe('x'); // never empty, so fileName() always matches PATTERN
  expect(FormulaFile.slug('売上')).toBe('x');
});

test('slug reads an ampersand entity as an ampersand', () => {
  expect(FormulaFile.slug('Sales &amp; Returns')).toBe('sales-and-returns');
  expect(FormulaFile.slug('A&amp;B')).toBe('a-and-b');
  expect(FormulaFile.slug('Sales & Returns')).toBe('sales-and-returns');
});

test('slug is at most 40 characters and never ends in a dash after the cut', () => {
  expect(FormulaFile.slug('a'.repeat(60))).toBe('a'.repeat(40));
  expect(FormulaFile.slug('x'.repeat(39) + ' y')).toBe('x'.repeat(39)); // the cut would leave 39 x's and a dash
  expect(FormulaFile.slug('x'.repeat(40) + ' y')).toBe('x'.repeat(40));
  const long = FormulaFile.fileName('a'.repeat(60), { a: 1 });
  expect(long).toMatch(new RegExp(FormulaFile.PATTERN));
  expect(long).toHaveLength(40 + 1 + 12 + 5); // slug, dash, hash, ".json"
});

test('slug is idempotent over mixed case, spaces, punctuation, non-ASCII and an already-slugged name', () => {
  for (const name of [
    'Sales Dash',
    'SALES  dash',
    'Sales & Returns (EU)',
    'Umsätze 2026',
    '売上',
    'already-slugged',
    '--leading-and-trailing--',
    'a'.repeat(60),
    'x'.repeat(39) + ' y',
  ]) {
    expect(FormulaFile.slug(FormulaFile.slug(name))).toBe(FormulaFile.slug(name));
    expect(FormulaFile.fileName(name, { a: 1 })).toBe(
      FormulaFile.fileName(FormulaFile.slug(name), { a: 1 }),
    );
  }
});

test('serialize is compact key-sorted JSON and fileName is <slug>-<12 hex of sha256(serialize(body))>.json', () => {
  const body = { d: [], dashboards: [{ name: 'Sales' }], topics: [], cadences: [] };
  const sorted = '{"cadences":[],"d":[],"dashboards":[{"name":"Sales"}],"topics":[]}';
  expect(FormulaFile.serialize(body)).toBe(sorted);
  const hash = createHash('sha256').update(sorted).digest('hex').slice(0, 12);
  expect(FormulaFile.fileName('Sales Dash', body)).toBe(`sales-dash-${hash}.json`);
  expect(FormulaFile.fileName('売上', body)).toBe(`x-${hash}.json`); // the empty-slug fallback
  expect(FormulaFile.fileName('Sales Dash', { ...body, topics: [{ name: 't' }] })).not.toBe(
    FormulaFile.fileName('Sales Dash', body),
  );
});

test('serialize escapes every non-ASCII character as \\uXXXX, so the hash is over the bytes an ASCII writer puts on disk', () => {
  expect(FormulaFile.serialize({ t: 'é' })).toBe('{"t":"\\u00e9"}');
  expect(FormulaFile.serialize({ t: '売上' })).toBe('{"t":"\\u58f2\\u4e0a"}');
  expect(FormulaFile.serialize({ t: '😀' })).toBe('{"t":"\\ud83d\\ude00"}'); // one escape per UTF-16 code unit
  expect(FormulaFile.serialize({ b: 1, a: [true, null, 'x'] })).toBe('{"a":[true,null,"x"],"b":1}'); // keys sorted, array order kept, compact
  expect(JSON.parse(FormulaFile.serialize({ t: 'é' }))).toEqual({ t: 'é' });
  const hash = createHash('sha256').update('{"t":"\\u00e9"}').digest('hex').slice(0, 12);
  expect(FormulaFile.fileName('t', { t: 'é' })).toBe(`t-${hash}.json`);
});

test('the file name does not depend on member order: top-level keys moved, nested structs reordered', () => {
  const body = {
    d: [
      {
        name: 'Orders',
        title: 'Orders',
        cols: [{ n: 'a', t: 'STRING', r: 'DIMENSION', d: 'x' }],
        dashboard: 'sales',
        flt: 2,
      },
    ],
    dashboards: [
      {
        name: 'Sales',
        id: 'sales',
        sheets: ['S'],
        formulas: [{ n: 'f', t: 'DECIMAL', l: 'x' }],
      },
    ],
    topics: [],
    cadences: [{ n: 'daily', s: 'daily', cron: '0 6 * * ? *' }],
  };
  // what a struct rebuilt in another language's member order looks like: every object's keys in a different order
  const rebuilt = {
    cadences: [{ cron: '0 6 * * ? *', s: 'daily', n: 'daily' }],
    topics: [],
    dashboards: [
      {
        formulas: [{ l: 'x', t: 'DECIMAL', n: 'f' }],
        sheets: ['S'],
        id: 'sales',
        name: 'Sales',
      },
    ],
    d: [
      {
        flt: 2,
        dashboard: 'sales',
        cols: [{ d: 'x', r: 'DIMENSION', t: 'STRING', n: 'a' }],
        title: 'Orders',
        name: 'Orders',
      },
    ],
  };
  expect(JSON.stringify(rebuilt)).not.toBe(JSON.stringify(body)); // control: the two really differ in member order
  expect(FormulaFile.serialize(rebuilt)).toBe(FormulaFile.serialize(body));
  expect(FormulaFile.fileName('Sales', rebuilt)).toBe(FormulaFile.fileName('Sales', body));
});

test('sorting keeps array order, drops undefined members like JSON.stringify, and keeps a __proto__ key as an entry', () => {
  expect(FormulaFile.serialize({ l: [{ b: 2, a: 1 }, { a: 3 }] })).toBe(
    '{"l":[{"a":1,"b":2},{"a":3}]}',
  );
  expect(FormulaFile.serialize({ l: ['b', 'a'] })).toBe('{"l":["b","a"]}'); // arrays are not sorted
  expect(FormulaFile.serialize({ b: undefined, a: 1 })).toBe('{"a":1}');
  const withProto = JSON.parse('{"z":1,"__proto__":{"y":2}}') as { [key: string]: unknown };
  expect(FormulaFile.serialize(withProto)).toBe('{"__proto__":{"y":2},"z":1}');
  // a different value under the same keys is still a different file
  expect(FormulaFile.fileName('t', { a: 1, b: 2 })).not.toBe(
    FormulaFile.fileName('t', { a: 2, b: 1 }),
  );
});

test('an array hole reads null, as JSON.stringify writes it', () => {
  const sparse = [1, , 3];
  expect(FormulaFile.serialize({ l: sparse })).toBe(JSON.stringify({ l: sparse }));
  expect(FormulaFile.serialize({ l: sparse })).toBe('{"l":[1,null,3]}');
  expect(FormulaFile.serialize({ l: new Array(2) })).toBe('{"l":[null,null]}');
  // a hole inside a nested array, and next to an undefined element, which also reads null
  const nested = [[, { a: 1 }], undefined];
  expect(FormulaFile.serialize({ l: nested })).toBe(JSON.stringify({ l: nested }));
  // the text is valid JSON whatever the holes are
  expect(() => JSON.parse(FormulaFile.serialize({ l: new Array(3) }))).not.toThrow();
  // control: the earlier map-and-join shape wrote the hole as an empty string, which is not JSON
  const mapped = `[${sparse.map((item) => JSON.stringify(item)).join(',')}]`;
  expect(mapped).toBe('[1,,3]');
  expect(() => JSON.parse(mapped)).toThrow();
});

test('the text of any body parses back to a value that serializes to the same text', () => {
  // the publishing path hashes the parse of the one serialization, so this must hold for every body
  const bodies: { [key: string]: unknown }[] = [
    { '10': 1, '9': 2, b: [{ '2024': 'x', '999': 'y' }] },
    JSON.parse('{"z":1,"__proto__":{"y":2}}'),
    { s: '\ud800 lone and é and \u007f and 😀', n: [-0, 1e21, 1.5, 1234567890, 0.1] },
    { d: new Date(0), t: { toJSON: () => ({ q: 2, p: 1 }) }, u: undefined, a: [undefined, NaN] },
  ];
  for (const body of bodies) {
    const text = FormulaFile.serialize(body as { [key: string]: unknown });
    expect(FormulaFile.serialize(JSON.parse(text))).toBe(text);
  }
});

test('U+007F is escaped like every other character outside space..~', () => {
  const u = (code: number) => '\\' + 'u' + code.toString(16).padStart(4, '0');
  expect(FormulaFile.serialize({ a: '\u007f', '\u007f': 1, b: '~' })).toBe(
    // keys are ordered before they are escaped: 'a' (0x61) and 'b' come before U+007F
    `{"a":"${u(0x7f)}","b":"~","${u(0x7f)}":1}`,
  );
});

// The cross-tool rule: for a body inside the documented domain, the bytes equal what Python's
// json.dumps(body, sort_keys=True, separators=(',', ':')) writes with its default ensure_ascii=True (ASCII only,
// space..~ written as itself, everything else a lowercase four-digit escape per UTF-16 code unit).
// ensure_ascii=False would write the characters themselves and hash different bytes.
test('keys are written in UTF-16 code-unit order at every depth, integer-like keys included', () => {
  const sorted = '{"10":1,"9":2,"b":3}';
  expect(FormulaFile.serialize({ '10': 1, '9': 2, b: 3 })).toBe(sorted);
  expect(FormulaFile.serialize({ b: 3, '9': 2, '10': 1 })).toBe(sorted); // insertion order is irrelevant
  expect(FormulaFile.serialize({ l: [{ '2024': 1, '999': 2, a: { '10': 'x', '9': 'y' } }] })).toBe(
    '{"l":[{"2024":1,"999":2,"a":{"10":"x","9":"y"}}]}',
  );
  // the name hashes those bytes, not the engine's own key order
  const hash = createHash('sha256').update(sorted).digest('hex').slice(0, 12);
  expect(FormulaFile.fileName('t', { b: 3, '9': 2, '10': 1 })).toBe(`t-${hash}.json`);
});

test('a body inside the documented domain serializes to the bytes Python wrote for it', () => {
  const u = (code: number) => '\\' + 'u' + code.toString(16).padStart(4, '0');
  // Written by Python 3.12 on the development host: json.dumps(body, sort_keys=True, separators=(',', ':')) over this body,
  // with chr(233) = e acute, chr(127) = DEL and chr(0x1f600) built in the interpreter, not typed.
  const python =
    '{"10":1,"9":"x","b":[1,2,{"a":"' +
    u(0x7f) +
    '","z":"' +
    u(0xe9) +
    '"}],"n":[0,-5,1234567890,true,null],"s":"caf' +
    u(0xe9) +
    ' ' +
    u(0xd83d) +
    u(0xde00) +
    '"}';
  const body = {
    b: [1, 2, { z: String.fromCodePoint(233), a: String.fromCodePoint(127) }],
    '10': 1,
    '9': 'x',
    s: 'caf' + String.fromCodePoint(233) + ' ' + String.fromCodePoint(0x1f600),
    n: [0, -5, 1234567890, true, null],
  };
  expect(FormulaFile.serialize(body)).toBe(python);
});

test('non-ASCII keys are escaped and ordered by UTF-16 code unit, not by code point', () => {
  const u = (code: number) => '\\' + 'u' + code.toString(16).padStart(4, '0');
  const accented = 'é';
  expect(FormulaFile.serialize({ [accented]: 1, a: 2 })).toBe(`{"a":2,"${u(0xe9)}":1}`);
  // U+1F600 is the pair d83d de00 and U+FF5E is one unit above both: code-unit order puts the pair first
  // (Python's sort_keys compares code points and would put U+FF5E first; payload keys are ASCII in practice)
  expect(FormulaFile.serialize({ '～': 1, '😀': 2 })).toBe(
    `{"${u(0xd83d)}${u(0xde00)}":2,"${u(0xff5e)}":1}`,
  );
});

test('serialize matches JSON.stringify on what JSON.stringify does not reorder: undefined, NaN, toJSON, nested arrays', () => {
  const body = {
    a: [undefined, 1, NaN, [{ z: 1, y: undefined }]],
    b: new Date(0),
    c: { toJSON: () => ({ q: 2, p: 1 }) },
  };
  expect(FormulaFile.serialize(body)).toBe(
    JSON.stringify({
      a: [null, 1, null, [{ z: 1 }]],
      b: '1970-01-01T00:00:00.000Z',
      c: { p: 1, q: 2 },
    }),
  );
});

test('a class instance with a toJSON is rendered through it and the result is key-sorted', () => {
  class Wrapper {
    toJSON() {
      return { '10': 'a', '9': 'b' };
    }
  }
  expect(FormulaFile.serialize({ w: new Wrapper() })).toBe('{"w":{"10":"a","9":"b"}}');
});

test('a cycle throws a TypeError naming the member path; a repeated, non-cyclic reference is fine', () => {
  const cyc: { [key: string]: unknown } = {};
  cyc.self = { back: cyc };
  expect(() => FormulaFile.serialize({ a: cyc })).toThrow(TypeError);
  expect(() => FormulaFile.serialize({ a: cyc })).toThrow(/cycle at body\.a\.self\.back/);
  const list: unknown[] = [];
  list.push(list);
  expect(() => FormulaFile.serialize({ l: list })).toThrow(/cycle at body\.l\[0\]/);
  const shared = { k: 1 };
  expect(FormulaFile.serialize({ x: shared, y: [shared, shared] })).toBe(
    '{"x":{"k":1},"y":[{"k":1},{"k":1}]}',
  );
});

test('PATTERN is the pinned ASCII source every fileName() output matches and a path traversal does not', () => {
  expect(FormulaFile.PATTERN).toBe('^[a-z0-9-]+-[0-9a-f]{12}\\.json$'); // the one source string every package compiles
  const re = new RegExp(FormulaFile.PATTERN);
  expect(re.test(FormulaFile.fileName('Sales & Returns (EU)', { a: 1 }))).toBe(true);
  expect(re.test(FormulaFile.fileName('売上', { a: 1 }))).toBe(true);
  expect(re.test('sales-dash-0123456789ab.json')).toBe(true);
  expect(re.test('sales-dash-0123456789a.json')).toBe(false);
  expect(re.test('a-0123456789abXjson')).toBe(false); // the escaped dot is a dot, not any character
  expect(re.test('../etc/passwd')).toBe(false);
});
