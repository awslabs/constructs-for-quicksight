// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * ProjectOperation keeps the listed columns and drops the rest; "Operations that come after a
 * projection can only refer to projected columns"
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ProjectOperation.html).
 * Every projected name must be in the schema (CFQ-DATAPREP-001), except that a v2 transform list may
 * project a name that a LATER RenameColumnOperation of the same list introduces: the service accepted
 * a projection ahead of the rename that produces its column, with the same output as the rename
 * first (measured (MEAS-1)). `introducedLater` is the set of those names; a v3 ProjectStep passes none, because
 * a step reads the output of the step before it. The member is optional in the generated struct
 * (the v3 Project step shares it); a v2 operation without it is refused as a shape violation
 * (CFQ-DATAPREP-005).
 */
import { ProjectOperation } from '../../../generated';
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';

const NONE: ReadonlySet<string> = new Set();

export function applyProject(
  op: ProjectOperation,
  state: SchemaState,
  ctx: StepContext,
  introducedLater: ReadonlySet<string> = NONE,
): void {
  const projected = op.projectedColumns;
  if (projected === undefined) {
    throw new StepRefusal(
      'CFQ-DATAPREP-005',
      ctx.step,
      'ProjectOperation.ProjectedColumns is required (0-2048 names)',
    );
  }
  for (const name of projected) {
    if (!state.has(name) && introducedLater.has(name)) {
      continue;
    }
    state.require(name, ctx.step, 'CFQ-DATAPREP-001');
  }
  if (introducedLater.size > 0) {
    state.project(projected, ctx.step, ctx.index ?? -1);
  } else {
    state.keepOnly(projected);
  }
}
