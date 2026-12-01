// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { buildModel, Model } from '../src/generate-model';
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
// must agree on whether it is a variant (variants.json lists the name, the copy's own description says so, or its oneOf is read as
// one), since a variant belongs to the generated type: they are refused when they do not, an entry that parts them is needed, and one
// that leaves the rest still disagreeing settles nothing. The patches of overrides.json follow an entry for the resource they are
// applied to, and so does the listing of variants.json: a copy that cannot be a variant has no listing to lose, and where no resource
// keeps the name, a patch or a listing for it reaches none of the copies, so the refusal names the generated name of every holder
// that needs it, since moving either to one name would leave the other copies without it. A name an entry gives a type must also be
// one jsii takes. A row marked (control) holds with or without the rule.

/**
 * Freezes `value` and everything it holds. The fixtures below are shared by several resources and several rows, and a rename that
 * wrote into a node in place would change what the others read and what the later rows start from. Frozen, a write into one throws
 * where it is made, as the strict mode the sources are compiled in turns it into a TypeError.
 */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

const text: SchemaNode = deepFreeze({ type: 'string' });
const ref = (name: string): SchemaNode => ({ $ref: `#/definitions/${name}` });

/** A closed object with the members A and B whose required list is `required`: what each resource holds as Part. */
const part = (required: string[]): SchemaNode => ({
  type: 'object',
  additionalProperties: false,
  properties: { A: text, B: text },
  required,
});

/** A definition that refers to Part by a member: it differs between resources once Part is named apart for one of them. */
const wrap: SchemaNode = deepFreeze({
  type: 'object',
  additionalProperties: false,
  properties: { Inner: ref('Part') },
});

/** The next link of the chain: a definition that refers to Wrap. */
const outer: SchemaNode = deepFreeze({
  type: 'object',
  additionalProperties: false,
  properties: { Deep: ref('Wrap') },
});

/**
 * A one-resource document `short` that holds `definitions`; its root refers to the last of them. The document is frozen, the
 * definitions that were passed in with it: a resource that two rows or two resources share is read by every load that uses it.
 */
function resource(short: string, definitions: Record<string, SchemaNode>): LoadedResource {
  const names = Object.keys(definitions);
  const typeName = `AWS::QuickSight::${short}`;
  return deepFreeze({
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
  });
}

/** Loads `resources` with the entries `table` and the overrides `extra`; `listed` is what variants.json lists. */
function load(
  resources: readonly LoadedResource[],
  table: Record<string, Record<string, string>>,
  extra: Overrides = {},
  listed: readonly string[] = [],
): LoadResult {
  const rename = { ...extra.rename, definitions: table };
  return loadDocuments(resources, { add: {}, patch: {}, ...extra, rename }, listed);
}

const namesOf = (r: LoadResult): string[] => [...r.definitions.keys()].sort();

/** The `$ref` that points at the definition `name`. */
const to = (name: string): string => `#/definitions/${name}`;

/**
 * The references the document of `short` holds once the load has read the table: its root member Top and the member of each
 * definition it holds that refers to another, by the name the document gives the definition. A document that kept a reference to
 * a name that was renamed would point at nothing, or at the definition of another resource that holds the schema's name.
 */
function refsOf(r: LoadResult, short: string): Record<string, string> {
  const schema = r.resources.find((x) => x.short === short)!.schema;
  const out: Record<string, string> = { Top: schema.properties['Top']!.$ref! };
  for (const [name, definition] of Object.entries(schema.definitions)) {
    for (const [member, node] of Object.entries(definition.properties ?? {})) {
      if (node.$ref !== undefined) out[`${name}.${member}`] = node.$ref;
    }
  }
  return out;
}

