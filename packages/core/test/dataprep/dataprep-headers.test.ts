// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import * as path from 'path';

const DIRS = [
  '../../src/dataprep/v3/steps',
  '../../src/dataprep/v3/rules',
  '../../src/dataprep/v2/rules',
];
const CITATION = /https:\/\/docs\.aws\.amazon\.com\/\S+|MEAS-\d+/;

describe('every DataPrep step and rule file cites a public URL or a measurement record in its header', () => {
  const files = DIRS.flatMap((d) => {
    const dir = path.resolve(__dirname, d);
    return fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((f) => f.endsWith('.ts'))
          .map((f) => path.join(dir, f))
      : [];
  });

  it('found the files', () => {
    expect(files.length).toBeGreaterThanOrEqual(11);
  });

  it.each(files)('%s', (file) => {
    const text = fs.readFileSync(file, 'utf8');
    const firstCode = text.search(/^(import|export|const|function|class)\b/m);
    const header = text.slice(0, firstCode === -1 ? text.length : firstCode);
    expect(header).toMatch(/\/\*\*|\/\//);
    expect(header).toMatch(CITATION);
  });

  it('a file without a citation would fail (control)', () => {
    expect('/** no citation here */\nexport const x = 1;').not.toMatch(CITATION);
  });
});
