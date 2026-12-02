// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  API_MEMBER_OVERRIDES_CFN,
  API_RESHAPES,
  API_RESOURCE_ROOTS,
  API_SHAPE_WALK,
  JSON_DOCUMENT_MEMBERS,
  JSON_DOCUMENT_WALK,
} from '../../src/generated/names';
import type { ApiReshape, ApiShapeEdge } from '../../src/generated/names';
import { QuickSightApp } from '../../src/constructs/app';
import { Flow } from '../../src/constructs/flow';
import { CliOperation, ResourceType } from '../../src/constructs/resource';
import type { QuickSightResource } from '../../src/constructs/resource';
import {
  applyApiShape,
  MapKeys,
  toApiBody,
  toApiJson,
  toCfnJson,
} from '../../src/constructs/serialize';
import type { ApiBodyTables, ApiShapeTables } from '../../src/constructs/serialize';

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

/** The parity case whose name starts with `start`; a start that matches nothing is an error, not an empty read. */
const caseOf = (start: string): ParityFixture['cases'][number] => {
  const found = fixture.cases.find((c) => c.name.startsWith(start));
  if (found === undefined) {
    throw new Error(`no parity case starts with "${start}"`);
  }
  return found;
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
    // The template writer is the same conversion without applyApiShape: it writes the fixture's input, and shaping that is the request.
    expectSameBytes(toCfnJson('RefreshSchedule', model), nested.input);
    expectSameBytes(
      applyApiShape(toCfnJson('RefreshSchedule', model), 'RefreshSchedule'),
      nested.output,
    );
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
    // The request nests the members under Topic; the template keeps them flat, the CloudFormation spelling the fixture's input has.
    expectSameBytes(toCfnJson('Topic', model), topic.input);
    expectSameBytes(applyApiShape(toCfnJson('Topic', model), 'Topic'), topic.output);
    expect(toApiBody('Topic', model)).toHaveProperty('Topic');
    expect(toCfnJson('Topic', model)).not.toHaveProperty('Topic');
  });

  it('nests the TopicV2 members under Topic: the TopicV2 parity case, byte for byte', () => {
    const topic = fixture.cases.find(
      (c) => c.resource === 'TopicV2' && c.name.startsWith('TopicV2Resource nests'),
    )!;
    const orders = 'arn:aws:quicksight:us-east-1:123456789012:dataset/orders';
    const items = 'arn:aws:quicksight:us-east-1:123456789012:dataset/items';
    const model = {
      awsAccountId: '123456789012',
      topicId: 'sales',
      name: 'Sales',
      description: 'Sales questions',
      dataSets: [{ dataSetArn: orders, dataSetName: 'Orders' }],
      dataSetRelations: [
        {
          left: { columnNames: ['order_id'], dataSetArn: orders },
          right: { columnNames: ['order_id'], dataSetArn: items },
        },
      ],
      customInstructions: { customInstructionsString: 'Answer briefly' },
      folderArns: ['arn:aws:quicksight:us-east-1:123456789012:folder/reports'],
      tags: [{ key: 'team', value: 'bi' }],
    };
    expectSameBytes(toApiJson(model), topic.input);
    expectSameBytes(toApiBody('TopicV2', model), topic.output);
    expectSameBytes(toCfnJson('TopicV2', model), topic.input);
    expectSameBytes(applyApiShape(toCfnJson('TopicV2', model), 'TopicV2'), topic.output);
    expect(toApiBody('TopicV2', model)).toHaveProperty('Topic');
    expect(toCfnJson('TopicV2', model)).not.toHaveProperty('Topic');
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

  it('refuses a name that is no resource before it reads the model: a document under the struct name gets the name error, not a key error', () => {
    // The slip the row above guards against, with a document whose keys are no member names. Read under no root, the conversion
    // would refuse `my-key` and advise a MapKeys, which a document refuses too; the name is what is wrong, so the name is refused.
    const model = { flowDefinition: { 'my-key': 1 } };
    const message = messageOf(() => toApiBody('FlowResource', model));
    expect(message).toBe(
      `applyApiShape: unknown resource "FlowResource"; expected one of ${Object.keys(API_RESOURCE_ROOTS).sort().join(', ')}`,
    );
    expect(message).not.toContain('is not a member name');
    // The same message as applyApiShape gives for the same name (the one helper), and the same model under the right name (control).
    expect(messageOf(() => applyApiShape({}, 'FlowResource'))).toBe(message);
    expect(toApiBody('Flow', model)).toEqual({ FlowDefinition: { 'my-key': 1 } });
  });

  it('refuses a name that is no resource before the conversion refuses what it cannot carry, on the tables it is given', () => {
    const tables: ApiBodyTables = {
      roots: { Zed: 'ZedResource', Board: 'BoardResource' },
      overridesCfn: {},
      reshapes: {},
      walk: {},
      documents: {},
      documentWalk: {},
    };
    // Each value would be refused by the conversion under the right name. The names the refusal lists are sorted.
    for (const model of [{ a: () => 1 }, { 'a b': 1 }, new Date(0) as never]) {
      expect(messageOf(() => toApiBody('Nope', model, tables))).toBe(
        'applyApiShape: unknown resource "Nope"; expected one of Board, Zed',
      );
    }
    expect(messageOf(() => toApiBody('Board', { a: () => 1 }, tables))).toContain(
      '$.a is a function',
    );
  });
});

