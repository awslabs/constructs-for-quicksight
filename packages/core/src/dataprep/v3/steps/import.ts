// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * ImportTableStep: "A transform step that brings data from a source table." Alias 1-64;
 * Source.SourceTableId 1-64 [0-9a-zA-Z-]; optional ColumnIdMappings 1-2048.
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ImportTableOperation.html
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ImportTableOperationSource.html
 */
import { ImportTableOperation, TransformStep } from '../../../generated';
import { assertAlias, assertIdShape, copyOf } from '../../ids';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class ImportStep implements IDataPrepV3Step {
  public readonly kind = DataPrepV3StepKind.IMPORT;
  public readonly source?: string = undefined;
  public readonly spec: ImportTableOperation;

  public constructor(
    public readonly id: string,
    sourceTableId: string,
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    assertIdShape(sourceTableId, 'SourceTableId', id);
    assertAlias(alias, 'Alias', id);
    this.spec = { alias, source: { sourceTableId } };
  }

  public get sourceTableId(): string {
    return this.spec.source.sourceTableId;
  }

  public toTransformStep(): TransformStep {
    return { importTableStep: copyOf(this.spec) };
  }
}
