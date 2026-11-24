// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { join } from 'node:path';
import * as ts from 'typescript';

interface TsconfigBase {
  compilerOptions: { [option: string]: unknown };
}

// ts.readConfigFile reads tsconfig syntax (comments, trailing commas) that JSON.parse rejects.
const parsed = ts.readConfigFile(join(__dirname, '..', 'tsconfig.base.json'), ts.sys.readFile);
const base = parsed.config as TsconfigBase;

describe('tsconfig.base.json', () => {
  test('parses without a diagnostic', () => {
    expect(parsed.error).toBeUndefined();
  });

  test('is strict and uses the Node 16+ module settings every package shares', () => {
    expect(base.compilerOptions.strict).toBe(true);
    expect(base.compilerOptions.target).toBe('ES2022');
    expect(base.compilerOptions.module).toBe('node16');
    // node16 is what makes the `@cfq/core/errors` subpath
    // resolve through `exports` in every package; the cli's second consumer test under
    // `moduleResolution: node` is the one deliberate exception, and it does not extend this file.
    expect(base.compilerOptions.moduleResolution).toBe('node16');
    expect(base.compilerOptions.declaration).toBe(true);
    expect(base.compilerOptions.noEmitOnError).toBe(true);
  });

  test('sets isolatedModules, so a barrel never re-exports a type as a value without export type', () => {
    // A barrel
    // uses named re-exports or `export *` (`export * as generated` included), and under isolatedModules
    // a value re-export of a type-only name is an error, so every such name is `export type`.
    expect(base.compilerOptions.isolatedModules).toBe(true);
  });

  test('does not pin a types list, so @types/jest stays visible to test files', () => {
    expect(base.compilerOptions.types).toBeUndefined();
  });

  test('pins lib to es2022, so Error.cause and the ErrorOptions overload type-check in every package that inherits it', () => {
    // This is a PER-PACKAGE pin: the code uses ES2022 `Error.cause`
    // (`DataPrepStepError.fromParent`, the cli's `super(msg, { cause: e })`); with no `lib` the pinned TypeScript's default
    // library could leave `cause` untyped and callers would have to cast. `es2022` includes `es2022.error`. This base pin is what every
    // package inherits unless it pins its own: `@cfq/widgets` pins `["es2022", "dom"]` in its tsconfig.test.json
    // (because its browser tests name the DOM), and core carries the pin in projen's tsconfig.dev.json for its tests and lint
    // (measured 2026-10-23: core's jsii compile does not use this base. It uses core's committed
    // packages/core/tsconfig.json, ES2022 with lib es2022, through `jsii.tsconfig` under strict validation, because
    // jsii 5.9 refuses an ES2020 tsconfig (JSII4000), and the
    // pin for tsconfig.dev.json lives in projen's config).
    expect(base.compilerOptions.lib).toEqual(['es2022']);
  });
});
