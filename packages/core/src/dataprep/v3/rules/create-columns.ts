// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * CreateColumnsStep is the CreateColumnsOperation with a Source
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateColumnsOperation.html);
 * the v2 rule applies, except that a column reads earlier columns of the step only (the forward
 * read was measured in the LogicalTableMap form alone, measured (MEAS-3)).
 */
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { applyCreateColumns } from '../../v2/rules/create-columns';
import { CreateColumnsStep } from '../steps/create-columns';

export function applyCreateColumnsStep(
  step: CreateColumnsStep,
  input: SchemaState,
  ctx: StepContext,
): SchemaState {
  const state = input.clone();
  applyCreateColumns(step.spec, state, ctx, 'v3');
  return state;
}
