// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

export {
  CDK_PEER_DEPENDENCIES,
  CORE_PEER_DEPENDENCIES,
  initGenerator,
  releaseAssetUrl,
} from './generators/init/generator';
export type { InitGeneratorSchema } from './generators/init/schema';
export { DEFAULT_DIRECTORY, dashboardGenerator } from './generators/dashboard/generator';
export type { DashboardGeneratorSchema } from './generators/dashboard/schema';
