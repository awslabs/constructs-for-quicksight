// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { EMPTY_API_NAMES } from '../src/api-names';
import { checkCompliance, complianceViolations } from '../src/compliance';
import { emitAll, emitNames } from '../src/emit';
import { buildModel, Model, TypeRef } from '../src/generate-model';
import { loadDocuments, LoadResult } from '../src/load';
import { RegistrySchema, SchemaNode } from '../src/types';
import { emitValidators } from '../src/validate';
import { listFreeForm } from './helpers/json-members';
import { loadGenerated } from './helpers/run-generated';

// Where the JSON-document kind stops. A member is the kind when overrides.json `json` lists it and its schema node is untyped; the
// rows list every member written `{}` (listFreeForm), so a node that carries a description and nothing else is left off the list
// and refused like any other untyped node. The kind is chosen only when no schema states a constraint for the member: when two
// schemas share a definition and one bounds a member the other writes as `{}`, the member is refused, since no validator could
// check a bound on a document. A JSON document is read for null and for nothing else: null at the member is refused, as missing
// where the member is required, and a null at any depth inside the document is refused at its own path. And the kind is a member
// kind only: a model with a JSON document as array items or a map value fails the jsii checks, and the validator emitter and the
// emitter of names.ts refuse it rather than write a check or a table that reads nothing. A row marked (control) checks a premise
// the other rows rest on.

type Violation = { path: string; message: string };
type Validators = Record<string, (...a: unknown[]) => Violation[]>;

const FLOW = 'AWS::QuickSight::Flow';
const BRAND = 'AWS::QuickSight::Brand';

/**
 * A closed resource root shaped like AWS::QuickSight::Flow, the way its registry schema writes it: FlowDefinition `{}` and
 * required. `properties` adds members or replaces one in place; `definitions` is the schema's definitions table.
 */
function flowSchema(
  properties: Record<string, SchemaNode> = {},
  definitions: Record<string, SchemaNode> = {},
  typeName: string = FLOW,
): RegistrySchema {
  return {
    typeName,
    additionalProperties: false,
    primaryIdentifier: ['/properties/Arn'],
    readOnlyProperties: ['/properties/Arn'],
    createOnlyProperties: ['/properties/AwsAccountId'],
    required: ['AwsAccountId', 'Name', 'FlowDefinition'],
    definitions,
    properties: {
      Arn: { type: 'string' },
      AwsAccountId: { type: 'string', minLength: 12, maxLength: 12, pattern: '^[0-9]{12}$' },
      Name: { type: 'string', minLength: 1, maxLength: 128 },
      FlowDefinition: {},
      ...properties,
    },
  };
}

/**
 * The documents as the resources of one generation run, each under the short name of its type, with every member written `{}` on
 * the json list.
 */
function loadAll(...schemas: RegistrySchema[]): LoadResult {
  const resources = schemas.map((schema) => ({
    short: schema.typeName.split('::')[2]!,
    typeName: schema.typeName,
    schema,
  }));
  return loadDocuments(resources, { add: {}, patch: {}, json: listFreeForm(resources) }, []);
}

/** The message of what `run` throws, or an empty string when it returns. */
function refusalOf(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return '';
}

const structOf = (model: Model, name: string) => model.structs.find((s) => s.name === name);
const memberOf = (model: Model, struct: string, cfn: string) =>
  structOf(model, struct)?.members.find((m) => m.cfnName === cfn);

