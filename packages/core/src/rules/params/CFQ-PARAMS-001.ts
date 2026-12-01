// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { awsNameNote, escapeName } from '../../expr/tokens';
import { dynamicTextParameterReferences, parameterReferences } from '../expr-text';
import { quotedName } from '../dataset/scopes';
import { quoted, underCredentials } from '../quote';
import { RuleSeverity } from '../types';
import type { IRule, RuleFinding } from '../types';
import { walk } from '../walk';
import { PARAMETER_KEYS, declaredParameterNames, declaresParameters } from './declared';

/** Keys whose string values are QuickSight expressions. */
export const EXPRESSION_KEYS = new Set([
  'Expression',
  'ConditionExpression',
  'ConditionalFormattingExpression',
]);

/**
 * The members whose string value names a parameter. A SourceParameterName under a sheet's ParameterControls is left to
 * CFQ-CONTROLS-002, which reports it with the control's id, so one defect is not reported twice. Anywhere else (a set-parameters
 * action's value, for one) no other rule reads it, so this one does.
 */
const CONTROL_SOURCE = /^\/Sheets\/\d+\/ParameterControls\//;

export const CFQ_PARAMS_001: IRule = {
  id: 'CFQ-PARAMS-001',
  severity: RuleSeverity.ERROR,
  summary:
    'Every parameter an expression reads (${name}), a text reads (<<$name>>) or a binding member names (ParameterName, DestinationParameterName, Parameter, and SourceParameterName outside a sheet parameter control) is declared in ParameterDeclarations; a ${name} in plain text counts as a read for CFQ-PARAMS-004 only.',
  check: (ctx) => {
    if (!declaresParameters(ctx)) return [];
    const declared = declaredParameterNames(ctx.definition);
    // Each name and the joined list are cut at the 200-character cap, as every other definition value a message prints.
    const list = (path: string) =>
      quoted([...declared].map(([name, at]) => quoted(name, at)).join(', ') || 'none', path);
    const out: RuleFinding[] = [];
    // A note says why no declaration could satisfy the read (an aws: name), so the message does not point at one. Under a
    // Credentials path the name is redacted, and a note would show its prefix, so there is none.
    const noteFor = (name: string, path: string): string | undefined =>
      underCredentials(path) ? undefined : awsNameNote(name);
    const report = (path: string, what: string, note?: string) =>
      out.push({
        ruleId: 'CFQ-PARAMS-001',
        severity: RuleSeverity.ERROR,
        path,
        message: `${what}, which ParameterDeclarations does not declare (${note ? `${note}; ` : ''}declared: ${list(path)})`,
      });
    walk(ctx.definition, (value, path, key) => {
      if (typeof value !== 'string' || typeof key !== 'string') return;
      if (EXPRESSION_KEYS.has(key)) {
        for (const name of new Set(parameterReferences(value))) {
          if (!declared.has(name)) {
            report(
              path,
              `expression reads parameter \${${quoted(escapeName(name), path)}}`,
              noteFor(name, path),
            );
          }
        }
        // `<<$name>>` inside an expression is a string literal, not a read of the parameter
        return;
      }
      // The declarations hold values, not reads: a default string is not a reference, a mapping names a dataset's own parameter.
      if (path.startsWith('/ParameterDeclarations/')) return;
      for (const name of new Set(dynamicTextParameterReferences(value))) {
        if (!declared.has(name)) report(path, `text reads parameter <<$${quoted(name, path)}>>`);
      }
      const binding =
        (PARAMETER_KEYS as readonly string[]).includes(key) &&
        !(key === 'SourceParameterName' && CONTROL_SOURCE.test(path));
      if (binding && !declared.has(value)) {
        report(path, `${key} names parameter ${quotedName(value, path)}`, noteFor(value, path));
      }
    });
    return out;
  },
};
