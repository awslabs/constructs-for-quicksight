// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { messageOf } from './message-of';

// messageOf (test/helpers/message-of.ts) is what the tables of refusals in the tests read a refusal with: the message of the
// error that a call throws, and the empty string for a call that throws nothing, which is what such a table expects of an input
// that is accepted. A throw with no text must not read as that empty string, so it gives a text that says so. These tests run it
// on a call that throws nothing and on calls that throw an Error, a string and a number.

/** What messageOf gives for a throw with no text: a text, so that it is not the empty string of a call that threw nothing. */
const SAYS_EMPTY = '(an error with an empty message)';

/** A call that throws `value`, whatever it is: an Error, a string or a number. */
function throws(value: unknown): () => never {
  return () => {
    throw value;
  };
}

describe('messageOf', () => {
  test('is the empty string when the call throws nothing', () => {
    expect(messageOf(() => undefined)).toBe('');
  });

  test('is the message of the Error that the call throws', () => {
    expect(messageOf(throws(new Error('x')))).toBe('x');
  });

  test('is a text that says so, and not the empty string, when the Error that the call throws has an empty message', () => {
    expect(messageOf(throws(new Error('')))).toBe(SAYS_EMPTY);
  });

  test('is a text that says so, and not the empty string, when the call throws an empty string', () => {
    expect(messageOf(throws(''))).toBe(SAYS_EMPTY);
  });

  test('is the text of a thrown value that is no Error', () => {
    expect(messageOf(throws(42))).toBe('42');
  });
});
