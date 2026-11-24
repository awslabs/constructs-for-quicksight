// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsType, RuleSeverity } from '../src';

test('QsType carries the seven InputColumn types, in their order', () => {
  expect(Object.values(QsType)).toEqual([
    'STRING',
    'INTEGER',
    'DECIMAL',
    'DATETIME',
    'BOOLEAN',
    'BIT',
    'JSON',
  ]);
});

test('RuleSeverity is the enum that replaces the error/warning literal union', () => {
  expect(RuleSeverity.ERROR).toBe('error');
  expect(RuleSeverity.WARNING).toBe('warning');
  expect(Object.keys(RuleSeverity)).toEqual(['ERROR', 'WARNING']);
});
