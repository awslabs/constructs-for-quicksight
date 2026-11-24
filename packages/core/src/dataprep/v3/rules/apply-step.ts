// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Dispatch over the eleven step kinds
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TransformStep.html). Each step
 * reads the state of its source step(s), already computed because the builder admits only earlier
 * steps as sources.
 */
import { SourceTable } from '../../../generated';
import { TableSchema } from '../../../types';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { IDataPrepV3Step } from '../step';
import { AggregateStep } from '../steps/aggregate';
import { AppendStep } from '../steps/append';
import { CastColumnTypesStep } from '../steps/cast-column-types';
import { CreateColumnsStep } from '../steps/create-columns';
import { FiltersStep } from '../steps/filters';
import { ImportStep } from '../steps/import';
import { JoinStep } from '../steps/join';
import { PivotStep } from '../steps/pivot';
import { ProjectStep } from '../steps/project';
import { RenameColumnsStep } from '../steps/rename-columns';
import { UnpivotStep } from '../steps/unpivot';
import { applyAggregate } from './aggregate';
import { applyAppend } from './append';
import { applyCastColumnTypes } from './cast-column-types';
import { applyCreateColumnsStep } from './create-columns';
import { applyFilters } from './filters';
import { applyImport } from './import';
import { applyJoin } from './join';
import { refusePivotUnpivot } from './pivot-unpivot';
import { applyProjectStep } from './project';
import { applyRenameColumns } from './rename-columns';

function stateOf(states: Map<string, SchemaState>, id: string, ctx: StepContext): SchemaState {
  const s = states.get(id);
  if (!s) {
    // An invariant: the builder admits only earlier steps as sources. A plain Error, so a bug surfaces as a bug (refused() rethrows it).
    throw new Error(`step '${ctx.step}': source step '${id}' has no simulated state`);
  }
  return s;
}

export function applyV3Step(
  step: IDataPrepV3Step,
  states: Map<string, SchemaState>,
  ctx: StepContext,
  sources: { [id: string]: SourceTable },
  schemas: { [sourceTableId: string]: TableSchema },
): SchemaState {
  if (step instanceof ImportStep) {
    return applyImport(step, sources, schemas);
  }
  const input = stateOf(states, step.source!, ctx);
  if (step instanceof CastColumnTypesStep) {
    return applyCastColumnTypes(step, input, ctx);
  }
  if (step instanceof RenameColumnsStep) {
    return applyRenameColumns(step, input, ctx);
  }
  if (step instanceof CreateColumnsStep) {
    return applyCreateColumnsStep(step, input, ctx);
  }
  if (step instanceof FiltersStep) {
    return applyFilters(step, input, ctx);
  }
  if (step instanceof ProjectStep) {
    return applyProjectStep(step, input, ctx);
  }
  if (step instanceof JoinStep) {
    return applyJoin(step, input, stateOf(states, step.right, ctx), ctx);
  }
  if (step instanceof AppendStep) {
    return applyAppend(step, input, stateOf(states, step.second, ctx), ctx);
  }
  if (step instanceof AggregateStep) {
    return applyAggregate(step, input, ctx);
  }
  if (step instanceof PivotStep || step instanceof UnpivotStep) {
    return refusePivotUnpivot(step, ctx);
  }
  // An invariant: every step kind the builder can produce has an arm above. A plain Error, so a bug surfaces as a bug.
  throw new Error(`step '${ctx.step}': unknown step kind '${step.kind}'`);
}
