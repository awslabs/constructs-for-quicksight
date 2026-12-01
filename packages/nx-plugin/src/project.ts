// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { getProjects, type ProjectConfiguration, type Tree } from '@nx/devkit';

/** How many project names the refusal lists before it counts the rest. */
const LISTED_PROJECTS = 10;

/**
 * The configuration of the Nx project `name`. A project the workspace does not have is refused with an
 * error that names it and lists the projects the workspace does have.
 */
export function readExistingProject(tree: Tree, name: string): ProjectConfiguration {
  const projects = getProjects(tree);
  const found = projects.get(name);
  if (found !== undefined) {
    return found;
  }
  const known = [...projects.keys()].sort();
  const listed = known.slice(0, LISTED_PROJECTS).join(', ');
  const rest = known.length - LISTED_PROJECTS;
  const have =
    known.length === 0
      ? 'The workspace has no projects.'
      : `The workspace has: ${listed}${rest > 0 ? `, and ${rest} more` : ''}.`;
  throw new Error(
    `The Nx project "${name}" does not exist. ${have} Pass the name of an existing project with --project.`,
  );
}
