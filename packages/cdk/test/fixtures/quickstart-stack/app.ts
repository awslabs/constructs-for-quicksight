// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DataSource, QuickSightApp } from '@cfq/core';

// Stands for the app in docs/quickstart.md, exported the way the page's CDK section asks. One resource is enough for the
// stack in stack.ts to adapt; the page's own app is compiled and run by the smoke workspace.
export const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });

new DataSource(app, 'Warehouse', {
  resourceId: 'warehouse',
  name: 'Warehouse',
  typeProp: 'ATHENA',
  parameters: { athenaParameters: { workGroup: 'primary' } },
});
