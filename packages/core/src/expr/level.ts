// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { levelsOf } from './catalog';
import { Level } from './enums';
import { Field, Keyword, Lit } from './nodes';
import type { Call } from './nodes';

// Module-internal, imported by the validator and the type checker and never re-exported from the package: index.ts lists its
// exports by name, so the .jsii assembly holds classes, interfaces and enums only.

/** The three words a level slot takes, read from the generated enum. */
export const LEVEL_WORDS: string[] = Object.values(Level);

/** Whether the call's level slot holds a literal, a spelling the service refuses: the literal-slot check reports it alone. */
export function levelWrittenAsLiteral(call: Call): boolean {
  const slot = call._entry.args.findIndex((a) => a.argType === 'LEVEL');
  return slot >= 0 && call.args[slot] instanceof Lit;
}

/**
 * The level a call is read at, in ONE place for both checkers. What is written in the call's level slot is returned as it stands
 * (a keyword as its word, a literal as its text), whatever it says, so the literal-slot check can judge it; the catalog's
 * default for the function applies only when the slot holds neither (it is absent, or holds something else). A level word
 * written in any other slot is not a level.
 */
export function levelOf(call: Call): string | undefined {
  const slot = call._entry.args.findIndex((a) => a.argType === 'LEVEL');
  const written = slot < 0 ? undefined : call.args[slot];
  if (written instanceof Lit) return String(written.value);
  if (written instanceof Keyword) return written.word;
  // A bare upper-case word the parser read as a field (it is no level) is what the slot holds, as the validator reads it.
  if (written instanceof Field && /^[A-Z][A-Z0-9_]*$/.test(written.name)) return written.name;
  return levelsOf(call._entry)?.levelDefault;
}
