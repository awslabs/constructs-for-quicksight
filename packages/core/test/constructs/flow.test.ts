// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ValidationError } from '../../src/errors';
import { QuickSightApp } from '../../src/constructs/app';
import { Flow } from '../../src/constructs/flow';
import { Permissions } from '../../src/constructs/permissions';
import { CliOperation, ResourceType } from '../../src/constructs/resource';
import { toApiBody, toCfnJson } from '../../src/constructs/serialize';
import type { Permission, ResourcePermission } from '../../src/generated';
import { validatePermission, validateResourceProperties } from '../../src/generated/validators';

function fixture() {
  const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
  const analysts = Permissions.group(app.identity, 'default', 'analysts', [
    'quicksight:DescribeFlow',
    'quicksight:UpdateFlow',
  ]);
  return { app, analysts };
}

/** A document in the service's own shape is not known here; any JSON will do, with keys no generated member has. */
const DOCUMENT = {
  nodes: [
    { id: 'n1', next: 'n2', 'my-key': true },
    { id: 'n2', next: null },
  ],
  version: 2,
};

/**
 * The same document with its null replaced. The generated validator refuses a null anywhere in a document, so a row that expects the
 * validator to pass a template holds this one, and the rows that carry the document byte for byte keep the one above, whose null a
 * writer carries and the validator refuses at `/FlowDefinition/nodes/1/next`.
 */
const VALID_DOCUMENT = {
  nodes: [
    { id: 'n1', next: 'n2', 'my-key': true },
    { id: 'n2', next: 'end' },
  ],
  version: 2,
};

/** The refusals the plain-data rule gives a value, the text every construct of the package uses. */
const RENDER_TAIL = 'only plain objects, arrays and scalars render';
/** What the writer that copies a document says instead of the tail above. */
const DOCUMENT_TAIL = 'a JSON document holds only plain objects, arrays and scalars';
const NOT_FINITE = 'a non-finite number; it would be written as null; give a finite number';
const UNDEFINED_ENTRY = 'an undefined array entry; it would be written as null; remove the entry';
const NULL_IN_DOCUMENT = 'null is not allowed in a JSON document';

class Held {}
class Jsonable {
  public toJSON(): null {
    return null;
  }
}
const cycle = (): Record<string, unknown> => {
  const c: Record<string, unknown> = {};
  c.self = c;
  return c;
};

/**
 * Every value JSON cannot carry, as [what it is, how to make it, the refusal for it at path `at` under the tail the writer gives].
 * The path of an array entry or a member of the value follows `at`, so one row serves the value at the member (`$`) and below it
 * (`$.a`).
 */
const UNCARRIABLE: Array<[string, () => unknown, (at: string, tail: string) => string]> = [
  ['a Map', () => new Map(), (at, tail) => `${at} is an instance of Map; ${tail}`],
  ['a Date', () => new Date(0), (at, tail) => `${at} is an instance of Date; ${tail}`],
  [
    'a Date that is no time, which JSON.stringify writes as null',
    () => new Date(Number.NaN),
    (at, tail) => `${at} is an instance of Date; ${tail}`,
  ],
  ['a function', () => () => 1, (at, tail) => `${at} is a function; ${tail}`],
  ['a symbol', () => Symbol('s'), (at, tail) => `${at} is a symbol; ${tail}`],
  ['a bigint', () => BigInt(1), (at, tail) => `${at} is a bigint; ${tail}`],
  ['NaN', () => Number.NaN, (at) => `${at} is ${NOT_FINITE}`],
  ['Infinity', () => Number.POSITIVE_INFINITY, (at) => `${at} is ${NOT_FINITE}`],
  ['-Infinity', () => Number.NEGATIVE_INFINITY, (at) => `${at} is ${NOT_FINITE}`],
  ['an array that holds undefined', () => [1, undefined], (at) => `${at}[1] is ${UNDEFINED_ENTRY}`],
  [
    'a sparse array, whose hole JSON.stringify writes as null',
    () => [1, , 3],
    (at) => `${at}[1] is ${UNDEFINED_ENTRY}`,
  ],
  [
    'a plain object whose toJSON returns null: the function is a member that JSON cannot carry',
    () => ({ toJSON: () => null }),
    (at, tail) => `${at}.toJSON is a function; ${tail}`,
  ],
  [
    'a class instance whose toJSON returns null',
    () => new Jsonable(),
    (at, tail) => `${at} is an instance of Jsonable; ${tail}`,
  ],
  ['a class instance', () => new Held(), (at, tail) => `${at} is an instance of Held; ${tail}`],
  ['a document that holds itself', cycle, (at, tail) => `${at}.self refers back to ${at}; ${tail}`],
];

