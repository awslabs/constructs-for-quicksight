// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * JoinStep: Alias, LeftOperand and RightOperand (TransformOperationSource), OnClause 1-512,
 * Type INNER | OUTER | LEFT | RIGHT, optional Left/RightOperandProperties.OutputColumnNameOverrides
 * (1-2048 of {SourceColumnName, OutputColumnName}).
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_JoinOperation.html
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_JoinOperandProperties.html
 */
import {
  JoinOperation,
  JoinOperationType,
  OutputColumnNameOverride,
  TransformStep,
} from '../../../generated';
import { assertAlias, assertIdShape, copyOf, shape } from '../../ids';
import { StepRefusal } from '../../refusal';
import { JOIN_TYPES, assertJoinColumnName } from '../../v2/builder';
import { JoinCondition, JoinType } from '../../v2/join';
import { ON_CLAUSE_MAX, renderOnClause } from '../../v2/logical-table-map';
import { DataPrepV3StepKind, IDataPrepV3Step } from '../step';

export class JoinStep implements IDataPrepV3Step {
  public readonly source?: string;
  public readonly kind = DataPrepV3StepKind.JOIN;
  public readonly spec: JoinOperation;
  public readonly on: JoinCondition[];

  public constructor(
    public readonly id: string,
    source: string,
    public readonly right: string,
    joinType: JoinType,
    on: JoinCondition[],
    leftOverrides?: OutputColumnNameOverride[],
    rightOverrides?: OutputColumnNameOverride[],
    alias: string = id,
  ) {
    assertIdShape(id, 'step id', id);
    const conditions = on.map((c) => ({ ...c }));
    this.on = conditions;
    const leftCopy = leftOverrides === undefined ? undefined : shape(leftOverrides, id);
    const rightCopy = rightOverrides === undefined ? undefined : shape(rightOverrides, id);
    this.source = source;
    assertIdShape(source, 'LeftOperand.TransformOperationId', id);
    assertIdShape(right, 'RightOperand.TransformOperationId', id);
    assertAlias(alias, 'Alias', id);
    if (!JOIN_TYPES.has(joinType)) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        id,
        `join Type '${joinType}' is not one of INNER, OUTER, LEFT, RIGHT`,
      );
    }
    if (conditions.length < 1) {
      throw new StepRefusal('CFQ-DATAPREP-005', id, 'a join needs at least one ON condition');
    }
    for (const c of conditions) {
      assertJoinColumnName(c.left, 'left join column', id);
      assertJoinColumnName(c.right, 'right join column', id);
    }
    const onClause = renderOnClause(conditions, {});
    if (onClause.length > ON_CLAUSE_MAX) {
      throw new StepRefusal(
        'CFQ-DATAPREP-005',
        id,
        `OnClause renders to ${onClause.length} characters; the limit is ${ON_CLAUSE_MAX}`,
      );
    }
    for (const list of [leftCopy, rightCopy]) {
      if (list !== undefined && (list.length < 1 || list.length > 2048)) {
        throw new StepRefusal(
          'CFQ-DATAPREP-005',
          id,
          'OutputColumnNameOverrides holds 1-2048 items',
        );
      }
      // OutputColumnName is required by the wire struct; a null or missing one is dropped by the shape.
      for (const o of list ?? []) {
        if (typeof o.outputColumnName !== 'string') {
          throw new StepRefusal(
            'CFQ-DATAPREP-005',
            id,
            'OutputColumnNameOverride.OutputColumnName is required',
          );
        }
      }
    }
    this.spec = {
      alias,
      leftOperand: { transformOperationId: source },
      rightOperand: { transformOperationId: right },
      typeProp: JoinOperationType[joinType as keyof typeof JoinOperationType],
      onClause,
      ...(leftCopy ? { leftOperandProperties: { outputColumnNameOverrides: leftCopy } } : {}),
      ...(rightCopy ? { rightOperandProperties: { outputColumnNameOverrides: rightCopy } } : {}),
    };
  }

  public toTransformStep(): TransformStep {
    return { joinStep: copyOf(this.spec) };
  }
}
