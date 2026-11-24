// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { controlId } from '../controls/control-ids';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import type { IRule } from '../types';
import { RuleSeverity } from '../../types';
import type { RuleFinding } from '../../types';
import {
  asArray,
  asRecord,
  controlGridElements,
  gridElements,
  layoutKind,
  sheetLabel,
  sheets,
} from './grid';

const finding = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-LAYOUT-005',
  severity: RuleSeverity.WARNING,
  path,
  message,
});

/** The element types this rule pairs with what a sheet holds; a Map, so a type such as `constructor` is no entry. */
const NOUN = new Map<string, string>([
  ['VISUAL', 'visual'],
  ['TEXT_BOX', 'text box'],
  ['FILTER_CONTROL', 'filter control'],
  ['PARAMETER_CONTROL', 'parameter control'],
  ['IMAGE', 'image'],
]);

/** The element types a sheet-control layout (the control bar) places: controls only. */
const CONTROL_TYPES = new Set(['FILTER_CONTROL', 'PARAMETER_CONTROL']);

const idOf = (item: unknown, key: string): string | undefined => {
  const id = asRecord(item)?.[key];
  return typeof id === 'string' ? id : undefined;
};

export const CFQ_LAYOUT_005: IRule = {
  id: 'CFQ-LAYOUT-005',
  severity: RuleSeverity.WARNING,
  summary:
    'Every visual, text box, filter control, parameter control and image on a sheet has one GridLayout element of its type, every element names one, and a non-grid layout is reported as unchecked.',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    for (const { sheet, path } of sheets(ctx.definition)) {
      const label = quoted(sheetLabel(sheet), path);
      const record = asRecord(sheet);
      const elements = gridElements(sheet, path);
      if (!elements) {
        // Three unchecked shapes, each pointed at the node that is wrong: no Layouts member at all; a first layout whose
        // Configuration names another layout kind (or nothing); a GridLayout member that is not an object.
        if (record?.Layouts === undefined) {
          out.push(
            finding(
              path + pointer('Layouts'),
              `sheet '${label}' has no Layouts; the LAYOUT rules check GridLayout only`,
            ),
          );
        } else if (layoutKind(sheet) === 'GridLayout') {
          out.push(
            finding(
              path + pointer('Layouts', 0, 'Configuration', 'GridLayout'),
              `sheet '${label}': GridLayout is not an object; the LAYOUT rules check GridLayout only`,
            ),
          );
        } else {
          out.push(
            finding(
              path + pointer('Layouts', 0, 'Configuration'),
              `sheet '${label}' uses a ${layoutKind(sheet) ?? 'missing layout'}; the LAYOUT rules check GridLayout only`,
            ),
          );
        }
        continue;
      }
      // What the sheet holds, by element type: id -> pointer to the id. Maps, so an id or a type such as `constructor` or
      // `__proto__` is an ordinary key.
      const held = new Map<string, Map<string, string>>(
        [...NOUN.keys()].map((type) => [type, new Map<string, string>()]),
      );
      const hold = (type: string, id: string, idPath: string) => held.get(type)!.set(id, idPath);
      asArray(record?.Visuals).forEach((wrapper, i) => {
        const entry = Object.entries(asRecord(wrapper) ?? {})[0];
        if (!entry) return;
        const [kind, body] = entry;
        const id = idOf(body, 'VisualId');
        if (id !== undefined) hold('VISUAL', id, path + pointer('Visuals', i, kind, 'VisualId'));
      });
      asArray(record?.TextBoxes).forEach((box, i) => {
        const id = idOf(box, 'SheetTextBoxId');
        if (id !== undefined)
          hold('TEXT_BOX', id, path + pointer('TextBoxes', i, 'SheetTextBoxId'));
      });
      asArray(record?.Images).forEach((image, i) => {
        const id = idOf(image, 'SheetImageId');
        if (id !== undefined) hold('IMAGE', id, path + pointer('Images', i, 'SheetImageId'));
      });
      asArray(record?.FilterControls).forEach((wrapper, i) => {
        const c = controlId(wrapper, 'FilterControlId');
        if (c) {
          hold(
            'FILTER_CONTROL',
            c.id,
            path + pointer('FilterControls', i, c.kind, 'FilterControlId'),
          );
        }
      });
      asArray(record?.ParameterControls).forEach((wrapper, i) => {
        const c = controlId(wrapper, 'ParameterControlId');
        if (c) {
          hold(
            'PARAMETER_CONTROL',
            c.id,
            path + pointer('ParameterControls', i, c.kind, 'ParameterControlId'),
          );
        }
      });
      // Placements: the sheet's grid places every type; a sheet-control grid (the control bar, where the builders put their
      // controls) places filter and parameter controls. Both are GridLayouts, and a control placed in either is placed.
      const placed = new Map<string, number>();
      const place = (el: { ElementType?: string; ElementId?: string }, p: string) => {
        const type = el.ElementType ?? 'VISUAL';
        const id = el.ElementId ?? '';
        placed.set(`${type}:${id}`, (placed.get(`${type}:${id}`) ?? 0) + 1);
        if (!held.get(type)?.has(id)) {
          const noun = NOUN.get(type) ?? quoted(type.toLowerCase(), p);
          out.push(
            finding(
              p + pointer('ElementId'),
              `element '${quoted(id, p)}' (${quoted(type, p)}) names no ${noun} on sheet '${label}'`,
            ),
          );
        }
      };
      for (const { el, path: p } of elements) place(el, p);
      for (const { el, path: p } of controlGridElements(sheet, path)) {
        if (CONTROL_TYPES.has(el.ElementType ?? 'VISUAL')) place(el, p);
      }
      for (const [type, ids] of held) {
        const noun = NOUN.get(type)!;
        for (const [id, idPath] of ids) {
          const n = placed.get(`${type}:${id}`) ?? 0;
          if (n === 0) {
            out.push(
              finding(
                idPath,
                `${noun} '${quoted(id, idPath)}' has no GridLayout element on sheet '${label}'`,
              ),
            );
          }
          if (n > 1) {
            out.push(
              finding(
                idPath,
                `${noun} '${quoted(id, idPath)}' has ${n} GridLayout elements on sheet '${label}'`,
              ),
            );
          }
        }
      }
    }
    return out;
  },
};
