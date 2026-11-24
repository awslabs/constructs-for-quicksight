// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// A real core app; DashboardProps are consumed here (resourceId from the base props, name, definition).
import { QuickSightApp, Dashboard, generated } from '@cfq/core';

const app = new QuickSightApp();
const definition = {
  // An explicit arn (with the plan's {{...}} placeholders) rather than the ${cfq:dataset:...} default: this app
  // declares no DataSet, so an unresolved placeholder would be a CFQ-DATASET-004 error at synth.
  dataSetIdentifierDeclarations: [
    {
      identifier: 'Orders',
      dataSetArn: 'arn:{{partition}}:quicksight:{{region}}:{{account}}:dataset/orders-ds',
    },
  ],
  sheets: [{ sheetId: 'sheet-1', name: 'Overview', visuals: [] }],
} as unknown as generated.DashboardVersionDefinition;
new Dashboard(app, 'Sales', { resourceId: 'sales-dash', name: 'Sales', definition });
app.synth();
