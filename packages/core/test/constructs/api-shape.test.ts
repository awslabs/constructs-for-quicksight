// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  API_MEMBER_OVERRIDES_CFN,
  API_RESHAPES,
  API_RESOURCE_ROOTS,
  API_SHAPE_WALK,
} from '../../src/generated/names';
import type { ApiReshape, ApiShapeEdge } from '../../src/generated/names';
import { applyApiShape, toApiBody, toApiJson } from '../../src/constructs/serialize';
import type { ApiShapeTables } from '../../src/constructs/serialize';

type Json = Record<string, unknown>;

/** The shapes of packages/schema-gen/tests/fixtures/api-shape-parity.json that this file reads. */
interface ParityFixture {
  readonly cases: readonly {
    readonly name: string;
    readonly struct: string;
    readonly resource?: string;
    readonly input: Json;
    readonly output: Json;
  }[];
  readonly refusedCases: readonly {
    readonly name: string;
    readonly resource: string;
    /** Keys into `input`: the value at this path runs as a class instance, as a Date, or as a Set holding it (JSON cannot carry a prototype). */
    readonly instanceAt?: readonly string[];
    readonly instanceOf?: 'Date' | 'Set';
    /** With `instanceAt`: the value at that path runs as a function, a symbol, a bigint, NaN, Infinity, undefined (an array entry), a hole (the array entry is deleted, so the array is sparse), or the object that holds it (a cycle). */
    readonly valueKind?:
      'function' | 'symbol' | 'bigint' | 'nan' | 'infinity' | 'undefined' | 'hole' | 'cycle';
    /** Usually an object; a null, a string or an array root is a case too. */
    readonly input: unknown;
    readonly errorNames: readonly string[];
  }[];
  readonly walkCases: readonly {
    readonly name: string;
    readonly tables: ApiShapeTables;
    readonly resource: string;
    readonly input: Json;
    readonly output: Json;
  }[];
  readonly syntheticCases: readonly {
    readonly name: string;
    readonly resource: string;
    readonly input: Json;
    readonly output: Json;
  }[];
}

// The fixture is read by path, not imported: tsconfig.dev.json's rootDir is this package, and one file must serve both packages' tests.
const fixture = JSON.parse(
  readFileSync(
    join(__dirname, '..', '..', '..', 'schema-gen', 'tests', 'fixtures', 'api-shape-parity.json'),
    'utf8',
  ),
) as ParityFixture;

const generated: ApiShapeTables = {
  roots: API_RESOURCE_ROOTS,
  overridesCfn: API_MEMBER_OVERRIDES_CFN,
  reshapes: API_RESHAPES,
  walk: API_SHAPE_WALK,
};

/** The generated tables with one more root, so a struct-only fixture case can start at its struct. */
const startingAt = (struct: string): ApiShapeTables => ({
  ...generated,
  roots: { ...generated.roots, [struct]: struct },
});

const messageOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  return '';
};

/** Equal values and the same key order at every level, because the bytes of a request depend on both. */
const expectSameBytes = (actual: unknown, expected: unknown): void => {
  expect(actual).toEqual(expected);
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
};

