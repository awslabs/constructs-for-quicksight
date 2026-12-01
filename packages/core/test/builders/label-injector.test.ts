// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  LabelInjector,
  buildColumnNameMap,
  buildOutputColumns,
} from '../../src/builders/label-injector';
import type { DatasetsView } from '../../src/builders/filter-builder';
import { MapKeys, toApiJson } from '../../src/constructs/serialize';
import { ExpressionTokens } from '../../src/expr';
import { Visibility } from '../../src/generated';
import type {
  ChartAxisLabelOptions,
  ColumnIdentifier,
  KPIVisual,
  PivotTableFieldOptions,
  SheetDefinition,
  TableFieldOptions,
  Visual,
} from '../../src/generated';
import { ColumnType, DataRole } from '../../src/builders/field-ref';
import { Field } from '../../src/expr';

const datasets: DatasetsView = {
  Sales: {
    name: 'Sales',
    identifier: 'sales-ds',
    columns: [
      {
        name: 'cost',
        friendlyName: 'Ad Spend',
        columnType: ColumnType.DECIMAL,
        dataRole: DataRole.MEASURE,
        description: 'd',
      },
      {
        name: 'brand_Sales',
        friendlyName: 'brand_Sales',
        columnType: ColumnType.STRING,
        dataRole: DataRole.DIMENSION,
        description: 'd',
        isJoined: true,
      },
    ],
    joinedColumns: [],
    filters: [],
    calculatedFields: [{ name: 'cpc', friendlyName: 'Cost per Click', expression: '{cost}' }],
    datasetCalculatedFields: [],
    parameters: [],
  },
};

const col = (columnName: string): ColumnIdentifier => ({
  dataSetIdentifier: 'sales-ds',
  columnName,
});

const kpi = (sheet: SheetDefinition, index: number): KPIVisual => sheet.visuals![index].kpiVisual!;

const kpiTargetSheet = (columnName: string): SheetDefinition => ({
  sheetId: 's',
  name: 'S',
  visuals: [
    {
      kpiVisual: {
        visualId: 'k',
        title: { visibility: Visibility.VISIBLE, formatText: { richText: 't' } },
        chartConfiguration: {
          fieldWells: {
            values: [],
            targetValues: [
              {
                numericalMeasureField: {
                  fieldId: `${columnName}.target.k`,
                  column: col(columnName),
                },
              },
            ],
            trendGroups: [],
          },
        },
      },
    },
  ],
});

const targetField = (sheet: SheetDefinition) =>
  kpi(sheet, 0).chartConfiguration!.fieldWells!.targetValues![0].numericalMeasureField;

test('buildColumnNameMap keys by identifier and by name, by raw column name, strips joined suffixes, includes calculated fields; buildOutputColumns lists the raw names', () => {
  const m = buildColumnNameMap(datasets);
  expect(m['sales-ds']).toEqual({ cost: 'Ad Spend', brand_Sales: 'brand', cpc: 'Cost per Click' });
  expect(m.Sales).toBe(m['sales-ds']);
  const out = buildOutputColumns(datasets);
  expect(out['sales-ds']).toEqual(['cost', 'brand_Sales', 'cpc']);
  expect(out.Sales).toBe(out['sales-ds']);
  const joined: DatasetsView = {
    Sales: {
      ...datasets.Sales,
      joinedColumns: [
        {
          name: 'region_Orders',
          friendlyName: 'region_Orders',
          columnType: ColumnType.STRING,
          dataRole: DataRole.DIMENSION,
          description: 'd',
          isJoined: true,
        },
      ],
    },
  };
  // A joined column is an output name of its dataset.
  expect(buildOutputColumns(joined)['sales-ds']).toEqual([
    'cost',
    'brand_Sales',
    'region_Orders',
    'cpc',
  ]);
});

test('buildColumnNameMap labels joined columns and dataset calculated fields, and refuses a name declared in two of the four lists', () => {
  const def = (name: string, friendlyName: string, isJoined = false) => ({
    name,
    friendlyName,
    columnType: ColumnType.STRING,
    dataRole: DataRole.DIMENSION,
    description: 'd',
    ...(isJoined ? { isJoined } : {}),
  });
  const wide: DatasetsView = {
    Sales: {
      ...datasets.Sales,
      columns: [def('region', 'Region')],
      joinedColumns: [def('tier_Customers', 'Customer Tier', true)],
      calculatedFields: [],
      datasetCalculatedFields: [{ name: 'margin', friendlyName: 'Margin', expression: '{x}' }],
    },
  };
  expect(buildColumnNameMap(wide)['sales-ds']).toEqual({
    region: 'Region',
    tier_Customers: 'Customer Tier',
    margin: 'Margin',
  });
  const twice: DatasetsView = {
    Sales: {
      ...wide.Sales,
      joinedColumns: [def('region', 'Other', true)],
    },
  };
  expect(() => buildColumnNameMap(twice)).toThrow(/'region' is declared twice/);
});

test('the KPI target alias expression is the Field rendering of the raw column name', () => {
  const inj = new LabelInjector(buildColumnNameMap(datasets), buildOutputColumns(datasets));
  inj.injectSheet(kpiTargetSheet('cost'));
  expect(inj.kpiAliasFields[0].expression).toBe(new Field('cost').render());
});

/** The Sales dataset with one measure column of the given raw name, labeled Odd. */
const oddColumn = (name: string): DatasetsView => ({
  Sales: {
    ...datasets.Sales,
    columns: [
      {
        name,
        friendlyName: 'Odd',
        columnType: ColumnType.DECIMAL,
        dataRole: DataRole.MEASURE,
        description: 'd',
      },
    ],
    calculatedFields: [],
  },
});

test('a KPI target over a column whose name holds a closing brace is aliased through the escaped reference', () => {
  // This library writes a closing brace inside a name as \}.
  const odd = oddColumn('a}b');
  const inj = new LabelInjector(buildColumnNameMap(odd), buildOutputColumns(odd));
  const out = inj.injectSheet(kpiTargetSheet('a}b'));
  expect(inj.kpiAliasFields).toEqual([
    { name: 'Odd', expression: '{a\\}b}', datasetId: 'sales-ds' },
  ]);
  // The alias reads back as the one column it was written from.
  expect(ExpressionTokens.columnReferences(inj.kpiAliasFields[0].expression)).toEqual(['a}b']);
  expect(targetField(out)).toEqual({ fieldId: 'a}b.target.k_friendly', column: col('Odd') });
});

