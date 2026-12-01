// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { SchemaNode } from '../src/types';
import { reasonOf, refusalOfOdd } from './helpers/oneof-refusal';

// A definition oneOf that neither mapped shape fits is refused with the name of the definition, the two shapes and the first way it
// differs. A definition that has properties, an empty object included, is read as shape A and one that has none as shape B, so the
// reason is always one that applies to what the definition is. A oneOf that is not a list of branches, or has none, is refused
// before the shape is chosen. Within a shape the reason is the first difference in this order:
//   shape A: it is not an object; it has a required list of its own; it has fewer than two members; a branch is not
//     { required: [<member>] } naming a member, the branches read as written (within a branch: not an object, a keyword besides
//     required, a member count other than one, a name that is no member); a member is in no branch; a member is in two branches.
//   shape B: a keyword sits beside the oneOf; a branch is not a closed object with one required member, the branches read as written
//     (within a branch: not an object, not closed, a keyword besides the member and its title, a member count other than one, the
//     member not required); a member is in two branches.
// An order row holds two differences, names the earlier one, and shows that the same definition without it names the later one, so
// neither reason is a leftover of the other. The first rows are controls: the shapes that are accepted.

const text: SchemaNode = { type: 'string' };

/** A shape A definition: `members` as string members and one branch per entry of `branches`; `extra` is added beside the oneOf. */
function shapeA(
  members: string[],
  branches: unknown[],
  extra: Record<string, unknown> = {},
): SchemaNode {
  return {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(members.map((m) => [m, text])),
    oneOf: branches,
    ...extra,
  } as unknown as SchemaNode;
}

/** A branch of shape A: `{ required: [...names] }`. */
const needs = (...names: string[]) => ({ required: names });

/** A branch of shape B as ActionConnector writes one: closed, titled, one required member; `extra` replaces or adds keywords. */
function choice(member: string, extra: Record<string, unknown> = {}): SchemaNode {
  return {
    type: 'object',
    title: member,
    additionalProperties: false,
    properties: { [member]: text },
    required: [member],
    ...extra,
  } as unknown as SchemaNode;
}

/** A shape B definition of `branches`. */
const choiceOf = (...branches: unknown[]): SchemaNode =>
  ({ oneOf: branches }) as unknown as SchemaNode;

const NOT_CLOSED = 'has a branch that is not closed (additionalProperties is not false)';

describe('a definition oneOf of a shape that is mapped', () => {
  it.each<[string, SchemaNode]>([
    ['shape A (control)', shapeA(['One', 'Two'], [needs('One'), needs('Two')])],
    ['shape B with two branches (control)', choiceOf(choice('One'), choice('Two'))],
    ['shape B with one branch (control)', choiceOf(choice('One'))],
  ])('is loaded: %s', (_shape, odd) => {
    expect(refusalOfOdd(odd)).toBe('');
  });
});

