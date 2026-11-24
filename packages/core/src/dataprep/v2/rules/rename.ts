// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * RenameColumnOperation renames one existing column
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_RenameColumnOperation.html).
 * The source must exist (CFQ-DATAPREP-001); the target must not already exist (CFQ-DATAPREP-003;
 * the service rejects a rename to an existing name, measured (MEAS-10b), and accepts one that differs from it
 * only by letter case, measured (MEAS-10c)). A rename may also give a projected name its column when a
 * ProjectOperation of the same list listed that name first (measured (MEAS-1)).
 */
import { RenameColumnOperation } from '../../../generated';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';

export function applyRename(op: RenameColumnOperation, state: SchemaState, ctx: StepContext): void {
  state.rename(op.columnName, op.newColumnName, ctx.step);
}
