// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { checkCompliance } from '../src/compliance';
import { emitAll } from '../src/emit';
import { buildModel, Model } from '../src/generate-model';
import { Overrides } from '../src/load';
import { RegistrySchema, SchemaNode } from '../src/types';
import { FIXTURE_API_NAMES, loadFixture } from './fixtures/load-fixture';
import { declarationDoc } from './helpers/generated-source';
import {
  collisionRefusal,
  EITHER_DEFINITION,
  EITHER_HOISTED,
  entryNamed,
  entryToAdd,
  expectNames,
  HELD_NAME_REMEDY,
  refusalOf,
} from './helpers/refusal';

// How overrides.json `rename.hoisted` names a hoisted type, from the outside. Every definition name and every resource root struct
// name is claimed before any struct is built, so a hoisted type that shares a name is always the second claimant, and its refusal
// carries the remedy whichever owner sorts first: the entry that renames the hoisted type, which can be the published one, so the
// refusal also says what that costs and that the definition is named apart in the generator, as no entry can. A hoisted type under
// its plain name is claimed when its owner is built, and the definitions are built before a resource's root struct, so an entry's
// type can be the first claimant of a name and the type with no entry the second, or the other way round: the refusal names the fix
// for both types, the entry to change and the entry to add, and says to rename the newer one, since the generator cannot tell which
// is published. A definition that an entry of rename.definitions named is a first claimant that an entry can rename too, so a
// hoisted type that meets its name gets the same refusal, with the entry of rename.definitions in the place of the first hoisted
// type's, unless the entry is for a map definition, which is inlined and claims no name: two hoisted types that share the name it
// gave are refused as two hoisted types. A table entry is keyed by the path of the member it hangs from, owner then member names,
// so an entry for a type nested in an inline object keeps its key when the table renames the object too. An entry may not take a
// name another type holds, whatever holds it. A renamed hoisted type carries no @cloudformation tag; that it prints no renamed:
// line is read in definition-renames.test.ts, which runs generate over the committed schemas once. And a name the table gives
// meets the jsii checks where the table gives it: one jsii refuses is refused at the entry,
// not after the build. The fixture's resource is Widget, so its root struct is WidgetResource. A row marked (control) checks a premise
// the other rows rest on.

const same = (s: RegistrySchema): RegistrySchema => s;
const withTable = (hoisted: Record<string, string>, add: Record<string, unknown> = {}): Overrides =>
  ({ add, patch: {}, rename: { hoisted } }) as Overrides;
const withDefinitions =
  (definitions: Record<string, SchemaNode>) =>
  (s: RegistrySchema): RegistrySchema => ({
    ...s,
    definitions: { ...s.definitions, ...definitions },
  });
/** The fixture with a root property `Status`, an inline enum hoisted from the resource's own struct. */
const withStatus = (s: RegistrySchema): RegistrySchema => ({
  ...s,
  properties: { ...s.properties, Status: { type: 'string', enum: ['ON', 'OFF'] } },
});
/** The fixture with the definition `WidgetResource`, which is generated as WidgetResourceItem. */
const withResourceItem = (s: RegistrySchema): RegistrySchema => ({
  ...s,
  definitions: {
    ...s.definitions,
    WidgetResource: {
      type: 'object',
      additionalProperties: false,
      properties: { ResourceArn: { type: 'string' } },
      required: ['ResourceArn'],
    },
  },
  properties: { ...s.properties, Resources: { $ref: '#/definitions/WidgetResource' } },
});

const enumNames = (m: Model): string[] => m.enums.map((e) => e.name);
const typeOf = (m: Model, struct: string, cfn: string) =>
  m.structs.find((s) => s.name === struct)?.members.find((x) => x.cfnName === cfn)?.type;