test('a KPI target over a column whose name holds an opening brace is aliased through the one reference that names it', () => {
  // This library ends a name at the first closing brace that no backslash escapes,
  // so an opening brace is written as it is.
  const odd = oddColumn('a{b');
  const inj = new LabelInjector(buildColumnNameMap(odd), buildOutputColumns(odd));
  const out = inj.injectSheet(kpiTargetSheet('a{b'));
  expect(inj.kpiAliasFields).toEqual([{ name: 'Odd', expression: '{a{b}', datasetId: 'sales-ds' }]);
  // The alias reads back as one reference, not as a stray brace and a reference.
  expect(ExpressionTokens.columnReferences(inj.kpiAliasFields[0].expression)).toEqual(['a{b']);
  expect(targetField(out)).toEqual({ fieldId: 'a{b.target.k_friendly', column: col('Odd') });
});

test('the KPI target alias renames an escaped reference by the name it spells, and leaves a reference inside a comment as written', () => {
  const odd = oddColumn('a}b');
  const inj = new LabelInjector(buildColumnNameMap(odd), buildOutputColumns(odd));
  const base = kpiTargetSheet('a}b').visuals![0].kpiVisual!;
  const sheet: SheetDefinition = {
    sheetId: 's',
    name: 'S',
    visuals: [
      {
        kpiVisual: {
          ...base,
          conditionalFormatting: {
            conditionalFormattingOptions: [
              {
                comparisonValue: {
                  textColor: {
                    solid: { expression: '{a\\}b} > 0 // {a\\}b}', color: '#000000' },
                  },
                },
              },
            ],
          },
        },
      },
    ],
  };
  const options = kpi(inj.injectSheet(sheet), 0).conditionalFormatting!
    .conditionalFormattingOptions!;
  // {a\}b} spells the column a}b; the line comment is not code, so the reference inside it stays.
  expect(options[0].comparisonValue!.textColor!.solid!.expression).toBe('{Odd} > 0 // {a\\}b}');
});

test('a KPI target whose friendly name holds braces is aliased, and the renamed rule writes the new name escaped', () => {
  const braced: DatasetsView = {
    Sales: {
      ...datasets.Sales,
      columns: [
        {
          name: 'cost',
          friendlyName: 'Spend {USD}',
          columnType: ColumnType.DECIMAL,
          dataRole: DataRole.MEASURE,
          description: 'd',
        },
      ],
      calculatedFields: [],
    },
  };
  const inj = new LabelInjector(buildColumnNameMap(braced), buildOutputColumns(braced));
  const base = kpiTargetSheet('cost').visuals![0].kpiVisual!;
  const sheet: SheetDefinition = {
    sheetId: 's',
    name: 'S',
    visuals: [
      {
        kpiVisual: {
          ...base,
          conditionalFormatting: {
            conditionalFormattingOptions: [
              {
                comparisonValue: {
                  textColor: { solid: { expression: '{cost} > 0', color: '#000000' } },
                },
              },
            ],
          },
        },
      },
    ],
  };
  const out = inj.injectSheet(sheet);
  expect(inj.kpiAliasFields).toEqual([
    { name: 'Spend {USD}', expression: '{cost}', datasetId: 'sales-ds' },
  ]);
  expect(targetField(out)).toEqual({
    fieldId: 'cost.target.k_friendly',
    column: col('Spend {USD}'),
  });
  // This library writes a closing brace inside a name as \}; the opening brace needs no escape.
  expect(
    kpi(out, 0).conditionalFormatting!.conditionalFormattingOptions![0].comparisonValue!.textColor!
      .solid!.expression,
  ).toBe('{Spend {USD\\}} > 0');
});

test('tables and pivots get SelectedFieldOptions labels; charts get axis labels; KPI titles are filled when plain', () => {
  const inj = new LabelInjector(buildColumnNameMap(datasets), buildOutputColumns(datasets));
  const sheet: SheetDefinition = {
    sheetId: 's',
    name: 'S',
    visuals: [
      {
        tableVisual: {
          visualId: 't',
          chartConfiguration: {
            fieldWells: {
              tableAggregatedFieldWells: {
                groupBy: [],
                values: [{ numericalMeasureField: { fieldId: 'cost.val.1', column: col('cost') } }],
              },
            },
            fieldOptions: { selectedFieldOptions: [{ fieldId: 'cost.val.1', width: '100px' }] },
          },
        },
      },
      {
        barChartVisual: {
          visualId: 'b',
          chartConfiguration: {
            fieldWells: {
              barChartAggregatedFieldWells: {
                category: [
                  {
                    categoricalDimensionField: {
                      fieldId: 'c.grp.1',
                      column: col('brand_Sales'),
                    },
                  },
                ],
                values: [{ numericalMeasureField: { fieldId: 'cost.val.2', column: col('cost') } }],
              },
            },
          },
        },
      },
      {
        kpiVisual: {
          visualId: 'k',
          title: { visibility: Visibility.VISIBLE },
          chartConfiguration: {
            fieldWells: {
              values: [{ numericalMeasureField: { fieldId: 'cost.0.k', column: col('cost') } }],
              targetValues: [],
              trendGroups: [],
            },
          },
        },
      },
      {
        kpiVisual: {
          visualId: 'k2',
          title: { visibility: Visibility.VISIBLE, formatText: { richText: 'x' } },
          chartConfiguration: {
            fieldWells: {
              values: [{ numericalMeasureField: { fieldId: 'cost.0.k2', column: col('cost') } }],
              targetValues: [],
              trendGroups: [],
            },
          },
        },
      },
    ],
  };
  const out = inj.injectSheet(sheet);
  const visuals = out.visuals!;
  expect(visuals[0].tableVisual!.chartConfiguration!.fieldOptions!.selectedFieldOptions).toEqual([
    { fieldId: 'cost.val.1', width: '100px', customLabel: 'Ad Spend' },
  ]);
  const bar = visuals[1].barChartVisual!.chartConfiguration!;
  expect(bar.categoryLabelOptions).toEqual({
    axisLabelOptions: [
      {
        customLabel: 'brand',
        applyTo: { fieldId: 'c.grp.1', column: col('brand_Sales') },
      },
    ],
  });
  expect(bar.valueLabelOptions!.axisLabelOptions![0].customLabel).toBe('Ad Spend');
  expect(kpi(out, 2).title).toEqual({
    visibility: 'VISIBLE',
    formatText: { plainText: 'Ad Spend' },
  });
  expect(kpi(out, 3).title!.formatText).toEqual({ richText: 'x' });
  // The input is not modified.
  expect(kpi(sheet, 2).title).toEqual({ visibility: 'VISIBLE' });
});

