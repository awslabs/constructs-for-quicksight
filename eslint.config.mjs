// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// @ts-check
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      // Build output, anchored like .gitignore so a source directory named lib/ elsewhere is still linted.
      'packages/*/lib/**',
      'adapters/typescript/*/lib/**',
      'tools/parity/lib/**',
      'tools/jsii-dry/lib/**',
      'smoke/lib/**',
      '**/dist/**',
      '**/coverage/**',
      '**/cfq.out/**',
      '**/.projen/**',
      '.yarn-cache/**',
      'packages/core/src/generated/**',
      // The generated function builders, compared byte for byte by schema-gen's check:functions-drift.
      'packages/core/src/expr/functions.ts',
      // The jsii dry-compile stub is a committed record of a compile, not code to lint.
      'tools/jsii-dry/**',
      // The documentation site's build output and the virtual environment it is built in (CONTRIBUTING.md,
      // "Documentation site"); both are ignored by git, which eslint does not read.
      'public/**',
      '.venv-docs/**',
    ],
  },
  {
    files: ['**/*.ts'],
    extends: [...tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  prettier,
);