describe('a member two schemas share, written {} in one and bounded in the other', () => {
  /** A schema whose root reaches the definition Rule, in which the member Limit is written as `limit`. */
  const ruleHolder = (typeName: string, limit: SchemaNode): RegistrySchema =>
    flowSchema(
      { Rule: { $ref: '#/definitions/Rule' } },
      {
        Rule: {
          type: 'object',
          additionalProperties: false,
          properties: { Label: { type: 'string' }, Limit: limit },
        },
      },
      typeName,
    );
  const twoHolders = (flow: SchemaNode, brand: SchemaNode): LoadResult =>
    loadAll(ruleHolder(FLOW, flow), ruleHolder(BRAND, brand));

  const bounds: [string, SchemaNode][] = [
    ['maxLength', { maxLength: 5 }],
    ['minLength', { minLength: 1 }],
    ['pattern', { pattern: '^[a-z]+$' }],
    ['maximum', { maximum: 10 }],
    ['maxItems', { maxItems: 3 }],
  ];

  describe.each([
    ['the Flow schema', true],
    ['the Brand schema', false],
  ])('with the bound in %s', (_holder, inFlow) => {
    it.each(bounds)(
      'refuses the member when one schema states %s on it, naming the definition and the member',
      (_keyword, bound) => {
        const loaded = inFlow ? twoHolders(bound, {}) : twoHolders({}, bound);
        const message = refusalOf(() => buildModel(loaded));
        expect(message).toMatch(/\bRule\b/);
        expect(message).toMatch(/\blimit\b/i);
      },
    );
  });

  it('generates the member as a JSON document when both schemas write {} (control)', () => {
    const model = buildModel(twoHolders({}, {}));
    expect(memberOf(model, 'Rule', 'Limit')?.type).toEqual({ kind: 'json' });
    expect(structOf(model, 'Rule')?.constraintVariants).toEqual({});
  });

  it('keeps a bound one schema states on a typed member as a constraint of that resource (control)', () => {
    const model = buildModel(twoHolders({ type: 'string', maxLength: 5 }, { type: 'string' }));
    expect(memberOf(model, 'Rule', 'Limit')?.type).toEqual({ kind: 'string' });
    expect(structOf(model, 'Rule')?.constraintVariants['Limit']?.['Flow']).toEqual({
      maxLength: 5,
    });
  });

  it('refuses the bounded, untyped member in one schema alone, as it refuses any untyped node that is not {} (control)', () => {
    const message = refusalOf(() => buildModel(loadAll(ruleHolder(FLOW, { maxLength: 5 }))));
    expect(message).toMatch(/\bRule\b/);
    expect(message).toMatch(/\blimit\b/i);
  });
});

describe('a node that carries a description and nothing else is untyped when the json list does not name it', () => {
  /** Every position a JSON-document member takes, each holding `node`: the struct and the member it is read back from. */
  const positions: [string, (node: SchemaNode) => RegistrySchema, string, string][] = [
    [
      'an optional member of the root',
      (node) => flowSchema({ Notes: node }),
      'FlowResource',
      'Notes',
    ],
    [
      'the required member FlowDefinition',
      (node) => flowSchema({ FlowDefinition: node }),
      'FlowResource',
      'FlowDefinition',
    ],
    [
      'a member of a definition',
      (node) =>
        flowSchema(
          { Steps: { type: 'array', items: { $ref: '#/definitions/FlowStep' } } },
          {
            FlowStep: {
              type: 'object',
              additionalProperties: false,
              properties: { Name: { type: 'string' }, Payload: node },
            },
          },
        ),
      'FlowStep',
      'Payload',
    ],
    [
      'a member of an inline object',
      (node) =>
        flowSchema({
          Settings: { type: 'object', additionalProperties: false, properties: { Extra: node } },
        }),
      'Settings',
      'Extra',
    ],
  ];

  it.each(positions)(
    'refuses a description-only node as %s, naming the member and that it has no type',
    (_where, schemaWith, _struct, member) => {
      const message = refusalOf(() =>
        buildModel(loadAll(schemaWith({ description: '<p>Free notes.</p>' }))),
      );
      expect(message).toMatch(new RegExp(`\\b${member}\\b`));
      expect(message).toMatch(/\btype\b|untyped/i);
    },
  );

  it.each(positions)(
    'generates {} as %s as a JSON document (control)',
    (_where, schemaWith, struct, member) => {
      const model = buildModel(loadAll(schemaWith({})));
      expect(memberOf(model, struct, member)?.type).toEqual({ kind: 'json' });
    },
  );
});

