// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import { FormulaLayer } from '@cfq/core';
import type { FormulaDataset, FormulaPayloadBody } from '@cfq/core';

/** A two-dataset, one-dashboard body in the shape FormulaPayload.toBody produces. */
export const lineageBody: FormulaPayloadBody = {
  d: [
    {
      name: 'orders',
      title: 'Orders',
      steps: [
        { layer: FormulaLayer.SOURCE, label: 'orders_raw', sub: 'orders_raw' },
        { layer: FormulaLayer.DATAPREP, label: 'Join', sub: 'orders to customers' },
        { layer: FormulaLayer.SPICE, label: 'SPICE', sub: 'Daily at 06:00 UTC' },
      ],
      cols: [{ n: 'amount', t: 'Decimal', r: 'MEASURE' }],
      flt: 2,
      dashboard: 'sales',
    },
    {
      name: 'returns',
      title: 'Returns',
      steps: [
        { layer: FormulaLayer.SOURCE, label: 'returns_raw', sub: 'returns_raw' },
        { layer: FormulaLayer.SPICE, label: 'SPICE', sub: 'Daily at 07:00 UTC' },
      ],
      cols: [{ n: 'reason', t: 'String', r: 'DIMENSION' }],
      dashboard: 'sales',
    },
  ],
  dashboards: [
    {
      name: 'Sales',
      id: 'sales',
      sheets: ['Overview', 'Detail'],
      formulas: [{ n: 'net', t: 'Decimal', l: 'amount - refunds' }],
    },
  ],
  topics: [{ name: 'Sales questions', datasets: ['orders', 'returns'], questions: [] }],
  cadences: [{ n: 'Orders', s: 'Daily at 06:00 UTC' }],
};

/**
 * A body whose lineage fragment cannot fit a 2048-character ContentUrl. Labels are sha256 hex
 * digests, which zlib cannot shrink, so the fragment grows with the dataset count.
 */
export function oversizedBody(datasets = 60): FormulaPayloadBody {
  const d: FormulaDataset[] = Array.from({ length: datasets }, (_, index) => {
    const digest = createHash('sha256').update(`dataset-${index}`).digest('hex');
    return {
      name: `dataset_${index}`,
      title: `Dataset ${index}`,
      steps: [{ layer: FormulaLayer.SOURCE, label: digest, sub: digest }],
      cols: [],
      dashboard: 'sales',
    };
  });
  return { ...lineageBody, d, topics: [] };
}
