// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const text = (rel: string): string => readFileSync(join(root, rel), 'utf8');
const engines = (dir: string): string | undefined =>
  (JSON.parse(text(join(dir, 'package.json'))) as { engines?: { node?: string } }).engines?.node;

/**
 * The manifests that must state the Node floor.
 */
const MANIFESTS = [
  '.',
  'packages/core',
  'packages/cdk',
  'packages/cli',
  'packages/mcp',
  'packages/nx-plugin',
  'packages/schema-gen',
  'packages/widgets',
  'smoke',
  'adapters/typescript/common',
  'adapters/typescript/drizzle',
  'adapters/typescript/prisma',
  'adapters/typescript/typeorm',
  'tools/jsii-dry',
  'tools/parity',
];

describe('the Node version', () => {
  test('.nvmrc names the exact version the CI image runs', () => {
    const image = /image: \S*\/node:(\d+\.\d+\.\d+)-bookworm@sha256:/.exec(text('.gitlab-ci.yml'));
    expect(image).not.toBeNull();
    expect(text('.nvmrc').trim()).toBe(image?.[1]);
  });

  test.each(MANIFESTS)('%s states the Node floor in engines.node', (dir) => {
    expect(engines(dir)).toMatch(/^>=\s*22\.13\.0$/);
  });
});
