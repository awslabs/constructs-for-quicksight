// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Never finishes: the code under test must kill this process. It prints its pid first so a test can
// check that the process is gone afterwards. When CFQ_TEST_PID_FILE is set it also writes the pid
// there at once, for a test that cannot read the app's output until the app ends.
process.stdout.write(`pid ${process.pid}\n`);
if (process.env.CFQ_TEST_PID_FILE) {
  require('node:fs').writeFileSync(process.env.CFQ_TEST_PID_FILE, String(process.pid));
}
setInterval(() => {}, 1000);
