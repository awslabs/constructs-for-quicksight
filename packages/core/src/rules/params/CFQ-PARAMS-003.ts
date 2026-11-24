// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '../../constructs/resource';
import { calculatedFieldsByDataset, declaredIdentifiers, schemaOf } from '../dataset/scopes';
import { asArray, asRecord } from '../layout/grid';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import { RuleSeverity } from '../types';
import type { IRule, RuleFinding } from '../types';
import { DECLARATION_KINDS, declaresParameters } from './declared';

const COLUMN_ROLLING_DATE = /^(?:MIN|MAX)\(\{[^{}]+\}\)$/i;

/** The column a MIN({column}) or MAX({column}) rolling date reads, as written, or undefined for any other expression. */
export function rollingDateColumn(expression: string): string | undefined {
  if (!COLUMN_ROLLING_DATE.test(expression.replace(/\s+/g, ''))) return undefined;
  return expression.slice(expression.indexOf('{') + 1, expression.lastIndexOf('}'));
}

const ISO = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const finding = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-PARAMS-003',
  severity: RuleSeverity.ERROR,
  path,
  message,
});

export const CFQ_PARAMS_003: IRule = {
  id: 'CFQ-PARAMS-003',
  severity: RuleSeverity.ERROR,
  summary:
    "Parameter defaults match the declared type, and a MIN/MAX({column}) rolling date names a declared dataset and one of that dataset's physical columns.",
  check: (ctx) => {
    if (!declaresParameters(ctx)) return [];
    const out: RuleFinding[] = [];
    const resourceKind = ctx.resourceType === ResourceType.ANALYSIS ? 'analysis' : 'dashboard';
    const scope = `the ${resourceKind}'s datasets`;
    const datasets = declaredIdentifiers(ctx.definition);
    const fields = calculatedFieldsByDataset(ctx.definition);
    asArray(ctx.definition.ParameterDeclarations).forEach((declaration, i) => {
      const decl = asRecord(declaration);
      const kind = DECLARATION_KINDS.find((k) => asRecord(decl?.[k]));
      if (!decl || !kind) return;
      const body = asRecord(decl[kind]) ?? {};
      const name =
        typeof body.Name === 'string' ? quoted(body.Name, pointer('ParameterDeclarations', i)) : '';
      const base = pointer('ParameterDeclarations', i, kind, 'DefaultValues');
      const defaults = asRecord(body.DefaultValues);
      asArray(defaults?.StaticValues).forEach((v, j) => {
        const p = base + pointer('StaticValues', j);
        // a default value is quoted under the 200-character cap
        const shown = typeof v === 'string' ? JSON.stringify(quoted(v, p)) : quoted(v, p);
        if (kind === 'IntegerParameterDeclaration' && !Number.isInteger(v)) {
          out.push(finding(p, `parameter '${name}' default value ${shown} is not an integer`));
        }
        if (
          kind === 'DecimalParameterDeclaration' &&
          (typeof v !== 'number' || !Number.isFinite(v))
        ) {
          out.push(finding(p, `parameter '${name}' default value ${shown} is not a number`));
        }
        if (kind === 'StringParameterDeclaration' && typeof v !== 'string') {
          out.push(finding(p, `parameter '${name}' default value ${shown} is not a string`));
        }
        if (kind === 'DateTimeParameterDeclaration' && (typeof v !== 'string' || !ISO.test(v))) {
          out.push(
            finding(p, `parameter '${name}' default value ${shown} is not an ISO 8601 date-time`),
          );
        }
      });
      const rolling = asRecord(defaults?.RollingDate);
      const expression = rolling?.Expression;
      const column = typeof expression === 'string' ? rollingDateColumn(expression) : undefined;
      if (typeof expression !== 'string' || column === undefined) return;
      const p = base + pointer('RollingDate', 'Expression');
      const named = rolling?.DataSetIdentifier;
      if (named === undefined || named === null || named === '') {
        out.push(
          finding(
            p,
            `parameter '${name}' defaults to ${quoted(expression, p)} but names no DataSetIdentifier; a rolling date reads the columns of one of ${scope}`,
          ),
        );
        return;
      }
      if (typeof named !== 'string' || !datasets.has(named)) {
        const list = quoted([...datasets].map(([id, at]) => quoted(id, at)).join(', '), p);
        out.push(
          finding(
            p,
            `parameter '${name}' defaults to ${quoted(expression, p)} of dataset '${quoted(named, p)}', which is not one of ${scope} (${list})`,
          ),
        );
        return;
      }
      const ds = named;
      // an own key only: a dataset named constructor or toString has no schema unless one was supplied for it
      const schema = schemaOf(ctx, ds);
      if (!schema) return; // the schema of this dataset is unknown, so the column cannot be checked
      const calculated = Object.prototype.hasOwnProperty.call(fields[ds] ?? {}, column);
      if (calculated || !schema.some((c) => c.name === column)) {
        out.push(
          finding(
            p,
            `parameter '${name}' defaults to ${quoted(expression, p)}, and '${quoted(column, p)}' is not a column of dataset '${quoted(ds, p)}' (a rolling date reads the dataset's own columns, never a calculated field)`,
          ),
        );
      }
    });
    return out;
  },
};
