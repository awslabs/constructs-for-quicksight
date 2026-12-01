// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The options of the `dashboard` generator, as schema.json declares them. tests/package.test.ts compares the two. */
export interface DashboardGeneratorSchema {
  /** The dashboard name: the first positional argument. It becomes the file name and the resource ids. */
  name: string;
  /** The Nx project that receives the files. */
  project: string;
  /** The directory for the files, relative to the project root. Defaults to src/dashboards. */
  directory?: string;
  /** Also write a jest test for the dashboard. Defaults to true. */
  withTest?: boolean;
}
