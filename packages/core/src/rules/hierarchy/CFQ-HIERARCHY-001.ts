// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- the definition is the jsii map of any (RuleContext.definition); the rule reads it structurally */
import { RuleFinding, RuleSeverity } from '../../types';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import { IRule } from '../types';
import { findKey } from '../walk';

const HIERARCHY_KINDS = ['DateTimeHierarchy', 'ExplicitHierarchy', 'PredefinedHierarchy'];

const f = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-HIERARCHY-001',
  severity: RuleSeverity.ERROR,
  path,
  message,
});

export const CFQ_HIERARCHY_001: IRule = {
  id: 'CFQ-HIERARCHY-001',
  severity: RuleSeverity.ERROR,
  summary:
    'On a visual declaring ColumnHierarchies, DateTimeHierarchy ids are unique and every DateDimensionField names one of them.',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    const sheets: any[] = Array.isArray(ctx.definition.Sheets) ? ctx.definition.Sheets : [];
    sheets.forEach((sheet, s) => {
      const visuals: any[] = Array.isArray(sheet?.Visuals) ? sheet.Visuals : [];
      visuals.forEach((wrapper, v) => {
        const first = Object.entries(wrapper ?? {})[0];
        if (!first) return;
        const [visualKind, body] = first as [string, any];
        if (!body || typeof body !== 'object' || body.ColumnHierarchies === undefined) return;
        const base = pointer('Sheets', s, 'Visuals', v, visualKind);
        const vid = quoted(body.VisualId ?? '?', base + pointer('VisualId'));
        if (!Array.isArray(body.ColumnHierarchies)) {
          out.push(
            f(
              base + pointer('ColumnHierarchies'),
              `visual '${vid}': ColumnHierarchies is not a list; its hierarchies were not checked`,
            ),
          );
          return;
        }
        const declared = new Set<string>();
        body.ColumnHierarchies.forEach((h: any, i: number) => {
          for (const kind of HIERARCHY_KINDS) {
            const id = h?.[kind]?.HierarchyId;
            if (typeof id !== 'string') continue;
            const at = base + pointer('ColumnHierarchies', i, kind, 'HierarchyId');
            if (declared.has(id)) {
              out.push(f(at, `visual '${vid}': ${kind} '${quoted(id, at)}' is declared twice`));
            }
            declared.add(id);
          }
        });
        for (const { value, path } of findKey(body, 'DateDimensionField')) {
          const field = value as any;
          const at = base + path;
          const name = field?.Column?.ColumnName ?? '?';
          const col = quoted(name, at + pointer('Column', 'ColumnName'));
          const hid = field?.HierarchyId;
          if (!hid) {
            out.push(f(at, `visual '${vid}': DateDimensionField '${col}' has no HierarchyId`));
          } else if (!declared.has(hid)) {
            const named = quoted(hid, at + pointer('HierarchyId'));
            out.push(
              f(
                at,
                `visual '${vid}': DateDimensionField '${col}' names HierarchyId '${named}', which the visual's ColumnHierarchies do not declare`,
              ),
            );
          }
        }
      });
    });
    return out;
  },
};
