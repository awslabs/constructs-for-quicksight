// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { isRefusedOutdir } from '@cfq/core/assembly';
import { McpServer } from '@modelcontextprotocol/server';
import type * as z from 'zod/v4';
import type { ToolDefinition, ToolContext } from './tools/types';
import { guarded } from './result';
import { assertWithinLimit, createRenderGate, type RenderResourceLimits } from './limits';
import { validateDefinitionTool } from './tools/validate_definition';
import { checkExpressionTool } from './tools/check_expression';
import { inferTypesTool } from './tools/infer_types';
import { simulateDataprepTool } from './tools/simulate_dataprep';
import { synthCliPlanTool } from './tools/synth_cli_plan';
import { importDashboardTool } from './tools/import_dashboard';
import { applyTool } from './tools/apply';
import { lineagePayloadTool } from './tools/lineage_payload';
import { lineageUrlTool } from './tools/lineage_url';
import { lineageMarkdownTool } from './tools/lineage_markdown';
import { renderFormulaTool } from './tools/render_formula';

const PACKAGE_JSON = createRequire(__filename)('../package.json') as { version: string };

export interface ServerOptions {
  /** Registers the `apply` tool. Off by default because apply mutates an AWS account with the caller's credentials. */
  readonly allowApply: boolean;
  readonly stderr?: NodeJS.WritableStream;
  /** An absolute directory file output (render_formula, import_dashboard outDir) is confined under. Resolved once, at start; without it no tool writes a file. */
  readonly outRoot?: string;
  /** Overrides the render_formula wall-clock bound. For tests only; the command line has no flag for it. */
  readonly renderTimeoutMs?: number;
  /** How many render_formula renders this server runs at once (default MAX_CONCURRENT_RENDERS); later calls wait in a bounded queue inside the call's time budget, then fail as RenderBusyError. Counted per server. */
  readonly maxConcurrentRenders?: number;
  /** Overrides the render worker heap limits. For tests only; the command line has no flag for it. */
  readonly renderResourceLimits?: RenderResourceLimits;
}

/** The one table every tool is registered from. */
export const TOOLS: readonly ToolDefinition<z.ZodObject>[] = [
  validateDefinitionTool,
  checkExpressionTool,
  inferTypesTool,
  simulateDataprepTool,
  synthCliPlanTool,
  importDashboardTool,
  lineagePayloadTool,
  lineageUrlTool,
  lineageMarkdownTool,
  renderFormulaTool,
  applyTool,
];

export function toolsFor(opts: ServerOptions): ToolDefinition<z.ZodObject>[] {
  return TOOLS.filter((t) => !t.requiresAllowApply || opts.allowApply);
}

/** The real path of the out root; a root that does not exist or is not a directory is a startup error, not a per-call one. */
export function resolveOutRoot(root: string): string {
  let real: string;
  try {
    real = fs.realpathSync.native(root);
  } catch (e) {
    throw new UsageError(`--out-root ${root} cannot be used: ${(e as Error).message}`);
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new UsageError(`--out-root ${root} is not a directory`);
  }
  if (isRefusedOutdir(real)) {
    throw new UsageError(
      `--out-root ${root} is a filesystem root; give a writable directory below it`,
    );
  }
  return real;
}

/** The line written to stderr once the server is connected. */
export function readyLine(allowApply: boolean, outRoot?: string): string {
  const apply = allowApply ? 'ENABLED (--allow-apply)' : 'disabled';
  const root = outRoot === undefined ? '' : `; out-root=${outRoot}`;
  return `cfq-mcp ready; apply ${apply}${root}\n`;
}

/** createServer, plus the real path of the out root (resolved here, once) for the ready line. */
export function buildServer(opts: ServerOptions): { server: McpServer; outRoot?: string } {
  // The option was renamed from formulaOutRoot. A caller still passing the old key (plain JavaScript, or an options
  // object built by spreading) would otherwise get a server with no out root and fail later, per call; fail here.
  if ('formulaOutRoot' in opts) {
    throw new UsageError('ServerOptions.formulaOutRoot was renamed to outRoot');
  }
  const server = new McpServer({ name: 'cfq-mcp', version: PACKAGE_JSON.version });
  const outRoot = opts.outRoot === undefined ? undefined : resolveOutRoot(opts.outRoot);
  const ctx: ToolContext = {
    stderr: opts.stderr ?? process.stderr,
    outRoot,
    renderTimeoutMs: opts.renderTimeoutMs,
    renderResourceLimits: opts.renderResourceLimits,
    // Built here, so the count belongs to this server and two servers in one process never share it.
    renderGate: createRenderGate(opts.maxConcurrentRenders),
  };
  for (const tool of toolsFor(opts)) {
    // One gate for every tool: the whole parsed argument object is bounded before any handler code runs, so the
    // bound holds for each argument of each tool without a per-field call that a new field could forget.
    const run = guarded((input: unknown) => {
      assertWithinLimit(input, `${tool.name} arguments`);
      return tool.handler(input as never, ctx);
    });
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.inputSchema },
      // The spread gives the SDK's index-signature result type; an interface alone is not assignable to it.
      async (input: unknown) => ({ ...(await run(input)) }),
    );
  }
  return { server, outRoot };
}

export function createServer(opts: ServerOptions): McpServer {
  return buildServer(opts).server;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export const USAGE =
  'usage: cfq-mcp [--allow-apply] [--out-root <absolute dir>]\n' +
  '  --allow-apply              register the apply tool (mutates an AWS account with the caller credentials)\n' +
  '  --out-root <absolute dir>  allow render_formula and import_dashboard to write files, only under this directory\n';

/** argv without node and script. Only --allow-apply, --out-root <absolute dir> and --help are accepted; anything else is a usage error so a typo never silently enables or disables apply. */
export function parseArgs(argv: string[]): {
  allowApply: boolean;
  help: boolean;
  outRoot?: string;
} {
  let allowApply = false;
  let help = false;
  let outRoot: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--allow-apply') allowApply = true;
    else if (a === '--help' || a === '-h') help = true;
    else if (a === '--formula-out-root') {
      throw new UsageError('--formula-out-root was renamed to --out-root');
    } else if (a === '--out-root') {
      if (outRoot !== undefined) {
        throw new UsageError('--out-root given more than once');
      }
      const value = argv[++i];
      if (value === undefined || value.startsWith('-')) {
        throw new UsageError('--out-root needs an absolute directory');
      }
      if (!path.isAbsolute(value)) {
        throw new UsageError(`--out-root must be an absolute path: ${value}`);
      }
      outRoot = value;
    } else throw new UsageError(`unknown argument: ${a}\n${USAGE}`);
  }
  return outRoot === undefined ? { allowApply, help } : { allowApply, help, outRoot };
}
