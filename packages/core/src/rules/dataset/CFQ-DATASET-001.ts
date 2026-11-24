// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RuleFinding, RuleSeverity } from '../../types';
import { IRule } from '../types';
import { findKey } from '../walk';
import { declaredIdentifiers, quotedName } from './scopes';

const LISTED = 5;

export const CFQ_DATASET_001: IRule = {
  id: 'CFQ-DATASET-001',
  severity: RuleSeverity.ERROR,
  summary:
    'Every DataSetIdentifier used in the definition is declared in DataSetIdentifierDeclarations.',
  check: (ctx) => {
    const declared = declaredIdentifiers(ctx.definition);
    const keys = [...declared.keys()];
    // At most five declared identifiers are listed, each cut and redacted as the finding's own value is.
    const listed = (path: string) =>
      keys.length === 0
        ? 'none'
        : keys
            .slice(0, LISTED)
            .map((k) => quotedName(k, path))
            .join(', ') + (keys.length > LISTED ? `, and ${keys.length - LISTED} more` : '');
    const out: RuleFinding[] = [];
    for (const { value, path } of findKey(ctx.definition, 'DataSetIdentifier')) {
      if (path.startsWith('/DataSetIdentifierDeclarations/')) continue;
      if (typeof value === 'string' && !declared.has(value)) {
        out.push({
          ruleId: 'CFQ-DATASET-001',
          severity: RuleSeverity.ERROR,
          path,
          message: `dataset ${quotedName(value, path)} is not declared in DataSetIdentifierDeclarations (declared: ${listed(path)})`,
        });
      }
    }
    return out;
  },
};
