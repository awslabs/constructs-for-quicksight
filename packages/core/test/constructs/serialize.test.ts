// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  API_MEMBER_OVERRIDES,
  API_MEMBER_OVERRIDES_CFN,
  MEMBER_NAMES,
} from '../../src/generated/names';
import { MapKeys, toApiJson, toPascalKey } from '../../src/constructs/serialize';

describe('toPascalKey', () => {
  it('capitalizes the first letter when the generated tables have no entry', () => {
    // These keys are absent from MEMBER_NAMES, so the first-letter rule is what answers.
    for (const absent of ['count', 'nothing', 'AwsAccountId']) {
      expect(MEMBER_NAMES[absent]).toBeUndefined();
    }
    expect(toPascalKey('count')).toBe('Count');
    expect(toPascalKey('nothing')).toBe('Nothing');
    // A key that is already PascalCase (a request-level name) passes through.
    expect(toPascalKey('AwsAccountId')).toBe('AwsAccountId');
  });
  it('consults the generated table for a member that is in it', () => {
    expect(MEMBER_NAMES.awsAccountId).toBe('AwsAccountId');
    expect(toPascalKey('awsAccountId')).toBe('AwsAccountId');
  });
  it.each([
    ['kpiVisual', 'KPIVisual'],
    ['fromProp', 'From'],
    ['iamParameters', 'IAMParameters'],
    ['typeProp', 'Type'],
    ['rangeProp', 'Range'],
    // A real member that only looks like a renamed one: it keeps its own spelling.
    ['fromValue', 'FromValue'],
  ])('consults MEMBER_NAMES before the first-letter rule: %s -> %s', (camel, pascal) => {
    expect(MEMBER_NAMES[camel]).toBe(pascal);
    expect(toPascalKey(camel)).toBe(pascal);
  });
  it('agrees with MEMBER_NAMES on every entry: the key converter respells nothing by member name', () => {
    for (const [camel, pascal] of Object.entries(MEMBER_NAMES)) {
      expect(toPascalKey(camel)).toBe(pascal);
    }
  });
  it('leaves the API respelling to applyApiShape: the struct-keyed table names CloudFormation members that MEMBER_NAMES knows', () => {
    expect(MEMBER_NAMES.timeZone).toBe('TimeZone');
    expect(API_MEMBER_OVERRIDES_CFN.ScheduleFrequency.TimeZone).toBe('Timezone');
    expect(toPascalKey('timeZone')).toBe('TimeZone');
    const cfnNames = new Set(Object.values(MEMBER_NAMES));
    for (const members of Object.values(API_MEMBER_OVERRIDES_CFN)) {
      for (const cfn of Object.keys(members)) {
        expect(cfnNames.has(cfn)).toBe(true);
      }
    }
  });
  it('keeps the two generated override tables in step: every camelCase key maps to exactly one CloudFormation key per struct', () => {
    const camelByCfn = new Map<string, string[]>();
    for (const [camel, cfn] of Object.entries(MEMBER_NAMES)) {
      camelByCfn.set(cfn, [...(camelByCfn.get(cfn) ?? []), camel]);
    }
    expect(Object.keys(API_MEMBER_OVERRIDES).sort()).toEqual(
      Object.keys(API_MEMBER_OVERRIDES_CFN).sort(),
    );
    for (const [struct, byCamel] of Object.entries(API_MEMBER_OVERRIDES)) {
      const byCfn = API_MEMBER_OVERRIDES_CFN[struct];
      expect(Object.keys(byCfn)).toHaveLength(Object.keys(byCamel).length);
      for (const [camel, api] of Object.entries(byCamel)) {
        const cfn = MEMBER_NAMES[camel];
        expect(cfn).toBeDefined();
        expect(camelByCfn.get(cfn)).toEqual([camel]);
        expect(byCfn[cfn]).toBe(api);
      }
    }
  });
  it.each(['constructor', 'toString', 'hasOwnProperty', 'valueOf'])(
    'does not read %s from the table prototype',
    (key) => {
      expect(toPascalKey(key)).toBe(key.charAt(0).toUpperCase() + key.slice(1));
    },
  );
  it.each([
    ['a trailing space', 'dataSetArn '],
    ['a leading space', ' sheetId'],
    ['an empty key', ''],
    ['a hyphen', 'sheet-id'],
    ['an inner space', 'sheet id'],
    ['an underscore', 'sheet_id'],
    ['the prototype key', '__proto__'],
    ['a leading digit', '1sheet'],
  ])(
    'refuses %s, which no member can be named: the first-letter fallback never guesses',
    (_label, key) => {
      expect(() => toPascalKey(key)).toThrow(
        `toPascalKey: "${key}" is not a member name (letters and digits, starting with a letter)`,
      );
    },
  );
});