// A JSON document is a member the model types as `any`: its keys are its own. `toApiJson` knows no struct and reads every object as
// one, so only the writers that walk the generated tables from the root of the resource can write a document as it was given:
// `toApiBody` for a request body, and `toCfnJson` for a template (the same walk without `applyApiShape`; its rows are the last ones).
describe('toApiBody: a JSON document is written as it was given', () => {
  const flow = caseOf('a FlowDefinition document comes back as it went in');
  const beside = caseOf('a FlowDefinition document that holds keys spelled like the members');
  const knowledgeBase = caseOf('a KbTemplateConfiguration.Template document three structs below');
  const documentOf = (c: ParityFixture['cases'][number]): unknown => c.input.FlowDefinition;
  const templateOf = (c: ParityFixture['cases'][number]): unknown =>
    ((c.input.KnowledgeBaseConfiguration as Json).TemplateConfiguration as Json).Template;

  it('reads a fixture with three cases that hold a document (control)', () => {
    expect(documentOf(flow)).toBeDefined();
    expect(documentOf(beside)).toBeDefined();
    expect(templateOf(knowledgeBase)).toBeDefined();
  });

  it('writes a FlowDefinition as it was given: camelCase keys, a key that is no member name, an empty key and a null stay', () => {
    const model = {
      awsAccountId: '123456789012',
      name: 'Flow one',
      flowDefinition: documentOf(flow),
    };
    // The document is the same bytes in the model and in the request; the members beside it are respelled.
    expectSameBytes(toApiBody('Flow', model), flow.output);
  });

  it('writes a document three structs below the root as it was given, and respells each struct on the way', () => {
    const model = {
      awsAccountId: '123456789012',
      knowledgeBaseId: 'kb-1',
      knowledgeBaseConfiguration: {
        templateConfiguration: { template: templateOf(knowledgeBase) },
      },
    };
    expectSameBytes(toApiBody('KnowledgeBase', model), knowledgeBase.output);
  });

  it('still respells the members beside a document, an array of structs among them (control)', () => {
    const model = {
      awsAccountId: '123456789012',
      name: 'Flow one',
      flowDefinition: documentOf(beside),
      permissions: [
        {
          principal: 'arn:aws:quicksight:us-east-1:123456789012:user/default/u',
          actions: ['quicksight:DescribeFlow'],
        },
      ],
    };
    expectSameBytes(toApiBody('Flow', model), beside.output);
  });

  it('is needed: toApiJson alone knows no struct, so it refuses the keys of the same document and respells the rest (control)', () => {
    const model = {
      awsAccountId: '123456789012',
      name: 'Flow one',
      flowDefinition: documentOf(flow),
    };
    expect(messageOf(() => toApiJson(model))).toContain(
      'toApiJson: $.flowDefinition["my-key"] is not a member name',
    );
    expect(toApiJson({ flowDefinition: { nodes: [{ id: 'n1', kpiVisual: 1 }] } })).toEqual({
      FlowDefinition: { Nodes: [{ Id: 'n1', KPIVisual: 1 }] },
    });
  });

  it('keeps a null in a document, leaves out a member set to undefined and returns a copy', () => {
    const document = { a: null, b: undefined, c: [null, { d: undefined, e: 1 }] };
    const body = toApiBody('Flow', { flowDefinition: document });
    const written = body.FlowDefinition as Json;
    expect(Object.keys(written)).toEqual(['a', 'c']);
    // JSON.stringify leaves out a member set to undefined by itself, so the text cannot show that the nested one is gone.
    expect(Object.keys((written.c as unknown[])[1] as object)).toEqual(['e']);
    expect(JSON.stringify(body)).toBe('{"FlowDefinition":{"a":null,"c":[null,{"e":1}]}}');
    expect(written).not.toBe(document);
    (written.c as unknown[]).push('changed');
    expect(document.c).toHaveLength(2);
  });

  it('leaves out a document set to undefined, as it leaves out any member, and keeps one set to null', () => {
    // toEqual skips a key whose value is undefined, so the keys are read: a body that kept FlowDefinition: undefined has two.
    const body = toApiBody('Flow', { name: 'x', flowDefinition: undefined });
    expect(Object.keys(body)).toEqual(['Name']);
    expect(body.Name).toBe('x');
    expect(JSON.stringify(toApiBody('Flow', { flowDefinition: null }))).toBe(
      '{"FlowDefinition":null}',
    );
  });

  it('carries a document key named __proto__ or constructor as data: own properties, the prototype untouched', () => {
    const document = JSON.parse('{"__proto__": {"x": 1}, "constructor": 2}') as Json;
    const written = toApiBody('Flow', { flowDefinition: document }).FlowDefinition as Json;
    expect(Object.getPrototypeOf(written)).toBe(Object.prototype);
    expect(Object.keys(written)).toEqual(['__proto__', 'constructor']);
    expect(Object.getOwnPropertyDescriptor(written, '__proto__')?.value).toEqual({ x: 1 });
  });

  it('writes an object met twice as two copies: a shared value is no cycle', () => {
    const shared = { n: 1 };
    const written = toApiBody('Flow', { flowDefinition: { a: shared, b: [shared] } });
    expect(JSON.stringify(written)).toBe('{"FlowDefinition":{"a":{"n":1},"b":[{"n":1}]}}');
    // The text is the same if one object were written twice or the caller's own were handed back, so the objects are compared.
    const document = written.FlowDefinition as { a: unknown; b: unknown[] };
    expect(document.a).not.toBe(document.b[0]);
    expect(document.a).not.toBe(shared);
    expect(document.b[0]).not.toBe(shared);
  });

  const tail = 'a JSON document holds only plain objects, arrays and scalars';
  class Held {}
  const cycle: Json = { a: 1 };
  cycle.self = cycle;
  // [what it is, the document, the refusal]: the path is the one the caller wrote, `my-key` quoted.
  it.each([
    ['a function', { a: () => 1 }, `$.flowDefinition.a is a function; ${tail}`],
    ['a symbol', { a: [Symbol('s')] }, `$.flowDefinition.a[0] is a symbol; ${tail}`],
    ['a bigint', { 'my-key': BigInt(1) }, `$.flowDefinition["my-key"] is a bigint; ${tail}`],
    [
      'NaN',
      { a: [1, Number.NaN] },
      '$.flowDefinition.a[1] is a non-finite number; it would be written as null; give a finite number',
    ],
    [
      'Infinity',
      { a: Number.POSITIVE_INFINITY },
      '$.flowDefinition.a is a non-finite number; it would be written as null; give a finite number',
    ],
    [
      'an undefined array entry',
      { a: [1, undefined] },
      '$.flowDefinition.a[1] is an undefined array entry; it would be written as null; remove the entry',
    ],
    [
      'a hole in an array',
      { a: [1, , 3] },
      '$.flowDefinition.a[1] is an undefined array entry; it would be written as null; remove the entry',
    ],
    ['a Date', { when: new Date(0) }, `$.flowDefinition.when is an instance of Date; ${tail}`],
    ['a Map', { m: new Map() }, `$.flowDefinition.m is an instance of Map; ${tail}`],
    ['a class instance', { h: new Held() }, `$.flowDefinition.h is an instance of Held; ${tail}`],
    [
      'a MapKeys, which has no keys to protect in a document',
      { m: new MapKeys({ a: 1 }) },
      `$.flowDefinition.m is an instance of MapKeys; ${tail}`,
    ],
    [
      'a document that holds itself',
      cycle,
      `$.flowDefinition.self refers back to $.flowDefinition; ${tail}`,
    ],
  ])('refuses %s in a document, with the path inside it', (_kind, document, refusal) => {
    expect(messageOf(() => toApiBody('Flow', { flowDefinition: document }))).toBe(
      `toApiJson: ${refusal}`,
    );
  });

  it('refuses the same values outside a document in the words it always has (control)', () => {
    expect(messageOf(() => toApiBody('Flow', { name: () => 1 }))).toBe(
      'toApiJson: $.name is a function; only plain objects, arrays, MapKeys and scalars serialize',
    );
  });

  // The template is written by toCfnJson: the same walk from the root of the resource, without applyApiShape. It holds every row
  // above for the template, and it reads the fixture's input where the request reads the output; the three document cases have no
  // member the API renames or nests, so the two writers write the same bytes for them.
  describe('toCfnJson, the same walk for the template', () => {
    const besideModel = {
      awsAccountId: '123456789012',
      name: 'Flow one',
      flowDefinition: documentOf(beside),
      permissions: [
        {
          principal: 'arn:aws:quicksight:us-east-1:123456789012:user/default/u',
          actions: ['quicksight:DescribeFlow'],
        },
      ],
    };
    const flowModel = {
      awsAccountId: '123456789012',
      name: 'Flow one',
      flowDefinition: documentOf(flow),
    };
    const knowledgeBaseModel = {
      awsAccountId: '123456789012',
      knowledgeBaseId: 'kb-1',
      knowledgeBaseConfiguration: {
        templateConfiguration: { template: templateOf(knowledgeBase) },
      },
    };

    it('writes the three document cases as they were given: the fixture input, and the bytes toApiBody writes for them', () => {
      expectSameBytes(toCfnJson('Flow', flowModel), flow.input);
      expectSameBytes(toCfnJson('Flow', flowModel), toApiBody('Flow', flowModel));
      expectSameBytes(toCfnJson('Flow', besideModel), beside.input);
      expectSameBytes(toCfnJson('Flow', besideModel), toApiBody('Flow', besideModel));
      expectSameBytes(toCfnJson('KnowledgeBase', knowledgeBaseModel), knowledgeBase.input);
      expectSameBytes(
        toCfnJson('KnowledgeBase', knowledgeBaseModel),
        toApiBody('KnowledgeBase', knowledgeBaseModel),
      );
    });

    it('keeps a null in a document, leaves out a member set to undefined and returns a copy', () => {
      const document = { a: null, b: undefined, c: [null, { d: undefined, e: 1 }] };
      const body = toCfnJson('Flow', { flowDefinition: document });
      const written = body.FlowDefinition as Json;
      expect(Object.keys(written)).toEqual(['a', 'c']);
      expect(Object.keys((written.c as unknown[])[1] as object)).toEqual(['e']);
      expect(JSON.stringify(body)).toBe('{"FlowDefinition":{"a":null,"c":[null,{"e":1}]}}');
      expect(written).not.toBe(document);
      (written.c as unknown[]).push('changed');
      expect(document.c).toHaveLength(2);
    });

    it('leaves out a document set to undefined and keeps one set to null', () => {
      const body = toCfnJson('Flow', { name: 'x', flowDefinition: undefined });
      expect(Object.keys(body)).toEqual(['Name']);
      expect(JSON.stringify(toCfnJson('Flow', { flowDefinition: null }))).toBe(
        '{"FlowDefinition":null}',
      );
    });

    it('carries a document key named __proto__ or constructor as data: own properties, the prototype untouched', () => {
      const document = JSON.parse('{"__proto__": {"x": 1}, "constructor": 2}') as Json;
      const written = toCfnJson('Flow', { flowDefinition: document }).FlowDefinition as Json;
      expect(Object.getPrototypeOf(written)).toBe(Object.prototype);
      expect(Object.keys(written)).toEqual(['__proto__', 'constructor']);
      expect(Object.getOwnPropertyDescriptor(written, '__proto__')?.value).toEqual({ x: 1 });
    });

    it('writes an object met twice as two copies: a shared value is no cycle', () => {
      const shared = { n: 1 };
      const written = toCfnJson('Flow', { flowDefinition: { a: shared, b: [shared] } });
      expect(JSON.stringify(written)).toBe('{"FlowDefinition":{"a":{"n":1},"b":[{"n":1}]}}');
      const document = written.FlowDefinition as { a: unknown; b: unknown[] };
      expect(document.a).not.toBe(document.b[0]);
      expect(document.a).not.toBe(shared);
    });

    it('refuses what JSON cannot carry in a document with the path inside it, in the words of toApiBody', () => {
      expect(messageOf(() => toCfnJson('Flow', { flowDefinition: { a: () => 1 } }))).toBe(
        `toApiJson: $.flowDefinition.a is a function; ${tail}`,
      );
      expect(messageOf(() => toCfnJson('Flow', { flowDefinition: { when: new Date(0) } }))).toBe(
        `toApiJson: $.flowDefinition.when is an instance of Date; ${tail}`,
      );
      expect(messageOf(() => toCfnJson('Flow', { flowDefinition: cycle }))).toBe(
        `toApiJson: $.flowDefinition.self refers back to $.flowDefinition; ${tail}`,
      );
    });

    it('still respells the members outside a document, and refuses a key there that is no member name (control)', () => {
      expect(toCfnJson('Flow', { name: 'x', description: 'd' })).toEqual({
        Name: 'x',
        Description: 'd',
      });
      expect(messageOf(() => toCfnJson('Flow', { 'my-key': 1 }))).toContain(
        'toApiJson: $["my-key"] is not a member name',
      );
    });

    it.each([
      ['an array', []],
      ['null', null],
      ['a string', 'TopicId'],
    ])('refuses %s as the root value: it is no object that can carry members', (_label, root) => {
      expect(() => toCfnJson('Topic', root as never)).toThrow(
        'toCfnJson: the template properties of "Topic" must be a plain object',
      );
    });

    it('refuses a name that is no resource before it reads the model, with the names applyApiShape lists', () => {
      const message = messageOf(() =>
        toCfnJson('FlowResource', { flowDefinition: { 'my-key': 1 } }),
      );
      expect(message).toBe(
        `applyApiShape: unknown resource "FlowResource"; expected one of ${Object.keys(API_RESOURCE_ROOTS).sort().join(', ')}`,
      );
      expect(message).toBe(messageOf(() => toApiBody('FlowResource', flowModel)));
    });
  });
});