describe('applyApiShape reproduces the parity fixture', () => {
  it('reads a fixture with entries in every section it reproduces', () => {
    expect(fixture.cases.length).toBeGreaterThan(0);
    expect(fixture.refusedCases.length).toBeGreaterThan(0);
    expect(fixture.walkCases.length).toBeGreaterThan(0);
    expect(fixture.syntheticCases.length).toBeGreaterThan(0);
  });

  /** The refused case's input: a copy with the value at `instanceAt` replaced by a class instance of the same members, by a Date, or by a Set holding the value. */
  class Held {}
  const inputOf = (c: ParityFixture['refusedCases'][number]): unknown => {
    if (c.instanceAt === undefined) {
      return c.input;
    }
    const copy = JSON.parse(JSON.stringify(c.input)) as Json;
    let parent = copy;
    const keys = [...c.instanceAt];
    const last = keys.pop();
    if (last === undefined) {
      throw new Error(`case "${c.name}": instanceAt names no key`);
    }
    for (const key of keys) {
      parent = parent[key] as Json;
    }
    if (c.valueKind === 'hole') {
      // JSON cannot express a hole: the entry is deleted, so the array keeps its length and forEach and map skip the index.
      delete parent[last];
      return copy;
    }
    if (c.valueKind !== undefined) {
      // A value JSON cannot carry: a function, a symbol, a bigint, NaN, Infinity, undefined, or a reference back to the object that holds it.
      const values: Record<
        Exclude<NonNullable<ParityFixture['refusedCases'][number]['valueKind']>, 'hole'>,
        unknown
      > = {
        function: () => 1,
        symbol: Symbol('held'),
        bigint: BigInt(1),
        nan: Number.NaN,
        infinity: Number.POSITIVE_INFINITY,
        undefined: undefined,
        cycle: parent,
      };
      parent[last] = values[c.valueKind];
      return copy;
    }
    const held =
      c.instanceOf === 'Date'
        ? new Date(0)
        : c.instanceOf === 'Set'
          ? new Set([parent[last]])
          : Object.assign(new Held(), parent[last] as Json);
    expect(Object.getPrototypeOf(held)).not.toBe(Object.prototype);
    parent[last] = held;
    return copy;
  };

  it.each(fixture.cases.map((c) => [c.name, c] as const))('cases: %s', (_name, c) => {
    const tables = c.resource === undefined ? startingAt(c.struct) : generated;
    const resource = c.resource ?? c.struct;
    expect(tables.roots[resource]).toBe(c.struct);
    const passed = c.input;
    const before = JSON.stringify(passed);
    expectSameBytes(applyApiShape(passed, resource, tables), c.output);
    expect(JSON.stringify(passed)).toBe(before);
  });

  it.each(fixture.refusedCases.map((c) => [c.name, c] as const))('refusedCases: %s', (_name, c) => {
    const passed = inputOf(c) as Json;
    const message = messageOf(() => applyApiShape(passed, c.resource));
    expect(message).not.toBe('');
    for (const name of c.errorNames) {
      expect(message).toContain(name);
    }
  });

  it.each(fixture.walkCases.map((c) => [c.name, c] as const))('walkCases: %s', (_name, c) => {
    expectSameBytes(applyApiShape(c.input, c.resource, c.tables), c.output);
  });

  // The fixture's synthetic case builds its tables from a small model, which core does not have; the tables below are that model's, written out by hand.
  it.each(fixture.syntheticCases.map((c) => [c.name, c] as const))(
    'syntheticCases: %s',
    (_name, c) => {
      const tables: ApiShapeTables = {
        roots: { Board: 'BoardResource', Panel: 'PanelResource' },
        overridesCfn: { PanelResource: { Note: 'Remark' } },
        reshapes: { Panel: { nestUnder: 'Body', members: ['Title'] } },
        walk: { BoardResource: { Panel: { struct: 'PanelResource' } } },
      };
      expectSameBytes(applyApiShape(c.input, c.resource, tables), c.output);
    },
  );

  it('is a real comparison: a walk edge dropped from the tables fails the nested case', () => {
    const nested = fixture.cases.find(
      (c) => c.resource === 'RefreshSchedule' && c.name.startsWith('nested:'),
    )!;
    const kept = Object.fromEntries(
      Object.entries(generated.walk).filter(([struct]) => struct !== 'RefreshScheduleResource'),
    );
    const crippled = applyApiShape(nested.input, 'RefreshSchedule', { ...generated, walk: kept });
    expect(JSON.stringify(crippled)).not.toBe(JSON.stringify(nested.output));
    // Without the edge from the root to Schedule, TimeZone is never reached.
    expect(JSON.stringify(crippled)).toContain('TimeZone');
    expect(JSON.stringify(nested.output)).not.toContain('TimeZone');
  });
});

