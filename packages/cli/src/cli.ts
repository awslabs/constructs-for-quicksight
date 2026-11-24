// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createRequire } from 'node:module';
import { Command } from 'commander';
import { registerApplyCommand } from './commands/apply';
import { registerImportCommand } from './commands/import';
import { registerPlanCommand } from './commands/plan';
import { registerSynthCommand } from './commands/synth';
import { registerValidateCommand } from './commands/validate';
import { ioOf } from './run';

const PACKAGE_JSON = createRequire(__filename)('../package.json') as { version: string };

export const CLI_VERSION: string = PACKAGE_JSON.version;

/**
 * Builds the `cfq` command tree. Subcommands register themselves here as they are
 * added; keeping construction in a function lets tests build a fresh program per
 * case (commander keeps parse state on the instance).
 *
 * The root has no action handler and no argument of its own, so commander keeps its
 * built-in `help` subcommand (`cfq help plan`) and prints the usage with one `[command]`;
 * an unknown command is refused through the `command:*` listener with exit code 2, and a
 * bare `cfq` prints the help.
 */
export function buildProgram(): Command {
  const program = new Command();
  program
    .name('cfq')
    .description(
      'Synthesize, plan, apply, import and validate QuickSight definitions built with @cfq/core',
    )
    .version(CLI_VERSION)
    .on('command:*', (operands: string[]) => {
      program.error(`unknown command '${operands[0]}'`, { exitCode: 2 });
    })
    // Set before any subcommand is registered: commander copies the exit callback and the output
    // configuration to a subcommand only when it is created, so an override set after
    // `registerApplyCommand` never reaches `apply` and a usage error there would call process.exit(1).
    // With the override, a usage error is a CommanderError that runCli maps to exit 2, and the text
    // goes through the Io the run was given (process streams when none), not around it. The bin
    // entry sets no override of its own.
    .exitOverride()
    .configureOutput({
      writeOut: (s) => ioOf(program).stdout(s),
      writeErr: (s) => ioOf(program).stderr(s),
    });
  registerPlanCommand(program);
  registerApplyCommand(program);
  registerSynthCommand(program);
  registerImportCommand(program);
  registerValidateCommand(program);
  return program;
}