describe('the reason a definition oneOf is refused for', () => {
  it.each<[string, SchemaNode, string]>([
    [
      'shape A, it is not an object',
      shapeA(['One', 'Two'], [needs('One'), needs('Two')], { type: 'string' }),
      'is not an object',
    ],
    [
      'shape A, it has a required list of its own',
      shapeA(['One', 'Two'], [needs('One'), needs('Two')], { required: ['One'] }),
      'has a top-level required',
    ],
    ['shape A, it has one member', shapeA(['One'], [needs('One')]), 'has fewer than two members'],
    [
      'shape A, a branch is not an object',
      shapeA(['One', 'Two'], ['One', needs('Two')]),
      'has a branch that is not an object',
    ],
    [
      'shape A, a branch holds a keyword besides required',
      shapeA(['One', 'Two'], [{ required: ['One'], description: 'One' }, needs('Two')]),
      'has a branch with keyword "description"',
    ],
    [
      'shape A, a branch requires two members',
      shapeA(['One', 'Two'], [needs('One', 'Two'), needs('Two')]),
      'has a branch with 2 members',
    ],
    [
      'shape A, a branch requires none',
      shapeA(['One', 'Two'], [needs(), needs('Two')]),
      'has a branch with 0 members',
    ],
    [
      'shape A, a branch requires a name that is no member',
      shapeA(['One', 'Two'], [needs('One'), needs('Ghost')]),
      'has a branch that names "Ghost", which is no member',
    ],
    [
      'shape A, no branch names a member',
      shapeA(['One', 'Two', 'Three'], [needs('One'), needs('Two')]),
      'names "Three" in no branch',
    ],
    [
      'shape A, two branches name a member',
      shapeA(['One', 'Two'], [needs('One'), needs('Two'), needs('One')]),
      'names "One" in two branches',
    ],
    [
      'shape B, a keyword sits beside the oneOf',
      { type: 'object', ...choiceOf(choice('One'), choice('Two')) },
      'has keyword "type" beside the oneOf',
    ],
    [
      'shape B, a branch is not an object',
      choiceOf({ type: 'string' }, choice('Two')),
      'has a branch that is not an object',
    ],
    [
      'shape B, a branch is not closed',
      choiceOf(choice('One', { additionalProperties: true }), choice('Two')),
      NOT_CLOSED,
    ],
    [
      'shape B, a branch holds a keyword besides the member',
      choiceOf(choice('One', { description: 'One' }), choice('Two')),
      'has a branch with keyword "description"',
    ],
    [
      'shape B, a branch has two members',
      choiceOf(choice('One', { properties: { One: text, Two: text } }), choice('Two')),
      'has a branch with 2 members',
    ],
    [
      'shape B, a branch does not require its member',
      choiceOf(choice('One', { required: [] }), choice('Two')),
      'has a branch whose member is not required',
    ],
    [
      'shape B, two branches name a member',
      choiceOf(choice('One'), choice('One')),
      'names "One" in two branches',
    ],
    [
      'a oneOf that is not a list',
      { oneOf: 'One' } as unknown as SchemaNode,
      'has a oneOf that is not a list of branches',
    ],
    ['a oneOf with no branch', choiceOf(), 'has a oneOf that is not a list of branches'],
  ])('%s', (_difference, odd, reason) => {
    expect(reasonOf(odd)).toBe(reason);
  });
});

