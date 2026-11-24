// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ParameterSchema, TypeInference } from '../expr';

/** What a step rule needs besides the schema: its step id, the dataset parameters, the type inference engine. */
export interface StepContext {
  readonly step: string;
  /** The index of the step in its transform list, when the step belongs to one (the LogicalTableMap form); a join side's steps carry their join's index. */
  readonly index?: number;
  readonly parameters: ParameterSchema[];
  readonly inference: TypeInference;
}
