// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The npm name of this package; equal to the `name` field of its package.json. */
export const PACKAGE_NAME = '@cfq/cli';

// The library surface of `@cfq/cli`; the MCP server imports from here.
// Re-export by name, with `export type` for type-only names (tsconfig.base.json sets isolatedModules).
export { runPlan, defaultPlanPath } from './commands/plan';
export type { PlanOptions } from './commands/plan';
export { runApply, applyResultPath, redactCredentials, writeApplyResult } from './commands/apply';
export type { ApplyOptions, ApplyResult, ApplyResultBody } from './commands/apply';
export { confinePath, PlanPathError } from './paths'; // also the two exports of the subpath @cfq/cli/paths, which @cfq/mcp imports instead of this barrel
export { runImport } from './commands/import';
export type { ImportOptions } from './commands/import';
export { runValidate } from './commands/validate';
export type { ValidateOptions } from './commands/validate';
export { runSynth } from './commands/synth';
export type { SynthOptions } from './commands/synth';
export { readAssembly } from './assembly/readAssembly';
export type { LoadedAssembly, LoadedResource } from './assembly/readAssembly';
export { datasetSchemasOf, knownDatasetIdentifiersOf } from './assembly/datasetSchemas';
export { describeDefinition } from './import/describeDefinition';
export { emitSource } from './import/emit';
export type { Described, ImportKind } from './import/emit';
export { decideSteps } from './plan/decide';
export type { StepInputs } from './plan/decide';
export type { Operation, Plan, PlanStep, WaitFor } from './plan/types';
export { planDigest, emitInputs } from './plan/writePlan';
export { executeStep, summarize } from './apply/execute';
export type { StepResult, StepSummary } from './apply/execute';
export { waitForStatus } from './apply/waiter';
export type { WaitOptions } from './apply/waiter';
export { describeResource, RESOURCE_STATUSES } from './aws/describe';
export type { DescribeResult, Observed, ResourceError, ResourceStatus } from './aws/describe';
export { RESOURCE_OPS } from './aws/resourceOps';
export type { ResourceOps } from './aws/resourceOps';
export { nodeIo, silentIo } from './run';
export type { Io } from './run';
export {
  ApplyResultWriteError,
  AssemblyReadError,
  CliExitError,
  ExitCode,
  PlanDigestMismatchError,
  PlanIdentityError,
} from './errors';
