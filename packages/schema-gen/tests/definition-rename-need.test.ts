// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { loadDocuments, LoadedResource, LoadResult, Overrides } from '../src/load';
import { SchemaNode } from '../src/types';

// An entry of overrides.json `rename.definitions` names one resource's definition apart. It exists for a definition that the
// same-named definitions of other resources do not merge with, so an entry is needed when the merge refuses with its resource
// among them and passes without it. That is judged on the schemas as the whole table leaves them: the resources with an entry
// no longer hold the name, the ones that keep it must merge with each other, and each body is read with the references to the
// definitions renamed for its own resource pointed at their generated names. So an entry for the wrong resource, a second entry
// for a split one entry settles, and entries for every holder are refused; a definition that refers to a renamed one differs from
// the same definition of the other resources and is named apart with an entry of its own, one link of a chain at a time.
// A name an entry gives a type must also be one jsii takes. A row marked (control) holds with or without the rule.

const text: SchemaNode = { type: 'string' };
const ref = (name: string): SchemaNode => ({ $ref: `#/definitions/${name}` });

/** A closed object with the members A and B whose required list is `required`: what each resource holds as Part. */
const part = (required: string[]): SchemaNode => ({
  type: 'object',
  additionalProperties: false,
  properties: { A: text, B: text },
  required,
});

/** A definition that refers to Part by a member: it differs between resources once Part is named apart for one of them. */
const wrap: SchemaNode = {
  type: 'object',
  additionalProperties: false,
  properties: { Inner: ref('Part') },
};

/** The next link of the chain: a definition that refers to Wrap. */
const outer: SchemaNode = {
  type: 'object',
  additionalProperties: false,
  properties: { Deep: ref('Wrap') },
};

/** A one-resource document `short` that holds `definitions`; its root refers to the last of them. */
function resource(short: string, definitions: Record<string, SchemaNode>): LoadedResource {
  const names = Object.keys(definitions);
  const typeName = `AWS::QuickSight::${short}`;
  return {
    short,
    typeName,
    schema: {
      typeName,
      description: `The ${short} resource.`,
      additionalProperties: false,
      primaryIdentifier: ['/properties/Id'],
      properties: { Id: text, Top: ref(names[names.length - 1]!) },
      definitions,
    },
  };
}