describe('applyApiShape', () => {
  it('leaves its input unchanged', () => {
    const nested = fixture.cases.find(
      (c) => c.resource === 'RefreshSchedule' && c.name.startsWith('nested:'),
    )!;
    const before = JSON.stringify(nested.input);
    applyApiShape(nested.input, 'RefreshSchedule');
    expect(JSON.stringify(nested.input)).toBe(before);
  });

  it('carries a key named __proto__ as data: an own property, the prototype untouched, nothing dropped', () => {
    const input = JSON.parse('{"__proto__": 1, "TimeZone": "UTC"}') as Json;
    const out = applyApiShape(input, 'ScheduleFrequency', startingAt('ScheduleFrequency'));
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toEqual(['__proto__', 'Timezone']);
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value).toBe(1);
  });

  it('carries a user key named __proto__ through a map layer the same way', () => {
    const tables: ApiShapeTables = {
      roots: { Board: 'BoardResource' },
      overridesCfn: { Sheet: { Title: 'Heading' } },
      reshapes: {},
      walk: { BoardResource: { Sheets: { struct: 'Sheet', wrap: ['map'] } } },
    };
    const input = {
      Sheets: JSON.parse('{"__proto__": {"Title": "t"}, "constructor": {"Title": "u"}}') as Json,
    };
    const out = applyApiShape(input, 'Board', tables);
    const sheets = out.Sheets as Json;
    expect(Object.getPrototypeOf(sheets)).toBe(Object.prototype);
    expect(Object.keys(sheets)).toEqual(['__proto__', 'constructor']);
    expect(Object.getOwnPropertyDescriptor(sheets, '__proto__')?.value).toEqual({ Heading: 't' });
    expect(Object.getOwnPropertyDescriptor(sheets, 'constructor')?.value).toEqual({ Heading: 'u' });
  });

  it('looks a resource up among its own names: constructor and toString are no resource', () => {
    for (const name of ['constructor', 'toString', '__proto__']) {
      expect(messageOf(() => applyApiShape({}, name))).toContain(`unknown resource "${name}"`);
    }
  });
});