// The generated tables have no array or map edge to a document today, so the layers are read through tables of their own.
describe('toApiBody: a JSON document below arrays and maps', () => {
  const edges: Record<string, Record<string, ApiShapeEdge>> = {
    BoardResource: {
      Panels: { struct: 'Panel', wrap: ['array'] },
      ByName: { struct: 'Panel', wrap: ['map'] },
      Grid: { struct: 'Panel', wrap: ['array', 'map'] },
    },
  };
  const tables: ApiBodyTables = {
    roots: { Board: 'BoardResource' },
    overridesCfn: { Panel: { Title: 'Heading' } },
    reshapes: {},
    walk: edges,
    documents: { Panel: ['Spec'] },
    documentWalk: edges,
  };
  const body = (model: Json): Json => toApiBody('Board', model, tables);

  it('writes the document of each struct in an array, and respells what is beside it', () => {
    expectSameBytes(body({ panels: [{ title: 't', spec: { 'a-b': 1 } }, { title: 'u' }] }), {
      Panels: [{ Heading: 't', Spec: { 'a-b': 1 } }, { Heading: 'u' }],
    });
  });

  it('writes the document of each struct in a MapKeys, whose own keys stay', () => {
    expectSameBytes(
      body({ byName: new MapKeys({ 'my-id': { title: 't', spec: { 'x-y': [null] } } }) }),
      { ByName: { 'my-id': { Heading: 't', Spec: { 'x-y': [null] } } } },
    );
  });

  it('spells the keys of a plain object at a map layer as it always has, and writes the document in it as given', () => {
    expectSameBytes(body({ byName: { idOne: { title: 't', spec: { 'x-y': 1 } } } }), {
      ByName: { IdOne: { Heading: 't', Spec: { 'x-y': 1 } } },
    });
  });

  it('reads an array of maps layer by layer', () => {
    expectSameBytes(body({ grid: [new MapKeys({ 'k-1': { spec: { 'a-b': 1 } } })] }), {
      Grid: [{ 'k-1': { Spec: { 'a-b': 1 } } }],
    });
  });

  it('reads a value of another kind than its layer as toApiJson reads it: nothing below it is a document', () => {
    // An object where the table says array: not walked, so its members are respelled and a key that is no member name is refused.
    expect(messageOf(() => body({ panels: { spec: { 'a-b': 1 } } }))).toContain(
      'toApiJson: $.panels.spec["a-b"] is not a member name',
    );
    expect(body({ panels: 'x', byName: 'y' })).toEqual({ Panels: 'x', ByName: 'y' });
  });

  it('reads a MapKeys where the table says array, and an array where it says map, the same way', () => {
    expect(
      messageOf(() => body({ panels: new MapKeys({ 'my-id': { spec: { 'a-b': 1 } } }) })),
    ).toContain('toApiJson: $.panels["my-id"].spec["a-b"] is not a member name');
    expect(messageOf(() => body({ byName: [{ spec: { 'a-b': 1 } }] }))).toContain(
      'toApiJson: $.byName[0].spec["a-b"] is not a member name',
    );
  });

  it('knows a document by its struct: the same key below a struct no table names is respelled (control)', () => {
    expect(messageOf(() => body({ other: { spec: { 'a-b': 1 } } }))).toContain(
      'toApiJson: $.other.spec["a-b"] is not a member name',
    );
  });
});

