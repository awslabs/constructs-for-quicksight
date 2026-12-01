// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '../../constructs/resource';
import {
  SchemaViolation,
  validateDefinitionBody,
  validateRefreshScheduleMap,
  validateResourceProperties,
} from '../../generated/validators';
import { RuleFinding, RuleSeverity } from '../../types';
import { underCredentials } from '../quote';
import { IRule } from '../types';

/** Types whose `toDefinition()` is a `Definition` body; every other type's body is the request body. */
const DEFINITION_BODY_TYPES = new Set<string>([ResourceType.DASHBOARD, ResourceType.ANALYSIS]);

/**
 * The identity members the registry schema requires of a resource but the request body never carries: the CLI input and the
 * template supply them outside `toDefinition()`. A root-level "missing required member" for one of them is not a defect of the
 * body this rule judges.
 */
const IDENTITY_MEMBERS = new Set([
  'AwsAccountId',
  'AnalysisId',
  'DashboardId',
  'DataSetId',
  'DataSourceId',
  'ThemeId',
  'TopicId',
  'FolderId',
  'SpaceId',
]);

const MISSING_MEMBER = /^missing required member "([^"]+)"$/;

/** The time zone member of `ScheduleFrequency`: the API body spells it `Timezone`, the registry schema `TimeZone`. */
const API_TIME_ZONE = 'Timezone';
const SCHEMA_TIME_ZONE = 'TimeZone';
const FREQUENCY_PATH = '/Schedule/ScheduleFrequency';

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Swaps the two spellings of the time zone member, so each reads as the other under the validator and back. */
function swapTimeZone(name: string): string {
  if (name === API_TIME_ZONE) return SCHEMA_TIME_ZONE;
  if (name === SCHEMA_TIME_ZONE) return API_TIME_ZONE;
  return name;
}

/**
 * A copy of a RefreshSchedule `Schedule` with the time zone spelling swapped. `RefreshSchedule.toDefinition()` writes the API
 * spelling (`Timezone`) while the registry schema knows only `TimeZone`; swapping both ways makes the API spelling the accepted
 * one and the CloudFormation spelling an unknown member, as it is in a request body.
 */
function swappedSchedule(schedule: unknown): unknown {
  if (!isRecord(schedule) || !isRecord(schedule.ScheduleFrequency)) return schedule;
  const frequency: { [key: string]: unknown } = {};
  for (const [name, value] of Object.entries(schedule.ScheduleFrequency)) {
    frequency[swapTimeZone(name)] = value;
  }
  return { ...schedule, ScheduleFrequency: frequency };
}

/** Puts a violation found on the swapped copy back in the request body's own spelling: its path and the member it names. */
function respelled(violation: SchemaViolation): SchemaViolation {
  if (violation.path.startsWith(FREQUENCY_PATH + '/')) {
    const rest = violation.path.slice(FREQUENCY_PATH.length + 1);
    const [head, ...tail] = rest.split('/');
    const path = [FREQUENCY_PATH, swapTimeZone(head), ...tail].join('/');
    const message = violation.message.replace(
      /^unknown member "([^"]+)" on ScheduleFrequency$/,
      (_whole, name: string) => `unknown member "${swapTimeZone(name)}" on ScheduleFrequency`,
    );
    return { path, message };
  }
  return violation;
}

function refreshScheduleViolations(body: { [key: string]: unknown }): SchemaViolation[] {
  const { Schedule: schedule, ...rest } = body;
  const out = validateResourceProperties(ResourceType.REFRESH_SCHEDULE, rest);
  if (schedule !== undefined) {
    out.push(
      ...validateRefreshScheduleMap(
        swappedSchedule(schedule),
        '/Schedule',
        ResourceType.REFRESH_SCHEDULE,
      ).map(respelled),
    );
  }
  return out;
}

function violationsOf(resourceType: string, definition: unknown): SchemaViolation[] {
  if (DEFINITION_BODY_TYPES.has(resourceType)) {
    return validateDefinitionBody(resourceType, definition);
  }
  const violations =
    resourceType === ResourceType.REFRESH_SCHEDULE && isRecord(definition)
      ? refreshScheduleViolations(definition)
      : validateResourceProperties(resourceType, definition);
  return violations.filter((v) => {
    const missing = v.path === '' ? MISSING_MEMBER.exec(v.message) : null;
    return missing === null || !IDENTITY_MEMBERS.has(missing[1]);
  });
}

/**
 * The generated messages quote lengths, counts and pattern names, never a value of the definition, so a message is reported as
 * the validator wrote it. The one exception is a violation under `Credentials`, which is reported without any detail.
 */
function message(path: string, raw: string): string {
  if (underCredentials(path)) {
    return 'the value under Credentials violates the schema at this path; it is not quoted';
  }
  return raw;
}

export const CFQ_SCHEMA_001: IRule = {
  id: 'CFQ-SCHEMA-001',
  severity: RuleSeverity.ERROR,
  summary:
    'The definition satisfies the CloudFormation registry schema for its resource type (lengths, counts, enums, patterns, required members).',
  check: (ctx) =>
    violationsOf(ctx.resourceType, ctx.definition).map((v): RuleFinding => ({
      ruleId: 'CFQ-SCHEMA-001',
      severity: RuleSeverity.ERROR,
      path: v.path,
      message: message(v.path, v.message),
    })),
};
