// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The readers below take a pyproject.toml line by line, in the one spelling that the committed file has, and refuse any other
// spelling with a message that names the shape. For `[project].version` that is the rule of the awk of release.yml, which reads
// the file the same way, so that a file the awk cannot read is refused here and CI cannot pass a commit on which the release stops
// after its tag is pushed. For every other key the tests read (`name`, `requires-python`, `requires`, `dependencies`,
// `build-backend`) it is this module's own rule and not the awk's, since no awk reads them: uv and hatchling read them with a TOML
// parser. A spelling that TOML accepts and these readers do not (a comment, no spaces around the equals sign, a list over several
// lines for any key but `dependencies`, which the file spells that way) stops the test that reads it and says so, and the answer
// is to write the file in the one spelling or to extend the reader, never to loosen it silently. The alternative, a TOML parser as
// a development dependency, would add a package to the install and the audit for the sake of six keys of one file, and would give
// up the property that the file is held to the awk's spelling of its version.

/**
 * The text of the table `[heading]` of a pyproject.toml: the lines after its header, up to the next header (a line that starts
 * with `[`) or the end of the file. A table at the end of the file is read like any other. Throws when the file has no such table.
 * The header counts only as the whole line `[heading]`, as the awk of release.yml compares it: a space, a comment or a carriage
 * return after it (a file with CRLF line ends has one on every line) makes the line another one there, so it does here, and a
 * version that the release would not find is not found here either. A line that starts with `[` ends the table whatever it is:
 * `[[tool.x]]`, `[project.urls]` and a line of a multi-line string that starts with a bracket all end it, as they do in the awk. The
 * message says so, because a file that TOML accepts is refused here and the reader of the message has to see why.
 */
export function pyprojectTable(text: string, heading: string): string {
  const lines = text.split('\n');
  const start = lines.indexOf(`[${heading}]`);
  if (start === -1) {
    throw new Error(
      `pyproject.toml has no [${heading}] table: its header must be the whole line [${heading}], with no space, carriage return or comment after it`,
    );
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('['));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

/**
 * The value text of the line `key = <value>` in the table `[heading]`: everything after `key = ` to the end of the line, as the
 * file spells it, a space or a carriage return at the end included. The awk of release.yml strips a closing quote and nothing
 * else, so a version with a space after it reads there as another version, and so it does here. Only the table's own lines are
 * read, so a key of another table is never taken for this one. Throws, naming the key and the table, when the table or the key
 * is missing. The key counts only as the line that starts with `key = ` (one space on each side of the equals sign, no indent), as
 * the awk of release.yml matches it, and the message says so.
 */
export function pyprojectValue(text: string, heading: string, key: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`${key} is not a plain TOML key`);
  const prefix = `${key} = `;
  const lines = pyprojectTable(text, heading).split('\n');
  const line = lines.find((candidate) => candidate.startsWith(prefix));
  if (line === undefined) {
    throw new Error(
      `pyproject.toml has no ${key} key in its [${heading}] table: the line must start with "${prefix}" at its first column, with one space on each side of the equals sign`,
    );
  }
  return line.slice(prefix.length);
}

/**
 * The value of a key that holds a double-quoted string on one line: the rest of the line after `key = ` must be exactly one
 * double-quoted string with something in it. A quote inside the string, an empty string and anything after the closing quote (a
 * comment, a space, a tab or a carriage return) are refused, as the awk of release.yml strips a closing quote and nothing else,
 * so it would print an empty version or one with the extra characters on it. Throws, naming the key and the table and showing the
 * value as the file spells it (a carriage return is invisible in a terminal, so it is written out), for any other value.
 */
export function pyprojectString(text: string, heading: string, key: string): string {
  const value = pyprojectValue(text, heading, key);
  const found = /^"([^"]+)"$/.exec(value);
  if (found === null) {
    throw new Error(
      `the ${key} key of the [${heading}] table of pyproject.toml is not a quoted string: the rest of the line after "${key} = " must be exactly one double-quoted string with something in it, and here it is ${JSON.stringify(value)}`,
    );
  }
  return found[1];
}

