// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The text of the table `[heading]` of a pyproject.toml: the lines after its header, up to the next header (a line that starts
 * with `[`) or the end of the file. A table at the end of the file is read like any other. Throws when the file has no such table.
 */
export function pyprojectTable(text: string, heading: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.trimEnd() === `[${heading}]`);
  if (start === -1) throw new Error(`pyproject.toml has no [${heading}] table`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('['));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

/**
 * The value text of the line `key = <value>` in the table `[heading]`, as the file spells it. Only the table's own lines are read,
 * so a key of another table is never taken for this one. Throws, naming the key and the table, when the table or the key is missing.
 */
export function pyprojectValue(text: string, heading: string, key: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`${key} is not a plain TOML key`);
  const found = new RegExp(`^${key} = (.+?)\\s*$`, 'm').exec(pyprojectTable(text, heading));
  if (found === null) throw new Error(`pyproject.toml has no ${key} key in its [${heading}] table`);
  return found[1];
}

/** The value of a key that holds a double-quoted string on one line. Throws, naming the key and the table, for any other value. */
export function pyprojectString(text: string, heading: string, key: string): string {
  const found = /^"([^"]*)"$/.exec(pyprojectValue(text, heading, key));
  if (found === null) {
    throw new Error(
      `the ${key} key of the [${heading}] table of pyproject.toml is not a quoted string`,
    );
  }
  return found[1];
}

/** What the release reads of the Python adapter's pyproject.toml: its project name and version, and the build backend it asks for. */
export interface AdapterProject {
  readonly name: string;
  readonly version: string;
  /** The lowest version of hatchling that the `requires` of the build system allows. */
  readonly backendMinimum: string;
}

/** The pyproject.toml of the Python adapter that the release workflow builds. */
export const ADAPTER_PYPROJECT = 'adapters/python/cfq-sqlalchemy/pyproject.toml';

/** The adapter's name, its version and the lowest hatchling its build system allows, read from the committed pyproject.toml. */
export function adapterProject(): AdapterProject {
  const text = readFileSync(join(__dirname, '..', '..', ADAPTER_PYPROJECT), 'utf8');
  const requires = /^\["hatchling>=([0-9][0-9.]*)"\]$/.exec(
    pyprojectValue(text, 'build-system', 'requires'),
  );
  if (requires === null) {
    throw new Error(
      'the requires of the [build-system] table of pyproject.toml is not ["hatchling>=<version>"]',
    );
  }
  return {
    name: pyprojectString(text, 'project', 'name'),
    version: pyprojectString(text, 'project', 'version'),
    backendMinimum: requires[1],
  };
}
