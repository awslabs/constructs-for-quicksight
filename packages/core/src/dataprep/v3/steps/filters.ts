// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * FiltersStep: Alias, Source, FilterOperations 0-128, each a FilterOperation (ConditionExpression
 * 1-4096 or one typed condition). https://docs.aws.amazon.com/quicksight/latest/APIReference/API_FiltersOperation.html
 * A ConditionExpression that is not a string is a shape refusal (CFQ-DATAPREP-005), checked before its length.
 * Whether a FiltersStep with zero conditions, or a FilterOperation with no condition member set, is
 * accepted is answered by measured (MEAS-10d); the simulator refuses both.
 */
import { FilterOperation, FiltersOperation, TransformStep } from '../../../generated';
import { assertAlias, assertIdShape, copyOf, shape } from '../../ids';
import { StepRefusal } from '../../refusal';
import { CONDITION_EXPRESSION_MAX } from '../../v2/builder';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class FiltersStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.FILTERS;
  public readonly spec: FiltersOperation;

  public constructor(
    public readonly id: string,
    source: string,
    filters: FilterOperation[],
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    this.source = source;
    assertIdShape(source, 'Source.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    const copied = shape(filters, id);
    if (copied.length > 128) {
      throw new StepRefusal('CFQ-DATAPREP-005', id, 'FilterOperations holds at most 128 items');
    }
    for (const f of copied) {
      if (f.conditionExpression !== undefined && typeof f.conditionExpression !== 'string') {
        throw new StepRefusal('CFQ-DATAPREP-005', id, 'ConditionExpression must be a string');
      }
      if (
        f.conditionExpression !== undefined &&
        (f.conditionExpression.length < 1 ||
          f.conditionExpression.length > CONDITION_EXPRESSION_MAX)
      ) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `ConditionExpression must be 1-${CONDITION_EXPRESSION_MAX} characters`,
        );
      }
    }
    this.spec = {
      alias,
      source: { transformOperationId: source },
      filterOperations: copied,
    };
  }

  public toTransformStep(): TransformStep {
    return { filtersStep: copyOf(this.spec) };
  }
}
