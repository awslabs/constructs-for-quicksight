// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Synthetic input for the eval-function rule: none of these lines is flagged. The annotation names the rule that
// must stay quiet on the line below it.
const handlers: Record<string, (x: number) => number> = {
  double: (x) => x * 2,
};

class Functions {
  public constructor(public readonly label: string) {}
}

export function quiet(text: string, name: string): unknown {
  // ok: eval-or-new-function
  const parsed = JSON.parse(text);
  // ok: eval-or-new-function
  const handler = handlers[name];
  // ok: eval-or-new-function
  const holder = new Functions(name);
  // ok: eval-or-new-function
  const evaluated = evaluate(text);
  return [parsed, handler, holder, evaluated];
}

function evaluate(text: string): number {
  return text.length;
}
