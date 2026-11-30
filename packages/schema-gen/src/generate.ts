// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkApiNames, loadApiNames } from './api-names';
import { checkCompliance } from './compliance';
import { emitAll } from './emit';
import { buildModel, Model } from './generate-model';
import { loadSchemas } from './load';
import { QUICKSIGHT_TYPES, SchemaVersions } from './types';
import { emitValidators } from './validate';

const USAGE = 'usage: generate [--check] [--out <dir>]';
const GENERATE_COMMAND = 'yarn workspace @cfq/schema-gen generate';

export interface GenerateOptions {
  readonly schemasDir: string;
  readonly overridesPath: string;
  readonly variantsPath: string;
  readonly apiNamesPath: string;
  readonly versionsPath: string;
}

/** Refuses when a committed schema file is not the one SCHEMA_VERSIONS.json records, so generated code always traces to a recorded fetch. */
export function verifyVersions(schemasDir: string, versionsPath: string): void {
  if (!fs.existsSync(versionsPath)) {
    throw new Error(
      `${versionsPath}: missing; SCHEMA_VERSIONS.json lives beside the generated code (yarn fetch writes it)`,
    );
  }
  const versions = JSON.parse(fs.readFileSync(versionsPath, 'utf8')) as SchemaVersions;
  for (const t of QUICKSIGHT_TYPES) {
    const entry = versions[t.typeName];
    if (!entry) throw new Error(`${versionsPath}: no entry for ${t.typeName}`);
    const actual = createHash('sha256')
      .update(fs.readFileSync(path.join(schemasDir, t.file)))
      .digest('hex');
    if (actual !== entry.sha256) {
      throw new Error(
        `${t.file}: sha256 does not match ${versionsPath}; run yarn fetch or restore the file`,
      );
    }
  }
}

/** The generated files, the model they were written from, and the definitions the loader generated under another name. */
function generateWithModel(opts: GenerateOptions): {
  files: Record<string, string>;
  model: Model;
  renamed: ReadonlyMap<string, string>;
} {
  verifyVersions(opts.schemasDir, opts.versionsPath);
  const loaded = loadSchemas(opts.schemasDir, opts.overridesPath, opts.variantsPath);
  try {
    const model = buildModel(loaded);
    checkCompliance(model);
    const api = loadApiNames(opts.apiNamesPath);
    checkApiNames(model, api);
    return {
      files: { ...emitAll(model, api), 'validators.ts': emitValidators(model) },
      model,
      renamed: loaded.renamed,
    };
  } catch (err) {
    throw withRenamedLines(err, loaded.renamed);
  }
}

/**
 * A failure after the schemas loaded can name a generated type that no schema holds, because a definition named like a resource's
 * root struct is generated under another name. When there are renames, the message ends with the `renamed:` lines, so the run that
 * fails still says which schema definition each generated name stands for. With none, or with a throwable that is no Error, the
 * failure is as it was. So it is for an Error whose message cannot be assigned (a frozen Error, or a class whose `message` is a
 * getter with no setter): the original failure is rethrown without the lines, and the TypeError the assignment would raise never
 * takes its place.
 */
function withRenamedLines(err: unknown, renamed: ReadonlyMap<string, string>): unknown {
  if (renamed.size === 0 || !(err instanceof Error)) return err;
  try {
    err.message = [err.message, ...renamedLines(renamed)].join('\n');
  } catch {
    // The failure the run had is the one to report; the lines only help to read it.
  }
  return err;
}

export function generate(opts: GenerateOptions): Record<string, string> {
  return generateWithModel(opts).files;
}

/**
 * One line of figures counted from the model, not from the emitted text: the structs by origin (their sum is `structs`), the
 * enums, the camelCase member names MEMBER_NAMES holds, and the variant types. It is counts only: a rename, a type, a pattern or a
 * constraint change moves no count, so an unchanged line does not show the model unchanged. `--check` is the guard for that; the line
 * tells a reviewer how large a schema refresh was.
 */
export function measuredLine(model: Model): string {
  const structs = (origin: Model['structs'][number]['origin']): number =>
    model.structs.filter((s) => s.origin === origin).length;
  return [
    `measured: structs ${model.structs.length}`,
    `definition ${structs('definition')}`,
    `hoisted ${structs('hoisted')}`,
    `resource ${structs('resource')}`,
    `enums ${model.enums.length}`,
    `members ${model.memberNames.length}`,
    `variants ${model.variants.length}`,
  ].join(' ');
}

/**
 * One line for each schema definition the loader generated under another name, in the order of the map (schema-name order): the
 * definition is named like a resource's root struct, so it is generated as `<Name>Item`. A map definition has no type of its own,
 * so for it the generated name is only the key overrides.json and the `$ref`s use. Printed after the measured line, for a reviewer
 * and a commit message; none for the committed schemas.
 */
export function renamedLines(renamed: ReadonlyMap<string, string>): string[] {
  return [...renamed].map(
    ([schemaName, generated]) => `renamed: definition ${schemaName} is generated as ${generated}`,
  );
}

export function writeGenerated(files: Record<string, string>, outDir: string): void {
  fs.mkdirSync(outDir, { recursive: true });
  for (const name of Object.keys(files).sort()) {
    // nosemgrep: fs-remove-or-write-non-literal-path -- a generated file name under the output directory the operator named
    fs.writeFileSync(path.join(outDir, name), files[name]!);
  }
}

