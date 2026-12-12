// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** What messageOf gives for a throw whose text is empty: a text, so that it never reads as a call that threw nothing. */
const EMPTY_MESSAGE = '(an error with an empty message)';

/**
 * The message of the error that `run` throws, and the empty string when it throws nothing. The tables of refusals in the tests name
 * a planted input and the text that its refusal must hold, and compare the two in one assertion, so a row that is not refused shows
 * as an empty message in the failure and not as an assertion on a call that did not throw.
 * A throw whose text is empty (an Error with an empty message, or a thrown value that String() turns into the empty string) gives
 * EMPTY_MESSAGE and never the empty string, so that a refusal with no text is not read as an input that was accepted.
 */
export function messageOf(run: () => unknown): string {
  try {
    run();
    return '';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return message === '' ? EMPTY_MESSAGE : message;
  }
}
