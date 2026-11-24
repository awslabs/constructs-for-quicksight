// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import type { ColumnSchema, ParameterSchema, QsType } from '@cfq/core';
// TypeScript-only batch entry (see check_expression.ts).
import { createSiblingScope } from '@cfq/core/expr-batch';
import { defineTool } from './types';
import { calculatedFieldsSchema, columnSchemaSchema, parameterSchemaSchema } from '../schemas';
import { ok, failFindings } from '../result';
import { assertExpressionWithinLimit, MAX_INFER_WALL_MS, ToolBudgetExceededError } from '../limits';
import { checkOne, parseCalculatedFields } from './check_expression';

/** Names which expression failed. The call fails as a whole: a partial types array would misalign with the input. */
export class ExpressionIndexError extends Error {
  readonly index: number;
  override readonly cause: unknown;
  constructor(index: number, cause: unknown) {
    const name = cause instanceof Error ? cause.name : 'UnknownError';
    const message = cause instanceof Error ? cause.message : String(cause);
    super(`expressions[${index}]: ${name}: ${message}`);
    this.name = 'ExpressionIndexError';
    this.index = index;
    this.cause = cause;
  }
}

export const inferTypesTool = defineTool({
  name: 'infer_types',
  title: 'Infer result types of calculated-field expressions',
  description:
    'Infers the QuickSight result type of each expression against the column schema and parameters. calculatedFields and analysisContext are as for check_expression. Takes at most 1,000 expressions. Arguments over 5 MiB of JSON are refused, and so is any one expression text over 250,000 bytes. Fails as a whole if any expression does not parse or type-check, or if the call passes 10 s of wall time. Offline; no AWS call.',
  inputSchema: z.strictObject({
    expressions: z.array(z.string().min(1)).min(1).max(1000),
    schema: z.array(columnSchemaSchema),
    // The input key is `parameters`, spelled in full.
    parameters: z.array(parameterSchemaSchema).optional(),
    calculatedFields: calculatedFieldsSchema.optional(),
    analysisContext: z.boolean().optional(),
  }),
  network: 'none',
  requiresAllowApply: false,
  async handler({ expressions, schema, parameters, calculatedFields, analysisContext }) {
    // Every expression text is bounded before any parse, so an oversize entry is refused by index and not wrapped.
    for (const [index, expression] of expressions.entries()) {
      assertExpressionWithinLimit(expression, `expressions[${index}]`);
    }
    // Parsed once. A SiblingParseError fails the whole call through guarded().
    const siblings = parseCalculatedFields(calculatedFields);
    // One scope for the whole call: each sibling is typed once, not once per expression.
    const scope = createSiblingScope(schema as ColumnSchema[], siblings);
    const types: QsType[] = [];
    const startedAt = Date.now();
    for (const [index, expression] of expressions.entries()) {
      // The wall bound is checked between expressions; the call fails as a whole, like any other failure here.
      const elapsedMs = Date.now() - startedAt;
      if (elapsedMs > MAX_INFER_WALL_MS) {
        throw new ToolBudgetExceededError(index, expressions.length, elapsedMs, MAX_INFER_WALL_MS);
      }
      let checked: ReturnType<typeof checkOne>;
      try {
        checked = checkOne(
          expression,
          schema as ColumnSchema[],
          (parameters ?? []) as ParameterSchema[],
          siblings,
          analysisContext ?? false,
          scope,
        );
      } catch (cause) {
        throw new ExpressionIndexError(index, cause);
      }
      if (checked.qsType === undefined) {
        // The call fails as a whole, and the failing expression's findings are the result, each path
        // prefixed with the expression's index so a caller sees what to fix and where.
        return failFindings(
          checked.findings.map((f) => ({
            ...f,
            path: `expressions[${index}]${f.path.replace(/^\$/, '')}`,
          })),
        );
      }
      types.push(checked.qsType);
    }
    return ok({ types });
  },
});
