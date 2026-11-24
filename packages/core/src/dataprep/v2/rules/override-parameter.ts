// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * OverrideDatasetParameterOperation changes a parent dataset's parameter defaults or name and
 * touches no column (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_OverrideDatasetParameterOperation.html).
 * The simulator sees no parent, so it checks nothing beyond the shape the builder enforced.
 */
import { OverrideDatasetParameterOperation } from '../../../generated';
import { SchemaState } from '../../schema-state';
import { StepContext } from '../../step-context';

export function applyOverrideParameter(
  _op: OverrideDatasetParameterOperation,
  _state: SchemaState,
  _ctx: StepContext,
): void {
  // Schema unchanged by definition.
}
