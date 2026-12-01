// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as ts from 'typescript';
import { checkCompliance } from '../src/compliance';
import { emitAll } from '../src/emit';
import { main } from '../src/generate';
import { buildModel, Model } from '../src/generate-model';
import { Overrides } from '../src/load';
import { RegistrySchema, SchemaNode } from '../src/types';
import { FIXTURE_API_NAMES, loadFixture } from './fixtures/load-fixture';

// How overrides.json `rename.hoisted` names a hoisted type, from the outside. Every definition name and every resource root struct
// name is claimed before any struct is built, so a hoisted type that shares a name is always the second claimant, and its refusal
// carries the remedy whichever owner sorts first. A table entry is keyed by the path of the member it hangs from, owner then member
// names, so an entry for a type nested in an inline object keeps its key when the table renames the object too. An entry may not
// take a name another type holds, whatever holds it. A renamed hoisted type carries no @cloudformation tag and no renamed: line:
// the table is the record. And a name the table gives meets the jsii checks where the table gives it: one jsii refuses is refused at
// the entry, not after the build. The fixture's resource is Widget, so its root struct is WidgetResource. A row marked (control)
// checks a premise the other rows rest on.

/** Generation over the committed schemas takes more than the default five seconds. */
const TIMEOUT = 60_000;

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

/** The message of what `run` throws, or an empty string when it returns. */
function refusalOf(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return '';
}

/** Asserts that `message` holds every one of `parts`, so a refusal names its subject however it is worded. */
function expectNames(message: string, ...parts: string[]): void {
  for (const part of parts) expect(message).toContain(part);
}

const enumNames = (m: Model): string[] => m.enums.map((e) => e.name);
const typeOf = (m: Model, struct: string, cfn: string) =>
  m.structs.find((s) => s.name === struct)?.members.find((x) => x.cfnName === cfn)?.type;

/** The doc comment above the declaration `name` in a generated file, or undefined when the file declares no such type. */
function declarationDoc(text: string, name: string): string | undefined {
  const file = ts.createSourceFile('generated.ts', text, ts.ScriptTarget.ES2022, true);
  for (const node of file.statements) {
    const named =
      (ts.isEnumDeclaration(node) || ts.isInterfaceDeclaration(node)) && node.name.text === name;
    if (!named) continue;
    const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
    return ranges.map((r) => text.slice(r.pos, r.end)).join('\n');
  }
  return undefined;
}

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

  // Aaa sorts before Tone and Zzz after it, so the owner is built before the definition it collides with, or after it.
  it.each(['Aaa', 'Zzz'])(
    'refuses the inline enum Tone of the definition %s, naming the table and the entry the remedy adds',
    (owner) => {
      const message = refusalOf(() => buildModel(loadFixture(withToneOwner(owner))));
      expectNames(message, '"Tone"', 'rename.hoisted', `${owner}.Tone`);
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

  it('is not the new name of the object: an entry keyed by it names no hoisted type', () => {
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
    expectNames(message, 'rename.hoisted', 'WidgetDefinitionOptions.Density');
  });
});

describe('a hoisted type the table renames is recorded by the table alone', () => {
  it('carries the @cloudformation tag on a definition generated under another name (control)', () => {
    const files = emitAll(buildModel(loadFixture(withResourceItem)), FIXTURE_API_NAMES);
    expect(declarationDoc(files['model.ts'], 'WidgetResourceItem')).toContain(
      '@cloudformation WidgetResource',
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

  describe('in the committed run', () => {
    let printed: string[];
    beforeAll(() => {
      const out: string[] = [];
      const stdout = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        out.push(String(chunk));
        return true;
      });
      const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        main(['--check']);
      } catch (err) {
        out.push(`threw: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        stdout.mockRestore();
        stderr.mockRestore();
      }
      printed = out.join('').split('\n');
    }, TIMEOUT);

    const renamed = (): string[] => printed.filter((line) => line.startsWith('renamed:'));

    it('prints the renamed: line of SpaceResource, generated as SpaceResourceItem (control)', () => {
      expect(
        renamed().filter((l) => /\bSpaceResource\b/.test(l) && /\bSpaceResourceItem\b/.test(l)),
      ).toHaveLength(1);
    });

    it('prints no renamed: line for SpaceResourceType, the name the table gives a hoisted type', () => {
      expect(renamed().filter((l) => /SpaceResourceType/.test(l))).toEqual([]);
    });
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
