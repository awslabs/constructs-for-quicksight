// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { McpServer } from '@modelcontextprotocol/server';
import { buildServer, parseArgs, UsageError } from './server';

/** What the command line asked for, decided before anything is connected. */
export type Startup =
  | { kind: 'help' }
  | { kind: 'usage'; message: string }
  | { kind: 'ready'; server: McpServer; allowApply: boolean; outRoot?: string };

/**
 * Parses argv and builds the server. Only a UsageError (a bad flag, or an out root that cannot be used) becomes the
 * `usage` outcome, which the binary reports with exit code 64. Any other error thrown while building the server is an
 * internal failure: it propagates with its stack so the binary reports it as a failed start with exit code 1.
 */
export function startup(
  argv: string[],
  stderr: NodeJS.WritableStream,
  build: typeof buildServer = buildServer,
): Startup {
  try {
    const args = parseArgs(argv);
    if (args.help) return { kind: 'help' };
    const { server, outRoot } = build({
      allowApply: args.allowApply,
      stderr,
      outRoot: args.outRoot,
    });
    return { kind: 'ready', server, allowApply: args.allowApply, outRoot };
  } catch (e) {
    if (e instanceof UsageError) return { kind: 'usage', message: e.message };
    throw e;
  }
}
