// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { allDifferences } from '../src/diff';

describe('allDifferences', () => {
  it('is empty for equal values', () => {
    expect(allDifferences({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([]);
  });
  it('lists every differing pointer, not only the first', () => {
    const d = allDifferences(
      { a: 1, b: { c: 2, d: 3 }, e: [1, 2] },
      { a: 9, b: { c: 2, d: 8 }, e: [1] },
    );
    expect(d.map((x) => x.pointer)).toEqual(['/a', '/b/d', '/e/1']);
    expect(d[0]).toEqual({ pointer: '/a', oracle: 1, port: 9 });
    expect(d[2]).toEqual({ pointer: '/e/1', oracle: 2, port: '<missing>' });
  });
  it('renders a member present on one side only as <missing>, distinct from an explicit null', () => {
    expect(allDifferences({ a: 1 }, { a: 1, z: null })).toEqual([
      { pointer: '/z', oracle: '<missing>', port: null },
    ]);
    expect(allDifferences({ a: 1, z: null }, { a: 1 })).toEqual([
      { pointer: '/z', oracle: null, port: '<missing>' },
    ]);
  });
  it('keeps an empty array as [] and does not mistake it for a missing member', () => {
    expect(allDifferences({ a: [] }, { a: [1] })).toEqual([
      { pointer: '/a/0', oracle: '<missing>', port: 1 },
    ]);
    expect(allDifferences({ a: [] }, {})).toEqual([
      { pointer: '/a', oracle: [], port: '<missing>' },
    ]);
  });
  it('does not report an ignored array element that exists on one side only', () => {
    expect(allDifferences({ L: [1, '<ignored>'] }, { L: [1] })).toEqual([]);
    expect(allDifferences({ L: [1] }, { L: [1, '<ignored>'] })).toEqual([]);
  });
  it('still reports a one-sided element that is not ignored', () => {
    expect(allDifferences({ L: [1, 2] }, { L: [1] })).toEqual([
      { pointer: '/L/1', oracle: 2, port: '<missing>' },
    ]);
  });
  it('escapes ~ and / in member names per RFC 6901', () => {
    expect(
      allDifferences({ 'a/b': 1, 'c~d': 1 }, { 'a/b': 2, 'c~d': 2 }).map((x) => x.pointer),
    ).toEqual(['/a~1b', '/c~0d']);
  });
});
