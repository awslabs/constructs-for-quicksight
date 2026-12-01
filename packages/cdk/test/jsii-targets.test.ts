// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface Assembly {
  readonly name: string;
  readonly targets: { [target: string]: { [key: string]: unknown } };
  readonly types: { [fqn: string]: unknown };
}

const packageRoot = join(__dirname, '..');

// jsii compiles the whole package; give it time on a cold cache.
jest.setTimeout(180_000);

describe('the .jsii assembly', () => {
  let assembly: Assembly;

  beforeAll(() => {
    execFileSync(
      process.execPath,
      // jsii's package.json `exports` does not expose bin/, so the path is built from the package root.
      // `--fail-on-warnings` mirrors the compile command configureJsii() sets in .projenrc.ts. The 64 MiB
      // maxBuffer lets a flood of diagnostics end with the diagnostics, not with ENOBUFS.
      [join(dirname(require.resolve('jsii/package.json')), 'bin', 'jsii'), '--fail-on-warnings'],
      { cwd: packageRoot, stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 },
    );
    assembly = JSON.parse(readFileSync(join(packageRoot, '.jsii'), 'utf8')) as Assembly;
  });

  test('lists the five targets', () => {
    expect(Object.keys(assembly.targets).sort()).toEqual(['dotnet', 'go', 'java', 'js', 'python']);
  });

  test('declares a target for each of the five languages with the package ids from docs/install.md', () => {
    expect(assembly.targets.js).toEqual({ npm: '@cfq/cdk' });
    expect(assembly.targets.python).toEqual({ distName: 'cfq-cdk', module: 'cfq_cdk' });
    expect(assembly.targets.java).toEqual({
      package: 'software.amazon.constructsforquicksight.cdk',
      maven: { groupId: 'software.amazon.constructsforquicksight', artifactId: 'cfq-cdk' },
    });
    expect(assembly.targets.dotnet).toEqual({ namespace: 'Cfq.Cdk', packageId: 'Cfq.Cdk' });
    expect(assembly.targets.go).toEqual({
      moduleName: 'github.com/awslabs/constructs-for-quicksight-go',
      packageName: 'cfqcdk',
    });
  });

  test('exports the Version class', () => {
    expect(assembly.name).toBe('@cfq/cdk');
    expect(assembly.types['@cfq/cdk.Version']).toBeDefined();
    // The assembly's `dependencies` (the aws-cdk-lib ^2.278.0 floor projen rendered from cdkVersion) is
    // asserted by the .jsii test in this same directory, which owns that check; it is not
    // duplicated here.
  });

  test('the compiled lib reports the package.json version', () => {
    // version.test.ts compares the SOURCE module with the file it reads, an identity check. The
    // compiled module resolves `../package.json` from lib/, the path a consumer runs, and beforeAll
    // has just compiled it.
    const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    const compiled = jest.requireActual<{ Version: { PACKAGE_VERSION: string } }>('../lib');
    expect(compiled.Version.PACKAGE_VERSION).toBe(pkg.version);
  });
});
