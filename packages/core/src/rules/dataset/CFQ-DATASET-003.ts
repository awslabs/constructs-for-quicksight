// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- a definition is parsed JSON of unknown shape, read defensively */
import { escapeName } from '../../expr/tokens';
import { RuleFinding, RuleSeverity } from '../../types';
import { columnReferences } from '../expr-text';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import { IRule } from '../types';
import { calculatedFieldsByDataset, knownNames, quotedName } from './scopes';

export const CFQ_DATASET_003: IRule = {
  id: 'CFQ-DATASET-003',
  severity: RuleSeverity.ERROR,
  summary:
    'Every dashboard calculated field reads only columns and calculated fields of its own dataset, by emitted Name.',
  check: (ctx) => {
    const fields = calculatedFieldsByDataset(ctx.definition);
    const out: RuleFinding[] = [];
    ((ctx.definition.CalculatedFields ?? []) as any[]).forEach((field, i) => {
      const known = knownNames(ctx, field?.DataSetIdentifier ?? '', fields);
      if (!known) return;
      const missing = [...new Set(columnReferences(field?.Expression ?? ''))]
        .filter((r) => !known.has(r))
        .sort();
      const name = quotedName(field?.Name, pointer('CalculatedFields', i, 'Name'));
      const dataset = quotedName(
        field?.DataSetIdentifier,
        pointer('CalculatedFields', i, 'DataSetIdentifier'),
      );
      for (const ref of missing) {
        const path = pointer('CalculatedFields', i, 'Expression');
        out.push({
          ruleId: 'CFQ-DATASET-003',
          severity: RuleSeverity.ERROR,
          path,
          message: `calculated field ${name} of dataset ${dataset} reads {${quoted(escapeName(ref), path)}}, which is not a column or calculated field of that dataset`,
        });
      }
    });
    return out;
  },
};