// A document is found by the CloudFormation name of its member, before applyApiShape respells the member or moves it under another key,
// so a table that spells the document member another way, or a reshape that moves it, leaves the document as it was given. The generated
// tables hold neither today, so these tables are planted.
describe('toApiBody: a JSON document that the API tables respell or move', () => {
  const tables: ApiBodyTables = {
    roots: { Board: 'BoardResource', Sheet: 'SheetResource' },
    overridesCfn: { BoardResource: { Title: 'Heading', Spec: 'Specification' } },
    reshapes: { Sheet: { nestUnder: 'Body', members: ['Doc', 'Note'] } },
    walk: {},
    documents: { BoardResource: ['Spec'], SheetResource: ['Doc'] },
    documentWalk: {},
  };

  it('writes a document whose member the API spells another way as it was given, under the API spelling', () => {
    expectSameBytes(toApiBody('Board', { title: 't', spec: { 'a-b': 1 } }, tables), {
      Heading: 't',
      Specification: { 'a-b': 1 },
    });
  });

  it('writes a document the reshape moves under another key as it was given, beside the members that move with it', () => {
    expectSameBytes(toApiBody('Sheet', { name: 'n', doc: { 'a-b': 1 }, note: 'x' }, tables), {
      Name: 'n',
      Body: { Doc: { 'a-b': 1 }, Note: 'x' },
    });
  });

  it('respells the key of a member the tables do not name a document (control)', () => {
    expect(
      messageOf(() => toApiBody('Board', { title: 't', other: { 'a-b': 1 } }, tables)),
    ).toContain('toApiJson: $.other["a-b"] is not a member name');
    expect(
      messageOf(() => toApiBody('Sheet', { name: 'n', other: { 'a-b': 1 } }, tables)),
    ).toContain('toApiJson: $.other["a-b"] is not a member name');
  });
});

