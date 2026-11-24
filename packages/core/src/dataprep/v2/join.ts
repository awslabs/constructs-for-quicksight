// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { TableSchema } from '../../types';
import type { DataPrepV2 } from './dataprep-v2';

/**
 * The join types JoinInstruction accepts (API_JoinInstruction.html); an enum, not a literal union (jsii). The generated
 * `JoinType` is reachable as `generated.JoinType`; the two enums spell the same four members.
 */
export enum JoinType {
  INNER = 'INNER',
  OUTER = 'OUTER',
  LEFT = 'LEFT',
  RIGHT = 'RIGHT',
}

/** One `{left} = {right}` pair of a join's ON clause. */
export interface JoinCondition {
  readonly left: string;
  readonly right: string;
}

/** The right side of a v2 join: a physical table id, its schema, and the transforms applied to it before the join. */
export interface DataPrepV2JoinSide {
  readonly physicalTableId: string;
  readonly table: TableSchema;
  readonly prep?: DataPrepV2;
  /**
   * The names, in the order the lowering renamed them, of the right side's columns that collide with the left (`units`, not
   * `units__join_0`). Set by `DataPrepV2.fromJson` and consumed by the lowering when `table` has no columns, so a chain read back
   * from a LogicalTableMap lowers again to the same OnClause and rename operations. The names go through the same derivation a
   * right side with columns uses, with the index the join has in the chain being lowered, so every target is
   * `<name>__join_<i>` for that index and a target already on either side is refused; a join read back at one index and
   * re-cut at another is lowered, and simulated, with the new index. A struct member rather than a hidden side table, so it
   * survives copying the record, `DataPrepV2.fromSteps` and a by-value language binding.
   * When `table` has columns the renames are derived from them and this member is not read; when both are absent the
   * lowering refuses an ON column that is also on the left, because it cannot tell which right columns collide. An empty list
   * states that nothing collides.
   */
  readonly collisionRenames?: string[];
}

/** The builder's own join record: `toLogicalTableMap` emits the generated `JoinInstruction` from it. `joinType`, not `type` (a Go reserved word, JSII5018). */
export interface DataPrepV2Join {
  readonly right: DataPrepV2JoinSide;
  readonly joinType: JoinType;
  readonly on: JoinCondition[];
}
