// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { environmentOf, needsOf } from './workflow-jobs';

describe('the environment that a job of a workflow waits on', () => {
  test('the string form and the object form are each read as a name, and a job with none, an object with no string name and no job are each read as undefined (planted control)', () => {
    expect(environmentOf({ environment: 'release' })).toBe('release');
    expect(environmentOf({ environment: { name: 'docs' } })).toBe('docs');
    expect(environmentOf({ environment: { name: 'docs', url: 'https://example.com/' } })).toBe(
      'docs',
    );
    expect(environmentOf({ environment: { url: 'https://example.com/' } })).toBeUndefined();
    expect(environmentOf({ environment: { name: 7 } })).toBeUndefined();
    expect(environmentOf({ environment: null })).toBeUndefined();
    expect(environmentOf({})).toBeUndefined();
    expect(environmentOf(undefined)).toBeUndefined();
  });
});

describe('the jobs that a job of a workflow needs', () => {
  test('one name, a list of names, no needs and no job are each read as a list of ids (planted control)', () => {
    expect(needsOf({ needs: 'verify-tag' })).toEqual(['verify-tag']);
    expect(needsOf({ needs: ['build-release', 'build-adapter'] })).toEqual([
      'build-release',
      'build-adapter',
    ]);
    expect(needsOf({})).toEqual([]);
    expect(needsOf(undefined)).toEqual([]);
  });

  test('the list is a copy, so that a caller that changes it leaves the job as it was', () => {
    const job = { needs: ['a', 'b'] as readonly string[] };
    const read = needsOf(job);
    read.push('c');
    expect(job.needs).toEqual(['a', 'b']);
  });
});