test('a KPI target with a friendly name is aliased through a calculated field and its conditional formats renamed', () => {
  const inj = new LabelInjector(buildColumnNameMap(datasets), buildOutputColumns(datasets));
  const sheet: SheetDefinition = {
    sheetId: 's',
    name: 'S',
    visuals: [
      {
        kpiVisual: {
          ...kpiTargetSheet('cost').visuals![0].kpiVisual!,
          conditionalFormatting: {
            conditionalFormattingOptions: [
              {
                comparisonValue: {
                  textColor: {
                    solid: { expression: "{cost} > 0 AND '{cost}' <> ''", color: '#000000' },
                  },
                },
              },
            ],
          },
        },
      },
    ],
  };
  const out = inj.injectSheet(sheet);
  expect(targetField(out)).toEqual({ fieldId: 'cost.target.k_friendly', column: col('Ad Spend') });
  expect(
    kpi(out, 0).conditionalFormatting!.conditionalFormattingOptions![0].comparisonValue!.textColor!
      .solid!.expression,
  ).toBe("{Ad Spend} > 0 AND '{cost}' <> ''");
  expect(inj.kpiAliasFields).toEqual([
    { name: 'Ad Spend', expression: '{cost}', datasetId: 'sales-ds' },
  ]);
});

test('no KPI target alias when the friendly name equals the raw name, or would shadow a name the dataset outputs', () => {
  const shadowing: DatasetsView = {
    Sales: {
      ...datasets.Sales,
      columns: [
        ...datasets.Sales.columns,
        {
          name: 'Ad Spend',
          friendlyName: 'Ad Spend',
          columnType: ColumnType.DECIMAL,
          dataRole: DataRole.MEASURE,
          description: 'a column that already carries the raw name Ad Spend',
        },
      ],
    },
  };
  const inj = new LabelInjector(buildColumnNameMap(shadowing), buildOutputColumns(shadowing));
  // An alias named 'Ad Spend' would be read as the output column of that name, so none is made.
  expect(targetField(inj.injectSheet(kpiTargetSheet('cost')))).toEqual({
    fieldId: 'cost.target.k',
    column: col('cost'),
  });
  expect(inj.kpiAliasFields).toEqual([]);

  // A joined column of that name shadows the alias the same way.
  const joinedShadow: DatasetsView = {
    Sales: {
      ...datasets.Sales,
      joinedColumns: [
        {
          name: 'Ad Spend',
          friendlyName: 'Ad Spend',
          columnType: ColumnType.DECIMAL,
          dataRole: DataRole.MEASURE,
          description: 'a joined column carrying the name Ad Spend',
          isJoined: true,
        },
      ],
    },
  };
  const inj2 = new LabelInjector(
    buildColumnNameMap(joinedShadow),
    buildOutputColumns(joinedShadow),
  );
  expect(targetField(inj2.injectSheet(kpiTargetSheet('cost')))).toEqual({
    fieldId: 'cost.target.k',
    column: col('cost'),
  });
  expect(inj2.kpiAliasFields).toEqual([]);

  // Friendly name equals raw name: nothing to alias. The fixture is a column that is not joined:
  // brand_Sales is joined and ends in `_Sales`, so the map gives it the friendly name `brand`, which
  // differs from the raw name, and a target on it would be aliased.
  const plain: DatasetsView = {
    Sales: {
      ...datasets.Sales,
      columns: [
        ...datasets.Sales.columns,
        {
          name: 'units',
          friendlyName: 'units',
          columnType: ColumnType.INTEGER,
          dataRole: DataRole.MEASURE,
          description: 'd',
        },
      ],
    },
  };
  const same = new LabelInjector(buildColumnNameMap(plain), buildOutputColumns(plain));
  // The map holds only columns whose two names differ.
  expect(buildColumnNameMap(plain)['sales-ds']).not.toHaveProperty('units');
  expect(targetField(same.injectSheet(kpiTargetSheet('units')))).toEqual({
    fieldId: 'units.target.k',
    column: col('units'),
  });
  expect(same.kpiAliasFields).toEqual([]);

  // The second parameter is required: the signature refuses one argument at compile time, and the
  // constructor refuses at run time too, because every key of the map then lacks an outputColumns entry.
  expect(
    // @ts-expect-error outputColumns is not optional
    () => new LabelInjector(buildColumnNameMap(datasets)),
  ).toThrow(/dataset 'sales-ds' has a map entry and no outputColumns entry/);
});

test('a dataset with a map entry and no outputColumns entry is refused at construction, so no alias is made without the shadow check', () => {
  expect(() => new LabelInjector(buildColumnNameMap(datasets), {})).toThrow(
    /LabelInjector: dataset 'sales-ds' has a map entry and no outputColumns entry/,
  );
  // The map carries both keys (identifier and name), so both need an entry; the first missing one is named.
  expect(
    () =>
      new LabelInjector(buildColumnNameMap(datasets), {
        'sales-ds': ['cost', 'brand_Sales', 'cpc'],
      }),
  ).toThrow(/dataset 'Sales' has a map entry and no outputColumns entry/);
  // buildOutputColumns over the same datasets writes both keys.
  expect(
    () => new LabelInjector(buildColumnNameMap(datasets), buildOutputColumns(datasets)),
  ).not.toThrow();
});

