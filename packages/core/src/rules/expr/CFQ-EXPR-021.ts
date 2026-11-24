// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '../../constructs/resource';
import { ExpressionTypeError, ParseError } from '../../errors';
import { ExpressionValidator, Expressions, TypeInference } from '../../expr';
import type { Expr, ParameterSchema } from '../../expr';
import { QsType, RuleSeverity } from '../../types';
import type { ColumnSchema, RuleFinding } from '../../types';
import { LogicalWalk, applyTransforms } from '../dataset/logical-tables';
import type { Col } from '../dataset/logical-tables';
import { asArray, asRecord } from '../layout/grid';
import { pointer } from '../pointer';
import type { IRule, RuleContext } from '../types';
import { isOwnedElsewhere } from './parameters';
import { ownIdFinding } from './provenance';

const COLUMN_TYPE: { [type: string]: QsType } = {
  STRING: QsType.STRING,
  INTEGER: QsType.INTEGER,
  DECIMAL: QsType.DECIMAL,
  DATETIME: QsType.DATETIME,
  BOOLEAN: QsType.BOOLEAN,
  BIT: QsType.BIT,
  JSON: QsType.JSON,
};

// A dataset parameter's type is its kind; `ValueType` only says whether it holds one value or several.
const DATASET_PARAMETER_TYPE: { [kind: string]: QsType } = {
  StringDatasetParameter: QsType.STRING,
  DecimalDatasetParameter: QsType.DECIMAL,
  IntegerDatasetParameter: QsType.INTEGER,
  DateTimeDatasetParameter: QsType.DATETIME,
};

function datasetParameters(definition: RuleContext['definition']): ParameterSchema[] {
  const out: ParameterSchema[] = [];
  for (const entry of asArray(definition.DatasetParameters)) {
    const declaration = asRecord(entry);
    if (!declaration) continue;
    for (const [kind, qsType] of Object.entries(DATASET_PARAMETER_TYPE)) {
      const body = asRecord(declaration[kind]);
      if (typeof body?.Name === 'string') {
        out.push({ name: body.Name, qsType, multiValue: body.ValueType === 'MULTI_VALUED' });
      }
    }
  }
  return out;
}

/** A column the walk carries: `qsType` is the type inferred for a created column at the transform that made it. */
type Tracked = Col & { qsType?: QsType };

/**
 * The columns visible at a transform, as the validator's schema; a column with no known type is left out. A cast type wins over
 * the type a created column was inferred to have, as the service applies the cast after the column exists.
 */
function schemaOf(columns: Tracked[]): ColumnSchema[] {
  const schema: ColumnSchema[] = [];
  for (const column of columns) {
    const qsType = column.type !== undefined ? COLUMN_TYPE[column.type] : column.qsType;
    if (qsType !== undefined) schema.push({ name: column.name, qsType });
  }
  return schema;
}

export const CFQ_EXPR_021: IRule = {
  id: 'CFQ-EXPR-021',
  severity: RuleSeverity.ERROR,
  summary:
    'Every dataset transform expression (created column, filter) parses, validates against the columns visible at that point, and does not aggregate.',
  check: (ctx) => {
    const tables = asRecord(ctx.definition.LogicalTableMap);
    if (ctx.resourceType !== ResourceType.DATA_SET || !tables) return [];
    const out: RuleFinding[] = [];
    const validator = new ExpressionValidator();
    const parameters = datasetParameters(ctx.definition);
    const walk = new LogicalWalk(ctx.definition);
    // Parses and validates one expression and returns its parse, or undefined when it is not a string or does not parse.
    const check = (
      expression: unknown,
      path: string,
      prefix: string,
      schema: ColumnSchema[],
    ): Expr | undefined => {
      if (typeof expression !== 'string') return undefined;
      let parsed: Expr;
      try {
        parsed = Expressions.parse(expression);
      } catch (e) {
        if (!ParseError.isParseError(e)) throw e;
        out.push({
          ruleId: 'CFQ-EXPR-021',
          severity: RuleSeverity.ERROR,
          path,
          message: (e as ParseError).message,
        });
        return undefined;
      }
      const findings = validator.validate(parsed, {
        schema,
        parameters,
        aggregationAllowed: false,
      });
      for (const f of findings) {
        if (isOwnedElsewhere(f, ctx.resourceType)) continue;
        out.push(ownIdFinding('CFQ-EXPR-021', f, path, prefix + f.message));
      }
      return parsed;
    };
    const types = new TypeInference();
    for (const [tableId, table] of Object.entries(tables)) {
      // The columns after the table's Source, carried through the transforms one at a time. A column a transform creates is typed
      // once, against the schema at that transform, and carried as a plain typed column for as long as the transforms keep it
      // (a rename renames it, a projection that drops it drops it). A base the walk cannot fully read has no created-column types:
      // typing them against a partial schema would report columns that exist.
      let columns: Tracked[] | undefined;
      let baseKnown = false;
      asArray(asRecord(table)?.DataTransforms).forEach((value, i) => {
        const transform = asRecord(value);
        if (!transform) return;
        if (!columns) {
          const base = walk.base(tableId);
          columns = base.columns;
          baseKnown = !base.unknown;
        }
        const schema = schemaOf(columns);
        const path = pointer('LogicalTableMap', tableId, 'DataTransforms', i);
        const filterOperation = asRecord(transform.FilterOperation);
        if (filterOperation) {
          check(
            filterOperation.ConditionExpression,
            path + pointer('FilterOperation', 'ConditionExpression'),
            'filter: ',
            schema,
          );
        }
        const made = new Map<string, QsType>();
        asArray(asRecord(transform.CreateColumnsOperation)?.Columns).forEach((column, j) => {
          const entry = asRecord(column);
          const parsed = check(
            entry?.Expression,
            path + pointer('CreateColumnsOperation', 'Columns', j, 'Expression'),
            `created column '${String(entry?.ColumnName)}': `,
            schema,
          );
          if (!parsed || !baseKnown || typeof entry?.ColumnName !== 'string') return;
          try {
            made.set(entry.ColumnName, types.infer(parsed, schema, parameters));
          } catch (e) {
            // a column that does not type is left out: its own validation reported why
            if (!ExpressionTypeError.isExpressionTypeError(e)) throw e;
            made.delete(entry.ColumnName);
          }
        });
        columns = (
          applyTransforms(
            columns,
            [transform],
            1,
            asArray(asRecord(table)?.DataTransforms).slice(i + 1),
          ) as Tracked[]
        ).map((c) =>
          c.type === undefined && made.has(c.name) ? { ...c, qsType: made.get(c.name) } : c,
        );
      });
    }
    return out;
  },
};
