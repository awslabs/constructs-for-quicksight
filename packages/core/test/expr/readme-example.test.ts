// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The "Expressions" section of packages/core/README.md, as code: the three rendered strings the README shows. An edit
// to the README example is an edit here, and an edit here is an edit there.
import {
  BinaryOp,
  BinaryOperator,
  Field,
  Fn,
  Level,
  Param,
  SortDirection,
  SortKey,
} from '../../src';

const revenue = new Field('Sales');
const year = new Field('Order Year');
const selected = Fn.parseInt(new Param('Year'));
const current = Fn.sumIf(revenue, new BinaryOp(BinaryOperator.EQ, year, selected));
const share = Fn.percentOfTotal(Fn.sum(revenue));
const ranked = Fn.rank(
  [new SortKey(Fn.sum(revenue), SortDirection.DESC)],
  [new Field('Region')],
  Level.POST_AGG_FILTER,
);

describe('the README expressions example', () => {
  it('renders the conditional sum', () => {
    expect(current.render()).toBe('sumIf({Sales}, {Order Year} = parseInt(${Year}))');
  });
  it('renders the share of total', () => {
    expect(share.render()).toBe('percentOfTotal(sum({Sales}))');
  });
  it('renders the ranking at POST_AGG_FILTER', () => {
    expect(ranked.render()).toBe('rank([sum({Sales}) DESC], [{Region}], POST_AGG_FILTER)');
  });
});
