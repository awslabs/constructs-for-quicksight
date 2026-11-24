// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The one rule-id shape, shared by the engine's constructor and the rules table: `<VENDOR>-<AREA>-<nnn>`. Core's rules use the
 * vendor `CFQ` (`CFQ-LAYOUT-001`); a plugin uses its own vendor word (`ACME-LAYOUT-001`).
 *
 * Internal: `rules/index.ts` does not re-export this file, so nothing here is in the `.jsii` assembly.
 */
export const RULE_ID = /^[A-Z][A-Z0-9]*-[A-Z]+-\d{3}$/;

/** What a refusal quotes for the shape, so the engine and the table say the same thing. */
export const RULE_ID_SHAPE = '<VENDOR>-<AREA>-<nnn>';

/** The vendor prefix that belongs to core: a plugin rule never uses it, so a later core release can add any `CFQ-` id. */
export const CORE_ID_PREFIX = 'CFQ-';

/** The one text for an id outside the shape. */
export function badRuleIdText(id: string): string {
  return `rule id ${id} does not match ${RULE_ID_SHAPE} (core rules use the vendor CFQ, a plugin its own vendor word)`;
}
