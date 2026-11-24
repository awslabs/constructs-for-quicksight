// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ColumnType, DataRole, FieldAgg } from '../../src/builders/field-ref';
import { Dashboard, QuickSightApp, ResourceType } from '../../src/constructs';
import { LayoutElementType } from '../../src/generated';
import { RuleEngine } from '../../src/rules';
import { RuleSeverity } from '../../src/types';
import { IVisual } from '../../src/visuals/base';
import { QsBarChart, QsComboChart, QsLineChart, QsWaterfall } from '../../src/visuals/charts';
import { Formats } from '../../src/visuals/formats';
import { QsFormulaTable } from '../../src/visuals/formula';
import { QsGaugeChart } from '../../src/visuals/gauge';
import { QsHeatMap } from '../../src/visuals/heatmap';
import {
  QsInsight,
  QsPageTitle,
  QsSectionHeader,
  QsSourceDataDate,
} from '../../src/visuals/insight';
import { QsKpi } from '../../src/visuals/kpi';
import { LayoutRef, QsGridLayout } from '../../src/visuals/layout';
import { QsCustomContent, QsRawVisual } from '../../src/visuals/other';
import { QsPivotTable } from '../../src/visuals/pivot';
import { QsScatterPlot } from '../../src/visuals/scatter';
import { QsSheet } from '../../src/visuals/sheet';
import { QsTable } from '../../src/visuals/tables';
import { QsTreeMap } from '../../src/visuals/treemap';
import { QsWordCloud } from '../../src/visuals/wordcloud';

const DS = 'Sales';
const DATASET_ARN = 'arn:aws:quicksight:us-east-1:123456789012:dataset/ds-1';
const cost: FieldAgg = {
  column: 'cost',
  agg: 'SUM',
  fmt: Formats.CURRENCY_USD,
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: DS,
};
const brand: FieldAgg = {
  column: 'brand',
  agg: '',
  label: 'Brand',
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: DS,
};
const every: Array<[string, IVisual]> = [
  [
    'QsKpi',
    new QsKpi({ title: 'k', datasetId: DS, value: cost, trendColumn: 'date', visualId: 'v-01' }),
  ],
  [
    'QsLineChart',
    new QsLineChart({
      title: 'l',
      datasetId: DS,
      categoryColumn: 'date',
      values: [cost],
      sortBy: 'date',
      visualId: 'v-02',
    }),
  ],
  [
    'QsBarChart',
    new QsBarChart({
      title: 'b',
      datasetId: DS,
      categoryColumn: 'brand',
      values: [cost],
      sortBy: 'cost',
      visualId: 'v-03',
    }),
  ],
  [
    'QsComboChart',
    new QsComboChart({
      title: 'c',
      datasetId: DS,
      categoryColumn: 'date',
      barValues: [cost],
      lineValues: [{ ...cost, column: 'sales' }],
      sortBy: 'date',
      visualId: 'v-04',
    }),
  ],
  [
    'QsWaterfall',
    new QsWaterfall({
      title: 'w',
      datasetId: DS,
      category: 'stage',
      value: cost,
      visualId: 'v-05',
    }),
  ],
  [
    'QsTable',
    new QsTable({
      title: 't',
      datasetId: DS,
      groupBy: [brand],
      values: [cost],
      sortColumn: 'cost',
      visualId: 'v-06',
    }),
  ],
  [
    'QsPivotTable',
    new QsPivotTable({
      title: 'p',
      datasetId: DS,
      rows: [brand],
      values: [cost],
      sortBy: 'cost',
      visualId: 'v-07',
    }),
  ],
  [
    'QsScatterPlot',
    new QsScatterPlot({
      title: 's',
      datasetId: DS,
      xColumn: 'cost',
      yColumn: 'sales',
      visualId: 'v-08',
    }),
  ],
  ['QsGaugeChart', new QsGaugeChart({ title: 'g', datasetId: DS, value: cost, visualId: 'v-09' })],
  [
    'QsHeatMap',
    new QsHeatMap({
      title: 'h',
      datasetId: DS,
      rowColumn: 'brand',
      columnColumn: 'region',
      value: cost,
      sortBy: 'brand',
      visualId: 'v-10',
    }),
  ],
  [
    'QsTreeMap',
    new QsTreeMap({
      title: 'tm',
      datasetId: DS,
      groupByColumn: 'brand',
      size: cost,
      sortBy: 'cost',
      visualId: 'v-11',
    }),
  ],
  [
    'QsWordCloud',
    new QsWordCloud({
      title: 'wc',
      datasetId: DS,
      groupByColumn: 'term',
      sortBy: 'term',
      visualId: 'v-12',
    }),
  ],
  [
    'QsInsight',
    new QsInsight({ narrative: '<narrative>x</narrative>', datasetId: DS, visualId: 'v-13' }),
  ],
  ['QsPageTitle', new QsPageTitle({ text: 'T', datasetId: DS, visualId: 'v-14' })],
  ['QsSectionHeader', new QsSectionHeader({ text: 'S', datasetId: DS, visualId: 'v-15' })],
  [
    'QsSourceDataDate',
    new QsSourceDataDate({ datasetId: DS, dateColumn: 'date', visualId: 'v-16' }),
  ],
  [
    'QsCustomContent',
    new QsCustomContent({
      url: 'https://example.com/logo.html',
      datasetId: DS,
      visualId: 'v-17',
    }),
  ],
  [
    'QsFormulaTable',
    new QsFormulaTable({
      jsonFilename: 'sales-0123456789ab.json',
      formulaName: 'Sales',
      datasetId: DS,
      visualId: 'v-18',
    }),
  ],
  [
    'QsRawVisual',
    new QsRawVisual({
      visual: new QsPageTitle({ text: 'raw', datasetId: DS, visualId: 'v-19' }).toVisual({
        sheetId: 's',
        containerWidthPx: 1920,
      }),
    }),
  ],
];

