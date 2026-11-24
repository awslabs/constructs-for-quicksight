// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { JoinType } from '../../src/dataprep/v2/join';
import { DataPrepV3 } from '../../src/dataprep/v3/dataprep-v3';
import { BinaryOp, BinaryOperator, Field, Lit } from '../../src/expr';
import { ColumnDataType, DataPrepSimpleAggregationFunctionType } from '../../src/generated';

function chain(): DataPrepV3 {
  return DataPrepV3.builder()
    .physicalTable('main', 'main')
    .physicalTable('lookup', 'lookup')
    .importStep({ id: 'step-1-import', sourceTableId: 'main' })
    .importStep({ id: 'step-2-import-lookup', sourceTableId: 'lookup' })
    .joinStep({
      source: 'step-1-import',
      right: 'step-2-import-lookup',
      joinType: JoinType.LEFT,
      on: [{ left: 'region_key', right: 'lookup_key' }],
    })
    .castColumnTypesStep({
      casts: [{ columnName: 'units', newColumnType: ColumnDataType.DECIMAL }],
    })
    .renameColumnsStep({ renames: [{ columnName: 'units', newColumnName: 'Units' }] })
    .createColumnsStep({
      columns: [
        {
          name: 'Double',
          expr: new BinaryOp(BinaryOperator.MUL, new Field('Units'), Lit.numValue(2)),
        },
      ],
    })
    .aggregateStep({
      id: 'agg',
      source: 'step-6-create-columns',
      groupBy: [],
      aggregations: [
        {
          newColumnId: 'max-units',
          newColumnName: '_max_units',
          aggregationFunction: {
            simpleAggregation: {
              functionType: DataPrepSimpleAggregationFunctionType.MAX,
              inputColumnName: 'Units',
            },
          },
        },
      ],
    })
    .appendStep({
      source: 'step-6-create-columns',
      second: 'agg',
      appendedColumns: [
        { columnName: 'Units', newColumnId: 'units' },
        { columnName: 'Double', newColumnId: 'Double' },
        { columnName: '_max_units', newColumnId: 'max-units' },
      ],
    })
    .filtersStep({ filters: [{ conditionExpression: '{Units} > 0' }] })
    .destination('step-9-filters')
    .toDataPrep();
}

describe('DataPrepV3 lowering', () => {
  it('matches the golden DataPrepConfiguration', () => {
    expect(chain().toDataPrepConfiguration()).toMatchSnapshot();
  });

  it('has one destination pointing at the last step, aliased by its id, and a semantic table over it', () => {
    const cfg = chain().toDataPrepConfiguration();
    expect(Object.keys(cfg.destinationTableMap)).toEqual(['output']);
    expect(cfg.destinationTableMap.output).toEqual({
      alias: 'step-9-filters',
      source: { transformOperationId: 'step-9-filters' },
    });
    expect(chain().toSemanticModelConfiguration()).toEqual({
      tableMap: { output: { alias: 'step-9-filters', destinationTableId: 'output' } },
    });
    expect(Object.keys(cfg.sourceTableMap)).toEqual(['main', 'lookup']);
    expect(Object.keys(cfg.transformStepMap)).toHaveLength(9);
  });

  it('every step appears under exactly one TransformStep member', () => {
    const cfg = chain().toDataPrepConfiguration();
    for (const step of Object.values(cfg.transformStepMap)) {
      expect(Object.values(step).filter((v) => v !== undefined)).toHaveLength(1);
    }
  });
});
