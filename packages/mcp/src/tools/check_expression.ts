// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import {
  Expressions,
  RuleSeverity,
  ExprRules,
  TypeInference,
  ExpressionValidator,
} from '@cfq/core';
import type {
  ColumnSchema,
  Expr,
  ExpressionContext,
  ParameterSchema,
  QsType,
  RuleFinding,
} from '@cfq/core';
// TypeScript-only: the error classes are outside the jsii assembly and reach TypeScript through this subpath.
import { ExpressionTypeError, ParseError } from '@cfq/core/errors';
// TypeScript-only batch entries, outside the jsii assembly: a kept scope types each sibling calculated field once
// for every expression that names it.
import type { SiblingScope } from '@cfq/core/expr-batch';
import { inferInScope, validateInScope } from '@cfq/core/expr-batch';
import { defineTool } from './types';
import { calculatedFieldsSchema, columnSchemaSchema, parameterSchemaSchema } from '../schemas';
import { ok, failFindings } from '../result';
import { assertExpressionWithinLimit, MAX_INFER_WALL_MS, ToolBudgetExceededError } from '../limits';

/** The rule id the validator's own type pass uses for an ExpressionTypeError (core's ExprRules, CFQ-EXPR-014). */
const TYPE_ERROR_RULE_ID = 'CFQ-EXPR-014';

/**
 * A sibling calculated field (calculatedFields[<name>]) that does not parse. Named separately from the
 * expression under check, whose ParseError becomes a finding. cause.message is the detail alone (core's
 * classes set `name` only), so the class name is spelled here.
 */
export class SiblingParseError extends Error {
  readonly field: string;
  readonly position: number;
  constructor(field: string, cause: ParseError) {
    super(`calculatedFields.${field}: ParseError: ${cause.message} (position ${cause.position})`);
    this.name = 'SiblingParseError';
    this.field = field;
    this.position = cause.position;
  }
}

/** The tool input is text per calculated field; ExpressionContext.calculatedFields wants an Expr per field. */
export function parseCalculatedFields(fields?: { [name: string]: string }): {
  [name: string]: Expr;
} {
  const parsed: { [name: string]: Expr } = {};
  for (const [name, text] of Object.entries(fields ?? {})) {
    assertExpressionWithinLimit(text, `calculatedFields[${JSON.stringify(name)}]`);
    try {
      parsed[name] = Expressions.parse(text);
    } catch (e) {
      if (ParseError.isParseError(e)) throw new SiblingParseError(name, e as ParseError);
      throw e;
    }
  }
  return parsed;
}

/**
 * Shared by check_expression and infer_types: parse, validate, type. Throws ParseError from core. When
 * inference throws an ExpressionTypeError the throw does not replace the validator's findings: qsType is
 * undefined and the findings gain one CFQ-EXPR-014 ERROR carrying the thrown message and path, unless the
 * validator's own type pass already reported that rule. The siblings reach the validator through the context
 * and the inferrer through its fourth argument, so a reference to a sibling validates and type-checks the
 * same way. A caller checking several expressions over one schema and one sibling map passes one `scope`
 * (from core's createSiblingScope for that schema and map) so each sibling is typed once across them; without
 * one, each call builds its own.
 */
export function checkOne(
  expression: string,
  schema: ColumnSchema[],
  parameters: ParameterSchema[],
  calculatedFields: { [name: string]: Expr } = {},
  analysisContext = false,
  scope?: SiblingScope,
): { qsType: QsType | undefined; findings: RuleFinding[] } {
  const expr = Expressions.parse(expression);
  const ctx: ExpressionContext = {
    schema,
    parameters,
    aggregationAllowed: true,
    calculatedFields,
    analysisContext,
  };
  const validator = new ExpressionValidator();
  const findings: RuleFinding[] =
    scope === undefined
      ? validator.validate(expr, ctx)
      : validateInScope(validator, expr, ctx, scope);
  try {
    const inference = new TypeInference();
    const qsType =
      scope === undefined
        ? inference.infer(expr, schema, parameters, calculatedFields)
        : inferInScope(inference, expr, schema, parameters, scope);
    return { qsType, findings };
  } catch (e) {
    if (!ExpressionTypeError.isExpressionTypeError(e)) throw e;
    const failure = e as ExpressionTypeError;
    if (!findings.some((f) => f.ruleId === TYPE_ERROR_RULE_ID)) {
      findings.push({
        ruleId: TYPE_ERROR_RULE_ID,
        severity: RuleSeverity.ERROR,
        path: failure.path,
        message: failure.message,
      });
    }
    return { qsType: undefined, findings };
  }
}

/**
 * A ParseError from check_expression is returned as a finding with rule id CFQ-EXPR-000, severity ERROR and
 * path `expression[<position>]`. RuleFinding has no position member, so the position is in the path and
 * repeated in the message. CFQ-EXPR-000 is the first of core's ExprRules.IDS.
 */
export function parseErrorFinding(err: ParseError): RuleFinding {
  return {
    ruleId: ExprRules.IDS[0],
    severity: RuleSeverity.ERROR,
    path: `expression[${err.position}]`,
    message: `${err.message} (position ${err.position})`,
  };
}

export const checkExpressionTool = defineTool({
  name: 'check_expression',
  title: 'Check a calculated-field expression',
  description:
    'Parses a QuickSight calculated-field expression, infers its result qsType against the given column schema and parameters, ' +
    'and returns validator findings. calculatedFields are sibling expressions (as text) a reference may resolve to; ' +
    'analysisContext is true when the expression lives in an analysis or dashboard rather than a dataset. ' +
    'Arguments over 5 MiB of JSON are refused, and so is any one expression text over 250,000 bytes. A call that passes 10 s of wall time stops with a named error. Offline; no AWS call.',
  inputSchema: z.strictObject({
    expression: z.string().min(1),
    schema: z.array(columnSchemaSchema),
    // The input key is `parameters`, spelled in full, as in ExpressionContext.
    parameters: z.array(parameterSchemaSchema).optional(),
    calculatedFields: calculatedFieldsSchema.optional(),
    analysisContext: z.boolean().optional(),
  }),
  network: 'none',
  requiresAllowApply: false,
  async handler({ expression, schema, parameters, calculatedFields, analysisContext }) {
    // The argument object as a whole was bounded by the server before this handler ran. Each text is bounded here
    // before the parser sees it. A SiblingParseError propagates to guarded() as { error }.
    const startedAt = Date.now();
    assertExpressionWithinLimit(expression, 'expression');
    const siblings = parseCalculatedFields(calculatedFields);
    // The wall bound is checked once, after the sibling parse and before the check itself.
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs > MAX_INFER_WALL_MS) {
      throw new ToolBudgetExceededError(0, 1, elapsedMs, MAX_INFER_WALL_MS);
    }
    let result: ReturnType<typeof checkOne>;
    try {
      result = checkOne(
        expression,
        schema as ColumnSchema[],
        (parameters ?? []) as ParameterSchema[],
        siblings,
        analysisContext ?? false,
      );
    } catch (e) {
      if (ParseError.isParseError(e)) return failFindings([parseErrorFinding(e as ParseError)]);
      // ExpressionTypeError, UnknownFunctionError: guarded() returns them as { error: { name, message } }.
      throw e;
    }
    if (result.findings.some((f) => f.severity === RuleSeverity.ERROR)) {
      return failFindings(result.findings);
    }
    return ok({ qsType: result.qsType, findings: result.findings });
  },
});