function runStandardEngine(
  app: QuickSightApp,
  id: string,
  definition: ConstructorParameters<typeof Dashboard>[2]['definition'],
) {
  const dashboard = new Dashboard(app, `D-${id}`, {
    resourceId: `d-${id}`,
    name: 'D',
    definition,
  });
  return RuleEngine.standard().run({
    resourceType: ResourceType.DASHBOARD,
    resourceId: dashboard.resourceId,
    resource: dashboard,
    definition: dashboard.toDefinition(),
    app,
  });
}

describe.each(every)('%s', (_name, visual) => {
  test('renders a definition the standard rule engine accepts without an ERROR finding', () => {
    const layout = new QsGridLayout().fullWidth(LayoutRef.visual(visual), 6);
    const sheet = new QsSheet({ name: `Sheet ${visual.visualId}`, visuals: [visual], layout });
    const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
    const findings = runStandardEngine(app, visual.visualId, {
      dataSetIdentifierDeclarations: [{ identifier: DS, dataSetArn: DATASET_ARN }],
      sheets: [sheet.toSheetDefinition()],
    });
    expect(findings.filter((f) => f.severity === RuleSeverity.ERROR)).toEqual([]);
  });
});

test('the standard engine refuses a definition with a repeated VisualId on one sheet (the control that the rows above are not vacuous)', () => {
  const body = () =>
    new QsPageTitle({ text: 'T', datasetId: DS, visualId: 'dup' }).toVisual({
      sheetId: 's-dup',
      containerWidthPx: 1920,
    });
  const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
  const findings = runStandardEngine(app, 'dup', {
    dataSetIdentifierDeclarations: [{ identifier: DS, dataSetArn: DATASET_ARN }],
    sheets: [
      {
        sheetId: 's-dup',
        name: 'Dup',
        visuals: [body(), body()],
        layouts: [
          {
            configuration: {
              gridLayout: {
                elements: [
                  {
                    elementId: 'dup',
                    elementType: LayoutElementType.VISUAL,
                    columnIndex: 0,
                    columnSpan: 36,
                    rowIndex: 0,
                    rowSpan: 6,
                  },
                ],
              },
            },
          },
        ],
      },
    ],
  });
  // The fixture declares its dataset with no schema, so the engine also reports the schema-less
  // dataset as a warning; the control is about errors: exactly one, the repeated id.
  expect(findings.filter((f) => f.severity === RuleSeverity.ERROR)).toEqual([
    expect.objectContaining({ ruleId: 'CFQ-LAYOUT-004', severity: RuleSeverity.ERROR }),
  ]);
  expect(findings.filter((f) => f.severity !== RuleSeverity.ERROR).map((f) => f.ruleId)).toEqual([
    'CFQ-DATASET-008',
  ]);
});
