// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const DATAPREP_SRC = path.resolve(__dirname, '..', '..', 'src', 'dataprep');

// A placeholder marker left in a source file means a temporary file survived into the tree. The
// marker text is built from fragments so this file does not contain it whole.
const PLACEHOLDER_MARKER = ['STU', 'B: dropped at fo', 'ld'].join('');

/** Every .ts file under `dir`, relative to it, whose text contains `marker`. */
function filesContaining(dir: string, marker: string, rel = ''): string[] {
  const hits: string[] = [];
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const next = path.join(rel, entry.name);
    if (entry.isDirectory()) {
      hits.push(...filesContaining(dir, marker, next));
    } else if (
      entry.name.endsWith('.ts') &&
      fs.readFileSync(path.join(dir, next), 'utf8').includes(marker)
    ) {
      hits.push(next);
    }
  }
  return hits.sort();
}

describe('placeholder markers under src/dataprep', () => {
  it('no source file carries the placeholder marker', () => {
    expect(filesContaining(DATAPREP_SRC, PLACEHOLDER_MARKER)).toEqual([]);
  });

  it('the scan finds a planted marker in a nested file and ignores a clean one (positive and negative control)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-marker-scan-'));
    try {
      fs.mkdirSync(path.join(dir, 'v2', 'rules'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'v2', 'rules', 'planted.ts'),
        `// ${PLACEHOLDER_MARKER}\nexport {};\n`,
      );
      fs.writeFileSync(path.join(dir, 'v2', 'rules', 'clean.ts'), 'export {};\n');
      expect(filesContaining(dir, PLACEHOLDER_MARKER)).toEqual([
        path.join('v2', 'rules', 'planted.ts'),
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
