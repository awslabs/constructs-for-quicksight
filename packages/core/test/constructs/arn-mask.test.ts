// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  DYNAMIC_REFERENCE,
  TOKEN,
  maskOpaque,
  withoutOpaquePieces,
} from '../../src/constructs/arn';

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

/** The regular expression `maskOpaque` replaced, kept as the reference it is compared with. */
function originalMask(text: string): string {
  return text.replace(/\{\{[^}]*\}\}|\$\{[^}]*\}/g, (m) => m.replace(/:/g, '\u0001'));
}

describe('maskOpaque against the regular expression it replaced', () => {
  const fixed = [
    '{{region}}',
    '{{account}}',
    'arn:aws:quicksight:{{region}}:{{account}}:user/default/x',
    '{{resolve:ssm:/acct}}',
    'a{{resolve:ssm:/a:1}}b',
    '${Token[TOKEN.12]}',
    '${a:b}',
    '{{a:b}x}}',
    '{{{a:b}}',
    '${{a:b}}',
    '{{a:${b:c}}',
    '{{a:b',
    '${a:b',
    '}}{{:}}',
    ':::',
    '',
  ];

  it('agrees on the fixed cases', () => {
    for (const text of fixed) {
      expect([text, maskOpaque(text)]).toEqual([text, originalMask(text)]);
    }
  });

  it('agrees on 20000 strings of braces, dollar signs, colons and letters', () => {
    const count = 20000;
    const next = mulberry32(2);
    const alphabet = ['{', '}', '$', ':', 'a'];
    const mismatches: string[] = [];
    let masked = 0;
    for (let n = 0; n < count; n += 1) {
      let text = '';
      const length = Math.floor(next() * 17);
      for (let k = 0; k < length; k += 1) {
        text += alphabet[Math.floor(next() * alphabet.length)];
      }
      const expected = originalMask(text);
      if (maskOpaque(text) !== expected) {
        mismatches.push(text);
      }
      if (expected !== text) {
        masked += 1;
      }
    }
    expect(mismatches).toEqual([]);
    // Some strings hold a colon inside a placeholder, so masking does occur in this run.
    expect(masked).toBeGreaterThan(0);
  });
});

/** The expression `withoutOpaquePieces` replaced, kept as the reference it is compared with. */
function originalWithout(text: string): string {
  return text.replace(new RegExp(`${TOKEN}|${DYNAMIC_REFERENCE}`, 'g'), '');
}

describe('withoutOpaquePieces against the regular expression it replaced', () => {
  const fixed = [
    '${Token[TOKEN.12]}',
    'a${Token[TOKEN.12]}b',
    '{{resolve:ssm:/a:1}}',
    'a{{resolve:ssm:/a}}b${Token[x]}c',
    '${Token[]}',
    '${Token[a]',
    '${Token[a]x}',
    '${Token[${Token[a]}',
    '${Token[{{resolve:x}}]}',
    '{{resolve:}}',
    '{{resolve:a}',
    '{{resolve:a{b}}',
    '{{resolve:a]b}}',
    '{{resolve:{{resolve:a}}',
    '',
  ];

  it('agrees on the fixed cases', () => {
    for (const text of fixed) {
      expect([text, withoutOpaquePieces(text)]).toEqual([text, originalWithout(text)]);
    }
  });

  it('agrees on 20000 strings of token and reference pieces', () => {
    const count = 20000;
    const next = mulberry32(4);
    const pieces = ['${Token[', '{{resolve:', ']', '}', '{', 'a', '$', ']}', '}}'];
    const mismatches: string[] = [];
    let changed = 0;
    for (let n = 0; n < count; n += 1) {
      let text = '';
      const length = Math.floor(next() * 9);
      for (let k = 0; k < length; k += 1) {
        text += pieces[Math.floor(next() * pieces.length)];
      }
      const expected = originalWithout(text);
      if (withoutOpaquePieces(text) !== expected) {
        mismatches.push(text);
      }
      if (expected !== text) {
        changed += 1;
      }
    }
    expect(mismatches).toEqual([]);
    // Some strings hold a whole token or reference, so pieces are taken out in this run.
    expect(changed).toBeGreaterThan(0);
  });
});
