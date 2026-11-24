// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Extends the root jest.preset.js (ts-jest preset, node environment, testMatch under tests/) with this package's ignore and coverage settings.
// The lib/ entry is anchored to this package: an unanchored '/lib/' matches any path that holds that segment, such as a checkout under /var/lib/.
module.exports = {
  ...require('../../jest.preset.js'),
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/lib/'],
  testTimeout: 30000,
  coverageDirectory: 'coverage',
  collectCoverageFrom: ['src/**/*.ts', '!src/bin/**'],
};
