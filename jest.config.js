// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

const preset = require('./jest.preset.js');

/**
 * Root-level tests under test/ cover the repository files, the scrub check and the CI definition.
 * The root keeps test/ (test/workspaces.test.ts and the other root suites); the
 * preset's tests/ is the plain packages' directory, so the root overrides it here.
 */
module.exports = {
  ...preset,
  testMatch: ['<rootDir>/test/**/*.test.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }] },
};