/** The name of the struct that `member` of `struct` refers to in `model`, or undefined when it is no struct. */
function targetOf(model: Model, struct: string, member: string): string | undefined {
  const type = model.structs
    .find((s) => s.name === struct)
    ?.members.find((m) => m.cfnName === member)?.type;
  return type?.kind === 'struct' ? type.name : undefined;
}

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
    // Delta's document refers to the generated name, and the documents that keep the name refer to it as written.
    expect(refsOf(r, 'Delta')).toEqual({ Top: to('DeltaPart') });
    for (const short of ['Alpha', 'Beta', 'Gamma']) {
      expect(refsOf(r, short)).toEqual({ Top: to('Part') });
    }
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
    // The references in each document follow its own table: Rr's Wrap refers to its Part under the generated name, and Qq's is as
    // written, so the Wrap that Rr no longer holds is not left pointing at Qq's Part.
    expect(refsOf(r, 'Rr')).toEqual({ Top: to('RrWrap'), 'RrWrap.Inner': to('RrPart') });
    expect(refsOf(r, 'Qq')).toEqual({ Top: to('Wrap'), 'Wrap.Inner': to('Part') });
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
    expect(refsOf(all, 'Rr')).toEqual({
      Top: to('RrOuter'),
      'RrOuter.Deep': to('RrWrap'),
      'RrWrap.Inner': to('RrPart'),
    });
    expect(refsOf(all, 'Qq')).toEqual({
      Top: to('Outer'),
      'Outer.Deep': to('Wrap'),
      'Wrap.Inner': to('Part'),
    });
  });

  it('builds each resource its own chain: the root and each link refer to the types of their own document', () => {
    const chain = [
      resource('Rr', { Part: part(['A']), Wrap: wrap, Outer: outer }),
      resource('Qq', { Part: part(['B']), Wrap: wrap, Outer: outer }),
    ];
    const model = buildModel(
      load(chain, { Rr: { Part: 'RrPart', Wrap: 'RrWrap', Outer: 'RrOuter' } }),
    );
    expect(targetOf(model, 'RrResource', 'Top')).toBe('RrOuter');
    expect(targetOf(model, 'RrOuter', 'Deep')).toBe('RrWrap');
    expect(targetOf(model, 'RrWrap', 'Inner')).toBe('RrPart');
    expect(targetOf(model, 'QqResource', 'Top')).toBe('Outer');
    expect(targetOf(model, 'Outer', 'Deep')).toBe('Wrap');
    expect(targetOf(model, 'Wrap', 'Inner')).toBe('Part');
    // The two Parts are the two bodies the resources wrote: Rr's requires A and Qq's requires B.
    const requiredOf = (name: string): string[] =>
      model.structs
        .find((s) => s.name === name)!
        .members.filter((m) => m.required)
        .map((m) => m.cfnName);
    expect(requiredOf('RrPart')).toEqual(['A']);
    expect(requiredOf('Part')).toEqual(['B']);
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
      // And each document refers to the names it holds: Rr's root and links to the generated names, Qq's to the schema's.
      expect(refsOf(r, 'Rr')).toEqual({
        Top: to(`Rr${last}`),
        [`Rr${middle}.Inner`]: to(`Rr${cause}`),
        [`Rr${last}.Inner`]: to(`Rr${middle}`),
      });
      expect(refsOf(r, 'Qq')).toEqual({
        Top: to(last),
        [`${middle}.Inner`]: to(cause),
        [`${last}.Inner`]: to(middle),
      });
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
    const built = load(three, one);
    expect(namesOf(built)).toEqual(['Part', 'QqPart', 'RrPart', 'RrWrap', 'Wrap']);
    expect(refsOf(built, 'Rr')).toEqual({ Top: to('RrWrap'), 'RrWrap.Inner': to('RrPart') });
    expect(refsOf(built, 'Qq')).toEqual({ Top: to('Wrap'), 'Wrap.Inner': to('QqPart') });
    expect(refsOf(built, 'Pp')).toEqual({ Top: to('Part') });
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
    // Round the cycle each document refers to its own names.
    expect(refsOf(r, 'Rr')).toEqual({ Top: to('RrB'), 'RrA.ToB': to('RrB'), 'RrB.ToA': to('RrA') });
    expect(refsOf(r, 'Qq')).toEqual({ Top: to('B'), 'A.ToB': to('B'), 'B.ToA': to('A') });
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
    expect(refsOf(r, 'Xx')).toEqual({ Top: to('XxIamPart') });
    expect(refsOf(r, 'Yy')).toEqual({ Top: to('YyIamPart') });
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

  // Three holders, two of which agree and one that differs. The definitions are judged as a group: they differ, so the entry of
  // each holder is needed and accepted, and the two that agree are generated as two types, each under the name its entry gives. The
  // refusal for holders that all agree does not apply to a pair inside the group.
  describe('held by three resources, two of which agree', () => {
    const three = [
      resource('Xx', { IAMPart: part(['A']) }),
      resource('Yy', { IAMPart: part(['A']) }),
      resource('Zz', { IAMPart: part(['B']) }),
    ];
    const each = {
      Xx: { IAMPart: 'XxIamPart' },
      Yy: { IAMPart: 'YyIamPart' },
      Zz: { IAMPart: 'ZzIamPart' },
    };
    /** Entries for the two that agree: Zz, whose definition differs, still keeps the name. */
    const some = { Xx: { IAMPart: 'XxIamPart' }, Yy: { IAMPart: 'YyIamPart' } };

    it('accepts the entry of every holder, and the two that agree become two types', () => {
      const r = load(three, each);
      expect(namesOf(r)).toEqual(['XxIamPart', 'YyIamPart', 'ZzIamPart']);
      expect(r.sources.get('XxIamPart')).toEqual(['Xx']);
      expect(r.sources.get('YyIamPart')).toEqual(['Yy']);
      expect(r.sources.get('ZzIamPart')).toEqual(['Zz']);
      expect(r.definitionRenames.map((x) => `${x.short}.${x.generated}`)).toEqual([
        'Xx.XxIamPart',
        'Yy.YyIamPart',
        'Zz.ZzIamPart',
      ]);
      expect(refsOf(r, 'Yy')).toEqual({ Top: to('YyIamPart') });
    });

    // Entries for two of the three leave the third with the name, so a patch filed under it still reaches that holder and does not
    // reach the two copies under their new names. That jsii refuses the name does not change this: the holder with no entry keeps the
    // name until its own entry is made, and the refusal says to add the patch for the generated name, as it does for a name jsii takes.
    it('refuses an entry whose schema name has a patch when a holder without an entry still keeps the name', () => {
      const patch = { IAMPart: { description: 'Zz only.' } };
      expect(refusalOf(() => load(three, some, { patch }))).toBe(
        'overrides.json: rename.definitions "Xx.IAMPart" -> "XxIamPart": the patch for "IAMPart" reaches only the resources that keep that name, so "XxIamPart" would go without it; add a patch for "XxIamPart" (an empty one when the copy needs none)',
      );
    });

    // No holder keeps the name then, so a patch filed under it reaches none of the copies. Filing it under one generated name takes it
    // from the schema's name and leaves the other copies without it, with no word of it, so the refusal names every copy that has none.
    it('says to file the patch under the generated name of every holder when each has an entry, since none keeps the name', () => {
      const patch = { IAMPart: { description: 'A part.' } };
      expect(refusalOf(() => load(three, each, { patch }))).toBe(
        'overrides.json: rename.definitions "Xx.IAMPart" -> "XxIamPart": no resource keeps the name "IAMPart" once the entries are made, so its patch reaches none; file the patch under each of "XxIamPart", "YyIamPart" and "ZzIamPart" (an empty one for a copy that needs none)',
      );
    });

    it('names only the holders whose generated name has no patch yet', () => {
      const patch = { IAMPart: { description: 'A part.' }, XxIamPart: {} };
      expect(refusalOf(() => load(three, each, { patch }))).toBe(
        'overrides.json: rename.definitions "Yy.IAMPart" -> "YyIamPart": no resource keeps the name "IAMPart" once the entries are made, so its patch reaches none; file the patch under each of "YyIamPart" and "ZzIamPart" (an empty one for a copy that needs none)',
      );
    });

    it('accepts the entries once the patch is filed under the generated name of each holder, and each copy has it', () => {
      const patch = {
        XxIamPart: { description: 'A part.' },
        YyIamPart: { description: 'A part.' },
        ZzIamPart: { description: 'A part.' },
      };
      const r = load(three, each, { patch });
      expect(namesOf(r)).toEqual(['XxIamPart', 'YyIamPart', 'ZzIamPart']);
      for (const name of namesOf(r)) expect(r.definitions.get(name)?.description).toBe('A part.');
    });

    it('accepts the entries once each generated name has a patch of its own, and the holder that keeps the name keeps its patch', () => {
      const patch = {
        IAMPart: { description: 'Zz only.' },
        XxIamPart: {},
        YyIamPart: { description: 'Yy only.' },
      };
      const r = load(three, some, { patch });
      expect(namesOf(r)).toEqual(['IAMPart', 'XxIamPart', 'YyIamPart']);
      expect(r.definitions.get('IAMPart')?.description).toBe('Zz only.');
      expect(r.definitions.get('YyIamPart')?.description).toBe('Yy only.');
    });
  });

  // An entry that gives every holder one name keeps the type shared, which the entries of two names do not. The loader reads the
  // table entry by entry: for holders that agree it refuses the first, with the refusal for a type that would be split, and for
  // holders that differ it refuses the second, which asks for a name the first entry holds.
  describe('with one name given to every holder', () => {
    const shared = { Xx: { IAMPart: 'IamPart' }, Yy: { IAMPart: 'IamPart' } };

    it('is refused for holders that agree, with the refusal for a shared type that would be split', () => {
      expect(refusalOf(() => load(same, shared))).toBe(
        'overrides.json: rename.definitions "Xx.IAMPart" merges with the same definition of Yy, so renaming it would split a shared type; remove the entry. jsii refuses the name "IAMPart", which no entry can change while the definitions agree: name it apart in the generator, a change with a red test first',
      );
    });

    it('is refused for holders that differ, at the second entry, which asks for the name the first holds', () => {
      expect(refusalOf(() => load(differing, shared))).toBe(
        'overrides.json: rename.definitions "Yy.IAMPart" -> "IamPart": "IamPart" is already generated by another rename ("Xx.IAMPart"); choose another name',
      );
    });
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
    // Seal is not renamed for anyone, so every Box refers to it as written; only the root of Alpha's document follows its entry.
    expect(refsOf(r, 'Alpha')).toEqual({ Top: to('AlphaBox'), 'AlphaBox.Mark': to('Seal') });
    expect(refsOf(r, 'Beta')).toEqual({ Top: to('Box'), 'Box.Mark': to('Seal') });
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
    // An entry for one of the two that read it leaves the other beside the one that does not, which the entry settles nothing about:
    // the loader says so, naming the two that are left, and not the agreement refusal a load without the entry would reach.
    const left = refusalOf(() => load(three, { Xx: { Choice: 'XxChoice' } }));
    expect(left).toBe(
      'overrides.json: rename.definitions "Xx.Choice" leaves the same definition of Yy and Zz, which still disagree on whether it is a variant, so it settles nothing; name the one that differs apart, or remove the entry',
    );
    // An entry for the one that does not parts the two sides.
    const r = load(three, { Zz: { Choice: 'ZzChoice' } });
    expect(namesOf(r)).toEqual(['Choice', 'ZzChoice']);
    expect(r.sources.get('Choice')).toEqual(['Xx', 'Yy']);
    expect(r.variants).toEqual(['Choice']);
  });

  it('names the holder that differs when an entry leaves holders that still disagree on being a variant', () => {
    // Ww reads the oneOf as a variant and the other three do not. Xx's entry leaves Ww, Yy and Zz, and of those it is Ww whose removal
    // lets the rest be one type, as the one definition that does not merge is named when the holders disagree on a keyword.
    const four = [
      holder('Ww', either),
      holder('Xx', plain),
      holder('Yy', plain),
      holder('Zz', plain),
    ];
    expect(refusalOf(() => load(four, { Xx: { Choice: 'XxChoice' } }))).toBe(
      'overrides.json: rename.definitions "Xx.Choice" leaves the same definition of Ww, Yy and Zz, which still disagree on whether it is a variant, so it settles nothing (Ww\'s is the one that differs from the rest); name the one that differs apart, or remove the entry',
    );
    // The entry for Ww parts it from the three that do not read it as a variant, and loads (control).
    const r = load(four, { Ww: { Choice: 'WwChoice' } });
    expect(namesOf(r)).toEqual(['Choice', 'WwChoice']);
    expect(r.variants).toEqual(['WwChoice']);
  });

  it('says the holders that are left do not merge when that is what they still do (control)', () => {
    // Part is the shape the other rows use for a merge that fails: the holders that keep the name still differ in `required`.
    const message = refusalOf(() =>
      load(
        [
          resource('Xx', { Part: part(['A']) }),
          resource('Yy', { Part: part(['A']) }),
          resource('Zz', { Part: part(['B']) }),
          resource('Ww', { Part: part(['A', 'B']) }),
        ],
        { Xx: { Part: 'XxPart' } },
      ),
    );
    expect(message).toContain('leaves the same definition of Ww, Yy and Zz');
    expect(message).toContain('which still do not merge with each other, so it settles nothing');
  });
});

