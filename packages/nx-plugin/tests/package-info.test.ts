// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readVersion } from '../src/package-info';

const scratch = mkdtempSync(join(tmpdir(), 'cfq-nx-version-'));
let written = 0;

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The path of a new package.json in the scratch directory that holds `text`. */
function manifestWith(text: string): string {
  written += 1;
  const path = join(scratch, `package-${written}.json`);
  writeFileSync(path, text);
  return path;
}

describe('readVersion', () => {
  test('returns a string version as it is written', () => {
    expect(readVersion(manifestWith('{ "name": "x", "version": "1.2.3" }'))).toBe('1.2.3');
  });

  test.each(['null', '[]', '"1.2.3"', '7'])('refuses %s, which is not an object', (text) => {
    const path = manifestWith(text);
    expect(() => readVersion(path)).toThrow(`${path} does not hold a JSON object.`);
  });

  test('refuses a package.json with no version, and says the field is missing', () => {
    const path = manifestWith('{ "name": "x" }');
    expect(() => readVersion(path)).toThrow(`${path} has no "version" field.`);
  });

  test.each([
    ['2', 'a number'],
    ['null', 'null'],
    ['true', 'a boolean'],
    ['["1.0.0"]', 'an array'],
    ['{ "major": 1 }', 'an object'],
  ])('refuses the version %s, which the message calls %s', (json, kind) => {
    const path = manifestWith(`{ "version": ${json} }`);
    const message = `${path} has a "version" that is ${kind}, not a string.`;
    expect(() => readVersion(path)).toThrow(message);
  });
});