const makeDataset = (
  name: string,
  identifier: string,
  columns: Array<[string, string]>,
): DatasetsView[string] => ({
  name,
  identifier,
  columns: columns.map(([raw, friendly]) => ({
    name: raw,
    friendlyName: friendly,
    columnType: ColumnType.DECIMAL,
    dataRole: DataRole.MEASURE,
    description: 'd',
  })),
  joinedColumns: [],
  filters: [],
  calculatedFields: [],
  datasetCalculatedFields: [],
  parameters: [],
});

const injectorFor = (views: DatasetsView) =>
  new LabelInjector(buildColumnNameMap(views), buildOutputColumns(views));

const colOf = (dataSetIdentifier: string, columnName: string): ColumnIdentifier => ({
  dataSetIdentifier,
  columnName,
});
const dim = (fieldId: string, dataSet: string, columnName: string) => ({
  categoricalDimensionField: { fieldId, column: colOf(dataSet, columnName) },
});
const measure = (fieldId: string, dataSet: string, columnName: string) => ({
  numericalMeasureField: { fieldId, column: colOf(dataSet, columnName) },
});
const only = (visual: Visual): SheetDefinition => ({ sheetId: 's', name: 'S', visuals: [visual] });

const tableOn = (
  visualId: string,
  dataSet: string,
  columnName: string,
  fieldOptions?: TableFieldOptions,
): Visual => ({
  tableVisual: {
    visualId,
    chartConfiguration: {
      ...(fieldOptions ? { fieldOptions } : {}),
      fieldWells: {
        tableAggregatedFieldWells: {
          groupBy: [],
          values: [measure(`${columnName}.${visualId}`, dataSet, columnName)],
        },
      },
    },
  },
});
const pivotOn = (
  visualId: string,
  dataSet: string,
  columnName: string,
  fieldOptions?: PivotTableFieldOptions,
): Visual => ({
  pivotTableVisual: {
    visualId,
    chartConfiguration: {
      ...(fieldOptions ? { fieldOptions } : {}),
      fieldWells: {
        pivotTableAggregatedFieldWells: {
          rows: [],
          columns: [],
          values: [measure(`${columnName}.${visualId}`, dataSet, columnName)],
        },
      },
    },
  },
});
const waterfallOn = (
  dataSet: string,
  columnName: string,
  categoryAxisLabelOptions?: ChartAxisLabelOptions,
): Visual => ({
  waterfallVisual: {
    visualId: 'w',
    chartConfiguration: {
      ...(categoryAxisLabelOptions ? { categoryAxisLabelOptions } : {}),
      fieldWells: {
        waterfallChartAggregatedFieldWells: {
          categories: [dim('c.w', dataSet, columnName)],
          values: [],
        },
      },
    },
  },
});

const tableLabels = (sheet: SheetDefinition, index: number) =>
  sheet.visuals![index].tableVisual!.chartConfiguration!.fieldOptions?.selectedFieldOptions;

test('table, pivot and first-category labels come from the dataset the field itself names, not from the first dataset that has the column', () => {
  const views: DatasetsView = {
    Sales: makeDataset('Sales', 'sales-ds', [['cost', 'Ad Spend']]),
    Orders: makeDataset('Orders', 'orders-ds', [['cost', 'cost']]),
  };
  const inj = injectorFor(views);
  const out = inj.injectSheet({
    sheetId: 's',
    name: 'S',
    visuals: [
      tableOn('t1', 'orders-ds', 'cost'),
      tableOn('t2', 'sales-ds', 'cost'),
      pivotOn('p1', 'orders-ds', 'cost'),
      pivotOn('p2', 'sales-ds', 'cost'),
      waterfallOn('orders-ds', 'cost'),
    ],
  });
  // Orders' raw `cost` has no friendly name: its table keeps the raw header.
  expect(tableLabels(out, 0)).toBeUndefined();
  expect(tableLabels(out, 1)).toEqual([{ fieldId: 'cost.t2', customLabel: 'Ad Spend' }]);
  expect(out.visuals![2].pivotTableVisual!.chartConfiguration!.fieldOptions).toBeUndefined();
  expect(
    out.visuals![3].pivotTableVisual!.chartConfiguration!.fieldOptions!.selectedFieldOptions,
  ).toEqual([{ fieldId: 'cost.p2', customLabel: 'Ad Spend' }]);
  expect(
    out.visuals![4].waterfallVisual!.chartConfiguration!.categoryAxisLabelOptions,
  ).toBeUndefined();
});

test('two datasets that both name a `cost` column label each table by its own dataset whatever the key order', () => {
  const sales = { cost: 'Ad Spend' };
  const orders = { cost: 'Order Cost' };
  const outputs = { 'sales-ds': ['cost'], 'orders-ds': ['cost'] };
  const maps = [
    { 'sales-ds': sales, 'orders-ds': orders },
    { 'orders-ds': orders, 'sales-ds': sales },
  ];
  for (const map of maps) {
    const out = new LabelInjector(map, outputs).injectSheet({
      sheetId: 's',
      name: 'S',
      visuals: [tableOn('t1', 'orders-ds', 'cost'), tableOn('t2', 'sales-ds', 'cost')],
    });
    expect(tableLabels(out, 0)).toEqual([{ fieldId: 'cost.t1', customLabel: 'Order Cost' }]);
    expect(tableLabels(out, 1)).toEqual([{ fieldId: 'cost.t2', customLabel: 'Ad Spend' }]);
  }
});

const everyKind = (dataSet: string, columnName: string): SheetDefinition => ({
  sheetId: 's',
  name: 'S',
  visuals: [
    tableOn('t', dataSet, columnName),
    pivotOn('p', dataSet, columnName),
    waterfallOn(dataSet, columnName),
    {
      barChartVisual: {
        visualId: 'b',
        chartConfiguration: {
          fieldWells: {
            barChartAggregatedFieldWells: {
              category: [dim('c.b', dataSet, columnName)],
              values: [measure('v.b', dataSet, columnName)],
            },
          },
        },
      },
    },
    {
      kpiVisual: {
        visualId: 'k',
        title: { visibility: Visibility.VISIBLE },
        chartConfiguration: {
          fieldWells: {
            values: [measure('v.k', dataSet, columnName)],
            targetValues: [measure('t.k', dataSet, columnName)],
            trendGroups: [],
          },
        },
      },
    },
  ],
});

