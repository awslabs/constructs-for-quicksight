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

/** The one field of a job of a workflow that this reader takes for its environment: a name, or an object that holds the name. */
export interface JobWithEnvironment {
  readonly environment?: unknown;
}

/**
 * The name of the environment that a job waits on, whichever way the workflow spells it: the string form, or the `name` of the object
 * form (the form that also takes a `url`). `undefined` for a job that waits on none, for an object that has no string `name`, and for
 * a job that does not exist. The test of the workflow rules and the test of the release channel read the environments of the same file
 * with this one function.
 */
export function environmentOf(job: JobWithEnvironment | undefined): string | undefined {
  const environment = job?.environment;
  if (typeof environment === 'string') return environment;
  if (typeof environment === 'object' && environment !== null) {
    const name = (environment as { readonly name?: unknown }).name;
    return typeof name === 'string' ? name : undefined;
  }
  return undefined;
}
