// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { quoted } from '../quote';
import type { IRule } from '../types';
import { RuleSeverity } from '../../types';
import type { RuleFinding } from '../../types';
import { gridElements, sheets } from './grid';

export const CFQ_LAYOUT_002: IRule = {
  id: 'CFQ-LAYOUT-002',
  severity: RuleSeverity.ERROR,
  summary: 'No two GridLayout elements on one sheet overlap.',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    for (const { sheet, path } of sheets(ctx.definition)) {
      // An element is compared only when all four of its position members are numbers. A member that is missing (the schema
      // leaves ColumnIndex and RowIndex optional) or not a number (a string bound, which SCHEMA-001 reports) gives the element
      // no rectangle; defaulting it to (0,0) once reported an overlap that was not there.
      const rects: Array<{
        id: string;
        c0: number;
        r0: number;
        c1: number;
        r1: number;
        path: string;
      }> = [];
      for (const { el, path: p } of gridElements(sheet, path) ?? []) {
        const { ColumnIndex: c0, RowIndex: r0, ColumnSpan: cs, RowSpan: rs } = el;
        if (c0 === undefined || r0 === undefined || cs === undefined || rs === undefined) continue;
        rects.push({
          id: quoted(el.ElementId ?? '?', p),
          c0,
          r0,
          c1: c0 + cs,
          r1: r0 + rs,
          path: p,
        });
      }
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i];
          const b = rects[j];
          if (a.c0 < b.c1 && a.c1 > b.c0 && a.r0 < b.r1 && a.r1 > b.r0) {
            out.push({
              ruleId: 'CFQ-LAYOUT-002',
              severity: RuleSeverity.ERROR,
              path: b.path,
              message: `elements '${a.id}' (cols ${a.c0}-${a.c1}, rows ${a.r0}-${a.r1}) and '${b.id}' (cols ${b.c0}-${b.c1}, rows ${b.r0}-${b.r1}) overlap`,
            });
          }
        }
      }
    }
    return out;
  },
};
