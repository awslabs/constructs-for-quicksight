// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DataPrepVersion, IDataPrep } from '../../src/dataprep/contract';

describe('DataPrepVersion', () => {
  it('carries the two wire values the MCP chain input spells', () => {
    expect(DataPrepVersion.V2).toBe('v2');
    expect(DataPrepVersion.V3).toBe('v3');
    expect(Object.values(DataPrepVersion)).toEqual(['v2', 'v3']);
  });
});

describe('IDataPrep', () => {
  it('is satisfied by version, requiresSpice and toDataSetProperties, with version as the one discriminator', () => {
    const chain: IDataPrep = {
      version: DataPrepVersion.V3,
      requiresSpice: true,
      toDataSetProperties: () => ({ DataPrepConfiguration: {}, SemanticModelConfiguration: {} }),
    };
    expect(chain.version === DataPrepVersion.V3).toBe(true);
    expect(Object.keys(chain.toDataSetProperties('t', ['a']))).toEqual([
      'DataPrepConfiguration',
      'SemanticModelConfiguration',
    ]);
    expect('kind' in chain).toBe(false);
  });
});
