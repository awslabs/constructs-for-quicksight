// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The planted pyproject.toml files that the version of the Python adapter is read from, in the two places that hold the reader of
// test/support/pyproject.ts to the awk of release.yml: test/support/pyproject.test.ts runs the reader on them, and
// test/github-actions.test.ts runs the awk of the workflow on the same files and compares what it prints with what the reader
// does. One table for both keeps the two suites on the same files, so a shape that is added is run against the reader and the awk.

/** A planted file that both programs read: what it is, its text, and the version that the awk prints and the reader returns. */
export type VersionRead = readonly [what: string, text: string, version: string];

/**
 * A planted file that the reader refuses: what it is, its text, and the text that the message of the refusal holds. The awk prints
 * nothing for it, or a version with something left on it, so a release that read it would stop after its tag is pushed.
 */
export type VersionRefusal = readonly [what: string, text: string, message: string];

/** The refusal of a file that has no `[project]` header as a whole line. */
export const NO_TABLE = 'pyproject.toml has no [project] table';

/** The refusal of a table that holds no line `version = ...` at its first column, or none before the next header. */
export const NO_KEY = 'pyproject.toml has no version key in its [project] table';

/** The refusal of a version line whose value is not exactly one double-quoted string with something in it. */
export const NOT_QUOTED =
  'the version key of the [project] table of pyproject.toml is not a quoted string';

const plain = '[project]\nname = "x"\nversion = "1.0.0"\n';

/** Files that both programs read, and the version that each reads from them. */
export const VERSION_READS: readonly VersionRead[] = [
  ['a plain file', plain, '1.0.0'],
  ['a pre-release version', '[project]\nname = "x"\nversion = "1.1.0-rc.1"\n', '1.1.0-rc.1'],
  [
    'the table after another that holds a version',
    `[tool.x]\nversion = "9.9.9"\n\n${plain}`,
    '1.0.0',
  ],
  [
    'the table before another that holds a version',
    `${plain}\n[tool.more]\nversion = "9.9.9"\n`,
    '1.0.0',
  ],
  [
    'the first of two version keys',
    '[project]\nname = "x"\nversion = "1.0.0"\nversion = "9.9.9"\n',
    '1.0.0',
  ],
  [
    'the last table of a file with no final newline',
    '[project]\nname = "x"\nversion = "1.0.0"',
    '1.0.0',
  ],
];

/**
 * Files that the reader refuses and the awk cannot read: the shapes that a TOML parser accepts and the awk does not (a space, a
 * comment, a tab or a carriage return after the header or the value, single quotes, other spacing around the equals sign), the
 * empty version, and the lines that end the table for the awk whatever they are (an array of tables, a table of the project, a
 * line of a multi-line string that starts with a bracket). A reader more lenient than the awk on any of them passes a commit that
 * the release then stops on.
 */
export const VERSION_REFUSALS: readonly VersionRefusal[] = [
  ['a space after the header', '[project] \nname = "x"\nversion = "1.0.0"\n', NO_TABLE],
  ['a comment after the header', '[project]  # PEP 621\nname = "x"\nversion = "1.0.0"\n', NO_TABLE],
  ['a tab after the header', '[project]\t\nname = "x"\nversion = "1.0.0"\n', NO_TABLE],
  ['spaces inside the brackets', '[ project ]\nname = "x"\nversion = "1.0.0"\n', NO_TABLE],
  ['carriage returns throughout', '[project]\r\nname = "x"\r\nversion = "1.0.0"\r\n', NO_TABLE],
  [
    'a byte order mark before the header',
    `${String.fromCharCode(0xfeff)}[project]\nname = "x"\nversion = "1.0.0"\n`,
    NO_TABLE,
  ],
  ['a space after the value', '[project]\nname = "x"\nversion = "1.0.0" \n', NOT_QUOTED],
  ['a tab after the value', '[project]\nname = "x"\nversion = "1.0.0"\t\n', NOT_QUOTED],
  ['a carriage return after the value', '[project]\nname = "x"\nversion = "1.0.0"\r\n', NOT_QUOTED],
  ['a comment after the value', '[project]\nname = "x"\nversion = "1.0.0" # why\n', NOT_QUOTED],
  ['a quote inside the value', '[project]\nname = "x"\nversion = "1.0"0"\n', NOT_QUOTED],
  ['an empty version', '[project]\nname = "x"\nversion = ""\n', NOT_QUOTED],
  ['single quotes', "[project]\nname = 'x'\nversion = '1.0.0'\n", NOT_QUOTED],
  ['two spaces after the equals sign', '[project]\nname = "x"\nversion =  "1.0.0"\n', NOT_QUOTED],
  ['no spaces around the equals sign', '[project]\nname = "x"\nversion="1.0.0"\n', NO_KEY],
  ['two spaces before the equals sign', '[project]\nname = "x"\nversion  = "1.0.0"\n', NO_KEY],
  ['an indented key', '[project]\nname = "x"\n  version = "1.0.0"\n', NO_KEY],
  ['the key before the table', 'version = "1.0.0"\n[project]\nname = "x"\n', NO_KEY],
  ['no version in the table', '[project]\nname = "x"\n\n[tool.more]\nversion = "1.0.0"\n', NO_KEY],
  [
    'an array of tables, which ends the table',
    '[project]\nname = "x"\n[[tool.x]]\nversion = "1.0.0"\n',
    NO_KEY,
  ],
  [
    'a table of the project, which ends the table',
    '[project]\nname = "x"\n[project.urls]\nversion = "1.0.0"\n',
    NO_KEY,
  ],
  [
    'a line that starts with a bracket in a multi-line string, which ends the table',
    '[project]\nname = "x"\ndescription = """\n[beta]\n"""\nversion = "1.0.0"\n',
    NO_KEY,
  ],
];
