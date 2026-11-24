// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaLayer } from '@cfq/core';
import type { LineageGraph } from '../../src';

/**
 * A small family's formula payload body, built the way core's FormulaPayload.toBody() builds one
 * and with the shape of a real family: three datasets, one with a filter and a
 * calculated column, a dashboard over two of them with two sheets and two formulas, a second
 * dashboard over the third with one sheet and no formula, a topic, and two cadences (one with the
 * schedule expression in the EventBridge wrapper form, one with a label only). Step layers are
 * core's FormulaLayer values (source, dataprep, spice on the wire). Columns are in the page's
 * dictionary encoding: a calculated column has t "Calc", a joined column's d starts "(joined) ",
 * and the third dataset's one column carries no d at all (the member is optional on the wire).
 * Every field that must NOT reach the swimlane payload carries a SENTINEL, so its absence is a
 * measurement and not a blind instrument. The topic's `questions` member is core's and is not
 * read by the projection.
 */
export const SENTINEL = 'zqsentinel';

const { SOURCE: source, DATAPREP: dataprep, SPICE: spice } = FormulaLayer;

export const graph: LineageGraph = {
  d: [
    {
      name: 'orders',
      title: 'Orders',
      steps: [
        { layer: source, label: 'orders', sub: 'sales' },
        { layer: dataprep, label: 'Rename', sub: '3 cols' },
        { layer: dataprep, label: 'LEFT JOIN', sub: 'products (+1)' },
        { layer: dataprep, label: 'CreateColumns', sub: '1 fields' },
        { layer: spice, label: 'orders', sub: '5 cols, 1 calc, 1 filters' },
      ],
      cols: [
        { n: 'Order Id', t: 'STRING', r: 'DIMENSION', d: `${SENTINEL} order id` },
        { n: 'Order Date', t: 'DATETIME', r: 'DIMENSION', d: '' },
        { n: 'Units', t: 'INTEGER', r: 'MEASURE', d: '' },
        { n: 'Product Name', t: 'STRING', r: 'DIMENSION', d: '(joined) from products' },
        {
          n: 'Net Units',
          t: 'Calc',
          r: 'MEASURE',
          d: '{Units} - 1',
          l: `\\text{${SENTINEL}} - 1`,
        },
      ],
      flt: 1,
      dashboard: 'sales',
    },
    {
      name: 'returns',
      title: 'Returns',
      steps: [
        { layer: source, label: 'returns', sub: 'sales' },
        { layer: spice, label: 'returns', sub: '2 cols' },
      ],
      cols: [
        { n: 'Return Id', t: 'STRING', r: 'DIMENSION', d: '' },
        { n: 'Amount', t: 'DECIMAL', r: 'MEASURE', d: '' },
      ],
      dashboard: 'sales',
    },
    {
      name: 'inventory',
      title: 'inventory',
      steps: [
        { layer: source, label: 'inventory', sub: 'ops' },
        { layer: spice, label: 'inventory', sub: '1 cols' },
      ],
      // No `d`: core's FormulaColumn.d is optional, so a producer with no description writes none.
      cols: [{ n: 'On Hand', t: 'INTEGER', r: 'MEASURE' }],
      dashboard: 'ops',
    },
  ],
  dashboards: [
    {
      name: 'Sales',
      id: 'sales',
      sheets: ['Overview', 'Detail'],
      formulas: [
        { n: 'Return Rate', t: 'Calc', l: `\\frac{${SENTINEL}}{x}` },
        { n: 'Net Revenue', t: '', l: 'a - b' },
      ],
    },
    { name: 'Operations', id: 'ops', sheets: ['Stock'], formulas: [] },
  ],
  topics: [{ name: 'Sales Q&A', datasets: ['orders'], questions: [] }],
  cadences: [
    { n: 'Orders', s: 'Daily at 06:00 UTC', cron: 'cron(0 6 * * ? *)' },
    { n: 'Returns', s: 'Every 1 day' },
  ],
};
