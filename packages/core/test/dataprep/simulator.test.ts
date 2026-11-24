// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DataPrepVersion } from '../../src/dataprep';

describe('DataPrepVersion', () => {
  it('has the two chain versions, v2 and v3', () => {
    expect(Object.values(DataPrepVersion)).toEqual(['v2', 'v3']);
  });
});
