// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { RuleFinding } from '@cfq/core';

export interface TextContent {
  type: 'text';
  text: string;
}

/**
 * The shape every tool handler returns. structuredContent is what a client reads; content is the
 * same data as text for hosts that show only text.
 */
export interface ToolResult {
  content: TextContent[];
  structuredContent?: { [key: string]: unknown };
  isError?: boolean;
}

function text(value: unknown): TextContent[] {
  return [
    { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
  ];
}

export function ok(structured: { [key: string]: unknown }): ToolResult {
  return { content: text(structured), structuredContent: structured };
}

/** Validation failed: the findings are the result, flagged as an error so the model sees them as such. */
export function failFindings(findings: RuleFinding[]): ToolResult {
  return { content: text({ findings }), structuredContent: { findings }, isError: true };
}

/**
 * Any thrown value becomes a structured error. The name is kept verbatim because AWS SDK errors
 * carry the service error name there. The one text content is the message byte for byte (the
 * isError rule: content[0].text === message, no class-name prefix), so a cli refusal's fixed
 * sentence reaches the host unchanged; the name is in structuredContent only.
 */
export function failError(err: unknown): ToolResult {
  const name = err instanceof Error && err.name ? err.name : 'UnknownError';
  const message = err instanceof Error ? err.message : String(err);
  return {
    content: text(message),
    structuredContent: { error: { name, message } },
    isError: true,
  };
}

/** Wraps a handler so nothing it throws reaches the transport. */
export function guarded<I>(
  fn: (input: I) => Promise<ToolResult>,
): (input: I) => Promise<ToolResult> {
  return async (input: I) => {
    try {
      return await fn(input);
    } catch (err) {
      return failError(err);
    }
  };
}