/** One version specifier of a requirement: an operator and dotted numbers, which `==` and `!=` may end in `.*`. */
export interface VersionSpecifier {
  readonly operator: '>=' | '>' | '<=' | '<' | '==' | '!=' | '~=';
  readonly version: string;
}

/** One requirement of the `requires` list of [build-system] or of the `dependencies` list of [project]: the text as written, the project name and the versions it allows. */
export interface BuildRequirement {
  readonly text: string;
  readonly name: string;
  readonly specifiers: readonly VersionSpecifier[];
}

/** A project name in the form that two spellings of one project share: lower case, with runs of `-`, `_` and `.` made one `-`. */
export const normalizeProjectName = (name: string): string =>
  name.toLowerCase().replace(/[-_.]+/g, '-');

/**
 * One requirement string: a project name, then comma-separated specifiers of dotted numbers (`>=`, `>`, `<=`, `<`, `==`, `!=` and
 * `~=`; `==` and `!=` may end in `.*`). A name alone allows every version. Throws, naming the string, for what is not modeled
 * here: extras, environment markers, URLs, pre-releases and every other version syntax, so that a requirement written another
 * way fails the test that reads it and is not read as something it is not. `what` is the word that every message uses for the
 * string, so that a refusal names the list that holds it: `build requirement` for the `requires` of [build-system] and
 * `dependency` for the `dependencies` of [project].
 */
function parseRequirement(text: string, what: string): BuildRequirement {
  const head = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(.*)$/.exec(text.trim());
  if (head === null) throw new Error(`cannot read the ${what} "${text}"`);
  const [, name, rest] = head;
  const specifiers =
    rest === ''
      ? []
      : rest.split(',').map((part): VersionSpecifier => {
          const found = /^\s*(>=|<=|==|!=|~=|>|<)\s*(\d+(?:\.\d+)*(?:\.\*)?)\s*$/.exec(part);
          if (found === null) {
            throw new Error(
              `the ${what} "${text}" holds "${part.trim()}", which test/support/pyproject.ts does not read: only name and dotted-number specifiers are modeled`,
            );
          }
          const operator = found[1] as VersionSpecifier['operator'];
          const version = found[2];
          if (version.endsWith('.*') && operator !== '==' && operator !== '!=') {
            throw new Error(`the ${what} "${text}" puts .* after ${operator}`);
          }
          if (operator === '~=' && !version.includes('.')) {
            throw new Error(`the ${what} "${text}" puts ~= before a version of one part`);
          }
          return { operator, version };
        });
  return { text, name, specifiers };
}

/**
 * The double-quoted strings of the value of a key that holds a list on one line (`value` is the rest of the line after `key = `),
 * in the grammar of a TOML array of strings: items separated by commas, one comma allowed after the last, and none before the
 * first or twice in a row. Throws, naming the key and the table, for any other shape (a list over several lines, a trailing
 * comment, a missing, doubled or leading comma, an item that is no double-quoted string) and for an empty list. The two messages
 * that refuse the shape of the value end with it as JSON.stringify writes it, so that a quote, a carriage return or a tab in it
 * is written out.
 */
function oneLineStrings(value: string, heading: string, key: string): string[] {
  const where = `the ${key} of the [${heading}] table of pyproject.toml`;
  const shown = JSON.stringify(value);
  const list = /^\[(.*)\]$/.exec(value);
  if (list === null) throw new Error(`${where} is not a list on one line: ${shown}`);
  const inner = list[1];
  if (!/^\s*(?:"[^"]*"\s*(?:,\s*"[^"]*"\s*)*,?\s*)?$/.test(inner)) {
    throw new Error(
      `${where} is not a comma-separated list of double-quoted strings (an item that is no double-quoted string, a missing comma, a doubled comma and a comma before the first item are refused): ${shown}`,
    );
  }
  const strings = [...inner.matchAll(/"([^"]*)"/g)].map((match) => match[1]);
  if (strings.length === 0) throw new Error(`${where} is empty`);
  return strings;
}

