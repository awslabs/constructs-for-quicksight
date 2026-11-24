// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { SwimlanePayload, asciiEscape, asciiJson, stableStringify } from '../src';

describe("asciiJson writes what Python's json.dumps(ensure_ascii=True, separators=(',', ':')) writes", () => {
  test('non-ASCII and DEL are \\u escapes, lowercase, four digits; ASCII is left alone', () => {
    expect(asciiEscape('"café → \u007f"')).toBe('"caf\\u00e9 \\u2192 \\u007f"');
    expect(asciiEscape('"plain ~ text"')).toBe('"plain ~ text"');
  });

  test('an astral character becomes its surrogate pair', () => {
    expect(asciiJson('\u{1F600}')).toBe('"\\ud83d\\ude00"');
  });

  test('the output is compact', () => {
    expect(asciiJson({ b: [1, 2], a: 'x' })).toBe('{"b":[1,2],"a":"x"}');
  });

  test('with sortKeys the keys are sorted at every level and undefined members are dropped', () => {
    expect(asciiJson({ b: { z: 1, y: [{ q: 1, p: 2 }] }, a: undefined, c: 'x' }, true)).toBe(
      '{"b":{"y":[{"p":2,"q":1}],"z":1},"c":"x"}',
    );
  });

  test('stableStringify agrees with JSON.stringify on scalars and arrays', () => {
    for (const value of [null, true, 1.5, 's\n"q"', [1, 'a', null]]) {
      expect(stableStringify(value)).toBe(JSON.stringify(value));
    }
  });

  test('stableStringify calls toJSON() with the member key, as JSON.stringify does, and sorts what it returns', () => {
    expect(stableStringify({ b: 1, a: { toJSON: () => ({ z: 1, y: 2 }) } })).toBe(
      '{"a":{"y":2,"z":1},"b":1}',
    );
    expect(
      stableStringify({ k: { toJSON: (key: string) => key }, j: [{ toJSON: (k: string) => k }] }),
    ).toBe('{"j":["0"],"k":"k"}');
    expect(stableStringify({ when: new Date(0) })).toBe('{"when":"1970-01-01T00:00:00.000Z"}');
    expect(stableStringify({ gone: { toJSON: () => undefined }, kept: 1 })).toBe('{"kept":1}');
  });

  test('stableStringify drops function and symbol members and writes null for them inside arrays, as JSON.stringify does', () => {
    const members = { a: () => 1, b: Symbol('s'), c: 1, d: undefined };
    expect(stableStringify(members)).toBe('{"c":1}');
    expect(stableStringify(members)).toBe(JSON.stringify(members));
    const items = [() => 1, Symbol('s'), undefined, 2];
    expect(stableStringify(items)).toBe('[null,null,null,2]');
    expect(stableStringify(items)).toBe(JSON.stringify(items));
  });

  test('stableStringify refuses a top-level value with no JSON form', () => {
    for (const value of [undefined, () => 1, Symbol('s'), { toJSON: () => undefined }]) {
      expect(() => stableStringify(value)).toThrow(/has no JSON form/);
    }
  });

  test('asciiJson with sortKeys serializes a SwimlanePayload through its toJSON, so the viewer key d is written', () => {
    const payload = new SwimlanePayload(
      [{ name: 'orders', title: 'Orders', steps: [], dashboard: '' }],
      [],
      [],
    );
    expect(asciiJson(payload, true)).toBe(
      '{"d":[{"dashboard":"","name":"orders","steps":[],"title":"Orders"}],"dashboards":[],"topics":[]}',
    );
    expect(Object.keys(JSON.parse(asciiJson(payload, true)) as object)).toEqual([
      'd',
      'dashboards',
      'topics',
    ]);
  });
});
