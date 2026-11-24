// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

export function dashboards(): { [name: string]: { [key: string]: unknown } } {
  return { gamma: { Sheets: [{ SheetId: 'g' }] }, delta: { Sheets: [] } };
}
