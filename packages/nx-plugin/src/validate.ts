// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { joinPathFragments } from '@nx/devkit';
import { posix } from 'node:path';

/** A release version as the tag spells it without the leading v: X.Y.Z, with an optional pre-release suffix. */
const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/**
 * The longest dashboard name. This is a choice for readability, not a QuickSight limit. The name goes
 * into file names, construct ids, resource ids and titles, each with a suffix of at most ten
 * characters ("-warehouse"), so 40 keeps every one of them under 50 characters.
 */
export const MAX_DASHBOARD_NAME_LENGTH = 40;

/** Words of letters and digits, the first starting with a letter, joined by single spaces, hyphens or underscores. */
const DASHBOARD_NAME = /^[A-Za-z][A-Za-z0-9]*(?:[ _-][A-Za-z0-9]+)*$/;

/**
 * Refuses a version that is not a release version. The value goes into a download URL, so a path
 * separator, a query or a dot segment in it would point somewhere else.
 */
export function assertReleaseVersion(version: string): void {
  if (!RELEASE_VERSION.test(version)) {
    throw new Error(
      `"${version}" is not a release version. Pass the version of a GitHub Release as its tag spells it without the v, such as 1.0.0 or 1.1.0-rc.1.`,
    );
  }
}

/**
 * Refuses a dashboard name that cannot become a file name and a resource id. The name lands inside
 * string literals of the generated source, so the characters it may hold are the ones that need no
 * escaping.
 */
export function assertDashboardName(name: string): void {
  if (name.length > MAX_DASHBOARD_NAME_LENGTH || !DASHBOARD_NAME.test(name)) {
    throw new Error(
      `"${name}" is not a usable dashboard name. Use at most ${MAX_DASHBOARD_NAME_LENGTH} characters: words of letters and digits, the first starting with a letter, joined by single spaces, hyphens or underscores.`,
    );
  }
}

/**
 * The workspace-relative path of `directory`, read relative to the project root. An absolute path, a
 * path that climbs out of the root and an empty path are refused.
 */
export function projectDirectory(projectRoot: string, directory: string): string {
  const slashed = directory.replace(/\\/g, '/');
  const normalized = posix.normalize(slashed);
  const escapes =
    slashed === '' ||
    slashed.includes('\0') ||
    posix.isAbsolute(slashed) ||
    /^[A-Za-z]:/.test(slashed) ||
    normalized === '..' ||
    normalized.startsWith('../');
  if (escapes) {
    throw new Error(
      `"${directory}" is not a directory inside the project. Pass a path relative to the project root, such as src/dashboards.`,
    );
  }
  return joinPathFragments(projectRoot, normalized);
}
