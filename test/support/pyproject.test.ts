// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ADAPTER_PYPROJECT,
  adapterBuildRequires,
  adapterIdentity,
  adapterIdentityOf,
  buildRequirements,
  pyprojectString,
  pyprojectTable,
  pyprojectValue,
} from './pyproject';

// The reader of test/support/pyproject.ts is what the release tests read the Python adapter's pyproject.toml with: its name, its
// version and the requirements of its build system. The release workflow reads the version of the same file with an awk of its
// own, and the reader holds to the rules of that awk, so that a file the awk cannot read is refused here and CI cannot pass a
// commit on which the release stops after its tag is pushed. These tests run the reader on text. The awk of the workflow is run on
// planted files beside this reader in test/github-actions.test.ts.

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

  test('a header and a value are read as the release reads them, whole lines with nothing trimmed (planted control)', () => {
    // The awk of release.yml compares the header line as it is and strips a closing quote and nothing else. A space, a comment or
    // a carriage return after the header or after the value makes the line another one there, so the reader refuses what the
    // release does not read, and CI cannot pass a commit on which the release stops after its tag is pushed. The workflow's own
    // awk is run on the same kind of file in test/github-actions.test.ts.
    const noTable = 'pyproject.toml has no [project] table';
    const noKey = 'pyproject.toml has no version key in its [project] table';
    const notQuoted =
      'the version key of the [project] table of pyproject.toml is not a quoted string';
    const refused: [string, string, string][] = [
      ['a space after the header', '[project] \nversion = "1.2.3"\n', noTable],
      ['a comment after the header', '[project]  # PEP 621\nversion = "1.2.3"\n', noTable],
      ['spaces inside the brackets', '[ project ]\nversion = "1.2.3"\n', noTable],
      ['carriage returns throughout', '[project]\r\nversion = "1.2.3"\r\n', noTable],
      ['a space after the value', '[project]\nversion = "1.2.3" \n', notQuoted],
      ['a carriage return after the value', '[project]\nversion = "1.2.3"\r\n', notQuoted],
      ['a comment after the value', '[project]\nversion = "1.2.3" # why\n', notQuoted],
      ['single quotes', "[project]\nversion = '1.2.3'\n", notQuoted],
      ['two spaces after the equals sign', '[project]\nversion =  "1.2.3"\n', notQuoted],
      ['no spaces around the equals sign', '[project]\nversion="1.2.3"\n', noKey],
      ['two spaces before the equals sign', '[project]\nversion  = "1.2.3"\n', noKey],
      ['an indented key', '[project]\n  version = "1.2.3"\n', noKey],
      ['the key before the table', 'version = "1.2.3"\n[project]\nname = "x"\n', noKey],
    ];
    const thrown = (text: string): string => {
      try {
        pyprojectString(text, 'project', 'version');
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };
    for (const [what, text, message] of refused) {
      expect([what, thrown(text)]).toEqual([what, expect.stringContaining(message)]);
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

  test('a refusal names the shape that the reader takes, so that a file the release would stop on is fixed from the message', () => {
    expect(() => pyprojectTable('[project] # PEP 621\nversion = "1.2.3"\n', 'project')).toThrow(
      'its header must be the whole line [project], with no space, carriage return or comment after it',
    );
    expect(() => pyprojectValue('[project]\nversion="1.2.3"\n', 'project', 'version')).toThrow(
      'the line must start with "version = " at its first column, with one space on each side of the equals sign',
    );
    expect(() =>
      pyprojectString('[project]\nversion = "1.2.3" # why\n', 'project', 'version'),
    ).toThrow(
      'the value must be one double-quoted string, with nothing after the closing quote (no comment, space or carriage return)',
    );
  });

  test('the adapter identity and its build requirements read from the committed file: a name and a version, and the requirements of its build system', () => {
    const text = readFileSync(join(__dirname, '..', '..', ADAPTER_PYPROJECT), 'utf8');
    const identity = adapterIdentity();
    expect(identity.name).toBe('cfq-sqlalchemy');
    expect(identity.version).toMatch(/^\d+\.\d+\.\d+/);
    // The file names hatchling as its build backend, so the backend is among what the build system requires.
    const requires = adapterBuildRequires();
    expect(requires.map((need) => need.name)).toContain('hatchling');
    // The committed file is read as any text is, and each reader reads its own keys.
    expect(identity).toEqual(adapterIdentityOf(text));
    expect(requires).toEqual(buildRequirements(text));
    expect(Object.keys(identity).sort()).toEqual(['name', 'version']);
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
    const thrown = (text: string): string => {
      try {
        adapterIdentityOf(text);
        buildRequirements(text);
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };
    for (const [what, text, message] of refused) {
      expect([what, thrown(text)]).toEqual([what, expect.stringContaining(message)]);
    }
    // The control: the file that the rows start from is read.
    expect(thrown(good)).toBe('');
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
  });

  test('a requires that this reader does not model is refused, naming what it holds: extras, markers, urls, pre-releases, a list over lines, a comment, an empty list and other quotes (planted control)', () => {
    const unmodeled = 'which test/support/pyproject.ts does not read';
    const notStrings = 'holds more than double-quoted strings';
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
      ['an item that is no string', '["x>=1", y]', notStrings],
      ['single quotes', "['x>=1']", notStrings],
    ];
    const thrown = (requires: string): string => {
      try {
        buildRequirements(withRequires(requires));
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };
    for (const [what, requires, message] of refused) {
      expect([what, thrown(requires)]).toEqual([what, expect.stringContaining(message)]);
    }
    expect(() => buildRequirements('[project]\nname = "x"\n')).toThrow(
      'pyproject.toml has no [build-system] table',
    );
    expect(() => buildRequirements('[build-system]\nbuild-backend = "x"\n')).toThrow(
      'pyproject.toml has no requires key in its [build-system] table',
    );
  });
});
