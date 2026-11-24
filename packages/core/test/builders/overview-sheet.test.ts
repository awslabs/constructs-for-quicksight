// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import type { DashboardSpec } from '../../src/builders/dashboard-definition';
import type { DatasetSpec } from '../../src/builders/dataset-definition';
import { ColumnType, DataRole } from '../../src/builders/field-ref';
import { OVERVIEW_SHEET_KEY } from '../../src/builders/filter-builder';
import { FormulaPayload, OverviewSheet } from '../../src/builders/overview-sheet';
import { FormulaFile } from '../../src/formula/file';
import { QsFormulaTable } from '../../src/visuals/formula';

const sales: DatasetSpec = {
  name: 'Sales',
  title: 'Sales by day',
  identifier: 'Sales',
  columns: [
    {
      name: 'cost',
      friendlyName: 'Ad Spend',
      columnType: ColumnType.DECIMAL,
      dataRole: DataRole.MEASURE,
      description: 'Spend',
    },
  ],
  joinedColumns: [
    {
      name: 'brand',
      friendlyName: 'Brand',
      columnType: ColumnType.STRING,
      dataRole: DataRole.DIMENSION,
      description: 'Brand',
      isJoined: true,
    },
  ],
  calculatedFields: [
    {
      name: 'cpc',
      friendlyName: 'Cost per Click',
      expression: '{Ad Spend}/{Clicks}',
      latex: '\\frac{Spend}{Clicks}',
      columnType: ColumnType.DECIMAL,
    },
  ],
  datasetCalculatedFields: [
    { name: 'net', friendlyName: 'Net', expression: '{a}-{b}', explain: 'a minus b' },
  ],
  filters: [{ column: 'brand' }],
  parameters: [],
  naReasons: ['discontinued'],
};
const dash: DashboardSpec = {
  name: 'Sales Dash',
  title: 'Sales',
  description: 'Sales performance',
  datasets: ['Sales'],
  sheets: [
    { name: 'sheet_overview', title: 'Overview', description: 'Totals' },
    { name: 'sheet_detail', title: 'Detail', description: 'Rows' },
  ],
  parameters: [],
  calculatedFields: [
    {
      name: 'roas',
      friendlyName: 'ROAS',
      expression: '{Sales}/{Ad Spend}',
      latex: '\\frac{Sales}{Spend}',
      columnType: ColumnType.DECIMAL,
    },
  ],
};

test('payload shape', () => {
  const body = FormulaPayload.toBody([sales], dash, [
    {
      name: 'Nightly load',
      schedule: 'Daily at 11:00 UTC',
      cronExpression: 'cron(0 11 * * ? *)',
      sourceTable: 'analytics.sales',
      dateColumn: 'day',
    },
  ]);
  expect(body).toEqual({
    d: [
      {
        name: 'Sales',
        title: 'Sales by day',
        dashboard: 'Sales Dash',
        flt: 1,
        steps: [
          { layer: 'source', label: 'Sales', sub: 'Sales' },
          { layer: 'dataprep', label: 'LEFT JOIN', sub: '+1 joined' },
          { layer: 'dataprep', label: 'CreateColumns', sub: '1 fields' },
          { layer: 'spice', label: 'Sales', sub: '3 cols, 1 calc, 1 filters' },
        ],
        cols: [
          { n: 'Ad Spend', t: 'DECIMAL', r: 'MEASURE', d: 'Spend' },
          { n: 'Brand', t: 'STRING', r: 'DIMENSION', d: '(joined) Brand' },
          { n: 'Net', t: 'Calc', r: 'MEASURE', d: 'a minus b' },
        ],
      },
    ],
    dashboards: [
      {
        name: 'Sales',
        id: 'Sales Dash',
        sheets: ['Overview', 'Detail'],
        // the dataset's own analysis-level field first, with its dataset, then the dashboard's
        formulas: [
          { n: 'Cost per Click', t: 'DECIMAL', l: '\\frac{Spend}{Clicks}', dataset: 'Sales' },
          { n: 'ROAS', t: 'DECIMAL', l: '\\frac{Sales}{Spend}' },
        ],
      },
    ],
    topics: [],
    cadences: [
      {
        n: 'Nightly load',
        s: 'Daily at 11:00 UTC',
        cron: 'cron(0 11 * * ? *)',
        source: 'analytics.sales',
        dateCol: 'day',
      },
    ],
  });
});

test('a cadence without a cron expression carries no cron member', () => {
  expect(
    FormulaPayload.toBody([sales], dash, [{ name: 'Ad hoc', schedule: 'On demand' }]).cadences,
  ).toEqual([{ n: 'Ad hoc', s: 'On demand' }]);
});

