// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * RenameColumnsStep applies each RenameColumnOperation in list order
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_RenameColumnsOperation.html);
 * the v2 rename rule's checks apply per operation.
 */
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { applyRename } from '../../v2/rules/rename';
import { RenameColumnsStep } from '../steps/rename-columns';

export function applyRenameColumns(
  step: RenameColumnsStep,
  input: SchemaState,
  ctx: StepContext,
): SchemaState {
  const state = input.clone();
  for (const op of step.spec.renameColumnOperations) {
    applyRename(op, state, ctx);
  }
  return state;
}
