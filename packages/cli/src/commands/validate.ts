// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Command } from 'commander';
import { RuleEngine, RuleSeverity } from '@cfq/core';
import type { RuleFinding } from '@cfq/core';
import {
  datasetSchemasOf,
  knownDatasetIdentifiersOf,
  lacksDatasetBindings,
} from '../assembly/datasetSchemas';
import { definitionOf } from '../assembly/definitionOf';
import { readAssembly } from '../assembly/readAssembly';
import type { LoadedAssembly, LoadedResource } from '../assembly/readAssembly';
import { CliExitError, ExitCode } from '../errors';
import { ioOf, silentIo } from '../run';
import type { Io } from '../run';

export interface ValidateOptions {
  assembly: string;
}

/** The rule id of the warning on a Dashboard or Analysis entry whose manifest has no `datasets` map. */
export const BINDINGS_WARNING_RULE_ID = 'CFQ-VALIDATE-001';

export function formatFinding(f: RuleFinding, constructPath: string): string {
  return `${f.ruleId} ${f.severity} ${constructPath} ${f.path}: ${f.message}`;
}

function errorCount(findings: readonly RuleFinding[]): number {
  return findings.filter((f) => f.severity === RuleSeverity.ERROR).length;
}

/**
 * The findings of one entry. An entry the command cannot turn into a definition (a request with no body member)
 * is an error finding for that entry, under the engine's own rule id, so one hand-edited entry does not stop the
 * entries after it from being checked. An entry with no `datasets` map is checked against its own declarations,
 * which is weaker than a bound check, and the warning says so.
 */
function findingsOf(engine: RuleEngine, asm: LoadedAssembly, res: LoadedResource): RuleFinding[] {
  const { resourceType, resourceId, constructPath } = res.entry;
  const out: RuleFinding[] = [];
  if (lacksDatasetBindings(res)) {
    out.push({
      ruleId: BINDINGS_WARNING_RULE_ID,
      severity: RuleSeverity.WARNING,
      path: '/',
      message:
        'manifest predates dataset bindings; the dataset-binding check is weakened for this entry',
    });
  }
  let definition: Record<string, unknown>;
  try {
    definition = definitionOf(resourceType, res.cliInput, resourceId);
  } catch (e) {
    if (!(e instanceof CliExitError)) throw e;
    out.push({
      ruleId: RuleEngine.ENGINE_RULE_ID,
      severity: RuleSeverity.ERROR,
      path: '/',
      message: `${e.message} (${constructPath})`,
    });
    return out;
  }
  out.push(
    ...engine.runDefinition(resourceType, resourceId, definition, {
      datasetSchemas: datasetSchemasOf(asm, res),
      knownDatasetIdentifiers: knownDatasetIdentifiersOf(asm, res),
    }),
  );
  return out;
}

/**
 * Offline: reads the assembly, runs `RuleEngine.standard().runDefinition(...)` per resource and prints the
 * findings. No AWS client is built, so this runs anywhere a `cfq.out` directory exists. `runDefinition` is the
 * engine's detached entry point: it builds the rule context with no `resource` and no `app`, because an assembly
 * holds JSON, not constructs. The options carry `datasetSchemas` keyed by the entry's own `datasets` identifiers
 * with the bound DataSet entries' manifest `outputColumns` (an identifier whose schema is unknown is left out),
 * and `knownDatasetIdentifiers`, the entry's own `datasets` keys, so CFQ-DATASET-004 flags only an identifier no
 * resolver can fill. Every entry reaches the engine; this command selects none.
 *
 * Always resolves to every finding, error severity included: the exit-1 decision belongs to the command, not to
 * the library call, so a caller gets the array exactly when something is wrong.
 */
export async function runValidate(
  opts: ValidateOptions,
  io: Io = silentIo(),
): Promise<RuleFinding[]> {
  const asm = readAssembly(opts.assembly);
  const engine = RuleEngine.standard();
  const all: RuleFinding[] = [];
  for (const res of asm.resources) {
    const findings = findingsOf(engine, asm, res);
    for (const f of findings) io.stdout(`${formatFinding(f, res.entry.constructPath)}\n`);
    all.push(...findings);
  }
  io.stdout(
    `${all.length} finding(s), ${errorCount(all)} error(s) across ${asm.resources.length} resource(s)\n`,
  );
  return all;
}

export function registerValidateCommand(program: Command): void {
  program
    .command('validate')
    .description('Run the rule engine over a cfq.out assembly; exit 1 on error-severity findings')
    .requiredOption('--assembly <dir>', 'cfq.out directory written by cfq synth')
    .action(async (opts: ValidateOptions, cmd: Command) => {
      const errors = errorCount(await runValidate(opts, ioOf(cmd)));
      if (errors > 0) {
        throw new CliExitError(`${errors} error-severity finding(s)`, ExitCode.FINDINGS);
      }
    });
}
