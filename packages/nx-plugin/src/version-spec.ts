// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** A version as its three numbers, and whether it is a pre-release of them. */
export interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: boolean;
}

/** What may come before the version in a spec: `^`, `~`, `>=` or `=` with white space after it, and a `v`. */
const PREFIX = /^(?:(?:\^|~|>=|=)\s*)?v?/;

/** One to three numbers, then an optional pre-release suffix and an optional build suffix. */
const VERSION = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The lowest version that a dependency spec admits, for the specs this reads: an exact version, and a
 * version after `^`, `~`, `>=` or `=`. A missing number counts as zero, so `^10` admits from 10.0.0. Every
 * other spec, such as a URL, a tag, a `workspace:` spec, a range with `<` or `||` in it, or a wildcard,
 * gives undefined.
 */
export function lowestVersion(spec: string): Version | undefined {
  const found = VERSION.exec(spec.trim().replace(PREFIX, ''));
  if (found === null) {
    return undefined;
  }
  return {
    major: Number(found[1]),
    minor: Number(found[2] ?? 0),
    patch: Number(found[3] ?? 0),
    prerelease: found[4] !== undefined,
  };
}

/** Whether `version` is at or above `floor`. A pre-release of the floor's three numbers is below it. */
export function atLeast(version: Version, floor: Version): boolean {
  const steps = [
    version.major - floor.major,
    version.minor - floor.minor,
    version.patch - floor.patch,
  ];
  const first = steps.find((step) => step !== 0);
  return first === undefined ? !version.prerelease : first > 0;
}
