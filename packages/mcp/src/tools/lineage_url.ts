// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import { CONTENT_URL_MAX, ContentUrlTooLongError, lineagePayload } from '@cfq/widgets';
import type { SwimlanePayload } from '@cfq/widgets';
import type { FormulaPayloadBody } from '@cfq/core';
import { defineTool } from './types';
import { datasetNamesSchema, datasetSelection, lineageBodySchema } from './lineage_payload';
import { failError, ok } from '../result';

/** Encodes the fragment once and makes the payload hand that same string to every later encode(), so budget() and the URL read one encoding. */
function encodeOnce(payload: SwimlanePayload): string {
  const fragment = payload.encode();
  payload.encode = () => fragment;
  return fragment;
}

export const lineageUrlTool = defineTool({
  name: 'lineage_url',
  title: 'Build the lineage viewer URL for a dashboard and measure it against the ContentUrl limit',
  description: `Appends the lineage fragment of one dashboard to viewerUrl and returns the URL with its length budget { used, remaining, tight, limit }; tight is true when the URL fits with fewer than a few hundred characters to spare. datasetNames, when given, selects those datasets as lineage_payload does, so a narrowed URL can be measured. viewerUrl is a literal https URL, a bare placeholder such as \${lineage_viewer_url}, or a CDK token string whose text around the token is an https URL; for a token, assumedViewerUrlLength is the length the token expands to at deploy and is required. A URL over the ${CONTENT_URL_MAX}-character ContentUrl limit is an error result named ContentUrlTooLongError that still carries the budget. Arguments over 5 MiB of JSON are refused. Offline; writes no file.`,
  inputSchema: z.strictObject({
    body: lineageBodySchema,
    dashboardId: z.string().min(1),
    viewerUrl: z.string().min(1),
    assumedViewerUrlLength: z.number().int().min(1).optional(),
    datasetNames: datasetNamesSchema,
  }),
  network: 'none',
  requiresAllowApply: false,
  async handler({ body, dashboardId, viewerUrl, assumedViewerUrlLength, datasetNames }) {
    const payload = lineagePayload(
      body as FormulaPayloadBody,
      dashboardId,
      datasetSelection(datasetNames),
    );
    const fragment = encodeOnce(payload);
    const options = assumedViewerUrlLength === undefined ? {} : { assumedViewerUrlLength };
    const measured = payload.budget(viewerUrl, options);
    const budget = {
      used: measured.used,
      remaining: measured.remaining,
      tight: measured.tight,
      limit: CONTENT_URL_MAX,
    };
    if (measured.remaining < 0) {
      const failed = failError(new ContentUrlTooLongError(measured));
      return { ...failed, structuredContent: { ...failed.structuredContent, budget } };
    }
    return ok({ url: viewerUrl + fragment, budget });
  },
});
