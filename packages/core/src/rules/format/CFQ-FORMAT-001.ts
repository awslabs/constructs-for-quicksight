// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { RuleSeverity } from '../../types';
import type { RuleFinding } from '../../types';
import { quoted } from '../quote';
import type { IRule } from '../types';
import { walk } from '../walk';
import { xmlProblem } from './xml';

const RICH_TEXT_TAILS = [
  '/Title/FormatText/RichText',
  '/Subtitle/FormatText/RichText',
  '/InsightConfiguration/CustomNarrative/Narrative',
];

export const CFQ_FORMAT_001: IRule = {
  id: 'CFQ-FORMAT-001',
  severity: RuleSeverity.ERROR,
  summary:
    'Visual titles, subtitles, insight narratives and text box contents are well-formed XML.',
  check: (ctx) => {
    const out: RuleFinding[] = [];
    walk(ctx.definition, (value, path) => {
      if (typeof value !== 'string') return;
      const isRich =
        RICH_TEXT_TAILS.some((t) => path.endsWith(t)) ||
        /^\/Sheets\/\d+\/TextBoxes\/\d+\/Content$/.test(path);
      if (!isRich) return;
      const problem = xmlProblem(value, (name) => quoted(name, path));
      if (problem) {
        out.push({
          ruleId: 'CFQ-FORMAT-001',
          severity: RuleSeverity.ERROR,
          path,
          message: `rich text is not well-formed XML: ${problem}`,
        });
      }
    });
    return out;
  },
};
