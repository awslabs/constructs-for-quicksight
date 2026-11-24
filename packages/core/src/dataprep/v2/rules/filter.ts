// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * FilterOperation.ConditionExpression: "An expression that must evaluate to a Boolean value. Rows
 * for which the expression evaluates to true are kept in the dataset."
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_FilterOperation.html).
 * The schema is unchanged. A FilterOperation sets exactly one of ConditionExpression and the three
 * typed conditions (Date, Numeric, String); zero or several is a shape refusal (CFQ-DATAPREP-005),
 * as a FilterOperation with no condition filters nothing the service would accept. The condition's
 * columns must exist and its inferred type must be BOOLEAN (CFQ-DATAPREP-006); text that does not
 * parse, or a call to an unknown function, keeps the expression rule's own id (expr-refs.ts). A typed
 * condition names one column, which must exist.
 */
import { FilterOperation } from '../../../generated';
import { Raw } from '../../../expr';
import { QsType } from '../../../types';
import { fieldReferences, parameterRefs, refuseUnparsable } from '../../expr-refs';
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';

const RULE = 'CFQ-DATAPREP-006';

export function applyFilter(op: FilterOperation, state: SchemaState, ctx: StepContext): void {
  const typed = [op.dateFilterCondition, op.numericFilterCondition, op.stringFilterCondition];
  const set = [op.conditionExpression, ...typed].filter((m) => m !== undefined).length;
  if (set !== 1) {
    throw new StepRefusal(
      'CFQ-DATAPREP-005',
      ctx.step,
      `a FilterOperation sets exactly one of ConditionExpression, DateFilterCondition, NumericFilterCondition and StringFilterCondition; this one sets ${set}`,
    );
  }
  if (op.conditionExpression !== undefined) {
    const expr = new Raw(op.conditionExpression);
    for (const name of fieldReferences(expr)) {
      state.require(name, ctx.step, RULE);
    }
    for (const p of parameterRefs(expr)) {
      if (!ctx.parameters.some((d) => d.name === p)) {
        throw new StepRefusal(
          RULE,
          ctx.step,
          `condition reads parameter '${p}', which the dataset does not declare`,
        );
      }
    }
    refuseUnparsable(expr, ctx);
    const type = ctx.inference.infer(expr, state.toColumnSchemas(), ctx.parameters);
    if (type !== QsType.BOOLEAN) {
      throw new StepRefusal(
        RULE,
        ctx.step,
        `ConditionExpression must evaluate to a Boolean value; it infers to ${type}`,
      );
    }
  }
  // Exactly one typed condition can be set here; each set one is read, so no condition is skipped behind another.
  for (const condition of typed) {
    if (condition?.columnName !== undefined) {
      state.require(condition.columnName, ctx.step, RULE);
    }
  }
}
