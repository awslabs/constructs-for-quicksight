// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The one field of a job of a workflow that these readers take: the jobs it needs, as one name or a list of names. */
export interface JobWithNeeds {
  readonly needs?: string | readonly string[];
}

/**
 * The ids of the jobs that a job needs directly, whichever way the workflow spells `needs` (one name, a list, or nothing). A job that
 * does not exist needs nothing. The test of the workflow rules and the test of the release channel read the graph of the same file
 * with this one function.
 */
export function needsOf(job: JobWithNeeds | undefined): string[] {
  const needs = job?.needs;
  if (needs === undefined) return [];
  return typeof needs === 'string' ? [needs] : [...needs];
}
