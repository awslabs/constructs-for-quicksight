// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { finishGate } from './katex-gate';

/** Jest global teardown: print which KaTeX arms ran, and fail the run when a required one did not. */
export default async function teardown(): Promise<void> {
  const problem = finishGate(process.env, { log: (line) => console.log(line) });
  if (problem) {
    process.exitCode = 1;
    throw new Error(problem);
  }
}
