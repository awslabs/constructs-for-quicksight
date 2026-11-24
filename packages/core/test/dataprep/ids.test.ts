// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  assertAlias,
  assertIdShape,
  copyOf,
  derivedColumnId,
  sanitizeId,
  shape,
} from '../../src/dataprep/ids';
import { CreateColumnsStep } from '../../src/dataprep/v3/steps/create-columns';
import { UnpivotStep } from '../../src/dataprep/v3/steps/unpivot';
import { DataPrepV2 } from '../../src/dataprep/v2/dataprep-v2';
import { Raw } from '../../src/expr';

describe('one id derivation for a column name', () => {
  // A name that sanitizing changes: sanitizeId alone gives 'Label-Col', derivedColumnId adds a hash of the original name.
  const name = 'Label Col';

  it('the unpivot label and value ids, a v3 calculated column and a v2 calculated column all derive the same id from one name', () => {
    const want = derivedColumnId(name);
    expect(want).not.toBe(sanitizeId(name));
    const unpivot = new UnpivotStep('s', 'in', [{ columnName: 'a' }], name, 'Value Col');
    expect(unpivot.spec.unpivotedLabelColumnId).toBe(want);
    expect(unpivot.spec.unpivotedValueColumnId).toBe(derivedColumnId('Value Col'));
    const v3 = new CreateColumnsStep('c', 'in', [{ name, expr: new Raw('1') }]);
    expect(v3.spec.columns[0].columnId).toBe(want);
    const v2 = DataPrepV2.builder()
      .createColumns([{ name, expr: new Raw('1') }])
      .toDataPrep();
    expect(v2.steps[0].createColumnsOperation?.columns[0].columnId).toBe(want);
  });

  it('two unpivot label names that sanitize alike keep distinct ids', () => {
    const a = new UnpivotStep('s', 'in', [], 'Gross €', 'v');
    const b = new UnpivotStep('s', 'in', [], 'Gross $', 'v');
    expect(a.spec.unpivotedLabelColumnId).not.toBe(b.spec.unpivotedLabelColumnId);
  });
});

describe('shape', () => {
  it('omits undefined members at every depth, copies plain objects and lists, and keeps every other value', () => {
    const inner = { z: 1, gone: undefined };
    const input = {
      a: 'x',
      b: undefined,
      c: [inner],
      d: { e: { f: undefined, g: false } },
    };
    const out = shape(input);
    expect(out).toEqual({ a: 'x', c: [{ z: 1 }], d: { e: { g: false } } });
    expect(Object.keys(out)).toEqual(['a', 'c', 'd']);
    expect(Object.keys(out.d.e)).toEqual(['g']);
    expect(out).not.toBe(input);
    expect(out.c[0]).not.toBe(inner);
    inner.z = 2;
    expect(out.c[0]).toEqual({ z: 1 });
  });

  it('leaves out a null member like an undefined one, and refuses a null list entry naming its index', () => {
    expect(shape({ a: null, b: 1 })).toEqual({ b: 1 });
    expect(shape({ a: [{ b: null, c: 2 }] }, 's')).toEqual({ a: [{ c: 2 }] });
    expect(() => shape([null], 's')).toThrow(/CFQ-DATAPREP-005 at s: '\[0\]' is null/);
  });

  it('words a null root as a value to pass, and a null list entry as an entry to leave out', () => {
    expect(() => shape(null, 's')).toThrow(
      "CFQ-DATAPREP-005 at s: '(value)' is null; pass a value",
    );
    expect(() => shape([null], 's')).toThrow(/'\[0\]' is null; a list entry holds a value/);
  });

  it('copies with copyOf where JSON.stringify would not: undefined list entries and nulls stay, class instances are shared', () => {
    expect(copyOf({ a: null, b: undefined, c: [undefined, null] })).toEqual({
      a: null,
      c: [undefined, null],
    });
    expect(JSON.parse(JSON.stringify({ c: [undefined] }))).toEqual({ c: [null] });
    const when = new Date(0);
    expect(copyOf({ when }).when).toBe(when);
  });

  it('keeps a key such as __proto__ as an own key and never reads an inherited one', () => {
    const input = JSON.parse('{"__proto__": {"k": 1}, "ok": 2}');
    const out = shape(input);
    expect(Object.keys(out)).toEqual(['__proto__', 'ok']);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    const inherited = Object.create({ fromProto: 1 });
    inherited.own = 2;
    expect(shape(inherited)).toEqual({ own: 2 });
  });
});

