// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { loadDocuments, LoadedResource, LoadResult, Overrides } from '../src/load';
import { SchemaNode } from '../src/types';
import { refusalOf } from './helpers/refusal';

// An entry of overrides.json `rename.definitions` names one resource's definition apart. It exists for a definition that the
// same-named definitions of other resources do not merge with, so an entry is needed when the merge refuses with its resource
// among them and passes without it. That is judged on the schemas as the whole table leaves them: the resources with an entry
// no longer hold the name, the ones that keep it must merge with each other, and each body is read with the references to the
// definitions renamed for its own resource pointed at their generated names. So an entry for the wrong resource, a second entry
// for a split one entry settles, and entries for every holder are refused; a definition that refers to a renamed one differs from
// the same definition of the other resources and is named apart with an entry of its own, one link of a chain at a time. The
// entries are accepted in rounds, each reading the references renamed by the entries accepted so far, so two definitions that refer
// to each other cannot keep each other's entries alive. A definition whose name jsii refuses is kept by no resource: it is judged
// against every holder, and an entry for each is accepted when their definitions differ and refused when they agree.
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

  // The table is sorted at both levels, so the entries are tried in the order of the definitions' names, and an entry that leans on
  // another is not accepted in the round that reaches it first when its name sorts before the entry it leans on. The names of the
  // chain are what decide the order: the cause (a Part whose required list differs), the link that refers to it, and the link that
  // refers to that one. A chain whose names sort the cause first is accepted in one round; one that sorts the last link first
  // needs a round for each link. The order the file writes the entries in is no part of that, so each row is run with the cause
  // written first and with it written last. A loader that stopped sorting would try the entries in the order written, and a row
  // that always wrote the cause first would never meet the order that needs the rounds.
  const chainOf = (cause: string, middle: string, last: string): LoadedResource[] => {
    const link = (target: string): SchemaNode => ({
      type: 'object',
      additionalProperties: false,
      properties: { Inner: ref(target) },
    });
    return [
      resource('Rr', { [cause]: part(['A']), [middle]: link(cause), [last]: link(middle) }),
      resource('Qq', { [cause]: part(['B']), [middle]: link(cause), [last]: link(middle) }),
    ];
  };
  type Role = 'cause' | 'middle' | 'last';
  type ChainRow = [string, string, string, string, string, Role[], Role[]];

  /** The four orders the names of a chain sort in: each with the names that give it and the order the entries are tried in. */
  const SORTS: [string, string, string, string, Role[]][] = [
    [
      'the cause, the middle link, the last link',
      'APart',
      'BWrap',
      'COuter',
      ['cause', 'middle', 'last'],
    ],
    [
      'the last link, the middle link, the cause',
      'CPart',
      'BWrap',
      'AOuter',
      ['last', 'middle', 'cause'],
    ],
    [
      'the middle link, the cause, the last link',
      'BPart',
      'AWrap',
      'COuter',
      ['middle', 'cause', 'last'],
    ],
    [
      'the last link, the cause, the middle link',
      'BPart',
      'CWrap',
      'AOuter',
      ['last', 'cause', 'middle'],
    ],
  ];
  /** The two orders a row writes its entries in. */
  const WRITTEN: [string, Role[]][] = [
    ['the cause first', ['cause', 'middle', 'last']],
    ['the cause last', ['last', 'middle', 'cause']],
  ];
  const CHAIN_ROWS: ChainRow[] = SORTS.flatMap(([order, cause, middle, last, tried]) =>
    WRITTEN.map(([written, writtenRoles]): ChainRow => [
      order,
      written,
      cause,
      middle,
      last,
      tried,
      writtenRoles,
    ]),
  );

  it.each<ChainRow>(CHAIN_ROWS)(
    'is accepted when the names of the chain sort as %s and the entries are written with %s, each entry leaning on the ones accepted before it',
    (_order, _written, cause, middle, last, tried, writtenRoles) => {
      const nameOf: Record<Role, string> = { cause, middle, last };
      const entries = Object.fromEntries(
        writtenRoles.map((role) => [nameOf[role], `Rr${nameOf[role]}`]),
      );
      // The premise of the row: the entries are written in the order the row is named for, and the order they are tried in, read
      // from the names, is the order it is named for.
      const roleOf: Record<string, Role> = { [cause]: 'cause', [middle]: 'middle', [last]: 'last' };
      expect(Object.keys(entries).map((name) => roleOf[name])).toEqual(writtenRoles);
      expect(
        Object.keys(entries)
          .sort()
          .map((name) => roleOf[name]),
      ).toEqual(tried);
      const r = load(chainOf(cause, middle, last), { Rr: entries });
      expect(namesOf(r)).toEqual(
        [cause, middle, last, `Rr${cause}`, `Rr${middle}`, `Rr${last}`].sort(),
      );
      // The table is kept in the order of the names, whatever order it was written in: the renames come back in that order.
      expect(r.definitionRenames.map((x) => x.schemaName)).toEqual([cause, middle, last].sort());
      // Each entry took effect: Rr holds the generated name of each definition, and Qq keeps the schema's.
      for (const name of [cause, middle, last]) {
        expect(r.sources.get(name)).toEqual(['Qq']);
        expect(r.sources.get(`Rr${name}`)).toEqual(['Rr']);
      }
    },
  );

  it('is not blamed on the rename when the definitions differ for a reason of their own', () => {
    const own = resource('Rr', {
      Part: part(['A']),
      Wrap: { ...wrap, required: ['Inner'] },
    });
    const message = refusalOf(() => load([own, qq], { Rr: { Part: 'RrPart' } }));
    expect(message).toContain('definition "Wrap": required differs between Rr ["Inner"] and Qq []');
    expect(message).not.toContain('rename.definitions');
  });

  it('says to add all but one of the entries when every holder of the definition refers to a renamed one', () => {
    // Part differs in all three resources, so Qq and Rr both name it apart, and Wrap, held by those two alone and identical as
    // written, then differs between them. Both entries for Wrap would leave no resource to keep the name, which is refused.
    const three = [
      resource('Pp', { Part: part(['A', 'B']) }),
      resource('Qq', { Part: part(['B']), Wrap: wrap }),
      resource('Rr', { Part: part(['A']), Wrap: wrap }),
    ];
    const parts = { Qq: { Part: 'QqPart' }, Rr: { Part: 'RrPart' } };
    const message = refusalOf(() => load(three, parts));
    expect(message).toContain('definition "Wrap" member "Inner": differs between Qq and Rr');
    expect(message).toContain(
      'Qq names Part apart and its Wrap refers to it; Rr names Part apart and its Wrap refers to it',
    );
    expect(message).toContain('add all but one of "Qq.Wrap" and "Rr.Wrap" to rename.definitions');
    const both = { Qq: { ...parts.Qq, Wrap: 'QqWrap' }, Rr: { ...parts.Rr, Wrap: 'RrWrap' } };
    expect(refusalOf(() => load(three, both))).toContain(
      'for every resource that holds it (Qq and Rr)',
    );
    // One of them is what the hint asks for.
    const one = { Qq: parts.Qq, Rr: { ...parts.Rr, Wrap: 'RrWrap' } };
    expect(namesOf(load(three, one))).toEqual(['Part', 'QqPart', 'RrPart', 'RrWrap', 'Wrap']);
  });
});

