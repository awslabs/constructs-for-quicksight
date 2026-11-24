// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE_NAME } from '../src';

interface PackageJson {
  name: string;
}

test('PACKAGE_NAME equals the package.json name', () => {
  const pkg = JSON.parse(
    readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
  ) as PackageJson;
  expect(PACKAGE_NAME).toBe(pkg.name);
  expect(PACKAGE_NAME).toBe('@cfq/schema-gen');
});
