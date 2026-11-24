// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Version } from '../src';

interface PackageJson {
  version: string;
}

test('Version.PACKAGE_VERSION equals the package.json version', () => {
  const pkg = JSON.parse(
    readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
  ) as PackageJson;
  expect(Version.PACKAGE_VERSION).toBe(pkg.version);
});
