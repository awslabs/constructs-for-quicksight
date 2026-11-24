// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as dataprep from '../../src/dataprep';

const isClass = (v: unknown): boolean =>
  typeof v === 'function' && /^class\b/.test(Function.prototype.toString.call(v));
/** A TypeScript string enum compiles to a plain object (Object.prototype) with at least one member, every value a string; an empty object, a Map, a class instance or a leaked const object is none of these. */
const isEnum = (v: unknown): boolean =>
  typeof v === 'object' &&
  v !== null &&
  Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).length >= 1 &&
  Object.values(v as object).every((x) => typeof x === 'string');

describe('the dataprep surface is classes and enums only', () => {
  it.each(Object.entries(dataprep))('%s is a class or an enum', (_name, value) => {
    expect(isClass(value) || isEnum(value)).toBe(true);
  });
  it('the class test rejects an ordinary function, and the enum test an empty object, a Map and a non-string member (the planted negatives for a leaked helper or const)', () => {
    function helper(): void {}
    expect(isClass(helper)).toBe(false);
    expect(isClass(class {})).toBe(true);
    expect(isEnum({})).toBe(false);
    expect(isEnum(new Map())).toBe(false);
    expect(isEnum({ A: 1 })).toBe(false);
    expect(isEnum({ A: 'a', B: 'b' })).toBe(true);
  });
});
