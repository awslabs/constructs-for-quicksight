// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * FiltersStep applies each FilterOperation
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_FiltersOperation.html);
 * the schema is unchanged. A step with no operation, or an operation with no condition member set,
 * is refused with CFQ-DATAPREP-019, as the service refuses both with a ValidationException (measured (MEAS-10d)).
 */
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { applyFilter } from '../../v2/rules/filter';
import { FiltersStep } from '../steps/filters';

export function applyFilters(step: FiltersStep, input: SchemaState, ctx: StepContext): SchemaState {
  const ops = step.spec.filterOperations;
  if (ops.length === 0) {
    throw new StepRefusal(
      'CFQ-DATAPREP-019',
      ctx.step,
      'a FiltersStep with no FilterOperation models no condition; the service refuses it ("Member must have length greater than or equal to 1", measured (MEAS-10d))',
    );
  }
  const state = input.clone();
  for (const op of ops) {
    const set = [
      op.conditionExpression,
      op.dateFilterCondition,
      op.numericFilterCondition,
      op.stringFilterCondition,
    ].filter((m) => m !== undefined).length;
    if (set !== 1) {
      throw new StepRefusal(
        'CFQ-DATAPREP-019',
        ctx.step,
        `a FilterOperation sets exactly one condition member; this one sets ${set}${set === 0 ? ' (the service refuses an operation with no condition member, measured (MEAS-10d))' : ''}`,
      );
    }
    applyFilter(op, state, ctx);
  }
  return state;
}
