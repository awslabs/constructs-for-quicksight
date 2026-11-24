// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * PivotStep and UnpivotStep
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_PivotOperation.html,
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UnpivotOperation.html) have no
 * public text on their output schema types and no measurement record among the first ten, so the
 * simulator refuses them (CFQ-DATAPREP-018). The step classes still lower to the wire shape.
 */
import { StepRefusal } from '../../refusal';
import { StepContext } from '../../step-context';
import { PivotStep } from '../steps/pivot';
import { UnpivotStep } from '../steps/unpivot';

export function refusePivotUnpivot(step: PivotStep | UnpivotStep, ctx: StepContext): never {
  throw new StepRefusal(
    'CFQ-DATAPREP-018',
    ctx.step,
    `${step.kind} has no measurement record for its output schema; the simulator cannot pass it`,
  );
}
