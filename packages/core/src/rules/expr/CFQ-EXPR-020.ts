// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ParseError } from '../../errors';
import { ExpressionValidator, Expressions } from '../../expr';
import type { Expr } from '../../expr';
import { RuleSeverity } from '../../types';
import type { RuleFinding } from '../../types';
import { schemaOf } from '../dataset/scopes';
import { asArray, asRecord } from '../layout/grid';
import { pointer } from '../pointer';
import type { IRule } from '../types';
import { isOwnedElsewhere, parameterSchemas } from './parameters';
import { ownIdFinding } from './provenance';

/** The parse of `text`, or a message when it is not an expression; any other failure is not ours to swallow. */
function parseOrMessage(text: string): { expr: Expr } | { message: string } {
  try {
    return { expr: Expressions.parse(text) };
  } catch (e) {
    if (!ParseError.isParseError(e)) throw e;
    return { message: (e as ParseError).message };
  }
}

export const CFQ_EXPR_020: IRule = {
  id: 'CFQ-EXPR-020',
  severity: RuleSeverity.ERROR,
  summary:
    "Every dashboard calculated field parses and passes ExpressionValidator against its own dataset's schema, its sibling fields and the declared parameters.",
  check: (ctx) => {
    const out: RuleFinding[] = [];
    const validator = new ExpressionValidator();
    const parameters = parameterSchemas(ctx.definition);
    const fields = asArray(ctx.definition.CalculatedFields).map(asRecord);
    // Each expression is parsed once. A field whose Expression is not a string is skipped (CFQ-SCHEMA-001 reports the type), and
    // so is one that does not parse as a sibling; it gets its own finding when its turn comes.
    const parsed = fields.map((field) =>
      field && typeof field.Expression === 'string' ? parseOrMessage(field.Expression) : undefined,
    );
    const datasetOf = (field: { [key: string]: unknown }) =>
      typeof field.DataSetIdentifier === 'string' ? field.DataSetIdentifier : '';
    // The sibling fields of one dataset are known symbols, typed from their parsed expressions. The name keys a Map, so a field
    // named like an Object.prototype member is an ordinary name.
    const siblings = new Map<string, Map<string, Expr>>();
    fields.forEach((field, i) => {
      const parse = parsed[i];
      if (!field || !parse || !('expr' in parse)) return;
      const dataset = datasetOf(field);
      const byName = siblings.get(dataset) ?? new Map<string, Expr>();
      byName.set(typeof field.Name === 'string' ? field.Name : '', parse.expr);
      siblings.set(dataset, byName);
    });
    fields.forEach((field, i) => {
      const parse = parsed[i];
      if (!field || !parse) return;
      const path = pointer('CalculatedFields', i, 'Expression');
      const prefix = `calculated field '${String(field.Name)}': `;
      const dataset = datasetOf(field);
      if ('message' in parse) {
        out.push({
          ruleId: 'CFQ-EXPR-020',
          severity: RuleSeverity.ERROR,
          path,
          message: prefix + parse.message,
        });
        return;
      }
      // an own key only: a dataset named constructor has no schema unless one was supplied for it
      const schema = schemaOf(ctx, dataset);
      const calculatedFields: { [name: string]: Expr } = Object.create(null);
      // A dataset whose schema is unknown has no sibling scope: typing a sibling against no columns would report columns that exist.
      if (schema) {
        for (const [name, expr] of siblings.get(dataset) ?? []) {
          if (name !== field.Name) calculatedFields[name] = expr;
        }
      }
      const findings = validator.validate(parse.expr, {
        schema: schema ?? [],
        parameters,
        aggregationAllowed: true,
        calculatedFields,
        field: typeof field.Name === 'string' ? field.Name : undefined,
        analysisContext: true,
      });
      for (const f of findings) {
        if (isOwnedElsewhere(f, ctx.resourceType)) continue;
        out.push(ownIdFinding('CFQ-EXPR-020', f, path, prefix + f.message));
      }
    });
    return out;
  },
};
