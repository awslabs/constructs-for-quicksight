// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Naming rules for generated code. Every rule here is deterministic and total: the same
 * CloudFormation name always yields the same TypeScript name, and a name the rules cannot
 * handle is refused rather than guessed.
 */
import { CSHARP_RESERVED, GO_RESERVED, JAVA_RESERVED, PYTHON_RESERVED } from './reserved-words';

/**
 * Appended to a member that is a reserved word. No CloudFormation member in the committed schemas
 * carries it (pinned by tests/naming.test.ts); `Value` did not hold: the real members `From` and
 * `FromValue` both became `fromValue`.
 */
export const RENAME_SUFFIX = 'Prop';

/**
 * Words renamed with RENAME_SUFFIX: the union of jsii's four reserved-word sets (C#, Java, Python,
 * Go), vendored in ./reserved-words.ts from the pinned jsii's lib/reserved-words.js and kept equal
 * to it by tests/reserved-words.test.ts. jsii warns JSII5018 on a member named by any of the four
 * (the Go list included), and the jsii compile is held to zero warnings. The set is
 * the plain union; memberName's output always starts lowercase, so the capitalized Python words
 * (`True`, `False`, `None`) are in the set but can never be produced.
 */
export const RESERVED_WORDS: ReadonlySet<string> = new Set([
  ...CSHARP_RESERVED,
  ...JAVA_RESERVED,
  ...PYTHON_RESERVED,
  ...GO_RESERVED,
]);

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const BEHAVIORAL_TYPE = /^I[A-Z]/;

/**
 * What jsii refuses in the name of a generated type, as the words the compliance check prints after "type name": an empty list for
 * a name jsii accepts. The compliance check reads it for every type of a built model, and the loader reads it for a schema
 * definition name, to tell a `rename.definitions` entry that jsii needs from one it does not.
 */
export function typeNameProblems(name: string): string[] {
  const problems: string[] = [];
  if (!PASCAL.test(name)) problems.push('is not PascalCase');
  if (BEHAVIORAL_TYPE.test(name)) {
    problems.push('starts with I followed by a capital, read as a behavioral interface');
  }
  return problems;
}

/** CloudFormation PascalCase member name -> jsii strict camelCase, acronym-aware, reserved words suffixed. */
export function memberName(cfnName: string): string {
  if (!PASCAL.test(cfnName)) throw new Error(`member name "${cfnName}" is not PascalCase`);
  const m = /^([A-Z]+)(.*)$/.exec(cfnName)!;
  const run = m[1]!;
  const rest = m[2]!;
  let camel: string;
  if (run.length === 1) camel = run.toLowerCase() + rest;
  else if (rest.length > 0 && /^[a-z]/.test(rest))
    camel = run.slice(0, -1).toLowerCase() + run.slice(-1) + rest;
  else camel = run.toLowerCase() + rest;
  // A run of 2+ capitals that is followed by the next word, by a digit, or that ends the name, folds
  // to Capitalized form (`dataQAEnabled` -> `dataQaEnabled`, `exportToCSV` -> `exportToCsv`,
  // `exportToCSV2Option` -> `exportToCsv2Option`, `bucketARN` -> `bucketArn`, `userID` -> `userId`),
  // the camel form jsii's validator compares against and the compliance check's three-capitals rule
  // accepts.
  camel = camel.replace(
    /[A-Z]{2,}(?=[A-Z][a-z]|[0-9]|$)/g,
    (run) => run[0]! + run.slice(1).toLowerCase(),
  );
  return RESERVED_WORDS.has(camel) ? camel + RENAME_SUFFIX : camel;
}

/** Enum value -> UPPER_SNAKE member: uppercase, non-alphanumerics to `_`, leading digit prefixed `V_`. */
export function enumMemberName(value: string): string {
  let name = value.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
  if (!/[A-Z0-9]/.test(name)) throw new Error(`enum value "${value}" has no letter or digit`);
  if (/^[0-9]/.test(name)) name = `V_${name}`;
  return name;
}

/**
 * Every emitted type name is claimed here with its origin. The same name may be claimed many
 * times from the same origin (a definition shared by several schemas); a second origin refuses,
 * which is how a hoisted anonymous type or a `<Short>Resource` struct is kept from shadowing a
 * definition.
 */
export class TypeNameTable {
  private readonly origins = new Map<string, string>();

  claim(name: string, origin: string): void {
    const existing = this.origins.get(name);
    if (existing !== undefined && existing !== origin) {
      throw new Error(`type name collision: "${name}" is both ${existing} and ${origin}`);
    }
    this.origins.set(name, origin);
  }

  names(): string[] {
    return [...this.origins.keys()].sort();
  }
}

/** The flat camelCase -> CloudFormation name table. One table per generation run. */
export class MemberNameTable {
  private readonly byCamel = new Map<string, string>();

  add(cfnName: string): string {
    const camel = memberName(cfnName);
    const existing = this.byCamel.get(camel);
    if (existing !== undefined && existing !== cfnName) {
      throw new Error(`camelCase collision: "${cfnName}" and "${existing}" both become "${camel}"`);
    }
    this.byCamel.set(camel, cfnName);
    return camel;
  }

  entries(): [string, string][] {
    return [...this.byCamel.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }
}
