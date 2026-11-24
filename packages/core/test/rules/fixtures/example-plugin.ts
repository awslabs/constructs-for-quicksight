// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { IRule, RulePlugin, RuleSeverity } from '../../../src/rules';
import { pointer } from '../../../src/rules/pointer';

interface SheetBody {
  SheetId?: string;
  Name?: string;
}

/**
 * An app-specific rule module: it exports `rules`, and nothing else is needed to plug it in. Its id carries the plugin's own
 * vendor word (`ACME`), never core's `CFQ`, which is reserved to core.
 */
export const SHEETS_HAVE_NAMES: IRule = {
  id: 'ACME-EXAMPLE-001',
  severity: RuleSeverity.ERROR,
  summary: 'Every sheet has a Name (an example app-specific rule).',
  check: (ctx) =>
    (ctx.definition.Sheets ?? []).flatMap((s: SheetBody | undefined, i: number) =>
      s?.Name
        ? []
        : [
            {
              ruleId: 'ACME-EXAMPLE-001',
              severity: RuleSeverity.ERROR,
              path: pointer('Sheets', i),
              message: `sheet '${s?.SheetId ?? i}' has no Name`,
            },
          ],
    ),
};

export const EXAMPLE_PLUGIN: RulePlugin = { rules: [SHEETS_HAVE_NAMES] };
