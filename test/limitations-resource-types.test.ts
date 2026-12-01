// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';

const root = join(__dirname, '..');
const text = (rel: string): string => readFileSync(join(root, rel), 'utf8');

/** The English number words the section uses to open a bullet; the index is the number. */
const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
  'twenty-one',
  'twenty-two',
  'twenty-three',
  'twenty-four',
  'twenty-five',
  'twenty-six',
  'twenty-seven',
  'twenty-eight',
];

/** One bullet of the Resource types section: the count its sentence states and the names it lists. */
interface Group {
  readonly stated: number;
  readonly names: readonly string[];
}

interface ResourceTypes {
  /** The registry total, from the first sentence. */
  readonly registry: number;
  /** The number of types the generated model covers, from the first paragraph. */
  readonly covered: number;
  readonly construct: Group;
  readonly modelOnly: Group;
  /** No bullet means no such type: the section then says nothing of one, and this reads as `{ stated: 0, names: [] }`. */
  readonly notInModel: Group;
  readonly leftOut: Group;
}

/** The section's body: the text between its heading and the next second-level heading. */
function sectionBody(doc: string): string {
  const heading = '\n## Resource types\n';
  const start = doc.indexOf(heading);
  if (start === -1) throw new Error('docs/limitations.md has no "Resource types" section');
  const end = doc.indexOf('\n## ', start + heading.length);
  return doc.slice(start + heading.length, end === -1 ? undefined : end);
}

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

function numberOf(word: string): number {
  const n = NUMBER_WORDS.indexOf(word.toLowerCase());
  if (n === -1)
    throw new Error(`docs/limitations.md: "${word}" is not a number word this test knows`);
  return n;
}

/** The names a bullet lists: the capitalized words of its first sentence, which holds nothing else in capitals. */
function namesOf(list: string): string[] {
  return (list.split(/\.(?:\s|$)/)[0] ?? '').match(/[A-Z][A-Za-z0-9]*/g) ?? [];
}

/**
 * The bullets open with a number word (hyphenated from twenty-one on) and a verb that agrees with it, so the same sentence reads
 * "One has a construct" and "Eight have a construct", "One is model only" and "Six are model only".
 */
function parse(doc: string): ResourceTypes {
  const [intro = '', ...bullets] = sectionBody(doc).split(/\n- /);
  const registry = /lists (\d+) `AWS::QuickSight::\*` types/.exec(flat(intro));
  const covered = /covers (\d+) of them/.exec(flat(intro));
  if (!registry || !covered)
    throw new Error(
      'docs/limitations.md: the Resource types intro states no registry or covered count',
    );
  const group = (opening: RegExp, optional = false): Group => {
    for (const bullet of bullets.map(flat)) {
      const m = opening.exec(bullet);
      if (m) return { stated: numberOf(m[1] ?? ''), names: namesOf(bullet.slice(m[0].length)) };
    }
    if (optional) return { stated: 0, names: [] };
    throw new Error(`docs/limitations.md: no Resource types bullet opens like ${String(opening)}`);
  };
  return {
    registry: Number(registry[1]),
    covered: Number(covered[1]),
    construct: group(/^([A-Za-z]+(?:-[A-Za-z]+)?) (?:has|have) a construct in `@cfq\/core`: /),
    modelOnly: group(/^([A-Za-z]+(?:-[A-Za-z]+)?) (?:is|are) model only: /),
    notInModel: group(/^([A-Za-z]+(?:-[A-Za-z]+)?) (?:is|are) not in the model: /, true),
    leftOut: group(/^([A-Za-z]+(?:-[A-Za-z]+)?) (?:is|are) left out on purpose, [^:]*: /),
  };
}

/** The types the generator models: the last segment of each typeName in QUICKSIGHT_TYPES. */
function modeledTypes(): string[] {
  const source = text('packages/schema-gen/src/types.ts');
  return [...source.matchAll(/typeName: 'AWS::QuickSight::(\w+)'/g)].map((m) => m[1] ?? '');
}

/**
 * The values of the ResourceType enum in `source`, read with the TypeScript parser: a member's doc comment can hold braces
 * (`{@link ...}`), which a pattern that stops at the first closing brace would take for the end of the enum.
 */
function enumValues(source: string): string[] {
  const file = ts.createSourceFile('resource.ts', source, ts.ScriptTarget.ES2022, true);
  const decl = file.statements.find(
    (s): s is ts.EnumDeclaration => ts.isEnumDeclaration(s) && s.name.text === 'ResourceType',
  );
  if (!decl) throw new Error('the source has no ResourceType enum');
  return decl.members.map((m) => {
    if (m.initializer === undefined || !ts.isStringLiteral(m.initializer)) {
      throw new Error(`ResourceType.${m.name.getText(file)} is not a string literal`);
    }
    return m.initializer.text;
  });
}