/**
 * The double-quoted strings of a list that a key holds over several lines, in the one spelling that the committed file of the
 * adapter has for its `dependencies`: the line `key = [` at the first column, one string to a line with two spaces before it and
 * a comma after it (the last one too), and a line of `]` that closes the list. Throws, naming the key and the table, for a list
 * that no line of `]` closes, for a line that is none of these strings (a comment, a string with no comma, another indent, a key)
 * and for an empty list, so that a spelling TOML accepts and this reader does not model stops the test that reads it.
 */
function manyLineStrings(text: string, heading: string, key: string): string[] {
  const where = `the ${key} of the [${heading}] table of pyproject.toml`;
  const lines = pyprojectTable(text, heading).split('\n');
  const open = lines.findIndex((line) => line.startsWith(`${key} = `));
  const close = lines.findIndex((line, index) => index > open && line === ']');
  if (close === -1)
    throw new Error(`${where} is a list over several lines that no line of ] closes`);
  const strings = lines.slice(open + 1, close).map((line) => {
    const found = /^ {2}"([^"]+)",$/.exec(line);
    if (found === null) {
      throw new Error(
        `${where} holds a line that is no string in the spelling of the file (two spaces, one double-quoted string, a comma): ${JSON.stringify(line)}`,
      );
    }
    return found[1];
  });
  if (strings.length === 0) throw new Error(`${where} is empty`);
  return strings;
}

/**
 * The requirements of the `requires` key of the [build-system] table of a pyproject.toml, which must be a list of double-quoted
 * strings on one line, in the grammar of a TOML array of strings: items separated by commas, one comma allowed after the last, and
 * none before the first or twice in a row. Throws for any other shape (a list over several lines, a trailing comment, a missing,
 * doubled or leading comma, an item that is no double-quoted string, an empty list) and for any string that parseRequirement
 * refuses. The line is read in the one spelling that the committed file has (`requires = [...]`, one space on each side of the
 * equals sign, at the first column): that is this reader's own rule, as no awk reads this table (uv and hatchling read it with a
 * TOML parser), so a file that TOML accepts is refused here until it is written in that spelling or this reader is extended.
 */
export function buildRequirements(text: string): BuildRequirement[] {
  const value = pyprojectValue(text, 'build-system', 'requires');
  const strings = oneLineStrings(value, 'build-system', 'requires');
  return strings.map((requirement) => parseRequirement(requirement, 'build requirement'));
}

/**
 * The requirements of the `dependencies` key of the [project] table of a pyproject.toml: the projects that an install of the
 * package needs. The list stands in one of two spellings, on one line (`dependencies = ["cfq-core"]`, read as `requires` is) or
 * over several lines, one string to a line, as the committed file of the adapter has it:
 *
 *     dependencies = [
 *       "cfq-core",
 *       "sqlalchemy>=2.0,<3",
 *     ]
 *
 * Throws for any other shape and for any string that parseRequirement refuses, as the readers above do. A string that it refuses
 * is called a dependency in the message, where a string of the `requires` of [build-system] is called a build requirement.
 */
export function projectDependencies(text: string): BuildRequirement[] {
  const value = pyprojectValue(text, 'project', 'dependencies');
  const strings =
    value === '['
      ? manyLineStrings(text, 'project', 'dependencies')
      : oneLineStrings(value, 'project', 'dependencies');
  return strings.map((requirement) => parseRequirement(requirement, 'dependency'));
}

/** The dotted numbers of a version, or a throw naming it: the one syntax that the comparison below reads. */
function dotted(version: string): number[] {
  if (!/^\d+(?:\.\d+)*$/.test(version)) {
    throw new Error(
      `the version ${version} is not dotted numbers, which test/support/pyproject.ts compares`,
    );
  }
  return version.split('.').map(Number);
}

