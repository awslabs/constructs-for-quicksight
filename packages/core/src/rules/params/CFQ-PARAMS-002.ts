// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { asArray, asRecord } from '../layout/grid';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import { RuleSeverity } from '../types';
import type { IRule, RuleFinding } from '../types';
import { DECLARATION_KINDS, declaresParameters } from './declared';

const NAME = /^[a-zA-Z0-9]+$/;
const finding = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-PARAMS-002',
  severity: RuleSeverity.ERROR,
  path,
  message,
});

export const CFQ_PARAMS_002: IRule = {
  id: 'CFQ-PARAMS-002',
  severity: RuleSeverity.ERROR,
  summary:
    'Each parameter declaration has exactly one typed member, an alphanumeric Name, and no name is declared twice.',
  check: (ctx) => {
    if (!declaresParameters(ctx)) return [];
    const out: RuleFinding[] = [];
    const seen = new Map<string, string>();
    asArray(ctx.definition.ParameterDeclarations).forEach((declaration, i) => {
      const decl = asRecord(declaration) ?? {};
      const kinds = DECLARATION_KINDS.filter((k) => asRecord(decl[k]));
      const at = pointer('ParameterDeclarations', i);
      if (kinds.length === 0) {
        out.push(finding(at, `parameter declaration has none of ${DECLARATION_KINDS.join(', ')}`));
        return;
      }
      if (kinds.length > 1) {
        out.push(
          finding(
            at,
            `parameter declaration has ${kinds.length} typed members (${kinds.join(', ')}); exactly one is allowed`,
          ),
        );
        return;
      }
      const name = asRecord(decl[kinds[0]])?.Name;
      const path = pointer('ParameterDeclarations', i, kinds[0], 'Name');
      if (typeof name !== 'string' || !NAME.test(name)) {
        out.push(
          finding(path, `parameter name '${quoted(name, path)}' does not match ^[a-zA-Z0-9]+$`),
        );
      }
      if (typeof name !== 'string') return;
      const prior = seen.get(name);
      if (prior) {
        out.push(finding(path, `parameter '${quoted(name, path)}' is also declared at ${prior}`));
      } else {
        seen.set(name, path);
      }
    });
    return out;
  },
};