describe('definitions that refer to each other in a cycle', () => {
  /** A definition with one member that refers to `target`. */
  const toward = (target: string): SchemaNode => ({
    type: 'object',
    additionalProperties: false,
    properties: { [`To${target}`]: ref(target) },
  });
  /** The definitions A, B and so on, each referring to the next and the last to A. */
  const cycleOf = (names: string[]): Record<string, SchemaNode> =>
    Object.fromEntries(names.map((n, i) => [n, toward(names[(i + 1) % names.length]!)]));

  const cycles: [string, string[]][] = [
    ['two', ['A', 'B']],
    ['three', ['A', 'B', 'C']],
  ];

  it.each(cycles)(
    'keeps no entry alive in a cycle of %s: each rename makes the next definition differ, which another entry must then follow',
    (_size, names) => {
      const rr = resource('Rr', cycleOf(names));
      const qq = resource('Qq', cycleOf(names));
      // Renaming A points the member of the definition before it at RrA, and so on round the cycle, so each entry reads as needed
      // when the others are applied, and none is needed on its own: the same definitions of Rr and Qq are identical.
      const entries = Object.fromEntries(names.map((n) => [n, `Rr${n}`]));
      const message = refusalOf(() => load([rr, qq], { Rr: entries }));
      expect(message).toContain('rename.definitions "Rr.A"');
      expect(message).toContain('merges with the same definition of Qq');
      expect(message).toContain('remove the entry');
      // Each entry alone is refused the same way (control).
      for (const n of names) {
        const alone = refusalOf(() => load([rr, qq], { Rr: { [n]: `Rr${n}` } }));
        expect(alone).toContain(`rename.definitions "Rr.${n}"`);
        expect(alone).toContain('merges with the same definition of Qq');
      }
    },
  );

  it('accepts the entries when one definition differs for a reason of its own, and the others follow it (control)', () => {
    const defs = cycleOf(['A', 'B']);
    const rr = resource('Rr', { ...defs, A: { ...defs.A!, required: ['ToB'] } });
    const qq = resource('Qq', defs);
    const r = load([rr, qq], { Rr: { A: 'RrA', B: 'RrB' } });
    expect(namesOf(r)).toEqual(['A', 'B', 'RrA', 'RrB']);
    // A alone leaves B referring to RrA in Rr's document, so B differs, and the load says to add the entry for it.
    const first = refusalOf(() => load([rr, qq], { Rr: { A: 'RrA' } }));
    expect(first).toContain('definition "B" member "ToA": differs between');
    expect(first).toContain('add "Rr.B" to rename.definitions');
  });
});