function load(
  resources: readonly LoadedResource[],
  table: Record<string, Record<string, string>>,
  extra: Overrides = {},
): LoadResult {
  const rename = { ...extra.rename, definitions: table };
  return loadDocuments(resources, { add: {}, patch: {}, ...extra, rename }, []);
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

const namesOf = (r: LoadResult): string[] => [...r.definitions.keys()].sort();

/** Four resources hold Part: three of them alike, and Delta, whose required list differs. */
const FOUR = [
  resource('Alpha', { Part: part(['A']) }),
  resource('Beta', { Part: part(['A']) }),
  resource('Gamma', { Part: part(['A']) }),
  resource('Delta', { Part: part(['B']) }),
];

describe('an entry for a definition shared by several resources', () => {
  it('is accepted for the one resource whose definition differs, which then holds the name alone (control)', () => {
    const r = load(FOUR, { Delta: { Part: 'DeltaPart' } });
    expect(namesOf(r)).toEqual(['DeltaPart', 'Part']);
    expect(r.sources.get('Part')).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(r.sources.get('DeltaPart')).toEqual(['Delta']);
  });

  it('is refused for a resource whose definition merges with the ones the other entries leave', () => {
    const message = refusalOf(() =>
      load(FOUR, { Alpha: { Part: 'AlphaPart' }, Delta: { Part: 'DeltaPart' } }),
    );
    expect(message).toContain('rename.definitions "Alpha.Part"');
    expect(message).toContain('merges with the same definition of Beta and Gamma');
    expect(message).toContain('remove the entry');
  });

  it('is refused beside the right entry, naming the resources left, and the right entry alone is accepted', () => {
    const message = refusalOf(() =>
      load(FOUR, { Beta: { Part: 'BetaPart' }, Delta: { Part: 'DeltaPart' } }),
    );
    expect(message).toContain('rename.definitions "Beta.Part"');
    expect(message).toContain('merges with the same definition of Alpha and Gamma');
    expect(refusalOf(() => load(FOUR, { Delta: { Part: 'DeltaPart' } }))).toBe('');
  });

  it('is refused for the wrong resource, which leaves the others differing, and names the one that differs', () => {
    const message = refusalOf(() => load(FOUR, { Alpha: { Part: 'AlphaPart' } }));
    expect(message).toContain('rename.definitions "Alpha.Part"');
    expect(message).toContain('leaves the same definition of Beta, Delta and Gamma');
    expect(message).toContain('which still do not merge with each other');
    expect(message).toContain("Delta's is the one that differs from the rest");
  });

  it('is refused for a resource that leaves two others differing, without naming one when either could be it', () => {
    const three = [
      resource('Xx', { Part: part(['A']) }),
      resource('Yy', { Part: part(['B']) }),
      resource('Zz', { Part: part(['A', 'B']) }),
    ];
    const message = refusalOf(() => load(three, { Xx: { Part: 'XxPart' } }));
    expect(message).toContain('rename.definitions "Xx.Part"');
    expect(message).toContain('leaves the same definition of Yy and Zz');
    expect(message).not.toContain('is the one that differs');
    // Each of the other two named apart settles the definition.
    expect(refusalOf(() => load(three, { Xx: { Part: 'XxPart' }, Yy: { Part: 'YyPart' } }))).toBe(
      '',
    );
  });

  it('is refused when every resource that holds the definition has one', () => {
    const pair = [resource('Xx', { Part: part(['A']) }), resource('Yy', { Part: part(['B']) })];
    const message = refusalOf(() => load(pair, { Xx: { Part: 'XxPart' }, Yy: { Part: 'YyPart' } }));
    expect(message).toContain('rename.definitions "Xx.Part"');
    expect(message).toContain('for every resource that holds it (Xx and Yy)');
    expect(message).toContain('remove one of the entries');
    expect(refusalOf(() => load(pair, { Yy: { Part: 'YyPart' } }))).toBe('');
  });

  it('is judged on the bodies with the overrides.json patch applied, as the merge applies it', () => {
    // The patch gives every Part the same required list, so Delta's no longer differs and its entry is not needed.
    const patch = { Part: { required: ['A'] } };
    const message = refusalOf(() => load(FOUR, { Delta: { Part: 'DeltaPart' } }, { patch }));
    expect(message).toContain('rename.definitions "Delta.Part"');
    expect(message).toContain('merges with the same definition of Alpha, Beta and Gamma');
  });
});

describe('a definition that refers to a renamed one', () => {
  const rr = resource('Rr', { Part: part(['A']), Wrap: wrap });
  const qq = resource('Qq', { Part: part(['B']), Wrap: wrap });

  it('differs from the same definition of the other resources, and the refusal says which entry to add', () => {
    const message = refusalOf(() => load([rr, qq], { Rr: { Part: 'RrPart' } }));
    expect(message).toContain('definition "Wrap" member "Inner": differs between Rr and Qq');
    expect(message).toContain('Rr names Part apart and its Wrap refers to it');
    expect(message).toContain('add "Rr.Wrap" to rename.definitions');
  });

  it('is named apart with an entry of its own, which is needed only because of the rename it follows', () => {
    const r = load([rr, qq], { Rr: { Part: 'RrPart', Wrap: 'RrWrap' } });
    expect(namesOf(r)).toEqual(['Part', 'RrPart', 'RrWrap', 'Wrap']);
    expect(r.sources.get('Wrap')).toEqual(['Qq']);
    expect(r.sources.get('RrWrap')).toEqual(['Rr']);
    // Without the entry for Part the two Wraps are the same definition, and renaming one splits a shared type.
    const alone = refusalOf(() => load([rr, qq], { Rr: { Wrap: 'RrWrap' } }));
    expect(alone).toContain('rename.definitions "Rr.Wrap"');
    expect(alone).toContain('merges with the same definition of Qq');
  });

  it('follows a chain one entry at a time, each refusal naming the next entry to add', () => {
    const chain = [
      resource('Rr', { Part: part(['A']), Wrap: wrap, Outer: outer }),
      resource('Qq', { Part: part(['B']), Wrap: wrap, Outer: outer }),
    ];
    const first = refusalOf(() => load(chain, { Rr: { Part: 'RrPart' } }));
    expect(first).toContain('definition "Wrap"');
    expect(first).toContain('add "Rr.Wrap" to rename.definitions');
    const second = refusalOf(() => load(chain, { Rr: { Part: 'RrPart', Wrap: 'RrWrap' } }));
    expect(second).toContain('definition "Outer"');
    expect(second).toContain('Rr names Wrap apart and its Outer refers to it');
    expect(second).toContain('add "Rr.Outer" to rename.definitions');
    const all = load(chain, { Rr: { Part: 'RrPart', Wrap: 'RrWrap', Outer: 'RrOuter' } });
    expect(namesOf(all)).toEqual(['Outer', 'Part', 'RrOuter', 'RrPart', 'RrWrap', 'Wrap']);
  });

  it('is not blamed on the rename when the definitions differ for a reason of their own', () => {
    const own = resource('Rr', {
      Part: part(['A']),
      Wrap: { ...wrap, required: ['Inner'] },
    });
    const message = refusalOf(() => load([own, qq], { Rr: { Part: 'RrPart' } }));
    expect(message).toContain('definition "Wrap": required differs between Rr ["Inner"] and Qq []');
    expect(message).not.toContain('rename.definitions');
  });
});

describe('a name an entry gives a type', () => {
  const solo = [resource('Alpha', { IAMPart: part(['A']) })];

  it('is refused when jsii reads an I and a capital as a behavioral interface, at the entry', () => {
    const message = refusalOf(() => load(solo, { Alpha: { IAMPart: 'IAMOther' } }));
    expect(message).toContain('rename.definitions "Alpha.IAMPart"');
    expect(message).toContain('"IAMOther" starts with I followed by a capital');
    expect(message).toContain('choose another name');
    // An I and a lowercase letter is a name jsii takes (control).
    const r = load(solo, { Alpha: { IAMPart: 'IamPart' } });
    expect(namesOf(r)).toEqual(['IamPart']);
  });

  it('is refused for rename.hoisted too', () => {
    const message = refusalOf(() =>
      load(solo, {}, { rename: { hoisted: { 'Alpha.Thing': 'IAMThing' } } }),
    );
    expect(message).toContain('rename.hoisted "Alpha.Thing"');
    expect(message).toContain('"IAMThing" starts with I followed by a capital');
  });
});