/** How a construct that leads to a JSON document is built around one and read back, for the proof rows below. */
interface Proof {
  /** The construct, built in an app of its own around `document`. */
  readonly build: (app: QuickSightApp, document: unknown) => QuickSightResource;
  /** Where the construct writes the document in one of its outputs. */
  readonly read: (output: Json) => unknown;
  /** Documents whose keys a writer that respells or refuses would change, as [what the document holds, the document]. */
  readonly documents: () => ReadonlyArray<readonly [string, unknown]>;
}

/**
 * Every resource that leads to a JSON document and has a construct, with how to prove it. The guard below fails for a construct that
 * leads to a document and is not listed, and for an entry whose resource is not such a construct; the rows after it run every entry
 * through every output.
 */
const PROVEN: Readonly<Record<string, Proof>> = {
  Flow: {
    build: (app, flowDefinition) =>
      new Flow(app, 'Proof', { resourceId: 'proof', name: 'Proof', flowDefinition }),
    read: (output) => output.FlowDefinition,
    documents: () => [
      [
        'keys that are no member names, an empty key, a null, the name of a member and the keys __proto__ and constructor',
        caseOf('a FlowDefinition document comes back as it went in').input.FlowDefinition,
      ],
      [
        'the members of the flow spelled in camelCase',
        caseOf('a FlowDefinition document that holds keys spelled like the members').input
          .FlowDefinition,
      ],
    ],
  },
};