describe('a shared definition whose name jsii refuses', () => {
  const same = [resource('Xx', { IAMPart: part(['A']) }), resource('Yy', { IAMPart: part(['A']) })];
  const differing = [
    resource('Xx', { IAMPart: part(['A']) }),
    resource('Yy', { IAMPart: part(['B']) }),
  ];
  const both = { Xx: { IAMPart: 'XxIamPart' }, Yy: { IAMPart: 'YyIamPart' } };

  it('is named apart for every resource that holds it when their definitions differ, since none can keep the name', () => {
    const r = load(differing, both);
    expect(namesOf(r)).toEqual(['XxIamPart', 'YyIamPart']);
    expect(r.sources.get('XxIamPart')).toEqual(['Xx']);
    expect(r.sources.get('YyIamPart')).toEqual(['Yy']);
  });

  it('is refused for every resource when their definitions agree, since that splits a shared type and only the generator can name it', () => {
    const message = refusalOf(() => load(same, both));
    expect(message).toContain('rename.definitions "Xx.IAMPart"');
    expect(message).toContain('merges with the same definition of Yy');
    expect(message).toContain('so renaming it would split a shared type');
    expect(message).toContain('jsii refuses the name "IAMPart"');
    expect(message).toContain('name it apart in the generator');
    // An entry for one of them is refused the same way, naming the other (control).
    const one = refusalOf(() => load(same, { Yy: { IAMPart: 'YyIamPart' } }));
    expect(one).toContain('rename.definitions "Yy.IAMPart"');
    expect(one).toContain('merges with the same definition of Xx');
  });

  it('keeps the refusal for every holder when jsii accepts the name (control)', () => {
    const pair = [resource('Xx', { Part: part(['A']) }), resource('Yy', { Part: part(['B']) })];
    const message = refusalOf(() => load(pair, { Xx: { Part: 'XxPart' }, Yy: { Part: 'YyPart' } }));
    expect(message).toContain('for every resource that holds it (Xx and Yy)');
    expect(message).not.toContain('jsii refuses');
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