/** The sign of `a` against `b`, part by part as numbers, a missing part counting as 0 (so 1.0 equals 1.0.0). */
function compareParts(a: readonly number[], b: readonly number[]): -1 | 0 | 1 {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Never returns: the operator that reaches it has no branch in satisfiesRequirement. The parameter is typed never, so a seventh
 * operator added to VersionSpecifier without a branch fails to compile; and a value that the type did not stop throws, since a
 * silent answer would pass or fail every pin that uses the operator.
 */
function unmodeledOperator(operator: never): never {
  throw new Error(`the operator ${String(operator)} is not compared by test/support/pyproject.ts`);
}

/** True when the dotted version `version` is allowed by every specifier of the requirement, upper bounds included. */
export function satisfiesRequirement(version: string, requirement: BuildRequirement): boolean {
  const have = dotted(version);
  return requirement.specifiers.every(({ operator, version: wanted }) => {
    const wildcard = wanted.endsWith('.*');
    const want = dotted(wildcard ? wanted.slice(0, -2) : wanted);
    const sign = compareParts(have, want);
    const within = (prefix: readonly number[]): boolean =>
      prefix.every((part, index) => (have[index] ?? 0) === part);
    if (operator === '>=') return sign >= 0;
    if (operator === '>') return sign > 0;
    if (operator === '<=') return sign <= 0;
    if (operator === '<') return sign < 0;
    if (operator === '==') return wildcard ? within(want) : sign === 0;
    if (operator === '!=') return wildcard ? !within(want) : sign !== 0;
    if (operator === '~=') {
      // `~=X.Y.Z` is at least X.Y.Z and within X.Y.*: the last part may rise, none before it.
      return sign >= 0 && within(want.slice(0, -1));
    }
    return unmodeledOperator(operator);
  });
}

/** What the release reads of the Python adapter's pyproject.toml to name its files and to compare with the tag: the project's name and version. */
export interface AdapterIdentity {
  readonly name: string;
  readonly version: string;
}

/** The pyproject.toml of the Python adapter that the release workflow builds. */
export const ADAPTER_PYPROJECT = 'adapters/python/cfq-sqlalchemy/pyproject.toml';

/**
 * The name and the version of the project, read from the text of a pyproject.toml, and nothing else of it: a file whose
 * `[build-system]` table the reader of build requirements refuses has an identity all the same, so a test that names a file or
 * compares a version does not stop on the spelling of a requirement. Throws, naming what it could not read, for a file that has
 * no such key or holds it in a spelling that the readers above refuse.
 */
export function adapterIdentityOf(text: string): AdapterIdentity {
  return {
    name: pyprojectString(text, 'project', 'name'),
    version: pyprojectString(text, 'project', 'version'),
  };
}

/** The text of the committed pyproject.toml of the adapter. */
const committedAdapterText = (): string =>
  readFileSync(join(__dirname, '..', '..', ADAPTER_PYPROJECT), 'utf8');

/** The adapter's name and its version, read from the committed pyproject.toml. */
export function adapterIdentity(): AdapterIdentity {
  return adapterIdentityOf(committedAdapterText());
}

/**
 * The requirements of the build system of the committed pyproject.toml of the adapter: each project that the build fetches, and
 * the versions it allows. Only the tests that hold the constraints file to them read this, so a spelling that
 * `buildRequirements` refuses stops those and no other.
 */
export function adapterBuildRequires(): BuildRequirement[] {
  return buildRequirements(committedAdapterText());
}

/**
 * The requirements that an install of the committed adapter needs, from the `dependencies` of its pyproject.toml. Only the tests
 * that hold the claims about the core wheel to the adapter read this, so a spelling that `projectDependencies` refuses stops those
 * and no other.
 */
export function adapterDependencies(): BuildRequirement[] {
  return projectDependencies(committedAdapterText());
}