// One rule for every transform: a deep plain-object check over the whole input runs before the walk, so a value the walk would
// never reach is refused like one it would (the schema generator's two transforms hold the same rule).
describe('applyApiShape: the plain-object check over the whole input', () => {
  const refreshOnDayAt = (value: unknown): Json => ({
    DataSetId: 'sales',
    Schedule: { ScheduleFrequency: { Interval: 'WEEKLY', RefreshOnDay: value, TimeZone: 'UTC' } },
  });
  const rowsTables: ApiShapeTables = {
    roots: { Sheet: 'Sheet' },
    overridesCfn: { Cell: { Text: 'Label' } },
    reshapes: {},
    walk: {
      Row: { Header: { struct: 'Cell' } },
      Sheet: { Rows: { struct: 'Row', wrap: ['array'] } },
    },
  };

  it('refuses a class whose members are getters on its prototype, at a struct no table walks', () => {
    class Getters {
      get DayOfWeek(): string {
        return 'MONDAY';
      }
    }
    expect(
      messageOf(() => applyApiShape(refreshOnDayAt(new Getters()), 'RefreshSchedule')),
    ).toContain(
      'applyApiShape: $.Schedule.ScheduleFrequency.RefreshOnDay is an instance of Getters',
    );
  });

  it('refuses a Map inside an array no table walks, naming its index', () => {
    const input = { TopicId: 'sales', Name: 'Sales', DataSets: [{ DatasetName: 'a' }, new Map()] };
    expect(messageOf(() => applyApiShape(input, 'Topic'))).toContain(
      'applyApiShape: $.DataSets[1] is an instance of Map',
    );
  });

  it('refuses a Set at an array-wrapped edge of the tables, with its path', () => {
    expect(
      messageOf(() => applyApiShape({ Title: 't', Rows: new Set() }, 'Sheet', rowsTables)),
    ).toContain('applyApiShape: $.Rows is an instance of Set');
  });

  it('does not call an object whose members sit on a prototype object "a Object instance"', () => {
    const inherited = Object.create({ DayOfWeek: 'MONDAY' }) as object;
    expect(messageOf(() => applyApiShape(refreshOnDayAt(inherited), 'RefreshSchedule'))).toContain(
      'applyApiShape: $.Schedule.ScheduleFrequency.RefreshOnDay is an object with a non-plain prototype; only plain objects, arrays and scalars are shaped',
    );
  });

  it('does not trust an own data key named constructor: it is no class name', () => {
    class Held {}
    const odd = Object.assign(new Held(), { constructor: 'Pretender' });
    expect(messageOf(() => applyApiShape(refreshOnDayAt(odd), 'RefreshSchedule'))).toContain(
      'applyApiShape: $.Schedule.ScheduleFrequency.RefreshOnDay is an object with a non-plain prototype',
    );
  });

  it.each([
    ['a function', () => () => 1, 'a function'],
    ['a symbol', () => Symbol('s'), 'a symbol'],
    ['a bigint', () => BigInt(1), 'a bigint'],
  ])('refuses %s at a struct no table walks, with its path', (_label, make, kind) => {
    expect(messageOf(() => applyApiShape(refreshOnDayAt(make()), 'RefreshSchedule'))).toContain(
      `applyApiShape: $.Schedule.ScheduleFrequency.RefreshOnDay is ${kind}; only plain objects, arrays and scalars are shaped`,
    );
    expect(
      messageOf(() => applyApiShape({ Title: 't', Rows: [make()] }, 'Sheet', rowsTables)),
    ).toContain(`applyApiShape: $.Rows[0] is ${kind}`);
  });

  it('refuses a cycle with the path it closes at and the path it refers back to, not a RangeError', () => {
    const schedule: Json = { ScheduleId: 'daily' };
    schedule.ScheduleFrequency = { Interval: 'WEEKLY', Back: schedule };
    expect(
      messageOf(() => applyApiShape({ DataSetId: 'sales', Schedule: schedule }, 'RefreshSchedule')),
    ).toContain(
      'applyApiShape: $.Schedule.ScheduleFrequency.Back refers back to $.Schedule; only plain objects, arrays and scalars are shaped',
    );
    const rows: unknown[] = [];
    rows.push(rows);
    expect(
      messageOf(() => applyApiShape({ Title: 't', Rows: rows }, 'Sheet', rowsTables)),
    ).toContain('applyApiShape: $.Rows[0] refers back to $.Rows');
  });

  it('admits one object referenced from two places: a shared value is no cycle (pins kept behavior)', () => {
    const shared = { DayOfWeek: 'MONDAY' };
    expect(() =>
      applyApiShape(
        {
          DataSetId: 'sales',
          Schedule: {
            ScheduleFrequency: { Interval: 'WEEKLY', RefreshOnDay: shared, Extra: [shared] },
          },
        },
        'RefreshSchedule',
      ),
    ).not.toThrow();
  });

  it('admits a wrongly kinded plain object or scalar at an array edge: it passes through, as designed', () => {
    expect(applyApiShape({ Title: 't', Rows: 'x' }, 'Sheet', rowsTables)).toEqual({
      Title: 't',
      Rows: 'x',
    });
    expect(applyApiShape({ Title: 't', Rows: { a: 1 } }, 'Sheet', rowsTables)).toEqual({
      Title: 't',
      Rows: { a: 1 },
    });
  });

  it('admits a null-prototype object, an array and scalars below a struct no table walks', () => {
    const bare = Object.assign(Object.create(null) as Json, {
      DayOfWeek: 'MONDAY',
      Days: [1, 'two', null, true],
    });
    expect(() => applyApiShape(refreshOnDayAt(bare), 'RefreshSchedule')).not.toThrow();
  });

  it('names an instance of an anonymous class as that, not as a "object" instance', () => {
    expect(
      messageOf(() => applyApiShape(refreshOnDayAt(new (class {})()), 'RefreshSchedule')),
    ).toContain(
      'applyApiShape: $.Schedule.ScheduleFrequency.RefreshOnDay is an instance of an anonymous class; only plain objects, arrays and scalars are shaped',
    );
    expect(messageOf(() => toApiJson({ sheets: [{ createdTime: new (class {})() }] }))).toContain(
      'toApiJson: $.sheets[0].createdTime is an instance of an anonymous class; only plain objects, arrays, MapKeys and scalars serialize',
    );
  });
});

