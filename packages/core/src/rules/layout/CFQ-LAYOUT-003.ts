// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Not published; measured (MEAS-11), see docs/measurements/MEAS-INDEX.md.
// The public schema's GridLayoutElement bounds are the 36-column grid's; the sheet-control grid is 12 columns, span at most 6.
import { quoted } from '../quote';
import type { IRule } from '../types';
import { RuleSeverity } from '../../types';
import type { RuleFinding } from '../../types';
import { controlGridElements, sheets } from './grid';

export const CONTROL_GRID_COLS = 12; // measured (MEAS-11)
export const CONTROL_MAX_SPAN = 6; // measured (MEAS-11)

const finding = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-LAYOUT-003',
  severity: RuleSeverity.ERROR,
  path,
  message,
});

export const CFQ_LAYOUT_003: IRule = {
  id: 'CFQ-LAYOUT-003',
  severity: RuleSeverity.ERROR,
  summary:
    'Every SheetControlLayout element fits the 12-column control grid with ColumnSpan at most 6 (measured (MEAS-11); not in the public schema).',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    for (const { sheet, path } of sheets(ctx.definition)) {
      for (const { el, path: p } of controlGridElements(sheet, path)) {
        const id = quoted(el.ElementId ?? '?', p);
        const col = el.ColumnIndex;
        const span = el.ColumnSpan;
        const lastCol = CONTROL_GRID_COLS - 1;
        if (col !== undefined && col > lastCol) {
          out.push(finding(p, `control element '${id}': ColumnIndex ${col} exceeds ${lastCol}`));
        }
        if (span !== undefined && span > CONTROL_MAX_SPAN) {
          out.push(
            finding(p, `control element '${id}': ColumnSpan ${span} exceeds ${CONTROL_MAX_SPAN}`),
          );
        }
        if (
          col !== undefined &&
          span !== undefined &&
          col <= lastCol &&
          span <= CONTROL_MAX_SPAN &&
          col + span > CONTROL_GRID_COLS
        ) {
          out.push(
            finding(
              p,
              `control element '${id}': ColumnIndex ${col} + ColumnSpan ${span} = ${col + span} exceeds the control grid width ${CONTROL_GRID_COLS}`,
            ),
          );
        }
      }
    }
    return out;
  },
};
