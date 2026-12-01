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
import { FLOW, flowSchema } from './helpers/flow-schema';
import { bounded } from './helpers/json-document-messages';
import { listFreeForm } from './helpers/json-members';
import { refusalOf } from './helpers/refusal';
import { loadGenerated } from './helpers/run-generated';

// Where the JSON-document kind stops, beyond what json-document.test.ts pins. The kind is chosen only when no schema states a
// constraint for the member: when two schemas share a definition and one bounds a member the other writes as `{}`, the member is
// refused whichever keyword the bound is, since no validator could check a bound on a document. A document that a definition
// requires is read for null like any other: null at the member is refused at the path of the member, in the words for a null inside
// a document, and a null inside it at its own path; only a member that is left out is missing. And the
// kind is a member kind only: the loader accepts an entry of overrides.json `json` for the path of array items or a map value, and
// the builder refuses the node and says that no entry can make it a document (json-document.test.ts), so no loaded schema
// produces a document there. A model that holds one anyway fails the jsii checks, and the validator emitter and the emitter of
// names.ts refuse it. A row marked (control) checks a premise the other rows rest on.

type Violation = { path: string; message: string };
type Validators = Record<string, (...a: unknown[]) => Violation[]>;

const BRAND = 'AWS::QuickSight::Brand';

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
    ['the Flow schema', true, 'Flow'],
    ['the Brand schema', false, 'Brand'],
  ])('with the bound in %s', (_holder, inFlow, short) => {
    it.each(bounds)(
      'refuses the member when one schema states %s on it, naming the definition, the member, the keyword and the resource',
      (keyword, bound) => {
        const loaded = inFlow ? twoHolders(bound, {}) : twoHolders({}, bound);
        expect(refusalOf(() => buildModel(loaded))).toBe(bounded('Rule.Limit', keyword, short));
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
});

describe('null in a JSON document that a definition requires', () => {
  /** FlowStep requires Spec, a document; the root reaches FlowStep through Steps. */
  const required = (): RegistrySchema =>
    flowSchema(
      { Steps: { type: 'array', items: { $ref: '#/definitions/FlowStep' } } },
      {
        FlowStep: {
          type: 'object',
          additionalProperties: false,
          required: ['Name', 'Spec'],
          properties: { Name: { type: 'string' }, Spec: {} },
        },
      },
    );

  let dir: string;
  let v: Validators;
  beforeAll(() => {
    const model = buildModel(loadAll(required()));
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
  const validate = (value: unknown): Violation[] => v.validateResourceProperties!('Flow', value);
  const stepWith = (spec: unknown) => ({ ...props, Steps: [{ Name: 's1', Spec: spec }] });

  it('refuses null at the required Spec at the path of the member, in the words for a null inside a document, and reads a Spec that is left out as missing', () => {
    const left = validate({ ...props, Steps: [{ Name: 's1' }] });
    expect(left).toEqual([{ path: '/Steps/0', message: 'missing required member "Spec"' }]);
    expect(validate(stepWith(null))).toEqual([
      { path: '/Steps/0/Spec', message: 'null is not allowed in a JSON document' },
    ]);
    // The member given as undefined is as absent as one left out.
    expect(validate(stepWith(undefined))).toEqual(left);
  });

  it('refuses a null inside the required Spec at its own path, as it does inside any document', () => {
    expect(validate(stepWith({ e: null, f: [1, null] }))).toEqual([
      { path: '/Steps/0/Spec/e', message: 'null is not allowed in a JSON document' },
      { path: '/Steps/0/Spec/f/1', message: 'null is not allowed in a JSON document' },
    ]);
  });

  it('accepts every JSON value that holds no null at the required Spec (control)', () => {
    for (const value of [{}, [], 'text', '', 0, 42, true, false, { k: [1, 'two'] }]) {
      // The value rides along, so a failure names it.
      expect([value, validate(stepWith(value))]).toEqual([value, []]);
    }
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