describe('a definition that some holders describe as a variant, or that variants.json lists', () => {
  // A definition is a variant in three ways: variants.json lists its name, its own description carries the sentence the registry puts
  // in one, or its oneOf is read as one. The holders of one name must agree however each is one, so a copy that says it is a variant
  // and a copy that says nothing are refused as a oneOf reading and a plain copy are, and an entry that parts them is needed. A
  // listed name makes every holder a variant, so listing is no disagreement among them. The listing is by one name, as a patch is,
  // so it reaches the resources that keep the name and not the copy an entry generates under another; the loader refuses such an
  // entry unless the copy is a variant on its own.
  const sentence = 'One side or the other, but only one of the attributes can be non-null.';
  /** Two members and no required list, the shape a variant takes; `right` is the type of the second member. */
  const pair = (right: SchemaNode, extra: Partial<SchemaNode> = {}): SchemaNode => ({
    type: 'object',
    additionalProperties: false,
    properties: { Left: text, Right: right },
    ...extra,
  });
  const number: SchemaNode = { type: 'integer' };
  const said = pair(text, { description: sentence });
  const plain = pair(text);
  /** Shape A: a oneOf with a branch for each member, which the loader reads as a variant. */
  const either = pair(text, { oneOf: [{ required: ['Left'] }, { required: ['Right'] }] });
  const holder = (short: string, definition: SchemaNode): LoadedResource =>
    resource(short, { Choice: definition });

  it('is refused when one holder says in its description that it is a variant and another holds it without a oneOf', () => {
    const message = refusalOf(() => load([holder('Xx', said), holder('Yy', plain)], {}));
    expect(message).toBe(
      'definition "Choice": Xx describes it as a variant and Yy holds it without one, and a variant is one type for every resource that holds the name, so the exactly-one rule would apply to Yy too; list it in variants.json when every holder is exactly-one, otherwise name one side apart with an entry in rename.definitions',
    );
    // The side that says so does not decide the order: the resource that sorts last may be the one that does.
    const turned = refusalOf(() => load([holder('Xx', plain), holder('Yy', said)], {}));
    expect(turned).toContain(
      'definition "Choice": Yy describes it as a variant and Xx holds it without one',
    );
    // The remedy the message leads with settles it, with no entry and no new type: a listed name makes every holder a variant (control).
    const listed = load([holder('Xx', said), holder('Yy', plain)], {}, {}, ['Choice']);
    expect(listed.variants).toEqual(['Choice']);
    expect(listed.sources.get('Choice')).toEqual(['Xx', 'Yy']);
  });

  it('names each side when one holder reads the oneOf, another describes it and a third holds it with neither', () => {
    const three = [holder('Xx', either), holder('Yy', said), holder('Zz', plain)];
    expect(refusalOf(() => load(three, {}))).toBe(
      'definition "Choice": Xx reads its oneOf as a variant, Yy describes it as a variant and Zz holds it without one, and a variant is one type for every resource that holds the name, so the exactly-one rule would apply to Zz too; list it in variants.json when every holder is exactly-one, otherwise name one side apart with an entry in rename.definitions',
    );
  });

  it('loads when every holder says it is a variant, whichever way, and as one definition (control)', () => {
    const r = load([holder('Xx', said), holder('Yy', said), holder('Zz', either)], {});
    expect(r.variants).toEqual(['Choice']);
    expect(r.sources.get('Choice')).toEqual(['Xx', 'Yy', 'Zz']);
  });

  it('is settled by an entry for the holder that does not say it, and the variant stays with the holders that do', () => {
    const three = [holder('Xx', said), holder('Yy', said), holder('Zz', plain)];
    const r = load(three, { Zz: { Choice: 'ZzChoice' } });
    expect(namesOf(r)).toEqual(['Choice', 'ZzChoice']);
    expect(r.sources.get('Choice')).toEqual(['Xx', 'Yy']);
    expect(r.variants).toEqual(['Choice']);
    // An entry for one of the two that say it leaves the other beside the one that does not, and settles nothing.
    expect(refusalOf(() => load(three, { Xx: { Choice: 'XxChoice' } }))).toBe(
      'overrides.json: rename.definitions "Xx.Choice" leaves the same definition of Yy and Zz, which still disagree on whether it is a variant, so it settles nothing; name the one that differs apart, or remove the entry',
    );
  });

  it('loads when variants.json lists the name, whatever the holders say, since every holder is then a variant', () => {
    const r = load([holder('Xx', either), holder('Yy', plain)], {}, {}, ['Choice']);
    expect(r.variants).toEqual(['Choice']);
    expect(r.sources.get('Choice')).toEqual(['Xx', 'Yy']);
  });

  it('counts no disagreement among the holders of a listed name, so an entry that only parts them is refused', () => {
    const three = [holder('Xx', either), holder('Yy', plain), holder('Zz', plain)];
    expect(refusalOf(() => load(three, { Xx: { Choice: 'XxChoice' } }, {}, ['Choice']))).toBe(
      'overrides.json: rename.definitions "Xx.Choice" merges with the same definition of Yy and Zz, so renaming it would split a shared type; remove the entry',
    );
    // The same entry parts holders that disagree when the name is not listed, and is accepted (control).
    const r = load(three, { Xx: { Choice: 'XxChoice' } });
    expect(namesOf(r)).toEqual(['Choice', 'XxChoice']);
    expect(r.variants).toEqual(['XxChoice']);
  });

  describe('the listing of a name an entry replaces', () => {
    // Xx and Yy hold Choice alike, and Zz holds it with an integer where they hold a string, so Zz's copy does not merge with theirs
    // and its entry is needed. variants.json lists Choice, which reaches Xx and Yy and not ZzChoice.
    const three = [holder('Xx', pair(text)), holder('Yy', pair(text)), holder('Zz', pair(number))];
    const entry = { Zz: { Choice: 'ZzChoice' } };

    it('refuses an entry whose schema name variants.json lists and whose generated name it does not', () => {
      expect(refusalOf(() => load(three, entry, {}, ['Choice']))).toBe(
        'overrides.json: rename.definitions "Zz.Choice" -> "ZzChoice": variants.json lists "Choice", which reaches only the resources that keep that name, so "ZzChoice" would be generated without the exactly-one rule; list "ZzChoice" in variants.json too',
      );
    });

    it('accepts the entry once the generated name is listed too, and both copies are variants', () => {
      const r = load(three, entry, {}, ['Choice', 'ZzChoice']);
      expect(r.variants).toEqual(['Choice', 'ZzChoice']);
      expect(r.sources.get('Choice')).toEqual(['Xx', 'Yy']);
      expect(r.sources.get('ZzChoice')).toEqual(['Zz']);
    });

    it('needs no listing for a copy that is a variant on its own, whether its oneOf is read or its description says so (control)', () => {
      const read = [
        holder('Xx', pair(text)),
        holder('Yy', pair(text)),
        holder('Zz', pair(number, { oneOf: [{ required: ['Left'] }, { required: ['Right'] }] })),
      ];
      expect(load(read, entry, {}, ['Choice']).variants).toEqual(['Choice', 'ZzChoice']);
      const described = [
        holder('Xx', pair(text)),
        holder('Yy', pair(text)),
        holder('Zz', pair(number, { description: sentence })),
      ];
      expect(load(described, entry, {}, ['Choice']).variants).toEqual(['Choice', 'ZzChoice']);
    });

    // A patch filed under the new name is the only patch that reaches the copy, so the copy is read with it.
    it('reads the copy with the patch filed under its new name, which can give a copy that has no sentence one', () => {
      const given = load(three, entry, { patch: { ZzChoice: { description: sentence } } }, [
        'Choice',
      ]);
      expect(given.variants).toEqual(['Choice', 'ZzChoice']);
    });

    it('reads the copy with the patch filed under its new name, which can replace the sentence a copy has', () => {
      const described = [
        holder('Xx', pair(text)),
        holder('Yy', pair(text)),
        holder('Zz', pair(number, { description: sentence })),
      ];
      const patch = { ZzChoice: { description: 'A plain description.' } };
      expect(refusalOf(() => load(described, entry, { patch }, ['Choice']))).toContain(
        '"ZzChoice": variants.json lists "Choice", which reaches only the resources that keep that name',
      );
    });

    it('reads the copy with the patch filed under its new name, which can give a copy members that no variant has', () => {
      const r = load(three, entry, { patch: { ZzChoice: { required: ['Left'] } } }, ['Choice']);
      expect(r.variants).toEqual(['Choice']);
      expect(r.definitions.get('ZzChoice')?.required).toEqual(['Left']);
    });

    it('leaves an entry for a name variants.json does not list alone (control)', () => {
      const r = load(three, entry, {}, []);
      expect(namesOf(r)).toEqual(['Choice', 'ZzChoice']);
      expect(r.variants).toEqual([]);
    });

    it('says to list the generated name when no resource keeps the schema name, and accepts the entry once it is listed', () => {
      // IAMChoice is held by Alpha alone and jsii refuses its name, so the entry leaves no resource that keeps it.
      const alpha = resource('Alpha', { IAMChoice: pair(text) });
      const named = { Alpha: { IAMChoice: 'IamChoice' } };
      expect(refusalOf(() => load([alpha], named, {}, ['IAMChoice']))).toBe(
        'overrides.json: rename.definitions "Alpha.IAMChoice" -> "IamChoice": no resource keeps the name "IAMChoice" once the entries are made, so its listing in variants.json reaches none; list "IamChoice" there instead',
      );
      expect(load([alpha], named, {}, ['IamChoice']).variants).toEqual(['IamChoice']);
    });

    // A copy that cannot be a variant never had the rule to lose: listing its new name is refused like any listed name that is no
    // variant, so the entry that its other differences need is not refused for the listing, and the copy is a plain struct.
    it.each<[string, SchemaNode, string]>([
      [
        'has required members',
        pair(text, { required: ['Left'] }),
        'has required members, so it is not a variant',
      ],
      [
        'has a member that is an inline object',
        pair({ type: 'object', additionalProperties: false, properties: { Inner: text } }),
        'has a member that is neither a $ref nor a scalar: "Right" (keyword "type")',
      ],
    ])(
      'loads the entry for a copy that cannot be a variant, which stays a plain struct (a copy that %s)',
      (_shape, copy, why) => {
        const set = [holder('Xx', pair(text)), holder('Yy', pair(text)), holder('Zz', copy)];
        const r = load(set, entry, {}, ['Choice']);
        expect(r.variants).toEqual(['Choice']);
        expect(r.sources.get('Choice')).toEqual(['Xx', 'Yy']);
        expect(r.sources.get('ZzChoice')).toEqual(['Zz']);
        // The listing that the refusal used to ask for cannot be had, which is why the entry is not refused for it (control).
        expect(refusalOf(() => load(set, entry, {}, ['Choice', 'ZzChoice']))).toBe(
          `variants.json: "ZzChoice" ${why}`,
        );
      },
    );

    describe('when no resource keeps the schema name', () => {
      // jsii refuses the name IAMChoice, so every holder has an entry and the listing of IAMChoice reaches none of the copies. Moving
      // the listing to one generated name would leave the copies of the other holders without the exactly-one rule, with no word of
      // it, so the refusal names the generated name of every copy that needs the listing.
      const iam = (short: string, definition: SchemaNode): LoadedResource =>
        resource(short, { IAMChoice: definition });
      const entries = {
        Xx: { IAMChoice: 'XxIamChoice' },
        Yy: { IAMChoice: 'YyIamChoice' },
        Zz: { IAMChoice: 'ZzIamChoice' },
      };
      const refusal = (short: string, generated: string, names: string): string =>
        `overrides.json: rename.definitions "${short}.IAMChoice" -> "${generated}": no resource keeps the name "IAMChoice" once the entries are made, so its listing in variants.json reaches none; list ${names} there instead`;
      const two = [iam('Xx', pair(text)), iam('Yy', pair(number))];
      const twoEntries = { Xx: entries.Xx, Yy: entries.Yy };

      it('names the generated name of every holder, and accepts the entries once all of them are listed', () => {
        expect(refusalOf(() => load(two, twoEntries, {}, ['IAMChoice']))).toBe(
          refusal('Xx', 'XxIamChoice', '"XxIamChoice" and "YyIamChoice"'),
        );
        const r = load(two, twoEntries, {}, ['XxIamChoice', 'YyIamChoice']);
        expect(r.variants).toEqual(['XxIamChoice', 'YyIamChoice']);
        expect(r.sources.get('YyIamChoice')).toEqual(['Yy']);
      });

      it('names no holder whose copy cannot be a variant, since listing its name is refused', () => {
        const three = [...two, iam('Zz', pair(text, { required: ['Left'] }))];
        expect(refusalOf(() => load(three, entries, {}, ['IAMChoice']))).toBe(
          refusal('Xx', 'XxIamChoice', '"XxIamChoice" and "YyIamChoice"'),
        );
        const r = load(three, entries, {}, ['XxIamChoice', 'YyIamChoice']);
        expect(r.variants).toEqual(['XxIamChoice', 'YyIamChoice']);
        expect(r.definitions.get('ZzIamChoice')?.required).toEqual(['Left']);
      });

      it('names no holder whose generated name is listed already, so the last holder left is named alone', () => {
        expect(refusalOf(() => load(two, twoEntries, {}, ['IAMChoice', 'XxIamChoice']))).toBe(
          refusal('Yy', 'YyIamChoice', '"YyIamChoice"'),
        );
      });
    });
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

describe('the documents a load is given', () => {
  // The renames and the patches are made on copies. The fixtures above are frozen, which turns a write into one of them into an
  // error where it is made; the clones this row loads are not, so a write into a clone shows in the comparison afterwards.
  const own: SchemaNode = {
    type: 'object',
    additionalProperties: false,
    properties: { Own: text },
  };
  const rr = resource('Rr', { Part: part(['A']), Holder: own });
  const qq = resource('Qq', { Part: part(['B']), Holder: own });
  const extra = { properties: { Extra: ref('Part') } };

  it('are left as they were when the load renames definitions and applies a patch to a definition and to a resource (control)', () => {
    const given = structuredClone([rr, qq]);
    const before = structuredClone([rr, qq]);
    const patch = { Holder: extra, RrHolder: extra, RrResource: { Top: ref('Part') } };
    const r = load(given, { Rr: { Part: 'RrPart', Holder: 'RrHolder' } }, { patch });
    // The load made the renames and applied the patches, so the comparison below is of a load that had something to write into.
    expect(namesOf(r)).toEqual(['Holder', 'Part', 'RrHolder', 'RrPart']);
    expect(r.definitions.get('RrHolder')?.properties?.Extra).toEqual(ref('RrPart'));
    expect(refsOf(r, 'Rr').Top).toBe(to('RrPart'));
    expect(given).toEqual(before);
  });
});
