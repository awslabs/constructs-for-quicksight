// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { needsOf } from './workflow-jobs';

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
