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
// against every holder, and an entry for each is accepted when their definitions differ and refused when they agree. An entry that no
// round accepts is refused under its own name, and the needed entry before it is not blamed for it. Resources that hold one name
// must agree on whether its oneOf is read as a variant, since a variant belongs to the generated type: they are refused when they do
// not, and an entry that parts them is needed. The patches of overrides.json follow an entry for the resource they are applied to.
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

describe('an entry that no round accepts, beside one that is needed', () => {
  // Box is held by Alpha, Beta and Gamma, and Alpha's differs from the other two, so Alpha's entry for it is needed. Every Box refers
  // to Seal, which the three hold alike, so Beta's entry for Seal would split a shared type and is refused. The entries are tried in
  // the order of the resources, so Alpha's comes first, and Beta's Box must be read as the rounds left it, with no entry for Seal:
  // read with that entry applied it differs from Gamma's, and the entry that is needed would be refused for the one that is not.
  const seal: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    properties: { Id: text },
  };
  const box = (required: string[]): SchemaNode => ({
    type: 'object',
    additionalProperties: false,
    properties: { A: text, Mark: ref('Seal') },
    required,
  });
  const three = [
    resource('Alpha', { Seal: seal, Box: box(['A']) }),
    resource('Beta', { Seal: seal, Box: box(['Mark']) }),
    resource('Gamma', { Seal: seal, Box: box(['Mark']) }),
  ];

  it('loads with the needed entry alone (control)', () => {
    const r = load(three, { Alpha: { Box: 'AlphaBox' } });
    expect(namesOf(r)).toEqual(['AlphaBox', 'Box', 'Seal']);
    expect(r.sources.get('Box')).toEqual(['Beta', 'Gamma']);
    expect(r.sources.get('AlphaBox')).toEqual(['Alpha']);
  });

  it('is refused under its own name, and the needed entry before it is not blamed', () => {
    const message = refusalOf(() =>
      load(three, { Alpha: { Box: 'AlphaBox' }, Beta: { Seal: 'BetaSeal' } }),
    );
    expect(message).toContain('rename.definitions "Beta.Seal"');
    expect(message).toContain('merges with the same definition of Alpha and Gamma');
    expect(message).toContain('so renaming it would split a shared type');
    expect(message).not.toContain('"Alpha.Box"');
  });
});

