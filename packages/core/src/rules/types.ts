// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { QuickSightApp } from '../constructs/app';
import type { QuickSightResource, ResourceType } from '../constructs/resource';
import { RuleSeverity } from '../types';
import type { ColumnSchema, RuleFinding, RunDefinitionOptions } from '../types';

// The rule-shaped declarations of src/types.ts, re-exported so the rule files import everything from './types'.
// `export *` of the same binding through src/types.ts and src/rules/index.ts is one symbol, so TypeScript reports no ambiguity (TS2308 fires only for two different declarations).
export { RuleSeverity };
export type { RuleFinding, RunDefinitionOptions };

export interface RuleContext {
  readonly resourceType: ResourceType;
  readonly resourceId: string;
  /** Present when run from QuickSightApp.synth(); absent from `cfq validate` and the MCP tools. */
  readonly resource?: QuickSightResource;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  readonly definition: { [key: string]: any };
  readonly schema?: ColumnSchema[];
  /**
   * Output columns of each declared dataset, keyed by DataSetIdentifier. An identifier whose schema is UNKNOWN (an external
   * dataSetArn binding, a refused DataSet, a physical table whose columns cannot be read) is LEFT OUT, never `[]`: only a
   * present key with `[]` means "known, no columns".
   */
  readonly datasetSchemas?: { [identifier: string]: ColumnSchema[] };
  /**
   * The KNOWN-IDENTIFIER set CFQ-DATASET-004 judges against: the identifiers the resource binds, whether or not a schema is
   * known for each. Synth fills it; `runDefinition` fills it from `RunDefinitionOptions.knownDatasetIdentifiers`, defaulting
   * to the keys of `datasetSchemas`; undefined, the rule reads those keys.
   */
  readonly knownDatasetIdentifiers?: string[];
  /** Absent when a detached definition is validated. */
  readonly app?: QuickSightApp;
}

export interface IRule {
  readonly id: string;
  readonly severity: RuleSeverity;
  readonly summary: string;
  check(ctx: RuleContext): RuleFinding[];
}

export interface RulePlugin {
  readonly rules: IRule[];
}
