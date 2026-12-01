// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';

const pkgDir = path.resolve(__dirname, '..');

describe('@cfq/cdk packaging', () => {
  test('package.json declares aws-cdk-lib and constructs as peers and bundles @cfq/widgets', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    expect(pkg.name).toBe('@cfq/cdk');
    expect(pkg.peerDependencies['aws-cdk-lib']).toBe('^2.260.0');
    expect(pkg.peerDependencies['constructs']).toBe('^10.5.0');
    expect(pkg.peerDependencies['@cfq/core']).toBe('^1.0.0');
    expect(pkg.devDependencies['@cfq/core']).toBeDefined();
    expect(pkg.bundledDependencies).toContain('@cfq/widgets');
    expect(pkg.devDependencies['aws-cdk-lib']).toBe('2.260.0');
    // The peer floor, pinned: jsii warns JSII6 on a range here.
    expect(pkg.devDependencies['constructs']).toBe('10.5.0');
  });

  test('the .jsii assembly lists aws-cdk-lib ^2.260.0 as a dependency', () => {
    const assemblyPath = path.join(pkgDir, '.jsii');
    expect(fs.existsSync(assemblyPath)).toBe(true);
    const assembly = JSON.parse(fs.readFileSync(assemblyPath, 'utf8'));
    expect(assembly.name).toBe('@cfq/cdk');
    expect(assembly.dependencies['aws-cdk-lib']).toBe('^2.260.0');
    expect(assembly.dependencies['constructs']).toBe('^10.5.0');
    expect(assembly.dependencies['@cfq/core']).toBe('^1.0.0');
    expect(assembly.targets.python.distName).toBe('cfq-cdk');
    expect(assembly.targets.python.module).toBe('cfq_cdk');
    expect(assembly.targets.java.package).toBe('software.amazon.constructsforquicksight.cdk');
    expect(assembly.targets.dotnet.namespace).toBe('Cfq.Cdk');
    expect(assembly.targets.go.moduleName).toBeDefined();
  });
});
