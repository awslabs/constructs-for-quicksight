// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { DataSet } from '../constructs/data-set';
import type { InputColumn } from '../generated';

export enum DataPrepVersion {
  V2 = 'v2',
  V3 = 'v3',
}

/**
 * The parent of a v3 chain's source table, the hand-written root struct (the generated one is `generated.ParentDataSet`, the
 * wire struct). Exactly one of `dataSet` and `dataSetArn`, which the v3 builder enforces, not this file. `dataSet` binds an
 * in-app DataSet of the same QuickSightApp: a dependsOn edge from the DataSet that holds the chain, its arn resolved at synth.
 * `dataSetArn` is an external parent's arn, used as given. `inputColumns` is the parent's column list, which the builder
 * settles when the parent is added. The DataSet import is type-only and erased at compile time, so this module has no runtime
 * import of the constructs module.
 */
export interface ParentDataSet {
  readonly dataSet?: DataSet;
  readonly dataSetArn?: string;
  readonly inputColumns?: InputColumn[];
}

/**
 * What a DataSet needs from a data-preparation chain. v2 contributes `LogicalTableMap`; v3 contributes
 * `DataPrepConfiguration` and `SemanticModelConfiguration` (CreateDataSet documents both as "Required when using the new
 * data preparation experience":
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDataSet.html).
 * Keys of the returned record are those PascalCase request member names; values are already in API JSON form.
 */
export interface IDataPrep {
  /** The one discriminator; DataSet branches on `version === DataPrepVersion.V3`. */
  readonly version: DataPrepVersion;
  /**
   * True when the chain holds a step the service runs for SPICE datasets only (v3: Append, Aggregate, Pivot, Unpivot; v2: a cast that sets SubType). A DataSet
   * with importMode DIRECT_QUERY refuses such a chain at construction.
   */
  readonly requiresSpice: boolean;
  /**
   * `mainColumns` is the physical table's column names in canonical order, which the DataSet construct passes: v2 hands them to
   * `toLogicalTableMap` as `leftColumns`, v3 takes the parameter and reads nothing from it (its Import step names the source
   * table).
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  toDataSetProperties(physicalTableId: string, mainColumns: string[]): { [key: string]: any };
}
