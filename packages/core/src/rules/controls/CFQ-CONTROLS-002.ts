// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RuleFinding, RuleSeverity } from '../../types';
import { asArray, asRecord } from '../layout/grid';
import { declaredFilterIds, declaredParameterNames } from '../params/declared';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import { IRule } from '../types';
import { controlId } from './control-ids';

export const CFQ_CONTROLS_002: IRule = {
  id: 'CFQ-CONTROLS-002',
  severity: RuleSeverity.ERROR,
  summary:
    'Every parameter control names a declared parameter and every filter control names a declared filter.',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    const parameters = declaredParameterNames(ctx.definition);
    const filters = declaredFilterIds(ctx.definition);
    asArray(ctx.definition.Sheets).forEach((sheetValue, s) => {
      const sheet = asRecord(sheetValue);
      if (!sheet) return;
      asArray(sheet.ParameterControls).forEach((wrapper, i) => {
        const control = controlId(wrapper, 'ParameterControlId');
        const name = control?.body.SourceParameterName;
        if (!control || typeof name !== 'string' || parameters.has(name)) return;
        const path = pointer(
          'Sheets',
          s,
          'ParameterControls',
          i,
          control.kind,
          'SourceParameterName',
        );
        out.push({
          ruleId: 'CFQ-CONTROLS-002',
          severity: RuleSeverity.ERROR,
          path,
          message: `parameter control '${quoted(control.id, path)}' reads parameter '${quoted(name, path)}', which ParameterDeclarations does not declare`,
        });
      });
      asArray(sheet.FilterControls).forEach((wrapper, i) => {
        const control = controlId(wrapper, 'FilterControlId');
        const filterId = control?.body.SourceFilterId;
        if (!control || typeof filterId !== 'string' || filters.has(filterId)) return;
        const path = pointer('Sheets', s, 'FilterControls', i, control.kind, 'SourceFilterId');
        out.push({
          ruleId: 'CFQ-CONTROLS-002',
          severity: RuleSeverity.ERROR,
          path,
          message: `filter control '${quoted(control.id, path)}' reads filter '${quoted(filterId, path)}', which no FilterGroups[].Filters[] entry declares`,
        });
      });
    });
    return out;
  },
};
