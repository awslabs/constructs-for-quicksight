// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The npm name; every plain package of the repository exports one. */
export const PACKAGE_NAME = '@cfq/widgets';

/**
 * Maximum length of CustomContentConfiguration.ContentUrl: "Length Constraints: Minimum length of 1.
 * Maximum length of 2048."
 */
export const CONTENT_URL_MAX = 2048;

/**
 * A lineage URL whose margin under CONTENT_URL_MAX is below this is reported as tight by
 * SwimlanePayload.budget(). 256 is one eighth of the limit and wider than the 224-character gap
 * between an assigned CloudFront domain (29 characters) and the longest DNS name (253), so a
 * payload a custom domain could push over the limit is already flagged under the assigned domain.
 */
export const MARGIN_WARNING_THRESHOLD = 256;

/**
 * The caps the lineage viewer page applies before it draws. The page carries the same numbers as
 * literals in its inline script (a test pins the two against each other): a payload over a cap is
 * shown as not a lineage payload, and an inflated text over `maxJson` characters is refused as too
 * large. A 2041-character fragment can inflate to about 1.6 MB, so the count caps, not the text
 * cap alone, bound the number of elements the page creates.
 */
export const LINEAGE_LIMITS = {
  /** Characters of inflated JSON. */
  maxJson: 262144,
  maxLanes: 256,
  maxStepsPerLane: 64,
  /** Steps over all lanes. */
  maxSteps: 4096,
  maxDashboards: 64,
  maxTopics: 256,
  maxTopicDatasets: 256,
} as const;