describe('a definition that some holders read as a variant and others hold without a oneOf', () => {
  // A variant is a property of the generated type, so the resources that hold one name must agree on it. A oneOf is mapped before
  // the definitions merge, so a copy that reads it as a variant and a copy without one merge as the same object, and the variant rule
  // would silently apply to the second. The load refuses it and names both sides. An entry that parts them is needed like one for
  // definitions that do not merge, and a oneOf that maps to the object a plain definition is (one branch of shape B) is no
  // disagreement. Every resource holds Choice alone, so each row reads the one rule.
  /** Shape A: an object with two members and a oneOf that has a branch for each. */
  const either: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    properties: { Left: text, Right: text },
    oneOf: [{ required: ['Left'] }, { required: ['Right'] }],
  };
  /** The same members written without a oneOf. */
  const plain: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    properties: { Left: text, Right: text },
  };
  /** A branch of shape B: a closed object with one required member. */
  const branch = (member: string): SchemaNode => ({
    type: 'object',
    additionalProperties: false,
    properties: { [member]: text },
    required: [member],
  });
  /** Shape B with two branches: the members of the two branches as one object, a variant. */
  const choice: SchemaNode = { oneOf: [branch('Left'), branch('Right')] };

  const holder = (short: string, definition: SchemaNode): LoadedResource =>
    resource(short, { Choice: definition });

  it.each<[string, SchemaNode]>([
    ['shape A', either],
    ['shape B with two branches', choice],
  ])(
    'is refused when %s is read by one holder and the other holds it without a oneOf',
    (_shape, read) => {
      const message = refusalOf(() => load([holder('Xx', read), holder('Yy', plain)], {}));
      expect(message).toContain(
        'definition "Choice": Xx reads its oneOf as a variant and Yy holds it without one',
      );
      expect(message).toContain('the exactly-one rule would apply to Yy too');
      expect(message).toContain('name one side apart with an entry in rename.definitions');
      // The side that reads it does not decide the order: the resource that sorts last may be the one that does.
      const turned = refusalOf(() => load([holder('Xx', plain), holder('Yy', read)], {}));
      expect(turned).toContain(
        'definition "Choice": Yy reads its oneOf as a variant and Xx holds it without one',
      );
    },
  );

  it('loads when every holder reads it as a variant, and as one definition (control)', () => {
    const r = load([holder('Xx', either), holder('Yy', either)], {});
    expect(r.variants).toEqual(['Choice']);
    expect(r.sources.get('Choice')).toEqual(['Xx', 'Yy']);
  });

  it('loads when the oneOf maps to the object the other holder writes, which no variant rule separates', () => {
    // One branch of shape B is the object whose one member is required, not a variant: the same definition written without a oneOf.
    const one = holder('Xx', { oneOf: [branch('Left')] });
    const twin = holder('Yy', {
      type: 'object',
      additionalProperties: false,
      properties: { Left: text },
      required: ['Left'],
    });
    const r = load([one, twin], {});
    expect(r.variants).toEqual([]);
    expect(r.sources.get('Choice')).toEqual(['Xx', 'Yy']);
  });

  it('is settled by an entry for either side, and the variant stays with the resources that read it', () => {
    const pair = [holder('Xx', either), holder('Yy', plain)];
    const byPlain = load(pair, { Yy: { Choice: 'YyChoice' } });
    expect(namesOf(byPlain)).toEqual(['Choice', 'YyChoice']);
    expect(byPlain.variants).toEqual(['Choice']);
    const byVariant = load(pair, { Xx: { Choice: 'XxChoice' } });
    expect(namesOf(byVariant)).toEqual(['Choice', 'XxChoice']);
    expect(byVariant.variants).toEqual(['XxChoice']);
    // Entries for both sides leave no resource to keep the name.
    const both = refusalOf(() =>
      load(pair, { Xx: { Choice: 'XxChoice' }, Yy: { Choice: 'YyChoice' } }),
    );
    expect(both).toContain('for every resource that holds it (Xx and Yy)');
  });

  it('names the sides that are left when an entry parts only one resource of three', () => {
    const three = [holder('Xx', either), holder('Yy', either), holder('Zz', plain)];
    const message = refusalOf(() => load(three, {}));
    expect(message).toContain(
      'definition "Choice": Xx and Yy read its oneOf as a variant and Zz holds it without one',
    );
    // An entry for one of the two that read it leaves the other beside the one that does not.
    const left = refusalOf(() => load(three, { Xx: { Choice: 'XxChoice' } }));
    expect(left).toContain(
      'definition "Choice": Yy reads its oneOf as a variant and Zz holds it without one',
    );
    // An entry for the one that does not parts the two sides.
    const r = load(three, { Zz: { Choice: 'ZzChoice' } });
    expect(namesOf(r)).toEqual(['Choice', 'ZzChoice']);
    expect(r.sources.get('Choice')).toEqual(['Xx', 'Yy']);
    expect(r.variants).toEqual(['Choice']);
  });
});

