// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { findKey, keyCount, walk } from '../../src/rules/walk';

describe('walk', () => {
  test('the root is visited first, with an empty path and no key', () => {
    const calls: Array<{ path: string; key: string | number | undefined }> = [];
    walk({ a: 1 }, (_value, path, key) => calls.push({ path, key }));
    expect(calls[0]).toEqual({ path: '', key: undefined });
    expect(calls[1]).toEqual({ path: '/a', key: 'a' });
    expect(calls).toHaveLength(2);
  });
  test('array elements are visited with their index as a number', () => {
    const calls: Array<{ path: string; key: string | number | undefined }> = [];
    walk([10, [20]], (_value, path, key) => calls.push({ path, key }));
    expect(calls).toEqual([
      { path: '', key: undefined },
      { path: '/0', key: 0 },
      { path: '/1', key: 1 },
      { path: '/1/0', key: 0 },
    ]);
  });
  test('a scalar root is visited once and has no children', () => {
    const calls: unknown[] = [];
    walk('leaf', (value) => calls.push(value));
    expect(calls).toEqual(['leaf']);
  });
});

describe('findKey', () => {
  test('a path through a key with a slash or a tilde is escaped', () => {
    const tree = { PhysicalTableMap: { 'a/b': { Id: 1 }, 'c~d': { Id: 2 } } };
    expect(findKey(tree, 'Id')).toEqual([
      { value: 1, path: '/PhysicalTableMap/a~1b/Id' },
      { value: 2, path: '/PhysicalTableMap/c~0d/Id' },
    ]);
  });
  test('a numeric array index never matches a string key of the same digits', () => {
    expect(findKey([{ Id: 'x' }, { Id: 'y' }], '0')).toEqual([]);
    expect(findKey({ '0': 'zero' }, '0')).toEqual([{ value: 'zero', path: '/0' }]);
  });
  test('the root is never reported', () => {
    expect(findKey({ Id: 1 }, '')).toEqual([]);
  });
  test('every occurrence is reported, nested ones included, in walk order', () => {
    const tree = { Id: 'outer', Inner: [{ Id: 'a' }, { Other: { Id: 'b' } }] };
    expect(findKey(tree, 'Id').map((f) => f.path)).toEqual([
      '/Id',
      '/Inner/0/Id',
      '/Inner/1/Other/Id',
    ]);
  });
});

describe('keyCount', () => {
  test('letter case is ignored on both sides', () => {
    const tree = { Id: 1, nested: { ID: 2, id: 3 }, list: [{ iD: 4 }] };
    expect(keyCount(tree, 'id')).toBe(4);
    expect(keyCount(tree, 'ID')).toBe(4);
    expect(keyCount(tree, 'iD')).toBe(4);
  });
  test('array indexes are not keys', () => {
    expect(keyCount([{ a: 1 }, { a: 2 }], '0')).toBe(0);
    expect(keyCount({ '0': 1 }, '0')).toBe(1);
  });
  test('a tree without the key counts zero', () => {
    expect(keyCount({ a: { b: 1 } }, 'c')).toBe(0);
  });
});
