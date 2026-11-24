// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { widgetFunctions } from './harness';

const fns = widgetFunctions();
const WHITE = '#FFFFFF';

describe('prepareLatex semantics are unchanged by the linear scanners', () => {
  test('a chip reference becomes a colorbox with an escaped name', () => {
    const out = fns.prepareLatex('\\chipref{Units_Sold} \\times 2', WHITE) as string;
    expect(out).toMatch(/^\\colorbox\{#[0-9A-F]{6}\}/);
    expect(out).toContain('Units\\_Sold');
  });

  test('escText escapes the characters that mean something in text mode', () => {
    expect(fns.escText('\\text{Returns & Tax}')).toBe('\\text{Returns \\& Tax}');
  });

  test('an escaped caret inside a chip name is written once, with no stray empty group', () => {
    const out = fns.resolveChipRefs('\\chipref{a\\^{}b}', WHITE) as string;
    expect(out.split('\\textasciicircum{}b')).toHaveLength(2);
    expect(out).not.toContain('{}{}');
    expect(out).not.toMatch(/\\textasciicircum\{\}\{\}/);
  });

  test('a name that swallows a later opener keeps the same single colorbox as the pattern did', () => {
    const out = fns.resolveChipRefs('\\chipref{abc\\chipref{d}', WHITE) as string;
    expect(out.split('\\colorbox')).toHaveLength(2);
    expect(out).toContain('abc\\chipref{d');
  });

  test('an opener with no closing brace is left as written', () => {
    expect(fns.prepareLatex('\\chipref{abc', WHITE)).toBe('\\chipref{abc');
    expect(fns.prepareLatex('\\text{abc', WHITE)).toBe('\\text{abc');
  });
});

describe('prepareLatex on unclosed openers (timing test)', () => {
  const LIMIT_MS = 250;

  function elapsedMs(tex: string): number {
    const start = process.hrtime.bigint();
    fns.prepareLatex(tex, WHITE);
    return Number((process.hrtime.bigint() - start) / 1_000_000n);
  }

  test('timing: 64 KiB of unclosed chipref openers is prepared in linear time', () => {
    const tex = '\\chipref{'.repeat(7281);
    expect(Buffer.byteLength(tex)).toBeLessThanOrEqual(64 * 1024);
    expect(elapsedMs(tex)).toBeLessThan(LIMIT_MS);
  });

  test('timing: 64 KiB of unclosed text openers is prepared in linear time', () => {
    const tex = '\\text{'.repeat(10922);
    expect(Buffer.byteLength(tex)).toBeLessThanOrEqual(64 * 1024);
    expect(elapsedMs(tex)).toBeLessThan(LIMIT_MS);
  });

  test('timing: a late closing brace after many chipref openers is prepared in linear time', () => {
    const tex = '}' + '\\chipref{'.repeat(7000);
    expect(Buffer.byteLength(tex)).toBeLessThanOrEqual(64 * 1024);
    expect(elapsedMs(tex)).toBeLessThan(LIMIT_MS);
  });
});
