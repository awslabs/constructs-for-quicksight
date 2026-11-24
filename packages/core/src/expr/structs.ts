// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { QsType } from '../types';
import type { Expr } from './nodes';

/**
 * A dashboard or dataset parameter as the type checker sees it: `${Name}` resolves to `qsType`;
 * a `multiValue` parameter is what `in()` accepts as its list.
 */
export interface ParameterSchema {
  readonly name: string;
  readonly qsType: QsType; // `qsType`, not `type`: `type` is a Go reserved word (JSII5018), as in ColumnSchema
  readonly multiValue?: boolean;
}

/** One (condition, value) pair of an ifelse. */
export interface IfBranch {
  readonly condition: Expr;
  readonly value: Expr;
}

/** One (match, value) pair of a switch: the literal the condition is compared with, and the result. */
export interface SwitchCase {
  readonly match: Expr;
  readonly value: Expr;
}
