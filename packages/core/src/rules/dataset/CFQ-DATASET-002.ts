// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RuleFinding, RuleSeverity } from '../../types';
import { pointer } from '../pointer';
import { IRule } from '../types';
import {
  calculatedFieldsByDataset,
  columnRefs,
  declaredIdentifiers,
  knownNames,
  quotedName,
} from './scopes';

export const CFQ_DATASET_002: IRule = {
  id: 'CFQ-DATASET-002',
  severity: RuleSeverity.ERROR,
  summary:
    'Every visual column reference names a column or calculated field of the dataset it binds to (unknown schemas are reported by CFQ-DATASET-008).',
  check: (ctx) => {
    const declared = declaredIdentifiers(ctx.definition);
    const fields = calculatedFieldsByDataset(ctx.definition);
    const out: RuleFinding[] = [];
    for (const ref of columnRefs(ctx.definition)) {
      if (!declared.has(ref.dataset)) continue; // DATASET-001's finding
      const known = knownNames(ctx, ref.dataset, fields);
      if (known && !known.has(ref.column)) {
        const column = quotedName(ref.column, ref.path + pointer('ColumnName'));
        const dataset = quotedName(ref.dataset, ref.path + pointer('DataSetIdentifier'));
        out.push({
          ruleId: 'CFQ-DATASET-002',
          severity: RuleSeverity.ERROR,
          path: ref.path + pointer('ColumnName'),
          message: `column ${column} is not a column or calculated field of dataset ${dataset}`,
        });
      }
    }
    return out;
  },
};
