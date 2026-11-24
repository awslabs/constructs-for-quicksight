// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '../../constructs/resource';
import type { ParameterSchema } from '../../expr';
import { QsType } from '../../types';
import type { RuleFinding } from '../../types';
import { asArray, asRecord } from '../layout/grid';
import { DECLARATION_KINDS } from '../params/declared';
import type { RuleContext } from '../types';

const DECLARATION_TYPE: { [kind in (typeof DECLARATION_KINDS)[number]]: QsType } = {
  StringParameterDeclaration: QsType.STRING,
  DateTimeParameterDeclaration: QsType.DATETIME,
  DecimalParameterDeclaration: QsType.DECIMAL,
  IntegerParameterDeclaration: QsType.INTEGER,
};

/** The parameters a dashboard or analysis declares, typed by the kind of each declaration. */
export function parameterSchemas(definition: RuleContext['definition']): ParameterSchema[] {
  const out: ParameterSchema[] = [];
  for (const entry of asArray(definition.ParameterDeclarations)) {
    const declaration = asRecord(entry);
    if (!declaration) continue;
    for (const kind of DECLARATION_KINDS) {
      const body = asRecord(declaration[kind]);
      if (typeof body?.Name === 'string') {
        out.push({
          name: body.Name,
          qsType: DECLARATION_TYPE[kind],
          multiValue: body.ParameterValueType === 'MULTI_VALUED',
        });
      }
    }
  }
  return out;
}

/**
 * True for a validator finding that another rule reports for the same text: an unknown column belongs to the
 * DATASET rules everywhere, and an undeclared parameter to the PARAMS rules on a dashboard or analysis, the two resource
 * kinds they cover. Any other kind has no PARAMS rule, so its undeclared parameters stay with the expression rule.
 */
export function isOwnedElsewhere(f: RuleFinding, resourceType: ResourceType): boolean {
  if (f.ruleId === 'CFQ-EXPR-001') return true;
  return (
    f.ruleId === 'CFQ-EXPR-002' &&
    (resourceType === ResourceType.DASHBOARD || resourceType === ResourceType.ANALYSIS)
  );
}
