// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { escapeTablePipes } from '../src/lineage-markdown';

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

/** The regular expression escapeTablePipes replaced, kept here as the reference. */
const reference = (text: string): string =>
  text.replace(/(\\*)\|/g, (_, run: string) => (run.length % 2 === 0 ? `${run}\\|` : `${run}|`));

describe('escapeTablePipes', () => {
  test.each([
    ['|', '\\|'],
    ['a|b', 'a\\|b'],
    ['\\|', '\\|'],
    ['\\\\|', '\\\\\\|'],
    ['\\\\\\|', '\\\\\\|'],
    ['a\\b|c', 'a\\b\\|c'],
    ['||', '\\|\\|'],
    ['|\\|', '\\|\\|'],
    ['\\', '\\'],
    ['a', 'a'],
    ['', ''],
  ])('escapes %j as %j, as the regular expression did', (text, expected) => {
    expect(escapeTablePipes(text)).toBe(reference(text));
    expect(escapeTablePipes(text)).toBe(expected);
  });

  test('agrees with the regular expression on 20000 strings of backslashes, pipes and a', () => {
    const next = mulberry32(5);
    const alphabet = ['\\', '|', 'a'];
    const differing: string[] = [];
    let longRuns = 0;
    let escaped = 0;
    let left = 0;
    for (let i = 0; i < 20000; i += 1) {
      const length = Math.floor(next() * 17);
      let text = '';
      for (let j = 0; j < length; j += 1) {
        text += alphabet[Math.floor(next() * alphabet.length)];
      }
      const expected = reference(text);
      if (escapeTablePipes(text) !== expected) differing.push(text);
      if (text.includes('\\\\\\|')) longRuns += 1;
      if (expected !== text) {
        escaped += 1;
      } else if (text.includes('|')) {
        left += 1;
      }
    }
    expect(differing).toEqual([]);
    // The draw reaches both branches (strings that gain a backslash, and strings whose every pipe
    // already follows an odd run) and strings with three or more backslashes before a pipe.
    expect(longRuns).toBeGreaterThan(0);
    expect(escaped).toBeGreaterThan(0);
    expect(left).toBeGreaterThan(0);
  });
});
