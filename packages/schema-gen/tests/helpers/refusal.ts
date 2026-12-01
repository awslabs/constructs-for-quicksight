// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The message of what `run` throws, or an empty string when it returns. */
export function refusalOf(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return '';
}

/** Asserts that `message` holds every one of `parts`, so a refusal names its subject however it is worded. */
export function expectNames(message: string, ...parts: string[]): void {
  for (const part of parts) expect(message).toContain(part);
}