describe('a hoisted type that shares the name of a definition', () => {
  /** An enum definition Tone, and the definition `owner` with an inline enum member Tone, hoisted under that name. */
  const withToneOwner = (owner: string) =>
    withDefinitions({
      [owner]: {
        type: 'object',
        additionalProperties: false,
        properties: { Tone: { type: 'string', enum: ['WARM', 'COOL'] } },
      },
      Tone: { type: 'string', enum: ['A', 'B'] },
    });

  // Aaa sorts before Tone and Zzz after it, so the owner is built before the definition it collides with, or after it. The entry the
  // refusal asks for renames the hoisted type, which can be the published one, so the refusal also says what that costs and that
  // naming the definition apart is a change in the generator; generate-model.test.ts holds the message in full.
  it.each(['Aaa', 'Zzz'])(
    'refuses the inline enum Tone of the definition %s, naming the table, the entry the remedy adds and the way out in the generator',
    (owner) => {
      const message = refusalOf(() => buildModel(loadFixture(withToneOwner(owner))));
      expectNames(message, '"Tone"', 'rename.hoisted', `${owner}.Tone`, HELD_NAME_REMEDY);
    },
  );

  it.each(['Aaa', 'Zzz'])(
    'resolves the collision of the definition %s with the entry the remedy names',
    (owner) => {
      const built = buildModel(
        loadFixture(withToneOwner(owner), [], withTable({ [`${owner}.Tone`]: `${owner}Tone` })),
      );
      expect(enumNames(built)).toEqual(expect.arrayContaining(['Tone', `${owner}Tone`]));
      expect(typeOf(built, owner, 'Tone')).toEqual({ kind: 'enum', name: `${owner}Tone` });
    },
  );
});

describe('an entry whose new name another type holds', () => {
  const extra = {
    Extra: {
      type: 'object',
      additionalProperties: false,
      properties: { Note: { type: 'string' } },
    },
  };
  const held: [string, string, (s: RegistrySchema) => RegistrySchema, Record<string, unknown>][] = [
    ['the root struct of the resource', 'WidgetResource', same, {}],
    [
      'a definition named like the root struct, under its generated name',
      'WidgetResourceItem',
      withResourceItem,
      {},
    ],
    ['a definition overrides.json adds', 'Extra', same, extra],
  ];

  it.each(held)(
    'refuses the entry when %s holds the name, naming the name and the table',
    (_holder, name, mutate, add) => {
      const message = refusalOf(() =>
        buildModel(loadFixture(mutate, [], withTable({ 'WidgetDefinition.Options': name }, add))),
      );
      expectNames(message, `"${name}"`, 'rename.hoisted');
    },
  );

  it('builds each of those fixtures with the entry left out (control)', () => {
    for (const [, name, mutate, add] of held) {
      const built = buildModel(loadFixture(mutate, [], withTable({}, add)));
      expect([name, typeOf(built, 'WidgetDefinition', 'Options')]).toEqual([
        name,
        { kind: 'struct', name: 'Options' },
      ]);
    }
  });
});

describe('an entry whose new name a hoisted type holds under its plain name', () => {
  // The root struct is built after the definitions, and an inline object is built before the types nested in it, so in both rows
  // the entry's type takes the name first and the type with no entry meets it second. The refusal names the fix for both types: the
  // entry that took the name can change, and the type that kept its own name can take an entry. It does not choose between them,
  // since it cannot tell which of the two types is published.
  const taken: [string, (s: RegistrySchema) => RegistrySchema, string, string][] = [
    [
      'an enum hoisted from the root struct, built after the definitions',
      withStatus,
      'Status',
      collisionRefusal(
        'Status',
        'hoisted WidgetDefinition/Options',
        'hoisted WidgetResource/Status',
        `${EITHER_HOISTED}: change ${entryNamed('WidgetDefinition.Options', 'Status')} or add ${entryToAdd('WidgetResource.Status')}`,
      ),
    ],
    [
      'an enum hoisted from the object the entry names, built after it',
      same,
      'Density',
      collisionRefusal(
        'Density',
        'hoisted WidgetDefinition/Options',
        'hoisted WidgetDefinition/Options/Density',
        `${EITHER_HOISTED}: change ${entryNamed('WidgetDefinition.Options', 'Density')} or add ${entryToAdd('WidgetDefinition.Options.Density')}`,
      ),
    ],
  ];

  it.each(taken)(
    'refuses the entry when %s holds the name, naming the fix for both types',
    (_holder, mutate, name, refusal) => {
      expect(
        refusalOf(() =>
          buildModel(loadFixture(mutate, [], withTable({ 'WidgetDefinition.Options': name }))),
        ),
      ).toBe(refusal);
    },
  );

  it('names the fix for both types too when the type with the entry is the one built second', () => {
    expect(
      refusalOf(() =>
        buildModel(loadFixture(withStatus, [], withTable({ 'WidgetResource.Status': 'Options' }))),
      ),
    ).toBe(
      collisionRefusal(
        'Options',
        'hoisted WidgetDefinition/Options',
        'hoisted WidgetResource/Status',
        `${EITHER_HOISTED}: change ${entryNamed('WidgetResource.Status', 'Options')} or add ${entryToAdd('WidgetDefinition.Options')}`,
      ),
    );
  });

  it('builds both fixtures with the entry left out, and with an entry that gives each type its own name (control)', () => {
    const plain = buildModel(loadFixture(withStatus));
    expect(typeOf(plain, 'WidgetDefinition', 'Options')).toEqual({
      kind: 'struct',
      name: 'Options',
    });
    expect(typeOf(plain, 'WidgetResource', 'Status')).toEqual({ kind: 'enum', name: 'Status' });
    const renamed = buildModel(
      loadFixture(
        withStatus,
        [],
        withTable({
          'WidgetDefinition.Options': 'WidgetOptions',
          'WidgetResource.Status': 'WidgetStatus',
        }),
      ),
    );
    expect(typeOf(renamed, 'WidgetDefinition', 'Options')).toEqual({
      kind: 'struct',
      name: 'WidgetOptions',
    });
    expect(typeOf(renamed, 'WidgetResource', 'Status')).toEqual({
      kind: 'enum',
      name: 'WidgetStatus',
    });
  });
});

