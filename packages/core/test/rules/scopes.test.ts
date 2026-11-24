// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { calculatedFieldsByDataset } from '../../src/rules/dataset/scopes';

describe('calculatedFieldsByDataset', () => {
  test('groups the expressions by dataset and name', () => {
    const out = calculatedFieldsByDataset({
      CalculatedFields: [
        { Name: 'A', DataSetIdentifier: 'Orders', Expression: 'sum({x})' },
        { Name: 'B', DataSetIdentifier: 'Shipments', Expression: '{y} + 1' },
      ],
    });
    expect(Object.keys(out).sort()).toEqual(['Orders', 'Shipments']);
    expect(out.Orders.A).toBe('sum({x})');
    expect(out.Shipments.B).toBe('{y} + 1');
  });

  test('a definition with no list of fields, or a value that is not a list, yields nothing and throws nothing', () => {
    for (const CalculatedFields of [undefined, null, {}, 'x', 7]) {
      expect(Object.keys(calculatedFieldsByDataset({ CalculatedFields }))).toEqual([]);
    }
  });

  test('an entry that is not an object is skipped; an Expression that is not a string is recorded as empty text', () => {
    const out = calculatedFieldsByDataset({
      CalculatedFields: [
        null,
        7,
        ['x'],
        { Name: 'Num', DataSetIdentifier: 'Orders', Expression: 42 },
        { Name: 'Obj', DataSetIdentifier: 'Orders', Expression: { a: 1 } },
        { Name: 'Ok', DataSetIdentifier: 'Orders', Expression: 'sum({x})' },
      ],
    });
    expect(Object.keys(out.Orders)).toEqual(['Num', 'Obj', 'Ok']);
    expect(out.Orders.Num).toBe('');
    expect(out.Orders.Obj).toBe('');
    expect(out.Orders.Ok).toBe('sum({x})');
  });

  test('neither level has a prototype, so __proto__ and toString are ordinary keys', () => {
    const toString = Object.prototype.toString;
    const out = calculatedFieldsByDataset({
      CalculatedFields: [
        { Name: 'toString', DataSetIdentifier: '__proto__', Expression: 'x' },
        { Name: 'keys', DataSetIdentifier: 'constructor', Expression: 'y' },
      ],
    });
    const dataset = (id: string) => out[id];
    expect(Object.getPrototypeOf(out)).toBeNull();
    expect(Object.getPrototypeOf(dataset('constructor'))).toBeNull();
    expect(Object.getPrototypeOf(dataset('__proto__'))).toBeNull();
    expect(dataset('__proto__').toString).toBe('x');
    expect(dataset('constructor').keys).toBe('y');
    expect(Object.prototype.toString).toBe(toString);
  });
});
