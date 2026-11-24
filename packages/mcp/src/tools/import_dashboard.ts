// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as path from 'node:path';
import * as z from 'zod/v4';
import { runImport } from '@cfq/cli';
import { defineTool } from './types';
import { OutDirRequiredError, outRootMissing, writeConfined } from './out_file';
import { MAX_INLINE_SOURCE_BYTES, MAX_INLINE_SOURCE_HARD_BYTES } from '../limits';
import { awsOptionsShape } from '../schemas';
import { ok } from '../result';

export const importDashboardTool = defineTool({
  name: 'import_dashboard',
  title: 'Import an existing dashboard, analysis, or dataset as TypeScript',
  description:
    'Calls describe-dashboard-definition, describe-analysis-definition, or describe-data-set with the caller AWS credentials and returns TypeScript source that rebuilds the resource with @cfq/core. Read-only. ' +
    `A source over ${MAX_INLINE_SOURCE_BYTES} bytes is not returned inline by default: pass outDir (an absolute directory inside the server's --out-root) and it is written to <sha256>.ts there, returned as { file: { name, sha256, bytes } }, or pass inline: true to get the whole source in the result (inline: true cannot be combined with outDir). inline: true has a hard ceiling of ${MAX_INLINE_SOURCE_HARD_BYTES} bytes; a larger source is only written to a file with outDir.`,
  inputSchema: z
    .strictObject({
      id: z.string().min(1),
      kind: z.enum(['dashboard', 'analysis', 'data-set']),
      inline: z.boolean().optional(),
      outDir: z
        .string()
        .min(1)
        .refine((value) => path.isAbsolute(value), { message: 'outDir must be an absolute path' })
        .optional(),
      ...awsOptionsShape,
    })
    .refine((input) => !(input.inline === true && input.outDir !== undefined), {
      message: 'inline: true cannot be combined with outDir; pass one of them',
      path: ['outDir'],
    }),
  network: 'read',
  requiresAllowApply: false,
  async handler({ id, kind, region, profile, inline, outDir }, ctx) {
    // Refused before AWS is called: an outDir the server cannot honor is not worth a describe call.
    if (outDir !== undefined && ctx.outRoot === undefined) throw outRootMissing();
    const source = await runImport(kind, { id, region, profile });
    const size = Buffer.byteLength(source, 'utf8');
    const inlineFits = size <= MAX_INLINE_SOURCE_HARD_BYTES;
    if (size <= MAX_INLINE_SOURCE_BYTES || (inline === true && inlineFits)) return ok({ source });
    if (outDir === undefined || ctx.outRoot === undefined) {
      const limit = inline === true ? MAX_INLINE_SOURCE_HARD_BYTES : MAX_INLINE_SOURCE_BYTES;
      throw new OutDirRequiredError('import_dashboard source', size, limit, {
        inlineAllowed: inlineFits,
        rootConfigured: ctx.outRoot !== undefined,
      });
    }
    return ok({ file: writeConfined(ctx.outRoot, outDir, source, 'ts') });
  },
});
