// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileStem, shortenFileName, writePrivate } from '@cfq/core/assembly';
import canonicalize from 'canonicalize';
import { OPERATION_TYPES, RESOURCE_OPS, stepNoteOf } from '../aws/resourceOps';
import { refuse } from '../errors';
import { confinePath } from '../paths';
import type { Plan } from './types';

/** Sorted-key JSON so a plan over unchanged inputs is byte-identical run to run. */
export function stableJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.keys(value as object)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/**
 * The plan digest: sha256, lowercase hex, of the RFC 8785 canonical JSON (sorted keys, no whitespace,
 * UTF-8) of the whole Plan with the `digest` member removed. `canonicalize` is the JCS implementation;
 * the same function serves the writer and the reader's check, so the two cannot drift.
 */
export function planDigest(plan: Omit<Plan, 'digest'> | Plan): string {
  const withoutDigest = Object.fromEntries(Object.entries(plan).filter(([k]) => k !== 'digest'));
  return crypto
    .createHash('sha256')
    .update(canonicalize(withoutDigest) as string, 'utf8')
    .digest('hex');
}

// The cli declares no file writer. Every file it puts under an assembly goes through core's `writePrivate`
// (`@cfq/core/assembly`): a short `.cfq-<random>.tmp` temporary in the target's directory, opened with
// O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY at mode 0600, written whole, fsync'd and renamed over the target,
// and unlinked on a failure after the open. A link planted at the target after the confinement check is
// therefore replaced by the rename and never followed, an earlier run's file is replaced rather than refused,
// and a failed write leaves neither a half-written target nor a stray temporary. Core's writer makes no
// parent directory, so the callers below make theirs first. Concurrent `cfq` runs on one assembly directory
// are unsupported: a `.cfq-*.tmp` a killed process left behind is cleared by the next `--emit-inputs` run into
// that directory (`staleInputs`) and by the next `synth` into the assembly.

/**
 * Writes the plan as one file, mode 0600, through writePrivate; the parent directory is made first. Every step
 * body is already inlined in `PlanStep.input`, so nothing is written beside it and `apply` has nothing else to
 * read. A second `cfq plan` to the same `--out` replaces the earlier plan. Returns the sha256 (lowercase hex) of the
 * exact bytes written, which is what `cfq apply --plan-sha256` pins; unlike the plan's own `digest`, it cannot be
 * recomputed by whoever edits the file without the edit showing.
 */
export function writePlan(plan: Plan, planFile: string): { sha256: string } {
  fs.mkdirSync(path.dirname(planFile), { recursive: true });
  const bytes = stableJson(plan);
  writePrivate(planFile, bytes);
  return { sha256: crypto.createHash('sha256').update(bytes, 'utf8').digest('hex') };
}

/**
 * The template `--emit-inputs` writes for `update-dashboard-published-version`, whose `PlanStep.input` is null
 * because its VersionNumber exists only after the preceding update-dashboard runs. It is built from that
 * preceding step's AwsAccountId and DashboardId (the update-dashboard step of the same resource, emitted right
 * before the publish step), with VersionNumber the bare integer 0. The README tells the user to replace the 0
 * with the integer parsed from the trailing /version/<n> of the previous response's VersionArn. Never a quoted
 * string: the AWS CLI type-checks --cli-input-json and rejects "3" for an integer field, and an unfilled 0 is
 * rejected too (the operation's minimum is 1), which is the intended failure of an unfilled template.
 */
function publishTemplate(plan: Plan, index: number): object {
  const prev = plan.steps[index - 1];
  const body = prev?.input as Record<string, unknown> | null | undefined;
  if (
    !prev ||
    prev.operation !== 'update-dashboard' ||
    prev.constructPath !== plan.steps[index].constructPath ||
    typeof body?.['AwsAccountId'] !== 'string' ||
    typeof body?.['DashboardId'] !== 'string'
  ) {
    refuse(
      `step ${index + 1} update-dashboard-published-version must directly follow update-dashboard for ${plan.steps[index].constructPath}`,
    );
  }
  return { AwsAccountId: body['AwsAccountId'], DashboardId: body['DashboardId'], VersionNumber: 0 };
}

/**
 * The entries an earlier `--emit-inputs` run wrote: `<nn>-*.json` (two or more decimal digits, a hyphen, anything,
 * `.json`, so `1-x.json` is not a step file while `100-x.json` is; a run writes one width, `max(2, digits(steps))`,
 * and this reads any width of two or more back, so a later run clears an earlier run's files whatever its width),
 * `README.md` and `.gitignore`, plus the temporary a crashed run leaves behind (`.cfq-*.tmp`), and nothing else.
 */
const OWN_ENTRY = /^(\d{2,}-.*\.json|README\.md|\.gitignore|\.cfq-.*\.tmp)$/;

