// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A LogicalTable whose Source is a JoinInstruction outputs the left operand's columns followed by
 * the right operand's (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_JoinInstruction.html,
 * https://docs.aws.amazon.com/quicksight/latest/user/joining-data.html). The right operand's own
 * DataTransforms run before the join. A right column whose name is already on the left is renamed
 * `<name>__join_<i>` by the lowering; the simulator applies the same renames so the two agree. A
 * right side with no column schema (read back from a LogicalTableMap) states its colliding columns
 * in a list, and the lowering renames each of them: its left side holds the main table plus every
 * earlier kept target, not every earlier right column.
 * ON-clause columns must exist on their side (CFQ-DATAPREP-001) and have one type (CFQ-DATAPREP-013),
 * except a STRING left key against an INTEGER right key: the service accepted that one pair (measured (MEAS-5)) in
 * this form (the DataPrepConfiguration form refuses it). Every other pair of two types is NOT
 * MEASURED here and stays refused. One name on both sides without the rename is refused by the
 * service with ALIAS_NAME_CONFLICT (measured (MEAS-6)); the simulator never emits that shape.
 */
import { QsType } from '../../../types';
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { DataPrepV2Join } from '../join';
import { rightSideRenames } from '../logical-table-map';
import { applyV2Step, operationKind, v2StepName } from './apply-step';
import { importSchema } from './import-promotes-boolean';

export function applyV2Join(
  join: DataPrepV2Join,
  index: number,
  left: SchemaState,
  ctx: StepContext,
): void {
  const step = `join-${index}`;
  const right = importSchema(join.right.table.columns, step);
  const own = join.right.prep?.steps ?? [];
  own.forEach((op, i) => {
    const kind = operationKind(op, step);
    const inner = `${step}/${v2StepName(kind, i)}`;
    applyV2Step(op, kind, right, { ...ctx, step: inner }, own.slice(i + 1));
  });
  // The right side's own list is complete here: a projected name none of its renames introduced is the column that side never held (measured (MEAS-1)).
  const unresolved = right.firstPending();
  if (unresolved !== undefined) {
    throw new StepRefusal(
      'CFQ-DATAPREP-001',
      unresolved.step,
      `column '${unresolved.name}' is not in the schema at this step and no later rename of a column the projection dropped introduces it (the simulator models one direct rename, measured (MEAS-1b)); available: ${right.names().join(', ')}`,
      unresolved.name,
    );
  }
  const renames = rightSideRenames(left.names(), right.names(), index);
  for (const [from, to] of Object.entries(renames)) {
    right.rename(from, to, step);
  }
  for (const c of join.on) {
    const l = left.require(c.left, step, 'CFQ-DATAPREP-001');
    const r = right.require(renames[c.right] ?? c.right, step, 'CFQ-DATAPREP-001');
    // One mismatched pair was measured in this form (measured (MEAS-5)): a STRING left key against an INTEGER right key. Any other pair of two types is NOT MEASURED and stays refused.
    if (l.qsType !== r.qsType && !(l.qsType === QsType.STRING && r.qsType === QsType.INTEGER)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-013',
        step,
        `join key types differ: left '${c.left}' is ${l.qsType}, right '${c.right}' is ${r.qsType}; the service accepted a STRING left key against an INTEGER right key in this form (measured (MEAS-5)) and no other pair of two types was measured (cast one side first)`,
        c.left,
      );
    }
  }
  // The right side's calculated ColumnIds join the chain's tracking before its columns do
  // (CFQ-DATAPREP-015 is chain-wide; an id both sides got from different steps is refused here).
  left.inheritCalculatedIds(right, step);
  for (const name of right.names()) {
    const col = right.get(name)!;
    left.add({ ...col, origin: 'join' }, step);
  }
}
