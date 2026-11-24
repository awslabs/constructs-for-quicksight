// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface AssemblyType {
  readonly kind: string;
  /** Present on interfaces (jsii structs) and classes. */
  readonly properties?: ReadonlyArray<{ readonly name: string }>;
}

interface Assembly {
  readonly name: string;
  readonly targets: { [target: string]: { [key: string]: unknown } };
  readonly types: { [fqn: string]: AssemblyType };
  /** Every jsii-typed dependency declared in package.json; core may declare constructs alone. */
  readonly dependencies?: { [name: string]: string };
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
    expect(assembly.targets.js).toEqual({ npm: '@cfq/core' });
    expect(assembly.targets.python).toEqual({ distName: 'cfq-core', module: 'cfq_core' });
    expect(assembly.targets.java).toEqual({
      package: 'software.amazon.constructsforquicksight.core',
      maven: { groupId: 'software.amazon.constructsforquicksight', artifactId: 'cfq-core' },
    });
    expect(assembly.targets.dotnet).toEqual({ namespace: 'Cfq.Core', packageId: 'Cfq.Core' });
    expect(assembly.targets.go).toEqual({
      moduleName: 'github.com/awslabs/constructs-for-quicksight-go',
      packageName: 'cfqcore',
    });
  });

  test('exports the Version class and the shared types, and depends on constructs only', () => {
    expect(assembly.name).toBe('@cfq/core');
    expect(assembly.types['@cfq/core.Version']).toBeDefined();
    expect(assembly.types['@cfq/core.TableSchema']).toBeDefined();
    expect(assembly.types['@cfq/core.RuleSeverity']).toBeDefined();
    // RuleDocRow is declared in types.ts and reaches the assembly from the root, so the row
    // statics of DataPrepChecks and DefinitionResource can be typed with it.
    expect(assembly.types['@cfq/core.RuleDocRow']).toBeDefined();
    // The error classes are TypeScript-only, except DataPrepStepError (it declares no base class): no other root class may reach the
    // assembly. Root types only (`@cfq/core.<Name>`, two segments) of kind class: the generated
    // submodule emits structs whose names end in `Error` (AnalysisError, DashboardError,
    // TemplateError, ThemeError), and those are neither root types nor classes.
    const rootClasses = Object.entries(assembly.types)
      .filter(([fqn, type]) => fqn.split('.').length === 2 && type.kind === 'class')
      .map(([fqn]) => fqn);
    expect(rootClasses.filter((fqn) => fqn.endsWith('Error'))).toEqual([
      '@cfq/core.DataPrepStepError',
    ]);
    // jsii records every jsii-typed dependency declared in package.json; core may declare constructs only.
    expect(assembly.dependencies).toEqual({ constructs: '^10.0.0' });
  });

  test('the compiled lib reports the package.json version', () => {
    // version.test.ts compares the SOURCE module with the file it reads, an identity check. The
    // compiled module resolves `../package.json` from lib/, the path a consumer runs, and
    // beforeAll has just compiled it.
    const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    const compiled = jest.requireActual<{ Version: { PACKAGE_VERSION: string } }>('../lib');
    expect(compiled.Version.PACKAGE_VERSION).toBe(pkg.version);
  });

  test('publishes ColumnSchema.qsType, not type', () => {
    // `type` is a Go reserved word (JSII5018); the member jsii publishes, and the wire key, is
    // qsType.
    const names = (assembly.types['@cfq/core.ColumnSchema'].properties ?? []).map((p) => p.name);
    expect(names).toContain('qsType');
    expect(names).not.toContain('type');
  });
});

describe('the .jsii assembly: the list argument of in', () => {
  test('Fn.inList and Fn.notIn take list as Expr', () => {
    const jsii = JSON.parse(readFileSync(join(packageRoot, '.jsii'), 'utf8')) as {
      types: {
        [fqn: string]: {
          methods?: ReadonlyArray<{
            name: string;
            parameters?: ReadonlyArray<{ name: string; type: { fqn?: string; union?: unknown } }>;
          }>;
        };
      };
    };
    const fn = jsii.types['@cfq/core.Fn'];
    for (const method of ['inList', 'notIn']) {
      const list = fn.methods
        ?.find((m) => m.name === method)
        ?.parameters?.find((p) => p.name === 'list');
      expect(list?.type).toEqual({ fqn: '@cfq/core.Expr' });
    }
  });

  test('RulesDoc is not a root type', () => {
    const jsii = JSON.parse(readFileSync(join(packageRoot, '.jsii'), 'utf8')) as {
      types: { [fqn: string]: unknown };
    };
    expect(jsii.types['@cfq/core.RulesDoc']).toBeUndefined();
    expect(jsii.types['@cfq/core.RuleDocRow']).toBeDefined();
  });
});
