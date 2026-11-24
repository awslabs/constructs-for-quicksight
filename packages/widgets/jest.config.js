// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

const preset = require('../../jest.preset.js');

// The global setup and teardown are the KaTeX gate (tests/katex-gate.ts): with CFQ_REQUIRE_KATEX=1 or
// CFQ_REQUIRE_BROWSER=1 the run fails when a required arm did not run, and every run prints which arms did.
module.exports = {
  ...preset,
  testTimeout: 60000,
  globalSetup: '<rootDir>/tests/katex-gate-setup.ts',
  globalTeardown: '<rootDir>/tests/katex-gate-teardown.ts',
};