test.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'])(
  'a column named %s with no friendly name gets no label, no alias, and the sheet serializes',
  (columnName) => {
    const views: DatasetsView = {
      Sales: makeDataset('Sales', 'sales-ds', [
        ['cost', 'Ad Spend'],
        [columnName, columnName],
      ]),
    };
    const sheet = everyKind('sales-ds', columnName);
    const inj = injectorFor(views);
    expect(inj.injectSheet(sheet)).toEqual(sheet);
    expect(inj.kpiAliasFields).toEqual([]);
    expect(() => toApiJson(inj.injectSheet(sheet))).not.toThrow();

    // A jsii caller hands over plain objects, which do inherit from Object.prototype.
    const plain = new LabelInjector({ 'sales-ds': { cost: 'Ad Spend' } }, { 'sales-ds': ['cost'] });
    expect(plain.injectSheet(sheet)).toEqual(sheet);
    expect(plain.kpiAliasFields).toEqual([]);
  },
);

test('a dataset identifier `__proto__` is recorded in both builders and resolves', () => {
  const views: DatasetsView = {
    Sales: makeDataset('Sales', '__proto__', [['cost', 'Ad Spend']]),
  };
  expect(Object.hasOwn(buildColumnNameMap(views), '__proto__')).toBe(true);
  expect(Object.hasOwn(buildOutputColumns(views), '__proto__')).toBe(true);
  const out = injectorFor(views).injectSheet(only(tableOn('t', '__proto__', 'cost')));
  expect(tableLabels(out, 0)).toEqual([{ fieldId: 'cost.t', customLabel: 'Ad Spend' }]);
});

test('an outputColumns entry is own: an undeclared dataset identifier `constructor` is refused with the constructor message', () => {
  expect(() => new LabelInjector({ constructor: { cost: 'Ad Spend' } }, {})).toThrow(
    /LabelInjector: dataset 'constructor' has a map entry and no outputColumns entry/,
  );
});

