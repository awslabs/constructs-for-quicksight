// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Synthetic input for the eval-function rule: every flagged call is marked with the semgrep test annotation.
export function flagged(source: string, name: string): unknown {
  // ruleid: eval-or-new-function
  const a = eval(source);
  // ruleid: eval-or-new-function
  const b = eval('1 + 1');
  // ruleid: eval-or-new-function
  const c = new Function('x', source);
  // ruleid: eval-or-new-function
  const d = new Function(`return ${name}`);
  // ruleid: eval-or-new-function
  const e = Function('return 1');
  return [a, b, c, d, e];
}
