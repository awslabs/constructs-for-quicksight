// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * ProjectStep is the ProjectOperation with a Source
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ProjectOperation.html); the v2
 * rule applies.
 */
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { applyProject } from '../../v2/rules/project';
import { ProjectStep } from '../steps/project';

export function applyProjectStep(
  step: ProjectStep,
  input: SchemaState,
  ctx: StepContext,
): SchemaState {
  const state = input.clone();
  applyProject(step.spec, state, ctx);
  return state;
}
