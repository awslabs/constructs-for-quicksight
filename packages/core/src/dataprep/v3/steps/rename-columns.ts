// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * RenameColumnsStep: Alias, Source, RenameColumnOperations 0-2048 of {ColumnName, NewColumnName} (1-128 each).
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_RenameColumnsOperation.html
 */
import { RenameColumnOperation, RenameColumnsOperation, TransformStep } from '../../../generated';
import { assertAlias, assertIdShape, copyOf, shape } from '../../ids';
import { StepRefusal } from '../../refusal';
import { assertColumnNameShape } from '../../v2/builder';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class RenameColumnsStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.RENAME_COLUMNS;
  public readonly spec: RenameColumnsOperation;

  public constructor(
    public readonly id: string,
    source: string,
    renames: RenameColumnOperation[],
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    this.source = source;
    assertIdShape(source, 'Source.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    const copied = shape(renames, id);
    if (copied.length > 2048) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        id,
        'RenameColumnOperations holds at most 2048 items',
      );
    }
    for (const r of copied) {
      assertColumnNameShape(r.columnName, 'ColumnName', id);
      assertColumnNameShape(r.newColumnName, 'NewColumnName', id);
    }
    this.spec = {
      alias,
      source: { transformOperationId: source },
      renameColumnOperations: copied,
    };
  }

  public toTransformStep(): TransformStep {
    return { renameColumnsStep: copyOf(this.spec) };
  }
}
