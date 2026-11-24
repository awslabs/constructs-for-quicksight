// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '../../src/constructs';
import { RuleContext } from '../../src/rules/types';
import { ColumnSchema, QsType } from '../../src/types';

export { ResourceType };

/** A detached context, the shape `cfq validate` and the MCP tools build: no `resource`, no `app`. */
export function ctx(
  definition: { [key: string]: unknown },
  opts: {
    resourceType?: ResourceType;
    resourceId?: string;
    datasetSchemas?: { [identifier: string]: ColumnSchema[] };
    knownDatasetIdentifiers?: string[];
    schema?: ColumnSchema[];
  } = {},
): RuleContext {
  return {
    resourceType: opts.resourceType ?? ResourceType.DASHBOARD,
    resourceId: opts.resourceId ?? 'res-1',
    definition,
    schema: opts.schema,
    datasetSchemas: opts.datasetSchemas,
    knownDatasetIdentifiers: opts.knownDatasetIdentifiers,
  };
}

export const ORDERS: ColumnSchema[] = [
  { name: 'Region', qsType: QsType.STRING },
  { name: 'Region Color', qsType: QsType.STRING },
  { name: 'Amount', qsType: QsType.DECIMAL },
  { name: 'Order Date', qsType: QsType.DATETIME },
];
export const SHIPMENTS: ColumnSchema[] = [
  { name: 'Region', qsType: QsType.STRING },
  { name: 'Start Date', qsType: QsType.DATETIME },
  { name: 'Units', qsType: QsType.INTEGER },
];

export function column(dataset: string, name: string) {
  return { DataSetIdentifier: dataset, ColumnName: name };
}

export interface TableOpts {
  id?: string;
  dataset?: string;
  groupBy?: string[];
  values?: Array<{ column: string; agg?: string; fieldId?: string }>;
  condfmt?: string[];
  unaggregated?: boolean;
  title?: string;
  subtitle?: string;
}

/** One TableVisual in the shape `toDefinition()` emits. */
export function tableVisual(o: TableOpts = {}) {
  const dataset = o.dataset ?? 'Orders';
  const wellKey = o.unaggregated ? 'TableUnaggregatedFieldWells' : 'TableAggregatedFieldWells';
  const wells: { [key: string]: unknown } = {};
  if (!o.unaggregated) {
    wells.GroupBy = (o.groupBy ?? ['Region']).map((c) => ({
      CategoricalDimensionField: { FieldId: `${c}.gb`, Column: column(dataset, c) },
    }));
  }
  wells.Values = (o.values ?? [{ column: 'Amount', agg: 'SUM' }]).map((v) => ({
    NumericalMeasureField: {
      FieldId: v.fieldId ?? `${v.column}.val`,
      Column: column(dataset, v.column),
      ...(v.agg ? { AggregationFunction: { SimpleNumericalAggregation: v.agg } } : {}),
    },
  }));
  const body: { [key: string]: unknown } = {
    VisualId: o.id ?? 'v-table-1',
    ChartConfiguration: { FieldWells: { [wellKey]: wells } },
  };
  if (o.title) body.Title = { Visibility: 'VISIBLE', FormatText: { RichText: o.title } };
  if (o.subtitle) body.Subtitle = { Visibility: 'VISIBLE', FormatText: { RichText: o.subtitle } };
  if (o.condfmt) {
    body.ConditionalFormatting = {
      ConditionalFormattingOptions: o.condfmt.map((expression) => ({
        Cell: {
          FieldId: 'Amount.val',
          TextFormat: { BackgroundColor: { Solid: { Expression: expression, Color: '#FFFFFF' } } },
        },
      })),
    };
  }
  return { TableVisual: body };
}

/**
 * One ScatterPlotVisual with UNAGGREGATED wells, in the shape `toDefinition()` emits: the axes are numerical dimension fields and
 * `Size` is the one MeasureField list the schema places in an unaggregated well (TableUnaggregatedFieldWells.Values holds
 * UnaggregatedFields, not MeasureFields). `size` leaves `AggregationFunction` out unless `agg` is given.
 */
export function scatterVisual(
  o: { id?: string; dataset?: string; size?: { column: string; agg?: string } } = {},
) {
  const dataset = o.dataset ?? 'Orders';
  const size = o.size ?? { column: 'Amount' };
  return {
    ScatterPlotVisual: {
      VisualId: o.id ?? 'v-scatter-1',
      ChartConfiguration: {
        FieldWells: {
          ScatterPlotFieldWells: {
            ScatterPlotUnaggregatedFieldWells: {
              XAxis: [
                {
                  NumericalDimensionField: {
                    FieldId: 'Amount.x',
                    Column: column(dataset, 'Amount'),
                  },
                },
              ],
              YAxis: [
                {
                  NumericalDimensionField: { FieldId: 'Units.y', Column: column(dataset, 'Units') },
                },
              ],
              Size: [
                {
                  NumericalMeasureField: {
                    FieldId: `${size.column}.size`,
                    Column: column(dataset, size.column),
                    ...(size.agg
                      ? { AggregationFunction: { SimpleNumericalAggregation: size.agg } }
                      : {}),
                  },
                },
              ],
            },
          },
        },
      },
    },
  };
}

