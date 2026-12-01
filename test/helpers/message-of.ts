// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The message of the error that `run` throws, and the empty string when it throws nothing. The tables of refusals in the tests name
 * a planted input and the text that its refusal must hold, and compare the two in one assertion, so a row that is not refused shows
 * as an empty message in the failure and not as an assertion on a call that did not throw.
 */
export function messageOf(run: () => unknown): string {
  try {
    run();
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
