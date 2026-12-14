// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { datasetPlaceholders } from '../../src/constructs/arn';

/** A small seeded generator, so every run draws the same strings. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Found = Array<{ whole: string; identifier: string }>;

/** The regular expression `datasetPlaceholders` replaced, kept as the reference. */
function originalPlaceholders(text: string): Found {
  const found: Found = [];
  for (const m of text.matchAll(/\$\{cfq:dataset:([^}]*)\}/g)) {
    found.push({ whole: m[0], identifier: m[1] });
  }
  return found;
}

/**
 * Where the expression's scan stops on an opening it cannot close: the next opening after its
 * last match, if there is one.
 */
function originalUnclosed(text: string): number | undefined {
  let end = 0;
  for (const m of text.matchAll(/\$\{cfq:dataset:([^}]*)\}/g)) {
    end = (m.index ?? 0) + m[0].length;
  }
  const at = text.indexOf('${cfq:dataset:', end);
  return at === -1 ? undefined : at;
}

describe('datasetPlaceholders against the regular expression it replaced', () => {
  const fixed = [
    '${cfq:dataset:sales}',
    'x ${cfq:dataset:a} y ${cfq:dataset:b}',
    '${cfq:dataset:}',
    '${cfq:dataset:${cfq:dataset:a}',
    '${cfq:dataset:a',
    '${cfq:dataset:a}}',
    '${cfq:other:a}',
    '',
  ];

  it('agrees on the fixed cases', () => {
    for (const text of fixed) {
      expect([text, datasetPlaceholders(text)]).toEqual([
        text,
        { placeholders: originalPlaceholders(text), unclosed: originalUnclosed(text) },
      ]);
    }
  });

  it('agrees on 20000 strings of up to 8 pieces', () => {
    const count = 20000;
    const next = mulberry32(3);
    const pieces = ['${cfq:dataset:', '}', '$', '{', 'a', ':'];
    const mismatches: string[] = [];
    let withPlaceholders = 0;
    let withUnclosed = 0;
    for (let n = 0; n < count; n += 1) {
      let text = '';
      const length = Math.floor(next() * 9);
      for (let k = 0; k < length; k += 1) {
        text += pieces[Math.floor(next() * pieces.length)];
      }
      const expected = {
        placeholders: originalPlaceholders(text),
        unclosed: originalUnclosed(text),
      };
      if (JSON.stringify(datasetPlaceholders(text)) !== JSON.stringify(expected)) {
        mismatches.push(text);
      }
      if (expected.placeholders.length > 0) {
        withPlaceholders += 1;
      }
      if (expected.unclosed !== undefined) {
        withUnclosed += 1;
      }
    }
    expect(mismatches).toEqual([]);
    // Some strings hold a complete placeholder and some an unclosed opening, so neither side of
    // the comparison is always empty.
    expect(withPlaceholders).toBeGreaterThan(0);
    expect(withUnclosed).toBeGreaterThan(0);
  });

  it('gives the index of an opening that no closing brace follows', () => {
    expect(datasetPlaceholders('${cfq:dataset:a')).toEqual({ placeholders: [], unclosed: 0 });
    expect(datasetPlaceholders('x ${cfq:dataset:a} ${cfq:dataset:')).toEqual({
      placeholders: [{ whole: '${cfq:dataset:a}', identifier: 'a' }],
      unclosed: 19,
    });
    expect(datasetPlaceholders('${cfq:dataset:${cfq:dataset:a}').unclosed).toBeUndefined();
  });
});
