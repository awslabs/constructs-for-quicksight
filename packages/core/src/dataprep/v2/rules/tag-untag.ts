// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * TagColumnOperation and UntagColumnOperation attach or remove metadata on an existing column and
 * change neither its name nor its type
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TagColumnOperation.html,
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UntagColumnOperation.html).
 * The column must exist (CFQ-DATAPREP-007).
 */
import { TagColumnOperation, UntagColumnOperation } from '../../../generated';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';

export function applyTag(op: TagColumnOperation, state: SchemaState, ctx: StepContext): void {
  state.require(op.columnName, ctx.step, 'CFQ-DATAPREP-007');
}

export function applyUntag(op: UntagColumnOperation, state: SchemaState, ctx: StepContext): void {
  state.require(op.columnName, ctx.step, 'CFQ-DATAPREP-007');
}
