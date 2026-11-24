// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const smoke = JSON.parse(readFileSync(join(__dirname, '..', 'smoke', 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};

const programs = ['typescript', 'python', 'java', 'dotnet', 'go'];

describe('smoke/package.json', () => {
  test('smoke:all runs the five programs and then the comparator, in that order', () => {
    const all = smoke.scripts['smoke:all'];
    expect(all).toBeDefined();
    const steps = all.split('&&').map((s) => s.trim());
    expect(steps).toEqual([...programs.map((p) => `yarn run smoke:${p}`), 'yarn run compare:all']);
  });

  test.each(programs)('smoke:%s exists', (p) => {
    expect(smoke.scripts[`smoke:${p}`]).toBeDefined();
  });
});
