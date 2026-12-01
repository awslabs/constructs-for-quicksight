// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The line `generate` prints for the schema definition named like a root struct: Space's SpaceResource. */
export const SPACE_RENAME = 'renamed: definition SpaceResource is generated as SpaceResourceItem';

/** The line for the definition overrides.json names apart for ActionConnector, whose name jsii would read as a behavioral interface. */
export const ACTION_CONNECTOR_RENAME =
  'renamed: definition IAMConnectionMetadata of ActionConnector is generated as IamConnectionMetadata';

/** The line for the definition overrides.json names apart for TopicV2, whose required list differs from the shared one. */
export const TOPIC_V2_RENAME =
  'renamed: definition DataSetReference of TopicV2 is generated as TopicV2DataSetReference';

/**
 * The lines the committed schemas print after the counts of the model: the schema definition named like a root struct, then the two
 * definitions overrides.json names apart for one resource, in the order the loader lists them.
 */
export const COMMITTED_RENAMES: readonly string[] = [
  SPACE_RENAME,
  ACTION_CONNECTOR_RENAME,
  TOPIC_V2_RENAME,
];
