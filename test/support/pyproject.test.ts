// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { messageOf } from '../helpers/message-of';
import {
  ADAPTER_PYPROJECT,
  adapterBuildRequires,
  adapterDependencies,
  adapterIdentity,
  adapterIdentityOf,
  type BuildRequirement,
  buildRequirements,
  projectDependencies,
  pyprojectString,
  pyprojectTable,
  pyprojectValue,
  satisfiesRequirement,
} from './pyproject';
import { NO_KEY, NO_TABLE, NOT_QUOTED, VERSION_READS, VERSION_REFUSALS } from './pyproject-cases';

// The reader of test/support/pyproject.ts is what the release tests read the Python adapter's pyproject.toml with: its name, its
// version and the requirements of its build system. The release workflow reads the version of the same file with an awk of its
// own, and the reader holds to the rules of that awk, so that a file the awk cannot read is refused here and CI cannot pass a
// commit on which the release stops after its tag is pushed. These tests run the reader on text. The awk of the workflow is run on
// the same planted files (test/support/pyproject-cases.ts) beside this reader in test/github-actions.test.ts.

describe('the pyproject reader the release tests share', () => {
  const doc = [
    '[build-system]',
    'requires = ["hatchling>=1.25"]',
    'build-backend = "hatchling.build"',
    '',
    '[project]',
    'name = "demo"',
    'version = "1.2.3"',
    'dependencies = ["x"]',
    '',
    '[tool.other]',
    'name = "other"',
    'version = "9.9.9"',
    '',
  ].join('\n');

  test('a table is read up to the next header, and only its own keys are read', () => {
    expect(pyprojectString(doc, 'project', 'name')).toBe('demo');
    expect(pyprojectString(doc, 'project', 'version')).toBe('1.2.3');
    expect(pyprojectString(doc, 'tool.other', 'version')).toBe('9.9.9');
    expect(pyprojectValue(doc, 'build-system', 'requires')).toBe('["hatchling>=1.25"]');
    expect(pyprojectTable(doc, 'project')).not.toContain('9.9.9');
    expect(pyprojectTable(doc, 'project')).not.toContain('hatchling');
  });

  test('the last table of a file is read to its end, with or without a final newline', () => {
    for (const text of [
      '[project]\nname = "demo"\nversion = "1.2.3"',
      '[project]\nname = "demo"\nversion = "1.2.3"\n',
    ]) {
      expect(pyprojectString(text, 'project', 'version')).toBe('1.2.3');
    }
  });

  test('a missing table or key throws, and the message names it', () => {
    expect(() => pyprojectString(doc, 'project', 'license')).toThrow(
      'pyproject.toml has no license key in its [project] table',
    );
    expect(() => pyprojectString(doc, 'dependency-groups', 'name')).toThrow(
      'pyproject.toml has no [dependency-groups] table',
    );
    // A key that only another table holds is a missing key of this one.
    expect(() =>
      pyprojectString(
        '[project]\nname = "demo"\n[tool.other]\nversion = "9.9.9"\n',
        'project',
        'version',
      ),
    ).toThrow('no version key in its [project] table');
  });

  test('a value that is no quoted string is refused as a string, and a key that is no plain key is refused', () => {
    expect(() => pyprojectString(doc, 'project', 'dependencies')).toThrow(
      'the dependencies key of the [project] table of pyproject.toml is not a quoted string',
    );
    expect(() => pyprojectValue(doc, 'project', 'na.*')).toThrow('is not a plain TOML key');
  });

  test('a header and a value are read as the release reads them, whole lines with nothing trimmed: the files that the awk of the workflow reads, and the ones it cannot (planted control)', () => {
    // The awk of release.yml compares the header line as it is and strips a closing quote and nothing else. A space, a comment or
    // a carriage return after the header or after the value makes the line another one there, so the reader refuses what the
    // release does not read, and CI cannot pass a commit on which the release stops after its tag is pushed. The workflow's own
    // awk is run on the same files in test/github-actions.test.ts, and the table is the one place that lists them.
    expect(VERSION_READS.length).toBeGreaterThan(0);
    expect(VERSION_REFUSALS.length).toBeGreaterThan(0);
    for (const [what, text, version] of VERSION_READS) {
      expect([what, pyprojectString(text, 'project', 'version')]).toEqual([what, version]);
    }
    for (const [what, text, message] of VERSION_REFUSALS) {
      const refusal = messageOf(() => pyprojectString(text, 'project', 'version'));
      expect([what, refusal]).toEqual([what, expect.stringContaining(message)]);
    }
    // A value is the rest of its line as the file spells it, and the same file without the extra characters reads as before.
    expect(pyprojectValue('[project]\nversion = "1.2.3" \n', 'project', 'version')).toBe(
      '"1.2.3" ',
    );
    expect(pyprojectString('[project]\nversion = "1.2.3"\n', 'project', 'version')).toBe('1.2.3');
    // The first key of a table counts, as the awk exits at the first.
    expect(
      pyprojectString('[project]\nversion = "1.2.3"\nversion = "9.9.9"\n', 'project', 'version'),
    ).toBe('1.2.3');
  });

  test('a refusal names the shape that the reader takes and shows the value, so that a file the release would stop on is fixed from the message', () => {
    expect(() => pyprojectTable('[project] # PEP 621\nversion = "1.2.3"\n', 'project')).toThrow(
      'its header must be the whole line [project], with no space, carriage return or comment after it',
    );
    expect(() => pyprojectValue('[project]\nversion="1.2.3"\n', 'project', 'version')).toThrow(
      'the line must start with "version = " at its first column, with one space on each side of the equals sign',
    );
    expect(() =>
      pyprojectString('[project]\nversion = "1.2.3" # why\n', 'project', 'version'),
    ).toThrow(
      'the rest of the line after "version = " must be exactly one double-quoted string with something in it',
    );
    // The value is shown as the file spells it: a carriage return or a tab, which no terminal shows, is written out.
    const shows = (text: string): string =>
      messageOf(() => pyprojectString(text, 'project', 'version'));
    expect(shows('[project]\nversion = "1.2.3"\r\n')).toContain('and here it is "\\"1.2.3\\"\\r"');
    expect(shows('[project]\nversion = "1.2.3"\t\n')).toContain('and here it is "\\"1.2.3\\"\\t"');
    expect(shows('[project]\nversion = ""\n')).toContain('and here it is "\\"\\""');
    expect(shows('[project]\nversion = "1.2.3" # why\n')).toContain(
      'and here it is "\\"1.2.3\\" # why"',
    );
  });

  test('the committed file of the adapter has a quoted name and version, a one-line list of build requirements that names hatchling, and hatchling as its build backend', () => {
    const text = readFileSync(join(__dirname, '..', '..', ADAPTER_PYPROJECT), 'utf8');
    // Each reader throws, naming what it could not read, unless the file spells its keys the way the release reads them.
    const identity = adapterIdentity();
    expect(identity.name).toBe('cfq-sqlalchemy');
    expect(identity.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(Object.keys(identity).sort()).toEqual(['name', 'version']);
    const requires = adapterBuildRequires();
    expect(requires.map((need) => need.name)).toContain('hatchling');
    // The file names the backend that the requirement is for, as the comments of the build say.
    expect(pyprojectValue(text, 'build-system', 'build-backend')).toBe('"hatchling.build"');
  });

  /** The pyproject.toml of an adapter: `requires` and the version as the file spells them, and the name of the real one. */
  const adapterText = (requires: string, version = '"1.0.0"'): string =>
    `[build-system]\nrequires = ${requires}\nbuild-backend = "hatchling.build"\n\n[project]\nname = "cfq-sqlalchemy"\nversion = ${version}\ndependencies = ["cfq-core"]\n`;

  test('the adapter identity and the build requirements are read from the text of a file, in the spellings that a pyproject.toml has for them', () => {
    expect(adapterIdentityOf(adapterText('["hatchling"]'))).toEqual({
      name: 'cfq-sqlalchemy',
      version: '1.0.0',
    });
    expect(buildRequirements(adapterText('["hatchling"]'))).toEqual([
      { text: 'hatchling', name: 'hatchling', specifiers: [] },
    ]);
    // Two requirements, one of them with a specifier.
    expect(buildRequirements(adapterText('["hatchling>=1.25", "hatch-vcs"]'))).toEqual([
      {
        text: 'hatchling>=1.25',
        name: 'hatchling',
        specifiers: [{ operator: '>=', version: '1.25' }],
      },
      { text: 'hatch-vcs', name: 'hatch-vcs', specifiers: [] },
    ]);
    // Spaces around the operator.
    expect(buildRequirements(adapterText('["hatchling >= 1.25"]'))).toEqual([
      {
        text: 'hatchling >= 1.25',
        name: 'hatchling',
        specifiers: [{ operator: '>=', version: '1.25' }],
      },
    ]);
    // The version of a pre-release is read as it is spelled.
    expect(adapterIdentityOf(adapterText('["hatchling"]', '"1.1.0-rc.1"')).version).toBe(
      '1.1.0-rc.1',
    );
  });

  test('the name and the version are read of a file whose build requirements are not modeled, and the build requirements of a file with no name or version (planted control)', () => {
    // A requirement with an extra is one that buildRequirements refuses. The tests that name a file or compare a version read only
    // the identity, so they do not stop on it: only the test that holds the constraints to the requirements does.
    const extra = adapterText('["hatchling[x]>=1"]');
    expect(() => buildRequirements(extra)).toThrow('which test/support/pyproject.ts does not read');
    expect(adapterIdentityOf(extra)).toEqual({ name: 'cfq-sqlalchemy', version: '1.0.0' });
    // The requirements of a file are read without its name and version.
    const nameless = adapterText('["hatchling>=1.25"]').replace('name = "cfq-sqlalchemy"\n', '');
    expect(() => adapterIdentityOf(nameless)).toThrow('has no name key in its [project] table');
    expect(buildRequirements(nameless).map((need) => need.name)).toEqual(['hatchling']);
  });

  test('a file with no name, no version, no table or an unmodeled requirement is refused, and the message names what it could not read (planted control)', () => {
    const good = adapterText('["hatchling"]');
    const refused: [string, string, string][] = [
      [
        'no name',
        good.replace('name = "cfq-sqlalchemy"\n', ''),
        'pyproject.toml has no name key in its [project] table',
      ],
      [
        'no version',
        good.replace('version = "1.0.0"\n', ''),
        'pyproject.toml has no version key in its [project] table',
      ],
      [
        'a version with a comment',
        adapterText('["hatchling"]', '"1.0.0" # why'),
        'the version key of the [project] table of pyproject.toml is not a quoted string',
      ],
      [
        'no project table',
        good.replace('[project]', '[tool.x]'),
        'pyproject.toml has no [project] table',
      ],
      [
        'no build system',
        good.replace('[build-system]', '[tool.y]'),
        'pyproject.toml has no [build-system] table',
      ],
      [
        'a requirement with an extra',
        adapterText('["hatchling[x]>=1"]'),
        'which test/support/pyproject.ts does not read',
      ],
    ];
    const readBoth = (text: string): void => {
      adapterIdentityOf(text);
      buildRequirements(text);
    };
    for (const [what, text, message] of refused) {
      expect([what, messageOf(() => readBoth(text))]).toEqual([
        what,
        expect.stringContaining(message),
      ]);
    }
    // The control: the file that the rows start from is read.
    expect(messageOf(() => readBoth(good))).toBe('');
  });

  /** A pyproject.toml of one table, with `requires` as the file spells it. */
  const withRequires = (requires: string): string =>
    `[build-system]\nrequires = ${requires}\nbuild-backend = "x"\n`;

  test('the requires of the build system is read as names and version specifiers', () => {
    expect(buildRequirements(withRequires('["hatchling>=1.25"]'))).toEqual([
      {
        text: 'hatchling>=1.25',
        name: 'hatchling',
        specifiers: [{ operator: '>=', version: '1.25' }],
      },
    ]);
    // Several requirements; two specifiers; spaces around operators; a name alone; a wildcard; compatible release; PEP 503 names.
    expect(
      buildRequirements(withRequires('["a>=1,<2", "B_c ~= 1.4.2", "d", "e==3.*", "f != 4.0"]')),
    ).toEqual([
      {
        text: 'a>=1,<2',
        name: 'a',
        specifiers: [
          { operator: '>=', version: '1' },
          { operator: '<', version: '2' },
        ],
      },
      { text: 'B_c ~= 1.4.2', name: 'B_c', specifiers: [{ operator: '~=', version: '1.4.2' }] },
      { text: 'd', name: 'd', specifiers: [] },
      { text: 'e==3.*', name: 'e', specifiers: [{ operator: '==', version: '3.*' }] },
      { text: 'f != 4.0', name: 'f', specifiers: [{ operator: '!=', version: '4.0' }] },
    ]);
    // The list is a TOML array of strings: spaces around the items and one comma after the last are part of the grammar.
    expect(buildRequirements(withRequires('[ "x>=1" , "y" , ]')).map((need) => need.name)).toEqual([
      'x',
      'y',
    ]);
    expect(buildRequirements(withRequires('["x>=1",]')).map((need) => need.name)).toEqual(['x']);
  });

  test('a requires that this reader does not model is refused, naming what it holds: extras, markers, urls, pre-releases, a list over lines, a comment, an empty list, other quotes and a list that TOML refuses (planted control)', () => {
    const unmodeled = 'which test/support/pyproject.ts does not read';
    const notList = 'is not a comma-separated list of double-quoted strings';
    const refused: [string, string, string][] = [
      ['extras', '["x[y]>=1"]', unmodeled],
      ['a marker', `["x>=1; python_version<'3.11'"]`, unmodeled],
      ['a url', '["x @ https://example.invalid/x.whl"]', unmodeled],
      ['a pre-release', '["x>=1.0rc1"]', unmodeled],
      ['an epoch', '["x>=1!2"]', unmodeled],
      ['a specifier with no version', '["x>="]', unmodeled],
      ['a name that starts with an operator', '[">=1"]', 'cannot read the build requirement'],
      ['~= before one part', '["x~=1"]', 'puts ~= before a version of one part'],
      ['.* after >=', '["x>=1.*"]', 'puts .* after >='],
      ['a list over several lines', '[', 'is not a list on one line'],
      ['a comment after the list', '["x>=1"]  # why', 'is not a list on one line'],
      ['an empty list', '[]', 'is empty'],
      ['a list of spaces', '[ ]', 'is empty'],
      ['an item that is no string', '["x>=1", y]', notList],
      ['single quotes', "['x>=1']", notList],
      ['a missing comma', '["x>=1" "y"]', notList],
      ['a missing comma after a spaced item', '["x>=1"   "y", "z"]', notList],
      ['a doubled comma', '["x>=1",, "y"]', notList],
      ['a comma before the first item', '[, "x>=1"]', notList],
      ['a comma alone', '[,]', notList],
      ['two commas after the last item', '["x>=1",,]', notList],
    ];
    for (const [what, requires, message] of refused) {
      const refusal = messageOf(() => buildRequirements(withRequires(requires)));
      expect([what, refusal]).toEqual([what, expect.stringContaining(message)]);
    }
    expect(() => buildRequirements('[project]\nname = "x"\n')).toThrow(
      'pyproject.toml has no [build-system] table',
    );
    expect(() => buildRequirements('[build-system]\nbuild-backend = "x"\n')).toThrow(
      'pyproject.toml has no requires key in its [build-system] table',
    );
  });

  /** A pyproject.toml of a project and another table, with `dependencies` as the file spells it. */
  const withDependencies = (dependencies: string): string =>
    `[project]\nname = "x"\ndependencies = ${dependencies}\n\n[tool.x]\ndependencies = ["other"]\n`;

  test('the committed file of the adapter lists its dependencies, and the core distribution is among them', () => {
    expect(adapterDependencies().map((need) => need.name)).toContain('cfq-core');
  });

  test('the dependencies of a project are read as names and version specifiers, on one line and over several, and a key of another table is none of them', () => {
    expect(projectDependencies(withDependencies('["cfq-core"]'))).toEqual([
      { text: 'cfq-core', name: 'cfq-core', specifiers: [] },
    ]);
    // The spelling of the committed file: one string to a line, two spaces before it, a comma after each, a line of `]` to close.
    const many = projectDependencies(
      withDependencies('[\n  "cfq-core",\n  "sqlalchemy>=2.0,<3",\n]'),
    );
    expect(many).toEqual([
      { text: 'cfq-core', name: 'cfq-core', specifiers: [] },
      {
        text: 'sqlalchemy>=2.0,<3',
        name: 'sqlalchemy',
        specifiers: [
          { operator: '>=', version: '2.0' },
          { operator: '<', version: '3' },
        ],
      },
    ]);
    // The `dependencies` of the other table is read by nobody, in either spelling.
    expect(many.map((need) => need.name)).not.toContain('other');
    expect(
      projectDependencies(withDependencies('["cfq-core"]')).map((need) => need.name),
    ).not.toContain('other');
  });

  test('a dependencies list that this reader does not model is refused, naming what it holds: no closing line, a comment, a string with no comma, another indent, two strings to a line, a blank line, an empty list, a comment after a list on one line, an extra (planted control)', () => {
    const noString = 'holds a line that is no string in the spelling of the file';
    const refused: [string, string, string][] = [
      [
        'no line of ]',
        '[\n  "cfq-core",\n',
        'is a list over several lines that no line of ] closes',
      ],
      ['a comment line', '[\n  # why\n  "cfq-core",\n]', noString],
      ['a string with no comma', '[\n  "cfq-core"\n]', noString],
      ['another indent', '[\n    "cfq-core",\n]', noString],
      ['two strings to a line', '[\n  "cfq-core", "x",\n]', noString],
      ['a blank line', '[\n  "cfq-core",\n\n  "x",\n]', noString],
      [
        'an empty list over lines',
        '[\n]',
        'the dependencies of the [project] table of pyproject.toml is empty',
      ],
      ['an empty list on one line', '[]', 'is empty'],
      ['a comment after a list on one line', '["cfq-core"]  # why', 'is not a list on one line'],
      ['an extra', '[\n  "cfq-core[x]",\n]', 'which test/support/pyproject.ts does not read'],
    ];
    for (const [what, dependencies, message] of refused) {
      const refusal = messageOf(() => projectDependencies(withDependencies(dependencies)));
      expect([what, refusal]).toEqual([what, expect.stringContaining(message)]);
    }
    expect(() => projectDependencies('[project]\nname = "x"\n')).toThrow(
      'pyproject.toml has no dependencies key in its [project] table',
    );
    // The control: the spellings that the rows start from are read.
    expect(messageOf(() => projectDependencies(withDependencies('[\n  "cfq-core",\n]')))).toBe('');
  });

  test('a requirement that is refused is called a dependency in the dependencies of a project and a build requirement in the requires of a build system, whichever of the four messages refuses it (planted control)', () => {
    const unmodeled = 'which test/support/pyproject.ts does not read';
    // [what, the requirement as the list holds it, the text of its refusal]: a row for each message that parseRequirement throws.
    const refused: [string, string, string][] = [
      ['a name that starts with an operator', '>=1', 'cannot read the'],
      ['an extra', 'cfq-core[x]', unmodeled],
      ['a marker', "cfq-core>=1; python_version<'3.11'", unmodeled],
      ['.* after >=', 'cfq-core>=1.*', 'puts .* after >='],
      ['~= before a version of one part', 'cfq-core~=1', 'puts ~= before a version of one part'],
    ];
    for (const [what, requirement, reason] of refused) {
      const list = JSON.stringify([requirement]);
      const dependency = messageOf(() => projectDependencies(withDependencies(list)));
      expect([what, dependency]).toEqual([what, expect.stringContaining(reason)]);
      expect([what, dependency]).toEqual([
        what,
        expect.stringContaining(`the dependency "${requirement}"`),
      ]);
      expect([what, dependency]).not.toEqual([what, expect.stringContaining('build requirement')]);
      // The control: the same string in the requires of a build system is still a build requirement, in the words that it had.
      const build = messageOf(() => buildRequirements(withRequires(list)));
      expect([what, build]).toEqual([
        what,
        expect.stringContaining(`the build requirement "${requirement}"`),
      ]);
    }
  });

  test('a list on one line that is refused is shown as JSON writes a string, so that a quote, a carriage return and a tab in it are written out, in the message for the dependencies of a project and in the one for the requires of a build system (planted control)', () => {
    const noList = 'is not a list on one line';
    const notList = 'is not a comma-separated list of double-quoted strings';
    // [what, the value after `key = `, the text that its refusal holds]. A file with CRLF line ends leaves a carriage return
    // after every value, which no terminal shows, and the quotes of a value are told from those that the message puts around it.
    const refused: [string, string, string][] = [
      ['a string and no list', '"cfq-core"', noList],
      ['a comment after the list', '["cfq-core"]  # why', noList],
      ['a carriage return after the list', '["cfq-core"]\r', noList],
      ['a tab after the list', '["cfq-core"]\t', noList],
      ['single quotes', "['cfq-core']", notList],
      ['a missing comma', '["cfq-core" "x"]', notList],
    ];
    for (const [what, value, reason] of refused) {
      // The message ends with the value as JSON.stringify writes it, so the end of the message is what is compared with that.
      const ending = `: ${JSON.stringify(value)}`;
      const refusals = {
        dependencies: messageOf(() => projectDependencies(withDependencies(value))),
        requires: messageOf(() => buildRequirements(withRequires(value))),
      };
      for (const [key, refusal] of Object.entries(refusals)) {
        expect([what, key, refusal]).toEqual([what, key, expect.stringContaining(reason)]);
        expect([what, key, refusal.slice(-ending.length)]).toEqual([what, key, ending]);
      }
    }
    // The control: the list that the rows start from is read by both readers.
    expect(messageOf(() => projectDependencies(withDependencies('["cfq-core"]')))).toBe('');
    expect(messageOf(() => buildRequirements(withRequires('["cfq-core"]')))).toBe('');
  });

  /** The one requirement of a string, as the build system of a file would give it. */
  const requirementOf = (text: string): BuildRequirement =>
    buildRequirements(withRequires(JSON.stringify([text])))[0];

  test('a version is allowed or refused by each operator of a requirement, in both directions, with the zero padding and the wildcards of PEP 440 (planted control)', () => {
    // [requirement, version, allowed]. Each operator has a row on each side of its bound, and the rows at the bound itself.
    const rows: [string, string, boolean][] = [
      ['x>=1.25', '1.25', true],
      ['x>=1.25', '1.25.0', true],
      ['x>=1.25', '1.24.9', false],
      ['x>1.25', '1.25.1', true],
      ['x>1.25', '1.25.0', false],
      ['x>1.25', '1.24', false],
      ['x<=1.33', '1.33.0', true],
      ['x<=1.33', '1.32', true],
      ['x<=1.33', '1.33.1', false],
      ['x<2', '1.99.99', true],
      ['x<2', '2.0.0', false],
      ['x<2', '3', false],
      ['x==1.33', '1.33.0', true],
      ['x==1.33', '1.33.1', false],
      ['x==1.33', '1.32.9', false],
      ['x==1.33.*', '1.33', true],
      ['x==1.33.*', '1.33.7', true],
      ['x==1.33.*', '1.34.0', false],
      ['x==1.33.*', '1.3.3', false],
      ['x!=1.33.0', '1.33.1', true],
      ['x!=1.33.0', '1.33', false],
      ['x!=1.33.0', '1.33.0', false],
      ['x!=1.33.*', '1.34.0', true],
      ['x!=1.33.*', '1.33.4', false],
      ['x!=1.33.*', '1.33', false],
      ['x~=1.25', '1.25', true],
      ['x~=1.25', '1.99', true],
      ['x~=1.25', '1.24', false],
      ['x~=1.25', '2.0', false],
      ['x~=1.25.1', '1.25.1', true],
      ['x~=1.25.1', '1.25.7', true],
      ['x~=1.25.1', '1.25.0', false],
      ['x~=1.25.1', '1.26.0', false],
      ['x~=1.25.1', '2.0.0', false],
      ['x>=1,<2', '1.5', true],
      ['x>=1,<2', '2.0', false],
      ['x>=1,<2', '0.9', false],
      ['x', '0.0.1', true],
    ];
    for (const [text, version, allowed] of rows) {
      expect([text, version, satisfiesRequirement(version, requirementOf(text))]).toEqual([
        text,
        version,
        allowed,
      ]);
    }
    // Every operator is among the rows, on both sides: a table that left one out would let that operator fall to another.
    for (const operator of ['>=', '>', '<=', '<', '==', '!=', '~=']) {
      const used = rows.filter(([text]) =>
        requirementOf(text).specifiers.some((each) => each.operator === operator),
      );
      expect([operator, used.some(([, , allowed]) => allowed)]).toEqual([operator, true]);
      expect([operator, used.some(([, , allowed]) => !allowed)]).toEqual([operator, true]);
    }
    // A version that is no dotted numbers is not compared in silence, and nor is an operator that no branch reads.
    expect(() => satisfiesRequirement('1.0rc1', requirementOf('x>=1'))).toThrow(
      'is not dotted numbers',
    );
    const unknown: BuildRequirement = {
      text: 'x===1',
      name: 'x',
      specifiers: [{ operator: '===' as never, version: '1' }],
    };
    expect(() => satisfiesRequirement('1', unknown)).toThrow(
      'the operator === is not compared by test/support/pyproject.ts',
    );
  });

  test('the shared table of planted files uses each of the three refusals of a version line, and no row expects a message that no other row can tell from another', () => {
    // A row that fails shows which rule it broke only when the three texts differ, and each has a row.
    const messages = VERSION_REFUSALS.map(([, , message]) => message);
    expect(new Set(messages)).toEqual(new Set([NO_TABLE, NO_KEY, NOT_QUOTED]));
    for (const message of messages) {
      expect(
        messages.filter((other) => other.includes(message) || message.includes(other)).length,
      ).toBe(messages.filter((other) => other === message).length);
    }
  });
});
