// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The npm name of this package; equal to the `name` field of its package.json. */
export const PACKAGE_NAME = '@cfq/mcp';

export { createServer, toolsFor, TOOLS, parseArgs, USAGE, UsageError } from './server';
export type { ServerOptions } from './server';
export type { RenderResourceLimits } from './limits';
export type { ToolResult, TextContent } from './result';