/** The values of the ResourceType enum that @cfq/core exports, the types that have a construct. */
function constructTypes(): string[] {
  return enumValues(text('packages/core/src/constructs/resource.ts'));
}

describe('the readers of docs/limitations.md and the ResourceType enum', () => {
  const section = (...bullets: string[]): string =>
    [
      '# Limitations',
      '',
      '## Resource types',
      '',
      'The registry lists 28 `AWS::QuickSight::*` types in the snapshot. The generated model covers 7 of them.',
      '',
      ...bullets.map((b) => `- ${b}`),
      '',
      '## Next section',
    ].join('\n');
  const letters = (n: number): string[] =>
    Array.from({ length: n }, (_, i) => `Type${String.fromCharCode(65 + i)}`);

  test('reads a hyphenated number word and the singular forms of the verbs', () => {
    const parsed = parse(
      section(
        'One has a construct in `@cfq/core`: DataSource.',
        'Six are model only: TypeA, TypeB, TypeC, TypeD, TypeE and TypeF.',
        'One is not in the model: TypeG.',
        `Twenty-one are left out on purpose, because they administer an account: ${letters(21).join(', ')}.`,
      ),
    );
    expect(parsed.construct).toEqual({ stated: 1, names: ['DataSource'] });
    expect(parsed.modelOnly.stated).toBe(6);
    expect(parsed.notInModel).toEqual({ stated: 1, names: ['TypeG'] });
    expect(parsed.leftOut.stated).toBe(21);
    expect(parsed.leftOut.names).toEqual(letters(21));
  });

  test('reads a section with no not-in-the-model bullet as none, and still refuses a missing bullet of the other three', () => {
    const none = parse(
      section(
        'One has a construct in `@cfq/core`: DataSource.',
        'Six are model only: TypeA, TypeB, TypeC, TypeD, TypeE and TypeF.',
        'Two are left out on purpose, because they administer an account: TypeH and TypeI.',
      ),
    );
    expect(none.notInModel).toEqual({ stated: 0, names: [] });
    expect(() =>
      parse(
        section(
          'One has a construct in `@cfq/core`: DataSource.',
          'Two are left out on purpose, because they administer an account: TypeH and TypeI.',
        ),
      ),
    ).toThrow('no Resource types bullet opens like');
  });

  test('refuses a bullet whose number is not a word it knows, naming the word', () => {
    expect(() =>
      parse(
        section(
          'Many have a construct in `@cfq/core`: DataSource.',
          'Six are model only: TypeA.',
          'One is not in the model: TypeG.',
          'Two are left out on purpose, because they administer an account: TypeH and TypeI.',
        ),
      ),
    ).toThrow('"Many" is not a number word this test knows');
  });

  test('reads every enum member when a member comment holds braces', () => {
    const source = [
      'export enum ResourceType {',
      '  /** The {@link DataSource} type, `{ id }` included. */',
      "  DATA_SOURCE = 'DataSource',",
      '  /** {@link DataSet} */',
      "  DATA_SET = 'DataSet',",
      '}',
    ].join('\n');
    expect(enumValues(source)).toEqual(['DataSource', 'DataSet']);
  });

  test('refuses a member that is not a string literal, and a source with no enum', () => {
    expect(() => enumValues('export enum ResourceType {\n  A = 1,\n}')).toThrow(
      'ResourceType.A is not a string literal',
    );
    expect(() => enumValues('export enum Other {\n  A = "a",\n}')).toThrow(
      'the source has no ResourceType enum',
    );
  });
});

describe('docs/limitations.md, Resource types section', () => {
  let doc: ResourceTypes;
  let groups: Group[];
  beforeAll(() => {
    // Read in a hook, not while the file is collected, so a document that does not parse fails these tests and says why.
    doc = parse(text('docs/limitations.md'));
    groups = [doc.construct, doc.modelOnly, doc.notInModel, doc.leftOut];
  });

  test('each bullet states the number of names it lists', () => {
    expect(groups.map((g) => g.stated)).toEqual(groups.map((g) => g.names.length));
  });

  test('the counts add up: the covered count is construct plus model only, the registry count adds the other two', () => {
    expect(doc.covered).toBe(doc.construct.stated + doc.modelOnly.stated);
    expect(doc.registry).toBe(doc.covered + doc.notInModel.stated + doc.leftOut.stated);
  });

  test('the construct list is the ResourceType enum of @cfq/core', () => {
    expect([...doc.construct.names].sort()).toEqual(constructTypes().sort());
  });

  test('the construct and model-only lists are the types the generator models, and no others', () => {
    expect([...doc.construct.names, ...doc.modelOnly.names].sort()).toEqual(modeledTypes().sort());
    expect(doc.covered).toBe(modeledTypes().length);
  });

  test('no type is named in two lists', () => {
    const all = groups.flatMap((g) => g.names);
    expect(new Set(all).size).toBe(all.length);
  });
});
