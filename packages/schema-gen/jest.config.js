// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

const preset = require('../../jest.preset.js');

/** @type {import('jest').Config} */
module.exports = {
  // A global option: jest reads maxWorkers from the top level and ignores it inside a `projects` entry, where the spread preset puts it too.
  maxWorkers: preset.maxWorkers,
  projects: [
    {
      ...preset,
      displayName: 'unit',
      testMatch: ['<rootDir>/tests/**/*.test.ts'],
      testPathIgnorePatterns: ['<rootDir>/tests/integration/'],
    },
    {
      ...preset,
      displayName: 'jsii',
      testMatch: ['<rootDir>/tests/integration/**/*.test.ts'],
    },
  ],
};
