// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { TransformStep } from '../../generated';

/**
 * The eleven TransformStep members (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_TransformStep.html), an
 * enum rather than a literal union (jsii). The values are the member names without the `Step` suffix.
 */
export enum DataPrepV3StepKind {
  IMPORT = 'Import',
  JOIN = 'Join',
  APPEND = 'Append',
  CAST_COLUMN_TYPES = 'CastColumnTypes',
  RENAME_COLUMNS = 'RenameColumns',
  CREATE_COLUMNS = 'CreateColumns',
  FILTERS = 'Filters',
  AGGREGATE = 'Aggregate',
  PROJECT = 'Project',
  PIVOT = 'Pivot',
  UNPIVOT = 'Unpivot',
}

/**
 * One step of a v3 chain. The eleven step classes implement it, and each keeps its generated operation struct in a public
 * `spec` member. `I`-prefixed because it carries a method (jsii's behavioral-interface rule).
 */
export interface IDataPrepV3Step {
  readonly id: string;
  readonly kind: DataPrepV3StepKind;
  /** The step this one reads (Join: the left operand; Append: the first source). Imports have none. */
  readonly source?: string;
  /** The generated TransformStep with exactly one member set. */
  toTransformStep(): TransformStep;
}

/** `step-<n>-<kind in kebab case>`. */
export function defaultStepId(n: number, kind: DataPrepV3StepKind): string {
  return `step-${n}-${kind.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}`;
}
