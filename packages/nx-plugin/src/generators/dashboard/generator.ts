// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  formatFiles,
  generateFiles,
  joinPathFragments,
  names,
  OverwriteStrategy,
  type Tree,
} from '@nx/devkit';
import { join } from 'node:path';
import { PACKAGE_ROOT } from '../../package-info';
import { readExistingProject } from '../../project';
import { assertDashboardName, projectDirectory } from '../../validate';
import type { DashboardGeneratorSchema } from './schema';

/** The directory for the files when the `directory` option is not given, relative to the project root. */
export const DEFAULT_DIRECTORY = 'src/dashboards';

/** The templates: `construct/` holds the dashboard program and `test/` its jest test. Each is rendered by generateFiles. */
const TEMPLATES = join(PACKAGE_ROOT, 'files');

/** `sales-overview` as the sentence-case title `Sales overview`. */
function titleOf(fileName: string): string {
  const words = fileName.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Files larger than this many bytes are not read when the project is searched for a dashboard. */
const MAX_SCANNED_BYTES = 1_000_000;

/** Directories the search leaves out: the packages a project installs, and the repository's own data. */
const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set(['node_modules', '.git']);

/**
 * The start of a dashboard declaration as the generated program writes it: `new Dashboard(app, 'SalesOverview', {`.
 * Group 2 is the construct id. A formatter may change the quotes and the white space, so both are matched loosely.
 * A declaration in another form, such as `new cfq.Dashboard(` or one whose scope is a call, is not recognized.
 */
const DASHBOARD_ID = /\bnew\s+Dashboard\(\s*[\w$.]+\s*,\s*(['"`])([^'"`\n]*)\1/g;

/**
 * What follows that start in the generated program: `, {` and, on the next line, `resourceId: 'sales-overview',`.
 * Group 2 is the resource id. It is read only when it is the first property, which is where the generator writes it.
 */
const RESOURCE_ID = /^\s*,\s*\{\s*resourceId\s*:\s*(['"`])([^'"`\n]*)\1/;

/** Whether `text` declares a dashboard with the construct id `className` or the resource id `fileName`. */
function declaresDashboard(text: string, className: string, fileName: string): boolean {
  for (const head of text.matchAll(DASHBOARD_ID)) {
    if (head[2] === className) {
      return true;
    }
    const resource = RESOURCE_ID.exec(text.slice((head.index ?? 0) + head[0].length));
    if (resource !== null && resource[2] === fileName) {
      return true;
    }
  }
  return false;
}

/**
 * The first file under `directory`, in path order, that declares a dashboard with the construct id
 * `className` or the resource id `fileName`: the ids the generator would write for a new dashboard of
 * that name. Only `.ts` files are read, and declaration files are left out.
 */
function findDashboard(
  tree: Tree,
  directory: string,
  className: string,
  fileName: string,
): string | undefined {
  for (const child of [...tree.children(directory)].sort()) {
    if (SKIPPED_DIRECTORIES.has(child)) {
      continue;
    }
    const path = joinPathFragments(directory, child);
    if (!tree.isFile(path)) {
      const inside = findDashboard(tree, path, className, fileName);
      if (inside !== undefined) {
        return inside;
      }
    } else if (path.endsWith('.ts') && !path.endsWith('.d.ts')) {
      const content = tree.read(path);
      if (
        content !== null &&
        content.length <= MAX_SCANNED_BYTES &&
        declaresDashboard(content.toString('utf-8'), className, fileName)
      ) {
        return path;
      }
    }
  }
  return undefined;
}

/**
 * Writes `<fileName>.ts`, a TypeScript program that builds one QuickSight dashboard the way
 * docs/quickstart.md does, and, unless `withTest` is false, `<fileName>.test.ts`, a jest test that
 * synthesizes it. The name gives the file name, the construct ids, the resource ids and the title.
 * A file that already exists is never overwritten. A name is also refused when a `.ts` file of the
 * project, in any directory, already declares a dashboard in the form this generator writes, with the
 * construct id or the resource id that the name would give. That keeps apart the ids of the dashboards
 * that the generator writes. A dashboard written in another form is not recognized.
 */
export async function dashboardGenerator(
  tree: Tree,
  options: DashboardGeneratorSchema,
): Promise<void> {
  assertDashboardName(options.name);
  const project = readExistingProject(tree, options.project);
  const directory = projectDirectory(project.root, options.directory ?? DEFAULT_DIRECTORY);
  const withTest = options.withTest ?? true;

  const derived = names(options.name);
  const substitutions = { ...derived, title: titleOf(derived.fileName), tmpl: '' };

  const targets = [joinPathFragments(directory, `${derived.fileName}.ts`)];
  if (withTest) {
    targets.push(joinPathFragments(directory, `${derived.fileName}.test.ts`));
  }
  const existing = targets.filter((target) => tree.exists(target));
  if (existing.length > 0) {
    throw new Error(
      `${existing.join(' and ')} already exists. Pick another name or directory, or remove the file first.`,
    );
  }
  const using = findDashboard(tree, project.root, derived.className, derived.fileName);
  if (using !== undefined) {
    throw new Error(
      `The dashboard name "${options.name}" is already used by ${using}, which declares a Dashboard with the construct id ${derived.className} or the resource id ${derived.fileName}. Two dashboards in one project must not share an id: pick another name.`,
    );
  }

  const neverOverwrite = { overwriteStrategy: OverwriteStrategy.ThrowIfExisting };
  generateFiles(tree, join(TEMPLATES, 'construct'), directory, substitutions, neverOverwrite);
  if (withTest) {
    generateFiles(tree, join(TEMPLATES, 'test'), directory, substitutions, neverOverwrite);
  }
  await formatFiles(tree);
}

export default dashboardGenerator;
