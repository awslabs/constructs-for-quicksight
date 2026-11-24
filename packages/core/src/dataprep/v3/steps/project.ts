// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * ProjectStep: ProjectedColumns 0-2048; "Operations that come after a projection can only refer to
 * projected columns." https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ProjectOperation.html
 */
import { ProjectOperation, TransformStep } from '../../../generated';
import { assertAlias, assertIdShape, copyOf } from '../../ids';
import { StepRefusal } from '../../refusal';
import { PROJECTED_COLUMNS_MAX, assertColumnNameShape } from '../../v2/builder';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class ProjectStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.PROJECT;
  public readonly spec: ProjectOperation;

  public constructor(
    public readonly id: string,
    source: string,
    columns: string[],
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    this.source = source;
    assertIdShape(source, 'Source.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    if (columns.length > PROJECTED_COLUMNS_MAX) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        id,
        `ProjectedColumns holds at most ${PROJECTED_COLUMNS_MAX} names`,
      );
    }
    const seen = new Set<string>();
    for (const c of columns) {
      assertColumnNameShape(c, 'projected column', id);
      if (seen.has(c)) {
        throw new StepRefusal('CFQ-DATAPREP-005', id, `projected column '${c}' is listed twice`, c);
      }
      seen.add(c);
    }
    this.spec = { alias, source: { transformOperationId: source }, projectedColumns: [...columns] };
  }

  public toTransformStep(): TransformStep {
    return { projectStep: copyOf(this.spec) };
  }
}
