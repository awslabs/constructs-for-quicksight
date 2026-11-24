// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_CONTROLS_001 } from './controls/CFQ-CONTROLS-001';
import { CFQ_CONTROLS_002 } from './controls/CFQ-CONTROLS-002';
import { CFQ_DATASET_001 } from './dataset/CFQ-DATASET-001';
import { CFQ_DATASET_002 } from './dataset/CFQ-DATASET-002';
import { CFQ_DATASET_003 } from './dataset/CFQ-DATASET-003';
import { CFQ_DATASET_004 } from './dataset/CFQ-DATASET-004';
import { CFQ_DATASET_005 } from './dataset/CFQ-DATASET-005';
import { CFQ_DATASET_006 } from './dataset/CFQ-DATASET-006';
import { CFQ_DATASET_007 } from './dataset/CFQ-DATASET-007';
import { CFQ_DATASET_008 } from './dataset/CFQ-DATASET-008';
import { CFQ_EXPR_020 } from './expr/CFQ-EXPR-020';
import { CFQ_EXPR_021 } from './expr/CFQ-EXPR-021';
import { CFQ_FORMAT_001 } from './format/CFQ-FORMAT-001';
import { CFQ_FORMAT_002 } from './format/CFQ-FORMAT-002';
import { CFQ_FORMAT_003 } from './format/CFQ-FORMAT-003';
import { CFQ_HIERARCHY_001 } from './hierarchy/CFQ-HIERARCHY-001';
import { CFQ_LAYOUT_001 } from './layout/CFQ-LAYOUT-001';
import { CFQ_LAYOUT_002 } from './layout/CFQ-LAYOUT-002';
import { CFQ_LAYOUT_003 } from './layout/CFQ-LAYOUT-003';
import { CFQ_LAYOUT_004 } from './layout/CFQ-LAYOUT-004';
import { CFQ_LAYOUT_005 } from './layout/CFQ-LAYOUT-005';
import { CFQ_MEASURE_001 } from './measure/CFQ-MEASURE-001';
import { CFQ_PARAMS_001 } from './params/CFQ-PARAMS-001';
import { CFQ_PARAMS_002 } from './params/CFQ-PARAMS-002';
import { CFQ_PARAMS_003 } from './params/CFQ-PARAMS-003';
import { CFQ_PARAMS_004 } from './params/CFQ-PARAMS-004';
import { CFQ_SCHEMA_001 } from './schema/CFQ-SCHEMA-001';
import { CFQ_SCHEMA_002 } from './schema/CFQ-SCHEMA-002';
import type { IRule } from './types';

/**
 * The rules `RuleEngine.standard()` registers, in their RUN order: the SCHEMA rules first, then the areas. A `ValidationError`
 * lists findings in this order, so a definition outside the registry schema reports that before anything a later rule reads
 * into it. `docs/rules.md` is a different order: it sorts the rule rows by id. Internal: the barrel does not re-export it.
 */
export const STANDARD_RULES: IRule[] = [
  CFQ_SCHEMA_001,
  CFQ_SCHEMA_002,
  CFQ_LAYOUT_001,
  CFQ_LAYOUT_002,
  CFQ_LAYOUT_003,
  CFQ_LAYOUT_004,
  CFQ_LAYOUT_005,
  CFQ_CONTROLS_001,
  CFQ_CONTROLS_002,
  CFQ_HIERARCHY_001,
  CFQ_DATASET_001,
  CFQ_DATASET_002,
  CFQ_DATASET_003,
  CFQ_DATASET_004,
  CFQ_DATASET_005,
  CFQ_DATASET_006,
  CFQ_DATASET_007,
  CFQ_DATASET_008,
  CFQ_FORMAT_001,
  CFQ_FORMAT_002,
  CFQ_FORMAT_003,
  CFQ_MEASURE_001,
  CFQ_PARAMS_001,
  CFQ_PARAMS_002,
  CFQ_PARAMS_003,
  CFQ_PARAMS_004,
  CFQ_EXPR_020,
  CFQ_EXPR_021,
];

/** The registered rule objects as they were when this module loaded; a later edit of `STANDARD_RULES` does not change it. */
const REGISTERED_OBJECTS: ReadonlySet<IRule> = new Set(STANDARD_RULES);

/**
 * The ids of the rules built to report validator findings: the dashboard and the dataset expression rules, taken from the rule
 * objects so a renumbered rule cannot fall out of the set. Private, so no importer can add an id the engine would then trust.
 */
const FORWARDING_RULE_IDS: ReadonlySet<string> = new Set([CFQ_EXPR_020.id, CFQ_EXPR_021.id]);

/**
 * Whether `rule` may report a validator finding: it is one of the registered standard rule objects, and its id is one of the
 * forwarding ids. A rule that merely takes such an id forwards nothing. Internal: the barrel does not re-export it.
 */
export function forwardsValidatorFindings(rule: IRule): boolean {
  return REGISTERED_OBJECTS.has(rule) && FORWARDING_RULE_IDS.has(rule.id);
}
