// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The package directory: the one that holds package.json, generators.json and files/. It is one level
 * above src/ and one above lib/, so the same path serves the sources under test and the built package.
 */
export const PACKAGE_ROOT = join(__dirname, '..');

/** A JSON value as a message names it: `null`, `an array`, `a number`, `a boolean` or `an object`. */
function describeJson(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'an array';
  }
  switch (typeof value) {
    case 'number':
      return 'a number';
    case 'boolean':
      return 'a boolean';
    default:
      return 'an object';
  }
}

/**
 * The version in the package.json at `path`, which has to be a string. A file that does not hold a JSON
 * object, a file with no `version` and a file whose `version` is another kind of JSON value are each
 * refused with a message that names the file and says which.
 */
export function readVersion(path: string): string {
  const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    throw new Error(`${path} does not hold a JSON object.`);
  }
  const { version } = manifest as { version?: unknown };
  if (typeof version === 'string') {
    return version;
  }
  if (version === undefined) {
    throw new Error(`${path} has no "version" field.`);
  }
  throw new Error(`${path} has a "version" that is ${describeJson(version)}, not a string.`);
}

/**
 * The version in this package's own package.json. `init` pins no release by it: the message that refuses a
 * run with no source names it.
 */
export function pluginVersion(): string {
  return readVersion(join(PACKAGE_ROOT, 'package.json'));
}