describe('ApiShapeTables', () => {
  type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

  it('is built from the generated edge and reshape types, so a change to either is a compile error here', () => {
    const edgeIsGenerated: Same<ApiShapeTables['walk'][string][string], ApiShapeEdge> = true;
    const reshapeIsGenerated: Same<ApiShapeTables['reshapes'][string], ApiReshape> = true;
    expect([edgeIsGenerated, reshapeIsGenerated]).toEqual([true, true]);
  });
});

describe('toApiBody', () => {
  it('shapes a camelCase model object as the API request: the RefreshSchedule parity case, byte for byte', () => {
    const nested = fixture.cases.find(
      (c) => c.resource === 'RefreshSchedule' && c.name.startsWith('nested:'),
    )!;
    const model = {
      awsAccountId: '123456789012',
      dataSetId: 'sales',
      schedule: {
        refreshType: 'FULL_REFRESH',
        scheduleId: 'daily',
        scheduleFrequency: {
          interval: 'WEEKLY',
          refreshOnDay: { dayOfWeek: 'MONDAY' },
          timeZone: 'America/Los_Angeles',
        },
      },
    };
    // The model is the fixture's input in camelCase, so the comparison below is the fixture's own.
    expectSameBytes(toApiJson(model), nested.input);
    expectSameBytes(toApiBody('RefreshSchedule', model), nested.output);
  });

  it('nests the Topic members under Topic: the Topic parity case, byte for byte', () => {
    const topic = fixture.cases.find(
      (c) => c.resource === 'Topic' && c.name.startsWith('TopicResource nests'),
    )!;
    const model = {
      awsAccountId: '123456789012',
      topicId: 'sales',
      name: 'Sales',
      description: 'Sales questions',
      userExperienceVersion: 'NEW_READER_EXPERIENCE',
      configOptions: { qBusinessInsightsEnabled: true },
      dataSets: [{ datasetName: 'Sales' }],
      customInstructions: { customInstructionsString: 'Answer briefly' },
      tags: [{ key: 'team', value: 'bi' }],
    };
    expectSameBytes(toApiJson(model), topic.input);
    expectSameBytes(toApiBody('Topic', model), topic.output);
  });

  it('refuses a root value that is no plain object, as toApiJson does: a Date is not an empty request', () => {
    expect(() => toApiBody('Topic', new Date(0) as never)).toThrow(
      'toApiJson: $ is an instance of Date; only plain objects, arrays, MapKeys and scalars serialize',
    );
  });

  it.each([
    ['an array', []],
    ['null', null],
    ['a string', 'TopicId'],
  ])('refuses %s as the root value: it is no object that can carry members', (_label, root) => {
    expect(() => toApiBody('Topic', root as never)).toThrow(
      'toApiBody: the request body of "Topic" must be a plain object',
    );
  });

  it('applyApiShape refuses a Map or a Set at a walked edge, with its path and the type', () => {
    expect(() => applyApiShape({ Schedule: new Map() }, 'RefreshSchedule')).toThrow(
      'applyApiShape: $.Schedule is an instance of Map; only plain objects, arrays and scalars are shaped',
    );
    expect(() =>
      applyApiShape({ Schedule: { ScheduleFrequency: new Set() } }, 'RefreshSchedule'),
    ).toThrow('applyApiShape: $.Schedule.ScheduleFrequency is an instance of Set');
  });

  it('refuses a name that is no resource short name, listing the known ones', () => {
    const message = messageOf(() => toApiBody('TopicResource', { topicId: 'sales' }));
    expect(message).toContain('unknown resource "TopicResource"');
    expect(message).toContain('Topic');
  });
});