describe('null at a JSON-document member', () => {
  /** FlowDefinition required at the root, Notes optional, FlowStep's Spec required and Payload optional, Settings.Extra optional: all `{}`. */
  const documents = (): RegistrySchema =>
    flowSchema(
      {
        Notes: {},
        Steps: { type: 'array', items: { $ref: '#/definitions/FlowStep' } },
        Settings: { type: 'object', additionalProperties: false, properties: { Extra: {} } },
      },
      {
        FlowStep: {
          type: 'object',
          additionalProperties: false,
          required: ['Name', 'Spec'],
          properties: { Name: { type: 'string' }, Spec: {}, Payload: {} },
        },
      },
    );

  let dir: string;
  let v: Validators;
  beforeAll(() => {
    const model = buildModel(loadAll(documents()));
    const g = loadGenerated(
      { ...emitAll(model, EMPTY_API_NAMES), 'validators.ts': emitValidators(model) },
      'validators.ts',
    );
    dir = g.dir;
    v = g.mod as Validators;
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const props = { AwsAccountId: '123456789012', Name: 'Flow one', FlowDefinition: {} };
  const step = { Name: 's1', Spec: {} };
  const validate = (value: unknown): Violation[] => v.validateResourceProperties!('Flow', value);

  it('reads null at the required FlowDefinition as missing: the refusal is the one for leaving it out', () => {
    const left = validate({ AwsAccountId: '123456789012', Name: 'Flow one' });
    expect(left).toEqual([{ path: '', message: expect.stringContaining('FlowDefinition') }]);
    expect(validate({ ...props, FlowDefinition: null })).toEqual(left);
  });

  it('reads null at the required Spec of a definition as missing: the refusal is the one for leaving it out', () => {
    const left = validate({ ...props, Steps: [{ Name: 's1' }] });
    expect(left).toEqual([{ path: '/Steps/0', message: expect.stringContaining('Spec') }]);
    expect(validate({ ...props, Steps: [{ Name: 's1', Spec: null }] })).toEqual(left);
  });

  const nulls: [string, Record<string, unknown>, string][] = [
    ['Notes, at the root', { Notes: null }, '/Notes'],
    ['Payload, in a definition', { Steps: [{ ...step, Payload: null }] }, '/Steps/0/Payload'],
    ['Extra, in an inline object', { Settings: { Extra: null } }, '/Settings/Extra'],
  ];
  it.each(nulls)(
    'refuses null at the optional member %s, saying a JSON document was expected and null given',
    (_where, extra, at) => {
      const out = validate({ ...props, ...extra });
      expect(out).toEqual([{ path: at, message: expect.stringMatching(/\bnull\b/) }]);
      expect(out[0]?.message).toMatch(/json/i);
    },
  );

  it('refuses a null at any depth inside a document, at the path of the null, whichever member holds the document', () => {
    const out = validate({
      ...props,
      FlowDefinition: { a: null, b: [null, { c: null }] },
      Notes: [null],
      Settings: { Extra: { d: null } },
      Steps: [{ ...step, Spec: { e: null }, Payload: [[null]] }],
    });
    const byPath = [...out].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
    expect(byPath).toEqual(
      [
        '/FlowDefinition/a',
        '/FlowDefinition/b/0',
        '/FlowDefinition/b/1/c',
        '/Notes/0',
        '/Settings/Extra/d',
        '/Steps/0/Payload/0/0',
        '/Steps/0/Spec/e',
      ].map((path) => ({ path, message: 'null is not allowed in a JSON document' })),
    );
  });

  it('accepts every JSON value that holds no null, at the members (control)', () => {
    for (const value of [{}, [], 'text', '', 0, 42, true, false, { k: [1, 'two'] }]) {
      const out = validate({
        ...props,
        FlowDefinition: value,
        Notes: value,
        Settings: { Extra: value },
        Steps: [{ ...step, Spec: value, Payload: value }],
      });
      // The value rides along, so a failure names it.
      expect([value, out]).toEqual([value, []]);
    }
  });

  it('accepts the optional members left out (control)', () => {
    expect(validate(props)).toEqual([]);
    expect(validate({ ...props, Steps: [step], Settings: {} })).toEqual([]);
  });
});

describe('a JSON document is a member kind only', () => {
  /** A model with typed values as array items, as the items of nested array items and as a map value, and JSON documents at members. */
  const base = (): Model =>
    buildModel(
      loadAll(
        flowSchema({
          Batch: { type: 'array', items: { type: 'string' } },
          Grid: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
          Lookup: {
            type: 'object',
            additionalProperties: false,
            patternProperties: { '^[a-z]+$': { type: 'string' } },
          },
        }),
      ),
    );
  const json: TypeRef = { kind: 'json' };

  /** `model` with the type of the FlowResource member `cfn` replaced by what `swap` makes of it. */
  function withMemberType(model: Model, cfn: string, swap: (t: TypeRef) => TypeRef): Model {
    return {
      ...model,
      structs: model.structs.map((s) =>
        s.name !== 'FlowResource'
          ? s
          : {
              ...s,
              members: s.members.map((m) => (m.cfnName === cfn ? { ...m, type: swap(m.type) } : m)),
            },
      ),
    };
  }

  const nested: [string, string, string, (t: TypeRef) => TypeRef][] = [
    ['array items', 'Batch', 'batch', (t) => (t.kind === 'array' ? { ...t, items: json } : t)],
    [
      'the items of nested array items',
      'Grid',
      'grid',
      (t) =>
        t.kind === 'array' && t.items.kind === 'array'
          ? { ...t, items: { ...t.items, items: json } }
          : t,
    ],
    ['a map value', 'Lookup', 'lookup', (t) => (t.kind === 'map' ? { ...t, values: json } : t)],
  ];

  it('passes the jsii checks and emits validators with JSON documents at members and typed values in arrays and maps (control)', () => {
    const model = base();
    expect(memberOf(model, 'FlowResource', 'FlowDefinition')?.type).toEqual(json);
    expect(complianceViolations(model)).toEqual([]);
    expect(refusalOf(() => emitValidators(model))).toBe('');
    expect(refusalOf(() => emitNames(model, EMPTY_API_NAMES))).toBe('');
  });

  it.each(nested)(
    'fails the jsii checks for a JSON document as %s, naming the member',
    (_where, cfn, camel, swap) => {
      const model = withMemberType(base(), cfn, swap);
      // The swap took: the member now holds a JSON document below its own level.
      expect(JSON.stringify(memberOf(model, 'FlowResource', cfn)?.type)).toContain('"json"');
      const violations = complianceViolations(model);
      const at = new RegExp(`\\bFlowResource\\.(${camel}|${cfn})\\b`);
      const named = violations.filter((x) => at.test(x) && /json|document/i.test(x));
      // The violations ride along, so a failure shows them.
      expect([named.length > 0, violations]).toEqual([true, violations]);
      expect(refusalOf(() => checkCompliance(model))).toMatch(at);
    },
  );

  it.each(nested)(
    'refuses to emit a validator for a JSON document as %s',
    (_where, cfn, _camel, swap) => {
      const model = withMemberType(base(), cfn, swap);
      expect(refusalOf(() => emitValidators(model))).toMatch(/json|document/i);
    },
  );

  // names.ts is emitted without the validators, so its JSON_DOCUMENT_MEMBERS and JSON_DOCUMENT_WALK must refuse the shape as well:
  // neither table can name a document below a layer, and a request writer would respell its keys with no error.
  it.each(nested)(
    'refuses to emit the document tables of names.ts for a JSON document as %s, naming the member',
    (_where, cfn, _camel, swap) => {
      const model = withMemberType(base(), cfn, swap);
      expect(refusalOf(() => emitNames(model, EMPTY_API_NAMES))).toBe(
        `FlowResource.${cfn}: a JSON document is a member type only`,
      );
    },
  );
});
