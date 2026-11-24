// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * CreateColumnsStep: the CreateColumnsOperation struct with Alias and Source required in a step;
 * Columns 0-256 CalculatedColumn (ColumnId 1-64, ColumnName 1-128, Expression 1-250000).
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateColumnsOperation.html
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CalculatedColumn.html
 */
import { CreateColumnsOperation, TransformStep } from '../../../generated';
import { assertAlias, assertIdShape, copyOf, derivedColumnId } from '../../ids';
import { StepRefusal } from '../../refusal';
import {
  CREATE_COLUMNS_MAX,
  CalculatedColumnInput,
  EXPRESSION_MAX,
  assertColumnNameShape,
} from '../../v2/builder';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class CreateColumnsStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.CREATE_COLUMNS;
  public readonly spec: CreateColumnsOperation;

  public constructor(
    public readonly id: string,
    source: string,
    columns: CalculatedColumnInput[],
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    this.source = source;
    assertIdShape(source, 'Source.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    if (columns.length > CREATE_COLUMNS_MAX) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        id,
        `Columns holds at most ${CREATE_COLUMNS_MAX} calculated columns`,
      );
    }
    /** ColumnId -> the column that took it, and whether its id was derived from its name. */
    const ids = new Map<string, { name: string; derived: boolean }>();
    const names = new Set<string>();
    const built = columns.map((c) => {
      assertColumnNameShape(c.name, 'ColumnName', id);
      const derived = c.id === undefined;
      const columnId = c.id ?? derivedColumnId(c.name);
      assertIdShape(columnId, 'ColumnId', id);
      const holder = ids.get(columnId);
      // A repeated name is refused here as well as by the simulator's CFQ-DATAPREP-003 (measured (MEAS-10a): the service refuses
      // two output columns of one name); the v2 builder holds the same check. A collision between two different
      // names that involves a derived id names both columns, so the user sees the two names behind an id they never wrote; a
      // repeated name, or two explicit ids that collide, keep the shape message below.
      if (holder !== undefined) {
        if (holder.name !== c.name && (holder.derived || derived)) {
          throw new StepRefusal(
            'CFQ-DATAPREP-005',
            id,
            `calculated columns '${holder.name}' and '${c.name}' share the ColumnId '${columnId}' derived from a name; pass id explicitly on one of them`,
            c.name,
          );
        }
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `column '${c.name}' or id '${columnId}' appears twice in one step`,
          c.name,
        );
      }
      if (names.has(c.name)) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `column '${c.name}' or id '${columnId}' appears twice in one step`,
          c.name,
        );
      }
      names.add(c.name);
      ids.set(columnId, { name: c.name, derived });
      const expression = c.expr.render();
      if (expression.length < 1 || expression.length > EXPRESSION_MAX) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `Expression of '${c.name}' must be 1-${EXPRESSION_MAX} characters`,
          c.name,
        );
      }
      return { columnName: c.name, columnId, expression };
    });
    this.spec = { alias, source: { transformOperationId: source }, columns: built };
  }

  public toTransformStep(): TransformStep {
    return { createColumnsStep: copyOf(this.spec) };
  }
}
