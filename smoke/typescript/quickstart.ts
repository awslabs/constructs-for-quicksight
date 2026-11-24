import {
  Dashboard,
  DataPrepV2,
  DataSet,
  DataSource,
  Expressions,
  Permissions,
  QsType,
  QuickSightActions,
  QuickSightApp,
  generated,
} from '@cfq/core';

// The app holds the resources. `cfq synth` sets CFQ_OUTDIR; run on its own, the app writes to ./cfq.out.
const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });

const warehouse = new DataSource(app, 'Warehouse', {
  resourceId: 'warehouse',
  name: 'Warehouse',
  typeProp: 'ATHENA',
  parameters: { athenaParameters: { workGroup: 'primary' } },
});

// A physical table plus a DataPrep v2 chain: keep rows with a positive amount, then add a column.
const sales = new DataSet(app, 'Sales', {
  resourceId: 'sales',
  name: 'Sales',
  dataSource: warehouse,
  catalog: 'AwsDataCatalog',
  schemaName: 'sales_db',
  table: {
    name: 'sales',
    columns: [
      { name: 'amount', qsType: QsType.DECIMAL },
      { name: 'region', qsType: QsType.STRING },
    ],
  },
  dataPrep: DataPrepV2.builder()
    .filter(Expressions.parse('{amount} > 0'))
    .createColumns([{ name: 'net_amount', expr: Expressions.parse('{amount} * 0.9') }])
    .toDataPrep(),
});

// One sheet with one KPI and a grid layout that places it. The visual names the data set by the identifier declared in dataSets.
new Dashboard(app, 'SalesOverview', {
  resourceId: 'sales-overview',
  name: 'Sales overview',
  dataSets: [{ identifier: 'sales', dataSet: sales }],
  permissions: [
    Permissions.user(app.identity, 'default', 'analyst', QuickSightActions.DASHBOARD_READER),
  ],
  definition: {
    dataSetIdentifierDeclarations: [],
    sheets: [
      {
        sheetId: 'overview',
        name: 'Overview',
        visuals: [
          {
            kpiVisual: {
              visualId: 'kpi-net-amount',
              chartConfiguration: {
                fieldWells: {
                  values: [
                    {
                      numericalMeasureField: {
                        fieldId: 'net-amount-sum',
                        column: { dataSetIdentifier: 'sales', columnName: 'net_amount' },
                        aggregationFunction: {
                          simpleNumericalAggregation:
                            generated.SimpleNumericalAggregationFunction.SUM,
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
        layouts: [
          {
            configuration: {
              gridLayout: {
                elements: [
                  {
                    elementId: 'kpi-net-amount',
                    elementType: generated.LayoutElementType.VISUAL,
                    columnSpan: 12,
                    rowSpan: 6,
                  },
                ],
              },
            },
          },
        ],
      },
    ],
  },
});

// Validates every resource, then writes the assembly. An error finding throws and writes nothing.
const { directory, manifest, warnings } = app.synth();
console.log(`${manifest.resources.length} resources in ${directory}`);
for (const w of warnings) {
  console.log(`${w.ruleId} ${w.severity} ${w.path}: ${w.message}`);
}