describe('toApiJson', () => {
  it('converts nested keys, drops undefined, keeps arrays', () => {
    expect(
      toApiJson({
        name: 'x',
        sheets: [{ sheetId: 's1', visuals: undefined }],
        themeArn: undefined,
      }),
    ).toEqual({
      Name: 'x',
      Sheets: [{ SheetId: 's1' }],
    });
  });
  it('leaves user-keyed map keys alone when wrapped in MapKeys', () => {
    const out = toApiJson({
      physicalTableMap: new MapKeys({ main: { customSql: { name: 'q' } } }),
    });
    expect(out).toEqual({ PhysicalTableMap: { main: { CustomSql: { Name: 'q' } } } });
  });
  it('tests a MapKeys by its brand, an own property its constructor stamps: isMapKeys', () => {
    const brand = Symbol.for('@cfq/core.MapKeys');
    const real = new MapKeys({ main: 1 });
    expect(MapKeys.isMapKeys(real)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(real, brand)?.value).toBe(true);
    expect(Object.keys(real)).toEqual(['record']);
    expect(MapKeys.isMapKeys({ record: { main: 1 } })).toBe(false);
    expect(MapKeys.isMapKeys({ [brand]: true })).toBe(false);
    expect(MapKeys.isMapKeys({ [brand]: true, record: [] })).toBe(false);
    expect(MapKeys.isMapKeys(null)).toBe(false);
    expect(MapKeys.isMapKeys('MapKeys')).toBe(false);
  });
  it('serializes a MapKeys built by another loaded copy of the package: the brand, not the prototype', () => {
    const brand = Symbol.for('@cfq/core.MapKeys');
    // What a second copy's MapKeys is: the same shape and brand, another class.
    class MapKeysFromAnotherCopy {
      public constructor(public readonly record: Record<string, unknown>) {
        Object.defineProperty(this, brand, { value: true });
      }
    }
    const copy = new MapKeysFromAnotherCopy({ main: { customSql: { name: 'q' } } });
    expect(toApiJson({ physicalTableMap: copy })).toEqual({
      PhysicalTableMap: { main: { CustomSql: { Name: 'q' } } },
    });
    const literal = { [brand]: true, record: { main: { name: 'q' } } };
    expect(toApiJson({ physicalTableMap: literal })).toEqual({
      PhysicalTableMap: { main: { Name: 'q' } },
    });
    expect(MapKeys.isMapKeys(copy)).toBe(true);
  });
  it('passes scalars, null and booleans through unchanged', () => {
    expect(toApiJson({ show: false, count: 0, nothing: null })).toEqual({
      Show: false,
      Count: 0,
      Nothing: null,
    });
  });
  it("spells a member by MEMBER_NAMES alone; the API respelling is applyApiShape's, over this output", () => {
    expect(toApiJson({ scheduleFrequency: { timeZone: 'UTC' } })).toEqual({
      ScheduleFrequency: { TimeZone: 'UTC' },
    });
  });
  it('drops an undefined member of a plain object: the key is absent, not present with undefined', () => {
    const out = toApiJson({ name: 'x', themeArn: undefined }) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(['Name']);
    expect(out).toStrictEqual({ Name: 'x' });
  });
  it('drops an undefined value of a MapKeys record the same way', () => {
    const out = toApiJson(new MapKeys({ main: { name: 'q' }, gone: undefined })) as Record<
      string,
      unknown
    >;
    expect(Object.keys(out)).toEqual(['main']);
    expect(out).toStrictEqual({ main: { Name: 'q' } });
  });
  it('carries a MapKeys key named __proto__ or constructor as data: own properties, no prototype change, nothing dropped', () => {
    const record = {
      ['__proto__']: { name: 'x' },
      constructor: { name: 'y' },
      plain: { name: 'z' },
    };
    const out = toApiJson({ tableMap: new MapKeys(record) }) as Record<string, unknown>;
    const map = out.TableMap as Record<string, unknown>;
    expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
    expect(Object.keys(map).sort()).toEqual(['__proto__', 'constructor', 'plain']);
    expect(Object.getOwnPropertyDescriptor(map, '__proto__')?.value).toEqual({ Name: 'x' });
    expect(Object.getOwnPropertyDescriptor(map, 'constructor')?.value).toEqual({ Name: 'y' });
    expect(map.plain).toEqual({ Name: 'z' });
    // Nothing leaked onto the shared prototype.
    expect(({} as Record<string, unknown>).Name).toBeUndefined();
  });
  it('refuses a model key named __proto__, and carries constructor as an ordinary member', () => {
    const hostile: unknown = JSON.parse('{"__proto__": {"name": "x"}}');
    expect(() => toApiJson(hostile)).toThrow('toApiJson: $.__proto__ is not a member name');
    expect(toApiJson({ constructor: 'x' })).toStrictEqual({ Constructor: 'x' });
  });
  it('refuses a misspelled key it cannot spell, naming the key and where it sits', () => {
    expect(() => toApiJson({ sheets: [{ 'sheetId ': 's1' }] })).toThrow(
      'toApiJson: $.sheets[0]["sheetId "] is not a member name',
    );
  });
  it.each([
    ['a dotted key', { x: { 'a.b': 1 } }, '$.x["a.b"]'],
    ['an empty key', { sheets: [{ '': 1 }] }, '$.sheets[0][""]'],
    ['a trailing-space key', { sheets: [{ 'sheetId ': 1 }] }, '$.sheets[0]["sheetId "]'],
  ])(
    'renders %s in bracket notation with JSON quoting, so the path is unambiguous',
    (_l, v, at) => {
      expect(() => toApiJson(v)).toThrow(
        `toApiJson: ${at} is not a member name (letters and digits, starting with a letter); if this is a user-keyed map, wrap it in MapKeys`,
      );
    },
  );
  it('bracket-quotes a user key in the path of a refusal below a MapKeys', () => {
    expect(() => toApiJson({ tables: new MapKeys({ 'table-1': { 'a b': 1 } }) })).toThrow(
      'toApiJson: $.tables["table-1"]["a b"] is not a member name',
    );
  });
  it('names the path of a key it cannot spell several levels down, and says to wrap a user-keyed map', () => {
    expect(() => toApiJson({ analysis: { sheets: [{ visuals: { 'sheet-id': 1 } }] } })).toThrow(
      'toApiJson: $.analysis.sheets[0].visuals["sheet-id"] is not a member name (letters and digits, starting with a letter); if this is a user-keyed map, wrap it in MapKeys',
    );
  });
  it('refuses two keys that spell one member, rather than letting the later one win', () => {
    expect(() => toApiJson({ name: 'a', Name: 'b' })).toThrow(
      'toApiJson: $ writes the key "Name" twice',
    );
  });
  it('words the duplicate-key refusal for either rendering: the key is the target\'s, not "the API\'s"', () => {
    // The whole text, anchored: it passes only when something throws, and it fails on "the API key".
    expect(() => toApiJson({ name: 'a', Name: 'b' })).toThrow(
      /^toApiJson: \$ writes the key "Name" twice$/,
    );
  });
  it.each([
    ['a Date', () => new Date(0), 'Date'],
    [
      'a class instance',
      () =>
        new (class Topic {
          public readonly node = {};
        })(),
      'Topic',
    ],
  ])('refuses %s, naming its type and where it sits', (_label, make, typeName) => {
    expect(() => toApiJson({ sheets: [{ createdTime: make() }] })).toThrow(
      `toApiJson: $.sheets[0].createdTime is an instance of ${typeName}; only plain objects, arrays, MapKeys and scalars serialize`,
    );
    expect(() => toApiJson({ tableMap: new MapKeys({ main: make() }) })).toThrow(
      `toApiJson: $.tableMap.main is an instance of ${typeName}`,
    );
  });

  describe('what a prototype makes of a refused object', () => {
    it('does not call an object whose members sit on a prototype object "a Object instance"', () => {
      const inherited = Object.create({ DayOfWeek: 'MONDAY' }) as object;
      expect(() => toApiJson({ refreshOnDay: inherited })).toThrow(
        'toApiJson: $.refreshOnDay is an object with a non-plain prototype; only plain objects, arrays, MapKeys and scalars serialize',
      );
    });
    it('does not trust an own data key named constructor: it is no class name', () => {
      class Held {}
      const odd = Object.assign(new Held(), { constructor: 'Pretender' });
      expect(() => toApiJson({ held: odd })).toThrow(
        'toApiJson: $.held is an object with a non-plain prototype; only plain objects',
      );
    });
    it('reads a construct class as "an instance of <Name>", with no article to get wrong', () => {
      class Element {}
      expect(() => toApiJson({ element: new Element() })).toThrow(
        'toApiJson: $.element is an instance of Element; only plain objects',
      );
    });
  });

  describe('a value JSON.stringify would drop or choke on', () => {
    it.each([
      ['a function', () => () => 1, 'a function'],
      ['a symbol', () => Symbol('s'), 'a symbol'],
      ['a bigint', () => BigInt(1), 'a bigint'],
    ])('refuses %s with the path it sits at', (_label, make, kind) => {
      expect(() => toApiJson({ definition: make() })).toThrow(
        `toApiJson: $.definition is ${kind}; only plain objects, arrays, MapKeys and scalars serialize`,
      );
      expect(() => toApiJson({ items: [1, make()] })).toThrow(`toApiJson: $.items[1] is ${kind}`);
      expect(() => toApiJson({ tables: new MapKeys({ main: make() }) })).toThrow(
        `toApiJson: $.tables.main is ${kind}`,
      );
    });
    // JSON.stringify writes each of these as `null`, so the refusal says what to do, and not that only plain objects, arrays and
    // scalars serialize (a number is a scalar: that tail read as allowing it).
    it.each([
      ['NaN', () => Number.NaN],
      ['Infinity', () => Number.POSITIVE_INFINITY],
      ['-Infinity', () => Number.NEGATIVE_INFINITY],
    ])('refuses %s with the path it sits at and says to give a finite number', (_label, make) => {
      const kind = 'a non-finite number; it would be written as null; give a finite number';
      expect(() => toApiJson({ definition: make() })).toThrow(`toApiJson: $.definition is ${kind}`);
      expect(() => toApiJson({ items: [1, make()] })).toThrow(`toApiJson: $.items[1] is ${kind}`);
      expect(() => toApiJson({ tables: new MapKeys({ main: make() }) })).toThrow(
        `toApiJson: $.tables.main is ${kind}`,
      );
    });
    it('refuses an undefined array entry with its index, where JSON.stringify would write null, and says to remove the entry; an undefined member is still dropped (pins kept behavior)', () => {
      expect(() => toApiJson({ items: ['arn', undefined] })).toThrow(
        'toApiJson: $.items[1] is an undefined array entry; it would be written as null; remove the entry',
      );
      expect(() => toApiJson({ nested: { rows: [{ name: 'a' }, undefined] } })).toThrow(
        'toApiJson: $.nested.rows[1] is an undefined array entry',
      );
      expect(toApiJson({ name: 'a', gone: undefined, items: [1] })).toEqual({
        Name: 'a',
        Items: [1],
      });
    });
    it('refuses a hole in a sparse array like an undefined entry: map and forEach skip holes, JSON.stringify writes null for each', () => {
      const items: unknown[] = new Array<unknown>(3);
      items[0] = 'arn';
      items[2] = 'x';
      expect(() => toApiJson({ items })).toThrow(
        'toApiJson: $.items[1] is an undefined array entry; it would be written as null; remove the entry',
      );
      const rows: unknown[] = new Array<unknown>(2);
      rows[1] = { name: 'a' };
      expect(() => toApiJson({ nested: { rows } })).toThrow(
        'toApiJson: $.nested.rows[0] is an undefined array entry',
      );
    });
    it('refuses the toDefinition method that was never called, the mistake that motivated the rule', () => {
      const holder = { toDefinition: () => ({}) };
      expect(() => toApiJson({ definition: holder.toDefinition })).toThrow(
        'toApiJson: $.definition is a function',
      );
    });
  });

  describe('a cycle', () => {
    it('is refused with the path it closes at and the path it refers back to, not a RangeError', () => {
      const parent: Record<string, unknown> = { name: 'a' };
      parent.child = { back: parent };
      expect(() => toApiJson({ root: parent })).toThrow(
        'toApiJson: $.root.child.back refers back to $.root; only plain objects, arrays, MapKeys and scalars serialize',
      );
    });
    it('is refused in an array and through a MapKeys record', () => {
      const list: unknown[] = [];
      list.push(list);
      expect(() => toApiJson({ list })).toThrow('toApiJson: $.list[0] refers back to $.list');
      const record: Record<string, unknown> = {};
      const keyed = new MapKeys(record);
      record.again = keyed;
      expect(() => toApiJson({ tables: keyed })).toThrow(
        'toApiJson: $.tables.again refers back to $.tables',
      );
    });
    it('is refused at the edge that closes it when the record under a MapKeys holds itself, not one level late', () => {
      const record: Record<string, unknown> = {};
      record.self = record;
      expect(() => toApiJson({ tables: new MapKeys(record) })).toThrow(
        'toApiJson: $.tables.self refers back to $.tables;',
      );
    });
    it('is refused at the edge that closes it when a MapKeys record is an ancestor of the wrapper, not one level late', () => {
      const record: Record<string, unknown> = {};
      record.m = new MapKeys(record);
      expect(() => toApiJson(record)).toThrow('toApiJson: $.m refers back to $;');
    });
    it('admits one object referenced from two places, which is a shared value and no cycle (pins kept behavior)', () => {
      const shared = { name: 'h' };
      expect(toApiJson({ first: shared, second: [shared, shared] })).toEqual({
        First: { Name: 'h' },
        Second: [{ Name: 'h' }, { Name: 'h' }],
      });
    });
  });
});
