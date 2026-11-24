// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * JoinStep outputs the left operand's columns then the right operand's, each side renamed by its
 * OutputColumnNameOverrides first
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_JoinOperation.html,
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_JoinOperandProperties.html).
 * An override's SourceColumnName must be given (CFQ-DATAPREP-005; the generated member is optional)
 * and must exist (CFQ-DATAPREP-001). OnClause names the SOURCE columns of the operands: the
 * measurement accepted `{lookup_key}` and refused `{lk}` for the override `lookup_key` -> `lk`
 * (measured (MEAS-6e)), so an ON column that only an override's output introduces is refused
 * (CFQ-DATAPREP-022). ON columns must exist on their side and share one type (CFQ-DATAPREP-013;
 * measured (MEAS-5): this form refuses a STRING key against an INTEGER key, the LogicalTableMap form accepts
 * it). A name present on both sides after overrides is refused (CFQ-DATAPREP-003), as the service
 * refuses it with "More than one column has column name <name>" (measured (MEAS-6)); an override on the shared
 * column clears the clash.
 */
import { OutputColumnNameOverride } from '../../../generated';
import { StepRefusal } from '../../refusal';
import { SchemaState, TrackedColumn } from '../../schema-state';
import { StepContext } from '../../step-context';
import { JoinStep } from '../steps/join';

/**
 * The way through when both operands carry an ON column under one name (`customer_id` = `customer_id`): the
 * step that renames runs before the join, because the join itself refuses a name on both sides.
 */
const ON_COLUMN_REMEDY =
  'set an OutputColumnNameOverride on the ON column of one operand (OnClause keeps naming the source column, measured (MEAS-6e)), or rename the column with a RenameColumnsStep on one operand before the join';

function overridden(
  side: SchemaState,
  overrides: OutputColumnNameOverride[] | undefined,
  ctx: StepContext,
): SchemaState {
  const state = side.clone();
  for (const o of overrides ?? []) {
    if (o.sourceColumnName === undefined) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        ctx.step,
        `an OutputColumnNameOverride names its SourceColumnName; the override to '${o.outputColumnName}' names none`,
      );
    }
    state.rename(o.sourceColumnName, o.outputColumnName, ctx.step);
  }
  return state;
}

/**
 * Reads an ON column from the operand as it is BEFORE its OutputColumnNameOverrides: OnClause names
 * source columns, and the override renames the column in the output only (measured (MEAS-6e): `{lookup_key}`
 * was accepted, `{lk}` for the override `lookup_key` -> `lk` was refused with "Column name lk is not
 * found"). A name that only an override's output introduces is refused with CFQ-DATAPREP-022.
 */
function onColumn(
  name: string,
  side: 'left' | 'right',
  source: SchemaState,
  overrides: OutputColumnNameOverride[] | undefined,
  ctx: StepContext,
): TrackedColumn {
  const found = source.get(name);
  if (found !== undefined) {
    return found;
  }
  const hit = (overrides ?? []).find((o) => o.outputColumnName === name);
  if (hit !== undefined) {
    throw new StepRefusal(
      'CFQ-DATAPREP-022',
      ctx.step,
      `${side} ON column '${name}' is the output name of the ${side} operand's OutputColumnNameOverride; OnClause names the source column '${hit.sourceColumnName}', and the override renames it in the output only (measured (MEAS-6e))`,
      name,
    );
  }
  return source.require(name, ctx.step, 'CFQ-DATAPREP-001');
}

export function applyJoin(
  step: JoinStep,
  left: SchemaState,
  right: SchemaState,
  ctx: StepContext,
): SchemaState {
  const leftOverrides = step.spec.leftOperandProperties?.outputColumnNameOverrides;
  const rightOverrides = step.spec.rightOperandProperties?.outputColumnNameOverrides;
  const l = overridden(left, leftOverrides, ctx);
  const r = overridden(right, rightOverrides, ctx);
  // The right operand's calculated ColumnIds join the chain's tracking (CFQ-DATAPREP-015 is chain-wide; an id the two operands got from different steps is refused here).
  l.inheritCalculatedIds(r, ctx.step);
  for (const c of step.on) {
    const lc = onColumn(c.left, 'left', left, leftOverrides, ctx);
    const rc = onColumn(c.right, 'right', right, rightOverrides, ctx);
    if (lc.qsType !== rc.qsType) {
      throw new StepRefusal(
        'CFQ-DATAPREP-013',
        ctx.step,
        `join key types differ: left '${c.left}' is ${lc.qsType}, right '${c.right}' is ${rc.qsType}; the service refuses mismatched join key types in this form ("have mismatched data types for join step", measured (MEAS-5))`,
        c.left,
      );
    }
  }
  for (const name of r.names()) {
    if (l.has(name)) {
      const isOnColumn = step.on.some((c) => c.left === name || c.right === name);
      throw new StepRefusal(
        'CFQ-DATAPREP-003',
        ctx.step,
        isOnColumn
          ? `ON column '${name}' is on both sides of the join; ${ON_COLUMN_REMEDY} (the service answers "More than one column has column name ${name}", measured (MEAS-6))`
          : `column '${name}' is on both sides of the join; add an OutputColumnNameOverride on one side (the service answers "More than one column has column name ${name}", measured (MEAS-6))`,
        name,
      );
    }
    l.add({ ...r.get(name)!, origin: 'join' }, ctx.step);
  }
  return l;
}
