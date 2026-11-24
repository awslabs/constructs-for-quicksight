// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readdirSync, readFileSync } from 'node:fs';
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
  expect(PACKAGE_NAME).toBe('@cfq/mcp');
});

// The package ships dist/ alone, so a relative path into the sibling package resolves in the workspace and
// nowhere else: an installed @cfq/mcp would fail at module load. Core is reached by package name only.
test('no source file reaches into another package by relative path', () => {
  const srcRoot = join(__dirname, '..', 'src');
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) files.push(full);
    }
  };
  walk(srcRoot);
  expect(files.length).toBeGreaterThan(10);
  const offenders = files.filter((f) => /from\s+'(\.\.\/){2,}[^']*'/.test(readFileSync(f, 'utf8')));
  expect(offenders.map((f) => f.slice(srcRoot.length))).toEqual([]);
});

test('the kept-scope entries come from the @cfq/core/expr-batch subpath', () => {
  const tools = join(__dirname, '..', 'src', 'tools');
  for (const file of ['check_expression.ts', 'infer_types.ts']) {
    expect(readFileSync(join(tools, file), 'utf8')).toContain("from '@cfq/core/expr-batch'");
  }
});