describe('derivedColumnId', () => {
  it('is the name itself when the name has the id shape, through sanitizeId past 64 characters', () => {
    expect(derivedColumnId('Unit-Count')).toBe('Unit-Count');
    expect(derivedColumnId('a'.repeat(64))).toBe('a'.repeat(64));
    expect(derivedColumnId('a'.repeat(70))).toBe(sanitizeId('a'.repeat(70)));
  });

  it('appends 8 hex of sha256 over the original name when sanitizing changed it, so names that dash alike stay apart', () => {
    expect(sanitizeId('Gross €')).toBe(sanitizeId('Gross $'));
    expect(derivedColumnId('Gross €')).toBe('Gross-e9be2a98');
    expect(derivedColumnId('Gross $')).toBe('Gross-de1ca881');
    expect(derivedColumnId('Double Units')).toBe('Double-Units-f8733b1d');
    expect(derivedColumnId('Unit Count (net)')).toMatch(/^Unit-Count--net-[0-9a-f]{8}$/);
  });

  it('a name that dashes to nothing but dashes gets the hash alone, and a long name keeps the whole id within 64', () => {
    expect(sanitizeId('売上')).toBe(sanitizeId('利益'));
    expect(derivedColumnId('売上')).toBe('443fb948');
    expect(derivedColumnId('利益')).toBe('a6782b9c');
    const long = derivedColumnId(`${'x'.repeat(70)} y`);
    expect(long).toHaveLength(64);
    expect(long).toMatch(/^x{55}-[0-9a-f]{8}$/);
    expect(() => assertIdShape(long, 'ColumnId', 's')).not.toThrow();
  });
});

describe('sanitizeId', () => {
  it('replaces characters outside [0-9a-zA-Z-] with a dash', () => {
    expect(sanitizeId('Unit Count (net)')).toBe('Unit-Count--net-');
  });

  it('truncates to 55 chars plus an 8-hex sha256 tail when over 64', () => {
    const long = 'a'.repeat(70);
    const id = sanitizeId(long);
    expect(id).toHaveLength(64);
    expect(id.slice(0, 55)).toBe('a'.repeat(55));
    expect(id).toMatch(/^a{55}-[0-9a-f]{8}$/);
    expect(sanitizeId(long)).toBe(id);
  });

  it('hashes two different long inputs to different ids', () => {
    expect(sanitizeId('a'.repeat(70))).not.toBe(sanitizeId('a'.repeat(69) + 'b'));
  });

  it('returns a 64-character id unchanged and hashes at 65', () => {
    expect(sanitizeId('a'.repeat(64))).toBe('a'.repeat(64));
    const at65 = sanitizeId('a'.repeat(65));
    expect(at65).toHaveLength(64);
    expect(at65).toMatch(/^a{55}-[0-9a-f]{8}$/);
  });
});

describe('assertIdShape and assertAlias', () => {
  it('accepts a valid id and refuses an empty or patterned one', () => {
    expect(() => assertIdShape('main-1', 'PhysicalTableId', 'lt')).not.toThrow();
    expect(() => assertIdShape('', 'PhysicalTableId', 'lt')).toThrow(/CFQ-DATAPREP-004/);
    expect(() => assertIdShape('has space', 'PhysicalTableId', 'lt')).toThrow(/CFQ-DATAPREP-004/);
    expect(() => assertIdShape('x'.repeat(65), 'PhysicalTableId', 'lt')).toThrow(
      /CFQ-DATAPREP-004/,
    );
  });

  it('alias allows any character but bounds length 1-64', () => {
    expect(() => assertAlias('Sales (net)', 'Alias', 'lt')).not.toThrow();
    expect(() => assertAlias('', 'Alias', 'lt')).toThrow(/CFQ-DATAPREP-004/);
    expect(() => assertAlias('x'.repeat(65), 'Alias', 'lt')).toThrow(/CFQ-DATAPREP-004/);
  });

  it('accepts an id and an alias of exactly 64 characters', () => {
    expect(() => assertIdShape('x'.repeat(64), 'PhysicalTableId', 'lt')).not.toThrow();
    expect(() => assertAlias('x'.repeat(64), 'Alias', 'lt')).not.toThrow();
  });
});