/**
 * Names of generated files that are missing from outDir or differ byte for byte, plus every other
 * file below outDir whatever its extension (a hand-added file, a compiled copy, or the previous name
 * of a renamed output): the generator owns the directory, so a stray one is drift. SCHEMA_VERSIONS.json
 * is the one exception, the recorded input `fetch` writes there. Nothing is deleted here.
 */
export function driftOf(files: Record<string, string>, outDir: string): string[] {
  const { stale, stray } = driftParts(files, outDir);
  return [...stale, ...stray].sort();
}

/**
 * Generated files that are missing or differ (`generate` cures these) and every other file below outDir, at any depth and whatever
 * its extension, except SCHEMA_VERSIONS.json (the generator never deletes these; a person does).
 */
function driftParts(
  files: Record<string, string>,
  outDir: string,
): { stale: string[]; stray: string[] } {
  const stale: string[] = [];
  for (const name of Object.keys(files)) {
    const p = path.join(outDir, name);
    if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== files[name]) stale.push(name);
  }
  const stray = existingFiles(outDir).filter(
    (name) => name !== VERSIONS_FILE && !Object.prototype.hasOwnProperty.call(files, name),
  );
  return { stale: stale.sort(), stray: stray.sort() };
}

/** The recorded input that `fetch` writes beside the generated output; it is never a stray file. */
const VERSIONS_FILE = 'SCHEMA_VERSIONS.json';

/** Every file below `dir` as a `/`-separated path relative to it, whatever its extension; none when `dir` does not exist. */
function existingFiles(dir: string, prefix = ''): string[] {
  if (!fs.existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = `${prefix}${entry.name}`;
    if (entry.isDirectory())
      found.push(...existingFiles(path.join(dir, entry.name), `${relative}/`));
    else found.push(relative);
  }
  return found;
}

/**
 * What a failed `--check` prints, or undefined when the directory is current. The two causes get two
 * fixes: running the generator cures a missing or differing file and can never remove a stray one.
 */
export function driftMessage(
  files: Record<string, string>,
  outDir: string,
  command = GENERATE_COMMAND,
): string | undefined {
  const { stale, stray } = driftParts(files, outDir);
  const lines: string[] = [];
  if (stale.length > 0) lines.push(`out of date: ${stale.join(', ')}; run: ${command}`);
  if (stray.length > 0) lines.push(`not generated: ${stray.join(', ')}; delete them`);
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/** Newlines, the figure `wc -l` prints; `split('\n').length` counts the empty piece after the last one. */
function lineCount(text: string): number {
  return (text.match(/\n/g) ?? []).length;
}

export interface CliArgs {
  readonly check: boolean;
  readonly outDir?: string;
}

/**
 * Only `--check` and `--out <dir>`, each at most once, in either order: anything else is the usage
 * line. An empty directory is refused too: an unset shell variable (`--out "$SCRATCH"`) must never
 * fall back to the committed directory.
 */
export function parseArgs(argv: readonly string[]): CliArgs {
  let check = false;
  let outDir: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--check' && !check) {
      check = true;
    } else if (arg === '--out' && outDir === undefined) {
      const value = argv[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) throw new Error(USAGE);
      outDir = value;
      i++;
    } else {
      throw new Error(USAGE);
    }
  }
  return outDir === undefined ? { check } : { check, outDir };
}

/** `value` as one shell word: left as it is when it holds only characters a shell never splits or expands, else single-quoted. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * `defaultOutDir` is the directory written or checked when `--out` is absent; the committed
 * directory unless a test hands in a scratch one.
 */
export function main(argv: string[] = process.argv.slice(2), defaultOutDir?: string): number {
  const args = parseArgs(argv);
  const here = path.resolve(__dirname, '..');
  const committedDir = path.resolve(here, '..', 'core', 'src', 'generated');
  const outDir =
    args.outDir !== undefined ? path.resolve(args.outDir) : (defaultOutDir ?? committedDir);
  const { files, model, renamed } = generateWithModel({
    schemasDir: path.join(here, 'schemas'),
    overridesPath: path.join(here, 'overrides.json'),
    variantsPath: path.join(here, 'variants.json'),
    apiNamesPath: path.join(here, 'api-names.json'),
    // An input, like the schemas: `fetch` writes core's copy, so a scratch --out neither needs nor supplies one.
    versionsPath: path.join(committedDir, VERSIONS_FILE),
  });
  // Printed whether or not the output is current: a change meant to leave the generated model alone leaves this line alone.
  process.stdout.write(`${measuredLine(model)}\n`);
  for (const line of renamedLines(renamed)) process.stdout.write(`${line}\n`);
  if (args.check) {
    // The fix regenerates the directory that was checked: a scratch --out is named in the command.
    const command =
      args.outDir === undefined
        ? GENERATE_COMMAND
        : `${GENERATE_COMMAND} --out ${shellQuote(outDir)}`;
    const drift = driftMessage(files, outDir, command);
    if (drift !== undefined) {
      process.stderr.write(`${drift}\n`);
      return 1;
    }
    process.stdout.write(`generated output is current (${Object.keys(files).length} files)\n`);
    return 0;
  }
  writeGenerated(files, outDir);
  for (const name of Object.keys(files).sort()) {
    process.stdout.write(`${name} ${lineCount(files[name]!)} lines\n`);
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exit(main());
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
    process.exit(1);
  }
}
