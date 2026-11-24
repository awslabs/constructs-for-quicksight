// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared jest settings for the plain TypeScript packages and the repository root.
 * Each package's jest.config.js requires this file; ts-jest compiles with that package's
 * own tsconfig.json so a package cannot drift from the compiler options it is built with.
 * testMatch names tests/, the directory every plain workspace package keeps its tests under
 * (test/ is the two projen jsii packages', core and cdk, and the root's); the root's own
 * jest.config.js overrides it for the root tests.
 * maxWorkers bounds every jest process that spreads this preset: jest's default is one worker per core less one, and each
 * ts-jest worker holds a compiler, so on a large machine that many workers exhaust memory. The bound sits here, not on a
 * command line, so a local run and the CI job take the same one; the cdk suite, the heaviest, sets two in its own settings.
 */
module.exports = {
  maxWorkers: 4,
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }] },
};
