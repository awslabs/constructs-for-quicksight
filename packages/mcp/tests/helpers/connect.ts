// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Writable } from 'node:stream';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createServer, ServerOptions } from '../../src/server';
import type { ToolResult } from '../../src/result';

/** Collects what the server writes to its stderr so a test can read audit lines. */
export class MemoryStream extends Writable {
  readonly chunks: string[] = [];
  override _write(
    chunk: Buffer | string,
    _enc: BufferEncoding,
    cb: (err?: Error | null) => void,
  ): void {
    this.chunks.push(chunk.toString());
    cb();
  }
  lines(): string[] {
    return this.chunks
      .join('')
      .split('\n')
      .filter((l) => l.length > 0);
  }
}

export async function connect(opts: Partial<ServerOptions> = {}) {
  const stderr = new MemoryStream();
  const server = createServer({ allowApply: false, stderr, ...opts });
  const client = new Client({ name: 'cfq-mcp-tests', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    server,
    stderr,
    async close() {
      await client.close();
      await server.close();
    },
  };
}

export async function callTool(
  client: Client,
  name: string,
  args: { [key: string]: unknown },
): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as unknown as ToolResult;
}
