// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * CastColumnTypesStep applies each CastColumnTypeOperation to the source state in list order
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CastColumnTypesOperation.html),
 * with the cast rule's DataPrepConfiguration table. Two operations on one column in one step are
 * refused with CFQ-DATAPREP-011, as the service refuses them (measured (MEAS-9)).
 */
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { applyCast } from '../../v2/rules/cast';
import { CastColumnTypesStep } from '../steps/cast-column-types';

export function applyCastColumnTypes(
  step: CastColumnTypesStep,
  input: SchemaState,
  ctx: StepContext,
): SchemaState {
  const state = input.clone();
  const seen = new Set<string>();
  for (const op of step.spec.castColumnTypeOperations) {
    if (seen.has(op.columnName)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-011',
        ctx.step,
        `column '${op.columnName}' is cast twice in one step; the service refuses it ("Can't cast column with id ${op.columnName} because multiple cast type operations are specified on the same column", measured (MEAS-9))`,
        op.columnName,
      );
    }
    seen.add(op.columnName);
    applyCast(op, state, ctx, 'v3');
  }
  return state;
}