describe('the generated JSON-document tables', () => {
  it('name the two documents of the committed model and the two edges that lead to one', () => {
    expect(JSON_DOCUMENT_MEMBERS).toEqual({
      FlowResource: ['FlowDefinition'],
      KbTemplateConfiguration: ['Template'],
    });
    expect(JSON_DOCUMENT_WALK).toEqual({
      KnowledgeBaseConfiguration: { TemplateConfiguration: { struct: 'KbTemplateConfiguration' } },
      KnowledgeBaseResource: {
        KnowledgeBaseConfiguration: { struct: 'KnowledgeBaseConfiguration' },
      },
    });
  });

  // A document is kept as it was given only by the writers that walk to it from the root of the resource: toApiBody for a request body
  // and toCfnJson, its twin without applyApiShape, for a template. A construct that writes either output with toApiJson alone respells
  // the keys of a document and refuses a key that is no member name, as Analysis, Dashboard, DataSet, Folder and Theme would (none leads
  // to a document). The doc of a JSON-document member says nothing of either writer (the rows of @cfq/schema-gen pin its text), so a
  // construct that leads to a document is admitted only with rows that prove that BOTH its template and its request bodies keep the
  // document as it was given: its entry in PROVEN, which the rows below run through every output. That proof is all that stands
  // between a respelled document and a user. KnowledgeBase, the other resource whose documents the tables name, has no construct yet.
  // A schema refresh and a `json` entry can add a document under any resource without a change in this package; this row fails at that
  // refresh and names the resource.
  it('lead from no resource that has a construct unless the construct is proven below', () => {
    const documentResources = ['Flow', 'KnowledgeBase'];
    const leads = (short: string): boolean => {
      const root = API_RESOURCE_ROOTS[short]!;
      return root in JSON_DOCUMENT_MEMBERS || root in JSON_DOCUMENT_WALK;
    };
    const constructed = Object.values(ResourceType).map(String);
    // The lookup reads what it should: every construct has a root, and the tables lead from the roots of the two resources that hold a
    // document.
    expect(constructed.filter((short) => API_RESOURCE_ROOTS[short] === undefined)).toEqual([]);
    expect(documentResources.filter(leads)).toEqual(documentResources);
    // The two lists are one list: a construct that leads to a document and has no proof is named here, and a proof for a resource that
    // has no construct or leads to no document is named too, so the rows below run on exactly the constructs the tables lead from.
    expect(constructed.filter(leads).sort()).toEqual(Object.keys(PROVEN).sort());
  });
});

/** The outputs of a construct that carry its document: both requests, the template and the definition the rules read. */
const OUTPUTS: ReadonlyArray<readonly [string, (resource: QuickSightResource) => Json]> = [
  ['the create request', (resource) => resource.toCliInput(CliOperation.CREATE)],
  ['the update request', (resource) => resource.toCliInput(CliOperation.UPDATE)],
  ['the template properties', (resource) => resource.toCloudFormation().properties],
  ['the definition', (resource) => resource.toDefinition()],
];

// The proof the guard above asks for: a rich document goes in through the props of the construct and comes out of every output it
// writes as it went in, byte for byte and as a copy, so neither the template nor a request respells, refuses or drops a key of it.
// That toApiJson alone would not do this is the control of the rows of toApiBody above.
describe.each(Object.entries(PROVEN))(
  '%s writes the document it leads to as it was given',
  (_short, proof) => {
    describe.each(proof.documents())('a document with %s', (_what, document) => {
      it.each(OUTPUTS)('%s carries it byte for byte, as a copy', (_output, outputOf) => {
        const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
        const written = proof.read(outputOf(proof.build(app, document)));
        expectSameBytes(written, document);
        expect(written).not.toBe(document);
      });
    });
  },
);
