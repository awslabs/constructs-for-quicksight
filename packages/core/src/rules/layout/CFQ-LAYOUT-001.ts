// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { quoted } from '../quote';
import type { IRule } from '../types';
import { RuleSeverity } from '../../types';
import type { RuleFinding } from '../../types';
import { gridElements, sheets } from './grid';

export const MAIN_GRID_COLS = 36; // GridLayoutElement ColumnSpan maximum 36, ColumnIndex maximum 35
export const MAX_ROW_SPAN = 21; // GridLayoutElement RowSpan maximum 21

const finding = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-LAYOUT-001',
  severity: RuleSeverity.ERROR,
  path,
  message,
});

export const CFQ_LAYOUT_001: IRule = {
  id: 'CFQ-LAYOUT-001',
  severity: RuleSeverity.ERROR,
  summary:
    'Every GridLayout element fits the 36-column grid: ColumnIndex + ColumnSpan <= 36, ColumnSpan 1..36, RowSpan 1..21, indexes >= 0.',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    for (const { sheet, path } of sheets(ctx.definition)) {
      for (const { el, path: p } of gridElements(sheet, path) ?? []) {
        const id = quoted(el.ElementId ?? '?', p);
        const col = el.ColumnIndex ?? 0;
        const span = el.ColumnSpan ?? 1;
        const row = el.RowIndex ?? 0;
        const rows = el.RowSpan ?? 1;
        if (col < 0) out.push(finding(p, `element '${id}': ColumnIndex ${col} is below 0`));
        if (row < 0) out.push(finding(p, `element '${id}': RowIndex ${row} is below 0`));
        if (span < 1 || span > MAIN_GRID_COLS) {
          out.push(
            finding(p, `element '${id}': ColumnSpan ${span} is outside 1..${MAIN_GRID_COLS}`),
          );
        }
        if (rows < 1 || rows > MAX_ROW_SPAN) {
          out.push(finding(p, `element '${id}': RowSpan ${rows} is outside 1..${MAX_ROW_SPAN}`));
        }
        if (col >= 0 && span >= 1 && col + span > MAIN_GRID_COLS) {
          out.push(
            finding(
              p,
              `element '${id}': ColumnIndex ${col} + ColumnSpan ${span} = ${col + span} exceeds the grid width ${MAIN_GRID_COLS}`,
            ),
          );
        }
      }
    }
    return out;
  },
};