/**
 * `--emit-inputs <dir>` through the one confinement helper: a refusal is `confinePath`'s message under the option
 * name, exit 2, with nothing created. The value returned is the path `confinePath` returned, the one `emitInputs`
 * creates and `runPlan` prints, never the string the user passed. The helper refuses a relative candidate; the
 * `cfq` binary makes a relative `--emit-inputs` argument absolute before any check (`absoluteArg` in
 * commands/plan.ts), so this function resolves nothing and a library caller's relative `dir` draws the helper's
 * confinement text.
 */
export function confineInputs(assembly: string, dir: string): string {
  try {
    return confinePath(assembly, dir);
  } catch (e) {
    return refuse(`--emit-inputs ${dir}: ${(e as Error).message}`);
  }
}

/**
 * The clear-or-refuse rule, read over `<dir>`'s direct entries. A missing `<dir>` has nothing to clear. A non-empty
 * one is admitted only when every entry is a regular file matching OWN_ENTRY; otherwise the run refuses with exit 2,
 * nothing written and nothing removed (a subdirectory of any name, a `notes.txt`, a `<dir>` that is itself a file).
 * A `.cfq-*.tmp` entry is the temporary a run that died between the writer's open and its rename left behind: it is
 * cleared with the earlier run's files and is never a reason to refuse, and every such entry is cleared, one or many
 * (two dead runs, or one run that died twice, leave two). That is sound only because concurrent `cfq` runs on one
 * assembly directory are unsupported, so a `.cfq-*.tmp` here is a dead run's and never a live sibling's. Returns the
 * entries to remove before the new files are written; `runPlan` calls it before any describe call so a refusal
 * leaves nothing on disk, and `emitInputs` calls it again and removes what it names. An earlier run's `README.md`
 * cannot be told from a user's own, so both go: notes belong outside `<dir>`. `planWritten` is true for the second
 * call, which runs once the plan file may be on disk: the refusal then says only that nothing was removed, never that
 * nothing was written.
 */
export function staleInputs(dir: string, planWritten = false): string[] {
  if (!fs.existsSync(dir)) return [];
  if (!fs.statSync(dir).isDirectory()) refuse(`--emit-inputs ${dir} is not a directory`);
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    if (!e.isFile() || !OWN_ENTRY.test(e.name)) {
      refuse(
        `--emit-inputs ${dir} holds ${e.name}${e.isDirectory() ? '/' : ''}, which cfq plan did not write; move it away or choose an empty directory (${planWritten ? 'nothing removed' : 'nothing written, nothing removed'})`,
      );
    }
  }
  return entries.map((e) => e.name);
}

/**
 * One step of an `--emit-inputs` run, made whole before anything is written: the file's name and body, the README row, and the
 * README's sentence on what the step's request does not do when it has one (`stepNoteOf`, the note `cfq apply` prints after
 * that step's `ok`).
 */
interface InputRow {
  readonly name: string;
  readonly body: object;
  readonly line: string;
  readonly note?: string;
}

/**
 * Every step of the plan as the file and the README row it will be, in one pass over ALL of them, and every refusal a step can
 * draw: an operation the table declares no type for (whether the step waits or not), a step with no request body, and a publish
 * step that does not directly follow its update. `emitInputs` runs it before it unlinks or writes anything, so a refusal
 * leaves the directory of the earlier run exactly as it was.
 *
 * The wait column names the `aws quicksight` describe call that reports a step's status: `describe-<opSuffix>` of the type the
 * operation table gives the step, never spelled out of the operation. A grant step's own name would give no such call
 * (`describe-` plus `topic-permissions-v2` is no subcommand); the type of the step is what has a describe call.
 */
function inputRows(plan: Plan): InputRow[] {
  const width = Math.max(2, String(plan.steps.length).length);
  return plan.steps.map((step, i) => {
    const n = i + 1;
    const type = OPERATION_TYPES.get(step.operation);
    if (type === undefined) {
      refuse(`step ${n} ${step.operation} for ${step.constructPath}: unknown operation`);
    }
    const body =
      step.operation === 'update-dashboard-published-version'
        ? publishTemplate(plan, i)
        : step.input;
    if (body === null) {
      refuse(`step ${n} ${step.operation} for ${step.constructPath}: no request body`);
    }
    const name = `${String(n).padStart(width, '0')}-${shortenFileName(fileStem(step.constructPath))}.${step.operation}.json`;
    const wait = step.waitFor
      ? `\`${step.waitFor}\` from \`describe-${RESOURCE_OPS[type].opSuffix}\``
      : 'none';
    const note = stepNoteOf(step.operation, body);
    return {
      name,
      body,
      line: `| ${n} | \`${name}\` | \`${step.operation}\` | ${wait} |`,
      ...(note === undefined ? {} : { note: `Step ${n} (\`${name}\`): ${note}.` }),
    };
  });
}

