// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { ResourceOps } from '../aws/resourceOps';

export type OpSuffix = ResourceOps['opSuffix'];
export type WaitFor = 'CREATION_SUCCESSFUL' | 'UPDATE_SUCCESSFUL' | null;
// The names the RESOURCE_OPS rows declare. Every grant is `update-<opSuffix>-permissions` except TopicV2's, which carries the AWS
// CLI's own spelling, and a refresh schedule has none. Only a Space has a resources step.
export type Operation =
  | `create-${OpSuffix}`
  | `update-${OpSuffix}`
  | 'update-dashboard-published-version'
  | `update-${Exclude<OpSuffix, 'topic-v2' | 'refresh-schedule'>}-permissions`
  | 'update-topic-permissions-v2'
  | 'update-space-resources';

export interface PlanStep {
  readonly constructPath: string;
  readonly operation: Operation;
  /** The full request body, inlined with every placeholder resolved; null for the publish step, whose VersionNumber comes from the preceding step's result. */
  readonly input: object | null;
  readonly waitFor: WaitFor;
}

export interface Plan {
  /** The literal 1: the cli is a plain package (core's Manifest.version is `number` for jsii). */
  readonly version: 1;
  readonly account: string;
  readonly region: string;
  /** Absolute path of the assembly the plan was made from, for the record only. */
  readonly assembly: string;
  readonly steps: PlanStep[];
  /** sha256 (lowercase hex) of the RFC 8785 canonical JSON of this object without `digest`; `cfq apply` and the MCP apply refuse a mismatch. */
  readonly digest: string;
}
