// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

interface Template {
  readonly Resources: Record<string, { readonly Type: string }>;
}

const pkgDir = path.resolve(__dirname, '..');
const outDir = path.join(pkgDir, 'cdk.out');

// The fixture compiles against aws-cdk-lib's types in a child process; give it time on a cold cache.
jest.setTimeout(180_000);

const readTemplate = (name: string): Template =>
  JSON.parse(fs.readFileSync(path.join(outDir, name), 'utf8')) as Template;

const typesOf = (template: Template): Set<string> =>
  new Set(Object.values(template.Resources).map((resource) => resource.Type));

test('synth-fixtures writes one template per fixture stack with every adapter type present', () => {
  // outDir is CDK's own `cdk.out` under packages/cdk, written by the CDK App the fixture builds and owned by this
  // test. It is not a core `cfq.out/` assembly, so core's rule for clearing an assembly (through a manifest reader,
  // never wholesale) does not apply to it.
  fs.rmSync(outDir, { recursive: true, force: true });
  execFileSync(
    process.execPath,
    [
      require.resolve('ts-node/dist/bin.js'),
      '--project',
      'tsconfig.dev.json',
      'test/fixtures/synth.ts',
    ],
    { cwd: pkgDir, stdio: 'pipe' },
  );
  const fixture = readTemplate('FixtureStack.template.json');
  const assets = readTemplate('AssetsStack.template.json');
  for (const type of [
    'AWS::QuickSight::DataSource',
    'AWS::QuickSight::DataSet',
    'AWS::QuickSight::RefreshSchedule',
    'AWS::QuickSight::Theme',
    'AWS::QuickSight::Dashboard',
    'AWS::QuickSight::Topic',
    'AWS::QuickSight::Folder',
  ]) {
    expect(typesOf(fixture)).toContain(type);
  }
  for (const type of [
    'AWS::S3::Bucket',
    'AWS::CloudFront::Distribution',
    'AWS::CloudFront::OriginAccessControl',
    'Custom::CDKBucketDeployment',
  ]) {
    expect(typesOf(assets)).toContain(type);
  }
  // no literal placeholder survives into a template
  expect(JSON.stringify(fixture)).not.toContain('${katex_widget_url}');
  expect(JSON.stringify(fixture)).not.toContain('${dashboard_self_url}');
});
