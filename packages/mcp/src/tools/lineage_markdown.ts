// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import type { FormulaPayloadBody } from '@cfq/core';
import { LineageMarkdown } from '@cfq/widgets';
import { defineTool } from './types';
import { lineageBodySchema } from './lineage_payload';
import { ok } from '../result';

export const lineageMarkdownTool = defineTool({
  name: 'lineage_markdown',
  title: 'Render formula payload bodies as dataset and dashboard lineage tables',
  description:
    'Renders two markdown tables from formula payload bodies alone: each dataset with its source tables, joins and dashboards, and each dashboard with its datasets. ' +
    'Give exactly one of body (one dashboard) or bodies (several, as core produces one per dashboard; a dataset shared by several dashboards is one row listing each of them). ' +
    'Arguments over 5 MiB of JSON are refused. Nothing outside the bodies is read. Offline; writes no file.',
  inputSchema: z
    .strictObject({
      body: lineageBodySchema.optional(),
      bodies: z.array(lineageBodySchema).min(1).optional(),
    })
    .refine((input) => (input.body === undefined) !== (input.bodies === undefined), {
      message: 'give exactly one of body or bodies',
      path: ['bodies'],
    }),
  network: 'none',
  requiresAllowApply: false,
  async handler({ body, bodies }) {
    if (bodies !== undefined) {
      return ok({ markdown: LineageMarkdown.renderAll(bodies as FormulaPayloadBody[]) });
    }
    return ok({ markdown: LineageMarkdown.render(body as FormulaPayloadBody) });
  },
});