describe('a hoisted type that shares the name a rename.definitions entry gave a definition', () => {
  // jsii refuses the name IAMOptions (an I and a capital), so the one resource that holds it names it apart with an entry, and the
  // entry gives it the name Options, which the inline object Options of WidgetDefinition takes under its plain name. The definition
  // is claimed before any struct is built, so the hoisted type is the second claimant. Either type can take another name: the refusal
  // names the entry of rename.definitions that gave the name beside the entry of rename.hoisted (to change when the hoisted type has
  // one, to add when it has none), and says to rename the newer one.
  const withIamOptions = withDefinitions({
    IAMOptions: {
      type: 'object',
      additionalProperties: false,
      properties: { Note: { type: 'string' } },
    },
  });
  const entries = (
    definitions: Record<string, string>,
    hoisted: Record<string, string> = {},
  ): Overrides =>
    ({
      add: {},
      patch: {},
      rename: { definitions: { Widget: definitions }, hoisted },
    }) as Overrides;

  it('names the entry of each type, and the entry to add when the hoisted type has none', () => {
    expect(
      refusalOf(() =>
        buildModel(loadFixture(withIamOptions, [], entries({ IAMOptions: 'Options' }))),
      ),
    ).toBe(
      collisionRefusal(
        'Options',
        'definition',
        'hoisted WidgetDefinition/Options',
        `${EITHER_DEFINITION}: change ${entryNamed('Widget.IAMOptions', 'Options')} in rename.definitions or add ${entryToAdd('WidgetDefinition.Options')} to rename.hoisted`,
      ),
    );
  });

  it('names the entry of each type, and the entry to change when the hoisted type has one', () => {
    expect(
      refusalOf(() =>
        buildModel(
          loadFixture(
            withIamOptions,
            [],
            entries(
              { IAMOptions: 'WidgetOptions' },
              { 'WidgetDefinition.Options': 'WidgetOptions' },
            ),
          ),
        ),
      ),
    ).toBe(
      collisionRefusal(
        'WidgetOptions',
        'definition',
        'hoisted WidgetDefinition/Options',
        `${EITHER_DEFINITION}: change ${entryNamed('Widget.IAMOptions', 'WidgetOptions')} in rename.definitions or ${entryNamed('WidgetDefinition.Options', 'WidgetOptions')} in rename.hoisted`,
      ),
    );
  });

  it('is resolved by giving either type another name (control)', () => {
    const structNames = (m: Model): string[] => m.structs.map((s) => s.name);
    // The entry of rename.definitions takes another name: the inline object keeps Options.
    const byDefinition = buildModel(
      loadFixture(withIamOptions, [], entries({ IAMOptions: 'IamOptions' })),
    );
    expect(typeOf(byDefinition, 'WidgetDefinition', 'Options')).toEqual({
      kind: 'struct',
      name: 'Options',
    });
    expect(structNames(byDefinition)).toContain('IamOptions');
    // The hoisted type takes another name: the definition keeps the name its entry gave it.
    const byHoisted = buildModel(
      loadFixture(
        withIamOptions,
        [],
        entries({ IAMOptions: 'Options' }, { 'WidgetDefinition.Options': 'WidgetOptions' }),
      ),
    );
    expect(typeOf(byHoisted, 'WidgetDefinition', 'Options')).toEqual({
      kind: 'struct',
      name: 'WidgetOptions',
    });
    expect(structNames(byHoisted)).toContain('Options');
  });

  // A map definition is inlined where it is referenced and claims no name, so an entry for one can give a name that two hoisted types
  // then share. The type that holds the name is the first of them, not the definition, so the refusal is the one for two hoisted types,
  // and it does not send the reader to an entry of rename.definitions, which cannot settle the clash.
  describe('a map definition, which claims no name', () => {
    const iamMap: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      patternProperties: { '^[a-z]+$': { type: 'string' } },
    };
    const gadget: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: {
        Options: {
          type: 'object',
          additionalProperties: false,
          properties: { Size: { type: 'integer' } },
        },
      },
    };

    it('reads the two hoisted types that share the name its entry gave as two hoisted types', () => {
      const withMap = withDefinitions({ IAMMap: iamMap, Gadget: gadget });
      expect(
        refusalOf(() => buildModel(loadFixture(withMap, [], entries({ IAMMap: 'Options' })))),
      ).toBe(
        collisionRefusal(
          'Options',
          'hoisted Gadget/Options',
          'hoisted WidgetDefinition/Options',
          `${EITHER_HOISTED}: add ${entryToAdd('Gadget.Options')} or ${entryToAdd('WidgetDefinition.Options')}`,
        ),
      );
    });

    it('builds while one hoisted type takes the name (control)', () => {
      const built = buildModel(
        loadFixture(withDefinitions({ IAMMap: iamMap }), [], entries({ IAMMap: 'Options' })),
      );
      expect(typeOf(built, 'WidgetDefinition', 'Options')).toEqual({
        kind: 'struct',
        name: 'Options',
      });
    });
  });
});

