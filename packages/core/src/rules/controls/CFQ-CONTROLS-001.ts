// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RuleFinding, RuleSeverity } from '../../types';
import { asArray, asRecord } from '../layout/grid';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import { IRule } from '../types';
import { controlId } from './control-ids';

/**
 * FilterControlId and ParameterControlId share one id space across the whole dashboard: the service rejects a parameter
 * control whose id equals a filter control's. Not published; measured (MEAS-14).
 */
export const CFQ_CONTROLS_001: IRule = {
  id: 'CFQ-CONTROLS-001',
  severity: RuleSeverity.ERROR,
  summary:
    'FilterControlId and ParameterControlId values are unique across the dashboard, in one id space; measured (MEAS-14).',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    const seen = new Map<string, string>();
    asArray(ctx.definition.Sheets).forEach((sheetValue, s) => {
      const sheet = asRecord(sheetValue);
      if (!sheet) return;
      const visit = (
        list: unknown,
        key: 'FilterControls' | 'ParameterControls',
        idKey: 'FilterControlId' | 'ParameterControlId',
      ) => {
        asArray(list).forEach((wrapper, i) => {
          const control = controlId(wrapper, idKey);
          if (!control) return;
          const path = pointer('Sheets', s, key, i, control.kind, idKey);
          const first = seen.get(control.id);
          if (first === undefined) {
            seen.set(control.id, path);
            return;
          }
          out.push({
            ruleId: 'CFQ-CONTROLS-001',
            severity: RuleSeverity.ERROR,
            path,
            message: `control id '${quoted(control.id, path)}' is also used at ${first}; control ids are unique across the dashboard`,
          });
        });
      };
      visit(sheet.FilterControls, 'FilterControls', 'FilterControlId');
      visit(sheet.ParameterControls, 'ParameterControls', 'ParameterControlId');
    });
    return out;
  },
};
