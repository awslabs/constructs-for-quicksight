// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * UnpivotStep: Alias, Source, ColumnsToUnpivot 0-100 of {ColumnName, NewValue}, UnpivotedLabelColumnId/Name,
 * UnpivotedValueColumnId/Name. https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UnpivotOperation.html
 * The value column's type when the unpivoted columns differ in type has no public text; the
 * simulator refuses this step until a measurement record exists.
 */
import { ColumnToUnpivot, TransformStep, UnpivotOperation } from '../../../generated';
import { assertAlias, assertIdShape, copyOf, derivedColumnId, shape } from '../../ids';
import { StepRefusal } from '../../refusal';
import { assertColumnNameShape } from '../../v2/builder';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class UnpivotStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.UNPIVOT;
  public readonly spec: UnpivotOperation;

  public constructor(
    public readonly id: string,
    source: string,
    columns: ColumnToUnpivot[],
    labelColumn: string,
    valueColumn: string,
    alias: string = id,
    labelColumnId?: string,
    valueColumnId?: string,
  ) {
    assertIdShape(id, 'step id', id);
    this.source = source;
    assertIdShape(source, 'Source.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    const copied = shape(columns, id);
    if (copied.length > 100) {
      throw new StepRefusal('CFQ-DATAPREP-005', id, 'ColumnsToUnpivot holds at most 100 items');
    }
    for (const c of copied) {
      // The wire struct leaves ColumnName optional; an entry without one names nothing to unpivot.
      if (c.columnName === undefined) {
        throw new StepRefusal('CFQ-DATAPREP-005', id, 'ColumnsToUnpivot entry needs a ColumnName');
      }
      assertColumnNameShape(c.columnName, 'ColumnName', id);
    }
    assertColumnNameShape(labelColumn, 'UnpivotedLabelColumnName', id);
    assertColumnNameShape(valueColumn, 'UnpivotedValueColumnName', id);
    // An explicit id is kept as written, which is how a recipe replays the ids it was deployed with; without one the id is
    // derived from the name.
    const labelId = labelColumnId ?? derivedColumnId(labelColumn);
    const valueId = valueColumnId ?? derivedColumnId(valueColumn);
    assertIdShape(labelId, 'UnpivotedLabelColumnId', id);
    assertIdShape(valueId, 'UnpivotedValueColumnId', id);
    this.spec = {
      alias,
      source: { transformOperationId: source },
      columnsToUnpivot: copied,
      // Derived like every other column id when none is given: sanitizing alone is lossy ('Gross €' and 'Gross $' both give 'Gross--').
      unpivotedLabelColumnId: labelId,
      unpivotedLabelColumnName: labelColumn,
      unpivotedValueColumnId: valueId,
      unpivotedValueColumnName: valueColumn,
    };
  }

  public toTransformStep(): TransformStep {
    return { unpivotStep: copyOf(this.spec) };
  }
}