describe('a definition oneOf that differs in two ways is refused for the earlier one', () => {
  it.each<[string, SchemaNode, string, SchemaNode, string]>([
    [
      'shape A, not an object comes before a required list of its own',
      shapeA(['One', 'Two'], [needs('One'), needs('Two')], { type: 'string', required: ['One'] }),
      'is not an object',
      shapeA(['One', 'Two'], [needs('One'), needs('Two')], { required: ['One'] }),
      'has a top-level required',
    ],
    [
      'shape A, a required list of its own comes before fewer than two members',
      shapeA(['One'], [needs('One')], { required: ['One'] }),
      'has a top-level required',
      shapeA(['One'], [needs('One')]),
      'has fewer than two members',
    ],
    [
      'shape A, fewer than two members comes before a branch',
      shapeA(['One'], ['One']),
      'has fewer than two members',
      shapeA(['One', 'Two'], ['One']),
      'has a branch that is not an object',
    ],
    [
      'shape A, a branch comes before a member no branch names',
      shapeA(['One', 'Two', 'Three'], [needs('One'), needs('Ghost')]),
      'has a branch that names "Ghost", which is no member',
      shapeA(['One', 'Two', 'Three'], [needs('One'), needs('Two')]),
      'names "Three" in no branch',
    ],
    [
      'shape A, every branch is read before the members are compared',
      shapeA(['One', 'Two', 'Three'], [needs('One'), needs('One'), needs('Two', 'Three')]),
      'has a branch with 2 members',
      shapeA(['One', 'Two', 'Three'], [needs('One'), needs('One'), needs('Two'), needs('Three')]),
      'names "One" in two branches',
    ],
    [
      'shape A, a member no branch names comes before a member two branches name',
      shapeA(['One', 'Two'], [needs('One'), needs('One')]),
      'names "Two" in no branch',
      shapeA(['One', 'Two'], [needs('One'), needs('Two'), needs('One')]),
      'names "One" in two branches',
    ],
    [
      'shape A, the first branch that differs is the one named',
      shapeA(['One', 'Two'], [{ required: ['One'], description: 'One' }, 'Two']),
      'has a branch with keyword "description"',
      shapeA(['One', 'Two'], [needs('One'), 'Two']),
      'has a branch that is not an object',
    ],
    [
      'shape A, within a branch a keyword comes before a member count',
      shapeA(['One', 'Two'], [{ required: ['One', 'Two'], description: 'One' }, needs('Two')]),
      'has a branch with keyword "description"',
      shapeA(['One', 'Two'], [needs('One', 'Two'), needs('Two')]),
      'has a branch with 2 members',
    ],
    [
      'shape A, within a branch a member count comes before a name that is no member',
      shapeA(['One', 'Two'], [needs('Ghost', 'Two'), needs('Two')]),
      'has a branch with 2 members',
      shapeA(['One', 'Two'], [needs('Ghost'), needs('Two')]),
      'has a branch that names "Ghost", which is no member',
    ],
    [
      'a oneOf that is not a list comes before a keyword beside it',
      { type: 'object', oneOf: 'One' } as unknown as SchemaNode,
      'has a oneOf that is not a list of branches',
      { type: 'object', ...choiceOf(choice('One'), choice('Two')) },
      'has keyword "type" beside the oneOf',
    ],
    [
      'a oneOf that is not a list comes before the checks of shape A',
      shapeA(['One'], 'One' as unknown as unknown[]),
      'has a oneOf that is not a list of branches',
      shapeA(['One'], [needs('One')]),
      'has fewer than two members',
    ],
    [
      'a oneOf with no branch comes before the checks of shape A',
      shapeA(['One'], []),
      'has a oneOf that is not a list of branches',
      shapeA(['One'], [needs('One')]),
      'has fewer than two members',
    ],
    [
      'shape B, a keyword beside the oneOf comes before a branch',
      { type: 'object', ...choiceOf(choice('One', { additionalProperties: true }), choice('Two')) },
      'has keyword "type" beside the oneOf',
      choiceOf(choice('One', { additionalProperties: true }), choice('Two')),
      NOT_CLOSED,
    ],
    [
      'shape B, every branch is read before the members are compared',
      choiceOf(choice('One'), choice('One'), choice('Two', { additionalProperties: true })),
      NOT_CLOSED,
      choiceOf(choice('One'), choice('One'), choice('Two')),
      'names "One" in two branches',
    ],
    [
      'shape B, the first branch that differs is the one named',
      choiceOf(choice('One', { additionalProperties: true }), { type: 'string' }),
      NOT_CLOSED,
      choiceOf(choice('One'), { type: 'string' }),
      'has a branch that is not an object',
    ],
    [
      'shape B, within a branch not an object comes before not closed',
      choiceOf(choice('One', { type: 'string', additionalProperties: true })),
      'has a branch that is not an object',
      choiceOf(choice('One', { additionalProperties: true })),
      NOT_CLOSED,
    ],
    [
      'shape B, within a branch not closed comes before a keyword',
      choiceOf(choice('One', { additionalProperties: true, description: 'One' })),
      NOT_CLOSED,
      choiceOf(choice('One', { description: 'One' })),
      'has a branch with keyword "description"',
    ],
    [
      'shape B, within a branch a keyword comes before a member count',
      choiceOf(choice('One', { description: 'One', properties: { One: text, Two: text } })),
      'has a branch with keyword "description"',
      choiceOf(choice('One', { properties: { One: text, Two: text } })),
      'has a branch with 2 members',
    ],
    [
      'shape B, within a branch a member count comes before a member that is not required',
      choiceOf(choice('One', { properties: { One: text, Two: text }, required: [] })),
      'has a branch with 2 members',
      choiceOf(choice('One', { required: [] })),
      'has a branch whose member is not required',
    ],
  ])('%s', (_order, both, first, without, second) => {
    expect(reasonOf(both)).toBe(first);
    expect(reasonOf(without)).toBe(second);
  });
});

describe('the shape a definition oneOf is read as', () => {
  const branches = [choice('One'), choice('Two')];

  it('is shape A for a definition that has properties, whatever its branches look like', () => {
    expect(refusalOfOdd(choiceOf(...branches))).toBe('');
    expect(reasonOf(shapeA(['One', 'Two'], branches))).toBe('has a branch with keyword "type"');
  });

  it('is shape A for a definition whose properties are an empty object: having properties decides, not how many', () => {
    const branches = [needs('One'), needs('Two')];
    expect(reasonOf(shapeA([], branches))).toBe('has fewer than two members');
    // The same definition with no properties key at all is shape B, and the keyword that sits beside its oneOf is named.
    const bare = { type: 'object', additionalProperties: false, oneOf: branches };
    expect(reasonOf(bare as unknown as SchemaNode)).toBe('has keyword "type" beside the oneOf');
  });

  it('is shape B for a definition that has none, whatever else it holds', () => {
    expect(reasonOf({ required: ['One'], ...choiceOf(...branches) })).toBe(
      'has keyword "required" beside the oneOf',
    );
    expect(
      reasonOf(shapeA(['One', 'Two'], [needs('One'), needs('Two')], { required: ['One'] })),
    ).toBe('has a top-level required');
  });
});
