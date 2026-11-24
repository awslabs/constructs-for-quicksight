// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { dynamicTextParameterReferences, parameterReferences } from '../expr-text';
import { quoted } from '../quote';
import { RuleSeverity } from '../types';
import type { IRule, RuleFinding } from '../types';
import { findKey, walk } from '../walk';
import { EXPRESSION_KEYS } from './CFQ-PARAMS-001';
import {
  PARAMETER_KEYS,
  declaredParameterNames,
  declaresParameters,
  mappedParameterNames,
} from './declared';

export const CFQ_PARAMS_004: IRule = {
  id: 'CFQ-PARAMS-004',
  severity: RuleSeverity.WARNING,
  summary: 'A declared parameter is read by an expression, a control or a filter.',
  check: (ctx) => {
    if (!declaresParameters(ctx)) return [];
    const declared = declaredParameterNames(ctx.definition);
    // A parameter mapped to a dataset parameter is read by the dataset.
    const used = mappedParameterNames(ctx.definition);
    walk(ctx.definition, (value, path, key) => {
      if (typeof value !== 'string' || path.startsWith('/ParameterDeclarations/')) return;
      for (const name of parameterReferences(value)) used.add(name);
      // `<<$name>>` inside an expression is a string literal, not a read of the parameter
      if (typeof key === 'string' && EXPRESSION_KEYS.has(key)) return;
      for (const name of dynamicTextParameterReferences(value)) used.add(name);
    });
    for (const key of PARAMETER_KEYS) {
      for (const { value } of findKey(ctx.definition, key)) {
        if (typeof value === 'string') used.add(value);
      }
    }
    const out: RuleFinding[] = [];
    for (const [name, path] of declared) {
      if (used.has(name)) continue;
      out.push({
        ruleId: 'CFQ-PARAMS-004',
        severity: RuleSeverity.WARNING,
        path,
        message: `parameter '${quoted(name, path)}' is declared but nothing reads it`,
      });
    }
    return out;
  },
};
