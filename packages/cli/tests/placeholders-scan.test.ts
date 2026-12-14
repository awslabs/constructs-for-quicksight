// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { replaceCfqPlaceholders } from '../src/placeholders';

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

interface Scan {
  out: string;
  calls: Array<[string, string]>;
}

/** `replaceCfqPlaceholders` with a replacer that records its arguments and answers `<length>`. */
function scan(text: string): Scan {
  const calls: Array<[string, string]> = [];
  const out = replaceCfqPlaceholders(text, (whole, body) => {
    calls.push([whole, body]);
    return `<${body.length}>`;
  });
  return { out, calls };
}

/** The regular expression `replaceCfqPlaceholders` replaced, with the same recording replacer. */
function originalScan(text: string): Scan {
  const calls: Array<[string, string]> = [];
  const out = text.replace(/\$\{cfq:([^}]*)\}/g, (whole, body: string) => {
    calls.push([whole, body]);
    return `<${body.length}>`;
  });
  return { out, calls };
}

describe('replaceCfqPlaceholders against the regular expression it replaced', () => {
  const fixed = [
    '${cfq:dataset:a}',
    '${cfq:x}${cfq:y}',
    '${cfq:${cfq:a}',
    '${cfq:a',
    '$${cfq:a}}',
    '${cfq:}',
    '',
  ];

  it('agrees on the fixed cases', () => {
    for (const text of fixed) {
      expect([text, scan(text)]).toEqual([text, originalScan(text)]);
    }
  });

  it('agrees on 20000 strings of up to 8 pieces', () => {
    const count = 20000;
    const next = mulberry32(4);
    const pieces = ['${cfq:', '}', '$', '{', 'x', ':', 'dataset:'];
    const mismatches: string[] = [];
    let withCalls = 0;
    for (let n = 0; n < count; n += 1) {
      let text = '';
      const length = Math.floor(next() * 9);
      for (let k = 0; k < length; k += 1) {
        text += pieces[Math.floor(next() * pieces.length)];
      }
      const expected = originalScan(text);
      if (JSON.stringify(scan(text)) !== JSON.stringify(expected)) {
        mismatches.push(text);
      }
      if (expected.calls.length > 0) {
        withCalls += 1;
      }
    }
    expect(mismatches).toEqual([]);
    // Some strings hold a complete placeholder, so the replacer is called in this run.
    expect(withCalls).toBeGreaterThan(0);
  });
});
