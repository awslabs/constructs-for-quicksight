// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { canonicalizeDefinition } from '../src/canonical';
import { allDifferences } from '../src/diff';

describe('canonicalizeDefinition', () => {
  it('sorts keys recursively and keeps arrays ordered', () => {
    expect(JSON.stringify(canonicalizeDefinition({ b: [{ y: 1, x: 2 }], a: 1 }))).toBe(
      '{"a":1,"b":[{"x":2,"y":1}]}',
    );
  });
  it('keeps CloudFormation intrinsics as structure, with their keys sorted', () => {
    expect(
      canonicalizeDefinition({
        a: { 'Fn::GetAtt': ['X', 'Arn'] },
        b: { Ref: 'AWS::AccountId' },
      }),
    ).toEqual({ a: { 'Fn::GetAtt': ['X', 'Arn'] }, b: { Ref: 'AWS::AccountId' } });
  });
  it('reports two different intrinsics for one field as a difference', () => {
    const join = canonicalizeDefinition({ f: { 'Fn::Join': ['', ['a', 'b']] } });
    const sub = canonicalizeDefinition({ f: { 'Fn::Sub': 'ab' } });
    expect(allDifferences(join, sub).length).toBeGreaterThan(0);
  });
  it('reports an intrinsic against a literal as a difference', () => {
    const intrinsic = canonicalizeDefinition({ f: { Ref: 'AWS::AccountId' } });
    const literal = canonicalizeDefinition({ f: '123456789012' });
    expect(allDifferences(intrinsic, literal).length).toBe(1);
  });
  it('compares two equal intrinsic structures as equal', () => {
    const a = canonicalizeDefinition({ f: { 'Fn::Join': ['', ['a', { Ref: 'X' }]] } });
    const b = canonicalizeDefinition({ f: { 'Fn::Join': ['', ['a', { Ref: 'X' }]] } });
    expect(allDifferences(a, b)).toEqual([]);
  });
  it('masks the partition, region and account of a QuickSight ARN but keeps the resource part', () => {
    expect(canonicalizeDefinition('arn:aws:quicksight:us-east-1:123456789012:dataset/sales')).toBe(
      'arn:*:quicksight:*:*:dataset/sales',
    );
    expect(
      canonicalizeDefinition('arn:aws-cn:quicksight:cn-north-1:123456789012:dataset/sales'),
    ).toBe('arn:*:quicksight:*:*:dataset/sales');
  });
  it('removes members under an ignored pointer glob, one segment per *', () => {
    const v = {
      Decls: [
        { Id: 'a', Arn: 'x' },
        { Id: 'b', Arn: 'y' },
      ],
      Arn: 'keep',
    };
    expect(canonicalizeDefinition(v, { ignore: ['/Decls/*/Arn'] })).toEqual({
      Arn: 'keep',
      Decls: [{ Id: 'a' }, { Id: 'b' }],
    });
  });
  it('renders an ignored array element as <ignored>, distinct from an empty array', () => {
    const v = { Decls: [{ Id: 'a' }, [], { Id: 'c' }] };
    expect(canonicalizeDefinition(v, { ignore: ['/Decls/0'] })).toEqual({
      Decls: ['<ignored>', [], { Id: 'c' }],
    });
  });
  it('keeps null and does not coerce numbers', () => {
    expect(canonicalizeDefinition({ n: null, k: 1 })).toEqual({ k: 1, n: null });
  });
  it('orders keys by UTF-16 code unit (Zeta before alpha, ASCII before non-ASCII, a surrogate pair before U+FB01), the canonical order', () => {
    expect(Object.keys(canonicalizeDefinition({ alpha: 1, Zeta: 2, Ärger: 3 }) as object)).toEqual([
      'Zeta',
      'alpha',
      'Ärger',
    ]);
    expect(Object.keys(canonicalizeDefinition({ ﬁx: 1, '\u{1F4E6}y': 2 }) as object)).toEqual([
      '\u{1F4E6}y',
      'ﬁx',
    ]);
  });
});
