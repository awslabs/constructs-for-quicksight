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

// The refusal of a type name that two generated types claim, written once for every row that pins it in full, so a reword of the
// remedy is one edit here. A row that only needs to know what the refusal names reads it with `expectNames` instead.

/**
 * The refusal of the type name `name`, which two types claim. `first` took the name and `second` met it, each by the origin the
 * generator's table of type names prints (`definition`, `resource Widget`, `hoisted Owner/Member`), and `remedy` is what follows.
 */
export function collisionRefusal(
  name: string,
  first: string,
  second: string,
  remedy: string,
): string {
  return `type name collision: ${JSON.stringify(name)} is both ${first} and ${second}; ${remedy}`;
}

/** An entry as a remedy names it: by its key, which is what a reader edits, and the name it gives the type, which is the name that collided. */
export const entryNamed = (key: string, name: string): string =>
  `the entry ${JSON.stringify(key)} (it names the type ${JSON.stringify(name)})`;

/** An entry as a remedy asks for it. */
export const entryToAdd = (key: string): string => `{${JSON.stringify(key)}: "<NewName>"}`;

/** What a remedy opens with when either of two hoisted types can take another name; the fixes follow after a colon. */
export const EITHER_HOISTED =
  'either type can take another name in rename.hoisted in overrides.json; rename the newer one, since renaming a published type changes its name for every user';

/** The same when one of the two is a definition that an entry of rename.definitions named. */
export const EITHER_DEFINITION =
  'either type can take another name in overrides.json; rename the newer one, since renaming a published type changes its name for every user';

/** What follows the entry of a hoisted type whose name a definition or a root struct holds, which no entry can rename. */
export const HELD_NAME_REMEDY =
  'Renaming a hoisted type that is already published changes its name for every user. To keep that name, name the definition or root struct apart in the generator, a change with a red test first: no overrides.json entry renames a definition that a schema names, or a root struct (rename.definitions needs a merge refusal or a name jsii refuses)';

/**
 * The remedy for the hoisted type at `key` when a definition or a root struct holds its name: the entry to add when the type has
 * none, or the entry to change when it has one (`entryName` is the name that entry gives), and what a published type costs.
 */
export function heldNameRemedy(key: string, entryName?: string): string {
  return entryName === undefined
    ? `name the hoisted type apart: add ${entryToAdd(key)} to rename.hoisted in overrides.json. ${HELD_NAME_REMEDY}`
    : `change ${entryNamed(key, entryName)} in rename.hoisted in overrides.json: choose a name no other type holds. ${HELD_NAME_REMEDY}`;
}