describe('the key of a type nested in an inline object', () => {
  it('stays the path through the object when the table renames the object too', () => {
    const built = buildModel(
      loadFixture(
        same,
        [],
        withTable({
          'WidgetDefinition.Options': 'WidgetDefinitionOptions',
          'WidgetDefinition.Options.Density': 'WidgetDefinitionDensity',
        }),
      ),
    );
    expect(typeOf(built, 'WidgetDefinition', 'Options')).toEqual({
      kind: 'struct',
      name: 'WidgetDefinitionOptions',
    });
    expect(typeOf(built, 'WidgetDefinitionOptions', 'Density')).toEqual({
      kind: 'enum',
      name: 'WidgetDefinitionDensity',
    });
  });

  it('is not the new name of the object: an entry keyed by it names no hoisted type, and the refusal suggests the path through the object', () => {
    const message = refusalOf(() =>
      buildModel(
        loadFixture(
          same,
          [],
          withTable({
            'WidgetDefinition.Options': 'WidgetDefinitionOptions',
            'WidgetDefinitionOptions.Density': 'WidgetDefinitionDensity',
          }),
        ),
      ),
    );
    expectNames(
      message,
      'rename.hoisted',
      'WidgetDefinitionOptions.Density',
      'did you mean "WidgetDefinition.Options.Density"',
    );
  });
});

describe('a hoisted type the table renames is recorded by the table alone', () => {
  it('carries the @cloudformation tag on a definition generated under another name, as a whole word (control)', () => {
    const files = emitAll(buildModel(loadFixture(withResourceItem)), FIXTURE_API_NAMES);
    // The generated name starts with the schema's name, so the tag is read as a whole word: WidgetResourceItem would match the prefix.
    expect(declarationDoc(files['model.ts'], 'WidgetResourceItem')).toMatch(
      /@cloudformation WidgetResource(?=$|\s*\*\/)/m,
    );
  });

  it('writes no @cloudformation tag on the renamed hoisted type', () => {
    const files = emitAll(
      buildModel(
        loadFixture(withStatus, [], withTable({ 'WidgetResource.Status': 'WidgetStatus' })),
      ),
      FIXTURE_API_NAMES,
    );
    expect(files['enums.ts']).toContain('export enum WidgetStatus {');
    expect(declarationDoc(files['enums.ts'], 'WidgetStatus') ?? '').not.toContain(
      '@cloudformation',
    );
  });
});

describe('a name the table gives meets the jsii checks at the entry', () => {
  it('refuses a name that reads as a behavioral interface, naming the entry, the name and the reason', () => {
    const message = refusalOf(() =>
      buildModel(loadFixture(withStatus, [], withTable({ 'WidgetResource.Status': 'IStatus' }))),
    );
    expectNames(
      message,
      'rename.hoisted',
      'WidgetResource.Status',
      '"IStatus"',
      'behavioral interface',
      'choose another name',
    );
  });

  it('builds the same table with a name jsii takes, and the model passes the jsii checks (control)', () => {
    const model = buildModel(
      loadFixture(withStatus, [], withTable({ 'WidgetResource.Status': 'WidgetStatus' })),
    );
    expect(enumNames(model)).toContain('WidgetStatus');
    expect(refusalOf(() => checkCompliance(model))).toBe('');
  });
});