describe('injectSheet holds the sheet to the serializer plain-data rule', () => {
  const sheetWith = (extra: unknown): SheetDefinition => {
    const sheet = only({
      barChartVisual: {
        visualId: 'b',
        chartConfiguration: {
          fieldWells: {
            barChartAggregatedFieldWells: {
              category: [],
              values: [measure('v', 'sales-ds', 'cost')],
            },
          },
        },
      },
    });
    const cfg = sheet.visuals![0].barChartVisual!.chartConfiguration as unknown as Record<
      string,
      unknown
    >;
    cfg.extra = extra;
    return sheet;
  };
  // The refusal names the sheet: a dashboard injects every sheet, and the path alone would not say which.
  const base = String.raw`^LabelInjector\.injectSheet\(sheet 's'\): \$\.visuals\[0\]\.barChartVisual\.chartConfiguration\.extra`;
  class Box {
    public get size(): number {
      return 1;
    }
  }
  const loop: Record<string, unknown> = {};
  loop.self = loop;

  test.each([
    ['NaN', NaN, '', 'a non-finite number'],
    ['Infinity', Infinity, '', 'a non-finite number'],
    ['a Date', new Date(0), '', 'an instance of Date'],
    ['a class instance with getters', new Box(), '', 'an instance of Box'],
    ['a function', () => 1, '', 'a function'],
    ['an undefined array entry', [undefined], String.raw`\[0\]`, 'an undefined array entry'],
    ['a hole', [, 1], String.raw`\[0\]`, 'an undefined array entry'],
  ])('%s is refused with its path', (_label, value, suffix, what) => {
    const inj = injectorFor({ Sales: makeDataset('Sales', 'sales-ds', [['cost', 'Ad Spend']]) });
    expect(() => inj.injectSheet(sheetWith(value))).toThrow(
      new RegExp(`${base}${suffix} is ${what}`),
    );
  });

  test('a cycle is refused as the serializer refuses it, not with a bare TypeError', () => {
    const inj = injectorFor({ Sales: makeDataset('Sales', 'sales-ds', [['cost', 'Ad Spend']]) });
    expect(() => inj.injectSheet(sheetWith(loop))).toThrow(
      /extra\.self refers back to \$\.visuals/,
    );
  });

  test('a MapKeys inside a sheet is refused: the generated sheet model holds no user-keyed map', () => {
    const inj = injectorFor({ Sales: makeDataset('Sales', 'sales-ds', [['cost', 'Ad Spend']]) });
    expect(() => inj.injectSheet(sheetWith(new MapKeys({ a: 1 })))).toThrow(
      /extra is an instance of MapKeys/,
    );
  });

  test('a plain sheet is copied deep-equal as a new object, and a `__proto__` key stays a key', () => {
    const inj = injectorFor({ Sales: makeDataset('Sales', 'sales-ds', [['cost', 'Ad Spend']]) });
    const plain = everyKind('other-ds', 'cost');
    const out = inj.injectSheet(plain);
    expect(out).toEqual(plain);
    expect(out).not.toBe(plain);
    expect(out.visuals![0]).not.toBe(plain.visuals![0]);

    const withProto = JSON.parse(
      '{"sheetId":"s","name":"S","__proto__":{"x":1}}',
    ) as SheetDefinition;
    const copied = inj.injectSheet(withProto);
    expect(Object.hasOwn(copied, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
  });
});

test('an existing label is kept: no overwrite, no wholesale replace, no duplicate entry', () => {
  const inj = injectorFor(datasets);

  const table = tableOn('t', 'sales-ds', 'cost', {
    selectedFieldOptions: [{ fieldId: 'cost.t', customLabel: 'Mine' }],
  });
  expect(tableLabels(inj.injectSheet(only(table)), 0)).toEqual([
    { fieldId: 'cost.t', customLabel: 'Mine' },
  ]);

  const mine = {
    customLabel: 'Mine',
    applyTo: { fieldId: 'c.w', column: colOf('sales-ds', 'brand_Sales') },
  };
  const waterfall = waterfallOn('sales-ds', 'brand_Sales', { axisLabelOptions: [mine] });
  const kept = inj.injectSheet(only(waterfall));
  expect(kept.visuals![0].waterfallVisual!.chartConfiguration!.categoryAxisLabelOptions).toEqual({
    axisLabelOptions: [mine],
  });

  const combo: Visual = {
    comboChartVisual: {
      visualId: 'c',
      chartConfiguration: {
        fieldWells: {
          comboChartAggregatedFieldWells: {
            barValues: [measure('v1', 'sales-ds', 'cost')],
            lineValues: [measure('v2', 'sales-ds', 'cpc')],
          },
        },
        primaryYAxisLabelOptions: {
          axisLabelOptions: [
            { customLabel: 'Mine', applyTo: { fieldId: 'v1', column: colOf('sales-ds', 'cost') } },
          ],
        },
      },
    },
  };
  const out = inj.injectSheet(only(combo));
  expect(
    out.visuals![0].comboChartVisual!.chartConfiguration!.primaryYAxisLabelOptions!
      .axisLabelOptions,
  ).toEqual([
    { customLabel: 'Mine', applyTo: { fieldId: 'v1', column: colOf('sales-ds', 'cost') } },
    { customLabel: 'Cost per Click', applyTo: { fieldId: 'v2', column: colOf('sales-ds', 'cpc') } },
  ]);
});

test('both map builders refuse a name or identifier that a different dataset already holds', () => {
  const clash: DatasetsView = {
    A: makeDataset('A', 'B', [['cost', 'Ad Spend']]),
    B: makeDataset('B', 'b-ds', [['units', 'Units Sold']]),
  };
  expect(() => buildColumnNameMap(clash)).toThrow(
    /buildColumnNameMap: the key 'B' of dataset 'B' is already the name or identifier of dataset 'A'/,
  );
  expect(() => buildOutputColumns(clash)).toThrow(
    /buildOutputColumns: the key 'B' of dataset 'B' is already the name or identifier of dataset 'A'/,
  );
  const sameIdentifier: DatasetsView = {
    A: makeDataset('A', 'x-ds', [['cost', 'Ad Spend']]),
    B: makeDataset('B', 'x-ds', [['units', 'Units Sold']]),
  };
  expect(() => buildOutputColumns(sameIdentifier)).toThrow(
    /the key 'x-ds' of dataset 'B' is already the name or identifier of dataset 'A'/,
  );
  // A dataset whose name equals its own identifier is no clash.
  const own: DatasetsView = { A: makeDataset('A', 'A', [['cost', 'Ad Spend']]) };
  expect(() => buildColumnNameMap(own)).not.toThrow();
  expect(() => buildOutputColumns(own)).not.toThrow();
});

test('a combo chart labels both its bar and its line values under the one key they share', () => {
  const out = injectorFor(datasets).injectSheet(
    only({
      comboChartVisual: {
        visualId: 'c',
        chartConfiguration: {
          fieldWells: {
            comboChartAggregatedFieldWells: {
              barValues: [measure('v1', 'sales-ds', 'cost')],
              lineValues: [measure('v2', 'sales-ds', 'cpc')],
            },
          },
        },
      },
    }),
  );
  const options =
    out.visuals![0].comboChartVisual!.chartConfiguration!.primaryYAxisLabelOptions!
      .axisLabelOptions!;
  expect(options.map((o) => o.customLabel)).toEqual(['Ad Spend', 'Cost per Click']);
});

test('a KPI title keeps a given visibility, HIDDEN included, and gets VISIBLE only when it had none', () => {
  const inj = injectorFor(datasets);
  const kpiWithTitle = (title: KPIVisual['title']): Visual => ({
    kpiVisual: {
      visualId: 'k',
      title,
      chartConfiguration: {
        fieldWells: {
          values: [measure('v.k', 'sales-ds', 'cost')],
          targetValues: [],
          trendGroups: [],
        },
      },
    },
  });
  expect(
    kpi(inj.injectSheet(only(kpiWithTitle({ visibility: Visibility.HIDDEN }))), 0).title,
  ).toEqual({
    visibility: 'HIDDEN',
    formatText: { plainText: 'Ad Spend' },
  });
  expect(kpi(inj.injectSheet(only(kpiWithTitle({}))), 0).title).toEqual({
    visibility: 'VISIBLE',
    formatText: { plainText: 'Ad Spend' },
  });
  expect(kpi(inj.injectSheet(only(kpiWithTitle(undefined))), 0).title).toEqual({
    visibility: 'VISIBLE',
    formatText: { plainText: 'Ad Spend' },
  });
});

test('a waterfall chart gets its first category labeled under categoryAxisLabelOptions', () => {
  const out = injectorFor(datasets).injectSheet(only(waterfallOn('sales-ds', 'brand_Sales')));
  expect(out.visuals![0].waterfallVisual!.chartConfiguration!.categoryAxisLabelOptions).toEqual({
    axisLabelOptions: [
      {
        customLabel: 'brand',
        applyTo: { fieldId: 'c.w', column: colOf('sales-ds', 'brand_Sales') },
      },
    ],
  });
});

test('a pivot table gets SelectedFieldOptions labels, added to an existing entry or created', () => {
  const inj = injectorFor(datasets);
  const created = inj.injectSheet(only(pivotOn('p', 'sales-ds', 'cost')));
  expect(
    created.visuals![0].pivotTableVisual!.chartConfiguration!.fieldOptions!.selectedFieldOptions,
  ).toEqual([{ fieldId: 'cost.p', customLabel: 'Ad Spend' }]);

  const pivot = pivotOn('p', 'sales-ds', 'cost', {
    selectedFieldOptions: [{ fieldId: 'cost.p', visibility: Visibility.HIDDEN }],
  });
  const extended = inj.injectSheet(only(pivot));
  expect(
    extended.visuals![0].pivotTableVisual!.chartConfiguration!.fieldOptions!.selectedFieldOptions,
  ).toEqual([{ fieldId: 'cost.p', visibility: 'HIDDEN', customLabel: 'Ad Spend' }]);
});

const barOn = (
  dataSet: string,
  columnName: string,
  valueLabelOptions?: ChartAxisLabelOptions,
): Visual => ({
  barChartVisual: {
    visualId: 'b',
    chartConfiguration: {
      ...(valueLabelOptions ? { valueLabelOptions } : {}),
      fieldWells: {
        barChartAggregatedFieldWells: {
          category: [],
          values: [measure('v.b', dataSet, columnName)],
        },
      },
    },
  },
});
const barValueLabels = (sheet: SheetDefinition) =>
  sheet.visuals![0].barChartVisual!.chartConfiguration!.valueLabelOptions;

test('a chart field whose axis entry only styles the label gets customLabel set on that entry, as a table entry does', () => {
  const styled = {
    applyTo: { fieldId: 'v.b', column: colOf('sales-ds', 'cost') },
    fontConfiguration: { fontColor: '#336699' },
  };
  const out = injectorFor(datasets).injectSheet(
    only(barOn('sales-ds', 'cost', { axisLabelOptions: [styled] })),
  );
  expect(barValueLabels(out)).toEqual({
    axisLabelOptions: [{ ...styled, customLabel: 'Ad Spend' }],
  });
  // A styled entry that already carries a label keeps it.
  const labeled = { ...styled, customLabel: 'Mine' };
  const kept = injectorFor(datasets).injectSheet(
    only(barOn('sales-ds', 'cost', { axisLabelOptions: [labeled] })),
  );
  expect(barValueLabels(kept)).toEqual({ axisLabelOptions: [labeled] });
});

test('an axis-wide entry (no applyTo) is the user label for the whole axis: no field label is written beside it', () => {
  const axisWide = { customLabel: 'Spend (USD)' };
  const out = injectorFor(datasets).injectSheet(
    only(barOn('sales-ds', 'cost', { axisLabelOptions: [axisWide] })),
  );
  expect(barValueLabels(out)).toEqual({ axisLabelOptions: [axisWide] });
  // The same holds for a first-category chart.
  const waterfall = waterfallOn('sales-ds', 'brand_Sales', { axisLabelOptions: [axisWide] });
  const kept = injectorFor(datasets).injectSheet(only(waterfall));
  expect(kept.visuals![0].waterfallVisual!.chartConfiguration!.categoryAxisLabelOptions).toEqual({
    axisLabelOptions: [axisWide],
  });
});

test('a dataset with no friendly names still claims its name and identifier, so a clash with it is refused', () => {
  // A has no friendly names; its identifier `B` is dataset B's name.
  const clash: DatasetsView = {
    A: makeDataset('A', 'B', [['cost', 'cost']]),
    B: makeDataset('B', 'b-ds', [['cost', 'Ad Spend']]),
  };
  expect(() => buildColumnNameMap(clash)).toThrow(
    /buildColumnNameMap: the key 'B' of dataset 'B' is already the name or identifier of dataset 'A'/,
  );
  // Every dataset has an entry, empty when none of its names differ.
  const plain: DatasetsView = { A: makeDataset('A', 'a-ds', [['cost', 'cost']]) };
  const m = buildColumnNameMap(plain);
  expect(Object.hasOwn(m, 'a-ds')).toBe(true);
  expect(m['a-ds']).toEqual({});
  expect(m.A).toBe(m['a-ds']);
});

test('a visual wrapper whose first member is undefined is read by the member that holds the visual', () => {
  const wrapper: Visual = { barChartVisual: undefined, ...tableOn('t', 'sales-ds', 'cost') };
  expect(Object.keys(wrapper)[0]).toBe('barChartVisual');
  const out = injectorFor(datasets).injectSheet(only(wrapper));
  expect(tableLabels(out, 0)).toEqual([{ fieldId: 'cost.t', customLabel: 'Ad Spend' }]);
});

test('the plain-data refusal names the sheet it was raised on', () => {
  const sheet: SheetDefinition = { sheetId: 'second', name: 'S', visuals: [] };
  (sheet as unknown as Record<string, unknown>).extra = NaN;
  expect(() => injectorFor(datasets).injectSheet(sheet)).toThrow(
    /^LabelInjector\.injectSheet\(sheet 'second'\): \$\.extra is a non-finite number/,
  );
});

test.each([
  ['__proto__', 'Proto'],
  ['constructor', 'Ctor'],
])(
  'a column named %s with a friendly name is labeled through the prototype-free maps',
  (raw, friendly) => {
    const views: DatasetsView = {
      Sales: makeDataset('Sales', 'sales-ds', [[raw, friendly]]),
    };
    expect(buildColumnNameMap(views)['sales-ds']).toEqual({ [raw]: friendly });
    const inj = injectorFor(views);
    const out = inj.injectSheet({
      sheetId: 's',
      name: 'S',
      visuals: [
        tableOn('t', 'sales-ds', raw),
        {
          kpiVisual: {
            visualId: 'k',
            title: { visibility: Visibility.VISIBLE },
            chartConfiguration: {
              fieldWells: {
                values: [measure('v.k', 'sales-ds', raw)],
                targetValues: [measure('t.k', 'sales-ds', raw)],
                trendGroups: [],
              },
            },
          },
        },
      ],
    });
    expect(tableLabels(out, 0)).toEqual([{ fieldId: `${raw}.t`, customLabel: friendly }]);
    expect(kpi(out, 1).title).toEqual({
      visibility: 'VISIBLE',
      formatText: { plainText: friendly },
    });
    const target = kpi(out, 1).chartConfiguration!.fieldWells!.targetValues![0];
    expect(target.numericalMeasureField).toEqual({
      fieldId: 't.k_friendly',
      column: colOf('sales-ds', friendly),
    });
    expect(inj.kpiAliasFields).toEqual([
      { name: friendly, expression: `{${raw}}`, datasetId: 'sales-ds' },
    ]);
    expect(() => toApiJson(out)).not.toThrow();
  },
);

const waterfallWith = (categories: unknown[]): Visual =>
  ({
    waterfallVisual: {
      visualId: 'w',
      chartConfiguration: {
        fieldWells: { waterfallChartAggregatedFieldWells: { categories, values: [] } },
      },
    },
  }) as unknown as Visual;

test('first-category labeling reads the FIRST category: a first category with no friendly name leaves the axis unlabeled', () => {
  const inj = injectorFor(datasets);
  const labelOf = (categories: unknown[]) =>
    inj.injectSheet(only(waterfallWith(categories))).visuals![0].waterfallVisual!
      .chartConfiguration!.categoryAxisLabelOptions;
  // 'no_such_column' has no friendly name; 'cost' (the second category) has one, and must not label the axis.
  expect(
    labelOf([dim('c.1', 'sales-ds', 'no_such_column'), dim('c.2', 'sales-ds', 'cost')]),
  ).toBeUndefined();
  expect(labelOf([dim('c.1', 'sales-ds', 'cost'), dim('c.2', 'sales-ds', 'brand_Sales')])).toEqual({
    axisLabelOptions: [
      { customLabel: 'Ad Spend', applyTo: { fieldId: 'c.1', column: colOf('sales-ds', 'cost') } },
    ],
  });
});

test('the KPI target alias renames the references of comparisonValue rules only: a primaryValue rule on a shared column keeps its name', () => {
  const inj = injectorFor(datasets);
  const base = kpiTargetSheet('cost').visuals![0].kpiVisual!;
  const sheet: SheetDefinition = {
    sheetId: 's',
    name: 'S',
    visuals: [
      {
        kpiVisual: {
          ...base,
          conditionalFormatting: {
            conditionalFormattingOptions: [
              {
                primaryValue: {
                  textColor: { solid: { expression: '{cost} > 0', color: '#000000' } },
                },
              },
              {
                comparisonValue: {
                  textColor: { solid: { expression: '{cost} > 0', color: '#000000' } },
                },
              },
            ],
          },
        },
      },
    ],
  };
  const options = kpi(inj.injectSheet(sheet), 0).conditionalFormatting!
    .conditionalFormattingOptions!;
  expect(options[0].primaryValue!.textColor!.solid!.expression).toBe('{cost} > 0');
  expect(options[1].comparisonValue!.textColor!.solid!.expression).toBe('{Ad Spend} > 0');
});

test('the KPI target alias renames the references of progressBar rules too', () => {
  const inj = injectorFor(datasets);
  const base = kpiTargetSheet('cost').visuals![0].kpiVisual!;
  const sheet: SheetDefinition = {
    sheetId: 's',
    name: 'S',
    visuals: [
      {
        kpiVisual: {
          ...base,
          conditionalFormatting: {
            conditionalFormattingOptions: [
              {
                progressBar: {
                  foregroundColor: { solid: { expression: '{cost} > 0', color: '#000000' } },
                },
              },
            ],
          },
        },
      },
    ],
  };
  const options = kpi(inj.injectSheet(sheet), 0).conditionalFormatting!
    .conditionalFormattingOptions!;
  expect(options[0].progressBar!.foregroundColor!.solid!.expression).toBe('{Ad Spend} > 0');
});

// Visual kind, fieldWells member, well list, and the label key the list's fields are labeled under.
const AXIS_ROWS: Array<[string, string, string, string]> = [
  ['lineChartVisual', 'lineChartAggregatedFieldWells', 'values', 'primaryYAxisLabelOptions'],
  ['pieChartVisual', 'pieChartAggregatedFieldWells', 'category', 'categoryLabelOptions'],
  ['pieChartVisual', 'pieChartAggregatedFieldWells', 'values', 'valueLabelOptions'],
  [
    'scatterPlotVisual',
    'scatterPlotCategoricallyAggregatedFieldWells',
    'xAxis',
    'xAxisLabelOptions',
  ],
  [
    'scatterPlotVisual',
    'scatterPlotCategoricallyAggregatedFieldWells',
    'yAxis',
    'yAxisLabelOptions',
  ],
  ['scatterPlotVisual', 'scatterPlotUnaggregatedFieldWells', 'xAxis', 'xAxisLabelOptions'],
  ['scatterPlotVisual', 'scatterPlotUnaggregatedFieldWells', 'yAxis', 'yAxisLabelOptions'],
  ['treeMapVisual', 'treeMapAggregatedFieldWells', 'groups', 'groupLabelOptions'],
  ['treeMapVisual', 'treeMapAggregatedFieldWells', 'sizes', 'sizeLabelOptions'],
  ['treeMapVisual', 'treeMapAggregatedFieldWells', 'colors', 'colorLabelOptions'],
  ['heatMapVisual', 'heatMapAggregatedFieldWells', 'rows', 'rowLabelOptions'],
  ['heatMapVisual', 'heatMapAggregatedFieldWells', 'columns', 'columnLabelOptions'],
  ['radarChartVisual', 'radarChartAggregatedFieldWells', 'category', 'categoryLabelOptions'],
  ['radarChartVisual', 'radarChartAggregatedFieldWells', 'color', 'colorLabelOptions'],
  ['histogramVisual', 'histogramAggregatedFieldWells', 'values', 'xAxisLabelOptions'],
];

test.each(AXIS_ROWS)(
  '%s labels the fields of %s.%s under %s and under no other key',
  (kind, wellsKey, listKey, labelKey) => {
    const visual = {
      [kind]: {
        visualId: 'v',
        chartConfiguration: {
          fieldWells: { [wellsKey]: { [listKey]: [dim('f.1', 'sales-ds', 'brand_Sales')] } },
        },
      },
    } as unknown as Visual;
    const out = injectorFor(datasets).injectSheet(only(visual));
    const cfg = (out.visuals![0] as unknown as Record<string, { chartConfiguration: object }>)[kind]
      .chartConfiguration as Record<string, unknown>;
    expect(cfg[labelKey]).toEqual({
      axisLabelOptions: [
        {
          customLabel: 'brand',
          applyTo: { fieldId: 'f.1', column: colOf('sales-ds', 'brand_Sales') },
        },
      ],
    });
    expect(Object.keys(cfg).sort()).toEqual(['fieldWells', labelKey].sort());
  },
);
