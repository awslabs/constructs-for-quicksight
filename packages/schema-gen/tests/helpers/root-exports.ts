// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';

/** The API reference of `@cfq/core`: jsii-docgen writes it from the compiled model, and the repository commits it. */
export const CORE_API_PATH = path.resolve(__dirname, '..', '..', '..', 'core', 'API.md');

/**
 * The names of the types `@cfq/core` exports from its root namespace, read from its API reference: the headings that carry an id
 * of the form `@cfq/core.<Name>`, one segment after the package, so the types of the generated submodule
 * (`@cfq/core.generated.<Name>`) are left out. jsii puts the root namespace and the generated submodule in one assembly, and code
 * in C#, Java and Python that imports both sees two types of one name when a generated type takes a root export's name.
 *
 * A reference with no such heading is a refusal, so a check built on this list cannot go quiet on a file that is not the API
 * reference of `@cfq/core`.
 */
export function rootExports(apiReference: string): Set<string> {
  const names = new Set(
    [...apiReference.matchAll(/id="@cfq\/core\.([A-Za-z0-9_]+)"/g)].map((m) => m[1]!),
  );
  if (names.size === 0) {
    throw new Error(
      'no heading carries an id of the form @cfq/core.<Name>; it is not the API reference of @cfq/core',
    );
  }
  return names;
}

/** `rootExports` of the committed API reference. */
export function committedRootExports(file: string = CORE_API_PATH): Set<string> {
  return rootExports(fs.readFileSync(file, 'utf8'));
}
