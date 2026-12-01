// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { escapeName } from '../../expr/tokens';
import { RuleSeverity } from '../../types';
import type { RuleFinding } from '../../types';
import { calculatedFieldsByDataset } from '../dataset/scopes';
import { aggregateCalls, fieldAggregates } from '../expr-text';
import { quoted } from '../quote';
import type { IRule } from '../types';
import { datasetIdentifiers, unreadCondFmt, visualsWithConditionalFormatting } from './condfmt';

export const CFQ_FORMAT_002: IRule = {
  id: 'CFQ-FORMAT-002',
  severity: RuleSeverity.ERROR,
  summary:
    'No conditional-format expression applies an aggregate to a calculated field whose own expression already aggregates (the service refuses nested aggregates).',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    const scopes = calculatedFieldsByDataset(ctx.definition);
    const visuals = visualsWithConditionalFormatting(ctx.definition);
    for (const visual of visuals) {
      // A visual that names datasets resolves against those it names, even when none of them has a
      // calculated field; only a visual that names no dataset falls back to every dataset.
      const ids = [...datasetIdentifiers(visual.body)];
      const named = ids.filter((d) => Object.hasOwn(scopes, d));
      const pool = (ids.length ? named : Object.keys(scopes)).sort();
      // When a visual names two datasets that both define a field of one name, the later dataset in
      // sorted order wins. The table has no prototype, so a column named like an inherited property
      // is not a calculated field.
      const fields = Object.create(null) as Record<string, string>;
      for (const ds of pool) Object.assign(fields, scopes[ds]);
      for (const { expression, path } of visual.expressions) {
        const q = (value: unknown) => quoted(value, path);
        for (const { func, references } of aggregateCalls(expression)) {
          for (const field of references) {
            const found = fieldAggregates(field, fields, new Set());
            if (!found) continue;
            const via = found.owner === field ? '' : `, reached through '${q(found.owner)}'`;
            out.push({
              ruleId: 'CFQ-FORMAT-002',
              severity: RuleSeverity.ERROR,
              path,
              message: `conditional-format expression '${q(expression)}' applies ${q(func)}() to '${q(field)}', whose calculated expression already aggregates (${q(found.call)}${via}); the service refuses nested aggregates, so compare the field bare: '{${q(escapeName(field))}} ...'`,
            });
          }
        }
      }
    }
    const unread = unreadCondFmt(ctx.definition, visuals);
    if (unread) {
      out.push({
        ruleId: 'CFQ-FORMAT-002',
        severity: RuleSeverity.ERROR,
        path: '',
        message: unread,
      });
    }
    return out;
  },
};