/**
 * `cfq plan --emit-inputs <dir>`. `dir` must resolve, after the real path of the assembly and of its deepest existing
 * ancestor with the missing components rejoined unchanged, to a strict subdirectory of the assembly directory, never
 * the assembly itself (`confineInputs`, the same helper the MCP `synth_cli_plan` planPath check shares; it creates
 * nothing), else exit 2 with nothing written and nothing created. Then every step is checked (`inputRows`: an operation the
 * table declares no type for, whether the step waits or not, a step with no request body, a publish step that does not directly
 * follow its update), and a plan that draws a refusal there leaves the directory exactly as the earlier run left it. It is
 * created when missing, only once the checks have passed and at the path `confinePath` returned. Its stale entries (an
 * earlier run's files and every crashed run's `.cfq-*.tmp`, and nothing else, else refuse) are removed. Then a `.gitignore`
 * holding `*` is written, so the
 * files are ignored whatever the assembly directory is named, followed by the steps in plan order as
 * `<nn>-<encoded constructPath>.<operation>.json`. `<nn>` is the zero-padded 1-based position at one width for the
 * whole run, `max(2, digits(steps.length))`: a 9-step plan writes `01-` to `09-`, a 100-step plan `001-` to `100-`,
 * never `01-` beside `100-`, so the names' lexical order equals plan order. The encoded path is core's one encoder,
 * `shortenFileName(fileStem(constructPath))`, shortened as `cfq.out/` names are. Each file is the step's input with
 * `Credentials` kept, the publish step is the bare-integer template, and a README.md lists the files in order with
 * each step's waitFor, says under the table what a step's request does not do where the step has a note (`stepNoteOf`, the
 * sentence `cfq apply` prints after that step's `ok`), and says how to fill the template. Every file is mode 0600. Returns
 * the paths written, `.gitignore` and README included.
 */
export function emitInputs(plan: Plan, dir: string): string[] {
  const target = confineInputs(plan.assembly, dir);
  const stale = staleInputs(target, true);
  // Every step is checked, and every file's name and body made, before the directory is touched: a plan that draws any refusal
  // leaves the earlier run's files as they were, where a check made while writing would leave them cleared and the new ones half
  // written.
  const rows = inputRows(plan);
  fs.mkdirSync(target, { recursive: true });
  for (const name of stale) fs.unlinkSync(path.join(target, name));
  const written: string[] = [];
  const gitignore = path.join(target, '.gitignore');
  writePrivate(gitignore, '*\n');
  written.push(gitignore);
  for (const row of rows) {
    const file = path.join(target, row.name);
    writePrivate(file, stableJson(row.body));
    written.push(file);
  }
  const readme = [
    '# cfq plan inputs',
    '',
    `Written by \`cfq plan --emit-inputs\` for account ${plan.account} in ${plan.region}. Run the files in this order with`,
    '`aws quicksight <operation> --cli-input-json file://<file>`. Where the last column names a status, wait for the',
    'describe call to report it before running the next file (the eventual-consistency waits `cfq apply` performs).',
    '',
    '| # | file | operation | wait for |',
    '|---|---|---|---|',
    ...rows.map((row) => row.line),
    '',
    // A step with a note gets it here as `cfq apply` prints it after that step's `ok`, so whoever runs these files by hand reads it.
    ...rows.flatMap((row) => (row.note === undefined ? [] : [row.note, ''])),
    'The `update-dashboard-published-version` file is a template: replace its `VersionNumber` value `0` with the integer parsed from the trailing `/version/<n>` of the `VersionArn`',
    'the preceding `update-dashboard` response returned, as a bare number (`"VersionNumber": 3`), never a quoted string: the AWS CLI type-checks',
    '`--cli-input-json` and rejects `"3"` for that integer field, and the service rejects an unfilled `0` (the minimum is 1).',
    "Every file here inlines the plan's request bodies, `DataSource` `Credentials` included; this directory carries its own `.gitignore` (`*`),",
    'so the files are ignored whatever the assembly directory is named. A second `cfq plan --emit-inputs` into this directory',
    'removes these files first (every `.cfq-*.tmp` temporary a crashed run left behind included); anything else found here makes it refuse, so keep notes outside it.',
    "Two `cfq plan` runs on one assembly directory at the same time are not supported: one may fail (the clearing step above removes the other run's live temporary as a leftover),",
    "this directory may hold files from both runs, and the last run's files are the ones left; if two runs raced, run `cfq plan --emit-inputs` again, alone.",
    '',
  ].join('\n');
  const readmeFile = path.join(target, 'README.md');
  writePrivate(readmeFile, readme);
  written.push(readmeFile);
  return written;
}
