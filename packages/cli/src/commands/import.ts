// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Command } from 'commander';
import { createAwsContext } from '../aws/context';
import { refuse } from '../errors';
import { describeDefinition, IMPORT_KINDS } from '../import/describeDefinition';
import { emitSource, ImportKind } from '../import/emit';
import { Io, ioOf, silentIo } from '../run';

/** `out` is optional: absent, the source is returned and nothing is written. */
export interface ImportOptions {
  id: string;
  out?: string;
  region?: string;
  profile?: string;
}

/** Returns the TypeScript source it emitted, and wrote when `out` is given. */
export async function runImport(
  kind: ImportKind,
  opts: ImportOptions,
  io: Io = silentIo(),
): Promise<string> {
  // argv reaches this as a plain string; the check keeps a typo out of describeDefinition.
  if (!(IMPORT_KINDS as readonly string[]).includes(kind)) {
    refuse(`kind must be one of ${IMPORT_KINDS.join(', ')}; got "${kind}"`);
  }
  const ctx = await createAwsContext({ region: opts.region, profile: opts.profile });
  const described = await describeDefinition(ctx.quicksight, ctx.identity.account, kind, opts.id);
  // Re-parse what is about to be rendered, so a definition that JSON cannot carry
  // (a cycle, a BigInt) is refused before a file is written.
  JSON.parse(JSON.stringify(described.definition));
  const source = emitSource(described);
  if (opts.out === undefined) {
    io.stdout(source); // the MCP import_dashboard tool and a shell pipe take it from here
    return source;
  }
  fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
  // nosemgrep: fs-remove-or-write-non-literal-path -- the output file is the path the user typed for --out
  fs.writeFileSync(opts.out, source);
  io.stdout(`wrote ${opts.out} (${source.split('\n').length} lines)\n`);
  return source;
}

export function registerImportCommand(program: Command): void {
  program
    .command('import')
    .description(
      'Describe an existing dashboard, analysis or data set and write it as @cfq/core TypeScript',
    )
    .argument('<kind>', 'dashboard | analysis | data-set')
    .requiredOption('--id <id>', 'resource id')
    .option('--out <file.ts>', 'TypeScript file to write (default: print the source to stdout)')
    .option('--region <region>', 'AWS region (default: AWS_REGION)')
    .option('--profile <profile>', 'AWS profile from the default credential chain')
    .action(async (kind: string, opts: ImportOptions, cmd: Command) => {
      await runImport(kind as ImportKind, opts, ioOf(cmd));
    });
}
