// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { compareDirs } from './report';
import { runEntry } from './run';

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
function args(all: string[], name: string): string[] {
  return all.flatMap((a, i) => (a === name && all[i + 1] ? [all[i + 1]] : []));
}

const usage =
  'usage: cfq-parity run --entry <file.ts> --out <dir> | cfq-parity compare --oracle <dir> --port <dir> --out <report.json> [--ignore <pointer-glob>]...';

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (cmd === 'run') {
    const entry = arg(rest, '--entry');
    const out = arg(rest, '--out');
    if (!entry || !out) {
      console.error(usage);
      return 2;
    }
    const written = runEntry(entry, out);
    console.log(`cfq-parity run: wrote ${written.length} files to ${out}`);
    return 0;
  }
  if (cmd === 'compare') {
    const oracle = arg(rest, '--oracle');
    const port = arg(rest, '--port');
    const out = arg(rest, '--out');
    if (!oracle || !port || !out) {
      console.error(usage);
      return 2;
    }
    const report = compareDirs(oracle, port, { ignore: args(rest, '--ignore') });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
    const s = report.summary;
    console.log(
      `cfq-parity compare: ${s.files} files, ${s.matching} match, ${s.differing} differ, ${s.missing} missing, ${s.pointers} differing pointers; report ${out}`,
    );
    return s.differing + s.missing === 0 ? 0 : 1;
  }
  console.error(usage);
  return 2;
}

if (require.main === module) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(`cfq-parity: ${(e as Error).message}`);
    process.exit(2);
  }
}
