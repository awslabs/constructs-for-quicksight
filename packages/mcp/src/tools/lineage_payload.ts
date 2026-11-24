// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import { FormulaLayer } from '@cfq/core';
import type { FormulaPayloadBody } from '@cfq/core';
import { lineagePayload } from '@cfq/widgets';
import { defineTool } from './types';
import { ok } from '../result';

/**
 * The formula payload body FormulaPayload.toBody produces, key for key. Every object is strict, so a
 * misspelled key is refused by name instead of being dropped on its way to the projection.
 */
export const lineageBodySchema = z.strictObject({
  d: z.array(
    z.strictObject({
      name: z.string().min(1),
      title: z.string(),
      steps: z.array(
        z.strictObject({
          layer: z.enum(FormulaLayer),
          label: z.string(),
          sub: z.string(),
        }),
      ),
      cols: z.array(
        z.strictObject({
          n: z.string(),
          t: z.string(),
          r: z.string(),
          d: z.string().optional(),
          l: z.string().optional(),
        }),
      ),
      flt: z.number().int().nonnegative().optional(),
      dashboard: z.string(),
    }),
  ),
  dashboards: z.array(
    z.strictObject({
      name: z.string(),
      id: z.string().min(1),
      sheets: z.array(z.string()),
      formulas: z.array(
        z.strictObject({
          n: z.string(),
          t: z.string(),
          l: z.string(),
          dataset: z.string().optional(),
        }),
      ),
    }),
  ),
  topics: z.array(
    z.strictObject({
      name: z.string(),
      datasets: z.array(z.string()),
      questions: z.array(z.string()),
    }),
  ),
  cadences: z.array(
    z.strictObject({
      n: z.string(),
      s: z.string(),
      cron: z.string().optional(),
      source: z.string().optional(),
      dateCol: z.string().optional(),
    }),
  ),
});

/** The optional dataset selection both lineage_payload and lineage_url take: at least one name when given, so an empty list is an input error and never a request for every dataset. */
export const datasetNamesSchema = z.array(z.string().min(1)).min(1).optional();

/**
 * The widgets projection takes a map from dataset name to display title; an empty title falls back to the body's own.
 * With no names it takes nothing, and the projection then selects the datasets of the requested dashboard.
 */
export function datasetSelection(
  names: readonly string[] | undefined,
): { [name: string]: string } | undefined {
  if (names === undefined) return undefined;
  return Object.fromEntries(names.map((name) => [name, '']));
}

export const lineagePayloadTool = defineTool({
  name: 'lineage_payload',
  title: 'Project a formula payload body onto the lineage viewer payload',
  description:
    'Projects the formula payload body of one dashboard onto the three keys the lineage viewer reads (d, dashboards, topics) and encodes it as the URL fragment the viewer consumes (#v=1&l=...). datasetNames, when given, selects those datasets in the body order; otherwise the datasets whose dashboard is dashboardId. Arguments over 5 MiB of JSON are refused. Offline; writes no file and returns no HTML.',
  inputSchema: z.strictObject({
    body: lineageBodySchema,
    dashboardId: z.string().min(1),
    datasetNames: datasetNamesSchema,
  }),
  network: 'none',
  requiresAllowApply: false,
  async handler({ body, dashboardId, datasetNames }) {
    const payload = lineagePayload(
      body as FormulaPayloadBody,
      dashboardId,
      datasetSelection(datasetNames),
    );
    return ok({ swimlane: payload.toJSON(), fragment: payload.encode() });
  },
});
