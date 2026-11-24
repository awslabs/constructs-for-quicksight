// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RuleEngine } from '../../src/rules';
import { joinedDataset } from './dataset-fixtures';
import { ResourceType, ctx } from './fixtures';

const DATASET_SIDE = ['CFQ-DATASET-005', 'CFQ-DATASET-006', 'CFQ-DATASET-007'];

/** Every rule object the rule engine registers; a rule left out of standard-rules.ts never runs at synth. */
const EXPECTED_STANDARD_RULES = [
  'CFQ-SCHEMA-001',
  'CFQ-SCHEMA-002',
  'CFQ-LAYOUT-001',
  'CFQ-LAYOUT-002',
  'CFQ-LAYOUT-003',
  'CFQ-LAYOUT-004',
  'CFQ-LAYOUT-005',
  'CFQ-CONTROLS-001',
  'CFQ-CONTROLS-002',
  'CFQ-HIERARCHY-001',
  'CFQ-DATASET-001',
  'CFQ-DATASET-002',
  'CFQ-DATASET-003',
  'CFQ-DATASET-004',
  'CFQ-DATASET-005',
  'CFQ-DATASET-006',
  'CFQ-DATASET-007',
  'CFQ-DATASET-008',
  'CFQ-FORMAT-001',
  'CFQ-FORMAT-002',
  'CFQ-FORMAT-003',
  'CFQ-MEASURE-001',
  'CFQ-PARAMS-001',
  'CFQ-PARAMS-002',
  'CFQ-PARAMS-003',
  'CFQ-PARAMS-004',
  'CFQ-EXPR-020',
  'CFQ-EXPR-021',
];

describe('RuleEngine.standard registers every expected rule', () => {
  test.each(EXPECTED_STANDARD_RULES)('%s is in the standard set by id', (id) => {
    expect(RuleEngine.standard().rules.map((r) => r.id)).toContain(id);
  });
  test('the standard set holds exactly these rules, SCHEMA first', () => {
    expect(RuleEngine.standard().rules.map((r) => r.id)).toEqual(EXPECTED_STANDARD_RULES);
  });
});

describe('RuleEngine.standard registers the dataset-side rules', () => {
  test.each(DATASET_SIDE)('%s is in the standard set by id', (id) => {
    expect(RuleEngine.standard().rules.map((r) => r.id)).toContain(id);
  });
  test('each id is registered once, and 005, 006 and 007 follow one another in id order', () => {
    const ids = RuleEngine.standard().rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const at = ids.indexOf('CFQ-DATASET-005');
    expect(ids.slice(at, at + 3)).toEqual(DATASET_SIDE);
  });
  test('the standard set judges a DataSet with these rules: a misspelled operand is found, a join to another dataset is not', () => {
    const dataSetSide = (d: { [key: string]: unknown }) =>
      RuleEngine.standard()
        .run(ctx(d, { resourceType: ResourceType.DATA_SET }))
        .filter((f) => DATASET_SIDE.includes(f.ruleId));
    expect(dataSetSide(joinedDataset({ rightOperand: 'l-missing' })).map((f) => f.ruleId)).toEqual([
      'CFQ-DATASET-006',
    ]);
    const external = joinedDataset();
    external.LogicalTableMap['l-ships'].Source = {
      DataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/ext',
    };
    expect(dataSetSide(external)).toEqual([]);
  });
});
