// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// test/types.test.ts pins QsType and RuleSeverity; this file pins the one struct declared beside them in src/expr/.
import { QsType } from '../../src/types';
import type { ParameterSchema } from '../../src/expr/structs';

describe('ParameterSchema', () => {
  it('is the struct with name, qsType and optional multiValue', () => {
    const single: ParameterSchema = { name: 'Year', qsType: QsType.INTEGER };
    const multi: ParameterSchema = { name: 'Regions', qsType: QsType.STRING, multiValue: true };
    expect(single.multiValue).toBeUndefined();
    expect(multi.multiValue).toBe(true);
    expect(Object.keys(multi)).toEqual(['name', 'qsType', 'multiValue']);
  });
});
