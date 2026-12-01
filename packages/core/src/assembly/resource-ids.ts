// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The one rule that refuses two resources which write one AWS resource, for the two routes that must hold it: `synthesize`
 * (`QuickSightApp.synth()` and `cfq synth`) and `QuickSightStack`, which never calls `synth()`. Both pass their resources in
 * dependency order to `duplicateResourceIdText` and refuse with what it returns, the stack under its own construct path, so the
 * two routes name a pair in one order and in one text.
 *
 * A leaf of `@cfq/core/assembly`: it imports nothing, so a process that loads that entry point first and alone never runs the
 * construct graph, and it reads a resource by shape (`ResourceIdentity`) and not by class. The type names below are the values of
 * `ResourceType`; the tests that build the real constructs pin them.
 */

/** What the rule reads of a resource; every `QuickSightResource` has all of it. */
export interface ResourceIdentity {
  /** A value of `ResourceType`. */
  readonly resourceType: string;
  readonly resourceId: string;
  readonly node: { readonly path: string };
  /** Read for a `RefreshSchedule` only: the `DataSetId` it renders is the data set the request names. */
  toCloudFormation(): { readonly properties: { readonly [key: string]: unknown } };
}

const TOPIC = 'Topic';
const TOPIC_V2 = 'TopicV2';
const REFRESH_SCHEDULE = 'RefreshSchedule';

/**
 * What a resource claims. `key` is equal for two resources exactly when they write one AWS resource, and it is built as JSON so
 * that no id, whatever characters it holds, can read as part of another. `dataSetId` is the data set a refresh schedule belongs
 * to, for the message.
 */
function claimOf(r: ResourceIdentity): { readonly key: string; readonly dataSetId?: string } {
  if (r.resourceType === REFRESH_SCHEDULE) {
    // A schedule is scoped to its data set: the Service Authorization Reference gives the resource type's arn as
    // `dataset/${DatasetId}/refresh-schedule/${ResourceId}`, and the registry schema's primaryIdentifier is AwsAccountId,
    // DataSetId and Schedule/ScheduleId, so one ScheduleId on two data sets is two schedules. The class's `arn` getter throws (it
    // derives none), so the key is not an arn: it is the scope and the id, with the DataSetId read the way the request is written,
    // rendered, whether the schedule is bound through `dataSet:` or names a bare id. A rendering with no text there (nothing a
    // `RefreshSchedule` produces) is left unscoped.
    const rendered = r.toCloudFormation().properties.DataSetId;
    const dataSetId = typeof rendered === 'string' ? rendered : undefined;
    return { key: JSON.stringify([REFRESH_SCHEDULE, dataSetId, r.resourceId]), dataSetId };
  }
  // A Topic and a TopicV2 write one arn, `topic/<TopicId>` (both arn kinds are `topic`), so they share a key space: the same id on
  // both is two requests for one topic, and the second create would fail with an already-exists error after the first had changed
  // AWS. Every other type has an arn kind of its own, so its type is its key space.
  const space = r.resourceType === TOPIC_V2 ? TOPIC : r.resourceType;
  return { key: JSON.stringify([space, r.resourceId]) };
}

/**
 * The refusal text for the first resource, in the order given, that writes the AWS resource an earlier one writes, or `undefined`
 * when there is none. The text names the id and both construct paths, earlier first:
 *
 * - `resourceId "x" is used by two Folder resources: A, B` for two of one type;
 * - `resourceId "x" is used by a Topic and a TopicV2, which write one arn: A, B` for the two kinds of topic;
 * - `resourceId "daily" is used by two RefreshSchedule resources on data set "sales": A, B` for two schedules of one data set.
 *
 * Two refresh schedules with one `resourceId` on different data sets are two resources and are not named.
 */
export function duplicateResourceIdText(
  resources: readonly ResourceIdentity[],
): string | undefined {
  const seen = new Map<string, ResourceIdentity>();
  for (const r of resources) {
    const { key, dataSetId } = claimOf(r);
    const prior = seen.get(key);
    if (prior === undefined) {
      seen.set(key, r);
      continue;
    }
    const paths = `${prior.node.path}, ${r.node.path}`;
    if (prior.resourceType !== r.resourceType) {
      return `resourceId "${r.resourceId}" is used by a ${prior.resourceType} and a ${r.resourceType}, which write one arn: ${paths}`;
    }
    const scope = dataSetId === undefined ? '' : ` on data set "${dataSetId}"`;
    return `resourceId "${r.resourceId}" is used by two ${r.resourceType} resources${scope}: ${paths}`;
  }
  return undefined;
}
