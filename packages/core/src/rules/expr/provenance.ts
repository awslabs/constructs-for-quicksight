// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { RuleFinding } from '../../types';

/**
 * The validator id behind each finding the expression rules report under their own id. A side table keyed by the finding object,
 * so `RuleFinding` (a public struct) gains no field and the `.jsii` assembly does not move.
 *
 * Internal: `rules/index.ts` does not re-export this file.
 */
const SOURCE = new WeakMap<RuleFinding, string>();

/**
 * A finding a rule reports under its own id for a validator finding, with the validator's id remembered. The severity is the
 * validator's own, copied as it came: the engine checks it against the catalog for the remembered id, so a validator that slips
 * (a fail-closed id at WARNING) is corrected and reported instead of passing under the rule's id.
 */
export function ownIdFinding(
  ruleId: string,
  source: RuleFinding,
  path: string,
  message: string,
): RuleFinding {
  const finding: RuleFinding = { ruleId, severity: source.severity, path, message };
  SOURCE.set(finding, source.ruleId);
  return finding;
}

/** The validator id a finding was built from by `ownIdFinding`, or undefined for any other finding. */
export function validatorSourceOf(finding: RuleFinding): string | undefined {
  return SOURCE.get(finding);
}
