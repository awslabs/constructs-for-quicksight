// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { FunctionEntry, loadCatalog } from './catalog-schema';
import {
  ARG_NODE_GUARDS,
  ARG_TYPE_OVERRIDES,
  METHOD_RENAMES,
  checkTables,
  emitFnClass,
} from './emit-fn-class';

const USAGE = 'usage: generate-functions [--check]';
const GENERATE_COMMAND = 'yarn workspace @cfq/schema-gen generate:functions';

/** The text of functions.json for a loaded catalog: the one serializer the generator and the drift test share. */
export function serializeCatalog(entries: readonly FunctionEntry[]): string {
  return `${JSON.stringify(entries, null, 2)}\n`;
}

/** The two files the catalog at sourceYaml renders to, by file name. */
export function renderFunctions(sourceYaml: string): Record<string, string> {
  const entries = loadCatalog(sourceYaml);
  // The shipped rename, override and guard tables must each match the shipped catalog; a table handed to emitFnClass by a test is its own.
  checkTables(entries, METHOD_RENAMES, ARG_TYPE_OVERRIDES, ARG_NODE_GUARDS);
  return {
    'functions.json': serializeCatalog(entries),
    'functions.ts': emitFnClass(entries),
  };
}

export function generateFunctions(sourceYaml: string, outDir: string): void {
  const files = renderFunctions(sourceYaml);
  fs.mkdirSync(outDir, { recursive: true });
  for (const [name, text] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) {
    // nosemgrep: fs-remove-or-write-non-literal-path -- a generated file name under the output directory the operator named
    fs.writeFileSync(path.join(outDir, name), text);
  }
}

/** The names of the two files that are missing from outDir or differ from a regeneration. */
export function functionsDrift(sourceYaml: string, outDir: string): string[] {
  const files = renderFunctions(sourceYaml);
  return Object.entries(files)
    .filter(([name, text]) => {
      const file = path.join(outDir, name);
      return !fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text;
    })
    .map(([name]) => name)
    .sort();
}

/** outDir is the directory written or checked: packages/core/src/expr unless a test hands in a scratch one. */
export function main(argv: readonly string[] = process.argv.slice(2), outDir?: string): number {
  const check = argv.length === 1 && argv[0] === '--check';
  if (argv.length > 0 && !check) throw new Error(USAGE);
  const here = path.resolve(__dirname, '..');
  const source = path.join(here, 'functions-source.yaml');
  const target = outDir ?? path.resolve(here, '..', 'core', 'src', 'expr');
  if (check) {
    const stale = functionsDrift(source, target);
    if (stale.length > 0) {
      process.stderr.write(`out of date: ${stale.join(', ')}; run: ${GENERATE_COMMAND}\n`);
      return 1;
    }
    process.stdout.write('function catalog is current (functions.json, functions.ts)\n');
    return 0;
  }
  generateFunctions(source, target);
  process.stdout.write(`wrote functions.json and functions.ts to ${target}\n`);
  return 0;
}

if (require.main === module) {
  try {
    process.exit(main());
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
