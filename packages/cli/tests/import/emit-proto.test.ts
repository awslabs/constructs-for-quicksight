// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { tsLiteral } from '../../src/import/emit';

/** Evaluates emitted source the way the generated app does. */
function evaluate(source: string): Record<string, unknown> {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function(`return ${source};`)() as Record<string, unknown>;
}

describe('tsLiteral key emission', () => {
  test('a map key named __proto__ is emitted as a computed own member', () => {
    // JSON.parse creates an own data member named __proto__, as API JSON with a caller-chosen map id does.
    const input = JSON.parse('{"__proto__":{"a":1},"other":2}') as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(input, '__proto__')).toBe(true);

    const source = tsLiteral(input, 0);
    expect(source).toContain("['__proto__']:");

    const out = evaluate(source);
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value).toEqual({ a: 1 });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(out.other).toBe(2);
  });

  test('constructor and toString keys stay ordinary', () => {
    const source = tsLiteral({ constructor: 1, toString: 2 }, 0);
    expect(source).toBe('{\n  constructor: 1,\n  toString: 2,\n}');
    expect(source).not.toContain('[');

    const out = evaluate(source);
    expect(Object.prototype.hasOwnProperty.call(out, 'constructor')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(out, 'toString')).toBe(true);
    expect(out.constructor).toBe(1);
    expect(out.toString).toBe(2);
  });
});