export function gridElement(
  elementId: string,
  col: number,
  row: number,
  colSpan: number,
  rowSpan: number,
  elementType = 'VISUAL',
) {
  return {
    ElementId: elementId,
    ElementType: elementType,
    ColumnIndex: col,
    RowIndex: row,
    ColumnSpan: colSpan,
    RowSpan: rowSpan,
  };
}

export function sheet(
  o: {
    id?: string;
    name?: string;
    visuals?: unknown[];
    elements?: unknown[];
    textBoxes?: unknown[];
    filterControls?: unknown[];
    parameterControls?: unknown[];
    controlElements?: unknown[];
  } = {},
) {
  const visuals = o.visuals ?? [tableVisual()];
  const elements =
    o.elements ??
    visuals.map((v, i) =>
      gridElement(
        Object.values(v as { [key: string]: { VisualId: string } })[0]!.VisualId,
        0,
        i * 6,
        36,
        6,
      ),
    );
  const s: { [key: string]: unknown } = {
    SheetId: o.id ?? 'sheet-1',
    Name: o.name ?? 'Sheet 1',
    Visuals: visuals,
    Layouts: [{ Configuration: { GridLayout: { Elements: elements } } }],
  };
  if (o.textBoxes) s.TextBoxes = o.textBoxes;
  if (o.filterControls) s.FilterControls = o.filterControls;
  if (o.parameterControls) s.ParameterControls = o.parameterControls;
  if (o.controlElements) {
    s.SheetControlLayouts = [{ Configuration: { GridLayout: { Elements: o.controlElements } } }];
  }
  return s;
}

/** The placeholder a DataSetIdentifierDeclaration's `dataSetArn` defaults to; an identifier that is no key of `datasetSchemas` is what CFQ-DATASET-004 flags. */
export const datasetPlaceholder = (identifier: string) => '${cfq:dataset:' + identifier + '}';

/** A dashboard whose declarations carry resolved arns (the shape synth leaves when every identifier names a DataSet and the app has an account and a region); `unresolved` names identifiers left at the placeholder. */
export function dashboard(
  o: {
    sheets?: unknown[];
    datasets?: string[];
    unresolved?: string[];
    calculatedFields?: Array<{ name: string; dataset: string; expression: string }>;
    parameters?: unknown[];
    filterGroups?: unknown[];
  } = {},
) {
  const datasets = o.datasets ?? ['Orders'];
  const d: { [key: string]: unknown } = {
    DataSetIdentifierDeclarations: datasets.map((id) => ({
      Identifier: id,
      DataSetArn: o.unresolved?.includes(id)
        ? datasetPlaceholder(id)
        : `arn:aws:quicksight:us-east-1:123456789012:dataset/${id}`,
    })),
    Sheets: o.sheets ?? [sheet()],
  };
  if (o.calculatedFields) {
    d.CalculatedFields = o.calculatedFields.map((f) => ({
      Name: f.name,
      DataSetIdentifier: f.dataset,
      Expression: f.expression,
    }));
  }
  if (o.parameters) d.ParameterDeclarations = o.parameters;
  if (o.filterGroups) d.FilterGroups = o.filterGroups;
  return d;
}

export function dateTimeParameter(
  name: string,
  o: { rolling?: { expression: string; dataset: string }; staticValues?: unknown[] } = {},
) {
  const decl: { [key: string]: unknown } = { Name: name, TimeGranularity: 'DAY' };
  if (o.rolling) {
    decl.DefaultValues = {
      RollingDate: { Expression: o.rolling.expression, DataSetIdentifier: o.rolling.dataset },
    };
  }
  if (o.staticValues) decl.DefaultValues = { StaticValues: o.staticValues };
  return { DateTimeParameterDeclaration: decl };
}

export function typedParameter(
  kind: 'String' | 'Integer' | 'Decimal',
  name: string,
  staticValues?: unknown[],
) {
  const decl: { [key: string]: unknown } = { Name: name, ParameterValueType: 'SINGLE_VALUED' };
  if (staticValues) decl.DefaultValues = { StaticValues: staticValues };
  return { [`${kind}ParameterDeclaration`]: decl };
}

export const ids = (findings: Array<{ ruleId: string }>) => findings.map((f) => f.ruleId);
