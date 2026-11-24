// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as ts from 'typescript';

/** Type-checks an in-memory file set (paths relative to a virtual root) under strict settings; returns diagnostics as strings. */
export function typecheck(files: Record<string, string>): string[] {
  const root = '/virtual/';
  const sources = new Map(Object.entries(files).map(([p, text]) => [root + p, text]));
  // These match core's compile (packages/core/tsconfig.json): an unused enum import, an unused
  // parameter, a path that returns nothing and a fallthrough case would otherwise pass here and fail there.
  const options: ts.CompilerOptions = {
    strict: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    noImplicitReturns: true,
    noFallthroughCasesInSwitch: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    types: [],
    lib: ['lib.es2022.d.ts'],
  };
  const defaultHost = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...defaultHost,
    fileExists: (f) => sources.has(f) || defaultHost.fileExists(f),
    // Without this the virtual root is a directory that does not exist, and './model' never resolves.
    directoryExists: (d) =>
      [...sources.keys()].some((f) => f.startsWith(d.endsWith('/') ? d : `${d}/`)) ||
      (defaultHost.directoryExists?.(d) ?? false),
    readFile: (f) => sources.get(f) ?? defaultHost.readFile(f),
    getSourceFile: (f, lang) => {
      const text = sources.get(f);
      return text !== undefined
        ? ts.createSourceFile(f, text, lang)
        : defaultHost.getSourceFile(f, lang);
    },
    getCurrentDirectory: () => root,
    writeFile: () => undefined,
  };
  const program = ts.createProgram([...sources.keys()], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map(
      (d) => `${d.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`,
    );
}
