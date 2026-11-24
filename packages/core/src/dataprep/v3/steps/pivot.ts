// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * PivotStep: Alias, Source, PivotConfiguration (LabelColumnName, PivotedLabels of {LabelName,
 * NewColumnId, NewColumnName}), ValueColumnConfiguration (an AggregationFunction), GroupByColumnNames 0-128.
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_PivotOperation.html
 * The output schema (one column per pivoted label, typed by the aggregation) has no public text;
 * the simulator refuses this step until a measurement record exists.
 */
import {
  PivotConfiguration,
  PivotOperation,
  TransformStep,
  ValueColumnConfiguration,
} from '../../../generated';
import { assertAlias, assertIdShape, copyOf, shape } from '../../ids';
import { StepRefusal } from '../../refusal';
import { assertColumnNameShape } from '../../v2/builder';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class PivotStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.PIVOT;
  public readonly spec: PivotOperation;

  public constructor(
    public readonly id: string,
    source: string,
    groupBy: string[],
    pivot: PivotConfiguration,
    value: ValueColumnConfiguration,
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    this.source = source;
    assertIdShape(source, 'Source.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    const copiedPivot = shape(pivot, id);
    const copiedValue = shape(value, id);
    if (groupBy.length > 128) {
      throw new StepRefusal('CFQ-DATAPREP-005', id, 'GroupByColumnNames holds at most 128 items');
    }
    // The wire struct leaves LabelColumnName optional; a pivot without one has no column to read its labels from.
    if (copiedPivot.labelColumnName === undefined) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        id,
        'PivotConfiguration.LabelColumnName is required',
      );
    }
    assertColumnNameShape(copiedPivot.labelColumnName, 'LabelColumnName', id);
    // PivotedLabels is required by the wire struct; a null or missing list has no labels to pivot on.
    if (!Array.isArray(copiedPivot.pivotedLabels)) {
      throw new StepRefusal('CFQ-DATAPREP-005', id, 'PivotConfiguration.PivotedLabels is required');
    }
    for (const l of copiedPivot.pivotedLabels) {
      // LabelName is required by the wire struct; a null or missing one is dropped by the shape, so check it here.
      if (typeof l.labelName !== 'string') {
        throw new StepRefusal('CFQ-DATAPREP-005', id, 'PivotedLabel.LabelName is required');
      }
      assertIdShape(l.newColumnId, 'NewColumnId', id);
      assertColumnNameShape(l.newColumnName, 'NewColumnName', id);
    }
    this.spec = {
      alias,
      source: { transformOperationId: source },
      groupByColumnNames: [...groupBy],
      pivotConfiguration: copiedPivot,
      valueColumnConfiguration: copiedValue,
    };
  }

  public toTransformStep(): TransformStep {
    return { pivotStep: copyOf(this.spec) };
  }
}
