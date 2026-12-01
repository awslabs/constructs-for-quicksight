// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  dynamicTextParameterReferences,
  parameterReferences,
  textParameterReferences,
} from '../expr-text';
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
  summary:
    "A declared parameter is read by an expression, a control or a filter, or named by a text as <<$name>> or ${name} (a title, a URL or an action's text).",
  check: (ctx) => {
    if (!declaresParameters(ctx)) return [];
    const declared = declaredParameterNames(ctx.definition);
    // A parameter mapped to a dataset parameter is read by the dataset.
    const used = mappedParameterNames(ctx.definition);
    walk(ctx.definition, (value, path, key) => {
      if (typeof value !== 'string' || path.startsWith('/ParameterDeclarations/')) return;
      // An expression reads a parameter as ${name}, $name or $aws:name, its comments left out. A text (a title, a URL, an
      // action's text) reads one as <<$name>>. A `${name}` in a text counts as a read too: counting it keeps this warning
      // conservative, so it stays silent for a parameter that a text names. CFQ-PARAMS-001 does not require that `${name}` to be
      // declared, since the CDK placeholder layer fills the same spelling (`${cfq:dataset:<identifier>}`) at synth, before the
      // service reads the text. Whether the service itself reads a `${name}` in a text is not confirmed; a measurement can
      // strengthen or flip this reading later. In a text a bare `$word` is plain text, and a `//` is not a comment.
      const isExpression = typeof key === 'string' && EXPRESSION_KEYS.has(key);
      const reads = isExpression ? parameterReferences(value) : textParameterReferences(value);
      for (const name of reads) used.add(name);
      // `<<$name>>` inside an expression is a string literal, not a read of the parameter
      if (isExpression) return;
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
