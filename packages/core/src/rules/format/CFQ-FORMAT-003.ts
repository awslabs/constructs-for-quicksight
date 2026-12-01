// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- jsii map of any */
import { escapeName } from '../../expr/tokens';
import { RuleSeverity } from '../../types';
import type { RuleFinding } from '../../types';
import { calculatedFieldsByDataset } from '../dataset/scopes';
import { expressionAggregates, referencesOutsideAggregates } from '../expr-text';
import { quoted } from '../quote';
import type { IRule } from '../types';
import { unreadCondFmt, visualsWithConditionalFormatting } from './condfmt';

/**
 * Per visual kind: the aggregated well key, the wells whose fields the visual groups by, and the key of
 * its unaggregated wells when the kind has them. A Map, so a visual kind named like an inherited
 * property is an unknown kind.
 */
const AGGREGATED_GROUPINGS = new Map<string, [string, string[], string | undefined]>([
  ['TableVisual', ['TableAggregatedFieldWells', ['GroupBy'], 'TableUnaggregatedFieldWells']],
  ['PivotTableVisual', ['PivotTableAggregatedFieldWells', ['Rows', 'Columns'], undefined]],
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const CFQ_FORMAT_003: IRule = {
  id: 'CFQ-FORMAT-003',
  severity: RuleSeverity.ERROR,
  summary:
    "In an aggregated table or pivot, a conditional-format expression reads outside an aggregate call only the visual's group-by fields or calculated fields that aggregate.",
  check: (ctx) => {
    const out: RuleFinding[] = [];
    const fieldsByDataset = calculatedFieldsByDataset(ctx.definition);
    const visuals = visualsWithConditionalFormatting(ctx.definition);
    for (const visual of visuals) {
      const grouping = AGGREGATED_GROUPINGS.get(visual.kind);
      if (!grouping) continue;
      const [wellKey, groupKeys, unaggregatedKey] = grouping;
      const fieldWells = visual.body?.ChartConfiguration?.FieldWells;
      const wells =
        isObject(fieldWells) && Object.hasOwn(fieldWells, wellKey)
          ? fieldWells[wellKey]
          : undefined;
      if (!isObject(wells)) {
        // An unaggregated table is not held to the rule; wells in any other shape are not read, which
        // is a finding when the visual has expressions that would have been checked.
        const skipped =
          unaggregatedKey !== undefined &&
          isObject(fieldWells) &&
          Object.hasOwn(fieldWells, unaggregatedKey);
        if (!skipped && visual.expressions.length > 0) {
          const known = unaggregatedKey ? `${wellKey} or ${unaggregatedKey}` : wellKey;
          out.push({
            ruleId: 'CFQ-FORMAT-003',
            severity: RuleSeverity.ERROR,
            path: visual.path,
            message: `cannot read the field wells of this ${visual.kind}: they hold no ${known} member, so its conditional-format expressions were not checked`,
          });
        }
        continue;
      }
      const grouped = new Set<string>();
      // The table has no prototype, so a column named like an inherited property is not a calculated field.
      const own = Object.create(null) as Record<string, string>;
      for (const [key, entries] of Object.entries(wells as Record<string, any[]>)) {
        for (const entry of Array.isArray(entries) ? entries : []) {
          for (const field of Object.values(entry ?? {}) as any[]) {
            const column = field?.Column ?? {};
            const dataset = column.DataSetIdentifier ?? '';
            if (Object.hasOwn(fieldsByDataset, dataset))
              Object.assign(own, fieldsByDataset[dataset]);
            if (groupKeys.includes(key)) grouped.add(column.ColumnName ?? '');
          }
        }
      }
      for (const { expression, path } of visual.expressions) {
        for (const ref of new Set(referencesOutsideAggregates(expression))) {
          const calculated = Object.hasOwn(own, ref) ? own[ref] : undefined;
          const aggregates =
            typeof calculated === 'string' && expressionAggregates(calculated, own);
          if (!grouped.has(ref) && !aggregates) {
            out.push({
              ruleId: 'CFQ-FORMAT-003',
              severity: RuleSeverity.ERROR,
              path,
              message: `conditional-format expression '${quoted(expression, path)}' reads {${quoted(escapeName(ref), path)}} outside an aggregate call, but in this aggregated ${visual.kind} {${quoted(escapeName(ref), path)}} is neither a group-by field nor a calculated field that aggregates`,
            });
          }
        }
      }
    }
    const unread = unreadCondFmt(ctx.definition, visuals);
    if (unread) {
      out.push({
        ruleId: 'CFQ-FORMAT-003',
        severity: RuleSeverity.ERROR,
        path: '',
        message: unread,
      });
    }
    return out;
  },
};
