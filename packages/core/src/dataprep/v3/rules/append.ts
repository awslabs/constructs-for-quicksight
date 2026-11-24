// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * AppendStep "combines rows from two data sources by stacking them vertically (union operation)";
 * its output columns are the AppendedColumns
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_AppendOperation.html). Each
 * ColumnName must exist in at least one source; when it exists in both, the two types must agree,
 * and the output takes that type; a column of either source that is not listed is refused, and
 * so is a name in neither (CFQ-DATAPREP-021). What the service does with a column that only one
 * source holds is answered by measured (MEAS-8d). Whether it requires every column to be listed
 * was not reached: the request of the record never left one out, so the rule keeps refusing an
 * unlisted column on docs reading (MEAS-8d).
 */
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';
import { AppendStep } from '../steps/append';

export function applyAppend(
  step: AppendStep,
  first: SchemaState,
  second: SchemaState,
  ctx: StepContext,
): SchemaState {
  const out = new SchemaState();
  // A fresh state, so the chain-wide calculated ColumnIds of both sources are carried over first (CFQ-DATAPREP-015 outlives the step).
  out.inheritCalculatedIds(first, ctx.step);
  out.inheritCalculatedIds(second, ctx.step);
  const listed = new Set(step.spec.appendedColumns.map((c) => c.columnName));
  for (const name of [...first.names(), ...second.names()]) {
    if (!listed.has(name)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-021',
        ctx.step,
        `source column '${name}' is not in AppendedColumns; every column of both sources is listed until MEAS-8d records otherwise`,
        name,
      );
    }
  }
  for (const c of step.spec.appendedColumns) {
    const a = first.get(c.columnName);
    const b = second.get(c.columnName);
    if (!a && !b) {
      throw new StepRefusal(
        'CFQ-DATAPREP-021',
        ctx.step,
        `appended column '${c.columnName}' is in neither source`,
        c.columnName,
      );
    }
    if (a && b && a.qsType !== b.qsType) {
      throw new StepRefusal(
        'CFQ-DATAPREP-021',
        ctx.step,
        `appended column '${c.columnName}' is ${a.qsType} in the first source and ${b.qsType} in the second (docs reading (MEAS-8))`,
        c.columnName,
      );
    }
    out.add(
      { name: c.columnName, qsType: (a ?? b)!.qsType, origin: 'input', columnId: c.newColumnId },
      ctx.step,
    );
  }
  return out;
}
