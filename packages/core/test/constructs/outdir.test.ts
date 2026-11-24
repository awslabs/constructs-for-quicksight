// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRefusedOutdir } from '../../src/assembly';

describe('isRefusedOutdir', () => {
  it.each([
    '',
    '.',
    './',
    '/',
    '//',
    'C:',
    'C:\\',
    'C:/',
    'z:',
    '\\\\server\\share',
    '//server/share',
  ])('refuses %j', (p) => {
    expect(isRefusedOutdir(p)).toBe(true);
  });

  it.each(['/tmp/x', 'out', './out', 'C:\\work\\out', 'C:/work', '/a/..b'])('accepts %j', (p) => {
    expect(isRefusedOutdir(p)).toBe(false);
  });

  it('does not refuse a symlinked directory', () => {
    const base = mkdtempSync(join(tmpdir(), 'cfq-outdir-'));
    try {
      symlinkSync(base, join(base, 'link'));
      expect(isRefusedOutdir(join(base, 'link'))).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