/** Where a value sits in the document: [what it is called, the path the refusal names, how to put the value there]. */
const PLACEMENTS: Array<[string, string, (value: unknown) => unknown]> = [
  ['at the member itself', '$', (value) => value],
  ['one level below the member', '$.a', (value) => ({ a: value })],
];

/** The two writers a Flow uses: the request body and the template. */
const WRITERS: Array<[string, (model: Record<string, unknown>) => unknown]> = [
  ['toApiBody', (model) => toApiBody('Flow', model)],
  ['toCfnJson', (model) => toCfnJson('Flow', model)],
];

describe('Flow', () => {
  it('writes the name, the description, the document and the grants on the create request, and no id', () => {
    const { app, analysts } = fixture();
    const f = new Flow(app, 'Onboarding', {
      resourceId: 'onboarding',
      name: 'Onboarding',
      description: 'Walks a new user through setup',
      flowDefinition: DOCUMENT,
      permissions: [analysts],
    });
    const body = {
      Name: 'Onboarding',
      Description: 'Walks a new user through setup',
      FlowDefinition: DOCUMENT,
    };
    const grants = [{ Principal: analysts.principal, Actions: analysts.actions }];
    const create = f.toCliInput(CliOperation.CREATE);
    expect(create).toEqual({ AwsAccountId: '123456789012', ...body, Permissions: grants });
    // The order the CreateFlow page lists the members in is not the point; the same order on every rendering is.
    expect(Object.keys(create)).toEqual([
      'AwsAccountId',
      'Name',
      'Description',
      'FlowDefinition',
      'Permissions',
    ]);
    // The service assigns the FlowId and the arn: CreateFlow takes neither and the template schema marks FlowId read-only.
    expect(create).not.toHaveProperty('FlowId');
    const update = f.toCliInput(CliOperation.UPDATE);
    expect(update).toEqual({ AwsAccountId: '123456789012', ...body });
    expect(Object.keys(update)).toEqual(['AwsAccountId', 'Name', 'Description', 'FlowDefinition']);
    expect(update).not.toHaveProperty('FlowId');
    expect(update).not.toHaveProperty('Permissions');
    expect(f.toDefinition()).toEqual(body);
    expect(f.resourceType).toBe(ResourceType.FLOW);
    expect(f.name).toBe('Onboarding');
    expect(f.dependencies()).toEqual([]);
  });

  it('writes the same members and the grants in the template, and no id', () => {
    const { app, analysts } = fixture();
    const f = new Flow(app, 'Onboarding', {
      resourceId: 'onboarding',
      name: 'Onboarding',
      description: 'Walks a new user through setup',
      flowDefinition: DOCUMENT,
      permissions: [analysts],
    });
    const cfn = f.toCloudFormation();
    expect(cfn.cfnType).toBe('AWS::QuickSight::Flow');
    expect(cfn.properties).toEqual({
      AwsAccountId: '123456789012',
      Name: 'Onboarding',
      Description: 'Walks a new user through setup',
      FlowDefinition: DOCUMENT,
      Permissions: [{ Principal: analysts.principal, Actions: analysts.actions }],
    });
    expect(Object.keys(cfn.properties)).toEqual(Object.keys(f.toCliInput(CliOperation.CREATE)));
    expect(cfn.properties).not.toHaveProperty('FlowId');
    expect(cfn.properties).not.toHaveProperty('Arn');
    // The generated registry validator is the second line, and a null is the one thing it reads inside a document. This document
    // holds one, which the template carries as the document was given, so the validator refuses the template at the path of the
    // null and for nothing else.
    expect(validateResourceProperties('Flow', cfn.properties)).toEqual([
      { path: '/FlowDefinition/nodes/1/next', message: NULL_IN_DOCUMENT },
    ]);
    // The same flow around a document with no null satisfies the validator, and a name it refuses is flagged by name, so a pass is
    // not a validator that reads nothing.
    const valid = new Flow(app, 'Valid', {
      resourceId: 'valid',
      name: 'Onboarding',
      description: 'Walks a new user through setup',
      flowDefinition: VALID_DOCUMENT,
      permissions: [analysts],
    });
    const validProperties = valid.toCloudFormation().properties;
    expect(validateResourceProperties('Flow', validProperties)).toEqual([]);
    const planted = validateResourceProperties('Flow', { ...validProperties, Name: 'a{b' });
    expect(JSON.stringify(planted)).toContain('Name');
  });

  it('writes the name alone and the document for a flow with nothing else, on every rendering', () => {
    const { app } = fixture();
    const f = new Flow(app, 'Min', { resourceId: 'min', name: 'Min', flowDefinition: {} });
    const body = { AwsAccountId: '123456789012', Name: 'Min', FlowDefinition: {} };
    expect(f.toCliInput(CliOperation.CREATE)).toEqual(body);
    expect(f.toCliInput(CliOperation.UPDATE)).toEqual(body);
    expect(f.toCloudFormation()).toEqual({ cfnType: 'AWS::QuickSight::Flow', properties: body });
    expect(f.toDefinition()).toEqual({ Name: 'Min', FlowDefinition: {} });
    expect(f.toPermissionsCliInput()).toBeUndefined();
    expect(f.permissions).toEqual([]);
  });

  it('writes an empty description as the empty string it is, and nothing when the description is absent', () => {
    const { app } = fixture();
    const empty = new Flow(app, 'Empty', {
      resourceId: 'empty',
      name: 'Empty',
      description: '',
      flowDefinition: [],
    });
    // The CreateFlow page gives Description a minimum of 0 characters, so an empty string is a value.
    expect(empty.toCliInput(CliOperation.CREATE).Description).toBe('');
    expect(empty.toCloudFormation().properties.Description).toBe('');
    expect(empty.toDefinition()).toEqual({ Name: 'Empty', Description: '', FlowDefinition: [] });
    expect(validateResourceProperties('Flow', empty.toCloudFormation().properties)).toEqual([]);
    const absent = new Flow(app, 'Absent', {
      resourceId: 'absent',
      name: 'Absent',
      flowDefinition: [],
    });
    // UpdateFlow says to omit the description to keep the existing one, so an absent prop writes no member on any rendering.
    expect(absent.toCliInput(CliOperation.CREATE)).not.toHaveProperty('Description');
    expect(absent.toCliInput(CliOperation.UPDATE)).not.toHaveProperty('Description');
    expect(absent.toCloudFormation().properties).not.toHaveProperty('Description');
  });

  it('accepts the stated bounds, counts characters and not UTF-16 units, and takes any JSON value as the document', () => {
    const { app } = fixture();
    const wide = String.fromCodePoint(0x1f600);
    const bounds = new Flow(app, 'Bounds', {
      resourceId: 'bounds',
      // 128 characters that are 256 UTF-16 units: the service bounds characters.
      name: wide.repeat(128),
      description: wide.repeat(1024),
      flowDefinition: {},
    });
    expect(bounds.toDefinition()).toEqual({
      Name: wide.repeat(128),
      Description: wide.repeat(1024),
      FlowDefinition: {},
    });
    const plain = new Flow(app, 'Plain', {
      resourceId: 'plain',
      name: 'n'.repeat(128),
      description: 'd'.repeat(1024),
      flowDefinition: {},
    });
    expect(plain.toDefinition().Name).toHaveLength(128);
    // The document is any JSON value: a string, a number, a boolean, an array and the empty object are documents too.
    let i = 0;
    for (const document of ['a flow as text', 42, 0, true, false, '', [], [1, 'two'], {}]) {
      const id = `Doc${i++}`;
      const f = new Flow(app, id, { resourceId: id, name: 'n', flowDefinition: document });
      expect(f.toCliInput(CliOperation.CREATE).FlowDefinition).toEqual(document);
      expect(f.toCloudFormation().properties.FlowDefinition).toEqual(document);
      expect(validateResourceProperties('Flow', f.toCloudFormation().properties)).toEqual([]);
    }
  });

  it('never writes the resourceId into a request or into the properties of the template, whatever it looks like', () => {
    const { app } = fixture();
    const uuid = '0b1f9a52-5c1e-4a43-9a6e-6a1f1f6f2c11';
    for (const resourceId of [uuid, 'a handle', 'x'.repeat(600), 'FlowId']) {
      const f = new Flow(app, `H${resourceId.length}${resourceId.charAt(0)}`, {
        resourceId,
        name: 'n',
        flowDefinition: {},
      });
      expect(f.resourceId).toBe(resourceId);
      for (const written of [
        f.toCliInput(CliOperation.CREATE),
        f.toCliInput(CliOperation.UPDATE),
        f.toCloudFormation(),
        f.toDefinition(),
      ]) {
        expect(JSON.stringify(written)).not.toContain(resourceId);
      }
    }
  });

  it('refuses to name an arn, because the service assigns it with the FlowId', () => {
    const { app } = fixture();
    const f = new Flow(app, 'Handle', {
      resourceId: 'onboarding',
      name: 'Onboarding',
      flowDefinition: {},
    });
    expect(() => f.arn).toThrow(
      'Handle: a flow ARN is assigned by the service and cannot be derived from the resourceId "onboarding"',
    );
    // Reading the arn is the only thing that refuses: the renderings do not read it.
    expect(() => f.toCloudFormation()).not.toThrow();
  });

  it('writes its grants on the create request and in the template and has no permissions request, because UpdateFlowPermissions names the flow in its path', () => {
    const { app, analysts } = fixture();
    const f = new Flow(app, 'Granted', {
      resourceId: 'granted',
      name: 'Granted',
      flowDefinition: {},
      permissions: [analysts],
    });
    // The request that would grant an existing flow needs the FlowId, which no file written at synth holds.
    expect(f.toPermissionsCliInput()).toBeUndefined();
    expect(f.toCliInput(CliOperation.CREATE).Permissions).toEqual([
      { Principal: analysts.principal, Actions: analysts.actions },
    ]);
    expect(f.toCloudFormation().properties.Permissions).toEqual([
      { Principal: analysts.principal, Actions: analysts.actions },
    ]);
    expect(f.permissions).toEqual([analysts]);
  });

  it('identifies the ResourcePermission of the permissions prop with the Permission of a Flow: the same two members, written as Principal and Actions', () => {
    const { app, analysts } = fixture();
    // Each type is assignable to the other, so a member added to one and not the other stops this file compiling.
    const asPermission: Permission = analysts;
    const asResourcePermission: ResourcePermission = asPermission;
    expect(Object.keys(asResourcePermission).sort()).toEqual(['actions', 'principal']);
    const f = new Flow(app, 'Identified', {
      resourceId: 'identified',
      name: 'Identified',
      flowDefinition: {},
      permissions: [asResourcePermission],
    });
    const rendered = f.toCloudFormation().properties.Permissions as Array<Record<string, unknown>>;
    expect(rendered).toHaveLength(1);
    for (const grant of rendered) {
      expect(Object.keys(grant).sort()).toEqual(['Actions', 'Principal']);
      // What a Flow's generated validator reads a grant with, and what the create request is held to.
      expect(validatePermission(grant, '', 'Flow')).toEqual([]);
    }
    expect(f.toCliInput(CliOperation.CREATE).Permissions).toEqual(rendered);
    // A grant the Permission definition refuses is flagged, so the pass above is not a validator that reads nothing.
    expect(
      validatePermission({ Principal: analysts.principal } as never, '', 'Flow').length,
    ).toBeGreaterThan(0);
  });

  it('refuses tags: neither CreateFlow nor the resource has a Tags member', () => {
    const { app } = fixture();
    expect(
      () =>
        new Flow(app, 'Tagged', {
          resourceId: 'tagged',
          name: 'Tagged',
          flowDefinition: {},
          tags: { team: 'bi' },
        }),
    ).toThrow(
      'Tagged: a flow has no tags; CreateFlow and AWS::QuickSight::Flow have no Tags member',
    );
    expect(app.node.tryFindChild('Tagged')).toBeUndefined();
    // An empty tag map is no tag.
    const ok = new Flow(app, 'Untagged', {
      resourceId: 'untagged',
      name: 'Untagged',
      flowDefinition: {},
      tags: {},
    });
    expect(ok.toCliInput(CliOperation.CREATE)).not.toHaveProperty('Tags');
    expect(ok.toCloudFormation().properties).not.toHaveProperty('Tags');
  });

  const TEXT_RULE = String.raw`(?!\s+$)[^{}"\\<>]*`;
  const TEXT_HINT = String.raw`it may not be only whitespace or hold { } " \ < or >`;

  it('refuses a bad id, name, description or document, with the construct path first, and leaves no node', () => {
    const { app } = fixture();
    const before = app.resources();
    // Each row is the props overrides over a valid base and the text that follows the construct path.
    const rows: Array<[{ [key: string]: unknown }, string]> = [
      [{ resourceId: '' }, 'resourceId must not be empty'],
      [{ name: undefined }, 'name must be 1 to 128 characters'],
      [{ name: null }, 'name must be 1 to 128 characters'],
      [{ name: '' }, 'name must be 1 to 128 characters'],
      [{ name: 5 }, 'name must be 1 to 128 characters'],
      [{ name: 'n'.repeat(129) }, 'name must be 1 to 128 characters'],
      [{ name: String.fromCodePoint(0x1f600).repeat(129) }, 'name must be 1 to 128 characters'],
      // The CreateFlow page's pattern: not whitespace alone, and none of { } " \ < >.
      [{ name: ' ' }, `name must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ name: ' \t\n ' }, `name must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ name: 'a{b' }, `name must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ name: 'a}b' }, `name must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ name: 'say "hi"' }, `name must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ name: 'back\\slash' }, `name must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ name: '<b>' }, `name must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ name: 'a>b' }, `name must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ description: null }, 'description must be a string of at most 1024 characters'],
      [{ description: 5 }, 'description must be a string of at most 1024 characters'],
      [
        { description: 'd'.repeat(1025) },
        'description must be a string of at most 1024 characters',
      ],
      [
        { description: String.fromCodePoint(0x1f600).repeat(1025) },
        'description must be a string of at most 1024 characters',
      ],
      [{ description: '   ' }, `description must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ description: 'a "quoted" word' }, `description must match ${TEXT_RULE}; ${TEXT_HINT}`],
      [{ description: 'a < b' }, `description must match ${TEXT_RULE}; ${TEXT_HINT}`],
      // The document is required; undefined is absent, and a document left out of the props is absent too.
      [{ flowDefinition: undefined }, 'flowDefinition is required'],
      [
        { tags: { team: 'bi' } },
        'a flow has no tags; CreateFlow and AWS::QuickSight::Flow have no Tags member',
      ],
    ];
    rows.forEach(([override, tail], i) => {
      const id = `R${i}`;
      expect(
        () =>
          new Flow(app, id, {
            resourceId: id,
            name: 'x',
            flowDefinition: {},
            ...override,
          } as never),
      ).toThrow(`${id}: ${tail}`);
      // The refusal took its node out of the tree.
      expect(app.node.tryFindChild(id)).toBeUndefined();
    });
    // A flow built with no flowDefinition key at all is refused the same way.
    expect(() => new Flow(app, 'NoDocument', { resourceId: 'nd', name: 'x' } as never)).toThrow(
      'NoDocument: flowDefinition is required',
    );
    expect(app.resources()).toEqual(before);
    // The ids are free again, and a valid Flow under one of them is built.
    const ok = new Flow(app, 'R0', { resourceId: 'R0', name: 'x', flowDefinition: {} });
    expect(ok.name).toBe('x');
  });

  // The value classes at the member itself and one level below it: each is refused at `new Flow(...)` by the plain-data rule every
  // rendering applies, with the path of the value, and none reaches a rendering. A flowDefinition of undefined is the absent
  // document (above), and a null is a document: JSON carries it, so the constructor does too, and the validator refuses it at synth
  // (the null rows below).
  describe.each(PLACEMENTS)('a value JSON cannot carry %s', (_where, at, place) => {
    it.each(UNCARRIABLE)('refuses %s at new Flow, naming its path', (_kind, make, refusal) => {
      const { app } = fixture();
      expect(
        () =>
          new Flow(app, 'Bad', {
            resourceId: 'bad',
            name: 'n',
            flowDefinition: place(make()),
          }),
      ).toThrow(
        `Bad: flowDefinition must be plain data (objects, arrays and scalars); flowDefinition: ${refusal(at, RENDER_TAIL)}`,
      );
      expect(app.node.tryFindChild('Bad')).toBeUndefined();
    });
  });

  // The serializer is the second line: a model that reaches it without the constructor (a subclass that skips the check) is refused
  // by both writers the construct uses, with the path inside the model and the words of a document.
  describe.each(WRITERS)('%s', (_writer, write) => {
    it.each(UNCARRIABLE)(
      'refuses %s at the member itself, naming its path',
      (_kind, make, refusal) => {
        let message = '';
        try {
          write({ flowDefinition: make() });
        } catch (error) {
          message = (error as Error).message;
        }
        expect(message).toBe(`toApiJson: ${refusal('$.flowDefinition', DOCUMENT_TAIL)}`);
      },
    );
  });

  it('copies the document at construction: a change to the object afterward changes nothing that is written', () => {
    const { app } = fixture();
    const document = { nodes: [{ id: 'n1' }], meta: { a: 1 } };
    const f = new Flow(app, 'Copied', {
      resourceId: 'copied',
      name: 'n',
      flowDefinition: document,
    });
    const create = JSON.stringify(f.toCliInput(CliOperation.CREATE));
    const update = JSON.stringify(f.toCliInput(CliOperation.UPDATE));
    const cfn = JSON.stringify(f.toCloudFormation());
    document.nodes.push({ id: 'n2' });
    document.meta.a = 2;
    (document as Record<string, unknown>).extra = true;
    expect(JSON.stringify(f.toCliInput(CliOperation.CREATE))).toBe(create);
    expect(JSON.stringify(f.toCliInput(CliOperation.UPDATE))).toBe(update);
    expect(JSON.stringify(f.toCloudFormation())).toBe(cfn);
    // And a rendering is a copy too: what a caller does to one moves nothing of the next.
    const rendered = f.toCliInput(CliOperation.CREATE) as { FlowDefinition: typeof document };
    rendered.FlowDefinition.nodes.push({ id: 'n3' });
    expect(JSON.stringify(f.toCliInput(CliOperation.CREATE))).toBe(create);
    expect(f.toDefinition().FlowDefinition).not.toBe(f.toDefinition().FlowDefinition);
  });

  it('copies the document of every flow: one object shared by two flows, changed between them, leaves the first as it was', () => {
    const { app } = fixture();
    const shared = { nodes: [{ id: 'n1' }] };
    const first = new Flow(app, 'First', {
      resourceId: 'first',
      name: 'n',
      flowDefinition: shared,
    });
    const before = JSON.stringify(first.toCliInput(CliOperation.CREATE));
    shared.nodes.push({ id: 'n2' });
    const second = new Flow(app, 'Second', {
      resourceId: 'second',
      name: 'n',
      flowDefinition: shared,
    });
    expect(JSON.stringify(first.toCliInput(CliOperation.CREATE))).toBe(before);
    expect(second.toDefinition().FlowDefinition).toEqual({ nodes: [{ id: 'n1' }, { id: 'n2' }] });
  });

  describe('a null in the document', () => {
    it('is carried by the constructor and by every rendering, as JSON carries it', () => {
      const { app } = fixture();
      const f = new Flow(app, 'Nulls', {
        resourceId: 'nulls',
        name: 'n',
        flowDefinition: { a: null, b: [null, { c: null }] },
      });
      const written = { a: null, b: [null, { c: null }] };
      expect(f.toCliInput(CliOperation.CREATE).FlowDefinition).toEqual(written);
      expect(f.toCliInput(CliOperation.UPDATE).FlowDefinition).toEqual(written);
      expect(f.toCloudFormation().properties.FlowDefinition).toEqual(written);
      expect(JSON.stringify(f.toDefinition())).toBe(
        '{"Name":"n","FlowDefinition":{"a":null,"b":[null,{"c":null}]}}',
      );
    });

    it('is refused by the generated validator at the path of the null, because CloudFormation refuses a null anywhere in a template', () => {
      const { app } = fixture();
      const f = new Flow(app, 'Inside', {
        resourceId: 'inside',
        name: 'n',
        flowDefinition: { a: null, b: [1, { c: null }] },
      });
      const found = f.validate().filter((finding) => finding.ruleId === 'CFQ-SCHEMA-001');
      expect(found.map((finding) => [finding.path, finding.message])).toEqual([
        ['/FlowDefinition/a', NULL_IN_DOCUMENT],
        ['/FlowDefinition/b/1/c', NULL_IN_DOCUMENT],
      ]);
      expect(validateResourceProperties('Flow', f.toCloudFormation().properties)).toEqual([
        { path: '/FlowDefinition/a', message: NULL_IN_DOCUMENT },
        { path: '/FlowDefinition/b/1/c', message: NULL_IN_DOCUMENT },
      ]);
    });

    it('is refused at the path of the member when the document itself is null, in the words for a null inside it', () => {
      const { app } = fixture();
      // Null is a JSON value, so the constructor takes it; the validator is the one that refuses it, and it does not call it missing.
      const f = new Flow(app, 'Nothing', {
        resourceId: 'nothing',
        name: 'n',
        flowDefinition: null,
      });
      expect(f.toDefinition()).toEqual({ Name: 'n', FlowDefinition: null });
      expect(validateResourceProperties('Flow', f.toCloudFormation().properties)).toEqual([
        { path: '/FlowDefinition', message: NULL_IN_DOCUMENT },
      ]);
      expect(
        f
          .validate()
          .filter((finding) => finding.ruleId === 'CFQ-SCHEMA-001')
          .map((finding) => [finding.path, finding.message]),
      ).toEqual([['/FlowDefinition', NULL_IN_DOCUMENT]]);
    });

    it('stops a synth, which writes nothing, and names the null by its path', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'cfq-flow-'));
      try {
        const outdir = join(dir, 'out');
        const app = new QuickSightApp({
          outdir,
          awsAccountId: '123456789012',
          region: 'us-east-1',
        });
        new Flow(app, 'Bad', {
          resourceId: 'bad',
          name: 'n',
          flowDefinition: { steps: [{ next: null }] },
        });
        let caught: unknown;
        try {
          app.synth();
        } catch (error) {
          caught = error;
        }
        expect(ValidationError.isValidationError(caught)).toBe(true);
        expect(
          (caught as ValidationError).findings.map((finding) => [
            finding.ruleId,
            finding.path,
            finding.message,
          ]),
        ).toEqual([['CFQ-SCHEMA-001', '/FlowDefinition/steps/0/next', NULL_IN_DOCUMENT]]);
        expect(existsSync(outdir)).toBe(false);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('dataset placeholder text in the document', () => {
    // The one exception to "written as it was given": every rendering scans its whole body for the placeholder text core leaves for a
    // dataset binding, and a flow binds no DataSet, so a document that holds it, in a string or in a key, is refused when the create
    // request or the template is rendered. `validate()` reads values and not keys, so it reports a string and not a key.
    const text = '${cfq:dataset:orders}';
    const cases: Array<[string, unknown]> = [
      ['a string', { note: `see ${text}` }],
      ['a key', { [text]: 1 }],
    ];

    it.each(cases)(
      'is refused in %s by every rendering, with the path of the construct',
      (_where, document) => {
        const { app } = fixture();
        const f = new Flow(app, 'Placeholder', {
          resourceId: 'placeholder',
          name: 'n',
          flowDefinition: document,
        });
        // The constructor carries it, as it carries any JSON, and the definition holds it.
        expect(JSON.stringify(f.toDefinition())).toContain(text);
        const refusal = (rendering: string) =>
          `Placeholder: ${rendering} still carries the dataset placeholder ${text}`;
        expect(() => f.toCliInput(CliOperation.CREATE)).toThrow(refusal('the create request'));
        expect(() => f.toCliInput(CliOperation.UPDATE)).toThrow(refusal('the update request'));
        expect(() => f.toCloudFormation()).toThrow(refusal('the CloudFormation template'));
      },
    );

    it('is reported by validate() as CFQ-DATASET-004 for a string, at its path, and not for a key', () => {
      const { app } = fixture();
      const inString = new Flow(app, 'InString', {
        resourceId: 'in-string',
        name: 'n',
        flowDefinition: { note: `see ${text}` },
      });
      const inKey = new Flow(app, 'InKey', {
        resourceId: 'in-key',
        name: 'n',
        flowDefinition: { [text]: 1 },
      });
      const dataset = (f: Flow) =>
        f
          .validate()
          .filter((finding) => finding.ruleId === 'CFQ-DATASET-004')
          .map((finding) => finding.path);
      expect(dataset(inString)).toEqual(['/FlowDefinition/note']);
      expect(dataset(inKey)).toEqual([]);
    });

    it('reports a string that starts a placeholder with no closing brace, at its path, and refuses it when rendered', () => {
      const { app } = fixture();
      const f = new Flow(app, 'Open', {
        resourceId: 'open',
        name: 'n',
        flowDefinition: { note: 'see ${cfq:dataset:orders' },
      });
      const findings = f
        .validate()
        .filter((finding) => finding.ruleId === 'CFQ-DATASET-004')
        .map((finding) => [finding.path, finding.message]);
      expect(findings).toEqual([
        [
          '/FlowDefinition/note',
          'text ${cfq:dataset:orders starts a dataset placeholder with no closing brace, so no resolver can fill it',
        ],
      ]);
      expect(() => f.toCliInput(CliOperation.CREATE)).toThrow(
        'Open: the create request still carries ${cfq:dataset:orders, which starts a dataset placeholder with no closing brace (rule CFQ-DATASET-004 reports it at synth), at /FlowDefinition/note',
      );
    });
  });

  it('is judged by the generated validator for a body built by hand: a missing document and a name the pattern refuses', () => {
    // The constructor refuses these first. The validator is what a template written by another tool meets, so it is read here on
    // the shapes a Flow can leave: no FlowDefinition, and a name the pattern refuses.
    expect(validateResourceProperties('Flow', { AwsAccountId: '123456789012', Name: 'n' })).toEqual(
      [{ path: '', message: 'missing required member "FlowDefinition"' }],
    );
    expect(
      validateResourceProperties('Flow', {
        AwsAccountId: '123456789012',
        Name: ' ',
        FlowDefinition: {},
      }).map((violation) => violation.path),
    ).toEqual(['/Name']);
  });
});
