// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { FormulaFile, QuickSightApp, ResourceType } from '@cfq/core';
import { StubResource } from '../helpers/stub-resource';
import { QuickSightStack } from '../../src/quicksight-stack';
import { StaticAssets } from '../../src/static-assets';

/**
 * One data source, one data set, one refresh schedule, one theme, one dashboard with a KaTeX widget and a
 * self link, one topic, one folder: every adapter and both StaticAssets deployments appear once.
 * Used by the cdk-nag test and by `synth-fixtures` for cfn-lint.
 */
export function buildFixtureApp(): { app: App; stack: QuickSightStack; assets: StaticAssets } {
  const core = new QuickSightApp({
    awsAccountId: '123456789012',
    region: 'us-east-1',
    outdir: fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-fixture-')),
  });
  const acct = '123456789012';
  const admins = `arn:aws:quicksight:us-east-1:${acct}:group/default/admins`;
  // The formula file the dashboard's widget URL names and the one StaticAssets deploys are both FormulaFile.fileName('sales', formulas).
  const formulas = { formulas: [{ n: 'Revenue', e: 'sum({amount})' }] };
  const formulaFile = FormulaFile.fileName('sales', formulas);
  const rs = new StubResource(core, 'Rs', {
    resourceType: ResourceType.DATA_SOURCE,
    resourceId: 'rs',
    cfnType: 'AWS::QuickSight::DataSource',
    properties: {
      AwsAccountId: acct,
      DataSourceId: 'rs',
      Name: 'Warehouse',
      Type: 'REDSHIFT',
      DataSourceParameters: {
        RedshiftParameters: { Host: 'warehouse.example.internal', Port: 5439, Database: 'dev' },
      },
      Permissions: [
        {
          Principal: admins,
          Actions: [
            'quicksight:DescribeDataSource',
            'quicksight:DescribeDataSourcePermissions',
            'quicksight:PassDataSource',
            'quicksight:UpdateDataSource',
            'quicksight:DeleteDataSource',
            'quicksight:UpdateDataSourcePermissions',
          ],
        },
      ],
    },
  });
  const sales = new StubResource(core, 'Sales', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    dependencies: [rs],
    properties: {
      AwsAccountId: acct,
      DataSetId: 'sales',
      Name: 'Sales',
      ImportMode: 'SPICE',
      PhysicalTableMap: {
        main: {
          CustomSql: {
            DataSourceArn: rs.arn,
            Name: 'main',
            SqlQuery: 'select 1 as amount',
            Columns: [{ Name: 'amount', Type: 'INTEGER' }],
          },
        },
      },
      LogicalTableMap: { main: { Alias: 'main', Source: { PhysicalTableId: 'main' } } },
      IngestionWaitPolicy: { WaitForSpiceIngestion: false },
      Permissions: [
        {
          Principal: admins,
          Actions: [
            'quicksight:DescribeDataSet',
            'quicksight:UpdateDataSet',
            'quicksight:DeleteDataSet',
            'quicksight:PassDataSet',
            'quicksight:DescribeDataSetPermissions',
            'quicksight:UpdateDataSetPermissions',
            'quicksight:DescribeIngestion',
            'quicksight:ListIngestions',
            'quicksight:CreateIngestion',
            'quicksight:CancelIngestion',
          ],
        },
      ],
    },
  });
  new StubResource(core, 'Daily', {
    resourceType: ResourceType.REFRESH_SCHEDULE,
    resourceId: 'daily',
    cfnType: 'AWS::QuickSight::RefreshSchedule',
    dependencies: [sales],
    properties: {
      AwsAccountId: acct,
      DataSetId: 'sales',
      Schedule: {
        ScheduleId: 'daily',
        RefreshType: 'FULL_REFRESH',
        ScheduleFrequency: { Interval: 'DAILY', TimeOfTheDay: '14:00', TimeZone: 'UTC' },
      },
    },
  });
  const theme = new StubResource(core, 'Theme', {
    resourceType: ResourceType.THEME,
    resourceId: 'midnight-plus',
    cfnType: 'AWS::QuickSight::Theme',
    properties: {
      AwsAccountId: acct,
      ThemeId: 'midnight-plus',
      Name: 'Midnight+',
      BaseThemeId: 'MIDNIGHT',
      Configuration: { Sheet: { Tile: { Border: { Show: false } } } },
      Permissions: [
        {
          Principal: admins,
          Actions: [
            'quicksight:DescribeTheme',
            'quicksight:UpdateTheme',
            'quicksight:DeleteTheme',
            'quicksight:ListThemeVersions',
            'quicksight:DescribeThemePermissions',
            'quicksight:UpdateThemePermissions',
            'quicksight:CreateThemeAlias',
            'quicksight:UpdateThemeAlias',
            'quicksight:DeleteThemeAlias',
            'quicksight:DescribeThemeAlias',
            'quicksight:ListThemeAliases',
          ],
        },
      ],
    },
  });
  const dash = new StubResource(core, 'Dash', {
    resourceType: ResourceType.DASHBOARD,
    resourceId: 'dash',
    cfnType: 'AWS::QuickSight::Dashboard',
    dependencies: [sales, theme],
    properties: {
      AwsAccountId: acct,
      DashboardId: 'dash',
      Name: 'Sales dashboard',
      ThemeArn: theme.arn,
      Definition: {
        DataSetIdentifierDeclarations: [{ Identifier: 'Sales', DataSetArn: sales.arn }],
        Sheets: [
          {
            // A hand-written sheet, not core's generated overview sheet, whose fixed id is `sheet-overview-generated`.
            SheetId: 'overview',
            Name: 'Overview',
            Visuals: [
              {
                CustomContentVisual: {
                  VisualId: 'formulas',
                  DataSetIdentifier: 'Sales',
                  Title: { Visibility: 'HIDDEN' },
                  Subtitle: { Visibility: 'HIDDEN' },
                  ChartConfiguration: {
                    ContentUrl: `\${katex_widget_url}?table=../formulas/${formulaFile}`,
                    ContentType: 'OTHER_EMBEDDED_CONTENT',
                  },
                  Actions: [],
                },
              },
            ],
            TextBoxes: [
              {
                SheetTextBoxId: 'link',
                Content:
                  '<text-box><block align="center"><inline font-size="16px"><a href="${dashboard_self_url}/sheets/overview">Overview</a></inline></block></text-box>',
              },
            ],
            Layouts: [
              {
                Configuration: {
                  GridLayout: {
                    Elements: [
                      {
                        ElementId: 'formulas',
                        ElementType: 'VISUAL',
                        ColumnIndex: 0,
                        ColumnSpan: 36,
                        RowIndex: 0,
                        RowSpan: 21,
                      },
                    ],
                  },
                },
              },
            ],
          },
        ],
      },
      DashboardPublishOptions: {
        DataPointMenuLabelOption: { AvailabilityStatus: 'DISABLED' },
        ExportWithHiddenFieldsOption: { AvailabilityStatus: 'DISABLED' },
      },
      Permissions: [
        {
          Principal: admins,
          Actions: [
            'quicksight:DescribeDashboard',
            'quicksight:ListDashboardVersions',
            'quicksight:UpdateDashboardPermissions',
            'quicksight:QueryDashboard',
            'quicksight:UpdateDashboard',
            'quicksight:DeleteDashboard',
            'quicksight:DescribeDashboardPermissions',
            'quicksight:UpdateDashboardPublishedVersion',
          ],
        },
      ],
    },
  });
  new StubResource(core, 'Topic', {
    resourceType: ResourceType.TOPIC,
    resourceId: 'sales-topic',
    cfnType: 'AWS::QuickSight::Topic',
    dependencies: [sales],
    properties: {
      AwsAccountId: acct,
      TopicId: 'sales-topic',
      Name: 'Sales',
      DataSets: [{ DatasetArn: sales.arn, DatasetName: 'Sales' }],
    },
  });
  new StubResource(core, 'Folder', {
    resourceType: ResourceType.FOLDER,
    resourceId: 'bi',
    cfnType: 'AWS::QuickSight::Folder',
    properties: {
      AwsAccountId: acct,
      FolderId: 'bi',
      Name: 'BI',
      FolderType: 'SHARED',
      Permissions: [
        {
          Principal: admins,
          Actions: [
            'quicksight:DescribeFolder',
            'quicksight:UpdateFolder',
            'quicksight:DeleteFolder',
            'quicksight:CreateFolderMembership',
            'quicksight:DeleteFolderMembership',
            'quicksight:DescribeFolderPermissions',
            'quicksight:UpdateFolderPermissions',
          ],
        },
      ],
    },
  });

  const app = new App();
  const env = { account: '123456789012', region: 'us-east-1' };
  const assetsStack = new Stack(app, 'AssetsStack', { env });
  const assets = new StaticAssets(assetsStack, 'Assets');
  assets.addFormulaJson('sales', formulas);
  const stack = new QuickSightStack(app, 'FixtureStack', { app: core, staticAssets: assets, env });
  void dash;
  return { app, stack, assets };
}
