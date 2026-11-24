// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { EXPECTED_PATH, canonicalize } from './compare';
import { produce } from './typescript/smoke';

// Writes expected/definition.json from the TypeScript smoke program, run in this process: every check of produce()
// runs first, and a check that throws seeds nothing. No intermediate file is read, so an output an earlier run left
// on disk can never become the golden. Run it only when the smoke dashboard changes deliberately: the golden is
// produced by the program, never written by hand. The path is the smoke directory's, whatever the working directory
// of the caller is.
export function seedGolden(expectedPath: string = EXPECTED_PATH): void {
  const text = canonicalize(produce().definition) + '\n';
  mkdirSync(dirname(expectedPath), { recursive: true });
  // nosemgrep: fs-remove-or-write-non-literal-path -- the golden file path of the smoke directory, not caller input
  writeFileSync(expectedPath, text);
}

if (require.main === module) {
  seedGolden();
  console.log(`seed-golden: wrote ${EXPECTED_PATH}`);
}
