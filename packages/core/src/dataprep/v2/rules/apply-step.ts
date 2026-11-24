// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Dispatch over the TransformOperation variant: "only one of the attributes can be non-null"
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TransformOperation.html); zero
 * or several set members is CFQ-DATAPREP-008. A member that is explicitly null is absent, as the
 * API rule ("only one of the attributes can be non-null") and a JSON-sourced record spell it.
 */
import { TransformOperation } from '../../../generated';
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { applyCast } from './cast';
import { applyCreateColumns } from './create-columns';
import { applyFilter } from './filter';
import { applyOverrideParameter } from './override-parameter';
import { applyProject } from './project';
import { applyRename } from './rename';
import { applyTag, applyUntag } from './tag-untag';

export function operationKind(op: TransformOperation, step: string): keyof TransformOperation {
  const set = (Object.keys(op) as (keyof TransformOperation)[]).filter((k) => op[k] != null);
  if (set.length !== 1) {
    throw new StepRefusal(
      'CFQ-DATAPREP-008',
      step,
      `a TransformOperation sets exactly one member; this one sets ${set.length} (${set.join(', ')})`,
    );
  }
  return set[0];
}

/** Names a v2 step by its kind and index, the same scheme the builder uses in its refusals. */
export function v2StepName(kind: string, index: number): string {
  const short = kind
    .replace(/Operation$/, '')
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .toLowerCase();
  const map: Record<string, string> = {
    'rename-column': 'rename',
    'cast-column-type': 'cast',
    'create-columns': 'create-columns',
    'tag-column': 'tag',
    'untag-column': 'untag',
    'override-dataset-parameter': 'override-parameter',
  };
  return `${map[short] ?? short}-${index}`;
}

/**
 * The column names the RenameColumnOperations of `later` introduce: the names a projection ahead of
 * them in one transform list may already list (measured (MEAS-1)). An operation that is not a rename, or that
 * sets no new name, contributes nothing.
 */
export function renamedLater(later: TransformOperation[]): Set<string> {
  const names = new Set<string>();
  for (const op of later) {
    const rename = op.renameColumnOperation;
    if (rename?.newColumnName !== undefined) {
      names.add(rename.newColumnName);
    }
  }
  return names;
}

/**
 * `kind` is the member `operationKind` already read for this operation, so the variant check runs once per step. `later` is the
 * operations after this one in the same transform list.
 */
export function applyV2Step(
  op: TransformOperation,
  kind: keyof TransformOperation,
  state: SchemaState,
  ctx: StepContext,
  later: TransformOperation[] = [],
): void {
  switch (kind) {
    case 'projectOperation':
      return applyProject(op.projectOperation!, state, ctx, renamedLater(later));
    case 'renameColumnOperation':
      return applyRename(op.renameColumnOperation!, state, ctx);
    case 'castColumnTypeOperation':
      return applyCast(op.castColumnTypeOperation!, state, ctx, 'v2');
    case 'filterOperation':
      return applyFilter(op.filterOperation!, state, ctx);
    case 'tagColumnOperation':
      return applyTag(op.tagColumnOperation!, state, ctx);
    case 'untagColumnOperation':
      return applyUntag(op.untagColumnOperation!, state, ctx);
    case 'overrideDatasetParameterOperation':
      return applyOverrideParameter(op.overrideDatasetParameterOperation!, state, ctx);
    case 'createColumnsOperation':
      return applyCreateColumns(op.createColumnsOperation!, state, ctx, 'v2');
    default:
      // Every TransformOperation member the generated model names has an arm above; this arm is
      // reached only by a member a newer model adds before a rule for it exists.
      throw new StepRefusal('CFQ-DATAPREP-008', ctx.step, `no rule implements ${String(kind)} yet`);
  }
}
