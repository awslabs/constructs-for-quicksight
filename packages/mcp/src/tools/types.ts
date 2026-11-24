// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type * as z from 'zod/v4';
import type { ToolResult } from '../result';
import type { RenderGate, RenderResourceLimits } from '../limits';

export interface ToolContext {
  /** Where audit and readiness lines go. Never stdout: that is the JSON-RPC channel. */
  readonly stderr: NodeJS.WritableStream;
  /** The real path of the directory file output is confined under (--out-root); undefined when the server was started without it. */
  readonly outRoot?: string;
  /** Overrides the render worker heap limits for render_formula. Not reachable from the command line; a test seam. */
  readonly renderResourceLimits?: RenderResourceLimits;
  /** The render slots of this server, built once in buildServer from ServerOptions.maxConcurrentRenders; a handler called without one uses a shared default. */
  readonly renderGate?: RenderGate;
  /** Overrides RENDER_TIMEOUT_MS for render_formula. Not reachable from the command line; a test seam for renders that are slow on a loaded machine. */
  readonly renderTimeoutMs?: number;
}

export interface ToolDefinition<S extends z.ZodObject> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** The tool's input shape, exactly. The SDK validates arguments against it before the handler runs. */
  readonly inputSchema: S;
  /** 'none': no network. 'read': read-only AWS describe calls. 'write': mutates an AWS account. Pinned by tests/no_network.test.ts. */
  readonly network: 'none' | 'read' | 'write';
  /** When true the tool is registered only if the server was started with --allow-apply. */
  readonly requiresAllowApply: boolean;
  handler(input: z.output<S>, ctx: ToolContext): Promise<ToolResult>;
}

/** Identity function that lets TypeScript infer S from the schema literal. */
export function defineTool<S extends z.ZodObject>(def: ToolDefinition<S>): ToolDefinition<S> {
  return def;
}
