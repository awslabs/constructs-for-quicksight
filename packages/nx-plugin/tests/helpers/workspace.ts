// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { addProjectConfiguration, type Tree } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';

/**
 * An in-memory Nx workspace with one application project, `app`, at apps/app. It has no formatter
 * configured, so formatFiles leaves the files as the generator wrote them and a test reads exactly that.
 */
export function workspaceWithApp(): Tree {
  const tree = createTreeWithEmptyWorkspace({ formatter: 'none' });
  addProjectConfiguration(tree, 'app', { root: 'apps/app', projectType: 'application' });
  return tree;
}

/** The text of a file the tree holds. A file that is missing fails the test that asks for it. */
export function textOf(tree: Tree, path: string): string {
  const text = tree.read(path, 'utf-8');
  if (text === null) {
    throw new Error(`${path} is not in the tree`);
  }
  return text;
}

/** Every change the tree holds as one sorted line per file, so two trees compare with toEqual. */
export function snapshot(tree: Tree): string[] {
  return tree
    .listChanges()
    .map((change) => `${change.type} ${change.path} ${change.content?.toString('utf-8') ?? ''}`)
    .sort();
}
