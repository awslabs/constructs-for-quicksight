// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '../../constructs/resource';
import { Expressions } from '../../expr';
import { blankComments, rollingDateColumn } from '../../expr/tokens';
import { calculatedFieldsByDataset, declaredIdentifiers, schemaOf } from '../dataset/scopes';
import { asArray, asRecord } from '../layout/grid';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import { RuleSeverity } from '../types';
import type { IRule, RuleFinding } from '../types';
import { DECLARATION_KINDS, declaresParameters } from './declared';

/** The column a MIN({column}) or MAX({column}) rolling date reads, its escapes read the way the parser reads them, or undefined for any other expression. */
export { rollingDateColumn };

const ISO = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
/** The start of a MIN or MAX call, after any comment, with JavaScript's wider white space so a near miss such as a no-break space still counts as one. */
const MIN_MAX_CALL = /^\s*(?:MIN|MAX)\s*\(/i;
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
    "Parameter defaults match the declared type, and a MIN/MAX({column}) rolling date parses as an expression, names a declared dataset and one of that dataset's physical columns.",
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
      if (typeof expression !== 'string') return;
      const p = base + pointer('RollingDate', 'Expression');
      const column = rollingDateColumn(expression);
      if (column === undefined) {
        // A MIN or MAX call the grammar refuses names no column this rule could check, so it says why the grammar refuses it; the
        // other rolling dates (now(), truncDate and the rest) read no column and are the builder's to check.
        const first = MIN_MAX_CALL.test(blankComments(expression))
          ? Expressions.parseWithDiagnostics(expression).errors[0]
          : undefined;
        if (first !== undefined) {
          out.push(
            finding(
              p,
              `parameter '${name}' defaults to ${quoted(expression, p)}, which does not parse: ${quoted(first.message, p)} (at position ${first.position} of the expression text)`,
            ),
          );
        }
        return;
      }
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
