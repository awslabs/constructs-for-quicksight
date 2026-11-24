// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { pointer } from '../pointer';
import { quoted } from '../quote';
import type { IRule } from '../types';
import { RuleSeverity } from '../../types';
import type { RuleFinding } from '../../types';
import { asArray, asRecord, sheets } from './grid';

export const CFQ_LAYOUT_004: IRule = {
  id: 'CFQ-LAYOUT-004',
  severity: RuleSeverity.ERROR,
  summary:
    'No two visuals on one sheet carry the same VisualId (the same id on two sheets is allowed).',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    for (const { sheet, path } of sheets(ctx.definition)) {
      const seen = new Map<string, string>();
      asArray(asRecord(sheet)?.Visuals).forEach((wrapper, i) => {
        const entry = Object.entries(asRecord(wrapper) ?? {})[0];
        if (!entry) return;
        const [kind, body] = entry;
        const id = asRecord(body)?.VisualId;
        if (typeof id !== 'string') return;
        const idPath = path + pointer('Visuals', i, kind, 'VisualId');
        const first = seen.get(id);
        if (first) {
          out.push({
            ruleId: 'CFQ-LAYOUT-004',
            severity: RuleSeverity.ERROR,
            path: idPath,
            message: `visual id '${quoted(id, idPath)}' is also used at ${first}; visual ids are unique within a sheet`,
          });
        } else {
          seen.set(id, idPath);
        }
      });
    }
    return out;
  },
};
