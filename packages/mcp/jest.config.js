// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** @type {import('jest').Config} */
module.exports = {
  ...require('../../jest.preset.js'),
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  testTimeout: 30000,
};
