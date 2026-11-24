#!/usr/bin/env node
// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { readyLine, USAGE } from './server';
import { startup } from './startup';

/** stdout is the JSON-RPC channel: nothing here may write to it except the transport. */
async function main(): Promise<void> {
  const started = startup(process.argv.slice(2), process.stderr);
  if (started.kind === 'help') {
    process.stderr.write(USAGE);
    process.exit(0);
  }
  if (started.kind === 'usage') {
    process.stderr.write(`${started.message}\n`);
    process.exit(64);
  }
  await started.server.connect(new StdioServerTransport());
  process.stderr.write(readyLine(started.allowApply, started.outRoot));
}

main().catch((e) => {
  process.stderr.write(
    `cfq-mcp failed to start: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`,
  );
  process.exit(1);
});