test('a source label replaces the identifier under the source step, for the dataset it names only', () => {
  const body = FormulaPayload.toBody([sales], dash, [], { Sales: 'analytics.sales' });
  expect(body.d[0].steps[0]).toEqual({
    layer: 'source',
    label: 'Sales',
    sub: 'analytics.sales',
  });
  expect(FormulaPayload.toBody([sales], dash, [], { Other: 'x' }).d[0].steps[0].sub).toBe('Sales');
});

test('file name and compact JSON are FormulaFile.fileName and FormulaFile.serialize, the one implementation', () => {
  const body = FormulaPayload.toBody([sales], dash);
  const json = FormulaPayload.compactJson(body);
  expect(JSON.parse(json)).toEqual(body); // same content; the keys are written sorted, not in build order
  expect(json).toBe(FormulaFile.serialize({ ...body }));
  expect(FormulaPayload.fileName('Sales Dash', body)).toBe(
    FormulaFile.fileName('Sales Dash', { ...body }),
  );
  expect(FormulaPayload.fileName('Sales Dash', body)).toBe(
    `sales-dash-${createHash('sha256').update(json).digest('hex').slice(0, 12)}.json`,
  );
  expect(new RegExp(FormulaFile.PATTERN).test(FormulaPayload.fileName('Sales Dash', body))).toBe(
    true,
  );
});

test('overview sheet: logo, brand and title text, description, sheet list, N/A banner, data dictionary heading and the formula widget', () => {
  const file = FormulaPayload.fileName('Sales Dash', FormulaPayload.toBody([sales], dash));
  const sheet = new OverviewSheet({
    dashboard: dash,
    datasetId: 'Sales',
    brandTitle: 'Example Co',
    naReasons: ['discontinued', 'not yet listed'],
    formulaJsonFilename: file,
  }).toSheet();
  expect(sheet.name).toBe('Overview');
  expect(sheet.sheetKey).toBe('sheet_auto_overview');
  expect(sheet.sheetKey).toBe(OVERVIEW_SHEET_KEY);
  expect(sheet.sheetId).toBe('sheet-overview-generated');
  expect(sheet.sheetId).toBe(OverviewSheet.SHEET_ID); // explicit, so a user sheet named "Overview" (sheet-overview-<hash>) cannot collide with it
  expect((sheet.visuals[1] as QsFormulaTable).stableKey).toBe('Sales Dash'); // the widget's key is the dashboard name the file was made from, not the hashed file name
  const def = sheet.toSheetDefinition();
  expect(def.visuals!.map((v) => Object.keys(v)[0])).toEqual([
    'customContentVisual',
    'customContentVisual',
  ]);
  expect(def.visuals![1].customContentVisual!.chartConfiguration!.contentUrl).toBe(
    `\${katex_widget_url}?table=../formulas/${file}`,
  );
  expect(def.textBoxes!.map((t) => t.sheetTextBoxId)).toEqual([
    'tb-0001',
    'tb-0002',
    'tb-0003',
    'tb-0004',
    'tb-0005',
  ]);
  expect(def.textBoxes![0].content).toBe(
    '<text-box>\n  <block align="center">\n    <inline font-size="40px"><b>Example Co</b></inline>\n  </block>\n  <br/>\n  <block align="center">\n    <inline font-size="24px">Sales</inline>\n  </block>\n</text-box>',
  );
  expect(def.textBoxes![2].content).toContain('<block>• <b>Overview</b> - Totals</block>');
  expect(def.textBoxes![3].content).toBe(
    '<text-box><block align="center"><inline font-size="13px" color="Accent">N/A refers to fields from items which are discontinued or not yet listed.</inline></block></text-box>',
  );
  expect(def.textBoxes![4].content).toContain('<b>Data Dictionary</b>');
  const els = def.layouts![0].configuration.gridLayout!.elements.map((e) => [
    e.elementId,
    e.columnIndex,
    e.rowIndex,
    e.columnSpan,
    e.rowSpan,
  ]);
  expect(els).toEqual([
    [def.visuals![0].customContentVisual!.visualId, 9, 0, 18, 5],
    ['tb-0001', 0, 5, 36, 3],
    ['tb-0002', 0, 8, 20, 3],
    ['tb-0003', 20, 8, 16, 3],
    ['tb-0004', 2, 11, 32, 2],
    ['tb-0005', 0, 13, 36, 2],
    [def.visuals![1].customContentVisual!.visualId, 0, 15, 36, 21],
  ]);
});

test('without a brand title the first text box carries only the dashboard title; without a formula file there is no widget', () => {
  const def = new OverviewSheet({ dashboard: dash, datasetId: 'Sales' })
    .toSheet()
    .toSheetDefinition();
  expect(def.textBoxes![0].content).toBe(
    '<text-box>\n  <block align="center">\n    <inline font-size="24px">Sales</inline>\n  </block>\n</text-box>',
  );
  expect(def.visuals).toHaveLength(1);
  expect(def.textBoxes).toHaveLength(3);
});