describe('the patches of overrides.json follow an entry', () => {
  // An entry names one resource's definition apart for that resource alone, so the patches that reach that resource follow it: the
  // references in the patch for a definition are read with the entries of each holder the patch is applied to, as the holder's own
  // references are, and the references in the patch for `<Short>Resource` with that resource's. A patch filed under the schema's name
  // reaches only the resources that keep it, which an entry would leave without it unnoticed, so the entry is refused.
  const shared = 'A part every resource that keeps the name shares.';

  it('refuses an entry whose schema name has a patch that its generated name has none of', () => {
    const patch = { Part: { description: shared } };
    const message = refusalOf(() => load(FOUR, { Delta: { Part: 'DeltaPart' } }, { patch }));
    expect(message).toContain('rename.definitions "Delta.Part"');
    expect(message).toContain(
      'the patch for "Part" reaches only the resources that keep that name',
    );
    expect(message).toContain(
      'add a patch for "DeltaPart" (an empty one when the copy needs none)',
    );
  });

  it('says to file the patch under the generated name when no resource keeps the schema name, and applies it there', () => {
    // IAMPart is held by Alpha alone and jsii refuses its name, so the entry leaves no resource that keeps it.
    const alpha = resource('Alpha', { IAMPart: part(['A']) });
    const entry = { Alpha: { IAMPart: 'IamPart' } };
    const message = refusalOf(() =>
      load([alpha], entry, { patch: { IAMPart: { description: shared } } }),
    );
    expect(message).toContain('rename.definitions "Alpha.IAMPart"');
    expect(message).toContain(
      'no resource keeps the name "IAMPart" once the entries are made, so its patch reaches none; file the patch under "IamPart"',
    );
    const filed = load([alpha], entry, { patch: { IamPart: { description: shared } } });
    expect(filed.definitions.get('IamPart')?.description).toBe(shared);
  });

  it('is satisfied by a patch for the generated name, an empty one when the copy needs none, and each copy gets its own', () => {
    const both = load(
      FOUR,
      { Delta: { Part: 'DeltaPart' } },
      { patch: { Part: { description: shared }, DeltaPart: { description: 'Delta only.' } } },
    );
    expect(both.definitions.get('Part')?.description).toBe(shared);
    expect(both.definitions.get('DeltaPart')?.description).toBe('Delta only.');
    const empty = load(
      FOUR,
      { Delta: { Part: 'DeltaPart' } },
      { patch: { Part: { description: shared }, DeltaPart: {} } },
    );
    expect(empty.definitions.get('Part')?.description).toBe(shared);
    expect(empty.definitions.get('DeltaPart')?.description).toBeUndefined();
  });

  it('points a resource patch at the copy its own resource generates, and leaves the patch as it was', () => {
    // Delta's root member Top refers to Part, which Delta names DeltaPart; the patch re-points the member at Part, written with the
    // schema's name. A patch that kept the name would bind Delta's member to the type the other three share.
    const patch = { DeltaResource: { Top: { $ref: '#/definitions/Part' } } };
    const before = structuredClone(patch);
    const r = load(FOUR, { Delta: { Part: 'DeltaPart' } }, { patch });
    const top = (short: string) =>
      r.resources.find((x) => x.short === short)?.schema.properties.Top;
    expect(top('Delta')).toEqual({ $ref: '#/definitions/DeltaPart' });
    expect(top('Alpha')).toEqual({ $ref: '#/definitions/Part' });
    expect(patch).toEqual(before);
  });

  it('points a resource patch at the one copy a sole holder generates, which the schema name no longer names', () => {
    // IAMPart is held by Alpha alone and jsii refuses its name, so its only copy is IamPart; the schema name names nothing now.
    const alpha = resource('Alpha', { IAMPart: part(['A']), Other: part([]) });
    const patch = { AlphaResource: { Top: { $ref: '#/definitions/IAMPart' } } };
    const r = load([alpha], { Alpha: { IAMPart: 'IamPart' } }, { patch });
    expect(r.resources[0]!.schema.properties.Top).toEqual({ $ref: '#/definitions/IamPart' });
  });

  describe('the patch for a definition that two resources hold', () => {
    // Holder is the same in Rr and Qq as the schemas write it, and the patch gives it a member that refers to Part, which Rr names
    // apart. Rr's copy then differs from Qq's, so Rr needs an entry for Holder too, and the patch for its generated name says the
    // same in the schema's words: in Rr's copy Extra is RrPart, in Qq's it stays Part.
    const own: SchemaNode = {
      type: 'object',
      additionalProperties: false,
      properties: { Own: text },
    };
    const rr = resource('Rr', { Part: part(['A']), Holder: own });
    const qq = resource('Qq', { Part: part(['B']), Holder: own });
    const extra = { properties: { Extra: { $ref: '#/definitions/Part' } } };
    const patch = { Holder: extra, RrHolder: extra };
    const entries = { Rr: { Part: 'RrPart', Holder: 'RrHolder' } };

    it('reads a reference with the entries of the holder it is applied to, in the merge and in the need check', () => {
      const before = structuredClone(patch);
      const r = load([rr, qq], entries, { patch });
      expect(r.definitions.get('Holder')?.properties?.Extra).toEqual(ref('Part'));
      expect(r.definitions.get('RrHolder')?.properties?.Extra).toEqual(ref('RrPart'));
      expect(r.sources.get('RrHolder')).toEqual(['Rr']);
      expect(patch).toEqual(before);
    });

    it('differs between the holders without the entry for Holder, and the refusal says where', () => {
      const message = refusalOf(() =>
        load([rr, qq], { Rr: { Part: 'RrPart' } }, { patch: { Holder: extra } }),
      );
      expect(message).toContain('definition "Holder" member "Extra"');
      expect(message).toContain('differs between Rr and Qq');
      // The reference is the patch's, and the hint reads it as it reads one the schema writes.
      expect(message).toContain('Rr names Part apart and its Holder refers to it');
      expect(message).toContain('add "Rr.Holder" to rename.definitions');
    });
  });
});
