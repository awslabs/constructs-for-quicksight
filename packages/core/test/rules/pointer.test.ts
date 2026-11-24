// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { pointer, resolvePointer } from '../../src/rules/pointer';

describe('pointer', () => {
  test('joins segments as an RFC 6901 pointer', () => {
    expect(pointer('Sheets', 0, 'Visuals', 2, 'TableVisual', 'VisualId')).toBe(
      '/Sheets/0/Visuals/2/TableVisual/VisualId',
    );
  });
  test('escapes ~ and / inside a key', () => {
    expect(pointer('PhysicalTableMap', 'a/b~c')).toBe('/PhysicalTableMap/a~1b~0c');
  });
  test('an empty pointer names the root', () => {
    expect(pointer()).toBe('');
    expect(resolvePointer({ a: 1 }, '')).toEqual({ a: 1 });
  });
  test('resolvePointer reads back an escaped key', () => {
    const root = { PhysicalTableMap: { 'a/b~c': { Name: 'x' } } };
    expect(resolvePointer(root, pointer('PhysicalTableMap', 'a/b~c', 'Name'))).toBe('x');
  });
  test('resolvePointer returns undefined off the tree', () => {
    expect(resolvePointer({ a: [1] }, '/a/5')).toBeUndefined();
  });
  test('a pointer with no leading slash resolves to nothing', () => {
    expect(resolvePointer({ a: { b: 1 } }, 'a/b')).toBeUndefined();
    expect(resolvePointer({ a: 1 }, 'a')).toBeUndefined();
  });
  test('an empty trailing segment does not name the first array element', () => {
    expect(resolvePointer({ a: [10, 20] }, '/a/')).toBeUndefined();
    expect(resolvePointer({ a: { b: 1 } }, '/a/')).toBeUndefined();
  });
  test('an array index must be canonical decimal digits', () => {
    const root = { a: [10, 20] };
    expect(resolvePointer(root, '/a/0')).toBe(10);
    expect(resolvePointer(root, '/a/1')).toBe(20);
    expect(resolvePointer(root, '/a/01')).toBeUndefined();
    expect(resolvePointer(root, '/a/1e0')).toBeUndefined();
    expect(resolvePointer(root, '/a/-1')).toBeUndefined();
    expect(resolvePointer(root, '/a/length')).toBeUndefined();
  });
  test('an object lookup reads own members only, never the prototype', () => {
    expect(resolvePointer({}, '/constructor')).toBeUndefined();
    expect(resolvePointer({ a: {} }, '/a/toString')).toBeUndefined();
    expect(resolvePointer({ a: {} }, '/a/__proto__')).toBeUndefined();
    expect(resolvePointer({ constructor: 'own' }, '/constructor')).toBe('own');
  });
  test('a key with an escaped slash resolves', () => {
    const root = { PhysicalTableMap: { 'a/b': { Name: 'x' } } };
    expect(resolvePointer(root, '/PhysicalTableMap/a~1b')).toEqual({ Name: 'x' });
  });
});
