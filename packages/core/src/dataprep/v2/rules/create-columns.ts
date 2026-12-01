// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * CreateColumnsOperation: "A transform operation that creates calculated columns. Columns created
 * in one such operation form a lexical closure."
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateColumnsOperation.html).
 * Each column is added to the schema with the type TypeInference gives its expression. In the
 * LogicalTableMap form (v2) a column may read one created earlier OR later in the same operation:
 * the service accepted both (measured (MEAS-3a) and measured (MEAS-3b)), so the columns are typed in dependency order and
 * added in the order they are declared; two columns that read each other are refused. The
 * DataPrepConfiguration form (v3) was not measured for a forward read, so a v3 column reads
 * earlier columns only. An expression resolves the name a column has when the operation runs,
 * never the name a later RenameColumnOperation gives it (measured (MEAS-3c)).
 *
 * Dataset columns are row-level in the public text: "Aggregate functions (you can only add these
 * to an analysis)"
 * (https://docs.aws.amazon.com/quicksight/latest/user/adding-a-calculated-field-analysis.html),
 * so an aggregate or table-calculation call is refused in both forms, CFQ-DATAPREP-009. The record
 * measured (MEAS-7) one call, `sum({i})`: the v2 form accepted it and the v3 form is NOT MEASURED
 * (the service failed twice with HTTP 500). One accepted function does not show that the whole
 * category is accepted, so the refusal stays until a record covers more of it.
 *
 * A name already in the schema is refused, CFQ-DATAPREP-003, in both forms (measured (MEAS-10a)); names that
 * differ only by letter case are two columns (measured (MEAS-10c)). Malformed Raw text is CFQ-DATAPREP-010.
 * A ColumnId already used by an earlier calculated column of the chain is refused by
 * SchemaState.add, CFQ-DATAPREP-015 ("if the column ID of a calculated column matches that of an
 * existing calculated column, Quick Sight preserves the existing calculated column",
 * API_CalculatedColumn.html).
 */
import { CalculatedColumn, CreateColumnsOperation } from '../../../generated';
import { Raw } from '../../../expr';
import { ESCAPED_BRACE_HINT, maskReferencesAndLiterals, strayBraces } from '../../../expr/tokens';
import { fieldReferences, parameterRefs, refuseUnparsable, usesAggregation } from '../../expr-refs';
import { QsType } from '../../../types';
import { DataPrepForm } from '../../form';
import { StepRefusal } from '../../refusal';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';

export function applyCreateColumns(
  op: CreateColumnsOperation,
  state: SchemaState,
  ctx: StepContext,
  form: DataPrepForm,
): void {
  // A name repeated within one operation is refused before any read is resolved (measured (MEAS-10a): the service refuses a column named like
  // an existing one), so the later steps see one column per name.
  const declared = new Set<string>();
  for (const c of op.columns) {
    if (declared.has(c.columnName)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-003',
        ctx.step,
        `column '${c.columnName}' is created twice in one operation; a second column of that name is not created`,
        c.columnName,
      );
    }
    declared.add(c.columnName);
  }
  // The columns of this operation by name, and each one's position: a v2 expression may read any of them, a v3 expression one declared before it.
  const ownByName = new Map<string, CalculatedColumn>();
  const position = new Map<CalculatedColumn, number>();
  op.columns.forEach((c, i) => {
    ownByName.set(c.columnName, c);
    position.set(c, i);
  });
  const reads = new Map<CalculatedColumn, string[]>();
  for (const c of op.columns) {
    if (c.expression.trim().length === 0) {
      throw new StepRefusal(
        'CFQ-DATAPREP-010',
        ctx.step,
        `column '${c.columnName}' has a blank expression`,
        c.columnName,
      );
    }
    const expr = new Raw(c.expression);
    const braces = strayBraces(maskReferencesAndLiterals(c.expression));
    if (braces.empty.length > 0 || braces.leftover) {
      const what =
        braces.empty.length > 0
          ? `empty reference ${braces.empty.join(', ')}`
          : braces.leftover === 'escaped'
            ? `a closing brace that a backslash escapes (${ESCAPED_BRACE_HINT})`
            : `${braces.leftover} braces`;
      throw new StepRefusal(
        'CFQ-DATAPREP-010',
        ctx.step,
        `column '${c.columnName}': ${what} in ${c.expression}`,
        c.columnName,
      );
    }
    const aggregate = usesAggregation(expr);
    if (aggregate) {
      throw new StepRefusal(
        'CFQ-DATAPREP-009',
        ctx.step,
        `column '${c.columnName}' calls '${aggregate}'; a dataset column is row-level, aggregate functions belong to an analysis` +
          (form === 'v2'
            ? ' (the service accepted sum({i}) in this form, measured (MEAS-7); the rule refuses the whole category of aggregate and table-calculation calls because one function was measured)'
            : ''),
        c.columnName,
      );
    }
    const own: string[] = [];
    for (const ref of fieldReferences(expr)) {
      if (state.has(ref)) {
        continue;
      }
      const owner = ownByName.get(ref);
      if (owner !== undefined && (form === 'v2' || position.get(owner)! < position.get(c)!)) {
        own.push(ref);
        continue;
      }
      throw new StepRefusal(
        'CFQ-DATAPREP-001',
        ctx.step,
        `column '${c.columnName}' reads '${ref}', which is not in the schema at this point of the operation; available: ${state.names().join(', ')}`,
        ref,
      );
    }
    reads.set(c, own);
    for (const p of parameterRefs(expr)) {
      if (!ctx.parameters.some((d) => d.name === p)) {
        throw new StepRefusal(
          'CFQ-DATAPREP-006',
          ctx.step,
          `column '${c.columnName}' reads parameter '${p}', which the dataset does not declare`,
          c.columnName,
        );
      }
    }
    if (state.has(c.columnName)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-003',
        ctx.step,
        `column '${c.columnName}' already exists; the service refuses a calculated column named like an existing column (measured (MEAS-10))`,
        c.columnName,
      );
    }
    // Text that does not parse, or an unknown function, keeps the expression rule's own id (CFQ-EXPR-000 / 010) instead of folding into 006.
    refuseUnparsable(expr, ctx, c.columnName);
  }
  // Type each column once every column it reads is typed, then add them in the declared order.
  const types = new Map<CalculatedColumn, QsType>();
  const working = state.clone();
  const visiting = new Set<CalculatedColumn>();
  const typeOf = (c: CalculatedColumn): void => {
    if (types.has(c)) {
      return;
    }
    if (visiting.has(c)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-001',
        ctx.step,
        `column '${c.columnName}' reads itself through the other columns of this operation; a column cannot depend on its own value`,
        c.columnName,
      );
    }
    visiting.add(c);
    for (const name of reads.get(c) ?? []) {
      typeOf(ownByName.get(name)!);
    }
    visiting.delete(c);
    const qsType = ctx.inference.infer(
      new Raw(c.expression),
      working.toColumnSchemas(),
      ctx.parameters,
    );
    types.set(c, qsType);
    working.add(
      { name: c.columnName, qsType, origin: 'calculated', columnId: c.columnId },
      ctx.step,
    );
  };
  for (const c of op.columns) {
    typeOf(c);
  }
  for (const c of op.columns) {
    state.add(
      { name: c.columnName, qsType: types.get(c)!, origin: 'calculated', columnId: c.columnId },
      ctx.step,
    );
  }
}
