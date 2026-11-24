// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * AggregateStep: Alias, Source, Aggregations 0-128 ({NewColumnId, NewColumnName, AggregationFunction}),
 * GroupByColumnNames 0-128; SimpleAggregation FunctionType COUNT | DISTINCT_COUNT | SUM | AVERAGE | MAX | MIN.
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_AggregateOperation.html
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_DataPrepSimpleAggregationFunction.html
 * Result types per FunctionType and whether a group-by id list is required are answered by measured (MEAS-8).
 */
import { AggregateOperation, Aggregation, TransformStep } from '../../../generated';
import { assertAlias, assertIdShape, copyOf, shape } from '../../ids';
import { StepRefusal } from '../../refusal';
import { assertColumnNameShape } from '../../v2/builder';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

/** The function types the public page lists; the generated enum carries three more (MEDIAN, VARIANCE, STANDARD_DEVIATION). */
export const AGGREGATE_FUNCTION_TYPES: ReadonlySet<string> = new Set([
  'COUNT',
  'DISTINCT_COUNT',
  'SUM',
  'AVERAGE',
  'MAX',
  'MIN',
]);

export class AggregateStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.AGGREGATE;
  public readonly spec: AggregateOperation;

  public constructor(
    public readonly id: string,
    source: string,
    groupBy: string[],
    aggregations: Aggregation[],
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    this.source = source;
    assertIdShape(source, 'Source.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    const copied = shape(aggregations, id);
    if (copied.length > 128 || groupBy.length > 128) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        id,
        'Aggregations and GroupByColumnNames hold at most 128 items each',
      );
    }
    for (const g of groupBy) {
      assertColumnNameShape(g, 'GroupByColumnNames entry', id);
    }
    for (const a of copied) {
      assertIdShape(a.newColumnId, 'NewColumnId', id);
      assertColumnNameShape(a.newColumnName, 'NewColumnName', id);
      // The wire struct leaves AggregationFunction optional; an aggregation without one has nothing to compute.
      const fn = a.aggregationFunction;
      if (fn === undefined) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `aggregation '${a.newColumnName}' needs an AggregationFunction`,
        );
      }
      const set = [fn.simpleAggregation, fn.listAggregation, fn.percentileAggregation].filter(
        (v) => v !== undefined,
      );
      if (set.length !== 1) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `aggregation '${a.newColumnName}' sets exactly one of SimpleAggregation, ListAggregation and PercentileAggregation`,
        );
      }
      if (
        fn.simpleAggregation &&
        !AGGREGATE_FUNCTION_TYPES.has(String(fn.simpleAggregation.functionType))
      ) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `FunctionType '${fn.simpleAggregation.functionType}' is not one of ${[...AGGREGATE_FUNCTION_TYPES].join(', ')}`,
        );
      }
    }
    this.spec = {
      alias,
      source: { transformOperationId: source },
      aggregations: copied,
      groupByColumnNames: [...groupBy],
    };
  }

  public toTransformStep(): TransformStep {
    return { aggregateStep: copyOf(this.spec) };
  }
}
