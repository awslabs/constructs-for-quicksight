// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * AppendStep: "combines rows from two data sources by stacking them vertically (union operation)".
 * Alias; AppendedColumns 0-2048 of {ColumnName, NewColumnId}; FirstSource; SecondSource.
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_AppendOperation.html
 * What appending a one-row aggregate does to the row count is answered by measured (MEAS-8).
 */
import { AppendOperation, AppendedColumn, TransformStep } from '../../../generated';
import { assertAlias, assertIdShape, copyOf, shape } from '../../ids';
import { StepRefusal } from '../../refusal';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class AppendStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.APPEND;
  public readonly spec: AppendOperation;

  public constructor(
    public readonly id: string,
    source: string,
    public readonly second: string,
    appendedColumns: AppendedColumn[],
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    this.source = source;
    assertIdShape(source, 'FirstSource.TransformOperationId', id);
    assertIdShape(second, 'SecondSource.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    const copied = shape(appendedColumns, id);
    if (copied.length > 2048) {
      throw new StepRefusal('CFQ-DATAPREP-005', id, 'AppendedColumns holds at most 2048 items');
    }
    const ids = new Set<string>();
    for (const c of copied) {
      // ColumnName is required by the wire struct; a null or missing one is dropped by the shape, so check it here.
      if (typeof c.columnName !== 'string') {
        throw new StepRefusal('CFQ-DATAPREP-005', id, 'AppendedColumn.ColumnName is required');
      }
      assertIdShape(c.newColumnId, 'NewColumnId', id);
      if (ids.has(c.newColumnId)) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `NewColumnId '${c.newColumnId}' is used twice`,
        );
      }
      ids.add(c.newColumnId);
    }
    this.spec = {
      alias,
      firstSource: { transformOperationId: source },
      secondSource: { transformOperationId: second },
      appendedColumns: copied,
    };
  }

  public toTransformStep(): TransformStep {
    return { appendStep: copyOf(this.spec) };
  }
}
