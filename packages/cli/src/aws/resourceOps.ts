// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '@cfq/core';

export type OpSuffix =
  | 'data-source'
  | 'data-set'
  | 'analysis'
  | 'dashboard'
  | 'theme'
  | 'topic'
  | 'folder'
  | 'refresh-schedule';

/**
 * One entry per resource type: the operation names plan.json carries (`create`, `update`,
 * `permissions?`) plus what the API tracks.
 */
export interface ResourceOps {
  /** `create-<opSuffix>`: the operation name in plan.json, also `aws quicksight create-<opSuffix>`. */
  readonly create: string;
  /** `update-<opSuffix>`. */
  readonly update: string;
  /** `update-<opSuffix>-permissions` when `Update<Type>Permissions` exists; absent for refresh schedules. */
  readonly permissions?: string;
  readonly opSuffix: OpSuffix;
  /** Request member that carries the id (`DashboardId`); a refresh schedule's id sits inside `Schedule`. */
  readonly idMember: string;
  /** Whether a describe call reports a lifecycle status worth waiting on. */
  readonly tracksStatus: boolean;
  /** Whether an update creates a new version (dashboards and themes). */
  readonly versioned: boolean;
  /** Whether the Create* request accepts `Permissions`. False for Topic (CreateTopic accepts no Permissions). */
  readonly createAcceptsPermissions: boolean;
}

interface RowFlags {
  readonly permissions: boolean;
  readonly tracksStatus: boolean;
  readonly versioned: boolean;
  readonly createAcceptsPermissions?: boolean;
}

function row(opSuffix: OpSuffix, idMember: string, f: RowFlags): ResourceOps {
  return {
    create: `create-${opSuffix}`,
    update: `update-${opSuffix}`,
    ...(f.permissions ? { permissions: `update-${opSuffix}-permissions` } : {}),
    opSuffix,
    idMember,
    tracksStatus: f.tracksStatus,
    versioned: f.versioned,
    createAcceptsPermissions: f.createAcceptsPermissions ?? f.permissions,
  };
}

export const RESOURCE_OPS: Record<ResourceType, ResourceOps> = {
  [ResourceType.DATA_SOURCE]: row('data-source', 'DataSourceId', {
    permissions: true,
    tracksStatus: true,
    versioned: false,
  }),
  [ResourceType.DATA_SET]: row('data-set', 'DataSetId', {
    permissions: true,
    tracksStatus: false,
    versioned: false,
  }),
  [ResourceType.ANALYSIS]: row('analysis', 'AnalysisId', {
    permissions: true,
    tracksStatus: true,
    versioned: false,
  }),
  [ResourceType.DASHBOARD]: row('dashboard', 'DashboardId', {
    permissions: true,
    tracksStatus: true,
    versioned: true,
  }),
  [ResourceType.THEME]: row('theme', 'ThemeId', {
    permissions: true,
    tracksStatus: true,
    versioned: true,
  }),
  [ResourceType.TOPIC]: row('topic', 'TopicId', {
    permissions: true,
    tracksStatus: false,
    versioned: false,
    createAcceptsPermissions: false,
  }),
  [ResourceType.FOLDER]: row('folder', 'FolderId', {
    permissions: true,
    tracksStatus: false,
    versioned: false,
  }),
  [ResourceType.REFRESH_SCHEDULE]: row('refresh-schedule', 'ScheduleId', {
    permissions: false,
    tracksStatus: false,
    versioned: false,
  }),
};
