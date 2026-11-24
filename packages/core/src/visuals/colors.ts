// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The service accepts uppercase #RRGGBB only; a lowercase digit passes synth and fails at deploy. */
export const HEX_COLOR = /^#[A-F0-9]{6}$/;

/**
 * Refuses a color that is not an uppercase #RRGGBB string. `owner` names the visual (`QsGaugeChart 'Fill rate'`) and `what`
 * the prop or entry (`foregroundColor`, `colorScale[1]`), so the message says which value to fix.
 */
export function requireHexColor(owner: string, what: string, value: string): void {
  if (!HEX_COLOR.test(value)) {
    throw new Error(
      `${owner}: ${what} '${value}' must match #RRGGBB with uppercase hex digits; lowercase hex fails at deploy, not at synth.`,
    );
  }
}
