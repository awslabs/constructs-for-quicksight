// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * CastColumnTypesStep: Alias, Source, CastColumnTypeOperations 0-2048, each a CastColumnTypeOperation
 * (NewColumnType STRING | INTEGER | DECIMAL | DATETIME, Format max 32, SubType FLOAT | FIXED).
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CastColumnTypesOperation.html
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CastColumnTypeOperation.html
 */
import {
  CastColumnTypeOperation,
  CastColumnTypesOperation,
  TransformStep,
} from '../../../generated';
import { QsType } from '../../../types';
import { assertAlias, assertIdShape, copyOf, shape } from '../../ids';
import { StepRefusal } from '../../refusal';
import { CAST_FORMAT_MAX, CAST_TARGETS, assertColumnNameShape } from '../../v2/builder';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class CastColumnTypesStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.CAST_COLUMN_TYPES;
  public readonly spec: CastColumnTypesOperation;

  public constructor(
    public readonly id: string,
    source: string,
    casts: CastColumnTypeOperation[],
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    this.source = source;
    assertIdShape(source, 'Source.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    const copied = shape(casts, id);
    if (copied.length > 2048) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        id,
        'CastColumnTypeOperations holds at most 2048 items',
      );
    }
    for (const c of copied) {
      assertColumnNameShape(c.columnName, 'ColumnName', id);
      if (!CAST_TARGETS.has(QsType[c.newColumnType as keyof typeof QsType])) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `NewColumnType '${c.newColumnType}' is not one of STRING, INTEGER, DECIMAL, DATETIME`,
          c.columnName,
        );
      }
      if (c.format !== undefined && (c.format.length < 1 || c.format.length > CAST_FORMAT_MAX)) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `Format must be 1-${CAST_FORMAT_MAX} characters`,
          c.columnName,
        );
      }
      if (c.subType !== undefined && !['FLOAT', 'FIXED'].includes(String(c.subType))) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          `SubType '${c.subType}' is not FLOAT or FIXED`,
          c.columnName,
        );
      }
    }
    this.spec = {
      alias,
      source: { transformOperationId: source },
      castColumnTypeOperations: copied,
    };
  }

  public toTransformStep(): TransformStep {
    return { castColumnTypesStep: copyOf(this.spec) };
  }
}
