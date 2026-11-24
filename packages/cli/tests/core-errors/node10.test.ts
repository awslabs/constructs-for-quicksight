// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

describe('@cfq/core/errors under moduleResolution: node', () => {
  it('compiles a consumer against the root shim', () => {
    const corePkg = require.resolve('@cfq/core/package.json'); // listed in the exports map, so this resolves under every mode
    const coreDir = path.dirname(corePkg);
    expect(fs.existsSync(path.join(coreDir, 'errors.js'))).toBe(true);
    expect(fs.existsSync(path.join(coreDir, 'errors.d.ts'))).toBe(true);
    const tsc = require.resolve('typescript/bin/tsc');
    const r = spawnSync(process.execPath, [tsc, '-p', path.join(__dirname, 'node10')], {
      encoding: 'utf8',
    });
    expect(r.stdout + r.stderr).toBe('');
    expect(r.status).toBe(0);
  }, 60_000);
});
