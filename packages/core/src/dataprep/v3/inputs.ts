// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  Aggregation,
  AppendedColumn,
  CastColumnTypeOperation,
  ColumnToUnpivot,
  FilterOperation,
  OutputColumnNameOverride,
  PivotConfiguration,
  RenameColumnOperation,
  ValueColumnConfiguration,
} from '../../generated';
import type { CalculatedColumnInput } from '../v2/builder';
import type { JoinCondition, JoinType } from '../v2/join';

// The root struct lives in dataprep/contract.ts; the v3 builder takes it and declares no second one.
export type { ParentDataSet } from '../contract';

/**
 * The members every step input shares. `id` defaults to `step-<n>-<kind>`, `alias` to the step id, and for the ten
 * non-import steps `source` defaults to the previous step, so a linear chain can name no id at all.
 */
export interface StepOptions {
  readonly id?: string;
  readonly alias?: string;
  readonly source?: string;
}

/** An import reads a source table, so `source` has no meaning for it and `importStep` refuses one. */
export interface ImportStepInput extends StepOptions {
  readonly sourceTableId: string;
}

export interface JoinStepInput extends StepOptions {
  readonly right: string;
  readonly joinType: JoinType;
  readonly on: JoinCondition[];
  readonly leftOverrides?: OutputColumnNameOverride[];
  readonly rightOverrides?: OutputColumnNameOverride[];
}

export interface AppendStepInput extends StepOptions {
  readonly second: string;
  readonly appendedColumns: AppendedColumn[];
}

export interface CastColumnTypesStepInput extends StepOptions {
  readonly casts: CastColumnTypeOperation[];
}

export interface RenameColumnsStepInput extends StepOptions {
  readonly renames: RenameColumnOperation[];
}

export interface CreateColumnsStepInput extends StepOptions {
  readonly columns: CalculatedColumnInput[];
}

export interface FiltersStepInput extends StepOptions {
  readonly filters: FilterOperation[];
}

export interface AggregateStepInput extends StepOptions {
  readonly groupBy: string[];
  readonly aggregations: Aggregation[];
}

export interface ProjectStepInput extends StepOptions {
  readonly columns: string[];
}

export interface PivotStepInput extends StepOptions {
  readonly groupBy: string[];
  readonly pivot: PivotConfiguration;
  readonly value: ValueColumnConfiguration;
}

export interface UnpivotStepInput extends StepOptions {
  readonly columns: ColumnToUnpivot[];
  readonly labelColumn: string;
  readonly valueColumn: string;
  /** UnpivotedLabelColumnId; derived from `labelColumn` when omitted. */
  readonly labelColumnId?: string;
  /** UnpivotedValueColumnId; derived from `valueColumn` when omitted. */
  readonly valueColumnId?: string;
}
